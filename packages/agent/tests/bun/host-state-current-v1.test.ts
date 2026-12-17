// Current-v1 paired host-state cluster split from the host-state suite (lane B-E20bz134R).
// Fixture lifecycle state mirrors host-state.test.ts via registerHostStateFixtureHooks.
import { describe, expect, test } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import type { FlowIntent, WorkItemKind } from '../../src/config/runtime-config.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { MAX_CANONICAL_DEPTH } from '../../src/contracts/canonical-json-core.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { computeEdictumWorkflowApprovalEvidenceDigest } from '../../src/governance/edictum-boundary.ts';
import { HostStateStore, openHostStateDatabase, workMigrationId } from '../../src/host-state.ts';
import type {
  CoordinationTicketMigrationLineage,
  MigrationRebindAuthorization,
  WorkCheckpointMigrationLineage,
  WorkState,
  WorkflowAttemptApprovalVerifier,
  WorkflowAttemptReconciliationRequest,
} from '../../src/host-state.ts';
import { reconcileUnissuedLocalSessionAction } from '../../src/orchestration/local-session-reconciliation.ts';
import { createConfiguredMastra } from '../../src/orchestration/mastra-boundary.ts';
import { createTestTrustedHostLauncherCapability, createTrustedHostComposition } from '../../src/runtime-kernel.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createInitializationBundle } from '../helpers/init-bundle.ts';
import {
  activeClaimFor,
  admittedHostDatabases,
  atIndex,
  approvalBinding,
  artifact,
  attemptRequest,
  children,
  clone,
  commitHostState,
  commitHostStateOn,
  databasePath,
  decision,
  firstClaim,
  firstOf,
  firstTicket,
  fixture,
  frozenContour,
  governanceRows,
  handles,
  identity,
  includeExistingLedger,
  invokeMalformedReconciliationRequest,
  invokeMalformedReconciliationResponse,
  invokeUnknownFunction,
  maintenanceBinding,
  maintenanceStore,
  next,
  operationKey,
  parseJsonRecord,
  prepareLocalNoEffectRetryFixture,
  presentSnapshot,
  protectedInvocation,
  quiesceImportedState,
  readPresentSnapshot,
  reconciliationAuthorization,
  reconciliationBinding,
  reconciliationRequest,
  registerHostStateFixtureHooks,
  requiredLease,
  requiredMigration,
  requiredRuntimeWorkflow,
  requiredValue,
  reopenStore,
  requestDigest,
  revokeTicket,
  root,
  runtimeConfigPrefix,
  setActiveLease,
  setFixtureField,
  verifiedWorkflowApproval,
  verifyingStore,
  workflowAssignmentFixture,
  workspace,
  writerFixture,
  type HostSnapshot,
  type HostStateSqlRow,
  type HostWorkflowAssignment,
  type MutableHostStateWrite,
  type PresentHostSnapshot,
  type ScalarCountRow,
  type SessionLedgerSqlRow,
  type SqliteMasterRow,
  type SqliteNameRow,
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

describe('current-v1 paired host state on real Bun SQLite', () => {
  test('recognizes only genuine host state store instances', () => {
    expect(HostStateStore.isHostStateStore(store)).toBe(true);
    expect(HostStateStore.isHostStateStore({})).toBe(false);
    expect(HostStateStore.isHostStateStore(null)).toBe(false);
  });

  const workflowCases: readonly (readonly [string, FlowIntent, WorkItemKind, string, string])[] = [
    ['information_research_light', 'information_research', 'research', 'internal', 'Research'],
    ['implementation_new', 'implementation_new', 'feature', 'azure', 'Feature'],
    ['implementation_change', 'implementation_change', 'feature', 'azure', 'Feature'],
    ['bug_fix', 'bug_fix', 'bug', 'azure', 'Bug'],
    ['task_execution', 'task_execution', 'task', 'azure', 'Task'],
  ];

  test.each(workflowCases)(
    'real Mastra + SQLite executes and resumes %s without repeated dispatch (fixture host identity)',
    async (workflowId, intent, kind, provider, providerType) => {
      await mkdir(path.join(root, 'docs'), { recursive: true });
      createInitializationBundle(
        path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..'),
        root,
        ['schemas', 'instructions', 'TESTING.md'],
        'runtime',
      );

      const yaml = (
        await readFile(new URL('../../templates/agent-runtime.config.template.v1.yaml', import.meta.url), 'utf8')
      )
        .replaceAll('{{BUNDLE}}', 'runtime')
        .replaceAll('{{REPOSITORY}}', identity.repository_id)
        .replaceAll('{{REPOSITORY_PREFIX}}', runtimeConfigPrefix(identity.repository_id))
        .replaceAll('{{PROJECT}}', firstOf(identity.project_ids, 'workflow project identity'))
        .replaceAll(
          '{{PRODUCT_PREFIX}}',
          runtimeConfigPrefix(firstOf(identity.project_ids, 'workflow project identity')),
        );

      await writeFile(path.join(root, 'agent-runtime.config.v1.yaml'), yaml);
      const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';
      await mkdir(path.join(root, 'docs/agent-instructions'), { recursive: true });
      await writeFile(
        path.join(root, policyPath),
        `${JSON.stringify(
          {
            schema: 'DocumentationPolicy/v1',
            policy_id: 'workflow-host-fixture',
            project_id: firstOf(identity.project_ids, 'workflow project identity'),
            source_path: policyPath,
            owner: 'workflow-test',
            required: false,
            canonical_roots: ['docs'],
            map_paths: ['AGENT.sidecar.md'],
            excluded_roots: [],
            changelog_required: false,
            changelog_path: null,
            relations: ['documents'],
            updated_at: '2026-09-28T00:00:00.000Z',
          },
          null,
          2,
        )}\n`,
      );
      await writeFile(path.join(root, 'AGENTS.md'), '# Generic integration fixture\n');
      await writeFile(path.join(root, 'AGENT.sidecar.md'), '# Fixture project\n');
      const config = loadRuntimeConfig(root);
      identity.integrations_digest = loadProjectSetContext(
        root,
        config,
        identity.repository_id,
        identity.project_ids,
      ).integrations_digest;

      const workItem = {
        schema: 'WorkItem/v1',
        id: 'external-work',
        provider,
        provider_type: providerType,
        canonical_kind: kind,
        intent,
        project_id: firstOf(identity.project_ids, 'workflow fixture project'),
        title: 'Durable integration',
        description: '',
        labels: [],
        risk_flags: [],
      };

      const initial = fixture();
      Object.assign(initial.nextWork.binding, {
        integrations_digest: identity.integrations_digest,
        team_id: 'default-development',
        workflow_id: workflowId,
        work_item_digest: canonicalJsonDigest(workItem),
        config_digest: runtimeConfigDigest(config),
      });
      firstTicket(initial.nextLedger).integrations_digest = identity.integrations_digest;
      initial.nextWork.lifecycle.config_binding.config_digest = initial.nextWork.binding.config_digest;
      initial.nextWork.execution.phase = requiredRuntimeWorkflow(config, workflowId).entry_stage;
      const original = commitHostState(initial);

      let dispatches = 0,
        validations = 0;

      const run = async (stateStore: HostStateStore) => {
        let workflowApprovalStoreId: string | undefined;
        stateStore = new HostStateStore(database, workspace, undefined, undefined, {
          principal: 'fixture:executor',
          verify: async (request) => {
            const unsigned: Parameters<typeof computeEdictumWorkflowApprovalEvidenceDigest>[0] = {
              schema: 'EdictumWorkflowApproval/v1',
              stage_id: request.stage_id,
              approval_id: request.attempt_id,
              approver: 'fixture:executor',
              operation_hash: request.operation_hash,
              tenant: request.identity.repository_id,
              project: firstOf(request.identity.project_ids, 'approval project identity'),
              approved_at: new Date(Date.now() - 1000).toISOString(),
              expires_at: new Date(Date.now() + 60_000).toISOString(),
            };

            return { ...unsigned, evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) };
          },
        });

        const workflowAttempts = {
          governanceCapability: stateStore.governanceCapability,
          claimWorkflowAssignment: stateStore.claimWorkflowAssignment.bind(stateStore),
          completeWorkflowAttempt: stateStore.completeWorkflowAttempt.bind(stateStore),
          markWorkflowAttemptUncertain: stateStore.markWorkflowAttemptUncertain.bind(stateStore),
          claimWorkflowAssignmentWithApproval: (
            invocation: Parameters<HostStateStore['claimWorkflowAssignmentWithApproval']>[0],
            digest: Parameters<HostStateStore['claimWorkflowAssignmentWithApproval']>[1],
            action: Parameters<HostStateStore['claimWorkflowAssignmentWithApproval']>[2],
          ) =>
            stateStore.claimWorkflowAssignmentWithApproval(
              invocation,
              digest,
              action,
              requiredValue(workflowApprovalStoreId, 'workflow approval store id'),
            ),
          beginWorkflowAttemptEffect: stateStore.beginWorkflowAttemptEffect.bind(stateStore),
          completeWorkflowAttemptWithApproval: stateStore.completeWorkflowAttemptWithApproval.bind(stateStore),
          abortUnstartedWorkflowAttempt: stateStore.abortUnstartedWorkflowAttempt.bind(stateStore),
        };
        // Identity, lifecycle permission and artifact validation are fixture services;
        // Mastra execution and every attempt admission/outcome use the actual store.

        const host = await createTrustedHostComposition(
          createTestTrustedHostLauncherCapability({
            authentication: {
              schema: 'TrustedHostAuthentication/v1',
              repositoryRoot: root,
              repositoryId: identity.repository_id,
              projectIds: identity.project_ids,
              integrationsDigest: identity.integrations_digest,
              principal: 'fixture:executor',
              configRevision: config.config_revision,
              permittedOperations: ['workflow', 'runtime.write'],
            },
            services: {
              governanceCapability: stateStore.governanceCapability,
              workflowAttempts,
              resolveWorkflowWorkItem: () => workItem,
              resolveWorkExecutionContext: (request) => {
                const state = readPresentSnapshot(stateStore, identity),
                  ticket = firstTicket(state.ledger);

                return {
                  schema: 'WorkExecutionContext/v1',
                  binding: state.work.binding,
                  permit: {
                    context_digest: canonicalJsonDigest(state.work.binding),
                    checkpoint_revision: state.workVersion.revision,
                    checkpoint_digest: state.workVersion.digest,
                    runtime_current_revision: 1,
                    stage_id: request.stageId,
                    assignment_index: request.assignmentIndex,
                    dispatch_authorized: true,
                    lease: {
                      ...state.work.lease,
                      ledger_revision: state.ledgerVersion.revision,
                      expires_at: ticket.expires_at,
                      active_resources: ticket.active_resources,
                      blocked_resources: ticket.blocked_resources,
                    },
                  },
                };
              },
              dispatchWorkflowAssignment: (invocation) => {
                dispatches++;
                const attempt = requiredValue(invocation.attempt, 'dispatched workflow attempt');
                expect(attempt.status).toBe('started');
                const persisted = readPresentSnapshot(stateStore, identity).work.execution.assignment_attempts;
                expect(persisted.find((entry) => entry.attempt_id === attempt.attempt_id)).toEqual(attempt);

                return { role: invocation.assignment.role, stage: invocation.stage.id };
              },
              validateWorkflowAssignmentResult: (invocation, result) => {
                validations++;
                expect(result).toEqual({ role: invocation.assignment.role, stage: invocation.stage.id });
                const persisted = readPresentSnapshot(stateStore, identity).work.execution.assignment_attempts;
                const attempt = requiredValue(invocation.attempt, 'validated workflow attempt');
                expect(
                  requiredValue(
                    persisted.find((entry) => entry.attempt_id === attempt.attempt_id),
                    'persisted workflow attempt',
                  ).status,
                ).toBe(attempt.status);
              },
              resolveIdentity: () => null,
              verifyApproval: () => null,
              runtimeRevision: () => ({ sourceRevision: 'runtime-source', currentRevision: 1 }),
              casWriter: () => {
                throw new Error('Integration fixture must not write source');
              },
              timingSink: { record: () => {} },
            },
          }),
        );

        const workflowHost = requiredValue(host.workflowHostCapability, 'workflow host capability');
        workflowApprovalStoreId = workflowHost.storeId;
        const approval = { ...approvalBinding(), approval_id: workflowId };

        if (dispatches === 0) {
          await workflowHost.consumeApproval(approval, async () => {
            const row = requiredValue(
              governanceRows().find((entry) => entry.kind === 'approval'),
              'approval row',
            );

            expect(parseJsonRecord(row.payload).status).toBe('commit_unknown');
          });
        } else {
          await Promise.resolve(
            expect(
              workflowHost.consumeApproval(approval, async () => {
                throw new Error('persisted approval must not invoke another callback');
              }),
            ).rejects.toThrow(/replay/),
          );
        }

        const graph = createConfiguredMastra(
          root,
          {
            team_id: 'default-development',
            work_item: {
              kind,
              intent,
              project: firstOf(identity.project_ids, 'workflow project identity'),
              labels: [],
              risk_flags: [],
            },
          },
          {
            workflowExecutionCapability: requiredValue(
              host.workflowExecutionCapability,
              'workflow execution capability',
            ),
          },
        );

        return graph.dispatch(workItem.id);
      };

      const first = await run(store);
      expect(first.workflowId).toBe(workflowId);
      expect(first.failedAssignments).toEqual([]);

      const expected = requiredRuntimeWorkflow(config, workflowId).stages.flatMap((stage) =>
        stage.assignments.filter((assignment) => !assignment.risk_flags?.length),
      );

      expect(dispatches).toBe(expected.length);
      expect(validations).toBe(expected.length);
      const saved = readPresentSnapshot(store, identity);
      expect(saved.ledgerVersion).toEqual(original.ledgerVersion);
      expect(saved.work.execution.assignment_attempts).toHaveLength(expected.length);
      closeWorkspaceDatabaseWithAdmission(database);
      handles.pop();
      database = new Database(databasePath, { strict: true });
      handles.push(database);
      store = new HostStateStore(database, workspace);
      const resumed = await run(store);
      expect(resumed.failedAssignments).toEqual([]);
      expect(resumed.stageOutputs).toEqual(first.stageOutputs);
      expect(dispatches).toBe(expected.length);
      expect(validations).toBe(expected.length * 2);
      expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    },
  );

  test('verifier principal and function are pinned at store construction', async () => {
    commitHostState(fixture());
    const started = store.claimWorkflowAttempt(attemptRequest());
    const verifier = { principal: 'runtime:test-verifier', verify: reconciliationAuthorization };
    const verified = new HostStateStore(database, workspace, verifier);
    verifier.principal = 'other-machine';
    setFixtureField(verifier, 'verify', () => null);
    expect(() => setFixtureField(verified, 'reconciliationPrincipal', 'other-machine')).toThrow();
    expect(() => Object.defineProperty(verified, 'reconciliationPrincipal', { value: 'other-machine' })).toThrow();
    expect(
      requiredValue(
        (await verified.reconcileWorkflowAttempt(reconciliationRequest(started))).attempt.reconciliation,
        'pinned reconciliation receipt',
      ).principal,
    ).toBe('runtime:test-verifier');
  });

  test('observed completion requires a typed trusted authorization and persists for replay after reopen', async () => {
    commitHostState(fixture());
    const started = store.claimWorkflowAttempt(attemptRequest());
    store.markWorkflowAttemptUncertain(started);
    const request = reconciliationRequest(started);
    const before = readPresentSnapshot(store, identity);
    await Promise.resolve(expect(store.reconcileWorkflowAttempt(request)).rejects.toThrow(/verifier required/));

    for (const response of [null, true, { accepted: true }]) {
      await Promise.resolve(
        expect(invokeMalformedReconciliationResponse(database, request, response)).rejects.toThrow(),
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(before);
    }

    const verified = verifyingStore(database, reconciliationAuthorization);
    const completed = await verified.reconcileWorkflowAttempt(request);
    expect(requiredValue(completed.attempt.reconciliation, 'completed reconciliation receipt').attempt_id).toBe(
      started.attempt.attempt_id,
    );
    expect(completed.attempt.result).toEqual(request.result);
    expect(readPresentSnapshot(verified, identity).ledgerVersion).toEqual(before.ledgerVersion);
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);
    const other = new HostStateStore(reopened, workspace);
    expect(other.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(other, identity)))).toEqual(completed);
    expect(() => other.completeWorkflowAttempt(started, request.result)).toThrow(/completion binding/);
  });

  test('reconciliation replay after reopen returns the persisted receipt and rejects changed proof inputs', async () => {
    commitHostState(fixture());
    const started = store.claimWorkflowAttempt(attemptRequest());
    const request = reconciliationRequest(started);
    const verifierCalls = { count: 0 };

    const verified = verifyingStore(database, (input, state) => {
      verifierCalls.count++;

      return reconciliationAuthorization(input, state);
    });

    const completed = await verified.reconcileWorkflowAttempt(request);
    const beforeReplay = readPresentSnapshot(store, identity);
    reopenStore();

    const reopened = verifyingStore(database, () => {
      verifierCalls.count++;
      throw new Error('replay must not reverify');
    });

    expect(await reopened.reconcileWorkflowAttempt(request)).toEqual(completed);
    expect(reopened.readHostStateSnapshot(identity)).toEqual(beforeReplay);
    expect(verifierCalls.count).toBe(1);

    const changedInputs: readonly WorkflowAttemptReconciliationRequest[] = [
      { ...request, result: { recovered: 'changed' } },
      { ...request, providerEvidence: { ...request.providerEvidence, sha256: '9'.repeat(64) } },
      { ...request, retryLease: { ticket_id: 'ticket-work', thread_id: 'changed', generation: 2 } },
    ];

    for (const changed of changedInputs) {
      await Promise.resolve(expect(reopened.reconcileWorkflowAttempt(changed)).rejects.toThrow(/replay binding/));
      expect(reopened.readHostStateSnapshot(identity)).toEqual(beforeReplay);
    }

    expect(verifierCalls.count).toBe(1);
  });

  test('proven no effect retains predecessor and permits exactly the authorized new fence', async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const deadline = performance.now() + 5_000;
    const initial = fixture();
    initial.nextWork.contracts.decisions.push(decision);
    commitHostState(initial);
    const started = store.claimWorkflowAttempt(attemptRequest());
    const request = reconciliationRequest(started, 'no_effect');
    const verified = verifyingStore(database, reconciliationAuthorization);
    await verified.reconcileWorkflowAttempt(request);
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/retry fence/);
    expect(() => store.completeWorkflowAttempt(started, { late: true })).toThrow(/completion binding/);
    const renew = next();
    Object.assign(firstTicket(renew.nextLedger), { thread_id: 'recovery', generation: 2 });
    Object.assign(requiredValue(activeClaimFor(renew.nextLedger), 'active recovery claim'), {
      thread_id: 'recovery',
      generation: 2,
    });
    renew.nextWork.lease = requiredValue(request.retryLease, 'authorized retry lease');
    commitHostState(renew);
    const beforeRetry = readPresentSnapshot(store, identity);
    const retryTemplate = protectedInvocation(beforeRetry);
    // Bind this component invocation to the actual retained attempt, rather than the config's first stage.
    // Both calls below must deny at the Host approval boundary without persisting a new attempt.

    const retryInvocation: HostWorkflowAssignment = {
      ...retryTemplate,
      stage: { ...retryTemplate.stage, id: started.attempt.stage_id },
      workContext: {
        ...retryTemplate.workContext,
        permit: { ...retryTemplate.workContext.permit, stage_id: started.attempt.stage_id },
      },
    };

    const approvalsBeforeRetry = governanceRows();
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(retryInvocation, '6'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow('attempt request changed'),
    );
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(retryInvocation, '5'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow('trusted workflow approval verifier required'),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeRetry);
    expect(governanceRows()).toEqual(approvalsBeforeRetry);
    const retry = store.claimWorkflowAttempt(attemptRequest(beforeRetry));
    expect(retry.attempt.previous_attempt_id).toBe(started.attempt.attempt_id);
    expect(retry.attempt.attempt_id).not.toBe(started.attempt.attempt_id);
    expect(() => store.claimWorkflowAttempt(attemptRequest(beforeRetry))).toThrow(/compare-and-swap/);
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/reconciliation/);
    store.completeWorkflowAttempt(retry, 'finished');
    expect(
      readPresentSnapshot(store, identity).work.execution.assignment_attempts.map((entry) => entry.status),
    ).toEqual(['no_effect', 'completed']);
    const prior = readPresentSnapshot(store, identity);
    const sameThreadStarted = store.claimWorkflowAttempt(attemptRequest(prior, 1));
    const sameThreadRequest = reconciliationRequest(sameThreadStarted, 'no_effect');
    const sameThreadLease = requiredValue(sameThreadRequest.retryLease, 'same-thread authorized retry lease');
    expect(sameThreadLease.thread_id).toBe(sameThreadStarted.attempt.lease.thread_id);
    expect(sameThreadLease.generation).toBe(sameThreadStarted.attempt.lease.generation + 1);
    const reconciled = await verified.reconcileWorkflowAttempt(sameThreadRequest);
    expect(reconciled.attempt.reconciliation?.retry_lease).toEqual(sameThreadLease);
    const settled = readPresentSnapshot(store, identity);
    expect(() => store.claimWorkflowAttempt(attemptRequest(settled, 1))).toThrow('retry fence');
    expect(store.readHostStateSnapshot(identity)).toEqual(settled);
    const sameThreadRenewal = next(settled);
    firstTicket(sameThreadRenewal.nextLedger).generation = sameThreadLease.generation;
    requiredValue(activeClaimFor(sameThreadRenewal.nextLedger), 'same-thread active claim').generation =
      sameThreadLease.generation;
    sameThreadRenewal.nextWork.lease = clone(sameThreadLease);
    const renewed = commitHostState(sameThreadRenewal);
    expect(renewed.work.execution.assignment_attempts).toEqual(settled.work.execution.assignment_attempts);
    expect(firstTicket(renewed.ledger).thread_id).toBe(sameThreadStarted.attempt.lease.thread_id);
    expect(firstTicket(renewed.ledger).generation).toBe(sameThreadLease.generation);
    const sameThreadRetry = store.claimWorkflowAttempt(attemptRequest(renewed, 1));
    expect(sameThreadRetry.attempt.previous_attempt_id).toBe(sameThreadStarted.attempt.attempt_id);
    expect(sameThreadRetry.attempt.lease).toEqual(sameThreadLease);
    expect(() => store.completeWorkflowAttempt(sameThreadStarted, { late: true })).toThrow('completion binding');
    store.completeWorkflowAttempt(sameThreadRetry, 'same-thread retry finished');
    const complete = readPresentSnapshot(store, identity);
    expect(complete.work.execution.assignment_attempts.slice(0, 2)).toEqual([
      ...prior.work.execution.assignment_attempts,
    ]);
    expect(complete.work.execution.assignment_attempts.map((entry) => entry.status)).toEqual([
      'no_effect',
      'completed',
      'no_effect',
      'completed',
    ]);

    if (performance.now() >= deadline) throw new Error('Host no-effect retry fixture exceeded its case deadline');
    preserveHostFixtureRoot = false;
  });

  test('no-effect reconciliation replay after reopen binds the decision, evidence, lease and versions', async () => {
    const initial = fixture();
    initial.nextWork.contracts.decisions.push(decision);
    commitHostState(initial);
    const started = store.claimWorkflowAttempt(attemptRequest());
    const request = reconciliationRequest(started, 'no_effect');
    const verified = verifyingStore(database, reconciliationAuthorization);
    const reconciled = await verified.reconcileWorkflowAttempt(request);
    const persisted = readPresentSnapshot(store, identity);
    reopenStore();

    await Promise.resolve(
      expect(new HostStateStore(database, workspace).reconcileWorkflowAttempt(request)).rejects.toThrow(
        /verifier required/,
      ),
    );

    const reopened = verifyingStore(database, () => {
      throw new Error('exact replay must not reverify');
    });

    expect(await reopened.reconcileWorkflowAttempt(request)).toEqual(reconciled);
    expect(reopened.readHostStateSnapshot(identity)).toEqual(persisted);

    const retryLease = requiredValue(request.retryLease, 'no-effect retry lease');

    const changedInputs: readonly WorkflowAttemptReconciliationRequest[] = [
      { ...request, decision: { ...decision, sha256: '9'.repeat(64) } },
      { ...request, providerEvidence: { ...request.providerEvidence, sha256: '9'.repeat(64) } },
      { ...request, retryLease: { ...retryLease, generation: retryLease.generation + 1 } },
      { ...request, expectedWork: { ...request.expectedWork, digest: '9'.repeat(64) } },
      { ...request, expectedLedger: { ...request.expectedLedger, digest: '9'.repeat(64) } },
    ];

    for (const changed of changedInputs) {
      await Promise.resolve(expect(reopened.reconcileWorkflowAttempt(changed)).rejects.toThrow(/replay binding/));
      expect(reopened.readHostStateSnapshot(identity)).toEqual(persisted);
    }
  });

  test('local no-effect helper replays the exact completed retry fence after a lost acknowledgement', async () => {
    const prepared = await prepareLocalNoEffectRetryFixture({ loseFinalAcknowledgement: true });
    await Promise.resolve(
      expect(reconcileUnissuedLocalSessionAction(prepared.input)).rejects.toThrow(
        'simulated lost retry-fence acknowledgement',
      ),
    );
    const persisted = prepared.hostStore.readHostStateSnapshot(identity);
    const journalBeforeReplay = clone(prepared.journal);
    const callsBeforeReplay = { ...prepared.calls };
    expect(prepared.calls).toEqual({
      compareAndSwapHostState: 2,
      reconcileWorkflowAttempt: 1,
      verify: 1,
    });

    const retry = await reconcileUnissuedLocalSessionAction(prepared.input);

    expect(retry).toEqual(persisted);
    expect(retry.work).toEqual(persisted.work);
    expect(retry.ledger).toEqual(persisted.ledger);
    expect(retry.workVersion).toEqual(persisted.workVersion);
    expect(retry.ledgerVersion).toEqual(persisted.ledgerVersion);
    expect(prepared.journal).toEqual(journalBeforeReplay);
    expect(prepared.calls).toEqual(callsBeforeReplay);
  });

  test.each(['proof', 'decision', 'successor', 'current lease'])(
    'local no-effect helper rejects changed %s metadata without mutation',
    async (changed) => {
      const prepared = await prepareLocalNoEffectRetryFixture();
      await reconcileUnissuedLocalSessionAction(prepared.input);
      const readPersisted = prepared.hostStore.readHostStateSnapshot.bind(prepared.hostStore);
      const before = readPersisted(identity);
      const callsBefore = { ...prepared.calls };

      if (changed === 'proof') {
        prepared.writeJson(prepared.proofPath, {
          ...prepared.proof,
          native_inspection_ref: 'local-inspection#changed',
        });
      } else if (changed === 'decision') {
        prepared.writeJson(prepared.decisionPath, {
          ...prepared.decision,
          reason: 'A different recovery decision.',
        });
      } else if (changed === 'successor') {
        const changedProof = { ...prepared.proof, successor_session_handle: 'other-successor' };
        const changedProofBytes = Buffer.from(JSON.stringify(changedProof));
        writeFileSync(path.join(prepared.evidenceRoot, prepared.proofPath), changedProofBytes);
        prepared.writeJson(prepared.decisionPath, {
          ...prepared.decision,
          provider_evidence: {
            ...prepared.decision.provider_evidence,
            sha256: createHash('sha256').update(changedProofBytes).digest('hex'),
          },
          retry_lease: { ...prepared.decision.retry_lease, thread_id: 'other-successor' },
        });
      } else {
        const readCurrent = prepared.operationStore.readHostStateSnapshot.bind(prepared.operationStore);
        prepared.operationStore.readHostStateSnapshot = (requestIdentity) => {
          const current = presentSnapshot(readCurrent(requestIdentity));
          const work = clone(current.work);

          return {
            ...current,
            work: {
              ...work,
              lease: { ...requiredLease(current.work), thread_id: 'foreign-successor', generation: 3 },
            },
          };
        };
      }

      await Promise.resolve(expect(reconcileUnissuedLocalSessionAction(prepared.input)).rejects.toThrow());

      expect(readPersisted(identity)).toEqual(before);
      expect(prepared.calls).toEqual(callsBefore);
    },
  );

  test.each(['principal', 'attempt_id', 'request_digest', 'work_binding_digest', 'result_digest'])(
    'rejects foreign authorization %s without mutation',
    async (field) => {
      commitHostState(fixture());
      const started = store.claimWorkflowAttempt(attemptRequest());

      const request = reconciliationRequest(started),
        before = store.readHostStateSnapshot(identity);

      const verified = verifyingStore(database, (input, state) => {
        const authorization = reconciliationAuthorization(input, state);
        Reflect.set(authorization, field, '9'.repeat(64));

        return authorization;
      });

      await Promise.resolve(
        expect(verified.reconcileWorkflowAttempt(request)).rejects.toThrow(/differs from transition/),
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(before);
    },
  );

  test.each(['work', 'ledger'])(
    'asynchronous reconciliation rechecks %s CAS after proof verification',
    async (kind) => {
      commitHostState(fixture());
      const started = store.claimWorkflowAttempt(attemptRequest());
      const request = reconciliationRequest(started);
      let changed: HostSnapshot | undefined;

      const verified = verifyingStore(database, async (input, state) => {
        expect(Object.isFrozen(input)).toBe(true);
        expect(Object.isFrozen(state.work)).toBe(true);
        expect(database.inTransaction).toBe(false);

        if (kind === 'work') store.claimWorkflowAttempt(attemptRequest(undefined, 1));
        else {
          const foreign = fixture('other', 'file:src/other.ts');
          foreign.expectedLedger = state.ledgerVersion;
          const ledger = requiredValue(state.ledger, 'verified coordination ledger');
          foreign.nextLedger.revision = ledger.revision + 1;
          includeExistingLedger(foreign, ledger);
          commitHostState(foreign);
        }

        changed = store.readHostStateSnapshot(identity) ?? undefined;

        return reconciliationAuthorization(input, state);
      });

      await Promise.resolve(expect(verified.reconcileWorkflowAttempt(request)).rejects.toThrow(/compare-and-swap/));
      expect(requiredValue(changed, 'changed host snapshot')).toEqual(store.readHostStateSnapshot(identity));
    },
  );

  test('invalid no-effect proof requests fail before calling the host verifier', async () => {
    const initial = fixture();
    initial.nextWork.contracts.decisions.push(decision);
    commitHostState(initial);
    const started = store.claimWorkflowAttempt(attemptRequest());

    const request = reconciliationRequest(started, 'no_effect'),
      before = readPresentSnapshot(store, identity);

    let calls = 0;

    const verified = verifyingStore(database, (input, state) => {
      calls++;

      return reconciliationAuthorization(input, state);
    });

    const invalid: readonly unknown[] = [
      { ...request, decision: null },
      { ...request, retryLease: started.attempt.lease },
      { ...request, providerEvidence: { ...request.providerEvidence, path: '../foreign.json' } },
      { ...request, outcome: 'unknown' },
      { ...request, result: 'not-no-effect' },
    ];

    for (const input of invalid)
      await Promise.resolve(expect(invokeMalformedReconciliationRequest(verified, input)).rejects.toThrow());
    await Promise.resolve(
      expect(
        verified.reconcileWorkflowAttempt({ ...request, decision: { ...decision, sha256: '9'.repeat(64) } }),
      ).rejects.toThrow(/reconciliation decision is not bound to work/),
    );
    expect(calls).toBe(0);
    expect(store.readHostStateSnapshot(identity)).toEqual(before);
  });

  test('competing reconciliation proofs commit once and a failed write leaves no authorization behind', async () => {
    commitHostState(fixture());
    const started = store.claimWorkflowAttempt(attemptRequest());

    const request = reconciliationRequest(started),
      before = readPresentSnapshot(store, identity);

    const verified = verifyingStore(database, reconciliationAuthorization);
    database.exec(
      "CREATE TRIGGER fail_resolution BEFORE UPDATE ON agent_host_state WHEN OLD.kind='work' BEGIN SELECT RAISE(ABORT, 'injected reconciliation failure'); END",
    );
    await Promise.resolve(
      expect(verified.reconcileWorkflowAttempt(request)).rejects.toThrow(/injected reconciliation failure/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(before);
    database.exec('DROP TRIGGER fail_resolution');
    const otherDb = new Database(databasePath, { strict: true });
    handles.push(otherDb);
    const other = verifyingStore(otherDb, reconciliationAuthorization);

    const outcomes = await Promise.allSettled([
      verified.reconcileWorkflowAttempt(request),
      other.reconcileWorkflowAttempt(request),
    ]);

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.find((outcome) => outcome.status === 'rejected');
    const rejectionReason: unknown = requiredValue(rejected, 'rejected reconciliation outcome').reason;

    if (!(rejectionReason instanceof Error)) throw new Error('competing reconciliation did not reject with an Error');
    expect(rejectionReason.message).toMatch(/compare-and-swap/);
    expect(readPresentSnapshot(store, identity).workVersion.revision).toBe(before.workVersion.revision + 1);
    expect(readPresentSnapshot(store, identity).ledgerVersion).toEqual(before.ledgerVersion);
  });

  test.each(['completed', 'uncertain'])(
    'lost %s acknowledgment replays after reopen without another write',
    (status) => {
      commitHostState(fixture());
      const receipt = store.claimWorkflowAttempt(attemptRequest());

      const finish = (target: HostStateStore) =>
        status === 'completed'
          ? target.completeWorkflowAttempt(receipt, { answer: 'persisted' })
          : target.markWorkflowAttemptUncertain(receipt);

      const terminal = finish(store);
      const before = readPresentSnapshot(store, identity);
      const reopened = new Database(databasePath, { strict: true });
      handles.push(reopened);
      const other = new HostStateStore(reopened, workspace);
      expect(finish(other)).toEqual(terminal);
      expect(other.readHostStateSnapshot(identity)).toEqual(before);
      expect(() => other.completeWorkflowAttempt(receipt, { answer: 'different' })).toThrow(/completion binding/);

      if (status === 'completed')
        expect(() => other.markWorkflowAttemptUncertain(receipt)).toThrow(/completion binding/);
      expect(() => other.completeWorkflowAttempt(terminal, { answer: 'persisted' })).toThrow(/original start receipt/);
      expect(other.readHostStateSnapshot(identity)).toEqual(before);
    },
  );

  test('host assignment adapter binds the persisted checkpoint, ledger, scope and permit before starting', () => {
    const initial = commitHostState(fixture());
    const invocation = workflowAssignmentFixture(initial);
    const changed = clone(invocation);
    changed.workContext.binding.scope_id = 'foreign-scope';
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/persisted state/);
    changed.workContext.binding = initial.work.binding;
    changed.workContext.permit.lease.ledger_revision++;
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/ledger revision/);
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    expect(store.claimWorkflowAssignment(invocation, '5'.repeat(64)).attempt.status).toBe('started');
    expect(() => store.claimWorkflowAssignment(invocation, '5'.repeat(64))).toThrow(/compare-and-swap/);
  });

  test('protected assignment denial writes neither an attempt nor an approval; successful claim reserves both atomically', async () => {
    let allowed = false;
    let verifierCalls = 0;
    store = new HostStateStore(database, workspace, undefined, undefined, {
      principal: 'fixture:approver',
      verify: async (request) => {
        verifierCalls++;

        if (!allowed) return null;

        return verifiedWorkflowApproval(request);
      },
    });
    const initial = commitHostState(fixture());
    const invocation = protectedInvocation(initial);
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(invocation, '5'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow(/approval denied/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    expect(governanceRows()).toHaveLength(0);
    allowed = true;

    const authorized = await store.claimWorkflowAssignmentWithApproval(
      invocation,
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    expect(authorized.receipt.attempt.status).toBe('started');
    expect(requiredValue(authorized.approval, 'reserved workflow approval').status).toBe('reserved');
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts).toHaveLength(1);
    expect(governanceRows()).toHaveLength(1);
    const entered = store.beginWorkflowAttemptEffect(authorized);
    expect(requiredValue(entered.approval, 'entered workflow approval').status).toBe('commit_unknown');
    const completed = store.completeWorkflowAttemptWithApproval(entered, { accepted: true });
    expect(completed.receipt.attempt.status).toBe('completed');
    expect(requiredValue(completed.approval, 'completed workflow approval').status).toBe('applied');
    allowed = false;

    const replay = await store.claimWorkflowAssignmentWithApproval(
      invocation,
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    expect(replay.receipt.attempt).toEqual(completed.receipt.attempt);
    expect(replay.approval).toBeNull();
    expect(verifierCalls).toBe(2);
    const terminal = readPresentSnapshot(store, identity);
    const approvalsBeforeGate = governanceRows();
    expect(store.openReconciliationGate(reconciliationBinding(terminal)).status).toBe('open');
    expect(governanceRows()).toEqual(approvalsBeforeGate);
    expect(store.readHostStateSnapshot(identity)).toEqual(terminal);
  });

  test('reserved protected attempt can be aborted after restart, but provider-entry uncertainty cannot', async () => {
    let approvalId = 'approval-recovery-1';

    const verifier = {
      principal: 'fixture:approver',
      verify: async (request: Parameters<WorkflowAttemptApprovalVerifier['verify']>[0]) =>
        verifiedWorkflowApproval(request, approvalId),
    };

    store = new HostStateStore(database, workspace, undefined, undefined, verifier);
    const initial = commitHostState(fixture());

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(initial),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    const other = store.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(store, identity), 1));
    reopenStore();
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/work version changed/);
    expect(() => store.abortUnstartedWorkflowAttempt(reserved.receipt)).toThrow(/protected attempt/);
    const recovered = store.abortUnstartedWorkflowAttempt(reserved);
    expect(requiredValue(recovered.work, 'recovered protected work').execution.assignment_attempts).toEqual([
      other.attempt,
    ]);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('aborted');
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/binding invalid/);
    approvalId = 'approval-recovery-2';
    store = new HostStateStore(database, workspace, undefined, undefined, verifier);

    const retry = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(presentSnapshot(recovered)),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    const entered = store.beginWorkflowAttemptEffect(retry);
    expect(requiredValue(entered.approval, 'commit-unknown workflow approval').status).toBe('commit_unknown');
    expect(() => store.abortUnstartedWorkflowAttempt(entered)).toThrow(/reservation receipt invalid/);
    expect(
      requiredValue(
        readPresentSnapshot(store, identity).work.execution.assignment_attempts.at(-1),
        'started retry attempt',
      ).status,
    ).toBe('started');
  });

  test('unprotected pre-provider attempt can be aborted without deleting another assignment', () => {
    const initial = commitHostState(fixture());
    const first = store.claimWorkflowAttempt(attemptRequest(initial, 0));
    const second = store.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(store, identity), 1));
    const foreignIdentity = { ...identity, work_id: 'absent-unprotected-work' };
    const foreignBefore = store.readHostStateSnapshot(foreignIdentity);
    const stateRows = database.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id');
    const rowsBeforeRefusal = stateRows.all();
    expect(foreignBefore.work).toBeNull();
    expect(() => store.abortUnstartedWorkflowAttempt({ ...first, identity: foreignIdentity })).toThrow(
      'unstarted attempt binding invalid',
    );
    expect(stateRows.all()).toEqual(rowsBeforeRefusal);
    expect(store.readHostStateSnapshot(foreignIdentity)).toEqual(foreignBefore);
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts).toEqual([
      first.attempt,
      second.attempt,
    ]);
    expect(database.inTransaction).toBe(false);
    const restored = store.abortUnstartedWorkflowAttempt(first);
    expect(requiredValue(restored.work, 'unprotected abort result').execution.assignment_attempts).toEqual([
      second.attempt,
    ]);
    expect(() => store.abortUnstartedWorkflowAttempt(first)).toThrow(/binding invalid/);
  });

  test('an approval that expires after reservation cannot enter the provider', async () => {
    store = new HostStateStore(database, workspace, undefined, undefined, {
      principal: 'fixture:approver',
      verify: async (request) => {
        const receipt = verifiedWorkflowApproval(request);

        const { evidence_digest: _evidenceDigest, ...unsigned } = {
          ...receipt,
          expires_at: new Date(Date.now() + 800).toISOString(),
        };

        return { ...unsigned, evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) };
      },
    });
    const initial = commitHostState(fixture());

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(initial),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    await new Promise<void>((resolve) => setTimeout(resolve, 900));
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/expired before provider entry/);
    const restored = store.abortUnstartedWorkflowAttempt(reserved);
    expect(requiredValue(restored.work, 'expired approval abort result').execution.assignment_attempts).toEqual([]);
  });

  test('failed provider-entry marker leaves the protected attempt abortable', async () => {
    store = new HostStateStore(database, workspace, undefined, undefined, {
      principal: 'fixture:approver',
      verify: async (request: Parameters<WorkflowAttemptApprovalVerifier['verify']>[0]) =>
        verifiedWorkflowApproval(request),
    });
    const initial = commitHostState(fixture());

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      protectedInvocation(initial),
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    database.exec(
      "CREATE TRIGGER fail_provider_entry BEFORE UPDATE ON agent_host_governance WHEN OLD.kind='approval' BEGIN SELECT RAISE(ABORT, 'injected provider-entry failure'); END",
    );
    expect(() => store.beginWorkflowAttemptEffect(reserved)).toThrow(/injected provider-entry failure/);
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts).toEqual([reserved.receipt.attempt]);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('reserved');
    database.exec('DROP TRIGGER fail_provider_entry');
    const restored = store.abortUnstartedWorkflowAttempt(reserved);
    expect(requiredValue(restored.work, 'provider marker abort result').execution.assignment_attempts).toEqual([]);
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('aborted');
  });

  test('protected approval claim and completion roll back together when either SQLite write fails', async () => {
    store = new HostStateStore(database, workspace, undefined, undefined, {
      principal: 'fixture:approver',
      verify: async (request: Parameters<WorkflowAttemptApprovalVerifier['verify']>[0]) =>
        verifiedWorkflowApproval(request),
    });
    const initial = commitHostState(fixture());
    const invocation = protectedInvocation(initial);
    database.exec(
      "CREATE TRIGGER fail_protected_claim BEFORE UPDATE ON agent_host_state WHEN OLD.kind='work' BEGIN SELECT RAISE(ABORT, 'injected protected claim failure'); END",
    );
    await Promise.resolve(
      expect(
        store.claimWorkflowAssignmentWithApproval(invocation, '5'.repeat(64), 'source.write', 'approvals'),
      ).rejects.toThrow(/injected protected claim failure/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    expect(governanceRows()).toHaveLength(0);
    database.exec('DROP TRIGGER fail_protected_claim');

    const reserved = await store.claimWorkflowAssignmentWithApproval(
      invocation,
      '5'.repeat(64),
      'source.write',
      'approvals',
    );

    const entered = store.beginWorkflowAttemptEffect(reserved);
    database.exec(
      "CREATE TRIGGER fail_protected_completion BEFORE UPDATE ON agent_host_governance WHEN OLD.kind='approval' BEGIN SELECT RAISE(ABORT, 'injected protected completion failure'); END",
    );
    expect(() => store.completeWorkflowAttemptWithApproval(entered, { accepted: true })).toThrow(
      /injected protected completion failure/,
    );
    expect(
      requiredValue(
        readPresentSnapshot(store, identity).work.execution.assignment_attempts.at(-1),
        'started protected attempt',
      ).status,
    ).toBe('started');
    expect(parseJsonRecord(governanceRows()[0]?.payload ?? '').status).toBe('commit_unknown');
    database.exec('DROP TRIGGER fail_protected_completion');
    expect(store.completeWorkflowAttemptWithApproval(entered, { accepted: true }).receipt.attempt.status).toBe(
      'completed',
    );
  });

  test('foreign, stale and forged approval evidence cannot create a protected attempt', async () => {
    let alter: (receipt: ReturnType<typeof verifiedWorkflowApproval>) => ReturnType<typeof verifiedWorkflowApproval> = (
      receipt,
    ) => receipt;

    store = new HostStateStore(database, workspace, undefined, undefined, {
      principal: 'fixture:approver',
      verify: async (request) => alter(verifiedWorkflowApproval(request)),
    });
    const initial = commitHostState(fixture());
    const invocation = protectedInvocation(initial);

    const resign = (receipt: ReturnType<typeof verifiedWorkflowApproval>) => {
      const { evidence_digest: _digest, ...unsigned } = receipt;

      return { ...unsigned, evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) };
    };

    const changes: readonly ((
      receipt: ReturnType<typeof verifiedWorkflowApproval>,
    ) => ReturnType<typeof verifiedWorkflowApproval>)[] = [
      (receipt) => resign({ ...receipt, project: 'foreign-project' }),
      (receipt) => resign({ ...receipt, operation_hash: '0'.repeat(64) }),
      (receipt) => resign({ ...receipt, expires_at: new Date(Date.now() - 1000).toISOString() }),
      (receipt) => ({ ...receipt, evidence_digest: '0'.repeat(64) }),
    ];

    for (const change of changes) {
      alter = change;
      await Promise.resolve(
        expect(
          store.claimWorkflowAssignmentWithApproval(invocation, '5'.repeat(64), 'source.write', 'approvals'),
        ).rejects.toThrow(/approval receipt binding invalid/),
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(initial);
      expect(governanceRows()).toHaveLength(0);
    }
  });

  test('host assignment adapter replays a completed result after a lease revocation without another write', () => {
    const initial = commitHostState(fixture());
    const invocation = workflowAssignmentFixture(initial);
    const started = store.claimWorkflowAssignment(invocation, '5'.repeat(64));
    const completed = store.completeWorkflowAttempt(started, { answer: 'persisted' });
    const revoke = next();
    revoke.nextWork.lease = null;
    const ticket = firstTicket(revoke.nextLedger);
    ticket.generation++;
    revokeTicket(revoke.nextLedger, ticket);
    commitHostState(revoke);
    const beforeReplay = readPresentSnapshot(store, identity);
    const replay = store.claimWorkflowAssignment(invocation, '5'.repeat(64));
    expect(replay.attempt).toEqual(completed.attempt);
    expect(replay.workVersion).toEqual(beforeReplay.workVersion);
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeReplay);
    const changed = clone(invocation);
    changed.workContext.permit.lease.generation++;
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/completed replay lease binding/);
    changed.workContext.permit = { ...invocation.workContext.permit, dispatch_authorized: false };
    expect(() => store.claimWorkflowAssignment(changed, '5'.repeat(64))).toThrow(/assignment permit binding/);
    expect(() => store.claimWorkflowAssignment(invocation, '6'.repeat(64))).toThrow(/request changed/);
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeReplay);
  });

  test('attempt write failure preserves the pair and can be retried before any external effect', () => {
    const initial = commitHostState(fixture());
    database.exec(
      "CREATE TRIGGER fail_attempt BEFORE UPDATE ON agent_host_state WHEN OLD.kind='work' BEGIN SELECT RAISE(ABORT, 'injected attempt failure'); END",
    );
    expect(() => store.claimWorkflowAttempt(attemptRequest(initial))).toThrow(/injected attempt failure/);
    expect(store.readHostStateSnapshot(identity)).toEqual(initial);
    database.exec('DROP TRIGGER fail_attempt');
    expect(store.claimWorkflowAttempt(attemptRequest(initial)).attempt.status).toBe('started');
  });
  test('attempt start and completion write only work; completed replay survives reopening without another write', () => {
    const initial = commitHostState(fixture());
    const started = store.claimWorkflowAttempt(attemptRequest(initial));
    expect(started.attempt.status).toBe('started');
    expect(readPresentSnapshot(store, identity).ledgerVersion).toEqual(initial.ledgerVersion);
    const completed = store.completeWorkflowAttempt(started, { answer: 'persisted' });
    expect(completed.attempt.status).toBe('completed');
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);
    const other = new HostStateStore(reopened, workspace);
    const replay = other.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(other, identity)));
    expect(replay).toEqual(completed);
    expect(readPresentSnapshot(other, identity).ledgerVersion).toEqual(initial.ledgerVersion);
  });

  test('started and uncertain outcomes cannot redispatch; independent assignments keep their own receipts', () => {
    commitHostState(fixture());
    const first = store.claimWorkflowAttempt(attemptRequest());
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/reconciliation/);
    const second = store.claimWorkflowAttempt(attemptRequest(undefined, 1));
    invokeUnknownFunction(store.completeWorkflowAttempt.bind(store), undefined, [second, null]);
    store.markWorkflowAttemptUncertain(first);
    expect(() => store.claimWorkflowAttempt(attemptRequest())).toThrow(/reconciliation/);
    expect(() => store.completeWorkflowAttempt(first, {})).toThrow(/completion binding/);
    expect(readPresentSnapshot(store, identity).work.execution.assignment_attempts.map((x) => x.status)).toEqual([
      'uncertain',
      'completed',
    ]);
  });

  test('attempt admission rejects stale CAS, wrong lease, changed replay input and unversioned v1 state', () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const input = fixture();
    const hostRows = database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY kind,id');

    const catalog = database.query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>(
      'SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name',
    );

    const before = hostRows.all();
    const catalogBefore = catalog.all();

    const invalidIdentities: readonly [WorkState, string][] = [
      [
        { ...input.nextWork, binding: { ...input.nextWork.binding, project_ids: ['zz-foreign', 'aa-foreign'] } },
        'work project identity must be an exact sorted set',
      ],
      [
        {
          ...input.nextWork,
          request_transition: {
            schema: 'WorkRequestTransition/v1',
            request_pointer: 'fixture:unsorted-predecessors',
            native_session_handle: 'fixture:transition-owner',
            predecessor_work_ids: ['zz-predecessor', 'aa-predecessor'],
            successor_work_id: null,
          },
        },
        'request transition identity invalid',
      ],
    ];

    for (const [nextWork, reason] of invalidIdentities) {
      expect(() => commitHostState({ ...input, nextWork })).toThrow(reason);
      expect(hostRows.all()).toEqual(before);
      expect(catalog.all()).toEqual(catalogBefore);
      expect(database.inTransaction).toBe(false);
    }

    expect(Reflect.deleteProperty(input.nextWork.execution, 'assignment_attempts')).toBe(true);
    expect(() => commitHostState(input)).toThrow(/current WorkState/);
    const initial = commitHostState(fixture());
    const stale = attemptRequest(initial);
    expect(() => store.claimWorkflowAttempt({ ...stale, lease: { ...stale.lease, generation: 2 } })).toThrow(
      /lease binding/,
    );
    const receipt = store.claimWorkflowAttempt(stale);
    expect(() => store.claimWorkflowAttempt(stale)).toThrow(/compare-and-swap/);
    store.completeWorkflowAttempt(receipt, {});
    expect(() => store.claimWorkflowAttempt({ ...attemptRequest(), requestDigest: '6'.repeat(64) })).toThrow(
      /request changed/,
    );
    preserveHostFixtureRoot = false;
  });

  test('Host progress preserves an unresolved readonly attempt and its execution-only ownership', async () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const { seed } = await writerFixture();
    const initial = commitHostState(seed);
    expect(firstTicket(initial.ledger).exclusive_resources).toEqual(['execution:work']);
    expect(firstClaim(initial.ledger).resources).toEqual(['execution:work']);
    const started = store.claimWorkflowAssignment(protectedInvocation(initial), '5'.repeat(64));
    expect(started.attempt.status).toBe('started');
    const before = readPresentSnapshot(store, identity);

    const journalRows = () =>
      database
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_mastra_session_ledger'")
        .get()
        ? database
            .query<SessionLedgerSqlRow, []>(
              'SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt',
            )
            .all()
        : null;

    const journal = journalRows();
    expect(() => store.readWorkSessionJournal(identity)).toThrow('journal missing for retained host effects');
    const approvals = governanceRows();
    const advanced = commitHostState(next(before));
    expect(advanced.work.execution.assignment_attempts).toEqual([started.attempt]);
    expect(advanced.work.lease).toEqual(before.work.lease);
    expect(advanced.work.revision).toBe(before.work.revision + 1);
    expect(advanced.work.lifecycle.revision).toBe(before.work.lifecycle.revision + 1);
    expect(advanced.ledger).toEqual({ ...before.ledger, revision: before.ledger.revision + 1 });
    expect(readPresentSnapshot(store, identity)).toEqual(advanced);
    expect(journalRows()).toEqual(journal);
    expect(() => store.readWorkSessionJournal(identity)).toThrow('journal missing for retained host effects');
    expect(governanceRows()).toEqual(approvals);
    preserveHostFixtureRoot = false;
  });

  test('completion after expiry preserves unresolved file ownership until every result is terminal', () => {
    commitHostState(fixture());
    const first = store.claimWorkflowAttempt(attemptRequest());
    const second = store.claimWorkflowAttempt(attemptRequest(undefined, 1));
    const now = Date.now;

    try {
      Date.now = () => now() + 7200000;
      expect(() => store.claimWorkflowAttempt(attemptRequest(undefined, 2))).toThrow(/expired/);
      const completed = store.completeWorkflowAttempt(first, 'observed');
      expect(completed.attempt.status).toBe('completed');
      const expiredSnapshot = readPresentSnapshot(store, identity);
      expect(store.claimWorkflowAttempt(attemptRequest(expiredSnapshot))).toEqual(completed);
      expect(store.readHostStateSnapshot(identity)).toEqual(expiredSnapshot);
    } finally {
      Date.now = now;
    }

    const revoke = next();
    revoke.nextWork.lease = null;
    const ticket = firstTicket(revoke.nextLedger);
    ticket.generation++;
    revokeTicket(revoke.nextLedger, ticket);
    const beforeRevocation = readPresentSnapshot(store, identity);
    expect(() => commitHostState(revoke)).toThrow(/unresolved Source attempt/);
    expect(store.readHostStateSnapshot(identity)).toEqual(beforeRevocation);
    const revokedCompletion = store.completeWorkflowAttempt(second, 'finished');
    expect(revokedCompletion.attempt.status).toBe('completed');
    const terminalRevoke = next();
    terminalRevoke.nextWork.lease = null;
    firstTicket(terminalRevoke.nextLedger).generation++;
    revokeTicket(terminalRevoke.nextLedger, firstTicket(terminalRevoke.nextLedger));
    commitHostState(terminalRevoke);
    const revokedSnapshot = readPresentSnapshot(store, identity);

    const replay = {
      ...attemptRequest(beforeRevocation, 1),
      expectedWork: revokedSnapshot.workVersion,
      expectedLedger: revokedSnapshot.ledgerVersion,
      lease: second.attempt.lease,
    };

    expect(store.claimWorkflowAttempt(replay).attempt).toEqual(revokedCompletion.attempt);
    expect(() => store.claimWorkflowAttempt({ ...replay, lease: { ...replay.lease, generation: 99 } })).toThrow(
      /completed replay lease binding/,
    );
    expect(() => store.claimWorkflowAttempt({ ...replay, requestDigest: '6'.repeat(64) })).toThrow(/request changed/);
    expect(store.readHostStateSnapshot(identity)).toEqual(revokedSnapshot);
    expect(() =>
      store.claimWorkflowAttempt({
        ...attemptRequest(beforeRevocation, 2),
        expectedWork: revokedSnapshot.workVersion,
        expectedLedger: revokedSnapshot.ledgerVersion,
        lease: first.attempt.lease,
      }),
    ).toThrow(/active leased/);
  });

  test('imported migration run requires a trusted typed rebind before ordinary activation', async () => {
    const seed = fixture();
    const sourceSha256 = 'a'.repeat(64);

    const migration: WorkCheckpointMigrationLineage = {
      schema: 'WorkMigrationLineage/v1',
      source_schema: 'WorkCheckpoint/v2',
      source_sha256: sourceSha256,
      source_work_id: 'work',
      source_revision: 'source',
      original_run_id: null,
      continuation_run_id: null,
      migration_id: workMigrationId({
        source_schema: 'WorkCheckpoint/v2',
        source_sha256: sourceSha256,
        source_work_id: 'work',
        source_revision: 'source',
        original_run_id: null,
      }),
      rebind_status: 'pending',
      rebind_receipt: null,
    };

    seed.nextWork.migration = clone(migration);
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;
    seed.nextWork.lease = null;
    const imported = commitHostState(seed);

    const request: Parameters<HostStateStore['rebindMigratedWork']>[0] = {
      identity,
      expectedWork: imported.workVersion,
      expectedLedger: imported.ledgerVersion,
      sourceSha256,
      migrationId: migration.migration_id,
      decisionPointer: 'WORK.md#typed-migration-decision',
      expectedMaintenanceGeneration: imported.maintenanceGeneration,
    };

    const promote = next(imported);
    promote.nextWork.execution.status = 'active';
    promote.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
    expect(() => commitHostState(promote)).toThrow(/current WorkState\/v1/);
    expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    await Promise.resolve(
      expect(store.rebindMigratedWork(request)).rejects.toThrow(/trusted migration rebind verifier required/),
    );
    const principal = 'trusted:migration-host';

    const receipt: MigrationRebindAuthorization = {
      schema: 'MigrationRebind/v1',
      rebind_id: canonicalJsonDigest({
        identity,
        migration_id: migration.migration_id,
        source_sha256: sourceSha256,
        principal,
        decision_pointer: request.decisionPointer,
      }),
      identity,
      principal,
      decision_pointer: request.decisionPointer,
      source_sha256: sourceSha256,
      migration_id: migration.migration_id,
    };

    const verified = new HostStateStore(database, workspace, undefined, { principal, verify: () => receipt });

    for (const changed of [
      { ...request, sourceSha256: 'b'.repeat(64) },
      { ...request, migrationId: 'b'.repeat(64) },
    ]) {
      await Promise.resolve(expect(verified.rebindMigratedWork(changed)).rejects.toThrow(/source binding/));
      expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    }

    const accepted = presentSnapshot(await verified.rebindMigratedWork(request));
    const acceptedMigration = accepted.work.migration;

    if (!acceptedMigration) throw new Error('accepted migration lineage is missing');
    const acceptedRunId = requiredValue(accepted.work.execution.run_id, 'rebound continuation run id');
    expect(acceptedRunId).toMatch(/^[0-9a-f-]{36}$/);
    expect(acceptedMigration).toEqual({
      ...migration,
      continuation_run_id: acceptedRunId,
      rebind_status: 'accepted',
      rebind_receipt: {
        ...receipt,
        issued_run_id: acceptedRunId,
        source_work_digest: imported.workVersion.digest,
      },
    });
    expect(accepted.work.execution.status).toBe('suspended');
    expect(accepted.work.execution.assignment_attempts).toEqual([]);
    const changedRun = next(accepted);
    changedRun.nextWork.execution.run_id = 'caller-chosen-run';
    expect(() => commitHostState(changedRun)).toThrow();
    expect(store.readHostStateSnapshot(identity)).toEqual(accepted);
    const forged = next(accepted);
    const forgedMigration = forged.nextWork.migration;

    if (!forgedMigration?.rebind_receipt) throw new Error('accepted migration receipt fixture is missing');
    forgedMigration.rebind_receipt.decision_pointer = 'WORK.md#forged';
    forgedMigration.rebind_receipt.rebind_id = canonicalJsonDigest({
      identity,
      migration_id: migration.migration_id,
      source_sha256: sourceSha256,
      principal,
      decision_pointer: 'WORK.md#forged',
    });
    expect(() => commitHostState(forged)).toThrow(/migration lineage requires a dedicated rebind/);
    expect(store.readHostStateSnapshot(identity)).toEqual(accepted);
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);

    const replayStore = new HostStateStore(reopened, workspace, undefined, {
      principal,
      verify: () => {
        throw new Error('exact replay must not reverify');
      },
    });

    expect(await replayStore.rebindMigratedWork(request)).toEqual(accepted);
    await Promise.resolve(
      expect(
        replayStore.rebindMigratedWork({
          ...request,
          expectedWork: { ...request.expectedWork, digest: '0'.repeat(64) },
        }),
      ).rejects.toThrow(/replay binding/),
    );
    await Promise.resolve(
      expect(
        replayStore.rebindMigratedWork({
          ...request,
          expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 },
        }),
      ).rejects.toThrow(/replay binding/),
    );
    await Promise.resolve(
      expect(
        replayStore.rebindMigratedWork({
          ...request,
          expectedLedger: { ...request.expectedLedger, digest: '0'.repeat(64) },
        }),
      ).rejects.toThrow(/replay binding/),
    );
    await Promise.resolve(
      expect(replayStore.rebindMigratedWork({ ...request, decisionPointer: 'WORK.md#changed' })).rejects.toThrow(
        /replay binding/,
      ),
    );
    const active = next(accepted);
    active.nextWork.execution.status = 'active';
    active.nextWork.lease = promote.nextWork.lease;
    commitHostState(active);
    expect(store.claimWorkflowAttempt(attemptRequest()).attempt.status).toBe('started');
  });

  test('host keeps every reset source kind suspended until its typed migration rebind', () => {
    for (const [changeKind, digestCharacter] of [
      ['feature', 'a'],
      ['fix', 'b'],
      ['refactor', 'c'],
      ['documentation', 'd'],
    ] as const) {
      const handle = openHostStateDatabase(root, `reset-${changeKind}.db`, workspace);
      admittedHostDatabases.add(handle);
      handles.push(handle);
      const localStore = new HostStateStore(handle, workspace);
      const seed = fixture();
      const sourceSha256 = digestCharacter.repeat(64);
      seed.nextWork.lifecycle.phase = 'PLAN';
      seed.nextWork.lifecycle.change_kind = changeKind;

      const lifecycleReferences: MutableHostStateWrite['nextWork']['lifecycle']['references'] = [
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'source_plan',
          artifact_schema: 'SourcePlan/v1',
          record_id: `source_plan-${changeKind}`,
          path: `.agent/source_plan-${changeKind}.json`,
          sha256: '1'.repeat(64),
          source_revision: seed.nextWork.binding.work_source_revision,
          scope_id: seed.nextWork.binding.scope_id,
          ac_ids: [...seed.nextWork.binding.ac_ids],
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'acceptance_manifest',
          artifact_schema: 'AcceptanceManifest/v1',
          record_id: `acceptance_manifest-${changeKind}`,
          path: `.agent/acceptance_manifest-${changeKind}.json`,
          sha256: '1'.repeat(64),
          source_revision: seed.nextWork.binding.work_source_revision,
          scope_id: seed.nextWork.binding.scope_id,
          ac_ids: [...seed.nextWork.binding.ac_ids],
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'implementation_scope',
          artifact_schema: 'ImplementationScope/v1',
          record_id: `implementation_scope-${changeKind}`,
          path: `.agent/implementation_scope-${changeKind}.json`,
          sha256: '1'.repeat(64),
          source_revision: seed.nextWork.binding.work_source_revision,
          scope_id: seed.nextWork.binding.scope_id,
          ac_ids: [...seed.nextWork.binding.ac_ids],
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current',
        },
      ];

      seed.nextWork.lifecycle.references = lifecycleReferences;
      seed.nextWork.migration = clone({
        schema: 'WorkMigrationLineage/v1',
        source_schema: 'WorkCheckpoint/v2',
        source_sha256: sourceSha256,
        source_work_id: seed.nextWork.binding.lifecycle_work_id,
        source_revision: seed.nextWork.binding.work_source_revision,
        original_run_id: null,
        continuation_run_id: null,
        migration_id: workMigrationId({
          source_schema: 'WorkCheckpoint/v2',
          source_sha256: sourceSha256,
          source_work_id: seed.nextWork.binding.lifecycle_work_id,
          source_revision: seed.nextWork.binding.work_source_revision,
          original_run_id: null,
        }),
        rebind_status: 'pending',
        rebind_receipt: null,
      });
      quiesceImportedState([seed.nextWork], seed.nextLedger);
      seed.nextWork.execution.run_id = null;
      seed.nextWork.execution.assignment_attempts = [];
      const imported = commitHostStateOn(localStore, seed);
      expect(imported.work.lifecycle.phase).toBe('PLAN');
      expect(imported.work.lifecycle.change_kind).toBe(changeKind);
      expect(imported.work.execution.status).toBe('suspended');
      expect(imported.work.execution.run_id).toBeNull();
      expect(imported.work.execution.assignment_attempts).toEqual([]);
      const forbidden = clone(imported);
      forbidden.work.revision++;
      forbidden.work.lifecycle.revision++;
      forbidden.ledger.revision++;
      forbidden.work.execution.status = 'active';
      forbidden.work.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
      expect(() =>
        commitHostStateOn(localStore, {
          expectedWork: imported.workVersion,
          expectedLedger: imported.ledgerVersion,
          nextWork: forbidden.work,
          nextLedger: forbidden.ledger,
        }),
      ).toThrow(/current WorkState\/v1/);
    }
  });

  test('migration identity binds a known original run and rejects an omitted-run digest', () => {
    const lineage: Pick<
      Extract<WorkCheckpointMigrationLineage, { source_schema: 'WorkCheckpoint/v2' }>,
      | 'schema'
      | 'source_schema'
      | 'source_sha256'
      | 'source_work_id'
      | 'source_revision'
      | 'original_run_id'
      | 'continuation_run_id'
    > = {
      schema: 'WorkMigrationLineage/v1',
      source_schema: 'WorkCheckpoint/v2',
      source_sha256: 'a'.repeat(64),
      source_work_id: 'work',
      source_revision: 'source',
      original_run_id: null,
      continuation_run_id: null,
    };

    expect(workMigrationId({ ...lineage, original_run_id: 'original-run' })).not.toBe(workMigrationId(lineage));
    const seed = fixture();
    seed.nextWork.lease = null;
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;
    seed.nextWork.migration = clone({
      ...lineage,
      original_run_id: 'original-run',
      migration_id: workMigrationId(lineage),
      rebind_status: 'pending',
      rebind_receipt: null,
    });
    expect(() => commitHostState(seed)).toThrow(/migration lineage identity invalid/);
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
  });

  test('accepts only a suspended ticket-sourced migration with no fabricated run, lease, or attempt', () => {
    const seed = fixture();
    const sourceSha256 = 'b'.repeat(64);

    const lineage: CoordinationTicketMigrationLineage = {
      schema: 'WorkMigrationLineage/v1',
      source_schema: 'CoordinationTicket/v1',
      source_sha256: sourceSha256,
      source_work_id: 'work',
      source_revision: 'source',
      original_run_id: null,
      continuation_run_id: null,
      migration_id: workMigrationId({
        source_schema: 'CoordinationTicket/v1',
        source_sha256: sourceSha256,
        source_work_id: 'work',
        source_revision: 'source',
        original_run_id: null,
      }),
      rebind_status: 'pending',
      rebind_receipt: null,
      source_ticket: {
        pointer: '/tickets/114',
        ticket_id: 'ticket-work',
        thread_id: 'thread',
        generation: 1,
        contour_keys: ['br:BR-GENERIC', 'sr:SR-GENERIC', 'ac:AC-GENERIC'],
        exclusive_resources: ['file:agent-runtime-new/src/host-state.ts'],
      },
    };

    seed.nextWork.migration = clone(lineage);
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;
    seed.nextWork.execution.assignment_attempts = [];
    seed.nextWork.lease = null;
    expect(commitHostState(seed).work?.migration).toEqual(lineage);
    const invalid = fixture();
    invalid.nextWork.migration = clone(lineage);
    invalid.nextWork.execution.status = 'active';
    invalid.nextWork.execution.run_id = 'invented-run';
    invalid.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
    expect(() => commitHostState(invalid)).toThrow(/current WorkState\/v1/);
  });

  test('migration rebind rejects a work and ledger change during trusted authorization', async () => {
    const seed = fixture();
    seed.nextWork.lease = null;
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;

    const lineage: Pick<
      Extract<WorkCheckpointMigrationLineage, { source_schema: 'WorkCheckpoint/v2' }>,
      | 'schema'
      | 'source_schema'
      | 'source_sha256'
      | 'source_work_id'
      | 'source_revision'
      | 'original_run_id'
      | 'continuation_run_id'
    > = {
      schema: 'WorkMigrationLineage/v1',
      source_schema: 'WorkCheckpoint/v2',
      source_sha256: 'a'.repeat(64),
      source_work_id: 'work',
      source_revision: 'source',
      original_run_id: null,
      continuation_run_id: null,
    };

    seed.nextWork.migration = clone({
      ...lineage,
      migration_id: workMigrationId(lineage),
      rebind_status: 'pending',
      rebind_receipt: null,
    });
    const imported = commitHostState(seed);

    const request: Parameters<HostStateStore['rebindMigratedWork']>[0] = {
      identity,
      expectedWork: imported.workVersion,
      expectedLedger: imported.ledgerVersion,
      sourceSha256: lineage.source_sha256,
      migrationId: requiredMigration(seed.nextWork).migration_id,
      decisionPointer: 'WORK.md#typed-migration-decision',
    };

    const principal = 'trusted:migration-host';

    const authorization: MigrationRebindAuthorization = {
      schema: 'MigrationRebind/v1',
      rebind_id: canonicalJsonDigest({
        identity,
        migration_id: request.migrationId,
        source_sha256: request.sourceSha256,
        principal,
        decision_pointer: request.decisionPointer,
      }),
      identity,
      principal,
      decision_pointer: request.decisionPointer,
      source_sha256: request.sourceSha256,
      migration_id: request.migrationId,
    };

    let competing: PresentHostSnapshot | undefined;

    const verified = new HostStateStore(database, workspace, undefined, {
      principal,
      verify: () => {
        competing = commitHostState(next(imported));

        return authorization;
      },
    });

    await Promise.resolve(expect(verified.rebindMigratedWork(request)).rejects.toThrow(/compare-and-swap|stale/));

    if (!competing) throw new Error('competing migration commit fixture is missing');
    expect(store.readHostStateSnapshot(identity)).toEqual(competing);
    const competingMigration = competing.work.migration;

    if (!competingMigration) throw new Error('competing migration lineage fixture is missing');
    expect(competingMigration.rebind_status).toBe('pending');
  });

  test('migration rebind and rollback-gate close are one SQLite transaction', async () => {
    const seed = fixture();
    seed.nextWork.lease = null;
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;

    const lineage: Pick<
      Extract<WorkCheckpointMigrationLineage, { source_schema: 'WorkCheckpoint/v2' }>,
      | 'schema'
      | 'source_schema'
      | 'source_sha256'
      | 'source_work_id'
      | 'source_revision'
      | 'original_run_id'
      | 'continuation_run_id'
    > = {
      schema: 'WorkMigrationLineage/v1',
      source_schema: 'WorkCheckpoint/v2',
      source_sha256: 'a'.repeat(64),
      source_work_id: 'work',
      source_revision: 'source',
      original_run_id: null,
      continuation_run_id: null,
    };

    seed.nextWork.migration = clone({
      ...lineage,
      migration_id: workMigrationId(lineage),
      rebind_status: 'pending',
      rebind_receipt: null,
    });
    const imported = commitHostState(seed);
    const gate = store.openReconciliationGate(reconciliationBinding(imported));

    const request: Parameters<HostStateStore['rebindMigratedWork']>[0] = {
      identity,
      expectedWork: imported.workVersion,
      expectedLedger: imported.ledgerVersion,
      sourceSha256: lineage.source_sha256,
      migrationId: requiredMigration(seed.nextWork).migration_id,
      decisionPointer: 'WORK.md#typed-migration-decision',
    };

    const principal = 'trusted:migration-host';

    const expectedReceipt: MigrationRebindAuthorization = {
      schema: 'MigrationRebind/v1',
      rebind_id: canonicalJsonDigest({
        identity,
        migration_id: request.migrationId,
        source_sha256: request.sourceSha256,
        principal,
        decision_pointer: request.decisionPointer,
      }),
      identity,
      principal,
      decision_pointer: request.decisionPointer,
      source_sha256: request.sourceSha256,
      migration_id: request.migrationId,
    };

    const withMalformedAuthorizationField = (field: string, value: unknown): MigrationRebindAuthorization => {
      const malformed = { ...expectedReceipt };
      setFixtureField(malformed, field, value);

      return malformed;
    };

    const forgedReceipts: readonly (MigrationRebindAuthorization | null)[] = [
      null,
      { ...expectedReceipt, principal: 'forged' },
      { ...expectedReceipt, decision_pointer: 'WORK.md#forged' },
      { ...expectedReceipt, source_sha256: 'b'.repeat(64) },
      { ...expectedReceipt, migration_id: 'b'.repeat(64) },
      { ...expectedReceipt, identity: { ...identity, project_ids: ['another-project'] } },
      { ...expectedReceipt, rebind_id: 'b'.repeat(64) },
      withMalformedAuthorizationField('issued_run_id', 'caller-chosen-run'),
      withMalformedAuthorizationField('source_work_digest', '0'.repeat(64)),
    ];

    for (const forged of forgedReceipts) {
      const denied = new HostStateStore(database, workspace, undefined, { principal, verify: () => forged });
      await Promise.resolve(expect(denied.rebindMigratedWork(request)).rejects.toThrow(/authorization differs/));
      expect(store.readHostStateSnapshot(identity)).toEqual(imported);
      expect(store.readReconciliationGate()).toEqual(gate);
    }

    let verifyCalls = 0;

    const verified = new HostStateStore(database, workspace, undefined, {
      principal,
      verify: () => {
        verifyCalls++;

        return expectedReceipt;
      },
    });

    for (const stale of [
      { ...request, expectedWork: { ...request.expectedWork, digest: '0'.repeat(64) } },
      { ...request, expectedLedger: { ...request.expectedLedger, digest: '0'.repeat(64) } },
    ]) {
      await Promise.resolve(expect(verified.rebindMigratedWork(stale)).rejects.toThrow());
      expect(verifyCalls).toBe(0);
      expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    }

    database.exec(
      "CREATE TRIGGER deny_migration_gate_close BEFORE UPDATE ON agent_host_reconciliation BEGIN SELECT RAISE(ABORT, 'injected migration gate failure'); END",
    );
    await Promise.resolve(
      expect(verified.rebindMigratedWork(request)).rejects.toThrow(/injected migration gate failure/),
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(imported);
    expect(store.readReconciliationGate()).toEqual(gate);
    database.exec('DROP TRIGGER deny_migration_gate_close');
    const accepted = presentSnapshot(await verified.rebindMigratedWork(request));
    const acceptedMigration = accepted.work.migration;

    if (!acceptedMigration) throw new Error('accepted migration lineage is missing');
    expect(acceptedMigration.rebind_status).toBe('accepted');
    expect(requiredValue(store.readReconciliationGate(), 'accepted reconciliation gate').closed_work_version).toEqual(
      accepted.workVersion,
    );
  });

  test('concurrent migration rebind authorizations commit exactly once', async () => {
    const seed = fixture();
    seed.nextWork.lease = null;
    seed.nextWork.execution.status = 'suspended';
    seed.nextWork.execution.run_id = null;

    const lineage: Pick<
      Extract<WorkCheckpointMigrationLineage, { source_schema: 'WorkCheckpoint/v2' }>,
      | 'schema'
      | 'source_schema'
      | 'source_sha256'
      | 'source_work_id'
      | 'source_revision'
      | 'original_run_id'
      | 'continuation_run_id'
    > = {
      schema: 'WorkMigrationLineage/v1',
      source_schema: 'WorkCheckpoint/v2',
      source_sha256: 'a'.repeat(64),
      source_work_id: 'work',
      source_revision: 'source',
      original_run_id: null,
      continuation_run_id: null,
    };

    seed.nextWork.migration = clone({
      ...lineage,
      migration_id: workMigrationId(lineage),
      rebind_status: 'pending',
      rebind_receipt: null,
    });
    const imported = commitHostState(seed);
    store.openReconciliationGate(reconciliationBinding(imported));

    const request: Parameters<HostStateStore['rebindMigratedWork']>[0] = {
      identity,
      expectedWork: imported.workVersion,
      expectedLedger: imported.ledgerVersion,
      sourceSha256: lineage.source_sha256,
      migrationId: requiredMigration(seed.nextWork).migration_id,
      decisionPointer: 'WORK.md#concurrent-rebind',
    };

    const principal = 'trusted:migration-host';

    const receipt: MigrationRebindAuthorization = {
      schema: 'MigrationRebind/v1',
      rebind_id: canonicalJsonDigest({
        identity,
        migration_id: request.migrationId,
        source_sha256: request.sourceSha256,
        principal,
        decision_pointer: request.decisionPointer,
      }),
      identity,
      principal,
      decision_pointer: request.decisionPointer,
      source_sha256: request.sourceSha256,
      migration_id: request.migrationId,
    };

    const secondDatabase = new Database(databasePath, { strict: true });
    handles.push(secondDatabase);
    let entered = 0;
    let release!: () => void;

    const bothAuthorized = new Promise<void>((resolve) => {
      release = resolve;
    });

    const verify = async () => {
      entered++;

      if (entered === 2) release();
      await bothAuthorized;

      return receipt;
    };

    const left = new HostStateStore(database, workspace, undefined, { principal, verify });
    const right = new HostStateStore(secondDatabase, workspace, undefined, { principal, verify });
    const results = await Promise.allSettled([left.rebindMigratedWork(request), right.rebindMigratedWork(request)]);
    expect(entered).toBe(2);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const accepted = readPresentSnapshot(store, identity);
    const acceptedMigration = accepted.work.migration;

    if (!acceptedMigration) throw new Error('accepted migration lineage is missing');
    expect(accepted.workVersion.revision).toBe(imported.workVersion.revision + 1);
    expect(acceptedMigration.rebind_receipt).toEqual({
      ...receipt,
      issued_run_id: requiredValue(accepted.work.execution.run_id, 'accepted concurrent continuation run id'),
      source_work_digest: imported.workVersion.digest,
    });
    expect(requiredValue(store.readReconciliationGate(), 'accepted reconciliation gate').closed_work_version).toEqual(
      accepted.workVersion,
    );

    const replay = new HostStateStore(database, workspace, undefined, {
      principal,
      verify: () => {
        throw new Error('replay must not authorize again');
      },
    });

    expect(await replay.rebindMigratedWork(request)).toEqual(accepted);
  });

  test('generic paired CAS cannot rewrite attempts; malformed results or forged receipts cannot complete them', () => {
    commitHostState(fixture());
    const receipt = store.claimWorkflowAttempt(attemptRequest());
    const before = readPresentSnapshot(store, identity);
    const edit = next(before);
    edit.nextWork.execution.assignment_attempts = [];
    expect(() => commitHostState(edit)).toThrow(/dedicated transaction/);
    expect(() => store.completeWorkflowAttempt(receipt, undefined)).toThrow();
    expect(() =>
      store.completeWorkflowAttempt(
        { ...receipt, attempt: { ...receipt.attempt, request_digest: '9'.repeat(64) } },
        {},
      ),
    ).toThrow(/completion binding/);
    expect(store.readHostStateSnapshot(identity)).toEqual(before);
  });
  test('exclusive creation, immutable snapshot and close/reopen preserve authority and artifact references', () => {
    expect(store.readHostStateSnapshot(identity)).toEqual({
      work: null,
      ledger: null,
      workVersion: null,
      ledgerVersion: null,
      maintenanceGeneration: 0,
    });
    const input = fixture();
    input.nextWork.artifacts.push(artifact());
    const saved = commitHostState(input);
    expect(Object.isFrozen(saved.work.binding)).toBe(true);
    expect(saved.work.binding.provider_work_item_id).not.toBe(saved.work.binding.lifecycle_work_id);
    expect(() => commitHostState(input)).toThrow(/compare-and-swap/);
    input.nextWork.binding.project_ids.push('late-project');
    firstTicket(input.nextLedger).claim_ids.push('late-claim');
    expect(saved.work.binding.project_ids).toEqual(['project']);
    expect(firstTicket(saved.ledger).claim_ids).toEqual(['claim-work']);
    expect(Object.isFrozen(saved.work.binding.project_ids)).toBe(true);
    expect(Object.isFrozen(firstTicket(saved.ledger).claim_ids)).toBe(true);
    expect(Reflect.set(firstTicket(saved.ledger).claim_ids, '0', 'changed')).toBe(false);
    expect(canonicalJsonDigest(saved.work)).toBe(saved.workVersion.digest);
    expect(canonicalJsonDigest(saved.ledger)).toBe(saved.ledgerVersion.digest);
    closeWorkspaceDatabaseWithAdmission(database);
    handles.pop();
    const reopened = new Database(databasePath, { strict: true });
    handles.push(reopened);
    expect(new HostStateStore(reopened, workspace).readHostStateSnapshot(identity)).toEqual(saved);
  });

  test('commits work and ledger together and rejects competing stale CAS through another handle', () => {
    const saved = commitHostState(fixture());
    const otherDb = new Database(databasePath, { strict: true });
    handles.push(otherDb);
    const other = new HostStateStore(otherDb, workspace);
    const competing = next(presentSnapshot(other.readHostStateSnapshot(identity)));
    const updated = commitHostState(next(saved));
    expect(updated.workVersion.revision).toBe(2);
    expect(updated.ledgerVersion.revision).toBe(2);
    expect(() => commitHostStateOn(other, competing)).toThrow(/compare-and-swap/);
    expect(other.readHostStateSnapshot(identity)).toEqual(updated);
  });

  test('decision references survive progress and reject removal or replacement atomically', () => {
    const created = commitHostState(fixture());
    const append = next(created);
    const decision = { schema: 'DecisionRecord/v1', path: '.agent/decision.json', sha256: '3'.repeat(64) };
    append.nextWork.contracts.decisions.push(decision);
    const saved = commitHostState(append);
    const progressed = commitHostState(next(saved));
    expect(progressed.work.contracts.decisions).toEqual([decision]);

    for (const decisions of [[], [{ ...decision, sha256: '4'.repeat(64) }]]) {
      const invalid = next(progressed);
      invalid.nextWork.contracts.decisions = decisions;
      expect(() => commitHostState(invalid)).toThrow(/decision references/);
      expect(store.readHostStateSnapshot(identity)).toEqual(progressed);
    }
  });

  test('a new work cannot bypass a stale shared-ledger digest', () => {
    const saved = commitHostState(fixture());
    const input = fixture('other', 'file:src/other.ts');
    input.expectedLedger = { ...saved.ledgerVersion, digest: '9'.repeat(64) };
    input.nextLedger.revision = 2;
    includeExistingLedger(input, saved.ledger);
    expect(() => commitHostState(input)).toThrow(/compare-and-swap/);
    expect(store.readHostStateSnapshot({ ...identity, work_id: 'other' }).work).toBeNull();
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  });

  test('the work row identity includes repository and project set, while resource ownership remains workspace-wide', () => {
    const first = commitHostState(fixture());
    const other = fixture('work', 'file:src/other-project.ts');
    other.nextWork.binding.project_ids = ['another-project'];
    setFixtureField(requiredLease(other.nextWork), 'ticket_id', 'other-project-ticket');
    Object.assign(firstTicket(other.nextLedger), {
      project_ids: ['another-project'],
      ticket_id: 'other-project-ticket',
    });
    Object.assign(firstClaim(other.nextLedger), {
      claim_id: 'other-project-claim',
      ticket_id: 'other-project-ticket',
    });
    firstTicket(other.nextLedger).claim_ids = ['other-project-claim'];
    other.expectedLedger = first.ledgerVersion;
    other.nextLedger.revision = 2;
    includeExistingLedger(other, first.ledger);
    const saved = commitHostState(other);
    expect(saved.work.binding.lifecycle_work_id).toBe(first.work.binding.lifecycle_work_id);
    expect(readPresentSnapshot(store, identity).work).toEqual(first.work);
    expect(readPresentSnapshot(store, { ...identity, project_ids: ['another-project'] }).work).toEqual(saved.work);
  });

  test('SQLite failure on second row rolls back first row and allows a later lawful commit', () => {
    const saved = commitHostState(fixture());
    database.exec(
      "CREATE TRIGGER fail_ledger BEFORE UPDATE ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT, 'injected second row failure'); END",
    );
    expect(() => commitHostState(next(saved))).toThrow(/injected second row failure/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    database.exec('DROP TRIGGER fail_ledger');
    expect(commitHostState(next(saved)).work.revision).toBe(2);
  });

  test('first-create failure on ledger insert leaves no work row', () => {
    database.exec(
      "CREATE TRIGGER fail_create BEFORE INSERT ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT, 'injected create failure'); END",
    );
    expect(() => commitHostState(fixture())).toThrow(/injected create failure/);
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
  });

  test.each([
    [
      'old checkpoint',
      (input: MutableHostStateWrite) => {
        setFixtureField(input.nextWork, 'schema', 'WorkCheckpoint/v2');
      },
    ],
    [
      'old ledger',
      (input: MutableHostStateWrite) => {
        setFixtureField(input.nextLedger, 'schema', 'CoordinationLedger/v2');
      },
    ],
    [
      'unknown field',
      (input: MutableHostStateWrite) => {
        setFixtureField(input.nextWork, 'legacy', true);
      },
    ],
    [
      'foreign workspace',
      (input: MutableHostStateWrite) => {
        input.nextWork.workspace_id = '3'.repeat(64);
      },
    ],
    [
      'unsafe implementation path',
      (input: MutableHostStateWrite) => {
        input.nextWork.binding.implementation_paths = ['.git/config'];
      },
    ],
    [
      'unsafe artifact path',
      (input: MutableHostStateWrite) => {
        input.nextWork.contracts.scope.path = '../scope.json';
      },
    ],
    [
      'wrong contract digest',
      (input: MutableHostStateWrite) => {
        input.nextWork.contracts.scope.sha256 = '4'.repeat(64);
      },
    ],
    [
      'legacy artifact reference',
      (input: MutableHostStateWrite) => {
        const ref = artifact();
        setFixtureField(ref, 'schema', 'ResearchResult/v2');
        input.nextWork.artifacts = [ref];
      },
    ],
    [
      'foreign artifact scope',
      (input: MutableHostStateWrite) => {
        const ref = artifact();
        ref.scope_id = 'other';
        input.nextWork.artifacts = [ref];
      },
    ],
    [
      'duplicate artifact identity',
      (input: MutableHostStateWrite) => {
        input.nextWork.artifacts = [artifact(), { ...artifact(), path: '.agent/other.json' }];
      },
    ],
    [
      'inactive resource ownership',
      (input: MutableHostStateWrite) => {
        firstTicket(input.nextLedger).status = 'queued';
      },
    ],
    [
      'expired lease',
      (input: MutableHostStateWrite) => {
        setFixtureField(firstTicket(input.nextLedger), 'expires_at', '2020-01-01T00:00:00Z');
      },
    ],
    [
      'invalid lease date',
      (input: MutableHostStateWrite) => {
        setFixtureField(firstTicket(input.nextLedger), 'expires_at', 'not-a-date');
      },
    ],
    [
      'foreign lease reference',
      (input: MutableHostStateWrite) => {
        setFixtureField(requiredLease(input.nextWork), 'ticket_id', 'other');
      },
    ],
    [
      'unscoped lease resource',
      (input: MutableHostStateWrite) => {
        firstTicket(input.nextLedger).active_resources = ['file:other.ts'];
      },
    ],
    [
      'incomplete leased scope',
      (input: MutableHostStateWrite) => {
        firstTicket(input.nextLedger).active_resources = [];
      },
    ],
    [
      'blocked leased scope',
      (input: MutableHostStateWrite) => {
        input.nextWork.binding.allowed_resources.push('component:pending');
        firstTicket(input.nextLedger).blocked_resources = ['component:pending'];
      },
    ],
    [
      'aliased resource paths',
      (input: MutableHostStateWrite) => {
        input.nextWork.binding.allowed_resources.push('file:SRC/task.ts');
      },
    ],
    [
      'resource duplicate',
      (input: MutableHostStateWrite) => {
        firstTicket(input.nextLedger).blocked_resources = ['file:src/task.ts'];
      },
    ],
    [
      'generation other than one on create',
      (input: MutableHostStateWrite) => {
        setFixtureField(firstTicket(input.nextLedger), 'generation', 2);
        setFixtureField(requiredLease(input.nextWork), 'generation', 2);
      },
    ],
    [
      'revision jump',
      (input: MutableHostStateWrite) => {
        input.nextWork.revision = 3;
      },
    ],
  ])('rejects %s without creating either row', (_name, mutate) => {
    const input = fixture();
    mutate(input);
    expect(() => commitHostState(input)).toThrow();
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
    expect(store.readHostStateSnapshot(identity).ledger).toBeNull();
  });

  test('rejects a Work beyond the canonical depth budget without storing either row', () => {
    type NestedHostFixtureValue = string | NestedHostFixtureValue[];

    const input = fixture();
    let nested: NestedHostFixtureValue = 'project';

    for (let depth = 0; depth < MAX_CANONICAL_DEPTH; depth += 1) nested = [nested];
    setFixtureField(input.nextWork.binding, 'project_ids', nested);
    expect(() => commitHostState(input)).toThrow(/depth budget exceeded/);
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
    expect(store.readHostStateSnapshot(identity).ledger).toBeNull();
  });

  test('rejects unsafe contour keys and schema-valid payloads above the host aggregate limit', () => {
    const unsafe = fixture();
    firstTicket(unsafe.nextLedger).contour_keys.push('file:../escape.ts');
    expect(() => commitHostState(unsafe)).toThrow(/resource file path is unsafe/);
    const oversized = fixture();
    oversized.nextLedger.claims = Array.from({ length: 4096 }, (_, index) => ({
      ...clone(firstClaim(oversized.nextLedger)),
      claim_id: 'claim-oversized-' + index,
    }));
    expect(() => commitHostState(oversized)).toThrow(/node budget|aggregate record limit/);
  });

  test.each([
    [
      'source',
      (data: MutableHostStateWrite) => {
        data.nextWork.binding.work_source_revision = 'changed';
      },
    ],
    [
      'configuration',
      (data: MutableHostStateWrite) => {
        data.nextWork.binding.config_digest = '5'.repeat(64);
      },
    ],
    [
      'run identity',
      (data: MutableHostStateWrite) => {
        data.nextWork.execution.run_id = 'different';
      },
    ],
    [
      'input identity',
      (data: MutableHostStateWrite) => {
        data.nextWork.execution.input_digest = '5'.repeat(64);
      },
    ],
    [
      'reference address',
      (data: MutableHostStateWrite) => {
        data.nextWork.contracts.scope.path = '.agent/moved.json';
      },
    ],
    [
      'artifact removal',
      (data: MutableHostStateWrite) => {
        data.nextWork.artifacts = [];
      },
    ],
    [
      'artifact replacement',
      (data: MutableHostStateWrite) => {
        atIndex(data.nextWork.artifacts, 0, 'artifact').sha256 = '5'.repeat(64);
      },
    ],
    [
      'unfenced owner change',
      (data: MutableHostStateWrite) => {
        firstTicket(data.nextLedger).thread_id = 'other';
        const lease = data.nextWork.lease;

        if (!lease) throw new Error('fixture lease is missing');
        lease.thread_id = 'other';
      },
    ],
    [
      'ticket deletion',
      (data: MutableHostStateWrite) => {
        data.nextWork.lease = null;
        data.nextLedger.tickets = [];
      },
    ],
    [
      'expiry regression',
      (data: MutableHostStateWrite) => {
        firstTicket(data.nextLedger).expires_at = new Date(Date.now() + 1000).toISOString();
      },
    ],
    [
      'wrong expected digest',
      (data: MutableHostStateWrite) => {
        requiredValue(data.expectedWork, 'fixture expected work version').digest = '5'.repeat(64);
      },
    ],
  ])('rejects %s on update and preserves both rows', (_name, mutate) => {
    const input = fixture();
    input.nextWork.artifacts.push(artifact());
    const saved = commitHostState(input);
    const data = next(saved);
    mutate(data);
    expect(() => commitHostState(data)).toThrow();
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  });

  test('allows append-only artifacts, phase progress, lease renewal and explicit fenced revocation', () => {
    const saved = commitHostState(fixture());
    const input = next(saved);
    input.nextWork.artifacts.push(artifact());
    input.nextWork.execution.phase = 'validation';
    setActiveLease(input.nextLedger, new Date(Date.now() + 7200_000).toISOString());
    const progressed = commitHostState(input);
    const revoke = next(progressed);
    revoke.nextWork.lease = null;
    firstTicket(revoke.nextLedger).generation = 2;
    revokeTicket(revoke.nextLedger);
    const revoked = commitHostState(revoke);
    expect(firstTicket(revoked.ledger).generation).toBe(2);
    expect(revoked.work.artifacts).toEqual([artifact()]);
  });

  test('rejects a later active claim behind an earlier blocked FIFO request', () => {
    const earlier = fixture();
    earlier.nextWork.lease = null;
    Object.assign(firstTicket(earlier.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    setFixtureField(firstClaim(earlier.nextLedger), 'status', 'recovered');
    const saved = commitHostState(earlier);
    const later = fixture('other');
    later.expectedLedger = saved.ledgerVersion;
    later.nextLedger.revision = saved.ledger.revision + 1;
    includeExistingLedger(later, saved.ledger);
    expect(() => commitHostState(later)).toThrow(/FIFO/);
  });

  test('rejects shortening a current active claim lease', () => {
    const saved = commitHostState(fixture());
    const input = next(saved);
    setActiveLease(
      input.nextLedger,
      new Date(
        Date.parse(requiredValue(firstTicket(saved.ledger).expires_at, 'current ticket expiry')) - 1000,
      ).toISOString(),
    );
    expect(() => commitHostState(input)).toThrow(/expiry cannot regress/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  });

  test('rejects incomplete operation history and unsupported generation jumps', () => {
    const invalidOperation = fixture();
    invalidOperation.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-incomplete',
      kind: 'release',
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      created_at: new Date().toISOString(),
    });
    expect(() => commitHostState(invalidOperation)).toThrow(/current CoordinationLedger/);
    const missingNotice = fixture();
    missingNotice.nextLedger.dispositions.push({
      schema: 'ConflictDisposition/v1',
      disposition_id: 'disposition-orphan',
      subject_kind: 'notice',
      subject_id: 'notice-missing',
      kind: 'serialize',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/coordination.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(missingNotice)).toThrow(/disposition subject is missing/);
    const invalidContour = fixture();
    invalidContour.nextLedger.contours.push({
      schema: 'ReleaseContour/v1',
      contour_id: 'contour-invalid',
      generation: 1,
      work_ids: [identity.work_id],
      ticket_ids: [firstTicket(invalidContour.nextLedger).ticket_id],
      frozen: true,
      created_at: '2026-09-18T00:00:00.000Z',
      contour_digest: 'f'.repeat(64),
    });
    expect(() => commitHostState(invalidContour)).toThrow(/contour digest binding/);
    const initialHistory = fixture();
    initialHistory.nextLedger.contours.push(frozenContour(initialHistory.nextLedger));
    expect(() => commitHostState(initialHistory)).toThrow(/initial ledger/);
    const saved = commitHostState(fixture());
    const generationJump = next(saved);
    generationJump.nextLedger.open_generation += 2;
    expect(() => commitHostState(generationJump)).toThrow(/generation transition/);

    const progressed = commitHostState(next(saved));
    const backdated = next(progressed);
    backdated.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-backdated',
      kind: 'release',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/release.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(backdated)).toThrow(/new coordination operation revision/);

    const wildcardRelease = next(progressed);
    wildcardRelease.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-wildcard',
      kind: 'release',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/**'],
      from_ledger_revision: progressed.ledger.revision,
      to_ledger_revision: progressed.ledger.revision + 1,
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/release.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(wildcardRelease)).toThrow(/new release operation ticket binding/);
  });

  test('rejects invalid FIFO insertion, unready freeze, orphan retirement and historical claim rewrites', () => {
    const saved = commitHostState(fixture());
    const invalidSequence = fixture('other', 'file:src/other.ts');
    invalidSequence.expectedLedger = saved.ledgerVersion;
    invalidSequence.nextLedger.revision = 2;
    includeExistingLedger(invalidSequence, saved.ledger);
    const insertedTicket = atIndex(invalidSequence.nextLedger.tickets, 1, 'inserted FIFO ticket');
    insertedTicket.sequence++;
    invalidSequence.nextLedger.next_sequence++;
    expect(() => commitHostState(invalidSequence)).toThrow(/FIFO sequence/);

    const unreadyFreeze = next(saved);
    unreadyFreeze.nextLedger.open_generation = 2;
    unreadyFreeze.nextLedger.contours.push(frozenContour(unreadyFreeze.nextLedger));
    expect(() => commitHostState(unreadyFreeze)).toThrow(/frozen prior-generation contour/);

    const orphanRetirement = next(saved);
    orphanRetirement.nextLedger.retirements.push({
      schema: 'CoordinationTicketRetirement/v1',
      retirement_id: 'retirement-orphan',
      work_id: identity.work_id,
      thread_id: 'thread',
      ticket_id: 'ticket-missing',
      generation: 1,
      source_revision: 'source-2',
      ticket_source_revision: 'source',
      superseding_ticket_id: 'ticket-superseding-missing',
      superseding_source_revision: 'source-2',
      from_status: 'active',
      to_status: 'read_only',
      resources: [],
      reason: 'superseded',
      pointer: '.agent/decisions/retirement.json',
      actor: 'principal-1',
      from_revision: 1,
      to_revision: 2,
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      timestamp: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(orphanRetirement)).toThrow(/retirement ticket is missing/);

    const revoke = next(saved);
    firstTicket(revoke.nextLedger).generation = 2;
    revokeTicket(revoke.nextLedger);
    revoke.nextWork.lease = null;
    const revoked = commitHostState(revoke);
    const rewrite = next(revoked);
    setFixtureField(firstClaim(rewrite.nextLedger), 'generation', 2);
    expect(() => commitHostState(rewrite)).toThrow(/claim generation transition/);
  });

  test('binds ticket retirement history to the exact work CAS transition', () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const deadline = performance.now() + 5_000;
    const initial = fixture();
    const retiredTicket = firstTicket(initial.nextLedger);
    const retiredClaim = firstClaim(initial.nextLedger);
    retiredTicket.ticket_id = 'ticket-retired';
    retiredTicket.source_revision = 'source-old';
    retiredTicket.claim_ids = ['claim-retired'];
    retiredClaim.claim_id = 'claim-retired';
    retiredClaim.ticket_id = 'ticket-retired';
    setFixtureField(requiredLease(initial.nextWork), 'ticket_id', 'ticket-retired');
    initial.nextLedger.tickets.push({
      ...clone(retiredTicket),
      ticket_id: 'ticket-superseding',
      source_revision: 'source',
      sequence: 2,
      status: 'queued',
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
    });
    initial.nextLedger.next_sequence = 3;
    const saved = commitHostState(initial);

    const staleRevision = next(saved);
    staleRevision.nextWork.lease = null;
    revokeTicket(staleRevision.nextLedger, firstTicket(staleRevision.nextLedger));
    staleRevision.nextLedger.retirements.push({
      schema: 'CoordinationTicketRetirement/v1',
      retirement_id: 'retirement-stale-work-revision',
      work_id: identity.work_id,
      thread_id: 'thread',
      ticket_id: 'ticket-retired',
      generation: 1,
      source_revision: 'source',
      ticket_source_revision: 'source-old',
      superseding_ticket_id: 'ticket-superseding',
      superseding_source_revision: 'source',
      from_status: 'active',
      to_status: 'read_only',
      resources: ['file:src/task.ts'],
      reason: 'superseded',
      pointer: '.agent/decisions/retirement.json',
      actor: 'principal-1',
      from_revision: 100,
      to_revision: 101,
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      timestamp: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(staleRevision)).toThrow(
      /history transition invalid|coordination rebind binding invalid/,
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    const valid = clone(staleRevision);
    const retirement = atIndex(valid.nextLedger.retirements, 0, 'owned retirement');
    retirement.retirement_id = 'retirement-owned-current-work';
    retirement.from_revision = saved.work.revision;
    retirement.to_revision = valid.nextWork.revision;
    const retired = commitHostState(valid);
    expect(retired.ledger.retirements).toEqual([retirement]);
    expect(retired.work.lease).toBeNull();
    expect(firstTicket(retired.ledger).status).toBe('read_only');
    expect(() => commitHostState(valid)).toThrow('state compare-and-swap conflict');
    expect(store.readHostStateSnapshot(identity)).toEqual(retired);

    if (performance.now() >= deadline) throw new Error('Host ticket retirement fixture exceeded its case deadline');
    preserveHostFixtureRoot = false;
  });

  test('rejects incomplete handoff, cross-generation FIFO bypass and terminal ticket reactivation', () => {
    const incomplete = fixture();
    incomplete.nextWork.lease = null;
    Object.assign(firstTicket(incomplete.nextLedger), {
      status: 'ready_for_handoff',
      active_resources: [],
      expires_at: null,
    });
    firstClaim(incomplete.nextLedger).status = 'recovered';
    expect(() => commitHostState(incomplete)).toThrow(/complete current ownership/);

    const bypass = fixture();

    const laterTicket = {
      ...clone(firstTicket(bypass.nextLedger)),
      ticket_id: 'ticket-later-generation',
      generation: 2,
      sequence: 2,
      claim_ids: ['claim-later-generation'],
    };

    const laterClaim = {
      ...clone(firstClaim(bypass.nextLedger)),
      claim_id: 'claim-later-generation',
      ticket_id: laterTicket.ticket_id,
      generation: 2,
    };

    Object.assign(firstTicket(bypass.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    firstClaim(bypass.nextLedger).status = 'recovered';
    bypass.nextLedger.tickets.push(laterTicket);
    bypass.nextLedger.claims.push(laterClaim);
    bypass.nextLedger.open_generation = 2;
    bypass.nextLedger.next_sequence = 3;
    bypass.nextWork.lease = {
      ticket_id: laterTicket.ticket_id,
      thread_id: laterTicket.thread_id,
      generation: laterTicket.generation,
    };
    expect(() => commitHostState(bypass)).toThrow(/coordination FIFO/);

    const saved = commitHostState(fixture());
    const revoke = next(saved);
    revoke.nextWork.lease = null;
    firstTicket(revoke.nextLedger).generation = 2;
    revokeTicket(revoke.nextLedger);
    const terminal = commitHostState(revoke);
    const reactivate = next(terminal);
    firstTicket(reactivate.nextLedger).status = 'active';
    firstTicket(reactivate.nextLedger).generation = 3;
    firstTicket(reactivate.nextLedger).claim_ids.push('claim-reactivated');
    firstTicket(reactivate.nextLedger).active_resources = ['file:src/task.ts'];
    firstTicket(reactivate.nextLedger).expires_at = '2099-01-01T00:00:00.000Z';
    reactivate.nextLedger.claims.push({
      schema: 'WorkstreamClaim/v1',
      claim_id: 'claim-reactivated',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      generation: 3,
      resources: ['file:src/task.ts'],
      lease_expires_at: '2099-01-01T00:00:00.000Z',
      status: 'active',
      created_at: '2026-09-18T00:00:00.000Z',
      renewed_at: '2026-09-18T00:00:00.000Z',
    });
    reactivate.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 3 };
    expect(() => commitHostState(reactivate)).toThrow(/terminal ticket mutation/);
  });

  test('accepts an authorized notice acknowledgement and partial claim release', () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const deadline = performance.now() + 5_000;
    const first = commitHostState(fixture());
    const queued = fixture('other');
    queued.nextWork.lease = null;
    Object.assign(firstTicket(queued.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    setFixtureField(firstClaim(queued.nextLedger), 'status', 'recovered');
    queued.expectedLedger = first.ledgerVersion;
    queued.nextLedger.revision = 2;
    includeExistingLedger(queued, first.ledger);
    queued.nextLedger.notices.push({
      schema: 'ConflictNotice/v1',
      notice_id: 'notice-shared',
      generation: 1,
      contender_ticket_id: 'ticket-other',
      contender_work_id: 'other',
      owner_ticket_id: 'ticket-work',
      owner_work_id: 'work',
      owner_thread_id: 'thread',
      resources: ['file:src/task.ts'],
      status: 'open',
      acknowledgements: [],
      created_at: '2026-09-18T00:00:00.000Z',
    });
    const terminalNotice = clone(queued);
    atIndex(terminalNotice.nextLedger.notices, 0, 'terminal notice fixture').status = 'acknowledged';
    expect(() => commitHostState(terminalNotice)).toThrow(
      /acknowledged notice requires an acknowledgement|history transition invalid/,
    );
    const queuedSaved = commitHostState(queued);
    const emptyAcknowledgement = next(queuedSaved);
    atIndex(emptyAcknowledgement.nextLedger.notices, 0, 'empty acknowledgement notice').status = 'acknowledged';
    expect(() => commitHostState(emptyAcknowledgement)).toThrow(/acknowledged notice requires an acknowledgement/);
    const acknowledge = next(queuedSaved);
    const acknowledgementNotice = atIndex(acknowledge.nextLedger.notices, 0, 'acknowledged notice');
    acknowledgementNotice.status = 'acknowledged';
    const acknowledgements = acknowledgementNotice.acknowledgements;

    if (!Array.isArray(acknowledgements)) throw new Error('acknowledgement list fixture is missing');
    acknowledgements.push({
      actor: 'principal-other',
      at: '2026-09-18T00:01:00.000Z',
    });
    const acknowledged = commitHostState(acknowledge);
    expect(atIndex(acknowledged.ledger.notices, 0, 'committed acknowledged notice').status).toBe('acknowledged');
    const resolved = next(acknowledged);
    atIndex(resolved.nextLedger.notices, 0, 'resolved notice').status = 'resolved';
    resolved.nextLedger.dispositions.push({
      schema: 'ConflictDisposition/v1',
      disposition_id: 'disposition-unrelated-claim',
      subject_kind: 'claim',
      subject_id: 'claim-other',
      kind: 'recover_expired',
      decided_by: 'principal-other',
      decision_pointer: '.agent/decisions/coordination.json',
      created_at: '2026-09-18T00:02:00.000Z',
    });
    const queuedIdentity = { ...identity, work_id: 'other' };
    expect(() => commitHostState(resolved)).toThrow('resolved notice requires a disposition');
    expect(store.readHostStateSnapshot(queuedIdentity)).toEqual(acknowledged);
    resolved.nextLedger.dispositions.push({
      ...atIndex(resolved.nextLedger.dispositions, 0, 'prior claim disposition'),
      disposition_id: 'disposition-resolve-notice',
      subject_kind: 'notice',
      subject_id: acknowledgementNotice.notice_id,
      kind: 'serialize',
    });
    const settled = commitHostState(resolved);
    expect(atIndex(settled.ledger.notices, 0, 'persisted resolved notice').status).toBe('resolved');
    expect(settled.ledger.dispositions).toEqual(resolved.nextLedger.dispositions);
    expect(() => commitHostState(resolved)).toThrow('state compare-and-swap conflict');
    expect(store.readHostStateSnapshot(queuedIdentity)).toEqual(settled);

    const partialDatabase = new Database(path.join(root, 'partial.sqlite'), { create: true, strict: true });
    handles.push(partialDatabase);
    const partialStore = new HostStateStore(partialDatabase, workspace);
    const initial = fixture();
    initial.nextWork.binding.allowed_resources.push('file:src/second.ts');
    initial.nextWork.lifecycle.scope.allowed_paths.push('src/second.ts');
    firstTicket(initial.nextLedger).contour_keys.push('file:src/second.ts');
    firstTicket(initial.nextLedger).exclusive_resources.push('file:src/second.ts');
    firstTicket(initial.nextLedger).active_resources.push('file:src/second.ts');
    firstClaim(initial.nextLedger).resources.push('file:src/second.ts');
    const partialSaved = commitHostStateOn(partialStore, initial);
    const release = next(partialSaved);
    setFixtureField(firstTicket(release.nextLedger), 'generation', 2);
    firstTicket(release.nextLedger).active_resources = ['file:src/task.ts'];
    setFixtureField(firstClaim(release.nextLedger), 'generation', 2);
    firstClaim(release.nextLedger).resources = ['file:src/task.ts'];
    setFixtureField(requiredLease(release.nextWork), 'generation', 2);
    expect(firstTicket(commitHostStateOn(partialStore, release).ledger).active_resources).toEqual(['file:src/task.ts']);

    if (performance.now() >= deadline) throw new Error('Host notice resolution fixture exceeded its case deadline');
    preserveHostFixtureRoot = false;
  });

  test('rejects duplicate active ownership, active-claim expansion and orphan rebind history', () => {
    const duplicate = fixture();
    duplicate.nextLedger.claims.push({ ...clone(firstClaim(duplicate.nextLedger)), claim_id: 'claim-duplicate' });
    firstTicket(duplicate.nextLedger).claim_ids.push('claim-duplicate');
    expect(() => commitHostState(duplicate)).toThrow(/active claim ownership/);

    const expansionDatabase = new Database(path.join(root, 'expansion.sqlite'), { create: true, strict: true });
    handles.push(expansionDatabase);
    const expansionStore = new HostStateStore(expansionDatabase, workspace);
    const expansionInitial = fixture();
    expansionInitial.nextWork.binding.allowed_resources.push('file:src/second.ts');
    expansionInitial.nextWork.lifecycle.scope.allowed_paths.push('src/second.ts');
    firstTicket(expansionInitial.nextLedger).contour_keys.push('file:src/second.ts');
    firstTicket(expansionInitial.nextLedger).exclusive_resources.push('file:src/second.ts');
    const expansionSaved = commitHostStateOn(expansionStore, expansionInitial);
    const expansion = next(expansionSaved);
    setFixtureField(firstTicket(expansion.nextLedger), 'generation', 2);
    firstTicket(expansion.nextLedger).active_resources.push('file:src/second.ts');
    setFixtureField(firstClaim(expansion.nextLedger), 'generation', 2);
    firstClaim(expansion.nextLedger).resources.push('file:src/second.ts');
    setFixtureField(requiredLease(expansion.nextWork), 'generation', 2);
    expect(() => commitHostStateOn(expansionStore, expansion)).toThrow(/active claim resources cannot expand/);

    const saved = commitHostState(fixture());
    const orphan = next(saved);
    orphan.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-orphan',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-missing',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: [],
      retired_claim_ids: ['claim-missing'],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(orphan)).toThrow(/rebind ticket is missing/);
    const staleRevision = next(saved);
    staleRevision.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-stale-revision',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-work',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: ['file:src/task.ts'],
      retired_claim_ids: [],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: 100,
      to_ledger_revision: 101,
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(staleRevision)).toThrow(
      /history transition invalid|coordination rebind binding invalid/,
    );
  });

  test.each(['explicit', 'omitted'] as const)(
    'accepts an owned scope rebind and claim disposition in one history transition (claimed resources %s)',
    (claimedResourcesMode) => {
      const withClaimedResources = claimedResourcesMode === 'explicit';
      const saved = commitHostState(fixture());
      const input = next(saved);
      input.nextLedger.dispositions.push({
        schema: 'ConflictDisposition/v1',
        disposition_id: 'disposition-recover',
        subject_kind: 'claim',
        subject_id: 'claim-work',
        kind: 'recover_expired',
        decided_by: 'principal-1',
        decision_pointer: '.agent/decisions/coordination.json',
        created_at: '2026-09-18T00:01:00.000Z',
      });

      const scopeRebind = {
        schema: 'CoordinationScopeRebind/v1' as const,
        rebind_id: 'rebind-work',
        work_id: identity.work_id,
        previous_ticket_id: null,
        previous_source_revision: null,
        ticket_id: 'ticket-work',
        thread_id: 'thread',
        source_revision: 'source',
        resources: ['file:src/task.ts'],
      };

      if (withClaimedResources) Object.assign(scopeRebind, { claimed_resources: ['file:src/task.ts'] });

      const completedScopeRebind = Object.assign(scopeRebind, {
        retired_claim_ids: [],
        reason: 'scope correction',
        decided_by: 'principal-1',
        decision_pointer: '.agent/decisions/rebind.json',
        from_ledger_revision: saved.ledger.revision,
        to_ledger_revision: input.nextLedger.revision,
        created_at: '2026-09-18T00:01:00.000Z',
      });

      input.nextLedger.rebinds.push(completedScopeRebind);
      const rebound = commitHostState(input);
      expect(atIndex(rebound.ledger.dispositions, 0, 'committed disposition').subject_id).toBe('claim-work');
      expect(atIndex(rebound.ledger.rebinds, 0, 'committed scope rebind').ticket_id).toBe('ticket-work');
      expect(atIndex(rebound.ledger.rebinds, 0, 'committed scope rebind').claimed_resources).toEqual(
        withClaimedResources ? ['file:src/task.ts'] : undefined,
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(rebound);
    },
  );

  test('accepts a same-ticket retired claim in an owned scope rebind', () => {
    const saved = commitHostState(fixture());
    const input = next(saved);
    input.nextLedger.claims.push({
      ...clone(firstClaim(input.nextLedger)),
      claim_id: 'claim-retired-same-ticket',
      status: 'recovered',
    });
    firstTicket(input.nextLedger).claim_ids.push('claim-retired-same-ticket');
    input.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-retired-same-ticket',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-work',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: ['file:src/task.ts'],
      retired_claim_ids: ['claim-retired-same-ticket'],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: saved.ledger.revision,
      to_ledger_revision: input.nextLedger.revision,
      created_at: '2026-09-18T00:01:00.000Z',
    });
    const rebound = commitHostState(input);
    expect(atIndex(rebound.ledger.rebinds, 0, 'committed same-ticket rebind').retired_claim_ids).toEqual([
      'claim-retired-same-ticket',
    ]);
  });

  test('rejects a rebind that retires a claim from an unrelated ticket', async () => {
    const first = fixture();
    first.nextWork.revision = 7;
    first.nextWork.lifecycle.revision = 7;
    first.nextLedger.revision = 9;
    const second = fixture('other', 'file:src/other.ts');
    second.nextWork.revision = 3;
    second.nextWork.lifecycle.revision = 3;
    const ledger = clone(first.nextLedger);
    ledger.next_sequence = 3;
    ledger.tickets.push({ ...clone(firstTicket(second.nextLedger)), sequence: 2 });
    ledger.claims.push(...clone(second.nextLedger.claims));
    quiesceImportedState([first.nextWork, second.nextWork], ledger);

    const binding = {
      ...reconciliationBinding({ workVersion: { revision: 7, digest: canonicalJsonDigest(first.nextWork) } }),
      work: [
        {
          identity: { ...identity, work_id: 'other' },
          version: { revision: 3, digest: canonicalJsonDigest(second.nextWork) },
        },
        { identity, version: { revision: 7, digest: canonicalJsonDigest(first.nextWork) } },
      ],
    };

    store = maintenanceStore();
    const fence = store.acquireMaintenanceFence(maintenanceBinding());
    store.importReconciledHostState([first.nextWork, second.nextWork], ledger, binding, fence);
    await store.releaseMaintenanceFence(fence);
    const saved = readPresentSnapshot(store, identity);
    const input = next(saved);
    input.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-unrelated-retired-claim',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-work',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: ['file:src/task.ts'],
      retired_claim_ids: ['claim-other'],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: saved.ledger.revision,
      to_ledger_revision: input.nextLedger.revision,
      created_at: '2026-09-18T00:01:00.000Z',
    });
    expect(() => commitHostState(input)).toThrow(/rebind binding invalid/);
  });

  test.each(['accepted', 'feedback', 'rejected'] as const)(
    'requires contour assurance before batching and commits an attributable %s batch decision',
    (decision) => {
      preserveHostFixtureRoot = 'case failed or timed out';
      const deadline = performance.now() + 5_000;

      const rows = () => ({
        host: database.query<HostStateSqlRow, []>('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all(),
        journalSchema: database
          .query<SqliteNameRow, []>("SELECT name FROM sqlite_master WHERE name='agent_host_mastra_session_ledger'")
          .all(),
      });

      const initial = commitHostState(fixture());
      const ready = next(initial);
      ready.nextWork.lease = null;
      firstTicket(ready.nextLedger).status = 'ready_for_handoff';
      const readySaved = commitHostState(ready);

      const emptyFreeze = next(readySaved);
      const { contour_digest: _emptyDigest, ...emptyContour } = frozenContour(emptyFreeze.nextLedger);
      emptyContour.ticket_ids = [];
      emptyContour.work_ids = [];
      emptyFreeze.nextLedger.contours.push({ ...emptyContour, contour_digest: canonicalJsonDigest(emptyContour) });
      emptyFreeze.nextLedger.open_generation++;
      const readyRows = rows();
      expect(readyRows.journalSchema).toEqual([]);
      const readyGovernance = governanceRows();
      expect(() => commitHostState(emptyFreeze)).toThrow(
        'open generation requires one frozen prior-generation contour',
      );
      expect(rows()).toEqual(readyRows);
      expect(governanceRows()).toEqual(readyGovernance);
      expect(database.inTransaction).toBe(false);
      expect(store.readHostStateSnapshot(identity)).toEqual(readySaved);

      const freeze = next(readySaved);
      const contour = frozenContour(freeze.nextLedger);
      freeze.nextLedger.contours.push(contour);
      freeze.nextLedger.open_generation++;
      const frozen = commitHostState(freeze);

      const batch = {
        schema: 'ReleaseBatch/v1',
        batch_id: 'batch-work',
        contour_id: contour.contour_id,
        generation: contour.generation,
        work_ids: [...contour.work_ids],
        operations: [{ order: 1, source: 'src/task.ts', destination: 'target/task.ts', operation: 'copy' }],
        do_not_deploy: [],
        post_deployment_checks: [
          { id: 'check-1', step: 'Run the task.', expected: 'The task succeeds.', ac_refs: ['AC-1'] },
        ],
        status: 'ready_for_user_testing',
        created_at: '2026-09-18T00:02:00.000Z',
      };

      const withoutAssurance = next(frozen);
      withoutAssurance.nextLedger.batches.push(batch);
      expect(() => commitHostState(withoutAssurance)).toThrow(/requires contour assurance/);

      const assurance = next(frozen);
      assurance.nextLedger.operations.push({
        schema: 'CoordinationOperation/v1',
        operation_id: 'assurance-work',
        kind: 'contour_assurance',
        contour_id: contour.contour_id,
        contour_digest: contour.contour_digest,
        integration_work_id: identity.work_id,
        test_receipts: ['test-receipt'],
        review_receipt_ids: ['review-1', 'review-2', 'review-3'],
        reverse_receipt_ids: ['reverse-1', 'reverse-2', 'reverse-3'],
        from_ledger_revision: frozen.ledger.revision,
        to_ledger_revision: frozen.ledger.revision + 1,
        created_at: '2026-09-18T00:03:00.000Z',
      });
      const assured = commitHostState(assurance);
      const directAccepted = next(assured);
      directAccepted.nextLedger.batches.push({
        ...batch,
        status: 'accepted',
        decision_pointer: '.agent/decisions/direct-batch.json',
      });
      firstTicket(directAccepted.nextLedger).status = 'released';
      firstTicket(directAccepted.nextLedger).active_resources = [];
      firstTicket(directAccepted.nextLedger).expires_at = null;
      firstClaim(directAccepted.nextLedger).status = 'released';
      firstClaim(directAccepted.nextLedger).resources = [];
      expect(() => commitHostState(directAccepted)).toThrow(/history transition invalid/);
      const build = next(assured);
      build.nextLedger.batches.push(batch);
      const built = commitHostState(build);
      const journalBefore = rows().journalSchema;
      expect(journalBefore).toEqual([]);
      const governanceBefore = governanceRows();
      const preserved = commitHostState(next(built));
      expect(preserved.ledger.batches).toEqual(built.ledger.batches);
      expect(preserved.ledger.tickets).toEqual(built.ledger.tickets);
      expect(preserved.ledger.claims).toEqual(built.ledger.claims);
      expect(preserved.work.lease).toBeNull();
      expect(rows().journalSchema).toEqual(journalBefore);
      expect(governanceRows()).toEqual(governanceBefore);

      const inconsistent = next(preserved);
      const inconsistentBatch = atIndex(inconsistent.nextLedger.batches, 0, 'inconsistent batch fixture');
      inconsistentBatch.status = decision;
      inconsistentBatch.decision_pointer = '.agent/decisions/batch-work.json';
      const rowsBefore = rows();
      expect(() => commitHostState(inconsistent)).toThrow(
        decision === 'accepted' ? 'atomically release contour tickets' : 'atomically queue contour tickets',
      );
      expect(rows()).toEqual(rowsBefore);
      expect(governanceRows()).toEqual(governanceBefore);

      const decide = next(preserved);
      const decisionBatch = atIndex(decide.nextLedger.batches, 0, 'batch decision fixture');
      decisionBatch.status = decision;
      decisionBatch.decision_pointer = '.agent/decisions/batch-work.json';
      firstTicket(decide.nextLedger).status = decision === 'accepted' ? 'released' : 'queued';
      firstTicket(decide.nextLedger).active_resources = [];
      firstTicket(decide.nextLedger).blocked_resources =
        decision === 'accepted' ? [] : [...firstTicket(decide.nextLedger).exclusive_resources];
      firstTicket(decide.nextLedger).expires_at = null;
      firstClaim(decide.nextLedger).status = 'released';
      firstClaim(decide.nextLedger).resources = [];
      const decided = commitHostState(decide);
      expect(decided.work).toEqual(decide.nextWork);
      expect(decided.ledger).toEqual(decide.nextLedger);
      expect(atIndex(decided.ledger.batches, 0, 'committed batch').status).toBe(decision);
      expect(rows().journalSchema).toEqual(journalBefore);
      expect(governanceRows()).toEqual(governanceBefore);
      const decidedRows = rows();
      expect(() => commitHostState(decide)).toThrow('state compare-and-swap conflict');
      expect(rows()).toEqual(decidedRows);
      expect(governanceRows()).toEqual(governanceBefore);
      expect(store.readHostStateSnapshot(identity)).toEqual(decided);

      if (performance.now() >= deadline) throw new Error('Host batch decision fixture exceeded its case deadline');
      preserveHostFixtureRoot = false;
    },
  );

  test('persists canonical bytes for the same canonical state digest', () => {
    const saved = commitHostState(fixture());

    const rows = database
      .query<Pick<HostStateSqlRow, 'kind' | 'payload'>, []>('SELECT kind, payload FROM agent_host_state ORDER BY kind')
      .all();

    expect(rows).toEqual([
      { kind: 'ledger', payload: canonicalJson(saved.ledger) },
      { kind: 'work', payload: canonicalJson(saved.work) },
    ]);
  });

  test('shared ledger rejects conflicting case-alias claims and permits disjoint work without touching foreign tickets', () => {
    const first = commitHostState(fixture());
    const collision = fixture('other', 'file:SRC/task.ts');
    collision.expectedLedger = first.ledgerVersion;
    collision.nextLedger.revision = 2;
    includeExistingLedger(collision, first.ledger);
    expect(() => commitHostState(collision)).toThrow(/coordination FIFO|conflicting owners/);
    const second = fixture('other', 'file:src/other.ts');
    second.expectedLedger = first.ledgerVersion;
    second.nextLedger.revision = 2;
    includeExistingLedger(second, first.ledger);
    const saved = commitHostState(second);
    const changeForeign = next(saved);
    setActiveLease(changeForeign.nextLedger, new Date(Date.now() + 7200_000).toISOString());
    expect(() => commitHostState(changeForeign)).toThrow(/foreign (ticket|claim)/);
    expect(readPresentSnapshot(store, identity).work).toEqual(first.work);
  });

  test('rejects coordination history appended through a different work identity', () => {
    const first = commitHostState(fixture());
    const other = fixture('other', 'file:src/other.ts');
    other.expectedLedger = first.ledgerVersion;
    other.nextLedger.revision = 2;
    includeExistingLedger(other, first.ledger);
    const saved = commitHostState(other);
    const forged = next(saved);
    forged.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'release-foreign-work',
      kind: 'release',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      from_ledger_revision: saved.ledger.revision,
      to_ledger_revision: saved.ledger.revision + 1,
      decided_by: 'principal-other',
      decision_pointer: '.agent/decisions/foreign-release.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(forged)).toThrow(/history ownership invalid/);
  });

  test('blocked requests grant no ownership', () => {
    const first = commitHostState(fixture());
    const queued = fixture('other');
    queued.nextWork.lease = null;
    Object.assign(firstTicket(queued.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    firstClaim(queued.nextLedger).status = 'recovered';
    queued.expectedLedger = first.ledgerVersion;
    queued.nextLedger.revision = 2;
    includeExistingLedger(queued, first.ledger);
    expect(commitHostState(queued).work.lease).toBeNull();
  });

  test('expired active resources stay occupied until explicit fenced revocation', () => {
    const initial = fixture();
    initial.nextWork.lease = null;
    setActiveLease(initial.nextLedger, '2020-01-01T00:00:00Z');
    const saved = commitHostState(initial);
    const competing = fixture('other');
    competing.expectedLedger = saved.ledgerVersion;
    competing.nextLedger.revision = 2;
    includeExistingLedger(competing, saved.ledger);
    expect(() => commitHostState(competing)).toThrow(/coordination FIFO|conflicting owners/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  });

  test('an expired lease cannot be revived without a new fencing generation', () => {
    const initial = fixture();
    initial.nextWork.lease = null;
    setActiveLease(initial.nextLedger, '2020-01-01T00:00:00Z');
    const saved = commitHostState(initial);
    const renewal = next(saved);
    setActiveLease(renewal.nextLedger, new Date(Date.now() + 3600_000).toISOString());
    renewal.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 1 };
    expect(() => commitHostState(renewal)).toThrow(/fencing generation/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    firstTicket(renewal.nextLedger).generation = 2;
    setFixtureField(requiredValue(activeClaimFor(renewal.nextLedger), 'renewed active claim'), 'generation', 2);
    setFixtureField(requiredLease(renewal.nextWork), 'generation', 2);
    expect(requiredLease(commitHostState(renewal).work).generation).toBe(2);
  });

  test('existing ticket order cannot be changed by a writer for another work', () => {
    const first = commitHostState(fixture());
    const input = fixture('other', 'file:src/other.ts');
    input.expectedLedger = first.ledgerVersion;
    input.nextLedger.revision = 2;
    includeExistingLedger(input, first.ledger);
    const saved = commitHostState(input);
    const reorder = next(saved);
    reorder.nextLedger.tickets.reverse();
    expect(() => commitHostState(reorder)).toThrow(/ticket order/);
    expect(store.readHostStateSnapshot({ ...identity, work_id: 'other' })).toEqual(saved);
  });

  test.each(['payload', 'digest', 'revision'] as const)(
    'detects stored %s corruption before any mutation',
    (field: 'payload' | 'digest' | 'revision') => {
      commitHostState(fixture());
      const value = field === 'revision' ? 99 : 'tampered';

      const sql = {
        payload: "UPDATE agent_host_state SET payload=? WHERE kind='work'",
        digest: "UPDATE agent_host_state SET digest=? WHERE kind='work'",
        revision: "UPDATE agent_host_state SET revision=? WHERE kind='work'",
      }[field];

      database.query<never, [SQLQueryBindings]>(sql).run(value);
      expect(() => store.readHostStateSnapshot(identity)).toThrow();
    },
  );

  test.each(['work', 'ledger'] as const)(
    'rejects a missing %s row rather than recreate partial authority',
    (kind: 'work' | 'ledger') => {
      commitHostState(fixture());
      database.query<never, [string]>('DELETE FROM agent_host_state WHERE kind=?').run(kind);
      expect(() => store.readHostStateSnapshot(identity)).toThrow();
      expect(() => commitHostState(fixture())).toThrow();
    },
  );

  test('requires file-backed recoverable database and rejects nested transaction ownership', () => {
    preserveHostFixtureRoot = 'case failed or timed out';
    const deadline = performance.now() + 5_000;
    const memory = new Database(':memory:');
    handles.push(memory);
    let rejected: unknown;

    try {
      new HostStateStore(memory, workspace);
    } catch (error) {
      rejected = error;
    }

    if (!(rejected instanceof Error)) throw new Error('memory-backed host database was not rejected with an Error');
    expect(Object.getOwnPropertyDescriptor(rejected, 'code')?.value).toBe('GAP-HOST-STATE-001');
    expect(rejected.message).toMatch(/file-backed/);
    const beforeWorkspace = store.readWorkspaceSnapshot();
    expect(beforeWorkspace.work).toEqual([]);
    expect(beforeWorkspace.ledger).toBeNull();

    for (const integerMode of ['number', 'bigint'] as const) {
      const bytesBefore = readFileSync(databasePath);

      const readonlyHandle = new Database(databasePath, {
        readonly: true,
        strict: true,
        safeIntegers: integerMode === 'bigint',
      });

      handles.push(readonlyHandle);
      let primaryFailure: { error: unknown } | undefined;

      try {
        const inspected = new HostStateStore(
          readonlyHandle,
          workspace,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          true,
        );

        const schema = database.query<SqliteMasterRow, []>('SELECT name,sql FROM sqlite_master ORDER BY name');
        const schemaBefore = schema.all();
        const before = store.readHostStateSnapshot(identity);
        expect(
          requiredValue(
            readonlyHandle.query<ScalarCountRow, []>('SELECT COUNT(*) AS count FROM agent_host_state').get(),
            'native integer mode count',
          ).count,
        ).toBe(integerMode === 'bigint' ? 0n : 0);
        expect(inspected.readWorkspaceSnapshot()).toEqual(beforeWorkspace);
        expect(inspected.readHostStateSnapshot(identity)).toEqual(before);
        expect(inspected.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([]);
        expect(() => inspected.recordAdmissionAttempt('readonly-denied', 1, { fixture: true })).toThrow(/readonly/i);
        expect(store.readHostStateSnapshot(identity)).toEqual(before);
        expect(schema.all()).toEqual(schemaBefore);
      } catch (error) {
        primaryFailure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              readonlyHandle.close();
              expect(readFileSync(databasePath)).toEqual(bytesBefore);
            },
          ],
          primaryFailure,
        );
      }
    }

    const empty = new Database(path.join(root, 'read-only-empty.sqlite'), { create: true, strict: true });
    handles.push(empty);
    expect(
      () =>
        new HostStateStore(
          empty,
          workspace,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          true,
        ),
    ).toThrow('read-only Host inspection requires the existing current schema');
    expect(empty.query<SqliteMasterRow, []>('SELECT name,sql FROM sqlite_master ORDER BY name').all()).toEqual([]);
    database.exec('PRAGMA journal_mode=MEMORY');
    expect(() => new HostStateStore(database, workspace)).toThrow(/journal/);
    expect(() => commitHostState(fixture())).toThrow(/journal/);
    database.exec('PRAGMA journal_mode=WAL');
    database.exec('PRAGMA synchronous=OFF');
    expect(() => commitHostState(fixture())).toThrow(/synchronization/);
    database.exec('PRAGMA synchronous=FULL');
    database.transaction(() => {
      expect(() => store.readHostStateSnapshot(identity)).toThrow(/nested/);
      expect(() => commitHostState(fixture())).toThrow(/nested/);
    })();

    if (performance.now() >= deadline) throw new Error('Host readonly database fixture exceeded its case deadline');
    preserveHostFixtureRoot = false;
  });

  test.each(['work-and-ledger', 'governance-reserve', 'governance-transition'])(
    'two independent Bun processes race on %s: exactly one commits',
    async (raceKind) => {
      const saved = commitHostState(fixture());

      const reservation =
        raceKind === 'governance-transition' ? store.reserveOperation('race', operationKey, requestDigest) : null;

      const moduleUrl = new URL('../../src/host-state.ts', import.meta.url).href;

      const racers: {
        child: import('node:child_process').ChildProcessWithoutNullStreams;
        ready: Promise<void>;
        done: Promise<string>;
      }[] = [];

      for (const number of [1, 2]) {
        const input = next(saved);
        input.nextWork.execution.phase = 'racer-' + number;

        const action =
          raceKind === 'work-and-ledger'
            ? `store.compareAndSwapHostState(${JSON.stringify(input)})`
            : raceKind === 'governance-reserve'
              ? `if (!store.reserveOperation('race',${JSON.stringify(operationKey)},${JSON.stringify(requestDigest)})) throw new Error('compare-and-swap conflict')`
              : `store.transitionOperation(${JSON.stringify(reservation)},${JSON.stringify(number === 1 ? 'commit_unknown' : 'aborted')})`;

        const code = `import { HostStateStore, openHostStateDatabase } from ${JSON.stringify(moduleUrl)};
        const db=openHostStateDatabase(${JSON.stringify(root)},${JSON.stringify(path.relative(root, databasePath))},${JSON.stringify(workspace)});
        const store=new HostStateStore(db,${JSON.stringify(workspace)}); console.log('READY');
        process.stdin.once('data',()=>{try {${action};console.log('COMMITTED');}
        catch(error){console.log(/compare-and-swap|state conflict/.test(error.message)?'CONFLICT':'ERROR:'+error.message);}finally{db.close();process.exit(0);}});`;

        const child = spawn(process.execPath, ['--eval', code], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        children.push(child);

        let output = '',
          errors = '';

        let readyResolve!: () => void;

        const ready = new Promise<void>((resolve) => {
          readyResolve = resolve;
        });

        child.stdout.on('data', (data) => {
          output += data;

          if (output.includes('READY')) readyResolve();
        });
        child.stderr.on('data', (data) => {
          errors += data;
        });

        const done = new Promise<string>((resolve, reject) => {
          child.on('error', reject);
          child.on('close', (code) =>
            code === 0 ? resolve(output) : reject(new Error(errors || 'race process failed')),
          );
        });

        const racer = { child, ready, done };
        racers.push(racer);
        await racer.ready;
      }

      for (const racer of racers) racer.child.stdin.end('go\n');
      const results = await Promise.all(racers.map((racer) => racer.done));
      expect(results.filter((result) => result.includes('COMMITTED'))).toHaveLength(1);
      expect(results.filter((result) => result.includes('CONFLICT'))).toHaveLength(1);
      expect(readPresentSnapshot(store, identity).work.revision).toBe(raceKind === 'work-and-ledger' ? 2 : 1);

      if (raceKind !== 'work-and-ledger') expect(governanceRows()).toHaveLength(1);
    },
    15000,
  );
});
