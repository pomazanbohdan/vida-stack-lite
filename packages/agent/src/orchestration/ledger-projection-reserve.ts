import { MAX_CANONICAL_NODES } from '../contracts/canonical-json-core.js';
import type { WorkState } from '../host-state-types.js';
import type { MastraLedgerItem, MastraSessionLedgerState } from './mastra-session-ledger.js';

// Every issued research item occupies at least one node in the bounded Journal.
// Include four prewriter transitions, verification, delivery and one ticket release in the fast-path bound.
export const maxTicketProjectionSteps = MAX_CANONICAL_NODES + 4 + 2 + 1;

function pendingPrewriterSteps(work: WorkState, items: readonly MastraLedgerItem[]) {
  const { phase, references } = work.lifecycle;
  const issued = items.filter((item) => item.issue_id && item.request.stage_id === 'review_source_prewrite');
  const missing = (kind: string) => !references.some((ref) => ref.kind === kind && ref.disposition === 'current');

  const policy = Number(
    issued.some((item) => item.request.role === 'security-prewriter') && missing('implementation_policy'),
  );

  if (phase === 'PLAN') return policy;

  if (phase !== 'INTAKE' && phase !== 'TRACE') return 0;

  if (!issued.some((item) => item.request.role === 'source-planner')) return 0;

  // The planner may still pass. Reserve TRACE, the plan, PLAN and any issued security report.
  return Number(phase === 'INTAKE') + Number(missing('source_plan')) + 1 + policy;
}

function pendingResearchSteps(work: WorkState, journal: MastraSessionLedgerState) {
  let steps = 0;

  for (const item of journal.items) {
    if (!item.issue_id || item.observation?.status === 'reported_failed') continue;

    // Before exposure a mixed wave may still activate any of its issued items.
    if (journal.research_wave_exposure !== 'preparing' && !item.research_activation) continue;
    const plan = item.research_normalization;

    if (
      !plan ||
      !work.artifacts.some(
        (artifact) =>
          (artifact.schema === 'ResearchResult/v1' || artifact.schema === 'ResearchSynthesis/v1') &&
          artifact.stage_id === item.request.stage_id &&
          artifact.path === plan.record_path &&
          artifact.sha256 === plan.record_sha256,
      )
    )
      steps++;
  }

  return steps;
}

export function pendingProjectionSteps(work: WorkState, journal: MastraSessionLedgerState) {
  return pendingPrewriterSteps(work, journal.items) + pendingResearchSteps(work, journal);
}
