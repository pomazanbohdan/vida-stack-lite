import { describe, expect, test, spyOn } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { openConfiguredMastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { type QuerySpyHandle, proxyForwardedValue } from './helpers/run-entrypoint-shared.ts';
import { createRecovery, withRecovery, type Recovery } from './helpers/run-entrypoint-unprepared-recovery-fixture.ts';
import { missingStorage, incomplete } from './helpers/run-entrypoint-unprepared-recovery-inspection.ts';
import * as cli from './helpers/run-entrypoint-unprepared-recovery-cli.ts';
import { binary, census, custody, observeDatabaseQuery } from './helpers/run-entrypoint-unprepared-recovery-engine.ts';
import { validateCoordinationLedgerV1 } from '../src/contracts/envelopes.ts';
import { parseJsonUnknown, requireRecord } from './helpers/run-entrypoint-test-support.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

function failDatabaseQueryRun(database: Database, matches: (sql: string) => boolean, message: string): QuerySpyHandle {
  const actualQuery: typeof database.query = database.query.bind(database);

  const failingQuery: typeof database.query = <Result, Bindings extends SQLQueryBindings | SQLQueryBindings[]>(
    sql: string,
  ): ReturnType<typeof actualQuery<Result, Bindings>> => {
    const statement = actualQuery<Result, Bindings>(sql);

    if (!matches(sql)) return statement;

    return new Proxy(statement, {
      get(target, property, receiver) {
        if (property === 'run')
          return () => {
            throw Error(message);
          };

        const forwardedValue: unknown = proxyForwardedValue(target, property, receiver);

        return forwardedValue;
      },
    });
  };

  return spyOn(database, 'query').mockImplementation(failingQuery);
}

function ledgerPayload(f: Recovery) {
  const row: unknown = f.db
    .query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='ledger'")
    .get();

  const payload = requireRecord(row, 'ledger database row').payload;

  if (!isStringValue(payload)) throw Error('ledger database payload is invalid');
  const ledger = requireRecord(parseJsonUnknown(payload), 'ledger payload');
  const validated = validateCoordinationLedgerV1(ledger);

  if (!validated.ok) throw Error('fixture coordination ledger is invalid');

  return ledger;
}

function blockRecovery(f: Recovery, fault: string) {
  if (fault === 'maintenance') {
    const digest = 'a'.repeat(64),
      fence = {
        schema: 'MaintenanceFence/v1',
        workspace_id: f.workspace,
        revision: 1,
        generation: 1,
        status: 'held',
        token_digest: digest,
        binding: {
          schema: 'MaintenanceFenceBinding/v1',
          project_ids: ['project'],
          operation_id: 'fixture-maintenance',
          manifest_digest: digest,
          request_digest: digest,
          bindings_digest: digest,
          closure_digest: digest,
          bundle_digest: digest,
        },
      };

    f.db
      .query('INSERT INTO agent_host_maintenance VALUES(?,?,?,?)')
      .run(f.workspace, 1, JSON.stringify(fence), canonicalJsonDigest(fence));
  } else {
    const ledger = ledgerPayload(f);
    const revision = ledger.revision;
    const nextSequence = ledger.next_sequence;
    const tickets = ledger.tickets;

    if (!isNumberValue(revision) || !isNumberValue(nextSequence) || !Array.isArray(tickets))
      throw Error('ledger publication fields are invalid');
    const ticket = requireRecord(tickets[0], 'ledger ticket');

    if (ticket.sequence !== 1) throw Error('ledger ticket sequence is invalid');
    ledger.revision = revision + 1;
    ledger.next_sequence = 3;
    ticket.sequence = 2;
    tickets.push({
      ...ticket,
      ticket_id: 'earlier-queue',
      thread_id: 'foreign-owner',
      sequence: 1,
      status: 'queued',
      claim_ids: [],
      active_resources: [],
      expires_at: null,
    });
    f.db
      .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE kind='ledger'")
      .run(revision + 1, JSON.stringify(ledger), canonicalJsonDigest(ledger));
  }

  const before = f.observed();
  expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow(
    fault === 'maintenance' ? /maintenance fence/ : /FIFO conflict/,
  );
  expect(f.observed()).toEqual(before);
}

describe('unprepared recovery', () => {
  test('public inspection observes missing Host storage without creating it', missingStorage);
  test('public inspection diagnoses incomplete preparation without changing retained state', () =>
    withRecovery(incomplete));
  test('read-only recovery refuses Host hard links before open and after close', cli.hardLinks);
  test('current registry descriptor and path metadata are resolved without changing recovery identity', () =>
    withRecovery((f) => {
      const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
      const currentConfig = readFileSync(configPath, 'utf8');

      const metadataChanged = currentConfig
        .replace(
          "  - project_id: 'project'\n    title: 'project'",
          "  - project_id: 'project'\n    title: 'Current recovery descriptor'",
        )
        .replace("    prefix: 'PROJECT'\n", "    prefix: 'RECOVERY'\n")
        .replace(
          '      research: docs/research\n      decisions: docs/decisions',
          '      research: docs/recovery-research\n      decisions: docs/recovery-decisions',
        );

      if (
        metadataChanged === currentConfig ||
        !metadataChanged.includes("title: 'Current recovery descriptor'") ||
        !metadataChanged.includes("    prefix: 'RECOVERY'\n") ||
        !metadataChanged.includes('      research: docs/recovery-research\n')
      )
        throw Error('current registry metadata fixture did not apply every intended change');
      writeFileSync(configPath, metadataChanged);

      const before = f.observed();
      const beforeWork = before.work.find((row) => row.identity.work_id === f.identity.work_id);

      if (!beforeWork?.state) throw Error('original recovery work state is missing');
      const request = f.store.inspectUnpreparedWorkRecovery(f.input);
      expect(f.observed()).toEqual(before);
      expect(request.identity).toEqual(f.identity);
      expect(request.originalWork.binding.project_ids).toEqual([...f.identity.project_ids]);

      const released = f.store.releaseUnpreparedWork(f.input, request);
      expect(released.work?.execution.status).toBe('suspended');
      expect(released.work?.lease).toBeNull();
      expect(released.work?.execution.run_id).toBe(beforeWork.state.execution.run_id);
    }));

  for (const [title, completed, expired] of [
    ['uncompleted fixture close retains its root', false, false],
    ['completed fixture close removes its root before the case deadline', true, false],
    ['expired case deadline retains a completed fixture root', true, true],
  ] as const)
    test(title, () => {
      const f = createRecovery(performance.now() + (expired ? -1 : 5000));

      if (completed) f.complete();
      f.close();
      expect(existsSync(f.root)).toBe(!completed || expired);
    });
  test('fixture close retains undefined body failure and native close cause in order', () => {
    const f = createRecovery();
    const closeError = new Error('injected native close after real close');
    const nativeClose = f.db.close.bind(f.db);

    const closeSpy = spyOn(f.db, 'close').mockImplementation(() => {
      nativeClose();
      throw closeError;
    });

    f.fail(undefined);
    let didThrow = false;
    let thrown: unknown;

    try {
      f.close();
    } catch (error) {
      didThrow = true;
      thrown = error;
    } finally {
      closeSpy.mockRestore();
    }

    expect(didThrow).toBe(true);
    expect(thrown).toBeInstanceOf(AggregateError);

    if (!(thrown instanceof AggregateError)) throw Error('fixture close did not preserve both failure causes');
    const causes: unknown[] = thrown.errors;
    expect(causes).toHaveLength(2);
    expect(causes[0]).toBe(undefined);
    expect(causes[1]).toBe(closeError);
    expect(existsSync(f.root)).toBe(true);
  });
  test('held maintenance and pending FIFO ownership deny even with matching versions', async () => {
    const deadlineAt = performance.now() + 5_000;

    for (const fault of ['maintenance', 'fifo']) await withRecovery((f) => blockRecovery(f, fault), deadlineAt);
  });
  test('failure between Work and Ledger publication rolls back and same request can retry', () =>
    withRecovery((f) => {
      const request = f.store.inspectUnpreparedWorkRecovery(f.input);
      const before = f.observed();
      let updates = 0;

      const spy = failDatabaseQueryRun(
        f.db,
        (sql) => sql.startsWith('UPDATE agent_host_state SET revision=') && ++updates === 2,
        'injected ledger publication failure',
      );

      try {
        expect(() => f.store.releaseUnpreparedWork(f.input, request)).toThrow(/injected ledger publication/);
      } finally {
        spy.mockRestore();
      }

      expect(f.observed()).toEqual(before);
      const retried = f.store.releaseUnpreparedWork(f.input, request);

      if (!retried.work) throw Error('retry work state is missing');
      expect(retried.work.execution.status).toBe('suspended');
      expect(retried.work.lease).toBeNull();
    }));
  test('read-only CLI exposes a retained request; release and lost-ack retry preserve original evidence', async () => {
    const started = performance.now();
    const deadlineAt = started + 8_000;

    const phase = (name: string) =>
      console.log(
        JSON.stringify({
          operation: 'unprepared-recovery-sequence',
          phase: name,
          elapsed_ms: performance.now() - started,
        }),
      );

    await withRecovery((f) => cli.release(f, phase), deadlineAt);
  }, 8000);
  test.each([
    ['created_at', '2026-02-31T00:00:00Z', 'unprepared recovery operation timestamp invalid'],
    ['decided_by', 'foreign-owner', 'unprepared recovery retry postcondition differs'],
    ['resources', ['execution:foreign'], 'unprepared recovery retry postcondition differs'],
  ] as const)('changed release %s denies exact retry without effects', (field, value, reason) =>
    withRecovery((f) => {
      const request = f.store.inspectUnpreparedWorkRecovery(f.input);
      f.store.releaseUnpreparedWork(f.input, request);

      const ledger = ledgerPayload(f);

      if (!Array.isArray(ledger.operations)) throw Error('fixture coordination ledger is invalid');

      const operation = ledger.operations
        .map((item) => requireRecord(item, 'ledger operation'))
        .find((item) => item.kind === 'release' && item.ticket_id === request.originalTicket.ticket_id);

      if (!operation) throw Error('release operation is missing');
      operation[field] = value;
      f.db
        .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
        .run(JSON.stringify(ledger), canonicalJsonDigest(ledger));
      f.reopen();
      const before = f.observed();
      expect(() => f.store.releaseUnpreparedWork(f.input, request)).toThrow(reason);

      if (field === 'decided_by') {
        let reads = 0;

        const changingCaller = {
          ...f.input,
          get operatorHandle() {
            reads += 1;

            return reads === 3 ? 'foreign-owner' : request.operatorHandle;
          },
        };

        expect(() => f.store.releaseUnpreparedWork(changingCaller, request)).toThrow(reason);
      }

      expect(f.observed()).toEqual(before);
    }),
  );
  test.each([
    ['project', 'project identity'],
    ['integration', 'integration identity'],
    ['storage', 'storage root'],
  ] as const)('retained apply rejects current selected %s drift (%s) without effects', async (fault) => {
    await withRecovery((f) => cli.drift(f, fault));
  });
  test('stale Work Ledger maintenance and foreign caller deny without changes', () =>
    withRecovery((f) => {
      const request = f.store.inspectUnpreparedWorkRecovery(f.input),
        before = f.observed();

      for (const change of [
        { expectedWork: { ...request.expectedWork, revision: 99 } },
        { expectedLedger: { ...request.expectedLedger, revision: 99 } },
        { expectedMaintenanceGeneration: 99 },
        { operatorHandle: 'foreign' },
        { attempt: 2 },
      ]) {
        expect(() => f.store.releaseUnpreparedWork(f.input, { ...request, ...change })).toThrow();
        expect(f.observed()).toEqual(before);
      }

      expect(() => f.store.inspectUnpreparedWorkRecovery({ ...f.input, operatorHandle: 'foreign' })).toThrow(
        /same-owner/,
      );
      expect(f.observed()).toEqual(before);
    }));
  test.each([
    ['missing', 'missing engine database'],
    ['journal', 'retained session journal row'],
    ['base', 'surviving base snapshot'],
    ['alias', 'unknown alias snapshot'],
    ['malformed', 'malformed snapshot'],
    ['correction', 'corrective recovery row'],
  ] as const)('%s (%s) denies inspection with custody intact', (fault) => {
    return withRecovery((f) => custody(f, fault));
  });
  test.each(['unrelated', 'same-run', 'same-work', 'malformed', 'null', 'json5'])(
    'binary snapshot %s preserves absence controls and engine custody',

    (fault: string) => withRecovery((f) => binary(f, fault)),
  );

  for (const [title, decoded] of [
    ['oversized engine snapshots deny before any payload census fetch', false],
    ['decoded JSONB census bytes deny before fetching payloads even when storage fits', true],
  ] as const)
    test(title, () => withRecovery((f) => census(f, decoded)));
  test('pending and UNKNOWN producer markers block recovery and remain untouched', async () => {
    const deadlineAt = performance.now() + 5_000;

    for (const status of ['reserved', 'commit_unknown']) {
      await withRecovery((f) => {
        const marker = {
          schema: 'OperationReservation/v1',
          store_id: 'vida-session-producers',
          operation_key: 'b'.repeat(64),
          request_digest: 'c'.repeat(64),
          revision: 1,
          fencing_token: randomUUID(),
          status,
          created_at: new Date().toISOString(),
        };

        if (status === 'commit_unknown') Object.assign(marker, { terminal_revision: 2 });

        const generation = randomUUID();
        f.db.query('INSERT INTO agent_host_governance_stores VALUES(?,?,?,?)').run(
          f.workspace,
          marker.store_id,
          generation,
          canonicalJsonDigest({
            workspace_id: f.workspace,
            store_id: marker.store_id,
            kind: 'store',
            record_key: generation,
            revision: 1,
            payload: null,
          }),
        );
        f.db.query('INSERT INTO agent_host_governance VALUES(?,?,?,?,?,?,?)').run(
          f.workspace,
          marker.store_id,
          'operation',
          marker.operation_key,
          status === 'reserved' ? 1 : 2,
          JSON.stringify(marker),
          canonicalJsonDigest({
            workspace_id: f.workspace,
            store_id: marker.store_id,
            kind: 'operation',
            record_key: marker.operation_key,
            revision: status === 'reserved' ? 1 : 2,
            payload: marker,
          }),
        );
        const before = f.observed();
        expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow(/pending or unknown/);
        expect(f.observed()).toEqual(before);
      }, deadlineAt);
    }
  });
  test("producer reservation cannot race recovery apply's Host-state writer fence", () =>
    withRecovery((f) => {
      let peer: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;
      let spy: QuerySpyHandle | undefined;

      try {
        const request = f.store.inspectUnpreparedWorkRecovery(f.input);
        peer = openConfiguredMastraSessionLedger(f.root);
        const activePeer = peer;
        const originalRunId = request.originalWork.execution.run_id;

        if (!originalRunId) throw Error('recovery run identity is missing');
        let attempted = false;
        spy = observeDatabaseQuery(f.db, (sql) => {
          if (sql.startsWith('SELECT workspace_id,kind,id,revision,digest,') && !attempted) {
            attempted = true;
            expect(f.db.inTransaction).toBe(true);
            expect(() =>
              activePeer.beginSessionProducer({
                projectIds: ['project'],
                selection: {
                  team: 'default-development',
                  kind: 'task',
                  intent: 'task_execution',
                  project: 'project',
                  risk_flags: [],
                  labels: [],
                },
                context: f.context,
                workflowId: 'task_execution',
                runId: originalRunId,
                phase: 'start',
              }),
            ).toThrow(/locked|busy/i);
          }
        });
        f.store.releaseUnpreparedWork(f.input, request);
        expect(attempted).toBe(true);
        expect(f.observed().governance).toEqual([]);
        spy.mockRestore();
        spy = undefined;
        peer.close();
        peer = undefined;
      } finally {
        spy?.mockRestore();
        peer?.close();
      }
    }));
});
