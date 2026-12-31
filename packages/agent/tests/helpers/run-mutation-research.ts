import { expect, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import * as fs from 'node:fs';
import path from 'node:path';
import { runReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';
import { run, writeDurable } from '../../bin/run.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import { inspectHostWorkspaceDatabase, type StateVersion } from '../../src/host-state.ts';
import {
  openConfiguredMastraSessionLedger,
  sessionHandoffDatabasePath,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { type SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import * as observedResearchActivation from '../../src/orchestration/observed-research-activation.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.js';
import { pauseReadonlyDispatchHostFixture } from './readonly-dispatch-host-fixture.js';
import { admittedInput, continuationState, createInitialSourceWorkFixture } from './initial-source-work-fixture.js';
import { prepareNativeUnnormalizedSynthesis } from './native-synthesis-correction-fixture.ts';
import {
  parseJsonUnknown,
  parseTestRunPayload,
  requireIssuedActions,
  requireRecord,
  requireStateVersion,
} from './run-entrypoint-test-support.ts';
import { runSourcePrewriterPublicActions } from './public-prewriter-fixture.ts';
import { runSuccessfully } from './run-entrypoint-shared.ts';
import { repositoryRelative } from './run-entrypoint-mutation-support.ts';
import { sourceRunArguments, initialSourceRunArguments, expectedVersionArgs } from './run-mutation-inputs.ts';

type ResearchRunFixture = Awaited<ReturnType<typeof createInitialSourceWorkFixture>>;

function createResearchPair(onRoot: (value: string) => void) {
  return createInitialSourceWorkFixture({ researchSynthesis: true, researchAssignments: 2, onRoot });
}

function researchPairInput(sourceFixture: ResearchRunFixture) {
  const input = admittedInput(sourceFixture);
  const initial = continuationState(sourceFixture);
  const sourceScope = initial.journal.source_scope;
  assert.ok(sourceScope && sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);
  const projectId = sourceFixture.identity.project_ids[0];
  assert.ok(projectId);

  const args = sourceRunArguments(
    sourceFixture,
    projectId,
    sourceFixture.documents[0],
    sourceScope.digest,
    input.selection,
    'task_execution',
  );

  return { args, store: sourceFixture.store, bridge: sourceFixture.bridge, ledger: sourceFixture.ledger };
}

function retainResearchRoot(
  root: string,
  operation: string,
  reason: 'issued-readonly-outcome-unobserved' | 'original-readonly-issue-unknown',
) {
  process.stderr.write(JSON.stringify({ operation, root, cleanup: 'retained', reason }) + '\n');
}

function finishResearchCase(
  completed: boolean,
  failures: unknown[],
  root: string | undefined,
  label: string,
  closeMessage: string,
  incompleteMessage: string,
) {
  if (completed && failures.length === 0) return;

  if (root) process.stderr.write('Retained failed ' + label + ' fixture: ' + root + '\n');

  if (failures.length === 1) throw failures[0];

  if (failures.length > 1) throw new AggregateError(failures, closeMessage);
  throw new Error(incompleteMessage);
}

const checkDeveloperFrontier = async () => {
  let root: string | undefined;
  let fixture: ResearchRunFixture | undefined;
  let sessionLedger: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;
  let completed = false;
  let pendingNativeIssue = false;
  const failures: unknown[] = [];

  try {
    fixture = await createInitialSourceWorkFixture({
      researchSynthesis: true,
      configure: (config) => {
        const contextSource = config.knowledge.sources.find((source) => source.id === 'project-context');

        if (!contextSource || contextSource.kind !== 'local' || contextSource.location !== 'AGENT.sidecar.md')
          throw new Error('Configured context fixture source must be its owned AGENT.sidecar.md file');

        const productContextSource = {
          ...contextSource,
          id: 'project-product-context',
          location: 'docs/PRODUCT.md',
        };

        const taskWorkflow = config.workflows.task_execution;

        if (!taskWorkflow) throw new Error('Configured context fixture task workflow is unavailable');
        let developerStages = 0;

        const stages = taskWorkflow.stages.map((stage) => {
          if (stage.id !== 'develop_task') return stage;
          developerStages += 1;

          return { ...stage, context_source_ids: [contextSource.id, productContextSource.id] };
        });

        if (developerStages !== 1) throw new Error('Configured context fixture developer stage is ambiguous');

        return {
          ...config,
          knowledge: {
            ...config.knowledge,
            sources: [...config.knowledge.sources, productContextSource],
          },
          workflows: {
            ...config.workflows,
            task_execution: { ...taskWorkflow, stages },
          },
        };
      },
      onRoot: (value) => (root = value),
    });
    const sourceFixture = fixture;
    const input = admittedInput(sourceFixture);
    assert.ok(sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);

    const configuredSynthesis = sourceFixture.config.workflows.task_execution?.stages.find(
      (stage) => stage.id === 'synthesize_task',
    );

    assert.ok(configuredSynthesis);
    expect(configuredSynthesis.produces).toContain('ResearchSynthesis/v1');
    await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);

    const produced = await prepareNativeUnnormalizedSynthesis(sourceFixture, {
      stopBeforeSynthesisReport: true,
    });

    expect(produced.originalItem.request.stage_id).toBe('synthesize_task');
    expect(produced.originalItem.observation).toBeNull();
    const synthesisActivation = produced.originalItem.research_activation;
    assert.ok(synthesisActivation);
    expect(produced.validatedSynthesis.schema).toBe('ResearchSynthesis/v1');
    expect(produced.validatedSynthesis.bundle_id).toBe(
      `synthesis-${produced.originalItem.request.action_id.slice(0, 40)}`,
    );
    expect(produced.validatedSynthesis.created_at).toBe(synthesisActivation.use.timestamp);
    expect(produced.validatedSynthesis.updated_at).toBe(synthesisActivation.use.timestamp);

    const projectId = sourceFixture.identity.project_ids[0];
    assert.ok(projectId);
    const args = initialSourceRunArguments(sourceFixture);

    const workFile = (name: string) =>
      path.join(sourceFixture.root, '.agent/work', sourceFixture.identity.work_id, name);

    const reportPath = workFile('synthesis-report.json');

    writeFileSync(reportPath, JSON.stringify(produced.synthesisReport));
    const reportBytes = readFileSync(reportPath);
    expect(reportBytes.length).toBeLessThanOrEqual(32 * 1024);
    const reportArguments = [...args, ...expectedVersionArgs(produced.journal.version), '--report', reportPath];
    const ownerToClose = fixture;
    fixture = undefined;
    await ownerToClose.close();
    const reportedRaw = requireRecord(await runSuccessfully(reportArguments), 'Public synthesis report result');
    const reported = parseTestRunPayload(reportedRaw);
    expect(reported.status).toBe('resumed');
    expect(requireIssuedActions(reported)).toHaveLength(0);
    assert.ok(Array.isArray(reportedRaw.completed_observations));
    expect(reportedRaw.completed_observations).toContainEqual(produced.synthesisReport);

    sessionLedger = openConfiguredMastraSessionLedger(sourceFixture.root);
    const reportedWork = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity).work;
    assert.ok(reportedWork);

    const publicInput = {
      args,
      publicRun: runSuccessfully,
      sync: () => sessionLedger?.resume(sourceFixture.identity.work_id, 1) ?? null,
      repositoryRoot: sourceFixture.root,
      workId: sourceFixture.identity.work_id,
      attempt: 1,
      work: reportedWork,
    };

    const beforePrewriter = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(beforePrewriter);
    expect(beforePrewriter.state.items.length).toBeGreaterThan(0);
    expect(
      beforePrewriter.state.items.every(
        (item) =>
          item.request.stage_id === 'review_source_prewrite' &&
          item.request.workflow_id === 'task_execution' &&
          item.issue_id === null &&
          item.host_reservation === undefined,
      ),
    ).toBe(true);
    const prepared = await runSourcePrewriterPublicActions(publicInput);
    expect(prepared.state.items.some((item) => item.request.stage_id === 'develop_task')).toBe(true);
    expect(prepared.state.items.every((item) => item.issue_id === null && item.host_reservation === undefined)).toBe(
      true,
    );
    const current = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(current);
    expect(current.state.items).toEqual(prepared.state.items);
    const ledgerToClose = sessionLedger;
    sessionLedger = undefined;
    ledgerToClose.close();

    const databaseRelativePath = sessionHandoffDatabaseRelativePath(sourceFixture.config);
    const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);
    const inspected = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);

    const persistedWork = inspected.work.find(
      (entry) => entry.identity.work_id === sourceFixture.identity.work_id,
    )?.state;

    const persistedJournal = inspected.journals.find(
      (entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1,
    )?.state;

    const persistedLedger = inspected.ledger;
    assert.ok(persistedWork && persistedJournal && persistedLedger);
    const priorWriterLease = persistedWork.lease;
    assert.ok(priorWriterLease);

    const priorWriterTicket = persistedLedger.tickets.find((ticket) => ticket.ticket_id === priorWriterLease.ticket_id);

    assert.ok(priorWriterTicket);
    expect(priorWriterTicket.status).toBe('active');
    expect(priorWriterTicket.thread_id).toBe(priorWriterLease.thread_id);
    expect(priorWriterTicket.generation).toBe(priorWriterLease.generation);
    expect(priorWriterTicket.source_revision).toBe(persistedWork.binding.work_source_revision);
    expect(persistedWork.binding.work_source_revision).toBe(sourceFixture.originalSource.digest);

    const writerResources = [
      ...persistedWork.binding.implementation_paths.map((implementationPath) => 'file:' + implementationPath),
      ...priorWriterTicket.exclusive_resources.filter((resource) => !resource.startsWith('file:')),
    ].sort();

    expect(priorWriterTicket.exclusive_resources.some((resource) => resource.startsWith('file:'))).toBe(false);

    const completedSynthesis = persistedJournal.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.request.action_id === produced.originalItem.request.action_id);

    assert.ok(completedSynthesis);
    expect(completedSynthesis.observation).toEqual(produced.synthesisReport);
    const plan = completedSynthesis.research_normalization;
    assert.ok(plan);
    expect(plan.schema).toBe('ObservedSynthesisRecordPlan/v1');
    expect(plan.observation_digest).toBe(canonicalJsonDigest(produced.synthesisReport));
    expect(plan.result_digest).toBe(produced.validatedSynthesis.digest);
    expect(plan.record_path).toBeTypeOf('string');
    expect(plan.record_path.length).toBeGreaterThan(0);
    expect(plan.record_sha256).toBeTypeOf('string');
    expect(plan.record_sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(plan.record_path.startsWith(sourceFixture.config.research_decision.paths.research_records + '/')).toBe(true);
    expect(plan.record_path.endsWith('.synthesis.json')).toBe(true);

    const synthesisArtifacts = persistedWork.artifacts.filter(
      (artifact) =>
        artifact.schema === produced.validatedSynthesis.schema &&
        artifact.stage_id === 'synthesize_task' &&
        artifact.path === plan.record_path &&
        artifact.sha256 === plan.record_sha256,
    );

    expect(synthesisArtifacts).toHaveLength(1);
    const synthesisArtifact = synthesisArtifacts[0];
    assert.ok(synthesisArtifact);
    expect(synthesisArtifact.artifact_id).toBe(produced.validatedSynthesis.bundle_id);
    const synthesisBytes = readFileSync(path.join(sourceFixture.root, synthesisArtifact.path));
    expect(synthesisBytes.length).toBeLessThanOrEqual(64 * 1024);
    expect(createHash('sha256').update(synthesisBytes).digest('hex')).toBe(plan.record_sha256);
    expect(JSON.parse(synthesisBytes.toString('utf8'))).toEqual(produced.validatedSynthesis);
    expect(persistedJournal.items.some((item) => item.request.stage_id === 'develop_task')).toBe(true);
    expect(persistedJournal.items.every((item) => item.issue_id === null && item.host_reservation === undefined)).toBe(
      true,
    );
    expect(
      persistedJournal.completed
        .flatMap((wave) => wave.items)
        .some((item) => item.request.stage_id === 'develop_task' && item.issue_id !== null),
    ).toBe(false);
    expect(readFileSync(reportPath)).toEqual(reportBytes);

    const developerItem = persistedJournal.items.find((item) => item.request.stage_id === 'develop_task');
    assert.ok(developerItem);
    const implementationPaths = reportedWork.lifecycle.scope.implementation_paths;
    expect(implementationPaths.length).toBeGreaterThan(0);

    const implementationBytes = implementationPaths.map(
      (implementationPath) =>
        [implementationPath, readFileSync(path.join(sourceFixture.root, implementationPath))] as const,
    );

    const contextSourceBytes = readFileSync(path.join(sourceFixture.root, 'AGENT.sidecar.md'));
    const productContextBytes = readFileSync(path.join(sourceFixture.root, 'docs/PRODUCT.md'));
    const contextSourceSha256 = createHash('sha256').update(contextSourceBytes).digest('hex');
    const productContextSha256 = createHash('sha256').update(productContextBytes).digest('hex');
    const issueArgs = [...args, ...expectedVersionArgs(current.version), '--issue-wave', 'true'];
    pendingNativeIssue = true;
    const issuedValue = await runSuccessfully(issueArgs);

    const issueResponsePath = workFile('developer-issue-return.json');

    const issueResponseBytes = `${JSON.stringify(issuedValue, null, 2)}\n`;

    if (Buffer.byteLength(issueResponseBytes) > 32 * 1024)
      throw new Error('Public developer issue response exceeds the bounded retained evidence size');
    writeDurable(issueResponsePath, issuedValue);
    const issuedRaw = requireRecord(issuedValue, 'Public developer issue result');
    const issued = parseTestRunPayload(issuedRaw);
    expect(issued.status).toBe('wave_issued');
    const issuedActions = requireIssuedActions(issued);
    expect(issuedActions).toHaveLength(1);
    const issuedDeveloper = issuedActions[0];
    assert.ok(issuedDeveloper);
    const developerIssueId = issuedDeveloper.issue_id;
    assert.ok(isStringValue(developerIssueId));
    const developerHostAttemptId = issuedDeveloper.host_attempt_id;
    assert.ok(isStringValue(developerHostAttemptId));
    expect(issuedDeveloper.request).toEqual(developerItem.request);
    expect(issuedDeveloper.request.schema).toBe('VidaSessionRequest/v1');
    expect(issuedDeveloper.request.run_id).toBe(current.state.run_id);
    expect(issuedDeveloper.request.action_id).toBe(developerItem.request.action_id);
    expect(issuedDeveloper.request.workflow_id).toBe('task_execution');
    expect(issuedDeveloper.request.stage_id).toBe('develop_task');
    expect(issuedDeveloper.request.scope_digest).toBe(sourceFixture.originalSource.digest);
    expect(issuedDeveloper.request.assignment_index).toBe(0);
    expect(issuedDeveloper.action.stage_kind).toBe('develop');
    expect(issuedDeveloper.action.role).toBe('developer-orchestrator');
    expect(issuedDeveloper.action.mutation_scope).toBe('repository_source');
    expect(issuedDeveloper.action.resolved_profile.profile_id).toBe('executor');
    expect(issuedDeveloper.action.resolved_profile.mutation_scope).toBe('repository_source');
    expect(issuedDeveloper.action.consumes).toEqual(['DevelopmentTaskPacket/v1']);
    expect(issuedDeveloper.action.produces).toEqual(['ImplementationResult/v1']);
    const developerContext = issuedDeveloper.configured_context;
    assert.ok(developerContext);
    expect(developerContext.schema).toBe('ConfiguredContext/v1');
    expect(developerContext.work_id).toBe(sourceFixture.identity.work_id);
    expect(developerContext.attempt).toBe(1);
    expect(developerContext.entries).toEqual([
      {
        id: 'project-context',
        kind: 'local',
        location: 'AGENT.sidecar.md',
        title: 'Project-owned requirements and source map',
        status: 'local_excerpt',
        sha256: contextSourceSha256,
        bytes: contextSourceBytes.length,
        content: contextSourceBytes.toString('utf8'),
        truncated: false,
      },
      {
        id: 'project-product-context',
        kind: 'local',
        location: 'docs/PRODUCT.md',
        title: 'Project-owned requirements and source map',
        status: 'local_excerpt',
        sha256: productContextSha256,
        bytes: productContextBytes.length,
        content: productContextBytes.toString('utf8'),
        truncated: false,
      },
    ]);
    expect(developerContext.digest).toMatch(/^[a-f0-9]{64}$/u);
    expect(issuedDeveloper.request.configured_context_digest).toBe(developerContext.digest);
    expect(issuedDeveloper.request.configured_context_files).toEqual([
      {
        path: 'AGENT.sidecar.md',
        sha256: contextSourceSha256,
      },
      {
        path: 'docs/PRODUCT.md',
        sha256: productContextSha256,
      },
    ]);
    const developerPacket = requireRecord(issuedDeveloper.development_packet, 'Issued DevelopmentTaskPacket');
    const packetId = developerPacket.packet_id;
    assert.ok(isStringValue(packetId));
    const packetDigest = developerPacket.digest;
    assert.ok(isStringValue(packetDigest));
    expect(developerPacket.schema).toBe('DevelopmentTaskPacket/v1');
    expect(developerPacket.work_item_id).toBe(sourceFixture.identity.work_id);
    expect(developerPacket.attempt).toBe(1);
    expect(developerPacket.team_id).toBe(input.selection.team);
    expect(developerPacket.workflow_id).toBe('task_execution');
    expect(developerPacket.source_revision).toBe(sourceFixture.originalSource.digest);
    expect(packetId).toMatch(/^[A-Za-z0-9._:-]+$/u);
    expect(packetDigest).toMatch(/^[a-f0-9]{64}$/u);
    expect(developerPacket.owned_paths).toEqual(reportedWork.lifecycle.scope.implementation_paths);
    expect(developerPacket.documentation_refs).toEqual([...sourceFixture.documents, 'AGENT.sidecar.md'].sort());

    sessionLedger = openConfiguredMastraSessionLedger(sourceFixture.root);
    const issuedJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(issuedJournal);
    expect(issued.state_version).toEqual(issuedJournal.version);

    const pendingDeveloper = issuedJournal.state.items.find(
      (item) => item.request.action_id === developerItem.request.action_id,
    );

    assert.ok(pendingDeveloper);
    const hostReservation = pendingDeveloper.host_reservation;
    assert.ok(hostReservation);
    expect(hostReservation.schema).toBe('WorkflowSessionReservation/v1');
    expect(hostReservation.request.workItemId).toBe(sourceFixture.identity.work_id);
    expect(hostReservation.request.workflowId).toBe('task_execution');
    expect(hostReservation.request.stageId).toBe('develop_task');
    expect(hostReservation.request.assignmentIndex).toBe(0);
    expect(hostReservation.request.input).toEqual({
      bindings_manifest_ref: developerItem.request.bindings_manifest_ref,
    });
    expect(hostReservation.receipt.identity).toEqual(sourceFixture.identity);
    expect(pendingDeveloper.issue_id).toBe(developerIssueId);
    expect(hostReservation.receipt.attempt.attempt_id).toBe(developerHostAttemptId);
    expect(hostReservation.approvalAction).toBe('source.write');
    expect(hostReservation.receipt.attempt.status).toBe('started');
    expect(pendingDeveloper.observation).toBeNull();
    expect(
      issuedJournal.state.items.every((item) => item.request.stage_id !== 'develop_task' || item.observation === null),
    ).toBe(true);
    const issuedHost = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
    const issuedWork = issuedHost.work;
    const issuedLedger = issuedHost.ledger;
    assert.ok(issuedWork);
    assert.ok(issuedLedger);
    assert.ok(issuedHost.workVersion);
    expect(hostReservation.receipt.workVersion).toEqual(issuedHost.workVersion);
    const issuedLease = hostReservation.receipt.attempt.lease;
    assert.ok(issuedLease);
    expect(issuedLease.thread_id).toBe(priorWriterLease.thread_id);
    expect(issuedLease.generation).toBe(persistedLedger.open_generation);
    expect(issuedLease.ticket_id).not.toBe(priorWriterLease.ticket_id);
    expect(hostReservation.authorization?.approval?.status).toBe('commit_unknown');
    const activeWriterTicket = issuedLedger.tickets.find((ticket) => ticket.ticket_id === issuedLease.ticket_id);
    assert.ok(activeWriterTicket);
    expect(activeWriterTicket.ticket_id).toBeTruthy();
    expect(activeWriterTicket.ticket_id).not.toBe(priorWriterTicket.ticket_id);
    expect(activeWriterTicket.work_id).toBe(sourceFixture.identity.work_id);
    expect(activeWriterTicket.thread_id).toBe(issuedLease.thread_id);
    expect(activeWriterTicket.generation).toBe(issuedLease.generation);
    expect(activeWriterTicket.source_revision).toBe(persistedWork.binding.work_source_revision);
    expect(activeWriterTicket.status).toBe('active');
    expect(activeWriterTicket.exclusive_resources).toEqual(writerResources);
    expect(activeWriterTicket.active_resources).toEqual(writerResources);
    expect(activeWriterTicket.blocked_resources).toEqual([]);
    expect(activeWriterTicket.claim_ids).toHaveLength(1);
    const activeClaimId = activeWriterTicket.claim_ids[0];
    assert.ok(activeClaimId);
    expect(activeClaimId).not.toBe(priorWriterTicket.claim_ids[0]);
    const activeWriterClaim = issuedLedger.claims.find((claim) => claim.claim_id === activeClaimId);
    assert.ok(activeWriterClaim);
    expect(activeWriterClaim.ticket_id).toBe(activeWriterTicket.ticket_id);
    expect(activeWriterClaim.work_id).toBe(activeWriterTicket.work_id);
    expect(activeWriterClaim.thread_id).toBe(issuedLease.thread_id);
    expect(activeWriterClaim.generation).toBe(issuedLease.generation);
    expect(activeWriterClaim.resources).toEqual(writerResources);
    expect(activeWriterClaim.status).toBe('active');
    expect(issuedLedger.claims.filter((claim) => claim.ticket_id === activeWriterTicket.ticket_id)).toEqual([
      activeWriterClaim,
    ]);

    const releasedPriorTicket = issuedLedger.tickets.find((ticket) => ticket.ticket_id === priorWriterTicket.ticket_id);

    assert.ok(releasedPriorTicket);
    expect(releasedPriorTicket.status).toBe('released');
    expect(releasedPriorTicket.active_resources).toEqual([]);
    expect(issuedWork.lease).toEqual(issuedLease);

    const startedAttempt = issuedWork.execution.assignment_attempts.find(
      (attempt) => attempt.attempt_id === developerHostAttemptId,
    );

    assert.ok(startedAttempt);
    expect(startedAttempt).toEqual(hostReservation.receipt.attempt);
    expect(startedAttempt.status).toBe('started');
    expect(startedAttempt.stage_id).toBe('develop_task');
    expect(startedAttempt.assignment_index).toBe(0);
    const expectedWorkRevision = persistedWork.revision + 2;
    expect(issuedWork).toEqual({
      ...persistedWork,
      revision: expectedWorkRevision,
      lease: issuedLease,
      execution: {
        ...persistedWork.execution,
        assignment_attempts: [...persistedWork.execution.assignment_attempts, hostReservation.receipt.attempt],
      },
      lifecycle: {
        ...persistedWork.lifecycle,
        revision: expectedWorkRevision,
      },
    });

    for (const [implementationPath, bytes] of implementationBytes)
      expect(readFileSync(path.join(sourceFixture.root, implementationPath))).toEqual(bytes);

    const syntheticSummary = 'Controlled unit-test observation; no developer was dispatched.';

    const syntheticObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: issuedDeveloper.request.action_id,
      host_attempt_id: developerHostAttemptId,
      changed_paths: ['docs/PRODUCT.md'],
      issue_id: developerIssueId,
      agent_id: 'fixture:controlled-report',
      tool_call_ref: `fixture:controlled-report:${developerIssueId}`,
      status: 'reported_complete',
      summary: syntheticSummary,
      output_digest: canonicalJsonDigest(syntheticSummary),
      evidence_refs: ['fixture:synthetic-unit-observation'],
    } satisfies SessionBridgeObservation;

    const syntheticReportPath = workFile('controlled-developer-report.json');

    writeDurable(syntheticReportPath, syntheticObservation);
    const reportExpected = expectedVersionArgs(issuedJournal.version);
    const reportArgs = [...args, ...reportExpected, '--report', syntheticReportPath];
    const beforeRefusalHost = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
    const beforeRefusalJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(beforeRefusalJournal);
    const changedProductBytes = Buffer.concat([productContextBytes, Buffer.from('\nControlled fixture output.\n')]);
    const changedSidecarBytes = Buffer.concat([contextSourceBytes, Buffer.from('\nTemporary context drift.\n')]);
    writeFileSync(path.join(sourceFixture.root, 'docs/PRODUCT.md'), changedProductBytes);
    writeFileSync(path.join(sourceFixture.root, 'AGENT.sidecar.md'), changedSidecarBytes);
    const driftedDatabase = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
    await assert.rejects(run(reportArgs), (error) => {
      expect(error).toMatchObject({
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'Configured context changed outside the admitted native output.',
      });

      return true;
    });
    expect(sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity)).toEqual(beforeRefusalHost);
    const afterRefusalJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(afterRefusalJournal);
    expect(afterRefusalJournal).toEqual(beforeRefusalJournal);

    const afterRefusalDatabase = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);

    expect(afterRefusalDatabase).toEqual(driftedDatabase);
    writeFileSync(path.join(sourceFixture.root, 'AGENT.sidecar.md'), contextSourceBytes);
    expect(readFileSync(path.join(sourceFixture.root, 'docs/PRODUCT.md'))).toEqual(changedProductBytes);
    const acceptedRaw = requireRecord(await runSuccessfully(reportArgs), 'Controlled synthetic developer report');
    expect(acceptedRaw.status).toBe('resumed');
    expect(acceptedRaw.completed_observations).toContainEqual(syntheticObservation);
    const acceptedJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(acceptedJournal);

    const completedDeveloper = acceptedJournal.state.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.request.action_id === issuedDeveloper.request.action_id);

    assert.ok(completedDeveloper);
    expect(completedDeveloper.issue_id).toBe(developerIssueId);
    expect(completedDeveloper.observation).toEqual(syntheticObservation);
    const acceptedHost = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
    assert.ok(acceptedHost.work && acceptedHost.ledger);

    const completedAttempt = acceptedHost.work.execution.assignment_attempts.find(
      (attempt) => attempt.attempt_id === developerHostAttemptId,
    );

    assert.ok(completedAttempt);
    expect(completedAttempt.status).toBe('completed');
    assert.ok(acceptedHost.work.lease);

    const executionTicket = acceptedHost.ledger.tickets.find(
      (ticket) => ticket.ticket_id === acceptedHost.work?.lease?.ticket_id,
    );

    assert.ok(executionTicket);
    expect(executionTicket.exclusive_resources).toEqual(['execution:' + sourceFixture.identity.work_id]);

    const releasedWriterTicket = acceptedHost.ledger.tickets.find(
      (ticket) => ticket.ticket_id === issuedLease.ticket_id,
    );

    assert.ok(releasedWriterTicket);
    expect(releasedWriterTicket.status).toBe('released');
    expect(releasedWriterTicket.active_resources).toEqual([]);
    expect(acceptedJournal.state.items.some((item) => item.request.stage_id === 'develop_task')).toBe(false);
    pendingNativeIssue = false;
    const validationVersion = acceptedJournal.version;
    pendingNativeIssue = true;

    const validationRaw = requireRecord(
      await runSuccessfully([...args, ...expectedVersionArgs(validationVersion), '--issue-wave', 'true']),
      'Issued validation wave',
    );

    const validationIssued = parseTestRunPayload(validationRaw);
    expect(validationIssued.status).toBe('wave_issued');
    const validationActions = requireIssuedActions(validationIssued);
    expect(validationActions).toHaveLength(2);
    expect(validationActions.every((item) => item.request.stage_id === 'validate_focused')).toBe(true);
    assert.ok(Array.isArray(validationRaw.issued_actions));

    for (const rawAction of validationRaw.issued_actions) {
      const issuedAction = requireRecord(rawAction, 'Issued validation action');
      const implementation = requireRecord(issuedAction.implementation_result, 'Issued implementation result');
      const packet = requireRecord(issuedAction.development_packet, 'Issued validation packet');
      expect(implementation).toMatchObject({
        schema: 'ImplementationResult/v1',
        packet_id: packet.packet_id,
        implementation_fingerprint: acceptedJournal.state.source_scope?.digest,
        changed_paths: ['docs/PRODUCT.md'],
      });
    }

    const validationJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(validationJournal);
    expect(validationIssued.state_version).toEqual(validationJournal.version);
    expect(validationJournal.state.items.every((item) => item.issue_id !== null && item.observation === null)).toBe(
      true,
    );
    const afterValidationIssue = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
    assert.ok(afterValidationIssue.work?.lease && afterValidationIssue.ledger);
    expect(afterValidationIssue.work.execution.assignment_attempts).toEqual(
      acceptedHost.work.execution.assignment_attempts,
    );

    const validationTicket = afterValidationIssue.ledger.tickets.find(
      (ticket) => ticket.ticket_id === afterValidationIssue.work?.lease?.ticket_id,
    );

    assert.ok(validationTicket);
    expect(validationTicket.exclusive_resources).toEqual(['execution:' + sourceFixture.identity.work_id]);
    expect(validationRaw.validation_receipt_statuses).toEqual([]);
    let validatorVersion = validationJournal.version;

    for (const item of validationActions) {
      const summary = JSON.stringify({
        schema: 'VidaValidatorVerdict/v1',
        verdict: 'pass',
        findings: [],
        evidence_refs: ['local://fixture/controlled-validator-result'],
      });

      const observation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: item.issue_id,
        agent_id: `fixture:validator-${item.request.role}`,
        tool_call_ref: `fixture:validator-${item.request.action_id}`,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['local://fixture/controlled-validator-result'],
      };

      const reportFile = path.join(sourceFixture.root, `validator-${item.request.assignment_index}.json`);
      writeFileSync(reportFile, JSON.stringify(observation), { flag: 'wx' });

      const reported = parseTestRunPayload(
        await runSuccessfully([...args, ...expectedVersionArgs(validatorVersion), '--report', reportFile]),
      );

      validatorVersion = requireStateVersion(reported.state_version);
      const observedJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
      assert.ok(observedJournal);

      const observedItems: readonly unknown[] = [
        ...observedJournal.state.items,
        ...observedJournal.state.completed.flatMap((wave) => wave.items),
      ];

      const observedItem = requireRecord(
        observedItems.find((candidate) => {
          const entry = requireRecord(candidate, 'Observed validator journal item');

          return requireRecord(entry.request, 'Observed validator request').action_id === item.request.action_id;
        }),
        'Matching observed validator journal item',
      );

      expect(observedItem.issue_id).toBe(item.issue_id);
      expect(observedItem.observation).toEqual(observation);
    }

    pendingNativeIssue = false;
    const nextJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
    assert.ok(nextJournal);
    expect(nextJournal.state.items.every((item) => item.issue_id === null)).toBe(true);
    expect(
      nextJournal.state.items.every((item) => {
        const stage = sourceFixture.config.workflows.task_execution?.stages.find(
          (entry) => entry.id === item.request.stage_id,
        );

        return stage?.kind === 'test' && stage.consumes.includes('ValidationReceipt/v1');
      }),
    ).toBe(true);
    pendingNativeIssue = true;

    const testerRaw = requireRecord(
      await runSuccessfully([...args, ...expectedVersionArgs(validatorVersion), '--issue-wave', 'true']),
      'Issued tester with observed validation receipts',
    );

    expect(testerRaw.status).toBe('wave_issued');
    const testerActions = requireIssuedActions(parseTestRunPayload(testerRaw));
    expect(testerActions).toHaveLength(nextJournal.state.items.length);
    expect(testerActions.map((item) => item.request.action_id)).toEqual(
      nextJournal.state.items.map((item) => item.request.action_id),
    );
    assert.ok(Array.isArray(testerRaw.validation_receipt_statuses));
    expect(testerRaw.validation_receipt_statuses).toHaveLength(validationActions.length);
    expect(
      testerRaw.validation_receipt_statuses
        .map((value) => {
          const receipt = requireRecord(value, 'Observed validation receipt status');
          expect(receipt.receipt_id).toMatch(/^validation-[a-f0-9]{40}$/);
          expect(receipt.verdict).toBe('pass');
          expect(receipt.implementation_fingerprint).toBe(acceptedJournal.state.source_scope?.digest);
          assert.equal(isStringValue(receipt.validator_role), true);

          return receipt.validator_role;
        })
        .sort((left, right) => String(left).localeCompare(String(right))),
    ).toEqual(validationActions.map((item) => item.request.role).sort((left, right) => left.localeCompare(right)));
    completed = true;
  } catch (error) {
    failures.push(error);
  } finally {
    if (sessionLedger) {
      const ledgerToClose = sessionLedger;
      sessionLedger = undefined;

      try {
        ledgerToClose.close();
      } catch (error) {
        failures.push(error);
      }
    }

    if (fixture) {
      const ownerToClose = fixture;
      fixture = undefined;

      try {
        await ownerToClose.close();
      } catch (error) {
        failures.push(error);
      }
    }
  }

  finishResearchCase(
    completed,
    failures,
    root,
    'native synthesis CLI',
    'Native synthesis CLI operation or resource close failed',
    'Native synthesis CLI fixture did not complete',
  );

  if (root && pendingNativeIssue)
    retainResearchRoot(root, 'native-synthesis-cli', 'issued-readonly-outcome-unobserved');
  else if (root) rmSync(root, { recursive: true, force: true });
};

