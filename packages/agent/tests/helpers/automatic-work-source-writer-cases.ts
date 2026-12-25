import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import type { SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import {
  requireHostWork,
  requireHostLedger,
  requireSessionJournal,
  requireIssueId,
  requireWorkLease,
  requireWorkRunId,
  persistedReservationFixture,
  requireWorkspaceRows,
  fixture,
  assertCompleteHostSnapshot,
  acquireLocalSourceWriterLease,
} from './automatic-work-absorption-support.ts';

export function successiveWritersReleaseRights() {
  // Component scope: exercise Host lease/claim/release behavior; kernel issuance remains covered by separate tests.
  const f = fixture(true, true);
  let complete = false;

  try {
    const firstAdmission = f.prepare('writer-0', 'user:request-0');
    const firstInitial = f.admit(firstAdmission);
    const firstWork = requireHostWork(firstInitial.host);

    const firstIdentity = {
      repository_id: firstWork.binding.repository_id,
      project_ids: firstWork.binding.project_ids,
      integrations_digest: firstWork.binding.integrations_digest,
      work_id: 'writer-0',
    };

    const projectContext = loadProjectSetContext(
      f.root,
      f.config,
      firstIdentity.repository_id,
      firstIdentity.project_ids,
    );

    const compiled = compileDevelopmentWorkflow(
      f.config,
      firstAdmission.selection.team,
      'implementation_change',
      firstAdmission.selection.risk_flags,
    );

    const developWaveIndex = compiled.waves.findIndex((wave) => wave.some((stage) => stage.id === 'develop_change'));

    if (developWaveIndex < 0) throw new Error('compiled fixture workflow has no develop_change wave');
    const developStage = compiled.waves[developWaveIndex]?.find((stage) => stage.id === 'develop_change');

    if (!developStage) throw new Error('compiled fixture workflow has no develop_change stage');
    const developAssignment = developStage.assignments[0];

    if (!developAssignment) throw new Error('compiled fixture develop_change stage has no assignment');

    for (let index = 0; index < 10; index++) {
      const id = 'writer-' + index,
        admissionInput = index === 0 ? firstAdmission : f.prepare(id, 'user:request-' + index),
        initial = index === 0 ? firstInitial : f.admit(admissionInput),
        work = requireHostWork(initial.host);

      const identity = {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: id,
      };

      const active = acquireLocalSourceWriterLease({
        repositoryRoot: f.root,
        config: f.config,
        store: f.store,
        identity,
        nativeSessionHandle: 'session',
        expectedWork: initial.host.workVersion,
        expectedLedger: initial.host.ledgerVersion,
        stageId: 'develop_change',
        assignmentIndex: 0,
      });

      const activeLease = requireWorkLease(requireHostWork(active));
      const action = createHash('sha256').update(id).digest('hex');

      const request: SessionBridgeRequest = {
        schema: 'VidaSessionRequest/v1',
        run_id: requireWorkRunId(work),
        workflow_id: work.binding.workflow_id,
        wave_index: developWaveIndex,
        action_id: action,
        assignment_index: 0,
        stage_id: developStage.id,
        role: developAssignment.role,
        config_digest: work.binding.config_digest,
        scope_digest: work.binding.work_source_revision,
        bindings_manifest_ref: '3'.repeat(64),
      };

      const claimed = f.store.claimWorkflowAttempt({
        identity,
        expectedWork: active.workVersion,
        expectedLedger: active.ledgerVersion,
        stageId: developStage.id,
        assignmentIndex: 0,
        requestDigest: canonicalJsonDigest(request),
        lease: activeLease,
      });

      f.database.query('DELETE FROM agent_host_mastra_session_ledger WHERE work_id=?').run(id);
      const ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store);
      let journal = requireSessionJournal(ledger.sync(id, 1, request.run_id, 'develop_change', [request], f.source));
      const claimedHost = f.store.readHostStateSnapshot(identity);
      assertCompleteHostSnapshot(claimedHost);

      const reservation = persistedReservationFixture({
        repositoryRoot: f.root,
        config: f.config,
        identity,
        host: claimedHost,
        receipt: claimed,
        selection: admissionInput.selection,
        workItem: admissionInput.workItem,
        request,
        approvalAction: null,
        projectContext,
      });

      journal = requireSessionJournal(ledger.issueWave(id, 1, journal.version, { [action]: reservation }));

      const summary = 'Observed completed writer ' + index,
        observation: Parameters<MastraSessionLedger['report']>[3] = {
          schema: 'VidaSessionObservation/v1',
          action_id: action,
          issue_id: requireIssueId(journal.state.items[0]),
          host_attempt_id: claimed.attempt.attempt_id,
          agent_id: 'fixture-writer-' + index,
          tool_call_ref: 'fixture-completed-source-' + index,
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: ['fixture:observed-source-completion'],
          changed_paths: [],
        };

      f.store.completeWorkflowAttempt(claimed, observation);
      ledger.report(id, 1, journal.version, observation, f.source);
      const current = f.store.readHostStateSnapshot(identity);
      assertCompleteHostSnapshot(current);
      expect(
        requireHostLedger(current)
          .claims.filter((claim) => claim.status === 'active')
          .flatMap((claim) => claim.resources),
      ).toEqual(['execution:' + id]);
      expect(requireHostWork(current).lifecycle.phase).toBe('INTAKE');
      expect(
        requireHostWork(current).lifecycle.references.filter((reference) =>
          ['runtime_receipt', 'user_testing_receipt'].includes(reference.kind),
        ),
      ).toEqual([]);
    }

    expect(
      requireWorkspaceRows(f.store.readWorkspaceSnapshot()).filter((row) => row.work.execution.status === 'suspended'),
    ).toHaveLength(9);
    complete = true;
  } finally {
    if (!complete) console.error('Retained ten-writer fixture root after unexpected failure: ' + f.root);
    f.close({ retainRoot: !complete });
  }
}

