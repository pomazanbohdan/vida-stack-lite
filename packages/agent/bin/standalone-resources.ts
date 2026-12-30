import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import {
  closeSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  type BigIntStats,
  type Stats,
} from 'node:fs';
import path from 'node:path';
import { open as openAsync } from 'node:fs/promises';
import {
  ownedDirectoryIdentity,
  removeOwnedDirectoryOrThrow,
  type OwnedDirectoryIdentity,
} from '../tooling/owned-staging.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { standaloneDiscoveryFiles } from './cli-metadata.ts';
import { isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { sha256Hex, SHA256_HEX, LOOSE_VERSION } from '../src/contracts/check-primitives.ts';

export interface ResourceIndexEntry {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

type EmbeddedResourceFiles = Map<string, Blob>;

interface ResourceDirectoryEntry {
  readonly name: string;
  isSymbolicLink(): boolean;
  isDirectory(): boolean;
  isFile(): boolean;
}

export const resourceDigest = sha256Hex;

export function discoveryResourceIdentity(index: readonly ResourceIndexEntry[]) {
  const owned = new Set(standaloneDiscoveryFiles);

  const selected = index
    .flatMap((entry) =>
      owned.has(entry.path) || entry.path.startsWith('instructions/')
        ? [{ path: entry.path, bytes: entry.bytes, sha256: entry.sha256 }]
        : [],
    )
    .sort((a, b) => a.path.localeCompare(b.path, 'en'));

  return { index: selected, payloadId: resourceDigest(JSON.stringify(selected)) };
}

export const resourceEntryExists = (file: string) => lstatSync(file, { throwIfNoEntry: false }) !== undefined;
const unsafeResourceComponents = Object.freeze(['', '.', '..']);

export function resourcePath(value: string) {
  assert.ok(isStringValue(value) && value.length > 0 && !path.isAbsolute(value), 'Resource path must be relative');
  assert.ok(value.split('/').every(isSafeResourceComponent), 'Resource path is unsafe');

  return value;
}

function isSafeResourceComponent(part: string) {
  return Boolean(
    !unsafeResourceComponents.includes(part) &&
    !/[\\:]/.test(part) &&
    !hasControlCharacter(part) &&
    !/[. ]$/.test(part),
  );
}

function hasControlCharacter(value: string) {
  for (let index = 0; index < value.length; index++) if (value.charCodeAt(index) < 32) return true;

  return false;
}

function inspectResourceDirectory(directory: string, create = false): Stats {
  assert.equal(path.resolve(directory), directory, 'Resource directory must be canonical and absolute');
  const parent = path.dirname(directory);

  if (parent !== directory) inspectResourceDirectory(parent, create);
  let info = lstatSync(directory, { throwIfNoEntry: false });

  if (create && !info) {
    try {
      mkdirSync(directory, { mode: 0o700 });
    } catch (error) {
      if (!hasErrorCode(error, 'EEXIST')) throw error;
    }

    info = lstatSync(directory);
  }

  assert.ok(info?.isDirectory() && !info.isSymbolicLink(), 'Resource directory is linked or missing');

  return info!;
}

export function resourceDirectory(directory: string, create = false) {
  inspectResourceDirectory(directory, create);
}

function hasErrorCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code;
}

function privateDirectory(directory: string) {
  const info = inspectResourceDirectory(directory);
  // Standard POSIX metadata is available only on those runtimes. This is not a Windows ACL or sandbox claim.

  if (typeof process.getuid === 'function')
    assert.ok(info.uid === process.getuid() && (info.mode & 0o077) === 0, 'Resource cache permissions are not private');
}

function readIndexedBytes(descriptor: number, size: number): Buffer {
  const bytes = Buffer.allocUnsafe(size);
  let offset = 0;

  while (offset < size) {
    const count = readSync(descriptor, bytes, offset, size - offset, null);
    assert.ok(count > 0, 'Resource changed during read');
    offset += count;
  }

  return bytes;
}

export function readResource(root: string, relative: string) {
  return readResourceAt(path.join(root, resourcePath(relative)), relative);
}

function inspectResourceFile(file: string, relative: string, expectedBytes?: number) {
  resourceDirectory(path.dirname(file));
  const before = lstatSync(file, { bigint: true });
  assert.ok(
    before.isFile() && !before.isSymbolicLink() && before.nlink === 1n,
    `Resource file must be regular and unlinked: ${relative}`,
  );

  if (expectedBytes !== undefined) assert.equal(before.size, BigInt(expectedBytes), 'Resource payload differs');

  return before;
}

function readOpenedResource(file: string, descriptor: number, before: BigIntStats, expectedBytes?: number) {
  const opened = fstatSync(descriptor, { bigint: true });
  assert.ok(opened.dev === before.dev && opened.ino === before.ino && opened.nlink === 1n, 'Resource identity changed');

  if (expectedBytes !== undefined) assert.equal(opened.size, BigInt(expectedBytes), 'Resource payload differs');

  const bytes = expectedBytes === undefined ? readFileSync(descriptor) : readIndexedBytes(descriptor, expectedBytes),
    after = lstatSync(file, { bigint: true });

  assert.ok(
    after.dev === opened.dev &&
      after.ino === opened.ino &&
      after.size === opened.size &&
      after.nlink === 1n &&
      !after.isSymbolicLink(),
    'Resource changed during read',
  );

  return bytes;
}

function readResourceAt(file: string, relative: string, expectedBytes?: number) {
  const before = inspectResourceFile(file, relative, expectedBytes);
  const descriptor = openSync(file, 'r');
  let outcome: { readonly ok: true; readonly value: Buffer } | { readonly ok: false; readonly error: unknown };
  let closeFailure: { readonly error: unknown } | undefined;

  try {
    outcome = { ok: true, value: readOpenedResource(file, descriptor, before, expectedBytes) };
  } catch (error) {
    outcome = { ok: false, error };
  } finally {
    try {
      closeSync(descriptor);
    } catch (error) {
      closeFailure = { error };
    }
  }

  if (closeFailure) {
    if (!outcome.ok)
      throw new AggregateError([outcome.error, closeFailure.error], 'Standalone resource read and close failed');
    throw closeFailure.error;
  }

  if (!outcome.ok) throw outcome.error;

  return outcome.value;
}

function isResourceIndexEntry(value: unknown): value is ResourceIndexEntry {
  return (
    isObjectValue(value) &&
    value !== null &&
    'path' in value &&
    isStringValue(value.path) &&
    'sha256' in value &&
    isStringValue(value.sha256) &&
    'bytes' in value &&
    isNumberValue(value.bytes)
  );
}

function isResourceIndex(value: unknown): value is readonly ResourceIndexEntry[] {
  return Array.isArray(value) && value.every(isResourceIndexEntry);
}

function isEmbeddedResourceFiles(value: unknown): value is EmbeddedResourceFiles {
  return value instanceof Map && [...value].every(([name, blob]) => isStringValue(name) && blob instanceof Blob);
}

function isResourceDirectoryEntry(value: unknown): value is ResourceDirectoryEntry {
  return (
    isObjectValue(value) &&
    value !== null &&
    'name' in value &&
    isStringValue(value.name) &&
    'isSymbolicLink' in value &&
    typeof value.isSymbolicLink === 'function' &&
    'isDirectory' in value &&
    typeof value.isDirectory === 'function' &&
    'isFile' in value &&
    typeof value.isFile === 'function'
  );
}

function readDirectoryEntries(directory: string): ResourceDirectoryEntry[] {
  const entries: unknown = readdirSync(directory, { withFileTypes: true });

  if (!Array.isArray(entries)) throw new Error('Resource directory listing is invalid');
  const selected: ResourceDirectoryEntry[] = [];

  for (const entry of entries) {
    if (!isResourceDirectoryEntry(entry)) throw new Error('Resource directory entry is invalid');
    selected.push(entry);
  }

  return selected;
}

function resourceChildPath(prefix: string, name: string) {
  return prefix + name;
}

function inventory(index: readonly ResourceIndexEntry[]) {
  assert.ok(index.length > 0, 'Resource inventory is empty');
  const typedFiles = new Map<string, ResourceIndexEntry>();
  const typedDirectories = new Set<string>();
  const folded = new Set<string>();

  for (const { path, sha256, bytes } of index) {
    const relative = resourcePath(path);
    assert.ok(
      !folded.has(relative.toLowerCase()) && SHA256_HEX.test(sha256) && Number.isSafeInteger(bytes) && bytes >= 0,
      'Resource inventory is invalid',
    );
    folded.add(relative.toLowerCase());
    typedFiles.set(relative, { path: relative, bytes, sha256 });
    const parts = relative.split('/');
    parts.pop();

    for (let length = 1; length <= parts.length; length++) typedDirectories.add(parts.slice(0, length).join('/'));
  }

  assert.ok(
    [...typedDirectories].every((relative) => !typedFiles.has(relative)),
    'Resource file/directory collision',
  );

  return { files: typedFiles, directories: typedDirectories };
}

export function verifyResourceTree(root: string, index: readonly ResourceIndexEntry[]) {
  return verifyResourceInventory(root, inventory(index));
}

function verifyResourceInventory(root: string, { files, directories }: ReturnType<typeof inventory>) {
  privateDirectory(root);
  const found = new Set<string>();

  function visit(directory: string, prefix = '') {
    for (const currentEntry of readDirectoryEntries(directory)) {
      const relative = resourceChildPath(prefix, currentEntry.name);
      const file = path.join(directory, currentEntry.name);
      assert.ok(!currentEntry.isSymbolicLink(), 'Resource tree contains a link');

      if (currentEntry.isDirectory()) {
        assert.ok(directories.has(relative), 'Resource tree contains an unknown directory');
        privateDirectory(file);
        visit(file, relative + '/');
      } else {
        const expected = files.get(relative);
        assert.ok(currentEntry.isFile() && expected, 'Resource tree contains an unknown file');
        const bytes = readResourceAt(file, relative, expected.bytes);
        assert.ok(resourceDigest(bytes) === expected.sha256, 'Resource payload differs');
        found.add(relative);
      }
    }
  }

  visit(root);
  assert.equal(found.size, files.size, 'Resource tree is partial');

  return root;
}

function assertResourceIdentity(version: string, payloadId: string) {
  assert.ok(LOOSE_VERSION.test(version) && SHA256_HEX.test(payloadId), 'Resource identity is invalid');
}

function assertResourceCacheRoot(cache: string, privateRoot: string) {
  assert.ok(
    cache === privateRoot || cache.startsWith(privateRoot + path.sep),
    'Resource cache escapes its private root',
  );
}

export type ResourceStartupPhase = 'prepare-cache' | 'unpack' | 'verify-stage' | 'publish' | 'verify-cache';

export interface MaterializeResourcesOptions {
  cache: string;
  privateRoot?: string;
  version: string;
  payloadId: string;
  index: unknown;
  loadFiles: () => Promise<EmbeddedResourceFiles>;
  waitMs?: number;
  onPhase?: (phase: ResourceStartupPhase) => void;
}

async function acquireResourceLock(
  destination: string,
  lock: string,
  waitMs: number,
  checkCache: () => void,
  onPhase: MaterializeResourcesOptions['onPhase'],
): Promise<number | undefined> {
  const started = performance.now();
  let preparing = false;

  for (;;) {
    if (resourceEntryExists(destination)) return undefined;

    if (!preparing) {
      onPhase?.('prepare-cache');
      preparing = true;
    }

    try {
      return openSync(lock, 'wx', 0o600);
    } catch (error) {
      if (!hasErrorCode(error, 'EEXIST')) throw error;
      const info = lstatSync(lock, { throwIfNoEntry: false });

      if (!info) continue;
      assert.ok(info.isFile() && !info.isSymbolicLink() && info.nlink === 1, 'Resource lock is unsafe');

      if (performance.now() - started >= waitMs)
        throw Error('Resource publication remains in progress or uncertain; retain it for inspection', {
          cause: error,
        });
      await Bun.sleep(Math.min(25, waitMs));
      checkCache();
    }
  }
}

function initializeResourceLock(descriptor: number) {
  try {
    const lockInfo = fstatSync(descriptor, { bigint: true });
    const marker = randomUUID();
    writeFileSync(descriptor, marker);
    fsyncSync(descriptor);

    return { lockInfo, marker };
  } catch (error) {
    completeOwnedCleanup(
      [
        () => {
          closeSync(descriptor);
        },
      ],
      { error },
    );
    throw error;
  }
}

async function unpackResources(
  ownedStage: string,
  expected: ReturnType<typeof inventory>,
  loadFiles: MaterializeResourcesOptions['loadFiles'],
  checkStage: () => void,
) {
  const loadedFiles = await loadFiles();
  checkStage();

  if (!isEmbeddedResourceFiles(loadedFiles) || loadedFiles.size !== expected.files.size)
    throw new Error('Embedded archive inventory differs');
  const files = loadedFiles;

  const writeEntry = async (entry: ResourceIndexEntry): Promise<void> => {
    const blob = files.get(entry.path);
    assert.ok(blob, 'Embedded resource is missing');
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.ok(bytes.length === entry.bytes && resourceDigest(bytes) === entry.sha256, 'Embedded resource differs');
    const file = path.join(ownedStage, entry.path);
    checkStage();
    resourceDirectory(path.dirname(file), true);
    const output = await openAsync(file, 'wx', 0o600);

    try {
      await output.writeFile(bytes);
    } finally {
      await output.close();
    }
  };

  const entries = [...expected.files.values()];

  for (let offset = 0; offset < entries.length; offset += 8) {
    const outcomes = await Promise.allSettled(entries.slice(offset, offset + 8).map(writeEntry));
    const failed = outcomes.find((result) => result.status === 'rejected');

    if (failed) throw failed.reason;
  }
}

export async function materializeResources({
  cache,
  privateRoot = cache,
  version,
  payloadId,
  index,
  loadFiles,
  waitMs = 30_000,
  onPhase,
}: MaterializeResourcesOptions): Promise<string> {
  assert.ok(isResourceIndex(index) && index.length > 0, 'Resource inventory is empty or invalid');
  assertResourceIdentity(version, payloadId);
  assert.ok(Number.isSafeInteger(waitMs) && waitMs >= 0, 'Resource wait bound is invalid');
  const expected = inventory(index);
  assertResourceCacheRoot(cache, privateRoot);
  resourceDirectory(cache, true);

  const checkCache = () => {
    if (process.platform === 'win32') {
      resourceDirectory(cache);

      return;
    }

    for (let current = cache; ; current = path.dirname(current)) {
      privateDirectory(current);

      if (current === privateRoot) break;
    }
  };

  checkCache();

  const destination = path.join(cache, version + '-' + payloadId),
    lock = destination + '.lock';

  const verifyCache = () => {
    onPhase?.('verify-cache');

    return verifyResourceInventory(destination, expected);
  };

  const descriptor = await acquireResourceLock(destination, lock, waitMs, checkCache, onPhase);

  if (descriptor === undefined) return verifyCache();
  const { lockInfo, marker } = initializeResourceLock(descriptor);
  let stage: string | undefined;
  let stageIdentity: OwnedDirectoryIdentity | undefined;
  let primaryFailure: { error: unknown } | undefined;
  let stagingCleanupAllowed = true;
  let publicationStarted = false;
  let retainLock = false;

  try {
    checkCache();

    if (resourceEntryExists(destination)) return verifyCache();
    stage = mkdtempSync(path.join(cache, '.pending-' + version + '-'));
    const identity = ownedDirectoryIdentity(stage);
    stageIdentity = identity;
    const ownedStage = stage;

    const checkStage = () => {
      checkCache();
      const current = ownedDirectoryIdentity(ownedStage);
      assert.ok(current.dev === identity.dev && current.ino === identity.ino, 'Resource staging directory changed');
    };

    onPhase?.('unpack');
    await unpackResources(ownedStage, expected, loadFiles, checkStage);
    onPhase?.('verify-stage');
    checkStage();
    verifyResourceInventory(ownedStage, expected);
    onPhase?.('publish');
    checkStage();

    if (resourceEntryExists(destination)) throw Error('Conflicting resource publication; no replacement permitted');
    stagingCleanupAllowed = false;
    publicationStarted = true;
    renameSync(ownedStage, destination);

    return verifyResourceInventory(destination, expected);
  } catch (error) {
    primaryFailure = { error };
    retainLock = publicationStarted || (stage !== undefined && stageIdentity === undefined);
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          try {
            closeSync(descriptor);
          } catch (error) {
            retainLock = true;
            throw error;
          }
        },
        () => {
          if (stage === undefined || !stagingCleanupAllowed || stageIdentity === undefined) return;

          try {
            checkCache();
            const status = removeOwnedDirectoryOrThrow(stage, stageIdentity);
            // An observed replacement is foreign scratch. Preserve it and finish
            // the failed prepublication attempt; unknown inspection/removal throws.

            if (status === 'identity-mismatch') return;

            return status;
          } catch (error) {
            retainLock = true;
            throw error;
          }
        },
        () => {
          if (retainLock) return;
          checkCache();
          const current = lstatSync(lock, { bigint: true });

          if (
            current.dev === lockInfo.dev &&
            current.ino === lockInfo.ino &&
            current.isFile() &&
            !current.isSymbolicLink() &&
            current.nlink === 1n &&
            readFileSync(lock, 'utf8') === marker
          )
            unlinkSync(lock);
        },
      ],
      primaryFailure,
    );
  }
}
