import { afterAll, describe, expect, test } from 'bun:test';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { evidence, bindings, repositoryRoot, sequence, wrapped } from './helpers/governance-completeness-fixture.ts';
import * as policy from './helpers/governance-completeness-policy.ts';
import { hostPersistence } from './helpers/governance-completeness-host.ts';
import { afterCommit, cleanupFailure, synchronousAdmissionFailure } from './helpers/governance-completeness-drift.ts';
import { peerWrites } from './helpers/governance-completeness-peer.ts';
import { durableTransitions, durableDeadlineMs } from './helpers/governance-completeness-durable.ts';
import { expectAsyncReturned, expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import path from 'node:path';
import os from 'node:os';
import {
  createCompositionRootControlKernel,
  createCompositionRootGovernanceGuard,
  createFileOperationReservationStore,
  createGovernanceGuard,
  createTestGovernanceGuard,
  createTestOperationReservationStore,
  evaluateGovernance,
  isGovernanceDenied,
  isTrustedGovernanceControlKernel,
  runGovernedWrite,
} from '../src/governance/edictum-boundary.ts';
import type { GovernanceBindings } from '../src/governance/edictum-boundary.ts';
import { parseOperationReservationBase } from '../src/governance/operation-reservation-contract.ts';
import { nativeNoFollowAvailable } from '../src/config/host-capability.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';
import { isObjectValue } from '../src/contracts/predicate-primitives.ts';
// Install cleanup only after full fixture initialization and binding. Bun runs
// this after suite callbacks settle; partial initialization failures retain the root.

afterAll(async () => {
  await rm(repositoryRoot, { recursive: true, force: true });
});

async function expectGovernanceDenied(promise: Promise<unknown>) {
  expect(isGovernanceDenied(await rejectionReason(promise))).toBe(true);
}

describe('governed write completeness', () => {
  test.each([
    [
      'policy session counters stay isolated and the operation guard records post-effect failures',
      policy.sessionCounters,
    ],
    ['operation policy limits preserve pre-effect denial and reserve concurrent tool capacity', policy.operationLimits],
  ] as const)('%s', (_title, check) => check());
  test.each([
    ['rejects a stale config snapshot when loading the configured Edictum policy', policy.configSnapshot],
    ['rejects an unsupported flat Edictum sandbox allowlist', policy.sandbox],
    ['classifies only runtime governance denials as denials', policy.classification],
  ] as const)('%s', (_title, check) => check());
  test.skipIf(!nativeNoFollowAvailable)(
    'issued kernels and all guard composition adapters enforce trusted bindings',
    async () => {
      const fixture = evidence();
      const configured = bindings(fixture);
      expect(isTrustedGovernanceControlKernel(null)).toBe(false);
      expect(isTrustedGovernanceControlKernel({})).toBe(false);
      const kernel = createCompositionRootControlKernel(configured);
      const copy = Object.freeze({ ...kernel });
      expect(isTrustedGovernanceControlKernel(copy)).toBe(false);
      expect(() => createGovernanceGuard(copy)).toThrow('governance guard requires a control-kernel capability');
      expect(isTrustedGovernanceControlKernel(kernel)).toBe(true);
      expect(createGovernanceGuard(kernel)).toBeDefined();
      expect(createTestGovernanceGuard(bindings(evidence()))).toBeDefined();
      expect(createCompositionRootGovernanceGuard(bindings(evidence()))).toBeDefined();
      expect(() => callWithUntrustedArguments(createGovernanceGuard, [{}])).toThrow(/control-kernel/);
      expect(() => callWithUntrustedArguments(createCompositionRootControlKernel, [null])).toThrow(/bindings/);
      expect(() =>
        callWithUntrustedArguments(createCompositionRootControlKernel, [{ ...configured, reservationStore: {} }]),
      ).toThrow(/bindings/);

      const guard = createTestGovernanceGuard(bindings(evidence()));
      expect((await evaluateGovernance(guard, 'runtime.read', null)).decision).toBe('allow');
      expect((await evaluateGovernance(guard, 'runtime.write', {})).decision).toBe('deny');
    },
  );

  test.skipIf(!nativeNoFollowAvailable)(
    'valid governed write consumes Cedar, approval, reservation, CAS, and result evidence once',
    async () => {
      const fixture = evidence();
      const store = createTestOperationReservationStore(repositoryRoot, `quality-store-${sequence}`);
      let context: Parameters<GovernanceBindings['casWriter']>[1] | undefined;

      const guard = createTestGovernanceGuard(
        bindings(fixture, {
          reservationStore: store,
          casWriter: (_request, commitContext) => {
            context = commitContext;

            return { applied: true, nested: ['ok', 1] };
          },
        }),
      );

      await Promise.resolve(
        expect(runGovernedWrite(guard, wrapped(fixture))).resolves.toEqual({ applied: true, nested: ['ok', 1] }),
      );

      if (context === undefined) throw new Error('CAS commit context was not captured');
      expect(context.operation_hash).toBe(fixture.operationHash);
      expect(context.request_digest).toMatch(/^[a-f0-9]{64}$/);
      expect(context.source_revision).toBe('quality-source');
      expect(context.expected_revision).toBe(1);
      const completedReservation = await store.inspect(fixture.operationHash);

      if (completedReservation === null) throw new Error('completed reservation is missing');
      expect(completedReservation.status).toBe('applied');
      expect(completedReservation.result_digest).toMatch(/^[a-f0-9]{64}$/);
      await expectGovernanceDenied(runGovernedWrite(guard, wrapped(fixture)));
    },
  );

  test.skipIf(!nativeNoFollowAvailable)('rejects configuration drift after reservation commit starts', () =>
    afterCommit(false),
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'retains commit-unknown without abort after post-start configuration drift',
    () => afterCommit(true),
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'reports post-reservation preparation cleanup failure with both causes and retains the reservation',
    () => cleanupFailure('config'),
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'reports execution revision cleanup failure with both causes and retains the reservation',
    () => cleanupFailure('revision'),
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'leaves commit-unknown when the final fence detects post-CAS drift',
    async () => {
      const fixture = evidence();
      let casReturned = false;
      const store = createTestOperationReservationStore(repositoryRoot, 'quality-store-' + sequence);

      const guard = createTestGovernanceGuard(
        bindings(fixture, {
          reservationStore: store,
          casWriter: () => {
            casReturned = true;

            return { applied: true };
          },
          assertRuntimeConfigCurrent: () => {
            if (casReturned) throw new Error('runtime configuration changed after CAS result');
          },
        }),
      );

      await Promise.resolve(
        expect(runGovernedWrite(guard, wrapped(fixture))).rejects.toThrow(
          'runtime configuration changed after CAS result',
        ),
      );
      expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'commit_unknown' });
    },
  );
  test.skipIf(!nativeNoFollowAvailable)('rejects envelope revision drift before commit begins', async () => {
    const fixture = evidence();
    let revisionCalls = 0;
    let writeCalls = 0;
    const store = createTestOperationReservationStore(repositoryRoot, `quality-store-${sequence}`);

    const guard = createTestGovernanceGuard(
      bindings(fixture, {
        runtimeRevision: () => ({ sourceRevision: 'quality-source', currentRevision: revisionCalls++ === 0 ? 1 : 2 }),
        casWriter: () => {
          writeCalls += 1;

          return { applied: true };
        },
        reservationStore: store,
      }),
    );

    const error = await rejectionReason(runGovernedWrite(guard, wrapped(fixture)));
    const errorMessage = error instanceof Error ? error.message : String(error);
    expect(errorMessage).toMatch(/runtime envelope revision changed during governed write/);
    expect(revisionCalls).toBe(2);
    expect(writeCalls).toBe(0);
    expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'aborted' });
  });
  test.skipIf(!nativeNoFollowAvailable)('aborts reservation when configuration drifts after reservation', async () => {
    const fixture = evidence();
    let assertions = 0;
    const store = createTestOperationReservationStore(repositoryRoot, `quality-store-${sequence}`);

    const guard = createTestGovernanceGuard(
      bindings(fixture, {
        reservationStore: store,
        assertRuntimeConfigCurrent: () => {
          assertions += 1;

          if (assertions === 6) throw new Error('runtime configuration changed after reservation');
        },
      }),
    );

    await expectGovernanceDenied(runGovernedWrite(guard, wrapped(fixture)));
    expect(assertions).toBe(6);
    expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'aborted' });
  });
  test.skipIf(!nativeNoFollowAvailable)(
    'test reservation store reports duplicate reservations and all terminal states',
    async () => {
      const fixture = evidence();
      const store = createTestOperationReservationStore(repositoryRoot, `quality-store-${sequence}`);
      const defaultStore = createTestOperationReservationStore(repositoryRoot);
      expect(defaultStore.store_id).toBe('test-governed-writes');
      const defaultFixture = evidence();
      const defaultReservation = await defaultStore.reserve(defaultFixture.operationHash, defaultFixture.request);

      if (defaultReservation === null) throw new Error('default test reservation was not created');
      expect(defaultReservation).toMatchObject({ store_id: 'test-governed-writes', status: 'reserved' });
      expect(parseOperationReservationBase({ ...defaultReservation })).toEqual(defaultReservation);
      await defaultStore.abort(defaultReservation);
      const aborted = await defaultStore.inspect(defaultFixture.operationHash);

      if (aborted === null) throw new Error('aborted test reservation is missing');
      expect(() => parseOperationReservationBase({ ...aborted })).toThrow('durable reservation record is invalid');
      expect(await defaultStore.inspect(defaultFixture.operationHash)).toMatchObject({ status: 'aborted' });
      expect(await store.inspect('missing')).toBeNull();
      const first = await store.reserve(fixture.operationHash, fixture.request);
      expect(first).toMatchObject({ status: 'reserved' });
      expect(await store.reserve(fixture.operationHash, fixture.request)).toBeNull();

      if (first === null) throw new Error('reservation was not created');
      await store.markCommitStarted(first);
      expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'commit_unknown' });
      await store.complete(first);
      const applied = await store.inspect(fixture.operationHash);
      expect(applied).toMatchObject({ status: 'applied', terminal_revision: first.revision + 1 });
      expect(applied).not.toHaveProperty('result_digest');
      expect(Object.isFrozen(applied)).toBe(true);

      const empty = evidence();
      const reservation = await store.reserve(empty.operationHash, empty.request);

      if (reservation === null) throw new Error('empty result reservation was not created');
      await store.complete(reservation, '');
      expect(await store.inspect(empty.operationHash)).toMatchObject({ status: 'applied', result_digest: '' });

      const secondFixture = evidence();
      const second = await store.reserve(secondFixture.operationHash, secondFixture.request);

      if (second === null) throw new Error('second reservation was not created');
      await store.abort(second);
      expect(await store.inspect(secondFixture.operationHash)).toMatchObject({ status: 'aborted' });
      expect(() => store.complete({ ...second, fencing_token: 'wrong' })).toThrow(/fencing/);
      expect(() => createTestOperationReservationStore(repositoryRoot, '')).toThrow(/id/);
    },
  );

  test('HostState reservation adapter persists native reservation transitions across reopen', hostPersistence);
  test.skipIf(!nativeNoFollowAvailable)(
    'preparation rejects malformed wrappers, stale envelopes, missing authorities, and binding drift',
    async () => {
      for (const overrides of [
        null,
        {},
        { operation: 'runtime.read' },
        { kind: 'read' },
        { sourceRevision: 'stale' },
        { expectedRevision: 2 },
      ]) {
        const fixture = evidence();
        const guard = createTestGovernanceGuard(bindings(fixture));
        const input = overrides === null || !Object.keys(overrides).length ? overrides : wrapped(fixture, overrides);
        await expectGovernanceDenied(runGovernedWrite(guard, input));
      }

      const variants: readonly Partial<GovernanceBindings>[] = [
        { resolveProjectContext: () => null },
        { resolveIdentity: () => null },
        { authorizeProject: () => ({ decision: 'deny', diagnostics: ['no'] }) },
        { verifyApproval: () => null },
      ];

      for (const overrides of variants) {
        const fixture = evidence();
        const guard = createTestGovernanceGuard(bindings(fixture, overrides));
        await expectGovernanceDenied(runGovernedWrite(guard, wrapped(fixture)));
      }
    },
  );

  test.skipIf(!nativeNoFollowAvailable)(
    'CAS failures and noncanonical results remain commit-unknown and fail closed',
    async () => {
      for (const result of [undefined, Number.NaN, new Error('cas failed')]) {
        const fixture = evidence();
        const store = createTestOperationReservationStore(repositoryRoot, `quality-store-${sequence}`);

        const guard = createTestGovernanceGuard(
          bindings(fixture, {
            reservationStore: store,
            casWriter: () => {
              if (result instanceof Error) throw result;

              return result;
            },
          }),
        );

        await Promise.resolve(expect(runGovernedWrite(guard, wrapped(fixture))).rejects.toBeDefined());
        expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'commit_unknown' });
      }
    },
  );

  test.skipIf(!nativeNoFollowAvailable)('failed reservation transition aborts before any commit begins', async () => {
    await synchronousAdmissionFailure();
    const abortFixture = evidence();

    const abortStore = createTestOperationReservationStore(repositoryRoot, 'quality-store-' + sequence, () => {
      throw new Error('transition unavailable');
    });

    const abortGuard = createTestGovernanceGuard(bindings(abortFixture, { reservationStore: abortStore }));
    await Promise.resolve(
      expect(runGovernedWrite(abortGuard, wrapped(abortFixture))).rejects.toThrow(/transition unavailable/),
    );
    expect(await abortStore.inspect(abortFixture.operationHash)).toMatchObject({ status: 'aborted' });
  });

  test.skipIf(!nativeNoFollowAvailable)(
    'durable reservation inspection rejects malformed emitted terminal rows and retains their bytes',
    async () => {
      const nonRecordRoot = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-terminal-nonrecord-'));
      const invalidDigestRoot = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-terminal-digest-'));

      try {
        const nonRecordStore = await createFileOperationReservationStore(nonRecordRoot, 'quality-terminal-nonrecord');
        const nonRecordFixture = evidence();

        const nonRecordReservation = await expectAsyncReturned(async () =>
          nonRecordStore.reserve(nonRecordFixture.operationHash, nonRecordFixture.request),
        );

        if (nonRecordReservation === null) throw new Error('non-record terminal reservation was not created');
        await expectAsyncReturned(async () => nonRecordStore.markCommitStarted(nonRecordReservation));
        const nonRecordFiles = readdirSync(nonRecordRoot).filter((name) => name.endsWith('.json'));
        expect(nonRecordFiles).toHaveLength(1);
        const nonRecordPath = path.join(nonRecordRoot, nonRecordFiles[0]!);
        const nonRecordTerminalPath = nonRecordPath + '.terminal';
        const baseBytesBefore = readFileSync(nonRecordPath, 'utf8');
        const malformedNonRecordBytes = '[]';
        const recoveryPath = nonRecordPath + '.final';
        const terminalBytes = readFileSync(nonRecordTerminalPath, 'utf8');
        writeFileSync(recoveryPath, malformedNonRecordBytes, 'utf8');
        await expectRejection(
          Promise.resolve().then(() => nonRecordStore.inspect(nonRecordFixture.operationHash)),
          'durable reservation recovery record is invalid',
        );
        expect(readFileSync(recoveryPath, 'utf8')).toBe(malformedNonRecordBytes);
        expect(readFileSync(nonRecordTerminalPath, 'utf8')).toBe(terminalBytes);
        writeFileSync(nonRecordTerminalPath, malformedNonRecordBytes, 'utf8');
        await expectRejection(
          Promise.resolve().then(() => nonRecordStore.inspect(nonRecordFixture.operationHash)),
          'durable reservation terminal record is invalid',
        );
        expect(readFileSync(nonRecordPath, 'utf8')).toBe(baseBytesBefore);
        expect(readFileSync(nonRecordTerminalPath, 'utf8')).toBe(malformedNonRecordBytes);

        const invalidDigestStore = await createFileOperationReservationStore(
          invalidDigestRoot,
          'quality-terminal-invalid-digest',
        );

        const invalidDigestFixture = evidence();

        const invalidDigestReservation = await expectAsyncReturned(async () =>
          invalidDigestStore.reserve(invalidDigestFixture.operationHash, invalidDigestFixture.request),
        );

        if (invalidDigestReservation === null) throw new Error('invalid-digest reservation was not created');
        // This direct store control has no external effect; complete emits a real applied terminal row.
        await expectAsyncReturned(async () => invalidDigestStore.complete(invalidDigestReservation, 'a'.repeat(64)));
        const invalidDigestFiles = readdirSync(invalidDigestRoot).filter((name) => name.endsWith('.json'));
        expect(invalidDigestFiles).toHaveLength(1);
        const invalidDigestPath = path.join(invalidDigestRoot, invalidDigestFiles[0]!);
        const invalidDigestTerminalPath = invalidDigestPath + '.terminal';
        const invalidDigestBaseBytes = readFileSync(invalidDigestPath, 'utf8');
        const emittedAppliedBytes = readFileSync(invalidDigestTerminalPath, 'utf8');
        const emittedApplied: unknown = JSON.parse(emittedAppliedBytes);

        if (!isObjectValue(emittedApplied) || emittedApplied === null || Array.isArray(emittedApplied))
          throw new Error('The emitted terminal must be a record.');
        expect(emittedApplied).toMatchObject({
          operation_key: invalidDigestFixture.operationHash,
          fencing_token: invalidDigestReservation.fencing_token,
          status: 'applied',
          result_digest: 'a'.repeat(64),
        });
        const malformedApplied = { ...emittedApplied, result_digest: 'not-a-digest' };
        const malformedAppliedBytes = JSON.stringify(malformedApplied);
        writeFileSync(invalidDigestTerminalPath, malformedAppliedBytes, 'utf8');
        await expectRejection(
          Promise.resolve().then(() => invalidDigestStore.inspect(invalidDigestFixture.operationHash)),
          'durable reservation terminal record is invalid',
        );
        expect(readFileSync(invalidDigestPath, 'utf8')).toBe(invalidDigestBaseBytes);
        expect(readFileSync(invalidDigestTerminalPath, 'utf8')).toBe(malformedAppliedBytes);
      } finally {
        // These corrupt regular terminal rows are unresolved negative-test evidence; retain both roots.
        process.stderr.write(`Retained malformed terminal fixtures: ${nonRecordRoot}, ${invalidDigestRoot}\n`);
      }
    },
  );

  test.skipIf(!nativeNoFollowAvailable)(
    'durable reservation store rejects an obstructed terminal path and retains its reservation bytes',
    async () => {
      const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-reservation-obstruction-'));

      try {
        const store = await createFileOperationReservationStore(temporaryRoot, 'quality-obstruction');
        const fixture = evidence();
        const reservation = await store.reserve(fixture.operationHash, fixture.request);

        if (reservation === null) throw new Error('obstruction reservation was not created');
        const records = readdirSync(temporaryRoot).filter((name) => name.endsWith('.json'));
        expect(records).toHaveLength(1);
        const reservationPath = path.join(temporaryRoot, records[0]!);
        const originalBytes = readFileSync(reservationPath, 'utf8');
        const originalRecord: unknown = JSON.parse(originalBytes);
        expect(originalRecord).toMatchObject({
          operation_key: fixture.operationHash,
          fencing_token: reservation.fencing_token,
          status: 'reserved',
        });
        // Obstruct the exact terminal path of an actually emitted reservation.
        // This is invalid filesystem input, never a fabricated trusted terminal record.
        const terminalPath = reservationPath + '.terminal';
        mkdirSync(terminalPath);
        await Promise.resolve(
          expect(store.markCommitStarted(reservation)).rejects.toThrow(
            'safe repository access unavailable: durable reservation record must be a regular single-link file',
          ),
        );
        expect(readFileSync(reservationPath, 'utf8')).toBe(originalBytes);
        expect(lstatSync(terminalPath).isDirectory()).toBe(true);
        expect(readdirSync(terminalPath)).toEqual([]);
      } finally {
        // The terminal state is unreadable; a passing denial does not resolve it.
        process.stderr.write(`Retained obstructed reservation fixture root: ${temporaryRoot}\n`);
      }
    },
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'durable reservation rereads actual peer terminal writes after a stale transition read',
    peerWrites,
  );
  test.skipIf(!nativeNoFollowAvailable)(
    'durable reservation store persists every legal transition and rejects replay',
    durableTransitions,
    durableDeadlineMs,
  );
});
