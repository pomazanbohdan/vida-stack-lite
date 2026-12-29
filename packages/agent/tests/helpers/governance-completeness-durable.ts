import { expect } from 'bun:test';
import { evidence } from './governance-completeness-fixture.ts';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import {
  type OperationReservationStore,
  type OperationReservation,
  createFileOperationReservationStore,
} from '../../src/governance/edictum-boundary.ts';
import path from 'node:path';
import os from 'node:os';

// Match the suite pool budget for this serial lifecycle of fsynced transitions and real peer races.
export const durableDeadlineMs = 30_000;

function terminalFields(reservation: OperationReservation, operation_key: string, increment = 1) {
  return {
    operation_key,
    store_id: 'quality-durable',
    revision: reservation.revision,
    fencing_token: reservation.fencing_token,
    created_at: reservation.created_at,
    request_digest: reservation.request_digest,
    terminal_revision: reservation.revision + increment,
  };
}

async function substitutedBase(temporaryRoot: string) {
  const root = path.join(temporaryRoot, 'base');
  const store = await createFileOperationReservationStore(root, 'quality-base');
  const fixture = evidence();
  const original = await store.reserve(fixture.operationHash, fixture.request);

  if (original === null) throw new Error('base reservation was not created');
  const files = readdirSync(root);
  expect(files).toHaveLength(1);
  const file = path.join(root, files[0]!);
  const before = readFileSync(file);

  for (const bytes of [
    JSON.stringify({ ...original, operation_key: evidence().operationHash }),
    JSON.stringify({ ...original, store_id: 'foreign-store' }),
    JSON.stringify({ ...original, status: 'applied' }),
    JSON.stringify({ ...original, terminal_revision: original.revision + 1 }),
    'null',
  ]) {
    writeFileSync(file, bytes);
    expect(() => store.inspect(fixture.operationHash)).toThrow(/durable reservation/);
    await Promise.resolve(expect(store.markCommitStarted(original)).rejects.toThrow(/durable reservation/));
    expect(readFileSync(file, 'utf8')).toBe(bytes);
    expect(readdirSync(root)).toEqual(files);
  }

  writeFileSync(file, before);

  for (const substituted of [
    { ...original, store_id: 'foreign-store' },
    { ...original, request_digest: 'a'.repeat(64) },
  ]) {
    await Promise.resolve(expect(store.markCommitStarted(substituted)).rejects.toThrow(/durable reservation/));
    expect(readdirSync(root)).toEqual(files);
  }

  const unusedRecovery = file + '.final';
  writeFileSync(unusedRecovery, 'null');
  await store.abort(original);
  expect(await store.inspect(fixture.operationHash)).toMatchObject({ status: 'aborted' });
  expect(readFileSync(unusedRecovery, 'utf8')).toBe('null');
}

async function transitions(store: OperationReservationStore, temporaryRoot: string) {
  const defaultStore = await createFileOperationReservationStore(path.join(temporaryRoot, 'default-reservations'));

  expect(defaultStore.store_id).toBe('candidate-governed-writes');
  const defaultFixture = evidence();
  const defaultReservation = await defaultStore.reserve(defaultFixture.operationHash, defaultFixture.request);

  if (defaultReservation === null) throw new Error('default durable reservation was not created');
  expect(defaultReservation).toMatchObject({ store_id: 'candidate-governed-writes', status: 'reserved' });
  await defaultStore.abort(defaultReservation);
  const defaultAborted = await defaultStore.inspect(defaultFixture.operationHash);

  if (defaultAborted === null) throw new Error('default durable aborted reservation is missing');
  expect(defaultAborted).toMatchObject({ status: 'aborted', store_id: 'candidate-governed-writes' });

  const firstFixture = evidence();
  expect(store.scope).toBe('file-durable');
  expect(await store.inspect(firstFixture.operationHash)).toBeNull();
  const first = await store.reserve(firstFixture.operationHash, firstFixture.request);
  expect(first).toMatchObject({ operation_key: firstFixture.operationHash, status: 'reserved' });
  expect(await store.reserve(firstFixture.operationHash, firstFixture.request)).toBeNull();

  if (first === null) throw new Error('first durable reservation was not created');
  await store.markCommitStarted(first);
  await store.markCommitStarted(first);
  expect(await store.inspect(firstFixture.operationHash)).toMatchObject({ status: 'commit_unknown' });
  await Promise.resolve(expect(store.complete(first, 'invalid-digest')).rejects.toThrow(/digest/));
  expect(await store.inspect(firstFixture.operationHash)).toMatchObject({ status: 'commit_unknown' });
  await store.complete(first, 'a'.repeat(64));
  await store.complete(first, 'a'.repeat(64));
  expect(await store.inspect(firstFixture.operationHash)).toMatchObject({
    status: 'applied',
    terminal_revision: first.revision + 2,
    result_digest: 'a'.repeat(64),
  });
  await Promise.resolve(expect(store.abort(first)).rejects.toThrow(/abort|transition/));
  await Promise.resolve(expect(store.complete(first, 'b'.repeat(64))).rejects.toThrow(/digest|conflict/));
  await Promise.resolve(
    expect(store.abort({ ...first, operation_key: 'missing-operation' })).rejects.toThrow(/missing/),
  );

  const secondFixture = evidence();
  const second = await store.reserve(secondFixture.operationHash, secondFixture.request);

  if (second === null) throw new Error('second durable reservation was not created');
  await store.abort(second);
  await store.abort(second);
  const aborted = await store.inspect(secondFixture.operationHash);

  if (aborted === null) throw new Error('durable aborted reservation is missing');
  expect(aborted).toMatchObject({ status: 'aborted', terminal_revision: second.revision + 1 });
  expect(Object.keys(aborted).sort()).toEqual(
    [
      'schema',
      'operation_key',
      'store_id',
      'revision',
      'fencing_token',
      'status',
      'created_at',
      'request_digest',
      'terminal_revision',
    ].sort(),
  );
  await Promise.resolve(expect(store.markCommitStarted(second)).rejects.toThrow(/transition/));
}

