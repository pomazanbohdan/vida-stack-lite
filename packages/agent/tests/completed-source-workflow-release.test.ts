import { expect, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { run } from '../bin/run.ts';
import { archiveTerminalOwner, completedOwnerArgs } from './helpers/terminal-owner-rollover.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { HostStateStore } from '../src/host-state.ts';
import { parseRuntimeConfigYaml } from '../src/config/runtime-config.ts';
import { suspendLocalWork } from '../src/orchestration/suspend-local-work.ts';
import {
  suspendCompletedSourceWorkflowWork,
  type CompletedSourceWorkflowSuspensionInput,
} from '../src/trusted-host.ts';
import type { MastraLedgerItem, MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.ts';
import {
  historicalFixture,
  withDatabase,
  registerRuntimeConfigFixtureCleanup,
  withRuntimeConfigFixtureCase,
  withAgentProfileChange,
  checkedRecord,
} from './helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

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
function completedFixture(includeExecutionResource = false) {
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

function currentInput(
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

function completedOwnerCliFixture(expired: boolean) {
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
  const writeRequest = (value: unknown) => f.put('completed-owner-release.json', JSON.stringify(value) + '\n');
  writeRequest(request);

  const args = (mode: 'inspect' | 'apply', owner?: string) => completedOwnerArgs(f.root, mode, owner);

  return { f, identity, config, snapshot, args, writeRequest };
}

const completedOwnerIntegrationTimeout = 45_000;

test(
  'public completed Source owner releases an expired execution claim with its accepted baseline and exact replay',
  async () => {
    await withRuntimeConfigFixtureCase(async () => {
      const fixture = completedOwnerCliFixture(true);
      const before = fixture.snapshot();
      const inspected = checkedRecord(await run(fixture.args('inspect')), 'completed owner inspection');
      expect(inspected.status).toBe('terminal_owner_release_inspected');
      expect(fixture.snapshot()).toEqual(before);
      const request = checkedRecord(inspected.request, 'completed owner apply request');
      const inspection = checkedRecord(request.inspection, 'completed owner exact bindings');
      fixture.writeRequest({ ...request, inspection: { ...inspection, ownerGeneration: 999 } });
      await assert.rejects(run(fixture.args('apply')), /fresh CAS binding changed/);
      expect(fixture.snapshot()).toEqual(before);

      fixture.writeRequest(request);
      const applied = checkedRecord(await run(fixture.args('apply')), 'completed owner release');
      expect(applied.status).toBe('terminal_owner_released');
      expect(applied.native_outcome).toBe('completed_source_workflow');
      expect(applied.rights_granted).toBe(false);
      expect(applied.runtime_acceptance).toBe(false);
      const after = fixture.snapshot();
      expect(after.host.work?.lease).toBeNull();
      expect(after.host.work?.execution.status).toBe('suspended');
      expect(after.host.work?.execution.phase).toBe(before.host.work?.execution.phase);
      expect(after.host.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
      expect(after.host.work?.lifecycle.assurance).toEqual(before.host.work?.lifecycle.assurance);
      expect(after.host.work?.execution.assignment_attempts).toEqual(before.host.work?.execution.assignment_attempts);
      expect(after.journal).toEqual(before.journal);
      const replay = checkedRecord(await run(fixture.args('apply')), 'completed owner release replay');
      expect(replay.status).toBe('terminal_owner_release_replayed');
      expect(fixture.snapshot()).toEqual(after);
      await archiveTerminalOwner(fixture.f.root, fixture.identity);
      const archived = fixture.snapshot();
      expect(await run(fixture.args('apply'))).toMatchObject({
        status: 'terminal_owner_release_replayed',
        rights_granted: false,
      });
      expect(fixture.snapshot()).toEqual(archived);
    }, completedOwnerIntegrationTimeout);
  },
  completedOwnerIntegrationTimeout,
);

test(
  'public completed Source owner denies a foreign session, unexpired rights and unrelated configuration drift',
  async () => {
    await withRuntimeConfigFixtureCase(async () => {
      const fixture = completedOwnerCliFixture(false);
      const before = fixture.snapshot();
      await assert.rejects(run(fixture.args('inspect', 'foreign-thread')), /original native-session handle/);
      await assert.rejects(run(fixture.args('inspect')), /exact expired execution ticket/);
      fixture.f.put(
        'agent-runtime.config.v1.yaml',
        JSON.stringify(withAgentProfileChange(fixture.config, 'executor', { reasoning: 'medium' })),
      );
      await assert.rejects(run(fixture.args('inspect')), /executor-model-only configuration delta/);
      expect(fixture.snapshot()).toEqual(before);
    }, completedOwnerIntegrationTimeout);
  },
  completedOwnerIntegrationTimeout,
);

test('expired successful Source ownership releases exactly once without accepting the task', () => {
  const subject = completedFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = currentInput(subject, store);

    const before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry) throw new Error('Fixture lease expiry missing');
    const now = Date.now;
    const standaloneHostRead = spyOn(store, 'readHostStateSnapshot');
    Date.now = () => Date.parse(expiry) + 1;

    try {
      expect(() => suspendLocalWork(input)).toThrow(/expired/);
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(before);
      standaloneHostRead.mockClear();
      const result = suspendCompletedSourceWorkflowWork(input);
      expect(standaloneHostRead).not.toHaveBeenCalled();
      expect(result.work?.lease).toBeNull();
      expect(result.work?.execution.status).toBe('suspended');
      expect(result.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
      expect(store.readWorkSessionSnapshot(subject.identity, 1).journal).toEqual(before.journal);
      const released = store.readWorkSessionSnapshot(subject.identity, 1);
      expect(suspendCompletedSourceWorkflowWork(input)).toEqual(result);
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
      expect(() =>
        suspendCompletedSourceWorkflowWork({ ...input, userRequestPointer: 'fixture:foreign-replay' }),
      ).toThrow();
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
    } finally {
      Date.now = now;
      standaloneHostRead.mockRestore();
    }
  });
});

test('Source release refuses substituted journal, stale CAS and generation unchanged', () => {
  const subject = completedFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = currentInput(subject, store);

    const before = store.readWorkSessionSnapshot(subject.identity, 1);
    expect(() =>
      suspendCompletedSourceWorkflowWork({
        ...input,
        journal: {
          ...input.journal,
          version: { ...input.journal.version, revision: input.journal.version.revision + 1 },
        },
      }),
    ).toThrow();
    expect(() =>
      suspendCompletedSourceWorkflowWork({
        ...input,
        expectedWork: { ...input.expectedWork, revision: input.expectedWork.revision + 1 },
      }),
    ).toThrow();
    expect(() =>
      suspendCompletedSourceWorkflowWork({
        ...input,
        expectedMaintenanceGeneration: input.expectedMaintenanceGeneration + 1,
      }),
    ).toThrow();
    expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(before);
  });
});

test.each(['failed', 'unknown', 'duplicate', 'missing-delivery'] as const)(
  'Source release refuses persisted %s workflow without effects',
  (kind) => {
    const subject = completedFixture();
    withDatabase(subject.f, (database) => {
      const store = new HostStateStore(database, subject.f.workspace),
        input = currentInput(subject, store);

      const completed = input.journal.state.completed.map((wave) => ({
        ...wave,
        items: wave.items.map((item) => {
          if (item.request.role !== 'tester' || !item.observation) return item;

          if (kind === 'unknown') return { ...item, observation: null };

          if (kind !== 'failed') return item;

          const summary = JSON.stringify({
            schema: 'VidaTesterVerdict/v1',
            status: 'fail',
            evidence_refs: item.observation.evidence_refs,
          });

          return {
            ...item,
            observation: {
              ...item.observation,
              status: 'reported_failed' as const,
              summary,
              output_digest: canonicalJsonDigest(summary),
            },
          };
        }),
      }));

      const state: MastraSessionLedgerState = {
        ...input.journal.state,
        completed:
          kind === 'missing-delivery'
            ? completed.slice(0, -1)
            : kind === 'duplicate'
              ? [...completed, completed[completed.length - 1]!]
              : completed,
      };

      const version = { revision: input.journal.version.revision + 1, digest: canonicalJsonDigest(state) };
      database
        .query(
          'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .run(
          version.revision,
          JSON.stringify(state) + '\n',
          version.digest,
          subject.f.workspace,
          subject.identity.work_id,
        );
      const before = Buffer.from(database.serialize());
      expect(() =>
        suspendCompletedSourceWorkflowWork({ ...input, journal: { state, version, resume_status: 'complete' } }),
      ).toThrow();
      expect(Buffer.from(database.serialize())).toEqual(before);
    });
  },
);

/** Live-shaped blocked journal: the configured delivery declined on the current wave-5 frontier. */
function declinedDeliveryFixture() {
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

function deliveryInput(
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

test('expired declined-delivery owner releases through continuation without accepting the task', () => {
  const subject = declinedDeliveryFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = deliveryInput(subject, store);

    const before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry) throw new Error('Fixture lease expiry missing');
    expect(before.journal?.state.source_scope?.digest).not.toBe(before.host.work?.binding.work_source_revision);
    const now = Date.now;
    const standaloneHostRead = spyOn(store, 'readHostStateSnapshot');
    Date.now = () => Date.parse(expiry) + 1;

    try {
      const result = suspendLocalWork(input);
      expect(standaloneHostRead).not.toHaveBeenCalled();
      expect(result.work?.lease).toBeNull();
      expect(result.work?.execution.status).toBe('suspended');
      expect(result.work?.lifecycle.phase).toBe(before.host.work?.lifecycle.phase);
      expect(store.readWorkSessionSnapshot(subject.identity, 1).journal).toEqual(before.journal);
      const released = store.readWorkSessionSnapshot(subject.identity, 1);
      expect(suspendLocalWork(input)).toEqual(result);
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
      expect(() => suspendLocalWork({ ...input, userRequestPointer: 'fixture:foreign-replay' })).toThrow();
      expect(store.readWorkSessionSnapshot(subject.identity, 1)).toEqual(released);
    } finally {
      Date.now = now;
      standaloneHostRead.mockRestore();
    }
  });
});

