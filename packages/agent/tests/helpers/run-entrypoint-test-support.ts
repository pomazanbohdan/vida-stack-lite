import type { SpawnSyncReturns } from 'node:child_process';
import type { StateVersion } from '../../src/host-state.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { structuredJsonValue, type CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import type { ConfiguredContext, ConfiguredContextEntry } from '../../src/orchestration/configured-context.ts';
import { correctiveExecutionSchema } from '../../src/orchestration/corrective-execution-contract.ts';
import {
  parseSessionBridgeRequest,
  type SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import type { SessionAgentAction, SessionAgentOutcome } from '../../src/orchestration/session-handoff.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

export type TerminalUtf8SpawnResult = SpawnSyncReturns<string> & {
  readonly status: number;
  readonly signal: null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: undefined;
};

export function isTerminalUtf8SpawnResult(value: unknown): value is TerminalUtf8SpawnResult {
  return (
    isPlainRecord(value) &&
    isNumberValue(value.pid) &&
    Array.isArray(value.output) &&
    isNumberValue(value.status) &&
    value.signal === null &&
    value.error === undefined &&
    isStringValue(value.stdout) &&
    isStringValue(value.stderr)
  );
}

export interface TestRunAction {
  readonly request: SessionBridgeRequest;
  readonly action: SessionAgentAction;
  readonly issue_id?: string | null;
  readonly host_attempt_id?: string | undefined;
  readonly instruction_activation?: unknown;
  readonly instruction_bindings?: unknown;
  readonly research_instruction_activation?: unknown;
  readonly research_instruction_bindings?: unknown;
  readonly configured_context?: ConfiguredContext | null;
  readonly development_packet?: unknown;
  readonly research_output_contract?: unknown;
  readonly synthesis_output_contract?: unknown;
  readonly synthesis_source_catalog?: unknown;
  readonly historical_review_input?: {
    readonly body_base64: string;
    readonly body_sha256: string;
    readonly body_byte_length: number;
    readonly body_ref: string;
    readonly original_request_pointer: string;
  };
  readonly prior_issue_outcome?: 'unknown';
  readonly logical_action_id?: string;
}

export interface TestRunPayload {
  readonly schema: 'VidaAgentRunResult/v1';
  readonly status: string;
  readonly code?: string;
  readonly message?: string;
  readonly runtime_selector_observed?: boolean;
  readonly rights_granted?: boolean;
  readonly runtime_acceptance?: boolean;
  readonly runtime_accepted?: boolean;
  readonly accepted_result?: boolean;
  readonly next_operation?: string | null;
  readonly resume_status?: string;
  readonly research_preparation_status?: string | null;
  readonly code_digest?: string;
  readonly digest?: string;
  readonly revision?: number;
  readonly state_version?: StateVersion;
  readonly work_version?: StateVersion;
  readonly ledger_version?: StateVersion;
  readonly next_actions?: readonly TestRunAction[];
  readonly issued_actions?: readonly TestRunAction[];
  readonly action_statuses?: readonly { readonly action_id: string; readonly status: string }[];
  readonly continuation_review?: TestContinuationReview;
  readonly recorded_observation?: unknown;
  readonly reported_observation?: unknown;
  readonly request?: unknown;
}

interface TestHistoricalReviewInput {
  readonly body_base64: string;
  readonly body_sha256: string;
  readonly body_byte_length: number;
  readonly body_ref: string;
  readonly original_request_pointer: string;
}

interface TestContinuationReview {
  readonly action_id: string;
  readonly status: string;
  readonly prior_issue_outcome?: 'unknown';
  readonly accepted_result: false;
  readonly runtime_accepted: false;
}

export function requireStateVersion(value: StateVersion | undefined): StateVersion {
  if (!value) throw Error('run result state version is missing');

  return value;
}

export function requireNextActions(payload: TestRunPayload): readonly TestRunAction[] {
  if (!payload.next_actions) throw Error('run result next actions are missing');

  return payload.next_actions;
}

export function requireIssuedActions(payload: TestRunPayload): readonly TestRunAction[] {
  if (!payload.issued_actions) throw Error('run result issued actions are missing');

  return payload.issued_actions;
}

export function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => isStringValue(item));
}

function isConfiguredContextEntry(value: unknown): value is ConfiguredContextEntry {
  return (
    isPlainRecord(value) &&
    isStringValue(value.id) &&
    (value.kind === 'official' || value.kind === 'local' || value.kind === 'skill') &&
    isStringValue(value.location) &&
    isStringValue(value.title) &&
    (value.status === 'unfetched_reference' || value.status === 'local_excerpt') &&
    (value.sha256 === null || isStringValue(value.sha256)) &&
    (value.bytes === null || isNumberValue(value.bytes)) &&
    (value.content === null || isStringValue(value.content)) &&
    isBooleanValue(value.truncated)
  );
}

