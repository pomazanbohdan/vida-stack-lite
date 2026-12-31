import { writeFixtureLedger } from '../helpers/ledger-rollover-fixture.ts';
import { existsSync, readFileSync } from 'node:fs';
import { expect, test } from 'bun:test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { issueObservedResearchActivation } from '../../src/orchestration/observed-research-activation.ts';
import { admittedResearchResultsForSynthesis } from '../../src/orchestration/observed-synthesis-result.ts';
import { HostStateStore, type RuntimeCodeRebindRequest } from '../../src/host-state.ts';
import type { SynthesisObservationCorrectionPlan } from '../../src/orchestration/persistent-session-handoff.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { runtimeCodeRebindVerifier } from '../helpers/continuation-fixture.ts';
import { expectRejection } from '../helpers/expect-rejection.ts';
import {
  createInitialSourceWorkFixture,
  hostDatabase as initialSourceHostDatabase,
  hostLedger as initialSourceHostLedger,
  hostStore as initialSourceHostStore,
  withInitialSourceCleanup,
  type InitialWorkFixture,
} from '../helpers/initial-source-work-fixture.ts';
import {
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  requiredValue,
  type PresentHostSnapshot,
} from '../helpers/host-state-test-shared.ts';
import { prepareNativeUnnormalizedSynthesis } from '../helpers/native-synthesis-correction-fixture.ts';

function checkReplacementReserve(
  current: InitialWorkFixture,
  input: Parameters<typeof issueObservedResearchActivation>[0],
) {
  const { journal, actionId, ledger, identity } = input;
  const db = initialSourceHostDatabase(current);
  const active = presentSnapshot(initialSourceHostStore(current).readHostStateSnapshot(identity)).ledger;
  const item = requiredValue(journal.state.items[0], 'synthesis action');
  const { research_activation: activation, ...issued } = item;
  const { use, plan } = requiredValue(activation, 'planned activation');
  const state = { ...journal.state, research_wave_exposure: 'possible', items: [issued] };
  const version = { ...journal.version, digest: canonicalJsonDigest(state) };
  const key = [journal.state.workspace_id, identity.work_id] as const;

  const restore = db.query(
    'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
  );

  // A replacement retains exposure and its issue, but has no activation until instructions are reserved again.
  expect(restore.run(version.revision, canonicalJson(state), version.digest, ...key).changes).toBe(1);
  const activate = () => ledger.reserveResearchActivation(identity.work_id, 1, version, actionId, use, plan);

  try {
    writeFixtureLedger(db, { ...active, revision: Number.MAX_SAFE_INTEGER - 2 });
    const before = ledger.resume(identity.work_id, 1);
    expect(activate).toThrow(/release revision capacity/);
    expect(ledger.resume(identity.work_id, 1)).toEqual(before);
    writeFixtureLedger(db, { ...active, revision: Number.MAX_SAFE_INTEGER - 3 });
    expect(activate().state.items[0]?.research_activation).toEqual(activation);
  } finally {
    writeFixtureLedger(db, active);
    restore.run(journal.version.revision, canonicalJson(journal.state), journal.version.digest, ...key);
  }
}

