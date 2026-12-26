import { expect, spyOn } from 'bun:test';
import { Database, type SQLQueryBindings, type Statement } from 'bun:sqlite';
import { observeWorkStateSchemaCompiles } from './ajv-compile-observer.ts';
import { type CoordinationLedger, type WorkIdentity, type WorkState } from '../../src/host-state.ts';
import { boundedSpawnSync } from '../../bin/bun.ts';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { inspectLocalSession } from '../../src/orchestration/inspect-local-session.ts';
import { coordinationLedgerDigest, validateCoordinationLedgerV1 } from '../../src/contracts/envelopes.ts';
import { createAutomaticWorkAdmissionFixture } from './automatic-work-admission-fixture.ts';
import { configuredTestContext } from '.././configured-context.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isUnknownCallable, proxyForwardedValue, requireTypedFunction } from './run-entrypoint-shared.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import { isFunctionValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';

function isBoundedSpawnResult(value: unknown): value is ReturnType<typeof boundedSpawnSync> {
  return isRecord(value) && 'status' in value && 'stdout' in value && 'stderr' in value;
}

function isDatabaseStatementFor<RowType, ParamsType extends SQLQueryBindings | SQLQueryBindings[]>(
  value: unknown,
): value is Statement<RowType, ParamsType extends unknown[] ? ParamsType : [ParamsType]> {
  return isRecord(value) && isFunctionValue(value.get) && isFunctionValue(value.run) && isFunctionValue(value.all);
}

function isInspectLocalSessionModule(
  value: unknown,
): value is typeof import('../../src/orchestration/inspect-local-session.ts') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'inspectLocalSession' in value &&
    isFunctionValue(value.inspectLocalSession)
  );
}

type InspectionInput = Parameters<typeof inspectLocalSession>[0];

type InspectionResult = ReturnType<typeof inspectLocalSession>;

function snapshotDiagnosis(
  { journal_version, work_version, ledger_version }: InspectionResult,
  reason: 'persisted_snapshot' | 'expired_lease' | 'pending_observation',
) {
  return {
    reason,
    evidence: { journal_version, work_version, ledger_version },
    advisory_routes: [],
    rights_granted: false,
  };
}

function expectAbsentSession(database: Database, input: InspectionInput) {
  const emptyInspection = inspectLocalSession(input);
  expect(emptyInspection).toMatchObject({
    status: 'inspected',
    recovery_required: false,
    pending_actions: [],
    journal_version: null,
    work_version: null,
    ledger_version: null,
    diagnosis: {
      reason: 'session_absent',
      evidence: { journal_version: null, work_version: null, ledger_version: null },
      advisory_routes: [],
      rights_granted: false,
    },
  });
  expect(database.query('SELECT * FROM agent_host_mastra_session_ledger').all()).toEqual([]);
  expect(database.query('SELECT * FROM agent_host_state').all()).toEqual([]);
}

