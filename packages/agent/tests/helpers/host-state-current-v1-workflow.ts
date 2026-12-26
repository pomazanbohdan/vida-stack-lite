import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import type { FlowIntent, WorkItemKind } from '../../src/config/runtime-config.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { computeEdictumWorkflowApprovalEvidenceDigest } from '../../src/governance/edictum-boundary.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { createConfiguredMastra } from '../../src/orchestration/mastra-engine.ts';
import { createTestTrustedHostLauncherCapability, createTrustedHostComposition } from '../../src/runtime-kernel.ts';
import { createInitializationBundle } from './init-bundle.ts';
import {
  approvalBinding,
  commitHostState,
  databasePath,
  firstOf,
  firstTicket,
  fixture,
  governanceRows,
  handles,
  identity,
  parseJsonRecord,
  readPresentSnapshot,
  requiredRuntimeWorkflow,
  requiredValue,
  root,
  runtimeConfigPrefix,
  workspace,
} from './host-state-test-shared.ts';
import { hostFixture, database, store } from './host-state-current-v1-context.ts';

export async function runWorkflow(
  workflowId: string,
  intent: FlowIntent,
  kind: WorkItemKind,
  provider: string,
  providerType: string,
) {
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
    .replaceAll('{{PRODUCT_PREFIX}}', runtimeConfigPrefix(firstOf(identity.project_ids, 'workflow project identity')));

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
        workflowExecutionCapability: requiredValue(host.workflowExecutionCapability, 'workflow execution capability'),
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
  hostFixture.setDatabase(new Database(databasePath, { strict: true }));
  handles.push(database);
  hostFixture.setStore(new HostStateStore(database, workspace));
  const resumed = await run(store);
  expect(resumed.failedAssignments).toEqual([]);
  expect(resumed.stageOutputs).toEqual(first.stageOutputs);
  expect(dispatches).toBe(expected.length);
  expect(validations).toBe(expected.length * 2);
  expect(store.readHostStateSnapshot(identity)).toEqual(saved);
}
