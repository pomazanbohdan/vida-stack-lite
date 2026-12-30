import { isRecord } from './run-request-fields.ts';
import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  inspectCliHostWorkspaceDatabase,
  openCliWorkspaceDatabase,
} from './workspace-database-cli.ts';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import {
  isBooleanValue,
  isNumberValue,
  isObjectValue,
  isStringValue,
  joinedKeysMatch,
} from '../src/contracts/predicate-primitives.ts';
import { hasUnhashedStateVersionFields } from '../src/contracts/check-primitives.ts';

const OPERATION = 'historical-terminal-synthesis-capture';

type WorkIdentity = import('../src/host-state.ts').WorkIdentity;

type HistoricalTerminalSynthesisProvenance = import('../src/host-state.ts').HistoricalTerminalSynthesisProvenance;

type HistoricalTerminalSynthesisCaptureResult = import('../src/host-state.ts').HistoricalTerminalSynthesisCaptureResult;

type StateVersion = import('../src/host-state.ts').StateVersion;

type MastraSessionLedgerSnapshot =
  import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerSnapshot;

type ConfiguredContext = import('../src/orchestration/configured-context.ts').ConfiguredContext;

type SafeRepositoryAccess = import('../src/config/safe-repository-access.ts').SafeRepositoryAccess;

type AgentRuntimeConfig = import('../src/config/runtime-config.ts').AgentRuntimeConfig;

type WorkState = import('../src/host-state.ts').WorkState;

type HistoricalTerminalSynthesisCliRequestBase = {
  schema: 'HistoricalTerminalSynthesisCaptureRequest/v1';
  identity: WorkIdentity;
  attempt: number;
  action_id: string;
  issue_id: string;
  body_ref: string;
  input_ref: string;
  report_ref: string;
  followup_ref: string;
  userRequestPointer: string;
  requestIntent: 'next_work' | 'linked_correction';
};

type HistoricalTerminalSynthesisInspection = {
  expectedWork: StateVersion;
  expectedLedger: StateVersion;
  expectedJournal: StateVersion;
  expectedMaintenanceGeneration: number;
  baseline_binding: string;
  receipt_binding: string;
  current_config_binding: string;
  engine_binding: string;
  request_binding: string;
  body_binding: string;
  provenance_binding: string;
  accepted_scope_binding: string;
  original_operation_reference: string;
  nativeSessionHandle: string;
};

type CliArguments = {
  mode: 'inspect' | 'apply' | 'resume';
  projectRoot: string;
  nativeSessionHandle: string;
  baselineConfig: string;
  request: string;
  contextHistory?: string;
};

type CliOption =
  | '--mode'
  | '--project-root'
  | '--native-session-handle'
  | '--baseline-config'
  | '--request'
  | '--context-history';

type HistoricalOriginalContext = {
  action_id: string;
  wave_index: number;
  stage_id: string;
  work_id: string;
  attempt: number;
  context: ConfiguredContext;
};

type HistoricalRunResultWithActions = Record<string, CanonicalJsonValue> & {
  next_actions: readonly CanonicalJsonValue[];
};

type SessionBridgeObservation = import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeObservation;

type AdmittedWorkItem = import('../src/orchestration/local-work-admission.ts').LocalWorkAdmissionInput['workItem'];

type HistoricalReport = Record<string, CanonicalJsonValue> & {
  exit_code: number;
  stderr: string;
  input_path: string;
  command: string[];
};

type HistoricalFollowup = Record<string, CanonicalJsonValue> & {
  status: string;
  agent_id: string;
  tool_call_ref: string;
};

type HistoricalReportBody = Record<string, CanonicalJsonValue> & { output_digest: string; summary: string };

type HistoricalTerminalEvidence = {
  body: SessionBridgeObservation;
  input: HistoricalFollowup;
  report: HistoricalReport;
  reportBody: HistoricalReportBody;
};

type HistoricalOwnerContext = {
  config: AgentRuntimeConfig;
  current: AgentRuntimeConfig;
  workspace: { ledger_version: StateVersion | null };
  owner: { version: StateVersion | null; state: WorkState };
  journal: { version: StateVersion; state: MastraSessionLedgerSnapshot['state'] };
  maintenanceGeneration: number;
  baseline_binding: string;
  receipt_binding: string;
  engine_binding: string;
};

function isString(value: unknown): value is string {
  return isStringValue(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function hasStringFields(value: Record<string, unknown>, keys: readonly string[]): boolean {
  return keys.every((key) => isString(value[key]));
}

function isCliOption(value: string | undefined): value is CliOption {
  return (
    value !== undefined &&
    [
      '--mode',
      '--project-root',
      '--native-session-handle',
      '--baseline-config',
      '--request',
      '--context-history',
    ].includes(value)
  );
}

function collectCliOptions(args: readonly string[]): Map<CliOption, string> {
  if (args.length !== 10 && args.length !== 12)
    fail('requires exact mode, root, owner, baseline, request and optional history');
  const values: Map<CliOption, string> = new Map();

  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];

    if (!isCliOption(key) || values.has(key) || !value) fail('arguments invalid');
    values.set(key, value);
  }

  return values;
}

function requiredCliOption(values: Map<CliOption, string>, key: CliOption): string {
  const value = values.get(key);

  if (value === undefined) fail('arguments invalid');

  return value;
}

function checkedCliMode(value: string): CliArguments['mode'] {
  if (value !== 'inspect' && value !== 'apply' && value !== 'resume') fail('mode invalid');

  return value;
}

function isNullableString(value: unknown): value is string | null {
  return value === null || isStringValue(value);
}

function isNullableSafeInteger(value: unknown): value is number | null {
  return value === null || (isNumberValue(value) && Number.isSafeInteger(value));
}

function isConfiguredContextKind(value: unknown): value is 'official' | 'local' | 'skill' {
  return value === 'official' || value === 'local' || value === 'skill';
}