async function inspectSynthesisActivation(input: Parameters<typeof issueObservedResearchActivation>[0]) {
  const { journal, actionId } = input;
  const item = journal.state.items.find((entry) => entry.request.action_id === actionId);
  const activation = requiredValue(item?.research_activation, 'Issued synthesis activation');
  const replay = await issueObservedResearchActivation(input);
  expect(replay.use).toEqual(activation.use);
  expect(replay.journal).toBe(journal);

  const { digest: _use, ...body } = { ...activation.use, lane: 'researcher' };
  const use = { ...body, digest: canonicalJsonDigest(body) };
  const file = path.join(input.repositoryRoot, activation.plan.history_path);
  const original = await readFile(file, 'utf8');
  const history = original.replace(canonicalJson(activation.use), () => canonicalJson(use));
  expect(history).not.toBe(original);

  const { digest: _plan, ...planBody } = {
    ...activation.plan,
    use_digest: use.digest,
    history_sha256: createHash('sha256').update(history).digest('hex'),
  };

  const plan = { ...planBody, digest: canonicalJsonDigest(planBody) };

  const items = journal.state.items.map((entry) =>
    entry === item ? { ...entry, research_activation: { ...activation, use, plan } } : entry,
  );

  const changed = { ...journal, state: { ...journal.state, items } };

  try {
    await writeFile(file, history);
    await expect(issueObservedResearchActivation({ ...input, journal: changed })).rejects.toThrow('activation profile');
  } finally {
    await writeFile(file, original);
  }
}

type SynthesisStage = {
  current: InitialWorkFixture;
  prepared: Awaited<ReturnType<typeof prepareNativeUnnormalizedSynthesis>>;
  host: ReturnType<typeof initialSourceHostStore>;
  ledger: ReturnType<typeof initialSourceHostLedger>;
  admitted: NonNullable<InitialWorkFixture['input']>;
  before: PresentHostSnapshot;
};

async function withSynthesisStage(run: (stage: SynthesisStage) => Promise<void> | void) {
  const deadline = performance.now() + 20_000;
  let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  let ownedRoot: string | undefined;
  let completed = false;

  await withInitialSourceCleanup(
    async () => {
      const current = await createInitialSourceWorkFixture({
        cooperativeSynthesis: true,
        researchSynthesis: true,
        onRoot: (root) => {
          ownedRoot = root;
          console.info('Native synthesis correction Host fixture root: ' + root);
        },
      });

      fixture = current;
      const host = initialSourceHostStore(current);

      const prepared = await prepareNativeUnnormalizedSynthesis(current, {
        async inspectSynthesisActivation(input) {
          checkReplacementReserve(current, input);
          await inspectSynthesisActivation(input);
        },
        async inspectResearchWrite(record, plan) {
          const db = initialSourceHostDatabase(current);
          const ledger = presentSnapshot(host.readHostStateSnapshot(current.identity)).ledger;

          const files = () =>
            [plan.record_path, plan.changelog_path].map((relative) => {
              const file = path.join(current.root, relative);

              return existsSync(file) ? readFileSync(file) : null;
            });

          const before = files();
          writeFixtureLedger(db, { ...ledger, revision: Number.MAX_SAFE_INTEGER - 2 });

          try {
            await expectRejection(record(), /release revision capacity/);
            expect(files()).toEqual(before);
            writeFixtureLedger(db, { ...ledger, revision: Number.MAX_SAFE_INTEGER - 3 });
            expect((await record()).replay).toBe(false);
            const published = files();
            writeFixtureLedger(db, { ...ledger, revision: Number.MAX_SAFE_INTEGER - 2 });
            expect((await record()).replay).toBe(true);
            expect(files()).toEqual(published);
          } finally {
            writeFixtureLedger(db, ledger);
          }
        },
        async inspectResearchReplay(replay) {
          const prior = host.readHostStateSnapshot(current.identity);
          await replay();
          expect(host.readHostStateSnapshot(current.identity)).toEqual(prior);
        },
      });

      const ledger = initialSourceHostLedger(current);
      const admitted = requiredValue(current.input, 'Native synthesis admission');
      const before = presentSnapshot(host.readHostStateSnapshot(current.identity));
      expect(prepared.journal.state.completed).toHaveLength(1);
      expect(prepared.originalItem.research_activation).toBeDefined();
      expect(prepared.originalItem.research_normalization).toBeUndefined();
      expect(before.work.artifacts.filter((artifact) => artifact.schema === 'ResearchResult/v1')).toHaveLength(1);
      expect(before.work.artifacts.filter((artifact) => artifact.schema === 'ResearchSynthesis/v1')).toEqual([]);

      await run({ current, prepared, host, ledger, admitted, before });
      expect(performance.now()).toBeLessThan(deadline);
      completed = true;
    },
    async () => {
      if (fixture) await fixture.close();

      if (ownedRoot) {
        if (completed && performance.now() < deadline) await rm(ownedRoot, { recursive: true, force: true });
        else console.error('Retained native synthesis correction Host fixture: ' + ownedRoot);
      }
    },
    'Native synthesis correction Host fixture',
  );
}

