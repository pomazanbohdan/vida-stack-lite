import { createHash } from 'node:crypto';
import type { SafeRepositoryAccess } from '../config/safe-repository-access.js';
import { assertCanonicalJsonValue, canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { isRecord as isObjectRecord } from '../contracts/forward-controller-values.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import type { HostStateSnapshot, WorkIdentity } from '../host-state-types.js';
import type { HostStateStore } from '../host-state.js';
import { expectedJavascriptFiles } from '../../tooling/maintained-source-inventory.js';
import { isBooleanValue, isNumberValue, isObjectValue, isStringValue } from '../contracts/predicate-primitives.js';

type SourceReader = Pick<SafeRepositoryAccess, 'fileExists' | 'readBytes' | 'readStableBytes'>;

type RuntimeSourceReader = SourceReader & Pick<SafeRepositoryAccess, 'readVerifiedCaptureBytes'>;

export const MAX_RUNTIME_PACKAGE_RESOURCE_BYTES = 8 * 1024 * 1024;

function runtimePackageStableRead(
  reader: RuntimeSourceReader,
): ((target: string, label: string, maxBytes?: number) => Buffer | null) | undefined {
  const read = reader.readVerifiedCaptureBytes ?? reader.readStableBytes;

  return read?.bind(reader);
}

/** Read required bytes from one package resource, keeping unsupported readers on the CAS path. */
export function readRuntimePackageSourceResourceBytes(
  reader: RuntimeSourceReader,
  target: string,
  label: string,
  maxBytes = MAX_RUNTIME_PACKAGE_RESOURCE_BYTES,
): Buffer {
  canonicalPaths([target]);
  requireSnapshot(
    Number.isSafeInteger(maxBytes) && maxBytes > 0 && maxBytes <= MAX_RUNTIME_PACKAGE_RESOURCE_BYTES,
    'runtime package resource byte limit is invalid',
  );
  const stableRead = runtimePackageStableRead(reader);

  const bytes =
    stableRead === undefined ? reader.readBytes(target, label) : stableRead.call(reader, target, label, maxBytes);

  requireSnapshot(bytes !== null, 'required runtime package resource is absent');
  requireSnapshot(
    Buffer.isBuffer(bytes) && bytes.length <= maxBytes,
    'per-file byte limit exceeded for runtime package resource',
  );

  return bytes;
}

/** Retain declared logical identities while reading runtime bytes from the installed package. */
export function snapshotRuntimePackageSources(
  reader: RuntimeSourceReader,
  bundlePath: string,
  paths: readonly string[],
): IssuedScopedSourceSnapshot {
  const prefix = `${bundlePath}/`;

  const packagePath = (relative: string): string => {
    requireSnapshot(relative.startsWith(prefix), 'runtime source is outside the configured package identity');

    return relative.slice(prefix.length);
  };

  const snapshot = (stableRead: ReturnType<typeof runtimePackageStableRead>) => {
    const packageReader: SourceReader = {
      fileExists: (relative, purpose) => reader.fileExists(packagePath(relative), purpose),
      readBytes: (relative, purpose) => reader.readBytes(packagePath(relative), purpose),
    };

    if (stableRead !== undefined)
      Object.assign(packageReader, {
        readStableBytes: (relative: string, purpose: string) =>
          stableRead(packagePath(relative), purpose, MAX_RUNTIME_PACKAGE_RESOURCE_BYTES),
      });

    return snapshotDeclaredSources(packageReader, paths);
  };

  const withRoot = reader.readVerifiedCaptureBytes?.withRoot;

  return paths.length > 0 && withRoot ? withRoot(snapshot) : snapshot(runtimePackageStableRead(reader));
}

export interface ScopedSourceEntry {
  readonly path: string;
  readonly exists: boolean;
  readonly bytes: number | null;
  readonly sha256: string | null;
}

export interface ScopedSourceSnapshot {
  readonly schema: 'ScopedSourceSnapshot/v1';
  readonly entries: readonly ScopedSourceEntry[];
  readonly digest: string;
}

type IssuedScopedSourceEntry = ScopedSourceEntry &
  (
    | { readonly exists: true; readonly bytes: number; readonly sha256: string }
    | { readonly exists: false; readonly bytes: null; readonly sha256: null }
  );

interface IssuedScopedSourceSnapshot extends ScopedSourceSnapshot {
  readonly entries: readonly IssuedScopedSourceEntry[];
}

const persistedScopePathPattern = /^[A-Za-z]:/;
const persistedScopeDigestPattern = /^[a-f0-9]{64}$/;

function validPersistedScopeText(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= 512 &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    !value.endsWith('/') &&
    !persistedScopePathPattern.test(value) &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);

      return code < 32 || code === 127;
    })
  );
}

