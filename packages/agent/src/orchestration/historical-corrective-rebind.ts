import { createHash } from 'node:crypto';
import { parse as parseYaml } from 'yaml';
import type { CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import {
  assertHistoricalCorrectiveTransitionIntakeBytesUnchanged,
  assertHistoricalCorrectiveTransitionIntakeRefMatched,
  deriveHistoricalCorrectiveTransitionIntakePaths,
} from '../config/intake-payload-boundary.js';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
  type AgentRuntimeConfig,
} from '../config/runtime-config.js';
import { snapshotRuntimeManifestSources, snapshotRuntimePackageSources } from './scoped-source-snapshot.js';
import {
  deliveredContinuationProofBinding,
  validateClosedConfigRebindProof,
  validateClosedConfigTransitionProof,
  type DeliveredContinuationProof,
} from './delivered-work-continuation.js';
import type { HostStateSnapshot, StateVersion, WorkIdentity, WorkState } from '../host-state-types.js';
import type { MaintenanceFence } from './maintenance-fence.js';
import { fenceBinding, type RebindFenceBindingPlan } from './rebind-fence-binding.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';

/**
 * Historical corrective successor (spec "Historical corrective rebinding"):
 * the proven A→B transition commits a successor Work binding at B and
 * reacquires the exact-path lease in one Host transaction, after
 * pre-evaluating every authorize-decidable predicate. Placement (a2): its
 * own Host operation beside the delivered-transition family; it is not a
 * delivered-work continuation creation input, so the A1 frontier creation
 * denial is unchanged.
 */
export interface HistoricalCorrectiveSuccessorRequest {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  readonly nativeSessionHandle: string;
  readonly config: AgentRuntimeConfig;
  readonly targetRuntimeCodeDigest: string;
  readonly targetSchemaDigest: string;
  readonly sourceTransition: DeliveredContinuationProof;
}

export interface HistoricalCorrectiveSuccessorReceipt {
  readonly schema: 'HistoricalCorrectiveSuccessorReceipt/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly operation_id: string;
  readonly transition_digest: string;
  readonly prior_config_digest: string;
  readonly target_config_digest: string;
  readonly target_runtime_code_digest: string;
  readonly target_schema_digest: string;
  readonly prior_work: WorkState;
  readonly prior_work_version: StateVersion;
  readonly successor_binding: WorkState['binding'];
  readonly work_version: StateVersion;
  readonly native_session_handle: string;
  readonly created_at: string;
  readonly rights_granted: false;
  readonly accepted_result: false;
  readonly runtime_acceptance: false;
}

/**
 * Retained lineage consumed by the authority-lineage join: the consumed
 * gen-N authority may name the prior (A) binding only when that binding is
 * the retained per-attempt binding joined to the successor (B) binding.
 */
export interface CorrectiveAuthorityLineage {
  readonly priorBinding: WorkState['binding'];
  readonly successorBinding: WorkState['binding'];
}

const digestPattern = /^[a-f0-9]{64}$/;

function historicalCorrectiveSuccessorDeny(cause: string): never {
  throw new Error(
    `historical corrective successor denied: ${cause}; denied at the successor transaction without any CAS write; history remains retained and fenced`,
  );
}

