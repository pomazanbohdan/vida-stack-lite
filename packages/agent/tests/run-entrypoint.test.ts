import assert from 'node:assert/strict';
import { recoverFailedPrewriterOwner } from '../bin/recover-failed-prewriter-owner.ts';
import { afterAll, beforeAll, describe, expect, mock, test, spyOn } from 'bun:test';
import { Database, type SQLQueryBindings, type Statement } from 'bun:sqlite';
import { acquireStorageReadAdmission } from '../src/config/storage-read-admission.ts';
import { documentationPolicyTransitionFence } from '../src/documentation/policy-transition.ts';
import { sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { observeWorkStateSchemaCompiles } from './helpers/ajv-compile-observer.ts';
import {
  inspectHostWorkspaceDatabase,
  type CoordinationLedger,
  type StateVersion,
  type WorkIdentity,
  type WorkState,
} from '../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../src/orchestration/persistent-session-handoff.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import type { SessionBridgeRequest } from '../src/orchestration/mastra-session-bridge-contract.ts';
import { boundedSpawnSync, executionBudget, pinnedEnvironment } from '../bin/bun.ts';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  cpSync,
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  readdirSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  addObservationForAction,
  assertReadonlyReleaseObservedFrontier,
  advanceCutoff,
  checkedDirectory,
  compareStrings,
  describeIssuedAction,
  forwardUpdateAuthority,
  historicalConfiguredContexts,
  historicalReleaseInspection,
  isActiveRuntimeSelectorRecord,
  isHistoricalRunHistory,
  isPacketOnlyDevelopmentStage,
  isResearchSourceReference,
  isReadonlyReleasePlan,
  markUncertainResearchStatus,
  parseReadonlyReleaseArray,
  pathExists,
  recordField,
  repairAuthority,
  requireNoCompletedReadonlyRelease,
  requireHistoricalItem,
  requireOneReadonlyReleaseMatch,
  requireRecoveryOperation,
  readonlyReleaseThreadId,
  run,
  isHistoricalScopedSnapshot,
  writeDurable,
} from '../bin/run.ts';
import { runSpecialModeOptions } from '../bin/run-cli-options.ts';
import { inspectLocalSession } from '../src/orchestration/inspect-local-session.ts';
import type { RuntimeInitializationReceipt } from '../src/config/initialization-record.js';
import { parseForwardJournal } from '../src/documentation/forward-journal.ts';
import { executeDocumentationClearFromWork } from '../src/documentation/clear.ts';
import { preparedFixture } from './helpers/documentation-policy-fixture.ts';
import { coordinationLedgerDigest, validateCoordinationLedgerV1 } from '../src/contracts/envelopes.ts';
import type { AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import type { SessionAgentAction } from '../src/orchestration/session-handoff.ts';
import type { SessionHandoffContext } from '../src/orchestration/session-handoff.ts';
import type { SessionBridgeObservation } from '../src/orchestration/mastra-session-bridge-contract.ts';
import type { DeliveredWorkContinuationRequest } from '../src/orchestration/delivered-work-continuation.ts';
import { Console } from 'node:console';
import { Writable } from 'node:stream';
import {
  createAutomaticWorkAdmissionFixture,
  withAutomaticWorkAdmissionCase,
} from './helpers/automatic-work-admission-fixture.ts';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from './helpers/failed-final-correction-fixture.ts';
import { configuredTestContext } from './configured-context.ts';
import {
  parseJsonUnknown,
  parseTestRunPayload,
  requireIssuedActions,
  requireNextActions,
  requireRecord,
  requireStateVersion,
} from './helpers/run-entrypoint-test-support.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import {
  type ActiveSelectorState,
  common,
  createFixture,
  invoke,
  isUnknownCallable,
  launcher,
  ownedMutationFixture,
  packageRoot,
  proxyForwardedValue,
  record,
  repositoryRoot,
  requireTypedFunction,
  runSuccessfully,
  setupFixture,
  snapshotAuthorityFixture,
  teardownFixture,
} from './helpers/run-entrypoint-shared.ts';
import type { QuerySpyHandle } from './helpers/run-entrypoint-shared.ts';

setupFixture();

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
): value is typeof import('../src/orchestration/inspect-local-session.ts') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'inspectLocalSession' in value &&
    isFunctionValue(value.inspectLocalSession)
  );
}

function isReconcileArtifactsModule(value: unknown): value is typeof import('../bin/reconcile-artifacts.ts') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'runReconcileArtifacts' in value &&
    isFunctionValue(value.runReconcileArtifacts)
  );
}

// Bun updates imported module namespaces when a module mock is registered.
const originalFs = Object.freeze({ ...fs });

