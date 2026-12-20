import { expect } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { MastraSessionBridge, sessionBridgeRunId } from '../../src/orchestration/mastra-session-bridge.ts';
import {
  MastraSessionLedger,
  openConfiguredMastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { captureMethod } from './capture-method.ts';
import {
  arrayAt,
  fixture,
  handles,
  maintenanceVerifier,
  parseJsonRecord,
  producerFixture,
  recordAt,
  registerHostStateFixtureHooks,
  requiredRuntimeWorkflow,
  requiredValue,
  type HostStateSqlRow,
  type ProducerInput,
  type SessionLedgerSqlRow,
} from './host-state-test-shared.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

export function registerSessionProducerFixtureHooks(): void {
  registerHostStateFixtureHooks({
    getStore: () => store,
    setStore: (value) => {
      store = value;
    },
    getDatabase: () => database,
    setDatabase: (value) => {
      database = value;
    },
    getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
    setPreserveHostFixtureRoot: (value) => {
      preserveHostFixtureRoot = value;
    },
  });
}

export function requiredSessionJournal(
  ledger: MastraSessionLedger,
  workId = 'producer',
  attempt = 1,
): MastraSessionLedgerSnapshot {
  const journal = ledger.resume(workId, attempt);

  if (!journal) throw new Error(`session journal fixture ${workId}/${attempt} is missing`);

  return journal;
}

export function captureLedgerResumeReads(f: Awaited<ReturnType<typeof producerFixture>>) {
  const originalResume = captureMethod(MastraSessionLedger.prototype, 'resume');
  let reads = 0;

  MastraSessionLedger.prototype.resume = function (...args) {
    if (this === f.ledger) reads += 1;

    return originalResume.apply(this, args);
  };

  return {
    count: () => reads,
    reset: () => {
      reads = 0;
    },
    restore: () => {
      MastraSessionLedger.prototype.resume = originalResume;
    },
  };
}

export function advanceProducerConfigRevision(f: Awaited<ReturnType<typeof producerFixture>>): void {
  const yamlPath = path.join(f.args.repositoryRoot, 'agent-runtime.config.v1.yaml');
  const yaml = readFileSync(yamlPath, 'utf8');
  writeFileSync(yamlPath, yaml.replace('config_revision: 1', 'config_revision: 2'));
}

export function restartProducerLedger(f: Awaited<ReturnType<typeof producerFixture>>) {
  const restarted = openConfiguredMastraSessionLedger(f.args.repositoryRoot);
  handles.push(restarted.sessionProducerBinding().database);

  return restarted;
}

export function admitConflictingProducerWork(f: Awaited<ReturnType<typeof producerFixture>>) {
  const binding = f.ledger.sessionProducerBinding(),
    write = fixture('producer');

  write.nextWork.workspace_id = f.args.workspaceId;
  write.nextLedger.workspace_id = f.args.workspaceId;
  write.nextWork.binding.repository_id = 'other-repository';
  write.nextWork.binding.integrations_digest = 'f'.repeat(64);

  for (const ticket of write.nextLedger.tickets) {
    ticket.repository_id = write.nextWork.binding.repository_id;
    ticket.integrations_digest = write.nextWork.binding.integrations_digest;
  }

  binding.host.compareAndSwapHostState(write);

  return binding.host.readHostStateSnapshot({
    repository_id: f.args.config.repository.repository_id,
    project_ids: f.args.projectIds,
    integrations_digest: loadProjectSetContext(
      f.args.repositoryRoot,
      f.args.config,
      f.args.config.repository.repository_id,
      f.args.projectIds,
    ).integrations_digest,
    work_id: f.args.context.work_id,
  });
}

export function noWorkProducerInput(
  f: Awaited<ReturnType<typeof producerFixture>>,
  change: Partial<ProducerInput> = {},
): ProducerInput {
  return {
    ...f.input,
    phase: 'initialize',
    runId: sessionBridgeRunId(f.args.workspaceId, f.args.context, f.args.workflowId),
    expectedWork: null,
    expectedLedger: null,
    expectedJournal: null,
    maintenanceGeneration: 0,
    ...change,
  };
}

export function expectMechanicalProducerDenial(
  f: Awaited<ReturnType<typeof producerFixture>>,
  input: ProducerInput,
  message: RegExp,
): void {
  const database = f.ledger.sessionProducerBinding().database,
    hostBefore = database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id').all(),
    journalBefore = database
      .query<SessionLedgerSqlRow, []>(
        'SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt',
      )
      .all();

  expect(() => f.ledger.hostState.beginSessionProducer(f.ledger, input)).toThrow(message);
  expect(f.rows()).toHaveLength(0);
  expect(database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id').all()).toEqual(
    hostBefore,
  );
  expect(
    database
      .query<SessionLedgerSqlRow, []>(
        'SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt',
      )
      .all(),
  ).toEqual(journalBefore);
  expect(existsSync(f.enginePath)).toBe(false);
}

export function producerMaintenanceHost(f: Awaited<ReturnType<typeof producerFixture>>): HostStateStore {
  const bound = f.ledger.sessionProducerBinding();

  return new HostStateStore(
    bound.database,
    f.args.workspaceId,
    undefined,
    undefined,
    undefined,
    maintenanceVerifier,
    f.args.repositoryRoot,
  );
}

export function reportProducerObservations(f: Awaited<ReturnType<typeof producerFixture>>) {
  let journal = requiredSessionJournal(f.ledger);
  journal = f.ledger.issueWave('producer', 1, journal.version);

  for (const item of journal.state.items) {
    const issueId = item.issue_id;

    if (issueId === null) throw new Error('issued session journal item has no issue id');
    const summary = 'Actual local fixture observation';
    journal = f.ledger.report('producer', 1, journal.version, {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: issueId,
      agent_id: 'fixture',
      tool_call_ref: 'local:producer/observation',
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['local://fixture/observation'],
    });
  }

  return journal.state.items.map((item) => requiredValue(item.observation, 'reported session observation'));
}

type MastraWorkflowSnapshotSqlRow = { readonly snapshot: string; readonly parsed: string };

type SnapshotMutation = (snapshot: Record<string, CanonicalJsonValue>) => void;

export function persistedEngineSnapshot(db: Database, runId: string) {
  return db
    .query<MastraWorkflowSnapshotSqlRow, [string]>(
      'SELECT snapshot,json(snapshot) AS parsed FROM mastra_workflow_snapshot WHERE run_id=?',
    )
    .get(runId);
}

export function replaceEngineSnapshot(db: Database, runId: string, value: CanonicalJsonValue): void {
  db.query<never, [string, string]>('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?').run(
    JSON.stringify(value),
    runId,
  );
}

export function restoreEngineSnapshot(db: Database, runId: string, snapshot: string): void {
  db.query<never, [string, string]>('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?').run(
    snapshot,
    runId,
  );
}

export async function resumeWaveChain(
  f: Awaited<ReturnType<typeof producerFixture>>,
  bridge: MastraSessionBridge,
  engine: Awaited<ReturnType<typeof bridge.start>>,
) {
  let journal = requiredSessionJournal(f.ledger);
  journal = f.ledger.issueWave('producer', 1, journal.version);

  for (const item of journal.state.items) {
    const stage = requiredValue(
      requiredRuntimeWorkflow(f.args.config, 'task_execution').stages.find(
        (entry) => entry.id === item.request.stage_id,
      ),
      'task execution stage fixture',
    );

    const kind = stage.kind;
    const issueId = requiredValue(item.issue_id, 'issued chain item id');

    const summary =
      kind === 'validate'
        ? JSON.stringify({
            schema: 'VidaValidatorVerdict/v1',
            verdict: 'pass',
            findings: [],
            evidence_refs: ['local://chain'],
          })
        : kind === 'test'
          ? JSON.stringify({
              schema: 'VidaTesterVerdict/v1',
              status: 'pass',
              evidence_refs: ['local://chain'],
            })
          : 'Actual chain fixture observation';

    journal = f.ledger.report('producer', 1, journal.version, {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: issueId,
      agent_id: 'fixture',
      tool_call_ref: 'local:chain/' + issueId,
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['local://chain'],
    });
  }

  return await bridge.resume(
    requiredValue(engine.step_id, 'chain engine step id'),
    journal.state.items.map((item) => requiredValue(item.observation, 'chain observation')),
  );
}

export async function rejectsWaveChainMutations(
  f: Awaited<ReturnType<typeof producerFixture>>,
  bridge: MastraSessionBridge,
  db: Database,
  engine: Awaited<ReturnType<typeof bridge.start>>,
  changes: readonly SnapshotMutation[],
) {
  const original = persistedEngineSnapshot(db, engine.run_id);

  if (!original) throw new Error('persisted Mastra workflow fixture is missing');
  const rows = f.rows();

  try {
    for (const change of changes) {
      const value = parseJsonRecord(original.parsed);
      change(value);
      replaceEngineSnapshot(db, engine.run_id, value);
      await Promise.resolve(expect(bridge.snapshot()).rejects.toThrow(/Session engine/));
      await Promise.resolve(expect(MastraSessionBridge.open(f.args)).rejects.toThrow(/Session engine/));
      expect(f.rows()).toEqual(rows);
    }
  } finally {
    restoreEngineSnapshot(db, engine.run_id, original.snapshot);
  }

  expect(await bridge.snapshot()).toEqual(engine);
}

export const suspendedWaveChainMutations: readonly SnapshotMutation[] = [
  (s) => {
    delete recordAt(s, 'context')['wave-0'];
  },
  (s) => {
    recordAt(recordAt(s, 'context'), 'wave-0').status = 'failed';
  },
  (s) => {
    const step = recordAt(recordAt(s, 'context'), 'wave-0');
    recordAt(step, 'payload').observations = requiredValue(
      recordAt(step, 'output').observations,
      'wave-0 observations',
    );
  },
  (s) => {
    recordAt(recordAt(recordAt(s, 'context'), 'wave-1'), 'payload').observations = [];
  },
  (s) => {
    const output = recordAt(recordAt(recordAt(s, 'context'), 'wave-0'), 'output');
    const first = arrayAt(output, 'observations')[0];

    if (!isPlainRecord(first)) throw new Error('expected first persisted observation');
    first.summary = 'Substituted output';
  },
  (s) => {
    const context = recordAt(s, 'context');
    const output = recordAt(recordAt(context, 'wave-0'), 'output');
    const first = arrayAt(output, 'observations')[0];

    if (!isPlainRecord(first)) throw new Error('expected first persisted observation');
    first.action_id = 'd'.repeat(64);
    recordAt(context, 'wave-1').payload = structuredClone(output);
  },
  (s) => {
    const context = recordAt(s, 'context');
    context['wave-999'] = structuredClone(recordAt(context, 'wave-0'));
  },
  (s) => {
    s.status = 'success';
    s.suspendedPaths = {};
    const context = recordAt(s, 'context');
    s.result = requiredValue(recordAt(context, 'wave-1').payload, 'wave-1 payload');
    s.context = { input: requiredValue(context.input, 'workflow context input') };
  },
];

export const completedWaveChainMutations: readonly SnapshotMutation[] = [
  (s) => {
    delete recordAt(s, 'context')['wave-0'];
  },
  (s) => {
    delete recordAt(s, 'context')['wave-4'];
  },
  (s) => {
    recordAt(recordAt(recordAt(s, 'context'), 'wave-1'), 'payload').observations = [];
  },
  (s) => {
    recordAt(s, 'result').observations = [];
  },
  (s) => {
    const resumePayload = recordAt(recordAt(recordAt(s, 'context'), 'wave-0'), 'resumePayload');
    const first = arrayAt(resumePayload, 'observations')[0];

    if (!isPlainRecord(first)) throw new Error('expected first resumed observation');
    first.agent_id = 'foreign';
  },
  (s) => {
    recordAt(recordAt(s, 'context'), 'wave-0').status = 'failed';
  },
];
