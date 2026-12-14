import type { Database } from 'bun:sqlite';
import { sessionHandoffDatabaseRelativePath } from '../config/project-paths.js';
import {
  openAdmittedWorkspaceDatabase,
  closeWorkspaceDatabaseWithAdmission,
} from '../config/storage-read-admission.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { validateWorkState as validWork } from '../contracts/work-state-schema.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { coordinationLedgerDigest, sameCoordinationStrings, type CoordinationLedger } from '../contracts/envelopes.js';
import type { StateVersion } from '../host-state-types.js';
import { deriveWorkspaceId } from '../workspace-identity.js';
import type { AgentRuntimeConfig } from '../config/runtime-config.js';
import { correctiveExecutionSchema, validateWorkSessionBinding } from './final-assurance.js';

type Row = { revision: number; payload: string; digest: string; value: unknown };

type InspectionEvidence = {
  readonly journal_version: StateVersion | null;
  readonly work_version: StateVersion | null;
  readonly ledger_version: StateVersion | null;
};

type LocalSessionDiagnosis = {
  readonly reason:
    | 'session_absent'
    | 'preparation_incomplete'
    | 'pending_observation'
    | 'expired_lease'
    | 'persisted_snapshot';
  readonly evidence: InspectionEvidence;
  readonly advisory_routes: readonly 'recover-unprepared-work'[];
  readonly rights_granted: false;
};

/** Classifies validated snapshot predicates; suggested inspection supplies no recovery authority. */
function localSessionDiagnosis(
  evidence: InspectionEvidence,
  hasLease: boolean,
  expired: boolean,
  hasPending: boolean,
): LocalSessionDiagnosis {
  const incomplete = evidence.work_version !== null && evidence.journal_version === null && hasLease;

  const reason = incomplete
    ? 'preparation_incomplete'
    : hasPending
      ? 'pending_observation'
      : hasLease && expired
        ? 'expired_lease'
        : evidence.work_version === null && evidence.journal_version === null
          ? 'session_absent'
          : 'persisted_snapshot';

  return {
    reason,
    evidence,
    advisory_routes: incomplete ? ['recover-unprepared-work'] : [],
    rights_granted: false,
  };
}

function journalItems(value: unknown) {
  if (!Array.isArray(value)) throw new Error('local session inspection: journal items are invalid');
  const items: readonly unknown[] = value;

  return items.map((item) => {
    if (
      !isPlainRecord(item) ||
      (item.issue_id !== null && typeof item.issue_id !== 'string') ||
      !isPlainRecord(item.request) ||
      typeof item.request.action_id !== 'string' ||
      typeof item.request.stage_id !== 'string' ||
      !Object.hasOwn(item, 'observation')
    )
      throw new Error('local session inspection: journal item is invalid');

    return {
      issue_id: item.issue_id,
      observation: item.observation,
      request: { action_id: item.request.action_id, stage_id: item.request.stage_id },
    };
  });
}

function isCoordinationLedger(value: unknown): value is CoordinationLedger {
  return (
    isPlainRecord(value) &&
    typeof value.workspace_id === 'string' &&
    typeof value.revision === 'number' &&
    Array.isArray(value.tickets)
  );
}

function requireCoordinationLedger(value: unknown): CoordinationLedger {
  if (!isCoordinationLedger(value)) throw new Error('local session inspection: coordination ledger is invalid');

  return value;
}

function readRow(
  db: Database,
  table: string,
  args: readonly (string | number)[],
  digest = canonicalJsonDigest,
): Row | null {
  const key =
    table === 'agent_host_mastra_session_ledger'
      ? 'workspace_id=? AND work_id=? AND attempt=?'
      : 'workspace_id=? AND kind=? AND id=?';

  const rawRow: unknown = db.query(`SELECT revision,payload,digest FROM ${table} WHERE ${key}`).get(...args);

  if (rawRow === null || rawRow === undefined) return null;

  if (!isPlainRecord(rawRow)) throw new Error('local session inspection: persisted row is invalid');
  const revision: unknown = rawRow.revision;
  const payload: unknown = rawRow.payload;
  const rowDigest: unknown = rawRow.digest;

  if (typeof revision !== 'number' || typeof payload !== 'string' || typeof rowDigest !== 'string')
    throw new Error('local session inspection: persisted row is invalid');
  const value: unknown = JSON.parse(payload);

  if (!Number.isSafeInteger(revision) || revision < 1 || digest(value) !== rowDigest)
    throw new Error('local session inspection: persisted row is invalid');

  return { revision, payload, digest: rowDigest, value };
}

export type LocalSessionInspectionInput = {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly projectIds: readonly string[];
  readonly integrationsDigest: string;
  readonly workId: string;
  readonly attempt: number;
};

