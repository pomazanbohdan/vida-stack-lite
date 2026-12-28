/**
 * Leaf owner for the maintenance-fence contract cluster: the fence binding,
 * fence, receipt and release-authorization/verifier contracts, and their
 * checked parsers. Host-state, the payload boundaries and the continuation
 * cluster can import them without the ledger value edge; the ledger keeps
 * its own fence call sites by importing checkedMaintenanceFence from this
 * module. The maintenance id pattern moved verbatim to the host-state-error
 * leaf (B-E20bz13 SCC segment 3); this module imports it back from there.
 * This module is a leaf: its only imports are the host-state-error
 * leaf and the contract record/predicate primitives, none of which import
 * the ledger.
 */
import { HostStateError, hashPattern, maintenanceIdPattern } from './host-state-error.js';
import { isRecord } from '../contracts/forward-controller-values.js';
import {
  hasExactKeys,
  isNumberValue,
  isStringArrayValue as isStringArray,
  isStringValue,
} from '../contracts/predicate-primitives.js';

function requireFence(condition: boolean, message: string): asserts condition {
  if (!condition) throw new HostStateError(message);
}

export interface MaintenanceFenceBinding {
  readonly schema: 'MaintenanceFenceBinding/v1';
  readonly project_ids: readonly string[];
  readonly operation_id: string;
  readonly manifest_digest: string;
  readonly request_digest: string;
  readonly bindings_digest: string;
  readonly closure_digest: string;
  readonly bundle_digest: string;
}

export interface MaintenanceFence {
  readonly schema: 'MaintenanceFence/v1';
  readonly workspace_id: string;
  readonly revision: number;
  readonly generation: number;
  readonly status: 'held' | 'released';
  readonly binding: MaintenanceFenceBinding;
  readonly token_digest: string;
}

export interface MaintenanceFenceReceipt {
  readonly fence: MaintenanceFence;
  readonly token: string;
}

export interface MaintenanceReleaseAuthorization {
  readonly schema: 'MaintenanceReleaseAuthorization/v1';
  readonly principal: string;
  readonly fence_digest: string;
  readonly closure_digest: string;
  readonly bundle_digest: string;
}

export interface MaintenanceReleaseVerifier {
  readonly principal: string;
  readonly projectIds: readonly string[];
  readonly verify: (
    fence: MaintenanceFence,
  ) => MaintenanceReleaseAuthorization | null | Promise<MaintenanceReleaseAuthorization | null>;
  /** Trusted operation owner; called synchronously on this connection inside acquisition's immediate transaction. */
  /** Verify retained applied/released profile evidence, current files and the exact
   * single-use grant inside acquisition. Return the approved held fence digest. */
  readonly verifyFirstProfileRollover?: (released: MaintenanceFence, held: MaintenanceFence) => string;
  readonly verifyAcquisition?: (binding: MaintenanceFenceBinding, prior: MaintenanceFence | null) => void;
}

const bindingKeys = [
  'schema',
  'project_ids',
  'operation_id',
  'manifest_digest',
  'request_digest',
  'bindings_digest',
  'closure_digest',
  'bundle_digest',
] as const;

const fenceKeys = ['schema', 'workspace_id', 'revision', 'generation', 'status', 'binding', 'token_digest'] as const;

function isFenceDigest(value: unknown): value is string {
  return isStringValue(value) && hashPattern.test(value);
}

function isFenceCounter(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0;
}

function assertMaintenanceBinding(value: unknown): asserts value is MaintenanceFenceBinding {
  requireFence(hasExactKeys(value, bindingKeys), 'maintenance binding invalid');
  const candidate = value;
  const projectIds: unknown = candidate.project_ids;

  requireFence(
    candidate.schema === 'MaintenanceFenceBinding/v1' &&
      isStringArray(projectIds) &&
      projectIds.length > 0 &&
      projectIds.every((id) => maintenanceIdPattern.test(id)) &&
      projectIds.every((id, index) => index === 0 || projectIds[index - 1]! < id) &&
      isStringValue(candidate.operation_id) &&
      maintenanceIdPattern.test(candidate.operation_id) &&
      [
        candidate.manifest_digest,
        candidate.request_digest,
        candidate.bindings_digest,
        candidate.closure_digest,
        candidate.bundle_digest,
      ].every(isFenceDigest),
    'maintenance binding invalid',
  );
}

export function checkedMaintenanceBinding(value: unknown): MaintenanceFenceBinding {
  assertMaintenanceBinding(value);

  return value;
}

function assertMaintenanceFence(value: unknown): asserts value is MaintenanceFence {
  requireFence(isRecord(value), 'maintenance fence invalid');
  const fence = value;

  checkedMaintenanceBinding(fence.binding);
  requireFence(
    hasExactKeys(fence, fenceKeys) &&
      fence.schema === 'MaintenanceFence/v1' &&
      isFenceDigest(fence.workspace_id) &&
      isNumberValue(fence.revision) &&
      isFenceCounter(fence.revision) &&
      isNumberValue(fence.generation) &&
      isFenceCounter(fence.generation) &&
      (fence.status === 'held' || fence.status === 'released') &&
      isFenceDigest(fence.token_digest),
    'maintenance fence invalid',
  );
}

export function checkedMaintenanceFence(value: unknown): MaintenanceFence {
  assertMaintenanceFence(value);

  return value;
}
