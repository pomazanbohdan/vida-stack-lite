import { expect, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import {
  completedFixture,
  completedOwnerCliFixture,
  currentInput,
  declinedDeliveryFixture,
  deliveryInput,
} from './helpers/completed-source-workflow-fixture.ts';
import { run } from '../bin/run.ts';
import { archiveTerminalOwner } from './helpers/terminal-owner-rollover.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { HostStateStore } from '../src/host-state.ts';
import { suspendLocalWork } from '../src/orchestration/suspend-local-work.ts';
import { suspendCompletedSourceWorkflowWork } from '../src/trusted-host.ts';
import type { MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.ts';
import {
  json,
  withDatabase,
  registerRuntimeConfigFixtureCleanup,
  withRuntimeConfigFixtureCase,
  withAgentProfileChange,
  checkedRecord,
} from './helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

const completedOwnerIntegrationTimeout = 45_000;

test(
  'public completed Source owner releases an expired execution claim with its accepted baseline and exact replay',
  async () => {
    await withRuntimeConfigFixtureCase(async () => {
      const fixture = completedOwnerCliFixture(true);
      const before = fixture.snapshot();
      const inspected = checkedRecord(await run(fixture.args('inspect')), 'completed owner inspection');
      expect(inspected.status).toBe('terminal_owner_release_inspected');
      expect(fixture.snapshot()).toEqual(before);
      const request = checkedRecord(inspected.request, 'completed owner apply request');
      const inspection = checkedRecord(request.inspection, 'completed owner exact bindings');
      fixture.writeRequest({ ...request, inspection: { ...inspection, ownerGeneration: 999 } });
      await assert.rejects(run(fixture.args('apply')), /fresh CAS binding changed/);
      expect(fixture.snapshot()).toEqual(before);

      fixture.writeRequest(request);
      const applied = checkedRecord(await run(fixture.args('apply')), 'completed owner release');
      expect(applied.status).toBe('terminal_owner_released');
      expect(applied.native_outcome).toBe('completed_source_workflow');
      expect(applied.rights_granted).toBe(false);
      expect(applied.runtime_acceptance).toBe(false);
      const after = fixture.snapshot();
      expect(after.host.work?.lease).toBeNull();
      expect(after.host.work?.execution.status).toBe('suspended');
      expect(after.host.work?.execution.phase).toBe(before.host.work?.execution.phase);
      expect(after.host.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
      expect(after.host.work?.lifecycle.assurance).toEqual(before.host.work?.lifecycle.assurance);
      expect(after.host.work?.execution.assignment_attempts).toEqual(before.host.work?.execution.assignment_attempts);
      expect(after.journal).toEqual(before.journal);
      const replay = checkedRecord(await run(fixture.args('apply')), 'completed owner release replay');
      expect(replay.status).toBe('terminal_owner_release_replayed');
      expect(fixture.snapshot()).toEqual(after);
      await archiveTerminalOwner(fixture.f.root, fixture.identity);
      const archived = fixture.snapshot();
      expect(await run(fixture.args('apply'))).toMatchObject({
        status: 'terminal_owner_release_replayed',
        rights_granted: false,
      });
      expect(fixture.snapshot()).toEqual(archived);
    }, completedOwnerIntegrationTimeout);
  },
  completedOwnerIntegrationTimeout,
);

test(
  'public completed Source owner denies a foreign session, unexpired rights and unrelated configuration drift',
  async () => {
    await withRuntimeConfigFixtureCase(async () => {
      const fixture = completedOwnerCliFixture(false);
      const before = fixture.snapshot();
      await assert.rejects(run(fixture.args('inspect', 'foreign-thread')), /original native-session handle/);
      await assert.rejects(run(fixture.args('inspect')), /exact expired execution ticket/);
      fixture.f.put(
        'agent-runtime.config.v1.yaml',
        JSON.stringify(withAgentProfileChange(fixture.config, 'executor', { reasoning: 'medium' })),
      );
      const receiptPath = '.agent/runtime-initialization.v1.json';
      fixture.f.put(receiptPath, json({ ...fixture.f.receipt, workspace_id: 'a'.repeat(64) }));
      fixture.writeRequest({ ...fixture.request, requestIntent: 'linked_correction' });
      await assert.rejects(run(fixture.args('inspect')), /requires next_work/);
      fixture.writeRequest(fixture.request);
      await assert.rejects(run(fixture.args('inspect')), /workspace identity differs/);
      expect(fixture.snapshot()).toEqual(before);
      fixture.f.put(receiptPath, json({ ...fixture.f.receipt, integrations_digest: 'b'.repeat(64) }));
      await assert.rejects(run(fixture.args('inspect')), /integrations differ from the initialization receipt/);
      fixture.f.put(receiptPath, json(fixture.f.receipt));
      await assert.rejects(run(fixture.args('inspect')), /executor-model-only configuration delta/);
      expect(fixture.snapshot()).toEqual(before);
    }, completedOwnerIntegrationTimeout);
  },
  completedOwnerIntegrationTimeout,
);

test('expired successful Source ownership releases exactly once without accepting the task', () => {
  const subject = completedFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = currentInput(subject, store);

    const before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry) throw new Error('Fixture lease expiry missing');
    const now = Date.now;
    const standaloneHostRead = spyOn(store, 'readHostStateSnapshot');
    Date.now = () => Date.parse(expiry) + 1;

    try {
      expect(() => suspendLocalWork(input)).toThrow(/expired/);
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(before);
      standaloneHostRead.mockClear();
      const result = suspendCompletedSourceWorkflowWork(input);
      expect(standaloneHostRead).not.toHaveBeenCalled();
      expect(result.work?.lease).toBeNull();
      expect(result.work?.execution.status).toBe('suspended');
      expect(result.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
      expect(store.readWorkSessionSnapshot(subject.identity, 1).journal).toEqual(before.journal);
      const released = store.readWorkSessionSnapshot(subject.identity, 1);
      expect(suspendCompletedSourceWorkflowWork(input)).toEqual(result);
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
      expect(() =>
        suspendCompletedSourceWorkflowWork({ ...input, userRequestPointer: 'fixture:foreign-replay' }),
      ).toThrow();
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
    } finally {
      Date.now = now;
      standaloneHostRead.mockRestore();
    }
  });
});

test('Source release refuses substituted journal, stale CAS and generation unchanged', () => {
  const subject = completedFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = currentInput(subject, store);

    const before = store.readWorkSessionSnapshot(subject.identity, 1);
    expect(() =>
      suspendCompletedSourceWorkflowWork({
        ...input,
        journal: {
          ...input.journal,
          version: { ...input.journal.version, revision: input.journal.version.revision + 1 },
        },
      }),
    ).toThrow();
    expect(() =>
      suspendCompletedSourceWorkflowWork({
        ...input,
        expectedWork: { ...input.expectedWork, revision: input.expectedWork.revision + 1 },
      }),
    ).toThrow();
    expect(() =>
      suspendCompletedSourceWorkflowWork({
        ...input,
        expectedMaintenanceGeneration: input.expectedMaintenanceGeneration + 1,
      }),
    ).toThrow();
    expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(before);
  });
});

