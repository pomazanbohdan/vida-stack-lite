import type { Database } from 'bun:sqlite';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  HostStateStore,
  type RuntimeCodeRebindRequest,
  type RuntimeCodeRebindVerifier,
  type StateVersion,
  type WorkIdentity,
} from '../../src/host-state.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { presentSnapshot, requiredLease, requiredValue, type PresentHostSnapshot } from './host-state-test-shared.ts';

export function runtimeCodeFixtureRequest(
  workIdentity: WorkIdentity,
  current: PresentHostSnapshot,
  journal: { readonly version: StateVersion; readonly state: MastraSessionLedgerState },
  owner: 'current' | 'foreign' = 'foreign',
): Parameters<HostStateStore['commitQualifiedRuntimeCodeContinuation']>[0] {
  const source = requiredValue(journal.state.source_scope, 'foreign-owner code request Source');
  const codePaths = source.entries.map((entry) => entry.path).sort();

  return {
    schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
    identity: workIdentity,
    attempt: journal.state.attempt,
    nativeSessionHandle: requiredLease(current.work).thread_id + (owner === 'foreign' ? '-foreign' : ''),
    leaseGeneration: requiredLease(current.work).generation,
    expectedWork: current.workVersion,
    expectedLedger: current.ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: current.maintenanceGeneration,
    originalSourceScopeDigest: current.work.binding.work_source_revision,
    journalSourceScopeDigest: source.digest,
    oldRuntimeCodeDigest: current.work.binding.runtime_code_digest,
    currentRuntimeCodeDigest: canonicalJsonDigest('fixture-foreign-owner-code'),
    oldRuntimeCodePaths: codePaths,
    currentRuntimeCodePaths: codePaths,
    oldManifestRef: '.agent/work/fixture-code/old-manifest.json',
    oldManifestDigest: canonicalJsonDigest('fixture-old-manifest'),
    oldInstallRef: '.agent/work/fixture-code/old-install.json',
    currentManifestRef: '.agent/work/fixture-code/new-manifest.json',
    currentManifestDigest: canonicalJsonDigest('fixture-new-manifest'),
    currentInstallRef: '.agent/work/fixture-code/new-install.json',
    systemUpdateRef: '.agent/work/fixture-code/new-install.json',
    systemUpdateOperationId: 'fixture-foreign-owner-update',
    nativeSelfAttestationDigest: canonicalJsonDigest('fixture-foreign-owner-attestation'),
  };
}

export function runtimeCodeRebindVerifier(
  principal: string,
  pointer: (
    request: RuntimeCodeRebindRequest,
  ) => Partial<Record<'owner_no_call_pointer' | 'owner_correction_pointer' | 'synthesis_correction_digest', string>>,
  authorizationPrincipal: (request: RuntimeCodeRebindRequest) => string = () => principal,
): RuntimeCodeRebindVerifier {
  return {
    principal,
    verify: (request) => ({
      schema: 'VidaRuntimeCodeRebindAuthorization/v1',
      request_digest: canonicalJsonDigest(request),
      principal: authorizationPrincipal(request),
      forward_operation_id: request.forwardOperationId,
      parent_manifest_digest: request.parentManifestDigest,
      successor_manifest_digest: request.successorManifestDigest,
      ...pointer(request),
    }),
  };
}

export function suspendPresent(request: Parameters<typeof suspendLocalWork>[0]): PresentHostSnapshot {
  return presentSnapshot(suspendLocalWork(request));
}

export function reserveRequiredOperation(
  target: HostStateStore,
  storeId: string,
  operationKey: string,
  requestDigest: string,
): NonNullable<ReturnType<HostStateStore['reserveOperation']>> {
  const reservation = target.reserveOperation(storeId, operationKey, requestDigest);

  if (!reservation) throw new Error('expected operation reservation fixture');

  return reservation;
}

export function continuationReceiptPayload(db: Database, workspaceId: string, label: string): string {
  return requiredValue(
    db
      .query<{ payload: string }, [string]>(
        'SELECT payload FROM agent_host_delivered_work_continuation WHERE workspace_id=?',
      )
      .get(workspaceId),
    label,
  ).payload;
}
