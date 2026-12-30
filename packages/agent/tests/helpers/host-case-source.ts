import { expect, mock } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { createFailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { admitLocalSessionWork } from '../../src/orchestration/local-work-admission.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  clone,
  commitHostStateOn,
  failedFinalHostCaseTimeoutMs,
  next,
  readFixtureHostRows,
  readPresentSnapshot,
  requiredLease,
  requiredValue,
  withCorruptedFixtureWorkRow,
} from './host-state-test-shared.ts';

const staleReport = async () => {
  await createFailedFinalCorrectionFixture('failed', {
    noEffectRetry: 'same-slot',
    verifyNoEffectReport({ store: host, ledger, identity: owner, journal, observation, source, preparePeerAdmission }) {
      const original = readPresentSnapshot(host, owner);
      const originalLease = requiredLease(original.work);

      const noEffect = requiredValue(
        original.work.execution.assignment_attempts.find((attempt) => attempt.status === 'no_effect'),
        'stale-root no-effect predecessor',
      );

      expect(noEffect.lease.ticket_id).toBe(originalLease.ticket_id);
      expect(noEffect.lease.generation).toBe(original.ledger.open_generation);
      expect(originalLease.generation).toBe(original.ledger.open_generation + 1);
      const peerId = owner.work_id + '-peer';
      admitLocalSessionWork(preparePeerAdmission(peerId));
      const peerIdentity = { ...owner, work_id: peerId };
      const peer = readPresentSnapshot(host, peerIdentity);
      const peerTicketId = requiredLease(peer.work).ticket_id;
      const ready = next(peer);
      ready.nextWork.lease = null;
      requiredValue(
        ready.nextLedger.tickets.find((ticket) => ticket.ticket_id === peerTicketId),
        'peer ticket',
      ).status = 'ready_for_handoff';
      const saved = commitHostStateOn(host, ready);
      const freeze = next(saved);

      const contour = {
        schema: 'ReleaseContour/v1',
        contour_id: peerId,
        generation: saved.ledger.open_generation,
        work_ids: [peerId],
        ticket_ids: [peerTicketId],
        frozen: true,
        created_at: new Date().toISOString(),
      };

      freeze.nextLedger.contours.push({ ...contour, contour_digest: canonicalJsonDigest(contour) });
      freeze.nextLedger.open_generation += 1;
      commitHostStateOn(host, freeze);
      const before = readPresentSnapshot(host, owner);
      const peerBefore = host.readHostStateSnapshot(peerIdentity);
      const journalBefore = requiredValue(host.readWorkSessionJournal(owner), 'stale-root current Journal');
      expect(before.work).toEqual(original.work);
      expect(before.workVersion).toEqual(original.workVersion);
      expect(before.ledger.open_generation).toBe(originalLease.generation);
      expect(requiredLease(before.work)).toEqual(originalLease);

      const currentTicket = requiredValue(
        before.ledger.tickets.find((ticket) => ticket.ticket_id === originalLease.ticket_id),
        'stale-root active ticket',
      );

      expect(currentTicket).toEqual(
        requiredValue(
          original.ledger.tickets.find((ticket) => ticket.ticket_id === originalLease.ticket_id),
          'original retry ticket',
        ),
      );
      expect(currentTicket.status).toBe('active');
      expect(currentTicket.generation).toBe(before.ledger.open_generation);
      expect(Date.parse(requiredValue(currentTicket.expires_at, 'stale-root live ticket expiry'))).toBeGreaterThan(
        Date.now(),
      );
      expect(
        before.work.execution.assignment_attempts.some((attempt) => ['started', 'uncertain'].includes(attempt.status)),
      ).toBe(false);
      expect(journalBefore.version).toEqual(journal.version);
      expect(() => ledger.report(owner.work_id, 1, journal.version, observation, source)).toThrow(
        'completed writer lease is stale or an effect remains uncertain',
      );
      expect(host.readHostStateSnapshot(owner)).toEqual(before);
      expect(host.readHostStateSnapshot(peerIdentity)).toEqual(peerBefore);
      expect(host.readWorkSessionJournal(owner)).toEqual(journalBefore);
    },
  });
};

