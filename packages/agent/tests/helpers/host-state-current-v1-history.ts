import { expect } from 'bun:test';
import {
  atIndex,
  artifact,
  clone,
  commitHostState,
  firstClaim,
  firstTicket,
  fixture,
  frozenContour,
  identity,
  includeExistingLedger,
  next,
  requiredValue,
  revokeTicket,
  setActiveLease,
  setFixtureField,
} from './host-state-test-shared.ts';
import { store } from './host-state-current-v1-context.ts';

export const historyCases = {
  'allows append-only artifacts, phase progress, lease renewal and explicit fenced revocation'() {
    const saved = commitHostState(fixture());
    const input = next(saved);
    input.nextWork.artifacts.push(artifact());
    input.nextWork.execution.phase = 'validation';
    setActiveLease(input.nextLedger, new Date(Date.now() + 7200_000).toISOString());
    const progressed = commitHostState(input);
    const revoke = next(progressed);
    revoke.nextWork.lease = null;
    firstTicket(revoke.nextLedger).generation = 2;
    revokeTicket(revoke.nextLedger);
    const revoked = commitHostState(revoke);
    expect(firstTicket(revoked.ledger).generation).toBe(2);
    expect(revoked.work.artifacts).toEqual([artifact()]);
  },
  'rejects a later active claim behind an earlier blocked FIFO request'() {
    const earlier = fixture();
    earlier.nextWork.lease = null;
    Object.assign(firstTicket(earlier.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    setFixtureField(firstClaim(earlier.nextLedger), 'status', 'recovered');
    const saved = commitHostState(earlier);
    const later = fixture('other');
    later.expectedLedger = saved.ledgerVersion;
    later.nextLedger.revision = saved.ledger.revision + 1;
    includeExistingLedger(later, saved.ledger);
    expect(() => commitHostState(later)).toThrow(/FIFO/);
  },
  'rejects shortening a current active claim lease'() {
    const saved = commitHostState(fixture());
    const input = next(saved);
    setActiveLease(
      input.nextLedger,
      new Date(
        Date.parse(requiredValue(firstTicket(saved.ledger).expires_at, 'current ticket expiry')) - 1000,
      ).toISOString(),
    );
    expect(() => commitHostState(input)).toThrow(/expiry cannot regress/);
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  },
  'rejects incomplete operation history and unsupported generation jumps'() {
    const invalidOperation = fixture();
    invalidOperation.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-incomplete',
      kind: 'release',
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      created_at: new Date().toISOString(),
    });
    expect(() => commitHostState(invalidOperation)).toThrow(/current CoordinationLedger/);
    const missingNotice = fixture();
    missingNotice.nextLedger.dispositions.push({
      schema: 'ConflictDisposition/v1',
      disposition_id: 'disposition-orphan',
      subject_kind: 'notice',
      subject_id: 'notice-missing',
      kind: 'serialize',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/coordination.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(missingNotice)).toThrow(/disposition subject is missing/);
    const invalidContour = fixture();
    invalidContour.nextLedger.contours.push({
      schema: 'ReleaseContour/v1',
      contour_id: 'contour-invalid',
      generation: 1,
      work_ids: [identity.work_id],
      ticket_ids: [firstTicket(invalidContour.nextLedger).ticket_id],
      frozen: true,
      created_at: '2026-09-18T00:00:00.000Z',
      contour_digest: 'f'.repeat(64),
    });
    expect(() => commitHostState(invalidContour)).toThrow(/contour digest binding/);
    const initialHistory = fixture();
    initialHistory.nextLedger.contours.push(frozenContour(initialHistory.nextLedger));
    expect(() => commitHostState(initialHistory)).toThrow(/initial ledger/);
    const saved = commitHostState(fixture());
    const generationJump = next(saved);
    generationJump.nextLedger.open_generation += 2;
    expect(() => commitHostState(generationJump)).toThrow(/generation transition/);

    const progressed = commitHostState(next(saved));
    const backdated = next(progressed);
    backdated.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-backdated',
      kind: 'release',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/release.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(backdated)).toThrow(/new coordination operation revision/);

    const wildcardRelease = next(progressed);
    wildcardRelease.nextLedger.operations.push({
      schema: 'CoordinationOperation/v1',
      operation_id: 'operation-wildcard',
      kind: 'release',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/**'],
      from_ledger_revision: progressed.ledger.revision,
      to_ledger_revision: progressed.ledger.revision + 1,
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/release.json',
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(wildcardRelease)).toThrow(/new release operation ticket binding/);
  },
  'rejects invalid FIFO insertion, unready freeze, orphan retirement and historical claim rewrites'() {
    const saved = commitHostState(fixture());
    const invalidSequence = fixture('other', 'file:src/other.ts');
    invalidSequence.expectedLedger = saved.ledgerVersion;
    invalidSequence.nextLedger.revision = 2;
    includeExistingLedger(invalidSequence, saved.ledger);
    const foreign = clone(invalidSequence);
    firstClaim(foreign.nextLedger).created_at = '2020-01-01T00:00:00.000Z';
    expect(() => commitHostState(foreign)).toThrow('foreign claim mutation forbidden');
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);

    const insertedTicket = atIndex(invalidSequence.nextLedger.tickets, 1, 'inserted FIFO ticket');
    insertedTicket.sequence++;
    invalidSequence.nextLedger.next_sequence++;
    expect(() => commitHostState(invalidSequence)).toThrow(/FIFO sequence/);

    const unreadyFreeze = next(saved);
    unreadyFreeze.nextLedger.open_generation = 2;
    unreadyFreeze.nextLedger.contours.push(frozenContour(unreadyFreeze.nextLedger));
    expect(() => commitHostState(unreadyFreeze)).toThrow(/frozen prior-generation contour/);

    const orphanRetirement = next(saved);
    orphanRetirement.nextLedger.retirements.push({
      schema: 'CoordinationTicketRetirement/v1',
      retirement_id: 'retirement-orphan',
      work_id: identity.work_id,
      thread_id: 'thread',
      ticket_id: 'ticket-missing',
      generation: 1,
      source_revision: 'source-2',
      ticket_source_revision: 'source',
      superseding_ticket_id: 'ticket-superseding-missing',
      superseding_source_revision: 'source-2',
      from_status: 'active',
      to_status: 'read_only',
      resources: [],
      reason: 'superseded',
      pointer: '.agent/decisions/retirement.json',
      actor: 'principal-1',
      from_revision: 1,
      to_revision: 2,
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      timestamp: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(orphanRetirement)).toThrow(/retirement ticket is missing/);

    const revoke = next(saved);
    firstTicket(revoke.nextLedger).generation = 2;
    revokeTicket(revoke.nextLedger);
    revoke.nextWork.lease = null;
    const revoked = commitHostState(revoke);
    const backdated = next(revoked);
    firstClaim(backdated.nextLedger).created_at = '2020-01-01T00:00:00.000Z';
    expect(() => commitHostState(backdated)).toThrow('claim authority changed');
    expect(store.readHostStateSnapshot(identity)).toEqual(revoked);

    const rewrite = next(revoked);
    setFixtureField(firstClaim(rewrite.nextLedger), 'generation', 2);
    expect(() => commitHostState(rewrite)).toThrow(/claim generation transition/);
  },
};