function requireSuccessor(condition: boolean, cause: string): asserts condition {
  if (!condition) historicalCorrectiveSuccessorDeny(cause);
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, CanonicalJsonValue> {
  return isPlainRecord(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

function validVersion(value: unknown): value is StateVersion {
  return (
    exactKeys(value, ['revision', 'digest']) &&
    isNumberValue(value.revision) &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    isStringValue(value.digest) &&
    digestPattern.test(value.digest)
  );
}

function isSuccessorIdentity(value: unknown): value is WorkIdentity {
  if (!exactKeys(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id'])) return false;

  if (!isStringValue(value.repository_id) || value.repository_id.length === 0) return false;

  if (!Array.isArray(value.project_ids) || value.project_ids.length === 0) return false;
  const projectIds: readonly unknown[] = value.project_ids;

  for (let index = 0; index < projectIds.length; index++) {
    const project: unknown = projectIds[index];

    if (!isStringValue(project) || project.length === 0) return false;

    if (index > 0) {
      const previous: unknown = projectIds[index - 1];

      if (!isStringValue(previous) || !(previous < project)) return false;
    }
  }

  return (
    isStringValue(value.integrations_digest) &&
    digestPattern.test(value.integrations_digest) &&
    isStringValue(value.work_id) &&
    value.work_id.length > 0
  );
}

function isSuccessorConfig(value: unknown): value is AgentRuntimeConfig {
  if (!isPlainRecord(value)) return false;
  const workflows: unknown = value.workflows;
  const repository: unknown = value.repository;

  return isPlainRecord(workflows) && isPlainRecord(repository) && isStringValue(repository.repository_id);
}

function isHistoricalCorrectiveSuccessorRequestFields(value: {}): value is HistoricalCorrectiveSuccessorRequest {
  if (!isPlainRecord(value)) return false;
  const identity: unknown = value.identity;
  const attempt: unknown = value.attempt;
  const expectedWork: unknown = value.expectedWork;
  const expectedLedger: unknown = value.expectedLedger;
  const expectedJournal: unknown = value.expectedJournal;
  const expectedMaintenanceGeneration: unknown = value.expectedMaintenanceGeneration;
  const nativeSessionHandle: unknown = value.nativeSessionHandle;
  const config: unknown = value.config;
  const targetRuntimeCodeDigest: unknown = value.targetRuntimeCodeDigest;
  const targetSchemaDigest: unknown = value.targetSchemaDigest;

  return (
    isSuccessorIdentity(identity) &&
    isNumberValue(attempt) &&
    Number.isSafeInteger(attempt) &&
    attempt > 0 &&
    validVersion(expectedWork) &&
    validVersion(expectedLedger) &&
    validVersion(expectedJournal) &&
    isNumberValue(expectedMaintenanceGeneration) &&
    Number.isSafeInteger(expectedMaintenanceGeneration) &&
    expectedMaintenanceGeneration >= 0 &&
    isStringValue(nativeSessionHandle) &&
    nativeSessionHandle.length > 0 &&
    nativeSessionHandle.length <= 256 &&
    nativeSessionHandle.trim() === nativeSessionHandle &&
    !/\p{Cc}/u.test(nativeSessionHandle) &&
    isSuccessorConfig(config) &&
    isStringValue(targetRuntimeCodeDigest) &&
    digestPattern.test(targetRuntimeCodeDigest) &&
    isStringValue(targetSchemaDigest) &&
    digestPattern.test(targetSchemaDigest)
  );
}

export function historicalCorrectiveSuccessorBinding(
  prior: WorkState['binding'],
  targets: {
    readonly targetConfigDigest: string;
    readonly targetRuntimeCodeDigest: string;
    readonly targetSchemaDigest: string;
  },
): WorkState['binding'] {
  return {
    ...prior,
    config_digest: targets.targetConfigDigest,
    runtime_code_digest: targets.targetRuntimeCodeDigest,
    runtime_source_revision: targets.targetRuntimeCodeDigest,
    schema_digest: targets.targetSchemaDigest,
  };
}

export function validateHistoricalCorrectiveSuccessorRequest(value: unknown): HistoricalCorrectiveSuccessorRequest {
  requireSuccessor(
    exactKeys(value, [
      'identity',
      'attempt',
      'expectedWork',
      'expectedLedger',
      'expectedJournal',
      'expectedMaintenanceGeneration',
      'nativeSessionHandle',
      'config',
      'targetRuntimeCodeDigest',
      'targetSchemaDigest',
      'sourceTransition',
    ]),
    'request fields are invalid',
  );
  const request: Record<string, CanonicalJsonValue> = value;

  const proof =
    isPlainRecord(request.sourceTransition) && request.sourceTransition.status === 'closed_config_rebind_proven'
      ? validateClosedConfigRebindProof(request.sourceTransition)
      : validateClosedConfigTransitionProof(request.sourceTransition);

  if (!isHistoricalCorrectiveSuccessorRequestFields(request))
    historicalCorrectiveSuccessorDeny('request identity, CAS versions, configuration B or target planes are invalid');

  return { ...request, sourceTransition: proof };
}

function failTransition(cause: string): never {
  throw new Error(cause);
}

function requireTransition(condition: unknown, cause: string): asserts condition {
  if (!condition) failTransition(cause);
}

function readRetainedBytes(root: string, path: string, cause: string): Buffer {
  try {
    return requireSafeRepositoryAccess(root).readBytes(path, 'historical corrective transition record');
  } catch {
    return failTransition(cause);
  }
}

/** Hash-check retained bytes, then parse them as a JSON record (content beyond the hash). */
function readRetainedJson(input: {
  readonly root: string;
  readonly path: string;
  readonly expectedSha256: string;
  readonly hashCause: string;
  readonly contentCause: string;
}): Record<string, CanonicalJsonValue> {
  const bytes = readRetainedBytes(input.root, input.path, input.hashCause);
  requireTransition(createHash('sha256').update(bytes).digest('hex') === input.expectedSha256, input.hashCause);
  let value: unknown;

  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));
  } catch {
    return failTransition(input.contentCause);
  }

  requireTransition(isPlainRecord(value), input.contentCause);

  // SAFETY: the bytes passed the SHA-256 check and JSON.parse, and the isPlainRecord gate above proved
  // record-ness; every parsed member is a structural canonical JSON value (canonical-json-core domain),
  // so assert canonical membership once here for the retained-record readers.
  return value as Record<string, CanonicalJsonValue>;
}

function parseOperationPlan(
  record: Record<string, CanonicalJsonValue>,
  schemas: readonly string[],
  contentCause: string,
): Record<string, CanonicalJsonValue> {
  // Owner digest rule (runtime-config-rebind.ts operationDigest/frozenPlan):
  // Source-delivery operations digest {schema, plan}; plain config-rebind
  // operations digest the plan alone. Mirrored here so a genuine retained
  // delivery record verifies and a wrong-formula digest denies.
  const expectedPlanDigest =
    record.schema === 'SourceDeliveryConfigRebindOperation/v1'
      ? canonicalJsonDigest({ schema: record.schema, plan: record.plan })
      : canonicalJsonDigest(record.plan);

  const plan: unknown = record.plan;

  requireTransition(
    isStringValue(record.schema) &&
      schemas.includes(record.schema) &&
      isNumberValue(record.revision) &&
      Number.isSafeInteger(record.revision) &&
      record.revision >= 1 &&
      record.phase === 'applied' &&
      record.maintenance_released === true &&
      isStringValue(record.plan_digest) &&
      digestPattern.test(record.plan_digest) &&
      isPlainRecord(plan) &&
      record.plan_digest === expectedPlanDigest,
    contentCause,
  );

  // SAFETY: record passed readRetainedJson's hash-checked JSON.parse canonical gate; the isPlainRecord
  // gate above proved record-ness, so every plan member is a structural canonical JSON value
  // (canonical-json-core domain).
  return plan as Record<string, CanonicalJsonValue>;
}

/**
 * Released-fence binding derived from the retained plan alone, mirroring the
 * A1 owner (`runtime-config-rebind.ts` fenceBinding): the Host retained
 * released fence must carry exactly this binding in both proof branches.
 */
function rebindFenceBindingPlan(plan: Record<string, CanonicalJsonValue>): RebindFenceBindingPlan {
  const projectIds: string[] = [];

  for (const projectId of Array.isArray(plan.project_ids) ? plan.project_ids : []) {
    if (!isStringValue(projectId)) failTransition('transition operation record content differs from its retained plan');
    projectIds.push(projectId);
  }

  const operationId = plan.operation_id;

  if (!isStringValue(operationId)) failTransition('transition operation record content differs from its retained plan');
  const selectorDigest = plan.selector_digest;

  if (!requireTransitionDigest(selectorDigest))
    failTransition('transition operation record content differs from its retained plan');
  const stateDigest = plan.state_digest;

  if (!requireTransitionDigest(stateDigest))
    failTransition('transition operation record content differs from its retained plan');
  const baselineReceipt = plan.baseline_receipt;

  if (!isStringValue(baselineReceipt))
    failTransition('transition operation record content differs from its retained plan');
  const targetConfigDigest = plan.target_config_digest;

  if (!isStringValue(targetConfigDigest))
    failTransition('transition operation record content differs from its retained plan');
  const bundleDigest = plan.bundle_digest;

  if (!requireTransitionDigest(bundleDigest))
    failTransition('transition operation record content differs from its retained plan');

  return {
    project_ids: projectIds,
    operation_id: operationId,
    selector_digest: selectorDigest,
    state_digest: stateDigest,
    baseline_receipt: baselineReceipt,
    target_config_digest: targetConfigDigest,
    bundle_digest: bundleDigest,
  };
}

function requireTransitionDigest(value: unknown): value is string {
  return isStringValue(value) && digestPattern.test(value);
}

function planInitializationSchemaDigest(plan: Record<string, CanonicalJsonValue>): string {
  const digest: unknown = plan.initialization_schema_digest;

  if (!requireTransitionDigest(digest))
    failTransition('transition operation record content differs from its retained plan');

  return digest;
}

function checkOperationPlan(input: {
  readonly plan: Record<string, CanonicalJsonValue>;
  readonly operationId: string;
  readonly baselineConfigDigest: string;
  readonly targetConfigDigest: string;
  readonly workspaceId: string;
  readonly identity: WorkIdentity;
  readonly bundleDigest: string | undefined;
}): void {
  const { plan } = input;
  const planProjectIds: readonly unknown[] = Array.isArray(plan.project_ids) ? plan.project_ids : [];

  requireTransition(
    plan.operation_id === input.operationId &&
      plan.old_config_digest === input.baselineConfigDigest &&
      plan.target_config_digest === input.targetConfigDigest &&
      plan.workspace_id === input.workspaceId &&
      plan.repository_id === input.identity.repository_id &&
      // A1 semantics (runtime-code-rebind.ts): the work identity may cover a
      // subset of the transition's configured projects.
      Array.isArray(plan.project_ids) &&
      input.identity.project_ids.every((project) => planProjectIds.includes(project)) &&
      requireTransitionDigest(plan.initialization_schema_digest) &&
      requireTransitionDigest(plan.selector_digest) &&
      requireTransitionDigest(plan.state_digest) &&
      requireTransitionDigest(plan.bundle_digest) &&
      isStringValue(plan.token) &&
      plan.token.length > 0 &&
      (input.bundleDigest === undefined || plan.bundle_digest === input.bundleDigest),
    'transition operation record content differs from its retained plan',
  );
}

function checkInitializationReceipt(input: {
  readonly receipt: Record<string, CanonicalJsonValue>;
  readonly targetConfigDigest: string;
  readonly workspaceId: string;
  readonly identity: WorkIdentity;
  readonly config: AgentRuntimeConfig;
  readonly initializationSchemaDigest: string;
}): void {
  const { receipt } = input;
  const receiptProjectIds: readonly unknown[] = Array.isArray(receipt.project_ids) ? receipt.project_ids : [];

  requireTransition(
    receipt.config_digest === input.targetConfigDigest &&
      receipt.workspace_id === input.workspaceId &&
      receipt.repository_id === input.identity.repository_id &&
      receipt.bundle === input.config.runtime.bundle &&
      receipt.schema_sha256 === input.initializationSchemaDigest &&
      receipt.integrations_digest === canonicalJsonDigest(input.config.integrations) &&
      Array.isArray(receipt.project_ids) &&
      input.identity.project_ids.every((project) => receiptProjectIds.includes(project)),
    'transition receipt record content differs from the transition target',
  );
}

interface LiveBundlePlanes {
  readonly codeDigest: string;
  readonly schemaDigest: string;
  readonly codePaths: readonly string[];
}

/** Executing-bundle planes, derived from the running package — never from the request alone. */
function liveBundlePlanes(bundle: string): LiveBundlePlanes {
  const access = runtimePackageAccess(),
    codePaths = runtimePackageCodePaths(bundle, access),
    snapshot = snapshotRuntimePackageSources(access, bundle, codePaths),
    schemaEntry = snapshot.entries.find(
      (entry) => entry.path === bundle + '/schemas/agent-runtime-config.v1.schema.json',
    );

  requireTransition(
    schemaEntry?.exists === true,
    'transition runtime-code or schema plane differs from the accepted current bundle',
  );

  return { codeDigest: snapshot.digest, schemaDigest: schemaEntry!.sha256, codePaths };
}

/** Principal-bound authorization returned by the trusted verifier and compared by the Host. */
export interface HistoricalCorrectiveSuccessorAuthorization {
  readonly schema: 'HistoricalCorrectiveSuccessorAuthorization/v1';
  readonly request_digest: string;
  readonly principal: string;
  readonly transition_digest: string;
}

/**
 * A1-pattern trusted verifier injected into the Host: it rebuilds the D-3
 * proof from the retained operation/receipt/manifest records and the Host
 * retained fence, derives the executing-bundle planes itself, and returns a
 * principal-bound authorization the Host compares against the request.
 * Caller-supplied material alone selects and proves nothing.
 */
export interface HistoricalCorrectiveSuccessorVerifier {
  readonly principal: string;
  readonly verify: (
    request: HistoricalCorrectiveSuccessorRequest,
    snapshot: HostStateSnapshot,
    hostFence: MaintenanceFence | null,
  ) => HistoricalCorrectiveSuccessorAuthorization | null;
}

function rebuildHistoricalTransitionProof(input: {
  readonly root: string;
  readonly request: HistoricalCorrectiveSuccessorRequest;
  readonly snapshot: HostStateSnapshot;
  readonly hostFence: MaintenanceFence | null;
}): HistoricalCorrectiveSuccessorAuthorization {
  const { request, snapshot } = input,
    work = snapshot.work;

  requireTransition(work !== null, 'transition work is unavailable in the Host snapshot');

  const priorBinding = work!.binding,
    sourceTransition = request.sourceTransition,
    binding = deliveredContinuationProofBinding(sourceTransition),
    workspaceId = work!.workspace_id,
    targetConfigDigest = runtimeConfigDigest(request.config);

  requireTransition(binding.workspace_id === workspaceId, 'transition workspace differs from the Host workspace');
  const bindingProjectIds: readonly unknown[] = Array.isArray(binding.project_ids) ? binding.project_ids : [];

  requireTransition(
    // A1 subset semantics: identity projects must be covered by the proof's
    // configured projects (equality would false-deny subset identities).
    Array.isArray(binding.project_ids) &&
      request.identity.project_ids.every((project) => bindingProjectIds.includes(project)),
    'transition projects differ from the work identity',
  );
  requireTransition(
    sourceTransition.baseline_config_digest === priorBinding.config_digest,
    'transition baseline differs from the retained A binding',
  );
  requireTransition(
    sourceTransition.transition.target_config_digest === targetConfigDigest,
    'transition target differs from the current configuration B',
  );
  requireTransition(
    priorBinding.config_digest !== targetConfigDigest ||
      priorBinding.runtime_code_digest !== request.targetRuntimeCodeDigest ||
      priorBinding.schema_digest !== request.targetSchemaDigest,
    'work is already bound to the transition target configuration and runtime planes',
  );
  let deliveredConfigDigest: string;

  try {
    deliveredConfigDigest = runtimeConfigDigest(loadRuntimeConfig(input.root));
  } catch {
    return failTransition('transition target differs from the delivered configuration on disk');
  }

  requireTransition(
    deliveredConfigDigest === targetConfigDigest,
    'transition target differs from the delivered configuration on disk',
  );
  const live = liveBundlePlanes(request.config.runtime.bundle);
  requireTransition(
    request.targetRuntimeCodeDigest === live.codeDigest && request.targetSchemaDigest === live.schemaDigest,
    'transition runtime-code or schema plane differs from the accepted current bundle',
  );

  if (sourceTransition.status === 'closed_config_rebind_proven') {
    const transition = sourceTransition.transition;
    requireTransition(
      transition.repository_id === request.identity.repository_id &&
        transition.prior_runtime_code_digest === priorBinding.runtime_code_digest &&
        transition.target_runtime_code_digest === request.targetRuntimeCodeDigest &&
        transition.target_schema_digest === request.targetSchemaDigest,
      'transition runtime-code or schema plane differs from the accepted current bundle',
    );

    const operation = readRetainedJson({
        root: input.root,
        path: transition.operation_path,
        expectedSha256: transition.operation_sha256,
        hashCause: 'transition operation record differs from its retained bytes',
        contentCause: 'transition operation record content differs from its retained plan',
      }),
      plan = parseOperationPlan(
        operation,
        ['ConfigRebindOperation/v1'],
        'transition operation record content differs from its retained plan',
      );

    requireTransition(
      transition.operation_plan_digest === operation.plan_digest,
      'transition operation record content differs from its retained plan',
    );
    // A1 reader join (readAppliedRuntimeConfigRebind): the Host retained
    // fence must be released and carry exactly fenceBinding(plan, digest).
    const rebindHostFence = input.hostFence;
    requireTransition(
      rebindHostFence !== null &&
        rebindHostFence.status === 'released' &&
        rebindHostFence.workspace_id === workspaceId &&
        canonicalJsonDigest(rebindHostFence.binding) ===
          canonicalJsonDigest(fenceBinding(rebindFenceBindingPlan(plan), transition.operation_plan_digest)),
      'transition released fence differs from the retained operation plan',
    );
    checkOperationPlan({
      plan,
      operationId: sourceTransition.operation_id,
      baselineConfigDigest: sourceTransition.baseline_config_digest,
      targetConfigDigest: transition.target_config_digest,
      workspaceId,
      identity: request.identity,
      bundleDigest: undefined,
    });

    const receipt = readRetainedJson({
      root: input.root,
      path: transition.receipt_path,
      expectedSha256: transition.receipt_sha256,
      hashCause: 'transition receipt record differs from its retained bytes',
      contentCause: 'transition receipt record content differs from the transition target',
    });

    checkInitializationReceipt({
      receipt,
      targetConfigDigest: transition.target_config_digest,
      workspaceId,
      identity: request.identity,
      config: request.config,
      initializationSchemaDigest: planInitializationSchemaDigest(plan),
    });
    const intakeRef = work!.artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');
    assertHistoricalCorrectiveTransitionIntakeRefMatched(
      intakeRef,
      transition.original_intake_ref,
      transition.original_intake_sha256,
    );

    const intakeBytes = readRetainedBytes(
      input.root,
      intakeRef!.path,
      'transition intake record differs from the admitted work intake',
    );

    assertHistoricalCorrectiveTransitionIntakeBytesUnchanged(intakeBytes, intakeRef!.sha256);
    const intakePaths = deriveHistoricalCorrectiveTransitionIntakePaths(intakeBytes);

    const readManifestSnapshot = (
      path: string,
      sha256: string,
      paths: readonly string[],
      hashCause: string,
      contentCause: string,
    ) => {
      const value = readRetainedJson({ root: input.root, path, expectedSha256: sha256, hashCause, contentCause });

      try {
        return snapshotRuntimeManifestSources(value, request.config.runtime.bundle, [...paths]);
      } catch {
        return failTransition(contentCause);
      }
    };

    const parentSnapshot = readManifestSnapshot(
      transition.parent_manifest_ref,
      transition.parent_manifest_digest,
      intakePaths,
      'transition parent manifest record differs from its retained bytes',
      'transition parent manifest record content differs from the retained manifest',
    );

    requireTransition(
      parentSnapshot.digest === transition.prior_runtime_code_digest,
      'transition parent runtime-code plane differs from the retained manifest',
    );

    const successorSnapshot = readManifestSnapshot(
      transition.successor_manifest_ref,
      transition.successor_manifest_digest,
      live.codePaths,
      'transition successor manifest record differs from its retained bytes',
      'transition successor manifest record content differs from the retained manifest',
    );

    requireTransition(
      successorSnapshot.digest === transition.target_runtime_code_digest,
      'transition successor runtime-code plane differs from the retained manifest',
    );

    const systemUpdate = readRetainedJson({
      root: input.root,
      path: transition.system_update_ref,
      expectedSha256: transition.system_update_sha256,
      hashCause: 'transition system update record differs from its retained bytes',
      contentCause: 'transition system update record content differs from its retained bytes',
    });

    requireTransition(
      systemUpdate.operation_id === transition.system_update_operation_id &&
        systemUpdate.status === 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED' &&
        systemUpdate.runtime_accepted === false,
      'transition system update record content differs from its retained bytes',
    );

    const sourceCorrection = readRetainedJson({
      root: input.root,
      path: transition.source_correction_ref,
      expectedSha256: transition.source_correction_sha256,
      hashCause: 'transition source correction record differs from its retained bytes',
      contentCause: 'transition source correction record content differs from its retained bytes',
    });

    requireTransition(
      isPlainRecord(sourceCorrection.project) &&
        sourceCorrection.project.repository_id === request.identity.repository_id &&
        sourceCorrection.project.config_digest === transition.target_config_digest &&
        isStringValue(sourceCorrection.commit) &&
        /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sourceCorrection.commit) &&
        isPlainRecord(sourceCorrection.source_inventory),
      'transition source correction record content differs from its retained bytes',
    );
  } else {
    const transition = sourceTransition.transition;
    requireTransition(
      transition.operation_path.endsWith(
        `/${sourceTransition.operation_id}/runtime-config-delivery-operation.v1.json`,
      ) ||
        transition.operation_path.endsWith(`/${sourceTransition.operation_id}/runtime-config-rebind-operation.v1.json`),
      'transition operation path differs from its retained operation identity',
    );

    const operation = readRetainedJson({
        root: input.root,
        path: transition.operation_path,
        expectedSha256: transition.operation_sha256,
        hashCause: 'transition operation record differs from its retained bytes',
        contentCause: 'transition operation record content differs from its retained plan',
      }),
      plan = parseOperationPlan(
        operation,
        ['ConfigRebindOperation/v1', 'SourceDeliveryConfigRebindOperation/v1'],
        'transition operation record content differs from its retained plan',
      );

    requireTransition(
      transition.operation_plan_digest === operation.plan_digest,
      'transition operation record content differs from its retained plan',
    );
    checkOperationPlan({
      plan,
      operationId: sourceTransition.operation_id,
      baselineConfigDigest: sourceTransition.baseline_config_digest,
      targetConfigDigest: transition.target_config_digest,
      workspaceId,
      identity: request.identity,
      bundleDigest: transition.fence.binding.bundle_digest,
    });

    const receipt = readRetainedJson({
      root: input.root,
      path: transition.receipt_path,
      expectedSha256: transition.receipt_sha256,
      hashCause: 'transition receipt record differs from its retained bytes',
      contentCause: 'transition receipt record content differs from the transition target',
    });

    checkInitializationReceipt({
      receipt,
      targetConfigDigest: transition.target_config_digest,
      workspaceId,
      identity: request.identity,
      config: request.config,
      initializationSchemaDigest: planInitializationSchemaDigest(plan),
    });
    const hostFence = input.hostFence;
    requireTransition(
      hostFence !== null && canonicalJson(hostFence) === canonicalJson(transition.fence),
      'transition released fence differs from the Host retained fence',
    );
    // Beyond operation id + bundle digest: the whole released-fence binding
    // must equal fenceBinding(plan, plan_digest) (A1 closed-delivery reader).
    requireTransition(
      canonicalJsonDigest(hostFence!.binding) ===
        canonicalJsonDigest(fenceBinding(rebindFenceBindingPlan(plan), transition.operation_plan_digest)),
      'transition released fence differs from the retained operation plan',
    );
  }

  return Object.freeze({
    schema: 'HistoricalCorrectiveSuccessorAuthorization/v1' as const,
    request_digest: canonicalJsonDigest(request),
    principal: 'vida-agent-historical-corrective-successor',
    transition_digest: sourceTransition.transition_digest,
  });
}

export function createHistoricalCorrectiveSuccessorVerifier(root: string): HistoricalCorrectiveSuccessorVerifier {
  return {
    principal: 'vida-agent-historical-corrective-successor',
    verify: (request, snapshot, hostFence) => rebuildHistoricalTransitionProof({ root, request, snapshot, hostFence }),
  };
}

/**
 * A-side (stage -> assignment role/profile) map read from the retained
 * transition operation plan, for the assignment-index stability audit.
 * Lenient by design (no hash trust): the D-3 proof join revalidates the
 * retained bytes; an unreadable baseline simply denies the audit.
 */
export function historicalBaselineAssignments(
  root: string,
  sourceTransition: DeliveredContinuationProof,
  workflowId: string,
): ReadonlyMap<string, readonly { readonly role: string; readonly profile: string }[]> | undefined {
  try {
    const bytes = requireSafeRepositoryAccess(root).readBytes(
        sourceTransition.transition.operation_path,
        'historical corrective transition record',
      ),
      record: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));

    if (!isPlainRecord(record) || !isPlainRecord(record.plan)) return undefined;

    const plan = record.plan,
      inputs = isPlainRecord(plan.baseline_inputs) ? plan.baseline_inputs : null,
      texts = [
        isStringValue(plan.baseline_yaml) ? plan.baseline_yaml : '',
        inputs && isPlainRecord(inputs.flows) && isStringValue(inputs.flows.text) ? inputs.flows.text : '',
        inputs && isPlainRecord(inputs.agents) && isStringValue(inputs.agents.text) ? inputs.agents.text : '',
      ].filter((text) => text.length > 0);

    for (const text of texts) {
      const doc: unknown = parseYaml(text);

      if (!isPlainRecord(doc) || !isPlainRecord(doc.workflows)) continue;
      const workflow: unknown = doc.workflows[workflowId];

      if (!isPlainRecord(workflow) || !Array.isArray(workflow.stages)) continue;
      const assignments = new Map<string, { role: string; profile: string }[]>();

      for (const stage of workflow.stages) {
        if (!isPlainRecord(stage) || !isStringValue(stage.id) || !Array.isArray(stage.assignments)) return undefined;
        const entries: { role: string; profile: string }[] = [];

        for (const assignment of stage.assignments) {
          if (!isPlainRecord(assignment) || !isStringValue(assignment.role) || !isStringValue(assignment.profile))
            return undefined;
          entries.push({ role: assignment.role, profile: assignment.profile });
        }

        assignments.set(stage.id, entries);
      }

      return assignments;
    }

    return undefined;
  } catch {
    return undefined;
  }
}