async function concurrentStarts(store: OperationReservationStore, peerStore: OperationReservationStore) {
  const concurrentFixture = evidence();
  const concurrent = await store.reserve(concurrentFixture.operationHash, concurrentFixture.request);

  if (concurrent === null) throw new Error('concurrent durable reservation was not created');
  await Promise.all([store.markCommitStarted(concurrent), peerStore.markCommitStarted(concurrent)]);
  const concurrentUnknown = await peerStore.inspect(concurrentFixture.operationHash);

  if (concurrentUnknown === null) throw new Error('concurrent commit-unknown terminal is missing');
  expect(concurrentUnknown).toMatchObject({
    ...terminalFields(concurrent, concurrentFixture.operationHash),
    status: 'commit_unknown',
  });
  // This direct store fixture has no external effect; settle its synthetic outcome explicitly.
  await store.complete(concurrent, 'c'.repeat(64));
  expect(await peerStore.inspect(concurrentFixture.operationHash)).toMatchObject({
    status: 'applied',
    result_digest: 'c'.repeat(64),
  });
}

async function competingTransitions(store: OperationReservationStore, peerStore: OperationReservationStore) {
  const competingTerminalFixture = evidence();

  const competingTerminal = await store.reserve(
    competingTerminalFixture.operationHash,
    competingTerminalFixture.request,
  );

  if (competingTerminal === null) throw new Error('competing terminal reservation was not created');

  const competingTerminalResults = await Promise.allSettled([
    store.abort(competingTerminal),
    peerStore.markCommitStarted(competingTerminal),
  ]);

  expect(competingTerminalResults).toHaveLength(2);
  const competingWinner = await peerStore.inspect(competingTerminalFixture.operationHash);

  if (competingWinner === null) throw new Error('competing terminal winner is missing');
  expect(competingWinner).toMatchObject({
    schema: 'OperationReservation/v1',

    ...terminalFields(competingTerminal, competingTerminalFixture.operationHash),
  });
  const abortResult = competingTerminalResults[0];
  const commitStartResult = competingTerminalResults[1];

  if (competingWinner.status === 'aborted') {
    expect(abortResult.status).toBe('fulfilled');
    expect(commitStartResult.status).toBe('rejected');

    if (commitStartResult.status !== 'rejected')
      throw new Error('persisted aborted winner did not reject commit start');
    expect(String(commitStartResult.reason)).toMatch(
      /durable reservation (terminal state conflict|commit-start transition conflict)/,
    );
  } else if (competingWinner.status === 'commit_unknown') {
    expect(abortResult.status).toBe('rejected');
    expect(commitStartResult.status).toBe('fulfilled');

    if (abortResult.status !== 'rejected') throw new Error('persisted commit-unknown winner did not reject abort');
    expect(String(abortResult.reason)).toMatch(
      /durable reservation (terminal state conflict|can abort only before commit starts)/,
    );
    // This isolated store fixture has no external effect; settle its known outcome explicitly.
    await store.complete(competingTerminal, 'e'.repeat(64));
  } else {
    throw new Error(`unexpected persisted competing terminal state: ${competingWinner.status}`);
  }
}

