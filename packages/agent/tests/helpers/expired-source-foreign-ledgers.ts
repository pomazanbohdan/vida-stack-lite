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