function isConfiguredContext(value: unknown): value is ConfiguredContext {
  return (
    isPlainRecord(value) &&
    value.schema === 'ConfiguredContext/v1' &&
    isStringValue(value.work_id) &&
    isNumberValue(value.attempt) &&
    Array.isArray(value.entries) &&
    value.entries.every(isConfiguredContextEntry) &&
    isStringValue(value.digest)
  );
}

function isHistoricalReviewInput(value: unknown): value is TestHistoricalReviewInput {
  return (
    isPlainRecord(value) &&
    isStringValue(value.body_base64) &&
    isStringValue(value.body_sha256) &&
    isNumberValue(value.body_byte_length) &&
    isStringValue(value.body_ref) &&
    isStringValue(value.original_request_pointer)
  );
}

function isContinuationReview(value: unknown): value is TestContinuationReview {
  return (
    isPlainRecord(value) &&
    isStringValue(value.action_id) &&
    isStringValue(value.status) &&
    (value.prior_issue_outcome === undefined || value.prior_issue_outcome === 'unknown') &&
    value.accepted_result === false &&
    value.runtime_accepted === false
  );
}

function isSessionAgentOutcome(value: unknown): value is SessionAgentOutcome {
  return (
    isPlainRecord(value) &&
    isStringValue(value.action_id) &&
    isStringValue(value.handoff_digest) &&
    isStringValue(value.work_id) &&
    isNumberValue(value.attempt) &&
    isStringValue(value.scope_digest) &&
    isNumberValue(value.wave_index) &&
    isNumberValue(value.action_order) &&
    isStringValue(value.stage_id) &&
    isStringValue(value.role) &&
    (value.status === 'reported_complete' || value.status === 'reported_failed') &&
    isStringValue(value.summary) &&
    isPlainRecord(value.session_result) &&
    isStringValue(value.session_result.issue_id) &&
    isStringValue(value.session_result.agent_id) &&
    isStringValue(value.session_result.tool_call_ref) &&
    isStringValue(value.session_result.output_digest) &&
    isStringArray(value.evidence_refs)
  );
}

function isSessionAgentAction(value: unknown): value is SessionAgentAction {
  if (!isPlainRecord(value)) return false;
  const profile = value.resolved_profile;

  return (
    isStringValue(value.action_id) &&
    isStringValue(value.work_id) &&
    isNumberValue(value.attempt) &&
    isStringValue(value.scope_digest) &&
    isNumberValue(value.wave_index) &&
    isNumberValue(value.action_order) &&
    isNumberValue(value.assignment_index) &&
    isStringValue(value.stage_id) &&
    isStringValue(value.stage_kind) &&
    (value.stage_mode === 'single' || value.stage_mode === 'parallel') &&
    isStringArray(value.required_after) &&
    isStringValue(value.role) &&
    (value.contour === undefined || isStringValue(value.contour)) &&
    isStringValue(value.model) &&
    isStringValue(value.reasoning) &&
    isStringValue(value.mutation_scope) &&
    isStringArray(value.context_skill_refs) &&
    isStringValue(value.role_description) &&
    isStringArray(value.role_rules) &&
    isStringArray(value.consumes) &&
    isStringArray(value.produces) &&
    Array.isArray(value.prior_outcomes) &&
    value.prior_outcomes.every(isSessionAgentOutcome) &&
    (value.corrective_execution === undefined ||
      correctiveExecutionSchema.safeParse(value.corrective_execution).success) &&
    isPlainRecord(profile) &&
    profile.schema === 'ResolvedAgentProfile/v1' &&
    isStringValue(profile.config_digest) &&
    isStringValue(profile.profile_id) &&
    isStringValue(profile.model) &&
    isStringValue(profile.reasoning) &&
    (profile.execution_mode === 'fast' || profile.execution_mode === 'standard') &&
    isStringValue(profile.mutation_scope) &&
    isPlainRecord(profile.tools_policy) &&
    isStringValue(profile.tools_policy.id) &&
    isBooleanValue(profile.tools_policy.source_write) &&
    isStringArray(profile.tools_policy.allowed_tools) &&
    isPlainRecord(profile.egress_policy) &&
    isStringValue(profile.egress_policy.id) &&
    isStringArray(profile.egress_policy.allowed_hosts) &&
    profile.enforcement_status === 'not_asserted'
  );
}