const receiptKeys = [
  'schema',
  'identity',
  'attempt',
  'operation_id',
  'transition_digest',
  'prior_config_digest',
  'target_config_digest',
  'target_runtime_code_digest',
  'target_schema_digest',
  'prior_work',
  'prior_work_version',
  'successor_binding',
  'work_version',
  'native_session_handle',
  'created_at',
  'rights_granted',
  'accepted_result',
  'runtime_acceptance',
] as const;

function isHistoricalCorrectiveSuccessorReceipt(value: unknown): value is HistoricalCorrectiveSuccessorReceipt {
  if (!isPlainRecord(value)) return false;

  if (value.schema !== 'HistoricalCorrectiveSuccessorReceipt/v1') return false;
  const operationId: unknown = value.operation_id;

  if (!isStringValue(operationId) || operationId.length === 0) return false;
  const transitionDigest: unknown = value.transition_digest;

  if (!isStringValue(transitionDigest) || !digestPattern.test(transitionDigest)) return false;
  const priorConfigDigest: unknown = value.prior_config_digest;

  if (!isStringValue(priorConfigDigest) || !digestPattern.test(priorConfigDigest)) return false;
  const targetConfigDigest: unknown = value.target_config_digest;

  if (!isStringValue(targetConfigDigest) || !digestPattern.test(targetConfigDigest)) return false;
  const targetRuntimeCodeDigest: unknown = value.target_runtime_code_digest;

  if (!isStringValue(targetRuntimeCodeDigest) || !digestPattern.test(targetRuntimeCodeDigest)) return false;
  const targetSchemaDigest: unknown = value.target_schema_digest;

  if (!isStringValue(targetSchemaDigest) || !digestPattern.test(targetSchemaDigest)) return false;
  const attempt: unknown = value.attempt;

  if (!isNumberValue(attempt) || !Number.isSafeInteger(attempt) || attempt <= 0) return false;
  const priorWork: unknown = value.prior_work;

  if (!validateWorkState(priorWork)) return false;
  const identity: unknown = value.identity;

  if (!isPlainRecord(identity)) return false;

  if (
    !(
      identity.repository_id === priorWork.binding.repository_id &&
      canonicalJson(identity.project_ids) === canonicalJson(priorWork.binding.project_ids) &&
      identity.integrations_digest === priorWork.binding.integrations_digest &&
      identity.work_id === priorWork.binding.lifecycle_work_id
    )
  )
    return false;

  if (priorWork.binding.config_digest !== priorConfigDigest) return false;

  if (
    !sameJsonValue(
      value.successor_binding,
      historicalCorrectiveSuccessorBinding(priorWork.binding, {
        targetConfigDigest,
        targetRuntimeCodeDigest,
        targetSchemaDigest,
      }),
    )
  )
    return false;
  const priorVersion: unknown = value.prior_work_version;

  if (!validVersion(priorVersion)) return false;

  if (priorVersion.revision !== priorWork.revision) return false;

  if (priorVersion.digest !== canonicalJsonDigest(priorWork)) return false;
  const workVersion: unknown = value.work_version;

  if (!validVersion(workVersion)) return false;

  if (workVersion.revision !== priorVersion.revision + 1) return false;
  const nativeSessionHandle: unknown = value.native_session_handle;

  if (!isStringValue(nativeSessionHandle) || nativeSessionHandle.length === 0) return false;
  const createdAt: unknown = value.created_at;

  if (!isStringValue(createdAt) || !Number.isFinite(Date.parse(createdAt))) return false;

  return value.rights_granted === false && value.accepted_result === false && value.runtime_acceptance === false;
}

