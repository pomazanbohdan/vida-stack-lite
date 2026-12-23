import { expect, mock } from 'bun:test';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  clone,
  commitHostState,
  identity,
  presentSnapshot,
  readFixtureHostRows,
  requiredLease,
  requiredValue,
  root,
  workspace,
  writerFixture,
} from './host-state-test-shared.ts';
import { persistJournalFixture, quiescentJournal, type OwnerRecoveryContext } from './owner-recovery-fixture.ts';
import { qualifiedRuntimeCodeEndpointFixture } from './qualified-runtime-code-fixture.ts';
import { hasUnresolvedFixtureOperations } from './unresolved-governance-fixture.ts';

export async function prepareCodeOnlyContinuation(ctx: OwnerRecoveryContext) {
  const ownerRecoveryContext = ctx;
  const database = ctx.database;
  const { seed, source } = await writerFixture();
  seed.nextWork.binding.runtime_source_revision = seed.nextWork.binding.runtime_code_digest;
  const initial = commitHostState(seed);
  const journal = quiescentJournal(ownerRecoveryContext);
  journal.state.source_scope = clone(source);
  persistJournalFixture(ownerRecoveryContext, journal);
  const guarded = new HostStateStore(database, workspace, undefined, undefined, undefined, undefined, root);

  const rows = readFixtureHostRows(database);
  const before = guarded.readHostStateSnapshot(identity);
  const planPath = path.join(root, '.agent/work/fixture-code/prepared-plan.json');
  mkdirSync(path.dirname(planPath), { recursive: true });
  writeFileSync(planPath, 'original prepared plan\n');

  const restorePlan = mock(() => {
    writeFileSync(planPath, 'original prepared plan\n');
  });

  const proofState = { calls: 0 };

  const verify: Parameters<HostStateStore['commitQualifiedRuntimeCodeContinuation']>[1] = (candidate) => {
    proofState.calls++;

    return qualifiedRuntimeCodeEndpointFixture(candidate);
  };

  return { before, ctx, database, guarded, initial, journal, planPath, proofState, restorePlan, rows, source, verify };
}

export function codeOnlyRequest(stage: Awaited<ReturnType<typeof prepareCodeOnlyContinuation>>) {
  const { initial, journal, source } = stage;

  const request: Parameters<HostStateStore['commitQualifiedRuntimeCodeContinuation']>[0] = {
    schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
    identity: { ...identity, project_ids: [...identity.project_ids] },
    attempt: 1,
    nativeSessionHandle: requiredLease(initial.work).thread_id,
    leaseGeneration: requiredLease(initial.work).generation,
    expectedWork: initial.workVersion,
    expectedLedger: initial.ledgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: initial.maintenanceGeneration,
    originalSourceScopeDigest: source.digest,
    journalSourceScopeDigest: source.digest,
    oldRuntimeCodeDigest: initial.work.binding.runtime_code_digest,
    currentRuntimeCodeDigest: canonicalJsonDigest('fixture-next-code'),
    oldRuntimeCodePaths: ['packages/agent/src/runtime-kernel.ts'],
    currentRuntimeCodePaths: ['packages/agent/src/runtime-kernel.ts'],
    oldManifestRef: '.agent/work/fixture-code/old-manifest.json',
    oldManifestDigest: canonicalJsonDigest('fixture-old-manifest'),
    oldInstallRef: '.agent/work/fixture-code/old-install.json',
    currentManifestRef: '.agent/work/fixture-code/new-manifest.json',
    currentManifestDigest: canonicalJsonDigest('fixture-new-manifest'),
    currentInstallRef: '.agent/work/fixture-code/new-install.json',
    systemUpdateRef: '.agent/work/fixture-code/new-install.json',
    systemUpdateOperationId: 'fixture-code-update',
    nativeSelfAttestationDigest: canonicalJsonDigest('fixture-self-attestation'),
  };

  return request;
}

