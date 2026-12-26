import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import type { WorkflowSessionReservation } from '../../src/runtime-kernel.ts';
import { HostStateStore, type WorkState } from '../../src/host-state.ts';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRunState,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { type MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { createSessionActionProjector } from '../../src/orchestration/session-handoff.ts';
import type { MastraLedgerItem } from '../../src/orchestration/persistent-session-handoff.ts';
import { checkedString, historicalFixture, withDatabase } from './runtime-config-rebind-fixture.ts';
import { json, sha, livePlanes } from './historical-corrective-rebind-support.ts';

/** Cooperative settled corrective image (gen-1) on the seeded historical fixture. */
export function correctiveSettledFixture(
  mode: 'write' | 'readonly' | 'inert',
  priorPlanesFor?: (config: AgentRuntimeConfig) => { readonly codeDigest: string; readonly schemaDigest: string },
) {
  const subject = historicalFixture('settled_writer_failed_validators'),
    { f, state, request: oldRequest } = subject;

  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  // Seeded contract digests are canonicalJsonDigest('fixture-binding'); the
  // exact canonical bytes satisfy prepare's scope/acceptance contract reads.
  f.put('.agent/scope.json', canonicalJson('fixture-binding'));
  f.put('.agent/acceptance.json', canonicalJson('fixture-binding'));

  const config = loadRuntimeConfig(f.root),
    identity = oldRequest.identity;

  const current = withDatabase(f, (database) =>
    new HostStateStore(database, f.workspace).readWorkSessionSnapshot(identity, 1),
  );

  const work = current.host.work;
  const originalSource = state.completed.flatMap((wave) => wave.items).find((item) => item.host_reservation);

  if (!work?.execution.run_id || !current.journal || !originalSource?.host_reservation || !originalSource.observation)
    throw new Error('Fixture completed Source result is missing');
  // Seeded binding planes are fixture constants; rebind the cooperative work
  // (binding, attempt identities, reservations) to the executing bundle so
  // the trusted verifier's live-plane tie holds end to end.

  const priorPlanes = priorPlanesFor?.(config) ?? livePlanes(config),
    reboundBinding = {
      ...work.binding,
      runtime_code_digest: priorPlanes.codeDigest,
      runtime_source_revision: priorPlanes.codeDigest,
      schema_digest: priorPlanes.schemaDigest,
    },
    latestBySlot = new Map<string, string>(),
    reboundAttempts = work.execution.assignment_attempts.map((attempt) => {
      const base = canonicalJsonDigest({
        binding: reboundBinding,
        run_id: work!.execution.run_id,
        input_digest: work!.execution.input_digest,
        stage_id: attempt.stage_id,
        assignment_index: attempt.assignment_index,
      });

      const assignment_id =
        attempt.correction_generation === 0
          ? base
          : canonicalJsonDigest({
              base_assignment_id: base,
              correction_generation: attempt.correction_generation,
              correction_authorization: attempt.correction_authorization,
            });

      const slot = canonicalJson({ stage_id: attempt.stage_id, assignment_index: attempt.assignment_index }),
        previous_attempt_id = latestBySlot.get(slot) ?? null,
        attempt_id = canonicalJsonDigest({
          assignment_id,
          request_digest: attempt.request_digest,
          lease: attempt.lease,
          previous_attempt_id,
        });

      latestBySlot.set(slot, attempt_id);

      return { ...attempt, assignment_id, attempt_id, previous_attempt_id };
    }),
    sourceIndex = work.execution.assignment_attempts.findIndex(
      (attempt) => attempt.attempt_id === originalSource.observation!.host_attempt_id,
    ),
    reboundSourceAttemptId =
      sourceIndex >= 0
        ? reboundAttempts[sourceIndex]!.attempt_id
        : checkedString(originalSource.observation!.host_attempt_id, 'original source host attempt id');

  const rebindReservation = (
      reservation: WorkflowSessionReservation,
      attemptId: string,
    ): WorkflowSessionReservation => {
      const cloned = structuredClone(reservation);

      return {
        ...cloned,
        invocation: cloned.invocation.attempt
          ? { ...cloned.invocation, attempt: { ...cloned.invocation.attempt, attempt_id: attemptId } }
          : cloned.invocation,
        receipt: { ...cloned.receipt, attempt: { ...cloned.receipt.attempt, attempt_id: attemptId } },
      };
    },
    reservationAttemptId = (reservation: WorkflowSessionReservation): string | undefined => {
      return reservation.invocation.attempt?.attempt_id ?? reservation.receipt.attempt.attempt_id;
    };

  state.completed = state.completed.map((wave) => ({
    ...wave,
    items: wave.items.map((item) => {
      const reservation = item.host_reservation;

      if (!reservation || reservationAttemptId(reservation) !== originalSource.observation!.host_attempt_id)
        return item;

      return {
        ...item,
        host_reservation: rebindReservation(reservation, reboundSourceAttemptId),
        observation:
          item.observation && 'host_attempt_id' in item.observation
            ? { ...item.observation, host_attempt_id: reboundSourceAttemptId }
            : item.observation,
      };
    }),
  }));

  const seededReboundWork: WorkState = {
    ...work,
    binding: reboundBinding,
    execution: { ...work.execution, assignment_attempts: reboundAttempts },
  };

  const stageIds =
    mode === 'readonly' ? ['validate_focused', 'test_task'] : ['develop_task', 'validate_focused', 'test_task'];

  const engineId = randomUUID(),
    authorizationPath = '.agent/work/' + identity.work_id + '/correction-1-authorization.json';

  const authority = {
    schema: 'CorrectiveAssignmentAuthorization/v1',
    work_id: identity.work_id,
    attempt: 1,
    run_id: work.execution.run_id,
    base_run_id: work.execution.run_id,
    engine_run_id: engineId,
    correction_generation: 1,
    source_revision: work.binding.work_source_revision,
    scope_id: work.binding.scope_id,
    config_digest: runtimeConfigDigest(config),
    implementation_fingerprint: state.source_scope?.digest,
    ac_ids: work.binding.ac_ids,
    allowed_paths: work.lifecycle.scope.allowed_paths,
    stage_ids: stageIds,
    predecessor_attempt_ids: reboundAttempts.map((attempt) => attempt.attempt_id),
    failed_action_ids: state.items.map((item) => item.request.action_id),
    user_instruction_ref: 'fixture:cooperative-authority',
    issued_at: new Date().toISOString(),
    work_version: { revision: seededReboundWork.revision, digest: canonicalJsonDigest(seededReboundWork) },
    ledger_version: current.host.ledgerVersion,
    journal_version: current.journal.version,
  };

  const authorityBytes = Buffer.from(json(authority));
  f.put(authorizationPath, authorityBytes);

  const execution = {
    schema: 'CorrectiveExecution/v1' as const,
    base_run_id: work.execution.run_id,
    engine_run_id: engineId,
    correction_generation: 1,
    stage_ids: stageIds,
    authorization: {
      schema: 'CorrectiveAssignmentAuthorization/v1' as const,
      path: authorizationPath,
      sha256: sha(authorityBytes),
    },
  };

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
    workflow_id: work.binding.workflow_id,
    config_digest: runtimeConfigDigest(config),
    selection,
    observations: [],
  });

  const engineContext = { input: prior },
    completed: Array<MastraSessionLedgerState['completed'][number]> = [];

  const projector = createSessionActionProjector(config, selection, work.binding.workflow_id, work.lifecycle.risk);
  const waves = projector.executableWaveIndices(stageIds);

  let failedItems: MastraLedgerItem[] = [],
    sourceObservation = originalSource.observation;

  if (mode !== 'inert') {
    for (const wave of waves) {
      const items = projector.actionsForWave(context, wave, [], execution).map((action) => {
        const request = buildSessionBridgeRequest({
          runId: engineId,
          workflowId: work.binding.workflow_id,
          configDigest: runtimeConfigDigest(config),
          context,
          waveIndex: wave,
          action,
          configuredContext: null,
          priorResults: prior.observations,
          correctiveExecution: execution,
        });

        const issue_id = randomUUID(),
          failed = action.stage_kind === 'test';

        const body =
          action.stage_kind === 'validate'
            ? {
                schema: 'VidaValidatorVerdict/v1',
                verdict: 'pass',
                findings: [],
                evidence_refs: ['local://fixture/code'],
              }
            : { schema: 'VidaTesterVerdict/v1', status: 'fail', evidence_refs: ['local://fixture/test'] };

        const summary = action.stage_kind === 'develop' ? originalSource.observation!.summary : json(body);

        const {
          host_attempt_id: _staleHostAttemptId,
          changed_paths,
          ...readonlyObservation
        } = originalSource.observation!;

        const observation = {
          ...readonlyObservation,
          action_id: request.action_id,
          issue_id,
          status: failed ? ('reported_failed' as const) : ('reported_complete' as const),
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs:
            action.stage_kind === 'develop' ? originalSource.observation!.evidence_refs : body.evidence_refs,
        };

        if (action.stage_kind === 'develop') {
          Object.assign(observation, { host_attempt_id: reboundSourceAttemptId, changed_paths });
          sourceObservation = observation;
        }

        const ledgerItem = {
          request,
          issue_id,
          observation,
        };

        if (action.stage_kind === 'develop')
          Object.assign(ledgerItem, {
            host_reservation: rebindReservation(originalSource.host_reservation!, reboundSourceAttemptId),
          });

        return ledgerItem;
      });

      const id = `wave-${wave}` as const;

      if (wave === waves.at(-1)) {
        failedItems = items;
        Object.assign(engineContext, {
          [id]: {
            status: 'suspended',
            payload: prior,
            suspendPayload: { requests: items.map((item) => item.request) },
          },
        });
      } else {
        const output = {
          ...prior,
          observations: [
            ...prior.observations,
            ...items.flatMap((item) => (item.observation ? [item.observation] : [])),
          ],
        };

        Object.assign(engineContext, {
          [id]: {
            status: 'success',
            payload: prior,
            resumePayload: { observations: items.map((item) => item.observation) },
            output,
          },
        });
        completed.push({ step_id: id, items });
        prior = output;
      }
    }
  }

  const executionApprovalPath = `.agent/work/${identity.work_id}/execution-approval.json`,
    executionApprovalBytes = Buffer.from(
      json({ schema: 'FixtureExecutionApproval/v1', work_id: identity.work_id, decision: 'approved' }),
    );

  f.put(executionApprovalPath, executionApprovalBytes);

  const recoveryPath = `.agent/work/${identity.work_id}/correction-1-recovery.json`,
    recovery = {
      schema: 'CorrectiveExecutionRecovery/v1',
      work_id: identity.work_id,
      attempt: 1,
      generation: 1,
      original_work: seededReboundWork,
      original_journal: { version: current.journal.version, state: current.journal!.state },
    },
    recoveryBytes = Buffer.from(json(recovery));

  f.put(recoveryPath, recoveryBytes);

  const nextWork: WorkState = {
    ...work,
    revision: work.revision + 1,
    binding: reboundBinding,
    execution: {
      ...work.execution,
      assignment_attempts: reboundAttempts.map((attempt) =>
        attempt.attempt_id === sourceObservation.host_attempt_id
          ? { ...attempt, result: sourceObservation, result_digest: canonicalJsonDigest(sourceObservation) }
          : attempt,
      ),
    },
    lifecycle: {
      ...work.lifecycle,
      revision: work.lifecycle.revision + 1,
      config_binding: {
        config_digest: work.binding.config_digest,
        schema_digest: reboundBinding.schema_digest,
        runtime_code_digest: reboundBinding.runtime_code_digest,
      },
      assurance: { ...work.lifecycle.assurance, correction_count: 1 },
      references: [
        ...work.lifecycle.references,
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'execution_approval',
          artifact_schema: 'FixtureExecutionApproval/v1',
          record_id: 'execution-approval-1',
          path: executionApprovalPath,
          sha256: sha(executionApprovalBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'approved',
          disposition: 'current',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'correction_authorization',
          artifact_schema: authority.schema,
          record_id: 'cooperative-correction-1',
          path: authorizationPath,
          sha256: sha(authorityBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'approved',
          // Mirrors the real gen-1 authorize transition, which retires its
          // own correction_authorization reference on VERIFY→EXECUTE.
          disposition: 'retired',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'recovery',
          artifact_schema: 'CorrectiveExecutionRecovery/v1',
          record_id: 'recovery-1',
          path: recoveryPath,
          sha256: sha(recoveryBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'fail',
          disposition: 'current',
        },
      ],
    },
  };

  const step = mode === 'inert' ? null : 'wave-' + waves.at(-1);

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

  if (mode !== 'inert') {
    const native = new Database(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'), { strict: true });

    try {
      native.query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))').run(
        work.binding.workflow_id,
        engineId,
        json({
          runId: engineId,
          status: 'suspended',
          context: engineContext,
          suspendedPaths: step ? { [step]: [waves.length - 1] } : {},
        }),
      );
    } finally {
      native.close();
    }
  }

  return { f, identity, config, selection, context, execution, recoveryPath };
}