test.each(['failed', 'unknown', 'duplicate', 'missing-delivery'] as const)(
  'Source release refuses persisted %s workflow without effects',
  (kind) => {
    const subject = completedFixture();
    withDatabase(subject.f, (database) => {
      const store = new HostStateStore(database, subject.f.workspace),
        input = currentInput(subject, store);

      const completed = input.journal.state.completed.map((wave) => ({
        ...wave,
        items: wave.items.map((item) => {
          if (item.request.role !== 'tester' || !item.observation) return item;

          if (kind === 'unknown') return { ...item, observation: null };

          if (kind !== 'failed') return item;

          const summary = JSON.stringify({
            schema: 'VidaTesterVerdict/v1',
            status: 'fail',
            evidence_refs: item.observation.evidence_refs,
          });

          return {
            ...item,
            observation: {
              ...item.observation,
              status: 'reported_failed' as const,
              summary,
              output_digest: canonicalJsonDigest(summary),
            },
          };
        }),
      }));

      const state: MastraSessionLedgerState = {
        ...input.journal.state,
        completed:
          kind === 'missing-delivery'
            ? completed.slice(0, -1)
            : kind === 'duplicate'
              ? [...completed, completed[completed.length - 1]!]
              : completed,
      };

      const version = { revision: input.journal.version.revision + 1, digest: canonicalJsonDigest(state) };
      database
        .query(
          'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .run(
          version.revision,
          JSON.stringify(state) + '\n',
          version.digest,
          subject.f.workspace,
          subject.identity.work_id,
        );
      const before = Buffer.from(database.serialize());
      expect(() =>
        suspendCompletedSourceWorkflowWork({ ...input, journal: { state, version, resume_status: 'complete' } }),
      ).toThrow();
      expect(Buffer.from(database.serialize())).toEqual(before);
    });
  },
);

