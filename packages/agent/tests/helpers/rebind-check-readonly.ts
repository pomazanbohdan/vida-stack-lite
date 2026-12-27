import { expect } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type CoordinationLedger } from '../../src/contracts/envelopes.ts';
import { type WorkState } from '../../src/host-state.ts';
import {
  checkedFixtureLedger,
  checkedFixtureWork,
  checkedMutableFixtureLedger,
  checkedSqliteInteger,
  databaseState,
  firstJournalItem,
  historicalFixture,
  json,
  parseFixtureJson,
  requiredCliObject,
  requiredElement,
  requiredHostStatePayload,
  requiredRuntimeAgentProfile,
  requiredRuntimeWorkflow,
  requiredWorkLease,
  run,
  withDatabase,
} from './runtime-config-rebind-fixture.ts';
import type { MutableFixture } from './runtime-config-rebind-fixture.ts';
import {
  seededBookkeeping,
  expectBookkeepingDenial,
  bookkeepingLedgerRow,
  applyBookkeeping,
} from './rebind-check-bookkeeping.ts';

const denyPendingEgress = async () => {
  const bookkeeping = seededBookkeeping(0);
  const { f, state, pendingIndex } = bookkeeping;

  const pending = requiredElement(state.items, pendingIndex, 'pending journal item'),
    config = loadRuntimeConfig(f.root),
    workflow = requiredRuntimeWorkflow(config, pending.request.workflow_id);

  const stage = workflow.stages.find((entry) => entry.id === pending.request.stage_id);

  if (!stage) throw Error('Fixture stage is missing');
  const assignment = requiredElement(stage.assignments, pending.request.assignment_index, 'fixture assignment');

  const profile = requiredRuntimeAgentProfile(config, assignment.profile),
    egress = config.agents.egress_policies[profile.egress_policy];

  if (!egress) throw Error('Fixture egress policy is missing');
  expect(pending.request.role).toBe('documentation-researcher');
  expect(egress.allowed_hosts.length).toBeGreaterThan(0);
  await expectBookkeepingDenial(bookkeeping, /egress/);
};

const denyChangedEvidence = async (change: string) => {
  const bookkeeping = seededBookkeeping();
  const { f, state } = bookkeeping;
  const activation = firstJournalItem(state).research_activation;

  if (!activation) throw Error('Fixture journal item has no committed activation');

  const historyPath = activation.plan.history_path,
    fullPath = path.join(f.root, historyPath);

  if (change === 'altered') f.put(historyPath, readFileSync(fullPath, 'utf8') + '{}\n');
  else rmSync(fullPath, { force: true });
  await expectBookkeepingDenial(bookkeeping, /activation|history/i);
};

const denyMissingEvidence = async (change: string) => {
  const bookkeeping = seededBookkeeping();
  const { f, state } = bookkeeping;
  const normalization = firstJournalItem(state).research_normalization;

  if (!normalization) throw Error('Fixture journal item has no normalization record');

  const recordPath = normalization.record_path,
    fullPath = path.join(f.root, recordPath);

  if (change === 'tampered') f.put(recordPath, '{}\n');
  else rmSync(fullPath, { force: true });
  await expectBookkeepingDenial(bookkeeping, /record|research|digest/i);
};

const denyMismatch = async () => {
  const bookkeeping = seededBookkeeping();

  const { f, state, work } = bookkeeping,
    plan = firstJournalItem(state).research_normalization;

  if (!plan) throw Error('Fixture journal item has no normalization record');
  let foundNormalizedArtifact = false;

  const mismatchedWork: WorkState = {
    ...work,
    artifacts: work.artifacts.map((entry) => {
      if (entry.path !== plan.record_path) return entry;
      foundNormalizedArtifact = true;

      return { ...entry, sha256: '0'.repeat(64) };
    }),
  };

  if (!foundNormalizedArtifact) throw Error('Fixture normalized artifact is missing');
  withDatabase(f, (db) =>
    db
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(json(mismatchedWork), canonicalJsonDigest(mismatchedWork)),
  );
  await expectBookkeepingDenial(bookkeeping, /artifact|lineage/i);
};

