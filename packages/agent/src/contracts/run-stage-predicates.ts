// Predicates over configured stages, ledger items, leases and renewal scopes used by ordinary run.

import { isStringValue, isStringArrayValue, hasExactKeys } from './predicate-primitives.js';
import { isRecord } from './forward-controller-values.js';
import path from 'node:path';
import { canonicalJson } from './canonical-json-core.js';

type CanonicalJsonValue = import('./canonical-json-core.js').CanonicalJsonValue;

export function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** @param {unknown} value @returns {value is unknown[]} */
export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/**
 * @template {string} K
 * @template {K} S
 * @param {unknown} value
 * @param {readonly K[]} keys
 * @param {readonly S[]} stringFields
 * @returns {value is Record<K, CanonicalJsonValue> & Record<S, string>}
 */
export function exactStringFields<K extends string, S extends K>(
  value: unknown,
  keys: readonly K[],
  stringFields: readonly S[],
): value is Record<K, CanonicalJsonValue> & Record<S, string> {
  return hasExactKeys(value, keys) && stringFields.every((key) => isStringValue(value[key]));
}

/** @param {Record<string, CanonicalJsonValue>} parentLock @param {Record<string, CanonicalJsonValue>} parent @returns {boolean} */
export function isRepairParentLockBound(
  parentLock: Record<string, CanonicalJsonValue>,
  parent: Record<string, CanonicalJsonValue>,
): boolean {
  return (
    isRecord(parentLock.archive_manifest) &&
    parentLock.archive_manifest.manifest_sha256 === parent.archive_manifest_sha256 &&
    isRecord(parentLock.plan) &&
    parentLock.plan.schema === 'VidaPreparedInstallPlan/v1' &&
    parentLock.plan.plan_sha256 === parent.plan_sha256 &&
    parentLock.plan.payload_manifest_sha256 === parent.payload_manifest_sha256 &&
    parentLock.plan.archive_manifest_sha256 === parent.archive_manifest_sha256
  );
}

/** @param {string} entry @returns {boolean} */
export function isNonCanonicalAbsolutePath(entry: string): boolean {
  return !path.isAbsolute(entry) || path.resolve(entry) !== entry;
}

/** @template {{issue_id: unknown, observation: unknown}} Item @param {Item} item @returns {boolean} */
export function isIssuedWithoutObservation<Item extends { issue_id: unknown; observation: unknown }>(
  item: Item,
): boolean {
  return item.issue_id !== null && item.observation === null;
}

/** @template {{observation: unknown}} Item @param {Item} item @returns {unknown[]} */
export function observationList<Item extends { observation: unknown }>(item: Item): unknown[] {
  return item.observation ? [item.observation] : [];
}

export function isPacketOnlyDevelopmentStage(stage: { consumes: readonly string[] } | undefined): boolean {
  return Boolean(
    stage?.consumes.includes('DevelopmentTaskPacket/v1') && !stage.consumes.includes('ImplementationResult/v1'),
  );
}

/** @template {{issue_id: unknown, observation: unknown, host_reservation?: unknown}} Item @param {Item} item @returns {boolean} */
export function isResearchPreparationUnsafe<
  Item extends { issue_id: unknown; observation: unknown; host_reservation?: unknown },
>(item: Item): boolean {
  return Boolean(item.issue_id === null || item.observation || item.host_reservation);
}

/** @template {{produces: readonly string[]}} Stage @param {Stage | undefined} stage @returns {boolean} */
export function isResearchOutputStage<Stage extends { produces: readonly string[] }>(
  stage: Stage | undefined,
): boolean {
  return Boolean(stage?.produces.includes('ResearchResult/v1') || stage?.produces.includes('ResearchSynthesis/v1'));
}

/** @template {{id: string, produces: readonly string[]}} Stage @param {Stage} stage @param {string} stageId @returns {boolean} */
export function isResearchOutputForStage<Stage extends { id: string; produces: readonly string[] }>(
  stage: Stage,
  stageId: string,
): boolean {
  return stage.id === stageId && isResearchOutputStage(stage);
}

