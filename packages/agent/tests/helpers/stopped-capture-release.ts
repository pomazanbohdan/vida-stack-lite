import { expectRejection } from './expect-rejection.ts';
import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { readAdmittedSessionIntake } from '../../src/orchestration/admitted-session-execution.ts';
import { sessionBridgeDatabasePath } from '../../src/orchestration/mastra-session-bridge.ts';
import { suspendLocalWork, suspendCompletedReadOnlyWork } from '../../src/orchestration/suspend-local-work.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { fixture, type FixtureOptions } from './stopped-capture-fixture.ts';
import {
  type CompleteHostSnapshot,
  type LedgerSnapshot,
  writeJson,
  publicRun,
  completeHost,
  currentJournal,
  required,
  at,
  isConfigModule,
  isSnapshotModule,
  isRunModule,
  jsonText,
  workflowReservation,
} from './stopped-capture-contracts.ts';
import { copiedRun, bundle, ensureContainedPackage, caseBudgetValue, markPhase } from './stopped-capture-custody.ts';

type ReleaseFixture = Awaited<ReturnType<typeof fixture>>;

type ReleaseCapture = ReturnType<ReleaseFixture['captureInput']>;

async function withReleaseFixture(options: FixtureOptions, exercise: (f: ReleaseFixture) => void | Promise<void>) {
  const f = await fixture(options);

  try {
    const pending = exercise(f);

    if (pending) await pending;
  } finally {
    await f.close();
  }
}

function unchangedCaptureState(f: ReleaseFixture) {
  const before = f.inspect();
  const ddl = f.ddl();

  return () => {
    expect(f.inspect()).toEqual(before);
    expect(f.ddl()).toEqual(ddl);
  };
}

function strictDriftCandidate(c: ReleaseCapture) {
  const candidate = c.operation.candidateSnapshot;

  if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw new Error('Strict drift fixture missing.');

  return candidate;
}

function prepareStrictDrift(f: ReleaseFixture) {
  const c = f.captureInput({ containedReviews: false, drift: true });
  const assertUnchanged = unchangedCaptureState(f);
  const candidate = strictDriftCandidate(c);

  return { c, candidate, assertUnchanged };
}

function captureStopped(f: ReleaseFixture, c: ReleaseCapture) {
  return f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
}

function expectCaptureRollback(f: ReleaseFixture, c: ReleaseCapture, message: string) {
  expect(() =>
    f.store.captureStoppedSourceObservation({
      ...c.operation,
      verifyCurrent: c.verifyCurrent,
      fault() {
        throw new Error(message);
      },
    }),
  ).toThrow(message);
}

function releaseArguments(
  f: ReleaseFixture,
  host: CompleteHostSnapshot,
  journal: LedgerSnapshot,
  userRequestPointer: string,
) {
  const request = {
      schema: 'CompletedReadonlyReleaseRequest/v1',
      workspace_id: f.workspace,
      identity: f.identity,
      attempt: 1,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: journal.version,
      nativeSessionHandle: f.input.nativeSessionHandle,
      userRequestPointer,
      requestIntent: 'linked_correction',
    },
    requestRef = '.agent/work/stopped/readonly-request.json';

  writeJson(f.root, requestRef, request);

  return (mode: 'inspect' | 'plan' | 'apply') => [
    '--release-completed-readonly',
    'true',
    '--mode',
    mode,
    '--project-root',
    f.root,
    '--request',
    requestRef,
  ];
}

function expectReadonlyRelease(
  f: ReleaseFixture,
  journal: LedgerSnapshot,
  result: Awaited<ReturnType<typeof publicRun>>,
) {
  expect(result).toMatchObject({
    status: 'completed_readonly_owner_released',
    rights_granted: false,
    canonical_acceptance: false,
    runtime_acceptance: false,
  });
  expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.execution.assignment_attempts).toEqual([]);
  expect(currentJournal(f.ledger, 'stopped', 1).state).toEqual(journal.state);
}