/** Structural receipt validation used by the stored-history loader and tests. */
export function validateHistoricalCorrectiveSuccessorReceipt(value: unknown): HistoricalCorrectiveSuccessorReceipt {
  requireSuccessor(exactKeys(value, receiptKeys), 'successor receipt fields are invalid');

  if (!isHistoricalCorrectiveSuccessorReceipt(value))
    historicalCorrectiveSuccessorDeny('successor receipt binding history is not continuous');

  return value;
}

/**
 * The one successor-join predicate for retained A-bound evidence on a
 * successor-bound Work: the Host-stored receipt must join the exact Work,
 * attempt and base run, its successor binding must equal the current Work
 * binding on every plane, and the successor binding must derive from the
 * retained prior binding by changing only the configuration/runtime-code/
 * schema planes. Absent or foreign receipts join nothing (fail-closed).
 */
function historicalCorrectiveSuccessorJoin(input: {
  readonly receipt: HistoricalCorrectiveSuccessorReceipt | null | undefined;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly work: WorkState;
}): HistoricalCorrectiveSuccessorReceipt | null {
  const receipt = input.receipt ?? null;

  if (!receipt) return null;
  const { identity, attempt, work } = input;

  const joined =
    canonicalJsonDigest(receipt.identity) === canonicalJsonDigest(identity) &&
    receipt.attempt === attempt &&
    receipt.prior_work.binding.lifecycle_work_id === identity.work_id &&
    receipt.prior_work.execution.run_id === work.execution.run_id &&
    canonicalJsonDigest(receipt.successor_binding) === canonicalJsonDigest(work.binding) &&
    receipt.target_config_digest === work.binding.config_digest &&
    receipt.target_runtime_code_digest === work.binding.runtime_code_digest &&
    receipt.target_schema_digest === work.binding.schema_digest &&
    receipt.prior_config_digest === receipt.prior_work.binding.config_digest &&
    canonicalJsonDigest(receipt.successor_binding) ===
      canonicalJsonDigest(
        historicalCorrectiveSuccessorBinding(receipt.prior_work.binding, {
          targetConfigDigest: receipt.target_config_digest,
          targetRuntimeCodeDigest: receipt.target_runtime_code_digest,
          targetSchemaDigest: receipt.target_schema_digest,
        }),
      );

  return joined ? receipt : null;
}

