import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync } from 'node:fs';
import path from 'node:path';
import { currentState } from '../../bin/runtime-config-rebind.ts';
import { loadRuntimeConfig, parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { validateCoordinationLedgerV1, type CoordinationLedger } from '../../src/contracts/envelopes.ts';
import { HostStateStore } from '../../src/host-state.ts';
import {
  approveProfilePlan,
  checkedCliObject,
  checkedFixtureLedger,
  checkedFixtureWork,
  checkedMutableFixtureLedger,
  checkedRecord,
  checkedString,
  configureProfile,
  databaseState,
  historicalFixture,
  json,
  parseFixtureJson,
  parseSessionJournalPayload,
  profileEffectArgs,
  profileOperation,
  querySqliteRow,
  requiredCliObject,
  requiredCliString,
  requiredElement,
  requiredHostStatePayload,
  requiredRuntimeAgentProfile,
  requiredSqliteRow,
  requiredWorkflow,
  run,
  seedHistoricalResearchLineage,
  withAgentProfileChange,
  withDatabase,
} from './runtime-config-rebind-fixture.ts';
import type {
  FixtureDatabaseState,
  HostStatePayloadRow,
  HostStateRowId,
  HostStateRowIdPayload,
  MutableFixture,
  SessionLedgerPayloadRow,
} from './runtime-config-rebind-fixture.ts';
import { applyProfilePlan, expectProfilePlanRefusal } from './rebind-check-profile.ts';

type BookkeepingFixture = ReturnType<typeof historicalFixture>;

function seededBookkeeping(pendingIndex = -1) {
  const { f, request, state, args } = historicalFixture('readonly_bookkeeping');
  const { work } = seedHistoricalResearchLineage(f, request, state, { pendingIndex });

  return { f, request, state, args, work, pendingIndex };
}

async function applyBookkeeping(
  f: BookkeepingFixture['f'],
  args: BookkeepingFixture['args'],
  before?: FixtureDatabaseState,
) {
  const inspected = await run(args('inspect'));

  if (before) {
    expect(inspected.rights_granted).toBe(false);
    expect(inspected.runtime_acceptance).toBe(false);
    expect(databaseState(f)).toEqual(before);
  }

  f.put('release.json', json(inspected.request));

  return run(args('apply'));
}

async function releasedBookkeeping() {
  const bookkeeping = seededBookkeeping(1);
  const { f, args } = bookkeeping;
  await applyBookkeeping(f, args);
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);

  return bookkeeping;
}

function bookkeepingLedgerRow(db: Database) {
  return querySqliteRow<HostStateRowIdPayload>(
    db,
    "SELECT rowid,payload FROM agent_host_state WHERE kind='ledger'",
    'fixture ledger',
  );
}

function expectPendingRefusal(f: BookkeepingFixture['f']) {
  const config = loadRuntimeConfig(f.root),
    before = databaseState(f);

  withDatabase(f, (db) => expect(() => currentState(db, f.workspace, f.root, config)).toThrow(/pending\/unknown/));
  expect(databaseState(f)).toEqual(before);
}

async function expectBookkeepingDenial({ f, args }: Pick<BookkeepingFixture, 'f' | 'args'>, reason: RegExp) {
  const before = databaseState(f);
  await Promise.resolve(expect(run(args('inspect'))).rejects.toThrow(reason));
  expect(databaseState(f)).toEqual(before);
}

const preservePending = async () => {
  const { f, args, state, work, pendingIndex } = seededBookkeeping(1),
    pending = requiredElement(state.items, pendingIndex, 'pending journal item'),
    config = loadRuntimeConfig(f.root),
    workflow = requiredWorkflow(config, pending.request.workflow_id),
    stage = workflow.stages.find((entry) => entry.id === pending.request.stage_id);

  if (!stage) throw Error('Pending fixture stage is missing from current config');

  const assignment = requiredElement(stage.assignments, pending.request.assignment_index, 'pending fixture assignment'),
    profile = requiredRuntimeAgentProfile(config, assignment.profile),
    egressPolicy = config.agents.egress_policies[profile.egress_policy];

  if (!egressPolicy) throw Error('Pending fixture egress policy is missing from current config');
  expect(pending.request.role).toBe('code-researcher');
  expect(egressPolicy.allowed_hosts).toHaveLength(0);
  expect(pending.issue_id).toBeTruthy();
  expect(pending.observation).toBeNull();
  expect(pending.research_activation).toBeTruthy();
  expect(pending.research_normalization).toBeUndefined();

  const before = databaseState(f),
    engine = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  const result = await applyBookkeeping(f, args, before);
  expect(result.rights_granted).toBe(false);
  expect(result.runtime_acceptance).toBe(false);

  const after = databaseState(f),
    released = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(after, 'work')), f);

  expect(released.lease).toBeNull();
  expect(released.artifacts).toEqual(work.artifacts);
  expect(released.execution.assignment_attempts).toEqual(work.execution.assignment_attempts);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engine);
  expect((await run(args('apply'))).work_version).toEqual(result.work_version);
};