function parseTestRunAction(value: unknown): TestRunAction {
  const record = requireRecord(value, 'run action');
  const request = parseSessionBridgeRequest(record.request);
  const actionValue = record.action;

  if (!isSessionAgentAction(actionValue)) throw Error('run action body is invalid');
  const issueId = record.issue_id;

  if (issueId !== undefined && issueId !== null && !isStringValue(issueId))
    throw Error('run action issue identity is invalid');
  const hostAttemptId = record.host_attempt_id;

  if (hostAttemptId !== undefined && !isStringValue(hostAttemptId))
    throw Error('run action attempt identity is invalid');
  const configuredContext = record.configured_context;

  if (configuredContext !== undefined && configuredContext !== null && !isConfiguredContext(configuredContext))
    throw Error('run action configured context is invalid');

  if (Object.hasOwn(record, 'configured_context') && configuredContext === undefined)
    throw Error('run action configured context is missing');
  const reviewInput = record.historical_review_input;

  if (reviewInput !== undefined && !isHistoricalReviewInput(reviewInput))
    throw Error('run action retained review input is invalid');

  if (record.prior_issue_outcome !== undefined && record.prior_issue_outcome !== 'unknown')
    throw Error('run action prior outcome is invalid');

  if (record.logical_action_id !== undefined && !isStringValue(record.logical_action_id))
    throw Error('run action logical identity is invalid');

  const runAction: TestRunAction = { request, action: actionValue };

  if (issueId !== undefined) Object.assign(runAction, { issue_id: issueId });

  if (hostAttemptId !== undefined) Object.assign(runAction, { host_attempt_id: hostAttemptId });

  if (Object.hasOwn(record, 'instruction_activation'))
    Object.assign(runAction, { instruction_activation: record.instruction_activation });

  if (Object.hasOwn(record, 'instruction_bindings'))
    Object.assign(runAction, { instruction_bindings: record.instruction_bindings });

  if (Object.hasOwn(record, 'research_instruction_activation'))
    Object.assign(runAction, { research_instruction_activation: record.research_instruction_activation });

  if (Object.hasOwn(record, 'research_instruction_bindings'))
    Object.assign(runAction, { research_instruction_bindings: record.research_instruction_bindings });

  if (configuredContext !== undefined) Object.assign(runAction, { configured_context: configuredContext });

  if (Object.hasOwn(record, 'development_packet'))
    Object.assign(runAction, { development_packet: record.development_packet });

  if (Object.hasOwn(record, 'research_output_contract'))
    Object.assign(runAction, { research_output_contract: record.research_output_contract });

  if (Object.hasOwn(record, 'synthesis_output_contract'))
    Object.assign(runAction, { synthesis_output_contract: record.synthesis_output_contract });

  if (Object.hasOwn(record, 'synthesis_source_catalog'))
    Object.assign(runAction, { synthesis_source_catalog: record.synthesis_source_catalog });

  if (reviewInput !== undefined) Object.assign(runAction, { historical_review_input: reviewInput });

  if (record.prior_issue_outcome !== undefined) Object.assign(runAction, { prior_issue_outcome: 'unknown' });

  if (record.logical_action_id !== undefined) Object.assign(runAction, { logical_action_id: record.logical_action_id });

  return runAction;
}

