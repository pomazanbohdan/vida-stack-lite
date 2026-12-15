// oxlint-disable-next-line import/no-cycle -- HostStateError is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError } from '../orchestration/mastra-session-ledger.js';
import { isPlainRecord } from '../contracts/canonical-json-core.js';

/**
 * Typed boundary for the governance stored-row inspection gates decoded by
 * host-state.ts (anti-slop campaign B-E19, the governance inspection site of
 * the B-E18 Seam C inventory).
 *
 * Placement decision (cohesion): a new sibling boundary module rather than an
 * extension of host-persisted-row.ts. host-persisted-row.ts owns byte-level
 * persisted-row decoding only - its charter states "Domain eligibility and
 * Host rights stay with their owners" and its failures are plain Errors -
 * while the migrated gates are governance-domain eligibility checks that must
 * re-throw the HostStateError class the boundary modules own. One boundary
 * module per payload domain matches the existing campaign seams (task-source,
 * repair, receipt).
 *
 * Extraction record (B-E19 evidence, rg + decoder windows only):
 *
 * - Seam C governance inspection site (host-state inspectHostWorkspaceDatabase,
 *   the agent_host_governance map): each row decoded by
 *   decodeWorkspaceSqlRow('agent_host_governance', ...) passed through two
 *   consecutive requireState gates in legacy order - the plain-object gate
 *   under 'workspace inspection governance must be an object', then the
 *   governance-kind membership gate (['operation', 'approval']) under
 *   'workspace inspection governance integrity differs'. The row state passes
 *   through unvalidated into the HostWorkspaceInspection/v1 result, which the
 *   caller freezes with freezeJsonValue. Consumer count: one call site (the
 *   inspection map). Inspection consumers: the trusted-host composition path
 *   and the named governance suites (bun/host-state.test.ts readonly canonical
 *   workspace inspection test; edictum-workflow-completeness workflow proof
 *   composition test).
 * - Payload shape (documented, deliberately not enforced here): governance
 *   rows carry an OperationReservation ('OperationReservation/v1') or a
 *   WorkflowApprovalConsumptionRecord ('EdictumWorkflowApprovalConsumption/v1')
 *   payload, owner-validated by #governanceRead through the edictum-boundary
 *   validators and written by #governanceWrite. The inspection reader is a
 *   read-only diagnostic over canonical existing rows; adding owner validation
 *   here would change accept behaviour (inspection currently accepts any
 *   plain-object governance payload), so the migrated gates stay verbatim.
 *
 * Single-owner decision: this module owns the governance inspection gates
 * migrated verbatim from host-state; the point-read owner path
 * (#governanceRead) keeps its edictum-boundary owner validation at its
 * original position.
 */

function requireGovernanceBoundaryState(condition: boolean, message: string): asserts condition {
  if (!condition) throw new HostStateError(message);
}

/**
 * Seam C governance inspection site: the two legacy requireState gates
 * migrated verbatim from host-state's inspectHostWorkspaceDatabase governance
 * map - the plain-object gate under 'workspace inspection governance must be
 * an object', then the governance-kind membership gate under 'workspace
 * inspection governance integrity differs', in the legacy order under the
 * legacy messages, re-throwing the identical HostStateError class. The asserted
 * return type restores the plain-record narrowing the legacy inline predicate
 * gave the caller's returned inspection entry.
 */
export function assertGovernanceInspectionRow(
  state: unknown,
  kind: string,
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim legacy dictionary contract: the asserted narrowing keeps the legacy unknown-valued inspection-entry shape the migrated inline predicate gave the caller (B-E19 byte-exact scope).
): asserts state is Record<string, unknown> {
  requireGovernanceBoundaryState(isPlainRecord(state), 'workspace inspection governance must be an object');
  requireGovernanceBoundaryState(
    ['operation', 'approval'].includes(kind),
    'workspace inspection governance integrity differs',
  );
}