export function failedSourceReportStaysFenced() {
  // Component scope: exercise Host file-right release and Journal uncertainty; kernel issuance is covered elsewhere.
  const f = fixture(true, true);
  let complete = false;

  try {
    const admissionInput = f.prepare('old', 'user:old'),
      initial = f.admit(admissionInput),
      work = requireHostWork(initial.host);

    const identity = {
      repository_id: work.binding.repository_id,
      project_ids: work.binding.project_ids,
      integrations_digest: work.binding.integrations_digest,
      work_id: 'old',
    };

    const compiled = compileDevelopmentWorkflow(
      f.config,
      admissionInput.selection.team,
      work.binding.workflow_id,
      admissionInput.selection.risk_flags,
    );

    const developWaveIndex = compiled.waves.findIndex((wave) => wave.some((entry) => entry.id === 'develop_change'));

    if (developWaveIndex < 0) throw new Error('compiled fixture workflow has no develop_change wave');
    const stage = compiled.waves[developWaveIndex]?.find((entry) => entry.id === 'develop_change');

    if (!stage) throw new Error('compiled fixture workflow has no develop_change stage');
    const assignment = stage.assignments[0];

    if (!assignment) throw new Error('compiled fixture develop_change stage has no assignment');

    const active = acquireLocalSourceWriterLease({
      repositoryRoot: f.root,
      config: f.config,
      store: f.store,
      identity,
      nativeSessionHandle: admissionInput.nativeSessionHandle,
      expectedWork: initial.host.workVersion,
      expectedLedger: initial.host.ledgerVersion,
      stageId: stage.id,
      assignmentIndex: 0,
    });

    const activeLease = requireWorkLease(requireHostWork(active));

    const request: SessionBridgeRequest = {
      schema: 'VidaSessionRequest/v1',
      run_id: requireWorkRunId(work),
      workflow_id: work.binding.workflow_id,
      wave_index: developWaveIndex,
      action_id: '2'.repeat(64),
      assignment_index: 0,
      stage_id: stage.id,
      role: assignment.role,
      config_digest: work.binding.config_digest,
      scope_digest: work.binding.work_source_revision,
      bindings_manifest_ref: '3'.repeat(64),
    };

    const claimed = f.store.claimWorkflowAttempt({
      identity,
      expectedWork: active.workVersion,
      expectedLedger: active.ledgerVersion,
      stageId: stage.id,
      assignmentIndex: 0,
      requestDigest: canonicalJsonDigest(request),
      lease: activeLease,
    });

    f.database.query('DELETE FROM agent_host_mastra_session_ledger WHERE work_id=?').run('old');
    const ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store);
    const claimedHost = f.store.readHostStateSnapshot(identity);
    assertCompleteHostSnapshot(claimedHost);

    const reservation = persistedReservationFixture({
      repositoryRoot: f.root,
      config: f.config,
      identity,
      host: claimedHost,
      receipt: claimed,
      selection: admissionInput.selection,
      workItem: admissionInput.workItem,
      request,
      approvalAction: null,
    });

    let journal = requireSessionJournal(ledger.sync('old', 1, request.run_id, stage.id, [request], f.source));
    journal = requireSessionJournal(ledger.issueWave('old', 1, journal.version, { [request.action_id]: reservation }));
    f.store.markWorkflowAttemptUncertain(claimed);
    const before = f.store.readHostStateSnapshot(identity);
    assertCompleteHostSnapshot(before);
    const summary = 'Observed writer failure; filesystem outcome remains uncertain';
    const issueId = requireIssueId(journal.state.items[0]);

    const failed: Parameters<MastraSessionLedger['report']>[3] = {
      schema: 'VidaSessionObservation/v1',
      action_id: request.action_id,
      issue_id: issueId,
      host_attempt_id: claimed.attempt.attempt_id,
      agent_id: 'fixture-writer',
      tool_call_ref: 'fixture-failed-source-call',
      status: 'reported_failed',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['fixture:observed-failure'],
    };

    const recorded = requireSessionJournal(ledger.report('old', 1, journal.version, failed, null)),
      recordedItem = recorded.state.items[0],
      firstAttempt = before.work.execution.assignment_attempts[0];

    if (!recordedItem || !firstAttempt) throw new Error('failed source report fixture is incomplete');
    expect(recordedItem.observation).toEqual(failed);
    expect(recorded.resume_status).toBe('blocked');
    expect(recorded.state.source_scope).toEqual(f.source);
    expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
    expect(firstAttempt.status).toBe('uncertain');
    expect(before.work.lease).toEqual(active.work.lease);
    expect(requireSessionJournal(ledger.report('old', 1, journal.version, failed, null))).toEqual(recorded);
    complete = true;
  } finally {
    if (!complete) console.error('Retained failed-report fixture root after unexpected failure: ' + f.root);
    f.close({ retainRoot: !complete });
  }
}