const checkAbsentSession = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-readonly-inspection-'));

  if (!path.resolve(root).startsWith(path.resolve(tmpdir(), 'vida-readonly-inspection-')))
    throw Error('owned inspection fixture cleanup target differs');
  const { config } = configuredTestContext();
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const file = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
  mkdirSync(path.dirname(file), { recursive: true });
  const database = new Database(file);

  try {
    database.exec(
      'CREATE TABLE agent_host_state (workspace_id TEXT,kind TEXT,id TEXT,revision INTEGER,payload TEXT,digest TEXT)',
    );
    database.exec(
      'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT,work_id TEXT,attempt INTEGER,revision INTEGER,payload TEXT,digest TEXT)',
    );

    const input = {
      repositoryRoot: root,
      config,
      projectIds: ['agent'],
      integrationsDigest: 'a'.repeat(64),
      workId: 'fixture-inspection',
      attempt: 1,
    };

    expectAbsentSession(database, input);

    const journalRows = () => database.query('SELECT * FROM agent_host_mastra_session_ledger').all();

    const state = {
      schema: 'MastraSessionLedger/v1',
      workspace_id: workspaceId,
      work_id: input.workId,
      attempt: 1,
      items: [
        {
          issue_id: 'retained-issue',
          observation: null,
          request: { action_id: 'retained-action', stage_id: 'review' },
        },
      ],
    };

    const saveJournal = <T>(value: T) => {
      database.exec('DELETE FROM agent_host_mastra_session_ledger');
      database
        .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
        .run(workspaceId, input.workId, 1, 1, JSON.stringify(value), canonicalJsonDigest(value));
    };

    saveJournal(state);
    const before = journalRows();
    const pendingInspection = inspectLocalSession(input);
    expect(pendingInspection).toMatchObject({
      status: 'inspected',
      recovery_required: true,
      pending_actions: [{ action_id: 'retained-action', issue_id: 'retained-issue', stage_id: 'review' }],
      diagnosis: snapshotDiagnosis(pendingInspection, 'pending_observation'),
    });
    expect(journalRows()).toEqual(before);

    for (const candidate of [
      null,
      { ...state, items: [null] },
      { ...state, items: [{ ...state.items[0], request: { action_id: 1, stage_id: 'review' } }] },
    ]) {
      saveJournal(candidate);
      const retained = journalRows();
      expect(() => inspectLocalSession(input)).toThrow(/local session inspection/);
      expect(journalRows()).toEqual(retained);
    }

    saveJournal(state);

    const workKey = JSON.stringify([
      config.repository.repository_id,
      input.projectIds,
      input.integrationsDigest,
      input.workId,
    ]);

    database
      .query('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
      .run(workspaceId, 'work', workKey, 1, 'null', canonicalJsonDigest(null));
    expect(() => inspectLocalSession(input)).toThrow(/work identity/);
    database.exec('DELETE FROM agent_host_state');
    database
      .query('INSERT INTO agent_host_state VALUES(?,?,?,?,?,?)')
      .run(workspaceId, 'ledger', 'shared', 1, '{}', canonicalJsonDigest({}));
    expect(() => inspectLocalSession(input)).toThrow(/coordination ledger/);
  } finally {
    database.close(true);
    rmSync(root, { recursive: true, force: true });
  }
};

type InspectionRow = { revision: number; payload: string; digest: string };

function readInspectionJournal(database: Database, workspaceId: string, workId: string) {
  return database
    .query<InspectionRow, [string, string, number]>(
      'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
    )
    .get(workspaceId, workId, 1);
}