export function addObservationForAction<Item extends { request: { action_id: string } }>(
  item: Item,
  actionId: string,
  observation: unknown,
): Item | (Item & { observation: unknown }) {
  return item.request.action_id === actionId ? { ...item, observation } : item;
}

export function markUncertainResearchStatus<Item extends { action_id: string; status: string }>(item: Item): Item {
  return {
    ...item,
    status: item.status === 'research_preparation_incomplete' ? 'issued_outcome_uncertain' : item.status,
  };
}

// Anti-slop campaign B-E20bz96: the described issued-action record keeps its owner-derived value contract.
type DescribedIssuedAction = {
  request: import('../orchestration/persistent-session-handoff.ts').MastraLedgerItem['request'];
  action: import('../orchestration/session-handoff.ts').SessionAgentAction;
  development_packet: import('../orchestration/mastra-boundary.ts').DevelopmentTaskPacket;
  configured_context: import('../orchestration/configured-context.ts').ConfiguredContext | null;
};

/** @template {{issue_id: unknown, request: {action_id: string}}} Item @param {Item} item @param {boolean} issuedNow @param {(item: Item) => DescribedIssuedAction} describe @returns {DescribedIssuedAction & {prior_issue_outcome: string} | {request: {action_id: string}; issue_id: unknown; logical_action_id: string; prior_issue_outcome: string}} */
export function describeUncertainIssuedAction<Item extends { issue_id: unknown; request: { action_id: string } }>(
  item: Item,
  issuedNow: boolean,
  describe: (item: Item) => DescribedIssuedAction,
) {
  if (issuedNow) return { ...describe(item), prior_issue_outcome: 'unknown' };

  return {
    request: item.request,
    issue_id: item.issue_id,
    logical_action_id: item.request.action_id,
    prior_issue_outcome: 'unknown',
  };
}

/** @template {{issue_id: unknown, kind: string}} Entry @param {Entry} entry @param {string} kind @returns {boolean} */
export function isUnissuedKind<Entry extends { issue_id: unknown; kind: string }>(entry: Entry, kind: string): boolean {
  return !entry.issue_id && entry.kind === kind;
}

export function describeIssuedAction(
  item: {
    request: import('../orchestration/mastra-session-bridge-contract.ts').SessionBridgeRequest;
    issue_id: string | null;
    host_reservation?: { receipt: { attempt: { attempt_id: string } } } | null;
    research_activation?: { use: unknown } | null;
  },
  researchBindings: Map<string, unknown>,
  stages: readonly { id: string; kind: string }[],
): RunIssuedAction {
  const action = {
    request: item.request,
    issue_id: item.issue_id,
    host_attempt_id: item.host_reservation?.receipt.attempt.attempt_id,
  };

  const activation = item.research_activation;

  if (!activation) return action;
  const bindings = researchBindings.get(item.request.action_id);
  const researchStage = stages.find((stage) => stage.id === item.request.stage_id)?.kind === 'research';

  const result = {
    ...action,
    instruction_activation: activation.use,
    instruction_bindings: bindings,
  };

  if (researchStage)
    Object.assign(result, {
      research_instruction_activation: activation.use,
      research_instruction_bindings: bindings,
    });

  return result;
}

/** @param {unknown} left @param {unknown} right @returns {boolean} */
export function sameImplementationPaths(left: unknown, right: unknown): boolean {
  if (!isStringArrayValue(left) || !isStringArrayValue(right)) return false;

  return JSON.stringify([...left].sort(compareStrings)) === JSON.stringify([...right].sort(compareStrings));
}

/** @param {unknown} value @param {(value: unknown) => boolean} validate @returns {value is RenewalScope} */
export function isValidatedRenewalScope(value: unknown, validate: (value: unknown) => boolean): value is RenewalScope {
  return validate(value) && isRenewalScope(value);
}

