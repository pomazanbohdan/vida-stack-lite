import { captureMethod } from './helpers/capture-method.js';
import {
  type InitialWorkFixture,
  withInitialSourceCleanup as withCleanup,
  hostStore,
  hostLedger,
  hostDatabase,
  admittedInput,
  workRunId,
  completeHostState,
  currentJournal,
  continuationState,
  appendAcceptedDocument,
  currentProof,
  initialRequest,
  withExpiredOwner,
} from './helpers/initial-source-work-fixture.ts';
import {
  completedSourceRecoveryCase,
  expectNoChange,
  expectedRunVersion,
  firstValue,
  parseIssuedActions,
  prepareInitialSourceWaveOne,
  ownedFixture,
  fixtureTimeout,
  requireRecord,
  requireString,
  runAgent,
  withInitialWork,
} from './helpers/initial-source-continuation-shared.ts';
import { test, expect, spyOn } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { readFileSync, writeFileSync, appendFileSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig, runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { HostStateStore } from '../src/host-state.ts';
import {
  MastraSessionLedger,
  openConfiguredMastraSessionLedger,
} from '../src/orchestration/persistent-session-handoff.ts';
import type { MastraSessionLedger as MastraSessionLedgerType } from '../src/orchestration/persistent-session-handoff.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

test(
  'continues real admitted initial work on the same attempt and replays its durable receipt',
  ownedFixture(import.meta.path, async () =>
    withInitialWork(async (f) => {
      const { priorRunId, args, reportedStateVersion, summary, observation } = await prepareInitialSourceWaveOne(f);
      const reportedLedger = hostLedger(f);
      reportedLedger.close();
      f.ledger = null;
      f.store = null;

      const prewriter = requireRecord(
        await runAgent([...args, ...expectedRunVersion(reportedStateVersion), '--issue-wave', 'true']),
        'initial Source prewriter issue',
      );

      expect(requireString(prewriter.status, 'prewriter status')).toBe('wave_issued');
      expect(requireString(prewriter.mastra_run_id, 'prewriter mastra_run_id')).toBe(priorRunId);
      const prewriterActions = parseIssuedActions(prewriter.issued_actions, 'prewriter actions');
      expect(prewriterActions.length).toBeGreaterThan(0);
      expect(prewriterActions.every((item) => item.request.stage_id === 'review_source_prewrite')).toBe(true);
      const firstPrewriter = firstValue(prewriterActions, 'prewriter actions');
      expect(
        firstPrewriter.development_packet?.implementation_constraints.some((value) => value.includes(summary)),
      ).toBe(true);

      const completedLedger = openConfiguredMastraSessionLedger(f.root);
      f.ledger = completedLedger;
      f.store = completedLedger.hostState;
      const journal = currentJournal(f);
      expect(journal.state.run_id).toBe(priorRunId);
      expect(journal.state.completed).toHaveLength(1);
      const completedWave = firstValue(journal.state.completed, 'Completed Initial Source Journal wave');
      expect(firstValue(completedWave.items, 'Completed Initial Source Journal observation').observation).toEqual(
        observation,
      );
      expect(journal.state.items.every((item) => item.issue_id !== null)).toBe(true);
      expect(journal.state.items.every((item) => item.request.stage_id === 'review_source_prewrite')).toBe(true);
    }),
  ),
  fixtureTimeout,
);

test(
  'retries SAME prepared code plan after terminated publication after replacement',
  ownedFixture(import.meta.path, completedSourceRecoveryCase('crash-after')),
  fixtureTimeout,
);

test(
  'rejects request drift, an unaccepted fourth path, intake or approval byte drift, and source TOCTOU',
  ownedFixture(import.meta.path, async () => {
    await withInitialWork(async (f) => {
      appendAcceptedDocument(f);
      const request = initialRequest(f);
      const binding = /request does not bind the original Work/;
      expectNoChange(
        f,
        {
          ...request,
          currentInitialRequest: { ...request.currentInitialRequest, workflow_id: 'implementation_change' },
        },
        true,
        binding,
      );
      const extra = 'docs/UNACCEPTED.md';
      const outside = path.join(f.root, extra);
      writeFileSync(outside, 'outside the accepted scope\n', { flag: 'wx' });
      await withCleanup(
        () =>
          expectNoChange(
            f,
            {
              ...request,
              currentSourceScope: snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), [...f.documents, extra]),
            },
            true,
            binding,
          ),
        () => unlinkSync(outside),
        'Unaccepted fourth path',
      );
      const proof = /current proof differs from its request/;

      for (const [relative, diagnostic] of [
        [f.intakePath, /retained intake path or bytes changed/],
        [f.sourceAuthorizationPath, proof],
        [f.documents[1], proof],
      ] as const) {
        const file = path.join(f.root, relative);
        const original = readFileSync(file);
        await withCleanup(
          () => {
            appendFileSync(file, 'post-request drift\n');
            expectNoChange(f, request, true, diagnostic);
          },
          () => writeFileSync(file, original),
          'Restore ' + relative,
        );
      }
    });
  }),
  fixtureTimeout,
);

