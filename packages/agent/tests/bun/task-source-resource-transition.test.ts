import { expect, test } from 'bun:test';
import { expectAsyncReturned, expectRejection, expectReturned } from '../helpers/expect-rejection.ts';
import {
  createTaskSourceHostFixture,
  requireHostState,
  trustedTaskSourcePolicyDecision,
} from '../helpers/task-source-host-fixture.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { coordinationLedgerDigest } from '../../src/contracts/envelopes.ts';
import { taskSourceResourcePair } from '../../src/orchestration/task-source-binding.ts';
import {
  createTaskSourceResourceTransitionReceipt,
  parseTaskSourceResourceTransitionReceipt,
  rewindTaskSourceResourceBinding,
  validateJoinedPreparedTaskSourceOperation,
  taskSourceReservationLedger,
  type JoinedPreparedOperationRow,
  type TaskSourceResourceTransitionInput,
  type TaskSourceResourceTransitionReceipt,
} from '../../src/orchestration/task-source-resource-transition.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

type Host = ReturnType<typeof createTaskSourceHostFixture>;

type Options = {
  retainedResources?: readonly string[];
  queued?: boolean;
  rotate?: boolean;
  operation?: 'propose-create' | 'propose-adopt';
};

async function withHost<T>(body: (f: Host) => Promise<T>, options: Options = {}): Promise<T> {
  const deadline = performance.now() + 5_000;

  const f = createTaskSourceHostFixture({
    retainedResources: options.retainedResources ?? [],
    policyVerifier: async ({ request }) => trustedTaskSourcePolicyDecision(request),
  });

  let completed = false,
    failure: { error: unknown } | undefined;

  try {
    const result = await body(f);
    expect(performance.now()).toBeLessThan(deadline);
    completed = true;

    return result;
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          const state = options.queued ? 'reserved' : 'issued';
          f.close(false, completed ? state + ' proposal without observation; no replay' : 'failed');

          if (performance.now() >= deadline) throw new Error('Resource fixture cleanup exhausted its deadline');
        },
      ],
      failure,
    );
  }
}

function transitionRows(f: Host) {
  return f.database
    .query<{ payload: string; digest: string }, [string, string]>(
      'SELECT payload,digest FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?',
    )
    .all(f.store.workspaceId, f.request.operation_id);
}

function readReceipt(rows: ReturnType<typeof transitionRows>) {
  expect(rows).toHaveLength(1);
  const candidate: unknown = JSON.parse(rows[0]!.payload);
  const receipt = expectReturned(() => parseTaskSourceResourceTransitionReceipt(candidate));
  expect(rows[0]!.digest).toBe(canonicalJsonDigest(receipt));

  return receipt;
}

function preparedRow(f: Host) {
  return f.database
    .query<JoinedPreparedOperationRow, [string, string]>(
      'SELECT workspace_id,operation_id,request_id,request_digest,revision,payload,digest FROM agent_host_task_source_binding_operation WHERE workspace_id=? AND operation_id=?',
    )
    .get(f.store.workspaceId, f.request.operation_id);
}

async function prepareTransition(f: Host, options: Options) {
  if (options.rotate) f.rotateOwnerReservation();

  if (options.queued) f.seedPeerReservation();
  const request = { ...f.request, operation: options.operation ?? f.request.operation };
  expectReturned(() =>
    f.store.prepareTaskSourceBindingOperation({
      request,
      identity: f.identity,
      verifyCurrent: f.trustedVerifyCurrent,
    }),
  );
  const before = expectReturned(() => f.store.readHostStateSnapshot(f.identity));
  requireHostState(before);

  const issued = await expectAsyncReturned(() =>
    f.store.issueTaskSourceBindingOperation({ request, identity: f.identity }),
  );

  expect(issued.status).toBe(options.queued ? 'queued' : 'issued');
  const after = expectReturned(() => f.store.readHostStateSnapshot(f.identity));
  requireHostState(after);

  const receipt = readReceipt(transitionRows(f));
  const row = preparedRow(f);

  if (!row || !isStringValue(row.payload)) throw new Error('Native prepared row is missing');
  const operation: unknown = JSON.parse(row.payload);

  if (!isPlainRecord(operation)) throw new Error('Native prepared operation is not a record');

  return {
    f,
    row,
    receipt,
    operation,
    input: {
      request,
      prepared_state_version: receipt.prepared_state_version,
      authority: operation.authority,
      before,
      nextWork: after.work,
      nextLedger: after.ledger,
      additions: receipt.added_resources,
    },
  };
}