export async function runCodeOnlyPlanRefresh(
  stage: Awaited<ReturnType<typeof prepareCodeOnlyContinuation>>,
  request: ReturnType<typeof codeOnlyRequest>,
) {
  const { database, guarded, planPath, restorePlan, rows } = stage;

  const refreshValue = await guarded.withQualifiedRuntimeCodePlanRefresh(
    request,
    () => {
      expect(database.inTransaction).toBe(true);
      writeFileSync(planPath, 'refreshed prepared plan\n');

      return 'owned plan refreshed';
    },
    restorePlan,
  );

  expect(refreshValue).toBe('owned plan refreshed');
  expect(readFileSync(planPath, 'utf8')).toBe('refreshed prepared plan\n');
  expect(restorePlan).not.toHaveBeenCalled();
  expect(readFixtureHostRows(database)).toEqual(rows);
  const refreshFailure = new Error('controlled qualified plan refresh failure');
  await Promise.resolve(
    expect(
      guarded.withQualifiedRuntimeCodePlanRefresh(
        request,
        () => {
          writeFileSync(planPath, 'uncommitted prepared plan\n');
          throw refreshFailure;
        },
        () => {
          writeFileSync(planPath, 'refreshed prepared plan\n');
        },
      ),
    ).rejects.toBe(refreshFailure),
  );
  expect(readFileSync(planPath, 'utf8')).toBe('refreshed prepared plan\n');
  expect(readFixtureHostRows(database)).toEqual(rows);
  expect(database.inTransaction).toBe(false);
}

export function runCodeOnlyAdoptionDenials(
  stage: Awaited<ReturnType<typeof prepareCodeOnlyContinuation>>,
  request: ReturnType<typeof codeOnlyRequest>,
) {
  const { ctx, database, guarded, rows, proofState, verify } = stage;
  const store = ctx.store;

  const unchanged = <T>(action: () => T, message: string) => {
    expect(action).toThrow(message);
    expect(readFixtureHostRows(database)).toEqual(rows);
    expect(guarded.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([]);
  };

  proofState.calls = 0;

  for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal'] as const)
    unchanged(
      () =>
        guarded.commitQualifiedRuntimeCodeContinuation(
          { ...request, [key]: { ...request[key], revision: request[key].revision + 1 } },
          verify,
        ),
      'current CAS or maintenance differs',
    );
  unchanged(
    () =>
      guarded.commitQualifiedRuntimeCodeContinuation(
        { ...request, expectedMaintenanceGeneration: request.expectedMaintenanceGeneration + 1 },
        verify,
      ),
    'current CAS or maintenance differs',
  );
  unchanged(
    () => guarded.commitQualifiedRuntimeCodeContinuation({ ...request, nativeSessionHandle: 'foreign' }, verify),
    'owner, Source, run or quiescence differs',
  );
  unchanged(
    () => store.commitQualifiedRuntimeCodeContinuation(request, verify),
    'qualified code adoption root unavailable',
  );
  unchanged(
    () => database.transaction(() => guarded.commitQualifiedRuntimeCodeContinuation(request, verify)).deferred(),
    'qualified code adoption verifier invalid',
  );
  expect(proofState.calls).toBe(0);
  const failure = new Error('controlled code endpoint observation failed');
  let observed: unknown;

  try {
    guarded.commitQualifiedRuntimeCodeContinuation(request, () => {
      throw failure;
    });
  } catch (error) {
    observed = error;
  }

  expect(observed).toBe(failure);
  expect(readFixtureHostRows(database)).toEqual(rows);
  unchanged(
    () =>
      guarded.commitQualifiedRuntimeCodeContinuation(request, (candidate) => ({
        ...qualifiedRuntimeCodeEndpointFixture(candidate),
        nativeSelfAttestationDigest: 'f'.repeat(64),
      })),
    'native endpoint proof differs',
  );
}

export function runCodeOnlySourceAndWriteFailures(
  stage: Awaited<ReturnType<typeof prepareCodeOnlyContinuation>>,
  request: ReturnType<typeof codeOnlyRequest>,
) {
  const { database, guarded, rows, before, verify } = stage;

  const unchanged = <T>(action: () => T, message: string) => {
    expect(action).toThrow(message);
    expect(readFixtureHostRows(database)).toEqual(rows);
    expect(guarded.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([]);
  };

  const sourcePath = path.join(root, 'src/task.ts');
  const originalBytes = readFileSync(sourcePath);
  let primaryFailure: { error: unknown } | undefined;
  let freshnessCalls = 0;

  try {
    unchanged(
      () =>
        guarded.commitQualifiedRuntimeCodeContinuation(request, (candidate) => {
          freshnessCalls++;
          writeFileSync(sourcePath, 'changed between endpoint proof and final CAS\n');

          return qualifiedRuntimeCodeEndpointFixture(candidate);
        }),
      'qualified code adoption cannot absorb Source changes',
    );
    expect(freshnessCalls).toBe(1);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          writeFileSync(sourcePath, originalBytes);
        },
      ],
      primaryFailure,
    );
  }

  database.exec(
    "CREATE TRIGGER reject_code_adoption BEFORE UPDATE ON agent_host_state BEGIN SELECT RAISE(ABORT,'controlled code adoption write failure'); END",
  );
  primaryFailure = undefined;

  try {
    unchanged(
      () => guarded.commitQualifiedRuntimeCodeContinuation(request, verify),
      'controlled code adoption write failure',
    );
    expect(
      database
        .query("SELECT name FROM sqlite_master WHERE name='agent_host_qualified_runtime_code_continuation'")
        .get(),
    ).toBeNull();
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          database.exec('DROP TRIGGER reject_code_adoption');
        },
      ],
      primaryFailure,
    );
  }

  expect(guarded.readHostStateSnapshot(identity)).toEqual(before);
}