function validPersistedScopePath(value: unknown, prior: string | undefined): value is string {
  return (
    isStringValue(value) &&
    validPersistedScopeText(value) &&
    value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..') &&
    (prior === undefined || prior < value)
  );
}

function validPersistedScopeBytes(value: unknown): value is number {
  return isNumberValue(value) && Number.isSafeInteger(value) && value >= 0;
}

function isAbsentPersistedScopeEntry(value: Record<string, unknown>): boolean {
  return value.exists === false && value.bytes === null && value.sha256 === null;
}

function parsePersistedScopeEntry(value: unknown, prior: string | undefined): ScopedSourceEntry | null {
  if (!isPlainRecord(value) || !hasExactKeys(value, ['bytes', 'exists', 'path', 'sha256'])) return null;
  const path = value.path;

  if (!validPersistedScopePath(path, prior)) return null;

  if (value.exists === true) {
    if (
      !validPersistedScopeBytes(value.bytes) ||
      !isStringValue(value.sha256) ||
      !persistedScopeDigestPattern.test(value.sha256)
    )
      return null;

    return { path, exists: true, bytes: value.bytes, sha256: value.sha256 };
  }

  if (isAbsentPersistedScopeEntry(value)) return { path, exists: false, bytes: null, sha256: null };

  return null;
}

function parsePersistedScopeEntries(value: unknown): readonly ScopedSourceEntry[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 512) return null;
  const entries: ScopedSourceEntry[] = [];

  for (const raw of value) {
    const parsed = parsePersistedScopeEntry(raw, entries.at(-1)?.path);

    if (parsed === null) return null;
    entries.push(parsed);
  }

  return entries;
}

/** Validate persisted source-scope data without granting path ownership or Source rights. */
export function parseScopedSourceSnapshot(candidate: unknown): ScopedSourceSnapshot {
  assertCanonicalJsonValue(candidate, '$.source_scope');
  requireSnapshot(
    isPlainRecord(candidate) && hasExactKeys(candidate, ['digest', 'entries', 'schema']),
    'task source journal scope shape is invalid',
  );
  const entries = parsePersistedScopeEntries(candidate.entries);
  requireSnapshot(
    candidate.schema === 'ScopedSourceSnapshot/v1' &&
      entries !== null &&
      isStringValue(candidate.digest) &&
      persistedScopeDigestPattern.test(candidate.digest) &&
      candidate.digest === canonicalJsonDigest({ schema: candidate.schema, entries }),
    'task source journal scope entries are invalid',
  );

  const scope: ScopedSourceSnapshot = {
    schema: 'ScopedSourceSnapshot/v1',
    entries,
    digest: candidate.digest,
  };

  compareScopedSourceSnapshots(scope, scope);

  return scope;
}

export interface ScopedSourceChange {
  readonly path: string;
  readonly kind: 'changed' | 'appeared' | 'disappeared';
  readonly before: ScopedSourceEntry;
  readonly after: ScopedSourceEntry;
}

function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    isObjectValue(value) &&
    !Array.isArray(value) &&
    JSON.stringify(Object.keys(value).sort()) === JSON.stringify([...keys].sort())
  );
}

const sourceHash = /^[a-f0-9]{64}$/;