function stoppedSourceArgs(f: ReleaseFixture, c: ReleaseCapture, mode: 'inspect' | 'plan') {
  return ['--capture-stopped-source', 'true', '--mode', mode, '--project-root', f.root, '--request', c.requestRef];
}

const readonlyEgress = async () => {
  await withReleaseFixture({ writer: false }, (f) => {
    const host = completeHost(f.store.readHostStateSnapshot(f.identity));
    const journal = currentJournal(f.ledger, 'stopped', 1);
    const taskWorkflow = required(f.config.workflows.task_execution, 'Configured task execution workflow');

    const stage = taskWorkflow.stages.find(
      (entry) =>
        entry.id ===
        at(at(journal.state.completed, 0, 'Completed readonly wave').items, 0, 'Completed readonly item').request
          .stage_id,
    );

    if (!stage) throw new Error('Completed readonly stage is missing from the configured workflow.');
    const assignment = at(stage.assignments, 0, 'Readonly assignment');
    const profile = f.config.agents.profiles[assignment.profile];

    if (!profile) throw new Error('Configured readonly agent profile is missing.');
    expect(profile.mutation_scope).toBe('none');
    expect(profile.egress_policy).toBe('official_docs');
    expect(
      journal.state.items.every(
        (item) =>
          item.issue_id === null &&
          item.observation === null &&
          !item.host_reservation &&
          !item.research_activation &&
          !item.research_normalization,
      ),
    ).toBe(true);

    const args = releaseArguments(f, host, journal, 'synthetic-owner:release-readonly');
    expect(copiedRun(args('inspect')).status).toBe('readonly_release_inspected');
    expect(copiedRun(args('plan')).status).toBe('readonly_release_planned');
    expectReadonlyRelease(f, journal, copiedRun(args('apply')));
  });
};