const corruptHistory = async (
  corruption: 'jump' | 'ambiguous-parent' | 'duplicate-parent',
  proofField: 'work_binding_digest' | 'request_digest' | 'attempt_id',
) => {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  await createFailedFinalCorrectionFixture('failed', {
    noEffectRetry: corruption === 'jump' ? 'next-writer' : 'two-slots',
    noEffectRetries: corruption === 'jump' ? 2 : 1,
    verifyNoEffectReport({ database, store: host, ledger, identity: owner, journal, observation, source }) {
      const original = readPresentSnapshot(host, owner);

      const noEffects = original.work.execution.assignment_attempts.filter((attempt) => attempt.status === 'no_effect');

      expect(noEffects).toHaveLength(2);
      const first = requiredValue(noEffects[0], 'first retained no-effect attempt');
      const second = requiredValue(noEffects[1], 'second retained no-effect attempt');
      const retryLease = requiredValue(second.reconciliation?.retry_lease, 'second exact retry lease');
      expect(second.previous_attempt_id).toBe(corruption === 'jump' ? first.attempt_id : null);
      expect(second.lease).toEqual(requiredValue(first.reconciliation?.retry_lease, 'first exact retry lease'));
      expect(retryLease.generation).toBe(first.lease.generation + 2);
      expect(requiredLease(original.work)).toEqual(retryLease);

      const invalid = clone(original.work);

      const retained = requiredValue(
        invalid.execution.assignment_attempts.find((attempt) => attempt.attempt_id === second.attempt_id),
        'retained second attempt',
      );

      const proof = requiredValue(retained.reconciliation, 'retained second proof');
      proof[proofField] = canonicalJsonDigest({ proofField });
      withCorruptedFixtureWorkRow(database, host, owner, original.work, invalid, () => {
        expect(() => host.readHostStateSnapshot(owner)).toThrow('reconciliation authority binding invalid');
      });

      const writer = requiredValue(
        original.work.execution.assignment_attempts.find(
          (attempt) => attempt.attempt_id === observation.host_attempt_id,
        ),
        'completed next-slot writer',
      );

      expect(writer.status).toBe('completed');
      expect(writer.previous_attempt_id).toBeNull();
      expect(writer.stage_id).not.toBe(first.stage_id);
      const corrupted = clone(original.work);

      if (corruption === 'jump')
        corrupted.execution.assignment_attempts = corrupted.execution.assignment_attempts.filter(
          (attempt) => attempt.attempt_id !== second.attempt_id,
        );

      const corruptedFirst = requiredValue(
        corrupted.execution.assignment_attempts.find((attempt) => attempt.attempt_id === first.attempt_id),
        'corrupted first no-effect attempt',
      );

      requiredValue(corruptedFirst.reconciliation, 'corrupted retry proof').retry_lease = clone(retryLease);

      if (corruption === 'duplicate-parent') {
        corruptedFirst.lease = clone(second.lease);
        corruptedFirst.attempt_id = canonicalJsonDigest({
          assignment_id: corruptedFirst.assignment_id,
          request_digest: corruptedFirst.request_digest,
          lease: corruptedFirst.lease,
          previous_attempt_id: corruptedFirst.previous_attempt_id,
        });
        requiredValue(corruptedFirst.reconciliation, 'corrupted duplicate-parent proof').attempt_id =
          corruptedFirst.attempt_id;
      }

      withCorruptedFixtureWorkRow(database, host, owner, original.work, corrupted, () => {
        expect(host.readHostStateSnapshot(owner).work).toEqual(corrupted);
        expect(() => ledger.report(owner.work_id, 1, journal.version, observation, source)).toThrow(
          'completed writer lease is stale or an effect remains uncertain',
        );
        expect(database.inTransaction).toBe(false);
      });
      expect(host.readHostStateSnapshot(owner)).toEqual(original);
      const accepted = ledger.report(owner.work_id, 1, journal.version, observation, source);

      const acceptedItem = requiredValue(
        accepted.state.items.find((item) => item.request.action_id === observation.action_id),
        'restored report observation',
      );

      expect(acceptedItem.observation).toEqual(observation);
      const after = readPresentSnapshot(host, owner);
      expect(requiredLease(after.work).ticket_id).not.toBe(retryLease.ticket_id);
      expect(requiredLease(after.work).generation).toBe(after.ledger.open_generation);
      expect(after.work.execution.assignment_attempts).toEqual(original.work.execution.assignment_attempts);

      if (performance.now() >= deadline)
        throw new Error('No-effect corrupted-history proof exceeded its case deadline.');
    },
  });
};