function snapshotWriter(writerDatabase: Database, workspaceId: string, workId: string) {
  const readLedger = () =>
    writerDatabase
      .query<InspectionRow, [string]>(
        "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
      )
      .get(workspaceId);

  const readJournal = () => readInspectionJournal(writerDatabase, workspaceId, workId);

  const updateLedger = (next: CoordinationLedger, payload: string, before: InspectionRow) =>
    writerDatabase
      .query(
        "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND digest=?",
      )
      .run(next.revision, payload, coordinationLedgerDigest(next), workspaceId, before.revision, before.digest);

  function commit(workKey: string, currentWork: WorkState, currentLedger: CoordinationLedger) {
    const currentWorkRow = writerDatabase
        .query<InspectionRow, [string, string]>(
          "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work' AND id=?",
        )
        .get(workspaceId, workKey),
      currentLedgerRow = readLedger(),
      currentJournalRow = readJournal();

    if (!currentWorkRow || !currentLedgerRow || !currentJournalRow)
      throw Error('inspection snapshot writer is missing a valid persisted row');

    const nextWork: WorkState = {
        ...currentWork,
        revision: currentWork.revision + 1,
        lifecycle: {
          ...currentWork.lifecycle,
          revision: currentWork.lifecycle.revision + 1,
          next_action: 'Inspect the newly committed Host snapshot.',
        },
      },
      nextLedger: CoordinationLedger = { ...currentLedger, revision: currentLedger.revision + 1 };

    const tx = writerDatabase.transaction(() => {
      const workUpdate = writerDatabase
        .query(
          "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=?",
        )
        .run(
          nextWork.revision,
          canonicalJson(nextWork),
          canonicalJsonDigest(nextWork),
          workspaceId,
          workKey,
          currentWorkRow.revision,
          currentWorkRow.digest,
        );

      const ledgerUpdate = updateLedger(nextLedger, canonicalJson(nextLedger), currentLedgerRow);

      const journalUpdate = writerDatabase
        .query(
          'UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
        )
        .run(workspaceId, workId, 1, currentJournalRow.revision, currentJournalRow.digest);

      if (workUpdate.changes !== 1 || ledgerUpdate.changes !== 1 || journalUpdate.changes !== 1)
        throw Error('inspection snapshot writer CAS did not update all three rows');
    });

    tx.immediate();
  }

  function expireLease(admittedWork: WorkState) {
    const lease = admittedWork.lease;

    if (!lease) throw Error('inspection expiry fixture has no admitted lease');

    const currentLedgerRow = readLedger();

    if (!currentLedgerRow) throw Error('inspection expiry fixture has no persisted ledger');
    const parsedLedger: unknown = JSON.parse(currentLedgerRow.payload);
    const currentLedgerResult = validateCoordinationLedgerV1(parsedLedger);

    if (!currentLedgerResult.ok) throw Error('inspection expiry fixture current ledger is invalid');
    const currentLedger = currentLedgerResult.ledger;
    const expiredAt = new Date(Date.now() - 60_000).toISOString();

    const expiredLedger: CoordinationLedger = {
      ...currentLedger,
      revision: currentLedger.revision + 1,
      tickets: currentLedger.tickets.map((ticket) =>
        ticket.ticket_id === lease.ticket_id ? { ...ticket, expires_at: expiredAt } : ticket,
      ),
      claims: currentLedger.claims.map((claim) =>
        claim.ticket_id === lease.ticket_id && claim.status === 'active'
          ? { ...claim, lease_expires_at: expiredAt }
          : claim,
      ),
    };

    const validatedExpiredLedger = validateCoordinationLedgerV1(expiredLedger);

    if (
      !validatedExpiredLedger.ok ||
      !expiredLedger.tickets.some(
        (ticket) => ticket.ticket_id === lease.ticket_id && ticket.expires_at === expiredAt,
      ) ||
      !expiredLedger.claims.some(
        (claim) =>
          claim.ticket_id === lease.ticket_id && claim.status === 'active' && claim.lease_expires_at === expiredAt,
      )
    )
      throw Error('inspection expiry ledger fixture is invalid');

    const expiredLedgerUpdate = updateLedger(expiredLedger, JSON.stringify(expiredLedger), currentLedgerRow);

    if (expiredLedgerUpdate.changes !== 1) throw Error('inspection expiry ledger fixture CAS failed');
  }

  function markPending() {
    const journalRow = readJournal();

    if (!journalRow) throw Error('inspection priority fixture has no persisted journal');
    const parsedJournal: unknown = JSON.parse(journalRow.payload);

    if (!isPlainRecord(parsedJournal)) throw Error('inspection priority fixture journal is invalid');
    const journal = parsedJournal;
    journal.items = [
      {
        issue_id: 'inspection-pending-issue',
        observation: null,
        request: { action_id: 'inspection-pending-action', stage_id: 'review' },
      },
    ];

    const pendingJournalUpdate = writerDatabase
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
      )
      .run(
        journalRow.revision + 1,
        JSON.stringify(journal),
        canonicalJsonDigest(journal),
        workspaceId,
        workId,
        1,
        journalRow.revision,
        journalRow.digest,
      );

    if (pendingJournalUpdate.changes !== 1) throw Error('inspection priority journal fixture CAS failed');
  }

  return { commit, expireLease, markPending };
}