test('readonly local inspection validates decoded rows and retains uncertain journal custody without writes', () => {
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

    const saveJournal = (value: unknown) => {
      database.exec('DELETE FROM agent_host_mastra_session_ledger');
      database
        .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
        .run(workspaceId, input.workId, 1, 1, JSON.stringify(value), canonicalJsonDigest(value));
    };

    saveJournal(state);
    const before = database.query('SELECT * FROM agent_host_mastra_session_ledger').all();
    const pendingInspection = inspectLocalSession(input);
    expect(pendingInspection).toMatchObject({
      status: 'inspected',
      recovery_required: true,
      pending_actions: [{ action_id: 'retained-action', issue_id: 'retained-issue', stage_id: 'review' }],
      diagnosis: {
        reason: 'pending_observation',
        evidence: {
          journal_version: pendingInspection.journal_version,
          work_version: pendingInspection.work_version,
          ledger_version: pendingInspection.ledger_version,
        },
        advisory_routes: [],
        rights_granted: false,
      },
    });
    expect(database.query('SELECT * FROM agent_host_mastra_session_ledger').all()).toEqual(before);

    for (const candidate of [
      null,
      { ...state, items: [null] },
      { ...state, items: [{ ...state.items[0], request: { action_id: 1, stage_id: 'review' } }] },
    ]) {
      saveJournal(candidate);
      const retained = database.query('SELECT * FROM agent_host_mastra_session_ledger').all();
      expect(() => inspectLocalSession(input)).toThrow(/local session inspection/);
      expect(database.query('SELECT * FROM agent_host_mastra_session_ledger').all()).toEqual(retained);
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
});

test('readonly local inspection keeps Work, Ledger and Journal on one committed snapshot', async () => {
  const deadline = performance.now() + 5_000;
  const fixture = createAutomaticWorkAdmissionFixture(false, true);
  const databaseFile = path.join(fixture.root, fixture.config.control.work_root, 'session-handoff.v1.sqlite');
  let writerDatabase: Database | undefined;
  const errors: unknown[] = [];

  try {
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

    const compilation = observeWorkStateSchemaCompiles();
    let initialInspection: ReturnType<typeof inspectLocalSession>;

    try {
      // Admission already used the shared schema. A fresh inspection module
      // must reuse it, including during its first actual persisted read.
      const freshValue: unknown = await import(`../src/orchestration/inspect-local-session.ts?shared=${randomUUID()}`);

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

    let barrierReached = false,
      mutationQueries = 0;

    const commitNextSnapshot = () => {
      const currentWorkRow = writerDatabase!
          .query<{ revision: number; payload: string; digest: string }, [string, string]>(
            "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work' AND id=?",
          )
          .get(fixture.store.workspaceId, workKey),
        currentLedgerRow = writerDatabase!
          .query<{ revision: number; payload: string; digest: string }, [string]>(
            "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
          )
          .get(fixture.store.workspaceId),
        currentJournalRow = writerDatabase!
          .query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
            'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
          )
          .get(fixture.store.workspaceId, workId, 1);

      if (!currentWorkRow || !currentLedgerRow || !currentJournalRow)
        throw Error('inspection snapshot writer is missing a valid persisted row');

      const currentWork = admittedWork,
        currentLedger = admittedLedger,
        nextWork: WorkState = {
          ...currentWork,
          revision: currentWork.revision + 1,
          lifecycle: {
            ...currentWork.lifecycle,
            revision: currentWork.lifecycle.revision + 1,
            next_action: 'Inspect the newly committed Host snapshot.',
          },
        },
        nextLedger: CoordinationLedger = { ...currentLedger, revision: currentLedger.revision + 1 };

      const tx = writerDatabase!.transaction(() => {
        const workUpdate = writerDatabase!
          .query(
            "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=?",
          )
          .run(
            nextWork.revision,
            canonicalJson(nextWork),
            canonicalJsonDigest(nextWork),
            fixture.store.workspaceId,
            workKey,
            currentWorkRow.revision,
            currentWorkRow.digest,
          );

        const ledgerUpdate = writerDatabase!
          .query(
            "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND digest=?",
          )
          .run(
            nextLedger.revision,
            canonicalJson(nextLedger),
            coordinationLedgerDigest(nextLedger),
            fixture.store.workspaceId,
            currentLedgerRow.revision,
            currentLedgerRow.digest,
          );

        const journalUpdate = writerDatabase!
          .query(
            'UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
          )
          .run(fixture.store.workspaceId, workId, 1, currentJournalRow.revision, currentJournalRow.digest);

        if (workUpdate.changes !== 1 || ledgerUpdate.changes !== 1 || journalUpdate.changes !== 1)
          throw Error('inspection snapshot writer CAS did not update all three rows');
      });

      tx.immediate();
    };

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
    expect(duringCommit.work_version).toEqual(initialInspection.work_version);
    expect(duringCommit.ledger_version).toEqual(initialInspection.ledger_version);
    expect(duringCommit.journal_version).toEqual(initialInspection.journal_version);
    expect(duringCommit).toMatchObject({
      diagnosis: {
        reason: 'persisted_snapshot',
        evidence: {
          journal_version: duringCommit.journal_version,
          work_version: duringCommit.work_version,
          ledger_version: duringCommit.ledger_version,
        },
        advisory_routes: [],
        rights_granted: false,
      },
    });
    expect(duringCommit.lifecycle_phase).toBe(initialInspection.lifecycle_phase);

    const afterCommitRows = fixture.database
      .query('SELECT kind,id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? ORDER BY kind,id')
      .all(fixture.store.workspaceId);

    const afterCommitJournal = fixture.database
      .query(
        'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .get(fixture.store.workspaceId, workId, 1);

    const nextInspection = inspectLocalSession(input);
    expect(nextInspection.work_version?.revision).toBe((initialInspection.work_version?.revision ?? 0) + 1);
    expect(nextInspection.ledger_version?.revision).toBe((initialInspection.ledger_version?.revision ?? 0) + 1);
    expect(nextInspection.journal_version?.revision).toBe((initialInspection.journal_version?.revision ?? 0) + 1);
    expect(nextInspection).toMatchObject({
      diagnosis: {
        reason: 'persisted_snapshot',
        evidence: {
          journal_version: nextInspection.journal_version,
          work_version: nextInspection.work_version,
          ledger_version: nextInspection.ledger_version,
        },
        advisory_routes: [],
        rights_granted: false,
      },
    });
    expect(nextInspection.lifecycle_phase).toBe(initialInspection.lifecycle_phase);
    expect(
      fixture.database
        .query('SELECT kind,id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? ORDER BY kind,id')
        .all(fixture.store.workspaceId),
    ).toEqual(afterCommitRows);
    expect(
      fixture.database
        .query(
          'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        )
        .get(fixture.store.workspaceId, workId, 1),
    ).toEqual(afterCommitJournal);

    const inspectionRows = () => ({
      host: fixture.database
        .query('SELECT kind,id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? ORDER BY kind,id')
        .all(fixture.store.workspaceId),
      journal: fixture.database
        .query(
          'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        )
        .get(fixture.store.workspaceId, workId, 1),
    });

    const lease = admittedWork.lease;

    if (!lease) throw Error('inspection expiry fixture has no admitted lease');

    const currentLedgerRow = writerDatabase
      .query<{ revision: number; payload: string; digest: string }, [string]>(
        "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
      )
      .get(fixture.store.workspaceId);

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

    const expiredLedgerUpdate = writerDatabase
      .query(
        "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND digest=?",
      )
      .run(
        expiredLedger.revision,
        JSON.stringify(expiredLedger),
        coordinationLedgerDigest(expiredLedger),
        fixture.store.workspaceId,
        currentLedgerRow.revision,
        currentLedgerRow.digest,
      );

    if (expiredLedgerUpdate.changes !== 1) throw Error('inspection expiry ledger fixture CAS failed');
    const beforeExpiredInspection = inspectionRows();
    const expiredInspection = inspectLocalSession(input);
    expect(expiredInspection).toMatchObject({
      diagnosis: {
        reason: 'expired_lease',
        evidence: {
          journal_version: expiredInspection.journal_version,
          work_version: expiredInspection.work_version,
          ledger_version: expiredInspection.ledger_version,
        },
        advisory_routes: [],
        rights_granted: false,
      },
    });
    expect(inspectionRows()).toEqual(beforeExpiredInspection);

    const journalRow = writerDatabase
      .query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
        'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .get(fixture.store.workspaceId, workId, 1);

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
        fixture.store.workspaceId,
        workId,
        1,
        journalRow.revision,
        journalRow.digest,
      );

    if (pendingJournalUpdate.changes !== 1) throw Error('inspection priority journal fixture CAS failed');
    const beforePendingInspection = inspectionRows();
    const pendingInspection = inspectLocalSession(input);
    expect(pendingInspection).toMatchObject({
      diagnosis: {
        reason: 'pending_observation',
        evidence: {
          journal_version: pendingInspection.journal_version,
          work_version: pendingInspection.work_version,
          ledger_version: pendingInspection.ledger_version,
        },
        advisory_routes: [],
        rights_granted: false,
      },
    });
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
});

test('run CLI main fails when the result reader closes stdout', async () => {
  const source = pathToFileURL(path.resolve(packageRoot, 'bin/run.ts')).href;
  const program = `import { main } from ${JSON.stringify(source)}; await main({ isMain: true, execute: () => ({ status: 'fixture-success' }) });`;

  const child = Bun.spawn([process.execPath, '-e', program], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 4000,
    killSignal: 'SIGKILL',
  });

  await child.stdout.cancel();
  const stderr = await new Response(child.stderr).text();
  const exit = await child.exited;
  expect(child.signalCode).toBeNull();
  expect(exit).toBe(1);
  expect(JSON.parse(stderr)).toMatchObject({ schema: 'VidaAgentRunResult/v1', status: 'blocked' });
});

const defaultRunOutputCases = [
  {
    name: 'success',
    body: "return { status: 'fixture-success', value: '✓' };",
    status: 0,
    stdout: JSON.stringify({ status: 'fixture-success', value: '✓' }) + '\n',
    stderr: '',
  },
  {
    name: 'refusal',
    body: "throw new Error('fixture-private-marker');",
    status: 1,
    stdout: '',
    stderr:
      JSON.stringify({
        schema: 'VidaAgentRunResult/v1',
        status: 'blocked',
        code: 'GAP-VIDA-RUN-EXECUTION-001',
        message:
          'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
      }) + '\n',
  },
];

for (const entry of defaultRunOutputCases) {
  test(`run CLI main writes complete default ${entry.name} output`, () => {
    const source = pathToFileURL(path.resolve(packageRoot, 'bin/run.ts')).href;
    const program = `import { main } from ${JSON.stringify(source)}; await main({ isMain: true, execute: () => { ${entry.body} } });`;
    const child = spawnSync(process.execPath, ['-e', program], { encoding: 'utf8', timeout: 4000 });
    expect(child.error).toBeUndefined();
    expect(child.signal).toBeNull();
    expect(child.status).toBe(entry.status);
    expect(child.stdout).toBe(entry.stdout);
    expect(child.stderr).toBe(entry.stderr);
  });
}

test('run CLI main remains failed when the error reader closes stderr', async () => {
  const source = pathToFileURL(path.resolve(packageRoot, 'bin/run.ts')).href;
  const program = `import { main } from ${JSON.stringify(source)}; await main({ isMain: true, execute: () => { throw Error('fixture failure'); } });`;

  const child = Bun.spawn([process.execPath, '-e', program], {
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: 4000,
    killSignal: 'SIGKILL',
  });

  await child.stderr.cancel();
  const stdout = await new Response(child.stdout).text();
  const exit = await child.exited;
  expect(child.signalCode).toBeNull();
  expect(exit).toBe(1);
  expect(stdout).toBe('');
});

test('run CLI main forwards parsed arguments and preserves integer and JSON result routes', async () => {
  const { main } = await import('../bin/run.ts');
  const logged: string[] = [];
  const errors: string[] = [];
  const args = ['--project', 'agent', '--workflow', 'review'];
  let received: string[] | undefined;
  const integerExit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
  await main({
    isMain: true,
    args,
    execute: async (forwarded) => {
      received = forwarded;

      return 7;
    },
    io: { log: (value: string) => logged.push(value), error: (value: string) => errors.push(value) },
    exit: integerExit,
  });
  expect(received).toEqual(args);
  expect(integerExit.exitCode).toBe(7);
  expect(logged).toEqual([]);
  expect(errors).toEqual([]);

  const jsonExit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
  await main({
    isMain: true,
    args: ['--inspect'],
    execute: () => ({ status: 'inspected', rights_granted: false }),
    io: { log: (value: string) => logged.push(value), error: (value: string) => errors.push(value) },
    exit: jsonExit,
  });
  expect(jsonExit.exitCode).toBeUndefined();
  expect(logged).toEqual(['{"status":"inspected","rights_granted":false}']);
  expect(errors).toEqual([]);
});

test('run CLI main sanitizes non-Error failures into one blocked diagnostic', async () => {
  const { main } = await import('../bin/run.ts');

  const failures: readonly unknown[] = [
    null,
    undefined,
    false,
    0,
    'fixture-private-marker',
    Symbol('fixture-private-marker'),
    12n,
    [],
    {},
    { message: undefined },
    { message: null },
    { message: 7, code: 17 },
    { message: 'fixture-private-marker', code: 'UNRECOGNIZED-FIXTURE-CODE' },
  ];

  for (const failure of failures) {
    const logged: string[] = [];
    const errors: string[] = [];
    const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
    await main({
      isMain: true,
      args: [],
      execute: () => Promise.reject(failure),
      io: { log: (value: string) => logged.push(value), error: (value: string) => errors.push(value) },
      exit,
    });
    expect(exit.exitCode).toBe(1);
    expect(logged).toEqual([]);
    expect(errors).toHaveLength(1);
    const payload: unknown = JSON.parse(errors[0]!);
    expect(payload).toEqual({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-EXECUTION-001',
      message:
        'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
    });
  }
});

test('completed readonly release guard blocks only a matching current-work release', () => {
  const workId = 'work-current';

  const matching = {
    schema: 'CoordinationOperation/v1',
    kind: 'release',
    work_id: workId,
    operation_id: 'completed-readonly-release-current',
  };

  const allowed: readonly [string, readonly unknown[] | undefined][] = [
    ['missing ledger', undefined],
    ['empty ledger', []],
    ['missing operation', [null]],
    ['non-record operation', [[]]],
    ['primitive operation', ['release']],
    ['foreign work', [{ ...matching, work_id: 'work-other' }]],
    ['other operation kind', [{ ...matching, kind: 'contour_assurance' }]],
    ['other release identity', [{ ...matching, operation_id: 'session-release-current' }]],
    ['non-string operation identity', [{ ...matching, operation_id: 42 }]],
  ];

  for (const [label, operations] of allowed)
    assert.doesNotThrow(() => requireNoCompletedReadonlyRelease(operations, workId), label);
  assert.throws(
    () => requireNoCompletedReadonlyRelease([matching], workId),
    (error: unknown) => {
      expect(error).toMatchObject({
        code: 'GAP-VIDA-RUN-EXECUTION-001',
        message: 'Captured native completion remains normalization pending; ordinary execution cannot accept it.',
      });

      return true;
    },
  );
});

test('research source reference guards the JSON record and source_id string type', () => {
  const arrayWithIdentifier: unknown = Object.assign([], { source_id: 'source-1' });

  const cases: readonly [string, unknown, boolean][] = [
    ['rich source reference', { source_id: 'source-1', claim: 'A bound source.' }, true],
    ['missing source reference', null, false],
    ['array with an identifier property', arrayWithIdentifier, false],
    ['primitive instead of record', 'source-1', false],
    ['missing identifier', { claim: 'No identifier.' }, false],
    ['numeric identifier', { source_id: 1 }, false],
    ['null identifier', { source_id: null }, false],
  ];

  for (const [label, value, expected] of cases) assert.equal(isResearchSourceReference(value), expected, label);
});

test('recovery operation guard returns a retained operation and rejects a missing one', () => {
  const operation = Object.freeze({ operation_id: 'recovery-1' });
  assert.equal(requireRecoveryOperation(operation), operation);
  assert.throws(
    () => requireRecoveryOperation(null),
    (error: unknown) => error instanceof Error && error.message === 'Recovery review operation is unavailable',
  );
});

test('historical release inspection selects supplied CAS only for apply mode', () => {
  const current = {
    expectedWork: { revision: 1, digest: 'work-current' },
    expectedLedger: { revision: 2, digest: 'ledger-current' },
    expectedJournal: { revision: 3, digest: 'journal-current' },
    expectedMaintenanceGeneration: 4,
    baseline_binding: 'baseline-current',
    receipt_binding: 'receipt-current',
    current_config_binding: 'config-current',
    engine_binding: 'engine-current',
    request_binding: 'request-current',
    preimage_binding: null,
    nativeSessionHandle: 'session-current',
  };

  const supplied = { ...current, request_binding: 'request-supplied' };

  assert.equal(historicalReleaseInspection('apply', supplied, current), supplied);
  assert.equal(historicalReleaseInspection('inspect', supplied, current), current);
  assert.equal(historicalReleaseInspection('apply', undefined, current), current);
});

test('historical context guards preserve only configured action context records', () => {
  const context = { schema: 'ConfiguredContext/v1', digest: 'context-digest', source: 'retained' };

  const arrayHistory: unknown = Object.assign([], {
    schema: 'VidaAgentRunResult/v1',
    next_actions: [],
  });

  const arrayContext: unknown = Object.assign([], { schema: 'ConfiguredContext/v1', digest: 'context-digest' });

  const historyCases: readonly [string, unknown, boolean][] = [
    ['run result record', { schema: 'VidaAgentRunResult/v1', next_actions: [] }, true],
    ['null history', null, false],
    ['array with run result fields', arrayHistory, false],
    ['wrong run-result schema', { schema: 'Other/v1', next_actions: [] }, false],
    ['missing action array', { schema: 'VidaAgentRunResult/v1', next_actions: null }, false],
  ];

  for (const [label, value, expected] of historyCases) assert.equal(isHistoricalRunHistory(value), expected, label);

  assert.deepEqual(
    historicalConfiguredContexts([
      null,
      {},
      { configured_context: null },
      { configured_context: arrayContext },
      { configured_context: { schema: 'Other/v1', digest: 'wrong-context' } },
      { configured_context: { schema: 'ConfiguredContext/v1', digest: 1 } },
      { configured_context: context },
    ]),
    [context],
  );
  assert.equal(requireHistoricalItem(context), context);
  assert.throws(() => requireHistoricalItem(undefined), {
    name: 'Error',
    message: 'Historical context history action differs',
  });
});

test('historical scoped snapshot guard validates ordered entries and readonly owner records', () => {
  const digest = 'a'.repeat(64);

  const present = (entryPath: string, bytes: unknown = 0, sha256: unknown = digest) => ({
    path: entryPath,
    exists: true,
    bytes,
    sha256,
  });

  const absent = (entryPath: string, bytes: unknown = null, sha256: unknown = null) => ({
    path: entryPath,
    exists: false,
    bytes,
    sha256,
  });

  const makeSnapshot = (entries: unknown[], snapshotDigest: unknown = 'snapshot-digest') => ({
    schema: 'ScopedSourceSnapshot/v1',
    entries,
    digest: snapshotDigest,
  });

  const relative = (value: unknown): value is string =>
    isStringValue(value) && value.startsWith('src/') && !value.includes('\\');

  const valid = makeSnapshot([present('src/a.ts'), absent('src/b.ts')]);
  const arraySnapshot: unknown = Object.assign([], valid);

  const invalidSnapshots: readonly [string, unknown][] = [
    ['non-record snapshot', null],
    ['array with snapshot fields', arraySnapshot],
    ['snapshot extra key', { ...valid, extra: true }],
    ['wrong snapshot schema', { ...valid, schema: 'ScopedSourceSnapshot/v0' }],
    ['empty entries', makeSnapshot([])],
    ['entries over limit', makeSnapshot(Array(513).fill(null))],
    ['non-string snapshot digest', makeSnapshot([present('src/a.ts')], 1)],
    ['non-record entry', makeSnapshot([null])],
    ['entry extra key', makeSnapshot([{ ...present('src/a.ts'), extra: true }])],
    ['relative path refusal', makeSnapshot([present('/outside/file.ts')])],
    ['path over limit', makeSnapshot([present(`src/${'x'.repeat(509)}`)])],
    ['descending entry paths', makeSnapshot([present('src/b.ts'), absent('src/a.ts')])],
    ['entry existence type', makeSnapshot([{ ...present('src/a.ts'), exists: 1 }])],
    ['absent entry bytes must be null', makeSnapshot([absent('src/a.ts', 0)])],
    ['absent entry digest must be null', makeSnapshot([absent('src/a.ts', null, digest)])],
    ['present entry bytes must be a safe integer', makeSnapshot([present('src/a.ts', 1.5)])],
    ['present entry bytes must be nonnegative', makeSnapshot([present('src/a.ts', -1)])],
    ['present entry digest must be a string', makeSnapshot([present('src/a.ts', 0, 1)])],
    ['present entry digest must be lowercase hex', makeSnapshot([present('src/a.ts', 0, 'A'.repeat(64))])],
  ];

  assert.equal(isHistoricalScopedSnapshot(valid, relative), true);

  for (const [label, value] of invalidSnapshots)
    assert.equal(isHistoricalScopedSnapshot(value, relative), false, label);
  assert.equal(readonlyReleaseThreadId({ thread_id: 'thread-1' }), 'thread-1');
  assert.equal(readonlyReleaseThreadId({}), undefined);
  assert.equal(readonlyReleaseThreadId(null), undefined);
  assert.equal(readonlyReleaseThreadId(Object.assign([], { thread_id: 'thread-1' })), undefined);
});

test('run filesystem and selector guards preserve caller-visible decisions', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-selector-guards-'));

  try {
    const file = path.join(root, 'regular-file'),
      link = path.join(root, 'directory-link'),
      missing = path.join(root, 'missing');

    writeFileSync(file, 'fixture');
    symlinkSync(root, link, process.platform === 'win32' ? 'junction' : 'dir');

    expect(() => checkedDirectory(root)).not.toThrow();
    expect(() => checkedDirectory(file)).toThrow('Cutover authority directory is unsafe.');
    expect(() => checkedDirectory(link)).toThrow('Cutover authority directory is unsafe.');
    expect(() => checkedDirectory(missing)).toThrow('Cutover authority directory is missing.');
    expect(pathExists(file)).toBe(true);
    expect(pathExists(missing)).toBe(false);
    const childOfFile = path.join(file, 'child');
    // Pinned Bun maps this lookup to ENOENT on Windows.

    if (process.platform === 'win32') expect(pathExists(childOfFile)).toBe(false);
    else assert.throws(() => pathExists(childOfFile), { code: 'ENOTDIR' });

    expect(compareStrings('a', 'b')).toBe(-1);
    expect(compareStrings('b', 'a')).toBe(1);
    expect(compareStrings('a', 'a')).toBe(0);

    const activeSelector = {
      schema: 'VidaActiveRuntimeSelector/v1',
      generation: 'generation-1',
      runtime: 'bun',
      bundle_root: '/bundle',
      config_path: '/config',
      archive_manifest_sha256: 'a'.repeat(64),
      plan_sha256: 'b'.repeat(64),
    };

    expect(isActiveRuntimeSelectorRecord(activeSelector)).toBe(true);
    expect(isActiveRuntimeSelectorRecord(null)).toBe(false);
    expect(() => recordField(null, 'schema')).toThrow('Cutover authority is invalid.');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('readonly release validators preserve plans, unique matches, arrays and CLI errors', async () => {
  const plan = { schema: 'ReadonlyReleasePlan/v1', request_digest: 'c'.repeat(64) };
  expect(isReadonlyReleasePlan(plan)).toBe(true);
  expect(isReadonlyReleasePlan({ ...plan, schema: 1 })).toBe(false);
  expect(isReadonlyReleasePlan(null)).toBe(false);

  const match = { work_id: 'work-1' };
  expect(requireOneReadonlyReleaseMatch([match])).toBe(match);
  expect(() => requireOneReadonlyReleaseMatch([])).toThrow('Readonly release actual engine completion differs');
  expect(() => requireOneReadonlyReleaseMatch([match, match])).toThrow(
    'Readonly release actual engine completion differs',
  );
  expect(() => requireOneReadonlyReleaseMatch([undefined])).toThrow(
    'Readonly release actual engine completion differs',
  );

  const visited: unknown[] = [];
  expect(
    parseReadonlyReleaseArray(['inspect', 'apply'], (value) => {
      visited.push(value);

      return isStringValue(value) ? value.toUpperCase() : '';
    }),
  ).toEqual(['INSPECT', 'APPLY']);
  expect(visited).toEqual(['inspect', 'apply']);
  expect(() => parseReadonlyReleaseArray(null, (value) => value)).toThrow(
    'Readonly release actual engine completion differs',
  );

  const missingMode: string | undefined = undefined;

  const args: string[] = [
    '--release-completed-readonly',
    'true',
    '--mode',
    missingMode!,
    '--project-root',
    '/unused',
    '--request',
    'request.json',
  ];

  await assert.rejects(run(args), { message: 'Readonly release requires mode, exact root and request' });
});

test('observed readonly frontier rejects the exact finite negative matrix', () => {
  type ObservedFrontierFixture = {
    expected: { action_id: string; binding: string }[];
    journal: {
      item: {
        issue_id: string | null;
        observation: unknown;
        host_reservation?: unknown;
        research_activation?: unknown;
        research_normalization?: unknown;
      };
      issued: { action_id: string; binding: string };
      observed: {
        status: string;
        action_id: string;
        issue_id: string;
        output_digest: string;
        summary: string;
      };
    }[];
    inertCount: number;
  };

  const makeFixture = (): ObservedFrontierFixture => {
    const expected = [
      { action_id: 'action-a', binding: 'request-a' },
      { action_id: 'action-b', binding: 'request-b' },
    ];

    const journal = expected.map((issued, index) => {
      const summary = `summary-${index}`;

      return {
        item: {
          issue_id: `issue-${index}`,
          observation: { status: 'reported_complete' },
        },
        issued: structuredClone(issued),
        observed: {
          status: 'reported_complete',
          action_id: issued.action_id,
          issue_id: `issue-${index}`,
          output_digest: `digest:${summary}`,
          summary,
        },
      };
    });

    return { expected, journal, inertCount: 0 };
  };

  const equal = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right),
    digest = (summary: string) => `digest:${summary}`,
    verify = (fixture: ReturnType<typeof makeFixture>) =>
      assertReadonlyReleaseObservedFrontier(fixture.expected, fixture.journal, fixture.inertCount, equal, digest);

  const positive = makeFixture(),
    positiveBefore = structuredClone(positive);

  expect(() => verify(positive)).not.toThrow();
  expect(positive).toEqual(positiveBefore);

  const mutations: readonly [string, (fixture: ReturnType<typeof makeFixture>) => void][] = [
    [
      'duplicate issued issue ID',
      (fixture) => {
        fixture.journal[1]!.item.issue_id = fixture.journal[0]!.item.issue_id;
      },
    ],
    [
      'duplicate action ID',
      (fixture) => {
        fixture.journal[1]!.issued.action_id = fixture.journal[0]!.issued.action_id;
      },
    ],
    [
      'missing/null observation for current frontier item',
      (fixture) => {
        fixture.journal[1]!.item.observation = undefined;
      },
    ],
    [
      'reported_failed observation',
      (fixture) => {
        fixture.journal[1]!.observed.status = 'reported_failed';
      },
    ],
    [
      'missing frontier journal item',
      (fixture) => {
        fixture.journal.pop();
      },
    ],
    [
      'extra frontier journal item',
      (fixture) => {
        const extra = structuredClone(fixture.journal[1]!);
        extra.issued.action_id = 'action-extra';
        extra.item.issue_id = 'issue-extra';
        fixture.journal.push(extra);
      },
    ],
    [
      'host_reservation flag',
      (fixture) => {
        fixture.journal[1]!.item.host_reservation = true;
      },
    ],
    [
      'research_activation flag',
      (fixture) => {
        fixture.journal[1]!.item.research_activation = true;
      },
    ],
    [
      'research_normalization flag',
      (fixture) => {
        fixture.journal[1]!.item.research_normalization = true;
      },
    ],
    [
      'mixed inert and observed current frontier',
      (fixture) => {
        fixture.inertCount = 1;
      },
    ],
    [
      'mismatched observation issue ID',
      (fixture) => {
        fixture.journal[1]!.observed.issue_id = 'issue-foreign';
      },
    ],
    [
      'mismatched observation output digest',
      (fixture) => {
        fixture.journal[1]!.observed.output_digest = 'digest:wrong';
      },
    ],
  ];

  expect(mutations).toHaveLength(12);
  expect(new Set(mutations.map(([name]) => name)).size).toBe(12);

  for (const [name, mutate] of mutations) {
    const fixture = makeFixture();
    mutate(fixture);
    const before = structuredClone(fixture);
    expect(() => verify(fixture), name).toThrow('Readonly release actual engine frontier differs');
    expect(fixture, `${name} preserves predicate input`).toEqual(before);
  }
});

test('run action helpers preserve packet-only, observation, and non-research decisions', () => {
  expect(isPacketOnlyDevelopmentStage({ consumes: ['DevelopmentTaskPacket/v1'] })).toBe(true);
  expect(isPacketOnlyDevelopmentStage({ consumes: ['DevelopmentTaskPacket/v1', 'ImplementationResult/v1'] })).toBe(
    false,
  );

  const item = { request: { action_id: 'delivery-action' }, status: 'issued' };
  const observation = { action_id: 'delivery-action', status: 'reported_complete' };
  expect(addObservationForAction(item, 'different-action', observation)).toBe(item);
  expect(addObservationForAction(item, 'delivery-action', observation)).toEqual({ ...item, observation });

  expect(
    markUncertainResearchStatus({ action_id: 'research-action', status: 'research_preparation_incomplete' }),
  ).toEqual({ action_id: 'research-action', status: 'issued_outcome_uncertain' });
  expect(markUncertainResearchStatus({ action_id: 'research-action', status: 'reported' })).toEqual({
    action_id: 'research-action',
    status: 'reported',
  });

  const activation = { schema: 'InstructionActivationUse/v1' };
  const bindings = [{ instruction_id: 'stage-instruction' }];

  const request: SessionBridgeRequest = {
    schema: 'VidaSessionRequest/v1',
    run_id: 'development-run',
    workflow_id: 'development-workflow',
    wave_index: 0,
    action_id: 'a'.repeat(64),
    assignment_index: 0,
    stage_id: 'development-stage',
    role: 'developer',
    config_digest: 'b'.repeat(64),
    scope_digest: 'c'.repeat(64),
    bindings_manifest_ref: 'd'.repeat(64),
  };

  const described = describeIssuedAction(
    {
      request,
      issue_id: 'development-issue',
      research_activation: { use: activation },
    },
    new Map([[request.action_id, bindings]]),
    [{ id: 'development-stage', kind: 'develop' }],
  );

  expect(described).toMatchObject({
    issue_id: 'development-issue',
    instruction_activation: activation,
    instruction_bindings: bindings,
  });
  expect(described).not.toHaveProperty('research_instruction_activation');
  expect(described).not.toHaveProperty('research_instruction_bindings');
});

test('lease recovery eligibility denies repeat advice while retaining expiry, CAS and redaction diagnostics', async () => {
  const { main } = await import('../bin/run.ts');

  const diagnose = async (message: string): Promise<{ readonly message: string }> => {
    let output = '';

    const sink = new Writable({
      write(chunk: Buffer | string, _encoding, callback) {
        output += chunk.toString();
        callback();
      },
    });

    const io = new Console({ stdout: sink, stderr: sink });
    const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
    await main({
      isMain: true,
      args: [],
      execute: async () => {
        throw Error(message);
      },
      io,
      exit,
    });
    expect(exit.exitCode).toBe(1);
    const lines = output.trimEnd().split('\n');
    expect(lines).toHaveLength(1);
    const parsed: unknown = JSON.parse(lines[0]!);

    if (!isPlainRecord(parsed) || !isStringValue(parsed.message)) throw Error('run error result is invalid');

    return { message: parsed.message };
  };

  for (const message of [
    'issued writer outcome must settle before expired lease recovery',
    'issued writer-bound wave must advance before expired lease recovery',
    'expired recovery requires an entirely unissued current wave',
    'failed prewriter recovery: exact expired full-resource ticket and claim differ',
    'failed prewriter owner recovery: retained human Source authority missing',
  ]) {
    const result = await diagnose(message);
    expect(result.message).toContain('Phase: recovery eligibility.');
    expect(result.message).toContain('do not repeat lease recovery');
    expect(result.message).not.toContain('ownership lease expired');
  }

  expect((await diagnose('active ownership lease expired')).message).toContain('ownership lease expired');
  expect((await diagnose('journal CAS changed')).message).toContain('current state revision changed');
  expect((await diagnose('C:/secret/token confidential')).message).not.toContain('confidential');
});

import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.ts';
import { deriveWorkspaceId, loadRuntimeConfig, runtimeConfigDigest } from '../src/index.ts';
import type { WorkItemSelection } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { sessionActionsForWave } from '../src/orchestration/session-handoff.ts';
import {
  buildSessionBridgeRequest,
  configuredContextForStage,
  MastraSessionBridge,
} from '../src/orchestration/mastra-session-bridge.ts';
import {
  continuationFixture,
  continuationRequestFor,
  trackContinuationFixtureRoot,
} from './helpers/delivered-work-continuation-fixture.ts';
import { applyDeliveredWorkContinuationPlan } from '../bin/runtime-code-rebind.ts';
import { isFunctionValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

test('unknown prepared group retains native raw output when post-return diagnostics fail', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-prepared-unknown-'));
  const program = path.join(root, 'inert.ts');
  const stdout = 'prepared-before-tail\n' + 'x'.repeat(8192);
  const stderr = 'native-stderr-before-tail\n' + 'y'.repeat(8192);
  writeFileSync(
    program,
    `process.stdout.write(${JSON.stringify(stdout)}); process.stderr.write(${JSON.stringify(stderr)});\n`,
  );
  const native = await import('node:child_process');
  const original = native.spawnSync;
  const diagnosticFailure = new Error('terminal evidence write failed');
  let observed: ReturnType<typeof boundedSpawnSync> | undefined;
  let retained = false;

  const failing = spyOn(native, 'spawnSync').mockImplementation((...call: unknown[]) => {
    const [command, args, settings] = call;
    const spawnValue: unknown = original;

    if (!isUnknownCallable(spawnValue)) throw Error('native spawnSync is unavailable');

    const applied: unknown = spawnValue.call(native, command, args, {
      ...requireRecord(settings, 'inert native child settings'),
      encoding: 'buffer',
    });

    if (!isBoundedSpawnResult(applied)) throw Error('native spawnSync did not return a spawn result');
    observed = applied;
    throw diagnosticFailure;
  });

  Object.assign(failing, {
    armPrepared: () => {},
    preparedProcessGroupState: () => 'unknown' as const,
    preparedNativeResult: () => observed,
  });
  let caught: unknown;

  try {
    try {
      invoke(['--project-root', root], {}, program, {
        coverageRole: 'run-admission-prepared',
        onUnknown: () => {
          retained = true;
        },
      });
    } catch (error) {
      caught = error;
    }
  } finally {
    failing.mockRestore();
  }

  expect(caught).toBe(diagnosticFailure);
  expect(retained).toBe(true);
  expect(observed?.status).toBe(0);
  expect(Buffer.isBuffer(observed?.stdout)).toBe(true);

  if (!(caught instanceof Error)) throw Error('diagnostic failure was not retained as an Error');
  const failure = caught;
  const evidenceRoot: unknown = 'evidenceRoot' in failure ? failure.evidenceRoot : undefined;

  expect(evidenceRoot).toBeTypeOf('string');

  if (!isStringValue(evidenceRoot)) throw Error('diagnostic failure has no evidence root');
  const evidence: string = evidenceRoot;
  expect(readFileSync(path.join(evidence, 'stdout.log'), 'utf8')).toBe(stdout);
  expect(readFileSync(path.join(evidence, 'stderr.log'), 'utf8')).toBe(stderr);
  const terminal: unknown = JSON.parse(readFileSync(path.join(evidence, 'terminal.json'), 'utf8'));
  expect(terminal).toMatchObject({
    status: 0,
    unknown: true,
    command_outcome_unknown: false,
    process_group_state: 'unknown',
    capture_encoding: 'buffer',
  });
  expect(readFileSync(program, 'utf8')).toContain('prepared-before-tail');
});

afterAll(teardownFixture);

const mutationMode = process.env.AGENT_RUNTIME_MUTATION_PART === 'bun';
const v8CoverageMode = process.env.AGENT_RUNTIME_V8_COVERAGE === '1';
const nativeCoverageMode = process.env.AGENT_RUNTIME_NATIVE_COVERAGE_MAIN === '1';
const ordinaryDescribe = mutationMode ? describe.skip : describe;

// `mock.module` changes Bun's process-wide module registry; keep fault injection isolated from sibling tests.
test.serial('durable controller publication preserves cleanup and afterimage failures', async () => {
  const root = originalFs.mkdtempSync(path.join(tmpdir(), 'vida-durable-fault-'));
  let assertionsPassed = false;

  try {
    const target = path.join(root, 'occupied');
    originalFs.mkdirSync(target);
    expect(() => writeDurable(target, { schema: 'FixtureController/v1' })).toThrow();
    expect(originalFs.readdirSync(root)).toEqual(['occupied']);
    expect(originalFs.readdirSync(target)).toEqual([]);

    for (const cleanupCode of ['EIO', 'ENOENT'] as const) {
      const faultTarget = path.join(root, `fault-${cleanupCode}.json`);
      const bodyError = Object.assign(new Error('injected controller fsync failure'), { code: 'EIO' });

      const cleanupError = Object.assign(new Error(`injected pending unlink ${cleanupCode}`), {
        code: cleanupCode,
      });

      const events: string[] = [];
      let pendingPath: string | undefined;
      let ownedFd: number | undefined;

      try {
        await mock.module('node:fs', () => ({
          ...originalFs,
          openSync(...args: Parameters<typeof originalFs.openSync>): number {
            const file = args[0];
            const fd = originalFs.openSync(...args);

            if (isStringValue(file) && file.startsWith(`${faultTarget}.pending-`)) {
              pendingPath = file;
              ownedFd = fd;
              events.push('open');
            }

            return fd;
          },
          writeFileSync(
            ...args: Parameters<typeof originalFs.writeFileSync>
          ): ReturnType<typeof originalFs.writeFileSync> {
            if (isNumberValue(args[0]) && args[0] === ownedFd) events.push('write');

            return originalFs.writeFileSync(...args);
          },
          fsyncSync(fd: number): void {
            if (fd === ownedFd) {
              events.push('fsync');
              throw bodyError;
            }

            return originalFs.fsyncSync(fd);
          },
          closeSync(fd: number): void {
            if (fd === ownedFd) events.push('close');

            return originalFs.closeSync(fd);
          },
          unlinkSync(file: Parameters<typeof originalFs.unlinkSync>[0]): void {
            if (file === pendingPath) {
              events.push('unlink');

              if (cleanupCode === 'ENOENT') originalFs.unlinkSync(file);
              throw cleanupError;
            }

            return originalFs.unlinkSync(file);
          },
        }));

        let outcome: unknown;

        try {
          writeDurable(faultTarget, { schema: 'FixtureController/v1' });
        } catch (error) {
          outcome = error;
        }

        expect(events).toEqual(['open', 'write', 'fsync', 'close', 'unlink']);
        expect(pendingPath).toBeDefined();

        if (!pendingPath) throw new Error('durable writer did not expose its owned pending path');

        if (cleanupCode === 'ENOENT') expect(originalFs.existsSync(pendingPath)).toBe(false);
        else {
          expect(originalFs.existsSync(pendingPath)).toBe(true);
          expect(originalFs.readFileSync(pendingPath)).toEqual(
            Buffer.from('{\n  "schema": "FixtureController/v1"\n}\n'),
          );
        }

        if (cleanupCode === 'EIO') {
          expect(outcome).toBeInstanceOf(AggregateError);

          if (!(outcome instanceof AggregateError)) throw Error('cleanup outcome is not an AggregateError');
          expect(outcome.errors).toEqual([bodyError, cleanupError]);
        } else expect(outcome).toBe(bodyError);
      } finally {
        await mock.module('node:fs', () => originalFs);
      }

      if (pendingPath && originalFs.existsSync(pendingPath)) originalFs.unlinkSync(pendingPath);
    }

    const afterimageTarget = path.join(root, 'fault-afterimage.json');
    const expectedBytes = Buffer.from('{\n  "schema": "FixtureController/v1"\n}\n');
    const corruptedBytes = Buffer.from('changed after publication\n');
    const events: string[] = [];
    let publishedBytes: Buffer | undefined;
    let outcome: unknown;

    try {
      await mock.module('node:fs', () => ({
        ...originalFs,
        renameSync(...args: Parameters<typeof originalFs.renameSync>): void {
          const destination = args[1];
          originalFs.renameSync(...args);

          if (isStringValue(destination) && destination === afterimageTarget) {
            events.push('rename');
            publishedBytes = originalFs.readFileSync(afterimageTarget);
            originalFs.writeFileSync(afterimageTarget, corruptedBytes);
            events.push('corrupt-afterimage');
          }
        },
      }));

      try {
        writeDurable(afterimageTarget, { schema: 'FixtureController/v1' });
      } catch (error) {
        outcome = error;
      }
    } finally {
      await mock.module('node:fs', () => originalFs);
    }

    expect(events).toEqual(['rename', 'corrupt-afterimage']);
    expect(publishedBytes).toEqual(expectedBytes);
    expect(outcome).toMatchObject({
      code: 'GAP-VIDA-RUN-CUTOFF-001',
      message: 'Cutoff witness publication failed.',
    });
    expect(originalFs.readFileSync(afterimageTarget)).toEqual(corruptedBytes);
    expect(originalFs.readdirSync(root).sort()).toEqual(['fault-afterimage.json', 'occupied']);
    assertionsPassed = true;
  } finally {
    if (assertionsPassed) originalFs.rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained durable fault fixture after failed assertions: ${root}\n`);
  }
});

test('cutoff SQLite exclusion rejects a live owner and recovers after process termination without an orphan marker', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-cutoff-process-'));
  let child: ReturnType<typeof spawn> | undefined;
  let childCloseObserved = false;
  let childTerminationRequested = false;
  let assertionsPassed = false;
  let preserveRoot = false;
  let stdout = '';
  let stderr = '';
  let childError: string | null = null;
  let closed: Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }> | null = null;
  let closeWaitAttempted = false;
  let closeWaitResult: { readonly code: number | null; readonly signal: NodeJS.Signals | null } | null = null;

  const waitForChildClose = async () => {
    const childClosed = closed;

    if (!childClosed || closeWaitAttempted) return closeWaitResult;
    closeWaitAttempted = true;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    const result = await Promise.race([
      childClosed,
      new Promise<null>((resolve) => (closeTimer = setTimeout(() => resolve(null), 5000))),
    ]);

    if (closeTimer) clearTimeout(closeTimer);
    closeWaitResult = result;

    return result;
  };

  try {
    for (const file of ['agent-runtime.config.v1.yaml', 'AGENTS.md', 'AGENT.sidecar.md'])
      writeFileSync(path.join(root, file), readFileSync(path.join(repositoryRoot, file)));
    const generationRoot = path.join(root, '.agent', 'cutover', 'fixture-generation');
    mkdirSync(generationRoot, { recursive: true });
    const selectorBytes = Buffer.from(JSON.stringify({ schema: 'FixtureSelector', generation: 'fixture-generation' }));
    const selectorSha = createHash('sha256').update(selectorBytes).digest('hex');
    writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), selectorBytes);
    const witnessPath = path.join(generationRoot, 'cutoff-witness.json');
    writeFileSync(
      witnessPath,
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: 'fixture-generation',
          selector_sha256: selectorSha,
          first_admitted_work_attempt: null,
        },
        null,
        2,
      ) + '\n',
    );

    const selector: ActiveSelectorState = {
      generationRoot,
      generation: 'fixture-generation',
      selectorSha,
      planSha256: 'a'.repeat(64),
      archiveManifestSha256: 'b'.repeat(64),
      repaired: false,
      forward: false,
      currentMutableOutput: null,
    };

    const values = {
      project_root: root,
      repository: 'fixture-repository',
      work_id: 'new-work',
      attempt: '1',
      scope_digest: 'a'.repeat(64),
    };

    const cutoffLockPath = path.join(generationRoot, 'cutoff-witness.lock');
    const cutoffLockBytes = Buffer.from('fixture-owned cutoff marker\n');
    const witnessBeforeMarkerCheck = readFileSync(witnessPath);
    writeFileSync(cutoffLockPath, cutoffLockBytes, { flag: 'wx' });
    let markerChecksPassed = false;

    try {
      await Promise.resolve(
        expect(advanceCutoff(selector, values)).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CUTOFF-001',
          message: 'Cutoff witness is held or unsafe.',
        }),
      );
      expect(existsSync(cutoffLockPath)).toBe(true);
      expect(readFileSync(cutoffLockPath)).toEqual(cutoffLockBytes);
      expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);
      markerChecksPassed = true;
    } finally {
      if (markerChecksPassed && existsSync(cutoffLockPath) && readFileSync(cutoffLockPath).equals(cutoffLockBytes))
        unlinkSync(cutoffLockPath);
    }

    expect(existsSync(cutoffLockPath)).toBe(false);

    const config = loadRuntimeConfig(root);
    mkdirSync(path.join(root, config.control.work_root), { recursive: true });
    const databasePath = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
    const sourceUrl = pathToFileURL(path.join(packageRoot, 'src', 'host-state.ts')).href;

    const transactionInput: Parameters<typeof import('../src/host-state.ts').withHostStateExclusiveTransaction>[0] = {
      repositoryRoot: root,
      databaseRelativePath: path.relative(root, databasePath).replaceAll('\\', '/'),
      workspaceId: deriveWorkspaceId(config.repository.repository_id, root),
    };

    unlinkSync(witnessPath);
    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff witness is missing.',
      }),
    );
    expect(existsSync(witnessPath)).toBe(false);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const otherSelectorWitnessBytes = Buffer.from(
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: 'other-generation',
          selector_sha256: selector.selectorSha,
          first_admitted_work_attempt: null,
        },
        null,
        2,
      ) + '\n',
    );

    writeFileSync(witnessPath, otherSelectorWitnessBytes);
    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff witness is bound to another selector.',
      }),
    );
    expect(readFileSync(witnessPath)).toEqual(otherSelectorWitnessBytes);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const existingAdmissionWitnessBytes = Buffer.from(
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: selector.generation,
          selector_sha256: selector.selectorSha,
          first_admitted_work_attempt: `${values.repository}/${values.work_id}/${values.attempt}/${values.scope_digest}`,
        },
        null,
        2,
      ) + '\n',
    );

    writeFileSync(witnessPath, existingAdmissionWitnessBytes);
    await advanceCutoff(selector, values);
    expect(readFileSync(witnessPath)).toEqual(existingAdmissionWitnessBytes);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const invalidIdentityWitnessBytes = Buffer.from(
      JSON.stringify(
        {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: selector.generation,
          selector_sha256: selector.selectorSha,
          first_admitted_work_attempt: '',
        },
        null,
        2,
      ) + '\n',
    );

    writeFileSync(witnessPath, invalidIdentityWitnessBytes);
    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff witness identity is invalid.',
      }),
    );
    expect(readFileSync(witnessPath)).toEqual(invalidIdentityWitnessBytes);
    expect(existsSync(cutoffLockPath)).toBe(false);
    writeFileSync(witnessPath, witnessBeforeMarkerCheck);
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);

    const staleSelector: ActiveSelectorState = {
      ...selector,
      selectorSha: `${selector.selectorSha[0] === '0' ? '1' : '0'}${selector.selectorSha.slice(1)}`,
    };

    await Promise.resolve(
      expect(advanceCutoff(staleSelector, values)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CUTOFF-001',
        message: 'Cutoff selector changed while acquiring exclusion.',
      }),
    );
    expect(readFileSync(witnessPath)).toEqual(witnessBeforeMarkerCheck);
    expect(existsSync(cutoffLockPath)).toBe(false);

    const runningChild = spawn(
      process.execPath,
      [
        '-e',
        `import {writeSync} from 'node:fs';
    import {withHostStateExclusiveTransaction} from ${JSON.stringify(sourceUrl)};
    writeSync(1,'opening\\n');
    withHostStateExclusiveTransaction(${JSON.stringify(transactionInput)},()=>{writeSync(1,'locked\\n');
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0);});`,
      ],
      { cwd: packageRoot, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] },
    );

    child = runningChild;
    let resolveReady!: () => void;
    const ready = new Promise<void>((resolve) => (resolveReady = resolve));
    closed = new Promise<{ readonly code: number | null; readonly signal: NodeJS.Signals | null }>((resolve) =>
      runningChild.once('close', (code, signal) => {
        childCloseObserved = true;
        resolve({ code, signal });
      }),
    );
    runningChild.stdout.on('data', (bytes: Buffer) => {
      stdout += bytes.toString();

      if (stdout.includes('locked')) {
        resolveReady();
      }
    });
    runningChild.stderr.on('data', (bytes: Buffer) => {
      stderr += bytes.toString();
    });
    runningChild.once('error', (error) => {
      childError = error.message;
    });
    let readinessTimer: ReturnType<typeof setTimeout> | undefined;

    const readiness = await Promise.race([
      ready.then(() => ({ kind: 'ready' as const })),
      closed.then((receipt) => ({ kind: 'closed' as const, receipt })),
      new Promise<{ readonly kind: 'timeout' }>(
        (resolve) => (readinessTimer = setTimeout(() => resolve({ kind: 'timeout' }), 10000)),
      ),
    ]);

    if (readinessTimer) clearTimeout(readinessTimer);

    if (readiness.kind !== 'ready') {
      const terminal =
        readiness.kind === 'closed'
          ? `exit=${readiness.receipt.code ?? 'null'} signal=${readiness.receipt.signal ?? 'none'}`
          : 'readiness deadline expired; child terminal state pending';

      throw Error(
        `fixture writer did not report SQLite exclusion (${terminal}; spawnError=${childError ?? 'none'})` +
          `\nstdout:\n${stdout}\nstderr:\n${stderr}`,
      );
    }

    await Promise.resolve(
      expect(advanceCutoff(selector, values)).rejects.toMatchObject({ code: 'GAP-VIDA-RUN-CUTOFF-001' }),
    );
    expect(
      requireRecord(parseJsonUnknown(readFileSync(witnessPath, 'utf8')), 'cutoff witness').first_admitted_work_attempt,
    ).toBeNull();
    childTerminationRequested = true;
    expect(runningChild.kill('SIGKILL')).toBe(true);
    const stopped = await waitForChildClose();

    if (!stopped) throw Error(`fixture writer close was not observed after termination request\n${stderr}`);
    expect(stopped.signal).toBe('SIGKILL');
    await advanceCutoff(selector, values);
    expect(
      requireRecord(parseJsonUnknown(readFileSync(witnessPath, 'utf8')), 'cutoff witness').first_admitted_work_attempt,
    ).toBe('fixture-repository/new-work/1/' + values.scope_digest);
    expect(existsSync(path.join(generationRoot, 'cutoff-witness.lock'))).toBe(false);
    assertionsPassed = true;
  } finally {
    if (child && !childCloseObserved && !childTerminationRequested) {
      childTerminationRequested = true;
      child.kill('SIGKILL');
    }

    if (child && !childCloseObserved && !closeWaitAttempted) await waitForChildClose();
    preserveRoot = !assertionsPassed || (child !== undefined && !childCloseObserved);

    if (preserveRoot)
      process.stderr.write(
        `Retained failed or nonterminal cutoff fixture: ${root}\n` +
          `childCloseObserved=${childCloseObserved} childError=${childError ?? 'none'}\nstdout:\n${stdout}\nstderr:\n${stderr}\n`,
      );
    else rmSync(root, { recursive: true, force: true });
  }
}, 20000);

ordinaryDescribe('vida-agent run entrypoint', () => {
  test('requires every explicit argument', () => {
    const childOptions = { budget: executionBudget(5_000, 250) };
    const missing = invoke(common, {}, launcher, childOptions);
    expect(missing.status).toBe(1);
    expect(missing.stdout).toBe('');
    expect(missing.stderr).toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('rejects a raw thread authority input', () => {
    const childOptions = { budget: executionBudget(5_000, 250) };

    const rawThread = invoke(
      [...common, '--workflow', 'information_research_light', '--thread-id', 'forged'],
      {},
      launcher,
      childOptions,
    );

    expect(rawThread.status).toBe(1);
    expect(rawThread.stderr).toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('rejects a legacy tenant authority input', () => {
    const childOptions = { budget: executionBudget(5_000, 250) };

    const legacyTenant = invoke(
      [
        '--project-root',
        repositoryRoot,
        '--tenant',
        'legacy-tenant',
        '--project',
        'fixture-project',
        '--work-path',
        'agent-runtime-new',
        '--work-id',
        'work-17',
        '--attempt',
        '2',
        '--scope-digest',
        'a'.repeat(64),
        '--team',
        'default-development',
        '--kind',
        'research',
        '--intent',
        'information_research',
        '--workflow',
        'information_research_light',
      ],
      {},
      launcher,
      childOptions,
    );

    expect(legacyTenant.status).toBe(1);
    expect(legacyTenant.stderr).toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('blocks before workflow selection when the trusted initialization binding is absent', () => {
    const result = invoke([...common, '--workflow', 'information_research_light']);
    expect(result.status).toBe(1);
    const payload = requireRecord(parseJsonUnknown(result.stderr), 'CLI result');
    expect(payload).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-CONTEXT-001',
    });
  });

  test('accepts a repeatable exact project set before trusted-host binding', () => {
    const result = invoke([
      '--project-root',
      repositoryRoot,
      '--repository',
      'fixture-repository',
      '--project',
      'fixture-project',
      '--project',
      'second-project',
      '--work-path',
      'agent-runtime-new',
      '--work-id',
      'work-17',
      '--attempt',
      '2',
      '--scope-digest',
      'a'.repeat(64),
      '--team',
      'default-development',
      '--kind',
      'research',
      '--intent',
      'information_research',
      '--workflow',
      'information_research_light',
    ]);

    expect(result.status).toBe(1);
    expect(requireRecord(parseJsonUnknown(result.stderr), 'CLI result').code).toBe('GAP-VIDA-RUN-CONTEXT-001');
    expect(result.stderr).not.toContain('GAP-VIDA-RUN-CLI-001');
  });

  test('does not bypass trusted initialization for a workflow ID that is not configured', () => {
    const result = invoke([...common, '--workflow', 'task_execution']);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GAP-VIDA-RUN-CONTEXT-001');
  });

  test('does not use process environment as project or thread authority', () => {
    const result = invoke([...common, '--workflow', 'information_research_light'], {
      VIDA_PROJECT_ROOT: repositoryRoot,
      CODEX_THREAD_ID: 'forged',
    });

    expect(result.status).toBe(1);
    expect(result.stderr).toContain('GAP-VIDA-RUN-CONTEXT-001');
    expect(result.stderr).not.toContain('forged');
  });

  test('redacts absolute roots and config-derived diagnostics with a bounded stable error', () => {
    const secret = 'run-secret-' + 'x'.repeat(5000);
    const invalidRoot = path.join(repositoryRoot, secret);

    const result = invoke([
      '--project-root',
      invalidRoot,
      '--repository',
      'fixture-repository',
      '--project',
      'fixture-project',
      '--work-path',
      'agent-runtime-new',
      '--work-id',
      'work-17',
      '--attempt',
      '2',
      '--scope-digest',
      'a'.repeat(64),
      '--team',
      'default-development',
      '--kind',
      'research',
      '--intent',
      'information_research',
      '--workflow',
      'information_research_light',
    ]);

    expect(result.status).toBe(1);
    const payload = requireRecord(parseJsonUnknown(result.stderr), 'CLI result');
    expect(payload).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-CLI-004',
    });
    expect(payload.message).toMatch(/^The project root is unavailable or is not a canonical directory\. Next action: /);
    expect(result.stderr).not.toContain(invalidRoot);
    expect(result.stderr.length).toBeLessThan(512);
  });
});

if (!mutationMode && !v8CoverageMode && !nativeCoverageMode) {
  test('validates an accepted delivery proposal through public run in ordinary integration', async () => {
    let fixture: FailedFinalCorrectionFixture | undefined;
    let completed = false;

    try {
      fixture = await createFailedFinalCorrectionFixture('passing', { noEffectRetry: 'next-writer' });

      const delivery = fixture.journal.state.completed
        .flatMap((wave) => wave.items)
        .find((item) => item.request.stage_id === 'prepare_delivery');

      assert.ok(delivery?.issue_id && delivery.observation);
      expect(delivery.observation).toMatchObject({
        action_id: delivery.request.action_id,
        issue_id: delivery.issue_id,
        status: 'reported_complete',
      });

      const deliveryProposal = requireRecord(
        parseJsonUnknown(delivery.observation.summary),
        'accepted delivery proposal summary',
      );

      expect(deliveryProposal).toMatchObject({
        schema: 'VidaDeliveryProposal/v1',
        destination: 'isolated-fixture',
      });

      const work = fixture.store.readHostStateSnapshot(fixture.identity).work;
      assert.ok(work);
      const noEffectAttempt = work.execution.assignment_attempts.find((attempt) => attempt.status === 'no_effect');
      const writerAttempt = work.execution.assignment_attempts.find((attempt) => attempt.stage_id === 'develop_task');
      assert.ok(noEffectAttempt?.reconciliation && writerAttempt);
      expect(noEffectAttempt.stage_id).not.toBe(writerAttempt.stage_id);
      expect(writerAttempt.status).toBe('completed');
      expect(writerAttempt.previous_attempt_id).toBeNull();
      const sourceScope = fixture.journal.state.source_scope;
      assert.ok(sourceScope);

      const preparation = requireRecord(
        parseJsonUnknown(readFileSync(path.join(fixture.root, fixture.preparationPath), 'utf8')),
        'fixture final assurance preparation',
      );

      if (!isStringValue(preparation.delivery_manifest_path))
        throw new Error('Fixture preparation has no declared delivery manifest path.');
      const deliveryManifestPath = preparation.delivery_manifest_path;
      expect(deliveryManifestPath).toBe(`.agent/work/${fixture.identity.work_id}/delivery.json`);
      expect(sourceScope.entries.some((entry) => entry.path === deliveryManifestPath)).toBe(false);
      writeFileSync(
        path.join(fixture.root, ...deliveryManifestPath.split('/')),
        JSON.stringify({
          schema: 'FinalAssuranceDelivery/v1',
          work_id: fixture.identity.work_id,
          implementation_fingerprint: sourceScope.digest,
          destination: deliveryProposal.destination,
          order: deliveryProposal.order,
          post_deployment_checks: deliveryProposal.post_deployment_checks,
          created_files: deliveryProposal.created,
          modified_files: deliveryProposal.modified,
          repository_only_files: deliveryProposal.do_not_deploy,
        }),
      );
      const projectId = fixture.identity.project_ids[0];
      assert.ok(projectId);

      const runArgs = [
          '--project-root',
          fixture.root,
          '--repository',
          fixture.config.repository.repository_id,
          '--project',
          projectId,
          '--work-path',
          'AGENT.sidecar.md',
          '--work-id',
          fixture.identity.work_id,
          '--attempt',
          '1',
          '--scope-digest',
          work.binding.work_source_revision,
          '--team',
          fixture.producerInput.selection.team,
          '--kind',
          fixture.producerInput.selection.kind,
          '--intent',
          fixture.producerInput.selection.intent,
          '--workflow',
          fixture.producerInput.workflowId,
        ],
        publicRun = async (args: string[]): Promise<Record<string, unknown> & { state_version: StateVersion }> => {
          const result = requireRecord(await run([...runArgs, ...args]), 'public final assurance operation result');

          const typedResult = parseTestRunPayload({
            schema: result.schema,
            status: result.status,
            state_version: result.state_version,
          });

          return { ...result, state_version: requireStateVersion(typedResult.state_version) };
        };

      const terminalHost = fixture.store.readHostStateSnapshot(fixture.identity);
      const terminalJournal = fixture.ledger.resume(fixture.identity.work_id, 1);
      assert.ok(terminalJournal);
      expect(terminalJournal.resume_status).toBe('blocked');
      const terminal = await publicRun([]);
      expect(terminal.resume_status).toBe('complete');
      expect(terminal.state_version).toEqual(terminalJournal.version);
      expect(terminal.next_actions).toEqual([]);
      expect(terminal.issued_actions).toEqual([]);

      const validatorRoles = terminalJournal.state.completed
        .flatMap((wave) => wave.items)
        .filter((item) => item.request.stage_id === 'validate_focused')
        .map((item) => item.request.role)
        .sort();

      expect(validatorRoles).toHaveLength(2);
      assert.ok(Array.isArray(terminal.validation_receipt_statuses));

      const validationStatuses = terminal.validation_receipt_statuses.map((receipt) =>
        requireRecord(receipt, 'terminal validation receipt'),
      );

      const observedRoles = validationStatuses.map(({ validator_role }) => {
        assert.ok(isStringValue(validator_role));

        return validator_role;
      });

      expect(observedRoles.sort()).toEqual(validatorRoles);

      for (const receipt of validationStatuses) {
        expect(receipt).toMatchObject({ verdict: 'pass', implementation_fingerprint: sourceScope.digest });
        expect(receipt.receipt_id).toBeTypeOf('string');
      }

      expect(terminal.test_receipt_status).toMatchObject({
        status: 'pass',
        implementation_fingerprint: sourceScope.digest,
        classification: 'caller_report_consistency',
        test_execution_verified: false,
      });
      expect(requireRecord(terminal.test_receipt_status, 'terminal test receipt').receipt_id).toBeTypeOf('string');
      const instruction = requireRecord(terminal.delivery_instruction, 'terminal delivery instruction');
      expect(instruction).toMatchObject({
        implementation_fingerprint: sourceScope.digest,
        destination: deliveryProposal.destination,
        order: deliveryProposal.order,
      });
      expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
      expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
      const currentSourcePath = path.join(fixture.root, 'AGENT.sidecar.md');
      const currentSourceBytes = readFileSync(currentSourcePath);

      try {
        writeFileSync(
          currentSourcePath,
          Buffer.concat([currentSourceBytes, Buffer.from('\nchanged terminal Source\n')]),
        );
        await assert.rejects(run(runArgs), { code: 'GAP-VIDA-RUN-CONTEXT-001' });
        expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
        expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
      } finally {
        writeFileSync(currentSourcePath, currentSourceBytes);
      }

      expect(readFileSync(currentSourcePath)).toEqual(currentSourceBytes);
      const terminalRetry = await publicRun([]);
      expect(terminalRetry.delivery_instruction).toEqual(instruction);
      expect(terminalRetry.validation_receipt_statuses).toEqual(terminal.validation_receipt_statuses);
      expect(terminalRetry.test_receipt_status).toEqual(terminal.test_receipt_status);
      expect(terminalRetry.state_version).toEqual(terminalJournal.version);
      expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
      expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
      completed = true;
    } finally {
      fixture?.close(() => completed);
    }
  }, 90_000);
}

test('run special commands reject malformed separate signals before helper dispatch', async () => {
  const messages = [
    'Initial source continuation requires its exact separate signal',
    'Unprepared recovery requires its exact separate signal',
    'Completed Source report recovery requires its exact separate signal',
    'Failed prewriter transition requires its exact separate signal',
    'Failed prewriter owner recovery requires its exact separate signal',
    'Recovery review requires its exact separate signal',
    'Historical release requires its exact separate signal',
    'Historical normalization resume requires its exact separate signal',
    'Historical terminal synthesis capture requires its exact separate signal',
    'Unissued owner release requires its exact separate signal',
    'Settled research release requires its exact separate signal',
    'Readonly bookkeeping release requires its exact separate signal',
    'Interrupted Source retirement requires its exact separate signal',
    'Readonly release requires separate exact signal',
    'Retired-source capture requires its exact separate capture signal',
    'Stopped-source capture requires exact separate capture signal',
    'Terminal owner release requires its exact separate signal',
    'Expired terminal assurance requires its exact separate signal',
  ];

  expect(runSpecialModeOptions).toHaveLength(messages.length);
  const precedingSelectors = new Set<string>();

  for (const [index, contract] of runSpecialModeOptions.entries()) {
    const message = messages[index];

    if (!message) throw new Error(`Missing special-command refusal for ${contract.selector}`);

    for (const args of [
      [contract.selector, 'false'],
      ['--mode', 'true', contract.selector],
    ])
      await assert.rejects(run(args), (error: unknown) => error instanceof Error && error.message === message);

    for (const conflict of contract.conflicts ?? []) {
      if (precedingSelectors.has(conflict)) continue;
      await assert.rejects(
        run([contract.selector, 'true', conflict, 'true']),
        (error: unknown) => error instanceof Error && error.message === message,
      );
    }

    precedingSelectors.add(contract.selector);
  }
});

if (mutationMode || v8CoverageMode || nativeCoverageMode) {
  test('task-source routing rejects mixed, invalid and incomplete options before project side effects', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-task-source-cli-'));
    const before = readdirSync(root).sort();
    let completed = false;

    const cases = [
      {
        args: [
          '--project-root',
          root,
          '--task-source-operation',
          'inspect',
          '--task-source-request',
          'request.json',
          '--repository',
          'mutation-repository',
        ],
      },
      {
        args: ['--project-root', root, '--task-source-operation', 'mutate', '--task-source-request', 'request.json'],
      },
      {
        args: ['--project-root', root, '--task-source-operation', 'report', '--task-source-request', 'request.json'],
      },
      {
        args: [
          '--project-root',
          root,
          '--task-source-operation',
          'inspect',
          '--task-source-request',
          'request.json',
          '--task-source-report',
          'report.json',
        ],
      },
    ];

    try {
      for (const scenario of cases) {
        await Promise.resolve(
          expect(run(scenario.args)).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CLI-001',
            message:
              'Task source operations require --project-root ABSOLUTE_PATH, --task-source-operation prepare|inspect|issue|report|recover and --task-source-request RELATIVE_PATH; report also requires --task-source-report RELATIVE_PATH.',
          }),
        );
        expect(readdirSync(root).sort()).toEqual(before);
      }

      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed task-source CLI fixture: ${root}\n`);
    }
  });

  test('public run handles delivered-work inspect, issue retry, report retry and conflict without opening the old engine', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-continuation-'));
    let completed = false;

    try {
      const fixtureSetup = createFixture(root, 'vida-agent', false, (configText) => {
        const workflowMarker = '  implementation_change:\n';
        const workflowStart = configText.indexOf(workflowMarker);
        const nextWorkflowHeader = /\n  [A-Za-z0-9_-]+:\n/g;
        nextWorkflowHeader.lastIndex = workflowStart + workflowMarker.length;
        const nextWorkflowMatch = nextWorkflowHeader.exec(configText);

        if (workflowStart < 0 || !nextWorkflowMatch)
          throw new Error('Implementation-change workflow boundaries are unavailable');
        const nextWorkflowStart = nextWorkflowMatch.index;

        const workflowText = configText.slice(workflowStart, nextWorkflowStart),
          validateStageMarker = '      - id: validate_parallel\n';

        if (workflowText.split(validateStageMarker).length !== 2)
          throw new Error('Implementation-change validation stage is unavailable or ambiguous');

        return (
          configText.slice(0, workflowStart) +
          workflowText.replace(
            validateStageMarker,
            '      - id: validate_parallel\n        context_source_ids:\n          - project-context\n',
          ) +
          configText.slice(nextWorkflowStart)
        );
      });

      const contextSourceBytes = Buffer.from(
          '# Project-owned continuation context\nRetained review instructions for this fixture.\n',
        ),
        contextSourcePath = path.join(root, 'AGENT.sidecar.md');

      writeFileSync(contextSourcePath, contextSourceBytes);
      const { config } = fixtureSetup;

      const workId = 'work-' + randomUUID(),
        nativeSessionHandle = 'fixture-continuation-thread',
        project = config.projects[0],
        sourcePath = path.join(root, 'src', 'task.ts');

      if (!project) throw Error('fixture project is missing');
      const projectId = project.project_id;
      trackContinuationFixtureRoot(root);
      mkdirSync(path.join(root, '.git'), { recursive: true });
      mkdirSync(path.dirname(sourcePath), { recursive: true });
      writeFileSync(sourcePath, 'original current task source\n');

      const repositoryAccess = requireSafeRepositoryAccess(root),
        originalSource = snapshotDeclaredSources(repositoryAccess, ['src/task.ts']),
        workspaceId = deriveWorkspaceId(config.repository.repository_id, root),
        identity: WorkIdentity = {
          repository_id: config.repository.repository_id,
          project_ids: config.projects.map((project) => project.project_id).sort(),
          integrations_digest: loadProjectSetContext(root, config, config.repository.repository_id, [projectId])
            .integrations_digest,
          work_id: workId,
        },
        workItem = {
          schema: 'WorkItem/v1',
          id: workId,
          provider: 'local',
          provider_type: 'Task',
          canonical_kind: 'task',
          intent: 'implementation_change',
          project_id: projectId,
          title: 'Review retained terminal synthesis',
          description: 'Retain the original result for one current read-only review.',
          risk_flags: [],
          labels: [],
        },
        intakePath = `.agent/work/${workId}/local-session-intake.v1.json`,
        intakeBytes = Buffer.from(
          JSON.stringify({
            schema: 'VidaLocalSessionIntake/v1',
            work_item: workItem,
            native_session_handle: nativeSessionHandle,
          }),
        );

      mkdirSync(path.dirname(path.join(root, intakePath)), { recursive: true });
      writeFileSync(path.join(root, intakePath), intakeBytes);

      const fixture = await continuationFixture({
        root,
        config,
        identity,
        workspaceId,
        databasePath: sessionHandoffDatabasePath(root, config),
        repositoryRoot: root,
        workflowId: 'implementation_change',
        nativeSessionHandle,
        runId: 'run-' + randomUUID(),
        workItemDigest: canonicalJsonDigest(workItem),
        intakeArtifacts: [
          {
            artifact_id: 'local-session-intake',
            schema: 'VidaLocalSessionIntake/v1',
            path: intakePath,
            sha256: createHash('sha256').update(intakeBytes).digest('hex'),
            stage_id: 'intake',
            source_revision: originalSource.digest,
            scope_id: 'scope-fixture',
            ac_ids: ['AC-1'],
          },
        ],
        originalSource,
      });

      let snapshotSpy: QuerySpyHandle | undefined;
      let bridgeSpy: QuerySpyHandle | undefined;

      try {
        const currentSourceScope = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']),
          selection: WorkItemSelection = {
            team: 'default-development',
            kind: 'task',
            intent: 'implementation_change',
            project: projectId,
            risk_flags: [],
            labels: [],
          },
          context: SessionHandoffContext = { work_id: workId, attempt: 1, scope_digest: currentSourceScope.digest };

        let candidate: SessionAgentAction | undefined;

        for (let waveIndex = 0; waveIndex < 16 && !candidate; waveIndex++)
          candidate = sessionActionsForWave(config, selection, context, 'implementation_change', waveIndex, []).find(
            (action) => action.stage_id === 'validate_parallel' && action.role === 'correctness-validator',
          );

        if (!candidate) throw Error('fixture correctness validator action is missing');

        const configuredContext = configuredContextForStage(
            root,
            config,
            'implementation_change',
            candidate.stage_id,
            context,
          ),
          actionRequest = buildSessionBridgeRequest({
            runId: fixture.runId,
            workflowId: 'implementation_change',
            configDigest: runtimeConfigDigest(config),
            context,
            waveIndex: candidate.wave_index,
            action: candidate,
            configuredContext,
            priorResults: [],
          }),
          expectedContextEntry = {
            id: 'project-context',
            kind: 'local' as const,
            location: 'AGENT.sidecar.md',
            title: 'Project-owned requirements and source map',
            status: 'local_excerpt' as const,
            sha256: createHash('sha256').update(contextSourceBytes).digest('hex'),
            bytes: contextSourceBytes.length,
            content: contextSourceBytes.toString('utf8'),
            truncated: false,
          },
          expectedContextDigest = canonicalJsonDigest({
            schema: 'ConfiguredContext/v1',
            work_id: workId,
            attempt: 1,
            entries: [expectedContextEntry],
          }),
          request: DeliveredWorkContinuationRequest = continuationRequestFor(fixture, {
            currentSourceScope,
            targetConfigDigest: runtimeConfigDigest(config),
            actionRequest,
          }),
          planBody: Omit<Parameters<typeof applyDeliveredWorkContinuationPlan>[0]['plan'], 'digest'> = {
            schema: 'VidaDeliveredWorkContinuationPlan/v1',
            repair_id: 'run-entry-continuation-' + randomUUID(),
            actor: 'fixture-owner',
            timestamp: new Date().toISOString(),
            source_transition_id: request.sourceTransition.operation_id,
            runtime_code_paths: ['vida-agent/src/runtime-kernel.ts'],
            request,
          },
          plan = { ...planBody, digest: canonicalJsonDigest(planBody) };

        expect(configuredContext?.entries).toEqual([expectedContextEntry]);
        expect(configuredContext?.digest).toBe(expectedContextDigest);
        expect(actionRequest.configured_context_digest).toBe(expectedContextDigest);
        expect(actionRequest.configured_context_files).toEqual([
          { path: 'AGENT.sidecar.md', sha256: expectedContextEntry.sha256 },
        ]);
        expect(configuredContext?.entries[0]?.bytes).toBe(contextSourceBytes.length);
        await applyDeliveredWorkContinuationPlan({
          database: fixture.db,
          root,
          workspaceId,
          plan,
          rebuildPlan: async () => plan,
        });

        const initial = fixture.store.readDeliveredWorkContinuation(identity, 1),
          args = [
            '--project-root',
            root,
            '--repository',
            config.repository.repository_id,
            '--project',
            projectId,
            '--work-path',
            'src/task.ts',
            '--work-id',
            workId,
            '--attempt',
            '1',
            '--scope-digest',
            currentSourceScope.digest,
            '--team',
            'default-development',
            '--kind',
            'task',
            '--intent',
            'implementation_change',
            '--workflow',
            'implementation_change',
          ],
          expected = (version: StateVersion) => [
            '--expected-revision',
            String(version.revision),
            '--expected-digest',
            version.digest,
          ],
          engine = await import('../src/orchestration/session-engine-snapshot.ts');

        snapshotSpy = spyOn(engine, 'readSessionEngineSnapshot');
        bridgeSpy = spyOn(MastraSessionBridge, 'open');

        if (!initial) throw Error('fixture continuation state is missing');
        expect(initial.action_status).toBe('unissued');
        fixture.closeDatabase();
        acquireStorageReadAdmission(root, workspaceId, sessionHandoffDatabaseRelativePath(config)).close();

        const contextHostBefore = inspectHostWorkspaceDatabase(
            root,
            sessionHandoffDatabaseRelativePath(config),
            workspaceId,
          ),
          reconciliationProofPath = path.join(root, '.agent', 'work', workId, 'unwritten-reconciliation-proof.json');

        await Promise.resolve(
          expect(
            run([
              ...args,
              ...expected(requireStateVersion(initial.journal.version)),
              '--reconcile',
              reconciliationProofPath,
            ]),
          ).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-EXECUTION-001',
            message: 'Delivered-work review does not permit native-attempt reconciliation.',
          }),
        );
        expect(inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId)).toEqual(
          contextHostBefore,
        );
        expect(existsSync(reconciliationProofPath)).toBe(false);
        expect(snapshotSpy).not.toHaveBeenCalled();
        expect(bridgeSpy).not.toHaveBeenCalled();

        const mismatchedScopeDigest =
          (currentSourceScope.digest[0] === '0' ? '1' : '0') + currentSourceScope.digest.slice(1);

        expect(mismatchedScopeDigest).toMatch(/^[a-f0-9]{64}$/u);

        const mismatchedScopeArgs = args.map((value, index) =>
          args[index - 1] === '--scope-digest' ? mismatchedScopeDigest : value,
        );

        const mismatchedWorkflowArgs = args.map((value, index) =>
          args[index - 1] === '--intent' || args[index - 1] === '--workflow' ? 'task_execution' : value,
        );

        for (const refusalArgs of [mismatchedScopeArgs, mismatchedWorkflowArgs]) {
          await Promise.resolve(
            expect(run([...refusalArgs, '--inspect', 'true'])).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CONTEXT-001',
              message: 'Delivered-work review differs from the current Work, Journal or workflow.',
            }),
          );
          expect(inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId)).toEqual(
            contextHostBefore,
          );
          expect(snapshotSpy).not.toHaveBeenCalled();
          expect(bridgeSpy).not.toHaveBeenCalled();
        }

        const staleContextErrors: unknown[] = [];

        try {
          writeFileSync(
            contextSourcePath,
            Buffer.from(contextSourceBytes.toString('utf8') + 'Changed after capture.\n'),
          );
          await Promise.resolve(
            expect(run([...args, '--inspect', 'true'])).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CONTEXT-001',
              message: 'Delivered-work review action or configured context is stale.',
            }),
          );
          expect(inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId)).toEqual(
            contextHostBefore,
          );
          expect(snapshotSpy).not.toHaveBeenCalled();
          expect(bridgeSpy).not.toHaveBeenCalled();
        } catch (error) {
          staleContextErrors.push(error);
        } finally {
          try {
            writeFileSync(contextSourcePath, contextSourceBytes);
          } catch (restoreError) {
            staleContextErrors.push(restoreError);
          }
        }

        if (staleContextErrors.length === 1) throw staleContextErrors[0];

        if (staleContextErrors.length > 1)
          throw new AggregateError(staleContextErrors, 'Stale-context assertion and restoration both failed');
        expect(readFileSync(contextSourcePath)).toEqual(contextSourceBytes);
        const inspected = parseTestRunPayload(await runSuccessfully([...args, '--inspect', 'true']));
        expect(inspected.status).toBe('continuation_review_ready');
        const inspectedActions = requireNextActions(inspected);
        expect(inspectedActions).toHaveLength(1);
        expect(inspectedActions[0]?.historical_review_input?.body_sha256).toBe(fixture.capture.body_sha256);
        expect(inspected.accepted_result).toBe(false);
        const assurancePath = path.join(root, '.agent', 'work', workId, 'unissued-assurance.json');
        const hostRelativePath = sessionHandoffDatabaseRelativePath(config);
        expect(existsSync(path.join(root, hostRelativePath))).toBe(true);
        const hostBeforeAssurance = inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId);
        await Promise.resolve(
          expect(
            run([
              ...args,
              ...expected(requireStateVersion(inspected.state_version)),
              '--prepare-assurance',
              assurancePath,
            ]),
          ).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'The retained-source review must be reported before final assurance or correction.',
          }),
        );
        expect(existsSync(assurancePath)).toBe(false);
        expect(inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId)).toEqual(hostBeforeAssurance);
        const witnessDirectory = path.join(root, '.agent', 'cutover', 'unadmitted-witness');
        expect(existsSync(witnessDirectory)).toBe(false);
        expect(hostBeforeAssurance.work.some((entry) => entry.identity.work_id === workId)).toBe(true);
        await Promise.resolve(
          expect(
            run([
              ...args.map((value, index) => (args[index - 1] === '--work-id' ? 'unadmitted-witness-work' : value)),
              '--export-staged-witness',
              'unadmitted-witness',
              '--payload-manifest-sha256',
              'a'.repeat(64),
            ]),
          ).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Current admitted Work lifecycle risk is unavailable.',
          }),
        );
        expect(existsSync(witnessDirectory)).toBe(false);
        expect(inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId)).toEqual(hostBeforeAssurance);

        const issued = parseTestRunPayload(
          await runSuccessfully([
            ...args,
            ...expected(requireStateVersion(inspected.state_version)),
            '--issue-wave',
            'true',
          ]),
        );

        expect(issued.status).toBe('issued');
        const issuedActions = requireIssuedActions(issued);
        expect(issuedActions).toHaveLength(1);
        expect(issuedActions[0]?.historical_review_input?.body_sha256).toBe(fixture.capture.body_sha256);
        const issuedStateVersion = requireStateVersion(issued.state_version);

        const issueRetry = parseTestRunPayload(
          await runSuccessfully([...args, ...expected(issuedStateVersion), '--issue-wave', 'true']),
        );

        expect(issueRetry.status).toBe('wave_retrieved');
        const retryActions = requireIssuedActions(issueRetry);
        expect(retryActions[0]?.issue_id).toBe(issuedActions[0]?.issue_id);
        expect(retryActions[0]?.prior_issue_outcome).toBe('unknown');

        const reportPath = path.join(root, '.agent', 'work', workId, 'review-report.json'),
          observationBody = (summary: string) => {
            const issuedAction = issuedActions[0];

            if (!issuedAction || !isStringValue(issuedAction.issue_id))
              throw Error('historical review issuance is missing');

            const observation = {
              schema: 'VidaSessionObservation/v1',
              action_id: issuedAction.request.action_id,
              issue_id: issuedAction.issue_id,
              agent_id: 'fixture:correctness-validator',
              tool_call_ref: 'fixture:review-call',
              status: 'reported_complete',
              summary,
              output_digest: canonicalJsonDigest(summary),
              evidence_refs: ['fixture:review-evidence'],
            };

            return JSON.stringify(observation);
          };

        writeFileSync(reportPath, observationBody('Reviewed the retained synthesis without accepting it.'));

        const reported = parseTestRunPayload(
          await runSuccessfully([...args, ...expected(issuedStateVersion), '--report', reportPath]),
        );

        expect(reported.status).toBe('continuation_review_reported');
        expect(reported.accepted_result).toBe(false);
        expect(reported.runtime_accepted).toBe(false);

        const reportRetry = parseTestRunPayload(
          await runSuccessfully([
            ...args,
            ...expected(requireStateVersion(reported.state_version)),
            '--report',
            reportPath,
          ]),
        );

        expect(reportRetry.status).toBe('report_retrieved');
        expect(reportRetry.state_version).toEqual(reported.state_version);
        expect(reportRetry.recorded_observation).toEqual(reported.reported_observation);
        writeFileSync(reportPath, observationBody('Conflicting retry must be denied.'));
        await Promise.resolve(
          expect(
            run([...args, ...expected(requireStateVersion(reported.state_version)), '--report', reportPath]),
          ).rejects.toThrow(/retry differs/),
        );
        expect(snapshotSpy).not.toHaveBeenCalled();
        expect(bridgeSpy).not.toHaveBeenCalled();
      } finally {
        snapshotSpy?.mockRestore();
        bridgeSpy?.mockRestore();
        fixture.closeDatabase();
      }

      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed run continuation fixture: ${root}\n`);
    }
  });

  test('owned run fixtures pin the selected bundle before the child starts', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-cache-owner-'));
    const bundleRoot = path.join(root, 'vida-agent');
    const entrypoint = path.join(bundleRoot, 'bin', 'run.ts');
    const fixture = ownedMutationFixture(root, 5_000, bundleRoot);
    const inherited = process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
    let completed = false;

    try {
      mkdirSync(path.dirname(entrypoint), { recursive: true });
      cpSync(path.join(packageRoot, '.bun-version'), path.join(bundleRoot, '.bun-version'));
      cpSync(path.join(packageRoot, 'package.json'), path.join(bundleRoot, 'package.json'));
      writeFileSync(
        entrypoint,
        'console.log(JSON.stringify({cache: process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH, entry: import.meta.url}));\n',
      );

      const derived = pinnedEnvironment(
        process.execPath,
        { BUN_RUNTIME_TRANSPILER_CACHE_PATH: undefined },
        packageRoot,
      ).BUN_RUNTIME_TRANSPILER_CACHE_PATH;

      assert.ok(derived);

      for (const cache of [derived, '0', path.join(root, 'explicit-cache')]) {
        process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = cache;
        const observed = fixture.invokeInspection([]);
        const expected = pinnedEnvironment(process.execPath, process.env, bundleRoot).BUN_RUNTIME_TRANSPILER_CACHE_PATH;
        expect(observed).toEqual({ cache: expected, entry: pathToFileURL(entrypoint).href });

        if (cache === derived) expect(observed.cache).not.toBe(derived);
        else expect(observed.cache).toBe(cache);
      }

      completed = true;
    } finally {
      if (inherited === undefined) delete process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
      else process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = inherited;

      if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed or uncertain run cache fixture: ${root}\n`);
    }
  });

  const authorityRefusalSelector: Parameters<typeof forwardUpdateAuthority>[1] = {
    schema: 'ActiveRuntimeSelector/v1',
    generation: 'selected-generation',
    runtime: 'vida-agent',
    bundle_root: 'vida-agent',
    config_path: 'agent-runtime.config.v1.yaml',
    archive_manifest_sha256: 'a'.repeat(64),
    plan_sha256: 'b'.repeat(64),
  };

  const snapshotAuthorityMetadata = (file: string) => {
    const info = lstatSync(file, { bigint: true });

    return {
      device: info.dev,
      inode: info.ino,
      mode: info.mode,
      size: info.size,
      modified: info.mtimeNs,
      changed: info.ctimeNs,
    };
  };

  test('forward journal parser returns JSON records and rejects non-record lines', () => {
    const events = [
      { schema: 'VidaForwardUpdateEvent/v1', phase: 'documentation_closeout_verified', operation_id: 'first' },
      { schema: 'VidaForwardUpdateEvent/v1', phase: 'retained', operation_id: 'second' },
    ];

    expect(parseForwardJournal(events.map((event) => JSON.stringify(event)).join('\n'))).toEqual(events);
    expect(() => parseForwardJournal('[]')).toThrow('leaf forward journal event is invalid');
  });

  const buildForwardRefusalFixture = (
    root: string,
    change: (records: {
      plan: Record<string, unknown>;
      authorization: Record<string, unknown>;
      parent: Record<string, unknown>;
      evidence: Record<string, unknown>[];
    }) => void,
  ) => {
    const digestRecord = (value: unknown) => createHash('sha256').update(record(value)).digest('hex');
    const generation = 'fixture-forward-child';
    const parentGeneration = 'fixture-forward-parent';
    const archiveManifestSha256 = 'a'.repeat(64);
    const oldPayloadManifestSha256 = 'c'.repeat(64);
    const newPayloadManifestSha256 = 'e'.repeat(64);

    const parent = {
      schema: 'ActiveRuntimeSelector/v1',
      generation: parentGeneration,
      runtime: 'vida-agent',
      bundle_root: 'vida-agent',
      config_path: 'agent-runtime.config.v1.yaml',
      archive_manifest_sha256: archiveManifestSha256,
      plan_sha256: 'b'.repeat(64),
      payload_manifest_sha256: oldPayloadManifestSha256,
      state_policy: 'forward_only_preserve_work',
      activation_decision_sha256: '8'.repeat(64),
    };

    const changed = [
      {
        path: 'vida-agent/bin/run.mjs',
        old_sha256: 'd'.repeat(64),
        new_sha256: 'e'.repeat(64),
        old_size: 1,
        new_size: 1,
      },
    ];

    const evidence: Record<string, unknown>[] = [
      {
        kind: 'assurance',
        path: 'fixture-assurance.json',
        sha256: '1'.repeat(64),
        reverse_path: 'fixture-assurance-reverse.json',
        reverse_sha256: '2'.repeat(64),
        status: 'passed',
      },
      {
        kind: 'correctness',
        path: 'fixture-correctness.json',
        sha256: '3'.repeat(64),
        reverse_path: 'fixture-correctness-reverse.json',
        reverse_sha256: '4'.repeat(64),
        status: 'passed',
      },
      {
        kind: 'security',
        path: 'fixture-security.json',
        sha256: '5'.repeat(64),
        reverse_path: 'fixture-security-reverse.json',
        reverse_sha256: '6'.repeat(64),
        status: 'passed',
      },
    ];

    const plan = {
      schema: 'VidaForwardUpdateMaintenance/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      parent_generation: parentGeneration,
      parent_selector_sha256: digestRecord(parent),
      parent_cutoff_sha256: '7'.repeat(64),
      first_admitted_work_attempt: null,
      old_payload_manifest_sha256: oldPayloadManifestSha256,
      new_payload_manifest_sha256: newPayloadManifestSha256,
      changed,
      preserved_mutable_outputs: [],
    };

    const authorization = {
      schema: 'VidaForwardUpdateAuthorization/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      outcome: 'approved',
      pointer: 'fixture:untrusted-forward-parser-input',
      plan_sha256: digestRecord(plan),
      evidence,
    };

    change({ plan, authorization, parent, evidence });
    plan.parent_selector_sha256 = digestRecord(parent);
    authorization.plan_sha256 = digestRecord(plan);

    const decision = {
      schema: 'VidaForwardUpdateDecision/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      plan_sha256: digestRecord(plan),
      authorization_sha256: digestRecord(authorization),
      selector_intent_sha256: '',
      outcome: 'approved',
    };

    const selectorIntent: Parameters<typeof forwardUpdateAuthority>[1] = {
      schema: 'ActiveRuntimeSelector/v1',
      generation,
      runtime: 'vida-agent',
      bundle_root: 'vida-agent',
      config_path: 'agent-runtime.config.v1.yaml',
      archive_manifest_sha256: parent.archive_manifest_sha256,
      plan_sha256: digestRecord(plan),
      payload_manifest_sha256: newPayloadManifestSha256,
      state_policy: 'forward_only_preserve_work',
    };

    decision.selector_intent_sha256 = digestRecord(selectorIntent);
    const selector = { ...selectorIntent, activation_decision_sha256: digestRecord(decision) };
    const selectorSha = digestRecord(selector);

    const commit = {
      schema: 'VidaForwardUpdateSelectorCommit/v1',
      operation_id: generation,
      plan_sha256: selector.plan_sha256,
      decision_sha256: selector.activation_decision_sha256,
      selector_sha256: selectorSha,
    };

    const cutoff = {
      schema: 'VidaNewWorkCutoffWitness/v1',
      generation,
      selector_sha256: selectorSha,
      first_admitted_work_attempt: plan.first_admitted_work_attempt,
    };

    const release = {
      schema: 'VidaForwardUpdateRelease/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      lock_sha256: digestRecord(plan),
      status: 'released_by_explicit_operator_action',
    };

    mkdirSync(root, { recursive: true });
    writeFileSync(path.join(root, 'forward-intent.v1.json'), record(plan));
    writeFileSync(path.join(root, 'forward-authorization.v1.json'), record(authorization));
    writeFileSync(path.join(root, 'forward-decision.v1.json'), record(decision));
    writeFileSync(path.join(root, 'forward-selector-commit.v1.json'), record(commit));
    writeFileSync(path.join(root, 'parent-selector.v1.json'), record(parent));
    writeFileSync(path.join(root, 'maintenance-lock.released.v1.json'), record(plan));
    writeFileSync(path.join(root, 'maintenance-release.v1.json'), record(release));
    writeFileSync(path.join(root, 'cutoff-witness.json'), record(cutoff));

    return { selector, selectorSha };
  };

  const buildForwardLeafFixture = (
    projectRoot: string,
    parentSelector: Parameters<typeof forwardUpdateAuthority>[1],
    parentSelectorSha: string,
    parentCutoffSha: string,
    parentManifest: {
      schema: string;
      files: { path: string; sha256: string; size: number; source_path?: string; source_sha256?: string }[];
      unresolved_integration_paths: unknown[];
    },
    preservedMutableOutput?: Record<string, string>,
    documentationChange?: { path: string; bytes: Uint8Array },
    options: {
      generation?: string;
      launcher?: Uint8Array;
      additionalChanges?: { path: string; bytes: Uint8Array }[];
      additionalPreservedMutableOutputs?: Record<string, string>[];
      additionalSuccessorFiles?: {
        path: string;
        bytes: Uint8Array;
        source_path: string;
        source_sha256: string;
      }[];
      additionalRetiredPaths?: string[];
      omitPlanChangedPaths?: string[];
    } = {},
  ) => {
    const digestBytes = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const generation = options.generation ?? 'fixture-forward-leaf';
    const forwardRoot = path.join(projectRoot, '.agent', 'cutover', generation);
    mkdirSync(forwardRoot, { recursive: true });

    const launcher = Buffer.from(options.launcher ?? 'fixture selected forward launcher\n');
    const launcherSha = digestBytes(launcher);
    const launcherEntry = parentManifest.files.find((entry) => entry.path === 'vida-agent/bin/run.mjs');

    if (!launcherEntry) throw new Error('forward fixture parent launcher is missing');

    const documentationChanges = [
      ...(documentationChange ? [documentationChange] : []),
      ...(options.additionalChanges ?? []),
    ];

    const documentationEntries = documentationChanges.map((change) => {
      const entry = parentManifest.files.find((candidate) => candidate.path === change.path);

      if (!entry) throw new Error(`forward fixture parent documentation is missing: ${change.path}`);

      return { change, entry };
    });

    if (new Set(documentationChanges.map((change) => change.path)).size !== documentationChanges.length)
      throw new Error('forward fixture repeats a documentation path');
    const documentationChangeByPath = new Map(documentationChanges.map((change) => [change.path, change]));

    const successorManifest = {
      schema: parentManifest.schema,
      files: [
        ...parentManifest.files
          .filter((entry) => !(options.additionalRetiredPaths ?? []).includes(entry.path))
          .map((entry) => {
            const change = documentationChangeByPath.get(entry.path);

            if (entry.path === 'vida-agent/bin/run.mjs') {
              const launcherManifestEntry = {
                path: entry.path,
                sha256: launcherSha,
                size: launcher.length,
              };

              if (entry.source_sha256 !== undefined)
                Object.assign(launcherManifestEntry, { source_sha256: launcherSha });

              return launcherManifestEntry;
            }

            return change ? { path: entry.path, sha256: digestBytes(change.bytes), size: change.bytes.length } : entry;
          }),
        ...(options.additionalSuccessorFiles ?? []).map(({ path, bytes, source_path, source_sha256 }) => ({
          path,
          sha256: digestBytes(bytes),
          size: bytes.length,
          source_path,
          source_sha256,
        })),
      ],
      unresolved_integration_paths: parentManifest.unresolved_integration_paths,
    };

    const oldManifestSha = digestBytes(record(parentManifest));
    const newManifestSha = digestBytes(record(successorManifest));

    const changed = [
      {
        path: 'vida-agent/bin/run.mjs',
        old_sha256: launcherEntry.sha256,
        new_sha256: launcherSha,
        old_size: launcherEntry.size,
        new_size: launcher.length,
      },
      ...documentationEntries.map(({ change, entry }) => ({
        path: change.path,
        old_sha256: entry.sha256,
        new_sha256: digestBytes(change.bytes),
        old_size: entry.size,
        new_size: change.bytes.length,
      })),
      ...(options.additionalSuccessorFiles ?? []).map(({ path, bytes }) => ({
        path,
        old_sha256: null,
        new_sha256: digestBytes(bytes),
        old_size: null,
        new_size: bytes.length,
      })),
    ].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

    const omittedPlanChanges = new Set(options.omitPlanChangedPaths ?? []);

    if ([...omittedPlanChanges].some((item) => !changed.some((entry) => entry.path === item)))
      throw new Error('forward fixture omitted plan path is not changed');

    const plan = {
      schema: 'VidaForwardUpdateMaintenance/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      parent_generation: parentSelector.generation,
      parent_selector_sha256: parentSelectorSha,
      parent_cutoff_sha256: parentCutoffSha,
      first_admitted_work_attempt: null,
      old_payload_manifest_sha256: oldManifestSha,
      new_payload_manifest_sha256: newManifestSha,
      changed: changed.filter((entry) => !omittedPlanChanges.has(entry.path)),
      preserved_mutable_outputs: [
        ...(preservedMutableOutput ? [preservedMutableOutput] : []),
        ...(options.additionalPreservedMutableOutputs ?? []),
      ],
    };

    const planSha = digestBytes(record(plan));
    const evidence: Record<string, unknown>[] = [];

    for (const kind of ['assurance', 'correctness', 'security'] as const) {
      const reviewPath = `.agent/cutover/${generation}/${kind}-review.json`;
      const reversePath = `.agent/cutover/${generation}/${kind}-reverse.json`;
      const attribution = { actor: `fixture-${kind}`, history_id: `history-${kind}`, native_tool_ref: `tool-${kind}` };

      const review = {
        schema: 'VidaForwardReviewReceipt/v1',
        operation_id: generation,
        kind,
        ...attribution,
        sealed_fingerprint: planSha,
        fresh_blind: true,
        verdict: 'pass',
        scope_reviewed: 'complete',
      };

      const reviewSha = digestBytes(record(review));

      const reverse = {
        schema: 'VidaForwardReverseValidation/v1',
        operation_id: generation,
        kind,
        actor: attribution.actor,
        history_id: attribution.history_id,
        sealed_fingerprint: planSha,
        review_sha256: reviewSha,
        result: 'pass',
      };

      const reverseSha = digestBytes(record(reverse));
      writeFileSync(path.join(projectRoot, ...reviewPath.split('/')), record(review));
      writeFileSync(path.join(projectRoot, ...reversePath.split('/')), record(reverse));
      evidence.push({
        kind,
        path: reviewPath,
        sha256: reviewSha,
        reverse_path: reversePath,
        reverse_sha256: reverseSha,
        status: 'passed',
      });
    }

    const authorization = {
      schema: 'VidaForwardUpdateAuthorization/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      outcome: 'approved',
      pointer: 'fixture:forward-leaf-read-only-validation',
      plan_sha256: planSha,
      evidence,
    };

    const selectorIntent: Parameters<typeof forwardUpdateAuthority>[1] = {
      schema: 'ActiveRuntimeSelector/v1',
      generation,
      runtime: 'vida-agent',
      bundle_root: 'vida-agent',
      config_path: 'agent-runtime.config.v1.yaml',
      archive_manifest_sha256: parentSelector.archive_manifest_sha256,
      plan_sha256: planSha,
      payload_manifest_sha256: newManifestSha,
      state_policy: 'forward_only_preserve_work',
    };

    const decision = {
      schema: 'VidaForwardUpdateDecision/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      plan_sha256: planSha,
      authorization_sha256: digestBytes(record(authorization)),
      selector_intent_sha256: digestBytes(record(selectorIntent)),
      outcome: 'approved',
    };

    const selector = { ...selectorIntent, activation_decision_sha256: digestBytes(record(decision)) };
    const selectorSha = digestBytes(record(selector));

    const release = {
      schema: 'VidaForwardUpdateRelease/v1',
      operation_id: generation,
      operator: 'fixture-owner',
      lock_sha256: digestBytes(record(plan)),
      status: 'released_by_explicit_operator_action',
    };

    const cutoff = {
      schema: 'VidaNewWorkCutoffWitness/v1',
      generation,
      selector_sha256: selectorSha,
      first_admitted_work_attempt: null,
    };

    const commit = {
      schema: 'VidaForwardUpdateSelectorCommit/v1',
      operation_id: generation,
      plan_sha256: planSha,
      decision_sha256: selector.activation_decision_sha256,
      selector_sha256: selectorSha,
    };

    writeFileSync(path.join(forwardRoot, 'forward-intent.v1.json'), record(plan));
    writeFileSync(path.join(forwardRoot, 'forward-authorization.v1.json'), record(authorization));
    writeFileSync(path.join(forwardRoot, 'forward-decision.v1.json'), record(decision));
    writeFileSync(path.join(forwardRoot, 'forward-selector-commit.v1.json'), record(commit));
    writeFileSync(path.join(forwardRoot, 'parent-selector.v1.json'), record(parentSelector));
    writeFileSync(path.join(forwardRoot, 'parent-payload.manifest.v1.json'), record(parentManifest));
    writeFileSync(path.join(forwardRoot, 'successor-payload.manifest.v1.json'), record(successorManifest));
    writeFileSync(path.join(forwardRoot, 'maintenance-lock.released.v1.json'), record(plan));
    writeFileSync(path.join(forwardRoot, 'maintenance-release.v1.json'), record(release));
    writeFileSync(path.join(forwardRoot, 'cutoff-witness.json'), record(cutoff));
    mkdirSync(path.join(projectRoot, 'vida-agent', 'bin'), { recursive: true });
    writeFileSync(path.join(projectRoot, 'vida-agent', 'bin', 'run.mjs'), launcher);

    return {
      generation,
      generationRoot: forwardRoot,
      selector,
      selectorSha,
      cutoffSha: digestBytes(record(cutoff)),
      launcher,
      successorManifest,
    };
  };

  const buildRepairParentFixture = (
    root: string,
    parentManifest: {
      schema: string;
      files: { path: string; sha256: string; size: number }[];
      unresolved_integration_paths: unknown[];
    },
    successorManifest: {
      schema: string;
      files: { path: string; sha256: string; size: number }[];
      unresolved_integration_paths: unknown[];
    },
  ) => {
    const digestRecord = (value: unknown) => createHash('sha256').update(record(value)).digest('hex');
    const parentGeneration = 'fixture-forward-parent';
    const repairGeneration = 'fixture-forward-repair';
    const archiveManifestSha256 = 'a'.repeat(64);
    const parentManifestSha256 = digestRecord(parentManifest);
    const successorManifestSha256 = digestRecord(successorManifest);
    const parentLauncher = parentManifest.files.find((entry) => entry.path === 'vida-agent/bin/run.mjs');
    const successorLauncher = successorManifest.files.find((entry) => entry.path === 'vida-agent/bin/run.mjs');

    if (!parentLauncher || !successorLauncher) throw new Error('repair fixture launcher entry is missing');
    const parentRoot = path.join(root, '.agent', 'cutover', parentGeneration);
    const repairRoot = path.join(root, '.agent', 'cutover', repairGeneration);
    mkdirSync(parentRoot, { recursive: true });
    mkdirSync(repairRoot, { recursive: true });

    const parentEvidence = Object.fromEntries(
      ['parity', 'security', 'assurance', 'rollback', 'dev', 'staged_runtime'].map((kind) => {
        const relativePath = `.agent/cutover/${parentGeneration}/${kind}-evidence.json`;
        const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
        writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

        return [
          kind,
          {
            actor: 'fixture-owner',
            path: relativePath,
            pointer: `fixture:${kind}`,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            status: 'passed',
          },
        ];
      }),
    );

    const parentIntent = {
      schema: 'ActiveRuntimeSelector/v1',
      generation: parentGeneration,
      runtime: 'vida-agent',
      bundle_root: 'vida-agent',
      config_path: 'agent-runtime.config.v1.yaml',
      archive_manifest_sha256: archiveManifestSha256,
      plan_sha256: 'b'.repeat(64),
      payload_manifest_sha256: parentManifestSha256,
      state_policy: 'clean_start_no_ticket_transfer',
    };

    const parentDecision = {
      schema: 'VidaCutoverActivationDecision/v1',
      actor: 'fixture-owner',
      cutover_id: parentGeneration,
      evidence: parentEvidence,
      outcome: 'approved',
      payload_manifest_sha256: parentManifestSha256,
      plan_sha256: parentIntent.plan_sha256,
      pointer: 'fixture:prepared-parent',
      selector_intent_sha256: digestRecord(parentIntent),
    };

    const parentSelector = {
      ...parentIntent,
      activation_decision_sha256: digestRecord(parentDecision),
    };

    const parentSelectorSha = digestRecord(parentSelector);

    const parentLock = {
      schema: 'VidaCutoverMaintenanceLock/v1',
      cutover_id: parentGeneration,
      operator: 'fixture-owner',
      attestation: 'old_runtime_quiesced',
      archive_manifest_sha256: archiveManifestSha256,
      plan_sha256: parentSelector.plan_sha256,
      payload_manifest_sha256: parentManifestSha256,
      expected_file_count: 0,
      archive_manifest: { manifest_sha256: archiveManifestSha256 },
      plan: {
        schema: 'VidaPreparedInstallPlan/v1',
        plan_sha256: parentSelector.plan_sha256,
        payload_manifest_sha256: parentManifestSha256,
        archive_manifest_sha256: archiveManifestSha256,
      },
      state_policy: parentSelector.state_policy,
      activation_decision_path: `.agent/cutover/${parentGeneration}/activation-decision.v1.json`,
      activation_decision_sha256: parentSelector.activation_decision_sha256,
    };

    const parentCutoff = {
      schema: 'VidaNewWorkCutoffWitness/v1',
      generation: parentGeneration,
      selector_sha256: parentSelectorSha,
      first_admitted_work_attempt: null,
    };

    for (const [name, value] of [
      [
        'selector-commit.json',
        {
          schema: 'VidaPreparedSelectorCommit/v1',
          cutover_id: parentGeneration,
          plan_sha256: parentSelector.plan_sha256,
          activation_decision_sha256: parentSelector.activation_decision_sha256,
          selector_sha256: parentSelectorSha,
        },
      ],
      ['activation-decision.v1.json', parentDecision],
      [
        'prepared-install.json',
        {
          schema: 'VidaPreparedInstallJournal/v1',
          cutover_id: parentGeneration,
          plan_sha256: parentSelector.plan_sha256,
          archive_manifest_sha256: archiveManifestSha256,
          payload_manifest_sha256: parentManifestSha256,
          archive_scope: 'fixture-parent-scope',
          state_policy: parentSelector.state_policy,
          status: 'installing',
        },
      ],
      [
        'install-ready.json',
        {
          schema: 'VidaPreparedInstallReady/v1',
          cutover_id: parentGeneration,
          plan_sha256: parentSelector.plan_sha256,
          archive_scope: 'fixture-parent-scope',
          state_policy: parentSelector.state_policy,
          status: 'ready_for_selector',
        },
      ],
      ['maintenance-lock.released.v1.json', parentLock],
      [
        'maintenance-release.v1.json',
        {
          schema: 'VidaCutoverMaintenanceRelease/v1',
          cutover_id: parentGeneration,
          operator: 'fixture-owner',
          lock_sha256: digestRecord(parentLock),
          status: 'released_by_explicit_operator_action',
        },
      ],
      ['cutoff-witness.json', parentCutoff],
    ] as const)
      writeFileSync(path.join(parentRoot, name), record(value));

    const repairEvidence = ['assurance', 'correctness', 'security'].map((kind) => {
      const relativePath = `.agent/cutover/${repairGeneration}/${kind}-evidence.json`;
      const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
      writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

      return { kind, path: relativePath, sha256: createHash('sha256').update(bytes).digest('hex'), status: 'passed' };
    });

    const authorization = {
      schema: 'VidaActiveLauncherRepairAuthorization/v1',
      repair_id: repairGeneration,
      operator: 'fixture-owner',
      outcome: 'approved',
      pointer: 'fixture:forward-parent-repair',
      old_generation: parentGeneration,
      old_selector_sha256: parentSelectorSha,
      old_payload_manifest_sha256: parentManifestSha256,
      old_launcher_sha256: parentLauncher.sha256,
      new_payload_manifest_sha256: successorManifestSha256,
      new_launcher_sha256: successorLauncher.sha256,
      evidence: repairEvidence,
    };

    const repairPlan = {
      schema: 'VidaActiveLauncherRepairPlan/v1',
      repair_id: repairGeneration,
      operator: 'fixture-owner',
      parent_cutover_id: parentGeneration,
      parent_selector_sha256: parentSelectorSha,
      parent_payload_manifest_sha256: parentManifestSha256,
      parent_launcher_sha256: parentLauncher.sha256,
      successor_payload_manifest_sha256: successorManifestSha256,
      successor_launcher_sha256: successorLauncher.sha256,
      archive_manifest_sha256: archiveManifestSha256,
      authorization_sha256: digestRecord(authorization),
    };

    const selectorIntent: Parameters<typeof repairAuthority>[1] = {
      schema: 'ActiveRuntimeSelector/v1',
      generation: repairGeneration,
      runtime: 'vida-agent',
      bundle_root: 'vida-agent',
      config_path: 'agent-runtime.config.v1.yaml',
      archive_manifest_sha256: archiveManifestSha256,
      plan_sha256: digestRecord(repairPlan),
      payload_manifest_sha256: successorManifestSha256,
      state_policy: 'clean_start_no_ticket_transfer',
    };

    const decision = {
      schema: 'VidaActiveLauncherRepairDecision/v1',
      repair_id: repairGeneration,
      operator: 'fixture-owner',
      plan_sha256: selectorIntent.plan_sha256,
      authorization_sha256: repairPlan.authorization_sha256,
      selector_intent_sha256: digestRecord(selectorIntent),
      outcome: 'approved',
    };

    const selector = { ...selectorIntent, activation_decision_sha256: digestRecord(decision) };
    const selectorSha = digestRecord(selector);

    const lock = {
      schema: 'VidaActiveLauncherRepairMaintenance/v1',
      repair_id: repairGeneration,
      operator: 'fixture-owner',
      plan_sha256: selector.plan_sha256,
      decision_sha256: selector.activation_decision_sha256,
      selector_sha256: selectorSha,
    };

    const cutoff = {
      schema: 'VidaNewWorkCutoffWitness/v1',
      generation: repairGeneration,
      selector_sha256: selectorSha,
      first_admitted_work_attempt: null,
    };

    const release = {
      schema: 'VidaActiveLauncherRepairRelease/v1',
      repair_id: repairGeneration,
      operator: 'fixture-owner',
      lock_sha256: digestRecord(lock),
      status: 'released_by_explicit_operator_action',
    };

    for (const [name, value] of [
      ['repair-plan.v1.json', repairPlan],
      ['repair-authorization.v1.json', authorization],
      ['repair-decision.v1.json', decision],
      [
        'repair-selector-commit.v1.json',
        {
          schema: 'VidaActiveLauncherRepairSelectorCommit/v1',
          repair_id: repairGeneration,
          plan_sha256: selector.plan_sha256,
          decision_sha256: selector.activation_decision_sha256,
          selector_sha256: selectorSha,
        },
      ],
      ['parent-selector.v1.json', parentSelector],
      ['parent-payload.manifest.v1.json', parentManifest],
      ['successor-payload.manifest.v1.json', successorManifest],
      ['maintenance-lock.released.v1.json', lock],
      ['maintenance-release.v1.json', release],
      ['cutoff-witness.json', cutoff],
    ] as const)
      writeFileSync(path.join(repairRoot, name), record(value));

    return { selector, selectorSha, cutoffSha: digestRecord(cutoff), repairRoot };
  };

  const runForwardAuthorityJournalFixture = async (extraMappedDocument?: {
    readonly path: string;
    readonly originalBytes: string;
  }) => {
    const prepared = await preparedFixture(extraMappedDocument ? { extraMappedDocument } : undefined);
    const { f, input, baseline, targetPolicy, args } = prepared;
    const root = f.root;
    const extraDocumentBytes = Buffer.from('# Forward extra document after the admitted transition\n');
    let completed = false;

    try {
      const digestBytes = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
      const digestRecord = (value: unknown) => digestBytes(record(value));
      const bundleRoot = path.join(root, 'vida-agent');

      const includeBundleFile = (file: string): boolean =>
        !['node_modules', '.tmp', 'coverage'].includes(path.basename(file)) &&
        !/^\..+\.cas\.lock(?:\.|$)/u.test(path.basename(file));

      rmSync(bundleRoot, { recursive: true, force: true });
      cpSync(f.bundle, bundleRoot, { recursive: true, filter: includeBundleFile });
      const installedDeps = path.join(f.bundle, 'node_modules');
      symlinkSync(installedDeps, path.join(bundleRoot, 'node_modules'), 'junction');
      const lock = existsSync(path.join(f.bundle, 'bun.lock')) ? 'bun.lock' : 'dist/portable/bun.lock';
      const lockBytes = readFileSync(path.join(f.bundle, lock));
      const pinBytes = readFileSync(path.join(f.bundle, '.bun-version'));
      writeFileSync(path.join(bundleRoot, 'bun.lock'), lockBytes);
      writeFileSync(path.join(bundleRoot, '.bun-version'), pinBytes);

      const parentLauncher = Buffer.from('fixture repaired forward launcher\n');
      const originalLauncher = Buffer.from('fixture original forward launcher\n');
      const historyLauncher = Buffer.from('fixture forward history launcher\n');
      const selectedLauncher = Buffer.from('fixture selected forward launcher\n');
      const documentPath = 'vida-agent/instructions/development-lifecycle.md';
      const documentFile = path.join(bundleRoot, 'instructions', 'development-lifecycle.md');
      const oldDocumentBytes = readFileSync(documentFile);

      const newDocumentBytes = Buffer.concat([
        oldDocumentBytes,
        Buffer.from('\nForward parent fixture document change.\n'),
      ]);

      writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), parentLauncher);

      const payloadRoot = path.join(root, 'forward-candidate-payload');
      const payloadBundle = path.join(payloadRoot, 'vida-agent');
      mkdirSync(payloadRoot);

      if (extraMappedDocument) {
        const extraPayloadPath = path.join(payloadRoot, extraMappedDocument.path);
        mkdirSync(path.dirname(extraPayloadPath), { recursive: true });
        writeFileSync(extraPayloadPath, extraMappedDocument.originalBytes);
      }

      cpSync(bundleRoot, payloadBundle, { recursive: true, filter: includeBundleFile });
      writeFileSync(path.join(payloadBundle, 'bin', 'run.mjs'), historyLauncher);
      writeFileSync(path.join(payloadBundle, 'instructions', 'development-lifecycle.md'), newDocumentBytes);
      const payloadPolicyPath = path.join(payloadRoot, ...f.policyPath.split('/'));
      mkdirSync(path.dirname(payloadPolicyPath), { recursive: true });
      writeFileSync(payloadPolicyPath, targetPolicy);

      const payloadFiles: { path: string; sha256: string; size: number }[] = [];

      const walkPayload = (relative = ''): void => {
        for (const name of readdirSync(path.join(payloadRoot, relative)).sort()) {
          const file = relative ? `${relative}/${name}` : name;
          const absolute = path.join(payloadRoot, ...file.split('/'));
          const info = lstatSync(absolute);

          if (info.isSymbolicLink()) throw new Error('forward candidate fixture contains a symlink');

          if (info.isDirectory()) walkPayload(file);
          else if (info.isFile()) {
            const bytes = readFileSync(absolute);
            payloadFiles.push({ path: file, sha256: digestBytes(bytes), size: bytes.length });
          } else throw new Error('forward candidate fixture contains an unsupported entry');
        }
      };

      walkPayload();
      payloadFiles.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

      const candidateManifest = {
        schema: 'VidaAgentPreparedPayload/v1',
        files: payloadFiles,
        unresolved_integration_paths: [],
      };

      let candidateManifestBytes = Buffer.from(record(candidateManifest));
      const candidateManifestPath = path.join(payloadRoot, 'vida-agent-payload.manifest.v1.json');
      writeFileSync(candidateManifestPath, candidateManifestBytes);
      const oldPolicyBytes = readFileSync(path.join(root, ...f.policyPath.split('/')));

      const withPreimages = (launcher: Uint8Array) => ({
        schema: candidateManifest.schema,
        files: payloadFiles.map((entry) =>
          entry.path === 'vida-agent/bin/run.mjs'
            ? { path: entry.path, sha256: digestBytes(launcher), size: launcher.length }
            : entry.path === f.policyPath
              ? { path: entry.path, sha256: digestBytes(oldPolicyBytes), size: oldPolicyBytes.length }
              : entry.path === documentPath
                ? { path: entry.path, sha256: digestBytes(oldDocumentBytes), size: oldDocumentBytes.length }
                : entry,
        ),
        unresolved_integration_paths: candidateManifest.unresolved_integration_paths,
      });

      const grandparentManifest = withPreimages(originalLauncher);
      const repairSuccessorManifest = withPreimages(parentLauncher);
      const lineage = buildRepairParentFixture(root, grandparentManifest, repairSuccessorManifest);

      const history = buildForwardLeafFixture(
        root,
        lineage.selector,
        lineage.selectorSha,
        lineage.cutoffSha,
        repairSuccessorManifest,
        undefined,
        { path: f.policyPath, bytes: Buffer.from(targetPolicy) },
        {
          generation: 'fixture-forward-history',
          launcher: historyLauncher,
          additionalChanges: [
            { path: documentPath, bytes: newDocumentBytes },
            ...(extraMappedDocument ? [{ path: extraMappedDocument.path, bytes: extraDocumentBytes }] : []),
          ],
        },
      );

      if (extraMappedDocument) {
        const entry = payloadFiles.find((candidate) => candidate.path === extraMappedDocument.path);

        if (!entry) throw new Error('forward extra mapped document preimage is missing');
        entry.sha256 = digestBytes(extraDocumentBytes);
        entry.size = extraDocumentBytes.length;
        writeFileSync(path.join(payloadRoot, extraMappedDocument.path), extraDocumentBytes);
        candidateManifestBytes = Buffer.from(record(candidateManifest));
        writeFileSync(candidateManifestPath, candidateManifestBytes);
      }

      const forwardRoot = path.join(root, '.agent', 'cutover', 'fixture-forward-leaf');

      const forward = buildForwardLeafFixture(
        root,
        history.selector,
        history.selectorSha,
        history.cutoffSha,
        history.successorManifest,
        undefined,
        undefined,
        { launcher: selectedLauncher },
      );

      const historyIntentBytes = readFileSync(path.join(history.generationRoot, 'forward-intent.v1.json'));
      const successorManifestSha = history.selector.payload_manifest_sha256;

      if (!isStringValue(successorManifestSha)) throw new Error('forward candidate manifest digest is absent');
      expect(digestBytes(candidateManifestBytes)).toBe(successorManifestSha);
      writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(lineage.selector));
      writeFileSync(path.join(lineage.repairRoot, 'maintenance-lock.v1.json'), historyIntentBytes);

      const reconcilerUrl = pathToFileURL(path.join(bundleRoot, 'bin', 'reconcile-artifacts.ts')).href;
      const importedReconciler: unknown = await import(reconcilerUrl);

      if (!isReconcileArtifactsModule(importedReconciler)) throw new Error('reconcile entrypoint export is absent');
      const runTransition = importedReconciler.runReconcileArtifacts;

      const transitionArgs = (mode: string): string[] => {
        const values = args(mode);
        const repairIndex = values.indexOf('--repair-id');

        if (repairIndex < 0) throw new Error('documentation policy fixture repair option is absent');
        const targetIndex = values.indexOf('--target-policy');
        values[repairIndex + 1] = history.selector.generation;

        if (targetIndex >= 0) values[targetIndex + 1] = f.policyPath;
        else if (mode === 'plan') throw new Error('documentation policy fixture target option is absent');
        values.push('--forward-operation', history.selector.generation, '--payload-root', payloadRoot);

        return values;
      };

      const planResult = requireRecord(
        await runTransition(transitionArgs('plan')),
        'forward documentation transition plan result',
      );

      expect(planResult.status).toBe('planned');

      const applyResult = requireRecord(
        await runTransition(transitionArgs('apply')),
        'forward documentation transition apply result',
      );

      expect(applyResult.status).toBe('author_policy_required');
      f.put(f.policyPath, targetPolicy);

      if (extraMappedDocument) f.put(extraMappedDocument.path, extraDocumentBytes);

      const resumeResult = requireRecord(
        await runTransition(transitionArgs('resume')),
        'forward documentation transition resume result',
      );

      expect(resumeResult.status).toBe('applied');

      const transitionPath = `.agent/work/${f.work}/documentation-policy-transition.v1.json`;
      const transitionFile = path.join(root, ...transitionPath.split('/'));
      const transitionBytes = readFileSync(transitionFile);
      const transition = requireRecord(JSON.parse(transitionBytes.toString('utf8')), 'applied policy transition');
      const transitionPlan = requireRecord(transition.plan, 'applied policy transition plan');
      const historyPlan = requireRecord(JSON.parse(historyIntentBytes.toString('utf8')), 'forward history plan');
      const sourceAdmission = requireRecord(transitionPlan.source_admission, 'verified forward source admission');
      const closeout = requireRecord(transition.closeout, 'applied policy closeout');
      expect(sourceAdmission.operation_id).toBe(history.selector.generation);
      expect(sourceAdmission.payload_root).toBe(payloadRoot);
      expect(sourceAdmission.parent_selector_sha256).toBe(historyPlan.parent_selector_sha256);
      expect(sourceAdmission.parent_manifest_sha256).toBe(historyPlan.old_payload_manifest_sha256);
      expect(sourceAdmission.successor_manifest_sha256).toBe(historyPlan.new_payload_manifest_sha256);
      expect(sourceAdmission.intent_sha256).toBe(digestBytes(historyIntentBytes));
      expect(sourceAdmission.target_path).toBe(f.policyPath);
      expect(sourceAdmission.target_sha256).toBe(digestBytes(Buffer.from(targetPolicy)));
      assert.ok(isStringValue(closeout.path));
      assert.ok(isStringValue(closeout.sha256));
      const closeoutPath = closeout.path;
      const closeoutBytes = readFileSync(path.join(root, ...closeoutPath.split('/')));
      expect(digestBytes(closeoutBytes)).toBe(closeout.sha256);
      const baselineBytes = readFileSync(path.join(root, ...baseline.path.split('/')));
      const baselineRecord = requireRecord(JSON.parse(baselineBytes.toString('utf8')), 'actual CLEAR baseline');
      const receiptPath = 'documentation-forward.v1.json';

      const binding = {
        schema: 'VidaForwardLifecycleClearBinding/v1',
        operation_id: history.selector.generation,
        baseline_path: baseline.path,
        baseline_digest: baselineRecord.digest,
        policy_sha256: sourceAdmission.target_sha256,
        parent_manifest_sha256: historyPlan.old_payload_manifest_sha256,
        successor_manifest_sha256: historyPlan.new_payload_manifest_sha256,
      };

      const event = {
        schema: 'VidaForwardUpdateEvent/v1',
        phase: 'documentation_closeout_verified',
        operation_id: history.selector.generation,
        lock_sha256: digestRecord(historyPlan),
        receipt_path: `.agent/cutover/${history.selector.generation}/${receiptPath}`,
        closeout_sha256: closeout.sha256,
      };

      writeFileSync(path.join(history.generationRoot, receiptPath), record(binding));

      const forwardJournalPath = path.join(history.generationRoot, 'forward-journal.v1.jsonl'),
        forwardJournalBytes = Buffer.from(JSON.stringify(event) + '\n');

      writeFileSync(forwardJournalPath, forwardJournalBytes);
      unlinkSync(path.join(lineage.repairRoot, 'maintenance-lock.v1.json'));

      const agentRoot = path.join(root, '.agent');
      const databasePath = path.join(agentRoot, 'work', 'session-handoff.v1.sqlite');
      const policyPath = path.join(root, ...f.policyPath.split('/'));
      const changelogPath = path.join(root, ...f.oldPolicy.changelog_path.split('/'));
      const workRoot = path.join(root, '.agent', 'work', f.work);
      const launcherPath = path.join(bundleRoot, 'bin', 'run.mjs');

      const snapshot = () => ({
        agent: snapshotAuthorityFixture(agentRoot, true),
        database: readFileSync(databasePath),
        policy: readFileSync(policyPath),
        changelog: readFileSync(changelogPath),
        launcher: readFileSync(launcherPath),
        document: readFileSync(documentFile),
        candidateManifest: readFileSync(candidateManifestPath),
        candidatePolicy: readFileSync(payloadPolicyPath),
        extraDocument: extraMappedDocument ? readFileSync(path.join(root, extraMappedDocument.path)) : null,
        extraPayloadDocument: extraMappedDocument
          ? readFileSync(path.join(payloadRoot, extraMappedDocument.path))
          : null,
        evidenceMetadata: [
          snapshotAuthorityMetadata(databasePath),
          snapshotAuthorityMetadata(agentRoot),
          snapshotAuthorityMetadata(policyPath),
          snapshotAuthorityMetadata(changelogPath),
          snapshotAuthorityMetadata(launcherPath),
          snapshotAuthorityMetadata(documentFile),
          snapshotAuthorityMetadata(workRoot),
          snapshotAuthorityMetadata(candidateManifestPath),
          snapshotAuthorityMetadata(payloadPolicyPath),
          ...(extraMappedDocument ? [snapshotAuthorityMetadata(path.join(root, extraMappedDocument.path))] : []),
          ...(extraMappedDocument ? [snapshotAuthorityMetadata(path.join(payloadRoot, extraMappedDocument.path))] : []),
        ],
      });

      const expectReadOnly = (before: ReturnType<typeof snapshot>) => expect(snapshot()).toEqual(before);

      const withRestoredBytes = (file: string, bytes: string | Uint8Array, action: () => void) => {
        const original = readFileSync(file);
        writeFileSync(file, bytes);

        try {
          action();
        } finally {
          writeFileSync(file, original);
        }
      };

      const expectAuthorityRefusal = (
        selector: Parameters<typeof forwardUpdateAuthority>[1],
        selectorSha: string,
        generationRoot: string,
        reason: string,
      ) => {
        const before = snapshot();
        let caught: unknown;

        try {
          forwardUpdateAuthority(root, selector, selectorSha, generationRoot);
        } catch (error) {
          caught = error;
        }

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message: `Forward policy proof invalid: ${reason}`,
        });
        expectReadOnly(before);
      };

      const rebindForwardTransition = (updates: Record<string, unknown>) => {
        const { operation_digest: _operationDigest, ...operationBody } = transition;
        const nextBody = { ...operationBody, ...updates };

        return { ...nextBody, operation_digest: canonicalJsonDigest(nextBody) };
      };

      const withoutForwardSourceAdmission = () => {
        const plan: Record<string, unknown> = { ...transitionPlan, source_admission: null };
        plan.fence_binding = documentationPolicyTransitionFence(plan);

        return rebindForwardTransition({ plan, plan_digest: canonicalJsonDigest(plan) });
      };

      const withoutForwardCloseout = () =>
        rebindForwardTransition({ closeout: null, phase: 'fenced', maintenance_released: false });

      const encodeEvents = (events: unknown[]) =>
        Buffer.from(events.map((event) => JSON.stringify(event)).join('\n') + '\n');

      writeFileSync(documentFile, newDocumentBytes);
      writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), historyLauncher);
      const beforeHistory = snapshot();

      if (extraMappedDocument) {
        expectAuthorityRefusal(
          history.selector,
          history.selectorSha,
          history.generationRoot,
          'leaf canonical identity differs',
        );
        completed = true;

        return;
      }

      expect(forwardUpdateAuthority(root, history.selector, history.selectorSha, history.generationRoot)).toBeNull();
      expectReadOnly(beforeHistory);

      withRestoredBytes(forwardJournalPath, Buffer.concat([forwardJournalBytes, forwardJournalBytes]), () =>
        expectAuthorityRefusal(
          history.selector,
          history.selectorSha,
          history.generationRoot,
          'leaf forward journal/receipt differs',
        ),
      );

      withRestoredBytes(transitionFile, record(withoutForwardCloseout()), () =>
        expectAuthorityRefusal(
          history.selector,
          history.selectorSha,
          history.generationRoot,
          'leaf closeout work path differs',
        ),
      );

      withRestoredBytes(transitionFile, record(withoutForwardSourceAdmission()), () =>
        expectAuthorityRefusal(
          history.selector,
          history.selectorSha,
          history.generationRoot,
          'leaf transition plan is invalid',
        ),
      );

      writeFileSync(documentFile, oldDocumentBytes);
      const historicalBaseline = await executeDocumentationClearFromWork(input, 'baseline');
      expect(historicalBaseline.status).toBe('pass');
      writeFileSync(documentFile, newDocumentBytes);
      const beforeHistoricalChangelog = readFileSync(changelogPath);

      const matchingPolicyEvent = beforeHistoricalChangelog
        .toString('utf8')
        .trim()
        .split('\n')
        .map((line) => requireRecord(JSON.parse(line), 'actual policy transition event'))
        .find(
          (entry) =>
            entry.path_after === f.policyPath &&
            entry.before_sha256 === digestBytes(oldPolicyBytes) &&
            entry.after_sha256 === sourceAdmission.target_sha256,
        );

      if (
        !matchingPolicyEvent ||
        !isStringValue(matchingPolicyEvent.actor) ||
        !isStringValue(matchingPolicyEvent.pointer)
      )
        throw new Error('applied transition policy event is absent');

      const historicalDocumentEvent = {
        schema: 'DocumentationChangeEvent/v1',
        event_id: 'fixture-forward-parent-document-finalize',
        logical_edit_id: 'fixture-forward-parent-document-finalize',
        work_id: f.work,
        source_revision: input.source_revision,
        operation: 'finalize',
        document_id: documentPath,
        path_before: documentPath,
        path_after: documentPath,
        before_sha256: digestBytes(oldDocumentBytes),
        after_sha256: digestBytes(newDocumentBytes),
        actor: matchingPolicyEvent.actor,
        pointer: matchingPolicyEvent.pointer,
        timestamp: new Date().toISOString(),
      };

      const historicalChangelogBytes = Buffer.concat([
        beforeHistoricalChangelog,
        Buffer.from(JSON.stringify(historicalDocumentEvent) + '\n'),
      ]);

      writeFileSync(changelogPath, historicalChangelogBytes);
      unlinkSync(transitionFile);
      let historicalCloseout: Awaited<ReturnType<typeof executeDocumentationClearFromWork>>;

      try {
        historicalCloseout = await executeDocumentationClearFromWork(input, 'closeout');
      } finally {
        writeFileSync(transitionFile, transitionBytes);
      }

      expect(historicalCloseout.status).toBe('pass');

      writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), selectedLauncher);
      writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(forward.selector));
      const beforeLeaf = snapshot();
      expect(forwardUpdateAuthority(root, forward.selector, forward.selectorSha, forwardRoot)).toBeNull();
      expectReadOnly(beforeLeaf);

      const installedPolicyBytes = readFileSync(policyPath);

      const installedPolicy = requireRecord(
        JSON.parse(installedPolicyBytes.toString('utf8')),
        'installed policy identity',
      );

      const missingChangelogPolicy = record({ ...installedPolicy, changelog_path: null, changelog_required: false });
      withRestoredBytes(policyPath, missingChangelogPolicy, () =>
        expectAuthorityRefusal(
          forward.selector,
          forward.selectorSha,
          forwardRoot,
          'committed policy changelog path is invalid',
        ),
      );

      withRestoredBytes(changelogPath, encodeEvents([historicalDocumentEvent]), () =>
        expectAuthorityRefusal(
          forward.selector,
          forward.selectorSha,
          forwardRoot,
          'committed policy event missing or ambiguous',
        ),
      );
      const invalidWorkEvent = { ...matchingPolicyEvent, work_id: 'bad work id' };
      withRestoredBytes(changelogPath, encodeEvents([invalidWorkEvent, historicalDocumentEvent]), () =>
        expectAuthorityRefusal(forward.selector, forward.selectorSha, forwardRoot, 'committed event work invalid'),
      );
      withRestoredBytes(changelogPath, encodeEvents([matchingPolicyEvent]), () =>
        expectAuthorityRefusal(
          forward.selector,
          forward.selectorSha,
          forwardRoot,
          'committed policy event/CLEAR closure missing or ambiguous',
        ),
      );

      const malformedCheckpoint = path.join(workRoot, 'documentation-baseline-9999.v1.json');
      writeFileSync(malformedCheckpoint, '{}\n');

      try {
        const beforeMalformedCheckpoint = snapshot();
        expect(forwardUpdateAuthority(root, forward.selector, forward.selectorSha, forwardRoot)).toBeNull();
        expectReadOnly(beforeMalformedCheckpoint);
      } finally {
        rmSync(malformedCheckpoint, { force: true });
      }

      const excessCheckpoints = Array.from({ length: 257 }, (_, index) =>
        path.join(workRoot, `documentation-baseline-${String(7000 + index).padStart(4, '0')}.v1.json`),
      );

      for (const file of excessCheckpoints) writeFileSync(file, '');

      try {
        expectAuthorityRefusal(
          forward.selector,
          forward.selectorSha,
          forwardRoot,
          'committed checkpoint inventory exceeds bound',
        );
      } finally {
        for (const file of excessCheckpoints) rmSync(file, { force: true });
      }

      const incompleteHistory = buildForwardLeafFixture(
        root,
        lineage.selector,
        lineage.selectorSha,
        lineage.cutoffSha,
        repairSuccessorManifest,
        undefined,
        { path: f.policyPath, bytes: Buffer.from(targetPolicy) },
        {
          generation: 'fixture-forward-history-missing-change',
          launcher: historyLauncher,
          additionalChanges: [{ path: documentPath, bytes: newDocumentBytes }],
          omitPlanChangedPaths: [f.policyPath],
        },
      );

      const incompleteOuter = buildForwardLeafFixture(
        root,
        incompleteHistory.selector,
        incompleteHistory.selectorSha,
        incompleteHistory.cutoffSha,
        incompleteHistory.successorManifest,
        undefined,
        undefined,
        { generation: 'fixture-forward-leaf-missing-change', launcher: selectedLauncher },
      );

      writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(incompleteOuter.selector));
      expectAuthorityRefusal(
        incompleteOuter.selector,
        incompleteOuter.selectorSha,
        incompleteOuter.generationRoot,
        'committed policy change is missing',
      );
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed admitted forward journal fixture: ${root}\n`);
    }
  };

  test('forward authority parses an admitted CLEAR journal and rejects a noncanonical mapped-document identity', async () => {
    await runForwardAuthorityJournalFixture();
    await runForwardAuthorityJournalFixture({
      path: 'docs/agent-instructions/zz-forward-extra.md',
      originalBytes: '# Forward extra document before the admitted transition\n',
    });
  }, 120000);

  test('forward authority rejects a repeated generation and an eight-record parent chain before reading', () => {
    for (const [name, seen] of [
      ['repeated generation', new Set(['selected-generation'])],
      ['parent-chain bound', new Set(Array.from({ length: 8 }, (_, index) => `ancestor-${index}`))],
    ] as const) {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-forward-authority-guard-'));
      let completed = false;

      try {
        const before = readdirSync(root).sort();
        let caught: unknown;

        try {
          forwardUpdateAuthority(root, authorityRefusalSelector, '', root, true, seen);
        } catch (error) {
          caught = error;
        }

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message: 'Forward parent chain cycles or exceeds bound.',
        });
        expect(readdirSync(root).sort()).toEqual(before);
        completed = true;
      } finally {
        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed forward authority guard fixture (${name}): ${root}\n`);
      }
    }
  });

  const rejectFirstAuthorityRecord = (
    reader: 'repair' | 'forward',
    kind: 'missing' | 'nonregular' | 'json' | 'scalar' | 'noncanonical' | 'schema' | 'fields',
  ): void => {
    const root = mkdtempSync(path.join(tmpdir(), `vida-${reader}-authority-${kind}-`));
    const filename = reader === 'repair' ? 'repair-plan.v1.json' : 'forward-intent.v1.json';
    const schema = reader === 'repair' ? 'VidaActiveLauncherRepairPlan/v1' : 'VidaForwardUpdateMaintenance/v1';
    const recordPath = path.join(root, filename);

    const companionRecords =
      reader === 'repair'
        ? ([
            ['repair-authorization.v1.json', 'VidaActiveLauncherRepairAuthorization/v1'],
            ['repair-decision.v1.json', 'VidaActiveLauncherRepairDecision/v1'],
            ['repair-selector-commit.v1.json', 'VidaActiveLauncherRepairSelectorCommit/v1'],
          ] as const)
        : ([
            ['forward-authorization.v1.json', 'VidaForwardUpdateAuthorization/v1'],
            ['forward-decision.v1.json', 'VidaForwardUpdateDecision/v1'],
            ['forward-selector-commit.v1.json', 'VidaForwardUpdateSelectorCommit/v1'],
            ['parent-selector.v1.json', 'ActiveRuntimeSelector/v1'],
            ['maintenance-lock.released.v1.json', 'VidaForwardUpdateMaintenance/v1'],
            ['maintenance-release.v1.json', 'VidaForwardUpdateRelease/v1'],
            ['cutoff-witness.json', 'VidaNewWorkCutoffWitness/v1'],
          ] as const);

    let completed = false;

    try {
      if (kind === 'nonregular') mkdirSync(recordPath);

      if (kind === 'json') writeFileSync(recordPath, '{');

      if (kind === 'scalar') writeFileSync(recordPath, 'null\n');

      if (kind === 'noncanonical') writeFileSync(recordPath, `{"schema":"${schema}","controlled":true}\n`);

      if (kind === 'schema')
        writeFileSync(recordPath, `${JSON.stringify({ schema: 'WrongControlledSchema' }, null, 2)}\n`);

      if (kind === 'fields') {
        writeFileSync(recordPath, `${JSON.stringify({ schema, unexpected: 'negative decoder input' }, null, 2)}\n`);

        for (const [name, companionSchema] of companionRecords)
          writeFileSync(path.join(root, name), `${JSON.stringify({ schema: companionSchema }, null, 2)}\n`);
      }

      const before = snapshotAuthorityFixture(root);
      let caught: unknown;

      try {
        if (reader === 'repair') repairAuthority(root, authorityRefusalSelector, '', root, true);
        else forwardUpdateAuthority(root, authorityRefusalSelector, '', root, true);
      } catch (error) {
        caught = error;
      }

      const message =
        kind === 'json'
          ? 'Cutover authority is invalid.'
          : kind === 'missing'
            ? 'Cutover authority is missing.'
            : kind === 'nonregular'
              ? 'Cutover authority is not a regular file.'
              : kind === 'fields'
                ? reader === 'repair'
                  ? 'Repair authority is invalid.'
                  : 'Forward update proof is invalid.'
                : 'Cutover authority has an invalid shape or encoding.';

      expect(caught).toMatchObject({
        code: 'GAP-VIDA-RUN-SELECTOR-001',
        message,
      });
      expect(snapshotAuthorityFixture(root)).toEqual(before);
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed ${reader} authority ${kind} fixture: ${root}\n`);
    }
  };

  test('repair authority rejects malformed first controller records without writes', () => {
    for (const kind of ['missing', 'nonregular', 'json', 'scalar', 'noncanonical', 'schema', 'fields'] as const)
      rejectFirstAuthorityRecord('repair', kind);
  });

  test('repair authority rejects malformed review evidence at its evidence boundary without writes', () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-repair-review-evidence-'));
    let completed = false;

    try {
      const digestRecord = (value: unknown) => createHash('sha256').update(record(value)).digest('hex');

      const invalidEvidence: readonly unknown[] = [
        [],
        [{ kind: 'correctness' }, { kind: 'security' }, { kind: 'other' }],
        [null],
        'string control',
      ];

      for (const evidence of invalidEvidence) {
        const authorization = {
          schema: 'VidaActiveLauncherRepairAuthorization/v1',
          repair_id: authorityRefusalSelector.generation,
          operator: 'fixture-owner',
          outcome: 'approved',
          pointer: 'fixture:invalid-review-evidence',
          old_generation: 'parent-generation',
          old_selector_sha256: 'c'.repeat(64),
          old_payload_manifest_sha256: 'd'.repeat(64),
          old_launcher_sha256: 'e'.repeat(64),
          new_payload_manifest_sha256: 'b'.repeat(64),
          new_launcher_sha256: 'f'.repeat(64),
          evidence,
        };

        const plan = {
          schema: 'VidaActiveLauncherRepairPlan/v1',
          repair_id: authorityRefusalSelector.generation,
          operator: 'fixture-owner',
          parent_cutover_id: 'parent-generation',
          parent_selector_sha256: 'c'.repeat(64),
          parent_payload_manifest_sha256: 'd'.repeat(64),
          parent_launcher_sha256: 'e'.repeat(64),
          successor_payload_manifest_sha256: 'b'.repeat(64),
          successor_launcher_sha256: 'f'.repeat(64),
          archive_manifest_sha256: 'a'.repeat(64),
          authorization_sha256: digestRecord(authorization),
        };

        const selectorIntent: Parameters<typeof repairAuthority>[1] = {
          schema: 'ActiveRuntimeSelector/v1',
          generation: authorityRefusalSelector.generation,
          runtime: 'vida-agent',
          bundle_root: 'vida-agent',
          config_path: 'agent-runtime.config.v1.yaml',
          archive_manifest_sha256: plan.archive_manifest_sha256,
          plan_sha256: digestRecord(plan),
          payload_manifest_sha256: plan.successor_payload_manifest_sha256,
          state_policy: 'clean_start_no_ticket_transfer',
        };

        const decision = {
          schema: 'VidaActiveLauncherRepairDecision/v1',
          repair_id: selectorIntent.generation,
          operator: plan.operator,
          plan_sha256: selectorIntent.plan_sha256,
          authorization_sha256: plan.authorization_sha256,
          selector_intent_sha256: digestRecord(selectorIntent),
          outcome: 'approved',
        };

        const selector = {
          ...selectorIntent,
          activation_decision_sha256: digestRecord(decision),
        };

        const selectorSha = digestRecord(selector);

        const commit = {
          schema: 'VidaActiveLauncherRepairSelectorCommit/v1',
          repair_id: selector.generation,
          plan_sha256: selector.plan_sha256,
          decision_sha256: selector.activation_decision_sha256,
          selector_sha256: selectorSha,
        };

        writeFileSync(path.join(root, 'repair-plan.v1.json'), record(plan));
        writeFileSync(path.join(root, 'repair-authorization.v1.json'), record(authorization));
        writeFileSync(path.join(root, 'repair-decision.v1.json'), record(decision));
        writeFileSync(path.join(root, 'repair-selector-commit.v1.json'), record(commit));
        const before = snapshotAuthorityFixture(root);
        let caught: unknown;

        try {
          repairAuthority(root, selector, selectorSha, root, true);
        } catch (error) {
          caught = error;
        }

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message: 'Repair review bindings are invalid.',
        });
        expect(snapshotAuthorityFixture(root)).toEqual(before);
      }

      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed repair review-evidence fixture: ${root}\n`);
    }
  });

  test('forward authority rejects malformed first controller records without writes', () => {
    for (const kind of ['missing', 'nonregular', 'json', 'scalar', 'noncanonical', 'schema', 'fields'] as const)
      rejectFirstAuthorityRecord('forward', kind);
  });

  test('forward authority refuses linked malformed records before reading review receipts or writing', () => {
    const changedMemberFieldCases: readonly [
      string,
      'path' | 'old_sha256' | 'new_sha256' | 'old_size' | 'new_size',
      unknown,
    ][] = [
      ['path', 'path', null],
      ['old digest', 'old_sha256', 7],
      ['new digest', 'new_sha256', null],
      ['old size', 'old_size', '1'],
      ['new size', 'new_size', null],
    ];

    const cases: readonly {
      name: string;
      change: Parameters<typeof buildForwardRefusalFixture>[1];
      message: string;
    }[] = [
      {
        name: 'plan required header type',
        change: ({ plan }) => {
          plan.parent_generation = 7;
        },
        message: 'Forward update proof is invalid.',
      },
      {
        name: 'authorization required header type',
        change: ({ authorization }) => {
          authorization.pointer = null;
        },
        message: 'Forward update proof is invalid.',
      },
      {
        name: 'authorization missing evidence',
        change: ({ authorization }) => {
          delete authorization.evidence;
        },
        message: 'Forward update proof is invalid.',
      },
      {
        name: 'optional first admitted attempt type',
        change: ({ plan }) => {
          plan.first_admitted_work_attempt = true;
        },
        message: 'Forward update records are invalid.',
      },
      {
        name: 'changed collection type',
        change: ({ plan }) => {
          plan.changed = null;
        },
        message: 'Forward update records are invalid.',
      },
      {
        name: 'preserved collection type',
        change: ({ plan }) => {
          plan.preserved_mutable_outputs = null;
        },
        message: 'Forward update records are invalid.',
      },
      {
        name: 'changed collection member type',
        change: ({ plan }) => {
          plan.changed = [null];
        },
        message: 'Forward update records are invalid.',
      },
      ...changedMemberFieldCases.map(([fieldName, field, value]) => ({
        name: `changed collection member ${fieldName} type`,
        change: ({ plan }: { plan: Record<string, unknown> }) => {
          plan.changed = [
            {
              path: 'vida-agent/bin/run.mjs',
              old_sha256: 'd'.repeat(64),
              new_sha256: 'e'.repeat(64),
              old_size: 1,
              new_size: 1,
              [field]: value,
            },
          ];
        },
        message: 'Forward update records are invalid.',
      })),
      {
        name: 'parent selector missing required fields',
        change: ({ parent }) => {
          for (const key of ['generation', 'runtime', 'bundle_root', 'config_path', 'plan_sha256']) delete parent[key];
        },
        message: 'Forward parent selector is invalid.',
      },
      {
        name: 'parent selector extra field',
        change: ({ parent }) => {
          parent.unexpected = 'untrusted fixture field';
        },
        message: 'Forward parent selector is invalid.',
      },
      {
        name: 'review evidence wrong length',
        change: ({ authorization }) => {
          authorization.evidence = [];
        },
        message: 'Forward review bindings are invalid.',
      },
      {
        name: 'review evidence wrong kinds',
        change: ({ evidence }) => {
          const first = evidence[0];

          if (!first) throw new Error('forward review fixture item is missing');
          evidence[0] = { ...first, kind: 'other' };
        },
        message: 'Forward review bindings are invalid.',
      },
      {
        name: 'review evidence null',
        change: ({ authorization }) => {
          authorization.evidence = null;
        },
        message: 'Forward review bindings are invalid.',
      },
      {
        name: 'review evidence string',
        change: ({ authorization }) => {
          authorization.evidence = 'untrusted parser input';
        },
        message: 'Forward review bindings are invalid.',
      },
      {
        name: 'kind-valid review item with invalid status',
        change: ({ evidence }) => {
          const first = evidence[0];

          if (!first) throw new Error('forward review fixture item is missing');
          evidence[0] = { ...first, status: 'reviewed' };
        },
        message: 'Forward review evidence is invalid.',
      },
      {
        name: 'kind-valid review item with invalid field shape',
        change: ({ evidence }) => {
          const first = evidence[0];

          if (!first) throw new Error('forward review fixture item is missing');
          evidence[0] = { ...first, path: null };
        },
        message: 'Forward review evidence is invalid.',
      },
    ];

    for (const scenario of cases) {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-forward-linked-refusal-'));
      let completed = false;

      try {
        const { selector, selectorSha } = buildForwardRefusalFixture(root, scenario.change);
        const before = snapshotAuthorityFixture(root, true);
        let caught: unknown;

        try {
          forwardUpdateAuthority(root, selector, selectorSha, root, true);
        } catch (error) {
          caught = error;
        }

        expect(caught).toMatchObject({ code: 'GAP-VIDA-RUN-SELECTOR-001', message: scenario.message });
        expect(snapshotAuthorityFixture(root, true)).toEqual(before);
        completed = true;
      } finally {
        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed forward linked refusal (${scenario.name}): ${root}\n`);
      }
    }
  });

  test('repair and forward authority validate evidence without mutating inputs', async () => {
    for (const scenario of [
      'parent-evidence-mismatch',
      'repair-review-entry-status',
      'repair-parent-selector-extra-field',
      'repair-default-installed-bundle',
      'repair-payload-delta-mismatch',
      'repair-installed-payload-drift',
      'repair-maintenance-lock-active',
      'repair-release-proof-extra-field',
      'repair-cutoff-admitted-attempt',
      'malformed-source-path',
      'malformed-payload-manifest',
      'duplicate-payload-path',
      'forward-leaf',
      'forward-payload-manifest-digest',
      'forward-installed-bundle-inventory-mismatch',
      'forward-installed-bundle-symlink',
      'forward-parent-cutoff-drift',
      'forward-parent-authority-ambiguous',
      'forward-preserved-output-overbound',
      'forward-partial-integration-retirement',
      'forward-preserved-output-pointer-mismatch',
      'forward-generated-root-agents-added',
      'forward-generated-root-agents-provenance-mismatch',
      'forward-generated-root-agents-installed-drift',
      'forward-generated-root-agents-parent-lineage',
      'forward-source-provenance-mismatch',
      'forward-installed-bundle-leaf-drift',
      'forward-changed-path-proof-mismatch',
      ...(process.platform === 'win32' ? [] : (['forward-installed-bundle-unsupported-node'] as const)),
      'forward-documentation-path-refusal',
      'forward-documentation-baseline-path-non-string',
      'forward-documentation-baseline-work-id-mismatch',
      'forward-documentation-evidence-under-bound',
      'forward-documentation-evidence-over-bound',
    ] as const) {
      const root = mkdtempSync(
        path.join(
          tmpdir(),
          scenario === 'forward-installed-bundle-unsupported-node' ? 'vuns-' : `vida-repair-${scenario}-`,
        ),
      );

      let completed = false;
      let unsupportedNodeServer: ReturnType<typeof createServer> | null = null;
      let unsupportedNodePath: string | null = null;

      try {
        const digestRecord = (value: unknown) => createHash('sha256').update(record(value)).digest('hex');
        const parentGeneration = 'fixture-repair-parent';
        const childGeneration = 'fixture-repair-child';
        const parentRoot = path.join(root, '.agent', 'cutover', parentGeneration);
        const childRoot = path.join(root, '.agent', 'cutover', childGeneration);
        mkdirSync(parentRoot, { recursive: true });
        mkdirSync(childRoot, { recursive: true });
        const archiveManifestSha256 = 'a'.repeat(64);
        const parentLauncherSha256 = 'c'.repeat(64);
        const successorLauncherBytes = Buffer.from('x');
        const successorLauncherSha256 = createHash('sha256').update(successorLauncherBytes).digest('hex');
        const sharedPayloadSha256 = '1'.repeat(64);
        const changelogPath = 'docs/agent-instructions/agent-instructions.changelog.jsonl';
        const documentationPath = 'docs/agent-instructions/documentation-policy.v1.json';
        const changelogBytes = Buffer.from('installed changelog fixture\n');
        const stagedChangelogBytes = Buffer.from('staged changelog fixture\n');
        const documentationOldBytes = Buffer.from('old documentation policy fixture\n');
        const documentationNewBytes = Buffer.from('forwarded documentation policy fixture\n');

        const documentationChange =
          scenario === 'forward-documentation-path-refusal' ||
          scenario === 'forward-documentation-baseline-path-non-string' ||
          scenario === 'forward-documentation-baseline-work-id-mismatch' ||
          scenario === 'forward-documentation-evidence-under-bound' ||
          scenario === 'forward-documentation-evidence-over-bound'
            ? { path: documentationPath, bytes: documentationNewBytes }
            : null;

        const forwardScenario =
          scenario === 'forward-leaf' ||
          scenario === 'forward-payload-manifest-digest' ||
          scenario === 'forward-installed-bundle-inventory-mismatch' ||
          scenario === 'forward-installed-bundle-symlink' ||
          scenario === 'forward-parent-cutoff-drift' ||
          scenario === 'forward-parent-authority-ambiguous' ||
          scenario === 'forward-preserved-output-overbound' ||
          scenario === 'forward-partial-integration-retirement' ||
          scenario === 'forward-preserved-output-pointer-mismatch' ||
          scenario === 'forward-generated-root-agents-added' ||
          scenario === 'forward-generated-root-agents-provenance-mismatch' ||
          scenario === 'forward-generated-root-agents-installed-drift' ||
          scenario === 'forward-generated-root-agents-parent-lineage' ||
          scenario === 'forward-source-provenance-mismatch' ||
          scenario === 'forward-installed-bundle-leaf-drift' ||
          scenario === 'forward-changed-path-proof-mismatch' ||
          scenario === 'forward-installed-bundle-unsupported-node' ||
          scenario === 'repair-default-installed-bundle' ||
          scenario === 'repair-installed-payload-drift' ||
          scenario === 'repair-maintenance-lock-active' ||
          documentationChange !== null;

        const configBytes = forwardScenario
          ? Buffer.from(
              readFileSync(
                path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'),
                'utf8',
              ).replaceAll('{{BUNDLE}}', 'vida-agent'),
            )
          : null;

        const digestBytes = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
        const configSha256 = configBytes ? digestBytes(configBytes) : null;

        const generatedRootAgentsScenario =
          scenario === 'forward-generated-root-agents-added' ||
          scenario === 'forward-generated-root-agents-provenance-mismatch' ||
          scenario === 'forward-generated-root-agents-installed-drift' ||
          scenario === 'forward-generated-root-agents-parent-lineage';

        const agentsTemplatePath = 'vida-agent/templates/AGENTS.template.md';

        const agentsTemplateBytes = generatedRootAgentsScenario
          ? readFileSync(path.join(packageRoot, 'templates/AGENTS.template.md'))
          : null;

        const agentsTemplateSha256 = agentsTemplateBytes ? digestBytes(agentsTemplateBytes) : null;

        const generatedRootAgentsBytes = agentsTemplateBytes
          ? Buffer.from(agentsTemplateBytes.toString('utf8').replaceAll('{{BUNDLE}}', 'vida-agent'))
          : null;

        const agentsTemplateEntry =
          agentsTemplateBytes && agentsTemplateSha256
            ? {
                path: agentsTemplatePath,
                sha256: agentsTemplateSha256,
                size: agentsTemplateBytes.length,
                source_path: agentsTemplatePath,
                source_sha256: agentsTemplateSha256,
              }
            : null;

        const sidecarBytes =
          scenario === 'forward-partial-integration-retirement'
            ? readFileSync(path.join(packageRoot, '..', '..', 'AGENT.sidecar.md'))
            : null;

        const sidecarManifestEntry = sidecarBytes
          ? {
              path: 'AGENT.sidecar.md',
              sha256: digestBytes(sidecarBytes),
              size: sidecarBytes.length,
            }
          : null;

        const stagedChangelogSha256 = digestBytes(stagedChangelogBytes);

        const preservedMutableOutput =
          configSha256 === null || generatedRootAgentsScenario
            ? null
            : {
                path: changelogPath,
                config_path: 'agent-runtime.config.v1.yaml',
                config_pointer:
                  scenario === 'forward-preserved-output-pointer-mismatch'
                    ? 'research_decision.paths.wrong'
                    : 'research_decision.paths.changelog',
                config_sha256: configSha256,
                staged_sha256: stagedChangelogSha256,
                installed_sha256_at_inspection: digestBytes(changelogBytes),
              };

        const preservedManifestEntries =
          configSha256 === null || !configBytes
            ? []
            : [
                { path: 'agent-runtime.config.v1.yaml', sha256: configSha256, size: configBytes.length },
                { path: changelogPath, sha256: stagedChangelogSha256, size: stagedChangelogBytes.length },
              ];

        if (configBytes) {
          mkdirSync(path.dirname(path.join(root, changelogPath)), { recursive: true });
          writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), configBytes);
          writeFileSync(path.join(root, changelogPath), changelogBytes);
        }

        if (sidecarManifestEntry && sidecarBytes)
          writeFileSync(path.join(root, sidecarManifestEntry.path), sidecarBytes);

        if (agentsTemplateEntry && agentsTemplateBytes && generatedRootAgentsBytes) {
          mkdirSync(path.dirname(path.join(root, agentsTemplatePath)), { recursive: true });
          writeFileSync(path.join(root, agentsTemplatePath), agentsTemplateBytes);
          writeFileSync(path.join(root, 'AGENTS.md'), generatedRootAgentsBytes);
        }

        if (documentationChange) {
          mkdirSync(path.dirname(path.join(root, documentationChange.path)), { recursive: true });
          writeFileSync(path.join(root, documentationChange.path), documentationChange.bytes);
        }

        const parentManifest = {
          schema: 'VidaAgentPreparedPayload/v1',
          files: [
            { path: 'fixture/payload.json', sha256: sharedPayloadSha256, size: 1, source_sha256: sharedPayloadSha256 },
            {
              path: 'vida-agent/bin/run.mjs',
              sha256: parentLauncherSha256,
              size: 1,
              source_sha256: parentLauncherSha256,
            },
            ...(documentationChange
              ? [
                  {
                    path: documentationChange.path,
                    sha256: digestBytes(documentationOldBytes),
                    size: documentationOldBytes.length,
                    source_sha256: digestBytes(documentationOldBytes),
                  },
                ]
              : []),
            ...preservedManifestEntries,
            ...(agentsTemplateEntry ? [agentsTemplateEntry] : []),
            ...(sidecarManifestEntry ? [sidecarManifestEntry] : []),
          ],
          unresolved_integration_paths: [],
        };

        const successorPayloadEntry = {
          path: 'fixture/payload.json',
          sha256: scenario === 'repair-payload-delta-mismatch' ? '2'.repeat(64) : sharedPayloadSha256,
          size: 1,
          source_path:
            forwardScenario ||
            scenario === 'duplicate-payload-path' ||
            scenario === 'repair-payload-delta-mismatch' ||
            scenario === 'repair-release-proof-extra-field' ||
            scenario === 'repair-cutoff-admitted-attempt'
              ? 'fixture/payload.json'
              : '../outside',
          source_sha256: scenario === 'repair-payload-delta-mismatch' ? '2'.repeat(64) : sharedPayloadSha256,
        };

        const successorManifest = {
          schema: 'VidaAgentPreparedPayload/v1',
          files: [
            successorPayloadEntry,
            ...(scenario === 'duplicate-payload-path' ? [successorPayloadEntry] : []),
            ...(documentationChange
              ? [
                  {
                    path: documentationChange.path,
                    sha256: digestBytes(documentationOldBytes),
                    size: documentationOldBytes.length,
                    source_sha256: digestBytes(documentationOldBytes),
                  },
                ]
              : []),
            ...preservedManifestEntries,
            ...(agentsTemplateEntry ? [agentsTemplateEntry] : []),
            ...(sidecarManifestEntry ? [sidecarManifestEntry] : []),
            {
              path: 'vida-agent/bin/run.mjs',
              sha256: successorLauncherSha256,
              size: 1,
              source_sha256: successorLauncherSha256,
            },
          ],
          unresolved_integration_paths: scenario === 'malformed-payload-manifest' ? ['fixture unresolved path'] : [],
        };

        const parentPayloadManifestSha256 = digestRecord(parentManifest);
        const successorPayloadManifestSha256 = digestRecord(successorManifest);

        const parentIntent = {
          schema: 'ActiveRuntimeSelector/v1',
          generation: parentGeneration,
          runtime: 'vida-agent',
          bundle_root: 'vida-agent',
          config_path: 'agent-runtime.config.v1.yaml',
          archive_manifest_sha256: archiveManifestSha256,
          plan_sha256: 'f'.repeat(64),
          payload_manifest_sha256: parentPayloadManifestSha256,
          state_policy: 'clean_start_no_ticket_transfer',
        };

        if (scenario === 'repair-parent-selector-extra-field')
          Object.assign(parentIntent, { unexpected_field: 'fixture' });

        const parentEvidence = Object.fromEntries(
          ['parity', 'security', 'assurance', 'rollback', 'dev', 'staged_runtime'].map((kind, index) => {
            const relativePath = `.agent/cutover/${parentGeneration}/${kind}-evidence.json`;
            const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
            writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

            return [
              kind,
              {
                actor: 'untrusted fixture datum',
                path: relativePath,
                pointer: `fixture:untrusted-parent-${kind}`,
                sha256:
                  scenario === 'parent-evidence-mismatch' && index === 0
                    ? '0'.repeat(64)
                    : createHash('sha256').update(bytes).digest('hex'),
                status: 'passed',
              },
            ];
          }),
        );

        const parentDecision = {
          schema: 'VidaCutoverActivationDecision/v1',
          actor: 'untrusted fixture datum',
          cutover_id: parentGeneration,
          evidence: parentEvidence,
          outcome: 'approved',
          payload_manifest_sha256: parentIntent.payload_manifest_sha256,
          plan_sha256: parentIntent.plan_sha256,
          pointer: 'fixture:untrusted-parent-decision',
          selector_intent_sha256: digestRecord(parentIntent),
        };

        const parentSelector = {
          ...parentIntent,
          activation_decision_sha256: digestRecord(parentDecision),
        };

        const parentSha = digestRecord(parentSelector);

        const parentCommit = {
          schema: 'VidaPreparedSelectorCommit/v1',
          cutover_id: parentGeneration,
          plan_sha256: parentSelector.plan_sha256,
          activation_decision_sha256: parentSelector.activation_decision_sha256,
          selector_sha256: parentSha,
        };

        const parentJournal = {
          schema: 'VidaPreparedInstallJournal/v1',
          cutover_id: parentGeneration,
          plan_sha256: parentSelector.plan_sha256,
          archive_manifest_sha256: archiveManifestSha256,
          payload_manifest_sha256: parentPayloadManifestSha256,
          archive_scope: 'fixture-parent-scope',
          state_policy: parentSelector.state_policy,
          status: 'installing',
        };

        const parentReady = {
          schema: 'VidaPreparedInstallReady/v1',
          cutover_id: parentGeneration,
          plan_sha256: parentSelector.plan_sha256,
          archive_scope: parentJournal.archive_scope,
          state_policy: parentSelector.state_policy,
          status: 'ready_for_selector',
        };

        const parentLock = {
          schema: 'VidaCutoverMaintenanceLock/v1',
          cutover_id: parentGeneration,
          operator: 'fixture-owner',
          attestation: 'old_runtime_quiesced',
          archive_manifest_sha256: archiveManifestSha256,
          plan_sha256: parentSelector.plan_sha256,
          payload_manifest_sha256: parentPayloadManifestSha256,
          expected_file_count: 0,
          archive_manifest: { manifest_sha256: archiveManifestSha256 },
          plan: {
            schema: 'VidaPreparedInstallPlan/v1',
            plan_sha256: parentSelector.plan_sha256,
            payload_manifest_sha256: parentPayloadManifestSha256,
            archive_manifest_sha256: archiveManifestSha256,
          },
          state_policy: parentSelector.state_policy,
          activation_decision_path: `.agent/cutover/${parentGeneration}/activation-decision.v1.json`,
          activation_decision_sha256: parentSelector.activation_decision_sha256,
        };

        const parentRelease = {
          schema: 'VidaCutoverMaintenanceRelease/v1',
          cutover_id: parentGeneration,
          operator: parentLock.operator,
          lock_sha256: digestRecord(parentLock),
          status: 'released_by_explicit_operator_action',
        };

        const parentCutoff = {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: parentGeneration,
          selector_sha256: parentSha,
          first_admitted_work_attempt: null,
        };

        writeFileSync(path.join(root, '.agent', 'cutover', 'active-runtime-selector.v1.json'), record(parentSelector));

        for (const [name, value] of [
          ['selector-commit.json', parentCommit],
          ['activation-decision.v1.json', parentDecision],
          ['prepared-install.json', parentJournal],
          ['install-ready.json', parentReady],
          ['maintenance-lock.released.v1.json', parentLock],
          ['maintenance-release.v1.json', parentRelease],
          ['cutoff-witness.json', parentCutoff],
        ] as const)
          writeFileSync(path.join(parentRoot, name), record(value));

        const childEvidence = ['assurance', 'correctness', 'security'].map((kind) => {
          const relativePath = `.agent/cutover/${childGeneration}/${kind}-evidence.json`;
          const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
          writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

          return {
            kind,
            path: relativePath,
            sha256: createHash('sha256').update(bytes).digest('hex'),
            status: scenario === 'repair-review-entry-status' && kind === 'assurance' ? 'failed' : 'passed',
          };
        });

        const repairAuthorization = {
          schema: 'VidaActiveLauncherRepairAuthorization/v1',
          repair_id: childGeneration,
          operator: 'fixture-owner',
          outcome: 'approved',
          pointer: 'fixture:untrusted-child-parser-input',
          old_generation: parentGeneration,
          old_selector_sha256: parentSha,
          old_payload_manifest_sha256: parentPayloadManifestSha256,
          old_launcher_sha256: parentLauncherSha256,
          new_payload_manifest_sha256: successorPayloadManifestSha256,
          new_launcher_sha256: successorLauncherSha256,
          evidence: childEvidence,
        };

        const repairPlan = {
          schema: 'VidaActiveLauncherRepairPlan/v1',
          repair_id: childGeneration,
          operator: 'fixture-owner',
          parent_cutover_id: parentGeneration,
          parent_selector_sha256: parentSha,
          parent_payload_manifest_sha256: parentPayloadManifestSha256,
          parent_launcher_sha256: parentLauncherSha256,
          successor_payload_manifest_sha256: successorPayloadManifestSha256,
          successor_launcher_sha256: successorLauncherSha256,
          archive_manifest_sha256: archiveManifestSha256,
          authorization_sha256: digestRecord(repairAuthorization),
        };

        const childIntent: Parameters<typeof repairAuthority>[1] = {
          schema: 'ActiveRuntimeSelector/v1',
          generation: childGeneration,
          runtime: 'vida-agent',
          bundle_root: 'vida-agent',
          config_path: 'agent-runtime.config.v1.yaml',
          archive_manifest_sha256: archiveManifestSha256,
          plan_sha256: digestRecord(repairPlan),
          payload_manifest_sha256: successorPayloadManifestSha256,
          state_policy: 'clean_start_no_ticket_transfer',
        };

        const repairDecision = {
          schema: 'VidaActiveLauncherRepairDecision/v1',
          repair_id: childGeneration,
          operator: 'fixture-owner',
          plan_sha256: childIntent.plan_sha256,
          authorization_sha256: repairPlan.authorization_sha256,
          selector_intent_sha256: digestRecord(childIntent),
          outcome: 'approved',
        };

        const childSelector = {
          ...childIntent,
          activation_decision_sha256: digestRecord(repairDecision),
        };

        const childSha = digestRecord(childSelector);

        const repairLock = {
          schema: 'VidaActiveLauncherRepairMaintenance/v1',
          repair_id: childGeneration,
          operator: repairPlan.operator,
          plan_sha256: childSelector.plan_sha256,
          decision_sha256: childSelector.activation_decision_sha256,
          selector_sha256: childSha,
        };

        const repairRelease = {
          schema: 'VidaActiveLauncherRepairRelease/v1',
          repair_id: childGeneration,
          operator: repairLock.operator,
          lock_sha256: digestRecord(repairLock),
          status: 'released_by_explicit_operator_action',
        };

        const repairCutoff = {
          schema: 'VidaNewWorkCutoffWitness/v1',
          generation: childGeneration,
          selector_sha256: childSha,
          first_admitted_work_attempt: null,
        };

        if (scenario === 'repair-release-proof-extra-field')
          Object.assign(repairCutoff, { unexpected_field: 'fixture' });

        const childCommit = {
          schema: 'VidaActiveLauncherRepairSelectorCommit/v1',
          repair_id: childGeneration,
          plan_sha256: childSelector.plan_sha256,
          decision_sha256: childSelector.activation_decision_sha256,
          selector_sha256: childSha,
        };

        writeFileSync(path.join(childRoot, 'repair-plan.v1.json'), record(repairPlan));
        writeFileSync(path.join(childRoot, 'repair-authorization.v1.json'), record(repairAuthorization));
        writeFileSync(path.join(childRoot, 'repair-decision.v1.json'), record(repairDecision));
        writeFileSync(path.join(childRoot, 'repair-selector-commit.v1.json'), record(childCommit));
        writeFileSync(path.join(childRoot, 'parent-selector.v1.json'), record(parentSelector));
        writeFileSync(path.join(childRoot, 'parent-payload.manifest.v1.json'), record(parentManifest));
        writeFileSync(path.join(childRoot, 'successor-payload.manifest.v1.json'), record(successorManifest));
        writeFileSync(path.join(childRoot, 'maintenance-lock.released.v1.json'), record(repairLock));
        writeFileSync(path.join(childRoot, 'maintenance-release.v1.json'), record(repairRelease));
        writeFileSync(path.join(childRoot, 'cutoff-witness.json'), record(repairCutoff));

        if (scenario === 'repair-maintenance-lock-active')
          writeFileSync(path.join(childRoot, 'maintenance-lock.v1.json'), record(repairLock));

        const buildScenarioForwardLeaf = (
          parentSelector: Parameters<typeof forwardUpdateAuthority>[1],
          parentSelectorSha: string,
          parentCutoffSha: string,
          parentManifest: Parameters<typeof buildForwardLeafFixture>[4],
          generation: string,
          launcher: Uint8Array,
          additionalSuccessorFiles: {
            path: string;
            bytes: Uint8Array;
            source_path: string;
            source_sha256: string;
          }[] = [],
        ) =>
          buildForwardLeafFixture(
            root,
            parentSelector,
            parentSelectorSha,
            parentCutoffSha,
            parentManifest,
            preservedMutableOutput ?? undefined,
            documentationChange ?? undefined,
            {
              generation,
              launcher,
              additionalPreservedMutableOutputs:
                scenario === 'forward-preserved-output-overbound' && preservedMutableOutput
                  ? [preservedMutableOutput]
                  : [],
              additionalRetiredPaths: scenario === 'forward-partial-integration-retirement' ? ['AGENT.sidecar.md'] : [],
              additionalSuccessorFiles,
              omitPlanChangedPaths:
                scenario === 'forward-changed-path-proof-mismatch' ? ['vida-agent/bin/run.mjs'] : [],
            },
          );

        const forwardRoot = path.join(root, '.agent', 'cutover', 'fixture-forward-leaf');

        const generatedAgentsSuccessorFile =
          generatedRootAgentsScenario && generatedRootAgentsBytes && agentsTemplateSha256
            ? [
                {
                  path: 'AGENTS.md',
                  bytes: generatedRootAgentsBytes,
                  source_path: agentsTemplatePath,
                  source_sha256:
                    scenario === 'forward-generated-root-agents-provenance-mismatch'
                      ? '0'.repeat(64)
                      : agentsTemplateSha256,
                },
              ]
            : [];

        const sourceProvenanceSuccessorFile =
          scenario === 'forward-source-provenance-mismatch'
            ? [
                {
                  path: 'vida-agent/forward-source-provenance.txt',
                  bytes: Buffer.from('forward source provenance fixture\n'),
                  source_path: 'vida-agent/forward-source-provenance.txt',
                  source_sha256: digestBytes(Buffer.from('different source preimage\n')),
                },
              ]
            : [];

        const changedPathProofBytes = Buffer.from('forward selector proof fixture\n');

        const changedPathProofSuccessorFile =
          scenario === 'forward-changed-path-proof-mismatch'
            ? [
                {
                  path: 'vida-agent/forward-selector-proof.txt',
                  bytes: changedPathProofBytes,
                  source_path: 'vida-agent/forward-selector-proof.txt',
                  source_sha256: digestBytes(changedPathProofBytes),
                },
              ]
            : [];

        let generatedRootParentForwardFixture: ReturnType<typeof buildForwardLeafFixture> | null = null;
        let forwardFixture: ReturnType<typeof buildForwardLeafFixture> | null = null;

        if (scenario === 'forward-generated-root-agents-parent-lineage') {
          assert.ok(generatedRootAgentsBytes);
          assert.ok(agentsTemplateSha256);
          generatedRootParentForwardFixture = buildScenarioForwardLeaf(
            childSelector,
            childSha,
            digestRecord(repairCutoff),
            successorManifest,
            'fixture-forward-generated-parent',
            Buffer.from('fixture generated-root parent launcher\n'),
            generatedAgentsSuccessorFile,
          );
          forwardFixture = buildScenarioForwardLeaf(
            generatedRootParentForwardFixture.selector,
            generatedRootParentForwardFixture.selectorSha,
            generatedRootParentForwardFixture.cutoffSha,
            generatedRootParentForwardFixture.successorManifest,
            'fixture-forward-leaf',
            Buffer.from('fixture generated-root lineage leaf launcher\n'),
          );
        } else if (forwardScenario) {
          forwardFixture = buildScenarioForwardLeaf(
            childSelector,
            childSha,
            digestRecord(repairCutoff),
            successorManifest,
            'fixture-forward-leaf',
            scenario === 'repair-default-installed-bundle' ||
              scenario === 'repair-installed-payload-drift' ||
              scenario === 'repair-maintenance-lock-active'
              ? successorLauncherBytes
              : Buffer.from('y'),
            [...generatedAgentsSuccessorFile, ...sourceProvenanceSuccessorFile, ...changedPathProofSuccessorFile],
          );
        }

        if (scenario === 'forward-generated-root-agents-installed-drift')
          writeFileSync(path.join(root, 'AGENTS.md'), 'installed generated AGENTS drift\n');

        if (scenario === 'forward-installed-bundle-leaf-drift')
          writeFileSync(path.join(root, 'vida-agent', 'bin', 'run.mjs'), 'installed forward bundle drift\n');

        if (scenario === 'forward-changed-path-proof-mismatch')
          writeFileSync(path.join(root, 'vida-agent', 'forward-selector-proof.txt'), changedPathProofBytes);

        if (scenario === 'forward-parent-cutoff-drift') {
          assert.ok(forwardFixture);
          writeFileSync(
            path.join(childRoot, 'cutoff-witness.json'),
            record({
              ...repairCutoff,
              first_admitted_work_attempt: `fixture-repository/parent-cutoff-work/1/${'e'.repeat(64)}`,
            }),
          );
        }

        if (scenario === 'forward-parent-authority-ambiguous') {
          assert.ok(forwardFixture);
          writeFileSync(
            path.join(childRoot, 'forward-intent.v1.json'),
            record({ schema: 'VidaForwardUpdateMaintenance/v1', operation_id: parentGeneration }),
          );
        }

        if (scenario === 'forward-installed-bundle-inventory-mismatch')
          writeFileSync(path.join(root, 'vida-agent', 'bin', 'unlisted.mjs'), 'unlisted installed bundle file\n');

        if (scenario === 'forward-payload-manifest-digest') {
          assert.ok(forwardFixture);
          const manifestPath = path.join(forwardFixture.generationRoot, 'parent-payload.manifest.v1.json');
          writeFileSync(manifestPath, Buffer.concat([readFileSync(manifestPath), Buffer.from(' \n')]));
        }

        const forwardEvidencePath =
          scenario === 'forward-documentation-evidence-under-bound'
            ? 'forward-evidence-under-bound.json'
            : scenario === 'forward-documentation-evidence-over-bound'
              ? 'forward-evidence-over-bound.json'
              : null;

        if (forwardEvidencePath) {
          const evidenceFile = path.join(root, forwardEvidencePath);
          writeFileSync(evidenceFile, '');

          if (scenario === 'forward-documentation-evidence-over-bound')
            truncateSync(evidenceFile, 16 * 1024 * 1024 + 1);
          else writeFileSync(evidenceFile, '{}\n');
        }

        if (scenario === 'forward-documentation-baseline-work-id-mismatch') {
          const baselineBody = {
            schema: 'DocumentationClearCheckpoint/v1',
            clear_id: 'fixture-forward-baseline',
            work_id: 'fixture-forward-baseline-owner',
            source_revision: 'fixture-source-revision',
            repository_id: 'fixture-repository',
            project_id: 'fixture-project',
            project_context_digest: '1'.repeat(64),
            config_digest: '2'.repeat(64),
            scope_digest: '3'.repeat(64),
            policy_id: 'fixture-policy',
            policy_path: documentationPath,
            policy_digest: '4'.repeat(64),
            inventory_digest: '5'.repeat(64),
            documents: [],
            baseline_path: null,
            baseline_digest: null,
            phase: 'baseline',
            status: 'pass',
            required: false,
            gaps: [],
            created_at: '2026-10-24T00:00:00.000Z',
          };

          const baselinePath = path.join(root, '.agent/work/decoy/documentation-baseline-0001.v1.json');
          mkdirSync(path.dirname(baselinePath), { recursive: true });
          writeFileSync(baselinePath, record({ ...baselineBody, digest: canonicalJsonDigest(baselineBody) }));
        }

        if (documentationChange)
          writeFileSync(
            path.join(forwardRoot, 'documentation-forward.v1.json'),
            record({
              schema: 'VidaForwardLifecycleClearBinding/v1',
              baseline_path:
                scenario === 'forward-documentation-baseline-work-id-mismatch'
                  ? '.agent/work/decoy/documentation-baseline-0001.v1.json'
                  : scenario === 'forward-documentation-baseline-path-non-string'
                    ? null
                    : (forwardEvidencePath ??
                      `.agent/work/${childGeneration}/documentation-baseline-0001.v1.json/../refused.json`),
            }),
          );
        const bundleRoot = path.join(root, 'vida-agent');
        const bundlePaths = [bundleRoot, path.join(bundleRoot, 'bin'), path.join(bundleRoot, 'bin', 'run.mjs')];

        if (scenario === 'repair-installed-payload-drift')
          writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), Buffer.from('drifted launcher'));

        const preservedPaths = [
          ...(configBytes ? ['agent-runtime.config.v1.yaml', changelogPath] : []),
          ...(scenario === 'forward-partial-integration-retirement' ? ['AGENT.sidecar.md'] : []),
          ...(generatedRootAgentsBytes ? ['AGENTS.md'] : []),
        ].map((relative) => path.join(root, relative));

        const beforePreservedBytes = preservedPaths.map((file) => readFileSync(file));
        const beforePreservedMetadata = preservedPaths.map(snapshotAuthorityMetadata);
        const beforeBundle = forwardFixture ? snapshotAuthorityFixture(bundleRoot) : null;
        const beforeBundleMetadata = forwardFixture ? bundlePaths.map(snapshotAuthorityMetadata) : null;
        const documentationFile = documentationChange ? path.join(root, documentationChange.path) : null;
        const beforeDocumentationBytes = documentationFile ? readFileSync(documentationFile) : null;
        const beforeDocumentationMetadata = documentationFile ? snapshotAuthorityMetadata(documentationFile) : null;

        const beforeForwardEvidenceBytes = forwardEvidencePath
          ? readFileSync(path.join(root, forwardEvidencePath))
          : null;

        const beforeForwardEvidenceMetadata = forwardEvidencePath
          ? snapshotAuthorityMetadata(path.join(root, forwardEvidencePath))
          : null;

        let before = snapshotAuthorityFixture(path.join(root, '.agent'));
        const hostDatabasePath = path.join(root, '.agent', 'work', 'session-handoff.v1.sqlite');
        expect(existsSync(hostDatabasePath)).toBe(false);

        if (scenario === 'repair-cutoff-admitted-attempt') {
          for (const file of ['agent-runtime.config.v1.yaml', 'AGENTS.md', 'AGENT.sidecar.md'])
            writeFileSync(path.join(root, file), readFileSync(path.join(repositoryRoot, file)));
          writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(childSelector));
          await advanceCutoff(
            {
              generationRoot: childRoot,
              generation: childGeneration,
              selectorSha: childSha,
              planSha256: childSelector.plan_sha256,
              archiveManifestSha256,
              repaired: true,
              forward: false,
              currentMutableOutput: null,
            },
            {
              project_root: root,
              repository: 'fixture-repository',
              work_id: 'repair-authority-cutoff-work',
              attempt: '1',
              scope_digest: 'd'.repeat(64),
            },
          );
          before = snapshotAuthorityFixture(path.join(root, '.agent'));
        }

        if (scenario === 'forward-installed-bundle-unsupported-node') {
          const server = createServer();
          const socketPath = path.join(bundleRoot, 'bin', 'unsupported-node.sock');
          unsupportedNodeServer = server;
          unsupportedNodePath = socketPath;
          await new Promise<void>((resolve, reject) => {
            server.once('error', reject);
            server.listen(socketPath, resolve);
          });
        }

        if (scenario === 'parent-evidence-mismatch') {
          let caught: unknown;

          try {
            repairAuthority(root, childSelector, childSha, childRoot, true);
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Repair parent evidence is invalid.',
          });
        } else if (scenario === 'repair-default-installed-bundle') {
          assert.ok(beforeBundle);
          assert.ok(beforeBundleMetadata);
          expect(repairAuthority(root, childSelector, childSha, childRoot)).toBeUndefined();
          expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
          expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
        } else if (
          scenario === 'malformed-source-path' ||
          scenario === 'malformed-payload-manifest' ||
          scenario === 'duplicate-payload-path' ||
          scenario === 'repair-review-entry-status' ||
          scenario === 'repair-parent-selector-extra-field' ||
          scenario === 'repair-payload-delta-mismatch' ||
          scenario === 'repair-release-proof-extra-field'
        ) {
          let caught: unknown;

          try {
            repairAuthority(root, childSelector, childSha, childRoot, true);
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message:
              scenario === 'malformed-payload-manifest'
                ? 'Repair payload manifest is invalid.'
                : scenario === 'repair-review-entry-status'
                  ? 'Repair review bindings are invalid.'
                  : scenario === 'repair-parent-selector-extra-field'
                    ? 'Repair parent authority is invalid.'
                    : scenario === 'repair-payload-delta-mismatch'
                      ? 'Repair payload delta is invalid.'
                      : scenario === 'repair-release-proof-extra-field'
                        ? 'Repair release proof is invalid.'
                        : 'Repair payload entry is invalid.',
          });
        } else if (scenario === 'repair-installed-payload-drift' || scenario === 'repair-maintenance-lock-active') {
          assert.ok(beforeBundle);
          assert.ok(beforeBundleMetadata);
          let caught: unknown;

          try {
            repairAuthority(root, childSelector, childSha, childRoot);
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message:
              scenario === 'repair-installed-payload-drift'
                ? 'Installed repair payload drift.'
                : 'Launcher repair maintenance is still active.',
          });
          expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
          expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
        } else if (
          scenario === 'forward-parent-cutoff-drift' ||
          scenario === 'forward-parent-authority-ambiguous' ||
          scenario === 'forward-preserved-output-overbound' ||
          scenario === 'forward-partial-integration-retirement' ||
          scenario === 'forward-preserved-output-pointer-mismatch' ||
          scenario === 'forward-payload-manifest-digest' ||
          scenario === 'forward-installed-bundle-inventory-mismatch' ||
          scenario === 'forward-source-provenance-mismatch' ||
          scenario === 'forward-generated-root-agents-provenance-mismatch' ||
          scenario === 'forward-generated-root-agents-installed-drift' ||
          scenario === 'forward-installed-bundle-leaf-drift' ||
          scenario === 'forward-changed-path-proof-mismatch'
        ) {
          assert.ok(forwardFixture);
          assert.ok(beforeBundle);
          assert.ok(beforeBundleMetadata);

          if (scenario === 'forward-partial-integration-retirement') {
            const parentPaths = new Set(successorManifest.files.map((entry) => entry.path));
            const childPaths = new Set(forwardFixture.successorManifest.files.map((entry) => entry.path));
            expect(parentPaths.has('AGENT.sidecar.md')).toBe(true);
            expect(parentPaths.has('agent-runtime.config.v1.yaml')).toBe(true);
            expect(childPaths.has('AGENT.sidecar.md')).toBe(false);
            expect(childPaths.has('agent-runtime.config.v1.yaml')).toBe(true);
          }

          let caught: unknown;

          try {
            forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot);
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message:
              scenario === 'forward-parent-cutoff-drift'
                ? 'Forward parent selector or cutoff drift.'
                : scenario === 'forward-parent-authority-ambiguous'
                  ? 'Forward parent authority type is ambiguous.'
                  : scenario === 'forward-preserved-output-overbound'
                    ? 'Forward manifest deletion or preservation proof invalid.'
                    : scenario === 'forward-partial-integration-retirement'
                      ? 'Only the complete project-owned integration pair may retire.'
                      : scenario === 'forward-preserved-output-pointer-mismatch'
                        ? 'Configured mutable-output preservation proof invalid.'
                        : scenario === 'forward-source-provenance-mismatch'
                          ? 'Selected source provenance differs.'
                          : scenario === 'forward-generated-root-agents-provenance-mismatch'
                            ? 'Generated root AGENTS provenance differs.'
                            : scenario === 'forward-generated-root-agents-installed-drift'
                              ? 'Installed generated root AGENTS drift.'
                              : scenario === 'forward-installed-bundle-leaf-drift'
                                ? 'Installed forward bundle drift.'
                                : scenario === 'forward-changed-path-proof-mismatch'
                                  ? 'Forward changed-path proof differs.'
                                  : scenario === 'forward-payload-manifest-digest'
                                    ? 'Repair payload manifest drift.'
                                    : 'Installed bundle inventory differs from forward manifest.',
          });
          expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
          expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
          expect(preservedPaths.map((file) => readFileSync(file))).toEqual(beforePreservedBytes);
          expect(preservedPaths.map(snapshotAuthorityMetadata)).toEqual(beforePreservedMetadata);

          if (scenario === 'forward-source-provenance-mismatch')
            expect(existsSync(path.join(root, 'vida-agent', 'forward-source-provenance.txt'))).toBe(false);
        } else if (scenario === 'forward-installed-bundle-symlink') {
          assert.ok(forwardFixture);
          assert.ok(beforeBundle);
          assert.ok(beforeBundleMetadata);
          const symlinkPath = path.join(bundleRoot, 'bin', 'unsafe-link.mjs');
          symlinkSync('run.mjs', symlinkPath, 'file');
          const symlinkTarget = readlinkSync(symlinkPath);
          const symlinkMetadata = snapshotAuthorityMetadata(symlinkPath);
          const binMetadata = snapshotAuthorityMetadata(path.dirname(symlinkPath));
          let caught: unknown;

          try {
            forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot);
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Installed bundle symlink is unsafe.',
          });
          expect(readlinkSync(symlinkPath)).toBe(symlinkTarget);
          expect(snapshotAuthorityMetadata(symlinkPath)).toEqual(symlinkMetadata);
          assert.ok(beforeBundleMetadata[0]);
          expect(snapshotAuthorityMetadata(bundleRoot)).toEqual(beforeBundleMetadata[0]);
          expect(snapshotAuthorityMetadata(path.dirname(symlinkPath))).toEqual(binMetadata);
          assert.ok(beforeBundleMetadata[2]);
          expect(snapshotAuthorityMetadata(path.join(bundleRoot, 'bin', 'run.mjs'))).toEqual(beforeBundleMetadata[2]);
          unlinkSync(symlinkPath);
          expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
        } else if (scenario === 'forward-installed-bundle-unsupported-node') {
          assert.ok(forwardFixture);
          assert.ok(beforeBundle);
          assert.ok(beforeBundleMetadata);
          assert.ok(unsupportedNodePath);
          const nodeMetadata = snapshotAuthorityMetadata(unsupportedNodePath);
          const binMetadata = snapshotAuthorityMetadata(path.dirname(unsupportedNodePath));
          let caught: unknown;

          try {
            forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot);
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Installed bundle node is unsafe.',
          });
          expect(snapshotAuthorityMetadata(unsupportedNodePath)).toEqual(nodeMetadata);
          assert.ok(beforeBundleMetadata[0]);
          expect(snapshotAuthorityMetadata(bundleRoot)).toEqual(beforeBundleMetadata[0]);
          expect(snapshotAuthorityMetadata(path.dirname(unsupportedNodePath))).toEqual(binMetadata);
          assert.ok(beforeBundleMetadata[2]);
          expect(snapshotAuthorityMetadata(path.join(bundleRoot, 'bin', 'run.mjs'))).toEqual(beforeBundleMetadata[2]);
          await new Promise<void>((resolve, reject) => {
            unsupportedNodeServer?.close((error) => (error ? reject(error) : resolve()));
          });
          unsupportedNodeServer = null;

          if (existsSync(unsupportedNodePath)) unlinkSync(unsupportedNodePath);
          expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
        } else if (
          scenario === 'forward-documentation-path-refusal' ||
          scenario === 'forward-documentation-baseline-path-non-string' ||
          scenario === 'forward-documentation-baseline-work-id-mismatch' ||
          scenario === 'forward-documentation-evidence-under-bound' ||
          scenario === 'forward-documentation-evidence-over-bound'
        ) {
          assert.ok(forwardFixture);
          assert.ok(beforeBundle);
          assert.ok(beforeBundleMetadata);
          assert.ok(documentationFile);
          let caught: unknown;

          try {
            forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot);
          } catch (error) {
            caught = error;
          }

          expect(caught).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message:
              scenario === 'forward-documentation-baseline-work-id-mismatch'
                ? 'Forward policy proof invalid: leaf baseline work path differs'
                : scenario === 'forward-documentation-baseline-path-non-string'
                  ? 'Forward policy proof invalid: leaf baseline path is invalid'
                  : scenario === 'forward-documentation-path-refusal'
                    ? 'Forward policy proof invalid: Forward documentation evidence path invalid.'
                    : scenario === 'forward-documentation-evidence-under-bound'
                      ? 'Forward policy proof invalid: forward documentation proof: CLEAR checkpoint schema invalid'
                      : 'Forward policy proof invalid: Forward documentation evidence exceeds bound.',
          });
          assert.ok(beforeDocumentationBytes);
          assert.ok(beforeDocumentationMetadata);
          expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
          expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
          expect(readFileSync(documentationFile)).toEqual(beforeDocumentationBytes);
          expect(snapshotAuthorityMetadata(documentationFile)).toEqual(beforeDocumentationMetadata);
          expect(preservedPaths.map((file) => readFileSync(file))).toEqual(beforePreservedBytes);
          expect(preservedPaths.map(snapshotAuthorityMetadata)).toEqual(beforePreservedMetadata);

          if (forwardEvidencePath) {
            assert.ok(beforeForwardEvidenceBytes);
            assert.ok(beforeForwardEvidenceMetadata);
            expect(readFileSync(path.join(root, forwardEvidencePath))).toEqual(beforeForwardEvidenceBytes);
            expect(snapshotAuthorityMetadata(path.join(root, forwardEvidencePath))).toEqual(
              beforeForwardEvidenceMetadata,
            );
          }
        } else if (scenario === 'repair-cutoff-admitted-attempt') {
          const cutoff = requireRecord(
            parseJsonUnknown(readFileSync(path.join(childRoot, 'cutoff-witness.json'), 'utf8')),
            'cutoff witness',
          );

          expect(cutoff.first_admitted_work_attempt).toBe(
            `fixture-repository/repair-authority-cutoff-work/1/${'d'.repeat(64)}`,
          );
          expect(repairAuthority(root, childSelector, childSha, childRoot, true)).toBeUndefined();
        } else {
          assert.ok(forwardFixture);
          assert.ok(beforeBundle);
          assert.ok(beforeBundleMetadata);

          if (generatedRootAgentsScenario) {
            const selectedParentManifest = generatedRootParentForwardFixture?.successorManifest ?? successorManifest;
            const parentPaths = new Set(selectedParentManifest.files.map((entry) => entry.path));

            const generatedAgentsEntry = forwardFixture.successorManifest.files.find(
              (entry) => entry.path === 'AGENTS.md',
            );

            expect(parentPaths.has(agentsTemplatePath)).toBe(true);
            expect(parentPaths.has('AGENTS.md')).toBe(scenario === 'forward-generated-root-agents-parent-lineage');
            assert.ok(agentsTemplateSha256);
            assert.ok(generatedRootAgentsBytes);
            expect(generatedAgentsEntry).toMatchObject({
              path: 'AGENTS.md',
              sha256: digestBytes(generatedRootAgentsBytes),
              size: generatedRootAgentsBytes.length,
              source_path: agentsTemplatePath,
              source_sha256: agentsTemplateSha256,
            });

            if (scenario === 'forward-generated-root-agents-parent-lineage')
              expect(selectedParentManifest.files.find((entry) => entry.path === 'AGENTS.md')).toMatchObject({
                path: 'AGENTS.md',
                sha256: digestBytes(generatedRootAgentsBytes),
                size: generatedRootAgentsBytes.length,
                source_path: agentsTemplatePath,
                source_sha256: agentsTemplateSha256,
              });
          }

          expect(
            forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot),
          ).toEqual(preservedMutableOutput);
          expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
          expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
          expect(readFileSync(path.join(bundleRoot, 'bin', 'run.mjs'))).toEqual(forwardFixture.launcher);
          expect(preservedPaths.map((file) => readFileSync(file))).toEqual(beforePreservedBytes);
          expect(preservedPaths.map(snapshotAuthorityMetadata)).toEqual(beforePreservedMetadata);
        }

        expect(existsSync(hostDatabasePath)).toBe(scenario === 'repair-cutoff-admitted-attempt');
        expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(before);
        completed = true;
      } finally {
        if (unsupportedNodeServer?.listening) {
          await new Promise<void>((resolve) => unsupportedNodeServer?.close(() => resolve()));
        }

        if (unsupportedNodePath && existsSync(unsupportedNodePath)) unlinkSync(unsupportedNodePath);

        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed repair authority fixture (${scenario}): ${root}\n`);
      }
    }
  });

  test('run special helper tops reject malformed argv and modes before repository effects', async () => {
    const cases = [
      {
        selector: '--capture-stopped-source',
        wrong: (root: string) => ['--request', 'request.json', '--mode', 'inspect', '--project-root', root],
        wrongMessage:
          'Usage: run.mjs --capture-stopped-source true --mode inspect|plan|apply|resume --project-root ABS --request REL',
        invalid: (root: string) => ['--mode', 'invalid', '--project-root', root, '--request', 'request.json'],
        invalidMessage: 'Capture operation mode invalid',
      },
      {
        selector: '--recover-unprepared-work',
        wrong: (root: string) => [
          '--project-root',
          root,
          '--mode',
          'inspect',
          '--native-session-handle',
          'owner',
          '--request',
          'request.json',
        ],
        wrongMessage: 'Unprepared recovery requires mode, exact root, original owner handle and request',
        invalid: (root: string) => [
          '--mode',
          'invalid',
          '--project-root',
          root,
          '--native-session-handle',
          'owner',
          '--request',
          'request.json',
        ],
        invalidMessage: 'Unprepared recovery mode invalid',
      },
      {
        selector: '--capture-retired-source',
        wrong: (root: string) => [
          '--native-session-handle',
          'owner',
          '--project-root',
          root,
          '--request',
          'request.json',
        ],
        wrongMessage: 'Retired-source capture requires exact root, current owner handle and request',
      },
      {
        selector: '--retire-interrupted-source-owner',
        wrong: (root: string) => [
          '--project-root',
          root,
          '--mode',
          'inspect',
          '--native-session-handle',
          'owner',
          '--request',
          'request.json',
        ],
        wrongMessage: 'Interrupted Source retirement requires mode, exact root, current owner handle and request',
        invalid: (root: string) => [
          '--mode',
          'invalid',
          '--project-root',
          root,
          '--native-session-handle',
          'owner',
          '--request',
          'request.json',
        ],
        invalidMessage: 'Interrupted Source retirement mode invalid',
      },
      {
        selector: '--release-completed-readonly',
        wrong: (root: string) => ['--project-root', root, '--mode', 'inspect', '--request', 'request.json'],
        wrongMessage: 'Readonly release requires mode, exact root and request',
        invalid: (root: string) => ['--mode', 'invalid', '--project-root', root, '--request', 'request.json'],
        invalidMessage: 'Readonly release mode invalid',
      },
      {
        selector: '--recovery-review',
        wrong: (root: string) => ['--mode', 'inspect', '--project-root', root],
        wrongMessage: 'Recovery review requires exact mode, root and caller-history export',
        invalid: (root: string) => ['--mode', 'invalid', '--project-root', root, '--request', 'request.json'],
        invalidMessage: 'Recovery review mode or argument set invalid',
        missingMode: (root: string) => [
          '--project-root',
          root,
          '--request',
          'request.json',
          '--unexpected-option',
          'value',
        ],
      },
    ];

    for (const entry of cases) {
      const refuseOnEmptyRoot = async (argsForRoot: (root: string) => string[], message: string) => {
        const root = mkdtempSync(path.join(tmpdir(), 'vida-run-special-empty-'));
        let complete = false;

        try {
          await assert.rejects(
            run([entry.selector, 'true', ...argsForRoot(root)]),
            (error: unknown) => error instanceof Error && error.message === message,
          );
          expect(readdirSync(root)).toEqual([]);
          complete = true;
        } finally {
          if (complete) rmSync(root, { recursive: true, force: true });
          else process.stderr.write(`Retained failed run-special empty root: ${root}\n`);
        }
      };

      await refuseOnEmptyRoot(entry.wrong, entry.wrongMessage);

      if (entry.invalid && entry.invalidMessage) await refuseOnEmptyRoot(entry.invalid, entry.invalidMessage);

      if ('missingMode' in entry)
        await refuseOnEmptyRoot(entry.missingMode, 'Recovery review mode or argument set invalid');
    }
  });

  test('interrupted source retirement decoders reject malformed requests before database access', async () => {
    type Mode = 'inspect' | 'apply';

    type DecoderCase = { mode: Mode; change: (input: Record<string, unknown>) => void };

    const cases: DecoderCase[] = [];

    for (const mode of ['inspect', 'apply'] as const) {
      cases.push(
        {
          mode,
          change: (input) => {
            input.extra = true;
          },
        },
        {
          mode,
          change: (input) => {
            delete input.identity;
          },
        },
        {
          mode,
          change: (input) => {
            input.identity = null;
          },
        },
        {
          mode,
          change: (input) => {
            requireRecord(input.identity, 'identity').extra = true;
          },
        },
        {
          mode,
          change: (input) => {
            requireRecord(input.identity, 'identity').project_ids = [1];
          },
        },
      );

      for (const attempt of ['1', 0, 1.5, 9007199254740992])
        cases.push({
          mode,
          change: (input) => {
            input.attempt = attempt;
          },
        });
    }

    for (const field of ['actionId', 'issueId', 'decisionPointer']) {
      cases.push(
        {
          mode: 'apply',
          change: (input) => {
            delete input[field];
          },
        },
        {
          mode: 'apply',
          change: (input) => {
            input[field] = 1;
          },
        },
      );
    }

    for (const field of ['expectedWork', 'expectedLedger', 'expectedJournal']) {
      for (const malformed of [
        null,
        { revision: 1 },
        { revision: 1, digest: 'fixture', extra: true },
        { revision: '1', digest: 'fixture' },
        { revision: 1, digest: 1 },
      ])
        cases.push({
          mode: 'apply',
          change: (input) => {
            input[field] = malformed;
          },
        });
    }

    for (const generation of ['0', -1, 0.5, 9007199254740992])
      cases.push({
        mode: 'apply',
        change: (input) => {
          input.expectedMaintenanceGeneration = generation;
        },
      });

    for (const [field, value] of [
      ['extra', true],
      ['schema', 'wrong-schema'],
      ['source_thread_id', 1],
      ['source_thread_status', 'running'],
      ['read_thread_ref', 1],
      ['list_agents_ref', 1],
      ['active_source_writer_ids', null],
      ['active_source_writer_ids', [1]],
    ] as const)
      cases.push({
        mode: 'apply',
        change: (input) => {
          requireRecord(input.evidence, 'evidence')[field] = value;
        },
      });

    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-interrupted-decoder-'));
    let complete = false;

    try {
      const { config, initializationPath } = createFixture(root);

      const configPath = path.join(root, 'agent-runtime.config.v1.yaml'),
        requestPath = path.join(root, 'request.json');

      const configBefore = readFileSync(configPath),
        initializationBefore = readFileSync(initializationPath);

      writeFileSync(requestPath, '');
      const fixtureBefore = snapshotAuthorityFixture(root);

      const makeInput = (mode: Mode) => {
        const input = {
          identity: {
            repository_id: `${config.repository.repository_id}-foreign`,
            project_ids: config.projects.map((project) => project.project_id),
            integrations_digest: canonicalJsonDigest(config.integrations),
            work_id: 'unaccepted-retirement-fixture',
          },
          attempt: 1,
        };

        if (mode === 'apply')
          Object.assign(input, {
            actionId: 'unaccepted-action',
            issueId: 'unaccepted-issue',
            expectedWork: { revision: 1, digest: 'fixture-work' },
            expectedLedger: { revision: 1, digest: 'fixture-ledger' },
            expectedJournal: { revision: 1, digest: 'fixture-journal' },
            expectedMaintenanceGeneration: 0,
            decisionPointer: 'fixture:decision',
            evidence: {
              schema: 'InterruptedSourceRetirementEvidence/v1',
              source_thread_id: 'fixture-thread',
              source_thread_status: 'interrupted',
              read_thread_ref: 'fixture:read',
              list_agents_ref: 'fixture:list',
              active_source_writer_ids: [],
            },
          });

        return input;
      };

      let finalBytes = '';

      for (const entry of [
        ...cases,
        { mode: 'inspect' as const, change: null },
        { mode: 'apply' as const, change: null },
      ]) {
        const input = makeInput(entry.mode);
        entry.change?.(input);
        finalBytes = record(input);
        writeFileSync(requestPath, finalBytes);
        await assert.rejects(
          run([
            '--retire-interrupted-source-owner',
            'true',
            '--mode',
            entry.mode,
            '--project-root',
            root,
            '--native-session-handle',
            'fixture-owner',
            '--request',
            'request.json',
          ]),
          {
            message: entry.change
              ? 'Interrupted Source retirement request shape differs'
              : 'Interrupted Source retirement identity differs',
          },
        );
        expect(readFileSync(requestPath, 'utf8')).toBe(finalBytes);
        expect(readFileSync(configPath)).toEqual(configBefore);
        expect(readFileSync(initializationPath)).toEqual(initializationBefore);
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      }

      expect(snapshotAuthorityFixture(root)).toEqual(
        fixtureBefore.map((entry) =>
          entry.path === 'request.json' ? { ...entry, bytes: Buffer.from(finalBytes).toString('base64') } : entry,
        ),
      );
      complete = true;
    } finally {
      if (complete) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed interrupted-retirement decoder root: ${root}\n`);
    }
  });

  test('run special helper request decoders refuse empty records before opening a workspace database', async () => {
    const cases = [
      {
        selector: '--capture-stopped-source',
        args: (root: string) => ['--mode', 'inspect', '--project-root', root, '--request', 'request.json'],
        message: 'Capture workspace/root binding differs',
      },
      {
        selector: '--recover-unprepared-work',
        args: (root: string) => [
          '--mode',
          'inspect',
          '--project-root',
          root,
          '--native-session-handle',
          'owner',
          '--request',
          'request.json',
        ],
        message: 'Unprepared recovery request shape differs',
      },
      {
        selector: '--capture-retired-source',
        args: (root: string) => [
          '--project-root',
          root,
          '--native-session-handle',
          'owner',
          '--request',
          'request.json',
        ],
        message: 'Retired-source request workspace or owner binding differs',
      },
      {
        selector: '--retire-interrupted-source-owner',
        args: (root: string) => [
          '--mode',
          'inspect',
          '--project-root',
          root,
          '--native-session-handle',
          'owner',
          '--request',
          'request.json',
        ],
        message: 'Interrupted Source retirement request shape differs',
      },
      {
        selector: '--release-completed-readonly',
        args: (root: string) => ['--mode', 'inspect', '--project-root', root, '--request', 'request.json'],
        message: 'Readonly release identity differs',
      },
      {
        selector: '--recovery-review',
        args: (root: string) => ['--mode', 'inspect', '--project-root', root, '--request', 'request.json'],
        message: 'Recovery caller-history export shape invalid',
      },
    ];

    for (const entry of cases) {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-special-request-'));
      let complete = false;

      try {
        const { config, initializationPath } = createFixture(root);
        const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
        const requestPath = path.join(root, 'request.json');
        const configBefore = readFileSync(configPath);
        const initializationBefore = readFileSync(initializationPath);
        const requestBytes = Buffer.from('{}');
        writeFileSync(requestPath, requestBytes);
        await assert.rejects(
          run([entry.selector, 'true', ...entry.args(root)]),
          (error: unknown) => error instanceof Error && error.message === entry.message,
        );
        expect(readFileSync(configPath)).toEqual(configBefore);
        expect(readFileSync(initializationPath)).toEqual(initializationBefore);
        expect(readFileSync(requestPath)).toEqual(requestBytes);
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
        complete = true;
      } finally {
        if (complete) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed run-special request root: ${root}\n`);
      }
    }
  });

  test('recovery review caller-history decoder refuses malformed nested shapes before workspace effects', async () => {
    type DecoderCase = {
      name: string;
      mode: 'prepare' | 'begin' | 'complete' | 'inspect';
      mutate: (input: Record<string, unknown>) => void;
    };

    const cases: DecoderCase[] = [];

    const add = (name: string, mode: DecoderCase['mode'], mutate: DecoderCase['mutate']) =>
      cases.push({ name, mode, mutate });

    const objectAt = (value: Record<string, unknown>, key: string) =>
      requireRecord(value[key], `recovery decoder fixture ${key}`);

    const requestAt = (value: Record<string, unknown>) => objectAt(value, 'request');
    const sourceAt = (value: Record<string, unknown>) => objectAt(requestAt(value), 'source');

    const entryAt = (value: Record<string, unknown>) => {
      const entries = sourceAt(value).entries;
      assert.ok(Array.isArray(entries), 'recovery decoder fixture entries');

      return requireRecord(entries[0], 'recovery decoder fixture entry');
    };

    const versionAt = (value: Record<string, unknown>, key: string) => objectAt(requestAt(value), key);

    for (const key of ['identity', 'attempt', 'baselinePath', 'callerSession', 'controllerId', 'userInstructionRef']) {
      add(`outer missing ${key}`, 'inspect', (input) => delete input[key]);
    }

    add('outer identity is not a record', 'inspect', (input) => (input.identity = null));
    add('outer identity has an extra key', 'inspect', (input) => (objectAt(input, 'identity').extra = 'fixture'));

    for (const [key, invalid] of [
      ['repository_id', null],
      ['project_ids', {}],
      ['integrations_digest', null],
      ['work_id', 1],
    ] as const) {
      add(`outer identity ${key} type`, 'inspect', (input) => (objectAt(input, 'identity')[key] = invalid));
      add(`outer identity missing ${key}`, 'inspect', (input) => delete objectAt(input, 'identity')[key]);
    }

    add('outer identity project_ids item type', 'inspect', (input) => (objectAt(input, 'identity').project_ids = [1]));
    add('outer attempt type', 'inspect', (input) => (input.attempt = '1'));
    add('outer baselinePath type', 'inspect', (input) => (input.baselinePath = null));

    for (const key of ['callerSession', 'controllerId', 'userInstructionRef']) {
      add(`outer ${key} type`, 'inspect', (input) => (input[key] = null));
    }

    add('outer unknown key', 'inspect', (input) => (input.extra = 'fixture'));
    add('prepare mode rejects a request key', 'prepare', (input) => (input.request = {}));
    add('inspect mode requires request', 'inspect', (input) => delete input.request);
    add('inspect mode rejects observation key', 'inspect', (input) => (input.observation = true));
    add('originalContexts must be nonempty', 'inspect', (input) => (input.originalContexts = []));
    add('originalContexts must be an array', 'inspect', (input) => (input.originalContexts = 'fixture'));

    add('binding is not a record', 'begin', (input) => (input.request = null));
    add('binding has an extra key', 'begin', (input) => (requestAt(input).extra = 'fixture'));

    for (const key of [
      'identity',
      'attempt',
      'callerSession',
      'controllerId',
      'userInstructionRef',
      'historicalOwner',
      'expectedWork',
      'expectedLedger',
      'expectedJournal',
      'maintenanceGeneration',
      'source',
      'context',
    ]) {
      add(`binding missing ${key}`, 'begin', (input) => delete requestAt(input)[key]);
    }

    add('binding identity is not a record', 'begin', (input) => (requestAt(input).identity = null));
    add(
      'binding identity has an extra key',
      'begin',
      (input) => (objectAt(requestAt(input), 'identity').extra = 'fixture'),
    );

    for (const [key, invalid] of [
      ['repository_id', null],
      ['project_ids', {}],
      ['integrations_digest', null],
      ['work_id', 1],
    ] as const) {
      add(`binding identity ${key} type`, 'begin', (input) => (objectAt(requestAt(input), 'identity')[key] = invalid));
      add(`binding identity missing ${key}`, 'begin', (input) => delete objectAt(requestAt(input), 'identity')[key]);
    }

    add(
      'binding identity project_ids item type',
      'begin',
      (input) => (objectAt(requestAt(input), 'identity').project_ids = [1]),
    );
    add('binding attempt type', 'begin', (input) => (requestAt(input).attempt = '1'));

    for (const key of ['callerSession', 'controllerId', 'userInstructionRef', 'historicalOwner']) {
      add(`binding ${key} type`, 'begin', (input) => (requestAt(input)[key] = null));
    }

    for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal']) {
      add(`binding ${key} record`, 'begin', (input) => (requestAt(input)[key] = null));
      add(`binding ${key} missing revision`, 'begin', (input) => delete versionAt(input, key).revision);
      add(`binding ${key} revision type`, 'begin', (input) => (versionAt(input, key).revision = '1'));
      add(`binding ${key} missing digest`, 'begin', (input) => delete versionAt(input, key).digest);
      add(`binding ${key} digest type`, 'begin', (input) => (versionAt(input, key).digest = null));
      add(`binding ${key} extra key`, 'begin', (input) => (versionAt(input, key).extra = true));
    }

    add('binding maintenanceGeneration type', 'begin', (input) => (requestAt(input).maintenanceGeneration = '1'));
    add('source snapshot is not a record', 'begin', (input) => (requestAt(input).source = null));
    add('source snapshot has an extra key', 'begin', (input) => (sourceAt(input).extra = true));

    for (const key of ['schema', 'entries', 'digest']) {
      add(`source snapshot missing ${key}`, 'begin', (input) => delete sourceAt(input)[key]);
    }

    add('source snapshot schema', 'begin', (input) => (sourceAt(input).schema = 'ScopedSourceSnapshot/v0'));
    add('source snapshot entries type', 'begin', (input) => (sourceAt(input).entries = {}));
    add('source snapshot digest type', 'begin', (input) => (sourceAt(input).digest = null));
    add('source entry is not a record', 'begin', (input) => (sourceAt(input).entries = [null]));
    add('source entry has an extra key', 'begin', (input) => (entryAt(input).extra = true));

    for (const key of ['path', 'exists', 'bytes', 'sha256']) {
      add(`source entry missing ${key}`, 'begin', (input) => delete entryAt(input)[key]);
    }

    add('source entry path type', 'begin', (input) => (entryAt(input).path = null));
    add('source entry exists type', 'begin', (input) => (entryAt(input).exists = 1));
    add('source entry bytes type', 'begin', (input) => (entryAt(input).bytes = {}));
    add('source entry sha256 type', 'begin', (input) => (entryAt(input).sha256 = 1));
    add('binding context must be a record', 'begin', (input) => (requestAt(input).context = []));

    for (const field of ['bytes', 'sha256']) {
      add(`nullable source entry ${field} preserves later context refusal`, 'begin', (input) => {
        entryAt(input)[field] = null;
        requestAt(input).context = [];
      });
    }

    add('empty source entries preserve later context refusal', 'begin', (input) => {
      sourceAt(input).entries = [];
      requestAt(input).context = [];
    });
    add('complete mode requires observation', 'complete', (input) => delete input.observation);

    for (const value of [null, false, 0, '']) {
      add(
        `complete mode rejects falsey observation ${String(value)}`,
        'complete',
        (input) => (input.observation = value),
      );
    }

    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-recovery-review-shape-'));
    let complete = false;

    try {
      const { config } = createFixture(root);
      const requestPath = path.join(root, 'request.json');
      const integrationsDigest = canonicalJsonDigest(config.integrations);
      writeFileSync(requestPath, '');
      const fixtureBefore = snapshotAuthorityFixture(root);

      const makeInput = (mode: DecoderCase['mode']) => {
        const identity = {
          repository_id: config.repository.repository_id,
          project_ids: config.projects.map((project) => project.project_id),
          integrations_digest: integrationsDigest,
          work_id: 'unaccepted-fixture-work',
        };

        const version = (digest: string) => ({ revision: 1, digest });

        const input: Record<string, unknown> = {
          identity,
          attempt: 1,
          baselinePath: 'fixture-baseline.json',
          callerSession: 'fixture-session',
          controllerId: 'fixture-controller',
          userInstructionRef: 'fixture:pointer',
        };

        if (mode !== 'prepare') {
          input.request = {
            identity: { ...identity },
            attempt: 1,
            callerSession: 'fixture-session',
            controllerId: 'fixture-controller',
            userInstructionRef: 'fixture:pointer',
            historicalOwner: 'fixture-historical-owner',
            expectedWork: version('fixture-work-version'),
            expectedLedger: version('fixture-ledger-version'),
            expectedJournal: version('fixture-journal-version'),
            maintenanceGeneration: 1,
            source: {
              schema: 'ScopedSourceSnapshot/v1',
              entries: [{ path: 'fixture/source', exists: true, bytes: 0, sha256: 'fixture-source-entry' }],
              digest: 'fixture-source-snapshot',
            },
            context: {},
          };
        }

        if (mode === 'complete') input.observation = { fixture: 'unaccepted-observation' };

        return input;
      };

      for (const entry of cases) {
        const input = makeInput(entry.mode);
        entry.mutate(input);
        const requestBytes = Buffer.from(record(input));
        writeFileSync(requestPath, requestBytes);

        const before = fixtureBefore.map((item) =>
          item.path === 'request.json' ? { ...item, bytes: requestBytes.toString('base64') } : item,
        );

        await assert.rejects(
          run(['--recovery-review', 'true', '--mode', entry.mode, '--project-root', root, '--request', 'request.json']),
          (error: unknown) =>
            error instanceof Error && error.message === 'Recovery caller-history export shape invalid',
          entry.name,
        );
        expect(snapshotAuthorityFixture(root)).toEqual(before);
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      }

      complete = true;
    } finally {
      if (complete) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed recovery-review decoder root: ${root}\n`);
    }
  });

  test('historical owner release decoders reject malformed requests before authority or effects', async () => {
    type SelectorContract = {
      selector: string;
      schema: string;
      predicates: readonly string[];
    };

    type DecoderCase = {
      name: string;
      selector: SelectorContract;
      mode: 'inspect' | 'apply';
      argv?: (args: string[]) => string[];
      error?: string;
    } & ({ mutate: (request: Record<string, unknown>) => void; raw?: never } | { raw: string; mutate?: never });

    const selectors: readonly SelectorContract[] = [
      {
        selector: '--release-historical-owner',
        schema: 'HistoricalOwnerReleaseRequest/v1',
        predicates: ['completed_readonly', 'unknown_readonly', 'settled_writer_failed_validators'],
      },
      {
        selector: '--release-unissued-owner',
        schema: 'UnissuedOwnerReleaseRequest/v1',
        predicates: ['unissued_prepared'],
      },
      {
        selector: '--release-settled-research-owner',
        schema: 'SettledResearchOwnerReleaseRequest/v1',
        predicates: ['settled_research'],
      },
      {
        selector: '--release-readonly-bookkeeping-owner',
        schema: 'ReadonlyBookkeepingOwnerReleaseRequest/v1',
        predicates: ['readonly_bookkeeping'],
      },
    ];

    const cases: DecoderCase[] = [];

    const add = (
      name: string,
      selector: SelectorContract,
      mode: DecoderCase['mode'],
      mutate: NonNullable<DecoderCase['mutate']>,
    ) => cases.push({ name, selector, mode, mutate });

    const historical = selectors[0];

    if (!historical) throw new Error('historical owner release selector contract is missing');

    const identityAt = (request: Record<string, unknown>) =>
      requireRecord(request.identity, 'historical owner release identity');

    const inspectionAt = (request: Record<string, unknown>) =>
      requireRecord(request.inspection, 'historical owner release inspection');

    const versionAt = (request: Record<string, unknown>, key: string) =>
      requireRecord(inspectionAt(request)[key], `historical owner release ${key}`);

    cases.push({ name: 'malformed JSON', selector: historical, mode: 'inspect', raw: '{' });

    for (const raw of ['null', '[]', '0', ' '.repeat(65_536)])
      cases.push({
        name: `non-record or boundary JSON (${raw.length} bytes)`,
        selector: historical,
        mode: 'inspect',
        raw,
      });
    cases.push({
      name: 'oversized request',
      selector: historical,
      mode: 'inspect',
      raw: 'x'.repeat(65_537),
      error: 'Historical release request exceeds bound',
    });

    const withValue = (args: string[], flag: string, value: string) =>
      args.map((item, index) => (args[index - 1] === flag ? value : item));

    const argumentCases: readonly {
      name: string;
      argv: (args: string[]) => string[];
      error: string;
    }[] = [
      {
        name: 'missing helper arguments',
        argv: (args) => args.slice(0, 2),
        error: 'Historical release requires mode, exact root, owner, baseline and request',
      },
      {
        name: 'duplicate helper flag',
        argv: (args) => args.map((item) => (item === '--request' ? '--mode' : item)),
        error: 'Historical release arguments invalid',
      },
      {
        name: 'empty owner handle',
        argv: (args) => withValue(args, '--native-session-handle', ''),
        error: 'Historical release arguments invalid',
      },
      {
        name: 'unknown helper flag',
        argv: (args) => [...args, '--unexpected', 'fixture'],
        error: 'Historical release mode or argument set invalid',
      },
      {
        name: 'invalid helper mode',
        argv: (args) => withValue(args, '--mode', 'unsupported'),
        error: 'Historical release mode or argument set invalid',
      },
      {
        name: 'relative project root',
        argv: (args) => withValue(args, '--project-root', 'relative-root'),
        error: 'Historical release mode or argument set invalid',
      },
      {
        name: 'escaping baseline reference',
        argv: (args) => withValue(args, '--baseline-config', '../baseline.json'),
        error: 'Historical release references must be bounded repository-relative paths',
      },
      ...[
        '../request.json',
        './request.json',
        'nested//request.json',
        '/request.json',
        'C:/request.json',
        'nested\\request.json',
        'request\n.json',
        'x'.repeat(2049),
      ].map((value) => ({
        name: `invalid request reference (${value.length} chars)`,
        argv: (args: string[]) => withValue(args, '--request', value),
        error: 'Historical release references must be bounded repository-relative paths',
      })),
    ];

    for (const entry of argumentCases) cases.push({ ...entry, selector: historical, mode: 'inspect', raw: '{}' });

    for (const key of ['schema', 'identity', 'attempt', 'userRequestPointer', 'requestIntent', 'predicate']) {
      add(`header missing ${key}`, historical, 'inspect', (request) => delete request[key]);
    }

    add('header has an extra key', historical, 'inspect', (request) => (request.extra = 'fixture'));
    add(
      'schema value differs',
      historical,
      'inspect',
      (request) => (request.schema = 'HistoricalOwnerReleaseRequest/v0'),
    );
    add('identity is not a record', historical, 'inspect', (request) => (request.identity = null));
    add('identity has an extra key', historical, 'inspect', (request) => (identityAt(request).extra = 'fixture'));

    for (const key of ['repository_id', 'project_ids', 'integrations_digest', 'work_id']) {
      add(`identity missing ${key}`, historical, 'inspect', (request) => delete identityAt(request)[key]);
    }

    for (const [key, invalid] of [
      ['repository_id', null],
      ['project_ids', {}],
      ['integrations_digest', null],
      ['work_id', 1],
    ] as const) {
      add(`identity ${key} type`, historical, 'inspect', (request) => (identityAt(request)[key] = invalid));
    }

    add('identity project id item type', historical, 'inspect', (request) => (identityAt(request).project_ids = [1]));
    add('attempt type', historical, 'inspect', (request) => (request.attempt = '1'));
    add('request pointer type', historical, 'inspect', (request) => (request.userRequestPointer = null));
    add('request intent invalid', historical, 'inspect', (request) => (request.requestIntent = 'unsupported'));
    add('predicate invalid', historical, 'inspect', (request) => (request.predicate = 'unsupported'));
    add('inspect mode rejects inspection key', historical, 'inspect', (request) => (request.inspection = {}));
    add('apply mode requires inspection', historical, 'apply', (request) => delete request.inspection);
    add('apply inspection is not a record', historical, 'apply', (request) => (request.inspection = null));
    add('extra inspection metadata preserves later malformed owner refusal', historical, 'apply', (request) => {
      inspectionAt(request).extra = true;
      inspectionAt(request).nativeSessionHandle = null;
    });

    for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal']) {
      add(`inspection missing ${key}`, historical, 'apply', (request) => delete inspectionAt(request)[key]);
      add(`inspection ${key} is not a record`, historical, 'apply', (request) => (inspectionAt(request)[key] = null));
      add(
        `inspection ${key} missing revision`,
        historical,
        'apply',
        (request) => delete versionAt(request, key).revision,
      );
      add(
        `inspection ${key} revision type`,
        historical,
        'apply',
        (request) => (versionAt(request, key).revision = '1'),
      );
      add(`inspection ${key} missing digest`, historical, 'apply', (request) => delete versionAt(request, key).digest);
      add(`inspection ${key} digest type`, historical, 'apply', (request) => (versionAt(request, key).digest = null));
      add(
        `inspection ${key} has an extra key`,
        historical,
        'apply',
        (request) => (versionAt(request, key).extra = true),
      );
    }

    add(
      'inspection maintenance generation type',
      historical,
      'apply',
      (request) => (inspectionAt(request).expectedMaintenanceGeneration = '1'),
    );

    for (const key of [
      'baseline_binding',
      'receipt_binding',
      'current_config_binding',
      'engine_binding',
      'request_binding',
      'preimage_binding',
      'nativeSessionHandle',
    ]) {
      add(`inspection missing ${key}`, historical, 'apply', (request) => delete inspectionAt(request)[key]);
    }

    for (const key of [
      'baseline_binding',
      'receipt_binding',
      'current_config_binding',
      'engine_binding',
      'request_binding',
      'nativeSessionHandle',
    ]) {
      add(`inspection ${key} type`, historical, 'apply', (request) => (inspectionAt(request)[key] = null));
    }

    add(
      'inspection preimage binding type',
      historical,
      'apply',
      (request) => (inspectionAt(request).preimage_binding = false),
    );

    for (const value of [null, 'fixture-preimage-binding']) {
      add(
        `nullable preimage binding ${String(value)} still rejects later malformed binding`,
        historical,
        'apply',
        (request) => {
          inspectionAt(request).preimage_binding = value;
          inspectionAt(request).nativeSessionHandle = null;
        },
      );
    }

    for (const requestIntent of ['next_work', 'linked_correction']) {
      add(`request intent ${requestIntent} still rejects later malformed key set`, historical, 'inspect', (request) => {
        request.requestIntent = requestIntent;
        request.preimage_ref = 'preimage.json';
      });
    }

    for (const predicate of historical.predicates) {
      add(`allowed predicate ${predicate} still rejects malformed preimage rule`, historical, 'inspect', (request) => {
        request.predicate = predicate;
        request.preimage_ref = predicate === 'settled_writer_failed_validators' ? null : 'preimage.json';
      });
    }

    add('writer predicate requires preimage reference', historical, 'inspect', (request) => {
      request.predicate = 'settled_writer_failed_validators';
      delete request.preimage_ref;
    });
    add('writer preimage reference type', historical, 'inspect', (request) => {
      request.predicate = 'settled_writer_failed_validators';
      request.preimage_ref = null;
    });
    add(
      'nonwriter predicate rejects preimage reference',
      historical,
      'inspect',
      (request) => (request.preimage_ref = 'preimage.json'),
    );

    const aliases = selectors.slice(1);

    for (const selector of aliases) {
      for (const mode of ['inspect', 'apply'] as const) {
        for (const predicate of selector.predicates) {
          add(`${selector.selector} allowed ${predicate} reaches malformed key set`, selector, mode, (request) => {
            request.predicate = predicate;
            request.preimage_ref = 'preimage.json';
          });
        }

        add(`${selector.selector} rejects another schema`, selector, mode, (request) => {
          request.schema = 'HistoricalOwnerReleaseRequest/v1';
        });
        add(`${selector.selector} rejects another predicate`, selector, mode, (request) => {
          request.predicate = 'completed_readonly';
        });
        add(`${selector.selector} preserves ${mode} inspection key set`, selector, mode, (request) => {
          if (mode === 'inspect') request.inspection = {};
          else request.inspection = null;
        });

        if (selector.predicates[0] !== 'settled_writer_failed_validators') {
          add(`${selector.selector} rejects writer-only preimage reference`, selector, mode, (request) => {
            request.preimage_ref = 'preimage.json';
          });
        }
      }
    }

    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-historical-owner-shape-'));
    let complete = false;

    try {
      const { config } = createFixture(root);
      const requestPath = path.join(root, 'request.json');
      writeFileSync(requestPath, '');
      const fixtureBefore = snapshotAuthorityFixture(root);

      const identity = {
        repository_id: config.repository.repository_id,
        project_ids: config.projects.map((project) => project.project_id),
        integrations_digest: canonicalJsonDigest(config.integrations),
        work_id: 'unaccepted-historical-owner-fixture',
      };

      const makeRequest = (selector: SelectorContract, mode: DecoderCase['mode']) => {
        const predicate = selector.predicates[0];

        if (!predicate) throw new Error('historical owner release predicate is missing');

        const request: Record<string, unknown> = {
          schema: selector.schema,
          identity: { ...identity },
          attempt: 1,
          userRequestPointer: 'fixture:user-request',
          requestIntent: 'next_work',
          predicate,
        };

        if (predicate === 'settled_writer_failed_validators') request.preimage_ref = 'preimage.json';

        if (mode === 'apply') {
          request.inspection = {
            expectedWork: { revision: 1, digest: 'fixture-work-version' },
            expectedLedger: { revision: 1, digest: 'fixture-ledger-version' },
            expectedJournal: { revision: 1, digest: 'fixture-journal-version' },
            expectedMaintenanceGeneration: 1,
            baseline_binding: 'fixture-baseline-binding',
            receipt_binding: 'fixture-receipt-binding',
            current_config_binding: 'fixture-config-binding',
            engine_binding: 'fixture-engine-binding',
            request_binding: 'fixture-request-binding',
            preimage_binding: null,
            nativeSessionHandle: 'fixture-native-session',
          };
        }

        return request;
      };

      for (const entry of cases) {
        const request = makeRequest(entry.selector, entry.mode);
        entry.mutate?.(request);
        const requestBytes = Buffer.from(entry.raw ?? record(request));
        writeFileSync(requestPath, requestBytes);

        const expectedAfterimage = fixtureBefore.map((item) =>
          item.path === 'request.json' ? { ...item, bytes: requestBytes.toString('base64') } : item,
        );

        const argv = [
          entry.selector.selector,
          'true',
          '--mode',
          entry.mode,
          '--project-root',
          root,
          '--native-session-handle',
          'fixture-native-session',
          '--baseline-config',
          'agent-runtime.config.v1.yaml',
          '--request',
          'request.json',
        ];

        await assert.rejects(
          run(entry.argv?.(argv) ?? argv),
          (error: unknown) =>
            error instanceof Error &&
            error.message === (entry.error ?? 'Historical release request shape or predicate invalid'),
          entry.name,
        );
        expect(snapshotAuthorityFixture(root)).toEqual(expectedAfterimage);
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      }

      complete = true;
    } finally {
      if (complete) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed historical owner decoder root: ${root}\n`);
    }
  });

  const retiredSourceDecoderRequest = (config: AgentRuntimeConfig, root: string, ownerHandle: string) => ({
    schema: 'RetiredSourceCapture/v1',
    workspace_id: deriveWorkspaceId(config.repository.repository_id, root),
    operatorHandle: ownerHandle,
    nativeTurnEvidenceRef: 'unread-fixture-native-turn',
    identity: {
      repository_id: config.repository.repository_id,
      project_ids: config.projects.map((project) => project.project_id),
      integrations_digest: canonicalJsonDigest(config.integrations),
      work_id: 'unaccepted-fixture-work',
    },
    attempt: 1,
    actionId: 'unaccepted-fixture-action',
    issueId: 'unaccepted-fixture-issue',
    expectedWork: { revision: 1, digest: 'fixture-work-digest' },
    expectedLedger: { revision: 1, digest: 'fixture-ledger-digest' },
    expectedJournal: { revision: 1, digest: 'fixture-journal-digest' },
    expectedMaintenanceGeneration: 0,
    retirementOperationId: 'unaccepted-fixture-operation',
    retirementClaimId: 'unaccepted-fixture-claim',
    observation: { host_attempt_id: 'unaccepted-fixture-host-attempt' },
    terminalEvidence: {
      schema: 'RetiredSourceTerminalEvidence/v1',
      source_thread_id: 'fixture-thread',
      source_turn_id: 'fixture-turn',
      source_thread_status: 'interrupted',
      source_turn_status: 'interrupted',
      operator_thread_id: 'fixture-operator-thread',
      original_actor_id: 'fixture-actor',
      final_message_id: null,
      action_id: 'unaccepted-fixture-action',
      issue_id: 'unaccepted-fixture-issue',
      host_attempt_id: 'unaccepted-fixture-host-attempt',
      active_source_writer_ids: [],
      observed_commands: [],
      original_tool_records: [],
      later_grants: [],
    },
    candidateSnapshot: { schema: 'UnverifiedSourceSnapshot/v1', entries: [] },
  });

  test('run retired-source decoder rejects deeper malformed request fields before native reads or workspace writes', async () => {
    const expectedMessage = 'Retired-source request workspace or owner binding differs';

    type DecoderPrefix = ReturnType<typeof retiredSourceDecoderRequest>;

    const cases = [
      {
        name: 'maintenance generation type',
        change: (request: DecoderPrefix) => ({ ...request, expectedMaintenanceGeneration: '0' }),
      },
      {
        name: 'safe positive attempt',
        change: (request: DecoderPrefix) => ({ ...request, attempt: 1.5 }),
      },
      {
        name: 'observation host attempt type',
        change: (request: DecoderPrefix) => ({ ...request, observation: { host_attempt_id: 1 } }),
      },
      {
        name: 'terminal evidence schema',
        change: (request: DecoderPrefix) => ({
          ...request,
          terminalEvidence: { ...request.terminalEvidence, schema: 'RetiredSourceTerminalEvidence/v0' },
        }),
      },
      {
        name: 'terminal final message nullability',
        change: (request: DecoderPrefix) => ({
          ...request,
          terminalEvidence: { ...request.terminalEvidence, final_message_id: 'message' },
        }),
      },
      {
        name: 'observed command truncation flag',
        change: (request: DecoderPrefix) => ({
          ...request,
          terminalEvidence: {
            ...request.terminalEvidence,
            observed_commands: [
              {
                ref: 'command-ref',
                status: 'completed',
                exit_code: 0,
                command_sha256: 'command-digest',
                output_sha256: null,
                output_present: false,
              },
            ],
          },
        }),
      },
      {
        name: 'candidate entry nonnegative size',
        change: (request: DecoderPrefix) => ({
          ...request,
          candidateSnapshot: {
            ...request.candidateSnapshot,
            entries: [{ path: 'candidate.ts', sha256: 'candidate-digest', size: -1 }],
          },
        }),
      },
      {
        name: 'original tool record must be completed',
        change: (request: DecoderPrefix) => ({
          ...request,
          terminalEvidence: {
            ...request.terminalEvidence,
            original_tool_records: [
              {
                call_ref: 'untrusted-record',
                actor_id: 'untrusted-actor',
                action_id: request.actionId,
                issue_id: request.issueId,
                host_attempt_id: request.observation.host_attempt_id,
                status: 'failed',
                changed_paths: [],
              },
            ],
          },
        }),
      },
      {
        name: 'original tool record changed paths must be strings',
        change: (request: DecoderPrefix) => ({
          ...request,
          terminalEvidence: {
            ...request.terminalEvidence,
            original_tool_records: [
              {
                call_ref: 'untrusted-record',
                actor_id: 'untrusted-actor',
                action_id: request.actionId,
                issue_id: request.issueId,
                host_attempt_id: request.observation.host_attempt_id,
                status: 'completed',
                changed_paths: [null],
              },
            ],
          },
        }),
      },
      {
        name: 'later grant requires a string evidence reference',
        change: (request: DecoderPrefix) => ({
          ...request,
          terminalEvidence: {
            ...request.terminalEvidence,
            later_grants: [
              {
                work_id: 'untrusted-work',
                ticket_id: 'untrusted-ticket',
                claim_id: 'untrusted-claim',
                actor_id: 'untrusted-actor',
                action_id: request.actionId,
                issue_id: request.issueId,
                host_attempt_id: request.observation.host_attempt_id,
                changed_paths: [],
                evidence_ref: 7,
              },
            ],
          },
        }),
      },
    ];

    for (const entry of cases) {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-retired-decoder-'));
      let complete = false;

      try {
        const { config, initializationPath } = createFixture(root),
          configPath = path.join(root, 'agent-runtime.config.v1.yaml'),
          requestPath = path.join(root, 'request.json'),
          ownerHandle = `fixture-owner-${randomUUID()}`,
          base = retiredSourceDecoderRequest(config, root, ownerHandle),
          requestBytes = Buffer.from(`${JSON.stringify(entry.change(base))}\n`),
          configBefore = readFileSync(configPath),
          initializationBefore = readFileSync(initializationPath);

        const args = [
          '--capture-retired-source',
          'true',
          '--project-root',
          root,
          '--native-session-handle',
          ownerHandle,
          '--request',
          'request.json',
        ];

        writeFileSync(requestPath, JSON.stringify(base));
        await assert.rejects(run(args), { name: 'ZodError' });
        writeFileSync(requestPath, requestBytes);
        await assert.rejects(
          run(args),
          (error: unknown) => error instanceof Error && error.message === expectedMessage,
        );
        expect(readFileSync(configPath)).toEqual(configBefore);
        expect(readFileSync(initializationPath)).toEqual(initializationBefore);
        expect(readFileSync(requestPath)).toEqual(requestBytes);
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
        complete = true;
      } finally {
        if (complete) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed retired-source decoder root (${entry.name}): ${root}\n`);
      }
    }
  });

  const stoppedSourceDecoderRequest = (
    initialization: Pick<
      RuntimeInitializationReceipt,
      'workspace_id' | 'repository_id' | 'project_ids' | 'integrations_digest'
    >,
  ) => ({
    workspace_id: initialization.workspace_id,
    identity: {
      repository_id: initialization.repository_id,
      project_ids: [...initialization.project_ids],
      integrations_digest: initialization.integrations_digest,
      work_id: 'decoder-prefix-only',
    },
    attempt: 1,
    expectedWork: { revision: 1, digest: 'a'.repeat(64) },
    expectedLedger: { revision: 1, digest: 'b'.repeat(64) },
    expectedJournal: { revision: 1, digest: 'c'.repeat(64) },
    nativeSessionHandle: 'decoder-prefix-only',
    observation: {
      schema: 'VidaSessionObservation/v1',
      status: 'reported_complete',
      summary: 'decoder prefix only',
      output_digest: 'd'.repeat(64),
      action_id: 'decoder-prefix-only',
      host_attempt_id: 'decoder-prefix-only',
      issue_id: 'decoder-prefix-only',
      agent_id: 'decoder-prefix-only',
      tool_call_ref: 'decoder-prefix-only',
      changed_paths: [],
      evidence_refs: [],
    },
    terminalEvidence: {
      schema: 'StoppedSourceTerminalEvidence/v1',
      native_actor: 'decoder-prefix-only',
      observation_ref: 'missing-terminal-record.json',
      owner_decision_ref: 'missing-owner-record.json',
      terminal: 'partial_stopped',
    },
    candidateSnapshot: { schema: 'UnverifiedSourceSnapshot/v1', entries: [] },
  });

  type StoppedDecoderPrefix = ReturnType<typeof stoppedSourceDecoderRequest>;

  const stoppedSourceDecoderMalformedCases = [
    [
      'request byte bounds',
      [
        {
          label: 'exact request limit still validates the decoded binding',
          byteLength: 1048576,
          change: (r: StoppedDecoderPrefix) => ({ ...r, identity: { ...r.identity, repository_id: 7 } }),
        },
        {
          label: 'request beyond one MiB',
          byteLength: 1048577,
          change: (r: StoppedDecoderPrefix) => ({ ...r, identity: { ...r.identity, repository_id: 7 } }),
          message: 'Capture request exceeds bound',
        },
      ],
    ],
    [
      'context',
      [
        {
          label: 'repository binding',
          change: (r: StoppedDecoderPrefix) => ({ ...r, identity: { ...r.identity, repository_id: 7 } }),
        },
        {
          label: 'revision',
          change: (r: StoppedDecoderPrefix) => ({ ...r, expectedWork: { ...r.expectedWork, revision: '1' } }),
        },
        { label: 'attempt', change: (r: StoppedDecoderPrefix) => ({ ...r, attempt: '1' }) },
        { label: 'owner handle', change: (r: StoppedDecoderPrefix) => ({ ...r, nativeSessionHandle: 7 }) },
      ],
    ],
    [
      'observation',
      [
        {
          label: 'action binding',
          change: (r: StoppedDecoderPrefix) => ({ ...r, observation: { ...r.observation, action_id: 7 } }),
        },
        {
          label: 'status',
          change: (r: StoppedDecoderPrefix) => ({ ...r, observation: { ...r.observation, status: 'unknown' } }),
        },
        {
          label: 'changed paths',
          change: (r: StoppedDecoderPrefix) => ({ ...r, observation: { ...r.observation, changed_paths: [7] } }),
        },
      ],
    ],
    [
      'evidence',
      [
        {
          label: 'terminal state',
          change: (r: StoppedDecoderPrefix) => ({
            ...r,
            terminalEvidence: { ...r.terminalEvidence, terminal: 'completed' },
          }),
        },
        {
          label: 'entry collection',
          change: (r: StoppedDecoderPrefix) => ({ ...r, candidateSnapshot: { ...r.candidateSnapshot, entries: {} } }),
        },
        {
          label: 'entry size',
          change: (r: StoppedDecoderPrefix) => ({
            ...r,
            candidateSnapshot: {
              ...r.candidateSnapshot,
              entries: [{ path: 'candidate.ts', sha256: 'e'.repeat(64), size: null }],
            },
          }),
        },
      ],
    ],
  ] as const;

  test.each(stoppedSourceDecoderMalformedCases)(
    'run stopped-source request %s rejects malformed nested predicates before workspace access',
    async (_group, cases) => {
      for (const [index, entry] of cases.entries()) {
        const root = mkdtempSync(path.join(tmpdir(), 'vida-run-stopped-decoder-'));
        let complete = false;

        try {
          const { config, initialization, initializationPath } = createFixture(root);
          const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
          const requestPath = path.join(root, 'request.json');
          const configBefore = readFileSync(configPath);
          const initializationBefore = readFileSync(initializationPath);
          const request = stoppedSourceDecoderRequest(initialization);

          const args = [
            '--capture-stopped-source',
            'true',
            '--mode',
            'inspect',
            '--project-root',
            root,
            '--request',
            'request.json',
          ];

          if (index === 0) {
            writeFileSync(requestPath, JSON.stringify(request));
            await assert.rejects(
              run(args),
              (error: unknown) =>
                error instanceof Error &&
                'code' in error &&
                error.code === 'ENOENT' &&
                'path' in error &&
                error.path === path.join(root, 'missing-terminal-record.json'),
            );
          }

          const payload = Buffer.from(JSON.stringify(entry.change(request)));
          const requestBytes = 'byteLength' in entry ? Buffer.alloc(entry.byteLength, 0x20) : payload;

          if ('byteLength' in entry) {
            expect(payload.length).toBeLessThanOrEqual(entry.byteLength);
            payload.copy(requestBytes);
          }

          writeFileSync(requestPath, requestBytes);
          const message = 'message' in entry ? entry.message : 'Capture workspace/root binding differs';
          await assert.rejects(run(args), (error: unknown) => error instanceof Error && error.message === message);
          expect(readFileSync(configPath)).toEqual(configBefore);
          expect(readFileSync(initializationPath)).toEqual(initializationBefore);
          expect(readFileSync(requestPath)).toEqual(requestBytes);
          expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
          expect(existsSync(path.join(root, 'fixture.sqlite'))).toBe(false);
          expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
          complete = true;
        } finally {
          if (complete) rmSync(root, { recursive: true, force: true });
          else process.stderr.write(`Retained failed stopped-source decoder root (${entry.label}): ${root}\n`);
        }
      }
    },
  );

  test('run stopped-source capture rejects an unrecognized terminal record before workspace access', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-run-stopped-terminal-'));
    let complete = false;

    try {
      const { config, initialization, initializationPath } = createFixture(root),
        configPath = path.join(root, 'agent-runtime.config.v1.yaml'),
        requestPath = path.join(root, 'request.json'),
        terminalPath = path.join(root, 'terminal-record.json'),
        baseRequest = stoppedSourceDecoderRequest(initialization),
        request = {
          ...baseRequest,
          terminalEvidence: {
            ...baseRequest.terminalEvidence,
            observation_ref: 'terminal-record.json',
          },
        },
        requestBytes = Buffer.from(JSON.stringify(request)),
        terminalBytes = Buffer.from('{}\n'),
        configBefore = readFileSync(configPath),
        initializationBefore = readFileSync(initializationPath);

      writeFileSync(requestPath, requestBytes);

      for (const [byteLength, message] of [
        [terminalBytes.length, 'actual terminal fixture evidence differs'],
        [65536, 'actual terminal fixture evidence differs'],
        [65537, 'Terminal evidence exceeds bound'],
      ] as const) {
        const candidateBytes = Buffer.alloc(byteLength, 0x20);
        terminalBytes.copy(candidateBytes);
        writeFileSync(terminalPath, candidateBytes);
        await assert.rejects(
          run([
            '--capture-stopped-source',
            'true',
            '--mode',
            'inspect',
            '--project-root',
            root,
            '--request',
            'request.json',
          ]),
          (error: unknown) => error instanceof Error && error.message === message,
        );

        expect(readFileSync(configPath)).toEqual(configBefore);
        expect(readFileSync(initializationPath)).toEqual(initializationBefore);
        expect(readFileSync(requestPath)).toEqual(requestBytes);
        expect(readFileSync(terminalPath)).toEqual(candidateBytes);
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, 'fixture.sqlite'))).toBe(false);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
      }

      complete = true;
    } finally {
      if (complete) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed stopped-source terminal root: ${root}\n`);
    }
  });

  describe(() => {
    let expectedCandidateBinding: string;
    beforeAll(async () => {
      const { developmentControllerBinding } = await import('../bin/development-controller.ts');
      expectedCandidateBinding = developmentControllerBinding(packageRoot);
    });

    test('run stopped-source apply rejects an escaping authorization path before validating review receipts', async () => {
      await withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
        const fixture = createFixture(false, true);

        const workId = `stopped-source-${randomUUID()}`,
          ownerHandle = `fixture-owner-${randomUUID()}`,
          nativeActor = `fixture-source-${randomUUID()}`,
          actionId = `fixture-action-${randomUUID()}`,
          issueId = `fixture-issue-${randomUUID()}`,
          hostAttemptId = `fixture-attempt-${randomUUID()}`,
          admitted = fixture.admit(fixture.prepare(workId, `user:${workId}`, ownerHandle)),
          admittedWork = admitted.host.work,
          workVersion = admitted.host.workVersion,
          ledgerVersion = admitted.host.ledgerVersion;

        if (!admittedWork || !workVersion || !ledgerVersion)
          throw Error('Stopped-source authorization fixture did not admit complete Host state');

        const initialization = {
            workspace_id: deriveWorkspaceId(fixture.config.repository.repository_id, fixture.root),
            repository_id: admittedWork.binding.repository_id,
            project_ids: [...admittedWork.binding.project_ids],
            integrations_digest: admittedWork.binding.integrations_digest,
          },
          baseRequest = stoppedSourceDecoderRequest(initialization),
          request = {
            ...baseRequest,
            workspace_id: fixture.store.workspaceId,
            identity: { ...baseRequest.identity, work_id: workId },
            expectedWork: workVersion,
            expectedLedger: ledgerVersion,
            nativeSessionHandle: ownerHandle,
            observation: {
              ...baseRequest.observation,
              action_id: actionId,
              issue_id: issueId,
              host_attempt_id: hostAttemptId,
              agent_id: nativeActor,
            },
            terminalEvidence: {
              ...baseRequest.terminalEvidence,
              native_actor: nativeActor,
              observation_ref: 'terminal-record.json',
              owner_decision_ref: 'authorization.json',
            },
          },
          operation = (({ workspace_id: _workspaceId, ...value }) => value)(request),
          requestDigest = canonicalJsonDigest(operation),
          configPath = path.join(fixture.root, 'agent-runtime.config.v1.yaml'),
          requestPath = path.join(fixture.root, 'request.json'),
          terminalPath = path.join(fixture.root, 'terminal-record.json'),
          authorizationPath = path.join(fixture.root, 'authorization.json'),
          planPath = path.join(fixture.root, `capture-plan-${workId}.json`),
          reviewPaths = [1, 2, 3].map((index) => path.join(fixture.root, `review-${index}.json`)),
          protectedPaths = [
            configPath,
            path.join(fixture.root, 'AGENTS.md'),
            path.join(fixture.root, 'AGENT.sidecar.md'),
            path.join(fixture.root, 'docs/agent-instructions/documentation-policy.v1.json'),
            requestPath,
            terminalPath,
            authorizationPath,
            planPath,
            ...reviewPaths,
          ],
          databaseRelativePath = path.relative(fixture.root, sessionHandoffDatabasePath(fixture.root, fixture.config)),
          workspaceBefore = inspectHostWorkspaceDatabase(fixture.root, databaseRelativePath, fixture.store.workspaceId);

        const terminal = {
          schema: 'RootObservedStoppedSource/v1',
          status: 'partial_stopped',
          actor: nativeActor,
          action_id: actionId,
          issue_id: issueId,
          host_attempt_id: hostAttemptId,
          observation_ref: 'terminal-record.json',
          native_status: 'completed',
          source_turn_id: `source-turn-${workId}`,
          final_message_id: `final-message-${workId}`,
          current_tmp_only_turn_id: `temporary-turn-${workId}`,
          owner_thread_id: ownerHandle,
        };

        writeFileSync(requestPath, record(request));
        writeFileSync(terminalPath, record(terminal));
        writeFileSync(planPath, record({ schema: 'StoppedSourceCapturePlan/v1', request_digest: 'wrong-digest' }));
        writeFileSync(authorizationPath, record({}));

        for (const reviewPath of reviewPaths) writeFileSync(reviewPath, record({}));

        const args = [
          '--capture-stopped-source',
          'true',
          '--mode',
          'apply',
          '--project-root',
          fixture.root,
          '--request',
          'request.json',
        ];

        const assertRefusalPreservedFixture = (before: ReadonlyMap<string, Buffer>) => {
          for (const [file, bytes] of before) expect(readFileSync(file).equals(bytes)).toBe(true);
          expect(inspectHostWorkspaceDatabase(fixture.root, databaseRelativePath, fixture.store.workspaceId)).toEqual(
            workspaceBefore,
          );
        };

        const captureInput = () => new Map(protectedPaths.map((file) => [file, readFileSync(file)] as const));

        const authorizationPrefix = {
          action: 'source.capture-failed-and-release',
          owner_thread_id: ownerHandle,
          request_digest: requestDigest,
          candidate_binding: 'candidate-binding',
          source_turn_id: terminal.source_turn_id,
          status: 'approved_exact_manifest',
        };

        writeFileSync(
          requestPath,
          record({
            ...request,
            terminalEvidence: { ...request.terminalEvidence, owner_decision_ref: '../outside-authorization.json' },
          }),
        );
        const escapingAuthorizationBefore = captureInput();
        await assert.rejects(
          run(args),
          (error: unknown) => error instanceof Error && error.message === 'Capture authorization path differs',
          'an authorization reference outside the project root is refused',
        );
        assertRefusalPreservedFixture(escapingAuthorizationBefore);
        writeFileSync(requestPath, record(request));

        for (const [byteLength, message] of [
          [65536, 'Capture exact manifest/owner authorization differs'],
          [65537, 'Capture authorization exceeds bound'],
        ] as const) {
          const bytes = Buffer.alloc(byteLength, 0x20);
          Buffer.from(record({})).copy(bytes);
          writeFileSync(authorizationPath, bytes);
          const before = captureInput();
          await assert.rejects(run(args), (error: unknown) => error instanceof Error && error.message === message);
          assertRefusalPreservedFixture(before);
        }

        const malformedAuthorizations = [
          { label: 'top-level schema', value: { ...authorizationPrefix, schema: 7, reviews: [] } },
          {
            label: 'candidate review fields',
            value: {
              ...authorizationPrefix,
              schema: 'StoppedSourceCaptureAuthorization/v1',
              reviews: [{}],
            },
          },
        ];

        for (const entry of malformedAuthorizations) {
          writeFileSync(authorizationPath, record(entry.value));
          const before = captureInput();
          await assert.rejects(
            run(args),
            (error: unknown) =>
              error instanceof Error && error.message === 'Capture exact manifest/owner authorization differs',
            entry.label,
          );
          assertRefusalPreservedFixture(before);
        }

        const candidateBinding = expectedCandidateBinding,
          reviews = [1, 2, 3].map((index) => {
            const review = {
              actor_id: `fixture-reviewer-${index}`,
              history_ref: `history-${index}`,
              tool_call_ref: `tool-call-${index}`,
              verdict: 'pass',
              candidate_binding: candidateBinding,
              receipt_ref: `review-${index}.json`,
            };

            writeFileSync(
              reviewPaths[index - 1]!,
              record({
                schema: 'StoppedSourceCandidateReview/v1',
                verdict: review.verdict,
                candidate_binding: review.candidate_binding,
                actor_id: review.actor_id,
                history_ref: review.history_ref,
                tool_call_ref: review.tool_call_ref,
                request_digest: requestDigest,
              }),
            );

            return review;
          });

        const authorization = {
          schema: 'StoppedSourceCaptureAuthorization/v1',
          action: 'source.capture-failed-and-release',
          owner_thread_id: ownerHandle,
          request_digest: requestDigest,
          candidate_binding: candidateBinding,
          source_turn_id: terminal.source_turn_id,
          status: 'approved_exact_manifest',
          reviews,
        };

        writeFileSync(authorizationPath, record(authorization));

        const reviewPath = reviewPaths[0];
        assert.ok(reviewPath);
        const originalReviewBytes = readFileSync(reviewPath);

        for (const [byteLength, message] of [
          [65536, 'Capture frozen review receipt differs'],
          [65537, 'Capture review receipt exceeds bound'],
        ] as const) {
          const bytes = Buffer.alloc(byteLength, 0x20);
          Buffer.from(record({})).copy(bytes);
          writeFileSync(reviewPath, bytes);
          const before = captureInput();
          await assert.rejects(run(args), (error: unknown) => error instanceof Error && error.message === message);
          assertRefusalPreservedFixture(before);
        }

        writeFileSync(reviewPath, originalReviewBytes);

        const before = captureInput();
        await assert.rejects(
          run(args),
          (error: unknown) => error instanceof Error && error.message === 'frozen capture plan differs',
          'shape-valid plan with a different request digest is rejected',
        );
        assertRefusalPreservedFixture(before);
      });
    });
  });

  type RetiredSourceNativeCase = {
    name: string;
    artifact: unknown;
    message: string;
    patch?: string;
    requestByteLength?: number;
    reference?: string;
    fileKind?: 'symlink' | 'hardlink' | 'directory' | 'oversized';
  };

  type RetiredSourceNativeGroup = {
    name: string;
    cases: readonly RetiredSourceNativeCase[];
  };

  const retiredDecoderTurn = (items: unknown[], turnId = 'fixture-turn') => ({
    id: turnId,
    status: 'interrupted',
    items,
  });

  const retiredDecoderArtifact = (
    turns: unknown[],
    threadId = 'fixture-thread',
    schema = 'RetiredSourceTurnRead/v1',
  ) => ({
    schema,
    data: { thread: { id: threadId, status: { type: 'interrupted' } }, turns },
  });

  const retiredDecoderCommand = (outputText = 'fixture readonly output') => ({
    id: 'fixture-command',
    type: 'commandExecution',
    command: 'fixture readonly output',
    status: 'completed',
    exitCode: 0,
    output: { text: outputText, truncated: false },
  });

  const untrustedIssuedAction = {
    request: { action_id: 'foreign-action', stage_id: 'foreign-stage', scope_digest: 'd'.repeat(64) },
    action: { action_id: 'foreign-action', stage_id: 'foreign-stage', scope_digest: 'd'.repeat(64) },
    issue_id: 'foreign-issue',
    host_attempt_id: 'foreign-attempt',
    development_packet: {
      schema: 'DevelopmentTaskPacket/v1',
      work_item_id: 'foreign-work',
      attempt: 1,
      packet_id: 'foreign-packet',
      digest: 'e'.repeat(64),
    },
  };

  const unmatchedRequest = { ...untrustedIssuedAction.request, action_id: 'a'.repeat(64) };
  const unmatchedAction = { ...untrustedIssuedAction.action, action_id: 'a'.repeat(64) };

  const noIssuedActionOutput = JSON.stringify([
    null,
    { status: 'wave_issued', issue_id: 'foreign-issue', host_attempt_id: 'foreign-attempt' },
    {
      status: 'wave_issued',
      issue_id: '00000000-0000-4000-8000-000000000001',
      host_attempt_id: 'foreign-attempt',
    },
    {
      schema: 'VidaAgentRunResult/v1',
      issued_actions: [
        null,
        {},
        { ...untrustedIssuedAction, development_packet: null },
        untrustedIssuedAction,
        { ...untrustedIssuedAction, request: unmatchedRequest },
        { ...untrustedIssuedAction, request: unmatchedRequest, action: unmatchedAction },
        {
          ...untrustedIssuedAction,
          request: unmatchedRequest,
          action: unmatchedAction,
          issue_id: '00000000-0000-4000-8000-000000000001',
        },
      ],
      stdout: '{invalid-json',
    },
    0,
  ]);

  const retiredDecoderBaselineArtifact = retiredDecoderArtifact([
    retiredDecoderTurn([retiredDecoderCommand(noIssuedActionOutput)]),
  ]);

  const retiredDecoderBaselineBytes = Buffer.from(JSON.stringify(retiredDecoderBaselineArtifact));
  // These matching strings are untrusted decoder inputs, never an admitted issue or native witness.

  const untrustedBoundAction = {
    ...untrustedIssuedAction,
    request: unmatchedRequest,
    action: unmatchedAction,
    issue_id: '00000000-0000-4000-8000-000000000001',
    host_attempt_id: 'b'.repeat(64),
    development_packet: { ...untrustedIssuedAction.development_packet, work_item_id: 'unaccepted-fixture-work' },
  };

  const untrustedBoundWave = {
    status: 'wave_issued',
    issue_id: untrustedBoundAction.issue_id,
    host_attempt_id: untrustedBoundAction.host_attempt_id,
    packet_id: untrustedBoundAction.development_packet.packet_id,
  };

  const retiredDecoderIssuedArtifact = (actions: unknown[], waves: unknown[], extraItems: unknown[] = []) =>
    retiredDecoderArtifact([
      retiredDecoderTurn([
        retiredDecoderCommand(JSON.stringify([{ schema: 'VidaAgentRunResult/v1', issued_actions: actions }, ...waves])),
        ...extraItems,
      ]),
    ]);

  const untrustedEditCommand =
    'def edit(file,transform):\n p=root/file\n p.write_bytes(transform(p.read_bytes()))\nedit("docs/untrusted.ts", transform)';

  test('untrusted retired-source decoder reaches missing workspace refusal without accepting a capture', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-retired-decoder-scope-'));
    let complete = false;

    try {
      const { config, initializationPath } = createFixture(root);
      const sourcePath = 'docs/untrusted.ts';
      const candidatePath = path.join(root, sourcePath);
      const candidateBytes = Buffer.from('export const untrustedFixture = true;\n');
      writeFileSync(candidatePath, candidateBytes);
      const ownerHandle = `fixture-owner-${randomUUID()}`;
      const base = retiredSourceDecoderRequest(config, root, ownerHandle);
      const summary = 'Untrusted parser input, never an admitted native outcome';

      const request = {
        ...base,
        nativeTurnEvidenceRef: '.tmp/untrusted-turn.json',
        actionId: untrustedBoundAction.request.action_id,
        issueId: untrustedBoundAction.issue_id,
        expectedWork: { revision: 1, digest: 'c'.repeat(64) },
        expectedLedger: { revision: 1, digest: 'd'.repeat(64) },
        expectedJournal: { revision: 1, digest: 'e'.repeat(64) },
        observation: {
          schema: 'VidaSessionObservation/v1',
          action_id: untrustedBoundAction.request.action_id,
          issue_id: untrustedBoundAction.issue_id,
          host_attempt_id: untrustedBoundAction.host_attempt_id,
          agent_id: base.terminalEvidence.original_actor_id,
          tool_call_ref: 'fixture:untrusted-decoder',
          status: 'reported_failed',
          summary,
          output_digest: canonicalJsonDigest(summary),
          changed_paths: [sourcePath],
          evidence_refs: ['local://fixture/untrusted-decoder'],
        },
        terminalEvidence: {
          ...base.terminalEvidence,
          operator_thread_id: ownerHandle,
          action_id: untrustedBoundAction.request.action_id,
          issue_id: untrustedBoundAction.issue_id,
          host_attempt_id: untrustedBoundAction.host_attempt_id,
        },
        candidateSnapshot: {
          ...base.candidateSnapshot,
          entries: [
            {
              path: sourcePath,
              exists: true,
              size: candidateBytes.length,
              sha256: createHash('sha256').update(candidateBytes).digest('hex'),
            },
          ],
        },
      };

      const artifact = retiredDecoderIssuedArtifact(
        [untrustedBoundAction],
        [untrustedBoundWave],
        [
          {
            id: 'untrusted-source-path',
            type: 'fileChange',
            status: 'completed',
            changes: [{ path: candidatePath, diff: { text: 'untrusted fixture diff', truncated: false } }],
          },
        ],
      );

      const artifactPath = path.join(root, '.tmp/untrusted-turn.json');
      const requestPath = path.join(root, 'request.json');
      const requestBytes = Buffer.from(JSON.stringify(request));
      const artifactBytes = Buffer.from(JSON.stringify(artifact));
      const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
      const configBytes = readFileSync(configPath);
      const initializationBytes = readFileSync(initializationPath);
      mkdirSync(path.dirname(artifactPath), { recursive: true });
      writeFileSync(artifactPath, artifactBytes);
      writeFileSync(requestPath, requestBytes);
      expect(existsSync(path.join(root, config.control.work_root))).toBe(false);

      const args = [
        '--capture-retired-source',
        'true',
        '--project-root',
        root,
        '--native-session-handle',
        ownerHandle,
        '--request',
        'request.json',
      ];

      const alteredCandidate = Buffer.from(candidateBytes);
      alteredCandidate[0] = alteredCandidate[0]! ^ 1;

      try {
        writeFileSync(candidatePath, alteredCandidate);
        await assert.rejects(run(args), { message: 'Retired-source candidate changed after attribution' });
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        expect(existsSync(path.join(root, config.control.work_root))).toBe(false);
      } finally {
        writeFileSync(candidatePath, candidateBytes);
      }

      await assert.rejects(run(args), (error: unknown) => {
        assert.ok(error && isObjectValue(error) && 'code' in error && 'path' in error);
        assert.equal(error.code, 'ENOENT');
        assert.ok(isStringValue(error.path));
        assert.equal(path.basename(error.path), path.basename(config.control.work_root));

        return true;
      });
      expect(readFileSync(requestPath)).toEqual(requestBytes);
      expect(readFileSync(artifactPath)).toEqual(artifactBytes);
      expect(readFileSync(candidatePath)).toEqual(candidateBytes);
      expect(readFileSync(configPath)).toEqual(configBytes);
      expect(readFileSync(initializationPath)).toEqual(initializationBytes);
      expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
      expect(existsSync(path.join(root, config.control.work_root))).toBe(false);
      complete = true;
    } finally {
      if (complete) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained untrusted retired-source decoder fixture: ${root}\n`);
    }
  });

  const retiredSourceNativeGroups: readonly RetiredSourceNativeGroup[] = [
    {
      name: 'raw request byte bounds',
      cases: [
        {
          name: 'request at one MiB still reaches issue mapping',
          requestByteLength: 1048576,
          artifact: retiredDecoderBaselineArtifact,
          message: 'Retired-source original issue mapping differs',
        },
        {
          name: 'request beyond one MiB is rejected before decoding',
          requestByteLength: 1048577,
          artifact: retiredDecoderBaselineArtifact,
          message: 'Retired-source request exceeds bound',
        },
      ],
    },
    {
      name: 'untrusted patch descriptor guards',
      cases: [
        {
          name: 'retained patch has no path headers',
          patch: 'untrusted non-patch text\n',
          message: 'Retired-source patch paths are missing',
        },
        {
          name: 'retained patch path is outside scope',
          patch: 'diff --git a/docs/untrusted.ts b/docs/untrusted.ts\n',
          message: 'Retired-source mutation path is outside the original scope',
        },
        {
          name: 'excluded patch path cannot hide a remaining out-of-scope path',
          patch: 'diff --git a/docs/skipped.ts b/docs/skipped.ts\ndiff --git a/docs/untrusted.ts b/docs/untrusted.ts\n',
          command: 'git apply --exclude="docs/skipped.ts" .tmp/untrusted.patch',
          message: 'Retired-source mutation path is outside the original scope',
        },
      ].map(({ name, patch, command = 'git apply .tmp/untrusted.patch', message }) => ({
        name,
        patch,
        artifact: retiredDecoderIssuedArtifact(
          [untrustedBoundAction],
          [untrustedBoundWave],
          [{ ...retiredDecoderCommand(), id: 'untrusted-patch-descriptor', command }],
        ),
        message,
      })),
    },
    {
      name: 'untrusted source path guards',
      cases: ['docs/untrusted.ts', '/untrusted-source.ts'].map((sourcePath) => ({
        name: `file change outside the empty decoder scope: ${sourcePath}`,
        artifact: retiredDecoderIssuedArtifact(
          [untrustedBoundAction],
          [untrustedBoundWave],
          [
            {
              id: 'untrusted-source-path',
              type: 'fileChange',
              status: 'completed',
              changes: [{ path: sourcePath, diff: { text: 'untrusted diff text', truncated: false } }],
            },
          ],
        ),
        message: 'Retired-source mutation path is outside the original scope',
      })),
    },
    {
      name: 'untrusted command attribution guards',
      cases: [
        {
          name: 'write syntax without resolved paths',
          command: 'writeFileSync("docs/untrusted.ts", "untrusted")',
          message: 'Retired-source command mutation paths are unresolved: untrusted-command-attribution',
        },
        {
          name: 'direct Path write is outside scope',
          command: 'Path("docs/untrusted.ts").write_text("untrusted")',
        },
        {
          name: 'bound Path variable write is outside scope',
          command: 'p = Path("docs/untrusted.ts")\np.write_text("untrusted")',
        },
        {
          name: 'Path writable context is outside scope',
          command: 'with Path("docs/untrusted.ts").open("w") as stream: pass',
        },
        {
          name: 'root-relative writable context is outside scope',
          command: 'with (root/"docs/untrusted.ts").open("w") as stream: pass',
        },
        {
          name: 'failed command is unresolved',
          command: 'Path("docs/untrusted.ts").write_text("untrusted")',
          exitCode: 1,
          message: 'Retired-source command effect is unresolved',
        },
        {
          name: 'patch command has no retained reference',
          command: 'git apply',
          message: 'Retired-source patch outcome is unresolved',
        },
        {
          name: 'patch command has ambiguous retained references',
          command: 'git apply .tmp/first.patch .tmp/second.patch',
          message: 'Retired-source patch outcome is unresolved',
        },
        {
          name: 'failed patch command is unresolved',
          command: 'git apply .tmp/untrusted.patch',
          exitCode: 1,
          message: 'Retired-source patch outcome is unresolved',
        },
        {
          name: 'patch check cannot conceal an out-of-scope write',
          command: 'git apply --check .tmp/untrusted.patch; Path("docs/untrusted.ts").write_text("untrusted")',
        },
      ].map(
        ({ name, command, exitCode = 0, message = 'Retired-source mutation path is outside the original scope' }) => ({
          name,
          artifact: retiredDecoderIssuedArtifact(
            [untrustedBoundAction],
            [untrustedBoundWave],
            [{ ...retiredDecoderCommand(), id: 'untrusted-command-attribution', command, exitCode }],
          ),
          message,
        }),
      ),
    },
    {
      name: 'untrusted edit report guards',
      cases: [
        {
          name: 'edit report is not JSON',
          output: 'untrusted non-JSON output',
          message: 'Retired-source document edit result is unresolved',
        },
        {
          name: 'edit report is not an object',
          output: 'null',
          message: 'Retired-source document edit paths differ from the recorded command',
        },
        {
          name: 'edit report claims an undeclared path',
          output: JSON.stringify({ updated: ['docs/foreign.ts'] }),
          message: 'Retired-source document edit paths differ from the recorded command',
        },
        {
          name: 'declared edit path remains outside the original scope',
          output: JSON.stringify({ updated: ['docs/untrusted.ts'] }),
          message: 'Retired-source mutation path is outside the original scope',
        },
      ].map(({ name, output, message }) => ({
        name,
        artifact: retiredDecoderIssuedArtifact(
          [untrustedBoundAction],
          [untrustedBoundWave],
          [{ ...retiredDecoderCommand(output), id: 'untrusted-edit-report', command: untrustedEditCommand }],
        ),
        message,
      })),
    },
    {
      name: 'untrusted issue mapping cardinality guards',
      cases: [
        { name: 'matching action without matching wave', actions: [untrustedBoundAction], waves: [] },
        { name: 'matching wave without matching action', actions: [], waves: [untrustedBoundWave] },
        {
          name: 'ambiguous matching actions',
          actions: [untrustedBoundAction, untrustedBoundAction],
          waves: [untrustedBoundWave],
        },
        {
          name: 'ambiguous matching waves',
          actions: [untrustedBoundAction],
          waves: [untrustedBoundWave, untrustedBoundWave],
        },
      ].map(({ name, actions, waves }) => ({
        name,
        artifact: retiredDecoderIssuedArtifact(actions, waves),
        message: 'Retired-source original issue mapping differs',
      })),
    },
    {
      name: 'untrusted packet binding guards',
      cases: [
        {
          name: 'packet belongs to another work',
          candidate: {
            ...untrustedBoundAction,
            development_packet: { ...untrustedBoundAction.development_packet, work_item_id: 'foreign-work' },
          },
        },
        {
          name: 'packet belongs to another attempt',
          candidate: {
            ...untrustedBoundAction,
            development_packet: { ...untrustedBoundAction.development_packet, attempt: 2 },
          },
        },
        {
          name: 'packet differs from the issued wave',
          candidate: {
            ...untrustedBoundAction,
            development_packet: { ...untrustedBoundAction.development_packet, packet_id: 'foreign-packet-id' },
          },
        },
        {
          name: 'packet digest is not a SHA-256 value',
          candidate: {
            ...untrustedBoundAction,
            development_packet: { ...untrustedBoundAction.development_packet, digest: 'untrusted-digest' },
          },
        },
        {
          name: 'action stage differs from its request',
          candidate: { ...untrustedBoundAction, action: { ...untrustedBoundAction.action, stage_id: 'other-stage' } },
        },
        {
          name: 'action scope differs from its request',
          candidate: {
            ...untrustedBoundAction,
            action: { ...untrustedBoundAction.action, scope_digest: 'f'.repeat(64) },
          },
        },
      ].map(({ name, candidate }) => ({
        name,
        artifact: retiredDecoderIssuedArtifact([candidate], [untrustedBoundWave]),
        message: 'Retired-source original issued packet binding differs',
      })),
    },
    {
      name: 'untrusted file change guards',
      cases: [
        { name: 'file change status is unresolved', status: 'unknown', changes: [] },
        { name: 'file change collection is absent', changes: null },
        { name: 'file change entry is not an object', changes: [null] },
        { name: 'file change path is not a string', changes: [{ path: null, diff: { text: '', truncated: false } }] },
        { name: 'file change diff is not an object', changes: [{ path: 'src/probe.ts', diff: null }] },
        {
          name: 'file change diff text is not a string',
          changes: [{ path: 'src/probe.ts', diff: { text: null, truncated: false } }],
        },
        {
          name: 'file change truncation is not a boolean',
          changes: [{ path: 'src/probe.ts', diff: { text: '', truncated: null } }],
        },
        {
          name: 'file change diff is truncated',
          changes: [{ path: 'src/probe.ts', diff: { text: 'untrusted partial diff', truncated: true } }],
          message: 'Retired-source file-change evidence is incomplete',
        },
      ].map(({ name, status = 'completed', changes, message = 'Retired-source file-change event is unresolved' }) => ({
        name,
        artifact: retiredDecoderIssuedArtifact(
          [untrustedBoundAction],
          [untrustedBoundWave],
          [{ id: 'untrusted-file-change', type: 'fileChange', status, changes }],
        ),
        message,
      })),
    },
    {
      name: 'artifact and item shape guards',
      cases: [
        {
          name: 'unsupported read schema',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([])], 'fixture-thread', 'RetiredSourceTurnRead/v0'),
          message: 'Retired-source native evidence contract differs',
        },
        {
          name: 'turn cardinality',
          artifact: retiredDecoderArtifact([]),
          message: 'Retired-source native evidence contract differs',
        },
        {
          name: 'turn item collection',
          artifact: retiredDecoderArtifact([{ id: 'fixture-turn', status: 'interrupted', items: null }]),
          message: 'Retired-source turn is invalid',
        },
        {
          name: 'item record shape',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([null])]),
          message: 'Retired-source thread item is invalid',
        },
      ],
    },
    {
      name: 'thread and turn binding guards',
      cases: [
        {
          name: 'thread identity',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([])], 'unbound-thread'),
          message: 'Retired-source original thread or interrupted turn differs',
        },
        {
          name: 'turn identity',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([], 'unbound-turn')]),
          message: 'Retired-source original thread or interrupted turn differs',
        },
        {
          name: 'forbidden final agent message',
          artifact: retiredDecoderArtifact([
            retiredDecoderTurn([{ id: 'fixture-final', type: 'agentMessage', phase: 'final' }]),
          ]),
          message: 'Retired-source original thread or interrupted turn differs',
        },
      ],
    },
    {
      name: 'command inventory guards',
      cases: [
        {
          name: 'empty command inventory',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([])]),
          message: 'Retired-source complete command inventory is absent',
        },
        {
          name: 'unresolved command outcome',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), status: 'unknown' }])]),
          message: 'Retired-source command inventory has a duplicate or unresolved outcome',
        },
        {
          name: 'duplicate command identity',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand(), retiredDecoderCommand()])]),
          message: 'Retired-source command inventory has a duplicate or unresolved outcome',
        },
        {
          name: 'incomplete command output',
          artifact: retiredDecoderArtifact([
            retiredDecoderTurn([{ ...retiredDecoderCommand(), output: { text: 1, truncated: false } }]),
          ]),
          message: 'Retired-source command output is incomplete',
        },
      ],
    },
    {
      name: 'command evidence guards',
      cases: [
        {
          name: 'truncated command output remains incomplete evidence',
          artifact: retiredDecoderArtifact([
            retiredDecoderTurn([
              { ...retiredDecoderCommand(), output: { text: 'untrusted partial output', truncated: true } },
            ]),
          ]),
          message: 'Retired-source truncated command output could hide an effect',
        },
        {
          name: 'truncated command with a write command remains unsafe',
          artifact: retiredDecoderArtifact([
            retiredDecoderTurn([
              {
                ...retiredDecoderCommand(),
                command: 'Get-Content source.ts | Set-Content source.ts',
                output: { text: 'partial read', truncated: true },
              },
            ]),
          ]),
          message: 'Retired-source truncated command output could hide an effect',
        },
      ],
    },
    {
      name: 'remaining artifact and command shape bounds',
      cases: [
        {
          name: 'decoded artifact must be an object',
          artifact: [],
          message: 'Retired-source native evidence must be an object',
        },
        {
          name: 'thread status type must be nonempty',
          artifact: {
            ...retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
            data: {
              ...retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]).data,
              thread: { id: 'fixture-thread', status: { type: '' } },
            },
          },
          message: 'Retired-source original thread or interrupted turn differs',
        },
        {
          name: 'turn status must remain interrupted',
          artifact: retiredDecoderArtifact([{ ...retiredDecoderTurn([retiredDecoderCommand()]), status: 'completed' }]),
          message: 'Retired-source original thread or interrupted turn differs',
        },
        {
          name: 'turn item count is bounded',
          artifact: retiredDecoderArtifact([
            retiredDecoderTurn(
              Array.from({ length: 4097 }, (_, index) => ({
                ...retiredDecoderCommand(),
                id: `fixture-command-${index}`,
              })),
            ),
          ]),
          message: 'Retired-source original thread or interrupted turn differs',
        },
      ],
    },
    {
      name: 'remaining command inventory bounds',
      cases: [
        {
          name: 'item identity must be a string',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), id: null }])]),
          message: 'Retired-source thread item is invalid',
        },
        {
          name: 'command text must be a string',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), command: null }])]),
          message: 'Retired-source command inventory has a duplicate or unresolved outcome',
        },
        {
          name: 'command exit code must be an integer',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), exitCode: 0.5 }])]),
          message: 'Retired-source command inventory has a duplicate or unresolved outcome',
        },
        {
          name: 'command inventory has a maximum size',
          artifact: retiredDecoderArtifact([
            retiredDecoderTurn(
              Array.from({ length: 513 }, (_, index) => ({
                ...retiredDecoderCommand(),
                id: `fixture-command-${index}`,
              })),
            ),
          ]),
          message: 'Retired-source complete command inventory is absent',
        },
      ],
    },
    {
      name: 'native evidence reference guards',
      cases: [
        {
          name: 'reference must name retained temporary evidence',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
          reference: 'request.json',
          message: 'Retired-source native evidence must reference a retained .tmp read',
        },
        {
          name: 'reference must remain inside the project root',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
          reference: '.tmp/../..',
          message: 'Retired-source native evidence path differs',
        },
      ],
    },
    {
      name: 'native evidence file identity guards',
      cases: [
        {
          name: 'symbolic link is refused',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
          fileKind: 'symlink',
          message: 'Retired-source native evidence path differs',
        },
        {
          name: 'hard link is refused',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
          fileKind: 'hardlink',
          message: 'Retired-source native evidence path differs',
        },
        {
          name: 'directory is refused as evidence',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([retiredDecoderCommand()])]),
          fileKind: 'directory',
          message: 'Retired-source native evidence path differs',
        },
      ],
    },
    {
      name: 'native evidence byte bound',
      cases: [
        {
          name: 'artifact exceeds five MiB',
          artifact: null,
          fileKind: 'oversized',
          message: 'Retired-source native evidence changed or exceeds its bound',
        },
      ],
    },
    {
      name: 'command forms accepted up to original issue mapping',
      cases: [
        {
          name: 'missing output remains a valid absent output',
          artifact: retiredDecoderArtifact([retiredDecoderTurn([{ ...retiredDecoderCommand(), output: undefined }])]),
          message: 'Retired-source original issue mapping differs',
        },
        {
          name: 'truncated read-only command remains prefix-accepted',
          artifact: retiredDecoderArtifact([
            retiredDecoderTurn([
              {
                ...retiredDecoderCommand(),
                command: 'Get-Content source.ts',
                output: { text: 'partial read', truncated: true },
              },
            ]),
          ]),
          message: 'Retired-source original issue mapping differs',
        },
      ],
    },
  ];

  test.each(retiredSourceNativeGroups.map(({ name, cases }) => [name, cases] as const))(
    'run retired-source native decoder rejects %s before persistence',
    async (_name, cases) => {
      for (const [index, entry] of cases.entries()) {
        const root = mkdtempSync(path.join(tmpdir(), 'vida-run-retired-native-'));
        let complete = false;

        try {
          const { config, initializationPath } = createFixture(root),
            configPath = path.join(root, 'agent-runtime.config.v1.yaml'),
            requestPath = path.join(root, 'request.json'),
            artifactPath = path.join(root, '.tmp', 'untrusted-turn.json'),
            targetPath = path.join(root, '.tmp', 'private-target.json'),
            patchPath = path.join(root, '.tmp', 'untrusted.patch'),
            patchBytes = entry.patch === undefined ? undefined : Buffer.from(entry.patch),
            ownerHandle = `fixture-owner-${randomUUID()}`,
            actionId = 'a'.repeat(64),
            hostAttemptId = 'b'.repeat(64),
            issueId = '00000000-0000-4000-8000-000000000001',
            base = retiredSourceDecoderRequest(config, root, ownerHandle),
            request = {
              ...base,
              nativeTurnEvidenceRef: '.tmp/untrusted-turn.json',
              actionId,
              issueId,
              observation: {
                schema: 'VidaSessionObservation/v1',
                action_id: actionId,
                host_attempt_id: hostAttemptId,
                issue_id: issueId,
                agent_id: 'fixture:decoder-only',
                tool_call_ref: 'fixture:decoder-only',
                status: 'reported_failed',
                summary: 'Untrusted decoder fixture',
                output_digest: 'c'.repeat(64),
                evidence_refs: [],
              },
              terminalEvidence: {
                ...base.terminalEvidence,
                action_id: actionId,
                issue_id: issueId,
                host_attempt_id: hostAttemptId,
              },
            },
            requestBytes = Buffer.from(JSON.stringify(request)),
            artifactBytes = Buffer.from(JSON.stringify(entry.artifact)),
            configBefore = readFileSync(configPath),
            initializationBefore = readFileSync(initializationPath),
            args = [
              '--capture-retired-source',
              'true',
              '--project-root',
              root,
              '--native-session-handle',
              ownerHandle,
              '--request',
              'request.json',
            ];

          let expectedRequestBytes = requestBytes;

          const assertUnchanged = (
            expectedArtifact: typeof artifactBytes,
            fileKind?: RetiredSourceNativeCase['fileKind'],
          ) => {
            expect(readFileSync(configPath)).toEqual(configBefore);
            expect(readFileSync(initializationPath)).toEqual(initializationBefore);
            expect(readFileSync(requestPath)).toEqual(expectedRequestBytes);

            if (fileKind === 'directory') {
              expect(lstatSync(artifactPath).isDirectory()).toBe(true);
              expect(readdirSync(artifactPath)).toEqual([]);
            } else expect(readFileSync(artifactPath)).toEqual(expectedArtifact);

            if (fileKind === 'symlink') {
              expect(lstatSync(artifactPath).isSymbolicLink()).toBe(true);
              expect(readlinkSync(artifactPath)).toBe(targetPath);
            }

            if (fileKind === 'hardlink') {
              expect(lstatSync(artifactPath).nlink).toBe(2);
              expect(lstatSync(artifactPath).ino).toBe(lstatSync(targetPath).ino);
            }

            if (fileKind === 'symlink' || fileKind === 'hardlink')
              expect(readFileSync(targetPath)).toEqual(artifactBytes);

            if (patchBytes !== undefined) expect(readFileSync(patchPath)).toEqual(patchBytes);
            expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
            expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
          };

          mkdirSync(path.dirname(artifactPath), { recursive: true });
          writeFileSync(requestPath, requestBytes);

          if (patchBytes !== undefined) writeFileSync(patchPath, patchBytes);

          if (index === 0) {
            // Each group checks the shared control once; candidate fixtures stay isolated.
            writeFileSync(artifactPath, retiredDecoderBaselineBytes);
            await assert.rejects(
              run(args),
              (error: unknown) =>
                error instanceof Error && error.message === 'Retired-source original issue mapping differs',
            );
            assertUnchanged(retiredDecoderBaselineBytes);
          }

          let candidateBytes = artifactBytes;

          if (entry.reference !== undefined) {
            expectedRequestBytes = Buffer.from(JSON.stringify({ ...request, nativeTurnEvidenceRef: entry.reference }));
            writeFileSync(requestPath, expectedRequestBytes);
          }

          if (entry.requestByteLength !== undefined) {
            expect(requestBytes.length).toBeLessThanOrEqual(entry.requestByteLength);
            expectedRequestBytes = Buffer.alloc(entry.requestByteLength, 0x20);
            requestBytes.copy(expectedRequestBytes);
            writeFileSync(requestPath, expectedRequestBytes);
          }

          if (entry.fileKind !== undefined && index === 0) unlinkSync(artifactPath);

          if (entry.fileKind === 'symlink' || entry.fileKind === 'hardlink') {
            writeFileSync(targetPath, artifactBytes);

            if (entry.fileKind === 'symlink') symlinkSync(targetPath, artifactPath);
            else linkSync(targetPath, artifactPath);
          } else if (entry.fileKind === 'directory') {
            mkdirSync(artifactPath);
          } else if (entry.fileKind === 'oversized') {
            candidateBytes = Buffer.alloc(5 * 1024 * 1024 + 1, 0x20);
            writeFileSync(artifactPath, candidateBytes);
          } else {
            writeFileSync(artifactPath, artifactBytes);
          }

          await assert.rejects(
            run(args),
            (error: unknown) => error instanceof Error && error.message === entry.message,
          );
          assertUnchanged(candidateBytes, entry.fileKind);
          complete = true;
        } finally {
          if (complete) rmSync(root, { recursive: true, force: true });
          else process.stderr.write(`Retained failed retired-source native decoder root (${entry.name}): ${root}\n`);
        }
      }
    },
  );
}

test('persists a terminal failed delivery report without delivery preparation', async () => {
  let fixture: Omit<FailedFinalCorrectionFixture, 'preparationPath'> | undefined;
  let completed = false;

  try {
    fixture = await createFailedFinalCorrectionFixture('passing', {
      preparationInputs: false,
      stopAfterDeliveryIssue: true,
    });
    const delivery = fixture.journal.state.items.find((item) => item.request.stage_id === 'prepare_delivery');
    assert.ok(delivery?.issue_id);
    expect(delivery.observation).toBeNull();
    const work = fixture.store.readHostStateSnapshot(fixture.identity).work;
    assert.ok(work);
    const projectId = fixture.identity.project_ids[0];
    assert.ok(projectId);

    const runArgs = [
      '--project-root',
      fixture.root,
      '--repository',
      fixture.config.repository.repository_id,
      '--project',
      projectId,
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      fixture.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      work.binding.work_source_revision,
      '--team',
      fixture.producerInput.selection.team,
      '--kind',
      fixture.producerInput.selection.kind,
      '--intent',
      fixture.producerInput.selection.intent,
      '--workflow',
      fixture.producerInput.workflowId,
    ];

    const reportPath = path.join(
      fixture.root,
      '.agent',
      'work',
      fixture.identity.work_id,
      'failed-delivery-report.json',
    );

    const summary = 'Terminal delivery GAP: fixture stopped before delivery instruction.';

    const observation: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: delivery.request.action_id,
      issue_id: delivery.issue_id,
      agent_id: 'fixture:failed-delivery-report',
      tool_call_ref: 'fixture:failed-delivery-report',
      status: 'reported_failed',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['local://fixture/failed-delivery-gap'],
    };

    writeFileSync(reportPath, JSON.stringify(observation));
    const hostBefore = fixture.store.readHostStateSnapshot(fixture.identity);

    const reportArgs = [
      ...runArgs,
      '--report',
      reportPath,
      '--expected-revision',
      String(fixture.journal.version.revision),
      '--expected-digest',
      fixture.journal.version.digest,
    ];

    const reported = requireRecord(await run(reportArgs), 'terminal failed delivery report');
    expect(reported).toMatchObject({
      status: 'reported',
      resume_status: 'blocked',
      delivery_instruction: null,
      delivery_evidence: null,
    });
    expect(reported.issued_actions).toEqual([]);
    expect(reported.next_actions).toEqual([]);
    const blockedJournal = fixture.ledger.resume(fixture.identity.work_id, 1);
    assert.ok(blockedJournal);
    expect(blockedJournal.resume_status).toBe('blocked');
    expect(blockedJournal.version).not.toEqual(fixture.journal.version);
    const persisted = blockedJournal.state.items.find((item) => item.request.action_id === delivery.request.action_id);
    expect(persisted?.issue_id).toBe(delivery.issue_id);
    expect(persisted?.observation).toEqual(observation);
    expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(hostBefore);
    const replay = requireRecord(await run(reportArgs), 'exact failed delivery report replay');
    expect(replay).toMatchObject({
      status: 'report_retrieved',
      resume_status: 'blocked',
      state_version: blockedJournal.version,
      recorded_observation: observation,
    });
    expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(blockedJournal);
    expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(hostBefore);
    const fresh = requireRecord(await run(runArgs), 'post-failure public run');
    expect(fresh).toMatchObject({
      resume_status: 'blocked',
      state_version: blockedJournal.version,
      delivery_instruction: null,
      delivery_evidence: null,
    });
    expect(fresh.issued_actions).toEqual([]);
    expect(fresh.next_actions).toEqual([]);
    expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(blockedJournal);
    expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(hostBefore);
    completed = true;
  } finally {
    fixture?.close(completed);
  }
}, 90_000);

test('failed prewriter owner recovery rejects non-string arguments before repository access', () => {
  const cases: unknown[][] = [
    ['--mode', null, '--project-root', '/unused', '--request', 'request.json'],
    [null, 'inspect', '--project-root', '/unused', '--request', 'request.json'],
    ['--mode', 1, '--project-root', '/unused', '--request', 'request.json'],
    [1, 'inspect', '--project-root', '/unused', '--request', 'request.json'],
    ['--mode', { length: 1 }, '--project-root', '/unused', '--request', 'request.json'],
    ['--mode', undefined, '--project-root', '/unused', '--request', 'request.json'],
  ];

  for (const args of cases) {
    expect(() => {
      const recover: unknown = recoverFailedPrewriterOwner;

      if (!isUnknownCallable(recover)) throw Error('recoverFailedPrewriterOwner is unavailable');
      recover.call(undefined, args);
    }).toThrow(/^failed prewriter owner recovery: arguments invalid$/);
  }
});