const reportReplacement = async () => {
  let root: string | undefined;
  let fixture: ResearchRunFixture | undefined;
  let observerLedger: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;
  let completed = false;
  const failures: unknown[] = [];

  try {
    fixture = await createInitialSourceWorkFixture({
      cooperativeSynthesis: true,
      researchSynthesis: true,
      researchAssignments: 1,
      onRoot: (value) => (root = value),
    });
    const sourceFixture = fixture;
    const input = admittedInput(sourceFixture);
    const initial = continuationState(sourceFixture);
    const sourceScope = initial.journal.source_scope;
    assert.ok(sourceScope && sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);
    const projectId = sourceFixture.identity.project_ids[0];
    const sourceEntry = sourceScope.entries[0];
    const acceptedAcIds = initial.work.binding.ac_ids;
    assert.ok(projectId && sourceEntry && acceptedAcIds.length > 0);
    await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);
    const pausedFixture = pauseReadonlyDispatchHostFixture(sourceFixture);
    const oldItem = pausedFixture.item;
    const oldActionId = oldItem.request.action_id;
    const oldIssueId = pausedFixture.issueId;

    const repair = [
      '--kind',
      'readonly-dispatch',
      '--project-root',
      sourceFixture.root,
      '--repair-id',
      pausedFixture.plan.repair_id,
      '--actor',
      pausedFixture.plan.actor,
      '--timestamp',
      pausedFixture.plan.timestamp,
      '--projects',
      sourceFixture.identity.project_ids.join(','),
      '--work-id',
      sourceFixture.identity.work_id,
      '--attempt',
      '1',
      '--action-id',
      oldActionId,
      '--issue-id',
      oldIssueId,
      '--native-handle',
      pausedFixture.plan.prior_native_handle,
    ];

    const planned = requireRecord(await runReconcileArtifacts(['--mode', 'plan', ...repair]), 'readonly repair plan');

    expect(planned.status).toBe('planned');

    const applied = requireRecord(
      await runReconcileArtifacts(['--mode', 'apply', ...repair.slice(0, 6)]),
      'readonly repair apply',
    );

    expect(applied.status).toBe('prepared');
    expect(applied.old_issue_outcome).toBe('unknown');

    await sourceFixture.close();

    const args = sourceRunArguments(
      sourceFixture,
      projectId,
      sourceFixture.documents[0],
      sourceScope.digest,
      input.selection,
      initial.work.binding.workflow_id,
    );

    const issuedRaw = requireRecord(
      await run([...args, ...expectedVersionArgs(pausedFixture.journal.version), '--issue-wave', 'true']),
      'issued readonly replacement',
    );

    const issued = parseTestRunPayload({
      schema: issuedRaw.schema,
      status: issuedRaw.status,
      state_version: issuedRaw.state_version,
    });

    assert.ok(Array.isArray(issuedRaw.issued_actions));
    expect(issuedRaw.issued_actions).toHaveLength(1);
    const replacement = requireRecord(issuedRaw.issued_actions[0], 'readonly replacement action');
    const replacementRequest = requireRecord(replacement.request, 'readonly replacement request');
    assert.ok(isStringValue(replacement.issue_id) && isStringValue(replacementRequest.action_id));
    const replacementActionId = replacementRequest.action_id;
    const replacementIssueId = replacement.issue_id;
    expect(replacementRequest.action_id).not.toBe(oldActionId);
    expect(replacement.issue_id).not.toBe(oldIssueId);
    expect(replacementRequest.stage_id).toBe('research_parallel');
    expect(replacement.instruction_activation).toBeDefined();
    const sourceId = 'replacement-admitted-source';

    const output = {
      schema: 'VidaResearchObservationOutput/v1',
      topic: 'Replacement read-only research',
      objective: 'Report the admitted fixture source after replacement activation.',
      question: 'What does the admitted fixture document support?',
      source_refs: [
        {
          source_id: sourceId,
          source_kind: 'internal',
          locator: sourceEntry.path,
          title: 'Admitted fixture document',
          claim: `${acceptedAcIds.join(' ')}: the admitted source supports this read-only finding.`,
          retrieved_at: '2026-10-25T00:00:00Z',
          version_or_date: '2026-10-25',
          independence_group: 'fixture',
          digest: sourceEntry.sha256,
        },
      ],
      findings: [
        {
          finding_id: 'replacement-admitted-source',
          statement: 'The admitted fixture document is present.',
          source_ids: [sourceId],
          evidence_class: 'Code',
          status: 'confirmed',
        },
      ],
      uncertainties: [],
      conflicts: [],
      evidence_classes: ['Code'],
      br_ids: [],
      sr_ids: [],
      ac_ids: [...acceptedAcIds],
      gap_ids: [],
      options: [
        {
          option_id: 'retain',
          label: 'Retain evidence',
          description: 'Preserve the bounded result.',
          evidence_refs: [sourceId],
        },
      ],
      recommendation: {
        option_id: 'retain',
        rationale: 'The admitted source supports the finding.',
        evidence_refs: [sourceId],
      },
      completeness: {
        status: 'pass',
        required_questions: ['What does the admitted fixture document support?'],
        answered_questions: ['What does the admitted fixture document support?'],
        missing_questions: [],
        material_gaps: [],
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'not_required',
          live_check: null,
        },
      },
      readiness: 'informational',
    };

    const summary = JSON.stringify(output);

    const reportPath = path.join(
      sourceFixture.root,
      '.agent',
      'work',
      sourceFixture.identity.work_id,
      'replacement-report.json',
    );

    const observation = (reportSummary: string): SessionBridgeObservation => ({
      schema: 'VidaSessionObservation/v1',
      action_id: replacementActionId,
      issue_id: replacementIssueId,
      agent_id: 'fixture:replacement-researcher',
      tool_call_ref: `fixture:replacement:${replacementActionId}`,
      status: 'reported_complete',
      summary: reportSummary,
      output_digest: canonicalJsonDigest(reportSummary),
      evidence_refs: [sourceId],
    });

    const foreignReportPath = path.join(path.dirname(reportPath), 'replacement-foreign-report.json');
    writeFileSync(
      foreignReportPath,
      JSON.stringify(observation(JSON.stringify({ ...output, ac_ids: ['AC-FOREIGN'] }))),
      { flag: 'wx' },
    );
    const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);

    const databaseRelativePath = repositoryRelative(
      sourceFixture.root,
      sessionHandoffDatabasePath(sourceFixture.root, sourceFixture.config),
    );

    const inspectReplacementState = () =>
      inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);

    const beforeDenied = inspectReplacementState();
    const issuedJournal = beforeDenied.journals[0];
    const activation = issuedJournal?.state.items[0]?.research_activation;
    assert.ok(activation);
    expect(issuedJournal?.state.items[0]?.research_normalization).toBeUndefined();
    const activationHistoryFile = path.join(sourceFixture.root, activation.plan.history_path);
    const activationHistory = readFileSync(activationHistoryFile);

    const retrieved = requireRecord(
      await run([...args, ...expectedVersionArgs(requireStateVersion(issued.state_version)), '--issue-wave', 'true']),
      'retrieved readonly replacement',
    );

    expect(retrieved.status).toBe('wave_retrieved');
    expect(retrieved.issued_actions).toEqual(issuedRaw.issued_actions);
    expect(retrieved.state_version).toEqual(issued.state_version);
    expect(inspectReplacementState()).toEqual(beforeDenied);
    expect(readFileSync(activationHistoryFile).equals(activationHistory)).toBe(true);
    await assert.rejects(
      run([...args, ...expectedVersionArgs(requireStateVersion(issued.state_version)), '--report', foreignReportPath]),
      { code: 'GAP-VIDA-RUN-REPORT-001', message: 'Replacement research output differs from required scope.' },
    );

    const invalidReports = [
      [observation('[]'), 'Replacement research output differs from required scope.'],
      [observation('{'), 'Replacement research summary must be structured JSON.'],
      [
        { ...observation(summary), evidence_refs: ['foreign-source'] },
        'Replacement research output differs from required scope.',
      ],
    ] as const;

    for (const [invalid, message] of invalidReports) {
      writeFileSync(foreignReportPath, JSON.stringify(invalid));
      await assert.rejects(
        run([
          ...args,
          ...expectedVersionArgs(requireStateVersion(issued.state_version)),
          '--report',
          foreignReportPath,
        ]),
        { code: 'GAP-VIDA-RUN-REPORT-001', message },
      );
      expect(inspectReplacementState()).toEqual(beforeDenied);
      expect(readFileSync(activationHistoryFile).equals(activationHistory)).toBe(true);
    }

    const afterDenied = inspectReplacementState();
    expect(afterDenied).toEqual(beforeDenied);
    writeFileSync(reportPath, JSON.stringify(observation(summary)), { flag: 'wx' });
    const reportOpens = spyOn(fs, 'openSync');
    let reported: Record<string, CanonicalJsonValue>;

    try {
      // SAFETY: the run payload is the CLI's VidaAgentRunResult/v1 JSON contract; every member is emitted as
      // a structural canonical value, and the shared requireRecord gate cannot narrow to canonical, so assert
      // at this single producer gate for the property reads below.
      reported = requireRecord(
        await run([...args, ...expectedVersionArgs(requireStateVersion(issued.state_version)), '--report', reportPath]),
        'replacement public report',
      ) as Record<string, CanonicalJsonValue>;
      expect(reportOpens.mock.calls.filter(([file]) => file === reportPath)).toHaveLength(1);
    } finally {
      reportOpens.mockRestore();
    }

    expect(reported.status).toBe('replacement_observed');
    expect(reported.prior_issue_outcome).toBe('unknown');
    expect(reported.issued_actions).toEqual([]);
    expect(reported.next_actions).toEqual([]);
    expect(reported.resume_status).toBe('ready_to_resume');
    const afterReport = inspectReplacementState();
    const resultingJournal = afterReport.journals[0];
    assert.ok(resultingJournal);
    const replacementResult = resultingJournal.state.items.find((item) => item.request.action_id === oldActionId);
    expect(replacementResult?.issue_id).toBe(replacement.issue_id);
    expect(replacementResult?.observation?.status).toBe('reported_complete');
    expect(replacementResult?.observation).toEqual({ ...observation(summary), action_id: oldActionId });
    const normalization = replacementResult?.research_normalization;
    assert.ok(normalization);

    const normalizedRecord = requireRecord(
      parseJsonUnknown(readFileSync(path.join(sourceFixture.root, normalization.record_path), 'utf8')),
      'normalized replacement research',
    );

    expect(normalizedRecord).toMatchObject({
      schema: 'ResearchResult/v1',
      work_item_id: sourceFixture.identity.work_id,
      source_refs: output.source_refs,
      ac_ids: acceptedAcIds,
      digest: normalization.result_digest,
    });
    observerLedger = openConfiguredMastraSessionLedger(sourceFixture.root);
    expect(observerLedger.replacementDispatch(sourceFixture.identity.work_id, 1, oldActionId)?.prior_issue_id).toBe(
      oldIssueId,
    );
    completed = true;
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      observerLedger?.close();
    } catch (error) {
      failures.push(error);
    }

    try {
      await fixture?.close();
    } catch (error) {
      failures.push(error);
    }
  }

  finishResearchCase(
    completed,
    failures,
    root,
    'readonly replacement report',
    'Readonly replacement report or resource close failed',
    'Readonly replacement public report fixture did not complete',
  );

  if (root) retainResearchRoot(root, 'readonly-replacement-public-report', 'original-readonly-issue-unknown');
};