type Transition = Awaited<ReturnType<typeof prepareTransition>>;

async function withResourceTransitionFixture(body: (context: Transition) => void, options: Options = {}) {
  await withHost(async (f) => body(await prepareTransition(f, options)), options);
}

// Only data leaves the closed native fixture. Each pure check gets its own copy.
let baseline: Promise<Pick<Transition, 'receipt' | 'input'>> | undefined;

async function snapshot() {
  baseline ??= withHost(async (f) => {
    const { receipt, input } = await prepareTransition(f, {});

    return { receipt, input };
  });

  return structuredClone(await baseline);
}

test('TaskSource receipt construction rejects detached CAS, authority, resource and ticket changes', async () => {
  const { input, receipt } = await snapshot();
  const { before, nextWork, nextLedger, prepared_state_version: version, authority } = input;
  const { work, ledger, workVersion } = before;

  if (!isPlainRecord(authority)) throw new Error('Native prepared authority is not a record');
  const { prior, target } = reservationTickets(input, receipt);

  function reject(name: string, patch: Partial<TaskSourceResourceTransitionInput>, error: string) {
    expect(() => createTaskSourceResourceTransitionReceipt({ ...input, ...patch }), name).toThrow(error);
  }

  for (const key of ['work', 'ledger', 'workVersion', 'ledgerVersion'] as const) {
    reject('missing ' + key, { before: { ...before, [key]: null } }, 'complete Host before snapshot');
  }

  const identity = 'identity or authority scope differs';
  reject('bad authority', { authority: {} }, 'authority shape invalid');
  reject('foreign authority scope', { authority: { ...authority, source_scope_digest: '0'.repeat(64) } }, identity);

  for (const patch of [{ revision: 0 }, { revision: 1.5 }, { digest: 'bad' }]) {
    reject(
      'prepared ' + JSON.stringify(patch),
      { prepared_state_version: { ...version, ...patch } },
      'invalid StateVersion',
    );
  }

  const stale = { ...workVersion, revision: workVersion.revision + 1 };
  reject('stale before version', { before: { ...before, workVersion: stale } }, 'StateVersions do not match');
  const missing = { ...nextWork.binding, allowed_resources: work.binding.allowed_resources };
  reject('missing resource', { nextWork: { ...nextWork, binding: missing } }, 'resource missing from successor');
  reject('foreign additions', { additions: ['branch:refs/heads/foreign'] }, 'additions or prepared authority');
  const cas = 'CAS versions or additions differ';
  reject('unsorted additions', { additions: [...input.additions].reverse() }, cas);
  reject('foreign successor', { nextWork: { ...nextWork, workspace_id: 'foreign' } }, identity);
  reject('changed Work epoch', { nextWork: { ...nextWork, revision: nextWork.revision + 1 } }, cas);
  reject('changed Ledger epoch', { nextLedger: { ...nextLedger, revision: nextLedger.revision + 1 } }, cas);
  const binding = { ...nextWork.binding, scope_id: 'foreign' };
  const execution = { ...nextWork.execution, input_digest: 'f'.repeat(64) };
  reject('changed successor binding', { nextWork: { ...nextWork, binding } }, 'Work postimage differs');
  reject('changed protected Work', { nextWork: { ...nextWork, execution } }, 'Work postimage differs');

  const unleased = { ...work, lease: null };
  const detached = { revision: work.revision, digest: canonicalJsonDigest(unleased) };
  reject(
    'no predecessor',
    { before: { ...before, work: unleased, workVersion: detached } },
    'active predecessor ticket',
  );
  const duplicate = { ...ledger, tickets: [...ledger.tickets, prior] };
  reject(
    'duplicate predecessor',
    { before: { ...before, ledger: duplicate } },
    'ticket identifiers contains aliases or duplicate identifiers',
  );
  const { tickets } = nextLedger;
  const issued = { ...nextLedger, tickets: [...tickets, target] };
  reject('duplicate issued ticket', { nextLedger: issued }, 'duplicate TaskSource reservation ticket');
  const absent = { ...nextLedger, tickets: tickets.filter((t) => t.ticket_id !== target.ticket_id) };
  reject('missing issued ticket', { nextLedger: absent }, 'issued TaskSource ticket is missing');

  function changeTicket(patch: Partial<typeof target>) {
    return {
      nextLedger: {
        ...nextLedger,
        tickets: tickets.map((t) => (t.ticket_id === target.ticket_id ? { ...t, ...patch } : t)),
      },
    };
  }

  reject('terminal issued ticket', changeTicket({ status: 'released' }), 'ticket status differs');
  reject('foreign issued resources', changeTicket({ exclusive_resources: [] }), 'ticket projection differs');
  reject('foreign issued Source revision', changeTicket({ source_revision: 'foreign' }), 'ticket projection differs');
  expect(createTaskSourceResourceTransitionReceipt(input)).toEqual(receipt);
});

