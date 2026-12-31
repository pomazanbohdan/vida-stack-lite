import { expect, test } from 'bun:test';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import {
  createTaskSourceHostFixture as createFixture,
  taskSourceHostIdentity as identity,
  requireHostState,
  trustedTaskSourcePolicyDecision as allowedPolicyDecision,
} from '../helpers/task-source-host-fixture.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

import { expectRejection } from '../helpers/expect-rejection.ts';
import { withReleasedTicketHistory, writeFixtureLedger } from '../helpers/ledger-rollover-fixture.ts';
import { preparedRow } from '../helpers/task-source-resource-transition-fixture.ts';

type Fixture = ReturnType<typeof createFixture>;

async function withFixture(options: Parameters<typeof createFixture>[0], run: (fixture: Fixture) => Promise<void>) {
  const fixture = createFixture(options);
  const failures: unknown[] = [];

  try {
    await run(fixture);
  } catch (error) {
    failures.push(error);
  }

  try {
    fixture.close(failures.length === 0);
  } catch (error) {
    failures.push(error);
  }

  if (failures.length > 1)
    throw new AggregateError(failures, 'TaskSource fixture cleanup failed', { cause: failures[0] });

  if (failures.length) throw failures[0];
}

function expectNoBindingTables({ database }: Fixture) {
  for (const name of ['agent_host_task_source_binding_claim', 'agent_host_task_source_binding_action'])
    expect(database.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(name)).toBeNull();
}

function requireActionResult(value: Readonly<Record<string, unknown>>): asserts value is Readonly<
  Record<string, unknown>
> & {
  readonly status: 'queued' | 'issued';
  readonly action: { readonly status: 'issued' } | null;
  readonly command_argv: readonly (readonly string[])[] | null;
} {
  if (
    (value.status !== 'queued' && value.status !== 'issued') ||
    !(value.action === null || (isRecord(value.action) && value.action.status === 'issued')) ||
    !(value.command_argv === null || isStringMatrix(value.command_argv))
  ) {
    throw new Error('task source fixture received an invalid action result');
  }
}

function isStringMatrix(value: unknown): value is readonly (readonly string[])[] {
  return Array.isArray(value) && value.every((row) => Array.isArray(row) && row.every((item) => isStringValue(item)));
}

test('TaskSource uses a canonical FIFO reservation, then promotes the same ticket after a supported peer release', async () => {
  await withFixture(
    {
      policyVerifier: async ({ request }) => allowedPolicyDecision(request),
    },
    async (fixture) => {
      const peer = fixture.seedPeerReservation();
      fixture.prepare();
      const queued = await fixture.store.issueTaskSourceBindingOperation({ request: fixture.request, identity });
      requireActionResult(queued);
      expect(queued.status).toBe('queued');
      expect(queued.action).toBeNull();
      expect(queued.command_argv).toBeNull();
      let target = fixture.store.readHostStateSnapshot(identity);
      requireHostState(target);
      const ownTicketId = `task-source-ticket:${fixture.request.work_id}:${fixture.request.attempt}:${fixture.request.operation_id}`;
      let ticket = target.ledger.tickets.find((entry) => entry.ticket_id === ownTicketId);
      expect(ticket?.status).toBe('queued');
      expect(ticket?.claim_ids).toEqual([]);
      expect(ticket?.blocked_resources).toContain(`branch:${fixture.request.branch_ref}`);
      expect(target.work.lease?.ticket_id).toBe('ticket-task-source-expiry');
      expectNoBindingTables(fixture);

      const peerBeforeRelease = fixture.store.readHostStateSnapshot(peer.identity);
      requireHostState(peerBeforeRelease);

      const released = suspendLocalWork({
        store: fixture.store,
        identity: peer.identity,
        journal: peer.journal,
        expectedWork: peerBeforeRelease.workVersion,
        expectedLedger: peerBeforeRelease.ledgerVersion,
        expectedMaintenanceGeneration: peerBeforeRelease.maintenanceGeneration,
        nativeSessionHandle: peer.thread_id,
        userRequestPointer: 'user:release-task-source-peer',
        requestIntent: 'next_work',
        documentationContext: {
          repository_root: fixture.root,
          repository_id: peer.identity.repository_id,
          project_id: 'agent',
          work_id: peer.identity.work_id,
        },
      });

      requireHostState(released);
      expect(released.work.execution.status).toBe('suspended');
      expect(released.ledger.tickets.find((entry) => entry.ticket_id === 'ticket-task-source-peer')?.status).toBe(
        'released',
      );

      const issued = await fixture.store.issueTaskSourceBindingOperation({ request: fixture.request, identity });
      requireActionResult(issued);
      expect(issued.status).toBe('issued');
      expect(issued.action?.status).toBe('issued');
      expect(Array.isArray(issued.command_argv)).toBe(true);
      target = fixture.store.readHostStateSnapshot(identity);
      requireHostState(target);
      ticket = target.ledger.tickets.find((entry) => entry.ticket_id === ownTicketId);
      expect(ticket?.status).toBe('active');
      expect(ticket?.sequence).toBe(3);
      expect(target.work.lease?.ticket_id).toBe(ownTicketId);
      expect(
        target.ledger.claims.filter((claim) => claim.ticket_id === ownTicketId && claim.status === 'active'),
      ).toHaveLength(1);
      expect(target.ledger.tickets.find((entry) => entry.ticket_id === 'ticket-task-source-expiry')?.status).toBe(
        'released',
      );
    },
  );
});