/** @param {unknown} revision @param {unknown} digest @returns {import('../host-state.ts').StateVersion | undefined} */
export function readExpectedStateVersion(revision: unknown, digest: unknown) {
  if (!isStringValue(revision) || !isStringValue(digest)) return undefined;

  return { revision: Number(revision), digest };
}

export type RunIssuedAction = {
  request: import('../orchestration/mastra-session-bridge-contract.ts').SessionBridgeRequest;
  issue_id: string | null;
  host_attempt_id: string | undefined;
  instruction_activation?: unknown;
  instruction_bindings?: unknown;
  research_instruction_activation?: unknown;
  research_instruction_bindings?: unknown;
};

/** @param {import('../config/runtime-config.ts').AgentRuntimeConfig} config @param {string} workflowId @param {string} stageId @returns {boolean} */
export function hasConfiguredDevelopmentStage(
  config: import('../config/runtime-config.ts').AgentRuntimeConfig,
  workflowId: string,
  stageId: string,
): boolean {
  const workflow = config.workflows[workflowId];

  return workflow !== undefined && workflow.stages.some((stage) => stage.id === stageId && stage.kind === 'develop');
}

/** @param {unknown} value @returns {value is 'low' | 'medium' | 'high'} */
export function isLifecycleRisk(value: unknown): value is 'low' | 'medium' | 'high' {
  return value === 'low' || value === 'medium' || value === 'high';
}

export function isResearchSourceReference(value: unknown): value is { source_id: string } {
  return isRecord(value) && isStringValue(value.source_id);
}

type RenewalScope = Record<string, CanonicalJsonValue> & {
  work_id: string;
  scope_id: string;
  source_revision: string;
  attribution: { thread_id: string };
  allowed_paths: string[];
  ac_ids: string[];
  implementation_paths: string[];
};

/** @param {unknown} value @returns {value is RenewalScope} */
function isRenewalScope(value: unknown): value is RenewalScope {
  return (
    isRecord(value) &&
    value.schema === 'ImplementationScope/v1' &&
    isStringValue(value.work_id) &&
    isStringValue(value.scope_id) &&
    isStringValue(value.source_revision) &&
    isRecord(value.attribution) &&
    isStringValue(value.attribution.thread_id) &&
    isStringArrayValue(value.allowed_paths) &&
    isStringArrayValue(value.ac_ids) &&
    isStringArrayValue(value.implementation_paths)
  );
}

/** @param {unknown} value @returns {value is string} */
export function isNonEmptyString(value: unknown): value is string {
  return isStringValue(value) && value.length > 0;
}

export function hasCompletedTerminalStage(
  journal: import('../orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot,
  snapshot: import('../orchestration/mastra-session-bridge.ts').SessionBridgeSnapshot,
  stage: Readonly<{ id: string; kind: string; produces: readonly string[] }> | undefined,
  expectedRunId: string,
  reconciliationRequired: boolean,
): boolean {
  if (
    reconciliationRequired ||
    !stage ||
    !(stage.kind === 'deliver' || (stage.kind === 'synthesize' && stage.produces.includes('ResearchSynthesis/v1')))
  )
    return false;

  if (
    stage.kind === 'deliver' &&
    journal.state.completed
      .flatMap((wave) => wave.items)
      .filter((item) => item.request.stage_id === stage.id && item.observation !== null).length !== 1
  )
    return false;
  const observations = journal.state.completed.flatMap((wave) => wave.items.map((item) => item.observation));

  return (
    snapshot.status === 'success' &&
    snapshot.run_id === expectedRunId &&
    snapshot.run_id === journal.state.run_id &&
    snapshot.step_id === null &&
    snapshot.requests.length === 0 &&
    journal.state.step_id === null &&
    journal.state.items.length === 0 &&
    observations.length > 0 &&
    observations.every((observation) => observation !== null) &&
    canonicalJson(observations) === canonicalJson(snapshot.observations)
  );
}
