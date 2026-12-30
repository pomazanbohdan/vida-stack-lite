import { expect, spyOn } from 'bun:test';
import { observeOwnedDatabaseLifetime } from './run-entrypoint-mutation-support.ts';
import { acquireStorageReadAdmission } from '../../src/config/storage-read-admission.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { inspectHostWorkspaceDatabase, type StateVersion, type WorkIdentity } from '../../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import type { SessionAgentAction } from '../../src/orchestration/session-handoff.ts';
import type { SessionHandoffContext } from '../../src/orchestration/session-handoff.ts';
import type { DeliveredWorkContinuationRequest } from '../../src/orchestration/delivered-work-continuation.ts';
import {
  parseTestRunPayload,
  requireIssuedActions,
  requireNextActions,
  requireStateVersion,
} from './run-entrypoint-test-support.ts';
import { createFixture, runSuccessfully } from './run-entrypoint-shared.ts';
import type { QuerySpyHandle } from './run-entrypoint-shared.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { deriveWorkspaceId, runtimeConfigDigest } from '../../src/index.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import {
  buildSessionBridgeRequest,
  configuredContextForStage,
  MastraSessionBridge,
} from '../../src/orchestration/mastra-session-bridge.ts';
import {
  continuationFixture,
  continuationRequestFor,
  trackContinuationFixtureRoot,
} from './delivered-work-continuation-fixture.ts';
import { applyDeliveredWorkContinuationPlan } from '../../bin/runtime-code-rebind.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

async function checkContextFailureCleanup(args: string[], databasePath: string) {
  const contexts = await import('../../src/orchestration/configured-context.ts');
  const lifetime = await observeOwnedDatabaseLifetime(databasePath);
  const failure = new Error('injected delivered review context failure');

  const context = spyOn(contexts, 'configuredContextForStage').mockImplementation(() => {
    throw failure;
  });

  try {
    await expect(run([...args, '--inspect', 'true'])).rejects.toBe(failure);
    lifetime.assertAllClosed();
  } finally {
    context.mockRestore();
    lifetime.restore();
  }
}

