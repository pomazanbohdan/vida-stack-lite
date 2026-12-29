import { expect, mock } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { loadRuntimeConfig, runtimeConfigDigest, runtimePackageCodePaths } from '../../src/config/runtime-config.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import {
  projectConfiguredFrontierContinuationAction,
  projectConfiguredPrewriterContinuationRequests,
  type DeliveredWorkContinuationRequest,
} from '../../src/orchestration/delivered-work-continuation.ts';
import { projectConfiguredRuntimeCodeAncestor } from '../../src/orchestration/failed-prewriter-transition.ts';
import { acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import { MastraSessionBridge, sessionBridgeRunId } from '../../src/orchestration/mastra-session-bridge.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { validateQualifiedRuntimeCodeContinuationReceipt } from '../../src/orchestration/qualified-runtime-code-continuation.ts';
import { compareScopedSourceSnapshots } from '../../src/orchestration/scoped-source-snapshot-comparison.ts';
import { readRetainedUnissuedSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import { HostStateStore, type HostStateSnapshot } from '../../src/host-state.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import type { TaskSourceBindingRequest } from '../../src/orchestration/task-source-binding.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.ts';
import { requestFixture as continuationRequestSeed } from './delivered-work-continuation-fixture.ts';
import { normalConfigEndpointProof } from './configured-frontier-host-fixture.ts';
import { runtimeCodeFixtureRequest } from './continuation-fixture.ts';
import { expectRejection } from './expect-rejection.ts';
import {
  acquireAndReleaseFixtureMaintenance,
  admitDisjointInitialSourcePeers,
  arrayAt,
  clone,
  completeReadonlyFixtureHostPreparation,
  expectTerminalHostResultMutationDenied,
  failedFinalHostCaseTimeoutMs,
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  recordAt,
  requiredValue,
  withTemporaryFixtureHostState,
  withTemporaryFixtureReceipt,
  type SessionLedgerSqlRow,
} from './host-state-test-shared.ts';
import {
  changeOneAcceptedDocument,
  createInitialSourceWorkFixture,
  hostBridge as initialSourceHostBridge,
  hostDatabase as initialSourceHostDatabase,
  hostLedger as initialSourceHostLedger,
  hostStore as initialSourceHostStore,
  currentJournal as initialSourceJournal,
  continuationState as initialSourceState,
  withInitialSourceCleanup,
  type InitialWorkFixture,
} from './initial-source-work-fixture.ts';
import { createPrewriterPreparationObservation, runSynthesisFixtureInProcess } from './public-prewriter-fixture.ts';
import { qualifiedRuntimeCodeEndpointFixture } from './qualified-runtime-code-fixture.ts';

interface LegacyFrontierResources {
  bridge?: MastraSessionBridge | undefined;
}

async function prepareLegacyFrontier(current: InitialWorkFixture) {
  const host = initialSourceHostStore(current);
  const admission = requiredValue(current.input, 'Genuine frontier admission');
  await bindControlledRuntimeInitialization(current.root, current.config, host);

  const prepared = await runSynthesisFixtureInProcess(
    {
      args: [],
      publicRun: () => {
        throw new Error('Native frontier fixture must not enter public CLI');
      },
      sync: () => initialSourceJournal(current),
      repositoryRoot: current.root,
      workId: current.identity.work_id,
      attempt: 1,
      work: requiredValue(host.readHostStateSnapshot(current.identity).work, 'Genuine admitted Work'),
    },
    {
      ledger: initialSourceHostLedger(current),
      bridge: initialSourceHostBridge(current),
      source: current.originalSource,
    },
  );

  return { admission, current, host, prepared };
}

type LegacyFrontierStage = Awaited<ReturnType<typeof prepareLegacyFrontier>> & {
  resources: LegacyFrontierResources;
};

export async function withLegacyFrontierStage(run: (stage: LegacyFrontierStage) => Promise<void> | void) {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  let f: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  let ownedRoot: string | undefined;
  let completed = false;
  const resources: LegacyFrontierResources = {};

  await withInitialSourceCleanup(
    async () => {
      const current = await createInitialSourceWorkFixture({
        legacyTaskFrontier: true,
        beforeAdmission: async ({ database, store, config }) => {
          await acquireAndReleaseFixtureMaintenance({ database, store, config });
          expect(store.readMaintenanceFence()?.status).toBe('released');
        },
        onRoot: (root) => {
          ownedRoot = root;
          console.info('Genuine legacy frontier Host fixture root: ' + root);
        },
      });

      f = current;
      const stage = { ...(await prepareLegacyFrontier(current)), resources };

      await run(stage);
      expect(performance.now()).toBeLessThan(deadline);
      completed = true;
    },
    async () => {
      await withInitialSourceCleanup(
        async () => {
          if (resources.bridge) await resources.bridge.close();
        },
        async () => {
          if (f) await f.close();
        },
        'Native continuation bridge cleanup',
      );

      if (ownedRoot) {
        if (completed && performance.now() < deadline) await rm(ownedRoot, { recursive: true, force: true });
        else console.error('Retained genuine legacy frontier Host fixture: ' + ownedRoot);
      }
    },
    'Genuine planned frontier Host fixture',
  );
}

export function prepareReadonlyPeers(stage: LegacyFrontierStage) {
  const { current } = stage;

  const readonlyPreparation = completeReadonlyFixtureHostPreparation(current);
  const peers = admitDisjointInitialSourcePeers(current);

  return { ...stage, peers, readonlyPreparation };
}

type LegacyFrontierPeers = ReturnType<typeof prepareReadonlyPeers>;

export function runTaskSourceInspect(stage: LegacyFrontierPeers) {
  const { admission, current, host } = stage;

  {
    const nativeBefore = initialSourceState(current);
    const db = initialSourceHostDatabase(current);
    const nativeRows = readFixtureHostRows(db);

    const project = loadProjectSetContext(
      current.root,
      current.config,
      current.identity.repository_id,
      current.identity.project_ids,
    );

    const request: TaskSourceBindingRequest = {
      schema: 'TaskSourceBindingRequest/v1',
      operation: 'inspect',
      operation_id: 'host-earlier-fifo-inspect',
      request_id: 'host-earlier-fifo-request',
      expected_host: {
        work: nativeBefore.workVersion,
        ledger: nativeBefore.ledgerVersion,
        journal: { attempt: 1, version: nativeBefore.journalVersion },
        maintenance_generation: nativeBefore.maintenanceGeneration,
      },
      work_id: current.identity.work_id,
      attempt: 1,
      thread_id: admission.nativeSessionHandle,
      repository_id: current.identity.repository_id,
      project_ids: current.identity.project_ids,
      canonical_host_root: current.root,
      config_digest: runtimeConfigDigest(current.config),
      project_context_digest: project.project_context_digest,
    };

    const sourceAuthorizationDigest = createHash('sha256')
      .update(readFileSync(path.join(current.root, current.sourceAuthorizationPath)))
      .digest('hex');

    const verifyCurrent: Parameters<HostStateStore['prepareTaskSourceBindingOperation']>[0]['verifyCurrent'] = ({
      work,
      ledger,
      journal,
    }) => {
      expect(work).toEqual(nativeBefore.work);
      expect(ledger).toEqual(nativeBefore.ledger);
      expect(journal).toEqual(nativeBefore.journal);

      return {
        source_authorization_sha256: sourceAuthorizationDigest,
        source_scope_digest: work.binding.work_source_revision,
      };
    };

    const input = { request, identity: current.identity, verifyCurrent };
    const preparation = host.prepareTaskSourceBindingOperation(input);
    expect(preparation.status).toBe('prepared');
    expect(host.prepareTaskSourceBindingOperation(input)).toEqual(preparation);
    expect(readFixtureHostRows(db)).toEqual(nativeRows);
    expect(host.inspectTaskSourceBindingOperation(input)).toEqual({ ...preparation, status: 'inspected' });
    expect(readFixtureHostRows(db)).toEqual(nativeRows);
  }
}

export function runFirstCodeContinuation(stage: LegacyFrontierPeers) {
  const { current, host } = stage;

  const codeOrigin = presentSnapshot(host.readHostStateSnapshot(current.identity));
  const codeJournal = initialSourceJournal(current);
  const codePaths = [...runtimePackageCodePaths(current.config.runtime.bundle)].sort();

  const firstCodeRequest = {
    ...runtimeCodeFixtureRequest(current.identity, codeOrigin, codeJournal, 'current'),
    oldRuntimeCodePaths: codePaths,
    currentRuntimeCodePaths: codePaths,
  };

  const firstCode = host.commitQualifiedRuntimeCodeContinuation(firstCodeRequest, qualifiedRuntimeCodeEndpointFixture);

  const betweenCodePreparation = completeReadonlyFixtureHostPreparation(current, 'fixture_readonly_between_code');
  const firstCodeState = presentSnapshot(host.readHostStateSnapshot(current.identity));
  expect(firstCode.prior_work).toEqual(codeOrigin.work);
  expect(Object.isFrozen(firstCode.prior_work)).toBe(true);
  expectTerminalHostResultMutationDenied(
    initialSourceHostDatabase(current),
    host,
    current.identity,
    firstCodeState.work,
    'qualified code terminal assignment history differs',
  );

  return {
    ...stage,
    betweenCodePreparation,
    codeJournal,
    codeOrigin,
    codePaths,
    firstCode,
    firstCodeRequest,
    firstCodeState,
  };
}

type LegacyFrontierFirstCode = ReturnType<typeof runFirstCodeContinuation>;

export function expectQualifiedPriorWorkMutationsDenied(firstCode: LegacyFrontierFirstCode['firstCode']) {
  const priorWorkRefusals: readonly ((receipt: Record<string, unknown>) => void)[] = [
    (receipt) => {
      receipt.prior_work = null;
    },
    (receipt) => {
      recordAt(receipt, 'prior_work').revision = 1;
    },
    (receipt) => {
      recordAt(recordAt(receipt, 'prior_work'), 'binding').config_digest = canonicalJsonDigest('foreign config');
    },
    (receipt) => {
      const prior = recordAt(receipt, 'prior_work');

      const attempt = requiredValue(
        arrayAt(recordAt(prior, 'execution'), 'assignment_attempts')[0],
        'Terminal attempt',
      );

      if (!isPlainRecord(attempt)) throw new Error('Terminal attempt fixture is malformed');
      attempt.status = 'uncertain';
      const request = recordAt(receipt, 'request');
      recordAt(request, 'expectedWork').digest = canonicalJsonDigest(prior);
      receipt.request_digest = canonicalJsonDigest(request);
    },
    (receipt) => {
      const prior = recordAt(receipt, 'prior_work');
      recordAt(prior, 'execution').assignment_attempts = [];
      const request = recordAt(receipt, 'request');
      recordAt(request, 'expectedWork').digest = canonicalJsonDigest(prior);
      receipt.request_digest = canonicalJsonDigest(request);
    },
    (receipt) => {
      const prior = recordAt(receipt, 'prior_work');
      recordAt(prior, 'binding').runtime_code_digest = canonicalJsonDigest('foreign old code');
      const request = recordAt(receipt, 'request');
      recordAt(request, 'expectedWork').digest = canonicalJsonDigest(prior);
      receipt.request_digest = canonicalJsonDigest(request);
    },
  ];

  for (const mutate of priorWorkRefusals) {
    const changed = parseJsonRecord(canonicalJson(firstCode));
    mutate(changed);
    expect(() => validateQualifiedRuntimeCodeContinuationReceipt(changed)).toThrow('qualified prior Work');
  }
}

export function runRestoredCodeContinuation(stage: LegacyFrontierFirstCode) {
  const {
    betweenCodePreparation,
    codeJournal,
    codeOrigin,
    codePaths,
    current,
    firstCodeRequest,
    firstCodeState,
    host,
    readonlyPreparation,
  } = stage;

  const restoredCodeRequest = {
    ...runtimeCodeFixtureRequest(current.identity, firstCodeState, codeJournal, 'current'),
    oldRuntimeCodePaths: codePaths,
    currentRuntimeCodePaths: codePaths,
    currentRuntimeCodeDigest: codeOrigin.work.binding.runtime_code_digest,
    oldManifestRef: firstCodeRequest.currentManifestRef,
    oldManifestDigest: firstCodeRequest.currentManifestDigest,
    oldInstallRef: firstCodeRequest.currentInstallRef,
    currentManifestRef: '.agent/work/fixture-code/restored-manifest.json',
    currentManifestDigest: canonicalJsonDigest('fixture-restored-manifest'),
    currentInstallRef: '.agent/work/fixture-code/restored-install.json',
    systemUpdateRef: '.agent/work/fixture-code/restored-install.json',
    systemUpdateOperationId: 'fixture-restored-runtime-code',
  };

  const restoredCode = host.commitQualifiedRuntimeCodeContinuation(
    restoredCodeRequest,
    qualifiedRuntimeCodeEndpointFixture,
  );

  expect(restoredCode.runtime_acceptance).toBe(false);
  expect(restoredCode.rights_granted).toBe(false);
  expect(initialSourceJournal(current)).toEqual(codeJournal);
  const executionOnly = presentSnapshot(host.readHostStateSnapshot(current.identity));
  expect(executionOnly.work.execution.assignment_attempts).toEqual([
    readonlyPreparation.attempt,
    betweenCodePreparation.attempt,
  ]);
  expect(executionOnly.work.binding).toEqual(codeOrigin.work.binding);
  expect(executionOnly.ledger).toEqual(codeOrigin.ledger);

  return { ...stage, executionOnly, restoredCode, restoredCodeRequest };
}

type LegacyFrontierRestored = ReturnType<typeof runRestoredCodeContinuation>;

function prepareWriterLeaseBaseline(stage: LegacyFrontierRestored) {
  const { admission, current, executionOnly, host, peers, prepared } = stage;

  acquireLocalSourceWriterLease({
    repositoryRoot: current.root,
    config: current.config,
    store: host,
    identity: current.identity,
    nativeSessionHandle: admission.nativeSessionHandle,
    stageId: 'develop_task',
    assignmentIndex: 0,
    expectedWork: executionOnly.workVersion,
    expectedLedger: executionOnly.ledgerVersion,
    expectedSessionJournal: { attempt: 1, version: prepared.version },
  });
  const before = presentSnapshot(host.readHostStateSnapshot(current.identity));

  const originalTicket = requiredValue(
    before.ledger.tickets.find((ticket) => ticket.ticket_id === before.work.lease?.ticket_id),
    'Genuine frontier Source ticket',
  );

  const queuedTicket = requiredValue(peers.queuedTicket, 'Genuine frontier queued peer ticket');
  expect(queuedTicket.sequence).toBeLessThan(originalTicket.sequence);
  expect(
    queuedTicket.exclusive_resources.some((resource) => originalTicket.exclusive_resources.includes(resource)),
  ).toBe(false);
  const journal = initialSourceJournal(current);
  expect(before.work.lifecycle.phase).toBe('INTAKE');
  expect(before.work.lifecycle.risk).toBe('low');
  expect(journal).toEqual(prepared);
  expect(journal.state.items).toHaveLength(1);
  expect(journal.state.items[0]).toMatchObject({
    request: { stage_id: 'develop_task', role: 'developer-orchestrator' },
    issue_id: null,
    observation: null,
  });
  const source = requiredValue(journal.state.source_scope, 'Genuine frontier Source');

  return { ...stage, before, journal, source };
}

type LegacyFrontierBaseline = ReturnType<typeof prepareWriterLeaseBaseline>;

function runEngineSuspension(stage: LegacyFrontierBaseline) {
  const { admission, before, current, host, journal, source } = stage;

  const engineBinding = {
    repositoryRoot: current.root,
    config: current.config,
    selection: admission.selection,
    context: { ...admission.context, scope_digest: source.digest },
    workflowId: before.work.binding.workflow_id,
    runId: requiredValue(before.work.execution.run_id, 'Genuine frontier run'),
  };

  const engine = readRetainedUnissuedSessionEngineSnapshot(engineBinding, {
    work: before.work,
    journal: journal.state,
  });

  suspendLocalWork({
    store: host,
    identity: current.identity,
    journal,
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    nativeSessionHandle: admission.nativeSessionHandle,
    userRequestPointer: 'fixture:planned-frontier-continuation',
    requestIntent: 'linked_correction',
    config: current.config,
    documentationContext: {
      repository_root: current.root,
      repository_id: current.identity.repository_id,
      project_id: 'sample',
      work_id: current.identity.work_id,
    },
  });
  const paused = presentSnapshot(host.readHostStateSnapshot(current.identity));
  expect(paused.work).toMatchObject({
    lifecycle: { phase: 'INTAKE' },
    execution: { status: 'suspended', phase: 'awaiting_followup' },
    lease: null,
  });
  expect(initialSourceJournal(current)).toEqual(journal);

  return { ...stage, engine, engineBinding, paused };
}

type LegacyFrontierSuspension = ReturnType<typeof runEngineSuspension>;

function runConfigEvolution(stage: LegacyFrontierSuspension) {
  const { before, current, source } = stage;

  const configPath = path.join(current.root, 'agent-runtime.config.v1.yaml');
  const configBytes = readFileSync(configPath, 'utf8');
  const targetBytes = current.currentConfigBytes;
  expect(targetBytes).not.toBe(configBytes);
  writeFileSync(configPath, targetBytes);
  const targetConfig = loadRuntimeConfig(current.root);
  const targetConfigDigest = runtimeConfigDigest(targetConfig);
  expect(targetConfigDigest).not.toBe(before.work.binding.config_digest);
  const evolvedSource = changeOneAcceptedDocument(current);
  const authorizedSourceChanges = compareScopedSourceSnapshots(source, evolvedSource);
  expect(authorizedSourceChanges.map((change) => change.path)).toEqual([current.documents[1]]);
  expect(evolvedSource.digest).not.toBe(source.digest);

  const project = loadProjectSetContext(
    current.root,
    targetConfig,
    current.identity.repository_id,
    current.identity.project_ids,
  );

  return { ...stage, authorizedSourceChanges, evolvedSource, project, targetConfig, targetConfigDigest };
}

type LegacyFrontierEvolution = ReturnType<typeof runConfigEvolution>;

function buildPlannedContinuationRequest(stage: LegacyFrontierEvolution) {
  const {
    admission,
    authorizedSourceChanges,
    current,
    engine,
    engineBinding,
    evolvedSource,
    host,
    journal,
    paused,
    project,
    targetConfig,
    targetConfigDigest,
  } = stage;

  const action = projectConfiguredFrontierContinuationAction({
    engine,
    journal: journal.state,
    targetConfigDigest,
    currentSourceScope: evolvedSource,
  });

  const requests = projectConfiguredPrewriterContinuationRequests({
    ...engineBinding,
    config: targetConfig,
    context: { ...engineBinding.context, scope_digest: evolvedSource.digest },
    engine,
    journal: journal.state,
    currentSourceScope: evolvedSource,
    lifecycleRisk: paused.work.lifecycle.risk,
  });

  expect(requests.map((item) => item.role)).toEqual(['source-planner']);

  const seed = continuationRequestSeed({
    priorConfigDigest: paused.work.binding.config_digest,
    targetConfigDigest,
    projectIds: current.identity.project_ids,
    workspaceId: host.workspaceId,
  });

  const unsigned: DeliveredWorkContinuationRequest = {
    ...seed,
    identity: current.identity,
    nativeSessionHandle: admission.nativeSessionHandle,
    expectedWork: paused.workVersion,
    expectedLedger: paused.ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: paused.maintenanceGeneration,
    priorRuntimeCodeDigest: paused.work.binding.runtime_code_digest,
    targetRuntimeCodeDigest: canonicalJsonDigest('fixture-only-current-runtime-endpoint'),
    targetSchemaDigest: paused.work.binding.schema_digest,
    targetProjectContextDigest: project.project_context_digest,
    currentSourceScope: evolvedSource,
    authorizedSourceChanges,
    action,
    originalRequestPointer: 'fixture:source-authorization',
  };
  // Only the external transition-verifier input is synthetic. Host/Journal/engine history is native.

  const request = { ...unsigned, sourceTransition: normalConfigEndpointProof(unsigned) };

  return { ...stage, action, request, requests, seed, unsigned };
}

type LegacyFrontierPlanned = ReturnType<typeof buildPlannedContinuationRequest>;

export async function checkConfiguredPlanAdmission({ current, host, admission, request }: LegacyFrontierPlanned) {
  const { runRuntimeCodeRebind } = await import('../../bin/runtime-code-rebind.ts');
  const directory = path.join(current.root, current.config.control.work_root, 'frontier-edge');
  mkdirSync(directory, { recursive: true });
  writeFileSync(path.join(directory, 'runtime-config-rebind-operation.v1.json'), '{}', { flag: 'wx' });

  const before = host.readWorkSessionSnapshot(current.identity, 1);

  const args = [
    '--kind',
    'runtime-code',
    '--basis',
    'configured-frontier-continuation',
    '--mode',
    'plan',
    '--project-root',
    current.root,
    '--repair-id',
    'frontier-admission',
    '--projects',
    'sample',
    '--work-id',
    current.identity.work_id,
    '--attempt',
    '1',
    '--actor',
    'fixture-owner',
    '--timestamp',
    '2026-10-08T00:00:00.000Z',
    '--source-transition-id',
    'frontier-edge',
    '--native-handle',
    admission.nativeSessionHandle,
    '--parent-manifest',
    'parent',
    '--successor-manifest',
    'successor',
    '--system-update',
    'update',
    '--source-correction',
    'source',
    '--owner-no-call-ref',
  ];

  await expectRejection(
    runRuntimeCodeRebind([...args, 'fixture:planned-frontier-continuation']),
    'original accepted human instruction, scope or owner binding differs',
  );
  await expectRejection(
    runRuntimeCodeRebind([...args, request.originalRequestPointer]),
    'frozen operation invalid or foreign',
  );
  expect(host.readWorkSessionSnapshot(current.identity, 1)).toEqual(before);
  expect(
    existsSync(path.join(current.root, '.agent/work/frontier-admission/delivered-work-continuation-plan.v1.json')),
  ).toBe(false);
}

export function prepareContinuationVerifier(stage: LegacyFrontierPlanned) {
  const { current, host } = stage;

  const principal = 'fixture:host-continuation-verifier';
  const db = initialSourceHostDatabase(current);
  // SAFETY: the holder starts unassigned by construction; verify assigns it before any dereference.
  const flags = { permitContinuation: false, removeJournalOnVerify: undefined as SessionLedgerSqlRow | undefined };

  const verify = mock((candidate: DeliveredWorkContinuationRequest, _state: HostStateSnapshot) => {
    if (!flags.permitContinuation) return null;

    if (flags.removeJournalOnVerify) {
      const row = flags.removeJournalOnVerify;
      flags.removeJournalOnVerify = undefined;
      expect(
        db
          .query(
            'DELETE FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND payload=? AND digest=?',
          )
          .run(row.workspace_id, row.work_id, row.attempt, row.revision, row.payload, row.digest).changes,
      ).toBe(1);
    }

    return {
      schema: 'VidaDeliveredWorkContinuationAuthorization/v1' as const,
      request_digest: canonicalJsonDigest(candidate),
      principal,
      transition_digest: candidate.sourceTransition.transition_digest,
      action_digest: canonicalJsonDigest(candidate.action),
    };
  });

  const store = new HostStateStore(
    db,
    host.workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    current.root,
    undefined,
    undefined,
    { principal, verify },
  );

  const persistedBefore = readFixtureHostRows(db);

  return { ...stage, db, flags, persistedBefore, principal, store, verify };
}

type LegacyFrontierVerifier = ReturnType<typeof prepareContinuationVerifier>;

export async function runContinuationDenialsAndRace(stage: LegacyFrontierVerifier) {
  const { current, db, flags, host, paused, persistedBefore, request, seed, store, verify } = stage;

  await expectRejection(
    store.continueDeliveredWork({
      ...request,
      expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 },
    }),
    'original unissued frontier Work, Journal or owner differs; denied at creation without any CAS write',
  );
  expect(verify).not.toHaveBeenCalled();
  expect(readFixtureHostRows(db)).toEqual(persistedBefore);

  const receiptTable = db.query(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_delivered_work_continuation'",
  );

  const receiptTableBefore = receiptTable.all();
  const closedDeliveryRequest = { ...request, sourceTransition: seed.sourceTransition };
  expect(closedDeliveryRequest.sourceTransition.status).toBe('closed_config_transition_proven');
  await expectRejection(
    store.continueDeliveredWork(closedDeliveryRequest),
    'continuation authorization fields are invalid',
  );
  expect(verify).toHaveBeenCalledTimes(1);
  expect(verify).toHaveBeenCalledWith(closedDeliveryRequest, paused);
  expect(readFixtureHostRows(db)).toEqual(persistedBefore);
  expect(receiptTable.all()).toEqual(receiptTableBefore);
  flags.permitContinuation = true;

  const removedJournal = requiredValue(
    persistedBefore.journal.find(
      (row) => row.workspace_id === host.workspaceId && row.work_id === current.identity.work_id && row.attempt === 1,
    ),
    'Verifier race original Journal',
  );

  const journalRow = () =>
    db
      .query<SessionLedgerSqlRow, [string, string, number]>(
        'SELECT * FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .get(removedJournal.workspace_id, removedJournal.work_id, removedJournal.attempt);

  let journalRaceFailure: { error: unknown } | undefined;

  try {
    flags.removeJournalOnVerify = removedJournal;
    await expectRejection(
      store.continueDeliveredWork(request),
      'original unissued frontier Work, Journal or owner differs; denied at creation without any CAS write',
    );
    expect(flags.removeJournalOnVerify).toBeUndefined();
    expect(verify).toHaveBeenCalledTimes(2);
    expect(db.inTransaction).toBe(false);
    expect(journalRow()).toBeNull();
    expect(readFixtureHostRows(db).host).toEqual(persistedBefore.host);
    expect(receiptTable.all()).toEqual(receiptTableBefore);
  } catch (error) {
    journalRaceFailure = { error };
    throw error;
  } finally {
    flags.removeJournalOnVerify = undefined;
    completeOwnedCleanup(
      [
        () => {
          if (journalRow() === null)
            expect(
              db
                .query(
                  'INSERT INTO agent_host_mastra_session_ledger (workspace_id,work_id,attempt,revision,payload,digest) SELECT ?,?,?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?)',
                )
                .run(
                  removedJournal.workspace_id,
                  removedJournal.work_id,
                  removedJournal.attempt,
                  removedJournal.revision,
                  removedJournal.payload,
                  removedJournal.digest,
                  removedJournal.workspace_id,
                  removedJournal.work_id,
                  removedJournal.attempt,
                ).changes,
            ).toBe(1);
          expect(journalRow()).toEqual(removedJournal);
          expect(readFixtureHostRows(db)).toEqual(persistedBefore);
        },
      ],
      journalRaceFailure,
    );
  }
}

export async function runHappyContinuation(stage: LegacyFrontierVerifier) {
  const { betweenCodePreparation, journal, paused, readonlyPreparation, request, store } = stage;

  const result = await store.continueDeliveredWork(request);
  expect(result.status).toBe('continued');
  expect(result.receipt.prior_work).toEqual(paused.work);
  expect(result.receipt.prior_ledger).toEqual(paused.ledger);
  expect(result.receipt.prior_journal).toEqual(journal.state);
  expect(result.snapshot.work?.execution.assignment_attempts).toEqual([
    readonlyPreparation.attempt,
    betweenCodePreparation.attempt,
  ]);

  return { ...stage, result };
}

type LegacyFrontierContinued = Awaited<ReturnType<typeof runHappyContinuation>>;

export function expectReceiptMutationProbes(stage: LegacyFrontierContinued) {
  const { current, db, host, result, store } = stage;

  withTemporaryFixtureReceipt(
    db,
    'agent_host_delivered_work_continuation',
    host.workspaceId,
    current.identity.work_id,
    (changed) => {
      recordAt(changed, 'prior_journal').source_scope = null;
    },
    () =>
      expect(() => store.readHostStateSnapshot(current.identity)).toThrow(
        'original, current or authorized Source scope is invalid',
      ),
  );
  expect(store.readHostStateSnapshot(current.identity)).toEqual(result.snapshot);
  withTemporaryFixtureReceipt(
    db,
    'agent_host_delivered_work_continuation',
    host.workspaceId,
    current.identity.work_id,
    (changed) => {
      const prior = recordAt(changed, 'prior_work');
      const successor = recordAt(changed, 'successor_work');

      for (const work of [prior, successor]) {
        const reference = arrayAt(recordAt(work, 'lifecycle'), 'references').find(
          (entry) => isPlainRecord(entry) && entry.kind === 'implementation_scope',
        );

        if (!isPlainRecord(reference)) throw new Error('Configured predecessor scope reference is missing');
        reference.artifact_schema = 'Evidence/v1';

        const intake = arrayAt(work, 'artifacts').find(
          (entry) => isPlainRecord(entry) && entry.artifact_id === 'local-session-intake',
        );

        if (!isPlainRecord(intake)) throw new Error('Configured predecessor intake artifact is missing');
        intake.artifact_id = 'foreign-local-session-intake';
      }

      const priorDigest = canonicalJsonDigest(prior);
      recordAt(changed, 'prior_work_version').digest = priorDigest;
      const request = recordAt(changed, 'request');
      recordAt(request, 'expectedWork').digest = priorDigest;
      recordAt(changed, 'work_version').digest = canonicalJsonDigest(successor);
      changed.request_digest = canonicalJsonDigest(request);
      // SAFETY: changed.request_digest was just assigned canonicalJsonDigest (a string) above.
      recordAt(changed, 'authorization').request_digest = changed.request_digest as CanonicalJsonValue;
    },
    () =>
      expect(() => store.readHostStateSnapshot(current.identity)).toThrow(
        'lifecycle artifact authority binding differs from current work',
      ),
  );
  expect(store.readHostStateSnapshot(current.identity)).toEqual(result.snapshot);
  expectTerminalHostResultMutationDenied(
    db,
    store,
    current.identity,
    requiredValue(result.snapshot.work, 'Configured-frontier successor Work'),
    'configured-frontier terminal assignment history differs',
  );
  expect(result.receipt).toMatchObject({
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  });
  expect(result.snapshot.work?.lifecycle.phase).toBe('INTAKE');
}

export function runLineageProjection(stage: LegacyFrontierContinued) {
  const {
    current,
    db,
    firstCode,
    journal,
    paused,
    request,
    requests,
    restoredCode,
    result,
    store,
    targetConfigDigest,
    verify,
  } = stage;

  const codeViewRows = readFixtureHostRows(db);

  const codeView = requiredValue(
    store.readConfiguredFrontierRecoveryView(current.identity, 1),
    'Configured lineage after produced code history',
  );

  expect(codeView.runtimeCodeContinuations).toEqual([firstCode, restoredCode]);
  expect(canonicalJson(codeView.original)).toBe(canonicalJson(result.receipt));
  expect(readFixtureHostRows(db)).toEqual(codeViewRows);

  const projected = projectConfiguredRuntimeCodeAncestor(
    requiredValue(result.snapshot.work, 'Configured code successor'),
    codeView.runtimeCodeContinuations,
    codeView.original,
  );

  expect(projected.binding).toEqual(codeView.original.successor_binding);

  const reversedHistory = [...requiredValue(codeView.runtimeCodeContinuations, 'Produced code history')].reverse();

  expect(() =>
    projectConfiguredRuntimeCodeAncestor(
      requiredValue(result.snapshot.work, 'Configured code successor'),
      reversedHistory,
      codeView.original,
    ),
  ).toThrow('configured code history order, owner or transition boundary differs');
  const foreignCode = clone(firstCode);
  foreignCode.request.nativeSessionHandle += '-foreign';
  foreignCode.request_digest = canonicalJsonDigest(foreignCode.request);
  expect(() =>
    projectConfiguredRuntimeCodeAncestor(
      requiredValue(result.snapshot.work, 'Configured code successor'),
      [foreignCode, restoredCode],
      codeView.original,
    ),
  ).toThrow('configured code history order, owner or transition boundary differs');
  expect(result.snapshot.work?.binding.config_digest).toBe(targetConfigDigest);
  expect(result.receipt.successor_journal.items).toEqual(
    requests.map((request) => ({ request, issue_id: null, observation: null })),
  );
  expect(result.receipt.successor_journal.completed).toEqual(journal.state.completed);
  expect(verify).toHaveBeenCalledTimes(3);
  expect(verify).toHaveBeenCalledWith(request, paused);
}

export async function runRetryAndLookup(stage: LegacyFrontierContinued) {
  const {
    admission,
    current,
    db,
    evolvedSource,
    host,
    paused,
    request,
    requests,
    result,
    store,
    targetConfig,
    verify,
  } = stage;

  const after = readFixtureHostRows(db);
  const retry = await store.continueDeliveredWork(request);
  expect(retry.status).toBe('already_continued');
  expect(retry.receipt).toEqual(result.receipt);
  expect(retry.action).toBeNull();
  expect(readFixtureHostRows(db)).toEqual(after);

  const lookup = requiredValue(
    store.readDeliveredWorkContinuation(current.identity, 1),
    'Native planned continuation lookup',
  );

  expect(lookup.items.map((item) => item.request)).toEqual([...requests]);
  expect(lookup.receipt).toEqual(result.receipt);
  expect(readFixtureHostRows(db)).toEqual(after);
  expect(verify).toHaveBeenCalledTimes(3);
  const continuationOwner = presentSnapshot(lookup.snapshot);
  const currentLedger = new MastraSessionLedger(db, host.workspaceId, targetConfig, current.root, store);

  const continuationJournal = requiredValue(
    currentLedger.resume(current.identity.work_id, 1),
    'Current configured continuation Journal',
  );

  expect(continuationJournal).toMatchObject(lookup.journal);
  withTemporaryFixtureHostState(
    db,
    () => {
      suspendLocalWork({
        store,
        identity: current.identity,
        journal: continuationJournal,
        expectedWork: continuationOwner.workVersion,
        expectedLedger: continuationOwner.ledgerVersion,
        expectedMaintenanceGeneration: continuationOwner.maintenanceGeneration,
        nativeSessionHandle: admission.nativeSessionHandle,
        userRequestPointer: 'fixture:continuation-lookup-after-suspension',
        requestIntent: 'linked_correction',
        config: targetConfig,
        documentationContext: {
          repository_root: current.root,
          repository_id: current.identity.repository_id,
          project_id: 'sample',
          work_id: current.identity.work_id,
        },
      });
    },
    () => {
      expect(store.readHostStateSnapshot(current.identity).work?.lease).toBeNull();
      expect(currentLedger.resume(current.identity.work_id, 1)).toEqual(continuationJournal);
      expect(store.readDeliveredWorkContinuationReceipt(current.identity, 1)).toEqual(result.receipt);
      expect(() => store.readDeliveredWorkContinuation(current.identity, 1)).toThrow(
        'delivered-work continuation original owner lease or FIFO position is no longer current',
      );
    },
  );
  expect(store.readDeliveredWorkContinuation(current.identity, 1)).toEqual(lookup);
  const continuationContext = { ...admission.context, scope_digest: evolvedSource.digest };
  expect(continuationOwner.work.execution.run_id).not.toBe(
    sessionBridgeRunId(host.workspaceId, continuationContext, paused.work.binding.workflow_id),
  );

  return { ...stage, continuationContext, continuationJournal, continuationOwner, currentLedger, lookup };
}

type LegacyFrontierLookup = Awaited<ReturnType<typeof runRetryAndLookup>>;

export async function runReviewerWave(stage: LegacyFrontierLookup) {
  const {
    admission,
    continuationContext,
    current,
    currentLedger,
    db,
    evolvedSource,
    host,
    journal,
    lookup,
    paused,
    peers,
    requests,
    resources,
    result,
    store,
    targetConfig,
  } = stage;

  resources.bridge = await MastraSessionBridge.open({
    repositoryRoot: current.root,
    config: targetConfig,
    ledger: currentLedger,
    projectIds: current.identity.project_ids,
    selection: admission.selection,
    context: continuationContext,
    workflowId: paused.work.binding.workflow_id,
    workspaceId: host.workspaceId,
    configuredFrontier: { identity: current.identity, attempt: 1 },
  });
  expect(currentLedger.resume(current.identity.work_id, 1)?.state).toEqual(result.receipt.successor_journal);
  expect(store.readHostStateSnapshot(current.identity)).toEqual(result.snapshot);
  const reviewerStep = requiredValue(lookup.journal.state.step_id, 'Native continuation reviewer step');
  let reported = currentLedger.issueWave(current.identity.work_id, 1, lookup.journal.version);

  const issuedLookup = requiredValue(
    store.readDeliveredWorkContinuation(current.identity, 1),
    'Native continuation issued reviewers',
  );

  expect(issuedLookup.item_statuses).toEqual(requests.map(() => 'issued'));

  for (const item of reported.state.items) {
    const preparation = createPrewriterPreparationObservation(
      { request: item.request, issue_id: requiredValue(item.issue_id, 'Native continuation reviewer issue') },
      {
        work: requiredValue(store.readHostStateSnapshot(current.identity).work, 'Native reviewer Work'),
        workId: current.identity.work_id,
      },
      1,
    );

    const summary = JSON.stringify(preparation);
    reported = currentLedger.report(
      current.identity.work_id,
      1,
      reported.version,
      {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: requiredValue(item.issue_id, 'Native reported reviewer issue'),
        agent_id: preparation.observer_id,
        tool_call_ref: 'fixture:native-continuation-reviewer-' + item.issue_id,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: preparation.evidence_refs,
      },
      evolvedSource,
    );
  }

  const reportedLookup = requiredValue(
    store.readDeliveredWorkContinuation(current.identity, 1),
    'Native continuation completed reviewers',
  );

  expect(reportedLookup.action_status).toBe('reported');
  expect(reportedLookup.item_statuses).toEqual(requests.map(() => 'reported'));
  expect(reportedLookup.journal).toEqual({ state: reported.state, version: reported.version });

  const observations = reported.state.items.map((item) => requiredValue(item.observation, 'Native reviewer result'));

  const advanced = await resources.bridge.resume(reviewerStep, observations, evolvedSource);

  const advancedJournal = requiredValue(currentLedger.resume(current.identity.work_id, 1), 'Native developer suffix');

  expect(advanced.step_id).not.toBe(reviewerStep);
  expect(advanced.requests.map((item) => item.stage_id)).toEqual(['develop_task']);
  expect(advancedJournal.state.items.map((item) => item.request)).toEqual([...advanced.requests]);
  expect(advancedJournal.state.items.every((item) => item.issue_id === null && item.observation === null)).toBe(true);
  expect(advancedJournal.state.completed).toEqual([
    ...journal.state.completed,
    { step_id: reviewerStep, items: reported.state.items },
  ]);
  const advancedBefore = readFixtureHostRows(db);
  expect(store.readDeliveredWorkContinuation(current.identity, 1)).toBeNull();
  expect(store.readDeliveredWorkContinuationReceipt(current.identity, 1)).toEqual(result.receipt);
  expect(readFixtureHostRows(db)).toEqual(advancedBefore);
  peers.verifyUnchanged();
}

export function prepareThroughContinuationRequest(stage: LegacyFrontierStage) {
  const withPeers = prepareReadonlyPeers(stage);
  const withFirst = runFirstCodeContinuation(withPeers);
  const withRestored = runRestoredCodeContinuation(withFirst);
  const withBaseline = prepareWriterLeaseBaseline(withRestored);
  const withSuspension = runEngineSuspension(withBaseline);
  const withEvolution = runConfigEvolution(withSuspension);

  return buildPlannedContinuationRequest(withEvolution);
}