function checkResearchBinding({ current, prepared, before }: SynthesisStage) {
  const work = before.work;

  const read = (binding: typeof work.binding) =>
    admittedResearchResultsForSynthesis({
      repositoryRoot: current.root,
      config: current.config,
      journal: prepared.journal,
      work: { ...work, binding },
      workflowId: work.binding.workflow_id,
    });

  expect(read(work.binding)).toEqual(prepared.predecessors);

  for (const change of [
    { lifecycle_work_id: work.binding.lifecycle_work_id + '-other' },
    { work_source_revision: canonicalJsonDigest('different source') },
    { scope_id: work.binding.scope_id + '-other' },
    { ac_ids: [...work.binding.ac_ids, 'AC-other'] },
  ])
    expect(() => read({ ...work.binding, ...change })).toThrow('admitted predecessor is foreign or stale');
}

function runSynthesisSuspension(stage: SynthesisStage) {
  const { current, host, prepared, admitted, before } = stage;

  const correctionPointer = 'fixture:correct-native-synthesis-observation';
  suspendLocalWork({
    store: host,
    identity: current.identity,
    journal: prepared.journal,
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    nativeSessionHandle: admitted.nativeSessionHandle,
    userRequestPointer: correctionPointer,
    requestIntent: 'linked_correction',
    config: current.config,
    documentationContext: {
      repository_root: current.root,
      repository_id: current.identity.repository_id,
      project_id: requiredValue(current.identity.project_ids[0], 'Synthesis project'),
      work_id: current.identity.work_id,
    },
  });
  const paused = presentSnapshot(host.readHostStateSnapshot(current.identity));
  expect(paused.work.execution.status).toBe('suspended');
  expect(paused.work.lease).toBeNull();

  return { correctionPointer, paused };
}

type SynthesisSuspension = ReturnType<typeof runSynthesisSuspension>;

function buildCorrectionPlan(stage: SynthesisStage, suspension: SynthesisSuspension) {
  const { current, host, prepared, admitted } = stage;
  const { paused, correctionPointer } = suspension;

  const body: Omit<SynthesisObservationCorrectionPlan, 'digest'> = {
    schema: 'VidaSynthesisObservationCorrectionPlan/v1',
    correction_id: 'fixture-native-synthesis-correction',
    actor: admitted.nativeSessionHandle,
    timestamp: new Date().toISOString(),
    workspace_id: host.workspaceId,
    repository_id: current.identity.repository_id,
    project_ids: current.identity.project_ids,
    integrations_digest: current.identity.integrations_digest,
    work_id: current.identity.work_id,
    attempt: 1,
    action_id: prepared.originalItem.request.action_id,
    prior_issue_id: requiredValue(prepared.originalItem.issue_id, 'Completed native synthesis issue'),
    native_session_handle: admitted.nativeSessionHandle,
    owner_correction_pointer: correctionPointer,
    config_digest: paused.work.binding.config_digest,
    source_digest: paused.work.binding.work_source_revision,
    predecessor_refs: prepared.catalog.result_refs,
    catalog_digest: canonicalJsonDigest(prepared.catalog),
    expected_work: paused.workVersion,
    expected_ledger: paused.ledgerVersion,
    expected_journal: prepared.journal.version,
    original_item: prepared.originalItem,
  };
  // Controlled correction plan input over actual admitted predecessor bytes;
  // this Host unit case does not qualify the CLI's provenance-collision planner.

  const correction = { ...body, digest: canonicalJsonDigest(body) };

  return { body, correction };
}

