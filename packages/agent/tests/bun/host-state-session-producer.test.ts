// Session-producer cluster split from the host-state suite (lane B-E20bz131).
// Fixture lifecycle state mirrors host-state.test.ts via registerHostStateFixtureHooks.
import { expect, test } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { validateHostOperationReservation } from '../../src/governance/edictum-boundary.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { HostStateStore } from '../../src/host-state.ts';
import {
  MastraSessionBridge,
  sessionBridgeDatabasePath,
  sessionBridgeRunId,
} from '../../src/orchestration/mastra-session-bridge.ts';
import {
  MastraSessionLedger,
  openConfiguredMastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { expectRejection } from '../helpers/expect-rejection.ts';
import { withInitialSourceCleanup } from '../helpers/initial-source-work-fixture.ts';
import {
  arrayAt,
  clone,
  failedProducerRoots,
  firstOf,
  fixture,
  handles,
  invokeUnknownFunction,
  maintenanceBinding,
  maintenanceVerifier,
  parseJsonRecord,
  producerFixture,
  producerRoots,
  recordAt,
  registerHostStateFixtureHooks,
  requiredRuntimeWorkflow,
  requiredValue,
  setFixtureField,
  withProducerFixtureCustody,
  type HostStateSqlRow,
  type ProducerInput,
  type SessionLedgerSqlRow,
} from '../helpers/host-state-test-shared.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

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

type MastraWorkflowSnapshotSqlRow = { readonly snapshot: string; readonly parsed: string };

type SnapshotMutation = (snapshot: Record<string, unknown>) => void;

function requiredSessionJournal(
  ledger: MastraSessionLedger,
  workId = 'producer',
  attempt = 1,
): MastraSessionLedgerSnapshot {
  const journal = ledger.resume(workId, attempt);

  if (!journal) throw new Error(`session journal fixture ${workId}/${attempt} is missing`);

  return journal;
}

function noWorkProducerInput(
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

function expectMechanicalProducerDenial(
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

test('session producer requires the actual configured ledger before any engine effect', async () => {
  await withProducerFixtureCustody(async (f) => {
    const malformedPrototypeLedger = new Proxy({}, { getPrototypeOf: () => MastraSessionLedger.prototype });

    for (const ledger of [undefined, {}, malformedPrototypeLedger]) {
      await Promise.resolve(
        expect(
          invokeUnknownFunction(MastraSessionBridge.open.bind(MastraSessionBridge), undefined, [{ ...f.args, ledger }]),
        ).rejects.toThrow(),
      );
      expect(existsSync(f.enginePath)).toBe(false);
      expect(f.rows()).toHaveLength(0);
    }

    for (const projectIds of [[], ['foreign'], ['project', 'project']]) {
      await Promise.resolve(expect(MastraSessionBridge.open({ ...f.args, projectIds })).rejects.toThrow());
      expect(existsSync(f.enginePath)).toBe(false);
      expect(f.rows()).toHaveLength(0);
    }

    expect(() => f.ledger.hostState.reserveOperation('vida-session-producers', 'forged', 'a'.repeat(64))).toThrow(
      /protected/,
    );
    expectMechanicalProducerDenial(
      f,
      {
        ...f.input,
        phase: 'start',
        runId: 'foreign',
        expectedWork: null,
        expectedLedger: null,
        expectedJournal: null,
        maintenanceGeneration: 0,
      },
      /run differs/,
    );
  });
});

for (const rootName of ['literal%20', 'standalone%', 'fragment#', 'space path', 'unicode-é東京']) {
  test(
    `session producer opens physical engine database at configured path for ${JSON.stringify(rootName)}`,
    async () => {
      const f = await producerFixture(rootName);
      let bridge: MastraSessionBridge | undefined;

      try {
        const enginePath = sessionBridgeDatabasePath(f.args.repositoryRoot, f.args.config);
        expect(f.enginePath).toBe(enginePath);
        bridge = await MastraSessionBridge.open(f.args);
        const engine = await bridge.start();
        expect(existsSync(enginePath)).toBe(true);
        const physical = new Database(enginePath, { strict: true });

        try {
          expect(
            physical
              .query<{ readonly run_id: string }, [string]>(
                'SELECT run_id FROM mastra_workflow_snapshot WHERE run_id=?',
              )
              .get(engine.run_id),
          ).toEqual({ run_id: engine.run_id });
        } finally {
          physical.close(true);
        }
      } finally {
        if (bridge) await bridge.close();
      }
    },
    { timeout: 30_000 },
  );
}

test('session producer reuses the validated Journal only inside each acquisition or settlement transaction', async () => {
  const f = await producerFixture('journal-read');
  // KEEP unbound reference: the capture precedes the spy installed below; the spy delegates via
  // .apply(this, args) with the live receiver, so a call-time read would recurse into the spy.
  const originalResume = MastraSessionLedger.prototype.resume;
  let reads = 0;
  MastraSessionLedger.prototype.resume = function (...args) {
    if (this === f.ledger) reads += 1;

    return originalResume.apply(this, args);
  };

  try {
    const handle = f.ledger.hostState.beginSessionProducer(f.ledger, {
      ...f.input,
      phase: 'initialize',
      runId: sessionBridgeRunId(f.args.workspaceId, f.args.context, f.args.workflowId),
      expectedWork: null,
      expectedLedger: null,
      expectedJournal: null,
      maintenanceGeneration: 0,
    });

    const acquisitionReads = reads;
    reads = 0;
    f.ledger.hostState.settleSessionProducer(handle, null);
    const settlementReads = reads;
    expect([acquisitionReads, settlementReads]).toEqual([1, 1]);
    expect(f.rows()).toHaveLength(1);
    expect(parseJsonRecord(firstOf(f.rows(), 'settled producer operation').payload).status).toBe('applied');
    expect(existsSync(f.enginePath)).toBe(false);
  } finally {
    MastraSessionLedger.prototype.resume = originalResume;
  }
});

test('session producer mechanical no-work rejects an admitted lifecycle Work without reservation or state changes', async () => {
  await withProducerFixtureCustody((f) => {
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

    const snapshot = binding.host.readHostStateSnapshot({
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

    const input = noWorkProducerInput(f, {
      expectedWork: snapshot.workVersion,
      expectedLedger: snapshot.ledgerVersion,
      maintenanceGeneration: snapshot.maintenanceGeneration,
    });

    expectMechanicalProducerDenial(f, input, /mechanical producer conflicts with admitted Work/);
  }, 'mechanical-work');
});

test('session producer acquisition rejects stale CAS, maintenance and selection without reservation', async () => {
  const f = await producerFixture();

  const input: ProducerInput = {
    ...f.input,
    phase: 'start',
    runId: sessionBridgeRunId(f.args.workspaceId, f.args.context, f.args.workflowId),
    expectedWork: null,
    expectedLedger: null,
    expectedJournal: null,
    maintenanceGeneration: 0,
  };

  const changes: readonly Partial<ProducerInput>[] = [
    { expectedWork: { revision: 1, digest: 'a'.repeat(64) } },
    { expectedLedger: { revision: 1, digest: 'a'.repeat(64) } },
    { expectedJournal: { revision: 1, digest: 'a'.repeat(64) } },
    { maintenanceGeneration: 1 },
    { selection: { ...input.selection, project: 'foreign' } },
    { workflowId: 'implementation_change' },
  ];

  for (const change of changes) {
    expect(() => f.ledger.hostState.beginSessionProducer(f.ledger, { ...input, ...change })).toThrow();
    expect(f.rows()).toHaveLength(0);
    expect(existsSync(f.enginePath)).toBe(false);
  }

  const yamlPath = path.join(f.args.repositoryRoot, 'agent-runtime.config.v1.yaml');
  const yaml = readFileSync(yamlPath, 'utf8');
  writeFileSync(yamlPath, yaml.replace('config_revision: 1', 'config_revision: 2'));
  expect(() => f.ledger.hostState.beginSessionProducer(f.ledger, input)).toThrow(/configuration changed/);
  expect(f.rows()).toHaveLength(0);
  expect(existsSync(f.enginePath)).toBe(false);
});

test(
  'session producer settles real engine and journal and rejects invalid resume before reservation',
  async () =>
    withProducerFixtureCustody(async (f) => {
      let current: MastraSessionBridge | undefined;
      await withInitialSourceCleanup(
        async () => {
          let bridge = await MastraSessionBridge.open(f.args);
          current = bridge;
          const first = await bridge.start();
          let journal = requiredSessionJournal(f.ledger);
          expect(journal.state.run_id).toBe(first.run_id);
          expect(journal.state.items.map((item) => clone(item.request))).toEqual(
            first.requests.map((request) => clone(request)),
          );
          await bridge.close();
          current = undefined;
          bridge = await MastraSessionBridge.open(f.args);
          current = bridge;
          expect(await bridge.snapshot()).toEqual(first);
          expect(requiredSessionJournal(f.ledger)).toEqual(journal);
          const firstStepId = requiredValue(first.step_id, 'first producer step id');
          expect(f.rows().every((row) => row.revision === 3 && parseJsonRecord(row.payload).status === 'applied')).toBe(
            true,
          );
          const before = f.rows();
          expect(before.length).toBeGreaterThan(0);
          await Promise.resolve(expect(bridge.start()).rejects.toThrow(/already exists/));
          await Promise.resolve(expect(bridge.resume('wave-foreign', [])).rejects.toThrow(/resume intent/));
          await Promise.resolve(expect(bridge.resume(firstStepId, [])).rejects.toThrow(/resume intent/));
          expect(f.rows()).toEqual(before);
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

          const observations = journal.state.items.map((item) =>
            requiredValue(item.observation, 'reported session observation'),
          );

          await Promise.resolve(
            expect(
              bridge.resume(
                firstStepId,
                observations.map((item) => ({ ...item, agent_id: 'foreign' })),
              ),
            ).rejects.toThrow(/resume intent/),
          );
          expect(f.rows()).toEqual(before);
          const next = await bridge.resume(firstStepId, observations);
          expect(next.step_id).not.toBe(firstStepId);
          expect(
            firstOf(requiredSessionJournal(f.ledger).state.completed, 'completed session step').items.map(
              (item) => item.observation,
            ),
          ).toEqual(observations);
          expect(f.rows().length).toBeGreaterThanOrEqual(before.length);
          expect(f.rows().every((row) => row.revision === 3 && parseJsonRecord(row.payload).status === 'applied')).toBe(
            true,
          );
        },
        async () => {
          if (current) await current.close();
        },
        'Reopened session producer fixture',
      );
    }),
  { timeout: 30_000 },
);

test(
  'session producer handle and UNKNOWN fence survive close and exclude journal and maintenance writers',
  async () => {
    const f = await producerFixture(),
      bridge = await MastraSessionBridge.open(f.args);

    await bridge.start();
    const journal = requiredSessionJournal(f.ledger);

    const handle = f.ledger.beginSessionProducer({
      ...f.input,
      phase: 'initialize',
      runId: sessionBridgeRunId(f.args.workspaceId, f.args.context, f.args.workflowId),
    });

    expect(() => f.ledger.hostState.assertSessionProducerCurrent({ ...handle })).toThrow(/foreign/);
    expect(() => f.ledger.issueWave('producer', 1, journal.version)).toThrow(/producer is pending or unknown/);
    const bound = f.ledger.sessionProducerBinding();

    const maintenance = new HostStateStore(
      bound.database,
      f.args.workspaceId,
      undefined,
      undefined,
      undefined,
      maintenanceVerifier,
      f.args.repositoryRoot,
    );

    expect(() => maintenance.acquireMaintenanceFence(maintenanceBinding())).toThrow(/producer is pending or unknown/);
    expect(() => maintenance.reserveOperation('another-store', 'new-operation', 'a'.repeat(64))).toThrow(
      /producer is pending or unknown/,
    );
    expect(() => f.ledger.hostState.transitionOperation(handle.operation, 'applied')).toThrow(/protected/);
    const before = f.rows();
    expect(() =>
      f.ledger.hostState.settleSessionProducer(handle, { ...journal.version, revision: journal.version.revision + 1 }),
    ).toThrow(/compare-and-swap/);
    expect(f.rows()).toEqual(before);
    await bridge.close();
    await Promise.resolve(expect(MastraSessionBridge.open(f.args)).rejects.toThrow(/producer is pending or unknown/));
    expect(f.rows()).toEqual(before);
    expect(parseJsonRecord(before.at(-1)?.payload ?? '').status).toBe('commit_unknown');
    f.ledger.hostState.settleSessionProducer(handle, journal.version);
    expect(() => f.ledger.hostState.settleSessionProducer(handle, journal.version)).toThrow(/foreign/);
    expect(f.rows().every((row) => row.revision === 3 && parseJsonRecord(row.payload).status === 'applied')).toBe(true);
  },
  { timeout: 30_000 },
);

test(
  'session producer readonly frontier rejects substituted execution paths before acquisition',
  async () => {
    const f = await producerFixture(),
      bridge = await MastraSessionBridge.open(f.args);

    try {
      const engine = await bridge.start(),
        before = f.rows();

      const persisted = new Database(f.enginePath, { strict: true });

      try {
        const original = persisted
          .query<MastraWorkflowSnapshotSqlRow, [string]>(
            'SELECT snapshot,json(snapshot) AS parsed FROM mastra_workflow_snapshot WHERE run_id=?',
          )
          .get(engine.run_id);

        if (!original) throw new Error('persisted Mastra workflow fixture is missing');
        const stepId = requiredValue(engine.step_id, 'persisted fixture step id');

        for (const executionPath of [[-1], [999], [0, 0]]) {
          const substituted = parseJsonRecord(original.parsed);
          setFixtureField(recordAt(substituted, 'suspendedPaths'), stepId, executionPath);
          persisted
            .query<never, SQLQueryBindings[]>('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?')
            .run(JSON.stringify(substituted), engine.run_id);
          await Promise.resolve(expect(bridge.snapshot()).rejects.toThrow(/execution path|suspended path/));
          await Promise.resolve(
            expect(MastraSessionBridge.open(f.args)).rejects.toThrow(/execution path|suspended path/),
          );
          expect(f.rows()).toEqual(before);
        }

        persisted
          .query<never, SQLQueryBindings[]>('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
          .run(original.snapshot, engine.run_id);
        expect(await bridge.snapshot()).toEqual(engine);
      } finally {
        persisted.close();
      }
    } finally {
      await bridge.close();
    }
  },
  { timeout: 30_000 },
);

for (const completed of [false, true]) {
  test(
    'session producer rejects missing and substituted wave chains before acquisition when ' +
      (completed ? 'complete' : 'suspended'),
    async () =>
      withProducerFixtureCustody(async (f) => {
        const bridge = await MastraSessionBridge.open(f.args);
        const database = new Database(f.enginePath, { strict: true });

        const persisted = (runId: string) =>
          database
            .query<MastraWorkflowSnapshotSqlRow, [string]>(
              'SELECT snapshot,json(snapshot) AS parsed FROM mastra_workflow_snapshot WHERE run_id=?',
            )
            .get(runId);

        const replace = (runId: string, value: unknown) =>
          database
            .query<never, SQLQueryBindings[]>('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?')
            .run(JSON.stringify(value), runId);

        const resume = async (engine: Awaited<ReturnType<typeof bridge.start>>) => {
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
        };

        const rejects = async (
          engine: Awaited<ReturnType<typeof bridge.start>>,
          changes: readonly SnapshotMutation[],
        ) => {
          const original = persisted(engine.run_id);

          if (!original) throw new Error('persisted Mastra workflow fixture is missing');
          const rows = f.rows();

          try {
            for (const change of changes) {
              const value = parseJsonRecord(original.parsed);
              change(value);
              replace(engine.run_id, value);
              await Promise.resolve(expect(bridge.snapshot()).rejects.toThrow(/Session engine/));
              await Promise.resolve(expect(MastraSessionBridge.open(f.args)).rejects.toThrow(/Session engine/));
              expect(f.rows()).toEqual(rows);
            }
          } finally {
            database
              .query<never, SQLQueryBindings[]>('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
              .run(original.snapshot, engine.run_id);
          }

          expect(await bridge.snapshot()).toEqual(engine);
        };

        try {
          let engine = await resume(await bridge.start());

          if (!completed) {
            await rejects(engine, [
              (s) => {
                delete recordAt(s, 'context')['wave-0'];
              },
              (s) => {
                recordAt(recordAt(s, 'context'), 'wave-0').status = 'failed';
              },
              (s) => {
                const step = recordAt(recordAt(s, 'context'), 'wave-0');
                // SAFETY: the wave fixture always carries observations on both payload and output (digest round-trip pins it).
                recordAt(step, 'payload').observations = recordAt(step, 'output').observations as CanonicalJsonValue;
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
                s.result = recordAt(context, 'wave-1').payload;
                s.context = { input: context.input };
              },
            ]);
          } else {
            while (engine.status === 'suspended') engine = await resume(engine);
            expect(engine.status).toBe('success');
            await rejects(engine, [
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
            ]);
          }
        } finally {
          closeWorkspaceDatabaseWithAdmission(database);
          await bridge.close();
        }
      }, 'chain'),
    { timeout: 30_000 },
  );
}

test.each(['-journal', '-wal', '-shm'])(
  'first workflow database open preserves a contradictory %s sidecar',
  async (suffix) => {
    await withProducerFixtureCustody(async (f) => {
      const sidecar = f.enginePath + suffix;
      const foreign = Buffer.from('foreign SQLite sidecar');
      writeFileSync(sidecar, foreign, { flag: 'wx' });
      await expectRejection(MastraSessionBridge.open(f.args), /sidecar/i);
      expect(existsSync(f.enginePath)).toBe(false);
      expect(readFileSync(sidecar)).toEqual(foreign);
      const retained = f.rows();
      expect(parseJsonRecord(retained.at(-1)?.payload ?? '').status).toBe('commit_unknown');
      await expectRejection(MastraSessionBridge.open(f.args), /producer is pending or unknown/);
      expect(f.rows()).toEqual(retained);
      expect(readFileSync(sidecar)).toEqual(foreign);
    }, 'seed-sidecar' + suffix);
  },
  30_000,
);

for (const phase of [
  'before-seed',
  'before-init',
  'before-start',
  'before-resume',
  'before-journal',
  'before-settle',
]) {
  test(
    'session producer process termination retains UNKNOWN at ' + phase,
    async () => {
      const f = await producerFixture(phase),
        marker = path.join(f.args.repositoryRoot, 'producer-barrier');

      const script = path.join(f.args.repositoryRoot, 'producer-child.mjs');
      const source = (relative: string) => JSON.stringify(new URL(relative, import.meta.url).href);
      writeFileSync(
        script,
        `
      import {existsSync,writeFileSync} from 'node:fs';
      import {LibSQLStore} from ${JSON.stringify(new URL('../../node_modules/@mastra/libsql/dist/index.js', import.meta.url).href)};
      import {HostStateStore} from ${source('../../src/host-state.ts')};
      import {loadRuntimeConfig} from ${source('../../src/config/runtime-config.ts')};
      import {canonicalJsonDigest} from ${source('../../src/contracts/public-ingress.ts')};
      import {openConfiguredMastraSessionLedger, MastraSessionLedger} from ${source('../../src/orchestration/persistent-session-handoff.ts')};
      import {MastraSessionBridge} from ${source('../../src/orchestration/mastra-session-bridge.ts')};
      const args = ${JSON.stringify({ ...f.input, workspaceId: f.args.workspaceId })};
      args.config = loadRuntimeConfig(args.repositoryRoot);
      args.ledger = openConfiguredMastraSessionLedger(args.repositoryRoot);
      const pause = () => {writeFileSync(${JSON.stringify(marker)}, 'actual protected producer reached'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);};
      const phase = ${JSON.stringify(phase)};
      if (phase === 'before-seed' || phase === 'before-init') {
        const init = LibSQLStore.prototype.init;
        LibSQLStore.prototype.init = async function() {
          const placed = existsSync(${JSON.stringify(f.enginePath)});
          if (placed === (phase === 'before-init')) pause();
          return init.call(this);
        };
      }
      const bridge = await MastraSessionBridge.open(args);
      if (phase === 'before-start' || phase === 'before-resume') {
        const actual = HostStateStore.prototype.assertSessionProducerCurrent;
        HostStateStore.prototype.assertSessionProducerCurrent = function(handle) {
          actual.call(this, handle);
          const count = args.ledger.sessionProducerBinding().database.query("SELECT COUNT(*) AS count FROM agent_host_governance WHERE store_id='vida-session-producers' AND kind='operation'").get().count;
          if (count === (phase === 'before-start' ? 2 : 3)) pause();
        };
      }
      if (phase === 'before-journal') MastraSessionLedger.prototype.syncFromSessionProducer = function() {pause();};
      if (phase === 'before-settle') HostStateStore.prototype.settleSessionProducer = function() {pause();};
      const engine = await bridge.start();
      if (phase === 'before-resume') {
        let journal = args.ledger.resume('producer', 1);
        if (!journal) throw new Error('Child producer journal is missing before resume');
        journal = args.ledger.issueWave('producer', 1, journal.version);
        for (const item of journal.state.items) {
          const summary = 'Actual child fixture observation';
          journal = args.ledger.report('producer', 1, journal.version, {schema: 'VidaSessionObservation/v1', action_id: item.request.action_id,
            issue_id: item.issue_id, agent_id: 'child', tool_call_ref: 'local:producer/child', status: 'reported_complete', summary,
            output_digest: canonicalJsonDigest(summary), evidence_refs: ['local://fixture/child']});
        }
        await bridge.resume(engine.step_id, journal.state.items.map(item => item.observation));
      }
      throw new Error('Producer did not reach its actual barrier');
    `,
      );

      const child = spawn(process.execPath, ['--no-env-file', '--no-install', script], {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      let stdout = '',
        stderr = '',
        terminal = false,
        exitStatus: { code: number | null; signal: NodeJS.Signals | null } | null = null;

      child.stdout.on('data', (chunk) => {
        stdout += chunk;
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk;
      });

      const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
        child.once('error', reject);
        child.once('exit', (code, signal) => {
          terminal = true;
          const status = { code, signal };
          exitStatus = status;
          resolve(status);
        });
      });

      let caughtOutcome: unknown;
      let caughtFailure = false;

      try {
        const startedAt = Date.now(),
          deadline = startedAt + 12_000;

        for (;;) {
          if (existsSync(marker) || terminal || Date.now() >= deadline) break;

          await new Promise<void>((resolve) => setTimeout(resolve, 25));
        }

        if (!existsSync(marker))
          throw new Error(
            'Session producer child missed its barrier before the 12s deadline: ' +
              JSON.stringify({
                elapsed_ms: Date.now() - startedAt,
                child_exit: exitStatus,
                still_running: !terminal,
                stdout_tail: stdout.slice(-4000),
                stderr_tail: stderr.slice(-4000),
              }),
          );

        if (phase === 'before-seed') expect(existsSync(f.enginePath)).toBe(false);

        if (phase === 'before-init') {
          const image = new Database(f.enginePath, { readonly: true });

          try {
            expect(image.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
            expect(
              image.query("SELECT name FROM sqlite_schema WHERE name = 'mastra_workflow_snapshot'").values(),
            ).toEqual([['mastra_workflow_snapshot']]);
          } finally {
            image.close(true);
          }
        }

        const retained = f.rows();
        expect(parseJsonRecord(retained.at(-1)?.payload ?? '').status).toBe('commit_unknown');
        await Promise.resolve(
          expect(MastraSessionBridge.open(f.args)).rejects.toThrow(/producer is pending or unknown/),
        );
        const journal = f.ledger.resume('producer', 1);

        if (
          phase === 'before-seed' ||
          phase === 'before-init' ||
          phase === 'before-start' ||
          phase === 'before-journal'
        )
          expect(journal).toBeNull();
        else expect(journal).not.toBeNull();

        if (journal?.state.step_id)
          expect(() => f.ledger.issueWave('producer', 1, journal.version)).toThrow(/producer is pending or unknown/);
        const bound = f.ledger.sessionProducerBinding();

        const maintenance = new HostStateStore(
          bound.database,
          f.args.workspaceId,
          undefined,
          undefined,
          undefined,
          maintenanceVerifier,
          f.args.repositoryRoot,
        );

        expect(() => maintenance.acquireMaintenanceFence(maintenanceBinding())).toThrow(
          /producer is pending or unknown/,
        );
        expect(f.rows()).toEqual(retained);
        child.kill();
        await exited;
        expect(terminal).toBe(true);
        const restarted = openConfiguredMastraSessionLedger(f.args.repositoryRoot);
        handles.push(restarted.sessionProducerBinding().database);
        await Promise.resolve(
          expect(MastraSessionBridge.open({ ...f.args, ledger: restarted })).rejects.toThrow(
            /producer is pending or unknown/,
          ),
        );
        expect(f.rows()).toEqual(retained);

        if (phase === 'before-journal') {
          expect(existsSync(f.enginePath)).toBe(true);
          expect(restarted.resume('producer', 1)).toBeNull();
        }

        if (phase === 'before-settle') expect(requiredSessionJournal(restarted).state.step_id).toBe('wave-0');
        expect(() =>
          restarted.hostState.assertSessionProducerCurrent({
            operation: validateHostOperationReservation(parseJsonRecord(retained.at(-1)?.payload ?? '')),
          }),
        ).toThrow(/foreign/);
      } catch (error) {
        caughtFailure = true;
        caughtOutcome = error;
      } finally {
        if (!terminal) {
          child.kill();
          await exited;
        }

        if (!terminal) {
          producerRoots.splice(producerRoots.indexOf(f.args.repositoryRoot), 1);
        }
      }

      if (!terminal) throw new Error('Producer child outcome unknown; fixture retained: ' + f.args.repositoryRoot);

      if (caughtFailure) {
        failedProducerRoots.add(f.args.repositoryRoot);
        throw caughtOutcome;
      }
    },
    { timeout: 30_000 },
  );
}