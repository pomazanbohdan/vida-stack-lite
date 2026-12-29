import { expect, mock, spyOn } from 'bun:test';
import { rejectionReason } from './expect-rejection.ts';
import { evidence, bindings, wrapped, repositoryRoot, sequence } from './governance-completeness-fixture.ts';
import {
  createTestGovernanceGuard,
  createTestOperationReservationStore,
  isGovernanceDenied,
  runGovernedWrite,
} from '../../src/governance/edictum-boundary.ts';

export async function afterCommit(failAbort: boolean) {
  const fixture = evidence();
  let commitMarked = false;

  const abort = mock(() => {
    throw new Error('reservation cleanup failed');
  });

  const write = mock(() => ({ applied: true }));

  const store = createTestOperationReservationStore(
    repositoryRoot,
    'quality-store-' + sequence,
    () => {
      commitMarked = true;
    },
    failAbort ? abort : undefined,
  );

  const guard = createTestGovernanceGuard(
    bindings(fixture, {
      reservationStore: store,
      assertRuntimeConfigCurrent: () => {
        if (commitMarked) throw new Error('runtime configuration changed after composition');
      },
      casWriter: write,
    }),
  );

  await Promise.resolve(
    expect(runGovernedWrite(guard, wrapped(fixture))).rejects.toThrow(
      'runtime configuration changed after composition',
    ),
  );
  expect(commitMarked).toBe(true);

  expect(abort).toHaveBeenCalledTimes(0);
  expect(write).toHaveBeenCalledTimes(0);
  expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'commit_unknown' });
}

export async function cleanupFailure(phase: 'config' | 'revision') {
  const fixture = evidence();

  const originalError = new Error(
    phase === 'config'
      ? 'runtime configuration changed after reservation'
      : 'runtime revision unavailable before commit',
  );

  const cleanupError = new Error('reservation abort cleanup failed');
  let calls = 0;

  const abort = mock(() => {
    throw cleanupError;
  });

  const write = mock(() => ({ applied: true }));

  const store = createTestOperationReservationStore(
    repositoryRoot,
    'quality-store-' + sequence,
    () => undefined,
    abort,
  );

  const failAt = phase === 'config' ? 6 : 2;

  const check = () => {
    if (++calls === failAt) throw originalError;
  };

  const control =
    phase === 'config'
      ? { assertRuntimeConfigCurrent: check }
      : {
          runtimeRevision: () => {
            check();

            return { sourceRevision: 'quality-source', currentRevision: 1 };
          },
        };

  const guard = createTestGovernanceGuard(bindings(fixture, { ...control, reservationStore: store, casWriter: write }));
  const error = await rejectionReason(runGovernedWrite(guard, wrapped(fixture)));
  expect(isGovernanceDenied(error)).toBe(true);

  if (!isGovernanceDenied(error)) throw new Error('preparation cleanup failure was not a governance denial');
  expect(error.reason).toBe('governed write reservation cleanup failed; retain the current operation');
  expect(error.decisionSource).toBe('preparation');
  expect(error.decisionName).toBe('cleanup');
  expect(error.cause).toBeInstanceOf(AggregateError);

  if (!(error.cause instanceof AggregateError)) throw new Error('preparation cleanup causes were not retained');
  expect(error.cause.errors).toEqual([originalError, cleanupError]);
  expect(error.cause.errors[0]).toBe(originalError);
  expect(error.cause.errors[1]).toBe(cleanupError);

  expect(calls).toBe(failAt);
  expect(abort).toHaveBeenCalledTimes(1);
  expect(write).toHaveBeenCalledTimes(0);
  expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'reserved' });
}

export async function synchronousAdmissionFailure() {
  const fixture = evidence();
  const abort = mock(() => {});
  const casWriter = mock(() => ({ applied: true }));
  const reservationStore = createTestOperationReservationStore(repositoryRoot, 'sync-admission', undefined, abort);
  const configured = bindings(fixture, { reservationStore, casWriter });
  const guard = createTestGovernanceGuard(configured);
  const failure = new Error('admission snapshot unavailable');

  const admission = spyOn(guard, 'run').mockImplementation(() => {
    throw failure;
  });

  try {
    expect(await rejectionReason(runGovernedWrite(guard, wrapped(fixture)))).toBe(failure);
    expect(abort).toHaveBeenCalledTimes(1);
    expect(casWriter).not.toHaveBeenCalled();
    expect(await reservationStore.inspect(fixture.operationHash)).toMatchObject({ status: 'aborted' });
    const [, args] = admission.mock.calls[0]!;
    expect((await guard.evaluate('runtime.write', args)).denyReasons).toContain(
      'governed write must originate from the canonical Cedar ingress',
    );
  } finally {
    admission.mockRestore();
  }
}
