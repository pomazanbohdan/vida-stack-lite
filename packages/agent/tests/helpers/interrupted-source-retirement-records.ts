import { expect } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { parseWorkflowApprovalConsumptionRecord } from '../../src/governance/workflow-approval-consumption-contract.ts';
import type { AssignmentAttempt, StateVersion, WorkIdentity } from '../../src/host-state.ts';
import type { MastraLedgerItem, MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import type { WorkflowSessionReservation } from '../../src/runtime-kernel.ts';

export function hasReservation(
  item: MastraLedgerItem | undefined,
): item is MastraLedgerItem & { readonly host_reservation: WorkflowSessionReservation } {
  return item?.host_reservation !== undefined;
}

export function legacyJournalState(state: MastraSessionLedgerState) {
  const legacyItems = (items: readonly MastraLedgerItem[]) =>
    items.map((item) => {
      if (!hasReservation(item)) return item;

      const reservation = item.host_reservation,
        authorization = reservation.authorization;

      return {
        ...item,
        host_reservation: {
          ...reservation,
          receipt: { ...reservation.receipt, attempt: withoutCorrectionFields(reservation.receipt.attempt) },
          authorization:
            authorization === null
              ? null
              : {
                  ...authorization,
                  receipt: {
                    ...authorization.receipt,
                    attempt: withoutCorrectionFields(authorization.receipt.attempt),
                  },
                },
        },
      };
    });

  return {
    ...state,
    items: legacyItems(state.items),
    completed: state.completed.map((step) => ({ ...step, items: legacyItems(step.items) })),
  };
}

export function requireValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Missing ${label} in synthetic fixture`);

  return value;
}

export function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error(`Invalid ${label} in synthetic fixture`);

  return value;
}

export function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return typeof value === 'function';
}

export function requireFunction(value: unknown, label: string): (...args: unknown[]) => unknown {
  if (!isUnknownFunction(value)) throw new Error(`Invalid ${label} in synthetic fixture`);

  return (...args: unknown[]) => value.call(undefined, ...args);
}

export function withoutCorrectionFields(attempt: AssignmentAttempt) {
  const { correction_generation: _generation, correction_authorization: _authorization, ...legacyAttempt } = attempt;

  return legacyAttempt;
}

function requireString(value: unknown, label: string): string {
  if (!isStringValue(value)) throw new Error(`Invalid ${label} in synthetic fixture`);

  return value;
}

function requireStrings(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`Invalid ${label} in synthetic fixture`);

  return value.map((entry) => requireString(entry, label));
}

function requireStateVersion(value: unknown, label: string): StateVersion {
  const version = requireRecord(value, label);

  if (!isNumberValue(version.revision) || !Number.isSafeInteger(version.revision) || !isStringValue(version.digest))
    throw new Error(`Invalid ${label} in synthetic fixture`);

  return { revision: version.revision, digest: version.digest };
}

export function requireRetirementInspection(value: unknown) {
  const result = requireRecord(value, 'retirement inspection'),
    request = requireRecord(result.request, 'retirement inspection request'),
    identity = requireRecord(request.identity, 'retirement identity'),
    projectIds = requireStrings(identity.project_ids, 'project IDs');

  if (
    result.status !== 'interrupted_source_retirement_inspected' ||
    !isNumberValue(request.attempt) ||
    !Number.isSafeInteger(request.attempt) ||
    !isNumberValue(request.expectedMaintenanceGeneration) ||
    !Number.isSafeInteger(request.expectedMaintenanceGeneration)
  )
    throw new Error('Invalid retirement inspection in synthetic fixture');

  const workIdentity: WorkIdentity = {
    repository_id: requireString(identity.repository_id, 'repository ID'),
    project_ids: projectIds,
    integrations_digest: requireString(identity.integrations_digest, 'integrations digest'),
    work_id: requireString(identity.work_id, 'work ID'),
  };

  return {
    status: 'interrupted_source_retirement_inspected',
    owner_thread_id: requireString(result.owner_thread_id, 'owner thread ID'),
    request: {
      identity: workIdentity,
      attempt: request.attempt,
      actionId: requireString(request.actionId, 'action ID'),
      issueId: requireString(request.issueId, 'issue ID'),
      expectedWork: requireStateVersion(request.expectedWork, 'work version'),
      expectedLedger: requireStateVersion(request.expectedLedger, 'ledger version'),
      expectedJournal: requireStateVersion(request.expectedJournal, 'journal version'),
      expectedMaintenanceGeneration: request.expectedMaintenanceGeneration,
    },
  };
}

export type GovernanceApprovalRow = {
  readonly store_id: string;
  readonly record_key: string;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
};

export function readPersistedApproval(
  database: Database,
  workspace: string,
  approval: ReturnType<typeof parseWorkflowApprovalConsumptionRecord>,
) {
  const row = requireValue(
    database
      .query<GovernanceApprovalRow, [string, string, string]>(
        "SELECT store_id,record_key,revision,payload,digest FROM agent_host_governance WHERE workspace_id=? AND store_id=? AND kind='approval' AND record_key=?",
      )
      .get(workspace, approval.store_id, canonicalJsonDigest(approval.binding)),
    'persisted protected approval',
  );

  const record = parseWorkflowApprovalConsumptionRecord(JSON.parse(row.payload));
  expect(row.digest).toBe(
    canonicalJsonDigest({
      workspace_id: workspace,
      store_id: row.store_id,
      kind: 'approval',
      record_key: row.record_key,
      revision: row.revision,
      payload: record,
    }),
  );

  return { row, record };
}