const freezeUnknown = async () => {
  const { f, args, state, work, pendingIndex } = seededBookkeeping(1),
    pending = requiredElement(state.items, pendingIndex, 'pending journal item'),
    engineBefore = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  const release = await applyBookkeeping(f, args);
  expect(release.rights_granted).toBe(false);
  expect(release.runtime_acceptance).toBe(false);

  const releasedState = databaseState(f),
    releasedWork = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(releasedState, 'work')), f),
    retainedJournal = parseSessionJournalPayload(
      checkedString(
        requiredElement(releasedState.agent_host_mastra_session_ledger, 0, 'released session ledger').payload,
        'ledger payload',
      ),
    );

  expect(releasedWork.lease).toBeNull();
  expect(releasedWork.artifacts).toEqual(work.artifacts);
  expect(releasedWork.artifacts.some((artifact) => artifact.artifact_id === 'research-' + pendingIndex)).toBe(false);
  const retainedPending = requiredElement(retainedJournal.items, pendingIndex, 'retained pending journal item');
  expect(retainedPending.issue_id).toBe(pending.issue_id);
  expect(retainedPending.observation).toBeNull();
  expect(retainedPending.research_activation).toEqual(pending.research_activation);
  expect(retainedPending.research_normalization).toBeUndefined();
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engineBefore);

  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  f.put('proposed.yaml', f.target);
  const approval = await approveProfilePlan(f.root);
  expect(databaseState(f)).toEqual(releasedState);

  const applied = await applyProfilePlan(f.root, approval, 'first rebind');

  expect(applied.status).toBe('applied');
  expect(await configureProfile(profileEffectArgs(f.root, 'resume', approval))).toEqual(applied);

  const after = databaseState(f),
    afterJournal = parseSessionJournalPayload(
      checkedString(
        requiredElement(after.agent_host_mastra_session_ledger, 0, 'after session ledger').payload,
        'ledger payload',
      ),
    );

  expect(after.agent_host_state).toEqual(releasedState.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(releasedState.agent_host_mastra_session_ledger);
  const afterPending = requiredElement(afterJournal.items, pendingIndex, 'after pending journal item');
  expect(afterPending.observation).toBeNull();
  expect(afterPending.research_activation).toEqual(pending.research_activation);
  expect(afterPending.research_normalization).toBeUndefined();
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engineBefore);
};

