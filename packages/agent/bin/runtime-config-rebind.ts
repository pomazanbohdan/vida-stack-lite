import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  inspectCliHostWorkspaceDatabase,
  openCliWorkspaceDatabase,
} from './workspace-database-cli.ts';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, fstatSync, readFileSync, readSync, lstatSync } from 'node:fs';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { openRootFileSync, sameFileIdentity } from '@openclaw/fs-safe/advanced';
import { canonicalJsonDigest, isPlainRecord, MAX_CANONICAL_BYTES } from '../src/contracts/public-ingress.ts';
import { coordinationResourceOverlap, validateCoordinationLedgerV1 } from '../src/contracts/envelopes.ts';
import {
  activeRuntimeConfigurationSource,
  capturedRuntimeConfigurationBinding,
  loadRuntimeConfig,
  parseRuntimeConfigYaml,
  runtimeConfigDigest,
  runtimeConfigYamlSourceDigest,
  runtimePackageAccess,
  readRuntimePackageResourceBytes,
  readRuntimePackageResourceText,
  validateRuntimeConfigRepairTargetBytes,
} from '../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import {
  hasExactKeys,
  isCanonicalHistoricalProvenanceReference,
  isHistoricalTerminalCaptureRequest,
  isStringArray,
  isUnknownArray,
  parseActiveRuntimeSelector,
  parseFrozenOperationBinding,
  parseHistoricalEngineSnapshot,
  parseIssuedNativeOutcomeSnapshot,
  parseNativePackageManifest,
  parseOriginalContextActionBinding,
  parseRebindSchemaPair,
  parseRetainedOriginalDeliveryOperation,
  parseRetainedSourceCustodyBeforeimage,
  parseRuntimeRebindReceipt,
  parseSourceCorrectionRepairJson,
  parseSourcePackageIdentity,
  parseStoredBase64,
  parseTerminalSynthesisBodyCustody,
  parseTerminalSynthesisDenial,
  parseTerminalSynthesisSummary,
  requireRebind,
  type RetainedSourceCustodyBeforeimageBinding,
  sha,
  validateOriginalConfiguredContext,
} from '../src/config/runtime-config-rebind-boundary.ts';
import { repositoryReadOnlyObservation, requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { HostStateStore } from '../src/host-state.ts';
import { queryWorkspaceRowUnknown, queryWorkspaceRowsUnknown } from '../src/config/workspace-database.ts';
import { finishWorkspaceDatabaseClose, type DatabaseWorkOutcome } from '../src/config/workspace-database-raw.ts';
import {
  sessionHandoffDatabasePath,
  sessionBridgeDatabasePath,
  runtimeConfigurationSourceFor,
  assertConsumerCleanInitializationInactive,
  RUNTIME_INITIALIZATION_PENDING_PATH,
  type RuntimeConfigurationSource,
} from '../src/config/project-paths.ts';
import { inspectHistoricalOwnerWork } from '../src/orchestration/suspend-local-work.ts';
import { readAdmittedSessionIntake } from '../src/orchestration/admitted-session-execution.ts';
import { canonicalRepositoryRoot, deriveWorkspaceId } from '../src/workspace-identity.ts';
import workSchema from '../schemas/work-state.v1.schema.json' with { type: 'json' };
import { runtimeExecutableInventory } from '../tooling/maintained-source-inventory.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import {
  parseSessionBridgeRequest,
  sessionBridgeRunId,
  parseSessionBridgeObservation,
  parseSessionBridgeRunState,
  buildSessionBridgeRequest,
} from '../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../src/orchestration/configured-context.ts';
import { sessionActionsForWave } from '../src/orchestration/session-handoff.ts';
import { admittedResearchResultsForSynthesis } from '../src/orchestration/observed-synthesis-result.ts';
import { fenceBinding } from '../src/orchestration/rebind-fence-binding.ts';
import { parseMastraSessionLedgerState } from '../src/orchestration/mastra-session-ledger-codec.js';
import { standaloneRuntime } from './bun.ts';
import { decodeWorkspaceSqlRow } from '../src/config/host-persisted-row.js';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import type { CanonicalJsonObject, CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import type { ObservedResearchBinding } from '../src/research-journal-contract.ts';
import { SHA256_HEX, stableVersionParts } from '../src/contracts/check-primitives.ts';
/** Closed set at the dynamic SQL identifier boundary. */

type RebindSqlTable = 'agent_host_state' | 'agent_host_mastra_session_ledger' | 'agent_host_governance';

type RebindWorkState = import('../src/host-state.ts').WorkState;

type RebindCoordinationLedger = import('../src/contracts/envelopes.ts').CoordinationLedger;

type RebindSafeRepositoryAccess = import('../src/config/safe-repository-access.ts').SafeRepositoryAccess;

type RebindAgentRuntimeConfig = import('../src/config/runtime-config.ts').AgentRuntimeConfig;

type RebindInitializationReceipt = import('../src/config/initialization-record.ts').RuntimeInitializationReceipt;

function configPrefix(value: string): string {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, '');

  return /^[A-Z]/.test(cleaned) ? cleaned : 'P' + cleaned;
}

type DeepMutable<T> = T extends readonly [unknown, ...unknown[]]
  ? { readonly [K in keyof T]: DeepMutable<T[K]> }
  : T extends readonly (infer U)[]
    ? readonly DeepMutable<U>[]
    : T extends object
      ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
      : T;

type RebindSessionBridgeRequest = import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeRequest;

type RebindSessionBridgeRunState = ReturnType<typeof parseSessionBridgeRunState>;

type RebindSessionBridgeAction = import('../src/orchestration/session-handoff.ts').SessionAgentAction;

type RebindSessionHandoffContext = import('../src/orchestration/session-handoff.ts').SessionHandoffContext;

type RebindDatabase = import('bun:sqlite').Database;

type RebindRecoveryReviewBinding = import('../src/host-state.ts').RecoveryReviewBinding;

type RebindRecoveryReviewInput = Pick<
  RebindRecoveryReviewBinding,
  'identity' | 'attempt' | 'callerSession' | 'controllerId' | 'userInstructionRef'
> & {
  readonly repositoryRoot: string;
  readonly baselinePath: string;
  readonly originalContexts?: unknown;
  readonly request?: RebindRecoveryReviewBinding;
  readonly mode?: 'prepare' | 'begin' | 'complete' | 'inspect' | 'reserve' | 'resume';
};

type RebindHostStateStore = InstanceType<typeof HostStateStore>;

type RebindInspectionReceipt =
  | {
      readonly fence?: import('../src/host-state.ts').MaintenanceFence | null;
      readonly unfenced?: boolean;
      readonly prior?: { readonly status?: 'held' | 'released' | null } | null;
    }
  | null
  | undefined;

type RebindWorkIdentity = import('../src/host-state.ts').WorkIdentity;

type RebindScopedSourceSnapshot = import('../src/orchestration/scoped-source-snapshot.ts').ScopedSourceSnapshot;

type RebindHistoricalTerminalCaptureRequest =
  import('../src/config/runtime-config-rebind-boundary.ts').RebindHistoricalTerminalCaptureRequest;

type RebindMastraSessionLedgerState =
  import('../src/orchestration/persistent-session-handoff.js').MastraSessionLedgerState;

type CheckedWorkStateRow = import('../src/config/host-persisted-row.js').WorkspaceStateSqlRow & {
  readonly kind: 'work';
  readonly value: RebindWorkState;
};

type CheckedCoordinationLedgerRow = import('../src/config/host-persisted-row.js').WorkspaceStateSqlRow & {
  readonly kind: 'ledger';
  readonly value: RebindCoordinationLedger;
};

type CheckedHostStateRow = CheckedWorkStateRow | CheckedCoordinationLedgerRow;

type CheckedMastraLedgerRow = import('../src/config/host-persisted-row.js').WorkspaceMastraSqlRow & {
  readonly value: RebindMastraSessionLedgerState;
};

type CheckedGovernanceRow = import('../src/config/host-persisted-row.js').WorkspaceGovernanceSqlRow & {
  readonly value: CanonicalJsonObject & { readonly status: string };
};

function isCheckedWorkState(value: unknown): value is RebindWorkState {
  return isPlainRecord(value) && validateReadonlyOwner(value);
}

function isCheckedCoordinationLedger(value: unknown): value is RebindCoordinationLedger {
  return validateCoordinationLedgerV1(value).ok;
}

function isCheckedGovernanceValue(value: unknown): value is CanonicalJsonObject & { readonly status: string } {
  return isPlainRecord(value) && isStringValue(value.status);
}

function isCheckedWorkRow(row: CheckedHostStateRow): row is CheckedWorkStateRow {
  return row.kind === 'work';
}

function isCheckedLedgerRow(row: CheckedHostStateRow): row is CheckedCoordinationLedgerRow {
  return row.kind === 'ledger';
}

function isSynthesisInputEvidence(
  value: unknown,
): value is CanonicalJsonObject & { status: string; agent_id: string; tool_call_ref: string } {
  return (
    isPlainRecord(value) &&
    isStringValue(value.status) &&
    isStringValue(value.agent_id) &&
    isStringValue(value.tool_call_ref)
  );
}

// KEEP (unknown parameter): predecessor_refs is a member of the hasExactKeys-narrowed
// Record<string, unknown> provenance record (boundary guard type, runtime-config-rebind-boundary.ts:1212),
// so the member stays unknown; the guard chain below validates each reference before use.
function synthesisPredecessorResultIds(value: unknown): string[] {
  requireRebind(isUnknownArray(value) && value.length === 2, 'synthesis predecessor reference count differs');
  /** @type {string[]} */
  const ids = [];

  for (const reference of value) {
    requireRebind(
      hasExactKeys(reference, ['result_id', 'digest']) &&
        isStringValue(reference.result_id) &&
        reference.result_id.length > 0 &&
        isStringValue(reference.digest) &&
        SHA256_HEX.test(reference.digest),
      'synthesis predecessor reference is malformed',
    );
    ids.push(reference.result_id);
  }

  return ids;
}

function isSynthesisReportEvidence(value: unknown): value is CanonicalJsonObject & {
  exit_code: number;
  input_path: string;
  command: readonly unknown[];
  stderr: string;
} {
  return (
    isPlainRecord(value) &&
    isNumberValue(value.exit_code) &&
    isStringValue(value.input_path) &&
    Array.isArray(value.command) &&
    isStringValue(value.stderr)
  );
}

function isSynthesisOutputSummary(value: unknown): value is CanonicalJsonObject & {
  schema: string;
  readiness: string;
  material_gaps?: readonly unknown[];
  completeness?: CanonicalJsonObject;
} {
  return (
    isPlainRecord(value) &&
    isStringValue(value.schema) &&
    isStringValue(value.readiness) &&
    (!Object.hasOwn(value, 'material_gaps') || Array.isArray(value.material_gaps)) &&
    (!Object.hasOwn(value, 'completeness') || isPlainRecord(value.completeness))
  );
}

type FrozenSourceBeforeimageBinding = {
  schema: string;
  path: string;
  bytes: number;
  sha256: string;
  snapshot_digest: string;
};

type FrozenPriorSystemUpdateBinding = {
  schema: string;
  path: string;
  bytes: number;
  sha256: string;
  status: string;
  operation_id: string;
  version: string;
  entry: string;
  run_id: string;
  artifact_id: string;
  installed_bytes: number;
  prior_bytes: number;
  delta_bytes: number;
  configuration_inspection: string;
  tests_invoked: false;
  reinstallation: false;
  runtime_accepted: false;
  developer_unblocked: false;
};

type SourceCorrectionOperationView = {
  schema: 'SourceDeliveryConfigRebindOperation/v1';
  revision: number;
  phase: 'planned' | 'fenced' | 'applied' | 'abandoned_no_effect';
  maintenance_released: boolean;
  plan_digest: string;
  plan: {
    operation_id: string;
    actor: string;
    instruction_ref: string;
    created_at: string;
    repository_id: string;
    project_ids: readonly string[];
    workspace_id: string;
    baseline_yaml: string;
    target_yaml: string;
    baseline_receipt: string;
    old_config_digest: string;
    target_config_digest: string;
    initialization_schema_digest: string;
    selector_digest: string;
    bundle_digest: string;
    state_digest: string;
    repository_root: string;
    token: string;
  };
};

type RebindOperationView = {
  schema: 'ConfigRebindOperation/v1' | 'SourceDeliveryConfigRebindOperation/v1';
  revision: number;
  phase: 'planned' | 'fenced' | 'applied' | 'abandoned_no_effect';
  maintenance_released: boolean;
  plan_digest: string;
  plan: SourceCorrectionOperationView['plan'] & {
    actor: string;
    instruction_ref: string;
    created_at: string;
    repository_root: string;
  };
};

type SourceCorrectionOriginalOperation = {
  readonly path: string;
  readonly sha256: string;
  readonly plan_digest: string;
  readonly revision: number;
  readonly phase: 'fenced';
  readonly maintenance_released: false;
};

type SourceCorrectionConfigView = {
  readonly schema: 'RuntimeConfigSourceCorrectionConfig/v1';
  readonly baseline_config_digest: string;
  readonly target_config_digest: string;
  readonly current_yaml_sha256: string;
  readonly yaml_state: 'baseline' | 'target';
  readonly receipt_sha256: string;
  readonly baseline_receipt_sha256: string;
  readonly initialization_schema_digest: string;
};

type SourceCorrectionCustodyView = {
  readonly schema: 'KnownTerminalCustodyBinding/v1';
  readonly work_id: string;
  readonly attempt: number;
  readonly action_id: string;
  readonly issue_id: string;
  readonly receipt_digest: string;
  readonly journal_revision: number;
  readonly journal_digest: string;
  readonly expected_maintenance_generation: number;
};

type SourceCorrectionFenceBindingView = {
  readonly schema: 'MaintenanceFenceBinding/v1';
  readonly project_ids: readonly string[];
  readonly operation_id: string;
  readonly manifest_digest: string;
  readonly request_digest: string;
  readonly bindings_digest: string;
  readonly closure_digest: string;
  readonly bundle_digest: string;
};

type SourceCorrectionFenceView = {
  readonly schema: 'MaintenanceFence/v1';
  readonly workspace_id: string;
  readonly revision: number;
  readonly generation: number;
  readonly status: 'held' | 'released';
  readonly binding: SourceCorrectionFenceBindingView;
  readonly token_digest: string;
};

type SourceCorrectionRequestView = {
  readonly schema: 'RuntimeConfigSourceCorrectionRequest/v1';
  readonly request_id: string;
  readonly operation_id: string;
  readonly publish_operation_id: string;
  readonly original_operation: SourceCorrectionOriginalOperation;
  readonly repository_root: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly source_project_ids: readonly string[];
  readonly workspace_id: string;
  readonly state_digest: string;
  readonly config: SourceCorrectionConfigView;
  readonly fence: SourceCorrectionFenceView;
  readonly custody: readonly SourceCorrectionCustodyView[];
  readonly old_source: RebindScopedSourceSnapshot;
  readonly source_beforeimages: FrozenSourceBeforeimageBinding;
  readonly prior_system_update: FrozenPriorSystemUpdateBinding;
  readonly new_source: RebindScopedSourceSnapshot;
  readonly new_source_manifest: {
    readonly schema: 'RuntimeConfigSourcePackageBinding/v1';
    readonly path: string;
    readonly bytes: number;
    readonly sha256: string;
    readonly package_name: string;
    readonly version: string;
  };
  readonly source_changes: readonly {
    readonly path: string;
    readonly kind: string;
    readonly before: unknown;
    readonly after: unknown;
  }[];
  readonly authorized_changed_paths: readonly string[];
};

type SourceCorrectionManifestInput = { readonly path: string; readonly bytes: number; readonly sha256: string };

type SourceCorrectionBuildManifest = {
  readonly version: string;
  readonly pin: string;
  readonly target: string;
  readonly payloadId: string;
  readonly asset: { readonly file: string; readonly bytes: number; readonly sha256: string };
  readonly inputs: readonly SourceCorrectionManifestInput[];
};

type SourceCorrectionCiResult = {
  readonly request_id: string;
  readonly operation_id: string;
  readonly source_binding: string;
  readonly run_id: string;
  readonly run_attempt: number;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly version: string;
  readonly target: string;
  readonly manifest_sha256: string;
  readonly payload_id: string;
  readonly asset: { readonly file: string; readonly bytes: number; readonly sha256: string };
  readonly checks: readonly unknown[];
};

type SourceCorrectionCiDelivery = {
  readonly profile: string;
  readonly conclusion: string;
  readonly operation_id: string;
  readonly checks: readonly unknown[];
  readonly request_id: string;
  readonly source_binding: string;
  readonly run_id: string;
  readonly run_attempt: number;
  readonly artifact_id: string;
  readonly result_sha256: string;
  readonly result: SourceCorrectionCiResult;
};

type SourceCorrectionInstallationReceipt = {
  readonly source_path: string;
  readonly source_sha256: string;
  readonly prior_bytes: number;
  readonly selected_bytes: number;
  readonly action: string;
  readonly exit_code: number;
  readonly signal: null;
  readonly tests_invoked: false;
  readonly reinstallation: false;
  readonly path: string;
  readonly sha256: string;
};

type SourceCorrectionEffectivePath = {
  readonly command_path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly package_name: string;
  readonly version: string;
  readonly target: string;
};

type SourceCorrectionReportView = {
  readonly request_id: string;
  readonly operation_id: string;
  readonly publish_operation_id: string;
  readonly original_operation_sha256: string;
  readonly original_plan_digest: string;
  readonly source_snapshot_digest: string;
  readonly build_manifest: SourceCorrectionBuildManifest;
  readonly build_manifest_sha256: string;
  readonly ci_delivery: SourceCorrectionCiDelivery;
  readonly installation_receipt: SourceCorrectionInstallationReceipt;
  readonly effective_path: SourceCorrectionEffectivePath;
  readonly native_self_attestation: unknown;
};

type SourceCorrectionExternalReportView = Omit<SourceCorrectionReportView, 'native_self_attestation'>;

type SourceCorrectionArtifactView = {
  readonly schema: 'RuntimeConfigSourceCorrectionRepair/v1';
  readonly status: 'requested' | 'applied';
  readonly revision: number;
  readonly operation_id: string;
  readonly request: SourceCorrectionRequestView;
  readonly report?: SourceCorrectionReportView;
  readonly completion?: unknown;
  readonly digest: string;
};

type RebindConfigBytesReader = Pick<RebindSafeRepositoryAccess, 'readBytes'>;

type ClosedSourceDeliveryInput = {
  readonly access: RebindSafeRepositoryAccess;
  readonly root: string;
  readonly operationPath: string;
  readonly operationBytes: Uint8Array;
  readonly operation: SourceCorrectionOperationView;
  readonly artifact: SourceCorrectionArtifactView;
  readonly store: RebindHostStateStore;
};

type ClosedSourceDeliveryTransition = { readonly completion: unknown; readonly baseline_config_digest: string };

type RebindRunOptions = { readonly onPhase?: ((phase: string) => void) | undefined };

export type ConfigureProfileRebindRequest = {
  readonly projectRoot: string;
  readonly operationId: string;
} & (
  | {
      readonly mode: 'plan';
      readonly targetPath: string;
      readonly baselinePath?: string;
      readonly actor: string;
      readonly instructionRef: string;
    }
  | { readonly mode: 'apply' | 'resume'; readonly approval: string }
);

function assertFencePresent(
  fence: import('../src/host-state.ts').MaintenanceFence | null,
): asserts fence is import('../src/host-state.ts').MaintenanceFence {
  requireRebind(fence !== null, 'maintenance fence is missing');
}

const MAX_ORIGINAL_CONTEXT_EXPORT_BYTES = 262144;
const MAX_NATIVE_ASSET_BYTES = 1024 * 1024 * 1024;

// KEEP (unknown parameter): generic serializer carrier — callers pass named artifact/operation
// literals and typed domain objects (this file :3085,3549,3562,3830,4022,4108,4194); narrowing to
// CanonicalJsonValue would break assignability of index-signature-less interfaces.

const json = (value: unknown): string => JSON.stringify(value, null, 2) + '\n';
const receiptPath = '.agent/runtime-initialization.v1.json';
const configPath = 'agent-runtime.config.v1.yaml';
const selectorPath = '.agent/active-runtime-selector.v1.json';
const operationName = 'runtime-config-rebind-operation.v1.json';
const deliveryOperationName = 'runtime-config-delivery-operation.v1.json';
const sourceCorrectionName = 'runtime-config-source-correction-repair.v1.json';
const sourceCustodyByteLimit = 96 * 1024 * 1024;
const identifier = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const profileOperationId = /^profile-config-[a-z0-9][a-z0-9._-]{0,64}$/;
const prewriterOperationId = /^prewriter-config-[a-z0-9][a-z0-9._-]{0,61}$/;
const profileYamlByteLimit = 1024 * 1024;
const ajv = new Ajv2020({ strict: true, allErrors: true });

