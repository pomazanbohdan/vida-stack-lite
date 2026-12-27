import { openAdmittedSessionExecution } from '../../src/orchestration/admitted-session-execution.ts';
import { prepareWorkflowExecution, reserveWorkflowAssignmentForSession } from '../../src/runtime-kernel.ts';
import {
  runtimeConfigDigest,
  type AgentRuntimeConfig,
  type WorkItemSelection,
} from '../../src/config/runtime-config.ts';
import type { HostStateStore, WorkIdentity, StateVersion } from '../../src/host-state.ts';
import { acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import type {
  MastraSessionLedger,
  MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';

interface WriterFixture {
  readonly root: string;
  readonly config: AgentRuntimeConfig;
  readonly store: HostStateStore;
  readonly ledger: MastraSessionLedger;
  readonly identity: WorkIdentity;
  readonly selection: WorkItemSelection;
  readonly nativeSessionHandle: string;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
  readonly journalVersion: StateVersion;
  readonly item: MastraSessionLedgerSnapshot['state']['items'][number];
}

export async function issueFixtureWriter(input: WriterFixture) {
  const {
    root,
    config,
    store,
    ledger,
    identity,
    selection,
    nativeSessionHandle,
    workVersion,
    ledgerVersion,
    journalVersion,
    item,
  } = input;

  acquireLocalSourceWriterLease({
    repositoryRoot: root,
    config,
    store,
    identity,
    nativeSessionHandle,
    stageId: item.request.stage_id,
    assignmentIndex: item.request.assignment_index,
    expectedWork: workVersion,
    expectedLedger: ledgerVersion,
    expectedSessionJournal: { attempt: 1, version: journalVersion },
  });
  const execution = await openAdmittedSessionExecution(root, store, selection.project, identity.work_id);
  const capability = execution.composition.workflowExecutionCapability;

  if (!capability) throw new Error('Initial Source fixture admitted execution capability is unavailable');
  const configDigest = runtimeConfigDigest(config);

  const prepared = await prepareWorkflowExecution(capability, {
    repositoryRoot: root,
    configDigest,
    teamId: selection.team,
    workItemId: identity.work_id,
  });

  const reservation = await reserveWorkflowAssignmentForSession(capability, {
    repositoryRoot: root,
    configDigest,
    teamId: selection.team,
    workflowId: item.request.workflow_id,
    stageId: item.request.stage_id,
    assignmentIndex: item.request.assignment_index,
    workItemId: identity.work_id,
    workItemDigest: prepared.workItemDigest,
    workContextDigest: prepared.workContextDigest,
    input: { bindings_manifest_ref: item.request.bindings_manifest_ref },
  });

  const issued = ledger.issueWave(identity.work_id, 1, journalVersion, {
    [item.request.action_id]: reservation,
  });

  const writer = issued.state.items[0];

  if (!writer?.issue_id || !writer.host_reservation)
    throw new Error('Initial Source fixture did not persist its native writer reservation');

  return {
    journal: issued,
    writer: { request: writer.request, issue_id: writer.issue_id },
    hostAttemptId: writer.host_reservation.receipt.attempt.attempt_id,
  };
}