const useBoundConfig = async () => {
  const { f } = await releasedBookkeeping();
  f.put('proposed.yaml', f.target);
  const approval = await approveProfilePlan(f.root);
  const first = await applyProfilePlan(f.root, approval, 'first rebind');
  expect(first.status).toBe('applied');
  const before = databaseState(f);
  const target = withAgentProfileChange(parseRuntimeConfigYaml(f.target), 'executor', { reasoning: 'high' });
  f.put('proposed.yaml', json(target));
  const nextOperation = 'profile-config-fixture-next';
  const priorPath = `.agent/work/${profileOperation}/runtime-config-rebind-operation.v1.json`;
  const priorBytes = readFileSync(path.join(f.root, priorPath));

  const unclosed = checkedRecord(
    parseFixtureJson(new TextDecoder('utf-8', { fatal: true }).decode(priorBytes)),
    'prior rebind operation',
  );

  unclosed.phase = 'planned';
  unclosed.maintenance_released = false;
  f.put(priorPath, json(unclosed));
  await expectProfilePlanRefusal(f.root, /original configuration is unavailable/, nextOperation);
  expect(databaseState(f)).toEqual(before);
  f.put(priorPath, priorBytes);

  const tampered = checkedRecord(
      parseFixtureJson(new TextDecoder('utf-8', { fatal: true }).decode(priorBytes)),
      'prior rebind operation',
    ),
    tamperedPlan = requiredCliObject(tampered, 'plan', 'prior rebind plan');

  const wrongConfig = withAgentProfileChange(
    parseRuntimeConfigYaml(requiredCliString(tamperedPlan, 'baseline_yaml', 'prior baseline YAML')),
    'executor',
    { reasoning: 'max' },
  );

  tamperedPlan.baseline_yaml = json(wrongConfig);
  tampered.plan = tamperedPlan;
  tampered.plan_digest = canonicalJsonDigest(tamperedPlan);
  f.put(priorPath, json(tampered));
  await expectProfilePlanRefusal(f.root, /historical config bytes differ/, nextOperation);
  expect(databaseState(f)).toEqual(before);
  f.put(priorPath, priorBytes);

  const work = path.join(f.root, '.agent/work');
  const available = 512 - readdirSync(work).length;

  for (let i = 0; i < available; i++) mkdirSync(path.join(work, `.capacity-${i}`));
  await expectProfilePlanRefusal(f.root, /directory bound exceeded/, nextOperation);
  expect(databaseState(f)).toEqual(before);
  renameSync(path.join(work, '.capacity-0'), path.join(work, nextOperation));
  const nextApproval = await approveProfilePlan(f.root, nextOperation);

  const second = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'apply', nextApproval, nextOperation)),
    'second rebind',
  );

  expect(second.status).toBe('applied');
  const after = databaseState(f);
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(
    requiredElement(
      parseSessionJournalPayload(
        checkedString(
          requiredElement(after.agent_host_mastra_session_ledger, 0, 'after session ledger').payload,
          'ledger payload',
        ),
      ).items,
      1,
      'second session item',
    ).observation,
  ).toBeNull();
};

const rejectRetainedDrift = async () => {
  const { f, request } = await releasedBookkeeping();
  withDatabase(f, (db) => {
    const row = bookkeepingLedgerRow(db),
      ledger = checkedMutableFixtureLedger(parseFixtureJson(row.payload)),
      release = ledger.operations.find((operation) => operation.work_id === request.identity.work_id);

    if (!release) throw Error('Fixture release operation is missing');
    release.decision_pointer = 'fixture:foreign-release';
    db.query('UPDATE agent_host_state SET payload=?,digest=? WHERE rowid=?').run(
      json(ledger),
      canonicalJsonDigest(ledger),
      row.rowid,
    );
  });
  const before = databaseState(f);
  await expectProfilePlanRefusal(f.root, /pending\/unknown/);
  expect(databaseState(f)).toEqual(before);
};

const rejectReleaseDrift = async () => {
  const { f, request } = await releasedBookkeeping();
  withDatabase(f, (db) => {
    const row = bookkeepingLedgerRow(db),
      ledger = checkedMutableFixtureLedger(parseFixtureJson(row.payload)),
      release = ledger.operations.find(
        (operation) => operation.kind === 'release' && operation.work_id === request.identity.work_id,
      );

    if (!release) throw Error('Fixture release operation is missing');
    const ticket = ledger.tickets.find((entry) => entry.ticket_id === release.ticket_id);

    if (!ticket) throw Error('Fixture released ticket is missing');
    // Keep the ledger internally consistent so planning reaches the original Source binding check.
    const foreignSourceRevision = 'fixture:foreign-source-revision';
    release.source_revision = foreignSourceRevision;
    ticket.source_revision = foreignSourceRevision;
    expect(validateCoordinationLedgerV1(ledger).ok).toBe(true);
    const payload = json(ledger);
    db.query('UPDATE agent_host_state SET payload=?,digest=? WHERE rowid=?').run(
      payload,
      canonicalJsonDigest(ledger),
      row.rowid,
    );
    expect(canonicalJsonDigest(parseFixtureJson(payload))).toBe(canonicalJsonDigest(ledger));
  });
  const before = databaseState(f);
  await expectProfilePlanRefusal(f.root, /pending\/unknown/);
  expect(databaseState(f)).toEqual(before);
};

