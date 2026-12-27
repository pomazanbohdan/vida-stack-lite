import { readLocalSourceWriteAuthorization } from '../../src/orchestration/local-source-authorization.ts';
import { expect, spyOn } from 'bun:test';
import { existsSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { capturedRuntimeConfigurationBinding, loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { type WorkIdentity } from '../../src/host-state.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import {
  PROJECT_CONFIGURATION_PATHS,
  PROJECT_INITIALIZATION_PATH,
  PROJECT_WORKSPACE_DATABASE_PATH,
} from '../../src/config/project-paths.ts';
import { completeProjectUpgradeFixture, makeFreshRepository } from './project-upgrade-fixture.ts';
import { rejectionReason } from './expect-rejection.ts';
import { withInitialSourceCleanup } from './initial-source-work-fixture.ts';
import { requireHostState } from './task-source-host-fixture.ts';
import type { TaskSourceBindingRequest } from '../../src/orchestration/task-source-binding.ts';
import { configuredHostPreOpenValidator } from '../../src/orchestration/persistent-session-handoff.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import {
  prepareWorkflowExecution,
  reserveWorkflowAssignmentForSession,
  createTrustedLocalSessionComposition,
} from '../../src/runtime-kernel.ts';
import { sessionResources, requiredValue } from './handoff-fixture.ts';
import { freshMultiProjectApprovalSetup, admitFreshApproval } from './handoff-approval.ts';

async function verifyFreshSourceRefusal() {
  sessionResources.caseDeadline = performance.now() + 5_000;

  const setup = await freshMultiProjectApprovalSetup('source');
  const { repositoryRoot, projectIds, nativeSessionHandle, workId, workflowId, sourceStage, assignmentIndex } = setup;

  const {
    item,
    identity,
    configDigest,
    authorizationPath,
    authorization,
    authorizationSha256,
    databaseLedger,
    store,
    admitted,
    checkAuthorizationFiles,
    closeLedger,
  } = admitFreshApproval(setup);

  expect(admitted.work.execution.assignment_attempts).toEqual([]);
  expect(store.readWorkSessionJournal(identity)).toBeNull();
  expect(readLocalSourceWriteAuthorization(repositoryRoot, authorizationPath)).toEqual({
    authorization,
    sha256: authorizationSha256,
  });

  let dispatchCalls = 0;

  const composition = await createTrustedLocalSessionComposition({
    repositoryRoot,
    repositoryId: identity.repository_id,
    projectIds,
    nativeSessionHandle,
    admittedWork: { workId, store },
    services: {
      governanceCapability: store.governanceCapability,
      resolveWorkflowWorkItem: (requestedId) => {
        if (requestedId !== workId) throw new Error('Fresh multi-project fixture received a foreign WorkItem request');

        return item;
      },
      resolveWorkExecutionContext: (request) => {
        const current = store.readHostStateSnapshot(identity);
        requireHostState(current);
        const lease = current.work.lease;
        const ticket = current.ledger.tickets.find((entry) => entry.ticket_id === lease?.ticket_id);

        if (!lease || !ticket?.expires_at) throw new Error('Fresh multi-project fixture lost its active lease');

        return {
          schema: 'WorkExecutionContext/v1' as const,
          binding: current.work.binding,
          permit: {
            context_digest: canonicalJsonDigest(current.work.binding),
            checkpoint_revision: current.workVersion.revision,
            checkpoint_digest: current.workVersion.digest,
            runtime_current_revision: 1,
            stage_id: request.stageId,
            assignment_index: request.assignmentIndex,
            dispatch_authorized: true,
            lease: {
              thread_id: lease.thread_id,
              ticket_id: lease.ticket_id,
              generation: lease.generation,
              ledger_revision: current.ledgerVersion.revision,
              expires_at: ticket.expires_at,
              active_resources: ticket.active_resources,
              blocked_resources: ticket.blocked_resources,
            },
          },
        };
      },
      resolveIdentity: () => null,
      verifyApproval: () => null,
      runtimeRevision: () => ({ sourceRevision: admitted.work.binding.runtime_code_digest, currentRevision: 1 }),
      casWriter: () => {
        throw new Error('Fresh multi-project refusal must stop before the writer');
      },
      dispatchWorkflowAssignment: () => {
        dispatchCalls++;
        throw new Error('Fresh multi-project refusal must not dispatch writer code');
      },
      validateWorkflowAssignmentResult: () => undefined,
    },
  });

  const capability = composition.workflowExecutionCapability;

  if (!capability) throw new Error('Fresh multi-project fixture has no workflow execution capability');

  const prepared = await prepareWorkflowExecution(capability, {
    repositoryRoot,
    configDigest: configDigest,
    teamId: 'default-development',
    workItemId: workId,
  });

  const rows = nativeDatabaseSnapshotReader(databaseLedger.sessionProducerBinding().database);
  const beforeRows = rows();
  const beforeHost = store.readHostStateSnapshot(identity);
  requireHostState(beforeHost);
  expect(store.readWorkSessionJournal(identity)).toBeNull();
  let approvalClaimCalls = 0;
  let observedInvocation: Parameters<typeof store.claimWorkflowAssignmentWithApproval>[0] | undefined;
  const claimWorkflowAttempt = store.claimWorkflowAssignmentWithApproval.bind(store);

  const claimObserver = spyOn(store, 'claimWorkflowAssignmentWithApproval').mockImplementation(
    (invocation, requestDigest, action, storeId) => {
      approvalClaimCalls++;
      observedInvocation = invocation;

      return claimWorkflowAttempt(invocation, requestDigest, action, storeId);
    },
  );

  let verifierJournalReads = 0;
  let verifierJournalValue: ReturnType<typeof store.readWorkSessionJournal> | undefined;
  const approvalTrace: string[] = [];
  let resolverHostSnapshot: ReturnType<typeof store.readHostStateSnapshot> | undefined;
  const readHost = store.readHostStateSnapshot.bind(store);

  const hostObserver = spyOn(store, 'readHostStateSnapshot').mockImplementation((candidateIdentity) => {
    const snapshot = readHost(candidateIdentity);

    if (candidateIdentity.work_id === workId) {
      approvalTrace.push('host');

      if (verifierJournalReads > 0) resolverHostSnapshot = snapshot;
    }

    return snapshot;
  });

  const readJournal = store.readWorkSessionJournal.bind(store);

  const journalObserver = spyOn(store, 'readWorkSessionJournal').mockImplementation((candidateIdentity) => {
    const journal = readJournal(candidateIdentity);

    if (candidateIdentity.work_id === workId) {
      verifierJournalReads++;
      verifierJournalValue = journal;
      approvalTrace.push('journal');
    }

    return journal;
  });

  const refusal = await withInitialSourceCleanup(
    () =>
      rejectionReason(
        reserveWorkflowAssignmentForSession(capability, {
          repositoryRoot,
          configDigest: configDigest,
          teamId: 'default-development',
          workflowId,
          stageId: sourceStage.id,
          assignmentIndex,
          workItemId: workId,
          workItemDigest: prepared.workItemDigest,
          workContextDigest: prepared.workContextDigest,
          input: {},
        }),
      ),
    () => {
      journalObserver.mockRestore();
      hostObserver.mockRestore();
      claimObserver.mockRestore();
    },
    'Fresh multi-project Source verifier observer restoration',
  );

  expect(() => {
    throw refusal;
  }).toThrow('workflow approval denied');
  expect(approvalClaimCalls).toBe(1);
  expect(observedInvocation).toMatchObject({
    authentication: { repositoryRoot, repositoryId: identity.repository_id, projectIds },
    workflowId,
    stage: { id: sourceStage.id },
    workItem: item,
  });
  expect(verifierJournalReads).toBe(1);
  expect(verifierJournalValue).toBeNull();
  const verifierJournalIndex = approvalTrace.indexOf('journal');
  expect(verifierJournalIndex).toBeGreaterThan(0);
  expect(approvalTrace.slice(verifierJournalIndex)).toEqual(['journal', 'host']);
  expect(resolverHostSnapshot).toEqual(beforeHost);
  expect(dispatchCalls).toBe(0);
  expect(rows()).toEqual(beforeRows);
  expect(store.readHostStateSnapshot(identity)).toEqual(beforeHost);
  expect(store.readWorkSessionJournal(identity)).toBeNull();
  expect(beforeHost.work.execution.assignment_attempts).toEqual([]);
  checkAuthorizationFiles();
  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  await closeLedger();
  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  sessionResources.retainScratch = false;
}

