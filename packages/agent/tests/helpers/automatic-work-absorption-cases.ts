import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { buildSessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  advanceSessionWorkflowHandoffFromConfig,
  prepareSessionWorkflowHandoffFromConfig,
  type SessionAgentOutcome,
} from '../../src/orchestration/session-handoff.ts';
import { parseMastraSessionLedgerState } from '../../src/orchestration/mastra-session-ledger-codec.ts';
import {
  parseMastraSessionLedgerJson,
  requireHostLedger,
  requireJournalVersion,
  requireWorkLease,
  requireWorkRunId,
  requireTicketExpiry,
  fixture,
  assertCompleteHostSnapshot,
  assertPersistedAdmission,
} from './automatic-work-absorption-support.ts';

export function expiredExecutionAdmissionRebinds() {
  const f = fixture();

  try {
    const input = f.prepare('old', 'user:old'),
      initial = f.admit(input),
      planned = prepareSessionWorkflowHandoffFromConfig(f.config, input.selection, input.context),
      runId = requireWorkRunId(initial.host.work);

    assertPersistedAdmission(initial);

    if (
      planned.workflow_id !== initial.host.work.binding.workflow_id ||
      planned.config_digest !== initial.host.work.binding.config_digest
    )
      throw new Error('expired admission session plan differs from its admitted workflow binding');

    const acceptedReadonly = planned.actions.map((action, index) => {
      const issueId = randomUUID(),
        summary =
          index === 0
            ? 'Observed completed readonly fixture request'
            : `Observed completed readonly fixture request for ${action.role}`,
        toolCallRef = index === 0 ? 'fixture-expired-readonly' : `fixture-expired-readonly-${index}`,
        observation: SessionBridgeObservation = {
          schema: 'VidaSessionObservation/v1',
          action_id: action.action_id,
          issue_id: issueId,
          agent_id: index === 0 ? 'fixture-reader' : `fixture-reader-${index}`,
          tool_call_ref: toolCallRef,
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: ['fixture:accepted-readonly'],
        },
        outcome: SessionAgentOutcome = {
          action_id: action.action_id,
          handoff_digest: planned.digest,
          work_id: action.work_id,
          attempt: action.attempt,
          scope_digest: action.scope_digest,
          wave_index: action.wave_index,
          action_order: action.action_order,
          stage_id: action.stage_id,
          role: action.role,
          status: 'reported_complete',
          summary,
          session_result: {
            issue_id: issueId,
            agent_id: observation.agent_id,
            tool_call_ref: toolCallRef,
            output_digest: observation.output_digest,
          },
          evidence_refs: observation.evidence_refs,
        };

      return {
        outcome,
        item: {
          request: buildSessionBridgeRequest({
            runId,
            workflowId: planned.workflow_id,
            configDigest: planned.config_digest,
            context: input.context,
            waveIndex: planned.wave_index,
            action,
            configuredContext: null,
            priorResults: [],
          }),
          issue_id: issueId,
          observation,
        },
      };
    });

    const nextPlan = advanceSessionWorkflowHandoffFromConfig(
        f.config,
        planned,
        acceptedReadonly.map(({ outcome }) => outcome),
      ),
      nextAction = nextPlan.actions[0];

    if (!nextAction) throw new Error('expired admission session planner produced no unissued successor action');

    const request = buildSessionBridgeRequest({
      runId,
      workflowId: nextPlan.workflow_id,
      configDigest: nextPlan.config_digest,
      context: input.context,
      waveIndex: nextPlan.wave_index,
      action: nextAction,
      configuredContext: null,
      priorResults: acceptedReadonly.map(({ item }) => item.observation),
    });

    const plannedJournal = parseMastraSessionLedgerState({
      ...parseMastraSessionLedgerJson(
        f.database
          .query<{ payload: string }, [string]>('SELECT payload FROM agent_host_mastra_session_ledger WHERE work_id=?')
          .get('old')?.payload ?? '',
      ),
      step_id: 'wave-' + nextPlan.wave_index,
      items: [{ request, issue_id: null, observation: null }],
      completed: [
        {
          step_id: 'wave-' + planned.wave_index,
          items: acceptedReadonly.map(({ item }) => item),
        },
      ],
    });

    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET revision=2,payload=?,digest=? WHERE work_id=?')
      .run(canonicalJson(plannedJournal), canonicalJsonDigest(plannedJournal), 'old');

    const historical = parseMastraSessionLedgerJson(
      f.database
        .query<{ payload: string }, [string]>('SELECT payload FROM agent_host_mastra_session_ledger WHERE work_id=?')
        .get('old')?.payload ?? '',
    );

    const priorItem = historical.completed[0]?.items[0];

    if (!priorItem?.observation) throw new Error('expired admission fixture has no accepted readonly observation');

    const work = initial.host.work,
      lease = requireWorkLease(work),
      journal = f.store.readWorkSessionJournal({
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: 'old',
      });

    const originalClock = Date.now;

    try {
      Date.now = () => Date.parse(requireTicketExpiry(initial.host.ledger, lease.ticket_id)) + 1;

      const recovered = f.store.recoverExpiredLocalLease({
        identity: {
          repository_id: work.binding.repository_id,
          project_ids: work.binding.project_ids,
          integrations_digest: work.binding.integrations_digest,
          work_id: 'old',
        },
        attempt: 1,
        nativeSessionHandle: 'session',
        generation: lease.generation,
        expectedWork: initial.host.workVersion,
        expectedLedger: initial.host.ledgerVersion,
        expectedJournal: requireJournalVersion(journal),
        expectedMaintenanceGeneration: initial.host.maintenanceGeneration,
        verifyCurrent() {
          return { runtimeCodeDigest: work.binding.runtime_code_digest, authorityPointer: 'fixture:current-package' };
        },
      });

      assertCompleteHostSnapshot(recovered);
      expect(requireHostLedger(recovered).rebinds.at(-1)?.resources).toEqual(['execution:old']);
      expect(
        requireHostLedger(recovered)
          .claims.filter((claim) => claim.status === 'active')
          .map((claim) => claim.resources),
      ).toEqual([['execution:old']]);
      expect(recovered.work.binding.allowed_resources).toEqual(work.binding.allowed_resources);
    } finally {
      Date.now = originalClock;
    }
  } finally {
    f.close();
  }
}
