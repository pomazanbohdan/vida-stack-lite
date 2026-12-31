import { readFileSync, writeFileSync } from 'node:fs';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import type { ExpiredIssuedSourceReportRecoveryInspectionRequest } from '../../src/orchestration/expired-issued-source-report-recovery.ts';
import { acquireRolloverFence, rolloverStore } from './ledger-rollover-fixture.ts';
import type { WorkIdentity } from '../../src/host-state.ts';
import { readPausedLocator } from '../../src/config/host-ledger-archive.ts';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import type { Database } from 'bun:sqlite';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { expect } from 'bun:test';
import type { CoordinationLedger } from '../../src/host-state.ts';
import { mutableCoordinationLedger } from './configured-frontier-host-fixture.ts';
import { requiredValue } from './host-state-test-shared.ts';

export function foreignLedgers(source: CoordinationLedger, ticketId: string) {
  const writerTicket = requiredValue(
      source.tickets.find((ticket) => ticket.ticket_id === ticketId),
      'expired writer ticket',
    ),
    owner = { work_id: 'foreign-expired-work', thread_id: 'foreign-expired-thread' },
    foreignTicket = {
      ...writerTicket,
      ...owner,
      contour_keys: [...writerTicket.contour_keys],
      exclusive_resources: [...writerTicket.exclusive_resources],
      project_ids: [...writerTicket.project_ids],
    };

  const queued = mutableCoordinationLedger(source);
  const conflicting = mutableCoordinationLedger(source);

  for (const ledger of [queued, conflicting]) {
    ledger.revision++;
    ledger.next_sequence++;
  }

  for (const ticket of queued.tickets) ticket.sequence++;

  const file = requiredValue(
      writerTicket.exclusive_resources.find((key) => key.startsWith('file:')),
      'issued file',
    ),
    alias = 'file:' + file.slice(5).toUpperCase();

  expect(alias).not.toBe(file);
  queued.tickets.push({
    ...foreignTicket,
    ticket_id: 'foreign-expired-queued-ticket',
    contour_keys: [alias],
    exclusive_resources: [alias],
    sequence: 1,
    status: 'queued',
    claim_ids: [],
    active_resources: [],
    blocked_resources: [],
    expires_at: null,
  });

  const writerClaim = requiredValue(
    source.claims.find((claim) => claim.ticket_id === writerTicket.ticket_id && claim.status === 'active'),
    'expired writer claim',
  );

  const foreignExpiry = new Date(Date.now() + 3600_000).toISOString();

  const ticket_id = 'foreign-expired-conflict-ticket',
    claim_id = 'foreign-expired-conflict-claim';

  conflicting.tickets.push({
    ...foreignTicket,
    ticket_id,
    sequence: source.next_sequence,
    claim_ids: [claim_id],
    active_resources: [...writerTicket.active_resources],
    blocked_resources: [...writerTicket.blocked_resources],
    expires_at: foreignExpiry,
  });
  conflicting.claims.push({
    ...writerClaim,
    ...owner,
    claim_id,
    ticket_id,
    resources: [...writerClaim.resources],
    lease_expires_at: foreignExpiry,
  });

  return { queued, conflicting };
}

export function retainedReport(changedPath: string, action_id: string, issue_id: string, host_attempt_id: string) {
  const summary = 'Retained expired-lease Source report';

  return parseSessionBridgeObservation({
    schema: 'VidaSessionObservation/v1',
    action_id,
    issue_id,
    host_attempt_id,
    changed_paths: [changedPath],
    agent_id: 'fixture:expired-lease-source-writer',
    tool_call_ref: 'fixture:expired-lease-source-report',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: ['fixture://expired-lease-source-report'],
  });
}

