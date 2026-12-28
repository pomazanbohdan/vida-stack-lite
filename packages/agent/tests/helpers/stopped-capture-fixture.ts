import { issueFixtureWriter } from './issue-fixture-writer.ts';
import { expect } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest, type WorkItemSelection } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { HostStateStore, openHostStateDatabase, inspectHostWorkspaceDatabase } from '../../src/host-state.ts';
import type { RetiredSourceCaptureRequest } from '../../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { admitLocalSessionWork, acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import { reconcileUnissuedLocalSessionAction } from '../../src/orchestration/local-session-reconciliation.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.ts';
import {
  runPreparationFixtureInProcess,
  runSynthesisFixtureInProcess,
  runPrewriterFixtureInProcess,
} from './public-prewriter-fixture.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import {
  markPhase,
  deferFixtureCleanup,
  activeConsumerRoots,
  bundle,
  candidateBindingValue,
  copiedRun,
} from './stopped-capture-custody.ts';
import {
  writeJson,
  required,
  completeHost,
  currentJournal,
  at,
  publicRun,
  type WorkflowReservation,
  type SessionObservation,
  workflowReservation,
  type StoppedCaptureOperation,
  jsonText,
  type RetiredCaptureOperation,
} from './stopped-capture-contracts.ts';

let runtimeConfigTemplate: string | undefined;

type FixtureSetupClose = () => void | Promise<void>;

type FixtureOptions = {
  writer?: boolean;
  readonlyPaths?: string[];
  extraImplementationPaths?: string[];
  earlierDisjointPeers?: boolean;
  readonlyHostPreparation?: boolean;
  unissuedNoEffectPreparation?: boolean;
};

async function fixture(options: FixtureOptions = {}, prepare: typeof buildFixture = buildFixture) {
  const closes: FixtureSetupClose[] = [];

  try {
    return await prepare(options, closes);
  } catch (error) {
    const failures: unknown[] = [error];

    for (const close of closes.reverse()) {
      try {
        await close();
      } catch (failure) {
        failures.push(failure);
      }
    }

    if (failures.length > 1)
      throw new AggregateError(failures, 'Stopped-source fixture setup and cleanup failed.', { cause: error });
    throw error;
  }
}