test('live declined-delivery lease still suspends through ordinary continuation', () => {
  const subject = declinedDeliveryFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = deliveryInput(subject, store),
      before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry) throw new Error('Fixture lease expiry missing');
    const now = Date.now;
    Date.now = () => Date.parse(expiry) - 1;

    try {
      const result = suspendLocalWork(input);
      expect(result.work?.lease).toBeNull();
      expect(result.work?.execution.phase).toBe('awaiting_followup');
      expect(store.readWorkSessionSnapshot(subject.identity, 1).journal).toEqual(before.journal);
      expect(suspendLocalWork(input)).toEqual(result);
    } finally {
      Date.now = now;
    }
  });
});

test('declined-delivery release refuses a journal revision advanced before commit', () => {
  const subject = declinedDeliveryFixture();
  withDatabase(subject.f, (database) => {
    const store = new HostStateStore(database, subject.f.workspace),
      input = deliveryInput(subject, store),
      before = store.readWorkSessionSnapshot(subject.identity, 1);

    const expiry = before.host.ledger?.tickets.find(
      (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
    )?.expires_at;

    if (!expiry || !before.journal) throw new Error('Fixture owner or journal missing');
    const apply = store.compareAndSwapHostState.bind(store);

    const commit = spyOn(store, 'compareAndSwapHostState').mockImplementationOnce((change) => {
      database
        .query(
          'UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .run(subject.f.workspace, subject.identity.work_id);

      return apply(change);
    });

    const now = Date.now;
    Date.now = () => Date.parse(expiry) + 1;

    try {
      expect(() => suspendLocalWork(input)).toThrow('session journal CAS changed');
      const after = store.readWorkSessionSnapshot(subject.identity, 1);
      expect(after.host).toEqual(before.host);
      expect(after.journal).toEqual({
        ...before.journal,
        version: { ...before.journal.version, revision: before.journal.version.revision + 1 },
      });
    } finally {
      Date.now = now;
      commit.mockRestore();
    }
  });
});

test.each(['unissued-sibling', 'foreign-scope', 'stale-cas'] as const)(
  'declined-delivery release refuses %s without effects',
  (kind) => {
    const subject = declinedDeliveryFixture();
    withDatabase(subject.f, (database) => {
      const store = new HostStateStore(database, subject.f.workspace),
        input = deliveryInput(subject, store);

      const before = store.readWorkSessionSnapshot(subject.identity, 1);

      const expiry = before.host.ledger?.tickets.find(
        (ticket) => ticket.ticket_id === before.host.work?.lease?.ticket_id,
      )?.expires_at;

      if (!expiry) throw new Error('Fixture lease expiry missing');
      const now = Date.now;
      Date.now = () => Date.parse(expiry) + 1;

      try {
        let changed = input;

        if (kind === 'stale-cas')
          changed = {
            ...input,
            expectedWork: { ...input.expectedWork, revision: input.expectedWork.revision + 1 },
          };

        if (kind === 'unissued-sibling' || kind === 'foreign-scope') {
          const initialState = input.journal.state;
          const delivery = initialState.items[0]!;

          const items =
            kind === 'unissued-sibling'
              ? [
                  delivery,
                  {
                    ...delivery,
                    request: {
                      ...delivery.request,
                      action_id: canonicalJsonDigest({
                        fixture_only: true,
                        run: initialState.run_id,
                        stage: 'sibling',
                      }),
                    },
                    issue_id: null,
                    observation: null,
                  },
                ]
              : [{ ...delivery, request: { ...delivery.request, scope_digest: 'f'.repeat(64) } }];

          const state: MastraSessionLedgerState = { ...initialState, items };

          const version = {
            revision: input.journal.version.revision + 1,
            digest: canonicalJsonDigest(state),
          };

          database
            .query(
              'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
            )
            .run(
              version.revision,
              JSON.stringify(state) + '\n',
              version.digest,
              subject.f.workspace,
              subject.identity.work_id,
            );
          changed = { ...input, journal: { state, version, resume_status: 'blocked' } };
        }

        expect(() => suspendLocalWork(changed)).toThrow();
        const after = store.readWorkSessionSnapshot(subject.identity, 1);
        expect(after.host.work?.lease?.ticket_id).toBe(before.host.work?.lease?.ticket_id);
        expect(after.host.ledgerVersion).toEqual(before.host.ledgerVersion);
      } finally {
        Date.now = now;
      }
    });
  },
);
