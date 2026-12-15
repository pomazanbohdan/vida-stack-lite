import { assertCanonicalJsonValue, canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import {
  type ObservedActivationUseWritePlan,
  type ObservedResearchRecordPlan,
  validateActivationUse,
  validateObservedActivationUseWritePlan,
  validateObservedResearchRecordPlan,
} from '../research-journal-contract.js';
import type { MastraLedgerItem, MastraSessionLedgerState } from './persistent-session-handoff.js';
import { correctiveExecutionSchema, type CorrectiveExecution } from './corrective-execution-contract.js';
import {
  parseSessionBridgeObservation,
  parseSessionBridgeRequest,
  type SessionBridgeObservation,
  type SessionBridgeRequest,
} from './mastra-session-bridge-contract.js';
import { parseScopedSourceSnapshot, type ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import { parseWorkflowSessionReservationData } from './workflow-session-reservation-contract.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';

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

const stateOptionalKeys = ['corrective_execution', 'source_scope', 'research_wave_exposure'] as const;
const itemOptionalKeys = ['host_reservation', 'research_activation', 'research_normalization'] as const;

function exactKeys(
  value: unknown,
  required: readonly string[],
  optional: readonly string[] = [],
): value is Record<string, unknown> {
  if (!isPlainRecord(value)) return false;

  for (const key of required) if (!Object.hasOwn(value, key)) return false;

  for (const key of Object.keys(value)) if (!required.includes(key) && !optional.includes(key)) return false;

  return true;
}

function parseJsonString(value: unknown, label: string): string {
  if (!isStringValue(value)) throw new Error(`${label} is invalid`);

  return value;
}

function parsePositiveSafeInteger(value: unknown, label: string): number {
  if (!isNumberValue(value) || !Number.isSafeInteger(value) || value < 1) throw new Error(`${label} is invalid`);

  return value;
}

function parseStepId(value: unknown): string | null {
  if (value === null) return null;

  return parseJsonString(value, 'Mastra session step id');
}

function parseCorrectiveExecution(value: unknown): CorrectiveExecution | null {
  if (value === null) return null;

  return correctiveExecutionSchema.parse(value);
}

function parseSourceScope(value: unknown): ScopedSourceSnapshot | null {
  if (value === null) return null;

  return parseScopedSourceSnapshot(value);
}

function parseExposure(value: unknown): 'preparing' | 'possible' {
  if (value !== 'preparing' && value !== 'possible') throw new Error('Mastra research wave exposure marker is invalid');

  return value;
}

function parseResearchActivation(value: unknown): NonNullable<MastraLedgerItem['research_activation']> {
  if (!exactKeys(value, ['use', 'plan'])) throw new Error('Mastra research activation shape is invalid');

  return {
    use: validateActivationUse(value.use),
    plan: validateObservedActivationUseWritePlan(value.plan),
  };
}

function parseLedgerItem(value: unknown): MastraLedgerItem {
  if (!exactKeys(value, ['request', 'issue_id', 'observation'], itemOptionalKeys))
    throw new Error('Mastra session ledger item shape is invalid');
  const request: SessionBridgeRequest = parseSessionBridgeRequest(value.request);
  const issueId = value.issue_id === null ? null : parseJsonString(value.issue_id, 'Mastra session issue id');

  const observation: SessionBridgeObservation | null =
    value.observation === null ? null : parseSessionBridgeObservation(value.observation);

  const result: MastraLedgerItem = {
    request,
    issue_id: issueId,
    observation,
  };

  if (Object.hasOwn(value, 'host_reservation'))
    Object.assign(result, { host_reservation: parseWorkflowSessionReservationData(value.host_reservation) });

  if (Object.hasOwn(value, 'research_activation'))
    Object.assign(result, { research_activation: parseResearchActivation(value.research_activation) });

  if (Object.hasOwn(value, 'research_normalization'))
    Object.assign(result, { research_normalization: validateObservedResearchRecordPlan(value.research_normalization) });

  return result;
}

export function parseMastraLedgerItem(value: unknown): MastraLedgerItem {
  assertCanonicalJsonValue(value, '$.mastra_ledger_item');

  return parseLedgerItem(value);
}

function parseCompletedWave(value: unknown): MastraSessionLedgerState['completed'][number] {
  if (!exactKeys(value, ['step_id', 'items']) || !Array.isArray(value.items))
    throw new Error('Mastra completed wave shape is invalid');

  return {
    step_id: parseJsonString(value.step_id, 'Mastra completed wave step id'),
    items: value.items.map(parseLedgerItem),
  };
}

function parseLedgerItems(value: unknown): readonly MastraLedgerItem[] {
  if (!Array.isArray(value)) throw new Error('Mastra session ledger items are invalid');

  return value.map(parseLedgerItem);
}

function parseCompletedWaves(value: unknown): MastraSessionLedgerState['completed'] {
  if (!Array.isArray(value)) throw new Error('Mastra completed waves are invalid');

  return value.map(parseCompletedWave);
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

  return result;
}

function deepFreezeClone<T>(value: T): T {
  if (Array.isArray(value)) {
    const target: unknown[] = [];
    const clone = Object.assign(target, value);

    for (let index = 0; index < target.length; index += 1) target[index] = deepFreezeClone(target[index]);
    Object.freeze(clone);

    return clone;
  }

  if (!isPlainRecord(value)) return value;
  const target: Record<string, unknown> = {};

  Object.setPrototypeOf(target, null);
  const clone = Object.assign(target, value);

  for (const key of Object.keys(value)) target[key] = deepFreezeClone(value[key]);
  Object.freeze(clone);

  return clone;
}

/** Parse a persisted Mastra journal as immutable data. This grants no Host rights. */
export function parseMastraSessionLedgerState(value: unknown): MastraSessionLedgerState {
  assertCanonicalJsonValue(value, '$.mastra_session_ledger');

  if (!exactKeys(value, stateRequiredKeys, stateOptionalKeys))
    throw new Error('Mastra session ledger state shape is invalid');

  return deepFreezeClone(parseStateFields(value));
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

  if (item.research_activation) {
    if (Object.keys(item.research_activation).sort().join(',') !== 'plan,use') return false;
    const use = validateActivationUse(item.research_activation.use);
    const plan = validateObservedActivationUseWritePlan(item.research_activation.plan);

    if (
      !binding(plan) ||
      plan.use_digest !== use.digest ||
      use.work_item_id !== state.work_id ||
      use.source_revision !== plan.binding.source_revision ||
      use.scope_id !== plan.binding.scope_id
    )
      return false;
  }

  if (item.research_normalization) {
    const plan = validateObservedResearchRecordPlan(item.research_normalization);

    if (!item.observation || !binding(plan) || plan.observation_digest !== canonicalJsonDigest(item.observation))
      return false;
  }

  return true;
}