/**
 * The Work's own correction-authorization record for one generation: the
 * authority `authorizeCorrectiveExecution` appended in the same transaction
 * that advanced `correction_count` to that generation. Record identity
 * (`correction_authorization-<generation>`), schema and approval decision
 * are the binding the Host-validated Work state carries; the artifact bytes
 * themselves are read and strictly B-checked by the lease/claim owners.
 */
function currentCorrectiveAuthorityReference(
  work: Pick<WorkState, 'lifecycle'>,
  generation: number,
): WorkState['lifecycle']['references'][number] | undefined {
  return work.lifecycle.references.findLast(
    (ref) =>
      ref.kind === 'correction_authorization' &&
      ref.record_id === 'correction_authorization-' + generation &&
      ref.artifact_schema === 'CorrectiveAssignmentAuthorization/v1' &&
      ref.decision === 'approved',
  );
}

/**
 * The successor join plus the fresh-generation advance: the joined
 * generation must ADVANCE BEYOND the correction count retained in the
 * receipt's prior Work and must be bound by that generation's own
 * correction-authorization record in the current Work. A settled
 * generation authorized under the prior configuration (count preserved by
 * the successor transaction) therefore never joins: its count does not
 * advance past the prior count. Absent/foreign receipts join nothing.
 */
export function historicalCorrectiveFreshSuccessorJoin(input: {
  readonly receipt: HistoricalCorrectiveSuccessorReceipt | null | undefined;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly work: WorkState;
}): HistoricalCorrectiveSuccessorReceipt | null {
  const join = historicalCorrectiveSuccessorJoin(input);

  if (!join) return null;
  const generation = input.work.lifecycle.assurance.correction_count;

  return generation > join.prior_work.lifecycle.assurance.correction_count &&
    currentCorrectiveAuthorityReference(input.work, generation)
    ? join
    : null;
}

