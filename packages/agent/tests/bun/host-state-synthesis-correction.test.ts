import { expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { rm } from 'node:fs/promises';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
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
  registerHostStateFixtureHooks,
  requiredValue,
  type PresentHostSnapshot,
} from '../helpers/host-state-test-shared.ts';
import { prepareNativeUnnormalizedSynthesis } from '../helpers/native-synthesis-correction-fixture.ts';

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
      const prepared = await prepareNativeUnnormalizedSynthesis(current);
      const host = initialSourceHostStore(current);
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

test('native synthesis correction fixture suspends the completed research item under its correction pointer', async () => {
  await withSynthesisStage(async (stage) => {
    runSynthesisSuspension(stage);
  });
}, 20_000);

test('native synthesis correction applies the observed correction and resumes under a stale-digest-denied rebind request', async () => {
  await withSynthesisStage(async (stage) => {
    const suspension = runSynthesisSuspension(stage);
    const plan = buildCorrectionPlan(stage, suspension);
    const resumed = runCorrectionAndResume(stage, suspension, plan);
    const rebind = prepareSynthesisRebind(stage, suspension, plan, resumed);

    await runSynthesisRebindDenial(stage, plan, rebind);
  });
}, 20_000);

test('native synthesis correction runtime rebind preserves admitted research and exact corrected history', async () => {
  await withSynthesisStage(async (stage) => {
    const suspension = runSynthesisSuspension(stage);
    const plan = buildCorrectionPlan(stage, suspension);
    const resumed = runCorrectionAndResume(stage, suspension, plan);
    const rebind = prepareSynthesisRebind(stage, suspension, plan, resumed);

    await runSynthesisRebindDenial(stage, plan, rebind);
    await runSynthesisRebindCommit(stage, plan, resumed, rebind);
  });
}, 20_000);
