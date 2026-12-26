import { randomUUID } from 'node:crypto';
import { completedOwnerArgs } from './terminal-owner-rollover.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import type { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import type { CompletedSourceWorkflowSuspensionInput } from '../../src/trusted-host.ts';
import type { MastraLedgerItem, MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  type CliObject,
  historicalFixture,
  withDatabase,
  withAgentProfileChange,
} from './runtime-config-rebind-fixture.ts';

interface TerminalObservationBody {
  readonly schema: string;
  readonly status?: string;
  readonly reason?: string;
  readonly evidence_refs: readonly string[];
  readonly created?: readonly unknown[];
  readonly modified?: readonly unknown[];
  readonly deploy?: readonly unknown[];
  readonly do_not_deploy?: readonly unknown[];
  readonly destination?: string;
  readonly order?: readonly unknown[];
  readonly post_deployment_checks?: readonly string[];
}

/** Cooperative persisted fixture; readonly role bodies are not native executions. */
export function completedFixture(includeExecutionResource = false) {
  const historical = historicalFixture('settled_writer_failed_validators', { includeExecutionResource });
  const { f, request, state } = historical;
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);

  const validators = state.items.map((item) => {
    if (!item.observation) throw new Error('Fixture validator observation missing');

    const summary = JSON.stringify({
      schema: 'VidaValidatorVerdict/v1',
      verdict: 'pass',
      findings: [],
      evidence_refs: item.observation.evidence_refs,
    });

    return {
      ...item,
      observation: {
        ...item.observation,
        status: 'reported_complete' as const,
        summary,
        output_digest: canonicalJsonDigest(summary),
      },
    };
  });

  const base = validators[0];

  if (!base) throw new Error('Fixture validator request missing');

  const terminal = (stage: string, role: string, wave: number, body: TerminalObservationBody): MastraLedgerItem => {
    const action_id = canonicalJsonDigest({ fixture_only: true, run: state.run_id, stage, wave });
    const sessionRequest = { ...base.request, action_id, stage_id: stage, role, wave_index: wave, assignment_index: 0 };

    const issue_id = randomUUID(),
      summary = JSON.stringify(body);

    return {
      request: sessionRequest,
      issue_id,
      observation: {
        schema: 'VidaSessionObservation/v1',
        action_id,
        issue_id,
        agent_id: 'cooperative-fixture',
        tool_call_ref: 'fixture:' + action_id,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['local://fixture/terminal'],
      },
    };
  };

  const tester = terminal('test_task', 'tester', 3, {
    schema: 'VidaTesterVerdict/v1',
    status: 'pass',
    evidence_refs: ['local://fixture/terminal'],
  });

  const delivery = terminal('prepare_delivery', 'delivery-agent', 4, {
    schema: 'VidaDeliveryProposal/v1',
    created: [],
    modified: [],
    deploy: [],
    do_not_deploy: [],
    destination: 'fixture-only',
    order: [],
    post_deployment_checks: ['Fixture proposal only; no delivery'],
    evidence_refs: ['local://fixture/terminal'],
  });

  const complete: MastraSessionLedgerState = {
    ...state,
    step_id: null,
    items: [],
    completed: [
      ...state.completed,
      { step_id: state.step_id!, items: validators },
      { step_id: 'wave-3', items: [tester] },
      { step_id: 'wave-4', items: [delivery] },
    ],
  };

  withDatabase(f, (database) => {
    database
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=revision+1,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .run(JSON.stringify(complete) + '\n', canonicalJsonDigest(complete), f.workspace, request.identity.work_id);
  });

  return { f, identity: request.identity, config: parseRuntimeConfigYaml(f.oldYaml) };
}

export function currentInput(
  subject: ReturnType<typeof completedFixture>,
  store: HostStateStore,
): CompletedSourceWorkflowSuspensionInput {
  const current = store.readWorkSessionSnapshot(subject.identity, 1);

  if (!current.host.work || !current.host.workVersion || !current.host.ledgerVersion || !current.journal)
    throw new Error('Fixture Host or journal missing');

  return {
    store,
    identity: subject.identity,
    config: subject.config,
    journal: { state: current.journal.state, version: current.journal.version, resume_status: 'complete' },
    expectedWork: current.host.workVersion,
    expectedLedger: current.host.ledgerVersion,
    expectedMaintenanceGeneration: current.host.maintenanceGeneration,
    nativeSessionHandle: current.host.work.lease?.thread_id ?? 'fixture-thread',
    userRequestPointer: 'fixture:completed-source-release',
    requestIntent: 'next_work',
    documentationContext: {
      repository_root: subject.f.root,
      repository_id: subject.identity.repository_id,
      project_id: subject.identity.project_ids[0]!,
      work_id: subject.identity.work_id,
    },
  };
}