// Preserve the real issued approval and Journal, with independent SQLite writes per case.
export async function withExpiredWriterCopy(
  source: { db: Database; host: HostStateStore; f: { root: string } },
  run: (host: HostStateStore, db: Database) => Promise<void> | void,
) {
  const name = 'recovery-' + randomUUID() + '.db';
  const workspace = source.host.workspaceId;
  source.db.query('VACUUM main INTO ?').run(path.join(source.f.root, name));
  const db = openHostStateDatabase(source.f.root, name, workspace);

  try {
    const host = new HostStateStore(db, workspace, undefined, undefined, undefined, undefined, source.f.root);
    await run(host, db);
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}

async function verifyDrainedWriter(
  db: Database,
  root: string,
  identity: WorkIdentity,
  host: HostStateStore,
  commit: () => ReturnType<HostStateStore['commitExpiredIssuedSourceReport']>,
  changed: () => ReturnType<HostStateStore['commitExpiredIssuedSourceReport']>,
) {
  const before = host.readHostStateSnapshot(identity);
  const paused = commit();
  expect(paused.work?.lease).toBeNull();
  expect(paused.work?.execution.status).toBe('suspended');
  expect(paused.ledger?.next_sequence).toBe(before.ledger?.next_sequence);
  expect(paused.ledger?.tickets.map((t) => t.status)).toEqual(
    before.ledger?.tickets.map((t) => (t.status === 'read_only' ? 'read_only' : 'released')),
  );
  expect(paused.ledger?.claims.map((c) => c.status)).toEqual(
    before.ledger?.claims.map((c) => (c.status === 'recovered' ? 'recovered' : 'released')),
  );
  expect(changed).toThrow(/paused release differs/);
  expect(commit()).toEqual(paused);
  const journal = requiredValue(host.readWorkSessionJournal(identity), 'paused Journal');
  expect(journal.version).toEqual(paused.journalVersion);
  expect(journal.state.items[0]?.observation?.recovery_reason).toBe('expired_lease_completed_report');
  const maintenance = rolloverStore(db, identity.project_ids, root);
  const fence = acquireRolloverFence(maintenance, 'expired-writer-drain', identity.project_ids);
  const head = requiredValue(paused.ledgerVersion, 'paused Ledger');

  const source = requiredValue(
    paused.work?.artifacts.find((item) => item.artifact_id === 'admission-source-snapshot'),
    'admission snapshot',
  );

  const file = path.join(root, source.path);
  const bytes = readFileSync(file);
  const image = db.serialize();

  try {
    writeFileSync(file, Buffer.concat([bytes, Buffer.from(' ')]));
    await expect(maintenance.settleLedgerDrain(fence, head)).rejects.toThrow(/admission source changed/);
    expect(db.serialize()).toEqual(image);
  } finally {
    writeFileSync(file, bytes);
  }

  const receipt = await maintenance.settleLedgerDrain(fence, head);
  expect(await maintenance.settleLedgerDrain(fence, head)).toEqual(receipt);

  const locator = readPausedLocator(db, maintenance.workspaceId, {
    identity: { ...identity, project_ids: [...identity.project_ids] },
    attempt: journal.state.attempt,
    run_id: journal.state.run_id,
    work_version: requiredValue(paused.workVersion, 'paused Work'),
    journal_version: journal.version,
  });

  if (locator?.schema !== 'WriterPostimageArchiveLocator/v1') throw Error('missing drained writer locator');
  expect(locator.ticket_id).toBe(requiredValue(before.work?.lease, 'original writer lease').ticket_id);
  expect(locator.writer.writer_ticket_id).toBe(locator.ticket_id);
  expect(host.readHostStateSnapshot(identity).work).toEqual(paused.work);
}

export async function checkDrainedReport(
  {
    db,
    host,
    f,
    observation,
    inspectionRequest,
    expire,
  }: {
    db: Database;
    host: HostStateStore;
    f: { identity: WorkIdentity; root: string };
    observation: ReturnType<typeof retainedReport>;
    inspectionRequest: ExpiredIssuedSourceReportRecoveryInspectionRequest;
    expire: () => void;
  },
  original: boolean,
) {
  expire();
  const issued = requiredValue(host.readWorkSessionJournal(f.identity), 'issued Journal');
  const reservation = requiredValue(issued.state.items[0]?.host_reservation, 'writer reservation');
  const before = host.readHostStateSnapshot(f.identity);
  installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
  db.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(host.workspaceId);
  const approval = requiredValue(reservation.authorization, 'writer authorization');
  host.completeWorkflowAttemptWithApproval(approval, observation);
  const retained = host.readHostStateSnapshot(f.identity);
  expect(retained.ledgerVersion).toEqual(before.ledgerVersion);

  const attemptId = inspectionRequest.hostAttemptId;

  const completed = requiredValue(
    retained.work?.execution.assignment_attempts.find((attempt) => attempt.attempt_id === attemptId),
    'retained writer attempt',
  );

  expect(completed).toMatchObject({
    status: 'completed',
    result: observation,
    result_digest: canonicalJsonDigest(observation),
  });

  const recovered = host.inspectExpiredIssuedSourceReport(inspectionRequest);

  const commit = (
    verify = () => ({ fixture: 'expired-issued-report-proof' }),
    decisionPointer = inspectionRequest.decisionPointer,
  ) =>
    host.commitExpiredIssuedSourceReport(
      {
        ...inspectionRequest,
        decisionPointer,
        expectedWork: recovered.expected_work,
        expectedLedger: recovered.expected_ledger,
        expectedJournal: recovered.expected_journal,
        expectedMaintenanceGeneration: recovered.expected_maintenance_generation,
      },
      verify,
    );

  let count = 0;
  expect(() => commit(() => ({ fixture: String(++count) }))).toThrow(/proof changed/);
  expect(host.readHostStateSnapshot(f.identity)).toEqual(retained);
  expect(host.readWorkSessionJournal(f.identity)).toEqual(issued);

  if (!original) {
    const receipt = db
      .query<{ digest: string }, [string]>('SELECT digest FROM agent_host_initial_source_continuation WHERE work_id=?')
      .get(f.identity.work_id);

    const digest = requiredValue(receipt, 'continuation').digest;
    const change = db.query('UPDATE agent_host_initial_source_continuation SET digest=? WHERE work_id=? AND digest=?');
    const invalid = '0'.repeat(64);
    expect(change.run(invalid, f.identity.work_id, digest).changes).toBe(1);

    try {
      expect(commit).toThrow(/continuation/);
    } finally {
      expect(change.run(digest, f.identity.work_id, invalid).changes).toBe(1);
    }

    expect(host.readHostStateSnapshot(f.identity)).toEqual(retained);
    expect(host.readWorkSessionJournal(f.identity)).toEqual(issued);
  }

  await verifyDrainedWriter(db, f.root, f.identity, host, commit, () => commit(undefined, 'fixture:changed-pointer'));
}
