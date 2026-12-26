import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { HostStateStore, type WorkState } from '../../src/host-state.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { createSessionActionProjector } from '../../src/orchestration/session-handoff.ts';
import type { CorrectiveExecution } from '../../src/orchestration/final-assurance.ts';
import type { TerminalOwnerSuspensionInput } from '../../src/orchestration/suspend-local-work.ts';
import { readSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRunState,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import type { MastraLedgerItem, MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { historicalFixture, withDatabase } from './runtime-config-rebind-fixture.ts';

export const json = <T>(value: T) => JSON.stringify(value, null, 2) + '\n';
export const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

/** Cooperative persisted corrective image; actual Host/Mastra readers and CAS run against disposable DBs. */
export function correctiveFixture(testerPass: boolean) {
  const subject = historicalFixture('settled_writer_failed_validators'),
    { f, state, request: oldRequest } = subject;

  f.put('agent-runtime.config.v1.yaml', f.oldYaml);

  const config = loadRuntimeConfig(f.root),
    identity = oldRequest.identity;

  const current = withDatabase(f, (database) =>
    new HostStateStore(database, f.workspace).readWorkSessionSnapshot(identity, 1),
  );

  const work = current.host.work;
  const originalSource = state.completed.flatMap((wave) => wave.items).find((item) => item.host_reservation);

  if (!work?.execution.run_id || !current.journal || !originalSource?.host_reservation || !originalSource.observation)
    throw Error('Fixture completed Source result is missing');
  const stageIds = ['develop_task', 'validate_focused', 'test_task'];

  const engineId = randomUUID(),
    authorizationPath = '.agent/work/' + identity.work_id + '/correction-1-authorization.json';

  const configDigest = runtimeConfigDigest(config);
  const { scope_id, ac_ids, work_source_revision: source_revision, workflow_id } = work.binding;
  const scope = { source_revision, scope_id, ac_ids };

  const correction = {
    base_run_id: work.execution.run_id,
    engine_run_id: engineId,
    correction_generation: 1,
    stage_ids: stageIds,
  };

  const authority = {
    schema: 'CorrectiveAssignmentAuthorization/v1' as const,
    work_id: identity.work_id,
    attempt: 1,
    run_id: work.execution.run_id,
    ...correction,
    ...scope,
    config_digest: configDigest,
    implementation_fingerprint: state.source_scope?.digest,
    allowed_paths: work.lifecycle.scope.allowed_paths,
    predecessor_attempt_ids: work.execution.assignment_attempts.map((attempt) => attempt.attempt_id),
    failed_action_ids: state.items.map((item) => item.request.action_id),
    user_instruction_ref: 'fixture:cooperative-authority',
    issued_at: new Date().toISOString(),
    work_version: current.host.workVersion,
    ledger_version: current.host.ledgerVersion,
    journal_version: current.journal.version,
  };

  const authorityBytes = Buffer.from(json(authority));
  f.put(authorizationPath, authorityBytes);

  const authorization = { schema: authority.schema, path: authorizationPath, sha256: sha(authorityBytes) };
  const execution: CorrectiveExecution = { schema: 'CorrectiveExecution/v1', ...correction, authorization };

  const context = { work_id: identity.work_id, attempt: 1, scope_digest: work.binding.work_source_revision };

  const selection = {
    team: work.binding.team_id,
    kind: 'task' as const,
    intent: 'task_execution' as const,
    project: identity.project_ids[0]!,
    risk_flags: [],
    labels: [],
  };

  let prior = parseSessionBridgeRunState({
    ...context,
    workflow_id,
    config_digest: configDigest,
    selection,
    observations: [],
  });

  const engineContext = new Map<string, unknown>([['input', prior]]);
  const completed: Array<MastraSessionLedgerState['completed'][number]> = [];
  const { host_attempt_id, changed_paths, ...readonlyObservation } = originalSource.observation;
  const projector = createSessionActionProjector(config, selection, workflow_id, work.lifecycle.risk);
  const waves = projector.executableWaveIndices(stageIds);

  let failedItems: MastraLedgerItem[] = [],
    sourceObservation = originalSource.observation;

  for (const wave of waves) {
    const items = projector.actionsForWave(context, wave, [], execution).map((action) => {
      const request = buildSessionBridgeRequest({
        runId: engineId,
        workflowId: workflow_id,
        configDigest,
        context,
        waveIndex: wave,
        action,
        configuredContext: null,
        priorResults: prior.observations,
        correctiveExecution: execution,
      });

      const issue_id = randomUUID(),
        failed = action.stage_kind === 'test' && !testerPass;

      const body =
        action.stage_kind === 'validate'
          ? {
              schema: 'VidaValidatorVerdict/v1',
              verdict: 'pass',
              findings: [],
              evidence_refs: ['local://fixture/code'],
            }
          : {
              schema: 'VidaTesterVerdict/v1',
              status: testerPass ? 'pass' : 'fail',
              evidence_refs: ['local://fixture/test'],
            };

      const writer = action.stage_kind === 'develop';
      const summary = writer ? readonlyObservation.summary : json(body);

      const observation = {
        ...readonlyObservation,
        action_id: request.action_id,
        issue_id,
        status: failed ? ('reported_failed' as const) : ('reported_complete' as const),
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: writer ? readonlyObservation.evidence_refs : body.evidence_refs,
      };

      if (!writer) return { request, issue_id, observation };

      sourceObservation = { ...observation, host_attempt_id, changed_paths };

      return { request, issue_id, observation: sourceObservation, host_reservation: originalSource.host_reservation! };
    });

    const id = 'wave-' + wave;

    if (!testerPass && wave === waves.at(-1)) {
      failedItems = items;
      engineContext.set(id, {
        status: 'suspended',
        payload: prior,
        suspendPayload: { requests: items.map((item) => item.request) },
      });
    } else {
      const observations = items.map((item) => item.observation);
      const output = { ...prior, observations: [...prior.observations, ...observations] };
      engineContext.set(id, { status: 'success', payload: prior, resumePayload: { observations }, output });
      completed.push({ step_id: id, items });
      prior = output;
    }
  }

  const nextWork: WorkState = {
    ...work,
    revision: work.revision + 1,
    execution: {
      ...work.execution,
      assignment_attempts: work.execution.assignment_attempts.map((attempt) =>
        attempt.attempt_id === sourceObservation.host_attempt_id
          ? { ...attempt, result: sourceObservation, result_digest: canonicalJsonDigest(sourceObservation) }
          : attempt,
      ),
    },
    lifecycle: {
      ...work.lifecycle,
      revision: work.lifecycle.revision + 1,
      assurance: { ...work.lifecycle.assurance, correction_count: 1 },
      references: [
        ...work.lifecycle.references,
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'correction_authorization',
          artifact_schema: authority.schema,
          record_id: 'cooperative-correction-1',
          path: authorizationPath,
          sha256: authorization.sha256,
          ...scope,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'approved',
          disposition: 'current',
        },
      ],
    },
  };

  const step = testerPass ? null : 'wave-' + waves.at(-1);

  const journal: MastraSessionLedgerState = {
    ...state,
    run_id: engineId,
    corrective_execution: execution,
    step_id: step,
    items: failedItems,
    completed,
  };

  withDatabase(f, (database) => {
    database
      .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE kind='work'")
      .run(nextWork.revision, json(nextWork), canonicalJsonDigest(nextWork));
    database
      .query('UPDATE agent_host_mastra_session_ledger SET revision=revision+1,payload=?,digest=?')
      .run(json(journal), canonicalJsonDigest(journal));
  });
  const native = new Database(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'), { strict: true });

  try {
    const workflowSnapshotPayload = {
      runId: engineId,
      status: testerPass ? 'success' : 'suspended',
      context: Object.fromEntries(engineContext),
      result: testerPass ? prior : undefined,
      suspendedPaths: step ? { [step]: [waves.length - 1] } : {},
    };

    native
      .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))')
      .run(workflow_id, engineId, json(workflowSnapshotPayload));
  } finally {
    native.close();
  }

  f.put(
    'terminal-release.json',
    json({
      schema: 'TerminalOwnerReleaseRequest/v1',
      kind: 'corrective_source_frontier',
      identity,
      attempt: 1,
      userRequestPointer: 'fixture:terminal-corrective-release',
      requestIntent: 'next_work',
    }),
  );

  return { f, identity, execution, config, selection, context };
}