test(
  'rejects an altered engine beforeimage and atomically rolls back a Journal CAS failure',
  ownedFixture(import.meta.path, async () => {
    await withInitialWork(async (f) => {
      appendAcceptedDocument(f);
      const request = initialRequest(f);
      const beforeHost = completeHostState(hostStore(f).readHostStateSnapshot(f.identity));
      const beforeJournal = currentJournal(f);

      const enginePath = path.join(f.root, f.config.control.work_root, 'mastra-workflows.v1.sqlite');
      const engineDb = new Database(enginePath);
      let snapshotBytes: Uint8Array | null = null;
      let snapshotMayBeChanged = false;
      await withCleanup(
        () => {
          const savedValue: unknown = engineDb
            .query('SELECT snapshot,json(snapshot) AS parsed FROM mastra_workflow_snapshot WHERE run_id=?')
            .get(workRunId(beforeHost.work));

          const saved = requireRecord(savedValue, 'Initial Source engine snapshot beforeimage');

          if (!(saved.snapshot instanceof Uint8Array))
            throw new Error('Initial Source engine snapshot beforeimage is not bytes');
          snapshotBytes = Uint8Array.from(saved.snapshot);

          const parsedValue: unknown = JSON.parse(requireString(saved.parsed, 'Initial Source parsed engine snapshot'));

          const altered = requireRecord(parsedValue, 'Initial Source decoded engine snapshot');
          const context = requireRecord(altered.context, 'Initial Source engine snapshot context');
          const input = requireRecord(context.input, 'Initial Source engine snapshot input');
          input.config_digest = '0'.repeat(64);
          const alteredJson = JSON.stringify(altered);

          if (!isStringValue(alteredJson))
            throw new Error('Initial Source altered engine snapshot is not serializable');
          snapshotMayBeChanged = true;
          engineDb
            .query('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?')
            .run(alteredJson, workRunId(beforeHost.work));

          return expectNoChange(f, request);
        },
        async () => {
          const cleanupErrors: unknown[] = [];

          if (snapshotMayBeChanged && snapshotBytes) {
            try {
              engineDb
                .query('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
                .run(snapshotBytes, workRunId(beforeHost.work));
            } catch (error) {
              cleanupErrors.push(error);
            }
          }

          try {
            engineDb.close();
          } catch (error) {
            cleanupErrors.push(error);
          }

          if (cleanupErrors.length === 1) throw cleanupErrors[0];

          if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'Engine snapshot cleanup failed');
        },
        'Initial Source engine beforeimage assertion',
      );

      hostDatabase(f).exec(
        'CREATE TRIGGER fail_initial_source_journal BEFORE UPDATE ON agent_host_mastra_session_ledger ' +
          "WHEN NEW.work_id='" +
          f.identity.work_id +
          "' BEGIN SELECT RAISE(ABORT, 'fixture journal CAS failure'); END",
      );
      await withCleanup(
        () => {
          expect(() =>
            withExpiredOwner(f, () => hostStore(f).continueInitialSource(request, (state) => currentProof(f, state))),
          ).toThrow(/fixture journal CAS failure/);
          expect(completeHostState(hostStore(f).readHostStateSnapshot(f.identity))).toEqual(beforeHost);
          expect(currentJournal(f)).toEqual(beforeJournal);
          expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toBeNull();
        },
        () => {
          hostDatabase(f).exec('DROP TRIGGER fail_initial_source_journal');
        },
        'Initial Source journal rollback assertion',
      );
    });
  }),
  fixtureTimeout,
);

