import { createHash } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { runtimeConfigDigest, type AgentRuntimeConfig } from '../config/runtime-config.js';
import {
  deliveredContinuationProofBinding,
  validateClosedConfigRebindProof,
  validateClosedConfigTransitionProof,
  type DeliveredContinuationProof,
} from './delivered-work-continuation.js';
import type { StateVersion, WorkIdentity, WorkState } from '../host-state.js';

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

function requireSuccessor(condition: unknown, cause: string): asserts condition {
  if (!condition) historicalCorrectiveSuccessorDeny(cause);
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return isPlainRecord(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort());
}

function validVersion(value: unknown): value is StateVersion {
  return (
    exactKeys(value, ['revision', 'digest']) &&
    Number.isSafeInteger(value.revision) &&
    (value.revision as number) > 0 &&
    typeof value.digest === 'string' &&
    digestPattern.test(value.digest)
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
  const request = value as unknown as HistoricalCorrectiveSuccessorRequest;
  const proof =
    isPlainRecord(request.sourceTransition) && request.sourceTransition.status === 'closed_config_rebind_proven'
      ? validateClosedConfigRebindProof(request.sourceTransition)
      : validateClosedConfigTransitionProof(request.sourceTransition);
  requireSuccessor(
    isPlainRecord(request.identity) &&
      exactKeys(request.identity, ['repository_id', 'project_ids', 'integrations_digest', 'work_id']) &&
      typeof request.identity.repository_id === 'string' &&
      request.identity.repository_id.length > 0 &&
      Array.isArray(request.identity.project_ids) &&
      request.identity.project_ids.length > 0 &&
      request.identity.project_ids.every(
        (project, index) =>
          typeof project === 'string' &&
          project.length > 0 &&
          (index === 0 || request.identity.project_ids[index - 1]! < project),
      ) &&
      typeof request.identity.integrations_digest === 'string' &&
      digestPattern.test(request.identity.integrations_digest) &&
      typeof request.identity.work_id === 'string' &&
      request.identity.work_id.length > 0 &&
      Number.isSafeInteger(request.attempt) &&
      request.attempt > 0 &&
      validVersion(request.expectedWork) &&
      validVersion(request.expectedLedger) &&
      validVersion(request.expectedJournal) &&
      Number.isSafeInteger(request.expectedMaintenanceGeneration) &&
      request.expectedMaintenanceGeneration >= 0 &&
      typeof request.nativeSessionHandle === 'string' &&
      request.nativeSessionHandle.length > 0 &&
      request.nativeSessionHandle.length <= 256 &&
      request.nativeSessionHandle.trim() === request.nativeSessionHandle &&
      !/\p{Cc}/u.test(request.nativeSessionHandle) &&
      isPlainRecord(request.config) &&
      isPlainRecord(request.config.workflows) &&
      isPlainRecord(request.config.repository) &&
      typeof request.config.repository.repository_id === 'string' &&
      typeof request.targetRuntimeCodeDigest === 'string' &&
      digestPattern.test(request.targetRuntimeCodeDigest) &&
      typeof request.targetSchemaDigest === 'string' &&
      digestPattern.test(request.targetSchemaDigest),
    'request identity, CAS versions, configuration B or target planes are invalid',
  );
  return { ...request, sourceTransition: proof };
}

function retainedFileMatches(root: string, path: string, expectedSha256: string, cause: string): void {
  let bytes: Buffer;
  try {
    bytes = requireSafeRepositoryAccess(root).readBytes(path, 'historical corrective transition record');
  } catch {
    historicalCorrectiveSuccessorDeny(cause);
  }
  requireSuccessor(createHash('sha256').update(bytes!).digest('hex') === expectedSha256, cause);
}

/**
 * D-3 join verification: the Host itself resolves the retained operation
 * record of the existing owning transition operation (operation and
 * receipt bytes are hash-checked from the repository), joins the A
 * baseline to B on the configuration, runtime-code and schema planes, and
 * never lets caller-supplied material select the proof.
 */
export function verifyHistoricalCorrectiveTransitionJoin(input: {
  readonly root: string;
  readonly workspaceId: string;
  readonly identity: WorkIdentity;
  readonly priorBinding: WorkState['binding'];
  readonly config: AgentRuntimeConfig;
  readonly targetRuntimeCodeDigest: string;
  readonly targetSchemaDigest: string;
  readonly sourceTransition: DeliveredContinuationProof;
}): void {
  const { priorBinding, sourceTransition } = input,
    binding = deliveredContinuationProofBinding(sourceTransition);
  requireSuccessor(binding.workspace_id === input.workspaceId, 'transition workspace differs from the Host workspace');
  requireSuccessor(
    canonicalJson(binding.project_ids) === canonicalJson(input.identity.project_ids),
    'transition projects differ from the work identity',
  );
  requireSuccessor(
    sourceTransition.baseline_config_digest === priorBinding.config_digest,
    'transition baseline differs from the retained A binding',
  );
  requireSuccessor(
    sourceTransition.transition.target_config_digest === runtimeConfigDigest(input.config),
    'transition target differs from the current configuration B',
  );
  requireSuccessor(
    priorBinding.config_digest !== sourceTransition.transition.target_config_digest,
    'work is already bound to the transition target configuration',
  );
  if (sourceTransition.status === 'closed_config_rebind_proven') {
    const transition = sourceTransition.transition;
    retainedFileMatches(
      input.root,
      transition.operation_path,
      transition.operation_sha256,
      'transition operation record differs from its retained bytes',
    );
    retainedFileMatches(
      input.root,
      transition.receipt_path,
      transition.receipt_sha256,
      'transition receipt record differs from its retained bytes',
    );
    requireSuccessor(
      transition.repository_id === input.identity.repository_id &&
        transition.prior_runtime_code_digest === priorBinding.runtime_code_digest &&
        transition.target_runtime_code_digest === input.targetRuntimeCodeDigest &&
        transition.target_schema_digest === input.targetSchemaDigest,
      'transition runtime-code or schema plane differs from the accepted current bundle',
    );
    return;
  }
  const transition = sourceTransition.transition;
  retainedFileMatches(
    input.root,
    transition.operation_path,
    transition.operation_sha256,
    'transition operation record differs from its retained bytes',
  );
  retainedFileMatches(
    input.root,
    transition.receipt_path,
    transition.receipt_sha256,
    'transition receipt record differs from its retained bytes',
  );
  requireSuccessor(
    transition.fence.status === 'released' &&
      transition.fence.workspace_id === input.workspaceId &&
      canonicalJson(transition.fence.binding.project_ids) === canonicalJson(input.identity.project_ids),
    'transition released fence differs from the Host workspace or work identity',
  );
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

/** Structural receipt validation used by the stored-history loader and tests. */
export function validateHistoricalCorrectiveSuccessorReceipt(value: unknown): HistoricalCorrectiveSuccessorReceipt {
  requireSuccessor(exactKeys(value, receiptKeys), 'successor receipt fields are invalid');
  const receipt = value as unknown as HistoricalCorrectiveSuccessorReceipt;
  requireSuccessor(
    receipt.schema === 'HistoricalCorrectiveSuccessorReceipt/v1' &&
      typeof receipt.operation_id === 'string' &&
      receipt.operation_id.length > 0 &&
      [
        receipt.transition_digest,
        receipt.prior_config_digest,
        receipt.target_config_digest,
        receipt.target_runtime_code_digest,
        receipt.target_schema_digest,
      ].every((entry) => typeof entry === 'string' && digestPattern.test(entry)) &&
      Number.isSafeInteger(receipt.attempt) &&
      receipt.attempt > 0 &&
      validateWorkState(receipt.prior_work) &&
      sameBindingIdentity(receipt.prior_work.binding, receipt.identity) &&
      receipt.prior_work.binding.config_digest === receipt.prior_config_digest &&
      sameJsonValue(
        receipt.successor_binding,
        historicalCorrectiveSuccessorBinding(receipt.prior_work.binding, {
          targetConfigDigest: receipt.target_config_digest,
          targetRuntimeCodeDigest: receipt.target_runtime_code_digest,
          targetSchemaDigest: receipt.target_schema_digest,
        }),
      ) &&
      validVersion(receipt.prior_work_version) &&
      receipt.prior_work_version.revision === receipt.prior_work.revision &&
      receipt.prior_work_version.digest === canonicalJsonDigest(receipt.prior_work) &&
      validVersion(receipt.work_version) &&
      receipt.work_version.revision === receipt.prior_work_version.revision + 1 &&
      typeof receipt.native_session_handle === 'string' &&
      receipt.native_session_handle.length > 0 &&
      typeof receipt.created_at === 'string' &&
      Number.isFinite(Date.parse(receipt.created_at)) &&
      receipt.rights_granted === false &&
      receipt.accepted_result === false &&
      receipt.runtime_acceptance === false,
    'successor receipt binding history is not continuous',
  );
  return receipt;
}

function sameBindingIdentity(binding: WorkState['binding'], identity: WorkIdentity): boolean {
  return (
    binding.repository_id === identity.repository_id &&
    canonicalJson(binding.project_ids) === canonicalJson(identity.project_ids) &&
    binding.integrations_digest === identity.integrations_digest &&
    binding.lifecycle_work_id === identity.work_id
  );
}

function sameJsonValue(left: unknown, right: unknown): boolean {
  return canonicalJson(left) === canonicalJson(right);
}