function isConfiguredContextStatus(value: unknown): value is 'unfetched_reference' | 'local_excerpt' {
  return value === 'unfetched_reference' || value === 'local_excerpt';
}

function fail(message: string): never {
  throw new Error(`${OPERATION}: ${message}`);
}

function exactKeys(
  value: unknown,
  expected: readonly string[],
  label: string,
): asserts value is Record<string, unknown> {
  if (!value || Array.isArray(value) || !isObjectValue(value) || !joinedKeysMatch(value, expected, '|'))
    fail(`${label} shape invalid`);
}

function repositoryRelative<Value>(value: Value): value is Value & string {
  return (
    isStringValue(value) &&
    value.length > 0 &&
    value.length <= 2048 &&
    !value.includes('\\') &&
    !/^(?:\/|[A-Za-z]:)/.test(value) &&
    !/\p{Cc}/u.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

function isConfiguredContextEntry(
  entry: unknown,
): entry is import('../src/orchestration/configured-context.ts').ConfiguredContextEntry {
  if (!isRecord(entry) || Object.keys(entry).length !== 9) return false;

  return (
    ['id', 'location', 'title'].every((key) => isStringValue(entry[key])) &&
    isBooleanValue(entry.truncated) &&
    isConfiguredContextKind(entry.kind) &&
    isConfiguredContextStatus(entry.status) &&
    isNullableString(entry.sha256) &&
    isNullableSafeInteger(entry.bytes) &&
    isNullableString(entry.content)
  );
}

function isConfiguredContext(value: unknown): value is ConfiguredContext {
  if (
    !isRecord(value) ||
    Object.keys(value).sort().join('|') !== ['attempt', 'digest', 'entries', 'schema', 'work_id'].sort().join('|')
  )
    return false;

  return (
    value.schema === 'ConfiguredContext/v1' &&
    isStringValue(value.work_id) &&
    Number.isSafeInteger(value.attempt) &&
    isStringValue(value.digest) &&
    Array.isArray(value.entries) &&
    value.entries.every(isConfiguredContextEntry)
  );
}

function isRetainedConfiguredContext(context: unknown): context is ConfiguredContext {
  if (isRecord(context) && context.schema === 'ConfiguredContext/v1' && !isConfiguredContext(context))
    fail('historical context export contains a malformed configured context');

  return isConfiguredContext(context);
}

function isHistoricalRunResultWithActions(value: unknown): value is HistoricalRunResultWithActions {
  return isRecord(value) && value.schema === 'VidaAgentRunResult/v1' && Array.isArray(value.next_actions);
}

function configuredContextFromAction(action: unknown): ConfiguredContext | undefined {
  if (!isRecord(action)) return undefined;
  const context: unknown = action.configured_context;

  return isRetainedConfiguredContext(context) ? context : undefined;
}

function isAdmittedWorkItem(value: unknown): value is AdmittedWorkItem {
  return (
    isRecord(value) &&
    value.schema === 'WorkItem/v1' &&
    ['id', 'canonical_kind', 'intent', 'project_id', 'title', 'description', 'provider', 'provider_type'].every((key) =>
      isStringValue(value[key]),
    ) &&
    Array.isArray(value.risk_flags) &&
    value.risk_flags.every((flag) => isStringValue(flag)) &&
    Array.isArray(value.labels) &&
    value.labels.every((label) => isStringValue(label))
  );
}

function isHistoricalReport(value: unknown): value is HistoricalReport {
  return (
    isRecord(value) &&
    isNumberValue(value.exit_code) &&
    isStringValue(value.stderr) &&
    isStringValue(value.input_path) &&
    isStringArray(value.command)
  );
}

function isHistoricalFollowup(value: unknown): value is HistoricalFollowup {
  return isRecord(value) && hasStringFields(value, ['status', 'agent_id', 'tool_call_ref']);
}

function isHistoricalReportBody(value: unknown): value is HistoricalReportBody {
  return isRecord(value) && hasStringFields(value, ['output_digest', 'summary']);
}

function isTerminalObservation(value: unknown): value is SessionBridgeObservation {
  if (!isRecord(value)) return false;

  return (
    value.schema === 'VidaSessionObservation/v1' &&
    value.status === 'reported_complete' &&
    hasStringFields(value, ['action_id', 'issue_id', 'agent_id', 'tool_call_ref', 'summary', 'output_digest']) &&
    isStringArray(value.evidence_refs) &&
    (value.host_attempt_id === undefined || isString(value.host_attempt_id)) &&
    (value.changed_paths === undefined || isStringArray(value.changed_paths))
  );
}

function isBlockedSynthesisSummary(summary: string): boolean {
  const content = parseJson(Buffer.from(summary, 'utf8'), 'synthesis summary');

  if (!isRecord(content) || !isRecord(content.completeness)) return false;

  return (
    content.schema === 'VidaSynthesisObservationOutput/v1' &&
    content.readiness === 'blocked' &&
    content.completeness.status === 'blocked' &&
    (Array.isArray(content.material_gaps) || Array.isArray(content.completeness.material_gaps))
  );
}

function isHistoricalTerminalEvidence(value: Record<string, unknown>): value is HistoricalTerminalEvidence {
  return (
    isRecord(value) &&
    isTerminalObservation(value.body) &&
    isHistoricalFollowup(value.input) &&
    isHistoricalReport(value.report) &&
    isHistoricalReportBody(value.reportBody)
  );
}

function checkedCaptureOptions(args: readonly string[]) {
  const values = collectCliOptions(args);
  const keys = [...values.keys()].sort().join('|');
  const required = ['--baseline-config', '--mode', '--native-session-handle', '--project-root', '--request'];
  const requiredKeys = [...required].sort().join('|');
  const optionalKeys = [...required, '--context-history'].sort().join('|');

  if (keys !== requiredKeys && keys !== optionalKeys) fail('mode or argument set invalid');

  return values;
}

function parseArgs(args: readonly string[]): CliArguments {
  const values = checkedCaptureOptions(args);
  const projectRoot = requiredCliOption(values, '--project-root');
  const nativeSessionHandle = requiredCliOption(values, '--native-session-handle');
  const baselineConfig = requiredCliOption(values, '--baseline-config');
  const request = requiredCliOption(values, '--request');
  const contextHistory = values.get('--context-history');

  if (
    !path.isAbsolute(projectRoot) ||
    nativeSessionHandle.length > 256 ||
    /\p{Cc}/u.test(nativeSessionHandle) ||
    !repositoryRelative(baselineConfig) ||
    !repositoryRelative(request) ||
    (contextHistory !== undefined && !repositoryRelative(contextHistory))
  )
    fail('mode or argument set invalid');
  const mode = checkedCliMode(requiredCliOption(values, '--mode'));

  const cliArguments: CliArguments = {
    mode,
    projectRoot,
    nativeSessionHandle,
    baselineConfig,
    request,
  };

  if (contextHistory !== undefined) Object.assign(cliArguments, { contextHistory });

  return cliArguments;
}

function parseJson(bytes: Uint8Array, label: string): CanonicalJsonValue {
  let text: string;

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    fail(`${label} is not valid UTF-8`);
  }

  if (!Buffer.from(text, 'utf8').equals(bytes)) fail(`${label} UTF-8 bytes are not canonical`);

  try {
    const value: unknown = JSON.parse(text);

    return structuredJsonValue(value);
  } catch {
    fail(`${label} is not JSON`);
  }
}

function validateIdentity(identity: unknown): asserts identity is WorkIdentity {
  exactKeys(identity, ['repository_id', 'project_ids', 'integrations_digest', 'work_id'], 'identity');

  if (
    !isStringValue(identity.repository_id) ||
    !isStringArray(identity.project_ids) ||
    identity.project_ids.length !== 1 ||
    !isStringValue(identity.integrations_digest) ||
    !isStringValue(identity.work_id)
  )
    fail('identity invalid');
}

function isStateVersion(value: unknown): value is StateVersion {
  return (
    isRecord(value) && Object.keys(value).sort().join('|') === 'digest|revision' && hasUnhashedStateVersionFields(value)
  );
}

function isValidRequestReferences(value: Record<string, unknown>): boolean {
  return (
    repositoryRelative(value.body_ref) &&
    repositoryRelative(value.input_ref) &&
    repositoryRelative(value.report_ref) &&
    isStringValue(value.followup_ref) &&
    value.followup_ref.length > 0 &&
    value.followup_ref.length <= 2048
  );
}

function isValidRequestLabels(value: Record<string, unknown>): boolean {
  return (
    isStringValue(value.action_id) &&
    value.action_id.length <= 256 &&
    isStringValue(value.issue_id) &&
    value.issue_id.length <= 256 &&
    isStringValue(value.userRequestPointer) &&
    value.userRequestPointer.length > 0 &&
    value.userRequestPointer.length <= 2048 &&
    (value.requestIntent === 'next_work' || value.requestIntent === 'linked_correction')
  );
}

function validateRequestBase(value: unknown): asserts value is HistoricalTerminalSynthesisCliRequestBase {
  exactKeys(
    value,
    [
      'schema',
      'identity',
      'attempt',
      'action_id',
      'issue_id',
      'body_ref',
      'input_ref',
      'report_ref',
      'followup_ref',
      'userRequestPointer',
      'requestIntent',
    ],
    'request',
  );
  validateIdentity(value.identity);

  if (
    value.schema !== 'HistoricalTerminalSynthesisCaptureRequest/v1' ||
    !isNumberValue(value.attempt) ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt < 1 ||
    !isValidRequestReferences(value) ||
    !isValidRequestLabels(value)
  )
    fail('request schema, references or inspection invalid');
}

function validateInspection(value: unknown): asserts value is HistoricalTerminalSynthesisInspection {
  exactKeys(
    value,
    [
      'expectedWork',
      'expectedLedger',
      'expectedJournal',
      'expectedMaintenanceGeneration',
      'baseline_binding',
      'receipt_binding',
      'current_config_binding',
      'engine_binding',
      'request_binding',
      'body_binding',
      'provenance_binding',
      'accepted_scope_binding',
      'original_operation_reference',
      'nativeSessionHandle',
    ],
    'inspection',
  );

  if (
    !isStateVersion(value.expectedWork) ||
    !isStateVersion(value.expectedLedger) ||
    !isStateVersion(value.expectedJournal)
  )
    fail('inspection state version is invalid');

  if (
    !isNumberValue(value.expectedMaintenanceGeneration) ||
    !Number.isSafeInteger(value.expectedMaintenanceGeneration) ||
    !isStringValue(value.original_operation_reference) ||
    !isStringValue(value.nativeSessionHandle) ||
    ![
      'baseline_binding',
      'receipt_binding',
      'current_config_binding',
      'engine_binding',
      'request_binding',
      'body_binding',
      'provenance_binding',
      'accepted_scope_binding',
    ].every((key) => isStringValue(value[key]))
  )
    fail('inspection fields are invalid');
}

function receiptInspectionVersions(receipt: HistoricalTerminalSynthesisCaptureResult['receipt']) {
  const request = receipt.request;
  const expectedWork = request.expected_work;
  const expectedLedger = request.expected_ledger;
  const expectedJournal = request.expected_journal;
  const expectedMaintenanceGeneration = request.expected_maintenance_generation;

  if (
    !isStateVersion(expectedWork) ||
    !isStateVersion(expectedLedger) ||
    !isStateVersion(expectedJournal) ||
    !isNumberValue(expectedMaintenanceGeneration) ||
    !Number.isSafeInteger(expectedMaintenanceGeneration)
  )
    fail('historical terminal custody receipt inspection versions are invalid');

  return { expectedWork, expectedLedger, expectedJournal, expectedMaintenanceGeneration };
}

function buildOriginalContexts(
  historyRef: string | undefined,
  identity: WorkIdentity,
  attempt: number,
  access: SafeRepositoryAccess,
  databasePath: string,
  workspaceId: string,
  inspectHostWorkspaceDatabase: (
    file: string,
    workspaceId: string,
  ) => ReturnType<typeof inspectCliHostWorkspaceDatabase>,
): HistoricalOriginalContext[] | undefined {
  if (historyRef === undefined) return undefined;
  const historyBytes = access.readBytes(historyRef, 'original caller context export');

  if (historyBytes.length > 1024 * 1024) fail('historical context export exceeds bound');
  const body: unknown = parseJson(historyBytes, 'original caller context export');

  if (!isHistoricalRunResultWithActions(body)) fail('historical context export must be a retained run result');

  const host = inspectHostWorkspaceDatabase(databasePath, workspaceId),
    journals = host.journals.filter((entry) => entry.work_id === identity.work_id && entry.attempt === attempt);

  if (journals.length !== 1) fail('historical context Journal differs');
  const journal = journals[0];

  if (!journal) throw new Error('historical context Journal is unavailable');

  const state = journal.state,
    items = [...state.items, ...state.completed.flatMap((wave) => wave.items)],
    contexts = body.next_actions.map(configuredContextFromAction).filter(isRetainedConfiguredContext);

  if (!contexts.length || contexts.length > 256) fail('historical context export is missing or excessive');

  return contexts.map((context) => {
    const request = uniqueHistoricalContextRequest(items, context);

    return {
      action_id: request.action_id,
      wave_index: request.wave_index,
      stage_id: request.stage_id,
      work_id: state.work_id,
      attempt: state.attempt,
      context,
    };
  });
}

function uniqueHistoricalContextRequest(
  items: MastraSessionLedgerSnapshot['state']['items'],
  context: ConfiguredContext,
): MastraSessionLedgerSnapshot['state']['items'][number]['request'] {
  const matches = items.filter((item) => item.request.configured_context_digest === context.digest);

  if (matches.length !== 1) fail('historical context export action differs');
  const match = matches[0];

  if (!match) throw new Error('historical context export action is unavailable');

  return match.request;
}

function asAbsoluteInsideRoot(root: string, value: unknown, label: string): string {
  if (!isStringValue(value) || !path.isAbsolute(value)) fail(`${label} is not absolute`);
  const relative = path.relative(root, value);

  if (relative.startsWith('..') || path.isAbsolute(relative) || realpathSync(value) !== value)
    fail(`${label} escapes the repository`);

  return relative.split(path.sep).join('/');
}

function originalScopeOperationReference(scopeBytes: Buffer): string {
  const scope = parseJson(scopeBytes, 'accepted original scope');
  const attribution = isRecord(scope) ? scope.attribution : undefined;
  const reference = isRecord(attribution) ? attribution.pointer : undefined;

  if (!isStringValue(reference) || reference.length === 0 || reference.length > 2048 || /\p{Cc}/u.test(reference))
    fail('accepted original scope operation reference is invalid');

  return reference;
}

function validateTerminalBody<BodyValue>(
  bodyValue: BodyValue,
  inputValue: unknown,
  reportValue: unknown,
  base: HistoricalTerminalSynthesisCliRequestBase,
  followupRef: string,
  reportBodyValue: unknown,
  canonicalJsonDigest: (value: unknown) => string,
): asserts bodyValue is BodyValue & SessionBridgeObservation {
  const evidence = {
    body: bodyValue,
    input: inputValue,
    report: reportValue,
    reportBody: reportBodyValue,
  };

  if (!isHistoricalTerminalEvidence(evidence)) fail('retained synthesis evidence fields are invalid');
  const { body, input, reportBody } = evidence;

  if (
    canonicalJsonDigest(body) !== canonicalJsonDigest(reportBody) ||
    body.action_id !== base.action_id ||
    body.issue_id !== base.issue_id ||
    input.status !== body.status ||
    input.agent_id !== body.agent_id ||
    input.tool_call_ref !== body.tool_call_ref ||
    body.tool_call_ref !== followupRef
  )
    fail('retained synthesis body, follow-up or report body differs');

  if (!isBlockedSynthesisSummary(body.summary)) fail('retained synthesis is not a blocked unaccepted candidate');
}

function inspectionFor(
  original: HistoricalOwnerContext,
  base: HistoricalTerminalSynthesisCliRequestBase,
  expectedWork: StateVersion,
  expectedLedger: StateVersion,
  bodyBytes: Buffer,
  provenance: HistoricalTerminalSynthesisProvenance,
  scopeBytes: Buffer,
  nativeSessionHandle: string,
  canonicalJsonDigest: (value: unknown) => string,
  runtimeConfigDigest: (config: import('../src/config/runtime-config.ts').AgentRuntimeConfig) => string,
): HistoricalTerminalSynthesisInspection {
  const originalOperationReference = originalScopeOperationReference(scopeBytes);

  return {
    expectedWork,
    expectedLedger,
    expectedJournal: original.journal.version,
    expectedMaintenanceGeneration: original.maintenanceGeneration,
    baseline_binding: original.baseline_binding,
    receipt_binding: original.receipt_binding,
    current_config_binding: runtimeConfigDigest(original.current),
    engine_binding: original.engine_binding,
    request_binding: canonicalJsonDigest(base),
    body_binding: new Bun.CryptoHasher('sha256').update(bodyBytes).digest('hex'),
    provenance_binding: canonicalJsonDigest(provenance),
    accepted_scope_binding: new Bun.CryptoHasher('sha256').update(scopeBytes).digest('hex'),
    original_operation_reference: originalOperationReference,
    nativeSessionHandle,
  };
}

function existingReceiptResponse(
  mode: 'inspect' | 'apply' | 'resume',
  base: HistoricalTerminalSynthesisCliRequestBase,
  inspection: HistoricalTerminalSynthesisInspection,
  verified: HistoricalTerminalSynthesisCaptureResult,
) {
  if (mode === 'inspect')
    return {
      schema: 'HistoricalTerminalSynthesisCapture/v1',
      status: 'historical_terminal_synthesis_capture_inspected',
      request: { ...base, inspection },
      original_operation_reference: inspection.original_operation_reference,
      current_user_request_pointer: base.userRequestPointer,
      terminal_status: 'known_terminal_unaccepted',
      task_status: 'unfinished',
      custody_receipt_present: true,
      request_digest: verified.request_digest,
      work_version: verified.receipt.work_version,
      ledger_version: verified.receipt.ledger_version,
      journal_version: verified.receipt.journal_version,
      rights_granted: false,
      accepted_result: false,
      runtime_acceptance: false,
      caller_identity_authenticated: false,
      caller_authorization_required: true,
    };

  return {
    schema: 'HistoricalTerminalSynthesisCapture/v1',
    status: 'historical_terminal_synthesis_captured',
    original_operation_reference: inspection.original_operation_reference,
    current_user_request_pointer: base.userRequestPointer,
    request_digest: verified.request_digest,
    receipt: verified.receipt,
    work_version: verified.receipt.work_version,
    ledger_version: verified.receipt.ledger_version,
    journal_version: verified.receipt.journal_version,
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
    caller_identity_authenticated: false,
    caller_authorization_required: true,
  };
}

async function captureRuntime() {
  const { requireSafeRepositoryAccess } = await import('../src/config/safe-repository-access.ts');
  const { canonicalJsonDigest } = await import('../src/contracts/public-ingress.ts');
  const rebind = await import('./runtime-config-rebind.ts');

  const inspectHistoricalOwnerContext: (
    root: string,
    baselinePath: string,
    identity: WorkIdentity,
    attempt: number,
    originalContexts?: HistoricalOriginalContext[],
  ) => HistoricalOwnerContext = rebind.inspectHistoricalOwnerContext;

  const { loadRuntimeConfig, runtimeConfigDigest } = await import('../src/config/runtime-config.ts');
  const { deriveWorkspaceId } = await import('../src/workspace-identity.ts');
  const { sessionHandoffDatabasePath } = await import('../src/config/project-paths.ts');
  const { readAdmittedSessionIntake } = await import('../src/orchestration/admitted-session-execution.ts');

  const { admittedResearchResultsForSynthesis, buildObservedSynthesisResult } =
    await import('../src/orchestration/observed-synthesis-result.ts');

  const { captureHistoricalTerminalSynthesisOwnerWork, inspectHistoricalOwnerWork } =
    await import('../src/orchestration/suspend-local-work.ts');

  return {
    requireSafeRepositoryAccess,
    canonicalJsonDigest,
    inspectHistoricalOwnerContext,
    loadRuntimeConfig,
    runtimeConfigDigest,
    deriveWorkspaceId,
    sessionHandoffDatabasePath,
    readAdmittedSessionIntake,
    admittedResearchResultsForSynthesis,
    buildObservedSynthesisResult,
    captureHistoricalTerminalSynthesisOwnerWork,
    inspectHistoricalOwnerWork,
  };
}

type CaptureRuntime = Awaited<ReturnType<typeof captureRuntime>>;

function readCaptureRequest(values: CliArguments, access: SafeRepositoryAccess) {
  const { mode } = values;
  const requestBytes = access.readBytes(values.request, 'terminal synthesis capture request');

  if (requestBytes.length > 65536) fail('request exceeds bound');
  const requestValue: unknown = parseJson(requestBytes, 'terminal synthesis capture request');

  if (!isRecord(requestValue)) fail('terminal synthesis capture request must be an object');
  const { inspection: suppliedInspection, ...base } = requestValue;
  validateRequestBase(base);

  if (mode === 'inspect' ? suppliedInspection !== undefined : suppliedInspection === undefined)
    fail('request schema, references or inspection invalid');

  if (suppliedInspection !== undefined) validateInspection(suppliedInspection);

  return { requestBytes, base, suppliedInspection };
}

function reportDenial(report: HistoricalReport) {
  if (report.exit_code !== 1) fail('original report denial is missing');
  const denial = parseJson(Buffer.from(report.stderr, 'utf8'), 'original report denial');

  if (!isRecord(denial)) fail('original report denial must be an object');

  if (
    denial.schema !== 'VidaAgentRunResult/v1' ||
    denial.status !== 'blocked' ||
    denial.code !== 'GAP-VIDA-RUN-EXECUTION-001' ||
    denial.message !== 'The requested run was blocked by runtime validation.'
  )
    fail('original report denial differs from retained GAP');

  return { code: denial.code, message: denial.message };
}

function readReportedBody(
  root: string,
  access: SafeRepositoryAccess,
  base: HistoricalTerminalSynthesisCliRequestBase,
  report: HistoricalReport,
) {
  const reportInputPath = path.resolve(root, base.input_ref),
    reportIndex = report.command.indexOf('--report'),
    reportBodyAbsolute = reportIndex >= 0 ? report.command[reportIndex + 1] : null;

  if (reportIndex < 0 || reportIndex !== report.command.lastIndexOf('--report'))
    fail('original report requires exactly one --report');

  if (report.input_path !== reportInputPath || !isStringValue(reportBodyAbsolute))
    fail('original report output does not bind the retained input and body');

  const reportBodyRef = asAbsoluteInsideRoot(root, reportBodyAbsolute, 'original report body reference'),
    reportBodyBytes = access.readBytes(reportBodyRef, 'original report body');

  if (reportBodyBytes.length > 65536) fail('original report body exceeds bound');

  return { reportBodyBytes, reportBodyRef, reportBody: parseJson(reportBodyBytes, 'original report body') };
}

function readCaptureEvidence(
  root: string,
  access: SafeRepositoryAccess,
  base: HistoricalTerminalSynthesisCliRequestBase,
  runtime: CaptureRuntime,
) {
  const { canonicalJsonDigest } = runtime;

  const bodyBytes = access.readBytes(base.body_ref, 'exact terminal synthesis body'),
    inputBytes = access.readBytes(base.input_ref, 'original synthesis follow-up context'),
    reportBytes = access.readBytes(base.report_ref, 'original denied report output');

  if (bodyBytes.length > 65536 || inputBytes.length > 65536 || reportBytes.length > 262144)
    fail('retained body or provenance exceeds bound');

  const body = parseJson(bodyBytes, 'exact terminal synthesis body'),
    observedInput = parseJson(inputBytes, 'original synthesis follow-up context'),
    report: unknown = parseJson(reportBytes, 'original denied report output');

  if (!isHistoricalReport(report)) fail('original report output shape is invalid');
  const denial = reportDenial(report);
  const { reportBodyBytes, reportBodyRef, reportBody } = readReportedBody(root, access, base, report);
  validateTerminalBody(body, observedInput, report, base, base.followup_ref, reportBody, canonicalJsonDigest);

  return { body, bodyBytes, inputBytes, reportBytes, denial, reportBodyBytes, reportBodyRef };
}

type CaptureEvidence = ReturnType<typeof readCaptureEvidence>;

function captureContext(values: CliArguments, root: string, runtime: CaptureRuntime) {
  const { requireSafeRepositoryAccess, loadRuntimeConfig, deriveWorkspaceId, sessionHandoffDatabasePath } = runtime;
  const access = requireSafeRepositoryAccess(root);
  const request = readCaptureRequest(values, access);
  const evidence = readCaptureEvidence(root, access, request.base, runtime);

  const config = loadRuntimeConfig(root),
    workspaceId = deriveWorkspaceId(config.repository.repository_id, root),
    databasePath = sessionHandoffDatabasePath(root, config);

  return { root, values, mode: values.mode, access, runtime, evidence, ...request, workspaceId, databasePath };
}

type CaptureContext = ReturnType<typeof captureContext>;

type CaptureStore = ReturnType<typeof createCliHostStateStore>;

function originalAction(original: HistoricalOwnerContext, base: HistoricalTerminalSynthesisCliRequestBase) {
  const { state } = original.journal;

  const items = [
      ...state.items,
      ...state.completed.flatMap((wave: MastraSessionLedgerSnapshot['state']['completed'][number]) => wave.items),
    ],
    matches = items.filter((item) => item.request.action_id === base.action_id);

  if (matches.length !== 1) fail('original synthesis action is missing or ambiguous');
  const item = matches[0];

  if (!item) fail('original synthesis action is unavailable');

  if (item.issue_id !== base.issue_id || item.observation !== null)
    fail('original Journal action is not the exact unaccepted synthesis issue');

  if (
    item.request.stage_id !== 'synthesize_task' ||
    item.request.workflow_id !== original.owner.state.binding.workflow_id ||
    item.request.run_id !== state.run_id ||
    item.request.config_digest !== original.owner.state.binding.config_digest ||
    item.request.scope_digest !== state.source_scope?.digest
  )
    fail('original Journal action is not the exact unaccepted synthesis issue');

  return { ...item, issue_id: item.issue_id };
}

function captureOwner(context: CaptureContext, store: CaptureStore) {
  const {
    root,
    values,
    base,
    access,
    databasePath,
    workspaceId,
    runtime: { inspectHistoricalOwnerContext, readAdmittedSessionIntake, admittedResearchResultsForSynthesis },
  } = context;

  const originalContexts = buildOriginalContexts(
      values.contextHistory,
      base.identity,
      base.attempt,
      access,
      databasePath,
      workspaceId,
      (file, workspaceId) => inspectCliHostWorkspaceDatabase(root, file, workspaceId),
    ),
    original = inspectHistoricalOwnerContext(
      root,
      values.baselineConfig,
      base.identity,
      base.attempt,
      originalContexts,
    ),
    intake = readAdmittedSessionIntake(root, store, base.identity);

  if (intake.native_session_handle !== values.nativeSessionHandle) fail('original owner handle differs');
  const state = original.journal.state;

  const journal: MastraSessionLedgerSnapshot = {
    state,
    version: original.journal.version,
    resume_status: 'issued_outcome_uncertain',
  };

  const expectedWork = original.owner.version;
  const expectedLedger = original.workspace.ledger_version;

  if (!expectedWork || !expectedLedger) fail('original Host owner or Ledger version is unavailable');
  const item = originalAction(original, base);

  const predecessors = admittedResearchResultsForSynthesis({
    repositoryRoot: root,
    config: original.config,
    journal,
    work: original.owner.state,
    workflowId: item.request.workflow_id,
  });

  if (predecessors.length !== 2) fail('original synthesis does not have exactly two admitted predecessors');
  const activationUse = item.research_activation?.use;

  if (!activationUse) fail('original synthesis activation use is unavailable');

  if (!isAdmittedWorkItem(intake.work_item)) fail('admitted original work item is invalid');

  return {
    originalContexts,
    original,
    journal,
    expectedWork,
    expectedLedger,
    item,
    predecessors,
    activationUse,
    workItem: intake.work_item,
  };
}

type CaptureOwner = ReturnType<typeof captureOwner>;

function captureProvenance(
  base: HistoricalTerminalSynthesisCliRequestBase,
  evidence: CaptureEvidence,
  owner: CaptureOwner,
) {
  const { predecessors } = owner;
  const { body, denial, inputBytes, reportBytes } = evidence;

  const refs = predecessors
      .map((result) => ({ result_id: result.result_id, digest: result.digest }))
      .sort((left, right) => left.result_id.localeCompare(right.result_id)),
    provenance: HistoricalTerminalSynthesisProvenance = {
      schema: 'HistoricalTerminalSynthesisProvenance/v1',
      body_ref: base.body_ref,
      input_ref: base.input_ref,
      report_ref: base.report_ref,
      followup_ref: base.followup_ref,
      original_actor_id: body.agent_id,
      denial_status: 'blocked',
      denial_code: denial.code,
      denial_message: denial.message,
      denial_reason_gap: 'GAP-VIDA-RUN-EXECUTION-001',
      input_bytes_base64: inputBytes.toString('base64'),
      report_bytes_base64: reportBytes.toString('base64'),
      predecessor_refs: refs,
    };

  return provenance;
}

function capturePlan(context: CaptureContext, owner: CaptureOwner, store: CaptureStore) {
  const {
    base,
    values,
    access,
    root,
    evidence,
    runtime: { captureHistoricalTerminalSynthesisOwnerWork, canonicalJsonDigest, runtimeConfigDigest },
  } = context;

  const { body, bodyBytes } = evidence;
  const { item, original, journal, expectedWork, expectedLedger } = owner;
  const provenance = captureProvenance(base, evidence, owner);

  if (body.action_id !== item.request.action_id || body.issue_id !== item.issue_id)
    fail('native body action or issue does not match the original journal');

  const scopeBytes = access.readBytes(original.owner.state.contracts.scope.path, 'accepted original scope'),
    acceptanceBytes = access.readBytes(original.owner.state.contracts.acceptance.path, 'accepted original acceptance');

  if (new Bun.CryptoHasher('sha256').update(scopeBytes).digest('hex') !== original.owner.state.contracts.scope.sha256)
    fail('accepted original scope differs from its owner contract');
  const projectId = base.identity.project_ids[0];

  if (!projectId) fail('original project identity is unavailable');

  const capture = {
    actionId: item.request.action_id,
    issueId: item.issue_id,
    bodyBytes,
    provenance,
  };

  const predicate: Parameters<typeof captureHistoricalTerminalSynthesisOwnerWork>[0]['predicate'] =
    'terminal_synthesis_unaccepted';

  const suspension: Parameters<typeof captureHistoricalTerminalSynthesisOwnerWork>[0] = {
    store,
    identity: base.identity,
    journal,
    expectedWork,
    expectedLedger,
    expectedMaintenanceGeneration: original.maintenanceGeneration,
    nativeSessionHandle: values.nativeSessionHandle,
    userRequestPointer: base.userRequestPointer,
    requestIntent: base.requestIntent,
    config: original.config,
    predicate,
    capture,
    documentationContext: {
      repository_root: root,
      repository_id: base.identity.repository_id,
      project_id: projectId,
      work_id: base.identity.work_id,
    },
  };

  const inspection = inspectionFor(
    original,
    base,
    expectedWork,
    expectedLedger,
    bodyBytes,
    provenance,
    scopeBytes,
    values.nativeSessionHandle,
    canonicalJsonDigest,
    runtimeConfigDigest,
  );

  return { scopeBytes, acceptanceBytes, suspension, inspection, provenance };
}

type CapturePlan = ReturnType<typeof capturePlan>;

function replayCapture(context: CaptureContext, plan: CapturePlan, store: CaptureStore) {
  const {
    base,
    values,
    mode,
    suppliedInspection,
    evidence: { bodyBytes },
    runtime: { canonicalJsonDigest },
  } = context;

  const { inspection, provenance } = plan;
  const receiptBefore = store.readHistoricalTerminalSynthesisCapture(base.identity, base.attempt, base.action_id);

  if (!receiptBefore) return null;
  const savedInspection = suppliedInspection ?? receiptInspectionVersions(receiptBefore);

  if (
    suppliedInspection &&
    (suppliedInspection.original_operation_reference !== inspection.original_operation_reference ||
      suppliedInspection.accepted_scope_binding !== inspection.accepted_scope_binding)
  )
    fail('accepted original scope changed after terminal capture inspection');

  const verified = store.readHistoricalTerminalSynthesisCaptureForRequest({
    schema: 'HistoricalTerminalSynthesisCapture/v1',
    identity: base.identity,
    attempt: base.attempt,
    actionId: base.action_id,
    issueId: base.issue_id,
    nativeSessionHandle: values.nativeSessionHandle,
    userRequestPointer: base.userRequestPointer,
    requestIntent: base.requestIntent,
    expectedWork: savedInspection.expectedWork,
    expectedLedger: savedInspection.expectedLedger,
    expectedJournal: savedInspection.expectedJournal,
    expectedMaintenanceGeneration: savedInspection.expectedMaintenanceGeneration,
    bodyBytes,
    provenance,
  });

  if (!verified) throw new Error(`${OPERATION}: current Host state does not retain the exact terminal custody receipt`);

  if (canonicalJsonDigest(verified.receipt) !== canonicalJsonDigest(receiptBefore))
    fail('current Host state does not retain the exact terminal custody receipt');

  return existingReceiptResponse(
    mode,
    base,
    { ...inspection, ...receiptInspectionVersions(verified.receipt) },
    verified,
  );
}

function requireCurrentOwner(context: CaptureContext, owner: CaptureOwner, plan: CapturePlan, store: CaptureStore) {
  const {
    mode,
    suppliedInspection,
    base,
    runtime: { canonicalJsonDigest, inspectHistoricalOwnerWork },
  } = context;

  const { original } = owner;
  const { inspection, suspension } = plan;

  if (mode === 'resume') fail('no exact prior custody receipt exists to resume');

  if (mode === 'apply' && canonicalJsonDigest(suppliedInspection) !== canonicalJsonDigest(inspection))
    fail('frozen original owner, evidence or Work/Ledger/Journal/maintenance CAS changed');
  const dbSnapshot = store.readHostStateSnapshot(base.identity);

  if (
    !dbSnapshot.work ||
    !dbSnapshot.ledger ||
    canonicalJsonDigest(dbSnapshot.workVersion) !== canonicalJsonDigest(original.owner.version) ||
    canonicalJsonDigest(dbSnapshot.ledgerVersion) !== canonicalJsonDigest(original.workspace.ledger_version) ||
    dbSnapshot.maintenanceGeneration !== original.maintenanceGeneration
  )
    fail('current Host ownership or CAS differs from original inspection');
  inspectHistoricalOwnerWork(suspension);
}

function verifyCandidate(context: CaptureContext, owner: CaptureOwner, plan: CapturePlan) {
  const {
    runtime: { buildObservedSynthesisResult },
    evidence: { body },
  } = context;

  const { original, item, activationUse, workItem, predecessors } = owner;
  const { scopeBytes, acceptanceBytes } = plan;

  const synthesis = buildObservedSynthesisResult({
    config: original.config,
    request: item.request,
    issueId: item.issue_id,
    observation: body,
    activationUse,
    work: original.owner.state,
    workItem,
    scopeBytes,
    acceptanceBytes,
    researchResults: predecessors,
  });

  if (synthesis.schema !== 'ResearchSynthesis/v1') fail('native body does not reconstruct as a synthesis candidate');
}

function requireStableEvidence(context: CaptureContext, owner: CaptureOwner, plan: CapturePlan) {
  const {
    access,
    values,
    requestBytes,
    base,
    evidence: { bodyBytes, inputBytes, reportBytes, reportBodyRef, reportBodyBytes },
  } = context;

  const { original } = owner;
  const { scopeBytes, acceptanceBytes } = plan;

  if (
    !access.readBytes(values.request, 'terminal synthesis request stability').equals(requestBytes) ||
    !access.readBytes(base.body_ref, 'terminal synthesis body stability').equals(bodyBytes) ||
    !access.readBytes(base.input_ref, 'synthesis input stability').equals(inputBytes) ||
    !access.readBytes(base.report_ref, 'report denial stability').equals(reportBytes) ||
    !access.readBytes(reportBodyRef, 'original report body stability').equals(reportBodyBytes) ||
    !access
      .readBytes(original.owner.state.contracts.scope.path, 'accepted original scope stability')
      .equals(scopeBytes) ||
    !access
      .readBytes(original.owner.state.contracts.acceptance.path, 'accepted original acceptance stability')
      .equals(acceptanceBytes)
  )
    fail('request or retained terminal evidence changed before owner release');
}

function requireStableOwner(context: CaptureContext, owner: CaptureOwner) {
  const {
    root,
    values,
    base,
    runtime: { inspectHistoricalOwnerContext, canonicalJsonDigest },
  } = context;

  const { original, originalContexts } = owner;

  const latest = inspectHistoricalOwnerContext(
    root,
    values.baselineConfig,
    base.identity,
    base.attempt,
    originalContexts,
  );

  if (
    latest.baseline_binding !== original.baseline_binding ||
    latest.receipt_binding !== original.receipt_binding ||
    latest.engine_binding !== original.engine_binding ||
    latest.maintenanceGeneration !== original.maintenanceGeneration ||
    canonicalJsonDigest(latest.current) !== canonicalJsonDigest(original.current)
  )
    fail('original authority or suspended engine changed before owner release');
}

function completeCapture(context: CaptureContext, store: CaptureStore) {
  const {
    base,
    mode,
    runtime: { captureHistoricalTerminalSynthesisOwnerWork },
  } = context;

  const owner = captureOwner(context, store);
  const plan = capturePlan(context, owner, store);
  const { inspection, suspension } = plan;
  const replay = replayCapture(context, plan, store);

  if (replay) return replay;
  requireCurrentOwner(context, owner, plan, store);
  verifyCandidate(context, owner, plan);

  if (mode === 'inspect') {
    return {
      schema: 'HistoricalTerminalSynthesisCapture/v1',
      status: 'historical_terminal_synthesis_capture_inspected',
      request: { ...base, inspection },
      original_operation_reference: inspection.original_operation_reference,
      current_user_request_pointer: base.userRequestPointer,
      terminal_status: 'known_terminal_unaccepted',
      task_status: 'unfinished',
      rights_granted: false,
      accepted_result: false,
      runtime_acceptance: false,
      caller_identity_authenticated: false,
      caller_authorization_required: true,
    };
  }

  requireStableEvidence(context, owner, plan);
  requireStableOwner(context, owner);
  captureHistoricalTerminalSynthesisOwnerWork(suspension);
  const receipt = store.readHistoricalTerminalSynthesisCapture(base.identity, base.attempt, base.action_id);

  if (!receipt) fail('Host transaction returned without its custody receipt');

  return {
    schema: 'HistoricalTerminalSynthesisCapture/v1',
    status: 'historical_terminal_synthesis_captured',
    original_operation_reference: inspection.original_operation_reference,
    current_user_request_pointer: base.userRequestPointer,
    request_digest: receipt.request_digest,
    receipt,
    work_version: receipt.work_version,
    ledger_version: receipt.ledger_version,
    journal_version: receipt.journal_version,
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
    caller_identity_authenticated: false,
    caller_authorization_required: true,
  };
}

export async function captureHistoricalTerminalSynthesis(args: readonly string[]): Promise<Record<string, unknown>> {
  const values = parseArgs(args),
    mode = values.mode,
    root = realpathSync(values.projectRoot);

  const context = captureContext(values, root, await captureRuntime());
  const { workspaceId, databasePath } = context;
  const db = openCliWorkspaceDatabase(root, databasePath, workspaceId, mode !== 'apply');

  try {
    const store = createCliHostStateStore(db, workspaceId, undefined, undefined, undefined, undefined, root);

    return completeCapture(context, store);
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}