test('TaskSource persisted receipt parser rejects detached schema, ordering and ticket alternatives', async () => {
  const { receipt } = await snapshot();
  const { ticket, request, added_resources } = receipt;
  const resources = ticket.exclusive_resources;

  const cases: readonly [string, unknown][] = [
    ['missing schema', Object.fromEntries(Object.entries(receipt).filter(([key]) => key !== 'schema'))],
    ['extra field', { ...receipt, unrecognized: true }],
    ['bad digest', { ...receipt, authority_digest: 'bad' }],
    ['unsorted additions', { ...receipt, added_resources: [...added_resources].reverse() }],
    ['foreign addition', { ...receipt, added_resources: ['branch:refs/heads/foreign'] }],
    ['foreign ticket', { ...receipt, ticket: { ...ticket, work_id: 'foreign' } }],
    ['foreign integrations', { ...receipt, ticket: { ...ticket, integrations_digest: '0'.repeat(64) } }],
  ];

  for (const [name, changed] of cases) expect(() => parseTaskSourceResourceTransitionReceipt(changed), name).toThrow();

  for (const key of ['successor_work_version', 'successor_ledger_version', 'prior_work_version'] as const) {
    const value = receipt[key];
    const changed = { ...receipt, [key]: { ...value, revision: value.revision + 1 } };
    expect(() => parseTaskSourceResourceTransitionReceipt(changed), key).toThrow();
  }

  for (const [name, exclusive_resources] of [
    ['unsorted ticket resources', [...resources].reverse()],
    ['duplicate resources', [...resources, resources[0]]],
    ['omitted request resource', resources.filter((resource) => resource !== 'branch:' + request.branch_ref)],
  ] as const) {
    const changed = { ...receipt, ticket: { ...ticket, exclusive_resources } };
    expect(() => parseTaskSourceResourceTransitionReceipt(changed), name).toThrow();
  }

  expect(parseTaskSourceResourceTransitionReceipt(receipt)).toEqual(receipt);
});

test('TaskSource prepared join retains exact row bytes through identity, shape and checksum refusals', async () => {
  await withResourceTransitionFixture(({ f, receipt, row, operation }) => {
    if (!isNumberValue(row.revision) || !isStringValue(row.payload))
      throw new Error('Native prepared row types differ');

    const cases: readonly [string, JoinedPreparedOperationRow][] = [
      ['workspace', { ...row, workspace_id: 'foreign' }],
      ['operation', { ...row, operation_id: 'foreign' }],
      ['work projection', { ...row, work_id: 'foreign' }],
      ['request', { ...row, request_id: 'foreign' }],
      ['request digest', { ...row, request_digest: '0'.repeat(64) }],
      ['revision', { ...row, revision: row.revision + 1 }],
      ['digest', { ...row, digest: '0'.repeat(64) }],
      ['missing payload', { ...row, payload: null }],
      ['invalid JSON', { ...row, payload: '{' }],
      ['invalid envelope', { ...row, payload: '{}' }],
    ];

    for (const [name, changed] of cases)
      expect(() => validateJoinedPreparedTaskSourceOperation(receipt, changed), name).toThrow();
    const noncanonical = { ...row, payload: JSON.stringify(operation, null, 2) };
    expect(() => validateJoinedPreparedTaskSourceOperation(receipt, noncanonical)).toThrow(
      'row identity, checksum, or StateVersion differs',
    );
    const invalidTime = { ...operation, created_at: 'not-a-date' };
    const invalidTimeDigest = canonicalJsonDigest(invalidTime);
    expect(() =>
      validateJoinedPreparedTaskSourceOperation(
        { ...receipt, prepared_state_version: { ...receipt.prepared_state_version, digest: invalidTimeDigest } },
        { ...row, payload: canonicalJson(invalidTime), digest: invalidTimeDigest },
      ),
    ).toThrow('row identity, checksum, or StateVersion differs');
    expect(() =>
      validateJoinedPreparedTaskSourceOperation({ ...receipt, authority_digest: '0'.repeat(64) }, row),
    ).toThrow('prepared request or authority differs');
    expect(validateJoinedPreparedTaskSourceOperation(receipt, row).state_version).toEqual(
      receipt.prepared_state_version,
    );
    expect(
      validateJoinedPreparedTaskSourceOperation(receipt, { ...row, work_id: f.identity.work_id }).state_version,
    ).toEqual(receipt.prepared_state_version);
    expect(preparedRow(f)).toEqual(row);
  });
});