/** Pure persisted-state inspection; it never constructs an execution capability. */
export function inspectLocalSession(input: LocalSessionInspectionInput) {
  requireSafeRepositoryAccess(input.repositoryRoot);
  const workspaceId = deriveWorkspaceId(input.config.repository.repository_id, input.repositoryRoot);

  const db = openAdmittedWorkspaceDatabase(
    input.repositoryRoot,
    sessionHandoffDatabaseRelativePath(input.config),
    workspaceId,
    true,
  );

  try {
    return inspectLocalSessionSnapshot(input, workspaceId, db);
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}

export function inspectLocalSessionSnapshot(
  input: LocalSessionInspectionInput,
  workspaceId: string,
  db: Database | null,
) {
  const inspect = () => {
    const workKey = JSON.stringify([
      input.config.repository.repository_id,
      input.projectIds,
      input.integrationsDigest,
      input.workId,
    ]);

    const journal = db && readRow(db, 'agent_host_mastra_session_ledger', [workspaceId, input.workId, input.attempt]);
    const work = db && readRow(db, 'agent_host_state', [workspaceId, 'work', workKey]);
    const ledger = db && readRow(db, 'agent_host_state', [workspaceId, 'ledger', 'shared'], coordinationLedgerDigest);
    const journalState = journal ? journal.value : null;
    const workState = work ? work.value : null;
    // The selected digest codec validates the complete ledger before this projection.
    const ledgerState = ledger ? requireCoordinationLedger(ledger.value) : null;

    if (
      journal &&
      (!isPlainRecord(journalState) ||
        journalState.schema !== 'MastraSessionLedger/v1' ||
        journalState.workspace_id !== workspaceId ||
        journalState.work_id !== input.workId ||
        journalState.attempt !== input.attempt ||
        !Array.isArray(journalState.items))
    )
      throw new Error('local session inspection: journal identity is invalid');
    // The unchanged identity guard above admits only a plain record or an absent journal.
    const inspectedJournal = journal && isPlainRecord(journalState) ? journalState : null;

    if (
      work &&
      (!validWork(workState) ||
        workState.revision !== work.revision ||
        workState.workspace_id !== workspaceId ||
        workState.binding.repository_id !== input.config.repository.repository_id ||
        !sameCoordinationStrings(workState.binding.project_ids, input.projectIds) ||
        workState.binding.integrations_digest !== input.integrationsDigest ||
        workState.binding.lifecycle_work_id !== input.workId)
    )
      throw new Error('local session inspection: work identity is invalid');

    if (ledgerState && (ledgerState.workspace_id !== workspaceId || ledgerState.revision !== ledger!.revision))
      throw new Error('local session inspection: coordination ledger is invalid');
    const inspectedWork = work && validWork(workState) ? workState : null;

    if (inspectedWork && inspectedJournal) {
      if (inspectedJournal.corrective_execution != null) {
        if (typeof inspectedJournal.run_id !== 'string')
          throw new Error('local session inspection: work and journal run differ');
        validateWorkSessionBinding(
          inspectedWork,
          {
            attempt: input.attempt,
            run_id: inspectedJournal.run_id,
            corrective_execution: correctiveExecutionSchema.parse(inspectedJournal.corrective_execution),
          },
          input.repositoryRoot,
        );
      } else if (inspectedJournal.run_id !== inspectedWork.execution.run_id)
        throw new Error('local session inspection: work and journal run differ');
    }

    const items = inspectedJournal ? journalItems(inspectedJournal.items) : [];
    const lease = inspectedWork?.lease ?? null;
    const ticket = ledgerState?.tickets.find((entry) => entry.ticket_id === lease?.ticket_id);

    if (
      lease &&
      (!ticket ||
        ticket.status !== 'active' ||
        ticket.thread_id !== lease.thread_id ||
        ticket.generation !== lease.generation ||
        ticket.work_id !== input.workId ||
        ticket.repository_id !== input.config.repository.repository_id ||
        !sameCoordinationStrings(ticket.project_ids, input.projectIds) ||
        ticket.integrations_digest !== input.integrationsDigest)
    )
      throw new Error('local session inspection: work lease ticket is stale or foreign');
    const expired = !ticket?.expires_at || Date.parse(ticket.expires_at) <= Date.now();

    const pending = items
      .filter((item) => item.issue_id !== null && item.observation === null)
      .map((item) => ({
        action_id: item.request.action_id,
        issue_id: item.issue_id,
        stage_id: item.request.stage_id,
      }));

    const evidence: InspectionEvidence = {
      journal_version: journal && { revision: journal.revision, digest: journal.digest },
      work_version: work && { revision: work.revision, digest: work.digest },
      ledger_version: ledger && { revision: ledger.revision, digest: ledger.digest },
    };

    return {
      schema: 'VidaLocalSessionInspection/v1',
      status: 'inspected',
      work_id: input.workId,
      attempt: input.attempt,
      ...evidence,
      lifecycle_phase: inspectedWork?.lifecycle.phase ?? null,
      execution_status: inspectedWork?.execution.status ?? null,
      lease: lease && {
        ticket_id: lease.ticket_id,
        thread_id: lease.thread_id,
        generation: lease.generation,
        expires_at: ticket?.expires_at ?? null,
        expired,
      },
      pending_actions: pending,
      recovery_required: pending.length > 0 || Boolean(lease && expired),
      diagnosis: localSessionDiagnosis(evidence, lease !== null, expired, pending.length > 0),
    };
  };

  return db ? db.transaction(inspect).deferred() : inspect();
}