function rejectForeignAttempt(f: InitialWorkFixture) {
  const store = hostStore(f);
  const database = hostLedger(f).sessionProducerBinding().database;
  const key = [store.workspaceId, f.identity.work_id] as const;

  const inserted = database
    .query(
      'INSERT INTO agent_host_initial_source_continuation (workspace_id,work_id,attempt,payload,digest) SELECT workspace_id,work_id,2,payload,digest FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .run(...key);

  try {
    expect(inserted.changes).toBe(1);
    expect(() => store.readInitialSourceContinuationReceipt(f.identity, 2)).toThrow(
      'initial Source continuation history row checksum or identity differs',
    );
  } finally {
    database
      .query('DELETE FROM agent_host_initial_source_continuation WHERE workspace_id=? AND work_id=? AND attempt=2')
      .run(...key);
  }
}

async function verifyProducer(f: InitialWorkFixture) {
  await prepareInitialSourceWaveOne(f, false);
  const before = continuationState(f);
  const initialReceipt = hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1);

  if (!initialReceipt) throw new Error('Initial Source producer fixture receipt is missing');
  expect(initialReceipt.status).toBe('initial_request_ready');
  expect(initialReceipt.rights_granted).toBe(false);
  expect(initialReceipt.accepted_result).toBe(false);
  expect(initialReceipt.runtime_acceptance).toBe(false);

  const input = {
    repositoryRoot: f.root,
    config: f.config,
    selection: admittedInput(f).selection,
    context: {
      ...admittedInput(f).context,
      scope_digest: initialReceipt.request.currentSourceScope.digest,
    },
    workflowId: 'task_execution',
    runId: workRunId(before.work),
    projectIds: f.identity.project_ids,
    phase: 'initialize' as const,
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
    expectedJournal: before.journalVersion,
    maintenanceGeneration: before.maintenanceGeneration,
  };

  const binding = hostLedger(f).sessionProducerBinding();
  const database = binding.database;
  const actualQuery: typeof database.query = database.query.bind(database);
  let hostRowQueryCalls = 0;

  const observedQuery: typeof database.query = <Result, Bindings extends SQLQueryBindings | SQLQueryBindings[]>(
    sql: string,
  ): ReturnType<typeof actualQuery<Result, Bindings>> => {
    if (
      database.inTransaction &&
      sql.startsWith('SELECT workspace_id,kind,id,revision,digest,') &&
      sql.includes(' FROM agent_host_state WHERE workspace_id=? AND kind=? AND id=?')
    ) {
      hostRowQueryCalls += 1;
    }

    return actualQuery<Result, Bindings>(sql);
  };

  const querySpy = spyOn(database, 'query').mockImplementation(observedQuery);

  try {
    // Use the actual Host entry point. The ledger adapter's separate
    // readHostStateSnapshot preflight is intentionally outside this count.
    const producer = hostStore(f).beginSessionProducer(hostLedger(f), input);
    const beginQueryCalls = hostRowQueryCalls;
    hostRowQueryCalls = 0;

    hostStore(f).settleSessionProducer(producer, before.journalVersion);
    // Receipt validators keep their live reads. Reuse the validated identity
    // and receipt snapshots to remove the caller's repeated Host reads.
    expect([beginQueryCalls, hostRowQueryCalls]).toEqual([4, 4]);
  } finally {
    querySpy.mockRestore();
  }

  expect(continuationState(f)).toEqual(before);
  rejectForeignAttempt(f);
  expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toEqual(initialReceipt);
  let changedConfig = false;
  const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
  const configBefore = readFileSync(configPath);

  const configDriftBytes = configBefore
    .toString('utf8')
    .replace(/(\n  repository_id: ')[^'\r\n]+(')/, '$1' + f.config.repository.repository_id + '-drift$2');

  const producerFenceState = () => ({
    reservations: database
      .query(
        'SELECT store_id,kind,record_key,revision,payload,digest FROM agent_host_governance ' +
          'WHERE workspace_id=? AND store_id=? ORDER BY kind,record_key',
      )
      .all(binding.workspaceId, 'vida-session-producers'),
    generation: database
      .query('SELECT generation,digest FROM agent_host_governance_stores WHERE workspace_id=? AND store_id=?')
      .all(binding.workspaceId, 'vida-session-producers'),
  });

  if (Buffer.from(configDriftBytes).equals(configBefore))
    throw new Error('Initial Source config drift fixture did not change the repository identifier');
  const beforeProducerFence = producerFenceState();
  const actualResume = captureMethod(MastraSessionLedger.prototype, 'resume');

  const driftResumeSpy = spyOn(MastraSessionLedger.prototype, 'resume').mockImplementation(function (
    this: MastraSessionLedgerType,
    ...args: Parameters<MastraSessionLedgerType['resume']>
  ) {
    const result = actualResume.apply(this, args);
    // Journal resume has its own current-config guard. Change bytes after
    // that real read so this witness reaches the later project reload.

    if (!changedConfig && this === hostLedger(f) && database.inTransaction) {
      writeFileSync(configPath, configDriftBytes);
      const changed = loadRuntimeConfig(f.root);

      if (
        changed.repository.repository_id !== f.config.repository.repository_id + '-drift' ||
        runtimeConfigDigest(changed) === runtimeConfigDigest(f.config)
      )
        throw new Error('Initial Source config drift fixture did not parse as a changed configuration');
      changedConfig = true;
    }

    return result;
  });

  let producer: ReturnType<HostStateStore['beginSessionProducer']> | null = null;
  await withCleanup(
    () => {
      expect(() => {
        producer = hostStore(f).beginSessionProducer(hostLedger(f), input);
      }).toThrow(/runtime config snapshot is stale or forged/);
      expect(changedConfig).toBe(true);
      expect(producer).toBeNull();
      writeFileSync(configPath, configBefore);
      expect(continuationState(f)).toEqual(before);
      expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toEqual(initialReceipt);
      expect(producerFenceState()).toEqual(beforeProducerFence);
    },
    () => {
      const errors: unknown[] = [];

      try {
        driftResumeSpy.mockRestore();
      } catch (error) {
        errors.push(error);
      }

      try {
        writeFileSync(configPath, configBefore);
      } catch (error) {
        errors.push(error);
      }

      if (errors.length === 1) throw errors[0];

      if (errors.length > 1) throw new AggregateError(errors, 'Initial Source config drift cleanup failed');
    },
    'Initial Source config drift assertion',
  );
}

test(
  'initial-source producer reuses one validated Host snapshot in begin and settle transactions',
  ownedFixture(import.meta.path, async () => {
    await withInitialWork(verifyProducer);
  }),
  fixtureTimeout,
);