type SynthesisCorrectionPlan = ReturnType<typeof buildCorrectionPlan>;

function runCorrectionAndResume(stage: SynthesisStage, suspension: SynthesisSuspension, plan: SynthesisCorrectionPlan) {
  const { current, host, ledger, admitted, prepared } = stage;
  const { paused } = suspension;
  const { body, correction } = plan;

  const corrected = ledger.correctObservedSynthesis(correction);
  expect(corrected.state.items).toEqual([
    { request: prepared.originalItem.request, issue_id: null, observation: null },
  ]);
  expect(corrected.state.completed).toEqual(prepared.journal.state.completed);
  expect(ledger.synthesisCorrection(current.identity.work_id, 1, body.action_id)).toEqual(correction);
  expect(ledger.correctObservedSynthesis(correction)).toEqual(corrected);
  expect(host.readHostStateSnapshot(current.identity)).toEqual(paused);
  resumePausedLocalWork({
    store: host,
    ledger,
    identity: current.identity,
    attempt: 1,
    expectedWork: paused.workVersion,
    expectedLedger: paused.ledgerVersion,
    expectedJournal: corrected.version,
    nativeSessionHandle: admitted.nativeSessionHandle,
    configDigest: body.config_digest,
    sourceDigest: body.source_digest,
  });
  const active = presentSnapshot(host.readHostStateSnapshot(current.identity));

  const approvals = active.work.lifecycle.references.filter(
    (reference) => reference.kind === 'execution_approval' && reference.disposition === 'current',
  );

  expect(approvals).toHaveLength(1);

  return { corrected, active, approvals };
}

type SynthesisCorrectionResume = ReturnType<typeof runCorrectionAndResume>;

function prepareSynthesisRebind(
  stage: SynthesisStage,
  suspension: SynthesisSuspension,
  plan: SynthesisCorrectionPlan,
  resumed: SynthesisCorrectionResume,
) {
  const { current, host, admitted } = stage;
  const { correctionPointer } = suspension;
  const { body, correction } = plan;
  const { corrected, active } = resumed;

  const principal = 'fixture:native-synthesis-runtime-rebind';

  const verifier = runtimeCodeRebindVerifier(principal, (request) => ({
    owner_correction_pointer: request.synthesisCorrection!.ownerCorrectionPointer,
    synthesis_correction_digest: request.synthesisCorrection!.correctionDigest,
  }));

  const db = initialSourceHostDatabase(current);

  const checked = new HostStateStore(
    db,
    host.workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    current.root,
    verifier,
  );

  const request: RuntimeCodeRebindRequest = {
    identity: current.identity,
    attempt: 1,
    actionId: body.action_id,
    issueId: body.prior_issue_id,
    nativeSessionHandle: admitted.nativeSessionHandle,
    expectedWork: active.workVersion,
    expectedLedger: active.ledgerVersion,
    expectedJournal: corrected.version,
    expectedMaintenanceGeneration: active.maintenanceGeneration,
    oldRuntimeCodeDigest: active.work.binding.runtime_code_digest,
    newRuntimeCodeDigest: canonicalJsonDigest('fixture:corrected-synthesis-runtime'),
    forwardOperationId: 'fixture:corrected-synthesis-forward',
    parentManifestDigest: canonicalJsonDigest('fixture:corrected-synthesis-parent'),
    successorManifestDigest: canonicalJsonDigest('fixture:corrected-synthesis-successor'),
    synthesisCorrection: {
      correctionId: correction.correction_id,
      correctionDigest: correction.digest,
      ownerCorrectionPointer: correctionPointer,
    },
  };

  return { checked, db, request };
}

type SynthesisRebind = ReturnType<typeof prepareSynthesisRebind>;