test('TaskSource native queued receipt retains the original owner and unrelated peer', async () => {
  await withResourceTransitionFixture(
    ({ input, receipt }) => {
      expect(receipt.ticket.status_at_issue).toBe('queued');
      expect(input.nextWork.lease).toEqual(input.before.work.lease);
      expect(input.nextLedger.claims).toEqual(input.before.ledger.claims);
      expect(input.nextLedger.operations).toEqual(input.before.ledger.operations);

      for (const ticket of input.before.ledger.tickets) expect(input.nextLedger.tickets).toContainEqual(ticket);
      expect(createTaskSourceResourceTransitionReceipt(input)).toEqual(receipt);
      expect(() =>
        createTaskSourceResourceTransitionReceipt({
          ...input,
          before: { ...input.before, ledger: input.nextLedger, ledgerVersion: receipt.successor_ledger_version },
        }),
      ).toThrow('resource addition must be the first ticket reservation');
    },
    { queued: true },
  );
});

test('TaskSource native adoption reserves the requested pair without observing a binding', async () => {
  await withResourceTransitionFixture(
    ({ f, input, receipt, row }) => {
      expect(receipt.request.operation).toBe('propose-adopt');
      expect(receipt.ticket.status_at_issue).toBe('active');
      expect(receipt.added_resources).toEqual(
        taskSourceResourcePair(receipt.request.canonical_host_root, receipt.request),
      );
      expect(expectReturned(() => createTaskSourceResourceTransitionReceipt(input))).toEqual(receipt);
      expect(expectReturned(() => validateJoinedPreparedTaskSourceOperation(receipt, row)).state_version).toEqual(
        receipt.prepared_state_version,
      );
      expect(rewindTaskSourceResourceBinding(input.nextWork, input.nextWork.binding, receipt)).toEqual(
        input.before.work.binding,
      );
      expect(f.store.readHostStateSnapshot(f.identity).work).toEqual(input.nextWork);
    },
    { operation: 'propose-adopt' },
  );
});

test('TaskSource rewind binds successor bytes and preserves a later candidate without accepting altered history', async () => {
  const { input, receipt } = await snapshot();

  const work = input.nextWork,
    binding = work.binding;

  expect(rewindTaskSourceResourceBinding({ ...work, revision: work.revision + 1 }, binding, receipt)).toEqual(
    input.before.work.binding,
  );
  expect(() => rewindTaskSourceResourceBinding({ ...work, workspace_id: 'foreign' }, binding, receipt)).toThrow(
    'identity differs',
  );
  expect(() =>
    rewindTaskSourceResourceBinding(
      { ...work, execution: { ...work.execution, input_digest: 'f'.repeat(64) } },
      binding,
      receipt,
    ),
  ).toThrow('future or does not match successor');
  const extended = { ...binding, allowed_resources: [...binding.allowed_resources, 'execution:foreign'] };
  expect(() => rewindTaskSourceResourceBinding(work, extended, receipt)).toThrow('future or does not match successor');

  const missing = {
    ...binding,
    allowed_resources: binding.allowed_resources.filter((resource) => resource !== receipt.added_resources[0]),
  };

  const missingWork = { ...work, binding: missing };
  expect(() =>
    rewindTaskSourceResourceBinding(missingWork, missing, {
      ...receipt,
      successor_binding_digest: canonicalJsonDigest(missing),
      successor_work_version: { revision: missingWork.revision, digest: canonicalJsonDigest(missingWork) },
    }),
  ).toThrow('request resource missing from successor');
  expect(() =>
    rewindTaskSourceResourceBinding(work, binding, { ...receipt, added_resources: receipt.added_resources.slice(1) }),
  ).toThrow('rewind differs from prior binding digest');
});