async function verifyFreshTaskSourceRefusal() {
  sessionResources.caseDeadline = performance.now() + 5_000;

  const setup = await freshMultiProjectApprovalSetup('tasksource');
  const { repositoryRoot, config, projectIds, workId, nativeSessionHandle: threadId } = setup;

  const {
    identity,
    configDigest,
    authorizationSha256,
    databaseLedger,
    store,
    admitted,
    runId,
    initialJournal,
    checkAuthorizationFiles,
    closeLedger,
  } = admitFreshApproval(setup);

  expect(admitted.work.execution.run_id).toBe(runId);
  expect(admitted.work.execution.assignment_attempts).toEqual([]);
  const projectSet = loadProjectSetContext(repositoryRoot, config, identity.repository_id, projectIds);

  const request: TaskSourceBindingRequest = {
    schema: 'TaskSourceBindingRequest/v1',
    operation: 'propose-create',
    operation_id: `fixture-${randomUUID()}`,
    request_id: `fixture-${randomUUID()}`,
    branch_ref: 'refs/heads/codex/fresh-multi-project-tasksource-refusal',
    source_root: path.join(repositoryRoot, '.tmp', 'task-source-target-not-created'),
    expected_host: {
      work: admitted.workVersion,
      ledger: admitted.ledgerVersion,
      journal: { attempt: 1, version: requiredValue(initialJournal, 'Fresh TaskSource admission journal').version },
      maintenance_generation: admitted.maintenanceGeneration,
    },
    work_id: workId,
    attempt: 1,
    thread_id: threadId,
    repository_id: identity.repository_id,
    project_ids: projectIds,
    canonical_host_root: repositoryRoot,
    config_digest: configDigest,
    project_context_digest: projectSet.project_context_digest,
  };

  const prepared = store.prepareTaskSourceBindingOperation({
    request,
    identity,
    verifyCurrent: ({ journal }) => {
      if (!journal.source_scope) throw new Error('Fresh TaskSource Journal has no Source scope');

      return { source_authorization_sha256: authorizationSha256, source_scope_digest: journal.source_scope.digest };
    },
  });

  expect(prepared.status).toBe('prepared');
  const rows = nativeDatabaseSnapshotReader(databaseLedger.sessionProducerBinding().database);
  const beforeRows = rows();
  const beforeHost = store.readHostStateSnapshot(identity);
  requireHostState(beforeHost);
  const beforeJournal = databaseLedger.resume(workId, 1);

  if (!beforeJournal) throw new Error('Fresh TaskSource Journal disappeared before issue');
  expect(store.readWorkSessionJournal(identity)).toEqual({
    attempt: beforeJournal.state.attempt,
    version: beforeJournal.version,
    state: beforeJournal.state,
  });
  expect(request.expected_host.journal).toEqual({
    attempt: beforeJournal.state.attempt,
    version: beforeJournal.version,
  });
  let issuedInput: Parameters<typeof store.issueTaskSourceBindingOperation>[0] | undefined;
  const issue = store.issueTaskSourceBindingOperation.bind(store);

  const issueObserver = spyOn(store, 'issueTaskSourceBindingOperation').mockImplementation((input) => {
    issuedInput = input;

    return issue(input);
  });

  let nativeHostReads = 0;
  let observedHost: ReturnType<typeof store.readHostStateSnapshot> | undefined;
  const observedIdentities: WorkIdentity[] = [];
  const readHost = store.readHostStateSnapshot.bind(store);

  const hostObserver = spyOn(store, 'readHostStateSnapshot').mockImplementation((candidate) => {
    const snapshot = readHost(candidate);

    if (candidate.work_id === workId) {
      nativeHostReads++;
      observedIdentities.push(candidate);
      observedHost = snapshot;
    }

    return snapshot;
  });

  const refusal = await withInitialSourceCleanup(
    () => rejectionReason(store.issueTaskSourceBindingOperation({ request, identity })),
    () => {
      hostObserver.mockRestore();
      issueObserver.mockRestore();
    },
    'Fresh multi-project TaskSource native observer restoration',
  );

  expect(() => {
    throw refusal;
  }).toThrow('task-source policy requires one admitted project');
  expect(issuedInput).toEqual({ request, identity });
  expect(nativeHostReads).toBe(1);
  expect(observedIdentities.every((candidate) => canonicalJson(candidate) === canonicalJson(identity))).toBe(true);
  expect(observedHost).toEqual(beforeHost);
  expect(rows()).toEqual(beforeRows);
  expect(
    databaseLedger
      .sessionProducerBinding()
      .database.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_task_source_binding_action'",
      )
      .all(),
  ).toEqual([]);
  expect(store.readHostStateSnapshot(identity)).toEqual(beforeHost);
  expect(databaseLedger.resume(workId, 1)).toEqual(beforeJournal);
  checkAuthorizationFiles();
  expect(existsSync(requiredValue(request.source_root, 'Fresh TaskSource target'))).toBe(false);
  expect(beforeHost.work.execution.assignment_attempts).toEqual([]);
  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  await closeLedger();
  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  sessionResources.retainScratch = false;
}

