import { expect, setSystemTime, test } from 'bun:test';
import {
  currentJournal as initialSourceJournal,
  expiredOwnerTime as initialSourceExpiredOwnerTime,
  continuationState as initialSourceState,
} from '../helpers/initial-source-work-fixture.ts';
import { type HostStateStore } from '../../src/host-state.ts';
import {
  nativeHostWorkflowCaseTimeoutMs,
  presentSnapshot,
  readFixtureHostRows,
  requiredLease,
  requiredValue,
} from '../helpers/host-state-test-shared.ts';

import { withCompletedWriter, retryCompletedWriter, type CompletedWriter } from '../helpers/completed-writer-host.ts';

async function verifyNextWave(
  { f, host, db, sourceAfter, observation }: CompletedWriter,
  { retried, restored, recoveryReceiptRows, recoveryReceiptBefore }: Awaited<ReturnType<typeof retryCompletedWriter>>,
) {
  await requiredValue(f.bridge, 'Retained writer engine').resume(
    requiredValue(restored.journal.step_id, 'Accepted writer step'),
    [observation],
    sourceAfter,
  );
  const advanced = initialSourceState(f);
  const advancedJournal = { state: advanced.journal, version: advanced.journalVersion };
  expect(advancedJournal.state.completed.flatMap((wave) => wave.items)).toContainEqual(
    requiredValue(restored.journal.items[0], 'Accepted writer item'),
  );
  expect(advancedJournal.state.items.length).toBeGreaterThan(0);
  expect(
    advancedJournal.state.items.every(
      (item) => item.issue_id === null && item.observation === null && item.host_reservation === undefined,
    ),
  ).toBe(true);
  const lease = requiredLease(advanced.work);
  expect(advanced.ledger.tickets.find((ticket) => ticket.ticket_id === lease.ticket_id)).toMatchObject({
    status: 'active',
    exclusive_resources: ['execution:' + f.identity.work_id],
    active_resources: ['execution:' + f.identity.work_id],
  });

  const priorClaim = requiredValue(
    advanced.ledger.claims.find((claim) => claim.ticket_id === lease.ticket_id && claim.status === 'active'),
    'Next-wave expired claim',
  );

  expect(priorClaim).toMatchObject({
    resources: ['execution:' + f.identity.work_id],
    thread_id: lease.thread_id,
    generation: lease.generation,
  });
  expect(
    advanced.ledger.claims.some(
      (claim) =>
        claim.work_id === f.identity.work_id &&
        claim.status === 'active' &&
        claim.resources.some((resource) => resource.startsWith('file:')),
    ),
  ).toBe(false);
  setSystemTime(new Date(initialSourceExpiredOwnerTime(f, advanced)));

  const expiryRequest = {
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: lease.thread_id,
    generation: lease.generation,
    expectedWork: advanced.workVersion,
    expectedLedger: advanced.ledgerVersion,
    expectedJournal: advancedJournal.version,
    expectedMaintenanceGeneration: advanced.maintenanceGeneration,
    verifyCurrent: (work, journal, sourceRoot) => {
      expect(work).toEqual(advanced.work);
      expect(journal).toEqual(advancedJournal.state);
      expect(sourceRoot).toBe(f.root);

      return {
        runtimeCodeDigest: work.binding.runtime_code_digest,
        authorityPointer: 'fixture:post-report-wave-expiry',
      };
    },
  } satisfies Parameters<HostStateStore['recoverExpiredLocalLease']>[0];

  const rowsBeforeRecovery = readFixtureHostRows(db);
  expect(() =>
    host.recoverExpiredLocalLease({
      ...expiryRequest,
      expectedJournal: { ...advancedJournal.version, revision: advancedJournal.version.revision + 1 },
      verifyCurrent: () => {
        throw new Error('Journal CAS refusal must precede verification');
      },
    }),
  ).toThrow('expired lease recovery journal CAS changed');
  expect(readFixtureHostRows(db)).toEqual(rowsBeforeRecovery);
  expect(recoveryReceiptRows.all(host.workspaceId, f.identity.work_id)).toEqual(recoveryReceiptBefore);
  expect(db.inTransaction).toBe(false);
  const recovered = presentSnapshot(host.recoverExpiredLocalLease(expiryRequest));
  const renewedLease = requiredLease(recovered.work);
  expect(renewedLease.ticket_id).not.toBe(lease.ticket_id);
  expect(renewedLease.thread_id).toBe(lease.thread_id);
  expect(renewedLease.generation).toBe(advanced.ledger.open_generation);
  expect(recovered.work.execution).toEqual(advanced.work.execution);
  expect(recovered.work.artifacts).toEqual(advanced.work.artifacts);
  expect(recovered.work.binding).toEqual(advanced.work.binding);
  expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === lease.ticket_id)).toMatchObject({
    status: 'read_only',
    active_resources: [],
  });
  expect(recovered.ledger.claims.find((claim) => claim.claim_id === priorClaim.claim_id)).toEqual({
    ...priorClaim,
    status: 'recovered',
  });

  const replacementClaims = recovered.ledger.claims.filter((claim) => claim.ticket_id === renewedLease.ticket_id);

  expect(replacementClaims).toHaveLength(1);
  expect(replacementClaims[0]).toMatchObject({
    status: 'active',
    resources: priorClaim.resources,
    thread_id: renewedLease.thread_id,
    generation: renewedLease.generation,
  });
  expect(recovered.ledger.tickets.find((ticket) => ticket.ticket_id === renewedLease.ticket_id)).toMatchObject({
    status: 'active',
    exclusive_resources: priorClaim.resources,
    active_resources: priorClaim.resources,
    claim_ids: [requiredValue(replacementClaims[0], 'Next-wave replacement claim').claim_id],
  });
  expect(initialSourceJournal(f)).toMatchObject({
    state: advancedJournal.state,
    version: { revision: advancedJournal.version.revision + 1, digest: advancedJournal.version.digest },
  });
  expect(host.readCompletedSourceReportRecoveryReceipt(f.identity, 1)).toEqual(retried);
  const recoveredRows = readFixtureHostRows(db);
  expect(() =>
    host.recoverExpiredLocalLease({
      ...expiryRequest,
      verifyCurrent: () => {
        throw new Error('stale recovery must not call its verifier');
      },
    }),
  ).toThrow('state compare-and-swap conflict');
  expect(readFixtureHostRows(db)).toEqual(recoveredRows);
}

test.each(['next-wave', 'queued-ticket', 'frontier-history'] as const)(
  'completed Source report Host recovery %s preserves genuine writer lineage',
  async (mode) =>
    withCompletedWriter(mode, async (writer) => {
      const result = await retryCompletedWriter(writer, mode);

      if (mode === 'next-wave') await verifyNextWave(writer, result);
    }),
  nativeHostWorkflowCaseTimeoutMs,
);
