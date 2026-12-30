import { z } from 'zod';
import { isRecord } from './run-request-fields.ts';
import { createHash, randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import {
  closeSync,
  constants as fileConstants,
  existsSync,
  fsyncSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  opendirSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import type { BigIntStats } from 'node:fs';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { ownedTempWorkspace, type OwnedTempWorkspace } from '../tooling/owned-staging.ts';
import {
  finishWorkspaceDatabaseClose,
  withWorkspaceDatabaseClose,
  withWorkspaceDatabaseCloseAsync,
} from '../src/config/workspace-database-raw.js';
import {
  excluded,
  finiteReleaseIdentityNumber,
  parseReleaseFileId,
  releaseStatIdentity as sourceIdentity,
  type ReleaseFileIdentity as SourceIdentity,
  isUnknownArray,
  observeReleasePath,
  parseReleasePackMetadata,
  parseReleaseVersion,
  readBoundedReleaseDescriptor,
  readReleaseBytes,
  readReleaseFileBytes,
  releaseDirectory,
  releaseDigest,
  releaseJSON,
  releasePath,
  releaseRelative,
  releaseRootDefault,
  requireRelease,
  sameReleaseFileImage,
  scratch,
} from '../src/config/local-release-artifacts-boundary.ts';
import { isFunctionValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { SHA256_HEX } from '../src/contracts/check-primitives.ts';

type ReleaseStatus =
  | 'awaiting_assurance'
  | 'running'
  | 'qualified'
  | 'packing'
  | 'packed'
  | 'installing'
  | 'successful'
  | 'failed';

export type InstallBasis =
  | {
      schema: 'VidaReleaseInstallBasis/v1';
      mode: 'ordinary';
      operation_id: string;
      admission_sha256: string;
      candidate_sha256: string;
      digest: string;
    }
  | {
      schema: 'VidaReleaseInstallBasis/v1';
      mode: 'publication';
      operation_id: string;
      intent_sha256: string;
      formation_digest: string;
      digest: string;
    };

export type ReleaseState = Record<string, unknown> & {
  schema: 'VidaLocalReleaseState/v1';
  operation_id: string;
  version: string;
  status: ReleaseStatus;
  install_basis?: InstallBasis;
};

type ReleaseSourceInput = { path: string; sha256: string };

type SourceDirectoryIdentity = { path: string; identity: SourceIdentity };

export type SourceObservation =
  | (ReleaseSourceInput & { identity: SourceIdentity; kind?: never })
  | (SourceDirectoryIdentity & { kind: 'directory' });

type SourceNodeMarker = { path: string };

type RepairSourcePass = object & { readonly __repairSourcePass: never };

type RepairSourceState = {
  root: string | null;
  rootInput: string | null;
  rootIdentity: SourceIdentity | null;
  physicalNodes: Set<string | SourceNodeMarker>;
  nodePaths: Map<string, string | SourceNodeMarker>;
  paths: Map<string, { entries: ReleaseSourceInput[]; observations: SourceObservation[] }>;
};

type ReleaseSourceBinding = {
  source_binding: string;
  entries: ReleaseSourceInput[];
  observations?: SourceObservation[];
};

const committedSourceBrand = Symbol('committed release Source');

export type BoundCommittedReleaseSource = Readonly<{
  [committedSourceBrand]: true;
  sourceRoot: string;
  matchesSource(): boolean;
  readBinding(): Readonly<{ source_binding: string; entries: readonly Readonly<ReleaseSourceInput>[] }>;
}>;

const committedReleaseEvidenceBrand = Symbol('committed release evidence');

export type CommittedReleaseEvidence = Readonly<{
  [committedReleaseEvidenceBrand]: true;
  repositoryRoot: string;
  source_binding: string;
  linuxInstallerSha256: string | undefined;
  readManifest(): Buffer;
}>;

type PackedMetadataEntry = { files: Array<{ path: unknown }> };

type ArchiveMetadataEntry = {
  name: unknown;
  version: unknown;
  filename: unknown;
  integrity: unknown;
  files: Array<{ path: unknown }>;
};

type SqliteConnection = import('bun:sqlite').Database | import('node:sqlite').DatabaseSync;

export const releaseIdPattern = /^[a-z0-9][a-z0-9-]{0,95}$/;

const releaseFileIdentity = z.transform((value): SourceIdentity => {
  requireRelease(isUnknownArray(value) && value.length === 5, 'release file identity invalid');

  return [
    parseReleaseFileId(value[0]),
    parseReleaseFileId(value[1]),
    finiteReleaseIdentityNumber(value[2]),
    finiteReleaseIdentityNumber(value[3]),
    finiteReleaseIdentityNumber(value[4]),
  ];
});

export function parseReleaseFileIdentity(value: z.input<typeof releaseFileIdentity>): SourceIdentity {
  return releaseFileIdentity.parse(value);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- I/O boundary parser; the owning schema gates each field inside.
export function parseReleaseSourceObservation(value: unknown): SourceObservation {
  requireRelease(isRecord(value), 'release Source observation invalid');
  const observedPath = releaseRelative(value.path);
  const identity = parseReleaseFileIdentity(value.identity);

  if (value.kind === 'directory') {
    requireRelease(
      Object.keys(value).sort().join() === ['path', 'identity', 'kind'].sort().join(),
      'release Source directory fields differ',
    );

    return { path: observedPath, kind: 'directory', identity };
  }

  requireRelease(
    Object.keys(value).sort().join() === ['path', 'identity', 'sha256'].sort().join() &&
      isStringValue(value.sha256) &&
      SHA256_HEX.test(value.sha256),
    'release Source file fields differ',
  );

  return { path: observedPath, sha256: value.sha256, identity };
}

export function releaseJournalFile(root: string, operation: string): string {
  requireRelease(releaseIdPattern.test(operation), 'operation invalid');

  return releasePath(root, '.agent/work/agent-local-release/' + operation + '/release.json', true);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- I/O boundary parser; the owning schema gates each field inside.
export function parseReleaseState(value: unknown): ReleaseState {
  requireRelease(isReleaseState(value), 'current state invalid');

  return value;
}

function hasValidLaunchSourceStatus(value: { status?: unknown; launch_source_status?: unknown }): boolean {
  return (
    !Object.hasOwn(value, 'launch_source_status') ||
    (value.status === 'running' && isPreparedReleaseSourceStatus(value.launch_source_status))
  );
}

function isReleaseState(value: unknown): value is ReleaseState {
  const allowed = new Set([
    'schema',
    'operation_id',
    'version',
    'status',
    'launch_source_status',
    'install_basis',
    'pid',
    'elapsed_ms',
    'source_binding',
    'pack_metadata',
    'tarball_sha256',
    'install_started',
    'installed_root',
    'prefix',
    'path_command',
    'completed_at',
    'error',
  ]);

  return (
    isRecord(value) &&
    value.schema === 'VidaLocalReleaseState/v1' &&
    isStringValue(value.operation_id) &&
    releaseIdPattern.test(value.operation_id) &&
    parseReleaseVersion(value.version) !== null &&
    isReleaseStatus(value.status) &&
    hasValidLaunchSourceStatus(value) &&
    (!Object.hasOwn(value, 'install_basis') || isInstallBasis(value.install_basis, value.operation_id)) &&
    Object.keys(value).every((key) => allowed.has(key))
  );
}

function isInstallBasis(value: unknown, operation: string): value is InstallBasis {
  if (
    !isRecord(value) ||
    value.schema !== 'VidaReleaseInstallBasis/v1' ||
    value.operation_id !== operation ||
    (value.mode !== 'ordinary' && value.mode !== 'publication')
  )
    return false;

  const fields =
    value.mode === 'ordinary' ? ['admission_sha256', 'candidate_sha256'] : ['intent_sha256', 'formation_digest'];

  if (
    !qualificationKeys(value, ['schema', 'mode', 'operation_id', ...fields, 'digest']) ||
    !fields.every((field) => qualificationHash(value[field])) ||
    !qualificationHash(value.digest)
  )
    return false;
  const { digest, ...body } = value;

  return digest === releaseDigest(releaseJSON(body));
}

export function isPreparedReleaseSourceStatus(
  value: unknown,
): value is 'awaiting_assurance' | 'qualified' | 'packing' | 'installing' {
  return value === 'awaiting_assurance' || value === 'qualified' || value === 'packing' || value === 'installing';
}

function isReleaseStatus(value: unknown): value is ReleaseStatus {
  return (
    isStringValue(value) &&
    ['awaiting_assurance', 'running', 'qualified', 'packing', 'packed', 'installing', 'successful', 'failed'].includes(
      value,
    )
  );
}

export function decodeReleaseStateBytes(bytes: Uint8Array): ReleaseState {
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const value: unknown = JSON.parse(text);

  return parseReleaseState(value);
}

export function releaseState(file: string): ReleaseState {
  return decodeReleaseStateBytes(readReleaseFileBytes(file, 8 * 1024 * 1024, () => lstatSync(file, { bigint: true })));
}

function existingInstallBasis(file: string): InstallBasis | undefined {
  if (
    path.basename(file) !== 'release.json' ||
    path.basename(path.dirname(path.dirname(file))) !== 'agent-local-release' ||
    !existsSync(file)
  )
    return undefined;

  return releaseState(file).install_basis;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- blocked by retained ReleaseState index cascade; read-only producers pass ReleaseState-shaped records (tooling/agent/release-local.ts, release-ci-evidence.ts).
export function saveReleaseState(file: string, value: unknown): void {
  const basis = existingInstallBasis(file);

  function prepareImage(): string | undefined {
    if (!basis) return undefined;

    const diagnostic = 'install basis changed; preserve UNKNOWN';
    const expected = releaseJSON(basis);
    requireRelease(
      isRecord(value) && value.operation_id === basis.operation_id && releaseJSON(value.install_basis) === expected,
      diagnostic,
    );

    const image = releaseJSON(value);
    const persisted = decodeReleaseStateBytes(Buffer.from(image));
    requireRelease(
      Object.hasOwn(persisted, 'operation_id') &&
        Object.hasOwn(persisted, 'install_basis') &&
        releaseJSON(persisted.install_basis) === expected,
      diagnostic,
    );

    return image;
  }

  const checked = prepareImage();
  const temporary = file + '.' + randomUUID() + '.tmp';
  const descriptor = openSync(temporary, 'wx', 0o600);
  withWorkspaceDatabaseClose(
    descriptor,
    () => {
      writeFileSync(descriptor, checked ?? releaseJSON(value));
      fsyncSync(descriptor);
    },
    closeSync,
    'Release state save and descriptor close both failed',
  );
  renameSync(temporary, file);
}

function sqlite(file: string, timeout: number): SqliteConnection {
  const require = createRequire(import.meta.url);

  if (process.versions.bun) {
    const loaded: unknown = require('bun:sqlite');
    requireRelease(isBunSqliteModule(loaded), 'Bun SQLite module unavailable');
    const { Database } = loaded;
    const connection = new Database(file, { create: true, strict: true });
    connection.exec('PRAGMA busy_timeout=' + timeout);

    return connection;
  }

  const loaded: unknown = require('node:sqlite');
  requireRelease(isNodeSqliteModule(loaded), 'Node SQLite module unavailable');
  const { DatabaseSync } = loaded;

  return new DatabaseSync(file, { timeout });
}

function isBunSqliteModule(value: unknown): value is typeof import('bun:sqlite') {
  return isRecord(value) && isFunctionValue(value.Database);
}

function isNodeSqliteModule(value: unknown): value is typeof import('node:sqlite') {
  return isRecord(value) && isFunctionValue(value.DatabaseSync);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- catch-boundary predicate; read-only producers pass arbitrary caught values (null/string/Error/record union), so no named type fits.
export function isSqliteBusy(error: unknown): boolean {
  return (
    error !== null &&
    isObjectValue(error) &&
    (('errcode' in error && error.errcode === 5) || ('code' in error && error.code === 'SQLITE_BUSY'))
  );
}

function openMutex(root: string, relative: string, timeout: number, busyIsNull = false): SqliteConnection | null {
  releaseDirectory(root, path.posix.dirname(relative));
  const connection = sqlite(releasePath(root, relative, true), timeout);

  try {
    connection.exec('BEGIN IMMEDIATE');

    return connection;
  } catch (error) {
    connection.close();

    if (busyIsNull && isSqliteBusy(error)) return null;
    throw error;
  }
}

export function operationMutex(root: string, operation: string): SqliteConnection | null {
  requireRelease(releaseIdPattern.test(operation), 'operation invalid');

  return openMutex(root, '.agent/work/agent-local-release/' + operation + '/worker.sqlite', 0, true);
}

export function admissionMutex(root: string, allowPreparation = false): SqliteConnection {
  const connection = openMutex(root, '.agent/work/agent-local-release/admission.sqlite', 1000);
  requireRelease(connection, 'admission mutex unavailable');

  try {
    if (!allowPreparation) assertPreparationSettled(root);

    return connection;
  } catch (error) {
    connection.close();
    throw error;
  }
}

function assertPreparationSettled(root: string): void {
  requireRelease(
    !existsSync(releasePath(root, '.agent/work/agent-local-release/preparation.json', true)),
    'preparation pending; resume release preparation before another operation',
  );
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null && (isObjectValue(value) || isFunctionValue(value)) && 'then' in value && isFunctionValue(value.then)
  );
}

export async function withReleaseAdmission<T>(root: string, action: () => T, allowPreparation = false): Promise<T> {
  const connection = admissionMutex(root, allowPreparation);
  let open = true;

  try {
    const result = action();
    requireRelease(!isThenable(result), 'admission action must be synchronous and bounded');
    connection.exec('COMMIT');
    open = false;

    return result;
  } finally {
    try {
      if (open) connection.exec('ROLLBACK');
    } finally {
      connection.close();
    }
  }
}

/** Repair publication only. Expensive extraction/copies happen before this lock pair. */
export async function withReleaseRepairLocks<T>(
  root: string,
  operation: string,
  action: () => T | Promise<T>,
): Promise<T> {
  const admission = admissionMutex(root);

  return withWorkspaceDatabaseCloseAsync(
    admission,
    async () => {
      const worker = operationMutex(root, operation);
      requireRelease(worker, 'operation busy');

      return withWorkspaceDatabaseCloseAsync(
        worker,
        action,
        (database) => database.close(),
        'release repair worker close failed',
      );
    },
    (database) => database.close(),
    'release repair admission close failed',
  );
}

function isPackedMetadata(value: unknown): value is [PackedMetadataEntry] {
  return (
    isUnknownArray(value) &&
    value.length === 1 &&
    isRecord(value[0]) &&
    isUnknownArray(value[0].files) &&
    value[0].files.every((file) => isRecord(file) && 'path' in file)
  );
}

function isArchiveMetadata(value: unknown): value is [ArchiveMetadataEntry] {
  if (!isUnknownArray(value) || value.length !== 1) return false;
  const entry = value[0];

  if (!isRecord(entry)) return false;

  if (!['name', 'version', 'filename', 'integrity', 'files'].every((key) => key in entry)) return false;

  if (!isUnknownArray(entry.files)) return false;

  return entry.files.every((file) => isRecord(file) && 'path' in file);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- file-private guard; read-only producer passes ReleaseState.pack_metadata (index-signature unknown), so callers cannot pre-parse.
export function packedDistribution(metadata: unknown): 'native' | 'npm' {
  requireRelease(isPackedMetadata(metadata), 'exact metadata missing');
  const paths = metadata[0].files.map((file) => releaseRelative(file.path));
  requireRelease(new Set(paths).size === paths.length, 'ambiguous file set');

  return paths.some((file) => file.startsWith('dist/standalone/')) ? 'native' : 'npm';
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- file-private guard; producers pass readSelectedTarball passthrough and parseReleasePackMetadata [ReleasePackEntry].
function assertReleaseArchiveIntegrity(metadata: unknown, bytes: Uint8Array): void {
  requireRelease(isArchiveMetadata(metadata), 'exact one archive required');
  requireRelease(
    metadata[0].integrity === 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
    'archive integrity differs',
  );
}

export function readSelectedTarball(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- file-private guard; producers include selectedTarball passthrough and native [PackEntry] lacking name/version/integrity.
  metadata: unknown,
  folder: string,
  version: string,
  { root, limit }: { root: string; limit: number } = { root: folder, limit: 512 * 1024 * 1024 },
) {
  requireRelease(isArchiveMetadata(metadata), 'exact one archive required');
  const item = metadata[0];
  requireRelease(
    item.name === 'vida-agent' &&
      item.version === version &&
      isStringValue(item.filename) &&
      path.basename(item.filename) === item.filename &&
      parseReleaseVersion(version) !== null &&
      item.filename === 'vida-agent-' + version + '.tgz' &&
      isUnknownArray(item.files) &&
      item.files.length > 0,
    'archive identity differs',
  );

  for (const file of item.files) releaseRelative(file.path);
  requireRelease(path.isAbsolute(folder), 'absolute root required');
  const relative = path.relative(root, path.join(folder, item.filename)).split(path.sep).join('/');
  const file = releasePath(root, relative);
  const bytes = readReleaseFileBytes(file, limit, () => observeReleasePath(root, relative).stat);
  assertReleaseArchiveIntegrity(metadata, bytes);

  return { path: file, bytes };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- passthrough to readSelectedTarball; read-only producers pass native [PackEntry] lacking name/version/integrity.
export function selectedTarball(metadata: unknown, folder: string, version: string): string {
  return readSelectedTarball(metadata, folder, version).path;
}

/**
 */

const repairSourcePasses = new WeakMap<RepairSourcePass, RepairSourceState>();
const repairSourceNodeLimit = 8192;

function registerRepairSourceNode(state: RepairSourceState, relative: string, file: string, stat: BigIntStats): void {
  releaseRelative(relative);
  requireRelease(!stat.isSymbolicLink(), 'linked source');
  requireRelease(stat.isFile() ? stat.nlink === 1n : stat.isDirectory(), 'source is not regular');

  const physicalKey =
    process.platform === 'win32'
      ? path.resolve(file).toLowerCase()
      : stat.ino !== 0n
        ? JSON.stringify([String(stat.dev), String(stat.ino)])
        : path.resolve(file);

  const previous = state.nodePaths.get(relative);

  if (previous !== undefined) {
    if (previous === physicalKey) return;
    requireRelease(isObjectValue(previous), 'Source changed during scan');
    state.physicalNodes.delete(previous);

    if (!state.physicalNodes.has(physicalKey)) state.physicalNodes.add(physicalKey);
    state.nodePaths.set(relative, physicalKey);

    return;
  }

  if (state.physicalNodes.has(physicalKey)) {
    state.nodePaths.set(relative, physicalKey);

    return;
  }

  requireRelease(state.physicalNodes.size < repairSourceNodeLimit, 'Source enumeration exceeds bounded inventory');
  state.physicalNodes.add(physicalKey);
  state.nodePaths.set(relative, physicalKey);
}

function verifySourceDirectories(directories: readonly SourceDirectoryIdentity[]): void {
  for (const expected of directories) {
    const current = lstatSync(expected.path, { bigint: true });
    requireRelease(!current.isSymbolicLink() && current.isDirectory(), 'linked source');
    requireRelease(
      releaseJSON(sourceIdentity(current)) === releaseJSON(expected.identity),
      'Source directory changed during scan',
    );
  }
}

function isRepairSourcePass(value: unknown): value is RepairSourcePass {
  return isObjectValue(value) && value !== null && '__repairSourcePass' in value;
}

export function createRepairSourcePass(): RepairSourcePass {
  // Mirrors local-release-artifacts.ts: the phantom brands this frozen empty WeakMap key.
  const branded: Record<string, unknown> = {};

  Object.defineProperty(branded, '__repairSourcePass', {
    value: undefined,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  const frozenHolder: unknown = Object.freeze(branded);

  if (!isRepairSourcePass(frozenHolder)) throw new Error('Repair Source pass brand could not be applied.');
  const pass = frozenHolder;
  repairSourcePasses.set(pass, {
    root: null,
    rootInput: null,
    rootIdentity: null,
    physicalNodes: new Set(),
    nodePaths: new Map(),
    paths: new Map(),
  });

  return pass;
}

export function registerRepairSourcePath(pass: RepairSourcePass, relative: string): void {
  const state = repairSourcePasses.get(pass);
  requireRelease(state, 'invalid repair Source enumeration pass');

  const normalized = releaseRelative(relative),
    key = path.posix.normalize(normalized);

  if (state.nodePaths.has(key)) return;
  requireRelease(
    state.physicalNodes.size < repairSourceNodeLimit,
    'native evidence dependency closure exceeds bounded inventory',
  );
  const marker = { path: key };
  state.physicalNodes.add(marker);
  state.nodePaths.set(key, marker);
}

function repairSourceRoot(root: string, state: RepairSourceState) {
  const inputRoot = path.resolve(root);

  if (!state.root) {
    const physicalRoot = realpathSync(root);
    const rootStat = lstatSync(physicalRoot, { bigint: true });
    requireRelease(!rootStat.isSymbolicLink() && rootStat.isDirectory(), 'linked source');
    state.root = physicalRoot;
    state.rootInput = inputRoot;
    state.rootIdentity = sourceIdentity(rootStat);
  }

  requireRelease(state.rootInput === inputRoot, 'repair Source enumeration root changed');
  requireRelease(state.rootIdentity !== null, 'repair Source root identity is missing');

  return { physicalRoot: state.root, rootIdentity: state.rootIdentity };
}

function repairSourceAncestors(physicalRoot: string, rootIdentity: SourceIdentity, key: string) {
  const result = [{ path: physicalRoot, identity: rootIdentity }];
  let current = physicalRoot;

  for (const part of key.split('/').slice(0, -1)) {
    current = path.join(current, part);
    const info = lstatSync(current, { bigint: true });
    requireRelease(!info.isSymbolicLink() && info.isDirectory(), 'linked source');
    result.push({ path: current, identity: sourceIdentity(info) });
  }

  return result;
}

function repairSourceChildren(state: RepairSourceState, physicalRoot: string, key: string, file: string) {
  const directory = opendirSync(file);
  const children: { name: string; child: string; info: BigIntStats }[] = [];

  try {
    while (true) {
      const entry = directory.readSync();

      if (!entry) break;

      const name = entry.name,
        child = key + '/' + name;

      const childFile = path.join(physicalRoot, ...child.split('/')),
        info = lstatSync(childFile, { bigint: true });

      requireRelease(!info.isSymbolicLink(), 'linked source');

      if (info.isDirectory() && (excluded.has(name) || scratch.has(child))) continue;
      registerRepairSourceNode(state, child, childFile, info);
      children.push({ name, child, info });
    }
  } finally {
    directory.closeSync();
  }

  return children;
}

function releaseSourceInputsForRepair(
  root: string,
  relative: string,
  observations: SourceObservation[] | undefined,
  pass: RepairSourcePass,
  suppliedStat?: BigIntStats,
  suppliedAncestors?: readonly SourceDirectoryIdentity[],
): ReleaseSourceInput[] {
  const state = repairSourcePasses.get(pass);
  requireRelease(state, 'invalid repair Source enumeration pass');

  const key = releaseRelative(relative);
  const { physicalRoot, rootIdentity } = repairSourceRoot(root, state);

  const cached = state.paths.get(key);

  if (cached) {
    observations?.push(...cached.observations);

    return cached.entries.slice();
  }

  const file = suppliedStat ? path.join(physicalRoot, ...key.split('/')) : releasePath(root, key),
    stat = suppliedStat ?? lstatSync(file, { bigint: true }),
    identity = sourceIdentity;

  const ancestors = suppliedAncestors ?? repairSourceAncestors(physicalRoot, rootIdentity, key);

  if (stat.isDirectory() && scratch.has(relative)) {
    state.paths.set(key, { entries: [], observations: [] });

    return [];
  }

  if (!suppliedStat) registerRepairSourceNode(state, key, file, stat);

  if (stat.isFile()) {
    verifySourceDirectories(ancestors);
    requireRelease(stat.nlink === 1n, 'linked or non-regular path');

    const before = identity(stat),
      sha256 = releaseDigest(readFileSync(file));

    requireRelease(
      releaseJSON(before) === releaseJSON(identity(lstatSync(file, { bigint: true }))),
      'Source changed during read',
    );
    verifySourceDirectories(ancestors);

    const entry = { path: relative, sha256 },
      observed = { path: relative, sha256, identity: before },
      result = { entries: [entry], observations: [observed] };

    state.paths.set(key, result);
    observations?.push(observed);

    return [entry];
  }

  requireRelease(stat.isDirectory(), 'source is not regular');
  const directoryChain = [...ancestors, { path: file, identity: identity(stat) }];
  verifySourceDirectories(directoryChain);
  const children = repairSourceChildren(state, physicalRoot, key, file);

  verifySourceDirectories(directoryChain);
  children.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0));
  const localObservations: SourceObservation[] = [];

  const result = children.flatMap(({ child, info }) =>
    releaseSourceInputsForRepair(root, child, localObservations, pass, info, directoryChain),
  );

  const before = identity(stat);
  const observed: SourceObservation = { path: relative, kind: 'directory', identity: before };
  verifySourceDirectories(directoryChain);
  requireRelease(
    releaseJSON(before) === releaseJSON(identity(lstatSync(file, { bigint: true }))),
    'Source directory changed during scan',
  );
  localObservations.push(observed);
  state.paths.set(key, { entries: result, observations: localObservations });
  observations?.push(...localObservations);

  return result.slice();
}

export function releaseSourceInputs(
  root: string,
  relative: string,
  observations?: SourceObservation[],
  repairPass?: RepairSourcePass,
): ReleaseSourceInput[] {
  if (repairPass) return releaseSourceInputsForRepair(root, relative, observations, repairPass);
  requireRelease(path.isAbsolute(root), 'absolute root required');
  const base = realpathSync(root);
  const rootInfo = lstatSync(base, { bigint: true });
  const verifyCanonicalRoot = root !== base || rootInfo.ino === 0n;

  function assertRoot(): void {
    const current = lstatSync(root, { bigint: true });
    requireRelease(!current.isSymbolicLink(), 'linked root');
    requireRelease(
      current.isDirectory() &&
        current.dev === rootInfo.dev &&
        current.ino === rootInfo.ino &&
        (!verifyCanonicalRoot || realpathSync(root) === base),
      'Source root changed during scan',
    );
  }

  function scan(
    name: string,
    parentPaths: readonly string[],
    file: string,
    excludeDirectory: boolean,
  ): ReleaseSourceInput[] {
    assertRoot();

    for (const parent of parentPaths) {
      const info = lstatSync(parent, { bigint: true, throwIfNoEntry: false });
      requireRelease(info, 'path missing');
      requireRelease(!info.isSymbolicLink() && info.isDirectory(), 'linked or non-regular path');
    }

    const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });
    requireRelease(stat, 'path missing');
    requireRelease(!stat.isSymbolicLink(), 'linked source');

    if (stat.isDirectory() && (excludeDirectory || scratch.has(name))) return [];
    releaseRelative(name);

    if (stat.isFile()) {
      requireRelease(stat.nlink === 1n, 'linked or non-regular path');
      const before = sourceIdentity(stat);
      const sha256 = releaseDigest(readFileSync(file));
      requireRelease(sameReleaseFileImage(stat, lstatSync(file, { bigint: true })), 'Source changed during read');
      observations?.push({ path: name, sha256, identity: before });

      return [{ path: name, sha256 }];
    }

    requireRelease(stat.isDirectory(), 'source is not regular');
    const parents = [...parentPaths, file];

    const result = readdirSync(file)
      .sort()
      .flatMap((child) => scan(name + '/' + child, parents, path.join(file, child), excluded.has(child)));

    if (observations) {
      const before = sourceIdentity(stat);
      verifySourceDirectories([{ path: file, identity: before }]);
      observations.push({ path: name, kind: 'directory', identity: before });
    }

    return result;
  }

  const parts = releaseRelative(relative).split('/');
  const parentPaths = parts.slice(0, -1).map((_, index) => path.join(base, ...parts.slice(0, index + 1)));
  const result = scan(relative, parentPaths, path.join(base, ...parts), false);
  assertRoot();
  requireRelease(realpathSync(root) === base, 'Source root changed during scan');

  return result;
}

const releaseSourceRoots = [
  { path: 'package.json', kind: 'file' },
  { path: 'agent-runtime.config.v1.yaml', kind: 'file' },
  { path: 'AGENT.sidecar.md', kind: 'file' },
  { path: 'packages/agent', kind: 'directory' },
  { path: 'packages/codex', kind: 'directory' },
  { path: 'tests/agent', kind: 'directory' },
  { path: 'tooling/agent', kind: 'directory' },
  { path: '.githooks', kind: 'directory' },
  { path: '.github/workflows/agent-native-delivery.yml', kind: 'file' },
] as const;

export function getReleaseSourceRoots() {
  return releaseSourceRoots.map((source) => ({ ...source }));
}

export function releaseSourceBinding(
  root = releaseRootDefault,
  withObservations = false,
  repairPass?: RepairSourcePass,
): ReleaseSourceBinding {
  const observations: SourceObservation[] | undefined = withObservations ? [] : undefined;

  const entries = releaseSourceRoots.flatMap(({ path: relative }) =>
    releaseSourceInputs(root, relative, observations, repairPass),
  );

  const result: ReleaseSourceBinding = {
    source_binding: releaseDigest(JSON.stringify(entries)),
    entries,
  };

  if (observations) Object.assign(result, { observations });

  return result;
}

const committedSourceSha = /^[0-9a-f]{40}$/;
const committedSourceByteLimit = 256 * 1024 * 1024;
const committedSourceEntryLimit = 65536;

function committedGitEnvironment(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};

  for (const [key, value] of Object.entries(process.env)) if (!/^GIT_/i.test(key)) env[key] = value;
  env.GIT_NO_LAZY_FETCH = '1';
  env.GIT_NO_REPLACE_OBJECTS = '1';
  env.GIT_OPTIONAL_LOCKS = '0';

  return env;
}

function committedGit(root: string, args: readonly string[], input?: Buffer, maxBuffer?: number): Buffer {
  const result = spawnSync('git', ['--no-replace-objects', '--literal-pathspecs', '-C', root, ...args], {
    windowsHide: true,
    encoding: 'buffer',
    input,
    env: committedGitEnvironment(),
    timeout: 60000,
    maxBuffer: maxBuffer ?? 32 * 1024 * 1024,
  });

  requireRelease(!result.error && result.signal === null && result.status === 0, 'committed Source Git reader failed');

  return Buffer.from(result.stdout);
}

type CommittedSourceEntry = { path: string; mode: '100644' | '100755'; oid: string };

export function assertCommittedReleaseAncestry(root: string, predecessor: string, successor: string): void {
  requireRelease(
    committedSourceSha.test(predecessor) && committedSourceSha.test(successor),
    'committed release ancestry requires exact commit SHAs',
  );

  try {
    committedGit(root, ['merge-base', '--is-ancestor', predecessor, successor]);
  } catch {
    throw new Error('Committed release Source does not descend from the selected predecessor.');
  }
}

function parseCommittedEntry(record: string): CommittedSourceEntry {
  const tab = record.indexOf('\t');
  requireRelease(tab > 0, 'committed Source tree record invalid');
  const metadata = record.slice(0, tab).split(' ');
  const file = record.slice(tab + 1);
  const modeValue: unknown = metadata[0];
  requireRelease(
    metadata.length === 3 &&
      metadata[1] === 'blob' &&
      (modeValue === '100644' || modeValue === '100755') &&
      isStringValue(metadata[2]) &&
      /^[0-9a-f]{40}$/.test(metadata[2]),
    'committed Source entry is not a regular blob',
  );
  const mode: '100644' | '100755' = modeValue === '100755' ? '100755' : '100644';

  return { path: file, mode, oid: metadata[2] };
}

function committedSourceEntries(root: string, commit: string, linuxInstaller: boolean): CommittedSourceEntry[] {
  const paths: string[] = releaseSourceRoots.map((source) => source.path);

  if (linuxInstaller) paths.push('install/install.sh');

  const listing = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    committedGit(root, ['ls-tree', '-r', '-z', '--full-tree', commit, '--', ...paths], undefined, 64 * 1024 * 1024),
  );

  const entries: CommittedSourceEntry[] = [];
  const spellings = new Map<string, string>();

  for (const record of listing.split('\0')) {
    if (!record) continue;
    const entry = parseCommittedEntry(record);
    const parts = releaseRelative(entry.path).split('/');
    let prefix = '';

    for (const part of parts) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const key = prefix.toUpperCase();
      const spelling = spellings.get(key);
      requireRelease(spelling === undefined || spelling === prefix, 'committed Source path has a case alias');
      spellings.set(key, prefix);
    }

    entries.push(entry);
  }

  requireRelease(entries.length <= committedSourceEntryLimit, 'committed Source inventory exceeds its bound');

  return entries;
}

function committedSourceBlobs(root: string, oids: readonly string[]): Map<string, Buffer> {
  const stream = committedGit(
    root,
    ['cat-file', '--batch'],
    Buffer.from(oids.map((oid) => oid + '\n').join('')),
    committedSourceByteLimit + 16 * 1024 * 1024,
  );

  const blobs = new Map<string, Buffer>();

  let offset = 0,
    total = 0;

  for (const oid of oids) {
    const end = stream.indexOf(10, offset);
    requireRelease(end >= offset, 'committed Source blob header is absent');
    const header = stream.subarray(offset, end).toString('ascii').split(' ');
    const size = Number(header[2]);
    requireRelease(
      header.length === 3 &&
        header[0] === oid &&
        header[1] === 'blob' &&
        isStringValue(header[2]) &&
        /^[0-9]+$/.test(header[2]) &&
        Number.isSafeInteger(size) &&
        size >= 0,
      'committed Source blob header differs',
    );
    offset = end + 1;
    total += size;
    requireRelease(
      total <= committedSourceByteLimit && offset + size < stream.length && stream[offset + size] === 10,
      'committed Source bytes exceed bound or stream is truncated',
    );
    blobs.set(oid, Buffer.from(stream.subarray(offset, offset + size)));
    offset += size + 1;
  }

  requireRelease(offset === stream.length, 'committed Source stream has extra data');

  return blobs;
}

type MaterializedSourcePath = {
  file: string;
  relative: string;
  stat: BigIntStats;
  children?: readonly string[];
};

function captureMaterializedSourcePaths(root: string): MaterializedSourcePath[] {
  const members: MaterializedSourcePath[] = [];

  function visit(file: string, relative: string): void {
    const stat = lstatSync(file, { bigint: true });
    requireRelease(
      !stat.isSymbolicLink() && (stat.isDirectory() || (stat.isFile() && stat.nlink === 1n)),
      'committed Source materialization contains an unsafe path',
    );

    if (stat.isDirectory()) {
      const children = readdirSync(file).sort();
      members.push({ file, relative, stat, children });

      for (const child of children) visit(path.join(file, child), relative ? relative + '/' + child : child);
    } else {
      members.push({ file, relative, stat });
    }
  }

  visit(root, '');

  return members;
}

function sameMaterializedSourceIdentity(expected: BigIntStats, current: BigIntStats | undefined): boolean {
  return (
    current !== undefined &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.mode === expected.mode &&
    current.nlink === expected.nlink &&
    current.size === expected.size &&
    current.mtimeNs === expected.mtimeNs &&
    current.ctimeNs === expected.ctimeNs
  );
}

function matchesMaterializedSourcePath(member: MaterializedSourcePath): boolean {
  return sameMaterializedSourceIdentity(member.stat, lstatSync(member.file, { bigint: true, throwIfNoEntry: false }));
}

function matchesMaterializedSourceFile(member: MaterializedSourcePath, sha256: string): boolean {
  const descriptor = openSync(
    member.file,
    fileConstants.O_RDONLY | (fileConstants.O_NOFOLLOW ?? 0) | (fileConstants.O_NONBLOCK ?? 0),
  );

  const sameDescriptor = () => sameMaterializedSourceIdentity(member.stat, fstatSync(descriptor, { bigint: true }));

  return withWorkspaceDatabaseClose(
    descriptor,
    () => {
      if (!sameDescriptor()) return false;
      const bytes = readBoundedReleaseDescriptor(descriptor, Number(member.stat.size));

      return releaseDigest(bytes) === sha256 && sameDescriptor() && matchesMaterializedSourcePath(member);
    },
    closeSync,
    'Committed Source member read and descriptor close both failed',
  );
}

function matchesMaterializedSourcePaths(
  members: readonly MaterializedSourcePath[],
  hashes: ReadonlyMap<string, string>,
): boolean {
  for (const member of members) {
    const hash = hashes.get(member.relative);

    if (hash !== undefined) {
      if (!matchesMaterializedSourceFile(member, hash)) return false;
    } else {
      if (!matchesMaterializedSourcePath(member)) return false;
      const children = member.children;

      if (!children) continue;
      const actual = readdirSync(member.file).sort();

      if (actual.length !== children.length || actual.some((name, index) => name !== children[index])) return false;
    }
  }

  return members.every((member) => !member.children || matchesMaterializedSourcePath(member));
}

function committedSourceDirectories(hashes: ReadonlyMap<string, string>): Map<string, Set<string>> {
  const directories = new Map<string, Set<string>>();

  for (const file of hashes.keys()) {
    let directory = '';

    for (const name of file.split('/')) {
      requireRelease(!hashes.has(directory), 'committed Source file/directory collision');
      let names = directories.get(directory);

      if (!names) directories.set(directory, (names = new Set()));
      names.add(name);
      directory = directory ? directory + '/' + name : name;
    }
  }

  return directories;
}

function committedInventoryBinding(
  directories: ReadonlyMap<string, ReadonlySet<string>>,
  hashes: ReadonlyMap<string, string>,
): ReleaseSourceBinding {
  const entries: ReleaseSourceInput[] = [];

  function append(relative: string): void {
    const sha256 = hashes.get(relative);

    if (sha256 !== undefined) {
      entries.push({ path: relative, sha256 });

      return;
    }

    const children = directories.get(relative);
    requireRelease(children, 'path missing');

    if (scratch.has(relative)) return;

    for (const name of [...children].sort()) {
      const child = relative + '/' + name;

      if (excluded.has(name) && directories.has(child)) continue;
      append(child);
    }
  }

  for (const { path: relative } of releaseSourceRoots) append(relative);

  return { source_binding: releaseDigest(JSON.stringify(entries)), entries };
}

function committedFileHashes(
  entries: readonly CommittedSourceEntry[],
  blobs: ReadonlyMap<string, Buffer>,
  sizes?: Map<string, bigint>,
) {
  const files = new Map<string, string>();
  const shared = blobs.size < entries.length ? new Map<string, string>() : undefined;

  for (const entry of entries) {
    const bytes = blobs.get(entry.oid);

    if (!bytes) return null;
    const digest = shared?.get(entry.oid) ?? releaseDigest(bytes);
    shared?.set(entry.oid, digest);
    files.set(entry.path, digest);
    sizes?.set(entry.path, BigInt(bytes.length));
  }

  return files;
}

function bindMaterializedSource(
  workspace: OwnedTempWorkspace,
  expected: string,
  entries: readonly CommittedSourceEntry[],
  blobs: ReadonlyMap<string, Buffer>,
): BoundCommittedReleaseSource | null {
  const members = captureMaterializedSourcePaths(workspace.dir);
  const root = members[0]?.stat;
  const owner = workspace.exactIdentity;

  if (!root?.isDirectory() || !owner || root.dev !== owner.dev || root.ino !== owner.ino) return null;

  const sizes = new Map<string, bigint>();
  const files = committedFileHashes(entries, blobs, sizes);

  if (!files) return null;
  const directories = committedSourceDirectories(files);

  if (
    members.length !== files.size + directories.size ||
    members.some((member) =>
      member.children ? !directories.has(member.relative) : sizes.get(member.relative) !== member.stat.size,
    )
  )
    return null;

  const binding = committedInventoryBinding(directories, files);
  const matchesSource = () => matchesMaterializedSourcePaths(members, files);

  if (binding.source_binding !== expected || !matchesSource()) return null;
  const sourceEntries = Object.freeze(binding.entries.map((entry) => Object.freeze(entry)));
  const snapshot = Object.freeze({ source_binding: binding.source_binding, entries: sourceEntries });

  return Object.freeze({
    [committedSourceBrand]: true as const,
    sourceRoot: workspace.dir,
    matchesSource,
    readBinding() {
      requireRelease(matchesSource(), 'committed Source changed');

      return snapshot;
    },
  });
}

function readCommittedReleaseTree(root: string, commit: string, linuxInstaller: boolean) {
  requireRelease(committedSourceSha.test(commit), 'committed Source selection must be a full commit SHA');
  requireRelease(path.isAbsolute(root), 'absolute root required');
  requireRelease(
    lstatSync(root).isDirectory() && !lstatSync(root).isSymbolicLink(),
    'committed Source root must be a real directory',
  );
  const base = realpathSync(root);

  const [top, resolved, ...extra] = committedGit(base, [
    'rev-parse',
    '--show-toplevel',
    '--verify',
    commit + '^{commit}',
  ])
    .toString('utf8')
    .trimEnd()
    .split(/\r?\n/);

  requireRelease(
    isStringValue(top) && path.isAbsolute(top) && extra.length === 0,
    'committed Source repository root differs',
  );
  const toplevel = path.resolve(top);
  requireRelease(
    process.platform === 'win32' ? toplevel.toLowerCase() === base.toLowerCase() : toplevel === base,
    'committed Source repository root differs',
  );
  requireRelease(resolved === commit, 'committed Source selection is not a commit');
  const entries = committedSourceEntries(base, commit, linuxInstaller);
  requireRelease(
    new Set(entries.map((entry) => entry.path)).size === entries.length,
    'committed Source has duplicate paths',
  );
  const blobs = committedSourceBlobs(base, [...new Set(entries.map((entry) => entry.oid))]);

  return { repositoryRoot: base, entries, blobs };
}

/** Read an exact committed package manifest for a proof that needs no executable Source tree. */
export function readCommittedReleaseEvidence(
  root: string,
  commit: string,
  {
    linuxInstaller = true,
    expectedSourceBinding,
  }: {
    linuxInstaller?: boolean;
    expectedSourceBinding?: string;
  } = {},
): CommittedReleaseEvidence {
  const { repositoryRoot, entries, blobs } = readCommittedReleaseTree(root, commit, linuxInstaller);

  const hashes = committedFileHashes(entries, blobs);
  requireRelease(hashes, 'committed Source blob is missing');

  const { source_binding } = committedInventoryBinding(committedSourceDirectories(hashes), hashes);
  requireRelease(
    expectedSourceBinding === undefined || source_binding === expectedSourceBinding,
    'native pair committed Source differs',
  );
  const manifestEntry = entries.find((entry) => entry.path === 'packages/agent/package.json');
  const manifest = manifestEntry && blobs.get(manifestEntry.oid);
  requireRelease(manifest && manifest.length <= 8 * 1024 * 1024, 'committed package manifest is missing or oversized');
  const installerEntry = entries.find((entry) => entry.path === 'install/install.sh');
  const installer = installerEntry && blobs.get(installerEntry.oid);

  return Object.freeze({
    [committedReleaseEvidenceBrand]: true as const,
    repositoryRoot,
    source_binding,
    linuxInstallerSha256: installer && installer.length <= 1024 * 1024 ? hashes.get('install/install.sh') : undefined,
    readManifest: () => Buffer.from(manifest),
  });
}

/**
 * Materialize the exact committed Source byte inventory for the maintained release
 * roots into an owned temporary tree. Callers that span asynchronous boundaries
 * must hold the result and call `release`; working-root WIP, CRLF normalization
 * and untracked files cannot become candidate inputs.
 */
export function materializeCommittedReleaseSource(
  root: string,
  commit: string,
  { linuxInstaller = false, expectedSourceBinding }: { linuxInstaller?: boolean; expectedSourceBinding?: string } = {},
) {
  const { entries, blobs } = readCommittedReleaseTree(root, commit, linuxInstaller);
  const workspace = ownedTempWorkspace('vida-committed-source-');
  const temporary = workspace.dir;

  const release = () => {
    const status = workspace.cleanup();
    requireRelease(
      status === 'removed' || status === 'missing',
      'committed Source cleanup ownership UNKNOWN: ' + temporary,
    );
  };

  try {
    for (const entry of entries) {
      const file = path.join(temporary, ...entry.path.split('/'));
      mkdirSync(path.dirname(file), { recursive: true });
      const bytes = blobs.get(entry.oid);
      requireRelease(bytes !== undefined, 'committed Source blob is missing');
      writeFileSync(file, bytes, { flag: 'wx', mode: entry.mode === '100755' ? 0o755 : 0o644 });
    }

    const boundSource =
      expectedSourceBinding === undefined
        ? undefined
        : bindMaterializedSource(workspace, expectedSourceBinding, entries, blobs);

    requireRelease(expectedSourceBinding === undefined || boundSource, 'native pair committed Source differs');

    return {
      sourceRoot: temporary,
      matchesSource: boundSource?.matchesSource,
      boundSource: boundSource ?? undefined,
      release,
    };
  } catch (error) {
    return finishWorkspaceDatabaseClose(
      workspace,
      { ok: false, error },
      release,
      'Committed Source materialization and cleanup failed.',
    );
  }
}

export function withCommittedReleaseSource<T>(root: string, commit: string, action: (sourceRoot: string) => T): T {
  const materialized = materializeCommittedReleaseSource(root, commit);

  return withWorkspaceDatabaseClose(
    materialized,
    () => action(materialized.sourceRoot),
    (source) => source.release(),
    'Committed Source operation and cleanup failed.',
  );
}

export function retargetStateRelative(operation: string): string {
  requireRelease(releaseIdPattern.test(operation), 'operation invalid');

  return '.agent/work/agent-local-release/' + operation + '/retarget/state.json';
}

function completedRetargetState(root: string, operation: string) {
  const state: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(readReleaseBytes(root, retargetStateRelative(operation))),
  );

  requireRelease(isRecord(state), 'retarget state must be an object');
  const { digest, ...body } = state;
  requireRelease(
    state.schema === 'VidaReleaseRetargetState/v1' &&
      state.operation_id === operation &&
      Object.keys(state).sort().join() ===
        ['schema', 'operation_id', 'plan_digest', 'phase', 'release_after_sha256', 'digest'].sort().join() &&
      state.phase === 'complete' &&
      digest === releaseDigest(releaseJSON(body)),
    'retarget repair active or invalid',
  );

  return state;
}

export function assertReleaseRetargetSettled(root: string, operation: string): void {
  const file = releasePath(root, retargetStateRelative(operation), true);
  const planFile = releasePath(root, '.agent/work/agent-local-release/' + operation + '/retarget/plan.json', true);

  if (!existsSync(file)) {
    requireRelease(!existsSync(planFile), 'retarget repair missing phase');

    return;
  }

  const state = completedRetargetState(root, operation);

  const plan: unknown = JSON.parse(
    new TextDecoder('utf-8', { fatal: true }).decode(
      readReleaseBytes(root, '.agent/work/agent-local-release/' + operation + '/retarget/plan.json'),
    ),
  );

  requireRelease(isRecord(plan) && isRecord(plan.release_after), 'retarget plan afterimage must be an object');
  const { digest: planDigest, ...planBody } = plan;
  requireRelease(
    plan.schema === 'VidaReleaseRetargetPlan/v1' &&
      plan.operation_id === operation &&
      planDigest === state.plan_digest &&
      planDigest === releaseDigest(releaseJSON(planBody)) &&
      state.release_after_sha256 === releaseDigest(releaseJSON(plan.release_after)),
    'retarget plan binding differs',
  );
  const current = releaseState(releaseJournalFile(root, operation));
  // A completed repair permits normal worker status/PID progress, while retaining its candidate binding.
  requireRelease(
    current.version === plan.version &&
      current.source_binding === plan.release_after.source_binding &&
      current.tarball_sha256 === plan.release_after.tarball_sha256 &&
      releaseJSON(current.pack_metadata) === releaseJSON(plan.release_after.pack_metadata),
    'retarget candidate binding changed',
  );
}

type PublicationQualificationRow = {
  target: 'bun-linux-x64' | 'bun-windows-x64';
  request_id: string;
  run_id: string;
  run_attempt: number;
  job_id: number;
  quality_job_id: number | null;
  artifact_id: string;
  manifest_sha256: string;
  result_sha256: string;
  archive_sha256: string;
  transport_sha256: string;
  native_result_sha256: string;
  provider_sha256: string;
  candidate_sha256: string;
  installer_sha256: string;
};

export type PublicationQualification = {
  schema: 'VidaPublicationQualification/v1';
  operation_id: string;
  version: string;
  source_commit: string;
  source_binding: string;
  formation_digest: string;
  intent_sha256: string;
  sdk_archive_sha256: string;
  sdk_receipt_sha256: string;
  publication: {
    run_id: string;
    run_attempt: number;
    job_id: number;
    artifact_id: number;
    transport_sha256: string;
    receipt_sha256: string;
    tag_sha: string;
    release_id: number;
    claim_sha256: string;
    assets_sha256: string;
    provider_sha256: string;
    workflow_sha256: string;
  };
  producers: PublicationQualificationRow[];
  digest: string;
};

function qualificationKeys<T>(value: T, fields: readonly string[]): value is T & Record<string, CanonicalJsonValue> {
  return isRecord(value) && releaseJSON(Object.keys(value).sort()) === releaseJSON([...fields].sort());
}

function qualificationHash(value: unknown): value is string {
  return isStringValue(value) && SHA256_HEX.test(value);
}

function qualificationNumber(value: unknown): value is number {
  return isNumberValue(value) && Number.isSafeInteger(value) && value > 0;
}

function qualificationProviderId(value: unknown): value is string {
  return isStringValue(value) && /^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value));
}

function qualificationFields<T>(
  value: T,
  expected: Record<string, unknown>,
): value is T & Record<string, CanonicalJsonValue> {
  return isRecord(value) && Object.entries(expected).every(([key, expectedValue]) => value[key] === expectedValue);
}

function qualificationRun(
  value: unknown,
  runId: string,
  attempt: number,
  commit: string,
  conclusions: readonly unknown[],
): value is Record<string, CanonicalJsonValue> {
  return (
    qualificationFields(value, {
      id: Number(runId),
      run_attempt: attempt,
      status: 'completed',
      head_sha: commit,
      workflow_id: 374583166,
      path: '.github/workflows/agent-native-delivery.yml',
      event: 'workflow_dispatch',
    }) &&
    conclusions.includes(value.conclusion) &&
    qualificationFields(value.repository, { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' }) &&
    qualificationFields(value.head_repository, { id: 1340911900 })
  );
}

function qualificationJob<T>(
  value: T,
  id: number,
  name: string,
  runId: string,
  attempt: number,
): value is T & Record<string, CanonicalJsonValue> {
  return qualificationFields(value, {
    id,
    name,
    run_id: Number(runId),
    run_attempt: attempt,
    status: 'completed',
    conclusion: 'success',
  });
}

function qualificationArtifact(
  value: unknown,
  id: number,
  name: string,
  runId: string,
  commit: string,
  digest: string,
): value is Record<string, CanonicalJsonValue> {
  return (
    qualificationFields(value, { id, name, digest: `sha256:${digest}`, expired: false }) &&
    qualificationFields(value.workflow_run, {
      id: Number(runId),
      repository_id: 1340911900,
      head_repository_id: 1340911900,
      head_sha: commit,
    })
  );
}

function qualificationRow(value: unknown): value is PublicationQualificationRow {
  if (
    !qualificationKeys(value, [
      'target',
      'request_id',
      'run_id',
      'run_attempt',
      'job_id',
      'quality_job_id',
      'artifact_id',
      'manifest_sha256',
      'result_sha256',
      'archive_sha256',
      'transport_sha256',
      'native_result_sha256',
      'provider_sha256',
      'candidate_sha256',
      'installer_sha256',
    ])
  )
    return false;

  return (
    (value.target === 'bun-linux-x64' || value.target === 'bun-windows-x64') &&
    qualificationHash(value.request_id) &&
    qualificationProviderId(value.run_id) &&
    [value.run_attempt, value.job_id].every(qualificationNumber) &&
    (value.quality_job_id === null || qualificationNumber(value.quality_job_id)) &&
    qualificationProviderId(value.artifact_id) &&
    [
      'manifest_sha256',
      'result_sha256',
      'archive_sha256',
      'transport_sha256',
      'native_result_sha256',
      'provider_sha256',
      'candidate_sha256',
      'installer_sha256',
    ].every((key) => qualificationHash(value[key]))
  );
}

function qualificationDirectory(
  root: string,
  relative: string,
  files: readonly string[],
  dirs: readonly string[] = [],
): void {
  const entries = readdirSync(releasePath(root, relative), { withFileTypes: true });
  requireRelease(
    entries.length === files.length + dirs.length &&
      entries.every(
        (entry) =>
          !entry.isSymbolicLink() &&
          ((entry.isFile() && files.includes(entry.name)) || (entry.isDirectory() && dirs.includes(entry.name))),
      ),
    'qualification custody inventory differs',
  );
}

function qualificationClaimAsset(assets: unknown[], file: string, bytes: number, sha256: string): boolean {
  const matches = assets.filter((asset) => isRecord(asset) && asset.file === file);

  return matches.length === 1 && isRecord(matches[0]) && matches[0].bytes === bytes && matches[0].sha256 === sha256;
}

function qualificationJobStep(job: Record<string, CanonicalJsonValue>, name: string) {
  if (!isUnknownArray(job.steps) || !isStringValue(job.started_at) || !isStringValue(job.completed_at))
    return undefined;

  const matches = job.steps.filter((step) => isRecord(step) && step.name === name);
  const step = matches[0];

  if (
    matches.length !== 1 ||
    !qualificationFields(step, { status: 'completed', conclusion: 'success' }) ||
    !qualificationNumber(step.number) ||
    !isStringValue(step.started_at) ||
    !isStringValue(step.completed_at)
  )
    return undefined;

  const start = Date.parse(job.started_at),
    end = Date.parse(job.completed_at);

  const started = Date.parse(step.started_at),
    completed = Date.parse(step.completed_at);

  if (!qualificationStepInterval(start, started, completed, end)) return undefined;

  return { number: step.number, started, completed };
}

function qualificationStepInterval(start: number, started: number, completed: number, end: number) {
  return (
    [start, end, started, completed].every(Number.isFinite) &&
    start <= started &&
    started <= completed &&
    completed <= end
  );
}

function qualificationArtifactInterval(
  job: Record<string, CanonicalJsonValue>,
  artifact: Record<string, CanonicalJsonValue>,
): boolean {
  if (!isStringValue(job.started_at) || !isStringValue(job.completed_at) || !isStringValue(artifact.created_at))
    return false;

  const start = Date.parse(job.started_at),
    end = Date.parse(job.completed_at),
    created = Date.parse(artifact.created_at);

  return [start, end, created].every(Number.isFinite) && start <= created && created <= end;
}

function qualificationPublisherOrder(
  job: Record<string, CanonicalJsonValue>,
  artifact: Record<string, CanonicalJsonValue>,
): boolean {
  const publish = qualificationJobStep(job, 'publish-release');

  if (!publish) return false;
  const upload = qualificationJobStep(job, 'upload-publication-receipt');

  return (
    !!upload &&
    qualificationArtifactInterval(job, artifact) &&
    isStringValue(artifact.created_at) &&
    publish.number < upload.number &&
    publish.completed <= upload.started &&
    publish.completed <= Date.parse(artifact.created_at)
  );
}

function qualificationValue(value: unknown): value is PublicationQualification {
  if (
    !qualificationKeys(value, [
      'schema',
      'operation_id',
      'version',
      'source_commit',
      'source_binding',
      'formation_digest',
      'intent_sha256',
      'sdk_archive_sha256',
      'sdk_receipt_sha256',
      'publication',
      'producers',
      'digest',
    ]) ||
    !qualificationKeys(value.publication, [
      'run_id',
      'run_attempt',
      'job_id',
      'artifact_id',
      'transport_sha256',
      'receipt_sha256',
      'tag_sha',
      'release_id',
      'claim_sha256',
      'assets_sha256',
      'provider_sha256',
      'workflow_sha256',
    ])
  )
    return false;

  return (
    qualificationIdentity(value) &&
    qualificationPublication(value.publication) &&
    Array.isArray(value.producers) &&
    value.producers.length === 2 &&
    value.producers.every(qualificationRow)
  );
}

function qualificationIdentity(value: Record<string, CanonicalJsonValue>) {
  return (
    value.schema === 'VidaPublicationQualification/v1' &&
    isStringValue(value.operation_id) &&
    releaseIdPattern.test(value.operation_id) &&
    isStringValue(value.version) &&
    parseReleaseVersion(value.version) !== null &&
    isStringValue(value.source_commit) &&
    /^[a-f0-9]{40}$/.test(value.source_commit) &&
    [
      value.source_binding,
      value.formation_digest,
      value.digest,
      value.intent_sha256,
      value.sdk_archive_sha256,
      value.sdk_receipt_sha256,
    ].every(qualificationHash)
  );
}

function qualificationPublication(pub: Record<string, CanonicalJsonValue>) {
  return (
    qualificationProviderId(pub.run_id) &&
    [pub.run_attempt, pub.job_id, pub.artifact_id, pub.release_id].every(qualificationNumber) &&
    isStringValue(pub.tag_sha) &&
    /^[a-f0-9]{40}$/.test(pub.tag_sha) &&
    ['transport_sha256', 'receipt_sha256', 'claim_sha256', 'assets_sha256', 'provider_sha256', 'workflow_sha256'].every(
      (key) => qualificationHash(pub[key]),
    )
  );
}

function openQualification(root: string, operation: string, runId: string, attempt: number) {
  const qualificationRunId: unknown = runId,
    qualificationAttempt: unknown = attempt;

  requireRelease(
    releaseIdPattern.test(operation) &&
      qualificationProviderId(qualificationRunId) &&
      qualificationNumber(qualificationAttempt),
    'publication qualification selection invalid',
  );
  const base = `.agent/work/agent-local-release/${operation}/publication-qualification/${runId}-${attempt}`;
  const captured: Array<{ relative: string; sha256: string; limit: number }> = [];

  const readBoundHashed = (relative: string, limit = 8 * 1024 * 1024) => {
    const result = readReleaseBytes(root, relative, limit);
    const sha256 = releaseDigest(result);
    captured.push({ relative, sha256, limit });

    return { bytes: result, sha256 };
  };

  const readBound = (relative: string, limit?: number): Buffer => readBoundHashed(relative, limit).bytes;
  const bytes = readBound(`${base}/qualification.json`);
  const value: unknown = JSON.parse(bytes.toString('utf8'));
  requireRelease(
    qualificationValue(value) && bytes.equals(Buffer.from(releaseJSON(value))),
    'publication qualification invalid',
  );
  const { digest, ...body } = value;
  requireRelease(
    digest === releaseDigest(releaseJSON(body)) &&
      value.operation_id === operation &&
      value.publication.run_id === runId &&
      value.publication.run_attempt === attempt,
    'publication qualification identity differs',
  );

  const checkInventory = () => {
    qualificationDirectory(
      root,
      base,
      [
        'intent.json',
        'before-journal.json',
        'receipt.json',
        'claim.json',
        'publisher.json',
        'sdk.tgz',
        'sdk-receipt.json',
        'workflow.yml',
        'qualification.json',
      ],
      ['linux', 'windows'],
    );

    for (const target of ['linux', 'windows']) {
      qualificationDirectory(root, `${base}/${target}`, [
        `vida-agent-${value.version}.tgz`,
        'candidate.json',
        'result.json',
        'provider.json',
        'manifest.json',
        'native-result.json',
        'installer',
      ]);
    }
  };

  return { base, operation, value, readBound, readBoundHashed, checkInventory, captured };
}

type QualificationContext = ReturnType<typeof openQualification>;

function readQualificationIntent(ctx: QualificationContext) {
  const { operation, value, base, readBound, readBoundHashed } = ctx;
  const pub = value.publication;
  const { run_id: runId, run_attempt: attempt } = pub;

  const journal = parseReleaseState(
    JSON.parse(readBound(`.agent/work/agent-local-release/${operation}/release.json`).toString('utf8')),
  );

  requireRelease(
    journal.operation_id === operation &&
      journal.version === value.version &&
      journal.install_basis?.mode === 'publication' &&
      journal.install_basis.intent_sha256 === value.intent_sha256 &&
      journal.install_basis.formation_digest === value.formation_digest,
    'qualification journal differs',
  );
  const { bytes: intentBytes, sha256: intentHash } = readBoundHashed(`${base}/intent.json`);
  const intent: unknown = JSON.parse(intentBytes.toString('utf8'));
  requireRelease(
    intentHash === value.intent_sha256 &&
      qualificationFields(intent, { schema: 'VidaPublicationQualificationIntent/v1' }) &&
      qualificationFields(intent.binding, {
        operation_id: operation,
        version: value.version,
        source_commit: value.source_commit,
        source_binding: value.source_binding,
        publication_run_id: runId,
        publication_attempt: attempt,
        receipt_sha256: pub.receipt_sha256,
        claim_sha256: pub.claim_sha256,
        publisher_sha256: pub.provider_sha256,
      }),
    'qualification intent or SDK differs',
  );

  return intent;
}

function readQualificationSdk(ctx: QualificationContext) {
  const { operation, value, base, readBoundHashed } = ctx;
  const { bytes: sdk, sha256: sdkHash } = readBoundHashed(`${base}/sdk.tgz`, 240 * 1024 * 1024);
  const { bytes: sdkReceiptBytes, sha256: sdkReceiptHash } = readBoundHashed(`${base}/sdk-receipt.json`);
  const sdkReceipt: unknown = JSON.parse(sdkReceiptBytes.toString('utf8'));
  requireRelease(
    sdkHash === value.sdk_archive_sha256 &&
      sdkReceiptHash === value.sdk_receipt_sha256 &&
      qualificationKeys(sdkReceipt, [
        'schema',
        'operation_id',
        'version',
        'source_commit',
        'source_binding',
        'request_id',
        'run_id',
        'run_attempt',
        'archive_sha256',
        'archive_size',
        'manifest_sha256',
      ]) &&
      sdkReceiptBytes.equals(Buffer.from(releaseJSON(sdkReceipt))) &&
      qualificationHash(sdkReceipt.manifest_sha256) &&
      qualificationFields(sdkReceipt, {
        schema: 'VidaCISdkPack/v1',
        operation_id: operation,
        version: value.version,
        source_commit: value.source_commit,
        source_binding: value.source_binding,
        archive_sha256: value.sdk_archive_sha256,
        archive_size: sdk.length,
      }),
    'qualification intent or SDK differs',
  );

  return sdkReceipt;
}

function requireQualificationSelection(ctx: QualificationContext, intent: ReturnType<typeof readQualificationIntent>) {
  const { operation, value, base, readBoundHashed } = ctx;
  const pub = value.publication;
  const { digest: intentDigest, ...intentBody } = intent;
  const { sha256: beforeJournalHash } = readBoundHashed(`${base}/before-journal.json`);
  requireRelease(intent.initial_journal_sha256 === beforeJournalHash, 'qualification beforeimage differs');

  const { bytes: selectionBytes, sha256: selectionHash } = readBoundHashed(
    `.agent/work/agent-local-release/${operation}/native-pair.json`,
  );

  const selection: unknown = JSON.parse(selectionBytes.toString('utf8'));
  requireRelease(
    isStringValue(intentDigest) &&
      intentDigest === releaseDigest(releaseJSON(intentBody)) &&
      isRecord(intent.binding) &&
      intent.binding.selection_sha256 === selectionHash &&
      qualificationFields(selection, {
        schema: 'VidaNativePairSelection/v1',
        operation_id: operation,
        version: value.version,
        commit: value.source_commit,
        source_binding: value.source_binding,
        linux_request_id: value.producers[0]?.request_id,
        windows_request_id: value.producers[1]?.request_id,
      }) &&
      readBoundHashed(`${base}/workflow.yml`).sha256 === pub.workflow_sha256,
    'qualification selection, intent or workflow differs',
  );
}

function readRetainedPublication(ctx: QualificationContext) {
  const { base, readBoundHashed } = ctx;
  const { bytes: receiptBytes, sha256: receiptHash } = readBoundHashed(`${base}/receipt.json`, 1024 * 1024);
  const { bytes: claimBytes, sha256: claimHash } = readBoundHashed(`${base}/claim.json`);
  const { bytes: publisherBytes, sha256: publisherHash } = readBoundHashed(`${base}/publisher.json`);
  const publisher: unknown = JSON.parse(publisherBytes.toString('utf8'));
  const receipt: unknown = JSON.parse(receiptBytes.toString('utf8'));
  const claim: unknown = JSON.parse(claimBytes.toString('utf8'));

  return { publisher, publisherBytes, publisherHash, receipt, receiptBytes, receiptHash, claim, claimHash };
}

type RetainedPublication = ReturnType<typeof readRetainedPublication>;

function requireRetainedPublisher(value: PublicationQualification, publication: RetainedPublication) {
  const { publisher, publisherBytes, publisherHash } = publication;
  const pub = value.publication;
  const { run_id: runId, run_attempt: attempt } = pub;
  requireRelease(
    publisherHash === pub.provider_sha256 &&
      qualificationKeys(publisher, ['run', 'job', 'artifact']) &&
      publisherBytes.equals(Buffer.from(releaseJSON(publisher))) &&
      qualificationRun(publisher.run, runId, attempt, value.source_commit, ['success']) &&
      qualificationJob(publisher.job, pub.job_id, 'publish-public-release', runId, attempt) &&
      qualificationArtifact(
        publisher.artifact,
        pub.artifact_id,
        `vida-publication-${runId}-${attempt}`,
        runId,
        value.source_commit,
        pub.transport_sha256,
      ) &&
      qualificationPublisherOrder(publisher.job, publisher.artifact),
    'retained publisher proof differs',
  );
}

function requireRetainedReceipt(value: PublicationQualification, publication: RetainedPublication) {
  const { receipt, receiptHash, receiptBytes, claimHash } = publication;
  const pub = value.publication;
  requireRelease(
    receiptHash === pub.receipt_sha256 &&
      claimHash === pub.claim_sha256 &&
      qualificationKeys(receipt, ['schema', 'tag', 'release_id', 'url', 'claim_sha256', 'status']) &&
      receiptBytes.equals(Buffer.from(JSON.stringify(receipt) + '\n')) &&
      qualificationFields(receipt, {
        schema: 'VidaGitHubPublicationReceipt/v1',
        tag: `v${value.version}`,
        url: `https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v${value.version}`,
        release_id: pub.release_id,
        claim_sha256: pub.claim_sha256,
      }) &&
      (receipt.status === 'published' || receipt.status === 'already-published'),
    'retained publication differs',
  );
}

function retainedPublicationClaim(ctx: QualificationContext, publication: RetainedPublication) {
  const { value, operation } = ctx;
  const pub = value.publication;
  const { claim } = publication;
  requireRelease(
    qualificationFields(claim, {
      schema: 'VidaGitHubPublication/v1',
      operation_id: operation,
      version: value.version,
      source_commit: value.source_commit,
      source_binding: value.source_binding,
    }) &&
      Array.isArray(claim.assets) &&
      releaseDigest(releaseJSON(claim.assets)) === pub.assets_sha256 &&
      isUnknownArray(claim.producers) &&
      claim.producers.length === 2,
    'retained publication differs',
  );
  const assets: unknown[] = claim.assets;

  return { assets, producers: claim.producers };
}

function readQualificationFormation(ctx: QualificationContext) {
  const { value, operation, readBound } = ctx;
  const formationBytes = readBound('.agent/work/agent-local-release/formed.json');
  const formation: unknown = JSON.parse(formationBytes.toString('utf8'));
  requireRelease(
    qualificationFields(formation, {
      schema: 'VidaLocalReleaseFormation/v2',
      authority: 'local_consistency_only',
      operation_id: operation,
      version: value.version,
      source_binding: value.source_binding,
      digest: value.formation_digest,
    }) &&
      isUnknownArray(formation.targets) &&
      formation.targets.length === 2,
    'publication formation differs',
  );
  const { digest: formationDigest, ...formationBody } = formation;
  requireRelease(formationDigest === releaseDigest(releaseJSON(formationBody)), 'publication formation digest differs');

  return formation.targets;
}

type QualificationProducer = {
  row: PublicationQualificationRow;
  index: number;
  claim: ReturnType<typeof retainedPublicationClaim>;
  targets: ReturnType<typeof readQualificationFormation>;
  sdkReceipt: ReturnType<typeof readQualificationSdk>;
};

function requireQualificationProducer(value: PublicationQualification, item: QualificationProducer) {
  const { index, row, targets, claim } = item;
  const pub = value.publication;
  const expectedTarget = index === 0 ? 'bun-linux-x64' : 'bun-windows-x64';
  const formed = targets[index];
  const producer = claim.producers[index];
  requireRelease(
    row.target === expectedTarget &&
      qualificationFields(formed, {
        target: row.target,
        request_id: row.request_id,
        run_id: row.run_id,
        run_attempt: row.run_attempt,
        artifact_id: row.artifact_id,
        result_sha256: row.result_sha256,
      }) &&
      qualificationFields(producer, {
        run_id: row.run_id,
        run_attempt: row.run_attempt,
        artifact_id: row.artifact_id,
      }) &&
      qualificationFields(producer.request, { request_id: row.request_id, target: row.target }) &&
      row.run_id === pub.run_id &&
      row.run_attempt <= pub.run_attempt &&
      (index === 0 ? row.quality_job_id !== null : row.quality_job_id === null),
    'publication producer binding differs',
  );

  return producer.request;
}

function requireRetainedProducerRequest(ctx: QualificationContext, item: QualificationProducer) {
  const { value, operation, readBound } = ctx;
  const { row } = item;
  const expected = requireQualificationProducer(value, item);
  const requestBytes = readBound(`.agent/work/agent-local-release/${operation}/ci/${row.request_id}/request.json`);
  const request: unknown = JSON.parse(requestBytes.toString('utf8'));
  requireRelease(
    qualificationFields(request, {
      schema: 'VidaCIDeliveryRequest/v1',
      request_id: row.request_id,
      operation_id: operation,
      version: value.version,
      target: row.target,
      repository_id: 'vida-agent',
      source_binding: value.source_binding,
    }),
    'retained producer request differs',
  );
  const canonical = releaseJSON(request);
  requireRelease(
    requestBytes.equals(Buffer.from(canonical)) &&
      releaseJSON(request.project_ids) === releaseJSON(['agent']) &&
      canonical === releaseJSON(expected),
    'retained producer request differs',
  );
  const { request_id: requestId, ...requestBody } = request;
  requireRelease(requestId === releaseDigest(releaseJSON(requestBody)), 'producer request digest differs');
}

function readRetainedProducerFiles(ctx: QualificationContext, item: QualificationProducer) {
  const { value, operation, base, readBound, readBoundHashed } = ctx;
  const { index, row } = item;

  const { bytes: result, sha256: resultHash } = readBoundHashed(
    `.agent/work/agent-local-release/${operation}/ci/${row.request_id}/result.json`,
  );

  const resultValue: unknown = JSON.parse(result.toString('utf8'));
  const dir = `${base}/${index === 0 ? 'linux' : 'windows'}`;

  const { bytes: archive, sha256: archiveHash } = readBoundHashed(
    `${dir}/vida-agent-${value.version}.tgz`,
    240 * 1024 * 1024,
  );

  const { bytes: provider, sha256: providerHash } = readBoundHashed(`${dir}/provider.json`);
  const { bytes: manifest, sha256: manifestHash } = readBoundHashed(`${dir}/manifest.json`);
  const { bytes: nativeResult, sha256: nativeResultHash } = readBoundHashed(`${dir}/native-result.json`, 1024 * 1024);
  const { bytes: installer, sha256: installerHash } = readBoundHashed(`${dir}/installer`, 1024 * 1024);
  const { bytes: candidateBytes, sha256: candidateHash } = readBoundHashed(`${dir}/candidate.json`);
  const retainedResult = readBound(`${dir}/result.json`);
  const candidate: unknown = JSON.parse(candidateBytes.toString('utf8'));
  const manifestValue: unknown = JSON.parse(manifest.toString('utf8'));
  const nativeValue: unknown = JSON.parse(nativeResult.toString('utf8'));
  const proof: unknown = JSON.parse(provider.toString('utf8'));

  return {
    result,
    resultHash,
    resultValue,
    dir,
    archive,
    archiveHash,
    provider,
    providerHash,
    manifest,
    manifestHash,
    nativeResultHash,
    installer,
    installerHash,
    candidateBytes,
    candidateHash,
    retainedResult,
    candidate,
    manifestValue,
    nativeValue,
    proof,
  };
}

type RetainedProducerFiles = ReturnType<typeof readRetainedProducerFiles>;

function retainedCandidateSchema(files: RetainedProducerFiles, row: PublicationQualificationRow) {
  const { candidate } = files;

  if (!isRecord(candidate)) return false;

  const fields = ['schema', 'operation_id', 'version', 'source_binding', 'archive', 'pack_metadata'];

  return candidate.schema === 'VidaNativeRetargetCandidate/v1'
    ? qualificationKeys(candidate, fields)
    : candidate.schema === 'VidaNativeRetargetCandidate/v2' &&
        candidate.target === row.target &&
        qualificationKeys(candidate, [...fields, 'target']);
}

function requireRetainedCandidate(
  value: PublicationQualification,
  item: QualificationProducer,
  files: RetainedProducerFiles,
) {
  const { index, row } = item;
  const { operation_id: operation } = value;

  const { candidateHash, retainedResult, result, candidate, candidateBytes, dir, manifestValue, nativeValue, archive } =
    files;

  requireRelease(
    candidateHash === row.candidate_sha256 &&
      retainedResult.equals(result) &&
      isRecord(candidate) &&
      candidateBytes.equals(Buffer.from(releaseJSON(candidate))) &&
      retainedCandidateSchema(files, row) &&
      qualificationFields(candidate, {
        operation_id: operation,
        version: value.version,
        source_binding: value.source_binding,
        archive: `${dir}/vida-agent-${value.version}.tgz`,
      }) &&
      qualificationFields(manifestValue, { target: row.target, version: value.version }) &&
      qualificationFields(manifestValue.asset, { file: `vida-agent-${row.target}${index === 1 ? '.exe' : ''}` }) &&
      qualificationFields(nativeValue, {
        schema: 'VidaCIPhaseResult/v2',
        request_id: row.request_id,
        run_id: row.run_id,
        run_attempt: row.run_attempt,
        source_binding: value.source_binding,
        archive_sha256: row.archive_sha256,
        phase: 'native-build',
        status: 'passed',
      }),
    'retained producer candidate differs',
  );
  const packMetadata = parseReleasePackMetadata(candidate.pack_metadata);
  assertReleaseArchiveIntegrity(packMetadata, archive);

  return { manifestValue, nativeValue };
}

function qualificationAssuranceJob(
  quality: CanonicalJsonValue | undefined,
  job: Record<string, CanonicalJsonValue>,
  item: QualificationProducer,
) {
  const { index, row } = item;

  if (index !== 0) return quality === null;

  return (
    row.quality_job_id !== null &&
    qualificationJob(quality, row.quality_job_id, 'release-assurance', row.run_id, row.run_attempt) &&
    qualificationJobStep(quality, 'release-assurance') &&
    isStringValue(quality.completed_at) &&
    isStringValue(job.started_at) &&
    Date.parse(quality.completed_at) <= Date.parse(job.started_at) &&
    quality.id !== job.id
  );
}

function requireRetainedProducerProof(
  value: PublicationQualification,
  item: QualificationProducer,
  files: RetainedProducerFiles,
) {
  const { index, row } = item;
  const { proof, provider } = files;
  requireRelease(
    qualificationKeys(proof, ['run', 'job', 'quality_job', 'artifact']) &&
      provider.equals(Buffer.from(releaseJSON(proof))) &&
      qualificationRun(proof.run, row.run_id, row.run_attempt, value.source_commit, ['success', 'failure']) &&
      qualificationJob(
        proof.job,
        row.job_id,
        index === 0 ? 'native-linux-x64' : 'native-windows-x64',
        row.run_id,
        row.run_attempt,
      ) &&
      qualificationJobStep(proof.job, 'native-build') &&
      qualificationArtifact(
        proof.artifact,
        Number(row.artifact_id),
        `build-${row.request_id}-${row.run_id}-${row.run_attempt}`,
        row.run_id,
        value.source_commit,
        row.transport_sha256,
      ) &&
      qualificationArtifactInterval(proof.job, proof.artifact) &&
      qualificationAssuranceJob(proof.quality_job, proof.job, item),
    'retained producer proof differs',
  );
}

function requireRetainedProducerHashes(row: PublicationQualificationRow, files: RetainedProducerFiles) {
  const { manifestHash, nativeResultHash, installerHash, resultHash, archiveHash, providerHash } = files;
  requireRelease(
    manifestHash === row.manifest_sha256 &&
      nativeResultHash === row.native_result_sha256 &&
      installerHash === row.installer_sha256,
    'retained producer proof differs',
  );
  requireRelease(
    resultHash === row.result_sha256 && archiveHash === row.archive_sha256 && providerHash === row.provider_sha256,
    'retained producer bytes differ',
  );
}

function requireRetainedProducerResult(
  value: PublicationQualification,
  item: QualificationProducer,
  files: RetainedProducerFiles,
  candidate: ReturnType<typeof requireRetainedCandidate>,
) {
  const { index, row, sdkReceipt } = item;
  const { manifestValue, nativeValue } = candidate;
  const { resultValue } = files;
  const { operation_id: operation } = value;
  requireRetainedProducerHashes(row, files);
  requireRelease(
    qualificationFields(resultValue, {
      schema: 'VidaCIDeliveryResult/v2',
      request_id: row.request_id,
      operation_id: operation,
      version: value.version,
      repository_id: 'vida-agent',
      issuer: 'github-actions',
      target: row.target,
      source_binding: value.source_binding,
      run_id: row.run_id,
      run_attempt: row.run_attempt,
      archive_sha256: row.archive_sha256,
      manifest_sha256: row.manifest_sha256,
    }) &&
      releaseJSON(resultValue.project_ids) === releaseJSON(['agent']) &&
      releaseJSON(resultValue.checks) === releaseJSON([{ id: 'native-build', status: 'passed' }]) &&
      resultValue.payload_id === manifestValue.payloadId &&
      releaseJSON(resultValue.asset) === releaseJSON(manifestValue.asset) &&
      releaseJSON(resultValue.dependency_cache) === releaseJSON(nativeValue.dependency_cache) &&
      (index !== 0 ||
        qualificationFields(sdkReceipt, {
          request_id: row.request_id,
          run_id: row.run_id,
          run_attempt: row.run_attempt,
        })),
    'retained producer bytes differ',
  );
}

function retainedProducerAssets(
  item: QualificationProducer,
  files: RetainedProducerFiles,
  manifestValue: ReturnType<typeof requireRetainedCandidate>['manifestValue'],
) {
  const { claim, row, index } = item;
  const { manifest, installer } = files;
  requireRelease(
    isRecord(manifestValue.asset) &&
      qualificationNumber(manifestValue.asset.bytes) &&
      qualificationHash(manifestValue.asset.sha256) &&
      isStringValue(manifestValue.asset.file) &&
      qualificationHash(manifestValue.payloadId),
    'retained producer manifest identity differs',
  );
  const suffix = index === 0 ? 'linux-x64' : 'windows-x64';

  const sums = Buffer.from(
    `${row.manifest_sha256}  vida-agent-${row.target}.manifest.json\n${manifestValue.asset.sha256}  ${manifestValue.asset.file}\n`,
  );

  requireRelease(
    qualificationClaimAsset(
      claim.assets,
      manifestValue.asset.file,
      manifestValue.asset.bytes,
      manifestValue.asset.sha256,
    ) &&
      qualificationClaimAsset(
        claim.assets,
        `vida-agent-${row.target}.manifest.json`,
        manifest.length,
        row.manifest_sha256,
      ) &&
      qualificationClaimAsset(
        claim.assets,
        index === 0 ? 'install.sh' : 'install-windows.ps1',
        installer.length,
        row.installer_sha256,
      ) &&
      qualificationClaimAsset(claim.assets, `SHA256SUMS-${suffix}`, sums.length, releaseDigest(sums)),
    'retained producer assets differ from publication',
  );

  return {
    target: row.target,
    request_id: row.request_id,
    archive_sha256: row.archive_sha256,
    manifest_sha256: row.manifest_sha256,
    payload_id: manifestValue.payloadId,
    payload_bytes: manifestValue.asset.bytes,
    payload_sha256: manifestValue.asset.sha256,
    executable: {
      file: manifestValue.asset.file,
      bytes: manifestValue.asset.bytes,
      sha256: manifestValue.asset.sha256,
    },
  };
}

function retainedProducerCandidate(ctx: QualificationContext, item: QualificationProducer) {
  requireRetainedProducerRequest(ctx, item);
  const files = readRetainedProducerFiles(ctx, item);
  const candidate = requireRetainedCandidate(ctx.value, item, files);
  requireRetainedProducerProof(ctx.value, item, files);
  requireRetainedProducerResult(ctx.value, item, files, candidate);

  return retainedProducerAssets(item, files, candidate.manifestValue);
}

function requirePublicationProvenance(
  value: PublicationQualification,
  claim: ReturnType<typeof retainedPublicationClaim>,
  proofCandidates: ReturnType<typeof retainedProducerCandidate>[],
) {
  const provenance = Buffer.from(
    releaseJSON({
      schema: 'VidaGitHubProducerProof/v1',
      source_commit: value.source_commit,
      version: value.version,
      source_binding: value.source_binding,
      producers: claim.producers,
      candidates: proofCandidates,
    }) + '\n',
  );

  requireRelease(
    qualificationClaimAsset(claim.assets, 'publication-provenance.json', provenance.length, releaseDigest(provenance)),
    'retained publication provenance differs',
  );
}

/** Read the final marker and its retained pair; missing or changed bytes fail closed. */

export function readPublicationQualification(
  root: string,
  operation: string,
  runId: string,
  attempt: number,
): PublicationQualification {
  const ctx = openQualification(root, operation, runId, attempt);
  const { value, checkInventory, captured } = ctx;
  checkInventory();

  const intent = readQualificationIntent(ctx);
  const sdkReceipt = readQualificationSdk(ctx);
  requireQualificationSelection(ctx, intent);

  const publication = readRetainedPublication(ctx);
  requireRetainedPublisher(value, publication);
  requireRetainedReceipt(value, publication);

  const claim = retainedPublicationClaim(ctx, publication);
  const targets = readQualificationFormation(ctx);
  requireRelease(claim.assets.length === 9, 'publication asset inventory differs');

  const proofCandidates = value.producers.map((row, index) =>
    retainedProducerCandidate(ctx, { row, index, claim, targets, sdkReceipt }),
  );

  requirePublicationProvenance(value, claim, proofCandidates);

  requireRelease(
    value.producers[0]?.run_id === value.producers[1]?.run_id &&
      value.producers[0]?.run_attempt === value.producers[1]?.run_attempt &&
      value.producers[0]?.artifact_id !== value.producers[1]?.artifact_id &&
      captured.every((entry) => releaseDigest(readReleaseBytes(root, entry.relative, entry.limit)) === entry.sha256),
    'publication qualification changed during read',
  );
  checkInventory();

  return value;
}

/** Select only an unambiguous operation-owned qualification; partial or foreign entries remain fenced. */
export function readUniquePublicationQualification(root: string, operation: string): PublicationQualification {
  requireRelease(releaseIdPattern.test(operation), 'publication qualification operation invalid');
  const parent = `.agent/work/agent-local-release/${operation}/publication-qualification`;
  const entries = readdirSync(releasePath(root, parent), { withFileTypes: true });
  const entry = entries[0];
  requireRelease(
    entries.length === 1 && entry !== undefined && entry.isDirectory() && !entry.isSymbolicLink(),
    'publication qualification missing or ambiguous',
  );
  const match = /^([1-9][0-9]*)-([1-9][0-9]*)$/.exec(entry.name);
  requireRelease(
    match &&
      isStringValue(match[1]) &&
      isStringValue(match[2]) &&
      Number.isSafeInteger(Number(match[1])) &&
      Number.isSafeInteger(Number(match[2])),
    'publication qualification directory invalid',
  );
  const qualification = readPublicationQualification(root, operation, match[1], Number(match[2]));
  qualificationDirectory(root, parent, [], [entry.name]);

  return qualification;
}