function inspectDuringCommit(input: InspectionInput, commitNextSnapshot: () => void) {
  let barrierReached = false,
    mutationQueries = 0;

  const originalQuery: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'query')?.value;

  requireTypedFunction<Database['query']>(originalQuery, 'SQLite query method is unavailable');

  const observedQuery = function <RowType, ParamsType extends SQLQueryBindings | SQLQueryBindings[]>(
    this: Database,
    sql: string,
    ..._params: ParamsType extends unknown[] ? ParamsType : [ParamsType]
  ): Statement<RowType, ParamsType extends unknown[] ? ParamsType : [ParamsType]> {
    const queryValue: unknown = originalQuery;

    if (!isUnknownCallable(queryValue)) throw Error('SQLite query method is unavailable');
    const statementValue: unknown = queryValue.call(this, sql);

    if (!isDatabaseStatementFor<RowType, ParamsType>(statementValue))
      throw Error('SQLite query did not return a statement');
    const statement: Statement<RowType, ParamsType extends unknown[] ? ParamsType : [ParamsType]> = statementValue;

    if (/^\s*(?:UPDATE|INSERT|DELETE|REPLACE)\b/iu.test(sql)) mutationQueries += 1;

    if (
      barrierReached ||
      !/^\s*SELECT\s+revision\s*,\s*payload\s*,\s*digest\s+FROM\s+agent_host_mastra_session_ledger\b/iu.test(sql)
    )
      return statement;

    return new Proxy(statement, {
      get(target, property) {
        const value: unknown = proxyForwardedValue(target, property, target);

        if (!isUnknownCallable(value)) return value;

        return (...args: unknown[]) => {
          const row: unknown = value.call(target, ...args);

          if (property === 'get' && !barrierReached) {
            barrierReached = true;
            commitNextSnapshot();
          }

          return row;
        };
      },
    });
  };

  const querySpy = spyOn(Database.prototype, 'query').mockImplementation(observedQuery);

  let duringCommit: ReturnType<typeof inspectLocalSession>;

  try {
    duringCommit = inspectLocalSession(input);
  } finally {
    querySpy.mockRestore();
  }

  expect(barrierReached).toBe(true);
  expect(mutationQueries).toBe(3);

  return duringCommit;
}

function admitInspectionSnapshot(fixture: ReturnType<typeof createAutomaticWorkAdmissionFixture>) {
  const workId = 'inspection-snapshot-' + randomUUID().slice(0, 8),
    admitted = fixture.admit(fixture.prepare(workId, 'user:inspection-snapshot')),
    admittedWork = admitted.host.work,
    admittedLedger = admitted.host.ledger;

  if (!admittedWork || !admittedLedger || !admitted.host.workVersion || !admitted.host.ledgerVersion)
    throw Error('inspection snapshot fixture did not admit complete Host state');

  const identity: WorkIdentity = {
      repository_id: admittedWork.binding.repository_id,
      project_ids: [...admittedWork.binding.project_ids],
      integrations_digest: admittedWork.binding.integrations_digest,
      work_id: workId,
    },
    input = {
      repositoryRoot: fixture.root,
      config: fixture.config,
      projectIds: identity.project_ids,
      integrationsDigest: identity.integrations_digest,
      workId,
      attempt: 1,
    };

  return { workId, admittedWork, admittedLedger, identity, input };
}