const checkActiveReceipt = async () => {
  const root = await makeFreshRepository('handoff-active-project-preopen-');
  let completed = false;

  try {
    await completeProjectUpgradeFixture(root);
    const config = loadRuntimeConfig(root);
    const receiptPath = path.join(root, PROJECT_INITIALIZATION_PATH);
    const databasePath = path.join(root, PROJECT_WORKSPACE_DATABASE_PATH);
    const [receipt, database] = await Promise.all([readFile(receiptPath), readFile(databasePath)]);
    const binding = capturedRuntimeConfigurationBinding(config);
    const validate = configuredHostPreOpenValidator(root, config);

    expect(binding.source).toBe(PROJECT_CONFIGURATION_PATHS.project);
    expect(validate()).toBeUndefined();
    await writeFile(receiptPath, Buffer.concat([receipt, Buffer.from('\n')]));
    const drifted = capturedRuntimeConfigurationBinding(loadRuntimeConfig(root));
    expect(drifted.source).toBe(binding.source);
    expect(drifted.source_digest).not.toBe(binding.source_digest);
    expect(validate).toThrow('runtime configuration source changed before Host open');

    await writeFile(receiptPath, receipt);
    expect(validate()).toBeUndefined();
    expect(await readFile(databasePath)).toEqual(database);
    completed = true;
  } finally {
    if (completed) await rm(root, { recursive: true, force: true });
    else console.info('Retained project pre-open fixture: ' + root);
  }
};

export { checkActiveReceipt, verifyFreshSourceRefusal, verifyFreshTaskSourceRefusal };