const releaseExpired = async () => {
  const { f, args, work } = seededBookkeeping(),
    expiry = '2026-10-01T00:00:00.000Z';

  const original = withDatabase(f, (db) => {
    const row = bookkeepingLedgerRow(db),
      ledger = checkedMutableFixtureLedger(parseFixtureJson(row.payload)),
      ticket = ledger.tickets.find((entry) => entry.ticket_id === requiredWorkLease(work).ticket_id),
      claim = ledger.claims.find((entry) => entry.ticket_id === requiredWorkLease(work).ticket_id);

    if (!ticket || !claim) throw Error('Fixture coordination ticket or claim is missing');
    expect(ticket.status).toBe('active');
    expect(claim.status).toBe('active');
    ticket.expires_at = expiry;
    claim.lease_expires_at = expiry;
    db.query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'").run(
      json(ledger),
      canonicalJsonDigest(ledger),
    );

    return { ticket: structuredClone(ticket), claim: structuredClone(claim) };
  });

  expect(original.ticket.expires_at).toBe(original.claim.lease_expires_at);

  const before = databaseState(f),
    engine = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  const result = await applyBookkeeping(f, args, before);
  expect(result.status).toBe('historical_owner_released');
  expect(result.rights_granted).toBe(false);
  expect(result.runtime_acceptance).toBe(false);

  const after = databaseState(f),
    releasedWork = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(after, 'work')), f),
    releasedLedger = checkedFixtureLedger(parseFixtureJson(requiredHostStatePayload(after, 'ledger'))),
    releasedTicket = releasedLedger.tickets.find((entry) => entry.ticket_id === original.ticket.ticket_id),
    releasedClaim = releasedLedger.claims.find((entry) => entry.ticket_id === original.claim.ticket_id);

  if (!releasedTicket || !releasedClaim) throw Error('Released fixture coordination ticket or claim is missing');
  expect(releasedWork.lease).toBeNull();
  expect(releasedWork.lifecycle.phase).toBe(work.lifecycle.phase);
  expect(releasedWork.execution.assignment_attempts).toEqual(work.execution.assignment_attempts);
  expect(releasedWork.artifacts).toEqual(work.artifacts);
  expect(releasedTicket.status).toBe('released');
  expect(releasedTicket.sequence).toBe(original.ticket.sequence);
  expect(releasedTicket.generation).toBe(original.ticket.generation);
  expect(releasedTicket.exclusive_resources).toEqual(original.ticket.exclusive_resources);
  expect(releasedTicket.active_resources).toEqual([]);
  expect(releasedTicket.blocked_resources).toEqual([]);
  expect(releasedTicket.expires_at).toBeNull();
  expect(releasedClaim.status).toBe('released');
  expect(releasedClaim.generation).toBe(original.claim.generation);
  expect(releasedClaim.resources).toEqual(original.claim.resources);
  expect(releasedClaim.lease_expires_at).toBe(expiry);
  expect(
    releasedLedger.operations.filter((operation) => operation.ticket_id === original.ticket.ticket_id),
  ).toHaveLength(1);

  const releasedOperation = releasedLedger.operations.find(
    (operation) => operation.ticket_id === original.ticket.ticket_id,
  );

  if (!releasedOperation) throw Error('Released fixture coordination operation is missing');
  expect(releasedOperation.resources).toEqual(original.ticket.exclusive_resources);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engine);
  expect((await run(args('apply'))).work_version).toEqual(result.work_version);
  const retried = checkedFixtureLedger(parseFixtureJson(requiredHostStatePayload(databaseState(f), 'ledger')));
  expect(retried.operations.filter((operation) => operation.ticket_id === original.ticket.ticket_id)).toHaveLength(1);
};

const denyEarlierTicket = async () => {
  const bookkeeping = seededBookkeeping();
  const { f, work } = bookkeeping;

  const queued = withDatabase(f, (db) => {
    const row = bookkeepingLedgerRow(db),
      ledger = checkedMutableFixtureLedger(parseFixtureJson(row.payload)),
      ownerTicket = ledger.tickets.find((entry) => entry.ticket_id === requiredWorkLease(work).ticket_id);

    if (!ownerTicket) throw Error('Fixture owner ticket is missing');

    const earlier: MutableFixture<CoordinationLedger>['tickets'][number] = {
      ...structuredClone(ownerTicket),
      ticket_id: 'earlier-fifo-ticket',
      work_id: 'earlier-fifo-work',
      thread_id: 'earlier-fifo-thread',
      sequence: ownerTicket.sequence,
      status: 'queued',
      claim_ids: [],
      active_resources: [],
      blocked_resources: [...ownerTicket.exclusive_resources],
      expires_at: null,
    };

    ownerTicket.sequence++;
    ledger.tickets.unshift(earlier);
    ledger.next_sequence = Math.max(ledger.next_sequence, ownerTicket.sequence + 1);
    db.query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'").run(
      json(ledger),
      canonicalJsonDigest(ledger),
    );

    return { owner: structuredClone(ownerTicket), ticket: structuredClone(earlier) };
  });

  expect(queued.ticket.status).toBe('queued');
  expect(queued.ticket.sequence).toBeLessThan(queued.owner.sequence);
  expect(queued.ticket.blocked_resources.some((resource) => queued.owner.exclusive_resources.includes(resource))).toBe(
    true,
  );
  await expectBookkeepingDenial(bookkeeping, /FIFO|resource activation/i);
};

const rejectOwner = async () => {
  const { f, args } = seededBookkeeping();

  const before = databaseState(f),
    foreignOwner = args('inspect');

  foreignOwner[7] = 'foreign-owner';
  await Promise.resolve(expect(run(foreignOwner)).rejects.toThrow(/original owner differs/));
  expect(databaseState(f)).toEqual(before);

  const inspected = await run(args('inspect')),
    inspectedRequest = requiredCliObject(inspected, 'request', 'inspection request'),
    inspection = requiredCliObject(inspectedRequest, 'inspection', 'release inspection'),
    expectedMaintenanceGeneration = checkedSqliteInteger(
      inspection.expectedMaintenanceGeneration,
      'expected maintenance generation',
    );

  f.put(
    'release.json',
    json({
      ...inspectedRequest,
      inspection: {
        ...inspection,
        expectedMaintenanceGeneration: expectedMaintenanceGeneration + 1,
      },
    }),
  );
  await Promise.resolve(expect(run(args('apply'))).rejects.toThrow(/CAS changed/));
  expect(databaseState(f)).toEqual(before);
};

const denySettledDrift = async (predicate: Parameters<typeof historicalFixture>[0]) => {
  const { f, request, args } = historicalFixture(predicate),
    before = databaseState(f);

  f.put(
    'release.json',
    json({ ...request, schema: 'SettledResearchOwnerReleaseRequest/v1', predicate: 'settled_research' }),
  );
  const control = args('inspect');
  control[0] = '--release-settled-research-owner';
  await Promise.resolve(
    expect(run(control)).rejects.toThrow(
      predicate === 'unknown_readonly' ? /unfinished issued effects/ : /settled research/,
    ),
  );
  expect(databaseState(f)).toEqual(before);
};

export {
  denyPendingEgress,
  denyChangedEvidence,
  denyMissingEvidence,
  denyMismatch,
  releaseExpired,
  denyEarlierTicket,
  rejectOwner,
  denySettledDrift,
};