test('TaskSource native single-resource addition preserves retained resources and released history', async () => {
  await withResourceTransitionFixture(
    ({ input, receipt }) => {
      expect(receipt.added_resources).toHaveLength(1);
      expect(receipt.added_resources[0]).toMatch(/^worktree:/);

      for (const resource of input.before.work.binding.allowed_resources)
        expect(input.nextWork.binding.allowed_resources).toContain(resource);
      const historical = input.before.ledger.claims.filter((claim) => claim.status !== 'active');
      expect(historical.length).toBeGreaterThan(0);

      for (const claim of historical) expect(input.nextLedger.claims).toContainEqual(claim);
      expect(createTaskSourceResourceTransitionReceipt(input)).toEqual(receipt);

      const prior = input.before.ledger.tickets.find(
        (ticket) => ticket.ticket_id === input.before.work!.lease?.ticket_id,
      );

      if (!prior) throw new Error('Native rotated predecessor missing');
      const duplicated = { ...input.before.ledger, tickets: [...input.before.ledger.tickets, prior] };
      expect(() =>
        createTaskSourceResourceTransitionReceipt({
          ...input,
          before: {
            ...input.before,
            ledger: duplicated,
            ledgerVersion: { revision: duplicated.revision, digest: coordinationLedgerDigest(duplicated) },
          },
        }),
      ).toThrow('ticket identifiers contains aliases or duplicate identifiers');
    },
    { retainedResources: ['branch:refs/heads/codex/task-source', 'execution:task-source-expiry'], rotate: true },
  );
});

function reservationTickets(input: Transition['input'], receipt: TaskSourceResourceTransitionReceipt) {
  const { work, ledger } = input.before;
  const prior = ledger.tickets.find((ticket) => ticket.ticket_id === work.lease?.ticket_id);
  const target = input.nextLedger.tickets.find((ticket) => ticket.ticket_id === receipt.ticket.ticket_id);

  if (!prior || !target) throw new Error('Native reservation tickets missing');

  return { prior, target };
}

test('TaskSource resource reservation keeps queued ownership and promotes an existing ticket without another sequence', async () => {
  const { input, receipt } = await snapshot();
  const { prior, target } = reservationTickets(input, receipt);
  const { ledger } = input.before;
  const { work_id, attempt, operation_id, source_root } = receipt.request;
  const claimId = `task-source-claim:${work_id}:${attempt}:${operation_id}`;

  const reserve = (current: typeof ledger, ticket: typeof target) =>
    taskSourceReservationLedger(current, prior, ticket, claimId, source_root!, target.created_at);

  expect(reserve(ledger, target)).toEqual(input.nextLedger);

  const queued = {
    ...target,
    status: 'queued' as const,
    active_resources: [],
    blocked_resources: target.exclusive_resources,
    expires_at: null,
    claim_ids: [],
  };

  const waiting = reserve(ledger, queued);

  expect(waiting.claims).toEqual(ledger.claims);
  expect(waiting.operations).toEqual(ledger.operations);
  expect(waiting.tickets).toEqual([...ledger.tickets, queued]);
  expect(waiting.next_sequence).toBe(ledger.next_sequence + 1);

  const promoted = reserve(waiting, target);

  expect(promoted.next_sequence).toBe(waiting.next_sequence);
  expect(promoted.tickets.filter((ticket) => ticket.ticket_id === target.ticket_id)).toEqual([target]);
  expect(promoted.claims.filter((claim) => claim.status === 'active')).toHaveLength(1);
  expect(promoted.tickets.find((ticket) => ticket.ticket_id === prior.ticket_id)?.status).toBe('released');
  expect(ledger.tickets).toContainEqual(prior);
  expect(ledger.claims.every((claim) => claim.status === 'active')).toBe(true);
});