const recoverWave = async () => {
  let root: string | undefined;
  let fixture: ResearchRunFixture | undefined;
  let activationSpy: { mockRestore(): void } | undefined;
  let completed = false;
  const failures: unknown[] = [];
  const marker = new Error('second research activation preparation failed');

  try {
    fixture = await createResearchPair((value) => (root = value));
    const sourceFixture = fixture;
    const { args, store } = researchPairInput(sourceFixture);
    await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, store);
    const ownerToClose = fixture;
    fixture = undefined;
    await ownerToClose.close();

    const prepared = parseTestRunPayload(await run(args));
    const preparedVersion = requireStateVersion(prepared.state_version);
    const databaseRelativePath = sessionHandoffDatabaseRelativePath(sourceFixture.config);
    const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);
    const readSnapshot = () => inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
    let activationCalls = 0;
    const activate = observedResearchActivation.issueObservedResearchActivation;
    activationSpy = spyOn(observedResearchActivation, 'issueObservedResearchActivation').mockImplementation(
      async (activationInput) => {
        activationCalls += 1;

        if (activationCalls === 2) throw marker;

        return await activate(activationInput);
      },
    );
    let issueFailure: unknown;

    try {
      await run([...args, ...expectedVersionArgs(preparedVersion), '--issue-wave', 'true']);
    } catch (error) {
      issueFailure = error;
    } finally {
      activationSpy.mockRestore();
      activationSpy = undefined;
    }

    expect(issueFailure).toBe(marker);
    expect(activationCalls).toBe(2);

    const beforeRecovery = readSnapshot();

    const beforeJournal = beforeRecovery.journals.find(
      (entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1,
    );

    assert.ok(beforeJournal);
    expect(beforeJournal.state.research_wave_exposure).toBe('preparing');
    expect(beforeJournal.state.items).toHaveLength(2);
    const originalIssueIds = beforeJournal.state.items.map((item) => item.issue_id);
    expect(originalIssueIds.every((issueId) => isStringValue(issueId))).toBe(true);
    expect(new Set(originalIssueIds).size).toBe(2);
    const firstActivation = beforeJournal.state.items[0]?.research_activation;
    assert.ok(firstActivation);
    expect(firstActivation.plan.history_path).toBe(
      path.posix.join(
        sourceFixture.config.research_decision.paths.activation_history,
        sourceFixture.identity.work_id,
        'instruction-activation-history.jsonl',
      ),
    );
    const historyFile = path.join(sourceFixture.root, firstActivation.plan.history_path);
    const beforeHistory = readFileSync(historyFile);
    expect(beforeHistory.toString('utf8').endsWith('\n')).toBe(true);
    const parsedBeforeHistory: unknown = beforeHistory.toString('utf8').trimEnd().split('\n').map(parseJsonUnknown);
    expect(parsedBeforeHistory).toEqual([firstActivation.use]);
    expect(beforeJournal.state.items[1]?.research_activation).toBeUndefined();
    expect(beforeJournal.state.items.every((item) => item.observation === null)).toBe(true);
    expect(beforeJournal.state.items.every((item) => item.host_reservation === undefined)).toBe(true);

    const beforeWork = beforeRecovery.work.find((entry) => entry.identity.work_id === sourceFixture.identity.work_id);

    assert.ok(beforeWork);
    expect(beforeWork.state.execution.assignment_attempts).toEqual([]);

    await assert.rejects(run([...args, ...expectedVersionArgs(preparedVersion), '--issue-wave', 'true']), {
      code: 'GAP-VIDA-RUN-CONTEXT-001',
      message: 'The Mastra session ledger version is stale.',
    });
    expect(readSnapshot()).toEqual(beforeRecovery);
    expect(readFileSync(historyFile)).toEqual(beforeHistory);

    const interrupted = new Error('interrupted after both durable activations');
    const secondId = beforeJournal.state.items[1]!.request.action_id;
    activationSpy = spyOn(observedResearchActivation, 'issueObservedResearchActivation').mockImplementation(
      async (input) => {
        const result = await activate(input);

        if (input.actionId === secondId) throw interrupted;

        return result;
      },
    );

    try {
      await assert.rejects(
        run([...args, ...expectedVersionArgs(beforeJournal.version), '--issue-wave', 'true']),
        (error) => error === interrupted,
      );
    } finally {
      activationSpy.mockRestore();
      activationSpy = undefined;
    }

    const checkpoint = readSnapshot().journals.find(
      (entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1,
    );

    assert.ok(checkpoint);
    expect(checkpoint.state.research_wave_exposure).toBe('preparing');
    expect(checkpoint.state.items.map((item) => item.issue_id)).toEqual(originalIssueIds);
    expect(checkpoint.state.items.every((item) => item.research_activation)).toBe(true);
    const committedHistory = readFileSync(historyFile);
    const resumeArgs = [...args, ...expectedVersionArgs(checkpoint.version), '--issue-wave', 'true'];
    const { digest: _firstDigest, ...extra } = { ...firstActivation.use, use_id: 'use-' + '8'.repeat(40) };
    const suffix = canonicalJson({ ...extra, digest: canonicalJsonDigest(extra) }) + '\n';
    const unexpectedSuffix = Buffer.concat([committedHistory, Buffer.from(suffix)]);
    writeFileSync(historyFile, unexpectedSuffix);
    await assert.rejects(run(resumeArgs), /activation history changed after reservation/);
    expect(readFileSync(historyFile)).toEqual(unexpectedSuffix);
    expect(
      readSnapshot().journals.find((entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1),
    ).toEqual(checkpoint);
    writeFileSync(historyFile, committedHistory);

    const recoveredRaw = requireRecord(await run(resumeArgs), 'Recovered public research wave result');

    const recovered = parseTestRunPayload(recoveredRaw);
    expect(recovered.status).toBe('wave_recovered');
    expect(recovered.research_preparation_status).toBe('exposure_possible');
    const recoveredActions = requireIssuedActions(recovered);
    expect(recoveredActions).toHaveLength(2);
    expect(recoveredActions.map((action) => action.issue_id)).toEqual(originalIssueIds);
    expect(recoveredRaw.action_statuses).toEqual(
      beforeJournal.state.items.map(({ request }) => ({
        action_id: request.action_id,
        status: 'issued_outcome_uncertain',
      })),
    );
    const afterRecovery = readSnapshot();

    const recoveredJournal = afterRecovery.journals.find(
      (entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1,
    );

    assert.ok(recoveredJournal);
    expect(recovered.state_version).toEqual(recoveredJournal.version);
    expect(recoveredJournal.state.research_wave_exposure).toBe('possible');
    expect(recoveredJournal.state.items.map((item) => item.issue_id)).toEqual(originalIssueIds);
    expect(recoveredJournal.state.items[0]?.research_activation).toEqual(firstActivation);
    assert.ok(recoveredJournal.state.items[1]?.research_activation);
    const recoveredHistory = readFileSync(historyFile);
    expect(recoveredHistory).toEqual(committedHistory);
    expect(recoveredHistory.subarray(0, beforeHistory.length).equals(beforeHistory)).toBe(true);
    expect(recoveredHistory.toString('utf8').endsWith('\n')).toBe(true);

    const parsedRecoveredHistory: unknown = recoveredHistory
      .toString('utf8')
      .trimEnd()
      .split('\n')
      .map(parseJsonUnknown);

    expect(parsedRecoveredHistory).toEqual(recoveredJournal.state.items.map((item) => item.research_activation?.use));
    expect(recoveredActions.map((action) => action.instruction_activation)).toEqual(
      recoveredJournal.state.items.map((item) => item.research_activation?.use),
    );
    expect(recoveredJournal.state.items.every((item) => item.observation === null)).toBe(true);
    expect(recoveredJournal.state.items.every((item) => item.host_reservation === undefined)).toBe(true);
    expect(afterRecovery.work).toEqual(beforeRecovery.work);
    expect(afterRecovery.ledger).toEqual(beforeRecovery.ledger);

    let repeatedIssueFailure: unknown;

    try {
      await run([
        ...args,
        ...expectedVersionArgs(requireStateVersion(recovered.state_version)),
        '--issue-wave',
        'true',
      ]);
    } catch (error) {
      repeatedIssueFailure = error;
    }

    expect(repeatedIssueFailure).toMatchObject({
      code: 'GAP-VIDA-RUN-EXECUTION-001',
      message:
        'Research batch exposure may already have occurred; report or reconcile the existing issue before any retry.',
    });
    const afterDeniedRetry = readSnapshot();
    expect(afterDeniedRetry.work).toEqual(afterRecovery.work);
    expect(afterDeniedRetry.ledger).toEqual(afterRecovery.ledger);
    expect(afterDeniedRetry.journals).toEqual(afterRecovery.journals);
    expect(afterDeniedRetry.admission_attempts).toEqual(afterRecovery.admission_attempts);
    expect(readFileSync(historyFile).equals(recoveredHistory)).toBe(true);
    completed = true;
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      activationSpy?.mockRestore();
    } catch (error) {
      failures.push(error);
    }

    try {
      await fixture?.close();
    } catch (error) {
      failures.push(error);
    }
  }

  finishResearchCase(
    completed,
    failures,
    root,
    'research preparation recovery',
    'Research preparation recovery assertions or resource close failed',
    'Research preparation recovery fixture did not complete',
  );

  if (root) retainResearchRoot(root, 'research-preparation-recovery', 'issued-readonly-outcome-unobserved');
};

const refusePartialWave = async () => {
  let root: string | undefined;
  let fixture: ResearchRunFixture | undefined;
  let completed = false;

  try {
    fixture = await createResearchPair((value) => (root = value));
    const sourceFixture = fixture;
    const { args, store, bridge, ledger } = researchPairInput(sourceFixture);
    await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, store);
    await bridge.close();
    sourceFixture.bridge = null;
    ledger.close();
    sourceFixture.ledger = null;
    sourceFixture.database?.close(true);
    sourceFixture.database = null;
    sourceFixture.store = null;

    const prepared = parseTestRunPayload(await run(args));
    const preparedVersion = requireStateVersion(prepared.state_version);

    const issued = parseTestRunPayload(
      await run([...args, ...expectedVersionArgs(preparedVersion), '--issue-wave', 'true']),
    );

    const issuedActions = requireIssuedActions(issued);
    expect(issuedActions).toHaveLength(2);
    const issuedAction = issuedActions[0];
    assert.ok(issuedAction?.issue_id);
    let journalVersion: StateVersion | undefined;
    const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);
    const databasePath = sessionHandoffDatabasePath(sourceFixture.root, sourceFixture.config);
    const database = new Database(databasePath);

    try {
      const row = database
        .query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
          'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        )
        .get(workspaceId, sourceFixture.identity.work_id, 1);

      assert.ok(row);

      const stateValue: unknown = JSON.parse(row.payload);

      if (!isRecord(stateValue)) throw Error('persisted journal state is not an object');
      const state = stateValue;
      const itemsValue: unknown = state.items;

      if (!Array.isArray(itemsValue)) throw Error('persisted journal items are absent');
      const items: readonly unknown[] = itemsValue;

      expect(state.research_wave_exposure).toBe('possible');
      expect(items).toHaveLength(2);
      expect(items.every((item) => isRecord(item) && item.issue_id !== null)).toBe(true);

      const partial = {
        ...state,
        research_wave_exposure: 'preparing' as const,
        items: items.map((item, index) => {
          if (index !== 1) return item;
          const itemRecord = requireRecord(item, 'persisted journal item');

          const unprepared = Object.fromEntries(
            Object.entries({ ...itemRecord, issue_id: null, observation: null }).filter(
              ([key]) =>
                key !== 'host_reservation' && key !== 'research_activation' && key !== 'research_normalization',
            ),
          );

          return unprepared;
        }),
      };

      const update = database
        .query(
          'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
        )
        .run(
          row.revision + 1,
          canonicalJson(partial),
          canonicalJsonDigest(partial),
          workspaceId,
          sourceFixture.identity.work_id,
          1,
          row.revision,
          row.digest,
        );

      expect(update.changes).toBe(1);
      journalVersion = { revision: row.revision + 1, digest: canonicalJsonDigest(partial) };
    } finally {
      database.close(true);
    }

    const databaseRelativePath = repositoryRelative(sourceFixture.root, databasePath);
    const beforeRecovery = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
    const journal = beforeRecovery.journals[0];
    assert.ok(journal);
    expect(journal.state.research_wave_exposure).toBe('preparing');
    expect(journal.state.items.map((item) => item.issue_id)).toEqual([issuedAction.issue_id, null]);
    expect(journal.state.items[0]?.issue_id).toBe(issuedAction.issue_id);
    const activation = journal.state.items[0]?.research_activation;
    assert.ok(activation);
    const historyFile = path.join(sourceFixture.root, activation.plan.history_path);
    const historyBytes = readFileSync(historyFile);
    expect(historyBytes.length).toBeGreaterThan(0);
    assert.ok(journalVersion);
    const validatingLedger = openConfiguredMastraSessionLedger(sourceFixture.root);

    try {
      expect(validatingLedger.resume(sourceFixture.identity.work_id, 1)?.state).toEqual(journal.state);
    } finally {
      validatingLedger.close();
    }

    await Promise.resolve(
      expect(run([...args, ...expectedVersionArgs(journalVersion), '--issue-wave', 'true'])).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-EXECUTION-001',
        message: 'Research preparation is not safely resumable for the current wave.',
      }),
    );
    const afterRecovery = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
    expect(afterRecovery.work).toEqual(beforeRecovery.work);
    expect(afterRecovery.ledger).toEqual(beforeRecovery.ledger);
    expect(afterRecovery.journals).toEqual(beforeRecovery.journals);
    expect(afterRecovery.admission_attempts).toEqual(beforeRecovery.admission_attempts);
    expect(readFileSync(historyFile)).toEqual(historyBytes);
    completed = true;
  } finally {
    try {
      await fixture?.close();
    } finally {
      if (root && completed) rmSync(root, { recursive: true, force: true });
      else if (root) process.stderr.write(`Retained unsafe research preparation fixture: ${root}\n`);
    }
  }
};

export { checkDeveloperFrontier, reportReplacement, recoverWave, refusePartialWave };