const rejectMismatch = async () => {
  const { f, request, state } = await releasedBookkeeping();
  f.put('proposed.yaml', f.target);
  withDatabase(f, (db) => {
    const row = bookkeepingLedgerRow(db),
      ledger = checkedMutableFixtureLedger(parseFixtureJson(row.payload)),
      activation = requiredElement(state.items, 1, 'second research item').research_activation;

    if (!activation) throw Error('Fixture activation is missing');

    const activationBinding = activation.plan.binding,
      ticket = ledger.tickets.find((entry) => entry.ticket_id === activationBinding.lease_ticket_id),
      release = ledger.operations.find(
        (entry) => entry.kind === 'release' && entry.work_id === request.identity.work_id,
      ),
      distinctTicketId = randomUUID(),
      distinctClaimId = randomUUID();

    if (!ticket) throw Error('Fixture released ticket is missing');
    const claim = ledger.claims.find((entry) => entry.ticket_id === ticket.ticket_id);

    if (!claim || !release) throw Error('Fixture release custody is incomplete');

    const distinctTicket = { ...structuredClone(ticket), ticket_id: distinctTicketId, claim_ids: [distinctClaimId] },
      distinctClaim = { ...structuredClone(claim), claim_id: distinctClaimId, ticket_id: distinctTicketId };

    distinctTicket.sequence = ledger.next_sequence;
    ledger.next_sequence += 1;
    expect(ticket.status).toBe('released');
    expect(claim.status).toBe('released');
    expect(distinctTicketId).not.toBe(activationBinding.lease_ticket_id);
    ledger.tickets.push(distinctTicket);
    ledger.claims.push(distinctClaim);
    release.ticket_id = distinctTicketId;
    expect(validateCoordinationLedgerV1(ledger).ok).toBe(true);

    const payload = json(ledger),
      digest = canonicalJsonDigest(ledger);

    db.query('UPDATE agent_host_state SET payload=?,digest=? WHERE rowid=?').run(payload, digest, row.rowid);
    expect(
      querySqliteRow<{ digest: string }>(
        db,
        'SELECT digest FROM agent_host_state WHERE rowid=?',
        'fixture ledger digest',
        row.rowid,
      ).digest,
    ).toBe(digest);
  });

  expectPendingRefusal(f);
};