test('expired declined-delivery owner releases through continuation without accepting the task', () => {
  const subject = declinedDeliveryFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = deliveryInput(subject, store);

    const before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry) throw new Error('Fixture lease expiry missing');
    expect(before.journal?.state.source_scope?.digest).not.toBe(before.host.work?.binding.work_source_revision);
    const now = Date.now;
    const standaloneHostRead = spyOn(store, 'readHostStateSnapshot');
    Date.now = () => Date.parse(expiry) + 1;

    try {
      const result = suspendLocalWork(input);
      expect(standaloneHostRead).not.toHaveBeenCalled();
      expect(result.work?.lease).toBeNull();
      expect(result.work?.execution.status).toBe('suspended');
      expect(result.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
      expect(store.readWorkSessionSnapshot(subject.identity, 1).journal).toEqual(before.journal);
      const released = store.readWorkSessionSnapshot(subject.identity, 1);
      expect(suspendLocalWork(input)).toEqual(result);
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
      expect(() => suspendLocalWork({ ...input, userRequestPointer: 'fixture:foreign-replay' })).toThrow();
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
    } finally {
      Date.now = now;
      standaloneHostRead.mockRestore();
    }
  });
});

test('live declined-delivery lease still suspends through ordinary continuation', () => {
  const subject = declinedDeliveryFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = deliveryInput(subject, store),
      before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry) throw new Error('Fixture lease expiry missing');
    const now = Date.now;
    Date.now = () => Date.parse(expiry) - 1;

    try {
      const result = suspendLocalWork(input);
      expect(result.work?.lease).toBeNull();
      expect(result.work?.execution.phase).toBe('awaiting_followup');
      expect(store.readWorkSessionSnapshot(subject.identity, 1).journal).toEqual(before.journal);
      expect(suspendLocalWork(input)).toEqual(result);
    } finally {
      Date.now = now;
    }
  });
});

test('declined-delivery release refuses a journal revision advanced before commit', () => {
  const subject = declinedDeliveryFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = deliveryInput(subject, store),
      before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry || !before.journal) throw new Error('Fixture owner or journal missing');
    const apply = store.compareAndSwapHostState.bind(store);

    const commit = spyOn(store, 'compareAndSwapHostState').mockImplementationOnce((change) => {
      database
        .query(
          'UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .run(subject.f.workspace, subject.identity.work_id);

      return apply(change);
    });

    const now = Date.now;
    Date.now = () => Date.parse(expiry) + 1;

    try {
      expect(() => suspendLocalWork(input)).toThrow('session journal CAS changed');
      const after = store.readWorkSessionSnapshot(subject.identity, 1);
      expect(after.host).toEqual(before.host);
      expect(after.journal).toEqual({
        ...before.journal,
        version: { ...before.journal.version, revision: before.journal.version.revision + 1 },
      });
    } finally {
      Date.now = now;
      commit.mockRestore();
    }
  });
});

test.each(['unissued-sibling', 'foreign-scope', 'stale-cas'] as const)(
  'declined-delivery release refuses %s without effects',
  (kind) => {
    const subject = declinedDeliveryFixture();
    withDatabase(subject.f, (database) => {
      const store = new HostStateStore(database, subject.f.workspace),
        input = deliveryInput(subject, store);

      const before = store.readWorkSessionSnapshot(subject.identity, 1);

      const expiry = before.host.ledger?.tickets.find(
        (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
      )?.expires_at;

      if (!expiry) throw new Error('Fixture lease expiry missing');
      const now = Date.now;
      Date.now = () => Date.parse(expiry) + 1;

      try {
        let changed = input;

        if (kind === 'stale-cas')
          changed = {
            ...input,
            expectedWork: { ...input.expectedWork, revision: input.expectedWork.revision + 1 },
          };

        if (kind === 'unissued-sibling' || kind === 'foreign-scope') {
          const initialState = input.journal.state;
          const delivery = initialState.items[0]!;

          const items =
            kind === 'unissued-sibling'
              ? [
                  delivery,
                  {
                    ...delivery,
                    request: {
                      ...delivery.request,
                      action_id: canonicalJsonDigest({
                        fixture_only: true,
                        run: initialState.run_id,
                        stage: 'sibling',
                      }),
                    },
                    issue_id: null,
                    observation: null,
                  },
                ]
              : [{ ...delivery, request: { ...delivery.request, scope_digest: 'f'.repeat(64) } }];

          const state: MastraSessionLedgerState = { ...initialState, items };

          const version = {
            revision: input.journal.version.revision + 1,
            digest: canonicalJsonDigest(state),
          };

          database
            .query(
              'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
            )
            .run(
              version.revision,
              JSON.stringify(state) + '\n',
              version.digest,
              subject.f.workspace,
              subject.identity.work_id,
            );
          changed = { ...input, journal: { state, version, resume_status: 'blocked' } };
        }

        expect(() => suspendLocalWork(changed)).toThrow();
        const after = store.readWorkSessionSnapshot(subject.identity, 1);
        expect(after.host.work?.lease?.ticket_id).toBe(before.host.work?.lease?.ticket_id);
        expect(after.host.ledgerVersion).toEqual(before.host.ledgerVersion);
      } finally {
        Date.now = now;
      }
    });
  },
);