const tolerateDrift = async () => {
  mkdirSync(path.join(bundle, '.tmp'), { recursive: true });

  const f = await fixture({ writer: false }),
    packageFixtureRoot = mkdtempSync(path.join(bundle, '.tmp', 'readonly-release-drift-')),
    packageRoot = path.join(packageFixtureRoot, 'vida-agent');

  try {
    mkdirSync(packageRoot);
    const excluded = ['node_modules', '.tmp', '.agent', 'coverage', '.pack-inspect'];

    for (const entry of readdirSync(bundle)) {
      if (!excluded.includes(entry))
        cpSync(path.join(bundle, entry), path.join(packageRoot, entry), { recursive: true });
    }

    const clonedRuntimeValue: unknown = await import(
      pathToFileURL(path.join(packageRoot, 'src/config/runtime-config.ts')).href
    );

    const clonedSnapshotsValue: unknown = await import(
      pathToFileURL(path.join(packageRoot, 'src/orchestration/scoped-source-snapshot.ts')).href
    );

    const clonedRunValue: unknown = await import(pathToFileURL(path.join(packageRoot, 'bin/run.ts')).href);

    if (!isConfigModule(clonedRuntimeValue)) throw new Error('Copied runtime module has no typed package accessor.');

    if (!isSnapshotModule(clonedSnapshotsValue)) throw new Error('Copied snapshot module has no source snapshotter.');

    if (!isRunModule(clonedRunValue)) throw new Error('Copied public run module has no run entrypoint.');
    const host = completeHost(f.store.readHostStateSnapshot(f.identity));
    const journal = currentJournal(f.ledger, 'stopped', 1);
    const runtimeCodePaths = readAdmittedSessionIntake(f.root, f.store, f.identity).runtime_code_paths;
    const sourceScope = required(journal.state.source_scope, 'Captured readonly source scope');
    const scopedPaths = sourceScope.entries.map((entry) => entry.path);

    const readPackage = () =>
      clonedSnapshotsValue.snapshotRuntimePackageSources(
        clonedRuntimeValue.runtimePackageAccess(),
        f.config.runtime.bundle,
        runtimeCodePaths,
      );

    const readProject = () => snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), scopedPaths);
    const beforePackage = readPackage();
    const beforeProject = readProject();
    expect(beforePackage.digest).toBe(host.work.binding.runtime_code_digest);
    expect(beforeProject.digest).toBe(sourceScope.digest);

    writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'Synthetic changed scoped source');
    writeFileSync(
      path.join(packageRoot, 'bin/run.ts'),
      Buffer.concat([
        readFileSync(path.join(packageRoot, 'bin/run.ts')),
        Buffer.from('\n// synthetic package drift\n'),
      ]),
    );

    const afterPackage = readPackage();
    const afterProject = readProject();

    expect(afterPackage.digest).not.toBe(beforePackage.digest);
    expect(afterProject.digest).not.toBe(beforeProject.digest);

    const args = releaseArguments(f, host, journal, 'synthetic-owner:release-readonly-after-drift');
    const cli = (mode: 'inspect' | 'plan' | 'apply') => publicRun(args(mode), clonedRunValue.run);

    expect((await cli('inspect')).status).toBe('readonly_release_inspected');
    expect((await cli('plan')).status).toBe('readonly_release_planned');
    expectReadonlyRelease(f, journal, await cli('apply'));
  } finally {
    await f.close();
    await rm(packageFixtureRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
};

const requireCompletion = async () => {
  for (const tamper of ['missing', 'null']) {
    await withReleaseFixture({ writer: false }, async (f) => {
      const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journal = currentJournal(f.ledger, 'stopped', 1),
        args = releaseArguments(f, host, journal, 'synthetic-owner:release-readonly-corrupt-engine');

      expect((await publicRun(args('inspect'))).status).toBe('readonly_release_inspected');
      const engine = new Database(sessionBridgeDatabasePath(f.root, f.config), { strict: true });

      try {
        const row = engine
          .query<{ snapshot: string }, [string]>(
            'SELECT json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?',
          )
          .get(required(host.work.execution.run_id, 'Stored workflow run'));

        if (!row) throw new Error('Stored workflow snapshot row is missing.');
        const snapshot: unknown = JSON.parse(row.snapshot);

        const waveIndex = at(
          at(journal.state.completed, 0, 'Completed readonly wave').items,
          0,
          'Completed readonly item',
        ).request.wave_index;

        if (!isRecord(snapshot) || !isRecord(snapshot.context)) throw new Error('Stored workflow snapshot is invalid.');
        const workflowContext = snapshot.context;
        const completedWave = workflowContext['wave-' + waveIndex];

        if (!isRecord(completedWave)) throw new Error('Stored completed wave is invalid.');
        expect(completedWave.status).toBe('success');

        if (tamper === 'missing') delete completedWave.resumePayload;
        else completedWave.resumePayload = null;
        engine
          .query('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
          .run(jsonText(snapshot), host.work.execution.run_id);
      } finally {
        engine.close();
      }

      const before = f.inspect();
      await expectRejection(publicRun(args('inspect')), 'Readonly release actual engine completion differs');

      const denied = ensureContainedPackage().run(args('inspect'), caseBudgetValue());

      expect(denied.status).toBe(1);
      expect(denied.payload).toMatchObject({
        schema: 'VidaAgentRunResult/v1',
        status: 'blocked',
        code: 'GAP-VIDA-RUN-EXECUTION-001',
      });
      expect(f.inspect()).toEqual(before);
    });
  }
};

const retryDisjoint = async () => {
  await withReleaseFixture({}, async (f) => {
    const c = f.captureInput();
    markPhase?.('stopped-capture:plan');
    c.cli('plan');
    markPhase?.('stopped-capture:apply');
    c.cli('apply');
    const settled = completeHost(f.store.readHostStateSnapshot(f.identity));
    await f.laterWriter('disjoint', 'disjoint.txt');
    markPhase?.('stopped-capture:disjoint-resume');
    expect(c.cli('resume').work_version).toEqual(settled.workVersion);
    const overlap = await f.laterWriter('overlap', 'AGENT.sidecar.md');
    const active = f.inspect();
    expect(() => captureStopped(f, c)).toThrow('newer scope grant');
    expect(f.inspect()).toEqual(active);

    const pendingJournal = currentJournal(f.ledger, 'overlap', 1),
      activeHost = completeHost(f.store.readHostStateSnapshot(overlap.identity));

    expect(() =>
      suspendLocalWork({
        store: f.store,
        identity: overlap.identity,
        journal: pendingJournal,
        expectedWork: activeHost.workVersion,
        expectedLedger: activeHost.ledgerVersion,
        nativeSessionHandle: overlap.input.nativeSessionHandle,
        userRequestPointer: 'synthetic-deny-unreported-overlap',
        requestIntent: 'linked_correction',
        documentationContext: {
          repository_root: f.root,
          repository_id: overlap.identity.repository_id,
          project_id: 'sample',
          work_id: 'overlap',
        },
        config: f.config,
      }),
    ).toThrow('source observation is not an authoritative completed host result');
    expect(f.inspect()).toEqual(active);

    const { completedJournal, host, observation, reservation, updatedScope } =
      f.completeAndReleaseOverlappingWriter(overlap);

    expect(completedJournal.state.items[0]?.observation).toEqual(observation);
    expect(
      host.work.execution.assignment_attempts.find(
        (attempt) => attempt.attempt_id === reservation.receipt.attempt.attempt_id,
      ),
    ).toMatchObject({
      attempt_id: reservation.receipt.attempt.attempt_id,
      status: 'completed',
      result: observation,
      result_digest: canonicalJsonDigest(observation),
    });
    const released = f.inspect();

    const originalCandidate = c.operation.candidateSnapshot.entries,
      liveCandidate = updatedScope.entries.map((entry) => ({
        path: entry.path,
        sha256: required(entry.sha256, 'Updated source digest'),
        size: required(entry.bytes, 'Updated source size'),
      }));

    expect(liveCandidate).not.toEqual(originalCandidate);

    let originalVerifierInvoked = false,
      originalVerifierCompleted = false;

    expect(() =>
      f.store.captureStoppedSourceObservation({
        ...c.operation,
        verifyCurrent: () => {
          originalVerifierInvoked = true;
          c.verifyCurrent();
          originalVerifierCompleted = true;
        },
      }),
    ).toThrow('expect(received).toEqual(expected)');
    expect(originalVerifierInvoked).toBe(true);
    expect(originalVerifierCompleted).toBe(false);
    expect(f.inspect()).toEqual(released);

    // This low-level verifier isolates the released-rights guard. It does not
    // establish original-candidate authorization or public-route acceptance.
    expect(() =>
      f.store.captureStoppedSourceObservation({
        ...c.operation,
        verifyCurrent: () => {
          expect(snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), ['AGENT.sidecar.md'])).toEqual(
            updatedScope,
          );
          expect(loadRuntimeConfig(f.root)).toEqual(f.config);
        },
      }),
    ).toThrow('newer scope grant');
    expect(f.inspect()).toEqual(released);
  });
};

const denyActive = async () => {
  await withReleaseFixture({}, (f) => {
    for (const uncertain of [false, true]) {
      if (uncertain) f.store.markWorkflowAttemptUncertain(workflowReservation(f.reservation).receipt);

      const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journal = currentJournal(f.ledger, 'stopped', 1),
        before = f.inspect();

      expect(() =>
        suspendCompletedReadOnlyWork({
          store: f.store,
          identity: f.identity,
          journal,
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          nativeSessionHandle: f.input.nativeSessionHandle,
          userRequestPointer: 'synthetic-readonly-denial',
          requestIntent: 'linked_correction',
          documentationContext: {
            repository_root: f.root,
            repository_id: f.identity.repository_id,
            project_id: 'sample',
            work_id: 'stopped',
          },
          config: f.config,
        }),
      ).toThrow('session journal has unfinished issued effects');
      expect(f.inspect()).toEqual(before);
    }
  });
};

export {
  readonlyEgress,
  tolerateDrift,
  requireCompletion,
  retryDisjoint,
  denyActive,
  withReleaseFixture,
  expectCaptureRollback,
  captureStopped,
  strictDriftCandidate,
  unchangedCaptureState,
  prepareStrictDrift,
  stoppedSourceArgs,
};
