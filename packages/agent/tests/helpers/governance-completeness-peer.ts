import { expect, mock } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { expectAsyncReturned, expectRejection } from './expect-rejection.ts';
import { evidence } from './governance-completeness-fixture.ts';
import path from 'node:path';
import os from 'node:os';
import { createFileOperationReservationStore } from '../../src/governance/edictum-boundary.ts';
import * as repositoryAccess from '../../src/config/safe-repository-access.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';

const originalRepositoryAccess = Object.freeze({ ...repositoryAccess });

function locateReservation(temporaryRoot: string, fixture: ReturnType<typeof evidence>) {
  const filename = readdirSync(temporaryRoot).find((name) => {
    if (!name.endsWith('.json')) return false;
    const value: unknown = JSON.parse(readFileSync(path.join(temporaryRoot, name), 'utf8'));

    return (
      isObjectValue(value) &&
      value !== null &&
      'operation_key' in value &&
      value.operation_key === fixture.operationHash
    );
  });

  if (filename === undefined) throw new Error('peer fixture reservation file is missing');

  return path.join(temporaryRoot, filename);
}

function schedulePeer() {
  let pending: { marker: string; beforeWrite: () => Promise<void> } | undefined;
  let intercepted = 0;

  const install = async () => {
    await mock.module('../../src/config/safe-repository-access.ts', () => ({
      ...originalRepositoryAccess,
      requireSafeRepositoryAccess: (...args: Parameters<typeof repositoryAccess.requireSafeRepositoryAccess>) => {
        const access = originalRepositoryAccess.requireSafeRepositoryAccess(...args);

        return {
          ...access,
          writeExclusiveAsync: async (...writeArgs: Parameters<typeof access.writeExclusiveAsync>) => {
            if (pending?.marker === writeArgs[0]) {
              const checkpoint = pending;
              pending = undefined;
              intercepted++;
              // The peer uses its real public store and native exclusive write.
              // Only scheduling is controlled; the subject observes the real EEXIST.
              await checkpoint.beforeWrite();
            }

            return access.writeExclusiveAsync(...writeArgs);
          },
        };
      },
    }));
  };

  return {
    install,
    queue(marker: string, beforeWrite: () => Promise<void>) {
      pending = { marker, beforeWrite };
    },
    checkConsumed() {
      expect(pending).toBeUndefined();
    },
    count() {
      return intercepted;
    },
    async restore() {
      pending = undefined;
      await mock.module('../../src/config/safe-repository-access.ts', () => originalRepositoryAccess);
      const restored = await import('../../src/config/safe-repository-access.ts');
      expect(restored.requireSafeRepositoryAccess).toBe(originalRepositoryAccess.requireSafeRepositoryAccess);
    },
  };
}

export async function peerWrites() {
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-reservation-peer-'));
  let safeToCleanup = false;

  const scheduler = schedulePeer();

  try {
    const store = await createFileOperationReservationStore(temporaryRoot, 'quality-peer');
    const peer = await createFileOperationReservationStore(temporaryRoot, 'quality-peer');

    await scheduler.install();

    for (const kind of [
      'same-unknown',
      'same-applied',
      'different-digest',
      'same-aborted',
      'different-status',
    ] as const) {
      const fixture = evidence();
      const reservation = await store.reserve(fixture.operationHash, fixture.request);

      if (reservation === null) throw new Error('peer fixture reservation was not created');

      const basePath = locateReservation(temporaryRoot, fixture);
      const baseBytes = readFileSync(basePath);
      const digest = 'a'.repeat(64);

      const peerAction = async () => {
        if (kind === 'same-unknown') await peer.markCommitStarted(reservation);
        else if (kind === 'same-aborted' || kind === 'different-status') await peer.abort(reservation);
        else await peer.complete(reservation, kind === 'different-digest' ? 'b'.repeat(64) : digest);
      };

      scheduler.queue(basePath + '.terminal', peerAction);

      const result = Promise.resolve(
        kind === 'same-aborted'
          ? store.abort(reservation)
          : kind === 'same-unknown' || kind === 'different-status'
            ? store.markCommitStarted(reservation)
            : store.complete(reservation, digest),
      );

      if (kind === 'different-status') await expectRejection(result, 'durable reservation terminal state conflict');
      else if (kind === 'different-digest') await expectRejection(result, 'durable reservation result digest conflict');
      else await expectAsyncReturned(() => result);
      scheduler.checkConsumed();
      expect(readFileSync(basePath)).toEqual(baseBytes);
      const observed = await peer.inspect(fixture.operationHash);
      expect(observed).toMatchObject({
        fencing_token: reservation.fencing_token,
        status:
          kind === 'same-unknown'
            ? 'commit_unknown'
            : kind === 'same-aborted' || kind === 'different-status'
              ? 'aborted'
              : 'applied',
      });

      if (kind === 'different-digest' || kind === 'same-applied')
        expect(observed?.result_digest).toBe(kind === 'different-digest' ? 'b'.repeat(64) : digest);
      // This fixture has no external effect; settle its synthetic unknown outcome.

      if (kind === 'same-unknown') await peer.complete(reservation, digest);
    }

    for (const field of ['revision', 'request_digest'] as const) {
      const fixture = evidence();
      const reservation = await store.reserve(fixture.operationHash, fixture.request);

      if (reservation === null) throw new Error('peer conflict reservation was not created');
      const basePath = locateReservation(temporaryRoot, fixture);

      const changed =
        field === 'revision'
          ? { ...reservation, revision: reservation.revision + 1 }
          : { ...reservation, request_digest: 'b'.repeat(64) };

      scheduler.queue(basePath + '.terminal', async () => {
        writeFileSync(basePath, JSON.stringify(changed));
        await peer.abort(changed);
      });
      await expectRejection(Promise.resolve(store.abort(reservation)), 'durable reservation terminal state conflict');
      scheduler.checkConsumed();
      expect(await peer.inspect(fixture.operationHash)).toMatchObject({ ...changed, status: 'aborted' });
    }

    expect(scheduler.count()).toBe(7);
    safeToCleanup = true;
  } finally {
    await scheduler.restore();

    if (safeToCleanup) rmSync(temporaryRoot, { recursive: true, force: true });
    else process.stderr.write(`Retained peer reservation fixture root: ${temporaryRoot}\n`);
  }
}
