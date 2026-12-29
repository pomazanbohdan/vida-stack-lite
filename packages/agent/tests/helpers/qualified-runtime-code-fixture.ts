import assert from 'node:assert/strict';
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

export function checkAdoptionReads<T>({
  f,
  plan,
  readRows,
  rows,
}: {
  f: Pick<FailedFinalCorrectionFixture, 'database' | 'store'>;
  plan: QualifiedRuntimeCodeContinuationRequest;
  readRows: () => T;
  rows: T;
}) {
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