/**
 * True only when authorize has issued the current corrective generation
 * under the current binding: the journal's corrective generation equals
 * the Work correction count, that generation is bound by its own
 * correction-authorization record in the Work (and, when the journal
 * execution names its authorization artifact, by that exact reference),
 * and — when a successor receipt is supplied — the generation advances
 * beyond the count retained in the receipt's prior Work, so a settled
 * prior-configuration generation is never fresh under the successor.
 */
export function hasFreshCorrectiveGeneration(
  work: Pick<WorkState, 'lifecycle'>,
  journalState: {
    readonly corrective_execution?: {
      readonly correction_generation: number;
      readonly authorization?: {
        readonly schema: string;
        readonly path: string;
        readonly sha256: string;
      } | null;
    } | null;
  },
  receipt?: HistoricalCorrectiveSuccessorReceipt | null,
): boolean {
  const generation = work.lifecycle.assurance.correction_count;

  if (generation < 1) return false;
  const execution = journalState.corrective_execution;

  if (execution?.correction_generation !== generation) return false;

  if (receipt && generation <= receipt.prior_work.lifecycle.assurance.correction_count) return false;
  const reference = currentCorrectiveAuthorityReference(work, generation);

  if (!reference) return false;
  const authorization = execution.authorization;

  return (
    !authorization ||
    (reference.artifact_schema === authorization.schema &&
      reference.path === authorization.path &&
      reference.sha256 === authorization.sha256)
  );
}

