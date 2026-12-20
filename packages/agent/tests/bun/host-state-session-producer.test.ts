// Session-producer cluster split from the host-state suite (lane B-E20bz131).
// Fixture lifecycle state mirrors host-state.test.ts via registerHostStateFixtureHooks.
import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { validateHostOperationReservation } from '../../src/governance/edictum-boundary.ts';
import {
  MastraSessionBridge,
  sessionBridgeDatabasePath,
  sessionBridgeRunId,
} from '../../src/orchestration/mastra-session-bridge.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { expectRejection } from '../helpers/expect-rejection.ts';
import { withInitialSourceCleanup } from '../helpers/initial-source-work-fixture.ts';
import {
  awaitProducerBarrier,
  expectBeforeInitEngineImage,
  releaseProducerChildFixture,
  startProducerChildForPhase,
  stopProducerChild,
} from '../helpers/session-producer-child-fixture.ts';
import {
  admitConflictingProducerWork,
  advanceProducerConfigRevision,
  captureLedgerResumeReads,
  completedWaveChainMutations,
  expectMechanicalProducerDenial,
  noWorkProducerInput,
  persistedEngineSnapshot,
  producerMaintenanceHost,
  registerSessionProducerFixtureHooks,
  rejectsWaveChainMutations,
  replaceEngineSnapshot,
  reportProducerObservations,
  requiredSessionJournal,
  restoreEngineSnapshot,
  restartProducerLedger,
  resumeWaveChain,
  suspendedWaveChainMutations,
} from '../helpers/session-producer-fixture.ts';
import {
  clone,
  firstOf,
  failedProducerRoots,
  invokeUnknownFunction,
  maintenanceBinding,
  parseJsonRecord,
  producerFixture,
  recordAt,
  requiredValue,
  setFixtureField,
  withProducerFixtureCustody,
  type ProducerInput,
} from '../helpers/host-state-test-shared.ts';

registerSessionProducerFixtureHooks();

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
  const reads = captureLedgerResumeReads(f);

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

    const acquisitionReads = reads.count();
    reads.reset();
    f.ledger.hostState.settleSessionProducer(handle, null);
    const settlementReads = reads.count();
    expect([acquisitionReads, settlementReads]).toEqual([1, 1]);
    expect(f.rows()).toHaveLength(1);
    expect(parseJsonRecord(firstOf(f.rows(), 'settled producer operation').payload).status).toBe('applied');
    expect(existsSync(f.enginePath)).toBe(false);
  } finally {
    reads.restore();
  }
});

test('session producer mechanical no-work rejects an admitted lifecycle Work without reservation or state changes', async () => {
  await withProducerFixtureCustody((f) => {
    const snapshot = admitConflictingProducerWork(f);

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

  advanceProducerConfigRevision(f);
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
          const journal = requiredSessionJournal(f.ledger);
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
          const observations = reportProducerObservations(f);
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
    const maintenance = producerMaintenanceHost(f);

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
        const original = persistedEngineSnapshot(persisted, engine.run_id);

        if (!original) throw new Error('persisted Mastra workflow fixture is missing');
        const stepId = requiredValue(engine.step_id, 'persisted fixture step id');

        for (const executionPath of [[-1], [999], [0, 0]]) {
          const substituted = parseJsonRecord(original.parsed);
          setFixtureField(recordAt(substituted, 'suspendedPaths'), stepId, executionPath);
          replaceEngineSnapshot(persisted, engine.run_id, substituted);
          await Promise.resolve(expect(bridge.snapshot()).rejects.toThrow(/execution path|suspended path/));
          await Promise.resolve(
            expect(MastraSessionBridge.open(f.args)).rejects.toThrow(/execution path|suspended path/),
          );
          expect(f.rows()).toEqual(before);
        }

        restoreEngineSnapshot(persisted, engine.run_id, original.snapshot);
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
        const db = new Database(f.enginePath, { strict: true });

        try {
          let engine = await resumeWaveChain(f, bridge, await bridge.start());

          if (!completed) {
            await rejectsWaveChainMutations(f, bridge, db, engine, suspendedWaveChainMutations);
          } else {
            while (engine.status === 'suspended') engine = await resumeWaveChain(f, bridge, engine);
            expect(engine.status).toBe('success');
            await rejectsWaveChainMutations(f, bridge, db, engine, completedWaveChainMutations);
          }
        } finally {
          closeWorkspaceDatabaseWithAdmission(db);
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
      const f = await producerFixture(phase);
      const { marker, proc } = startProducerChildForPhase(f, phase);
      let caughtOutcome: unknown;
      let caughtFailure = false;

      try {
        await awaitProducerBarrier(marker, proc);

        if (phase === 'before-seed') expect(existsSync(f.enginePath)).toBe(false);

        if (phase === 'before-init') expectBeforeInitEngineImage(f);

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

        const maintenance = producerMaintenanceHost(f);
        expect(() => maintenance.acquireMaintenanceFence(maintenanceBinding())).toThrow(
          /producer is pending or unknown/,
        );
        expect(f.rows()).toEqual(retained);
        await stopProducerChild(proc);
        expect(proc.terminal()).toBe(true);
        const restarted = restartProducerLedger(f);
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
        await releaseProducerChildFixture(proc, f);
      }

      if (!proc.terminal())
        throw new Error('Producer child outcome unknown; fixture retained: ' + f.args.repositoryRoot);

      if (caughtFailure) {
        failedProducerRoots.add(f.args.repositoryRoot);
        throw caughtOutcome;
      }
    },
    { timeout: 30_000 },
  );
}