export function completedOwnerCliFixture(expired: boolean) {
  const { f, identity, config } = completedFixture(true);

  const snapshot = () =>
    withDatabase(f, (db) => new HostStateStore(db, f.workspace).readWorkSessionSnapshot(identity, 1));

  const { host } = snapshot();
  const work = host.work;
  const ticket = host.ledger?.tickets.find((entry) => entry.ticket_id === work?.lease?.ticket_id);

  if (!work || !host.ledger || !ticket?.expires_at) throw Error('Expected the completed fixture execution lease');
  const resources = [`execution:${identity.work_id}`];
  const expiry = expired ? new Date(Date.now() - 60_000).toISOString() : ticket.expires_at;

  const ledger = {
    ...host.ledger,
    tickets: host.ledger.tickets.map((entry) =>
      entry === ticket
        ? {
            ...entry,
            exclusive_resources: resources,
            active_resources: resources,
            contour_keys: resources,
            expires_at: expiry,
          }
        : entry,
    ),
    claims: host.ledger.claims.map((entry) =>
      entry.ticket_id === ticket.ticket_id && entry.status === 'active'
        ? {
            ...entry,
            resources,
            lease_expires_at: expiry,
          }
        : entry,
    ),
  };

  withDatabase(f, (db) => {
    db.query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'").run(
      JSON.stringify(ledger),
      canonicalJsonDigest(ledger),
    );
  });

  const request = {
    schema: 'TerminalOwnerReleaseRequest/v1',
    kind: 'completed_source_workflow',
    identity,
    attempt: 1,
    userRequestPointer: 'fixture:expired-completed-source-owner',
    requestIntent: 'next_work',
  };

  const authored = JSON.stringify(withAgentProfileChange(config, 'executor', { model: 'gpt-6.1-terra' })) + '\n';
  f.put('agent-runtime.config.v1.yaml', authored);
  const writeRequest = (value: CliObject) => f.put('completed-owner-release.json', JSON.stringify(value) + '\n');
  writeRequest(request);

  const args = (mode: 'inspect' | 'apply', owner?: string) => completedOwnerArgs(f.root, mode, owner);

  return { f, identity, config, snapshot, args, request, writeRequest };
}

/** Live-shaped blocked journal: the configured delivery declined on the current wave-5 frontier. */
export function declinedDeliveryFixture() {
  const historical = historicalFixture('settled_writer_failed_validators');
  const { f, request, state } = historical;
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);

  const validators = state.items.map((item) => {
    if (!item.observation) throw new Error('Fixture validator observation missing');

    const summary = JSON.stringify({
      schema: 'VidaValidatorVerdict/v1',
      verdict: 'pass',
      findings: [],
      evidence_refs: item.observation.evidence_refs,
    });

    return {
      ...item,
      observation: {
        ...item.observation,
        status: 'reported_complete' as const,
        summary,
        output_digest: canonicalJsonDigest(summary),
      },
    };
  });

  const base = validators[0];

  if (!base) throw new Error('Fixture validator request missing');

  const terminal = (
    stage: string,
    role: string,
    wave: number,
    body: TerminalObservationBody,
    status: 'reported_complete' | 'reported_failed' = 'reported_complete',
  ): MastraLedgerItem => {
    const action_id = canonicalJsonDigest({ fixture_only: true, run: state.run_id, stage, wave });

    const sessionRequest = {
      ...base.request,
      action_id,
      stage_id: stage,
      role,
      wave_index: wave,
      assignment_index: 0,
    };

    const issue_id = randomUUID(),
      summary = JSON.stringify(body);

    return {
      request: sessionRequest,
      issue_id,
      observation: {
        schema: 'VidaSessionObservation/v1',
        action_id,
        issue_id,
        agent_id: 'cooperative-fixture',
        tool_call_ref: 'fixture:' + action_id,
        status,
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['local://fixture/terminal'],
      },
    };
  };

  const tester = terminal('test_task', 'tester', 3, {
    schema: 'VidaTesterVerdict/v1',
    status: 'pass',
    evidence_refs: ['local://fixture/terminal'],
  });

  const delivery = terminal(
    'prepare_delivery',
    'delivery-agent',
    5,
    {
      schema: 'VidaDeliveryDecline/v1',
      reason: 'fixture declined delivery preparation',
      evidence_refs: ['local://fixture/terminal'],
    },
    'reported_failed',
  );

  const declined: MastraSessionLedgerState = {
    ...state,
    step_id: 'wave-5',
    items: [delivery],
    completed: [
      ...state.completed,
      { step_id: state.step_id!, items: validators },
      { step_id: 'wave-3', items: [tester] },
      { step_id: 'wave-4', items: [] },
    ],
  };

  withDatabase(f, (database) => {
    database
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=revision+1,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .run(JSON.stringify(declined) + '\n', canonicalJsonDigest(declined), f.workspace, request.identity.work_id);
  });

  return { f, identity: request.identity, config: parseRuntimeConfigYaml(f.oldYaml) };
}

export function deliveryInput(
  subject: ReturnType<typeof declinedDeliveryFixture>,
  store: HostStateStore,
): Parameters<typeof suspendLocalWork>[0] {
  const current = store.readWorkSessionSnapshot(subject.identity, 1);

  if (!current.host.work || !current.host.workVersion || !current.host.ledgerVersion || !current.journal)
    throw new Error('Fixture Host or journal missing');

  return {
    store,
    identity: subject.identity,
    config: subject.config,
    journal: { state: current.journal.state, version: current.journal.version, resume_status: 'blocked' },
    expectedWork: current.host.workVersion,
    expectedLedger: current.host.ledgerVersion,
    nativeSessionHandle: current.host.work.lease?.thread_id ?? 'fixture-thread',
    userRequestPointer: 'fixture:settled-delivery-release',
    requestIntent: 'next_work',
    documentationContext: {
      repository_root: subject.f.root,
      repository_id: subject.identity.repository_id,
      project_id: subject.identity.project_ids[0]!,
      work_id: subject.identity.work_id,
    },
  };
}