async function competingDigests(store: OperationReservationStore, peerStore: OperationReservationStore) {
  const competingDigestFixture = evidence();

  const competingDigest = await store.reserve(competingDigestFixture.operationHash, competingDigestFixture.request);

  if (competingDigest === null) throw new Error('competing digest reservation was not created');
  await store.markCommitStarted(competingDigest);

  const digestResults = await Promise.allSettled([
    store.complete(competingDigest, 'f'.repeat(64)),
    peerStore.complete(competingDigest, '0'.repeat(64)),
  ]);

  expect(digestResults.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
  const digestLoser = digestResults.find((result) => result.status === 'rejected');

  if (digestLoser?.status !== 'rejected')
    throw new Error('competing result digest did not observe a persisted conflict');
  const loserReason: unknown = digestLoser.reason;
  expect(loserReason).toBeInstanceOf(Error);

  if (!(loserReason instanceof Error)) throw new Error('competing digest rejection is not an Error');
  expect(loserReason.message).toBe('durable reservation result digest conflict');
  const appliedWinner = await peerStore.inspect(competingDigestFixture.operationHash);

  if (appliedWinner === null) throw new Error('competing digest winner is missing');
  expect(appliedWinner).toMatchObject({
    schema: 'OperationReservation/v1',

    ...terminalFields(competingDigest, competingDigestFixture.operationHash, 2),
    status: 'applied',
  });
  const appliedDigest = appliedWinner.result_digest;

  if (appliedDigest === undefined) throw new Error('competing applied winner has no result digest');
  expect(['f'.repeat(64), '0'.repeat(64)]).toContain(appliedDigest);
}

export async function durableTransitions() {
  const caseDeadline = performance.now() + durableDeadlineMs;
  const temporaryRoot = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-reservations-'));
  let safeToCleanup = false;

  try {
    const reservationRoot = path.join(temporaryRoot, 'reservations');
    const store = await createFileOperationReservationStore(reservationRoot, 'quality-durable');
    const peerStore = await createFileOperationReservationStore(reservationRoot, 'quality-durable');

    await substitutedBase(temporaryRoot);
    await transitions(store, temporaryRoot);
    await concurrentStarts(store, peerStore);
    await competingTransitions(store, peerStore);
    await competingDigests(store, peerStore);
    expect(store.inspect('bad-key')).toBeNull();
    await Promise.resolve(expect(createFileOperationReservationStore(reservationRoot, '')).rejects.toThrow(/store id/));
    const blockedFixture = evidence();
    const blocked = await store.reserve(blockedFixture.operationHash, blockedFixture.request);

    if (blocked === null) throw new Error('blocked durable reservation was not created');
    expect(store.inspect(blockedFixture.operationHash)).toMatchObject({ status: 'reserved' });
    await store.abort(blocked);
    expect(await store.inspect(blockedFixture.operationHash)).toMatchObject({ status: 'aborted' });

    const brokenReservationRoot = path.join(temporaryRoot, 'broken', 'reservations');
    await mkdir(path.dirname(brokenReservationRoot));
    const brokenRootStore = await createFileOperationReservationStore(brokenReservationRoot, 'quality-broken');
    const brokenFixture = evidence();
    const brokenReservation = await brokenRootStore.reserve(brokenFixture.operationHash, brokenFixture.request);

    if (brokenReservation === null) throw new Error('broken-root reservation was not created');
    await brokenRootStore.abort(brokenReservation);
    expect(await brokenRootStore.inspect(brokenFixture.operationHash)).toMatchObject({ status: 'aborted' });
    rmSync(brokenReservationRoot, { recursive: true, force: true });
    writeFileSync(brokenReservationRoot, 'blocked', 'utf8');
    let inspectionError: unknown;

    try {
      await brokenRootStore.inspect(brokenFixture.operationHash);
    } catch (error) {
      inspectionError = error;
    }

    expect(inspectionError).toMatchObject({ code: 'ENOTDIR' });
    await Promise.resolve(
      expect(brokenRootStore.markCommitStarted(brokenReservation)).rejects.toMatchObject({ code: 'ENOTDIR' }),
    );
    safeToCleanup = true;
  } finally {
    if (safeToCleanup && performance.now() < caseDeadline) {
      rmSync(temporaryRoot, { recursive: true, force: true });
      console.error(`reservation fixture cleanup completed: ${temporaryRoot}`);
    } else {
      console.error(`reservation fixture retained after failure, unresolved outcome, or deadline: ${temporaryRoot}`);
    }
  }
}