const selectCurrent = async () => {
  const { f, request, args, state } = historicalFixture('readonly_bookkeeping'),
    priorJournal = structuredClone(state);

  const priorJournalDigest = withDatabase(
    f,
    (db) =>
      querySqliteRow<{ digest: string }>(
        db,
        'SELECT digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        'fixture session ledger digest',
        f.workspace,
        request.identity.work_id,
        request.attempt,
      ).digest,
  );

  expect(priorJournalDigest).toBe(canonicalJsonDigest(priorJournal));
  seedHistoricalResearchLineage(f, request, state, { pendingIndex: 1 });
  withDatabase(f, (db) => {
    const ledgerRow = querySqliteRow<HostStateRowIdPayload & { revision: number }>(
        db,
        "SELECT rowid,revision,payload FROM agent_host_state WHERE kind='ledger'",
        'fixture ledger',
      ),
      ledger = checkedMutableFixtureLedger(parseFixtureJson(ledgerRow.payload)),
      activation = requiredElement(state.items, 1, 'second research item').research_activation;

    if (!activation) throw Error('Fixture activation is missing');

    const activationBinding = activation.plan.binding,
      ticket = ledger.tickets.find((entry) => entry.ticket_id === activationBinding.lease_ticket_id);

    if (!ticket) throw Error('Fixture active ticket is missing');
    const claim = ledger.claims.find((entry) => entry.ticket_id === ticket.ticket_id);

    if (!claim) throw Error('Fixture active claim is missing');

    const oldTicketId = randomUUID(),
      oldClaimId = randomUUID(),
      oldPointer = 'fixture:older-release',
      oldCreatedAt = new Date(Date.parse(ticket.created_at) - 1000).toISOString(),
      oldTicket: MutableFixture<CoordinationLedger>['tickets'][number] = {
        ...structuredClone(ticket),
        ticket_id: oldTicketId,
        sequence: ticket.sequence,
        claim_ids: [oldClaimId],
        status: 'released',
        expires_at: null,
        active_resources: [],
        blocked_resources: [],
        created_at: oldCreatedAt,
      },
      oldClaim: MutableFixture<CoordinationLedger>['claims'][number] = {
        ...structuredClone(claim),
        claim_id: oldClaimId,
        ticket_id: oldTicketId,
        status: 'released',
        created_at: oldCreatedAt,
        renewed_at: oldCreatedAt,
      },
      oldRelease: MutableFixture<CoordinationLedger>['operations'][number] = {
        schema: 'CoordinationOperation/v1',
        kind: 'release',
        ticket_id: oldTicketId,
        work_id: request.identity.work_id,
        thread_id: ticket.thread_id,
        source_revision: ticket.source_revision,
        resources: [...ticket.exclusive_resources],
        operation_id:
          'readonly-bookkeeping-release-' +
          canonicalJsonDigest({
            work_id: request.identity.work_id,
            nativeSessionHandle: ticket.thread_id,
            userRequestPointer: oldPointer,
            requestIntent: 'next_work',
            journal: priorJournalDigest,
          }).slice(0, 40),
        from_ledger_revision: 1,
        to_ledger_revision: 2,
        decided_by: ticket.thread_id,
        decision_pointer: oldPointer,
        created_at: oldCreatedAt,
      };

    expect(ledgerRow.revision).toBe(1);
    expect(ledger.revision).toBe(1);
    expect(ticket.sequence).toBe(1);
    expect(ticket.status).toBe('active');
    expect(claim.status).toBe('active');
    ticket.sequence = 2;
    ledger.tickets.unshift(oldTicket);
    ledger.claims.unshift(oldClaim);
    ledger.next_sequence = 3;
    ledger.revision = 2;
    ledger.operations.push(oldRelease);

    const payload = json(ledger),
      digest = canonicalJsonDigest(ledger);

    db.query('UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE rowid=?').run(
      ledger.revision,
      payload,
      digest,
      ledgerRow.rowid,
    );
    const snapshot = new HostStateStore(db, f.workspace).readHostStateSnapshot(request.identity);

    if (!snapshot.ledgerVersion || !snapshot.ledger) throw Error('Reordered fixture ledger snapshot is incomplete');
    expect(snapshot.ledgerVersion.revision).toBe(2);
    expect(snapshot.ledger).toEqual(ledger);
    expect(snapshot.ledger.tickets.map((entry) => [entry.ticket_id, entry.sequence, entry.status])).toEqual([
      [oldTicketId, 1, 'released'],
      [activationBinding.lease_ticket_id, 2, 'active'],
    ]);
    expect(snapshot.ledger.operations).toEqual([oldRelease]);
  });
  await applyBookkeeping(f, args);
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  f.put('proposed.yaml', f.target);
  withDatabase(f, (db) => {
    const ledgerRow = querySqliteRow<HostStatePayloadRow>(
        db,
        "SELECT revision,payload FROM agent_host_state WHERE kind='ledger'",
        'fixture ledger',
      ),
      journalRow = querySqliteRow<SessionLedgerPayloadRow>(
        db,

        'SELECT payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        'fixture session ledger',
        f.workspace,
        request.identity.work_id,
        request.attempt,
      ),
      ledger = checkedFixtureLedger(parseFixtureJson(ledgerRow.payload)),
      current = ledger.operations.find(
        (entry) =>
          entry.kind === 'release' && entry.work_id === request.identity.work_id && entry.to_ledger_revision === 3,
      );

    expect(ledgerRow.revision).toBe(3);
    expect(ledger.revision).toBe(3);

    if (!current) throw Error('Fixture current release operation is missing');
    expect(current.from_ledger_revision).toBe(2);
    expect(current.to_ledger_revision).toBe(3);
    expect(
      requiredElement(parseSessionJournalPayload(journalRow.payload).items, 1, 'second session item')
        .research_activation,
    ).toBeTruthy();
  });

  const config = loadRuntimeConfig(f.root),
    before = databaseState(f);

  const digest = withDatabase(f, (db) => currentState(db, f.workspace, f.root, config));
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(databaseState(f)).toEqual(before);
};