export interface HistoricalCorrectiveAuthorizationBinding {
  readonly config_digest: string;
  readonly scope_digest: string;
  readonly workflow_id: string;
  readonly work_id: string;
  readonly implementation_paths: readonly string[];
}

/**
 * Accept the retained A-bound scoped Source authorization on a
 * successor-bound Work only through the successor join: the Host receipt
 * joins the artifact's exact prior configuration, scope revision, workflow
 * and implementation paths (verified against the retained prior Work in
 * the receipt), and a fresh corrective generation must have been
 * authorized under B: the joined generation advances beyond the retained
 * prior correction count and is bound by its own correction-authorization
 * record (see `historicalCorrectiveFreshSuccessorJoin`), so a settled
 * prior-configuration generation never joins even when a caller reports
 * `correctionAuthorized`. Callers still verify every other binding against
 * the current Work/request; intake artifact bytes are never rewritten.
 */
export function historicalCorrectiveAuthorizationConfigMatches(input: {
  readonly receipt: HistoricalCorrectiveSuccessorReceipt | null | undefined;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly work: WorkState;
  readonly authorization: HistoricalCorrectiveAuthorizationBinding;
  readonly currentConfigDigest: string;
  readonly correctionAuthorized: boolean;
}): boolean {
  if (input.authorization.config_digest === input.currentConfigDigest) return true;

  if (!input.correctionAuthorized) return false;
  const join = historicalCorrectiveFreshSuccessorJoin(input);

  if (!join) return false;
  const prior = join.prior_work.binding;

  return (
    input.authorization.config_digest === join.prior_config_digest &&
    input.authorization.config_digest === prior.config_digest &&
    input.authorization.scope_digest === prior.work_source_revision &&
    input.authorization.workflow_id === prior.workflow_id &&
    input.authorization.work_id === prior.lifecycle_work_id &&
    canonicalJsonDigest([...input.authorization.implementation_paths].sort()) ===
      canonicalJsonDigest([...prior.implementation_paths].sort())
  );
}

/**
 * Accept a retained A-bound preparation record through the same fresh
 * successor join as the scoped authorization (advanced generation bound
 * by its own correction-authorization record; settled prior generations
 * never join).
 */
export function historicalCorrectivePreparationConfigMatches(input: {
  readonly receipt: HistoricalCorrectiveSuccessorReceipt | null | undefined;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly work: WorkState;
  readonly configDigest: string;
  readonly correctionAuthorized: boolean;
}): boolean {
  if (input.configDigest === input.work.binding.config_digest) return true;

  if (!input.correctionAuthorized) return false;
  const join = historicalCorrectiveFreshSuccessorJoin(input);

  return (
    join !== null &&
    input.configDigest === join.prior_config_digest &&
    input.configDigest === join.prior_work.binding.config_digest
  );
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}