async function runSynthesisRebindDenial(stage: SynthesisStage, plan: SynthesisCorrectionPlan, rebind: SynthesisRebind) {
  const { current, ledger } = stage;
  const { body, correction } = plan;
  const { checked, db, request } = rebind;

  const rowsBefore = readFixtureHostRows(db);
  await expectRejection(
    checked.rebindRuntimeCode({ ...request, issueId: request.issueId + '-foreign' }),
    'runtime-code rebind issued read-only action changed',
  );
  expect(readFixtureHostRows(db)).toEqual(rowsBefore);
  await expectRejection(
    checked.rebindRuntimeCode({
      ...request,
      synthesisCorrection: {
        ...requiredValue(request.synthesisCorrection, 'Synthesis correction request'),
        correctionDigest: '0'.repeat(64),
      },
    }),
    'runtime-code rebind issued read-only action changed',
  );
  expect(readFixtureHostRows(db)).toEqual(rowsBefore);
  expect(ledger.synthesisCorrection(current.identity.work_id, 1, body.action_id)).toEqual(correction);
}

async function runSynthesisRebindCommit(
  stage: SynthesisStage,
  plan: SynthesisCorrectionPlan,
  resumed: SynthesisCorrectionResume,
  rebind: SynthesisRebind,
) {
  const { current, ledger } = stage;
  const { body, correction } = plan;
  const { corrected, active, approvals } = resumed;
  const { checked, db, request } = rebind;

  const rebound = presentSnapshot(await checked.rebindRuntimeCode(request));
  expect(rebound.work.binding).toEqual({
    ...active.work.binding,
    runtime_code_digest: request.newRuntimeCodeDigest,
    runtime_source_revision: request.newRuntimeCodeDigest,
  });
  expect(rebound.work.execution).toEqual(active.work.execution);
  expect(rebound.work.artifacts).toEqual(active.work.artifacts);
  expect(rebound.work.lease).toEqual(active.work.lease);
  expect(rebound.ledger).toEqual(active.ledger);
  expect(rebound.work.lifecycle.phase).toBe(active.work.lifecycle.phase);
  expect(
    rebound.work.lifecycle.references.filter(
      (reference) => reference.kind === 'execution_approval' && reference.disposition === 'current',
    ),
  ).toEqual([]);
  expect(checked.readWorkSessionJournal(current.identity)).toEqual({
    attempt: 1,
    state: corrected.state,
    version: corrected.version,
  });
  expect(ledger.synthesisCorrection(current.identity.work_id, 1, body.action_id)).toEqual(correction);

  const row = requiredValue(
    db
      .query<{ payload: string; digest: string }, []>('SELECT payload,digest FROM agent_host_runtime_code_rebind')
      .get(),
    'Synthesis runtime rebind receipt',
  );

  const receipt = parseJsonRecord(row.payload);
  expect(canonicalJsonDigest(receipt)).toBe(row.digest);
  expect(receipt).toMatchObject({
    request,
    synthesis_correction_digest: correction.digest,
    retired_execution_approval_ids: approvals.map((reference) => reference.record_id),
    binding_history: { original_work: active.work, original_journal: corrected.state },
  });
  await expectRejection(checked.rebindRuntimeCode(request), 'state compare-and-swap conflict');
  expect(checked.readHostStateSnapshot(current.identity)).toEqual(rebound);
}

test('native synthesis correction runtime rebind preserves admitted research and exact corrected history', async () => {
  await withSynthesisStage(async (stage) => {
    checkResearchBinding(stage);
    const suspension = runSynthesisSuspension(stage);
    const plan = buildCorrectionPlan(stage, suspension);
    const resumed = runCorrectionAndResume(stage, suspension, plan);
    const rebind = prepareSynthesisRebind(stage, suspension, plan, resumed);

    await runSynthesisRebindDenial(stage, plan, rebind);
    await runSynthesisRebindCommit(stage, plan, resumed, rebind);
  });
}, 20_000);