const checkPublicContinuation = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-continuation-'));
  let completed = false;

  try {
    const fixtureSetup = createFixture(root, 'vida-agent', false, (configText) => {
      const workflowMarker = '  implementation_change:\n';
      const workflowStart = configText.indexOf(workflowMarker);
      const nextWorkflowHeader = /\n  [A-Za-z0-9_-]+:\n/g;
      nextWorkflowHeader.lastIndex = workflowStart + workflowMarker.length;
      const nextWorkflowMatch = nextWorkflowHeader.exec(configText);

      if (workflowStart < 0 || !nextWorkflowMatch)
        throw new Error('Implementation-change workflow boundaries are unavailable');
      const nextWorkflowStart = nextWorkflowMatch.index;

      const workflowText = configText.slice(workflowStart, nextWorkflowStart),
        validateStageMarker = '      - id: validate_parallel\n';

      if (workflowText.split(validateStageMarker).length !== 2)
        throw new Error('Implementation-change validation stage is unavailable or ambiguous');

      return (
        configText.slice(0, workflowStart) +
        workflowText.replace(
          validateStageMarker,
          '      - id: validate_parallel\n        context_source_ids:\n          - project-context\n',
        ) +
        configText.slice(nextWorkflowStart)
      );
    });

    const contextSourceBytes = Buffer.from(
        '# Project-owned continuation context\nRetained review instructions for this fixture.\n',
      ),
      contextSourcePath = path.join(root, 'AGENT.sidecar.md');

    writeFileSync(contextSourcePath, contextSourceBytes);
    const { config } = fixtureSetup;

    const workId = 'work-' + randomUUID(),
      nativeSessionHandle = 'fixture-continuation-thread',
      project = config.projects[0],
      sourcePath = path.join(root, 'src', 'task.ts');

    if (!project) throw Error('fixture project is missing');
    const projectId = project.project_id;
    trackContinuationFixtureRoot(root);
    mkdirSync(path.join(root, '.git'), { recursive: true });
    mkdirSync(path.dirname(sourcePath), { recursive: true });
    writeFileSync(sourcePath, 'original current task source\n');

    const repositoryAccess = requireSafeRepositoryAccess(root),
      originalSource = snapshotDeclaredSources(repositoryAccess, ['src/task.ts']),
      workspaceId = deriveWorkspaceId(config.repository.repository_id, root),
      identity: WorkIdentity = {
        repository_id: config.repository.repository_id,
        project_ids: config.projects.map((project) => project.project_id).sort(),
        integrations_digest: loadProjectSetContext(root, config, config.repository.repository_id, [projectId])
          .integrations_digest,
        work_id: workId,
      },
      workItem = {
        schema: 'WorkItem/v1',
        id: workId,
        provider: 'local',
        provider_type: 'Task',
        canonical_kind: 'task',
        intent: 'implementation_change',
        project_id: projectId,
        title: 'Review retained terminal synthesis',
        description: 'Retain the original result for one current read-only review.',
        risk_flags: [],
        labels: [],
      },
      intakePath = `.agent/work/${workId}/local-session-intake.v1.json`,
      intakeBytes = Buffer.from(
        JSON.stringify({
          schema: 'VidaLocalSessionIntake/v1',
          work_item: workItem,
          native_session_handle: nativeSessionHandle,
        }),
      );

    mkdirSync(path.dirname(path.join(root, intakePath)), { recursive: true });
    writeFileSync(path.join(root, intakePath), intakeBytes);

    const fixture = await continuationFixture({
      root,
      config,
      identity,
      workspaceId,
      databasePath: sessionHandoffDatabasePath(root, config),
      repositoryRoot: root,
      workflowId: 'implementation_change',
      nativeSessionHandle,
      runId: 'run-' + randomUUID(),
      workItemDigest: canonicalJsonDigest(workItem),
      intakeArtifacts: [
        {
          artifact_id: 'local-session-intake',
          schema: 'VidaLocalSessionIntake/v1',
          path: intakePath,
          sha256: createHash('sha256').update(intakeBytes).digest('hex'),
          stage_id: 'intake',
          source_revision: originalSource.digest,
          scope_id: 'scope-fixture',
          ac_ids: ['AC-1'],
        },
      ],
      originalSource,
    });

    let snapshotSpy: QuerySpyHandle | undefined;
    let bridgeSpy: QuerySpyHandle | undefined;

    try {
      const currentSourceScope = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']),
        selection: WorkItemSelection = {
          team: 'default-development',
          kind: 'task',
          intent: 'implementation_change',
          project: projectId,
          risk_flags: [],
          labels: [],
        },
        context: SessionHandoffContext = { work_id: workId, attempt: 1, scope_digest: currentSourceScope.digest };

      let candidate: SessionAgentAction | undefined;

      for (let waveIndex = 0; waveIndex < 16 && !candidate; waveIndex++)
        candidate = sessionActionsForWave(config, selection, context, 'implementation_change', waveIndex, []).find(
          (action) => action.stage_id === 'validate_parallel' && action.role === 'correctness-validator',
        );

      if (!candidate) throw Error('fixture correctness validator action is missing');

      const configuredContext = configuredContextForStage(
          root,
          config,
          'implementation_change',
          candidate.stage_id,
          context,
        ),
        actionRequest = buildSessionBridgeRequest({
          runId: fixture.runId,
          workflowId: 'implementation_change',
          configDigest: runtimeConfigDigest(config),
          context,
          waveIndex: candidate.wave_index,
          action: candidate,
          configuredContext,
          priorResults: [],
        }),
        expectedContextEntry = {
          id: 'project-context',
          kind: 'local' as const,
          location: 'AGENT.sidecar.md',
          title: 'Project-owned requirements and source map',
          status: 'local_excerpt' as const,
          sha256: createHash('sha256').update(contextSourceBytes).digest('hex'),
          bytes: contextSourceBytes.length,
          content: contextSourceBytes.toString('utf8'),
          truncated: false,
        },
        expectedContextDigest = canonicalJsonDigest({
          schema: 'ConfiguredContext/v1',
          work_id: workId,
          attempt: 1,
          entries: [expectedContextEntry],
        }),
        request: DeliveredWorkContinuationRequest = continuationRequestFor(fixture, {
          currentSourceScope,
          targetConfigDigest: runtimeConfigDigest(config),
          actionRequest,
        }),
        planBody: Omit<Parameters<typeof applyDeliveredWorkContinuationPlan>[0]['plan'], 'digest'> = {
          schema: 'VidaDeliveredWorkContinuationPlan/v1',
          repair_id: 'run-entry-continuation-' + randomUUID(),
          actor: 'fixture-owner',
          timestamp: new Date().toISOString(),
          source_transition_id: request.sourceTransition.operation_id,
          runtime_code_paths: ['vida-agent/src/runtime-kernel.ts'],
          request,
        },
        plan = { ...planBody, digest: canonicalJsonDigest(planBody) };

      expect(configuredContext?.entries).toEqual([expectedContextEntry]);
      expect(configuredContext?.digest).toBe(expectedContextDigest);
      expect(actionRequest.configured_context_digest).toBe(expectedContextDigest);
      expect(actionRequest.configured_context_files).toEqual([
        { path: 'AGENT.sidecar.md', sha256: expectedContextEntry.sha256 },
      ]);
      expect(configuredContext?.entries[0]?.bytes).toBe(contextSourceBytes.length);
      await applyDeliveredWorkContinuationPlan({
        database: fixture.db,
        root,
        workspaceId,
        plan,
        rebuildPlan: async () => plan,
      });

      const initial = fixture.store.readDeliveredWorkContinuation(identity, 1),
        args = [
          '--project-root',
          root,
          '--repository',
          config.repository.repository_id,
          '--project',
          projectId,
          '--work-path',
          'src/task.ts',
          '--work-id',
          workId,
          '--attempt',
          '1',
          '--scope-digest',
          currentSourceScope.digest,
          '--team',
          'default-development',
          '--kind',
          'task',
          '--intent',
          'implementation_change',
          '--workflow',
          'implementation_change',
        ],
        expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ],
        engine = await import('../../src/orchestration/session-engine-snapshot.ts');

      snapshotSpy = spyOn(engine, 'readSessionEngineSnapshot');
      bridgeSpy = spyOn(MastraSessionBridge, 'open');

      if (!initial) throw Error('fixture continuation state is missing');
      expect(initial.action_status).toBe('unissued');
      fixture.closeDatabase();
      acquireStorageReadAdmission(root, workspaceId, sessionHandoffDatabaseRelativePath(config)).close();

      const contextHostBefore = inspectHostWorkspaceDatabase(
          root,
          sessionHandoffDatabaseRelativePath(config),
          workspaceId,
        ),
        reconciliationProofPath = path.join(root, '.agent', 'work', workId, 'unwritten-reconciliation-proof.json');

      await Promise.resolve(
        expect(
          run([
            ...args,
            ...expected(requireStateVersion(initial.journal.version)),
            '--reconcile',
            reconciliationProofPath,
          ]),
        ).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-EXECUTION-001',
          message: 'Delivered-work review does not permit native-attempt reconciliation.',
        }),
      );
      expect(inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId)).toEqual(
        contextHostBefore,
      );
      expect(existsSync(reconciliationProofPath)).toBe(false);
      expect(snapshotSpy).not.toHaveBeenCalled();
      expect(bridgeSpy).not.toHaveBeenCalled();

      const mismatchedScopeDigest =
        (currentSourceScope.digest[0] === '0' ? '1' : '0') + currentSourceScope.digest.slice(1);

      expect(mismatchedScopeDigest).toMatch(/^[a-f0-9]{64}$/u);

      const mismatchedScopeArgs = args.map((value, index) =>
        args[index - 1] === '--scope-digest' ? mismatchedScopeDigest : value,
      );

      const mismatchedWorkflowArgs = args.map((value, index) =>
        args[index - 1] === '--intent' || args[index - 1] === '--workflow' ? 'task_execution' : value,
      );

      for (const refusalArgs of [mismatchedScopeArgs, mismatchedWorkflowArgs]) {
        await Promise.resolve(
          expect(run([...refusalArgs, '--inspect', 'true'])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Delivered-work review differs from the current Work, Journal or workflow.',
          }),
        );
        expect(inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId)).toEqual(
          contextHostBefore,
        );
        expect(snapshotSpy).not.toHaveBeenCalled();
        expect(bridgeSpy).not.toHaveBeenCalled();
      }

      await checkContextFailureCleanup(args, sessionHandoffDatabasePath(root, config));
      expect(inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId)).toEqual(
        contextHostBefore,
      );
      expect(snapshotSpy).not.toHaveBeenCalled();
      expect(bridgeSpy).not.toHaveBeenCalled();
      const staleContextErrors: unknown[] = [];

      try {
        writeFileSync(contextSourcePath, Buffer.from(contextSourceBytes.toString('utf8') + 'Changed after capture.\n'));
        await Promise.resolve(
          expect(run([...args, '--inspect', 'true'])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Delivered-work review action or configured context is stale.',
          }),
        );
        expect(inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspaceId)).toEqual(
          contextHostBefore,
        );
        expect(snapshotSpy).not.toHaveBeenCalled();
        expect(bridgeSpy).not.toHaveBeenCalled();
      } catch (error) {
        staleContextErrors.push(error);
      } finally {
        try {
          writeFileSync(contextSourcePath, contextSourceBytes);
        } catch (restoreError) {
          staleContextErrors.push(restoreError);
        }
      }

      if (staleContextErrors.length === 1) throw staleContextErrors[0];

      if (staleContextErrors.length > 1)
        throw new AggregateError(staleContextErrors, 'Stale-context assertion and restoration both failed');
      expect(readFileSync(contextSourcePath)).toEqual(contextSourceBytes);
      const inspected = parseTestRunPayload(await runSuccessfully([...args, '--inspect', 'true']));
      expect(inspected.status).toBe('continuation_review_ready');
      const inspectedActions = requireNextActions(inspected);
      expect(inspectedActions).toHaveLength(1);
      expect(inspectedActions[0]?.historical_review_input?.body_sha256).toBe(fixture.capture.body_sha256);
      expect(inspected.accepted_result).toBe(false);
      const assurancePath = path.join(root, '.agent', 'work', workId, 'unissued-assurance.json');
      const hostRelativePath = sessionHandoffDatabaseRelativePath(config);
      expect(existsSync(path.join(root, hostRelativePath))).toBe(true);
      const hostBeforeAssurance = inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId);
      await Promise.resolve(
        expect(
          run([
            ...args,
            ...expected(requireStateVersion(inspected.state_version)),
            '--prepare-assurance',
            assurancePath,
          ]),
        ).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'The retained-source review must be reported before final assurance or correction.',
        }),
      );
      expect(existsSync(assurancePath)).toBe(false);
      expect(inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId)).toEqual(hostBeforeAssurance);
      const witnessDirectory = path.join(root, '.agent', 'cutover', 'unadmitted-witness');
      expect(existsSync(witnessDirectory)).toBe(false);
      expect(hostBeforeAssurance.work.some((entry) => entry.identity.work_id === workId)).toBe(true);
      await Promise.resolve(
        expect(
          run([
            ...args.map((value, index) => (args[index - 1] === '--work-id' ? 'unadmitted-witness-work' : value)),
            '--export-staged-witness',
            'unadmitted-witness',
            '--payload-manifest-sha256',
            'a'.repeat(64),
          ]),
        ).rejects.toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'Current admitted Work lifecycle risk is unavailable.',
        }),
      );
      expect(existsSync(witnessDirectory)).toBe(false);
      expect(inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId)).toEqual(hostBeforeAssurance);

      const issued = parseTestRunPayload(
        await runSuccessfully([
          ...args,
          ...expected(requireStateVersion(inspected.state_version)),
          '--issue-wave',
          'true',
        ]),
      );

      expect(issued.status).toBe('issued');
      const issuedActions = requireIssuedActions(issued);
      expect(issuedActions).toHaveLength(1);
      expect(issuedActions[0]?.historical_review_input?.body_sha256).toBe(fixture.capture.body_sha256);
      const issuedStateVersion = requireStateVersion(issued.state_version);

      const beforeStaleIssue = inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId);
      const lifetime = await observeOwnedDatabaseLifetime(sessionHandoffDatabasePath(root, config));

      try {
        await Promise.resolve(
          expect(
            run([...args, ...expected(requireStateVersion(inspected.state_version)), '--issue-wave', 'true']),
          ).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Delivered-work review Journal version is stale.',
          }),
        );
        lifetime.assertAllClosed();
      } finally {
        lifetime.restore();
      }

      expect(inspectHostWorkspaceDatabase(root, hostRelativePath, workspaceId)).toEqual(beforeStaleIssue);

      const issueRetry = parseTestRunPayload(
        await runSuccessfully([...args, ...expected(issuedStateVersion), '--issue-wave', 'true']),
      );

      expect(issueRetry.status).toBe('wave_retrieved');
      const retryActions = requireIssuedActions(issueRetry);
      expect(retryActions[0]?.issue_id).toBe(issuedActions[0]?.issue_id);
      expect(retryActions[0]?.prior_issue_outcome).toBe('unknown');

      const reportPath = path.join(root, '.agent', 'work', workId, 'review-report.json'),
        observationBody = (summary: string) => {
          const issuedAction = issuedActions[0];

          if (!issuedAction || !isStringValue(issuedAction.issue_id))
            throw Error('historical review issuance is missing');

          const observation = {
            schema: 'VidaSessionObservation/v1',
            action_id: issuedAction.request.action_id,
            issue_id: issuedAction.issue_id,
            agent_id: 'fixture:correctness-validator',
            tool_call_ref: 'fixture:review-call',
            status: 'reported_complete',
            summary,
            output_digest: canonicalJsonDigest(summary),
            evidence_refs: ['fixture:review-evidence'],
          };

          return JSON.stringify(observation);
        };

      const originalReport = observationBody('Reviewed the retained synthesis without accepting it.');
      writeFileSync(reportPath, originalReport);

      const reported = parseTestRunPayload(
        await runSuccessfully([...args, ...expected(issuedStateVersion), '--report', reportPath]),
      );

      expect(reported.status).toBe('continuation_review_reported');
      expect(reported.accepted_result).toBe(false);
      expect(reported.runtime_accepted).toBe(false);

      const retryArgs = [...args, ...expected(requireStateVersion(reported.state_version)), '--report', reportPath];
      const reportRetry = parseTestRunPayload(await runSuccessfully(retryArgs));

      expect(reportRetry.status).toBe('report_retrieved');
      expect(reportRetry.state_version).toEqual(reported.state_version);
      expect(reportRetry.recorded_observation).toEqual(reported.reported_observation);
      writeFileSync(reportPath, observationBody('Conflicting retry must be denied.'));
      await Promise.resolve(expect(run(retryArgs)).rejects.toThrow(/retry differs/));
      writeFileSync(reportPath, originalReport);
      expect(parseTestRunPayload(await runSuccessfully(retryArgs))).toEqual(reportRetry);
      expect(snapshotSpy).not.toHaveBeenCalled();
      expect(bridgeSpy).not.toHaveBeenCalled();
    } finally {
      snapshotSpy?.mockRestore();
      bridgeSpy?.mockRestore();
      fixture.closeDatabase();
    }

    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed run continuation fixture: ${root}\n`);
  }
};

export { checkPublicContinuation };