export async function runCodeOnlyAdoptionRetry(
  stage: Awaited<ReturnType<typeof prepareCodeOnlyContinuation>>,
  request: ReturnType<typeof codeOnlyRequest>,
) {
  const { database, guarded, initial, rows, proofState, verify } = stage;

  proofState.calls = 0;

  const receipt = guarded.commitQualifiedRuntimeCodeContinuation(request, verify);
  const after = guarded.readHostStateSnapshot(identity);
  expect(proofState.calls).toBe(2);
  expect(receipt).toMatchObject({
    status: 'adopted',
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  });
  expect(Object.isFrozen(receipt)).toBe(true);
  expect(Object.hasOwn(receipt, 'prior_work')).toBe(false);
  expect(after.work).toEqual({
    ...initial.work,
    revision: initial.work.revision + 1,
    binding: {
      ...initial.work.binding,
      runtime_code_digest: request.currentRuntimeCodeDigest,
      runtime_source_revision: request.currentRuntimeCodeDigest,
    },
    lifecycle: {
      ...initial.work.lifecycle,
      revision: initial.work.lifecycle.revision + 1,
      config_binding: {
        ...initial.work.lifecycle.config_binding,
        runtime_code_digest: request.currentRuntimeCodeDigest,
      },
    },
  });
  expect(after.workVersion).toEqual(receipt.work_version);
  expect(after.ledger).toEqual(initial.ledger);
  expect(after.ledgerVersion).toEqual(initial.ledgerVersion);
  expect(readFixtureHostRows(database).journal).toEqual(rows.journal);
  expect(guarded.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([receipt]);
  expect(
    guarded.commitQualifiedRuntimeCodeContinuation(request, () => {
      throw new Error('exact committed retry must not reobserve endpoints');
    }),
  ).toEqual(receipt);
  expect(guarded.readHostStateSnapshot(identity)).toEqual(after);
  expect(proofState.calls).toBe(2);
  expect(() =>
    guarded.commitQualifiedRuntimeCodeContinuation(
      { ...request, currentRuntimeCodeDigest: canonicalJsonDigest('foreign-retry-code') },
      verify,
    ),
  ).toThrow('current CAS or maintenance differs');
  expect(guarded.readHostStateSnapshot(identity)).toEqual(after);
  expect(hasUnresolvedFixtureOperations(database)).toBe(false);
  const afterRows = readFixtureHostRows(database);
  const deniedAction = mock(() => 'unreachable stale refresh');
  const deniedRollback = mock(() => {});
  await Promise.resolve(
    expect(guarded.withQualifiedRuntimeCodePlanRefresh(request, deniedAction, deniedRollback)).rejects.toThrow(
      'state compare-and-swap conflict',
    ),
  );
  expect(deniedAction).not.toHaveBeenCalled();
  expect(deniedRollback).not.toHaveBeenCalled();
  expect(readFixtureHostRows(database)).toEqual(afterRows);

  return { after, afterRows, deniedRollback, receipt };
}

export async function runCodeOnlySuccessorPlan(
  stage: Awaited<ReturnType<typeof prepareCodeOnlyContinuation>>,
  request: ReturnType<typeof codeOnlyRequest>,
  adoption: Awaited<ReturnType<typeof runCodeOnlyAdoptionRetry>>,
) {
  const { database, guarded, initial, planPath, proofState, rows, verify } = stage;
  const { after, afterRows, deniedRollback, receipt } = adoption;

  const nextPlanRequest = {
    ...request,
    expectedWork: requiredValue(after.workVersion, 'adopted Work version'),
    oldRuntimeCodeDigest: request.currentRuntimeCodeDigest,
    currentRuntimeCodeDigest: canonicalJsonDigest('fixture-third-code'),
    oldManifestRef: request.currentManifestRef,
    oldManifestDigest: request.currentManifestDigest,
    oldInstallRef: request.currentInstallRef,
  };

  expect(
    await guarded.withQualifiedRuntimeCodePlanRefresh(
      nextPlanRequest,
      () => {
        writeFileSync(planPath, 'successor prepared plan\n');

        return 'successor plan refreshed';
      },
      deniedRollback,
    ),
  ).toBe('successor plan refreshed');
  expect(deniedRollback).not.toHaveBeenCalled();
  expect(readFileSync(planPath, 'utf8')).toBe('successor prepared plan\n');
  expect(readFixtureHostRows(database)).toEqual(afterRows);
  expect(guarded.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([receipt]);
  const nextReceipt = guarded.commitQualifiedRuntimeCodeContinuation(nextPlanRequest, verify);
  const next = presentSnapshot(guarded.readHostStateSnapshot(identity));
  expect(proofState.calls).toBe(4);
  expect(nextReceipt).toMatchObject({
    status: 'adopted',
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  });
  expect(next.work.binding.runtime_code_digest).toBe(nextPlanRequest.currentRuntimeCodeDigest);
  expect(next.workVersion).toEqual(nextReceipt.work_version);
  expect(next.workVersion.revision).toBe(receipt.work_version.revision + 1);
  expect(next.ledger).toEqual(initial.ledger);
  expect(next.ledgerVersion).toEqual(initial.ledgerVersion);
  expect(readFixtureHostRows(database).journal).toEqual(rows.journal);
  expect(guarded.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([receipt, nextReceipt]);
  const nextRows = readFixtureHostRows(database);

  for (const [retry, expected] of [
    [request, receipt],
    [nextPlanRequest, nextReceipt],
  ] as const) {
    expect(
      guarded.commitQualifiedRuntimeCodeContinuation(retry, () => {
        throw new Error('committed history retry must not reobserve endpoints');
      }),
    ).toEqual(expected);
    expect(readFixtureHostRows(database)).toEqual(nextRows);
  }

  expect(proofState.calls).toBe(4);
  expect(guarded.readQualifiedRuntimeCodeContinuations(identity, 1)).toEqual([receipt, nextReceipt]);
}