export function correctiveOwner(
  subject: ReturnType<typeof correctiveFixture>,
  database: Database,
  userRequestPointer: string,
) {
  const store = new HostStateStore(
    database,
    subject.f.workspace,
    undefined,
    undefined,
    undefined,
    undefined,
    subject.f.root,
  );

  const before = store.readWorkSessionSnapshot(subject.identity, 1),
    work = before.host.work;

  const lease = work?.lease,
    claim = before.host.ledger?.claims.find((item) => item.ticket_id === lease?.ticket_id);

  if (!work || !lease || !claim || !before.journal || !before.host.workVersion || !before.host.ledgerVersion)
    throw Error('Fixture ownership is missing');

  const engineSnapshot = readSessionEngineSnapshot({
    repositoryRoot: subject.f.root,
    config: subject.config,
    selection: subject.selection,
    context: subject.context,
    workflowId: work.binding.workflow_id,
    runId: subject.execution.engine_run_id,
    correctiveExecution: subject.execution,
    lifecycleRisk: work.lifecycle.risk,
  });

  if (!engineSnapshot) throw Error('Fixture engine is missing');

  const input: TerminalOwnerSuspensionInput = {
    store,
    identity: subject.identity,
    config: subject.config,
    kind: 'corrective_source_frontier',
    engineSnapshot,
    journal: { state: before.journal.state, version: before.journal.version, resume_status: 'ready_to_resume' },
    expectedWork: before.host.workVersion,
    expectedLedger: before.host.ledgerVersion,
    expectedMaintenanceGeneration: before.host.maintenanceGeneration,
    nativeSessionHandle: 'fixture-thread',
    userRequestPointer,
    requestIntent: 'next_work',
    ownerTicketId: lease.ticket_id,
    ownerClaimId: claim.claim_id,
    ownerGeneration: lease.generation,
    documentationContext: {
      repository_root: subject.f.root,
      repository_id: subject.identity.repository_id,
      project_id: subject.identity.project_ids[0]!,
      work_id: subject.identity.work_id,
    },
  };

  return { store, before, engineSnapshot, input };
}
