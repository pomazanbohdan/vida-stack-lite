import assert from 'node:assert/strict';
import { validateQualifiedRuntimeCodeContinuationState } from '../../src/orchestration/qualified-runtime-code-continuation.ts';
import { expect, spyOn } from 'bun:test';
import type { FailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import type {
  QualifiedRuntimeCodeContinuationRequest,
  QualifiedRuntimeCodeEndpoints,
} from '../../src/orchestration/qualified-runtime-code-continuation.ts';

/** Trusted unit endpoint seam; this does not attest installation, native dispatch or Runtime acceptance. */
export function qualifiedRuntimeCodeEndpointFixture(
  candidate: QualifiedRuntimeCodeContinuationRequest,
): QualifiedRuntimeCodeEndpoints {
  return {
    oldRuntime: {
      codeDigest: candidate.oldRuntimeCodeDigest,
      codePaths: candidate.oldRuntimeCodePaths,
      manifestRef: candidate.oldManifestRef,
      manifestDigest: candidate.oldManifestDigest,
      installRef: candidate.oldInstallRef,
    },
    currentRuntime: {
      codeDigest: candidate.currentRuntimeCodeDigest,
      codePaths: candidate.currentRuntimeCodePaths,
      manifestRef: candidate.currentManifestRef,
      manifestDigest: candidate.currentManifestDigest,
      installRef: candidate.currentInstallRef,
    },
    systemUpdate: { ref: candidate.systemUpdateRef, operationId: candidate.systemUpdateOperationId },
    nativeSelfAttestationDigest: candidate.nativeSelfAttestationDigest,
  };
}

type Snapshot = ReturnType<FailedFinalCorrectionFixture['store']['readWorkSessionSnapshot']>;

function checkAdoptionOwner(plan: QualifiedRuntimeCodeContinuationRequest, { host, journal }: Snapshot) {
  const ledger = host.ledger;
  assert.ok(ledger && journal && host.work?.lease);
  const ticketId = host.work.lease.ticket_id;

  const validate = (candidate: typeof ledger) =>
    validateQualifiedRuntimeCodeContinuationState(plan, { ...host, ledger: candidate }, journal);

  expect(validate(ledger)).toBe(host.work);

  for (const change of [
    { repository_id: 'other' },
    { project_ids: ['other'] },
    { integrations_digest: 'f'.repeat(64) },
  ]) {
    const tickets = ledger.tickets.map((ticket) => (ticket.ticket_id === ticketId ? { ...ticket, ...change } : ticket));
    expect(() => validate({ ...ledger, tickets })).toThrow('sole execution-only ownership differs');
  }

  const claims = ledger.claims.map((claim) => (claim.ticket_id === ticketId ? { ...claim, work_id: 'other' } : claim));
  expect(() => validate({ ...ledger, claims })).toThrow('sole execution-only ownership differs');
}

export function checkAdoptionReads<T>(
  {
    f,
    plan,
    readRows,
    rows,
  }: {
    f: Pick<FailedFinalCorrectionFixture, 'database' | 'store'>;
    plan: QualifiedRuntimeCodeContinuationRequest;
    readRows: () => T;
    rows: T;
  },
  before: Snapshot,
) {
  checkAdoptionOwner(plan, before);
  const query = spyOn(f.database, 'query');
  const stop = new Error('stop before adoption write');
  const reads: number[] = [];

  try {
    assert.throws(
      () =>
        f.store.commitQualifiedRuntimeCodeContinuation(plan, (request) => {
          reads.push(query.mock.calls.filter(([sql]) => /FROM agent_host_state\b/.test(String(sql))).length);
          query.mockClear();

          if (f.database.inTransaction) throw stop;

          return qualifiedRuntimeCodeEndpointFixture(request);
        }),
      stop,
    );
  } finally {
    query.mockRestore();
  }

  // Preflight rereads Work and Ledger under a new lock. CAS already owns both rows.
  expect(reads).toEqual([8, 6]);
  expect(readRows()).toEqual(rows);
}