const reportRetry = async () => {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  const cleanupCompleted = mock(() => performance.now() < deadline);
  await createFailedFinalCorrectionFixture('failed', {
    noEffectRetry: 'same-slot',
    noEffectRetries: 2,
    verifyNoEffectReport({ store: host, ledger, identity: owner, journal: pendingJournal, observation, source }) {
      if (performance.now() >= deadline)
        throw new Error('Repeated no-effect Source fixture exceeded its case deadline.');
      ledger.report(owner.work_id, pendingJournal.state.attempt, pendingJournal.version, observation, source);
      const beforeReplay = host.readHostStateSnapshot(owner);
      const journal = host.readWorkSessionJournal(owner);

      if (!beforeReplay.work?.lease || !beforeReplay.ledger || !journal)
        throw new Error('Repeated no-effect Source fixture lost its persisted Host or Journal state.');
      const attempts = beforeReplay.work.execution.assignment_attempts;
      const noEffectAttempts = attempts.filter((attempt) => attempt.status === 'no_effect');
      expect(noEffectAttempts).toHaveLength(2);
      const firstNoEffect = requiredValue(noEffectAttempts[0], 'first no-effect retry');
      const secondNoEffect = requiredValue(noEffectAttempts[1], 'second no-effect retry');
      const proofPaths = noEffectAttempts.map((attempt) => attempt.reconciliation?.provider_evidence?.path);
      expect(proofPaths.every((proofPath) => isStringValue(proofPath))).toBe(true);
      expect(new Set(proofPaths).size).toBe(2);
      expect(firstNoEffect.lease.generation).toBe(beforeReplay.ledger.open_generation);
      expect(secondNoEffect.previous_attempt_id).toBe(firstNoEffect.attempt_id);
      expect(secondNoEffect.lease.generation).toBe(firstNoEffect.lease.generation + 1);

      const terminalAttempt = requiredValue(
        attempts.find(
          (attempt) => attempt.status === 'completed' && attempt.previous_attempt_id === secondNoEffect.attempt_id,
        ),
        'completed repeated retry',
      );

      expect(terminalAttempt.lease.generation).toBe(secondNoEffect.lease.generation + 1);
      const noEffectTicketId = firstNoEffect.lease.ticket_id;
      expect(terminalAttempt.lease.ticket_id).toBe(noEffectTicketId);
      expect(noEffectAttempts.every((attempt) => attempt.lease.ticket_id === noEffectTicketId)).toBe(true);
      const releasedFileTicket = beforeReplay.ledger.tickets.find((ticket) => ticket.ticket_id === noEffectTicketId);
      expect(releasedFileTicket?.status).toBe('released');

      const currentTicket = requiredValue(
        beforeReplay.ledger.tickets.find((ticket) => ticket.ticket_id === beforeReplay.work!.lease!.ticket_id),
        'current repeated retry execution ticket',
      );

      const currentClaim = beforeReplay.ledger.claims.find(
        (claim) => claim.ticket_id === beforeReplay.work!.lease!.ticket_id && claim.status === 'active',
      );

      expect(beforeReplay.work.lease.generation).toBe(beforeReplay.ledger.open_generation);
      expect(currentTicket).toMatchObject({ generation: beforeReplay.ledger.open_generation, status: 'active' });
      expect(currentClaim).toMatchObject({ generation: beforeReplay.ledger.open_generation, status: 'active' });
      expect(currentTicket.exclusive_resources).toEqual(['execution:' + owner.work_id]);

      const terminalItem = [...journal.state.items, ...journal.state.completed.flatMap((wave) => wave.items)].find(
        (item) => item.host_reservation?.receipt.attempt.attempt_id === terminalAttempt.attempt_id,
      );

      if (!terminalItem?.observation)
        throw new Error('Repeated no-effect report has no retained terminal observation.');
      const ledgerBeforeReplay = requiredValue(ledger.resume(owner.work_id, journal.attempt), 'retry Journal');
      expect(ledgerBeforeReplay.version).toEqual(journal.version);
      expect(ledgerBeforeReplay.state).toEqual(journal.state);
      expect(ledger.report(owner.work_id, journal.attempt, journal.version, terminalItem.observation)).toEqual(
        ledgerBeforeReplay,
      );
      expect(host.readHostStateSnapshot(owner)).toEqual(beforeReplay);
      expect(host.readWorkSessionJournal(owner)).toEqual(journal);

      if (performance.now() >= deadline)
        throw new Error('Repeated no-effect Source fixture exceeded its case deadline.');

      return cleanupCompleted;
    },
  });
  expect(cleanupCompleted).toHaveBeenCalledTimes(1);
};

// Real admission, writer completion and focused verdicts prepare the authorization boundary.
function withHostProbeCleanup(check: () => void, ...restore: (() => undefined)[]) {
  let primary: { error: unknown } | undefined;

  try {
    check();
  } catch (error) {
    primary = { error };
    throw error;
  } finally {
    completeOwnedCleanup(restore, primary);
  }
}

function staleHostVersion<T extends { revision: number }>(version: T) {
  return { ...version, revision: version.revision + 1 };
}

type HostPayload = { payload: string; digest: string };

function workRowWriter(db: Database, workspaceId: string, row: ReturnType<typeof readFixtureHostRows>['host'][number]) {
  const rewriteWork = db.query<never, SQLQueryBindings[]>(
    "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=?",
  );

  return (next: HostPayload, expectedDigest: string) => {
    expect(rewriteWork.run(next.payload, next.digest, workspaceId, row.id, row.revision, expectedDigest).changes).toBe(
      1,
    );
  };
}

// Reuse the admitted writer and focused reports; reviewer observations remain synthetic unit inputs.

export {
  staleReport,
  corruptHistory,
  reportRetry,
  staleHostVersion,
  withHostProbeCleanup,
  type HostPayload,
  workRowWriter,
};