const checkConsistentSession = async () => {
  const deadline = performance.now() + 5_000;
  const fixture = createAutomaticWorkAdmissionFixture(false, true);
  const databaseFile = path.join(fixture.root, fixture.config.control.work_root, 'session-handoff.v1.sqlite');
  let writerDatabase: Database | undefined;
  const errors: unknown[] = [];

  try {
    const { workId, admittedWork, admittedLedger, identity, input } = admitInspectionSnapshot(fixture);
    const compilation = observeWorkStateSchemaCompiles();
    let initialInspection: ReturnType<typeof inspectLocalSession>;

    try {
      // Admission already used the shared schema. A fresh inspection module
      // must reuse it, including during its first actual persisted read.
      const freshValue: unknown = await import(
        `../../src/orchestration/inspect-local-session.ts?shared=${randomUUID()}`
      );

      if (!isInspectLocalSessionModule(freshValue)) throw Error('fresh inspection module is unavailable');
      const fresh = freshValue;

      initialInspection = fresh.inspectLocalSession(input);
      expect(compilation.schemas).toHaveLength(0);
    } finally {
      compilation.restore();
    }

    expect(initialInspection.status).toBe('inspected');

    fixture.database.exec('PRAGMA journal_mode=WAL');
    writerDatabase = new Database(databaseFile, { strict: true });

    const workKey = JSON.stringify([
      identity.repository_id,
      identity.project_ids,
      identity.integrations_digest,
      identity.work_id,
    ]);

    const writer = snapshotWriter(writerDatabase, fixture.store.workspaceId, workId);
    const duringCommit = inspectDuringCommit(input, () => writer.commit(workKey, admittedWork, admittedLedger));
    expect(duringCommit.work_version).toEqual(initialInspection.work_version);
    expect(duringCommit.ledger_version).toEqual(initialInspection.ledger_version);
    expect(duringCommit.journal_version).toEqual(initialInspection.journal_version);
    expect(duringCommit).toMatchObject({ diagnosis: snapshotDiagnosis(duringCommit, 'persisted_snapshot') });
    expect(duringCommit.lifecycle_phase).toBe(initialInspection.lifecycle_phase);

    const hostRows = () =>
      fixture.database
        .query('SELECT kind,id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? ORDER BY kind,id')
        .all(fixture.store.workspaceId);

    const journalRow = () => readInspectionJournal(fixture.database, fixture.store.workspaceId, workId);
    const afterCommitRows = hostRows();
    const afterCommitJournal = journalRow();

    const nextInspection = inspectLocalSession(input);
    expect(nextInspection.work_version?.revision).toBe((initialInspection.work_version?.revision ?? 0) + 1);
    expect(nextInspection.ledger_version?.revision).toBe((initialInspection.ledger_version?.revision ?? 0) + 1);
    expect(nextInspection.journal_version?.revision).toBe((initialInspection.journal_version?.revision ?? 0) + 1);
    expect(nextInspection).toMatchObject({ diagnosis: snapshotDiagnosis(nextInspection, 'persisted_snapshot') });
    expect(nextInspection.lifecycle_phase).toBe(initialInspection.lifecycle_phase);
    expect(hostRows()).toEqual(afterCommitRows);
    expect(journalRow()).toEqual(afterCommitJournal);

    const inspectionRows = () => ({ host: hostRows(), journal: journalRow() });
    writer.expireLease(admittedWork);
    const beforeExpiredInspection = inspectionRows();
    const expiredInspection = inspectLocalSession(input);
    expect(expiredInspection).toMatchObject({ diagnosis: snapshotDiagnosis(expiredInspection, 'expired_lease') });
    expect(inspectionRows()).toEqual(beforeExpiredInspection);

    writer.markPending();
    const beforePendingInspection = inspectionRows();
    const pendingInspection = inspectLocalSession(input);
    expect(pendingInspection).toMatchObject({ diagnosis: snapshotDiagnosis(pendingInspection, 'pending_observation') });
    expect(inspectionRows()).toEqual(beforePendingInspection);
    expect(performance.now()).toBeLessThan(deadline);
  } catch (error) {
    errors.push(error);
  }

  try {
    writerDatabase?.close(true);
  } catch (error) {
    errors.push(error);
  }

  try {
    fixture.close({ retainRoot: errors.length > 0 || performance.now() >= deadline });
  } catch (error) {
    errors.push(error);
  }

  if (errors.length === 1) throw errors[0];

  if (errors.length > 1) throw new AggregateError(errors, 'Snapshot inspection and cleanup failed');
};

export { checkAbsentSession, checkConsistentSession, isBoundedSpawnResult };
