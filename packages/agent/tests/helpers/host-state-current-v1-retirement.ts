import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import path from 'node:path';
import { HostStateStore } from '../../src/host-state.ts';
import {
  atIndex,
  clone,
  commitHostState,
  commitHostStateOn,
  firstClaim,
  firstTicket,
  fixture,
  handles,
  identity,
  includeExistingLedger,
  next,
  requiredLease,
  revokeTicket,
  root,
  setFixtureField,
  workspace,
} from './host-state-test-shared.ts';
import { hostFixture, store } from './host-state-current-v1-context.ts';

export const retirementCases = {
  'binds ticket retirement history to the exact work CAS transition'() {
    hostFixture.setPreserveHostFixtureRoot('case failed or timed out');
    const deadline = performance.now() + 5_000;
    const initial = fixture();
    const retiredTicket = firstTicket(initial.nextLedger);
    const retiredClaim = firstClaim(initial.nextLedger);
    retiredTicket.ticket_id = 'ticket-retired';
    retiredTicket.source_revision = 'source-old';
    retiredTicket.claim_ids = ['claim-retired'];
    retiredClaim.claim_id = 'claim-retired';
    retiredClaim.ticket_id = 'ticket-retired';
    setFixtureField(requiredLease(initial.nextWork), 'ticket_id', 'ticket-retired');
    initial.nextLedger.tickets.push({
      ...clone(retiredTicket),
      ticket_id: 'ticket-superseding',
      source_revision: 'source',
      sequence: 2,
      status: 'queued',
      claim_ids: [],
      expires_at: null,
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
    });
    initial.nextLedger.next_sequence = 3;
    const saved = commitHostState(initial);

    const staleRevision = next(saved);
    staleRevision.nextWork.lease = null;
    revokeTicket(staleRevision.nextLedger, firstTicket(staleRevision.nextLedger));
    staleRevision.nextLedger.retirements.push({
      schema: 'CoordinationTicketRetirement/v1',
      retirement_id: 'retirement-stale-work-revision',
      work_id: identity.work_id,
      thread_id: 'thread',
      ticket_id: 'ticket-retired',
      generation: 1,
      source_revision: 'source',
      ticket_source_revision: 'source-old',
      superseding_ticket_id: 'ticket-superseding',
      superseding_source_revision: 'source',
      from_status: 'active',
      to_status: 'read_only',
      resources: ['file:src/task.ts'],
      reason: 'superseded',
      pointer: '.agent/decisions/retirement.json',
      actor: 'principal-1',
      from_revision: 100,
      to_revision: 101,
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      timestamp: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(staleRevision)).toThrow(
      /history transition invalid|coordination rebind binding invalid/,
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
    const valid = clone(staleRevision);
    const retirement = atIndex(valid.nextLedger.retirements, 0, 'owned retirement');
    retirement.retirement_id = 'retirement-owned-current-work';
    retirement.from_revision = saved.work.revision;
    retirement.to_revision = valid.nextWork.revision;
    const retired = commitHostState(valid);
    expect(retired.ledger.retirements).toEqual([retirement]);
    expect(retired.work.lease).toBeNull();
    expect(firstTicket(retired.ledger).status).toBe('read_only');
    expect(() => commitHostState(valid)).toThrow('state compare-and-swap conflict');
    expect(store.readHostStateSnapshot(identity)).toEqual(retired);

    if (performance.now() >= deadline) throw new Error('Host ticket retirement fixture exceeded its case deadline');
    hostFixture.setPreserveHostFixtureRoot(false);
  },
  'rejects incomplete handoff, cross-generation FIFO bypass and terminal ticket reactivation'() {
    const incomplete = fixture();
    incomplete.nextWork.lease = null;
    Object.assign(firstTicket(incomplete.nextLedger), {
      status: 'ready_for_handoff',
      active_resources: [],
      expires_at: null,
    });
    firstClaim(incomplete.nextLedger).status = 'recovered';
    expect(() => commitHostState(incomplete)).toThrow(/complete current ownership/);

    const bypass = fixture();

    const laterTicket = {
      ...clone(firstTicket(bypass.nextLedger)),
      ticket_id: 'ticket-later-generation',
      generation: 2,
      sequence: 2,
      claim_ids: ['claim-later-generation'],
    };

    const laterClaim = {
      ...clone(firstClaim(bypass.nextLedger)),
      claim_id: 'claim-later-generation',
      ticket_id: laterTicket.ticket_id,
      generation: 2,
    };

    Object.assign(firstTicket(bypass.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    firstClaim(bypass.nextLedger).status = 'recovered';
    bypass.nextLedger.tickets.push(laterTicket);
    bypass.nextLedger.claims.push(laterClaim);
    bypass.nextLedger.open_generation = 2;
    bypass.nextLedger.next_sequence = 3;
    bypass.nextWork.lease = {
      ticket_id: laterTicket.ticket_id,
      thread_id: laterTicket.thread_id,
      generation: laterTicket.generation,
    };
    expect(() => commitHostState(bypass)).toThrow(/coordination FIFO/);

    const saved = commitHostState(fixture());
    const revoke = next(saved);
    revoke.nextWork.lease = null;
    firstTicket(revoke.nextLedger).generation = 2;
    revokeTicket(revoke.nextLedger);
    const terminal = commitHostState(revoke);
    const reactivate = next(terminal);
    firstTicket(reactivate.nextLedger).status = 'active';
    firstTicket(reactivate.nextLedger).generation = 3;
    firstTicket(reactivate.nextLedger).claim_ids.push('claim-reactivated');
    firstTicket(reactivate.nextLedger).active_resources = ['file:src/task.ts'];
    firstTicket(reactivate.nextLedger).expires_at = '2099-01-01T00:00:00.000Z';
    reactivate.nextLedger.claims.push({
      schema: 'WorkstreamClaim/v1',
      claim_id: 'claim-reactivated',
      ticket_id: 'ticket-work',
      work_id: identity.work_id,
      thread_id: 'thread',
      generation: 3,
      resources: ['file:src/task.ts'],
      lease_expires_at: '2099-01-01T00:00:00.000Z',
      status: 'active',
      created_at: '2026-09-18T00:00:00.000Z',
      renewed_at: '2026-09-18T00:00:00.000Z',
    });
    reactivate.nextWork.lease = { ticket_id: 'ticket-work', thread_id: 'thread', generation: 3 };
    expect(() => commitHostState(reactivate)).toThrow(/terminal ticket mutation/);
  },
  'accepts an authorized notice acknowledgement and partial claim release'() {
    hostFixture.setPreserveHostFixtureRoot('case failed or timed out');
    const deadline = performance.now() + 5_000;
    const first = commitHostState(fixture());
    const queued = fixture('other');
    queued.nextWork.lease = null;
    Object.assign(firstTicket(queued.nextLedger), {
      status: 'queued',
      active_resources: [],
      blocked_resources: ['file:src/task.ts'],
      expires_at: null,
    });
    setFixtureField(firstClaim(queued.nextLedger), 'status', 'recovered');
    queued.expectedLedger = first.ledgerVersion;
    queued.nextLedger.revision = 2;
    includeExistingLedger(queued, first.ledger);
    queued.nextLedger.notices.push({
      schema: 'ConflictNotice/v1',
      notice_id: 'notice-shared',
      generation: 1,
      contender_ticket_id: 'ticket-other',
      contender_work_id: 'other',
      owner_ticket_id: 'ticket-work',
      owner_work_id: 'work',
      owner_thread_id: 'thread',
      resources: ['file:src/task.ts'],
      status: 'open',
      acknowledgements: [],
      created_at: '2026-09-18T00:00:00.000Z',
    });
    const terminalNotice = clone(queued);
    atIndex(terminalNotice.nextLedger.notices, 0, 'terminal notice fixture').status = 'acknowledged';
    expect(() => commitHostState(terminalNotice)).toThrow(
      /acknowledged notice requires an acknowledgement|history transition invalid/,
    );
    const queuedSaved = commitHostState(queued);
    const emptyAcknowledgement = next(queuedSaved);
    atIndex(emptyAcknowledgement.nextLedger.notices, 0, 'empty acknowledgement notice').status = 'acknowledged';
    expect(() => commitHostState(emptyAcknowledgement)).toThrow(/acknowledged notice requires an acknowledgement/);
    const acknowledge = next(queuedSaved);
    const acknowledgementNotice = atIndex(acknowledge.nextLedger.notices, 0, 'acknowledged notice');
    acknowledgementNotice.status = 'acknowledged';
    const acknowledgements = acknowledgementNotice.acknowledgements;

    if (!Array.isArray(acknowledgements)) throw new Error('acknowledgement list fixture is missing');
    acknowledgements.push({
      actor: 'principal-other',
      at: '2026-09-18T00:01:00.000Z',
    });
    const acknowledged = commitHostState(acknowledge);
    expect(atIndex(acknowledged.ledger.notices, 0, 'committed acknowledged notice').status).toBe('acknowledged');
    const resolved = next(acknowledged);
    atIndex(resolved.nextLedger.notices, 0, 'resolved notice').status = 'resolved';
    resolved.nextLedger.dispositions.push({
      schema: 'ConflictDisposition/v1',
      disposition_id: 'disposition-unrelated-claim',
      subject_kind: 'claim',
      subject_id: 'claim-other',
      kind: 'recover_expired',
      decided_by: 'principal-other',
      decision_pointer: '.agent/decisions/coordination.json',
      created_at: '2026-09-18T00:02:00.000Z',
    });
    const queuedIdentity = { ...identity, work_id: 'other' };
    expect(() => commitHostState(resolved)).toThrow('resolved notice requires a disposition');
    expect(store.readHostStateSnapshot(queuedIdentity)).toEqual(acknowledged);
    resolved.nextLedger.dispositions.push({
      ...atIndex(resolved.nextLedger.dispositions, 0, 'prior claim disposition'),
      disposition_id: 'disposition-resolve-notice',
      subject_kind: 'notice',
      subject_id: acknowledgementNotice.notice_id,
      kind: 'serialize',
    });
    const settled = commitHostState(resolved);
    expect(atIndex(settled.ledger.notices, 0, 'persisted resolved notice').status).toBe('resolved');
    expect(settled.ledger.dispositions).toEqual(resolved.nextLedger.dispositions);
    expect(() => commitHostState(resolved)).toThrow('state compare-and-swap conflict');
    expect(store.readHostStateSnapshot(queuedIdentity)).toEqual(settled);

    const partialDatabase = new Database(path.join(root, 'partial.sqlite'), { create: true, strict: true });
    handles.push(partialDatabase);
    const partialStore = new HostStateStore(partialDatabase, workspace);
    const initial = fixture();
    initial.nextWork.binding.allowed_resources.push('file:src/second.ts');
    initial.nextWork.lifecycle.scope.allowed_paths.push('src/second.ts');
    firstTicket(initial.nextLedger).contour_keys.push('file:src/second.ts');
    firstTicket(initial.nextLedger).exclusive_resources.push('file:src/second.ts');
    firstTicket(initial.nextLedger).active_resources.push('file:src/second.ts');
    firstClaim(initial.nextLedger).resources.push('file:src/second.ts');
    const partialSaved = commitHostStateOn(partialStore, initial);
    const release = next(partialSaved);
    setFixtureField(firstTicket(release.nextLedger), 'generation', 2);
    firstTicket(release.nextLedger).active_resources = ['file:src/task.ts'];
    setFixtureField(firstClaim(release.nextLedger), 'generation', 2);
    firstClaim(release.nextLedger).resources = ['file:src/task.ts'];
    setFixtureField(requiredLease(release.nextWork), 'generation', 2);
    expect(firstTicket(commitHostStateOn(partialStore, release).ledger).active_resources).toEqual(['file:src/task.ts']);

    if (performance.now() >= deadline) throw new Error('Host notice resolution fixture exceeded its case deadline');
    hostFixture.setPreserveHostFixtureRoot(false);
  },
  'rejects duplicate active ownership, active-claim expansion and orphan rebind history'() {
    const duplicate = fixture();
    duplicate.nextLedger.claims.push({ ...clone(firstClaim(duplicate.nextLedger)), claim_id: 'claim-duplicate' });
    firstTicket(duplicate.nextLedger).claim_ids.push('claim-duplicate');
    expect(() => commitHostState(duplicate)).toThrow(/active claim ownership/);

    const expansionDatabase = new Database(path.join(root, 'expansion.sqlite'), { create: true, strict: true });
    handles.push(expansionDatabase);
    const expansionStore = new HostStateStore(expansionDatabase, workspace);
    const expansionInitial = fixture();
    expansionInitial.nextWork.binding.allowed_resources.push('file:src/second.ts');
    expansionInitial.nextWork.lifecycle.scope.allowed_paths.push('src/second.ts');
    firstTicket(expansionInitial.nextLedger).contour_keys.push('file:src/second.ts');
    firstTicket(expansionInitial.nextLedger).exclusive_resources.push('file:src/second.ts');
    const expansionSaved = commitHostStateOn(expansionStore, expansionInitial);
    const expansion = next(expansionSaved);
    setFixtureField(firstTicket(expansion.nextLedger), 'generation', 2);
    firstTicket(expansion.nextLedger).active_resources.push('file:src/second.ts');
    setFixtureField(firstClaim(expansion.nextLedger), 'generation', 2);
    firstClaim(expansion.nextLedger).resources.push('file:src/second.ts');
    setFixtureField(requiredLease(expansion.nextWork), 'generation', 2);
    expect(() => commitHostStateOn(expansionStore, expansion)).toThrow(/active claim resources cannot expand/);

    const saved = commitHostState(fixture());
    const orphan = next(saved);
    orphan.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-orphan',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-missing',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: [],
      retired_claim_ids: ['claim-missing'],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: 1,
      to_ledger_revision: 2,
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(orphan)).toThrow(/rebind ticket is missing/);
    const staleRevision = next(saved);
    staleRevision.nextLedger.rebinds.push({
      schema: 'CoordinationScopeRebind/v1',
      rebind_id: 'rebind-stale-revision',
      work_id: identity.work_id,
      previous_ticket_id: null,
      previous_source_revision: null,
      ticket_id: 'ticket-work',
      thread_id: 'thread',
      source_revision: 'source',
      resources: ['file:src/task.ts'],
      claimed_resources: ['file:src/task.ts'],
      retired_claim_ids: [],
      reason: 'scope correction',
      decided_by: 'principal-1',
      decision_pointer: '.agent/decisions/rebind.json',
      from_ledger_revision: 100,
      to_ledger_revision: 101,
      created_at: '2026-09-18T00:00:00.000Z',
    });
    expect(() => commitHostState(staleRevision)).toThrow(
      /history transition invalid|coordination rebind binding invalid/,
    );
  },
};