const denyTwoOwners = async () => {
  const { f, request } = await releasedBookkeeping();
  f.put('proposed.yaml', f.target);
  withDatabase(f, (db) => {
    const ledgerRow = bookkeepingLedgerRow(db),
      journalRow = db
        .query<{ digest: string }, [string, string, number]>(
          'SELECT digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        )
        .get(f.workspace, request.identity.work_id, request.attempt),
      journalDigest = requiredSqliteRow(journalRow, 'fixture session journal').digest,
      ledger = checkedMutableFixtureLedger(parseFixtureJson(ledgerRow.payload)),
      current = ledger.operations.find(
        (entry) => entry.kind === 'release' && entry.work_id === request.identity.work_id,
      ),
      secondPointer = 'fixture:second-current-release',
      release = current;

    if (!release) throw Error('Fixture release operation is missing');

    const second = {
      ...structuredClone(release),
      operation_id:
        'readonly-bookkeeping-release-' +
        canonicalJsonDigest({
          work_id: request.identity.work_id,
          nativeSessionHandle: release.thread_id,
          userRequestPointer: secondPointer,
          requestIntent: 'linked_correction',
          journal: journalDigest,
        }).slice(0, 40),
      decision_pointer: secondPointer,
    };

    ledger.operations.push(second);
    db.query('UPDATE agent_host_state SET payload=?,digest=? WHERE rowid=?').run(
      json(ledger),
      canonicalJsonDigest(ledger),
      ledgerRow.rowid,
    );
  });

  expectPendingRefusal(f);
};

const denyUnactivated = async () => {
  const { f, request, pendingIndex } = await releasedBookkeeping();
  f.put('proposed.yaml', f.target);
  withDatabase(f, (db) => {
    const row = querySqliteRow<SessionLedgerPayloadRow & HostStateRowId>(
        db,
        'SELECT rowid,payload FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        'fixture session ledger',
        f.workspace,
        request.identity.work_id,
        request.attempt,
      ),
      journal = structuredClone(parseSessionJournalPayload(row.payload));

    expect(requiredElement(journal.items, 0, 'first journal item').research_activation).toBeTruthy();
    expect(requiredElement(journal.items, pendingIndex, 'pending journal item').research_activation).toBeTruthy();
    Reflect.deleteProperty(requiredElement(journal.items, pendingIndex, 'pending journal item'), 'research_activation');
    Reflect.deleteProperty(
      requiredElement(journal.items, pendingIndex, 'pending journal item'),
      'research_normalization',
    );
    const payload = json(journal);
    db.query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE rowid=?').run(
      payload,
      canonicalJsonDigest(journal),
      row.rowid,
    );
  });

  expectPendingRefusal(f);
};

const denyProofDrift = async () => {
  const { f, args, state, pendingIndex } = seededBookkeeping(1);
  const pending = requiredElement(state.items, pendingIndex, 'pending journal item');
  await applyBookkeeping(f, args);
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  const approval = await approveProfilePlan(f.root);
  const activation = pending.research_activation;

  if (!activation) throw Error('Fixture pending item has no activation');

  const activationPath = activation.plan.history_path,
    activationBytes = readFileSync(path.join(f.root, activationPath), 'utf8');

  const operationPath = path.join(f.root, '.agent/work', profileOperation, 'runtime-config-rebind-operation.v1.json');
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const operationBefore = readFileSync(operationPath);
  const receiptBefore = readFileSync(receiptPath);
  f.put(activationPath, activationBytes + '{}\n');
  const beforeDeniedApply = databaseState(f);
  await expectRejection(
    configureProfile(profileEffectArgs(f.root, 'apply', approval)),
    /pending\/unknown|activation|history/i,
  );
  expect(databaseState(f)).toEqual(beforeDeniedApply);
  expect(readFileSync(operationPath)).toEqual(operationBefore);
  expect(readFileSync(receiptPath)).toEqual(receiptBefore);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);
  expect(readFileSync(path.join(f.root, activationPath), 'utf8')).toBe(activationBytes + '{}\n');
};

export {
  preservePending,
  freezeUnknown,
  useBoundConfig,
  rejectRetainedDrift,
  rejectReleaseDrift,
  rejectMismatch,
  selectCurrent,
  denyTwoOwners,
  denyUnactivated,
  denyProofDrift,
  seededBookkeeping,
  expectBookkeepingDenial,
  bookkeepingLedgerRow,
  applyBookkeeping,
};