/** Read declared runtime bytes from a retained formation manifest. This is byte evidence only. */
export function snapshotRuntimeManifestSources(
  manifest: unknown,
  bundlePath: string,
  paths: readonly string[],
): ScopedSourceSnapshot {
  requireSnapshot(isObjectRecord(manifest), 'runtime manifest is invalid');
  const value = manifest;
  requireSnapshot(
    value.schema === 'VidaStandaloneBuild/v1' &&
      Array.isArray(value.inputs) &&
      value.inputs.length > 0 &&
      value.inputs.length <= 2048,
    'runtime manifest inputs are invalid',
  );
  canonicalPaths([bundlePath]);
  const inputs = new Map<string, { bytes: number; sha256: string }>();

  for (const input of value.inputs) {
    requireSnapshot(hasExactKeys(input, ['path', 'bytes', 'sha256']), 'runtime manifest input shape is invalid');
    const path: unknown = input.path;
    const bytes: unknown = input.bytes;
    const sha256: unknown = input.sha256;

    requireSnapshot(
      isStringValue(path) &&
        validPersistedScopeBytes(bytes) &&
        bytes <= MAX_RUNTIME_PACKAGE_RESOURCE_BYTES &&
        isStringValue(sha256) &&
        sourceHash.test(sha256),
      'runtime manifest input shape is invalid',
    );
    canonicalPaths([path]);
    requireSnapshot(!inputs.has(path), 'runtime manifest input paths contain duplicates');
    inputs.set(path, { bytes, sha256 });
  }

  let totalBytes = 0;

  const entries = canonicalPaths(paths).map((relative) => {
    requireSnapshot(relative.startsWith(`${bundlePath}/`), 'runtime source is outside the configured package identity');
    const input = inputs.get(relative.slice(bundlePath.length + 1));
    requireSnapshot(input, 'runtime path is missing from the exact manifest');
    totalBytes += input.bytes;
    requireSnapshot(totalBytes <= 64 * 1024 * 1024, 'runtime manifest scope exceeds total byte limit');

    return Object.freeze({ path: relative, exists: true, bytes: input.bytes, sha256: input.sha256 });
  });

  const body = { schema: 'ScopedSourceSnapshot/v1' as const, entries: Object.freeze(entries) };

  return Object.freeze({ ...body, digest: canonicalJsonDigest(body) });
}

/** Preserve endpoint inventories; a temporary union represents only their per-file differences. */
export function compareRuntimeEndpointSnapshots(
  before: ScopedSourceSnapshot,
  after: ScopedSourceSnapshot,
): readonly ScopedSourceChange[] {
  for (const snapshot of [before, after]) {
    requireSnapshot(
      hasExactKeys(snapshot, ['schema', 'entries', 'digest']) &&
        snapshot.schema === 'ScopedSourceSnapshot/v1' &&
        Boolean(Array.isArray(snapshot.entries)) &&
        isStringValue(snapshot.digest) &&
        sourceHash.test(snapshot.digest),
      'runtime endpoint shape is invalid',
    );
    const paths = canonicalPaths(snapshot.entries.map((entry) => entry.path));
    let totalBytes = 0;
    requireSnapshot(
      snapshot.entries.every((entry, index) => {
        if (
          !hasExactKeys(entry, ['path', 'exists', 'bytes', 'sha256']) ||
          entry.path !== paths[index] ||
          !isBooleanValue(entry.exists)
        )
          return false;

        if (!entry.exists) return entry.bytes === null && entry.sha256 === null;

        const bytes: unknown = entry.bytes;
        const sha256: unknown = entry.sha256;

        if (
          !validPersistedScopeBytes(bytes) ||
          bytes > MAX_RUNTIME_PACKAGE_RESOURCE_BYTES ||
          !isStringValue(sha256) ||
          !sourceHash.test(sha256)
        )
          return false;
        totalBytes += bytes;

        return totalBytes <= 64 * 1024 * 1024;
      }) && snapshot.digest === canonicalJsonDigest({ schema: snapshot.schema, entries: snapshot.entries }),
      'runtime endpoint entries or digest are invalid',
    );
  }

  const paths = canonicalPaths([...new Set([...before.entries, ...after.entries].map((entry) => entry.path))]);

  const expand = (snapshot: ScopedSourceSnapshot): ScopedSourceSnapshot => {
    const entriesByPath = new Map(snapshot.entries.map((entry) => [entry.path, entry]));

    const entries = paths.map(
      (relative) =>
        entriesByPath.get(relative) ?? Object.freeze({ path: relative, exists: false, bytes: null, sha256: null }),
    );

    const body = { schema: snapshot.schema, entries };

    return { ...body, digest: canonicalJsonDigest(body) };
  };

  return compareScopedSourceSnapshots(expand(before), expand(after));
}

