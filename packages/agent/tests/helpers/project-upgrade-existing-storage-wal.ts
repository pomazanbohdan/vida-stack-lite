import path from 'node:path';
import { expectRejection } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { expect, spyOn } from 'bun:test';
import { tmpdir } from 'node:os';
import { type ClosedDatabaseImage } from '../../src/config/project-upgrade-existing-storage.js';
import * as images from './project-upgrade-existing-storage-images.ts';
import {
  prepareUnifiedExistingStorageImage,
  expectPreparedImage,
  prepare,
  preserveMergeFixture,
  prepared,
  rejectHost,
} from './project-upgrade-existing-storage-api.ts';

function materializeClosedWalImage(root: string, name: string, source: ClosedDatabaseImage): ClosedDatabaseImage {
  const file = path.join(root, name);
  writeFileSync(file, source.bytes, { flag: 'wx' });
  const database = new Database(file, { create: false, strict: true, safeIntegers: true });

  try {
    const journal = database.query<{ journal_mode: string }, []>('PRAGMA journal_mode=WAL').get();
    expect(journal?.journal_mode.toLowerCase()).toBe('wal');

    const checkpoint = database
      .query<{ busy: number | bigint; log: number | bigint; checkpointed: number | bigint }, []>(
        'PRAGMA wal_checkpoint(TRUNCATE)',
      )
      .get();

    expect(checkpoint).not.toBeNull();

    if (checkpoint === null) throw new Error('WAL checkpoint returned no row');
    expect(BigInt(checkpoint.busy)).toBe(0n);
    expect(BigInt(checkpoint.checkpointed)).toBe(BigInt(checkpoint.log));
  } finally {
    database.close();
  }

  const bytes = readFileSync(file);
  expect(bytes[18]).toBe(2);
  expect(bytes[19]).toBe(2);

  for (const suffix of ['-wal', '-shm', '-journal']) expect(existsSync(file + suffix)).toBe(false);
  const info = statSync(file, { bigint: true });

  return {
    device: String(info.dev),
    inode: String(info.ino),
    size: bytes.byteLength,
    sha256: images.sha256(bytes),
    bytes: Uint8Array.from(bytes),
  };
}

async function assertWalImageMerge(walHost: boolean, walMastra: boolean): Promise<void> {
  const root = mkdtempSync(path.join(tmpdir(), 'existing-storage-wal-'));
  let passed = false;

  try {
    const originalHost = images.makeHost();
    const originalMastra = await images.makeMastra();
    const host = walHost ? materializeClosedWalImage(root, 'host.sqlite', originalHost) : originalHost;
    const mastra = walMastra ? materializeClosedWalImage(root, 'mastra.sqlite', originalMastra) : originalMastra;
    const hostBytes = Uint8Array.from(host.bytes);
    const mastraBytes = Uint8Array.from(mastra.bytes);
    const hostDigest = images.sha256(hostBytes);
    const mastraDigest = images.sha256(mastraBytes);
    const expectedBinding = images.binding(host, mastra);
    const image = await prepared(host, mastra, expectedBinding);

    expect(image.schema).toBe('VidaUnifiedWorkspaceImage/v1');
    expect(image.binding).toEqual(expectedBinding);
    expect(image.binding.source_host_digest).toBe(hostDigest);
    expect(image.binding.source_mastra_digest).toBe(mastraDigest);
    expect(host.sha256).toBe(hostDigest);
    expect(mastra.sha256).toBe(mastraDigest);
    expect(Buffer.from(host.bytes).equals(Buffer.from(hostBytes))).toBe(true);
    expect(Buffer.from(mastra.bytes).equals(Buffer.from(mastraBytes))).toBe(true);

    if (walHost)
      expect(Buffer.from(readFileSync(path.join(root, 'host.sqlite'))).equals(Buffer.from(hostBytes))).toBe(true);

    if (walMastra)
      expect(Buffer.from(readFileSync(path.join(root, 'mastra.sqlite'))).equals(Buffer.from(mastraBytes))).toBe(true);

    images.inspectUnified(image, (merged) => {
      preserveMergeFixture(merged);
    });

    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error(`Retained failed WAL merge fixture: ${root}`);
  }
}

export async function malformedJournal(label: 'Host' | 'Mastra', writeVersion: number, readVersion: number) {
  const originalHost = images.makeHost();
  const originalMastra = await images.makeMastra();
  const original = label === 'Host' ? originalHost : originalMastra;
  const bytes = Buffer.from(original.bytes);
  bytes[18] = writeVersion;
  bytes[19] = readVersion;
  const malformed = { ...original, bytes, sha256: images.sha256(bytes) };
  const host = label === 'Host' ? malformed : originalHost;
  const mastra = label === 'Mastra' ? malformed : originalMastra;
  const { hostBefore, mastraBefore } = images.inputSnapshot(host, mastra);
  await expectRejection(prepare(host, mastra), /file is not a database/u);
  expect(Buffer.from(host.bytes).equals(hostBefore)).toBe(true);
  expect(host.sha256).toBe(images.sha256(hostBefore));
  expect(Buffer.from(mastra.bytes).equals(mastraBefore)).toBe(true);
  expect(mastra.sha256).toBe(images.sha256(mastraBefore));
}

export async function bindingMismatch(label: 'Host' | 'Mastra', field: 'source_host_digest' | 'source_mastra_digest') {
  const { host, mastra } = await images.sourcePair();
  const opening = spyOn(Database, 'deserialize');

  try {
    await expectRejection(
      prepareUnifiedExistingStorageImage(host, mastra, { ...images.binding(host, mastra), [field]: '0'.repeat(64) }),
      new RegExp(label + ' source binding differs', 'u'),
    );
    expect(opening).not.toHaveBeenCalled();
  } finally {
    opening.mockRestore();
  }
}

export async function walHost() {
  await assertWalImageMerge(true, false);
}

export async function walMastra() {
  await assertWalImageMerge(false, true);
}

export async function bothWal() {
  await assertWalImageMerge(true, true);
}

export async function readableHeader(label: 'Host' | 'Mastra') {
  const { host, mastra } = await images.sourcePair();
  const original = label === 'Host' ? host : mastra;
  const bytes = Buffer.from(original.bytes);
  bytes[18] = 2;
  bytes[19] = 1;
  const readable = { ...original, bytes, sha256: images.sha256(bytes) };
  const selectedHost = label === 'Host' ? readable : host;
  const selectedMastra = label === 'Mastra' ? readable : mastra;
  const hostBefore = Buffer.from(selectedHost.bytes);
  const mastraBefore = Buffer.from(selectedMastra.bytes);

  const image = await expectPreparedImage(() =>
    prepareUnifiedExistingStorageImage(selectedHost, selectedMastra, images.binding(selectedHost, selectedMastra)),
  );

  expect(image.binding).toEqual(images.binding(selectedHost, selectedMastra));
  expect(Buffer.from(selectedHost.bytes).equals(hostBefore)).toBe(true);
  expect(Buffer.from(selectedMastra.bytes).equals(mastraBefore)).toBe(true);
  images.inspectUnified(image, (merged) => {
    expect(merged.query('PRAGMA integrity_check').values()).toEqual([['ok']]);
  });
}

export async function invalidSequence(sequenceValue: string | number) {
  await rejectHost(images.makeHost(sequenceValue), /SQLite integer is not safely representable/u);
}