const { operationSchema, sourceCorrectionSchema } = parseRebindSchemaPair();
const validateOperation = ajv.compile(/** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (operationSchema));

const deliveryOperationSchema = {
  ...operationSchema,
  $id: 'https://agent-runtime.invalid/schemas/config-delivery-operation.v1.schema.json',
};

const deliveryOperationProperties = {};

if (isPlainRecord(operationSchema.properties)) Object.assign(deliveryOperationProperties, operationSchema.properties);

Object.assign(deliveryOperationProperties, { schema: { const: 'SourceDeliveryConfigRebindOperation/v1' } });

const deliveryOperationSchemaWithProperties = Object.assign(deliveryOperationSchema, {
  properties: deliveryOperationProperties,
});

const validateDeliveryOperation = ajv.compile(
  /** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (deliveryOperationSchemaWithProperties),
);

const operationValidator = (delivery: boolean) => (delivery ? validateDeliveryOperation : validateOperation);

function isDeliveryRebindOperation(
  value: unknown,
): value is RebindOperationView & { readonly schema: 'SourceDeliveryConfigRebindOperation/v1' } {
  return (
    validateDeliveryOperation(value) === true &&
    isPlainRecord(value) &&
    value.schema === 'SourceDeliveryConfigRebindOperation/v1'
  );
}

function validateSourceCorrection<Value>(value: Value): value is Value & SourceCorrectionArtifactView {
  return (
    ajv.compile(/** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (sourceCorrectionSchema))(value) === true
  );
}

const sourceCorrectionDefinitions = sourceCorrectionSchema.$defs;

requireRebind(
  isPlainRecord(sourceCorrectionDefinitions) && isPlainRecord(sourceCorrectionDefinitions.report),
  'source correction report schema definition is missing',
);

const sourceCorrectionReportSchema = sourceCorrectionDefinitions.report;
const requiredReportFields = sourceCorrectionReportSchema.required;
const reportProperties = sourceCorrectionReportSchema.properties;

requireRebind(
  Array.isArray(requiredReportFields) &&
    requiredReportFields.every((field) => isStringValue(field)) &&
    isPlainRecord(reportProperties),
  'source correction report schema fields are malformed',
);
/** @type {string[]} */

const externalReportRequired = [];

for (const field of requiredReportFields) {
  if (isStringValue(field) && field !== 'native_self_attestation') externalReportRequired.push(field);
}

const externalSourceCorrectionReportSchemaBase = {
  ...sourceCorrectionReportSchema,
  required: externalReportRequired,
  properties: Object.fromEntries(
    Object.entries(reportProperties).filter(([name]) => name !== 'native_self_attestation'),
  ),
};

if (isStringValue(sourceCorrectionSchema.$schema))
  Object.assign(externalSourceCorrectionReportSchemaBase, { $schema: sourceCorrectionSchema.$schema });

const externalSourceCorrectionReportSchema = Object.assign(externalSourceCorrectionReportSchemaBase, {
  $defs: sourceCorrectionDefinitions,
});

function validateExternalSourceCorrectionReport(
  value: SourceCorrectionExternalReportView,
): value is SourceCorrectionExternalReportView {
  return (
    ajv.compile(/** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (externalSourceCorrectionReportSchema))(
      value,
    ) === true
  );
}

function assertExternalSourceCorrectionReport(
  value: SourceCorrectionExternalReportView,
): asserts value is SourceCorrectionExternalReportView {
  requireRebind(validateExternalSourceCorrectionReport(value), 'external source correction report schema invalid');
}

const operationDigest = (operation: { readonly schema: string; readonly plan: unknown }) =>
  canonicalJsonDigest(
    operation.schema === 'SourceDeliveryConfigRebindOperation/v1'
      ? { schema: operation.schema, plan: operation.plan }
      : operation.plan,
  );

const validateReadonlyOwner = ajv.compile(workSchema);

// KEEP (unknown parameter): both callers pass CoordinationLedger operations members typed
// unknown (src/contracts/envelopes.ts:270 operations: Readonly<Record<string, unknown>>[]);
// the isStringArray guard below validates before sorting.
function sortedTextValues(value: unknown): string[] {
  requireRebind(isStringArray(value), 'Host resource list is malformed');

  return [...value].sort((left, right) => left.localeCompare(right));
}

function hasNulOrLineBreak(value: string) {
  return value.includes('\0') || value.includes('\r') || value.includes('\n');
}

function hasControlCharacter(value: string) {
  for (const character of value) {
    if ((character.codePointAt(0) ?? 32) < 32) return true;
  }

  return false;
}

type RebindMastraRunSnapshot = {
  readonly runId: string;
  readonly status: string;
  readonly context: CanonicalJsonObject;
};

function isMastraRunSnapshot(value: unknown): value is RebindMastraRunSnapshot {
  return (
    isPlainRecord(value) && isStringValue(value.runId) && isStringValue(value.status) && isPlainRecord(value.context)
  );
}

type OriginalContextAction = import('../src/config/runtime-config-rebind-boundary.ts').OriginalContextActionBinding;

function isCurrentOrLaterStableVersion(candidate: string, baseline: string) {
  const left = stableVersionParts(candidate),
    right = stableVersionParts(baseline);

  if (!left || !right) return false;

  for (const index of [0, 1, 2] as const) if (left[index] !== right[index]) return left[index] > right[index];

  return true;
}

// KEEP (unknown parameter): the exported recovery-review entry below forwards caller-held
// originalContexts (bin/run.ts:5607-5666 keeps the in-memory carrier typed unknown, outside lane
// scope) to the boundary parser parseOriginalContextActionBinding; guards validate before use.
function validateOriginalContextCollection(value: unknown): Map<string, OriginalContextAction> {
  if (value === undefined) return new Map();
  requireRebind(isUnknownArray(value) && value.length > 0, 'original context collection must be a nonempty array');
  let serialized;

  try {
    serialized = JSON.stringify(value);
  } catch {
    requireRebind(false, 'original context collection is not JSON data');
  }

  requireRebind(
    Buffer.byteLength(serialized, 'utf8') <= MAX_ORIGINAL_CONTEXT_EXPORT_BYTES,
    'original context collection exceeds bound',
  );
  /** @type {Map<string, OriginalContextAction>} */
  const byAction = new Map<string, OriginalContextAction>();

  for (const entry of value) {
    const action = parseOriginalContextActionBinding(entry);
    requireRebind(!byAction.has(action.action_id), 'original context action is duplicated');
    byAction.set(action.action_id, action);
  }

  return byAction;
}

function historicalConfiguredContext(
  root: string,
  current: RebindAgentRuntimeConfig,
  original: RebindAgentRuntimeConfig,
  workflowId: string,
  state: RebindMastraSessionLedgerState,
  attempt: number,
  waveIndex: number,
  context: RebindSessionHandoffContext,
  action: RebindSessionBridgeAction,
  originalByAction: Map<string, OriginalContextAction>,
  usedOriginalContextActions: Set<string>,
) {
  const retained = originalByAction.get(action.action_id);

  if (!retained) return configuredContextForStage(root, current, workflowId, action.stage_id, context);
  requireRebind(
    retained.wave_index === waveIndex &&
      retained.stage_id === action.stage_id &&
      retained.work_id === state.work_id &&
      retained.attempt === attempt,
    'original configured context action slot differs',
  );
  usedOriginalContextActions.add(action.action_id);

  return validateOriginalConfiguredContext(
    retained.context,
    original,
    workflowId,
    action.stage_id,
    state.work_id,
    attempt,
  );
}

function assertRecoveryReviewVersions(inspected: ReturnType<typeof inspectHistoricalOwnerContext>) {
  requireRebind(
    inspected.owner.version && inspected.workspace.ledger_version && inspected.journal.version,
    'original recovery versions are unavailable',
  );

  return {
    work: inspected.owner.version,
    ledger: inspected.workspace.ledger_version,
    journal: inspected.journal.version,
  };
}

function isHistoricalFrontierSnapshot(value: CanonicalJsonValue): boolean {
  return isPlainRecord(value) && value.status === 'suspended';
}

function isHistoricalWaveAtIndex(
  entry: { readonly index: number; readonly value: unknown },
  index: number,
  frontier: { readonly index: number; readonly value: unknown } | undefined,
): boolean {
  return (
    entry.index === index && isPlainRecord(entry.value) && (entry.value.status === 'success' || entry === frontier)
  );
}

// KEEP (unknown parameter): engineSnapshot.snapshot arrives as boundary-owned unknown
// (parseHistoricalEngineSnapshot in runtime-config-rebind-boundary.ts: JSON.parse provenance but
// no owner schema at that site); the predicate chain below narrows before use.
function assertHistoricalRunInput(
  value: unknown,
  state: RebindMastraSessionLedgerState,
  attempt: number,
  work: RebindWorkState,
  // KEEP (unsafe dictionary): boundary-owned row record view — parseHistoricalEngineSnapshot returns
  // row: Record<string, unknown>; narrowing requires a boundary contract change (outside lane scope).
  engineRow: Record<string, unknown>,
  identity: RebindWorkIdentity,
) {
  requireRebind(isMastraRunSnapshot(value), 'historical original engine snapshot is malformed');
  const input = parseSessionBridgeRunState(value.context.input);
  assertHistoricalRunIdentity(input, value, state, attempt, work, engineRow);
  assertHistoricalInputBindings(input, work, identity);

  return { snapshot: value, input };
}

function assertHistoricalRunIdentity(
  input: RebindSessionBridgeRunState,
  snapshot: RebindMastraRunSnapshot,
  state: RebindMastraSessionLedgerState,
  attempt: number,
  work: RebindWorkState,
  // KEEP (unsafe dictionary): boundary-owned row record view (see assertHistoricalRunInput).
  engineRow: Record<string, unknown>,
) {
  requireRebind(
    canonicalJsonDigest(input) === canonicalJsonDigest(snapshot.context.input) &&
      snapshot.status === 'suspended' &&
      snapshot.runId === state.run_id &&
      input.work_id === state.work_id &&
      input.attempt === attempt &&
      input.workflow_id === work.binding.workflow_id &&
      engineRow.workflow_name === input.workflow_id,
    'historical original engine input differs',
  );
}

function assertHistoricalInputBindings(
  input: RebindSessionBridgeRunState,
  work: RebindWorkState,
  identity: RebindWorkIdentity,
) {
  requireRebind(
    input.config_digest === work.binding.config_digest &&
      input.scope_digest === work.binding.work_source_revision &&
      input.observations.length === 0 &&
      Array.isArray(input.selection?.risk_flags) &&
      input.selection.team === work.binding.team_id &&
      input.selection.project === identity.project_ids[0],
    'historical original engine input differs',
  );
}

function readReceipt(access: RebindSafeRepositoryAccess) {
  const bytes = access.readBytes(receiptPath, 'initialization receipt');

  return { bytes, ...parseRuntimeRebindReceipt(bytes.toString('utf8')) };
}

function sameIdentity(root: string, config: RebindAgentRuntimeConfig, receipt: RebindInitializationReceipt) {
  const projects = config.projects.map((item) => item.project_id).sort();
  requireRebind(
    receipt.repository_id === config.repository.repository_id &&
      canonicalJsonDigest(receipt.project_ids) === canonicalJsonDigest(projects) &&
      receipt.integrations_digest === canonicalJsonDigest(config.integrations) &&
      receipt.workspace_id === deriveWorkspaceId(config.repository.repository_id, root) &&
      receipt.bundle === config.runtime.bundle,
    'initialization project/integration/workspace identity differs',
  );

  return projects;
}

/** @type {readonly (readonly [string, string])[]} */
const prewriterWorkflows: readonly (readonly [string, string])[] = [
  ['implementation_new', 'develop_change'],
  ['implementation_change', 'develop_change'],
  ['bug_fix', 'develop_fix'],
  ['task_execution', 'develop_task'],
];
/** @type {readonly string[]} */

const prewriterRoles = ['source-planner', 'security-prewriter'];

// KEEP (unknown parameters x2): generic digest-comparison carrier over typed in-memory domain
// values (workflow templates, receipts, artifact contracts at :998-1018,1071,1082,1111,1135,1203); narrowing to
// CanonicalJsonValue would break assignability of typed interfaces.
function sameJson(left: unknown, right: unknown) {
  return canonicalJsonDigest(left) === canonicalJsonDigest(right);
}

function normalizedWorkflowEdges(edges: readonly (readonly [string, string])[]): [string, string][] {
  return [...edges]
    .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
    .map(([from, to]) => [from, to]);
}

function normalizePrewriterWorkflow(
  oldConfig: RebindAgentRuntimeConfig,
  normalized: DeepMutable<RebindAgentRuntimeConfig>,
  target: RebindAgentRuntimeConfig,
  maintainedTemplate: RebindAgentRuntimeConfig,
  workflowId: string,
  developerId: string,
): boolean {
  const original = oldConfig.workflows[workflowId],
    candidate = normalized.workflows[workflowId],
    beforeReview = target.workflows[workflowId];

  if (!original || !candidate || !beforeReview) return false;

  const originalDeveloper = original.stages.find((stage) => stage.id === developerId),
    developer = candidate.stages.find((stage) => stage.id === developerId),
    reviewStages = beforeReview.stages.filter((stage) => stage.id === 'review_source_prewrite'),
    review = reviewStages[0],
    expectedReview = maintainedTemplate.workflows[workflowId]?.stages.find(
      (stage) => stage.id === 'review_source_prewrite',
    ),
    stageIndex = beforeReview.stages.findIndex((stage) => stage.id === 'review_source_prewrite'),
    expectedStageIndex = maintainedTemplate.workflows[workflowId]?.stages.findIndex(
      (stage) => stage.id === 'review_source_prewrite',
    );

  if (
    !originalDeveloper ||
    !developer ||
    !review ||
    !expectedReview ||
    !prewriterStageBindingsMatch(
      original,
      originalDeveloper,
      developer,
      reviewStages,
      review,
      expectedReview,
      stageIndex,
      expectedStageIndex,
    )
  )
    return false;

  if (!prewriterWorkflowEdgesMatch(original, beforeReview, developerId)) return false;
  candidate.stages = candidate.stages.filter((stage) => stage.id !== 'review_source_prewrite');
  developer.required_after = ['synthesize_task'];
  candidate.edges = normalizedWorkflowEdges([
    ...candidate.edges.filter((edge) => !edge.includes('review_source_prewrite')),
    ['synthesize_task', developerId],
  ]);

  return true;
}

function prewriterStageBindingsMatch(
  original: RebindAgentRuntimeConfig['workflows'][string],
  originalDeveloper: RebindAgentRuntimeConfig['workflows'][string]['stages'][number],
  developer: RebindAgentRuntimeConfig['workflows'][string]['stages'][number],
  reviewStages: RebindAgentRuntimeConfig['workflows'][string]['stages'],
  review: RebindAgentRuntimeConfig['workflows'][string]['stages'][number],
  expectedReview: RebindAgentRuntimeConfig['workflows'][string]['stages'][number],
  stageIndex: number,
  expectedStageIndex: number | undefined,
) {
  return (
    reviewStages.length === 1 &&
    !original.stages.some((stage) => stage.id === 'review_source_prewrite') &&
    sameJson(originalDeveloper.required_after, ['synthesize_task']) &&
    sameJson(developer.required_after, ['review_source_prewrite']) &&
    sameJson(review, expectedReview) &&
    stageIndex === expectedStageIndex
  );
}

function prewriterWorkflowEdgesMatch(
  original: RebindAgentRuntimeConfig['workflows'][string],
  beforeReview: RebindAgentRuntimeConfig['workflows'][string],
  developerId: string,
): boolean {
  const synthesizedEdge = /** @type {[string, string]} */ (['synthesize_task', 'review_source_prewrite']),
    reviewEdge = /** @type {[string, string]} */ (['review_source_prewrite', developerId]),
    originalEdge = /** @type {[string, string]} */ (['synthesize_task', developerId]),
    reviewEdges = beforeReview.edges.filter((edge) => edge.includes('review_source_prewrite'));

  return (
    sameJson(reviewEdges, [synthesizedEdge, reviewEdge]) &&
    !beforeReview.edges.some((edge) => sameJson(edge, originalEdge)) &&
    original.edges.some((edge) => sameJson(edge, originalEdge))
  );
}

function prewriterBaseCompatible(oldConfig: RebindAgentRuntimeConfig, target: RebindAgentRuntimeConfig) {
  const oldExecutor = oldConfig.agents.profiles.executor,
    targetExecutor = target.agents.profiles.executor,
    oldDevelopmentTeam = oldConfig.teams['default-development'],
    targetDevelopmentTeam = target.teams['default-development'];

  if (
    oldConfig.runtime.bundle !== target.runtime.bundle ||
    !oldDevelopmentTeam ||
    !oldExecutor ||
    !targetExecutor ||
    targetExecutor.model !== oldExecutor.model ||
    targetExecutor.reasoning !== oldExecutor.reasoning ||
    !targetDevelopmentTeam
  )
    return false;

  return (
    !prewriterRoles.some(
      (role) =>
        Object.hasOwn(oldConfig.agents.role_instructions, role) || Object.hasOwn(oldDevelopmentTeam.roles, role),
    ) && !Object.hasOwn(oldConfig.artifact_contracts, 'LifecyclePreparationObservation/v1')
  );
}

function maintainedPrewriterTemplate(oldConfig: RebindAgentRuntimeConfig) {
  try {
    const project = oldConfig.projects[0];

    if (!project) return null;

    const projectId = project.project_id,
      templateYaml = readRuntimePackageResourceText(
        runtimePackageAccess(),
        'templates/agent-runtime.config.template.v1.yaml',
        'maintained prewriter workflow template',
      )
        .replaceAll('{{REPOSITORY}}', oldConfig.repository.repository_id)
        .replaceAll('{{REPOSITORY_PREFIX}}', configPrefix(oldConfig.repository.repository_id))
        .replaceAll('{{PROJECT}}', projectId)
        .replaceAll('{{PRODUCT_PREFIX}}', configPrefix(projectId))
        .replaceAll('{{BUNDLE}}', oldConfig.runtime.bundle);

    return parseRuntimeConfigYaml(templateYaml);
  } catch {
    return null;
  }
}

function matchesPrewriterRoles(target: RebindAgentRuntimeConfig, maintainedTemplate: RebindAgentRuntimeConfig) {
  const targetDevelopmentTeam = target.teams['default-development'];

  if (!targetDevelopmentTeam) return false;

  for (const role of prewriterRoles) {
    const expectedRole = maintainedTemplate.agents.role_instructions[role],
      expectedDevelopmentTeam = maintainedTemplate.teams['default-development'],
      expectedMapping = expectedDevelopmentTeam?.roles[role];

    if (
      !expectedRole ||
      !expectedMapping ||
      !sameJson(target.agents.role_instructions[role], expectedRole) ||
      targetDevelopmentTeam.roles[role] !== expectedMapping
    )
      return false;
  }

  return true;
}

function exactPrewriterTemplateDelta(oldConfig: RebindAgentRuntimeConfig, target: RebindAgentRuntimeConfig) {
  if (!prewriterBaseCompatible(oldConfig, target)) return false;
  const maintainedTemplate = maintainedPrewriterTemplate(oldConfig);

  if (!maintainedTemplate) return false;
  const expectedArtifact = maintainedTemplate.artifact_contracts['LifecyclePreparationObservation/v1'];

  if (!expectedArtifact || !sameJson(target.artifact_contracts['LifecyclePreparationObservation/v1'], expectedArtifact))
    return false;

  if (!matchesPrewriterRoles(target, maintainedTemplate)) return false;
  const normalized = structuredClone<DeepMutable<RebindAgentRuntimeConfig>>(target);
  const normalizedDevelopmentTeam = normalized.teams['default-development'];
  requireRebind(normalizedDevelopmentTeam, 'default development team is missing');

  for (const role of prewriterRoles) {
    delete normalized.agents.role_instructions[role];
    delete normalizedDevelopmentTeam.roles[role];
  }

  delete normalized.artifact_contracts['LifecyclePreparationObservation/v1'];

  for (const [workflowId, developerId] of prewriterWorkflows)
    if (!normalizePrewriterWorkflow(oldConfig, normalized, target, maintainedTemplate, workflowId, developerId))
      return false;

  const baseline = structuredClone<DeepMutable<RebindAgentRuntimeConfig>>(oldConfig);

  for (const [workflowId] of prewriterWorkflows) {
    const workflow = baseline.workflows[workflowId];
    requireRebind(workflow, 'prewriter workflow is missing from baseline');
    workflow.edges = normalizedWorkflowEdges(workflow.edges);
  }

  return sameJson(normalized, baseline);
}

export function isExactProfileRebindDelta(
  oldConfig: RebindAgentRuntimeConfig,
  target: RebindAgentRuntimeConfig,
): boolean {
  if (oldConfig.schema !== 'AgentRuntimeConfig/v1' || target.schema !== 'AgentRuntimeConfig/v1') return false;
  const normalized = structuredClone<DeepMutable<RebindAgentRuntimeConfig>>(target);

  for (const id of ['executor', 'reviewer-correctness', 'reviewer-requirements']) {
    const before = oldConfig.agents.profiles[id],
      after = normalized.agents.profiles[id];

    if (!before || !after) return false;
    after.model = before.model;
    after.reasoning = before.reasoning;
  }

  const beforeArchitect = oldConfig.agents.profiles.architect,
    afterArchitect = normalized.agents.profiles.architect;

  if (beforeArchitect && afterArchitect) afterArchitect.reasoning = beforeArchitect.reasoning;

  return sameJson(normalized, oldConfig) && runtimeConfigDigest(target) !== runtimeConfigDigest(oldConfig);
}

function boundedProfileYaml(access: RebindSafeRepositoryAccess, activeSourceDigest: string): RebindConfigBytesReader {
  return {
    readBytes(name, label) {
      const bytes = access.readCapturedBytes(name, label, profileYamlByteLimit);

      if (name === configPath)
        requireRebind(
          runtimeConfigYamlSourceDigest(bytes) === activeSourceDigest,
          'active profile YAML changed during planning',
        );

      return bytes;
    },
  };
}

function assertProfileConfigurationAvailable(access: RebindSafeRepositoryAccess, source: RuntimeConfigurationSource) {
  requireRebind(source === configPath, 'profile rebind requires the active unified v1 configuration');
  const view = repositoryReadOnlyObservation(access);
  assertConsumerCleanInitializationInactive(view);
  requireRebind(
    !view.fileExists(RUNTIME_INITIALIZATION_PENDING_PATH, 'initialization intent'),
    'initialization or configuration is pending',
  );
}

function targetConfig(
  access: RebindConfigBytesReader,
  root: string,
  oldConfig: RebindAgentRuntimeConfig,
  targetPath: string,
  change: 'normal' | 'profile' | 'prewriter' = 'normal',
) {
  const bytes = access.readBytes(targetPath, 'authored target YAML');
  const target = validateRuntimeConfigRepairTargetBytes(bytes, root, runtimeConfigurationSourceFor(oldConfig));

  if (change === 'prewriter') {
    requireRebind(
      exactPrewriterTemplateDelta(oldConfig, target),
      'only the exact maintained prewriter addition is permitted',
    );

    return { bytes, config: target };
  }

  if (change === 'profile') {
    requireRebind(
      isExactProfileRebindDelta(oldConfig, target),
      'only executor and reviewer model and reasoning, and architect reasoning, may change',
    );

    return { bytes, config: target };
  }

  const unchanged = structuredClone<DeepMutable<RebindAgentRuntimeConfig>>(target),
    unchangedExecutor = unchanged.agents.profiles.executor,
    oldExecutor = oldConfig.agents.profiles.executor;

  applyTargetExecutorBaseline(unchangedExecutor, oldExecutor, unchanged, target, oldConfig);

  return { bytes, config: target };
}

function applyTargetExecutorBaseline(
  unchangedExecutor: DeepMutable<RebindAgentRuntimeConfig>['agents']['profiles']['executor'] | undefined,
  oldExecutor: RebindAgentRuntimeConfig['agents']['profiles']['executor'] | undefined,
  unchanged: DeepMutable<RebindAgentRuntimeConfig>,
  target: RebindAgentRuntimeConfig,
  oldConfig: RebindAgentRuntimeConfig,
) {
  requireRebind(unchangedExecutor && oldExecutor, 'executor profile is missing');
  unchangedExecutor.model = oldExecutor.model;
  unchangedExecutor.reasoning = oldExecutor.reasoning;
  requireRebind(
    (sameJson(unchanged, oldConfig) && runtimeConfigDigest(target) !== runtimeConfigDigest(oldConfig)) ||
      (oldConfig.runtime.bundle === 'packages/agent' && exactPrewriterTemplateDelta(oldConfig, target)),
    'only requested executor model/reasoning or the approved prewriter workflow template delta may change',
  );
}

/** Recovery reads historical authority without passing the ordinary current-execution gate. No initializer or engine producer runs here. */
function historicalOwnerBaseline(root: string, baselinePath: string, identity: RebindWorkIdentity, attempt: number) {
  const access = requireSafeRepositoryAccess(root),
    current = loadRuntimeConfig(root);

  requireRebind(isStringValue(baselinePath) && baselinePath.length <= 2048, 'historical baseline reference invalid');
  const baselineBytes = access.readBytes(baselinePath, 'original configuration');
  requireRebind(baselineBytes.length <= 1024 * 1024, 'historical baseline exceeds bound');

  const config = validateRuntimeConfigRepairTargetBytes(baselineBytes, root),
    receipt = readReceipt(access);

  sameIdentity(root, config, receipt.value);
  sameIdentity(root, current, receipt.value);
  requireRebind(
    config.runtime.bundle === 'packages/agent' && receipt.value.config_digest === runtimeConfigDigest(config),
    'historical baseline is not the local accepted Source configuration',
  );
  const runtime = runtimeBinding(access, config);
  requireRebind(
    receipt.value.schema_sha256 ===
      sha(
        readRuntimePackageResourceBytes(
          runtimePackageAccess(),
          'schemas/runtime-initialization.v1.schema.json',
          'initialization schema',
        ),
      ),
    'historical initialization schema differs',
  );

  if (runtimeConfigDigest(current) !== runtimeConfigDigest(config)) targetConfig(access, root, config, configPath);
  const project = loadProjectSetContext(root, current, config.repository.repository_id, identity.project_ids);
  requireRebind(
    identity.repository_id === project.repository_id &&
      canonicalJsonDigest(identity.project_ids) === canonicalJsonDigest(project.project_ids) &&
      identity.integrations_digest === project.integrations_digest &&
      identity.project_ids.length === 1 &&
      Number.isSafeInteger(attempt) &&
      attempt > 0,
    'historical project or attempt differs',
  );

  return { current, config, receipt, runtime, baselineBytes };
}

function historicalOwnerRows(
  root: string,
  identity: RebindWorkIdentity,
  attempt: number,
  baseline: ReturnType<typeof historicalOwnerBaseline>,
) {
  const { current, receipt } = baseline;

  const workspace = inspectCliHostWorkspaceDatabase(
    root,
    sessionHandoffDatabasePath(root, current),
    receipt.value.workspace_id,
  );

  const expectedIdentity = canonicalJsonDigest(identity);
  const owners = workspace.work.filter((row) => canonicalJsonDigest(row.identity) === expectedIdentity);
  const journals = workspace.journals.filter((row) => row.work_id === identity.work_id && row.attempt === attempt);
  requireRebind(
    owners.length === 1 && journals.length === 1,
    'historical work/journal missing or ambiguous; inert release is unsupported',
  );

  const owner = owners[0],
    journal = journals[0];

  requireRebind(owner !== undefined && journal !== undefined, 'historical work/journal row is missing');

  const work = owner.state,
    state = parseMastraSessionLedgerState(journal.state);

  const hostDatabase = database(root, current, true);
  let maintenanceGeneration;

  try {
    maintenanceGeneration = createCliHostStateStore(hostDatabase, state.workspace_id).readHostStateSnapshot(
      identity,
    ).maintenanceGeneration;
  } finally {
    closeWorkspaceDatabaseWithAdmission(hostDatabase);
  }

  return { workspace, owner, journal, work, state, maintenanceGeneration };
}

type HistoricalItems = RebindMastraSessionLedgerState['items'];

function assertHistoricalRequests(requests: readonly RebindSessionBridgeRequest[], items: HistoricalItems) {
  const message = 'historical original configured requests differ';
  requireRebind(requests.length > 0 && items.length === requests.length, message);
  const expected = new Set(requests.map((request) => canonicalJsonDigest(request)));
  requireRebind(expected.size === requests.length, message);

  for (const item of items) {
    const parsed = canonicalJsonDigest(parseSessionBridgeRequest(item.request));
    requireRebind(parsed === canonicalJsonDigest(item.request) && expected.delete(parsed), message);
  }
}

function historicalObservations(
  items: HistoricalItems,
  observations: ReturnType<typeof parseSessionBridgeObservation>[],
) {
  if (observations.length !== items.length) return false;
  const pending = new Map(items.map((item) => [item.issue_id, item.observation]));

  if (pending.size !== items.length) return false;

  return observations.every((observation) => {
    const issue = observation.issue_id;

    if (!pending.has(issue)) return false;
    const retained = pending.get(issue);
    pending.delete(issue);

    return canonicalJsonDigest(retained) === canonicalJsonDigest(observation);
  });
}

function assertTerminalObservations(allItems: HistoricalItems) {
  for (const item of allItems) {
    if (item.observation) {
      const observation = parseSessionBridgeObservation(item.observation);
      requireRebind(
        canonicalJsonDigest(observation) === canonicalJsonDigest(item.observation) &&
          observation.action_id === item.request.action_id &&
          observation.issue_id === item.issue_id &&
          observation.output_digest === canonicalJsonDigest(observation.summary),
        'historical terminal observation differs',
      );
    }
  }
}

export function inspectHistoricalOwnerContext(
  root: string,
  baselinePath: string,
  identity: import('../src/host-state.ts').WorkIdentity,
  attempt: number,
  // KEEP (unknown parameter): exported recovery-review boundary; callers hold the in-memory
  // originalContexts carrier typed unknown (bin/run.ts:5607-5666), outside lane scope.
  originalContexts?: unknown,
) {
  const originalContextByAction = validateOriginalContextCollection(originalContexts),
    /** @type {Set<string>} */
    usedOriginalContextActions = new Set<string>();

  const baseline = historicalOwnerBaseline(root, baselinePath, identity, attempt);
  const { config, current, receipt, runtime, baselineBytes } = baseline;

  const { workspace, owner, journal, work, state, maintenanceGeneration } = historicalOwnerRows(
    root,
    identity,
    attempt,
    baseline,
  );

  requireRebind(
    work.binding.config_digest === runtimeConfigDigest(config) &&
      state.workspace_id === receipt.value.workspace_id &&
      state.attempt === attempt &&
      state.run_id === work.execution.run_id &&
      !state.corrective_execution,
    'historical work configuration or base run differs',
  );
  const file = sessionBridgeDatabasePath(root, config);
  const engine = openCliWorkspaceDatabase(root, file, state.workspace_id, true);

  const validateHistoricalWaves = (historicalInput: ReturnType<typeof assertHistoricalRunInput>) => {
    const { input, snapshot } = historicalInput;
    const context = { work_id: state.work_id, attempt, scope_digest: input.scope_digest };
    requireRebind(
      sessionBridgeRunId(state.workspace_id, context, input.workflow_id) === state.run_id,
      'historical original run identity differs',
    );

    const waves = Object.entries(snapshot.context)
      .filter(([key]) => /^wave-\d+$/.test(key))
      .map(([key, value]) => ({ index: Number(key.slice(5)), value }))
      .sort((a, b) => a.index - b.index);

    const frontiers = waves.filter((entry) => isHistoricalFrontierSnapshot(entry.value));
    requireRebind(
      frontiers.length === 1 &&
        waves.every((entry, index) => isHistoricalWaveAtIndex(entry, index, frontiers[0])) &&
        frontiers[0] === waves.at(-1),
      'historical engine frontier differs',
    );
    const allItems = [...state.completed.flatMap((wave) => wave.items), ...state.items];
    const prior = { ...input, observations: [...input.observations] };
    let matched = 0;

    const verifyWave = ({ index, value: wave }: (typeof waves)[number]) => {
      requireRebind(isPlainRecord(wave) && isPlainRecord(wave.payload), 'historical engine wave shape differs');
      requireRebind(
        canonicalJsonDigest(wave.payload) === canonicalJsonDigest(prior),
        'historical engine wave input differs',
      );
      // Current loader brands topology only after the executor-only delta was proved.
      // Historical requests and rights retain the original configuration binding.
      const actions = sessionActionsForWave(current, input.selection, context, input.workflow_id, index, []);

      const requests = actions.map((action) => {
        const configuredContext = historicalConfiguredContext(
          root,
          current,
          config,
          input.workflow_id,
          state,
          attempt,
          index,
          context,
          action,
          originalContextByAction,
          usedOriginalContextActions,
        );

        return buildSessionBridgeRequest({
          runId: state.run_id,
          workflowId: input.workflow_id,
          configDigest: input.config_digest,
          context,
          waveIndex: index,
          action,
          configuredContext,
          priorResults: prior.observations,
        });
      });

      const items = allItems.filter((item) => item.request.wave_index === index);
      assertHistoricalRequests(requests, items);
      matched += items.length;

      if (wave.status === 'success') {
        const resumePayload = wave.resumePayload;
        requireRebind(
          isPlainRecord(resumePayload) && Array.isArray(resumePayload.observations),
          'historical engine resume payload differs',
        );
        const observations = resumePayload.observations.map(parseSessionBridgeObservation);
        requireRebind(
          historicalObservations(items, observations) && !Object.hasOwn(wave, 'suspendPayload'),
          'historical engine accepted observations differ',
        );

        for (const observation of observations) prior.observations.push(observation);
        requireRebind(
          canonicalJsonDigest(wave.output) === canonicalJsonDigest(prior),
          'historical engine output differs',
        );
      } else
        requireRebind(
          isPlainRecord(wave.suspendPayload) &&
            canonicalJsonDigest(wave.suspendPayload.requests) === canonicalJsonDigest(requests) &&
            canonicalJsonDigest(state.items.map((item) => item.request)) === canonicalJsonDigest(requests),
          'historical engine suspended requests differ',
        );
    };

    for (const wave of waves) verifyWave(wave);
    requireRebind(
      usedOriginalContextActions.size === originalContextByAction.size,
      'original configured context collection contains an extra or foreign action',
    );
    requireRebind(matched === allItems.length, 'historical journal has extra engine actions');
    assertTerminalObservations(allItems);
  };

  try {
    const rows = queryWorkspaceRowsUnknown(
      engine,
      'SELECT workflow_name,json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?',
      [state.run_id],
    );

    const engineSnapshot = parseHistoricalEngineSnapshot(rows),
      historicalInput = assertHistoricalRunInput(
        engineSnapshot.snapshot,
        state,
        attempt,
        work,
        engineSnapshot.row,
        identity,
      );

    validateHistoricalWaves(historicalInput);
    const snapshot = historicalInput.snapshot;

    return {
      config,
      current,
      workspace,
      owner,
      journal,
      ledgerState: state,
      maintenanceGeneration,
      engine_binding: canonicalJsonDigest(snapshot),
      baseline_binding: canonicalJsonDigest(baselineBytes.toString('utf8')),
      receipt_binding: canonicalJsonDigest(receipt.value),
      runtime_binding: runtime,
    };
  } finally {
    closeWorkspaceDatabaseWithAdmission(engine);
  }
}

/** Narrow trusted-isolated-caller API. Native tools and durable body custody belong to that caller. */

export function openInternalRecoveryReview(input: RebindRecoveryReviewInput) {
  const root = input.repositoryRoot;
  requireRebind(path.isAbsolute(root) && path.resolve(root) === root, 'recovery root invalid');
  const originalContexts = input.originalContexts === undefined ? undefined : structuredClone(input.originalContexts);

  const historical = () =>
    inspectHistoricalOwnerContext(root, input.baselinePath, input.identity, input.attempt, originalContexts);

  const contextBinding = (value: ReturnType<typeof inspectHistoricalOwnerContext>) => ({
    baseline: value.baseline_binding,
    receipt: value.receipt_binding,
    engine: value.engine_binding,
    current_config: runtimeConfigDigest(value.current),
    original_config: runtimeConfigDigest(value.config),
    runtime: value.runtime_binding,
    original_source: value.ledgerState.source_scope?.digest,
  });

  const inspected = historical();
  const ticket = inspected.workspace.ledger?.tickets.find((t) => t.work_id === input.identity.work_id);
  requireRebind(ticket, 'original recovery owner unavailable');
  const sourceScope = inspected.ledgerState.source_scope;
  requireRebind(sourceScope, 'original recovery source scope unavailable');
  const recoveryVersions = assertRecoveryReviewVersions(inspected);
  /** @type {RebindRecoveryReviewBinding} */

  const fresh = {
    identity: input.identity,
    attempt: input.attempt,
    callerSession: input.callerSession,
    controllerId: input.controllerId,
    userInstructionRef: input.userInstructionRef,
    historicalOwner: ticket.thread_id,
    expectedWork: recoveryVersions.work,
    expectedLedger: recoveryVersions.ledger,
    expectedJournal: recoveryVersions.journal,
    maintenanceGeneration: inspected.maintenanceGeneration,
    source: snapshotDeclaredSources(
      requireSafeRepositoryAccess(root),
      sourceScope.entries.map((entry) => entry.path),
    ),
    context: contextBinding(inspected),
  };
  // Exact caller history is required on resume; never reconstruct a changed request.

  const request = input.request === undefined ? fresh : input.request;
  const historicalInspection = input.mode === 'inspect' && input.request !== undefined;

  const reviewDigest = (value: RebindRecoveryReviewBinding) => {
    if (!historicalInspection) return canonicalJsonDigest(value);
    const { runtime: _runtime, ...context } = value.context;

    return canonicalJsonDigest({ ...value, source: value.source.entries.map((entry) => entry.path), context });
  };

  requireRebind(reviewDigest(request) === reviewDigest(fresh), 'retained recovery request changed');
  const frozen = structuredClone(request);
  const db = database(root, inspected.current, input.mode === 'inspect');

  try {
    const store = createCliHostStateStore(
      db,
      inspected.owner.state.workspace_id,
      undefined,
      undefined,
      undefined,
      undefined,
      root,
    );

    if (historicalInspection) {
      const operationKey = canonicalJsonDigest({
        identity: frozen.identity,
        attempt: frozen.attempt,
        action: 'recovery-review',
      });

      const operation = store.inspectOperation('vida-recovery-reviews', operationKey);
      requireRebind(
        operation && operation.request_digest === canonicalJsonDigest(frozen),
        'recovery retained request differs',
      );

      const readonly = () => {
        throw new Error('vida runtime-config rebind: inspection grants no recovery effects');
      };

      return Object.freeze({
        request: structuredClone(frozen),
        operation,
        inspect: () => store.inspectOperation('vida-recovery-reviews', operationKey),
        begin: readonly,
        complete: readonly,
        close: () => closeWorkspaceDatabaseWithAdmission(db),
      });
    }

    const handle = store.openRecoveryReview(
      frozen,
      () => {
        const current = historical();
        requireRebind(
          canonicalJsonDigest(contextBinding(current)) === canonicalJsonDigest(frozen.context),
          'recovery historical context changed',
        );
      },
      input.request === undefined ? 'reserve' : 'resume',
    );

    let closed = false;
    const live = () => requireRebind(!closed, 'recovery route is closed');

    return Object.freeze({
      request: structuredClone(frozen),
      operation: handle.operation,
      inspect: () => {
        live();

        return store.inspectRecoveryReview(handle);
      },
      begin: () => {
        live();

        return store.beginRecoveryReview(handle);
      },
      // KEEP (unknown parameter): pass-through carrier to boundary-owned
      // HostStateStore.completeRecoveryReview(handle, observed: unknown) (src/host-state.ts:8483).
      complete: (observed: unknown) => {
        live();

        return store.completeRecoveryReview(handle, observed);
      },
      close: () => {
        if (!closed) {
          closed = true;
          closeWorkspaceDatabaseWithAdmission(db);
        }
      },
    });
  } catch (error) {
    closeWorkspaceDatabaseWithAdmission(db);
    throw error;
  }
}

function database(
  root: string,
  config: import('../src/config/runtime-config.ts').AgentRuntimeConfig,
  readonly: boolean,
) {
  return openCliWorkspaceDatabase(
    root,
    sessionHandoffDatabasePath(root, config),
    deriveWorkspaceId(config.repository.repository_id, root),
    readonly,
  );
}

function checkedRows(db: RebindDatabase, table: 'agent_host_state', workspace: string): CheckedHostStateRow[];
function checkedRows(
  db: RebindDatabase,
  table: 'agent_host_mastra_session_ledger',
  workspace: string,
): CheckedMastraLedgerRow[];
function checkedRows(db: RebindDatabase, table: 'agent_host_governance', workspace: string): CheckedGovernanceRow[];
function checkedRows(db: import('bun:sqlite').Database, table: RebindSqlTable, workspace: string) {
  const read = () => readCheckedWorkspaceRows(db, table, workspace);

  return db.inTransaction ? read() : db.transaction(read).deferred();
}

function readCheckedWorkspaceRows(db: RebindDatabase, table: RebindSqlTable, workspace: string) {
  const present = queryWorkspaceRowUnknown(db, "SELECT name FROM sqlite_master WHERE type='table' AND name=?", [table]);
  requireRebind(
    present === null || (isPlainRecord(present) && present.name === table),
    `${table} sqlite_master row is malformed`,
  );

  if (!present) return [];

  const oversized = queryWorkspaceRowUnknown(
    db,
    `SELECT 1 AS oversized FROM ${table} WHERE workspace_id=? AND length(CAST(payload AS BLOB))>? LIMIT 1`,
    [workspace, MAX_CANONICAL_BYTES],
  );

  requireRebind(
    oversized === null || (isPlainRecord(oversized) && oversized.oversized === 1),
    `${table} payload-budget query row is malformed`,
  );
  requireRebind(!oversized, `${table} row payload exceeds canonical byte budget`);

  const projection =
    table === 'agent_host_state'
      ? 'workspace_id,kind,id,revision,payload,digest,CAST(payload AS BLOB) AS raw_payload_bytes'
      : table === 'agent_host_mastra_session_ledger'
        ? 'workspace_id,work_id,attempt,revision,payload,digest,CAST(payload AS BLOB) AS raw_payload_bytes'
        : 'workspace_id,store_id,kind,record_key,revision,payload,digest,CAST(payload AS BLOB) AS raw_payload_bytes';

  const rows = queryWorkspaceRowsUnknown(
    db,
    `SELECT ${projection} FROM ${table} WHERE workspace_id=? ORDER BY payload`,
    [workspace],
  );

  return rows.map((unknownRow) => decodeCheckedWorkspaceRow(db, table, unknownRow, workspace));
}

// KEEP (unknown parameter): rows arrive as boundary-owned unknown[] from
// queryWorkspaceRowsUnknown (src/config/workspace-database-raw.ts:186) and are consumed by
// decodeWorkspaceSqlRow(table, input: unknown, ...) (src/config/host-persisted-row.ts:273).
function decodeCheckedWorkspaceRow(db: RebindDatabase, table: RebindSqlTable, unknownRow: unknown, workspace: string) {
  const decoded = decodeWorkspaceSqlRow(table, unknownRow, workspace, db);

  if (decoded.table === 'agent_host_state' && decoded.kind === 'work') {
    if (!isCheckedWorkState(decoded.value)) throw new Error('Host Work payload does not match work-state.v1');

    return { ...decoded, value: decoded.value };
  }

  if (decoded.table === 'agent_host_state' && decoded.kind === 'ledger') {
    if (!isCheckedCoordinationLedger(decoded.value)) throw new Error('Host coordination ledger payload is invalid');

    return { ...decoded, value: decoded.value };
  }

  if (decoded.table === 'agent_host_mastra_session_ledger')
    return { ...decoded, value: parseMastraSessionLedgerState(decoded.value) };

  if (!isCheckedGovernanceValue(decoded.value)) throw new Error('governance payload status is invalid');

  return { ...decoded, value: decoded.value };
}

function checkedRowBindings(
  rows: readonly CheckedHostStateRow[] | readonly CheckedMastraLedgerRow[] | readonly CheckedGovernanceRow[],
) {
  return rows.map(({ payload: _payload, payloadBytes, value: _value, ...metadata }) => ({
    ...metadata,
    payload_sha256: sha(payloadBytes),
  }));
}

/** Issued indexes follow risk filtering; absent original risk selection requires all possible profiles to be readonly. */

export function cooperativeReadonlyAssignments(config: RebindAgentRuntimeConfig, request: RebindSessionBridgeRequest) {
  const stage = config.workflows[request.workflow_id]?.stages.find((entry) => entry.id === request.stage_id);

  if (!stage || !Number.isSafeInteger(request.assignment_index) || request.assignment_index < 0) return false;

  const candidates = stage.assignments.filter(
    (assignment, rawIndex) =>
      assignment.role === request.role &&
      rawIndex >= request.assignment_index &&
      stage.assignments.slice(0, rawIndex).filter((prior) => prior.risk_flags === undefined).length <=
        request.assignment_index,
  );

  return candidates.length > 0 && candidates.every((assignment) => isCooperativeReadonlyAssignment(config, assignment));
}

function isCooperativeReadonlyAssignment(
  config: RebindAgentRuntimeConfig,
  assignment: RebindAgentRuntimeConfig['workflows'][string]['stages'][number]['assignments'][number],
) {
  const profile = config.agents.profiles[assignment.profile];

  if (!profile) return false;
  const tools = config.agents.tool_policies[profile.tools_policy];

  return (
    profile.mutation_scope === 'none' &&
    tools?.source_write === false &&
    Array.isArray(tools.allowed_tools) &&
    tools.allowed_tools.every((tool: string) =>
      ['runtime.read', 'source.read', 'docs.read', 'web.search'].includes(tool),
    ) &&
    ['none', 'official_docs'].includes(profile.egress_policy)
  );
}

/** Preserve original unknown research; classify only from its own frozen authority. */

function readonlyUnknown(
  root: string,
  config: RebindAgentRuntimeConfig,
  row: CheckedMastraLedgerRow,
  item: RebindMastraSessionLedgerState['items'][number],
  host: readonly CheckedHostStateRow[],
) {
  const state = row.value,
    request = parseSessionBridgeRequest(item.request);

  requireRebind(
    state.schema === 'MastraSessionLedger/v1' &&
      state.workspace_id === row.workspace_id &&
      state.work_id === row.work_id &&
      state.attempt === row.attempt &&
      Number.isSafeInteger(state.attempt) &&
      state.attempt > 0 &&
      request.run_id === state.run_id &&
      item.host_reservation === undefined &&
      item.research_activation === undefined &&
      item.research_normalization === undefined,
    'issued native outcome is pending/unknown: original journal authority invalid',
  );

  return readonlyUnknownFrozenEngine(root, config, row, item, host);
}

function assertReadonlyFrozenSourceScope(state: RebindMastraSessionLedgerState, request: RebindSessionBridgeRequest) {
  requireRebind(
    state.source_scope?.schema === 'ScopedSourceSnapshot/v1' &&
      request.scope_digest === state.source_scope.digest &&
      state.source_scope.digest ===
        canonicalJsonDigest({ schema: state.source_scope.schema, entries: state.source_scope.entries }),
    'original source scope differs',
  );
}

function assertReadonlyFrozenProjectBinding(
  root: string,
  config: RebindAgentRuntimeConfig,
  ownerRow: CheckedWorkStateRow,
) {
  const currentConfig = loadRuntimeConfig(root);
  requireRebind(
    (['repository', 'projects', 'integrations'] as const).every(
      (key) => canonicalJsonDigest(currentConfig[key]) === canonicalJsonDigest(config[key]),
    ),
    'original project integration authority differs',
  );

  const project = loadProjectSetContext(
    root,
    currentConfig,
    config.repository.repository_id,
    ownerRow.value.binding.project_ids,
  );

  requireRebind(
    canonicalJsonDigest(project.project_ids) === canonicalJsonDigest(ownerRow.value.binding.project_ids) &&
      ownerRow.value.binding.integrations_digest === project.integrations_digest,
    'readonly owner project integration binding differs',
  );
}

function assertReadonlyFrozenSnapshot(value: unknown): asserts value is RebindMastraRunSnapshot {
  requireRebind(isMastraRunSnapshot(value), 'issued native outcome snapshot is malformed');
}

function assertReadonlyFrozenRunAuthority(
  snapshot: RebindMastraRunSnapshot,
  state: RebindMastraSessionLedgerState,
  request: RebindSessionBridgeRequest,
  // KEEP (unsafe dictionary): boundary-owned row record view — issuedSnapshot.row arrives as
  // Record<string, unknown> from parseIssuedNativeOutcomeSnapshot (boundary); narrowing requires a
  // boundary contract change (outside lane scope).
  record: Record<string, unknown>,
  config: RebindAgentRuntimeConfig,
): RebindSessionBridgeRunState {
  const input = parseSessionBridgeRunState(snapshot.context.input);
  requireRebind(
    snapshot.runId === state.run_id &&
      snapshot.status === 'suspended' &&
      input?.work_id === state.work_id &&
      input.attempt === state.attempt &&
      input.workflow_id === request.workflow_id &&
      record.workflow_name === request.workflow_id &&
      input.scope_digest === request.scope_digest &&
      input.config_digest === runtimeConfigDigest(config) &&
      request.config_digest === input.config_digest &&
      sessionBridgeRunId(
        state.workspace_id,
        { work_id: state.work_id, attempt: state.attempt, scope_digest: input.scope_digest },
        request.workflow_id,
      ) === state.run_id,
    'issued native outcome is pending/unknown: frozen config/run authority differs',
  );

  return input;
}

function isReadonlyFrozenWaveRequest(
  value: CanonicalJsonValue | undefined,
  input: RebindSessionBridgeRunState,
  state: RebindMastraSessionLedgerState,
  request: RebindSessionBridgeRequest,
): boolean {
  if (!isPlainRecord(value) || !isPlainRecord(value.payload) || !isPlainRecord(value.suspendPayload)) return false;
  const requests = value.suspendPayload.requests;

  return (
    Array.isArray(requests) &&
    value.payload.config_digest === input.config_digest &&
    value.payload.work_id === state.work_id &&
    value.payload.attempt === state.attempt &&
    value.payload.scope_digest === request.scope_digest &&
    value.payload.workflow_id === request.workflow_id &&
    isUniqueReadonlyWaveRequest(requests, request)
  );
}

function isUniqueReadonlyWaveRequest(
  requests: readonly CanonicalJsonValue[],
  request: RebindSessionBridgeRequest,
): boolean {
  const matches = (entry: CanonicalJsonValue): boolean => isReadonlyWaveRequestAction(entry, request);
  const candidate = requests.find(matches);

  return requests.filter(matches).length === 1 && canonicalJsonDigest(candidate) === canonicalJsonDigest(request);
}

function isReadonlyWaveRequestAction(value: CanonicalJsonValue, request: RebindSessionBridgeRequest): boolean {
  return isPlainRecord(value) && value.action_id === request.action_id;
}

/** Read the original suspended engine state after a caller has proved its Journal authority. */

function frozenJournalRequest(row: CheckedMastraLedgerRow, item: RebindMastraSessionLedgerState['items'][number]) {
  const state = row.value,
    request = parseSessionBridgeRequest(item.request);

  requireRebind(
    state.schema === 'MastraSessionLedger/v1' &&
      state.workspace_id === row.workspace_id &&
      state.work_id === row.work_id &&
      state.attempt === row.attempt &&
      Number.isSafeInteger(state.attempt) &&
      state.attempt > 0 &&
      request.run_id === state.run_id,
    'issued native outcome is pending/unknown: original journal authority invalid',
  );
  assertReadonlyFrozenSourceScope(state, request);

  return request;
}

function readonlyUnknownFrozenEngine(
  root: string,
  config: RebindAgentRuntimeConfig,
  row: CheckedMastraLedgerRow,
  item: RebindMastraSessionLedgerState['items'][number],
  host: readonly CheckedHostStateRow[],
) {
  const state = row.value,
    request = frozenJournalRequest(row, item);

  const owner = host
    .filter(isCheckedWorkRow)
    .filter((entry) => entry.kind === 'work' && entry.value.binding?.lifecycle_work_id === state.work_id);

  const ownerRow = owner[0];
  requireRebind(
    owner.length === 1 &&
      ownerRow !== undefined &&
      validateReadonlyOwner(ownerRow.value) &&
      ownerRow.value.workspace_id === state.workspace_id &&
      ownerRow.value.binding.repository_id === config.repository.repository_id &&
      ownerRow.value.lease === null &&
      ownerRow.value.execution.status === 'suspended',
    'readonly issue lacks quiescent suspended owner',
  );
  // The frozen baseline is inspection evidence. Obtain the identity context
  // through the real current loader, after proving its identity/integration
  // domain is unchanged; execution rights still come from the frozen baseline.
  assertReadonlyFrozenProjectBinding(root, config, ownerRow);
  const file = sessionBridgeDatabasePath(root, config);
  const original = openCliWorkspaceDatabase(root, file, state.workspace_id, true);

  try {
    const rows = queryWorkspaceRowsUnknown(
      original,
      'SELECT workflow_name,run_id,json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?',
      [state.run_id],
    );

    const issuedSnapshot = parseIssuedNativeOutcomeSnapshot(rows);
    assertReadonlyFrozenSnapshot(issuedSnapshot.snapshot);

    const snapshot = issuedSnapshot.snapshot,
      input = assertReadonlyFrozenRunAuthority(snapshot, state, request, issuedSnapshot.row, config);

    const wave = snapshot.context[`wave-${request.wave_index}`];
    requireRebind(
      isReadonlyFrozenWaveRequest(wave, input, state, request),
      'issued native outcome is pending/unknown: suspended request differs',
    );
    const context = { work_id: state.work_id, attempt: state.attempt, scope_digest: input.scope_digest };
    // Frozen baseline is inspection evidence, never a newly authorized execution config.
    requireRebind(
      request.action_id ===
        canonicalJsonDigest({
          context,
          workflow_id: request.workflow_id,
          wave_index: request.wave_index,
          stage_id: request.stage_id,
          assignment_index: request.assignment_index,
        }),
      'original action identity differs',
    );
    requireRebind(
      cooperativeReadonlyAssignments(config, request),
      'issued native outcome is pending/unknown: capability is not cooperative readonly',
    );

    return { run_id: state.run_id, snapshot: issuedSnapshot.row.snapshot };
  } finally {
    closeWorkspaceDatabaseWithAdmission(original);
  }
}

function readonlyBookkeepingRows(
  row: CheckedMastraLedgerRow,
  item: RebindMastraSessionLedgerState['items'][number],
  host: readonly CheckedHostStateRow[],
) {
  const state = row.value,
    ownerRows = host
      .filter(isCheckedWorkRow)
      .filter((entry) => entry.kind === 'work' && entry.value.binding?.lifecycle_work_id === state.work_id),
    ledgerRows = host.filter(isCheckedLedgerRow);

  const ownerEntry = ownerRows[0],
    ledgerEntry = ledgerRows[0];

  requireRebind(ownerEntry !== undefined && ledgerEntry !== undefined, 'readonly bookkeeping Host rows are missing');
  requireRebind(
    item.issue_id !== null && item.observation === null && !item.host_reservation && !item.research_normalization,
    'readonly bookkeeping UNKNOWN owner or Journal differs',
  );
  requireRebind(
    ownerRows.length === 1 &&
      ledgerRows.length === 1 &&
      validateReadonlyOwner(ownerEntry.value) &&
      ownerEntry.workspace_id === row.workspace_id &&
      ownerEntry.value.lease === null &&
      ownerEntry.value.execution.status === 'suspended',
    'readonly bookkeeping UNKNOWN owner or Journal differs',
  );

  const owner = ownerEntry.value,
    identity = {
      repository_id: owner.binding.repository_id,
      project_ids: owner.binding.project_ids,
      integrations_digest: owner.binding.integrations_digest,
      work_id: state.work_id,
    };

  return { ownerEntry, ledgerEntry, owner, identity, state };
}

function readonlyBookkeepingContext(
  root: string,
  row: CheckedMastraLedgerRow,
  item: RebindMastraSessionLedgerState['items'][number],
  host: readonly CheckedHostStateRow[],
  store: RebindHostStateStore,
) {
  const { ownerEntry, ledgerEntry, owner, identity, state } = readonlyBookkeepingRows(row, item, host);
  requireRebind(
    HostStateStore.isHostStateStore(store) && store.workspaceId === row.workspace_id,
    'readonly bookkeeping inspector Host workspace differs',
  );
  const snapshot = store.readHostStateSnapshot(identity);
  requireRebind(
    snapshot.work &&
      snapshot.ledger &&
      snapshot.workVersion &&
      snapshot.ledgerVersion &&
      canonicalJsonDigest(snapshot.work) === canonicalJsonDigest(owner) &&
      canonicalJsonDigest(snapshot.workVersion) ===
        canonicalJsonDigest({ revision: ownerEntry.revision, digest: ownerEntry.digest }) &&
      canonicalJsonDigest(snapshot.ledgerVersion) ===
        canonicalJsonDigest({ revision: ledgerEntry.revision, digest: ledgerEntry.digest }),
    'readonly bookkeeping current Host snapshot differs',
  );

  const intake = readAdmittedSessionIntake(root, store, identity),
    nativeSessionHandle = intake.native_session_handle,
    requestIntents: readonly RebindHistoricalTerminalCaptureRequest['request_intent'][] = [
      'next_work',
      'linked_correction',
    ],
    archive = store.readReadonlyBookkeepingArchive({
      identity,
      attempt: state.attempt,
      run_id: state.run_id,
      work_version: snapshot.workVersion,
      journal_version: { revision: row.revision, digest: row.digest },
    }),
    history = archive?.ledger ?? snapshot.ledger;

  return {
    row,
    state,
    identity,
    owner,
    store,
    nativeSessionHandle,
    requestIntents,
    archive,
    history,
    ledger: snapshot.ledger,
    workVersion: snapshot.workVersion,
    ledgerVersion: snapshot.ledgerVersion,
    maintenanceGeneration: snapshot.maintenanceGeneration,
  };
}

type ReadonlyBookkeepingContext = ReturnType<typeof readonlyBookkeepingContext>;

type ReleaseOperation = RebindCoordinationLedger['operations'][number];

type ReadonlyRelease = ReleaseOperation & {
  from_ledger_revision: number;
  to_ledger_revision: number;
  created_at: string;
  decision_pointer: string;
  ticket_id: string;
  resources: readonly unknown[];
};

function validReleasePointer(operation: ReleaseOperation) {
  const pointer = operation.decision_pointer;

  return isStringValue(pointer) && pointer.length > 0 && pointer.length <= 2048 && !/\p{Cc}/u.test(pointer);
}

function matchingReleaseIntents(
  context: ReadonlyBookkeepingContext,
  operation: RebindCoordinationLedger['operations'][number],
) {
  const { state, row, nativeSessionHandle, requestIntents } = context;

  if (
    operation.kind !== 'release' ||
    operation.work_id !== state.work_id ||
    operation.thread_id !== nativeSessionHandle ||
    operation.decided_by !== nativeSessionHandle ||
    !isStringValue(operation.operation_id) ||
    !validReleasePointer(operation)
  )
    return [];

  const matchingIntents = requestIntents.filter(
    (requestIntent) =>
      operation.operation_id ===
      'readonly-bookkeeping-release-' +
        canonicalJsonDigest({
          work_id: state.work_id,
          nativeSessionHandle,
          userRequestPointer: operation.decision_pointer,
          requestIntent,
          journal: row.digest,
        }).slice(0, 40),
  );

  return matchingIntents.length > 0 ? [{ operation, matchingIntents }] : [];
}

function readonlyReleaseCandidate(context: ReadonlyBookkeepingContext) {
  const currentReleaseCandidates = context.history.operations.flatMap((operation) =>
    matchingReleaseIntents(context, operation),
  );

  requireRebind(
    currentReleaseCandidates.length === 1,
    'readonly bookkeeping original current release operation is missing or ambiguous',
  );
  const releaseCandidate = currentReleaseCandidates[0];
  requireRebind(releaseCandidate, 'readonly bookkeeping original release operation is missing');
  const { operation: release, matchingIntents } = releaseCandidate;
  requireRebind(matchingIntents.length === 1, 'readonly bookkeeping original release intent is ambiguous');
  requireReleaseFields(release);

  return { release, matchingIntents };
}

function requireReleaseFields(release: ReleaseOperation): asserts release is ReadonlyRelease {
  requireRebind(
    isNumberValue(release.from_ledger_revision) &&
      isNumberValue(release.to_ledger_revision) &&
      isStringValue(release.created_at) &&
      isStringValue(release.decision_pointer) &&
      isStringValue(release.ticket_id) &&
      Array.isArray(release.resources),
    'readonly bookkeeping original release operation fields are invalid',
  );
}

function requireReleaseIdentity(context: ReadonlyBookkeepingContext, release: ReadonlyRelease) {
  const { owner, nativeSessionHandle } = context;

  const releaseKeys = [
    'schema',
    'operation_id',
    'kind',
    'ticket_id',
    'work_id',
    'thread_id',
    'source_revision',
    'resources',
    'from_ledger_revision',
    'to_ledger_revision',
    'decided_by',
    'decision_pointer',
    'created_at',
  ];

  requireRebind(
    hasExactKeys(release, releaseKeys) &&
      release.schema === 'CoordinationOperation/v1' &&
      release.kind === 'release' &&
      isStringValue(release.operation_id) &&
      release.source_revision === owner.binding.work_source_revision &&
      release.thread_id === nativeSessionHandle &&
      release.decided_by === nativeSessionHandle,
    'readonly bookkeeping original release operation differs',
  );
}

function requireReleaseHistory(context: ReadonlyBookkeepingContext, release: ReadonlyRelease) {
  const { history, archive, ledger } = context;
  requireRebind(
    Number.isSafeInteger(release.from_ledger_revision) &&
      release.from_ledger_revision > 0 &&
      release.to_ledger_revision === release.from_ledger_revision + 1 &&
      history.revision >= release.to_ledger_revision &&
      (!archive || !ledger.operations.some((op) => op.operation_id === release.operation_id)) &&
      release.resources.length > 0 &&
      Number.isFinite(Date.parse(release.created_at)),
    'readonly bookkeeping original release operation differs',
  );
}

function readonlyReleaseOwnership(context: ReadonlyBookkeepingContext, release: ReadonlyRelease) {
  const { history, archive } = context;

  const ticketRows = history.tickets.filter((ticket) => ticket.ticket_id === release.ticket_id),
    claimRows = history.claims.filter((claim) => claim.ticket_id === release.ticket_id);

  requireRebind(
    ticketRows.length === 1 &&
      claimRows.length === 1 &&
      (!archive ||
        (archive.locator.release_operation_id === release.operation_id &&
          archive.locator.ticket_id === release.ticket_id &&
          archive.locator.claim_id === claimRows[0]?.claim_id)),
    'readonly bookkeeping original released ticket or claim is missing or ambiguous',
  );

  const ticket = ticketRows[0],
    claim = claimRows[0];

  requireRebind(ticket !== undefined && claim !== undefined, 'readonly bookkeeping ticket or claim is missing');

  return { ticket, claim, resources: [...ticket.exclusive_resources].sort() };
}

function requireUniqueInspection(
  root: string,
  config: RebindAgentRuntimeConfig,
  context: ReadonlyBookkeepingContext,
  candidate: ReturnType<typeof readonlyReleaseCandidate>,
) {
  const { identity, row, state, store, requestIntents, nativeSessionHandle } = context;
  const { release, matchingIntents } = candidate;
  const inspections = [];
  const projectId = identity.project_ids[0];
  requireRebind(projectId, 'readonly bookkeeping project identity is missing');

  for (const requestIntent of requestIntents) {
    try {
      const inspected = inspectHistoricalOwnerWork({
        store,
        identity,
        journal: {
          state,
          version: { revision: row.revision, digest: row.digest },
          resume_status: 'issued_outcome_uncertain',
        },
        expectedWork: context.workVersion,
        expectedLedger: context.ledgerVersion,
        expectedMaintenanceGeneration: context.maintenanceGeneration,
        nativeSessionHandle,
        userRequestPointer: release.decision_pointer,
        requestIntent,
        config,
        predicate: 'readonly_bookkeeping',
        documentationContext: {
          repository_root: root,
          repository_id: identity.repository_id,
          project_id: projectId,
          work_id: identity.work_id,
        },
      });

      if (
        canonicalJsonDigest(inspected.workVersion) === canonicalJsonDigest(context.workVersion) &&
        canonicalJsonDigest(inspected.ledgerVersion) === canonicalJsonDigest(context.ledgerVersion)
      )
        inspections.push(requestIntent);
    } catch {
      // A failed bounded predicate inspection is not evidence for either intent.
    }
  }

  requireRebind(
    inspections.length === 1 && inspections[0] === matchingIntents[0],
    'readonly bookkeeping predicate inspection did not uniquely validate the retained release',
  );

  return inspections[0];
}

function requireNoCurrentOwner(context: ReadonlyBookkeepingContext, ticketId: string, resources: readonly string[]) {
  const overlaps = coordinationResourceOverlap(resources);

  const conflict = context.ledger.tickets.some(
    (other) =>
      (context.archive || other.ticket_id !== ticketId) &&
      ['queued', 'active', 'ready_for_handoff', 'blocked'].includes(other.status) &&
      other.exclusive_resources.some(overlaps),
  );

  requireRebind(!conflict, 'readonly bookkeeping scope has a current overlapping owner');
}

function readonlyBookkeepingUnknown(
  root: string,
  config: RebindAgentRuntimeConfig,
  row: CheckedMastraLedgerRow,
  item: RebindMastraSessionLedgerState['items'][number],
  host: readonly CheckedHostStateRow[],
  store: RebindHostStateStore,
) {
  if (!item.research_activation) return null;
  const context = readonlyBookkeepingContext(root, row, item, host, store);
  const { owner, state, identity, nativeSessionHandle, archive } = context;
  const candidate = readonlyReleaseCandidate(context);
  const { release } = candidate;
  requireReleaseIdentity(context, release);
  requireReleaseHistory(context, release);
  const { ticket, claim, resources } = readonlyReleaseOwnership(context, release);
  const activationBinding = item.research_activation.plan?.binding;
  requireRebind(
    isReadonlyBookkeepingActivationBinding(
      activationBinding,
      ticket,
      claim,
      release,
      owner,
      state,
      identity,
      nativeSessionHandle,
      resources,
    ),
    'readonly bookkeeping exact released ticket or claim differs from activation',
  );
  const requestIntent = requireUniqueInspection(root, config, context, candidate);
  requireNoCurrentOwner(context, ticket.ticket_id, resources);
  const engine = readonlyUnknownFrozenEngine(root, config, row, item, host);

  const custody = {
    journal: { revision: row.revision, digest: row.digest },
    action_id: item.request.action_id,
    issue_id: item.issue_id,
    activation: item.research_activation,
    release,
    ticket,
    claim,
    request_intent: requestIntent,
  };

  return {
    ...engine,
    outcome: 'UNKNOWN',
    custody_binding: canonicalJsonDigest(archive ? { ...custody, archive: archive.locator } : custody),
  };
}

function isReadonlyBookkeepingActivationBinding(
  activationBinding: ObservedResearchBinding | undefined,
  ticket: RebindCoordinationLedger['tickets'][number],
  claim: RebindCoordinationLedger['claims'][number],
  release: RebindCoordinationLedger['operations'][number],
  owner: RebindWorkState,
  state: RebindMastraSessionLedgerState,
  identity: RebindWorkIdentity,
  nativeSessionHandle: string,
  resources: readonly string[],
): boolean {
  return (
    Boolean(activationBinding) &&
    isReadonlyBookkeepingTicketOwner(activationBinding, ticket, release, owner, state, identity, nativeSessionHandle) &&
    isReadonlyBookkeepingTicketResources(activationBinding, ticket, claim) &&
    isReadonlyBookkeepingClaim(claim, ticket, state, nativeSessionHandle, resources) &&
    canonicalJsonDigest(sortedTextValues(release.resources)) === canonicalJsonDigest(resources)
  );
}

function isReadonlyBookkeepingTicketOwner(
  activationBinding: ObservedResearchBinding | undefined,
  ticket: RebindCoordinationLedger['tickets'][number],
  release: RebindCoordinationLedger['operations'][number],
  owner: RebindWorkState,
  state: RebindMastraSessionLedgerState,
  identity: RebindWorkIdentity,
  nativeSessionHandle: string,
): boolean {
  if (!isPlainRecord(activationBinding)) return false;

  return (
    ticket.status === 'released' &&
    release.ticket_id === activationBinding.lease_ticket_id &&
    ticket.work_id === state.work_id &&
    ticket.thread_id === nativeSessionHandle &&
    ticket.source_revision === owner.binding.work_source_revision &&
    ticket.repository_id === identity.repository_id &&
    canonicalJsonDigest(ticket.project_ids) === canonicalJsonDigest(identity.project_ids) &&
    ticket.integrations_digest === identity.integrations_digest
  );
}

function isReadonlyBookkeepingTicketResources(
  activationBinding: ObservedResearchBinding | undefined,
  ticket: RebindCoordinationLedger['tickets'][number],
  claim: RebindCoordinationLedger['claims'][number],
): boolean {
  if (!isPlainRecord(activationBinding)) return false;

  return (
    ticket.generation === activationBinding.lease_generation &&
    ticket.expires_at === null &&
    ticket.active_resources.length === 0 &&
    ticket.blocked_resources.length === 0 &&
    ticket.claim_ids.length === 1 &&
    ticket.claim_ids[0] === claim.claim_id
  );
}

function isReadonlyBookkeepingClaim(
  claim: RebindCoordinationLedger['claims'][number],
  ticket: RebindCoordinationLedger['tickets'][number],
  state: RebindMastraSessionLedgerState,
  nativeSessionHandle: string,
  resources: readonly string[],
): boolean {
  return (
    claim.status === 'released' &&
    claim.work_id === state.work_id &&
    claim.thread_id === nativeSessionHandle &&
    claim.generation === ticket.generation &&
    isStringValue(claim.lease_expires_at) &&
    Number.isFinite(Date.parse(claim.lease_expires_at)) &&
    canonicalJsonDigest([...claim.resources].sort()) === canonicalJsonDigest(resources)
  );
}

/** Read an immutable terminal synthesis custody receipt without accepting its result. */

type TerminalReceipt = NonNullable<ReturnType<RebindHostStateStore['readHistoricalTerminalSynthesisCapture']>>;

type TerminalItem = RebindMastraSessionLedgerState['items'][number];

type TerminalProvenance = TerminalReceipt['provenance'];

function validTerminalReceiptContract(receipt: TerminalReceipt) {
  const provenanceKeys = [
      'schema',
      'body_ref',
      'input_ref',
      'report_ref',
      'followup_ref',
      'original_actor_id',
      'denial_status',
      'denial_code',
      'denial_message',
      'denial_reason_gap',
      'input_bytes_base64',
      'report_bytes_base64',
      'predecessor_refs',
    ],
    requestKeys = [
      'schema',
      'identity',
      'attempt',
      'action_id',
      'issue_id',
      'native_session_handle',
      'user_request_pointer',
      'request_intent',
      'expected_work',
      'expected_ledger',
      'expected_journal',
      'expected_maintenance_generation',
      'body_base64',
      'provenance',
    ],
    receiptKeys = [
      'schema',
      'request_digest',
      'request',
      'identity',
      'attempt',
      'action_id',
      'issue_id',
      'terminal_status',
      'task_status',
      'body_base64',
      'body_sha256',
      'body_byte_length',
      'provenance',
      'work_version',
      'ledger_version',
      'journal_version',
      'rights_granted',
      'accepted_result',
      'runtime_acceptance',
    ];

  return (
    hasExactKeys(receipt, receiptKeys) &&
    hasExactKeys(receipt.request, requestKeys) &&
    isHistoricalTerminalCaptureRequest(receipt.request) &&
    hasExactKeys(receipt.provenance, provenanceKeys) &&
    receipt.schema === 'HistoricalTerminalSynthesisCustodyReceipt/v1'
  );
}

function validTerminalCustody(receipt: TerminalReceipt) {
  return (
    receipt.terminal_status === 'known_terminal_unaccepted' &&
    receipt.task_status === 'unfinished' &&
    receipt.rights_granted === false &&
    receipt.accepted_result === false &&
    receipt.runtime_acceptance === false &&
    receipt.request_digest === canonicalJsonDigest(receipt.request) &&
    receipt.request.schema === 'HistoricalTerminalSynthesisCapture/v1' &&
    canonicalJsonDigest(receipt.request.provenance) === canonicalJsonDigest(receipt.provenance) &&
    receipt.request.body_base64 === receipt.body_base64
  );
}

function matchesTerminalIssue(receipt: TerminalReceipt, state: RebindMastraSessionLedgerState, item: TerminalItem) {
  return (
    receipt.identity.work_id === state.work_id &&
    canonicalJsonDigest(receipt.identity) === canonicalJsonDigest(receipt.request.identity) &&
    receipt.attempt === state.attempt &&
    receipt.action_id === item.request.action_id &&
    receipt.issue_id === item.issue_id &&
    item.issue_id !== null &&
    item.observation === null &&
    item.research_activation &&
    !item.research_normalization &&
    !item.host_reservation
  );
}

function matchesTerminalOwner(
  ownerRow: CheckedWorkStateRow,
  receipt: TerminalReceipt,
  state: RebindMastraSessionLedgerState,
) {
  return (
    validateReadonlyOwner(ownerRow.value) &&
    ownerRow.workspace_id === state.workspace_id &&
    ownerRow.value.binding.repository_id === receipt.identity.repository_id &&
    canonicalJsonDigest(ownerRow.value.binding.project_ids) === canonicalJsonDigest(receipt.identity.project_ids) &&
    ownerRow.value.binding.integrations_digest === receipt.identity.integrations_digest &&
    ownerRow.value.lease === null &&
    ownerRow.value.execution.status === 'suspended' &&
    ownerRow.value.lifecycle.next_action ===
      'The synthesis body is known terminal but unaccepted; the task remains unfinished and continuation needs normal admission.' &&
    !ownerRow.value.artifacts.some((artifact) => artifact.schema === 'ResearchSynthesis/v1')
  );
}

function matchesTerminalVersions(
  ownerRow: CheckedWorkStateRow,
  ledgerRow: CheckedCoordinationLedgerRow,
  receipt: TerminalReceipt,
) {
  return (
    receipt.request.expected_work.revision + 1 === ownerRow.revision &&
    receipt.request.expected_ledger.revision + 1 === receipt.ledger_version.revision &&
    receipt.work_version.revision === ownerRow.revision &&
    receipt.work_version.digest === ownerRow.digest &&
    receipt.ledger_version.revision <= ledgerRow.revision &&
    (receipt.ledger_version.revision < ledgerRow.revision || receipt.ledger_version.digest === ledgerRow.digest)
  );
}

function matchesTerminalJournal(row: CheckedMastraLedgerRow, receipt: TerminalReceipt) {
  return (
    receipt.journal_version.revision === row.revision &&
    receipt.journal_version.digest === row.digest &&
    receipt.request.expected_journal.revision === row.revision &&
    receipt.request.expected_journal.digest === row.digest
  );
}

function requireTerminalHost(
  db: RebindDatabase,
  host: readonly CheckedHostStateRow[],
  store: RebindHostStateStore,
  maintenanceReceipt: RebindInspectionReceipt,
  receipt: TerminalReceipt,
  row: CheckedMastraLedgerRow,
) {
  const state = row.value;

  const expectedMaintenanceGeneration = receipt.request.expected_maintenance_generation,
    currentMaintenanceGeneration = store.readHostStateSnapshot(receipt.identity).maintenanceGeneration,
    heldMaintenanceFence = maintenanceReceipt?.fence,
    verifiedUnfencedStatus = verifiedMaintenanceStatus(db, store, maintenanceReceipt);

  const ownerRows = host
    .filter(isCheckedWorkRow)
    .filter((entry) => entry.kind === 'work' && entry.value.binding?.lifecycle_work_id === state.work_id);

  const ledgerRows = host.filter(isCheckedLedgerRow);

  const ownerRow = ownerRows[0],
    ledgerRow = ledgerRows[0];

  requireRebind(ownerRow !== undefined && ledgerRow !== undefined, 'known terminal synthesis Host rows are missing');
  requireRebind(
    maintenanceGenerationMatches(
      heldMaintenanceFence,
      verifiedUnfencedStatus,
      expectedMaintenanceGeneration,
      currentMaintenanceGeneration,
    ) &&
      ownerRows.length === 1 &&
      ledgerRows.length === 1 &&
      matchesTerminalOwner(ownerRow, receipt, state) &&
      matchesTerminalVersions(ownerRow, ledgerRow, receipt) &&
      matchesTerminalJournal(row, receipt),
    'known terminal synthesis Host versions, owner or maintenance binding differs',
  );

  return { ownerRow, ledgerRow };
}

function requireTerminalStage(config: RebindAgentRuntimeConfig, item: TerminalItem, owner: RebindWorkState) {
  const synthesisStage = config.workflows[item.request.workflow_id]?.stages.find(
    (stage) => stage.id === item.request.stage_id,
  );

  requireRebind(
    item.request.workflow_id === owner.binding.workflow_id &&
      item.request.stage_id === 'synthesize_task' &&
      synthesisStage?.kind === 'synthesize' &&
      synthesisStage.produces.includes('ResearchSynthesis/v1') &&
      synthesisStage.assignments[item.request.assignment_index]?.role === 'research-synthesizer' &&
      cooperativeReadonlyAssignments(config, item.request),
    'known terminal synthesis original stage or configured readonly role differs',
  );
}

function releasedTerminalTicket(
  ticket: RebindCoordinationLedger['tickets'][number],
  state: RebindMastraSessionLedgerState,
  request: TerminalReceipt['request'],
  ownerRow: CheckedWorkStateRow,
) {
  return (
    ticket.status === 'released' &&
    ticket.work_id === state.work_id &&
    ticket.thread_id === request.native_session_handle &&
    ticket.source_revision === ownerRow.value.binding.work_source_revision &&
    ticket.generation > 0 &&
    ticket.expires_at === null &&
    ticket.active_resources.length === 0 &&
    ticket.blocked_resources.length === 0
  );
}

function requireTerminalRelease(
  ledgerRow: CheckedCoordinationLedgerRow,
  ownerRow: CheckedWorkStateRow,
  state: RebindMastraSessionLedgerState,
  receipt: TerminalReceipt,
) {
  const ledger = ledgerRow.value,
    request = receipt.request,
    releaseOperations = ledger.operations.filter(
      (operation) =>
        operation.kind === 'release' &&
        operation.work_id === state.work_id &&
        operation.thread_id === request.native_session_handle &&
        operation.decided_by === request.native_session_handle &&
        operation.decision_pointer === request.user_request_pointer &&
        operation.from_ledger_revision === request.expected_ledger.revision &&
        operation.to_ledger_revision === receipt.ledger_version.revision,
    );

  requireRebind(releaseOperations.length === 1, 'known terminal synthesis release operation differs');
  const release = releaseOperations[0];
  requireRebind(release, 'known terminal synthesis release operation is missing');

  const tickets = ledger.tickets.filter((entry) => entry.ticket_id === release.ticket_id),
    claims = ledger.claims.filter((entry) => entry.ticket_id === release.ticket_id);

  const ticket = tickets[0];
  requireRebind(
    ticket && Array.isArray(release.resources) && release.resources.every((resource) => isStringValue(resource)),
    'known terminal synthesis ticket or resources are invalid',
  );
  requireRebind(
    tickets.length === 1 &&
      releasedTerminalTicket(ticket, state, request, ownerRow) &&
      claims.length > 0 &&
      claims.every(
        (claim) =>
          claim.status === 'released' &&
          claim.work_id === state.work_id &&
          claim.thread_id === request.native_session_handle &&
          claim.generation === ticket.generation,
      ) &&
      canonicalJsonDigest(sortedTextValues(release.resources)) ===
        canonicalJsonDigest([...ticket.exclusive_resources].sort()),
    'known terminal synthesis original owner claim is not released exactly',
  );
}

function validTerminalReferences(provenance: TerminalProvenance) {
  return (
    provenance.schema === 'HistoricalTerminalSynthesisProvenance/v1' &&
    [provenance.body_ref, provenance.input_ref, provenance.report_ref].every(
      isCanonicalHistoricalProvenanceReference,
    ) &&
    isStringValue(provenance.followup_ref) &&
    provenance.followup_ref.length > 0 &&
    provenance.followup_ref.length <= 2048 &&
    !/\p{Cc}/u.test(provenance.followup_ref)
  );
}

function validTerminalDenial(provenance: TerminalProvenance) {
  return (
    provenance.denial_status === 'blocked' &&
    provenance.denial_code === 'GAP-VIDA-RUN-EXECUTION-001' &&
    provenance.denial_reason_gap === 'GAP-VIDA-RUN-EXECUTION-001' &&
    isStringValue(provenance.denial_message) &&
    provenance.denial_message.length > 0 &&
    provenance.denial_message.length <= 2048
  );
}

function matchesTerminalBody(
  provenance: TerminalProvenance,
  body: ReturnType<typeof parseTerminalSynthesisBodyCustody>,
  item: TerminalItem,
) {
  return (
    isStringValue(provenance.original_actor_id) &&
    provenance.original_actor_id === body.agent_id &&
    body.schema === 'VidaSessionObservation/v1' &&
    body.status === 'reported_complete' &&
    body.action_id === item.request.action_id &&
    body.issue_id === item.issue_id &&
    body.tool_call_ref === provenance.followup_ref &&
    body.output_digest === canonicalJsonDigest(body.summary)
  );
}

function blockedTerminalSummary({ value: summary }: ReturnType<typeof parseTerminalSynthesisSummary>) {
  return (
    isSynthesisOutputSummary(summary) &&
    summary.schema === 'VidaSynthesisObservationOutput/v1' &&
    summary.readiness === 'blocked' &&
    summary.completeness?.status === 'blocked' &&
    (Array.isArray(summary.material_gaps) || Array.isArray(summary.completeness?.material_gaps))
  );
}

function readTerminalBody(receipt: TerminalReceipt) {
  const bodyBytes = Buffer.from(receipt.body_base64, 'base64');
  requireRebind(
    receipt.body_base64.length > 0 &&
      bodyBytes.toString('base64') === receipt.body_base64 &&
      bodyBytes.length === receipt.body_byte_length &&
      sha(bodyBytes) === receipt.body_sha256,
    'known terminal synthesis body custody digest differs',
  );

  return parseTerminalSynthesisBodyCustody(bodyBytes);
}

function readTerminalEvidence(receipt: TerminalReceipt, item: TerminalItem, root: string) {
  const body = readTerminalBody(receipt),
    provenance = receipt.provenance,
    input = parseStoredBase64(provenance.input_bytes_base64, 'synthesis input', 65536).value,
    report = parseStoredBase64(provenance.report_bytes_base64, 'synthesis report', 262144).value,
    summary = parseTerminalSynthesisSummary(body);

  requireRebind(isSynthesisInputEvidence(input), 'known terminal synthesis input evidence is invalid');
  requireRebind(isSynthesisReportEvidence(report), 'known terminal synthesis report evidence is invalid');
  requireRebind(
    validTerminalReferences(provenance) &&
      validTerminalDenial(provenance) &&
      matchesTerminalBody(provenance, body, item) &&
      input.status === body.status &&
      input.agent_id === body.agent_id &&
      input.tool_call_ref === body.tool_call_ref,
    'known terminal synthesis denial or provenance differs',
  );
  requireRebind(
    report.exit_code === 1 &&
      path.resolve(root, provenance.input_ref) === report.input_path &&
      blockedTerminalSummary(summary),
    'known terminal synthesis denial or provenance differs',
  );

  return { report, provenance };
}

function requireTerminalPredecessors(
  root: string,
  config: RebindAgentRuntimeConfig,
  row: CheckedMastraLedgerRow,
  item: TerminalItem,
  owner: RebindWorkState,
  provenance: TerminalProvenance,
) {
  const state = row.value;
  const predecessorResultIds = synthesisPredecessorResultIds(provenance.predecessor_refs);
  requireRebind(
    predecessorResultIds.length === 2 && new Set(predecessorResultIds).size === 2,
    'known terminal synthesis denial or provenance differs',
  );

  const predecessors = admittedResearchResultsForSynthesis({
      repositoryRoot: root,
      config,
      journal: {
        state,
        version: { revision: row.revision, digest: row.digest },
        resume_status: 'issued_outcome_uncertain',
      },
      work: owner,
      workflowId: item.request.workflow_id,
    }),
    predecessorRefs = predecessors
      .map((result) => ({ result_id: result.result_id, digest: result.digest }))
      .sort((left, right) => left.result_id.localeCompare(right.result_id));

  requireRebind(
    predecessors.length === 2 &&
      canonicalJsonDigest(provenance.predecessor_refs) === canonicalJsonDigest(predecessorRefs),
    'known terminal synthesis predecessor references differ from admitted Journal results',
  );
}

function readonlyKnownTerminal(
  db: RebindDatabase,
  root: string,
  config: RebindAgentRuntimeConfig,
  row: CheckedMastraLedgerRow,
  item: RebindMastraSessionLedgerState['items'][number],
  host: readonly CheckedHostStateRow[],
  store: RebindHostStateStore,
  maintenanceReceipt: RebindInspectionReceipt,
) {
  const state = row.value;

  const ownerState = host
    .filter(isCheckedWorkRow)
    .find((entry) => entry.value.binding?.lifecycle_work_id === state.work_id)?.value;

  const ownerIdentity = ownerState?.binding
    ? {
        repository_id: ownerState.binding.repository_id,
        project_ids: ownerState.binding.project_ids,
        integrations_digest: ownerState.binding.integrations_digest,
        work_id: ownerState.binding.lifecycle_work_id,
      }
    : undefined;

  if (!ownerIdentity) return null;
  const receipt = store.readHistoricalTerminalSynthesisCapture(ownerIdentity, state.attempt, item.request.action_id);

  if (!receipt) return null;
  requireRebind(
    validTerminalReceiptContract(receipt) &&
      validTerminalCustody(receipt) &&
      matchesTerminalIssue(receipt, state, item),
    'known terminal synthesis custody identity or status differs',
  );
  const { ownerRow, ledgerRow } = requireTerminalHost(db, host, store, maintenanceReceipt, receipt, row);
  requireTerminalStage(config, item, ownerRow.value);
  requireTerminalRelease(ledgerRow, ownerRow, state, receipt);
  const { report, provenance } = readTerminalEvidence(receipt, item, root);
  requireTerminalPredecessors(root, config, row, item, ownerRow.value, provenance);
  parseTerminalSynthesisDenial(report.stderr, provenance);

  // Reuse the existing readonly frozen-engine verifier with only the pre-capture
  // research activation fields projected away; no journal bytes are rewritten.
  const {
    research_activation: _activation,
    research_normalization: _normalization,
    host_reservation: _reservation,
    ...activationFreeItem
  } = item;

  const engine = readonlyUnknown(root, config, row, activationFreeItem, host);

  return {
    ...engine,
    terminal_status: 'known_terminal_unaccepted',
    custody_binding: canonicalJsonDigest(receipt),
  };
}

function verifiedMaintenanceStatus(
  db: RebindDatabase,
  store: RebindHostStateStore,
  receipt: RebindInspectionReceipt,
): 'held' | 'released' | null | 'unverified' {
  return receipt?.unfenced === true && db.inTransaction
    ? (receipt.prior?.status ?? null)
    : !db.inTransaction
      ? (store.readMaintenanceFence()?.status ?? null)
      : 'unverified';
}

function maintenanceGenerationMatches(
  held: import('../src/host-state.ts').MaintenanceFence | null | undefined,
  status: 'held' | 'released' | null | 'unverified',
  expected: number,
  current: number,
): boolean {
  return held
    ? held.status === 'held' && expected < held.generation && held.generation === current
    : isVerifiedUnfencedStatus(status) && expected <= current;
}

function isVerifiedUnfencedStatus(status: 'held' | 'released' | null | 'unverified'): boolean {
  return status !== 'held' && status !== 'unverified';
}

function retainedOperationDirectories(access: RebindSafeRepositoryAccess, workRoot: string, plannedId?: string) {
  const directories = access.listFiles(workRoot, 'retained config operation directories');
  const limit = 512;

  const fits =
    directories.length < limit ||
    (directories.length === limit && (plannedId === undefined || directories.includes(plannedId)));

  requireRebind(fits, 'retained config operation directory bound exceeded');

  return directories;
}

/** Historical rights come from the protected Work binding, never current YAML. */
function historicalConfigResolver(
  root: string,
  config: RebindAgentRuntimeConfig,
  workspace: string,
  plannedId?: string,
): (expectedDigest: string) => RebindAgentRuntimeConfig {
  const configurations = new Map([[runtimeConfigDigest(config), config]]);
  let loaded = false;

  function loadDirectory(access: RebindSafeRepositoryAccess, directory: string, id: string) {
    const retainedOperations: readonly (readonly [string, boolean])[] = [
      [operationName, false],
      [deliveryOperationName, true],
    ];

    for (const [name, delivery] of retainedOperations) {
      const reference = path.posix.join(directory, name);

      if (!access.fileExists(reference, 'retained config operation')) continue;
      const { value } = readOperation(access, reference, id, root, delivery);

      if (value.phase !== 'applied' || value.maintenance_released !== true) continue;
      requireRebind(
        value.plan.workspace_id === workspace && value.plan.repository_id === config.repository.repository_id,
        'retained historical config operation belongs to another workspace',
      );

      const versions: readonly (readonly [string, string])[] = [
        [value.plan.baseline_yaml, value.plan.old_config_digest],
        [value.plan.target_yaml, value.plan.target_config_digest],
      ];

      for (const [yaml, digest] of versions) {
        const original = validateRuntimeConfigRepairTargetBytes(Buffer.from(yaml), root);
        requireRebind(
          runtimeConfigDigest(original) === digest &&
            original.repository.repository_id === config.repository.repository_id,
          'retained historical config bytes differ from their binding',
        );
        configurations.set(digest, original);
      }
    }
  }

  return (expectedDigest) => {
    const cached = configurations.get(expectedDigest);

    if (cached) return cached;

    if (!loaded) {
      loaded = true;
      const access = requireSafeRepositoryAccess(root);
      const directories = retainedOperationDirectories(access, config.control.work_root, plannedId);

      for (const id of directories) {
        if (!identifier.test(id)) continue;
        const directory = path.posix.join(config.control.work_root, id);
        const info = lstatSync(path.join(root, directory));

        if (!info.isDirectory() || info.isSymbolicLink()) continue;
        access.assertDirectory(directory, 'retained config operation directory');

        loadDirectory(access, directory, id);
      }
    }

    const resolved = configurations.get(expectedDigest);
    requireRebind(resolved, 'bound original configuration is unavailable');

    return resolved;
  };
}

function assertQuiescentHost(hostRows: readonly CheckedHostStateRow[]) {
  for (const row of hostRows) {
    if (row.kind === 'work')
      requireRebind(
        row.value.lease === null &&
          row.value.execution.assignment_attempts.every((item) => !['started', 'uncertain'].includes(item.status)),
        'active/uncertain work blocks rebind',
      );

    if (row.kind === 'ledger')
      requireRebind(
        row.value.tickets.every((item) => !['queued', 'active'].includes(item.status)) &&
          row.value.claims.every((item) => item.status !== 'active'),
        'queued/active ownership blocks rebind',
      );
  }
}

function unknownOwnerConfig(
  hostRows: readonly CheckedHostStateRow[],
  row: CheckedMastraLedgerRow,
  originalConfig: ReturnType<typeof historicalConfigResolver>,
) {
  const owners = hostRows
    .filter(isCheckedWorkRow)
    .filter((entry) => entry.value.binding?.lifecycle_work_id === row.work_id);

  const owner = owners[0];
  requireRebind(
    owners.length === 1 && owner !== undefined && validateReadonlyOwner(owner.value),
    'historical UNKNOWN Work is missing or ambiguous',
  );

  return originalConfig(owner.value.binding.config_digest);
}

export function currentState(
  db: RebindDatabase,
  workspace: string,
  root: string,
  config: RebindAgentRuntimeConfig,
  existingStore?: RebindHostStateStore | null,
  maintenanceReceipt?: RebindInspectionReceipt,
  plannedId?: string,
): string {
  const hostRows = checkedRows(db, 'agent_host_state', workspace);
  assertQuiescentHost(hostRows);
  const mastraRows = checkedRows(db, 'agent_host_mastra_session_ledger', workspace);
  const frozen = [];
  const originalConfig = historicalConfigResolver(root, config, workspace, plannedId);
  let terminalReceiptStore = existingStore;

  const inspectPending = (row: CheckedMastraLedgerRow, item: RebindMastraSessionLedgerState['items'][number]) => {
    try {
      terminalReceiptStore ??= createCliHostStateStore(db, workspace);
      requireRebind(
        HostStateStore.isHostStateStore(terminalReceiptStore) && terminalReceiptStore.workspaceId === workspace,
        'terminal synthesis reader Host workspace differs',
      );
      const boundConfig = unknownOwnerConfig(hostRows, row, originalConfig);

      const recognized =
        readonlyKnownTerminal(db, root, boundConfig, row, item, hostRows, terminalReceiptStore, maintenanceReceipt) ??
        readonlyBookkeepingUnknown(root, boundConfig, row, item, hostRows, terminalReceiptStore);

      if (recognized) return recognized;

      const completed = row.value.completed,
        completedItems = completed.flatMap((wave) => wave.items);

      requireRebind(
        [...completedItems, ...row.value.items].every(isActivationFreeUnknownItem),
        'generic readonly UNKNOWN requires activation-free Journal history',
      );

      // Preserve the original pending item's reservation for the UNKNOWN authority guard.
      return readonlyUnknown(root, boundConfig, row, item, hostRows);
    } catch (error) {
      requireRebind(
        false,
        `issued native outcome is pending/unknown: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  for (const row of mastraRows) {
    for (const item of row.value.items)
      if (item.issue_id !== null && item.observation === null) frozen.push(inspectPending(row, item));
  }

  const governanceRows = checkedRows(db, 'agent_host_governance', workspace);
  requireRebind(
    governanceRows.every((row) => !['reserved', 'commit_unknown'].includes(row.value.status)),
    'governance effect pending/unknown',
  );

  return canonicalJsonDigest({
    host: checkedRowBindings(hostRows),
    mastra: checkedRowBindings(mastraRows),
    governance: checkedRowBindings(governanceRows),
    frozen,
  });
}

function isActivationFreeUnknownItem(entry: RebindMastraSessionLedgerState['items'][number]): boolean {
  return entry.research_activation === undefined && entry.research_normalization === undefined;
}

function selector(access: RebindSafeRepositoryAccess) {
  const bytes = access.readBytes(selectorPath, 'active selector');
  const value = parseActiveRuntimeSelector(bytes.toString('utf8'), configPath);

  return { bytes, value };
}

function isSha256Text(value: unknown): value is string {
  return isStringValue(value) && SHA256_HEX.test(value);
}

function assertSourceRuntimeInventory(inventory: readonly string[]) {
  requireRebind(
    inventory.includes('src/runtime-kernel.ts') && inventory.includes('bin/run.ts'),
    'Source runtime is incomplete',
  );
}

function assertSourceInventoryPresent(source: RebindScopedSourceSnapshot) {
  requireRebind(
    source.entries.every((entry) => entry.exists),
    'Source runtime file disappeared',
  );
}

function assertSourceSelectorAbsent(selection: RebindScopedSourceSnapshot) {
  requireRebind(
    selection.entries.find((entry) => entry.path === selectorPath)?.exists === false,
    'Source selector appeared',
  );
}

function captureSourceRuntimeBinding(access: RebindSafeRepositoryAccess, config: RebindAgentRuntimeConfig) {
  const bundle = config.runtime.bundle;
  requireRebind(
    !access.fileExists(selectorPath, 'active selector presence'),
    'Source configuration rejects an active selector',
  );
  requireRebind(
    bundle === 'packages/agent' &&
      config.projects.some((project) => project.project_id === 'agent' && project.project_root === bundle),
    'selector absence is supported only for the Source project',
  );
  const manifestPath = bundle + '/package.json';
  const workspace = access.readBytes('package.json', 'Source workspace');
  const manifest = access.readBytes(manifestPath, 'Source package');
  parseSourcePackageIdentity(workspace.toString('utf8'), manifest.toString('utf8'), bundle);
  const packageRoot = path.join(access.repository_root, bundle);
  // Discovery rejects active writers without creating per-entry locks. Capture still uses the workspace provider.
  const view = repositoryReadOnlyObservation(requireSafeRepositoryAccess(packageRoot));
  const inventory = runtimeExecutableInventory(packageRoot, 'source', view);
  assertSourceRuntimeInventory(inventory);

  const paths = inventory.map((file) => bundle + '/' + file);
  const withRoot = access.readVerifiedCaptureBytes?.withRoot;

  // Share only the root handle. Each file still gets both existence and byte checks.
  const source =
    withRoot && !access.readStableBytes
      ? withRoot((readBytes) => snapshotDeclaredSources({ fileExists: access.fileExists, readBytes }, paths))
      : snapshotDeclaredSources(access, paths);

  assertSourceInventoryPresent(source);
  const selection = snapshotDeclaredSources(access, [selectorPath, 'package.json']);
  assertSourceSelectorAbsent(selection);
  requireRebind(
    selection.entries.find((entry) => entry.path === 'package.json')?.sha256 === sha(workspace) &&
      source.entries.find((entry) => entry.path === manifestPath)?.sha256 === sha(manifest),
    'Source workspace or package manifest changed during capture',
  );

  return { selectorDigest: selection.digest, source };
}

function runtimeBinding(access: RebindSafeRepositoryAccess, config: RebindAgentRuntimeConfig, profileChange = false) {
  const bundle = config.runtime.bundle;

  if (bundle === 'packages/agent') {
    const { selectorDigest, source } = captureSourceRuntimeBinding(access, config);

    return { selector_digest: selectorDigest, bundle_digest: source.digest };
  }

  const selectedExists = access.fileExists(selectorPath, 'active selector presence');

  if (profileChange && !selectedExists && bundle === 'vida-agent') {
    const native = currentNativeSelfAttestation();
    requireRebind(native, 'initialized consumer profile rebind requires the executing standalone runtime');

    return { selector_digest: canonicalJsonDigest(native), bundle_digest: native.resource_payload_id };
  }

  requireRebind(selectedExists, 'selector absence is supported only for the Source project');
  const selected = selector(access);
  requireRebind(isStringValue(selected.value.payload_manifest_sha256), 'selector payload digest invalid');

  return { selector_digest: sha(selected.bytes), bundle_digest: selected.value.payload_manifest_sha256 };
}

function frozenPlan(
  request: Extract<ConfigureProfileRebindRequest, { mode: 'plan' }>,
  config: RebindAgentRuntimeConfig,
  access: RebindSafeRepositoryAccess,
  db: RebindDatabase,
) {
  const root = request.projectRoot;
  const delivery = request.baselinePath !== undefined;
  const baselinePath = request.baselinePath ?? configPath;
  const reader = boundedProfileYaml(access, capturedRuntimeConfigurationBinding(config).source_digest);
  const baselineBytes = reader.readBytes(baselinePath, 'local accepted baseline YAML');
  const baselineYaml = baselineBytes.toString('utf8');

  if (!delivery)
    requireRebind(
      Buffer.from(baselineYaml, 'utf8').equals(baselineBytes),
      'profile baseline YAML is not canonical UTF-8',
    );
  const receipt = readReceipt(access);

  if (delivery) {
    sameIdentity(root, config, receipt.value);
    config = validateRuntimeConfigRepairTargetBytes(baselineBytes, root);
  }

  const projects = sameIdentity(root, config, receipt.value);
  const baselineConfigDigest = runtimeConfigDigest(config);
  requireRebind(
    receipt.value.config_digest === baselineConfigDigest,
    'plan requires unchanged baseline YAML and receipt',
  );
  const binding = runtimeBinding(access, config, true);
  const target = targetConfig(reader, root, config, request.targetPath, operationChange(request.operationId));
  const schemaDigest = receipt.schema.digest;
  requireRebind(receipt.value.schema_sha256 === schemaDigest, 'baseline initialization schema differs');

  const plan = {
    operation_id: request.operationId,
    actor: request.actor,
    instruction_ref: request.instructionRef,
    created_at: new Date().toISOString(),
    repository_root: root,
    repository_id: config.repository.repository_id,
    project_ids: projects,
    workspace_id: receipt.value.workspace_id,
    baseline_yaml: baselineYaml,
    target_yaml: target.bytes.toString('utf8'),
    baseline_receipt: receipt.bytes.toString('utf8'),
    old_config_digest: baselineConfigDigest,
    target_config_digest: runtimeConfigDigest(target.config),
    initialization_schema_digest: schemaDigest,
    ...binding,
    state_digest: currentState(db, receipt.value.workspace_id, root, config, undefined, undefined, request.operationId),
    token: randomUUID(),
  };

  const operation = {
    schema: delivery ? 'SourceDeliveryConfigRebindOperation/v1' : 'ConfigRebindOperation/v1',
    revision: 1,
    phase: 'planned',
    maintenance_released: false,
    plan,
    plan_digest: delivery
      ? canonicalJsonDigest({ schema: 'SourceDeliveryConfigRebindOperation/v1', plan })
      : canonicalJsonDigest(plan),
  };

  requireRebind(operationValidator(delivery)(operation), 'operation schema invalid');

  return operation;
}

function readOperation(
  access: RebindSafeRepositoryAccess,
  operationPath: string,
  id: string,
  root: string,
  delivery: true,
): { readonly bytes: Buffer; readonly value: SourceCorrectionOperationView };
function readOperation(
  access: RebindSafeRepositoryAccess,
  operationPath: string,
  id: string,
  root: string,
  delivery: false,
): { readonly bytes: Buffer; readonly value: RebindOperationView & { readonly schema: 'ConfigRebindOperation/v1' } };
function readOperation(
  access: RebindSafeRepositoryAccess,
  operationPath: string,
  id: string,
  root: string,
  delivery: boolean,
): { readonly bytes: Buffer; readonly value: RebindOperationView | SourceCorrectionOperationView };
function readOperation(
  access: RebindSafeRepositoryAccess,
  operationPath: string,
  id: string,
  root: string,
  delivery: boolean,
) {
  const bytes = access.readBytes(operationPath, 'config rebind operation');
  requireRebind(bytes.length <= 16 * 1024 * 1024, 'operation exceeds bound');

  const value = parseFrozenOperationBinding(
    bytes.toString('utf8'),
    id,
    root,
    delivery,
    isDeliveryRebindOperation,
    validateOperation,
    operationDigest,
  );

  return { bytes, value };
}

function reboundReceipt(plan: SourceCorrectionOperationView['plan']) {
  return json({
    ...parseRuntimeRebindReceipt(plan.baseline_receipt).value,
    config_digest: plan.target_config_digest,
  });
}

function readNormalConfigRelease(root: string, config: RebindAgentRuntimeConfig, operation: RebindOperationView) {
  const { plan } = operation;
  const hostDatabase = database(root, config, true);

  try {
    const release = createCliHostStateStore(hostDatabase, plan.workspace_id).readMaintenanceFence();
    requireRebind(
      release?.status === 'released' &&
        canonicalJsonDigest(release.binding) === canonicalJsonDigest(fenceBinding(plan, operation.plan_digest)),
      'normal config operation has no matching typed Host maintenance release',
    );

    return release;
  } finally {
    closeWorkspaceDatabaseWithAdmission(hostDatabase);
  }
}

const normalEdgeDiagnostic = 'normal config operation is not the exact released current edge';

function requireNormalConfigOwner(
  root: string,
  config: RebindAgentRuntimeConfig,
  operation: RebindOperationView,
  receipt: RebindInitializationReceipt,
) {
  const { plan } = operation;
  const projects = sameIdentity(root, config, receipt);
  requireRebind(
    operation.schema === 'ConfigRebindOperation/v1' &&
      operation.phase === 'applied' &&
      operation.maintenance_released === true &&
      plan.workspace_id === deriveWorkspaceId(config.repository.repository_id, root) &&
      plan.repository_id === config.repository.repository_id &&
      canonicalJsonDigest(plan.project_ids) === canonicalJsonDigest(projects),
    normalEdgeDiagnostic,
  );
}

/** Read an already applied normal config edge; no maintenance or receipt mutation. */

export function readAppliedRuntimeConfigRebind(root: string, config: RebindAgentRuntimeConfig, operationId: string) {
  requireRebind(
    identifier.test(operationId) && !profileOperationId.test(operationId),
    'normal config operation identity invalid',
  );

  const access = requireSafeRepositoryAccess(root),
    operationPath = `${config.control.work_root}/${operationId}/${operationName}`,
    stored = readOperation(access, operationPath, operationId, root, false),
    operation = stored.value,
    plan = operation.plan,
    before = validateRuntimeConfigRepairTargetBytes(Buffer.from(plan.baseline_yaml), root),
    after = validateRuntimeConfigRepairTargetBytes(Buffer.from(plan.target_yaml), root),
    receipt = readReceipt(access);

  requireNormalConfigOwner(root, config, operation, receipt.value);

  if (prewriterOperationId.test(operationId))
    requireRebind(exactPrewriterTemplateDelta(before, after), normalEdgeDiagnostic);
  requireRebind(
    runtimeConfigDigest(before) === plan.old_config_digest &&
      runtimeConfigDigest(after) === plan.target_config_digest &&
      runtimeConfigDigest(config) === plan.target_config_digest &&
      receipt.value.config_digest === plan.target_config_digest &&
      access.readBytes(configPath, 'current normal config target').equals(Buffer.from(plan.target_yaml)) &&
      receipt.bytes.equals(Buffer.from(reboundReceipt(plan))),
    normalEdgeDiagnostic,
  );
  const release = readNormalConfigRelease(root, config, operation);

  return {
    ...stored,
    operationPath,
    receiptPath,
    receipt: { bytes: receipt.bytes, value: receipt.value },
    release,
    targetSchemaDigest: sha(
      readRuntimePackageResourceBytes(
        runtimePackageAccess(),
        'schemas/agent-runtime-config.v1.schema.json',
        'current config schema',
      ),
    ),
  };
}

function openBoundedFile(file: string, maximum: number, label: string, root: string) {
  requireRebind(
    isStringValue(file) &&
      file.length > 0 &&
      file.length <= 4096 &&
      path.isAbsolute(file) &&
      path.resolve(file) === file &&
      !hasNulOrLineBreak(file),
    `${label} path invalid`,
  );

  const opened = openRootFileSync({
    absolutePath: file,
    rootPath: root,
    boundaryLabel: label,
    maxBytes: maximum,
    rejectHardlinks: true,
    rejectSymlinks: true,
    allowedType: 'file',
  });

  requireRebind(opened.ok, `${label} is not a safe root-bound file`);

  return opened;
}

function readRootBoundBytes(file: string, maximum: number, label: string, root: string): Buffer {
  const opened = openBoundedFile(file, maximum, label, root);
  const fd = opened.fd;
  let outcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

  try {
    const before = fstatSync(fd, { bigint: true }),
      namedBefore = lstatSync(file, { bigint: true });

    requireRebind(
      sameAssetVersion(before, namedBefore) && before.size <= BigInt(maximum) && sameFileIdentity(opened, before),
      `${label} is not a bounded regular file`,
    );
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;

    while (offset < bytes.length) {
      const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
      requireRebind(count > 0, `${label} ended during read`);
      offset += count;
    }

    const after = fstatSync(fd, { bigint: true }),
      namedAfter = lstatSync(file, { bigint: true }),
      extra = Buffer.alloc(1);

    requireRebind(
      sameAssetVersion(before, after) &&
        sameAssetVersion(after, namedAfter) &&
        readSync(fd, extra, 0, 1, bytes.length) === 0,
      `${label} changed during read`,
    );

    return bytes;
  } catch (error) {
    outcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(fd, outcome, closeSync, `${label} read and descriptor close failed`);
  }
}

// KEEP (unknown parameter): mixed provenance — called with typed RebindScopedSourceSnapshot values
// from asserted artifacts (:3686-3687) and with hasExactKeys-narrowed custody record members typed
// unknown (:3309); the requireRebind chain below re-gates shape and digest before use.
function validSourceSnapshot(value: unknown): RebindScopedSourceSnapshot {
  requireRebind(
    isPlainRecord(value) &&
      hasExactKeys(value, ['schema', 'entries', 'digest']) &&
      value.schema === 'ScopedSourceSnapshot/v1' &&
      isUnknownArray(value.entries) &&
      value.entries.length > 0 &&
      value.entries.length <= 512 &&
      isStringValue(value.digest) &&
      SHA256_HEX.test(value.digest) &&
      value.digest === canonicalJsonDigest({ schema: value.schema, entries: value.entries }),
    'source snapshot shape or digest differs',
  );
  const entries: RebindScopedSourceSnapshot['entries'][number][] = [];
  let prior = '';

  for (const entry of value.entries) {
    requireRebind(isValidSourceSnapshotEntry(entry, prior), 'source snapshot entry is invalid or unsorted');
    entries.push(entry);
    prior = entry.path;
  }

  return { schema: 'ScopedSourceSnapshot/v1', entries, digest: value.digest };
}

// KEEP (unknown parameter): cascade site — entries arrive from the retained validSourceSnapshot
// unknown record (see above); the guards below re-gate each entry before use.
function isValidSourceSnapshotEntry(
  value: unknown,
  prior: string,
): value is RebindScopedSourceSnapshot['entries'][number] {
  if (!hasExactKeys(value, ['path', 'exists', 'bytes', 'sha256']) || !isPlainRecord(value)) return false;

  return (
    isCanonicalSnapshotPath(value.path) &&
    value.path > prior &&
    isBooleanValue(value.exists) &&
    (value.exists ? isPresentSnapshotFile(value.bytes, value.sha256) : value.bytes === null && value.sha256 === null)
  );
}

function isCanonicalSnapshotPath<Value>(value: Value): value is Value & string {
  return (
    isStringValue(value) &&
    value.length > 0 &&
    value.length <= 512 &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    !hasControlCharacter(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

// KEEP (unknown parameters x2): cascade site — snapshot entry fields typed unknown by the retained
// validSourceSnapshot/isValidSourceSnapshotEntry chain; the guards below validate each field.
function isPresentSnapshotFile(bytes: unknown, digest: unknown): boolean {
  return (
    isNumberValue(bytes) &&
    Number.isSafeInteger(bytes) &&
    bytes >= 0 &&
    bytes <= 8 * 1024 * 1024 &&
    isSha256Text(digest)
  );
}

function assertCustodyIdentity(
  value: RetainedSourceCustodyBeforeimageBinding,
  operationId: string,
  operationPath: string,
) {
  requireRebind(
    hasExactKeys(value, [
      'purpose',
      'operation_id',
      'operation_ref',
      'operation_bytes_base64',
      'source',
      'beforeimages',
      'recorded_at',
      'effects_issued',
    ]) &&
      value.purpose === 'inactive custody only; not an active repair artifact or admission' &&
      value.operation_id === operationId &&
      value.operation_ref === operationPath &&
      value.effects_issued === false &&
      isStringValue(value.recorded_at) &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/.test(value.recorded_at) &&
      Number.isFinite(Date.parse(value.recorded_at)),
    'retained source custody identity differs',
  );

  return value;
}

function assertCustodyOperationBytes(value: RetainedSourceCustodyBeforeimageBinding, operationBytes: Uint8Array) {
  requireRebind(
    isStringValue(value.operation_bytes_base64) && value.operation_bytes_base64.length <= 2 * 1024 * 1024,
    'retained source custody operation bytes are invalid',
  );
  const originalBytes = Buffer.from(value.operation_bytes_base64, 'base64');
  requireRebind(
    originalBytes.toString('base64') === value.operation_bytes_base64 && originalBytes.equals(operationBytes),
    'retained source custody operation bytes differ',
  );
}

function sourceBeforeimageSnapshot(
  value: RetainedSourceCustodyBeforeimageBinding,
  operationId: string,
  operationPath: string,
  operationBytes: Uint8Array,
) {
  const { source, beforeimages } = assertCustodyIdentity(value, operationId, operationPath);
  assertCustodyOperationBytes(value, operationBytes);
  const recorded = validSourceSnapshot(source);
  requireRebind(
    recorded.entries.every((entry) => entry.exists) &&
      isUnknownArray(beforeimages) &&
      beforeimages.length === recorded.entries.length,
    'retained source custody inventory differs',
  );
  let total = 0;

  const verifyEntry = (index: number) => {
    const entry = recorded.entries[index],
      beforeimage = beforeimages[index];

    requireRebind(entry !== undefined, 'retained source snapshot entry is missing');
    requireRebind(
      hasExactKeys(beforeimage, ['path', 'bytes_base64']) &&
        beforeimage.path === entry.path &&
        isStringValue(beforeimage.bytes_base64) &&
        beforeimage.bytes_base64.length <= 12 * 1024 * 1024,
      'retained source beforeimage order or shape differs',
    );
    const bytes = Buffer.from(beforeimage.bytes_base64, 'base64');
    requireRebind(
      bytes.toString('base64') === beforeimage.bytes_base64 &&
        bytes.length === entry.bytes &&
        sha(bytes) === entry.sha256,
      'retained source beforeimage bytes differ',
    );

    return bytes.length;
  };

  for (let index = 0; index < recorded.entries.length; index += 1) {
    total += verifyEntry(index);
    requireRebind(total <= 64 * 1024 * 1024, 'retained source beforeimages exceed the source bound');
  }

  return recorded;
}

function nativeExecutableSize(runtime: NonNullable<ReturnType<typeof standaloneRuntime>>) {
  requireRebind(
    isStringValue(process.versions.bun) &&
      path.isAbsolute(runtime.root) &&
      path.resolve(runtime.root) === runtime.root &&
      path.isAbsolute(runtime.executable) &&
      path.resolve(runtime.executable) === runtime.executable,
    'native self-attestation runtime identity differs',
  );
  const stat = lstatSync(runtime.executable);
  requireRebind(
    stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1 && stat.size > 0 && stat.size <= 512 * 1024 * 1024,
    'native executable is not a bounded regular file',
  );

  return stat.size;
}

export function currentNativeSelfAttestation() {
  const runtime = standaloneRuntime();

  if (!runtime) return null;
  const executableSize = nativeExecutableSize(runtime);
  const packageBytes = readFileSync(path.join(runtime.root, 'package.json'));

  const packageManifest = parseNativePackageManifest(packageBytes.toString('utf8')),
    pin = readFileSync(path.join(runtime.root, '.bun-version'), 'utf8').trim(),
    executableBytes = readFileSync(runtime.executable),
    payloadPrefix = packageManifest.version + '-',
    basename = path.basename(runtime.root),
    payloadId = basename.startsWith(payloadPrefix) ? basename.slice(payloadPrefix.length) : '';

  requireRebind(
    packageManifest.name === 'vida-agent' &&
      stableVersionParts(packageManifest.version) !== null &&
      pin === process.versions.bun &&
      executableBytes.length === executableSize &&
      SHA256_HEX.test(payloadId),
    'native executable, package, pin or resource payload identity differs',
  );

  return {
    schema: 'VidaAgentNativeSelfAttestation/v1',
    executable_path: runtime.executable,
    executable_bytes: executableBytes.length,
    executable_sha256: sha(executableBytes),
    package_name: packageManifest.name,
    package_version: packageManifest.version,
    package_manifest_sha256: sha(packageBytes),
    bun_version: pin,
    runtime_root: runtime.root,
    resource_payload_id: payloadId,
  };
}

function samePath(left: string, right: string) {
  const a = path.resolve(left),
    b = path.resolve(right);

  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}

function requireEffectivePath(executable: string) {
  const directory = path.dirname(executable),
    entries = String(process.env.PATH ?? '')
      .split(path.delimiter)
      .filter(Boolean);

  requireRebind(
    entries.some((entry) => samePath(entry, directory)),
    'installed command directory is absent from effective PATH',
  );
}

const sameAssetVersion = (left: import('node:fs').BigIntStats, right: import('node:fs').BigIntStats) =>
  sameFileIdentity(left, right) &&
  left.isFile() &&
  right.isFile() &&
  !left.isSymbolicLink() &&
  !right.isSymbolicLink() &&
  left.nlink === 1n &&
  right.nlink === 1n &&
  left.size === right.size &&
  left.mtimeNs === right.mtimeNs &&
  left.ctimeNs === right.ctimeNs;

function initialAssetVersion(
  opened: Extract<ReturnType<typeof openRootFileSync>, { ok: true }>,
  absolutePath: string,
  expectedBytes: number,
) {
  const openedMetadata = fstatSync(opened.fd),
    initialDescriptor = fstatSync(opened.fd, { bigint: true }),
    initialName = lstatSync(absolutePath, { bigint: true });

  requireRebind(
    sameFileIdentity(opened, initialDescriptor) &&
      opened.stat.isFile() &&
      !opened.stat.isSymbolicLink() &&
      opened.stat.nlink === 1 &&
      openedMetadata.nlink === 1 &&
      opened.stat.size === openedMetadata.size &&
      opened.stat.mtimeMs === openedMetadata.mtimeMs &&
      opened.stat.ctimeMs === openedMetadata.ctimeMs &&
      sameAssetVersion(initialDescriptor, initialName) &&
      initialDescriptor.size === BigInt(expectedBytes),
    'native installation source asset changed before read',
  );

  return initialDescriptor;
}

function streamedNativeAssetDigest(
  access: RebindSafeRepositoryAccess,
  relative: string,
  expectedBytes: number,
): string {
  requireRebind(
    Number.isSafeInteger(expectedBytes) && expectedBytes > 0 && expectedBytes <= MAX_NATIVE_ASSET_BYTES,
    'native installation source asset exceeds its bounded size',
  );

  const absolutePath = path.join(access.repository_root, ...relative.split('/')),
    opened = openRootFileSync({
      absolutePath,
      rootPath: access.repository_root,
      boundaryLabel: 'native installation source asset',
      maxBytes: expectedBytes,
      rejectHardlinks: true,
      rejectSymlinks: true,
      allowedType: 'file',
    });

  requireRebind(opened.ok, 'native installation source asset is unsafe');
  let outcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

  try {
    const initialDescriptor = initialAssetVersion(opened, absolutePath, expectedBytes);

    const hash = createHash('sha256'),
      chunk = Buffer.alloc(1024 * 1024);

    let bytesRead = 0;

    for (;;) {
      const length = Math.min(chunk.length, expectedBytes - bytesRead + 1),
        count = readSync(opened.fd, chunk, 0, length, bytesRead);

      if (count === 0) break;
      bytesRead += count;
      requireRebind(bytesRead <= expectedBytes, 'native installation source asset grew beyond its declared size');
      hash.update(chunk.subarray(0, count));
    }

    const finalDescriptor = fstatSync(opened.fd, { bigint: true }),
      finalName = lstatSync(absolutePath, { bigint: true });

    requireRebind(
      bytesRead === expectedBytes &&
        sameAssetVersion(initialDescriptor, finalDescriptor) &&
        sameAssetVersion(finalDescriptor, finalName),
      'native installation source asset changed during read',
    );

    return hash.digest('hex');
  } catch (error) {
    outcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      opened.fd,
      outcome,
      closeSync,
      'native installation source asset read and descriptor close failed',
    );
  }
}

type CorrectionAttestation = NonNullable<ReturnType<typeof currentNativeSelfAttestation>>;

type AttestedReport = SourceCorrectionReportView & { native_self_attestation: CorrectionAttestation };

function matchesCorrectionRequest(completeReport: AttestedReport, request: SourceCorrectionRequestView) {
  const manifest = completeReport.build_manifest;

  return (
    manifest.version === request.new_source_manifest.version &&
    completeReport.request_id === request.request_id &&
    completeReport.operation_id === request.operation_id &&
    completeReport.publish_operation_id === request.publish_operation_id &&
    completeReport.original_operation_sha256 === request.original_operation.sha256 &&
    completeReport.original_plan_digest === request.original_operation.plan_digest &&
    completeReport.source_snapshot_digest === request.new_source.digest
  );
}

function matchesNativeBuild(completeReport: AttestedReport, target: string) {
  const { build_manifest: manifest, native_self_attestation: selfAttestation } = completeReport;

  return (
    manifest.version === selfAttestation.package_version &&
    manifest.pin === selfAttestation.bun_version &&
    manifest.target === target &&
    manifest.payloadId === selfAttestation.resource_payload_id &&
    manifest.asset.file === `vida-agent-${target}${process.platform === 'win32' ? '.exe' : ''}` &&
    manifest.asset.bytes === selfAttestation.executable_bytes &&
    manifest.asset.sha256 === selfAttestation.executable_sha256 &&
    completeReport.build_manifest_sha256 === sha(Buffer.from(json(manifest)))
  );
}

function matchesCorrectionChecks(ci: SourceCorrectionCiDelivery, request: SourceCorrectionRequestView) {
  const result = ci.result,
    expectedChecks = [{ id: 'native-build', status: 'passed' }];

  return (
    ci.profile === 'native-build' &&
    ci.conclusion === 'success' &&
    ci.operation_id === request.publish_operation_id &&
    canonicalJsonDigest(ci.checks) === canonicalJsonDigest(expectedChecks) &&
    canonicalJsonDigest(result.checks) === canonicalJsonDigest(expectedChecks)
  );
}

function matchesCorrectionRun(ci: SourceCorrectionCiDelivery, request: SourceCorrectionRequestView) {
  const result = ci.result;

  return (
    ci.request_id === result.request_id &&
    ci.operation_id === result.operation_id &&
    ci.source_binding === result.source_binding &&
    ci.run_id === result.run_id &&
    ci.run_attempt === result.run_attempt &&
    result.run_id !== request.prior_system_update.run_id &&
    ci.artifact_id !== request.prior_system_update.artifact_id &&
    ci.result_sha256 === sha(Buffer.from(json(result)))
  );
}

function matchesCorrectionResult(completeReport: AttestedReport, request: SourceCorrectionRequestView) {
  const manifest = completeReport.build_manifest,
    result = completeReport.ci_delivery.result;

  return (
    result.repository_id === request.repository_id &&
    canonicalJsonDigest(result.project_ids) === canonicalJsonDigest(request.source_project_ids) &&
    result.version === manifest.version &&
    result.operation_id === request.publish_operation_id &&
    result.target === manifest.target &&
    result.manifest_sha256 === completeReport.build_manifest_sha256 &&
    result.payload_id === manifest.payloadId &&
    canonicalJsonDigest(result.asset) === canonicalJsonDigest(manifest.asset)
  );
}

function requireCorrectionInputs(
  manifest: SourceCorrectionBuildManifest,
  access: RebindSafeRepositoryAccess,
  request: SourceCorrectionRequestView,
) {
  const inputByPath = new Map<string, SourceCorrectionManifestInput>();

  let totalInputBytes = 0,
    previous = '';

  for (const input of manifest.inputs) {
    requireRebind(
      isCanonicalNativeManifestInputPath(input.path, previous),
      'native manifest inputs are not canonical and sorted',
    );
    const fullPath = 'packages/agent/' + input.path;
    requireRebind(
      access.fileExists(fullPath, 'native manifest source input'),
      'native manifest input is absent from current Source',
    );
    const bytes = access.readBytes(fullPath, 'native manifest source input');
    requireRebind(
      bytes.length === input.bytes && sha(bytes) === input.sha256,
      'native manifest input differs from current Source',
    );
    totalInputBytes += bytes.length;
    requireRebind(totalInputBytes <= 256 * 1024 * 1024, 'native manifest inputs exceed the validation bound');
    inputByPath.set(input.path, input);
    previous = input.path;
  }

  for (const entry of request.new_source.entries) {
    requireRebind(
      entry.exists && entry.path.startsWith('packages/agent/'),
      'current runtime Source inventory is incomplete',
    );

    const relative = entry.path.slice('packages/agent/'.length),
      input = inputByPath.get(relative);

    requireRebind(
      input && input.bytes === entry.bytes && input.sha256 === entry.sha256,
      'native manifest omits or changes a current runtime Source input',
    );
  }
}

function matchesCorrectionInstallation(
  installation: SourceCorrectionInstallationReceipt,
  manifest: SourceCorrectionBuildManifest,
  request: SourceCorrectionRequestView,
  selfAttestation: CorrectionAttestation,
) {
  return (
    installation.source_sha256 === manifest.asset.sha256 &&
    installation.prior_bytes === request.prior_system_update.installed_bytes &&
    installation.selected_bytes === selfAttestation.executable_bytes &&
    installation.action === 'update' &&
    installation.exit_code === 0 &&
    installation.signal === null &&
    installation.tests_invoked === false &&
    installation.reinstallation === false
  );
}

function matchesCorrectionExecutable(completeReport: AttestedReport, target: string) {
  const { installation_receipt: installation, native_self_attestation: selfAttestation } = completeReport;
  const currentPath = selfAttestation.executable_path;

  return (
    samePath(installation.path, currentPath) &&
    installation.sha256 === selfAttestation.executable_sha256 &&
    samePath(completeReport.effective_path.command_path, currentPath) &&
    completeReport.effective_path.bytes === selfAttestation.executable_bytes &&
    completeReport.effective_path.sha256 === selfAttestation.executable_sha256 &&
    completeReport.effective_path.package_name === selfAttestation.package_name &&
    completeReport.effective_path.version === selfAttestation.package_version &&
    completeReport.effective_path.target === target
  );
}

function validateSourceCorrectionReport(
  report: SourceCorrectionExternalReportView,
  request: SourceCorrectionRequestView,
  access: RebindSafeRepositoryAccess,
  selfAttestation: NonNullable<ReturnType<typeof currentNativeSelfAttestation>>,
) {
  assertExternalSourceCorrectionReport(report);
  const completeReport = { ...report, native_self_attestation: selfAttestation };

  const body = {
    schema: 'RuntimeConfigSourceCorrectionRepair/v1',
    status: 'applied',
    revision: 2,
    operation_id: request.operation_id,
    request,
    report: completeReport,
  };

  const artifact = { ...body, digest: canonicalJsonDigest(body) };
  requireRebind(validateSourceCorrection(artifact), 'source correction report or request schema invalid');

  const manifest = completeReport.build_manifest,
    ci = completeReport.ci_delivery,
    target = `bun-${process.platform.replace('win32', 'windows')}-${process.arch}`;

  requireRebind(
    selfAttestation &&
      matchesCorrectionRequest(completeReport, request) &&
      matchesNativeBuild(completeReport, target) &&
      matchesCorrectionChecks(ci, request) &&
      matchesCorrectionRun(ci, request) &&
      matchesCorrectionResult(completeReport, request),
    'source correction report does not bind the current package-native build and CI result',
  );
  requireCorrectionInputs(manifest, access, request);
  const currentPath = selfAttestation.executable_path;
  requireEffectivePath(currentPath);

  const installation = completeReport.installation_receipt,
    sourcePath = installation.source_path;

  requireRebind(
    isCurrentNativeInstallationSourcePath(sourcePath, access),
    'installed source asset path is not a current project file',
  );
  const sourceAssetSha256 = streamedNativeAssetDigest(access, sourcePath, manifest.asset.bytes);
  requireRebind(
    sourceAssetSha256 === manifest.asset.sha256 &&
      matchesCorrectionInstallation(installation, manifest, request, selfAttestation) &&
      matchesCorrectionExecutable(completeReport, target),
    'installed receipt, command PATH or native executable differs',
  );

  return artifact;
}

function isCanonicalNativeManifestInputPath(value: string, previous: string): boolean {
  return (
    value > previous &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    !hasControlCharacter(value) &&
    !value.includes(':') &&
    value.split('/').every((part) => part && part !== '.' && part !== '..') &&
    !value.startsWith('node_modules/')
  );
}

function isCurrentNativeInstallationSourcePath(value: unknown, access: RebindSafeRepositoryAccess): value is string {
  return (
    isStringValue(value) &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    !hasControlCharacter(value) &&
    !value.includes(':') &&
    value.split('/').every((part) => part && part !== '.' && part !== '..') &&
    access.fileExists(value, 'native installation source asset')
  );
}

// KEEP (unknown parameter): parseSourceCorrectionRepairJson().value is boundary-owned unknown
// (runtime-config-rebind-boundary.ts:838-857, documented "stays unknown for that chain"); narrowing
// requires a boundary contract change (outside lane scope). The assert below schema-validates.
function validateSourceCorrectionArtifact(value: unknown): SourceCorrectionArtifactView {
  assertSourceCorrectionArtifact(value);
  const { digest, ...body } = value;
  requireRebind(
    digest === canonicalJsonDigest(body) && value.request.operation_id === value.operation_id,
    'source correction sidecar digest or identity differs',
  );
  validSourceSnapshot(value.request.old_source);
  validSourceSnapshot(value.request.new_source);

  const manifestEntry = value.request.new_source.entries.find(
    (entry) => entry.path === value.request.new_source_manifest.path,
  );

  requireRebind(
    value.request.publish_operation_id !== value.request.operation_id &&
      value.request.new_source_manifest.path === 'packages/agent/package.json' &&
      value.request.new_source_manifest.package_name === 'vida-agent' &&
      isCurrentOrLaterStableVersion(
        value.request.new_source_manifest.version,
        value.request.prior_system_update.version,
      ) &&
      manifestEntry?.exists === true &&
      manifestEntry.bytes === value.request.new_source_manifest.bytes &&
      manifestEntry.sha256 === value.request.new_source_manifest.sha256,
    'Source package release version or publication identity differs from its frozen Source snapshot',
  );

  return value;
}

function assertSourceCorrectionArtifact(value: unknown): asserts value is SourceCorrectionArtifactView {
  requireRebind(validateSourceCorrection(value), 'source correction sidecar schema invalid');
}

function assertAppliedSourceCorrectionArtifact(
  value: SourceCorrectionArtifactView,
): asserts value is SourceCorrectionArtifactView & {
  readonly status: 'applied';
  readonly report: SourceCorrectionReportView;
} {
  requireRebind(value.status === 'applied' && value.report !== undefined, 'source correction is not applied');
}

async function readRetainedSourceCustody(access: RebindSafeRepositoryAccess, relative: string): Promise<Buffer> {
  const label = 'retained source custody';

  return access.withExclusiveLockAsync(relative, label, async () =>
    readRootBoundBytes(
      path.join(access.repository_root, relative),
      sourceCustodyByteLimit,
      label,
      access.repository_root,
    ),
  );
}

function readSourceCorrectionArtifact(
  access: RebindSafeRepositoryAccess,
  relative: string,
): SourceCorrectionArtifactView {
  const bytes = access.readBytes(relative, 'source correction repair');
  requireRebind(bytes.length <= 16 * 1024 * 1024, 'source correction repair exceeds bound');
  const { value } = parseSourceCorrectionRepairJson(bytes);

  return validateSourceCorrectionArtifact(value);
}

function matchesOriginalDelivery(original: SourceCorrectionOperationView, request: SourceCorrectionRequestView) {
  return (
    original.schema === 'SourceDeliveryConfigRebindOperation/v1' &&
    original.revision === 2 &&
    original.phase === 'fenced' &&
    original.maintenance_released === false &&
    original.plan.operation_id === request.operation_id &&
    original.plan.repository_root === request.repository_root &&
    original.plan_digest === operationDigest(original)
  );
}

function matchesDeliveryReference(
  original: SourceCorrectionOperationView,
  request: SourceCorrectionRequestView,
  operationBytes: Buffer,
  operationPath: string,
) {
  return (
    sha(operationBytes) === request.original_operation.sha256 &&
    request.original_operation.path === operationPath &&
    request.original_operation.plan_digest === original.plan_digest &&
    request.original_operation.revision === original.revision &&
    request.original_operation.phase === original.phase &&
    request.original_operation.maintenance_released === original.maintenance_released
  );
}

function matchesAppliedDelivery(operation: SourceCorrectionOperationView, original: SourceCorrectionOperationView) {
  return (
    operation.phase === 'applied' &&
    ((operation.revision === 3 && operation.maintenance_released === false) ||
      (operation.revision === 4 && operation.maintenance_released === true)) &&
    operation.plan_digest === original.plan_digest &&
    canonicalJsonDigest(operation.plan) === canonicalJsonDigest(original.plan)
  );
}

async function originalSourceDeliveryOperation({
  access,
  operationPath,
  operation,
  request,
}: {
  readonly access: RebindSafeRepositoryAccess;
  readonly operationPath: string;
  readonly operation: SourceCorrectionOperationView;
  readonly request: SourceCorrectionRequestView;
}): Promise<SourceCorrectionOperationView> {
  const beforeimageBytes = await readRetainedSourceCustody(access, request.source_beforeimages.path);
  requireRebind(
    beforeimageBytes.length === request.source_beforeimages.bytes &&
      sha(beforeimageBytes) === request.source_beforeimages.sha256,
    'retained source custody bytes changed after source repair',
  );
  const beforeimage = parseRetainedSourceCustodyBeforeimage(beforeimageBytes);
  const operationBytes = Buffer.from(beforeimage.operation_bytes_base64, 'base64');
  requireRebind(
    operationBytes.toString('base64') === beforeimage.operation_bytes_base64 &&
      operationBytes.length > 0 &&
      operationBytes.length <= 2 * 1024 * 1024,
    'retained source custody original delivery bytes are invalid',
  );
  const originalSnapshot = sourceBeforeimageSnapshot(beforeimage, request.operation_id, operationPath, operationBytes);
  const original = parseRetainedOriginalDeliveryOperation(operationBytes, isDeliveryRebindOperation);

  requireRebind(
    matchesOriginalDelivery(original, request) &&
      matchesDeliveryReference(original, request, operationBytes, operationPath) &&
      originalSnapshot.digest === request.old_source.digest &&
      request.source_beforeimages.snapshot_digest === originalSnapshot.digest &&
      matchesAppliedDelivery(operation, original),
    'source delivery close operation differs from its retained original bytes',
  );

  return original;
}

function matchesCorrectionConfig(config: SourceCorrectionConfigView, plan: SourceCorrectionOperationView['plan']) {
  const receiptDigest = sha(plan.baseline_receipt);

  return (
    config.schema === 'RuntimeConfigSourceCorrectionConfig/v1' &&
    config.baseline_config_digest === plan.old_config_digest &&
    config.target_config_digest === plan.target_config_digest &&
    config.initialization_schema_digest === plan.initialization_schema_digest &&
    config.baseline_receipt_sha256 === receiptDigest &&
    config.receipt_sha256 === receiptDigest &&
    (config.yaml_state === 'target' || config.yaml_state === 'baseline') &&
    config.current_yaml_sha256 === sha(config.yaml_state === 'target' ? plan.target_yaml : plan.baseline_yaml)
  );
}

function matchesDeliveryRequest(
  request: SourceCorrectionRequestView,
  operation: SourceCorrectionOperationView,
  root: string,
) {
  return (
    request.repository_root === root &&
    request.operation_id === operation.plan.operation_id &&
    request.repository_id === operation.plan.repository_id &&
    request.workspace_id === operation.plan.workspace_id &&
    matchesCorrectionConfig(request.config, operation.plan)
  );
}

function matchesDeliveryFence(
  request: SourceCorrectionRequestView,
  operation: SourceCorrectionOperationView,
  releasedFence: ReturnType<RebindHostStateStore['readMaintenanceFence']>,
) {
  const heldFence = request.fence,
    expectedBindingDigest = canonicalJsonDigest(fenceBinding(operation.plan, operation.plan_digest));

  return (
    canonicalJsonDigest(heldFence.binding) === expectedBindingDigest &&
    heldFence.workspace_id === operation.plan.workspace_id &&
    heldFence.status === 'held' &&
    releasedFence?.status === 'released' &&
    releasedFence.workspace_id === operation.plan.workspace_id &&
    canonicalJsonDigest(releasedFence.binding) === expectedBindingDigest &&
    releasedFence.generation === heldFence.generation &&
    releasedFence.token_digest === heldFence.token_digest &&
    request.custody.every((entry) => entry.expected_maintenance_generation + 1 === releasedFence.generation)
  );
}

/**
 * Read-only consistency proof for the finite delivered-config transition.
 * It deliberately does not compare the frozen pre-delivery Host digest with
 * later owner state; callers must perform their own fresh owner CAS check.
 */

async function closedSourceDeliveryTransition({
  access,
  root,
  operationPath,
  operationBytes,
  operation,
  artifact,
  store,
}: ClosedSourceDeliveryInput): Promise<ClosedSourceDeliveryTransition> {
  assertAppliedSourceCorrectionArtifact(artifact);

  const request = artifact.request,
    originalOperation = await originalSourceDeliveryOperation({ access, operationPath, operation, request }),
    plan = operation.plan,
    releasedFence = store.readMaintenanceFence(),
    currentYamlBytes = access.readBytes(configPath, 'current authored YAML'),
    currentConfig = loadRuntimeConfig(root),
    currentReceipt = readReceipt(access),
    baseline = validateRuntimeConfigRepairTargetBytes(Buffer.from(plan.baseline_yaml), root),
    target = targetConfig({ readBytes: () => Buffer.from(plan.target_yaml) }, root, baseline, configPath).config,
    nextReceipt = reboundReceipt(plan);

  const mismatch = 'closed source delivery configuration or released fence differs from its finite transition';

  const matchesOperation = () =>
    operationBytes.length > 0 &&
    sha(operationBytes) === sha(access.readBytes(operationPath, 'closed delivery operation')) &&
    originalOperation.plan_digest === request.original_operation.plan_digest &&
    matchesDeliveryRequest(request, operation, root);

  requireRebind(matchesOperation() && matchesDeliveryFence(request, operation, releasedFence), mismatch);
  requireRebind(
    currentYamlBytes.toString('utf8') === plan.target_yaml &&
      runtimeConfigDigest(currentConfig) === plan.target_config_digest &&
      runtimeConfigDigest(target) === plan.target_config_digest &&
      currentReceipt.bytes.toString('utf8') === nextReceipt &&
      sameIdentity(root, target, currentReceipt.value),
    mismatch,
  );
  const { selectorDigest, source: currentSource } = captureSourceRuntimeBinding(access, baseline);
  requireRebind(
    selectorDigest === plan.selector_digest && currentSource.digest === request.new_source.digest,
    'closed source delivery current Source differs from its retained repair snapshot',
  );
  const selfAttestation = currentNativeSelfAttestation();
  requireRebind(selfAttestation, 'closed source delivery proof requires the current installed native package');

  const { native_self_attestation: recordedSelf, ...externalReport } = artifact.report,
    validated = validateSourceCorrectionReport(externalReport, request, access, selfAttestation);

  requireRebind(
    canonicalJsonDigest(recordedSelf) === canonicalJsonDigest(selfAttestation) &&
      canonicalJsonDigest(validated.report) === canonicalJsonDigest(artifact.report),
    'closed source delivery report differs from the current installed native package',
  );

  const completion = {
    schema: 'RuntimeConfigDeliveryTransition/v1',
    operation_path: operationPath,
    operation_sha256: sha(operationBytes),
    operation_plan_digest: operation.plan_digest,
    request_id: request.request_id,
    request_digest: canonicalJsonDigest(request),
    report_digest: canonicalJsonDigest(artifact.report),
    source_snapshot_digest: currentSource.digest,
    target_config_digest: plan.target_config_digest,
    target_yaml_sha256: sha(currentYamlBytes),
    receipt_path: receiptPath,
    receipt_sha256: sha(currentReceipt.bytes),
    fence: structuredClone(releasedFence),
    native_self_attestation_digest: canonicalJsonDigest(selfAttestation),
    runtime_accepted: false,
  };

  requireRebind(
    !artifact.completion || canonicalJsonDigest(artifact.completion) === canonicalJsonDigest(completion),
    'retained closed source delivery transition differs from current postconditions',
  );

  return {
    completion,
    baseline_config_digest: originalOperation.plan.old_config_digest,
  };
}

/** Read a retained Source delivery proof using the caller's existing Host admission. */
export async function readClosedSourceConfigTransition(
  root: string,
  config: RebindAgentRuntimeConfig,
  operationId: string,
  store: RebindHostStateStore,
) {
  requireRebind(
    path.isAbsolute(root) &&
      path.resolve(root) === root &&
      identifier.test(operationId) &&
      !profileOperationId.test(operationId) &&
      !prewriterOperationId.test(operationId),
    'closed source delivery root or operation identity invalid',
  );
  const access = requireSafeRepositoryAccess(root);
  const directory = `${config.control.work_root}/${operationId}`;
  const operationPath = `${directory}/${deliveryOperationName}`;

  return access.withExclusiveLockAsync(operationPath, 'config rebind operation', async () => {
    const operation = readOperation(access, operationPath, operationId, root, true);
    requireRebind(store.workspaceId === operation.value.plan.workspace_id, 'closed source delivery workspace differs');
    const artifact = readSourceCorrectionArtifact(access, `${directory}/${sourceCorrectionName}`);

    const proof = await closedSourceDeliveryTransition({
      access,
      root,
      operationPath,
      operationBytes: operation.bytes,
      operation: operation.value,
      artifact,
      store,
    });

    return {
      status: 'closed_config_transition_proven',
      operation_id: operationId,
      baseline_config_digest: proof.baseline_config_digest,
      transition: proof.completion,
      transition_digest: canonicalJsonDigest(proof.completion),
      caller_owner_cas_required: true,
      runtime_accepted: false,
      writes_host_state: false,
    };
  });
}

function matchesProfileReceipt(receipt: RebindInitializationReceipt, plan: RebindOperationView['plan']) {
  return (
    receipt.config_digest === plan.old_config_digest &&
    receipt.workspace_id === plan.workspace_id &&
    receipt.schema_sha256 === plan.initialization_schema_digest
  );
}

function exactContext(
  access: RebindSafeRepositoryAccess,
  root: string,
  operation: RebindOperationView,
  verifyState: 'released' | ((old: RebindAgentRuntimeConfig) => string),
) {
  const plan = operation.plan;
  assertProfileConfigurationAvailable(access, activeRuntimeConfigurationSource(access));
  const baselineYaml = Buffer.from(plan.baseline_yaml);
  const targetYaml = Buffer.from(plan.target_yaml);
  const old = validateRuntimeConfigRepairTargetBytes(baselineYaml, root);

  const target = targetConfig(
    { readBytes: () => targetYaml },
    root,
    old,
    configPath,
    operationChange(plan.operation_id),
  ).config;

  const receipt = readReceipt(access);
  const baselineReceipt = parseRuntimeRebindReceipt(plan.baseline_receipt, receipt.schema).value;
  sameIdentity(root, old, baselineReceipt);
  sameIdentity(root, target, receipt.value);
  const binding = runtimeBinding(access, old, true);
  const stateMatches = verifyState === 'released' || verifyState(old) === plan.state_digest;

  requireRebind(
    matchesProfileReceipt(baselineReceipt, plan),
    'accepted profile baseline receipt differs from the frozen configuration or workspace',
  );
  requireRebind(
    runtimeConfigDigest(old) === plan.old_config_digest &&
      runtimeConfigDigest(target) === plan.target_config_digest &&
      binding.selector_digest === plan.selector_digest &&
      receipt.schema.digest === plan.initialization_schema_digest &&
      stateMatches,
    'current selector/schema/global state differs from plan',
  );
  requireRebind(
    binding.bundle_digest === plan.bundle_digest,
    'current runtime bundle differs from the approved profile plan',
  );
  assertProfileConfigurationAvailable(access, activeRuntimeConfigurationSource(access));
  const currentYaml = access.readBytes(configPath, 'current authored YAML');
  const baseline = currentYaml.equals(baselineYaml);
  requireRebind(
    (baseline && operation.schema !== 'SourceDeliveryConfigRebindOperation/v1') || currentYaml.equals(targetYaml),
    'authored YAML bytes differ from frozen target/baseline',
  );

  const nextReceipt = json({
    ...baselineReceipt,
    config_digest: plan.target_config_digest,
  });

  const receiptText = receipt.bytes.toString('utf8');
  const oldReceipt = receiptText === plan.baseline_receipt;
  requireRebind(oldReceipt || receiptText === nextReceipt, 'initialization receipt changed outside rebind');
  requireRebind(!baseline || oldReceipt, 'profile rebind receipt cannot precede target YAML');

  return { baseline, oldReceipt, nextReceipt, receiptBytes: receipt.bytes };
}

function operationChange(id: string) {
  if (prewriterOperationId.test(id)) return 'prewriter';
  requireRebind(profileOperationId.test(id), 'unknown configuration operation');

  return 'profile';
}

export async function runConfigurePrewriterRebind(
  request: ConfigureProfileRebindRequest,
  options: RebindRunOptions = {},
) {
  const { projectRoot, operationId } = request;
  requireRebind(prewriterOperationId.test(operationId), 'prewriter operation ID must begin with prewriter-config-');
  requireRebind(
    path.isAbsolute(projectRoot) &&
      path.resolve(projectRoot) === projectRoot &&
      canonicalRepositoryRoot(projectRoot) === projectRoot,
    'prewriter requires a canonical physical project root',
  );

  if (request.mode === 'plan') {
    requireRebind(
      request.baselinePath === undefined &&
        isCanonicalSnapshotPath(request.targetPath) &&
        request.targetPath !== configPath,
      'prewriter requires a separate repository-relative target and the accepted current baseline',
    );
  } else requireRebind(SHA256_HEX.test(request.approval), 'prewriter requires the exact plan digest');

  return executeConfigRebind(request, options);
}

/** Profile changes cannot modify the workflow. */
export async function runConfigureProfileRebind(
  request: ConfigureProfileRebindRequest,
  options: RebindRunOptions = {},
) {
  const { projectRoot, operationId } = request;
  requireRebind(
    path.isAbsolute(projectRoot) &&
      path.resolve(projectRoot) === projectRoot &&
      canonicalRepositoryRoot(projectRoot) === projectRoot,
    'profile rebind requires a canonical physical project root',
  );
  requireRebind(profileOperationId.test(operationId), 'profile rebind operation ID must begin with profile-config-');

  if (request.mode === 'plan') {
    const { targetPath, baselinePath } = request;
    requireRebind(isCanonicalSnapshotPath(targetPath), 'profile target must be a canonical repository-relative path');

    if (baselinePath !== undefined)
      requireRebind(
        isCanonicalSnapshotPath(baselinePath) && baselinePath !== configPath && targetPath === configPath,
        'profile baseline adoption requires a separate repository-relative baseline and the current root YAML target',
      );
  } else {
    requireRebind(SHA256_HEX.test(request.approval), 'profile rebind requires the exact plan digest');
  }

  return executeConfigRebind(request, options);
}

function profileOperationIsDelivery(
  access: RebindSafeRepositoryAccess,
  directory: string,
  planning: boolean,
  adopt: boolean,
): boolean {
  const standard = access.fileExists(`${directory}/${operationName}`, 'profile rebind operation');
  const delivery = access.fileExists(`${directory}/${deliveryOperationName}`, 'profile adoption operation');

  if (planning) {
    requireRebind(!standard && !delivery, 'profile operation already exists');

    return adopt;
  }

  requireRebind(standard !== delivery, 'profile operation is missing or ambiguous');

  return delivery;
}

/** The authorization owner supplies the approved fence digest independently of the attempt. */
export function firstProfileRolloverVerifier(
  root: string,
  approvedFenceDigest: string,
): NonNullable<import('../src/host-state.ts').MaintenanceReleaseVerifier['verifyFirstProfileRollover']> {
  return (released, held) => {
    const id = released.binding.operation_id;
    requireRebind(
      profileOperationId.test(id) && canonicalJsonDigest(held) === approvedFenceDigest,
      'first archive approval differs',
    );
    const access = requireSafeRepositoryAccess(root);
    const config = loadRuntimeConfig(root);
    const directory = `${config.control.work_root}/${id}`;
    const delivery = profileOperationIsDelivery(access, directory, false, false);

    const stored = readOperation(
      access,
      `${directory}/${delivery ? deliveryOperationName : operationName}`,
      id,
      root,
      delivery,
    );

    const operation = stored.value;
    const plan = operation.plan;
    requireRebind(
      operation.phase === 'applied' &&
        operation.maintenance_released === true &&
        held.binding.manifest_digest === sha(stored.bytes) &&
        plan.workspace_id === released.workspace_id &&
        plan.workspace_id === deriveWorkspaceId(config.repository.repository_id, root) &&
        canonicalJsonDigest(released.binding) === canonicalJsonDigest(fenceBinding(plan, operation.plan_digest)) &&
        runtimeConfigDigest(config) === plan.target_config_digest,
      'first archive profile completion differs',
    );
    const completed = exactContext(access, root, operation, 'released');
    requireRebind(!completed.baseline && !completed.oldReceipt, 'first archive profile afterimages differ');

    return approvedFenceDigest;
  };
}

async function executeConfigRebind(request: ConfigureProfileRebindRequest, { onPhase }: RebindRunOptions = {}) {
  const { projectRoot: root, mode, operationId: id } = request;

  const access = requireSafeRepositoryAccess(root),
    config = loadRuntimeConfig(root);

  assertProfileConfigurationAvailable(access, runtimeConfigurationSourceFor(config));
  const operationDirectory = `${config.control.work_root}/${id}`;

  const delivery = profileOperationIsDelivery(
    access,
    operationDirectory,
    mode === 'plan',
    request.mode === 'plan' && request.baselinePath !== undefined,
  );

  requireRebind(!delivery || !prewriterOperationId.test(id), 'prewriter requires a standard configuration operation');
  const operationPath = `${operationDirectory}/${delivery ? deliveryOperationName : operationName}`;
  const db = database(root, config, mode === 'plan');
  let outcome: DatabaseWorkOutcome<void> = { ok: true, value: undefined };

  try {
    if (request.mode === 'plan') {
      const operation = frozenPlan(request, config, access, db);
      access.ensureDirectory(operationDirectory, 'config rebind operation directory');
      access.writeExclusive(operationPath, json(operation), 'config rebind operation');

      return {
        status: 'planned',
        operation_id: id,
        operation_path: operationPath,
        writes_yaml: false,
        writes_receipt: false,
        plan_digest: operation.plan_digest,
        target_config_digest: operation.plan.target_config_digest,
      };
    }

    return await access.withExclusiveLockAsync(operationPath, 'config rebind operation', async () => {
      let stored = readOperation(access, operationPath, id, root, delivery),
        operation = stored.value;

      requireRebind(operation.plan_digest === request.approval, 'profile operation plan digest differs from approval');

      const plan = operation.plan,
        binding = fenceBinding(plan, operation.plan_digest);

      const profileResult = {
        status: 'applied',
        operation_id: id,
        plan_digest: operation.plan_digest,
        target_config_digest: plan.target_config_digest,
      } as const;

      const receiptFor = (
        fence: import('../src/host-state.ts').MaintenanceFence | null,
      ): import('../src/host-state.ts').MaintenanceFenceReceipt | undefined =>
        fence?.status === 'held' && canonicalJsonDigest(fence.binding) === canonicalJsonDigest(binding)
          ? { fence, token: plan.token }
          : undefined;

      const context = (fence: import('../src/host-state.ts').MaintenanceFence | null, releasedProfileFence = false) =>
        exactContext(
          access,
          root,
          operation,
          releasedProfileFence
            ? 'released'
            : (old) => {
                const receipt = receiptFor(fence);
                const inspect = () => currentState(db, plan.workspace_id, root, old, store, receipt);

                return receipt ? store.withMaintenanceInspection(receipt, inspect) : inspect();
              },
        );

      const verifier: import('../src/host-state.ts').MaintenanceReleaseVerifier = {
        principal: 'vida-agent-project-config-rebind',
        projectIds: plan.project_ids,
        verifyAcquisition: (requested, prior) => {
          requireRebind(db.inTransaction, 'maintenance acquisition must verify inside the Host transaction');

          const acquisitionReceipt =
            prior?.status === 'held' ? { fence: prior, token: plan.token } : { fence: null, unfenced: true, prior };

          requireRebind(
            canonicalJsonDigest(requested) === canonicalJsonDigest(binding) &&
              canonicalJsonDigest(prior) === canonicalJsonDigest(observedMaintenance) &&
              currentState(
                db,
                plan.workspace_id,
                root,
                validateRuntimeConfigRepairTargetBytes(Buffer.from(plan.baseline_yaml), root),
                store,
                acquisitionReceipt,
              ) === plan.state_digest,
            'current maintenance/global state differs from plan',
          );
        },
        verify: async (held) => {
          const current = context(held);
          const complete = operation.phase === 'applied' && !current.baseline && !current.oldReceipt;

          if (!complete || canonicalJsonDigest(held.binding) !== canonicalJsonDigest(binding)) return null;

          return {
            schema: 'MaintenanceReleaseAuthorization/v1',
            principal: verifier.principal,
            fence_digest: canonicalJsonDigest(held),
            closure_digest: binding.closure_digest,
            bundle_digest: binding.bundle_digest,
          };
        },
      };

      const store = createCliHostStateStore(db, plan.workspace_id, undefined, undefined, undefined, verifier, root);
      const observedMaintenance = store.readMaintenanceFence();

      const own =
        observedMaintenance && canonicalJsonDigest(observedMaintenance.binding) === canonicalJsonDigest(binding);

      const save = async (phase: RebindOperationView['phase'], released: boolean = false) => {
        const next = { ...operation, revision: operation.revision + 1, phase, maintenance_released: released };
        const contents = json(next);
        await access.replaceAtomicAsync(operationPath, sha(stored.bytes), contents, 'config rebind operation phase');
        stored = { bytes: Buffer.from(contents), value: next };
        operation = next;
      };

      if (operation.phase === 'applied' && own && observedMaintenance?.status === 'released') {
        const completed = context(observedMaintenance, true);
        requireRebind(!completed.baseline && !completed.oldReceipt, 'released profile operation afterimages differ');

        if (!operation.maintenance_released) await save('applied', true);

        return profileResult;
      }

      requireRebind(!operation.maintenance_released, 'exact released profile maintenance fence is unavailable');
      requireRebind(operation.phase !== 'abandoned_no_effect', 'profile operation was abandoned');
      const current = context(observedMaintenance);

      const acquireFence = async () => {
        let held = observedMaintenance;

        if (operation.phase === 'planned') {
          requireRebind(
            (delivery || current.baseline) && current.oldReceipt,
            'root YAML edit must wait for held maintenance fence',
          );
          const acquired = store.acquireMaintenanceFenceWithRecordedToken(binding, plan.token);
          held = acquired.fence;
          onPhase?.('fence_acquired');
          await save('fenced');
          onPhase?.('fenced');
        } else requireRebind(own, 'foreign or absent maintenance fence');
        assertFencePresent(held);

        return held;
      };

      const publishYaml = async (held: import('../src/host-state.ts').MaintenanceFence) => {
        if (!delivery && operation.phase === 'fenced' && current.baseline) {
          requireRebind(held.status === 'held', 'profile YAML write needs the held maintenance fence');
          store.assertMaintenanceFence({ fence: held, token: plan.token });
          requireRebind(context(held).baseline, 'profile baseline changed before YAML CAS');
          await access.replaceAtomicAsync(
            configPath,
            sha(plan.baseline_yaml),
            plan.target_yaml,
            'profile configuration rebind',
          );
          onPhase?.('yaml_published');
        }
      };

      const completeReceipt = async (
        held: import('../src/host-state.ts').MaintenanceFence,
        observed: ReturnType<typeof exactContext>,
      ) => {
        if (held.status === 'held') store.assertMaintenanceFence({ fence: held, token: plan.token });

        if (observed.oldReceipt) {
          requireRebind(operation.phase === 'fenced' && held.status === 'held', 'receipt write needs fenced phase');
          await access.withExclusiveLockAsync(receiptPath, 'configuration receipt rebind', async () => {
            const latest = context(held);
            requireRebind(!latest.baseline && latest.oldReceipt, 'receipt/configuration changed before CAS');
            await access.replaceAtomicAsync(
              receiptPath,
              sha(latest.receiptBytes),
              latest.nextReceipt,
              'configuration receipt rebind',
            );
          });
          onPhase?.('receipt_rebound');
        }

        requireRebind(!context(held).oldReceipt, 'rebound receipt not observed');
      };

      const releaseFence = async (held: import('../src/host-state.ts').MaintenanceFence) => {
        if (operation.phase !== 'applied') await save('applied');
        onPhase?.('applied');

        if (held.status === 'held') await store.releaseMaintenanceFence({ fence: held, token: plan.token });
        else
          requireRebind(
            held.status === 'released' && operation.phase === 'applied',
            'maintenance release outcome differs',
          );
        onPhase?.('released');
        await save('applied', true);
      };

      const held = await acquireFence();
      await publishYaml(held);
      const observed = context(held);

      if (operation.phase === 'fenced' && observed.baseline)
        return {
          status: 'author_config_required',
          operation_id: id,
          maintenance_held: true,
          writes_yaml: false,
          writes_receipt: false,
        };
      requireRebind(!observed.baseline, 'target authored root YAML required');
      await completeReceipt(held, observed);
      await releaseFence(held);

      return profileResult;
    });
  } catch (error) {
    outcome = { ok: false, error };
    throw error;
  } finally {
    finishWorkspaceDatabaseClose(
      db,
      outcome,
      closeWorkspaceDatabaseWithAdmission,
      'Profile rebind and workspace database close both failed',
    );
  }
}