/** Source-byte targets only; generated outputs stay in the verified complete runtime snapshots. */
export function runtimeEndpointSourceTargets(
  bundlePath: string,
  before: ScopedSourceSnapshot,
  target: ScopedSourceSnapshot,
  installed: ScopedSourceSnapshot,
): readonly ScopedSourceEntry[] {
  canonicalPaths([bundlePath]);
  requireSnapshot(
    target.digest === installed.digest && compareRuntimeEndpointSnapshots(target, installed).length === 0,
    'runtime target differs from the installed package',
  );

  const changes = compareRuntimeEndpointSnapshots(before, target),
    generated = new Set(expectedJavascriptFiles.map((relative: string) => `${bundlePath}/dist/src/${relative}`)),
    entries = new Map(target.entries.map((entry) => [entry.path, entry])),
    targets = new Map<string, ScopedSourceEntry>();

  const sourceSchemaPrefix = `${bundlePath}/schemas/`,
    copiedSchemaPrefix = `${bundlePath}/dist/schemas/`;

  for (const entry of target.entries) {
    if (!entry.exists || (!entry.path.startsWith(sourceSchemaPrefix) && !entry.path.startsWith(copiedSchemaPrefix)))
      continue;

    const copied = entry.path.startsWith(copiedSchemaPrefix),
      name = entry.path.slice(copied ? copiedSchemaPrefix.length : sourceSchemaPrefix.length),
      counterpart = entries.get(`${copied ? sourceSchemaPrefix : copiedSchemaPrefix}${name}`);

    requireSnapshot(
      !name.includes('/') &&
        name.endsWith('.schema.json') &&
        counterpart?.exists &&
        counterpart.bytes === entry.bytes &&
        counterpart.sha256 === entry.sha256,
      'copied schema target does not match its maintained Source pair',
    );
  }

  for (const change of changes) {
    requireSnapshot(change.path.startsWith(`${bundlePath}/`), 'runtime path differs from the package identity');

    if (generated.has(change.path)) {
      requireSnapshot(change.after.exists, 'required generated runtime export is absent');
      continue;
    }

    const copiedPrefix = `${bundlePath}/dist/schemas/`;

    if (change.path.startsWith(copiedPrefix)) {
      const name = change.path.slice(copiedPrefix.length),
        sourcePath = `${bundlePath}/schemas/${name}`;

      requireSnapshot(!name.includes('/') && name.endsWith('.schema.json'), 'copied schema path is not maintained');
      const source = entries.get(sourcePath);

      if (!change.after.exists) {
        requireSnapshot(!source || !source.exists, 'copied schema removal differs from its maintained Source');
        targets.set(sourcePath, Object.freeze({ path: sourcePath, exists: false, bytes: null, sha256: null }));
      } else {
        requireSnapshot(
          source?.exists && source.bytes === change.after.bytes && source.sha256 === change.after.sha256,
          'copied schema bytes differ from the maintained Source',
        );
        targets.set(sourcePath, source);
      }

      continue;
    }

    requireSnapshot(
      !change.path.startsWith(`${bundlePath}/dist/`),
      'runtime output is outside the maintained generated inventory',
    );
    targets.set(change.path, change.after);
  }

  return Object.freeze(
    [...targets.values()].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)),
  );
}

/** Re-read declared task files through the Host-validated current TaskSource binding. */
export function snapshotAdmittedTaskSources(input: {
  readonly store: Pick<HostStateStore, 'snapshotCurrentTaskSourceSources'>;
  readonly host: HostStateSnapshot;
  readonly canonicalHostRoot: string;
  readonly paths: readonly string[];
  readonly attempt: number;
}): ScopedSourceSnapshot {
  const work = input.host.work;
  requireSnapshot(
    work !== null && work !== undefined && work.lease !== null,
    'current Host lease is required for task source files',
  );

  const identity: WorkIdentity = {
    repository_id: work.binding.repository_id,
    project_ids: work.binding.project_ids,
    integrations_digest: work.binding.integrations_digest,
    work_id: work.binding.lifecycle_work_id,
  };

  try {
    return input.store.snapshotCurrentTaskSourceSources(identity, work.lease.thread_id, input.paths, input.attempt);
  } catch (error) {
    if (error instanceof Error && error.message === 'task source snapshot requires a configured canonical Host root')
      return snapshotDeclaredSources(requireSafeRepositoryAccess(input.canonicalHostRoot), input.paths);
    throw error;
  }
}