export function parseTestRunPayload(value: unknown): TestRunPayload {
  const record = requireRecord(value, 'run result');

  if (record.schema !== 'VidaAgentRunResult/v1' || !isStringValue(record.status))
    throw Error('run result identity is invalid');

  const parseStateVersion = (candidate: unknown): StateVersion | undefined => {
    if (
      !isPlainRecord(candidate) ||
      !isNumberValue(candidate.revision) ||
      !Number.isSafeInteger(candidate.revision) ||
      candidate.revision < 1 ||
      !isStringValue(candidate.digest) ||
      !/^[a-f0-9]{64}$/u.test(candidate.digest)
    )
      return undefined;

    return { revision: candidate.revision, digest: candidate.digest };
  };

  const optionalString = (key: string): string | undefined => {
    const candidate = record[key];

    return isStringValue(candidate) ? candidate : undefined;
  };

  const optionalBoolean = (key: string): boolean | undefined => {
    const candidate = record[key];

    return isBooleanValue(candidate) ? candidate : undefined;
  };

  const optionalVersion = (key: string): StateVersion | undefined =>
    record[key] === undefined ? undefined : parseStateVersion(record[key]);

  const optionalActions = (key: string): readonly TestRunAction[] | undefined => {
    const candidate = record[key];

    if (candidate === undefined) return undefined;

    if (!Array.isArray(candidate)) throw Error(`run result ${key} is invalid`);

    return candidate.map(parseTestRunAction);
  };

  const rawStatuses = record.action_statuses;

  if (rawStatuses !== undefined && !Array.isArray(rawStatuses)) throw Error('run result action statuses are invalid');

  const actionStatuses = Array.isArray(rawStatuses)
    ? rawStatuses.map((item: unknown) => {
        const status = requireRecord(item, 'action status');

        if (!isStringValue(status.action_id) || !isStringValue(status.status))
          throw Error('run result action status fields are invalid');

        return { action_id: status.action_id, status: status.status };
      })
    : undefined;

  const optionalStateVersion = (key: string): StateVersion | undefined => {
    const candidate = optionalVersion(key);

    if (record[key] !== undefined && !candidate) throw Error(`run result ${key} is invalid`);

    return candidate;
  };

  const continuationReview = record.continuation_review;

  if (continuationReview !== undefined && !isContinuationReview(continuationReview))
    throw Error('run result continuation review is invalid');
  const code = optionalString('code');
  const message = optionalString('message');
  const runtimeSelectorObserved = optionalBoolean('runtime_selector_observed');
  const rightsGranted = optionalBoolean('rights_granted');
  const runtimeAcceptance = optionalBoolean('runtime_acceptance');
  const runtimeAccepted = optionalBoolean('runtime_accepted');
  const acceptedResult = optionalBoolean('accepted_result');
  const nextOperation = optionalString('next_operation');
  const resumeStatus = optionalString('resume_status');
  const codeDigest = optionalString('code_digest');
  const digest = optionalString('digest');
  const stateVersion = optionalStateVersion('state_version');
  const workVersion = optionalStateVersion('work_version');
  const ledgerVersion = optionalStateVersion('ledger_version');
  const nextActions = optionalActions('next_actions');
  const issuedActions = optionalActions('issued_actions');
  const revision = isNumberValue(record.revision) ? record.revision : undefined;

  const runResult: TestRunPayload = {
    schema: 'VidaAgentRunResult/v1',
    status: record.status,
  };

  if (code !== undefined) Object.assign(runResult, { code });

  if (message !== undefined) Object.assign(runResult, { message });

  if (runtimeSelectorObserved !== undefined)
    Object.assign(runResult, { runtime_selector_observed: runtimeSelectorObserved });

  if (rightsGranted !== undefined) Object.assign(runResult, { rights_granted: rightsGranted });

  if (runtimeAcceptance !== undefined) Object.assign(runResult, { runtime_acceptance: runtimeAcceptance });

  if (runtimeAccepted !== undefined) Object.assign(runResult, { runtime_accepted: runtimeAccepted });

  if (acceptedResult !== undefined) Object.assign(runResult, { accepted_result: acceptedResult });

  if (nextOperation !== undefined) Object.assign(runResult, { next_operation: nextOperation });

  if (resumeStatus !== undefined) Object.assign(runResult, { resume_status: resumeStatus });

  if (record.research_preparation_status === null || isStringValue(record.research_preparation_status))
    Object.assign(runResult, { research_preparation_status: record.research_preparation_status });

  if (codeDigest !== undefined) Object.assign(runResult, { code_digest: codeDigest });

  if (digest !== undefined) Object.assign(runResult, { digest });

  if (revision !== undefined) Object.assign(runResult, { revision });

  if (stateVersion !== undefined) Object.assign(runResult, { state_version: stateVersion });

  if (workVersion !== undefined) Object.assign(runResult, { work_version: workVersion });

  if (ledgerVersion !== undefined) Object.assign(runResult, { ledger_version: ledgerVersion });

  if (nextActions !== undefined) Object.assign(runResult, { next_actions: nextActions });

  if (issuedActions !== undefined) Object.assign(runResult, { issued_actions: issuedActions });

  if (actionStatuses !== undefined) Object.assign(runResult, { action_statuses: actionStatuses });

  if (continuationReview !== undefined) Object.assign(runResult, { continuation_review: continuationReview });

  if (Object.hasOwn(record, 'recorded_observation'))
    Object.assign(runResult, { recorded_observation: record.recorded_observation });

  if (Object.hasOwn(record, 'reported_observation'))
    Object.assign(runResult, { reported_observation: record.reported_observation });

  if (Object.hasOwn(record, 'request')) Object.assign(runResult, { request: record.request });

  return runResult;
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw Error(`${label} must be an object`);

  return value;
}

export function parseJsonUnknown(text: string): CanonicalJsonValue {
  const value: unknown = JSON.parse(text);

  return structuredJsonValue(value);
}