test('TaskSource rejects a foreign thread or config before calling the authority verifier', async () => {
  await withFixture({}, async (fixture) => {
    const before = fixture.store.readHostStateSnapshot(identity);
    let calls = 0;

    const verifyCurrent = (): never => {
      calls++;
      throw new Error('unexpected authority check');
    };

    for (const change of [{ thread_id: 'foreign-thread' }, { config_digest: '0'.repeat(64) }]) {
      const request = { ...fixture.request, ...change };
      expect(() => fixture.store.prepareTaskSourceBindingOperation({ identity, request, verifyCurrent })).toThrow(
        'task source preparation has no matching active Host owner',
      );
    }

    expect(calls).toBe(0);
    expect(fixture.store.readHostStateSnapshot(identity)).toEqual(before);
    expectNoBindingTables(fixture);
  });
});

test('issue rechecks canonical owner expiry after async policy before writing action or exposing argv', async () => {
  const expiresAt = new Date(Date.now() + 500).toISOString();
  const policyEntered = Promise.withResolvers<void>();
  const resumePolicy = Promise.withResolvers<void>();

  await withFixture(
    {
      expiresAt,
      policyVerifier: async ({ request }) => {
        policyEntered.resolve(undefined);
        await resumePolicy.promise;

        return allowedPolicyDecision(request);
      },
    },
    async (fixture) => {
      fixture.prepare();
      const before = fixture.store.readHostStateSnapshot(identity);
      const issue = fixture.store.issueTaskSourceBindingOperation({ request: fixture.request, identity });

      try {
        const policyWait = await Promise.race([
          policyEntered.promise.then(() => 'entered'),
          issue.then(() => 'returned'),
        ]);

        expect(policyWait).toBe('entered');
        const remaining = Date.parse(expiresAt) - Date.now();

        if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining + 10));
        expect(Date.now()).toBeGreaterThanOrEqual(Date.parse(expiresAt));
        resumePolicy.resolve(undefined);

        await Promise.resolve(expect(issue).rejects.toThrow(/expiry|expired|stale/i));

        const after = fixture.store.readHostStateSnapshot(identity);
        expect(after.workVersion).toEqual(before.workVersion);
        expect(after.ledgerVersion).toEqual(before.ledgerVersion);
        expect(fixture.store.readWorkSessionJournal(identity)?.version).toEqual(
          fixture.request.expected_host.journal.version,
        );
        expectNoBindingTables(fixture);
      } finally {
        resumePolicy.resolve(undefined);
        await issue.catch(() => {
          // The assertion or race already reports rejection. Drain before closing the database.
          return undefined;
        });
      }
    },
  );
});

function prepareInspection(f: Fixture, ledger = f.request.expected_host.ledger) {
  const { branch_ref: _branch, source_root: _root, ...base } = f.request;
  const request = { ...base, operation: 'inspect' as const, expected_host: { ...base.expected_host, ledger } };

  f.store.prepareTaskSourceBindingOperation({ request, identity: f.identity, verifyCurrent: f.trustedVerifyCurrent });

  return () => f.store.issueTaskSourceBindingOperation({ request, identity: f.identity });
}

function exhaustReleaseRecords(f: Fixture) {
  requireHostState(f.initial);

  return writeFixtureLedger(f.database, withReleasedTicketHistory(f.initial.ledger, 4094));
}

test('TaskSource inspection requires space to suspend the current owner before issuing', async () => {
  await withFixture({}, async (f) => {
    installLedgerRolloverSchemaOnCopy(f.database, sha256Hex(f.database.serialize()));
    const ledger = exhaustReleaseRecords(f);
    const issue = prepareInspection(f, ledger);
    const before = preparedRow(f);

    await expectRejection(issue(), /release record capacity/);
    await expectRejection(issue(), /admission stopped until rollover/);
    expect(preparedRow(f)).toEqual(before);
    expect(f.store.readHostStateSnapshot(f.identity).ledgerVersion).toEqual(ledger);
  });
});

test('TaskSource inspection replay returns the issued action without spending exhausted capacity', async () => {
  await withFixture({}, async (f) => {
    const issue = prepareInspection(f);
    const issued = await issue();
    expect(issued.status).toBe('issued');
    const ledger = exhaustReleaseRecords(f);

    expect(await issue()).toEqual({ ...issued, status: 'already_issued', command_argv: null });
    expect(f.store.readHostStateSnapshot(f.identity).ledgerVersion).toEqual(ledger);
  });
});
