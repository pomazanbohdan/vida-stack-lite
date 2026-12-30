import { assertCanonicalJsonValue, canonicalJsonDigest } from '../contracts/public-ingress.js';
import {
  type ObservedActivationUseWritePlan,
  type ObservedResearchRecordPlan,
  validateActivationUse,
  validateObservedActivationUseWritePlan,
  validateObservedResearchRecordPlan,
} from '../research-journal-contract.js';
import type { MastraLedgerItem, MastraSessionLedgerState } from './persistent-session-handoff.js';
import {
  deepFreezeClone,
  exactKeys,
  parseJsonString,
  parsePositiveSafeInteger,
} from './mastra-session-ledger-codec-primitives.js';
import {
  parseCorrectiveExecution,
  parseExposure,
  parseSourceScope,
  parseStepId,
} from './mastra-session-ledger-codec-fields.js';
import { parseLedgerItem, parseLedgerItems, parseCompletedWaves } from './mastra-session-ledger-codec-items.js';

const stateRequiredKeys = [
  'schema',
  'workspace_id',
  'work_id',
  'attempt',
  'run_id',
  'step_id',
  'items',
  'completed',
] as const;

const stateOptionalKeys = [
  'corrective_execution',
  'source_scope',
  'research_wave_exposure',
  'pre_engine_preparation',
] as const;

export function parseMastraLedgerItem(value: unknown): MastraLedgerItem {
  assertCanonicalJsonValue(value, '$.mastra_ledger_item');

  return parseLedgerItem(value);
}

function assertPreEnginePreparation(enabled: boolean, state: MastraSessionLedgerState): void {
  if (
    !enabled ||
    state.step_id !== null ||
    state.items.length !== 0 ||
    state.completed.length !== 0 ||
    state.corrective_execution !== undefined ||
    state.research_wave_exposure !== undefined
  )
    throw new Error('Mastra pre-engine preparation journal is invalid');
}

function parseStateFields(value: Record<string, unknown>): MastraSessionLedgerState {
  if (value.schema !== 'MastraSessionLedger/v1') throw new Error('Mastra session ledger schema is invalid');

  const result: MastraSessionLedgerState = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: parseJsonString(value.workspace_id, 'Mastra session workspace id'),
    work_id: parseJsonString(value.work_id, 'Mastra session work id'),
    attempt: parsePositiveSafeInteger(value.attempt, 'Mastra session attempt'),
    run_id: parseJsonString(value.run_id, 'Mastra session run id'),
    step_id: parseStepId(value.step_id),
    items: parseLedgerItems(value.items),
    completed: parseCompletedWaves(value.completed),
  };

  if (Object.hasOwn(value, 'corrective_execution'))
    Object.assign(result, { corrective_execution: parseCorrectiveExecution(value.corrective_execution) });

  if (Object.hasOwn(value, 'source_scope'))
    Object.assign(result, { source_scope: parseSourceScope(value.source_scope) });

  if (Object.hasOwn(value, 'research_wave_exposure'))
    Object.assign(result, { research_wave_exposure: parseExposure(value.research_wave_exposure) });

  if (Object.hasOwn(value, 'pre_engine_preparation')) {
    assertPreEnginePreparation(value.pre_engine_preparation === true, result);
    Object.assign(result, { pre_engine_preparation: true });
  }

  return result;
}

/** Parse a persisted Mastra journal as immutable data. This grants no Host rights. */
export function parseMastraSessionLedgerState(value: unknown): MastraSessionLedgerState {
  assertCanonicalJsonValue(value, '$.mastra_session_ledger');

  if (!exactKeys(value, stateRequiredKeys, stateOptionalKeys))
    throw new Error('Mastra session ledger state shape is invalid');

  return deepFreezeClone(parseStateFields(value));
}

function matchesResearchActivation(
  item: MastraLedgerItem,
  state: MastraSessionLedgerState,
  binding: (plan: ObservedActivationUseWritePlan) => boolean,
): boolean {
  const activation = item.research_activation;

  if (!activation) return true;

  if (Object.keys(activation).sort().join(',') !== 'plan,use') return false;
  const use = validateActivationUse(activation.use);
  const plan = validateObservedActivationUseWritePlan(activation.plan);

  return (
    binding(plan) &&
    plan.use_digest === use.digest &&
    use.work_item_id === state.work_id &&
    use.source_revision === plan.binding.source_revision &&
    use.scope_id === plan.binding.scope_id
  );
}

export function validateResearchJournalItem(item: MastraLedgerItem, state: MastraSessionLedgerState): boolean {
  if (
    Object.keys(item).some(
      (key) =>
        ![
          'request',
          'issue_id',
          'observation',
          'host_reservation',
          'research_activation',
          'research_normalization',
        ].includes(key),
    )
  )
    return false;

  const binding = (plan: ObservedActivationUseWritePlan | ObservedResearchRecordPlan) =>
    plan.binding.work_id === state.work_id &&
    plan.binding.attempt === state.attempt &&
    plan.binding.run_id === state.run_id &&
    plan.binding.action_id === item.request.action_id &&
    plan.binding.issue_id === item.issue_id &&
    plan.binding.scope_digest === item.request.scope_digest &&
    plan.binding.config_digest === item.request.config_digest;

  if (!matchesResearchActivation(item, state, binding)) return false;

  if (item.research_normalization) {
    const plan = validateObservedResearchRecordPlan(item.research_normalization);

    if (!item.observation || !binding(plan) || plan.observation_digest !== canonicalJsonDigest(item.observation))
      return false;
  }

  return true;
}