function requireSnapshot(condition: {} | null | undefined, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function canonicalPaths(paths: readonly string[]): readonly string[] {
  requireSnapshot(
    Boolean(Array.isArray(paths)) && paths.length > 0 && paths.length <= 512,
    'scoped source paths must be a nonempty bounded list',
  );
  const result = [...paths].sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  requireSnapshot(
    result.every(
      (value) =>
        isStringValue(value) &&
        value.length > 0 &&
        value.length <= 512 &&
        !value.includes('\\') &&
        !value.startsWith('/') &&
        !value.endsWith('/') &&
        !/^[A-Za-z]:/.test(value) &&
        !Array.from(value).some((character) => character.charCodeAt(0) < 32) &&
        value.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
    ),
    'scoped source path is not canonical repository-relative',
  );
  requireSnapshot(new Set(result).size === result.length, 'scoped source paths contain duplicates');

  return result;
}

function readScopedSourceBytes(reader: SourceReader, relativePath: string, remainingBytes: number): Buffer | null {
  const stableRead = reader.readStableBytes;
  let first: Buffer | null;

  if (stableRead !== undefined) first = stableRead.call(reader, relativePath, 'scoped source stable read');
  else if (reader.fileExists(relativePath, 'scoped source existence'))
    first = reader.readBytes(relativePath, 'scoped source first read');
  else {
    requireSnapshot(
      !reader.fileExists(relativePath, 'scoped source stable absence'),
      'scoped source appeared during snapshot',
    );

    return null;
  }

  if (first === null) return null;
  requireSnapshot(
    Buffer.isBuffer(first) && first.length <= MAX_RUNTIME_PACKAGE_RESOURCE_BYTES,
    'scoped source exceeds per-file byte limit',
  );
  requireSnapshot(first.length <= remainingBytes, 'scoped source exceeds total byte limit');

  if (stableRead === undefined) {
    const captured = Buffer.from(first);
    requireSnapshot(
      reader.fileExists(relativePath, 'scoped source second existence'),
      'scoped source disappeared during snapshot',
    );
    const second = reader.readBytes(relativePath, 'scoped source second read');
    requireSnapshot(captured.equals(second), 'scoped source changed during snapshot');

    return captured;
  }

  return first;
}

/** Cooperative evidence read. It never prevents a human or native tool from editing a file. */
export function snapshotDeclaredSources(reader: SourceReader, paths: readonly string[]): IssuedScopedSourceSnapshot {
  const entries: IssuedScopedSourceEntry[] = [];
  let totalBytes = 0;

  for (const relativePath of canonicalPaths(paths)) {
    const bytes = readScopedSourceBytes(reader, relativePath, 64 * 1024 * 1024 - totalBytes);

    if (bytes === null) {
      entries.push(Object.freeze({ path: relativePath, exists: false, bytes: null, sha256: null }));
      continue;
    }

    totalBytes += bytes.length;
    entries.push(
      Object.freeze({
        path: relativePath,
        exists: true,
        bytes: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      }),
    );
  }

  const body = { schema: 'ScopedSourceSnapshot/v1' as const, entries: Object.freeze(entries) };

  return Object.freeze({ ...body, digest: canonicalJsonDigest(body) });
}

export function compareScopedSourceSnapshots(
  before: ScopedSourceSnapshot,
  after: ScopedSourceSnapshot,
): readonly ScopedSourceChange[] {
  requireSnapshot(
    before.schema === 'ScopedSourceSnapshot/v1' &&
      after.schema === 'ScopedSourceSnapshot/v1' &&
      before.digest === canonicalJsonDigest({ schema: before.schema, entries: before.entries }) &&
      after.digest === canonicalJsonDigest({ schema: after.schema, entries: after.entries }) &&
      before.entries.length === after.entries.length &&
      before.entries.every((entry, index) => entry.path === after.entries[index]?.path),
    'scoped source snapshots have different scope or invalid digest',
  );

  return Object.freeze(
    before.entries.flatMap((entry, index) => {
      const next = after.entries[index]!;

      if (entry.exists === next.exists && entry.sha256 === next.sha256 && entry.bytes === next.bytes) return [];

      return [
        Object.freeze({
          path: entry.path,
          kind: !entry.exists ? ('appeared' as const) : !next.exists ? ('disappeared' as const) : ('changed' as const),
          before: entry,
          after: next,
        }),
      ];
    }),
  );
}
