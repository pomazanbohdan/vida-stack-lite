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