async function verifyRollback(f: Host) {
  expectReturned(() => f.prepare());
  const before = expectReturned(() => f.store.readHostStateSnapshot(f.identity));
  requireHostState(before);
  const journal = f.store.readWorkSessionJournal(f.identity);
  // An empty table carries no operation authority; its exact v1 schema permits a late native fault.
  f.database.exec(
    'CREATE TABLE agent_host_task_source_binding_action (workspace_id TEXT NOT NULL,operation_id TEXT NOT NULL,request_id TEXT NOT NULL,revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(workspace_id,operation_id),UNIQUE(workspace_id,request_id))',
  );
  const schema = () => f.database.query('SELECT name,sql FROM sqlite_master ORDER BY name').all();
  const originalSchema = schema();

  const preparedRows = () =>
    f.database.query('SELECT * FROM agent_host_task_source_binding_operation ORDER BY workspace_id,operation_id').all();

  const prepared = preparedRows();

  for (const fault of [
    {
      name: 'resource_ledger_fault',
      sql: "CREATE TEMP TRIGGER resource_ledger_fault BEFORE UPDATE ON agent_host_state WHEN NEW.kind='ledger' BEGIN SELECT RAISE(ABORT,'controlled resource Ledger fault'); END",
      error: 'controlled resource Ledger fault',
    },
    {
      name: 'resource_action_fault',
      sql: "CREATE TEMP TRIGGER resource_action_fault BEFORE INSERT ON agent_host_task_source_binding_action BEGIN SELECT CASE WHEN (SELECT COUNT(*) FROM agent_host_task_source_resource_transition)<>1 THEN RAISE(ABORT,'resource receipt missing before action') END; SELECT RAISE(ABORT,'controlled late TaskSource action fault'); END",
      error: 'controlled late TaskSource action fault',
    },
  ]) {
    f.database.exec(fault.sql);
    let faultFailure: { error: unknown } | undefined;

    try {
      await expectRejection(
        f.store.issueTaskSourceBindingOperation({ request: f.request, identity: f.identity }),
        fault.error,
      );
    } catch (error) {
      faultFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            f.database.exec('DROP TRIGGER ' + fault.name);
          },
        ],
        faultFailure,
      );
    }

    expect(f.database.inTransaction).toBe(false);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
    expect(preparedRows()).toEqual(prepared);
    expect(f.database.query('SELECT * FROM agent_host_task_source_binding_action').all()).toEqual([]);
    expect(schema()).toEqual(originalSchema);
    expect(
      f.database.query("SELECT name FROM sqlite_master WHERE name='agent_host_task_source_resource_transition'").get(),
    ).toBeNull();
  }

  return { before, prepared };
}

test('TaskSource resource history rolls back with native Ledger and late action faults before exact retry', async () => {
  await withHost(async (f) => {
    const { before, prepared } = await verifyRollback(f);

    const issued = await expectAsyncReturned(() =>
      f.store.issueTaskSourceBindingOperation({ request: f.request, identity: f.identity }),
    );

    expect(issued.status).toBe('issued');
    const after = f.store.readHostStateSnapshot(f.identity);
    requireHostState(after);

    const rows = transitionRows(f);
    const receipt = readReceipt(rows);
    expect(receipt.ticket.status_at_issue).toBe('active');
    expect(receipt.added_resources).toEqual(taskSourceResourcePair(f.request.canonical_host_root, f.request));
    expect(rewindTaskSourceResourceBinding(after.work, after.work.binding, receipt)).toEqual(before.work.binding);
    expect(() =>
      rewindTaskSourceResourceBinding(
        { ...after.work, revision: receipt.prior_work_version.revision },
        after.work.binding,
        receipt,
      ),
    ).toThrow('receipt is future');
    expect(() =>
      rewindTaskSourceResourceBinding(after.work, { ...after.work.binding, lifecycle_work_id: 'foreign' }, receipt),
    ).toThrow('identity differs');
    const preparedRow: unknown = prepared[0];

    if (!isPlainRecord(preparedRow) || !isStringValue(preparedRow.payload))
      throw new Error('Native prepared row is missing');
    const operation: unknown = JSON.parse(preparedRow.payload);

    if (!isPlainRecord(operation)) throw new Error('Native prepared operation is not a record');

    const input = {
      request: f.request,
      prepared_state_version: receipt.prepared_state_version,
      authority: operation.authority,
      before,
      nextWork: after.work,
      nextLedger: after.ledger,
      additions: receipt.added_resources,
    };

    expect(createTaskSourceResourceTransitionReceipt(input)).toEqual(receipt);
    expect(() =>
      createTaskSourceResourceTransitionReceipt({
        ...input,
        nextLedger: { ...after.ledger, next_sequence: after.ledger.next_sequence + 1 },
      }),
    ).toThrow('Ledger postimage differs from exact reservation');
    expect(createTaskSourceResourceTransitionReceipt({ ...input, additions: [] })).toBeUndefined();
    expect(
      await expectAsyncReturned(() =>
        f.store.issueTaskSourceBindingOperation({ request: f.request, identity: f.identity }),
      ),
    ).toEqual({
      ...issued,
      status: 'already_issued',
      command_argv: null,
    });
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
    expect(transitionRows(f)).toEqual(rows);
  });
});