async function buildFixture(
  {
    writer = true,
    readonlyPaths = [],
    extraImplementationPaths = [],
    earlierDisjointPeers = false,
    readonlyHostPreparation = false,
    unissuedNoEffectPreparation = false,
  }: FixtureOptions,
  setupCloses: FixtureSetupClose[],
) {
  markPhase?.('fixture:start');
  const root = mkdtempSync(path.join(tmpdir(), 'vida-stopped-source-'));

  if (deferFixtureCleanup) activeConsumerRoots.push(root);
  writeFileSync(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    (runtimeConfigTemplate ??= readFileSync(
      path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml'),
      'utf8',
    ))
      .replaceAll('{{REPOSITORY}}', 'stopped-source-repository')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'STOPPEDSOURCEREPOSITORY')
      .replaceAll('{{PROJECT}}', 'sample')
      .replaceAll('{{PRODUCT_PREFIX}}', 'SAMPLE')
      .replaceAll('{{BUNDLE}}', 'vida-agent'),
  );
  writeFileSync(path.join(root, 'AGENTS.md'), 'Synthetic fixture policy');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic source preimage');

  for (const extraPath of extraImplementationPaths)
    writeFileSync(path.join(root, extraPath), 'Synthetic source preimage ' + extraPath);
  writeJson(root, 'docs/agent-instructions/documentation-policy.v1.json', {
    schema: 'DocumentationPolicy/v1',
    policy_id: 'synthetic-stopped-policy',
    project_id: 'sample',
    source_path: 'docs/agent-instructions/documentation-policy.v1.json',
    owner: 'synthetic-fixture',
    required: false,
    canonical_roots: ['docs'],
    map_paths: ['AGENT.sidecar.md'],
    excluded_roots: [],
    changelog_required: false,
    changelog_path: null,
    relations: ['documents'],
    updated_at: new Date().toISOString(),
  });
  mkdirSync(path.join(root, '.agent'), { recursive: true });

  const config = loadRuntimeConfig(root),
    workspace = deriveWorkspaceId(config.repository.repository_id, root),
    databaseRelativePath = sessionHandoffDatabaseRelativePath(config);

  mkdirSync(path.dirname(path.join(root, databaseRelativePath)), { recursive: true });
  const initializationDatabase = openHostStateDatabase(root, databaseRelativePath, workspace);

  try {
    markPhase?.('fixture:bind-runtime');
    await bindControlledRuntimeInitialization(root, config, new HostStateStore(initializationDatabase, workspace));
  } finally {
    closeWorkspaceDatabaseWithAdmission(initializationDatabase);
  }

  let ledger = openConfiguredMastraSessionLedger(root),
    store = ledger.hostState;

  setupCloses.push(() => ledger.close());

  const selection: WorkItemSelection = {
    team: 'default-development',
    kind: 'task',
    intent: 'task_execution',
    project: 'sample',
    risk_flags: [],
    labels: [],
  };

  function admission(id: string = 'stopped', file: string = 'AGENT.sidecar.md', thread: string = 'synthetic-owner') {
    markPhase?.('admission:' + id + ':setup');

    const stoppedExtra = id === 'stopped' ? [...readonlyPaths, ...extraImplementationPaths] : [];

    const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), [...new Set([file, ...stoppedExtra])]),
      scopePath = `.agent/work/${id}/scope.json`,
      acceptancePath = `.agent/work/${id}/acceptance.json`,
      ac = 'AC-' + id;

    const scope = {
      schema: 'ImplementationScope/v1',
      scope_id: 'scope-' + id,
      work_id: id,
      source_revision: source.digest,
      ac_ids: [ac],
      allowed_paths: [...new Set([file, ...stoppedExtra])],
      implementation_paths: id === 'stopped' ? [file, ...extraImplementationPaths] : [file],
      documentation_paths: [],
      changed_symbols: [],
      non_goals: ['Runtime acceptance'],
      acceptance_trace: [ac],
      behavior_trace: ['SR-' + id],
      test_trace: ['synthetic fixture'],
      diagnostic_trace: ['synthetic fixture'],
      attribution: { thread_id: thread, pointer: 'synthetic-request:' + id },
      owner: 'synthetic-fixture',
      created_at: new Date().toISOString(),
    };

    writeJson(root, scopePath, scope);
    writeJson(root, acceptancePath, {
      schema: 'AcceptanceManifest/v1',
      id: 'acceptance-' + id,
      version: 1,
      ac_ids: [ac],
      source: file,
      scope: scope.scope_id,
      source_revision: source.digest,
      contracts: [
        {
          id: ac,
          definition: 'Preserve original terminal failure without acceptance',
          sr: 'SR-' + id,
          evidence: ['synthetic fixture'],
        },
      ],
    });
    const authorizationPath = `.agent/work/${id}/authorization.json`;
    writeJson(root, authorizationPath, {
      schema: 'LocalSourceWriteAuthorization/v1',
      action: 'source.write',
      user_instruction_ref: 'synthetic-request:' + id,
      work_id: id,
      attempt: 1,
      scope_digest: source.digest,
      config_digest: runtimeConfigDigest(config),
      workflow_id: 'task_execution',
      stage_ids: ['develop_task'],
      implementation_paths: id === 'stopped' ? [file, ...extraImplementationPaths] : [file],
      native_session_handle: thread,
    });

    const input = {
      repositoryRoot: root,
      config,
      store,
      selection,
      context: { work_id: id, attempt: 1, scope_digest: source.digest },
      nativeSessionHandle: thread,
      workItem: {
        schema: 'WorkItem/v1',
        id,
        canonical_kind: 'task',
        intent: 'task_execution',
        project_id: 'sample',
        title: 'Synthetic stopped fixture ' + id,
        description: 'Synthetic boundary fixture',
        risk_flags: [],
        labels: [],
        provider: 'local',
        provider_type: 'Task',
      },
      scopePath,
      acceptancePath,
      sourceAuthorizationPath: authorizationPath,
      runtimeCodePaths: ['vida-agent/bin/run.ts'],
      route: 'R2',
      risk: 'low',
      changeKind: 'feature',
      intakePath: `.agent/work/${id}/raw-intake.json`,
    } satisfies Parameters<typeof admitLocalSessionWork>[0];

    writeJson(root, input.intakePath, {
      schema: 'VidaLocalSessionIntake/v1',
      work_item: input.workItem,
      native_session_handle: thread,
      scope_path: scopePath,
      acceptance_path: acceptancePath,
      source_authorization_path: authorizationPath,
      runtime_code_paths: input.runtimeCodePaths,
      route: input.route,
      risk: input.risk,
      change_kind: input.changeKind,
    });
    markPhase?.('admission:' + id + ':admit');

    const admitted = admitLocalSessionWork(input),
      work = required(admitted.host.work, 'Admitted Host work'),
      identity = {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: id,
      };

    markPhase?.('admission:' + id + ':end');

    return { input, source, identity, admitted };
  }

  const extraBridges: MastraSessionBridge[] = [];

  const earlierPeers = earlierDisjointPeers
    ? ['earlier-disjoint-owner', 'earlier-disjoint-waiter'].map((id, index) => {
        const peer = admission(id, 'AGENTS.md', 'synthetic-' + id);
        const before = completeHost(store.readHostStateSnapshot(peer.identity));

        const acquire = () =>
          acquireLocalSourceWriterLease({
            repositoryRoot: root,
            config,
            store,
            identity: peer.identity,
            nativeSessionHandle: peer.input.nativeSessionHandle,
            stageId: 'develop_task',
            assignmentIndex: 0,
            expectedWork: before.workVersion,
            expectedLedger: before.ledgerVersion,
          });

        if (index === 0) acquire();
        else expect(acquire).toThrow('queued behind an earlier exclusive resource');
        const after = completeHost(store.readHostStateSnapshot(peer.identity));

        return { identity: peer.identity, work: after.work, version: after.workVersion };
      })
    : [];

  const earlierLedger = earlierPeers.length
    ? completeHost(store.readHostStateSnapshot(earlierPeers[0]!.identity)).ledger
    : undefined;

  const earlierTickets =
    earlierLedger?.tickets.filter((ticket) => earlierPeers.some((peer) => peer.identity.work_id === ticket.work_id)) ??
    [];

  const earlierClaims =
    earlierLedger?.claims.filter((claim) => earlierTickets.some((ticket) => ticket.ticket_id === claim.ticket_id)) ??
    [];

  const original = admission(),
    { input, identity, source } = original;

  const bridge = await MastraSessionBridge.open({
    ledger,
    projectIds: [selection.project],
    repositoryRoot: root,
    config,
    selection,
    context: input.context,
    workflowId: 'task_execution',
    workspaceId: workspace,
  });

  setupCloses.push(() => bridge.close());
  await bridge.start(source);
  const sync = () => currentJournal(ledger, 'stopped', 1);

  if (unissuedNoEffectPreparation) {
    const noEffectJournal = sync(),
      item = at(noEffectJournal.state.items, 0, 'Initial unissued readonly action');

    expect(item.issue_id).toBeNull();
    expect(item.observation).toBeNull();

    const stage = required(
      config.workflows[item.request.workflow_id]?.stages.find((entry) => entry.id === item.request.stage_id),
      'Configured unissued readonly stage',
    );

    const assignment = required(stage.assignments[item.request.assignment_index], 'Unissued readonly assignment'),
      profile = config.agents.profiles[assignment.profile];

    expect(profile?.mutation_scope).toBe('none');

    const before = completeHost(store.readHostStateSnapshot(identity)),
      sourceScope = required(noEffectJournal.state.source_scope, 'Unissued no-effect source snapshot'),
      intent = {
        fixture_only: true,
        operation: 'read-current-config',
        config_digest: before.work.binding.config_digest,
        readonly_action_id: item.request.action_id,
      },
      started = store.claimWorkflowAttempt({
        identity,
        expectedWork: before.workVersion,
        expectedLedger: before.ledgerVersion,
        expectedMaintenanceGeneration: before.maintenanceGeneration,
        stageId: item.request.stage_id,
        assignmentIndex: item.request.assignment_index,
        requestDigest: canonicalJsonDigest(intent),
        lease: required(before.work.lease, 'Admitted unissued readonly lease'),
      });

    const proofPath = `.agent/work/${identity.work_id}/reconciliation/local-no-effect.json`,
      decisionPath = `.agent/work/${identity.work_id}/reconciliation/recovery-decision.json`,
      inspectedAt = new Date().toISOString(),
      attempt = started.attempt,
      proof = {
        schema: 'LocalSessionNoEffectEvidence/v1',
        work_id: identity.work_id,
        attempt: noEffectJournal.state.attempt,
        action_id: item.request.action_id,
        host_attempt_id: attempt.attempt_id,
        request_digest: attempt.request_digest,
        workflow_id: item.request.workflow_id,
        config_digest: runtimeConfigDigest(config),
        scope_digest: before.work.binding.work_source_revision,
        source_snapshot_digest: sourceScope.digest,
        native_session_handle: attempt.lease.thread_id,
        successor_session_handle: attempt.lease.thread_id,
        ticket_id: attempt.lease.ticket_id,
        lease_generation: attempt.lease.generation,
        native_inspection_ref: 'fixture:no-provider-entry-before-in-process-preparation',
        decision_path: decisionPath,
        inspected_by: attempt.lease.thread_id,
        inspected_at: inspectedAt,
        finding: 'confirmed_not_invoked_and_quiescent',
      } as const,
      proofBytes = Buffer.from(JSON.stringify(proof)),
      providerEvidence = {
        schema: proof.schema,
        path: proofPath,
        sha256: createHash('sha256').update(proofBytes).digest('hex'),
      },
      decision = {
        schema: 'WorkflowAttemptRecoveryDecision/v1',
        work_id: identity.work_id,
        work_item_id: before.work.binding.provider_work_item_id,
        source_revision: before.work.binding.work_source_revision,
        scope_id: before.work.binding.scope_id,
        ac_ids: [...before.work.binding.ac_ids],
        action_id: item.request.action_id,
        host_attempt_id: attempt.attempt_id,
        provider_evidence: providerEvidence,
        outcome: 'no_effect',
        retry_lease: {
          ticket_id: attempt.lease.ticket_id,
          thread_id: attempt.lease.thread_id,
          generation: attempt.lease.generation + 1,
        },
        decided_by: attempt.lease.thread_id,
        decided_at: inspectedAt,
        reason: 'The fixture has not invoked its in-process preparation producer yet.',
      } as const;

    mkdirSync(path.dirname(path.join(root, proofPath)), { recursive: true });
    writeFileSync(path.join(root, proofPath), proofBytes, { flag: 'wx' });
    writeFileSync(path.join(root, decisionPath), JSON.stringify(decision), { flag: 'wx' });

    const reconciled = await reconcileUnissuedLocalSessionAction({
      root,
      proofPath,
      store,
      identity,
      journal: noEffectJournal,
      configDigest: runtimeConfigDigest(config),
    });

    expect(
      reconciled.work?.execution.assignment_attempts.find((entry) => entry.attempt_id === attempt.attempt_id),
    ).toMatchObject({
      status: 'no_effect',
      reconciliation: { principal: 'trusted-local-session-no-effect', retry_lease: decision.retry_lease },
    });
  }

  const runArgs = (file: string, workId: string, attempt: number, digest: string) => [
    '--project-root',
    root,
    '--repository',
    config.repository.repository_id,
    '--project',
    selection.project,
    '--work-path',
    file,
    '--work-id',
    workId,
    '--attempt',
    String(attempt),
    '--scope-digest',
    digest,
    '--team',
    selection.team,
    '--kind',
    selection.kind,
    '--intent',
    selection.intent,
    '--workflow',
    'task_execution',
  ];

  const args = runArgs('AGENT.sidecar.md', input.context.work_id, input.context.attempt, source.digest);

  const publicFixture = {
    args,
    publicRun,
    sync,
    repositoryRoot: root,
    workId: input.context.work_id,
    attempt: input.context.attempt,
    work: required(original.admitted.host.work, 'Admitted public fixture work'),
  };

  markPhase?.('fixture:task-synthesis');

  let journal = writer
    ? await runPreparationFixtureInProcess(publicFixture, { ledger, bridge, source })
    : await runSynthesisFixtureInProcess(publicFixture, { ledger, bridge, source });

  const readonlyObservation = required(
    at(journal.state.completed, 0, 'Completed readonly wave').items[0]?.observation,
    'Completed readonly observation',
  );

  let readonlyPreparation: ReturnType<typeof store.completeWorkflowAttempt> | undefined;

  if (readonlyHostPreparation) {
    if (!writer) throw new Error('Readonly Host preparation requires the subsequent writer fixture');

    const priorItem = required(
      journal.state.completed.flatMap((wave) => wave.items).find((item) => item.observation !== null),
      'Completed readonly action before writer issue',
    );

    const stage = required(
      config.workflows[priorItem.request.workflow_id]?.stages.find((entry) => entry.id === priorItem.request.stage_id),
      'Configured readonly preparation stage',
    );

    const assignment = required(
      stage.assignments[priorItem.request.assignment_index],
      'Readonly preparation assignment',
    );

    expect(config.agents.profiles[assignment.profile]?.mutation_scope).toBe('none');
    const before = completeHost(store.readHostStateSnapshot(identity));

    const intent = {
      fixture_only: true,
      operation: 'read-current-config',
      config_digest: before.work.binding.config_digest,
      readonly_action_id: priorItem.request.action_id,
    };

    const preparation = store.claimWorkflowAttempt({
      identity,
      expectedWork: before.workVersion,
      expectedLedger: before.ledgerVersion,
      expectedMaintenanceGeneration: before.maintenanceGeneration,
      stageId: priorItem.request.stage_id,
      assignmentIndex: priorItem.request.assignment_index,
      requestDigest: canonicalJsonDigest(intent),
      lease: required(before.work.lease, 'Admitted readonly preparation lease'),
    });

    const result = { ...intent, config_digest: runtimeConfigDigest(loadRuntimeConfig(root)) };
    expect(result.config_digest).toBe(intent.config_digest);
    readonlyPreparation = store.completeWorkflowAttempt(preparation, result);
    expect(readonlyPreparation.attempt).toMatchObject({
      status: 'completed',
      result,
      result_digest: canonicalJsonDigest(result),
    });
  }

  async function issueWriter(owner: ReturnType<typeof admission>, frontier: ReturnType<typeof currentJournal>) {
    const pending = at(frontier.state.items, 0, 'Pending writer action');

    if (frontier.state.items.length !== 1 || pending.request.stage_id !== 'develop_task' || pending.issue_id !== null)
      throw new Error('Stopped fixture needs one unissued writer frontier');
    const before = completeHost(store.readHostStateSnapshot(owner.identity));

    const issued = await issueFixtureWriter({
      root,
      config,
      store,
      ledger,
      identity: owner.identity,
      selection,
      nativeSessionHandle: owner.input.nativeSessionHandle,
      workVersion: before.workVersion,
      ledgerVersion: before.ledgerVersion,
      journalVersion: frontier.version,
      item: pending,
    });

    const persisted = currentJournal(ledger, owner.identity.work_id, 1);
    const item = at(persisted.state.items, 0, 'Issued writer action');
    const held = required(item.host_reservation, 'Kernel-produced writer reservation');

    if (
      item.request.stage_id !== 'develop_task' ||
      item.request.action_id !== pending.request.action_id ||
      item.issue_id !== issued.writer.issue_id ||
      held.receipt.attempt.attempt_id !== issued.hostAttemptId
    )
      throw new Error('Stopped fixture did not issue its configured writer');

    return { journal: persisted, reservation: held };
  }

  let reservation: WorkflowReservation | undefined;

  if (writer) {
    markPhase?.('fixture:issue-wave');
    ({ journal, reservation } = await issueWriter(original, journal));
  }

  markPhase?.('fixture:ready');
  const databasePath = sessionHandoffDatabaseRelativePath(config);
  const inspect = () => inspectHostWorkspaceDatabase(root, databasePath, workspace);

  const ddl = () => {
    const db = openHostStateDatabase(root, databasePath, workspace);

    try {
      return db
        .query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>(
          'SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name',
        )
        .all();
    } finally {
      closeWorkspaceDatabaseWithAdmission(db);
    }
  };

  async function close(): Promise<void> {
    for (const extra of extraBridges) await extra.close();
    await bridge.close();
    ledger.close();

    if (deferFixtureCleanup) return;

    try {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!isRecord(error) || error.code !== 'EBUSY') throw error;
      console.warn('Fixture cleanup deferred (closed SQLite handles, OS EBUSY): ' + root);
    }
  }

  async function laterWriter(id: string, file: string) {
    markPhase?.('later-writer:' + id + ':start');

    const sourcePath = path.join(root, file);

    if (!existsSync(sourcePath)) writeFileSync(sourcePath, 'Synthetic disjoint source', { flag: 'wx' });

    const next = admission(id, file, 'synthetic-' + id);
    markPhase?.('later-writer:' + id + ':bridge-open');

    const nextBridge = await MastraSessionBridge.open({
      ledger,
      projectIds: [selection.project],
      repositoryRoot: root,
      config,
      selection,
      context: next.input.context,
      workflowId: 'task_execution',
      workspaceId: workspace,
    });

    extraBridges.push(nextBridge);
    await nextBridge.start(next.source);

    const nextSync = () => currentJournal(ledger, id, 1),
      nextPublicFixture = {
        args: runArgs(file, id, 1, next.source.digest),
        publicRun,
        sync: nextSync,
        repositoryRoot: root,
        workId: id,
        attempt: 1,
        work: required(next.admitted.host.work, 'Later public fixture work'),
      };

    const producer = { ledger, bridge: nextBridge, source: next.source };
    markPhase?.('later-writer:' + id + ':task-synthesis');
    await runSynthesisFixtureInProcess(nextPublicFixture, producer);
    markPhase?.('later-writer:' + id + ':source-prewriter');
    const frontier = await runPrewriterFixtureInProcess(nextPublicFixture, producer);
    markPhase?.('later-writer:' + id + ':issue-wave');
    const issued = await issueWriter(next, frontier);
    const host = completeHost(store.readHostStateSnapshot(next.identity));
    const ticketId = issued.reservation.receipt.attempt.lease.ticket_id;
    expect(host.work.lease?.ticket_id).toBe(ticketId);
    expect(
      host.ledger.claims.some(
        (claim) =>
          claim.ticket_id === ticketId && claim.status === 'active' && claim.resources.includes('file:' + file),
      ),
    ).toBe(true);
    markPhase?.('later-writer:' + id + ':end');

    return { ...next, journal: issued.journal };
  }

  function completeAndReleaseOverlappingWriter(next: Awaited<ReturnType<typeof laterWriter>>) {
    const pendingJournal = currentJournal(ledger, next.identity.work_id, 1),
      pendingItem = at(pendingJournal.state.items, 0, 'Later overlapping writer action'),
      reservation = required(pendingItem.host_reservation, 'Later overlapping writer Host reservation'),
      summary = 'Completed the issued overlapping source write';

    writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic completed overlapping source write');

    const updatedScope = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']),
      observation: SessionObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: pendingItem.request.action_id,
        issue_id: required(pendingItem.issue_id, 'Later overlapping writer issue'),
        host_attempt_id: reservation.receipt.attempt.attempt_id,
        agent_id: 'synthetic-later-overlap-writer',
        tool_call_ref: 'local:synthetic-later-overlap-writer',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        changed_paths: ['AGENT.sidecar.md'],
        evidence_refs: ['local:synthetic-later-overlap-writer'],
      };

    store.completeWorkflowAttempt(reservation.receipt, observation);

    const completedJournal = ledger.report(next.identity.work_id, 1, pendingJournal.version, observation, updatedScope),
      host = completeHost(store.readHostStateSnapshot(next.identity));

    suspendLocalWork({
      store,
      identity: next.identity,
      journal: completedJournal,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      nativeSessionHandle: next.input.nativeSessionHandle,
      userRequestPointer: 'synthetic-release-overlap',
      requestIntent: 'linked_correction',
      documentationContext: {
        repository_root: root,
        repository_id: next.identity.repository_id,
        project_id: 'sample',
        work_id: next.identity.work_id,
      },
      config,
    });

    return { completedJournal, host, observation, reservation, updatedScope };
  }

  function captureInput({
    containedReviews = true,
    drift = false,
    recordedFailure = false,
    unrecordedZeroChange = false,
    changedPathsOverride,
  }: {
    containedReviews?: boolean;
    drift?: boolean;
    recordedFailure?: boolean;
    unrecordedZeroChange?: boolean;
    changedPathsOverride?: readonly string[];
  } = {}) {
    markPhase?.('capture-input:start');

    const current = currentJournal(ledger, 'stopped', 1),
      pending = at(current.state.items, 0, 'Pending stopped-source action'),
      writer = workflowReservation(reservation);

    if (!recordedFailure && !unrecordedZeroChange)
      writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic partial candidate bytes');
    const candidatePaths = current.state.source_scope?.entries.map((entry) => entry.path) ?? ['AGENT.sidecar.md'];
    const terminalCandidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths);

    const terminalRef = '.agent/work/stopped/synthetic-terminal.json',
      ownerRef = '.agent/work/stopped/synthetic-owner-manifest.json',
      summary = recordedFailure
        ? 'Synthetic Source writer failed before changing files'
        : 'Synthetic partial stopped Source outcome',
      changedPaths = changedPathsOverride
        ? [...changedPathsOverride]
        : recordedFailure || unrecordedZeroChange
          ? []
          : ['AGENT.sidecar.md'];

    const observation: SessionObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: pending.request.action_id,
      issue_id: required(pending.issue_id, 'Stopped-source action issue'),
      host_attempt_id: writer.receipt.attempt.attempt_id,
      agent_id: 'synthetic-native-writer',
      tool_call_ref: 'local:synthetic-stopped',
      status: 'reported_failed',
      summary,
      output_digest: canonicalJsonDigest(summary),
      changed_paths: changedPaths,
      evidence_refs: recordedFailure ? ['local:synthetic-failed-report'] : [terminalRef],
    };

    let expectedJournal = current.version;

    if (recordedFailure) {
      store.markWorkflowAttemptUncertain(writer.receipt);
      expectedJournal = ledger.report('stopped', 1, current.version, observation).version;
    }

    const host = completeHost(store.readHostStateSnapshot(identity));

    const sourceIoEndedAt = new Date().toISOString(),
      terminalInventory = {
        schema: 'StoppedSourceTerminalActorInventory/v1' as const,
        entries: terminalCandidate.entries.map((entry) =>
          entry.exists
            ? {
                path: entry.path,
                presence: 'present' as const,
                sha256: required(entry.sha256, 'Terminal digest'),
                size: required(entry.bytes, 'Terminal size'),
              }
            : { path: entry.path, presence: 'absent' as const, sha256: null, size: null },
        ),
        actors: [
          {
            actor_id: observation.agent_id,
            in_scope_paths: [...required(host.work, 'Stopped-source Host work').binding.implementation_paths].sort(),
            changed_paths: changedPaths,
          },
        ],
      };

    writeJson(root, terminalRef, {
      schema: 'RootObservedStoppedSource/v1',
      status: 'partial_stopped',
      actor: observation.agent_id,
      action_id: observation.action_id,
      issue_id: observation.issue_id,
      host_attempt_id: observation.host_attempt_id,
      observation_ref: terminalRef,
      native_status: 'completed',
      source_turn_id: 'synthetic-original-turn',
      final_message_id: 'synthetic-final-message',
      current_tmp_only_turn_id: 'synthetic-maintenance-turn',
      owner_thread_id: input.nativeSessionHandle,
      source_io_ended_at: sourceIoEndedAt,
      terminal_inventory: terminalInventory,
    });

    const oldPresence = (entry: (typeof terminalCandidate.entries)[number]) =>
      entry.exists
        ? {
            path: entry.path,
            presence: 'present' as const,
            sha256: required(entry.sha256, 'Source before digest'),
            size: required(entry.bytes, 'Source before size'),
          }
        : { path: entry.path, presence: 'absent' as const, sha256: null, size: null };

    let operationCandidate: StoppedCaptureOperation['candidateSnapshot'] | undefined;

    if (drift || recordedFailure) {
      if (!recordedFailure && readonlyPaths.length === 0)
        throw new Error('Drift fixture requires original readonly paths.');

      const externalChanges: Extract<
        StoppedCaptureOperation['candidateSnapshot'],
        { schema: 'StoppedSourceDriftCandidate/v1' }
      >['external_changes'][number][] = [];

      for (const [index, readonlyPath] of (recordedFailure ? [] : readonlyPaths).entries()) {
        const terminal = terminalCandidate.entries.find((entry) => entry.path === readonlyPath);

        if (!terminal) throw new Error('Drift fixture readonly path is outside the terminal inventory.');
        writeFileSync(path.join(root, readonlyPath), 'Synthetic later external readonly change');

        const currentCandidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths),
          currentEntry = currentCandidate.entries.find((entry) => entry.path === readonlyPath);

        if (!currentEntry) throw new Error('Drift fixture current readonly path is absent from the inventory.');

        const eventRef = '.agent/work/stopped/readonly-change-' + index + '.json',
          beforePresence = oldPresence(terminal),
          currentPresence = oldPresence(currentEntry),
          observedAt = new Date(Date.parse(sourceIoEndedAt) + 1).toISOString();

        const externalChange = {
          path: readonlyPath,
          actor_id: 'synthetic-external-readonly-actor',
          event_ref: eventRef,
          observed_at: observedAt,
          before: beforePresence,
          terminal: beforePresence,
          current: currentPresence,
        };

        writeJson(root, eventRef, {
          schema: 'RootObservedReadonlySourceChange/v1',
          action_id: observation.action_id,
          issue_id: observation.issue_id,
          host_attempt_id: observation.host_attempt_id,
          owner_thread_id: input.nativeSessionHandle,
          source_io_ended_at: sourceIoEndedAt,
          path: readonlyPath,
          actor_id: externalChange.actor_id,
          observed_at: observedAt,
          before: beforePresence,
          terminal: beforePresence,
          current: currentPresence,
        });
        externalChanges.push(externalChange);
      }

      operationCandidate = {
        schema: 'StoppedSourceDriftCandidate/v1',
        entries: snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths).entries.map(oldPresence),
        source_io_ended_at: sourceIoEndedAt,
        terminal_inventory: terminalInventory,
        external_changes: externalChanges,
      };
    }

    const operation: StoppedCaptureOperation = {
      identity,
      attempt: 1,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal,
      nativeSessionHandle: input.nativeSessionHandle,
      observation,
      terminalEvidence: {
        schema: 'StoppedSourceTerminalEvidence/v1',
        native_actor: observation.agent_id,
        observation_ref: terminalRef,
        owner_decision_ref: ownerRef,
        terminal: 'partial_stopped',
      },
      candidateSnapshot: operationCandidate ?? {
        schema: 'UnverifiedSourceSnapshot/v1',
        entries: terminalCandidate.entries.map((entry) => ({
          path: entry.path,
          sha256: required(entry.sha256, 'Candidate source digest'),
          size: required(entry.bytes, 'Candidate source size'),
        })),
      },
    };

    if (containedReviews) {
      const requestDigest = canonicalJsonDigest(operation);

      const reviews = [0, 1, 2].map((index) => ({
        actor_id: 'synthetic-candidate-reviewer-' + index,
        history_ref: 'synthetic-history-' + index,
        tool_call_ref: 'local:synthetic-candidate-review-' + index,
        verdict: 'pass',
        candidate_binding: candidateBindingValue(),
        receipt_ref: '.agent/work/stopped/synthetic-review-' + index + '.json',
      }));

      for (const review of reviews)
        writeJson(root, review.receipt_ref, {
          schema: 'StoppedSourceCandidateReview/v1',
          ...review,
          request_digest: requestDigest,
        });
      writeJson(root, ownerRef, {
        schema: 'StoppedSourceCaptureAuthorization/v1',
        action: 'source.capture-failed-and-release',
        owner_thread_id: input.nativeSessionHandle,
        request_digest: requestDigest,
        candidate_binding: candidateBindingValue(),
        source_turn_id: 'synthetic-original-turn',
        status: 'approved_exact_manifest',
        reviews,
      });
    }

    const requestRef = '.agent/work/stopped/capture-request.json';
    writeJson(root, requestRef, { workspace_id: workspace, ...operation });

    const verifyCurrent = () => {
      const candidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths);

      const actual = candidate.entries.map((entry) => ({
        path: entry.path,
        exists: entry.exists,
        sha256: entry.sha256,
        bytes: entry.bytes,
      }));

      if (operation.candidateSnapshot.schema === 'UnverifiedSourceSnapshot/v1')
        expect(actual).toEqual(
          terminalCandidate.entries.map((entry) => ({
            path: entry.path,
            exists: entry.exists,
            sha256: entry.sha256,
            bytes: entry.bytes,
          })),
        );
      else
        expect(actual).toEqual(
          operation.candidateSnapshot.entries.map((entry) => ({
            path: entry.path,
            exists: entry.presence === 'present',
            sha256: entry.sha256,
            bytes: entry.size,
          })),
        );
      expect(loadRuntimeConfig(root)).toEqual(config);
      const terminal: unknown = JSON.parse(readFileSync(path.join(root, terminalRef), 'utf8'));
      expect(isRecord(terminal) ? terminal.actor : undefined).toBe(observation.agent_id);
    };

    markPhase?.('capture-input:end');

    return {
      operation,
      requestRef,
      verifyCurrent,
      cli: (mode: 'inspect' | 'plan' | 'apply' | 'resume') =>
        copiedRun([
          '--capture-stopped-source',
          'true',
          '--mode',
          mode,
          '--project-root',
          root,
          '--request',
          requestRef,
        ]),
    };
  }

  function retirementRequest(): Parameters<typeof store.retireInterruptedSourceOwner>[0] {
    const host = completeHost(store.readHostStateSnapshot(identity)),
      journal = currentJournal(ledger, 'stopped', 1),
      item = at(journal.state.items, 0, 'Retired-source action');

    return {
      identity,
      attempt: 1,
      actionId: item.request.action_id,
      issueId: required(item.issue_id, 'Retired-source action issue'),
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      authorization: required(workflowReservation(reservation).authorization, 'Writer approval authorization'),
      operatorHandle: input.nativeSessionHandle,
      decisionPointer: 'synthetic:retired-source-capture-owner-release',
      evidence: {
        schema: 'InterruptedSourceRetirementEvidence/v1',
        source_thread_id: 'synthetic-original-turn',
        source_thread_status: 'interrupted',
        read_thread_ref: 'synthetic:original-turn-interrupted',
        list_agents_ref: 'synthetic:no-active-source-writers',
        active_source_writer_ids: [],
      },
    };
  }

  function retireOwner(request = retirementRequest()) {
    return store.retireInterruptedSourceOwner(request);
  }

  function retiredCaptureInput(
    retirement: ReturnType<typeof retireOwner>,
    { preserveCandidate = false }: { preserveCandidate?: boolean } = {},
  ) {
    if (!preserveCandidate) writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic partial candidate bytes');

    const candidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']),
      host = completeHost(store.readHostStateSnapshot(identity)),
      journal = currentJournal(ledger, 'stopped', 1),
      item = at(journal.state.items, 0, 'Retired-source action'),
      issueId = required(item.issue_id, 'Retired-source action issue'),
      summary = 'Synthetic original Source turn was interrupted after a partial write',
      observation: SessionObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: issueId,
        host_attempt_id: workflowReservation(reservation).receipt.attempt.attempt_id,
        agent_id: 'synthetic-native-writer',
        tool_call_ref: 'local:synthetic-retired-source-write',
        status: 'reported_failed',
        summary,
        output_digest: canonicalJsonDigest(summary),
        changed_paths: ['AGENT.sidecar.md'],
        evidence_refs: ['local:synthetic-retired-source-write'],
      },
      sourceThreadId = 'synthetic-native-source-thread',
      sourceTurnId = 'synthetic-original-turn',
      terminalEvidence: RetiredSourceCaptureRequest['terminalEvidence'] = {
        schema: 'RetiredSourceTerminalEvidence/v1',
        source_thread_id: sourceThreadId,
        source_thread_status: 'notLoaded',
        source_turn_status: 'interrupted',
        source_turn_id: sourceTurnId,
        operator_thread_id: input.nativeSessionHandle,
        original_actor_id: observation.agent_id,
        final_message_id: null,
        action_id: item.request.action_id,
        issue_id: issueId,
        host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
        active_source_writer_ids: [],
        observed_commands: [],
        original_tool_records: [
          {
            call_ref: 'synthetic-file-change',
            actor_id: observation.agent_id,
            action_id: item.request.action_id,
            issue_id: issueId,
            host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
            status: 'completed',
            changed_paths: ['AGENT.sidecar.md'],
          },
        ],
        later_grants: [],
      },
      candidateSnapshot: RetiredSourceCaptureRequest['candidateSnapshot'] = {
        schema: 'UnverifiedSourceSnapshot/v1',
        entries: candidate.entries.map((entry) => ({
          path: entry.path,
          sha256: required(entry.sha256, 'Candidate source digest'),
          size: required(entry.bytes, 'Candidate source size'),
        })),
      };

    const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex'),
      packet = {
        schema: 'DevelopmentTaskPacket/v1',
        work_item_id: 'stopped',
        attempt: 1,
        packet_id: 'synthetic-packet',
        digest: canonicalJsonDigest('synthetic-packet'),
      },
      issued = {
        request: item.request,
        action: {
          action_id: item.request.action_id,
          stage_id: item.request.stage_id,
          scope_digest: item.request.scope_digest,
        },
        issue_id: issueId,
        host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
        development_packet: packet,
      },
      commands = [
        {
          type: 'commandExecution',
          id: 'synthetic-issue',
          command: 'vida-agent run --issue-wave true',
          status: 'completed' as const,
          exitCode: 0,
          output: {
            truncated: false,
            text: jsonText({ schema: 'VidaAgentRunResult/v1', issued_actions: [issued] }),
          },
        },
        {
          type: 'commandExecution',
          id: 'synthetic-wave',
          command: 'vida-agent inspect issued packet',
          status: 'completed' as const,
          exitCode: 0,
          output: {
            truncated: false,
            text: jsonText({
              status: 'wave_issued',
              issue_id: issueId,
              host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
              packet_id: packet.packet_id,
            }),
          },
        },
      ],
      diff = '@@ -1 +1 @@\n-Synthetic source preimage\n+Synthetic partial candidate bytes\n',
      artifact = {
        schema: 'CoreNativeIssuedTurnRead/v1',
        host: 'local',
        tool: 'mcp__codex_app__read_thread',
        max_output_chars_per_item: 20000,
        data: {
          thread: { id: sourceThreadId, kind: 'codex', status: { type: 'notLoaded' } },
          turns: [
            {
              id: sourceTurnId,
              status: 'interrupted',
              items: [
                ...commands,
                {
                  type: 'fileChange',
                  id: 'synthetic-file-change',
                  status: 'completed',
                  changes: [
                    {
                      path: path.join(root, 'AGENT.sidecar.md'),
                      kind: { type: 'update' },
                      diff: { text: diff, truncated: false },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
      artifactRef = '.tmp/retired-source-native-read.json';

    writeJson(root, artifactRef, artifact);

    const observedCommands: RetiredSourceCaptureRequest['terminalEvidence']['observed_commands'] = commands.map(
      (entry) => ({
        ref: entry.id,
        status: entry.status,
        exit_code: entry.exitCode,
        command_sha256: digest(entry.command),
        output_sha256: digest(entry.output.text),
        output_present: true,
        output_truncated: false,
      }),
    );

    const attributions: RetiredSourceCaptureRequest['attributions'] = [
      {
        path: 'AGENT.sidecar.md',
        event_ref: 'synthetic-file-change',
        kind: 'file_change',
        evidence_sha256: digest(diff),
      },
    ];

    const nativeReadResult: RetiredSourceCaptureRequest['nativeReadResult'] = {
      schema: 'RetiredSourceNativeTurnEvidence/v1',
      artifact_ref: artifactRef,
      artifact_sha256: digest(readFileSync(path.join(root, artifactRef))),
      thread_id: terminalEvidence.source_thread_id,
      thread_status: 'notLoaded',
      turn_id: terminalEvidence.source_turn_id,
      turn_status: 'interrupted',
      issue: {
        action_id: item.request.action_id,
        issue_id: issueId,
        host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
        packet_id: packet.packet_id,
        packet_digest: packet.digest,
        work_item_id: packet.work_item_id,
        attempt: 1,
        stage_id: item.request.stage_id,
        scope_digest: item.request.scope_digest,
      },
      command_refs: commands.map((entry) => entry.id),
      file_change_refs: ['synthetic-file-change'],
      source_effects: attributions,
    };

    const operation: RetiredCaptureOperation = {
      schema: 'RetiredSourceCapture/v1',
      identity,
      attempt: 1,
      actionId: item.request.action_id,
      issueId,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      retirementOperationId: retirement.operation_id,
      retirementClaimId: required(
        completeHost(retirement.snapshot).ledger.claims.find(
          (entry) => entry.ticket_id === workflowReservation(reservation).receipt.attempt.lease.ticket_id,
        )?.claim_id,
        'Retired source claim',
      ),
      operatorHandle: input.nativeSessionHandle,
      nativeTurnEvidenceRef: artifactRef,
      nativeReadResult,
      observation,
      terminalEvidence: { ...terminalEvidence, observed_commands: observedCommands },
      candidateSnapshot,
      attributions,
    };

    const verifyCurrent = () => {
      expect(snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md'])).toEqual(candidate);
      expect(loadRuntimeConfig(root)).toEqual(config);
    };

    return { operation, verifyCurrent };
  }

  return {
    args,
    root,
    config,
    workspace,
    get ledger() {
      return ledger;
    },
    get store() {
      return store;
    },
    reopen() {
      ledger.close();
      ledger = openConfiguredMastraSessionLedger(root);
      store = ledger.hostState;
    },
    identity,
    input,
    source,
    reservation,
    readonlyObservation,
    readonlyPreparation,
    inspect,
    ddl,
    close,
    captureInput,
    retirementRequest,
    retireOwner,
    retiredCaptureInput,
    admission,
    laterWriter,
    completeAndReleaseOverlappingWriter,
    earlierPeers,
    earlierTickets,
    earlierClaims,
  };
}

export { fixture, type FixtureOptions };
