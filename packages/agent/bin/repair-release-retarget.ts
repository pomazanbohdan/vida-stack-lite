import { isRecord } from './run-request-fields.ts';
import {
  expectedJavascriptFiles,
  isInventorySourceEntry,
  runtimeExecutableInventory,
  standaloneBuildInputFiles,
  standaloneBuildInputInventory,
} from '../tooling/maintained-source-inventory.ts';
import {
  assertReconcileOptionKeys,
  reconcileAllowedOptions,
  reconcileCliContracts,
} from './reconcile-cli-contracts.ts';
import { mkdirSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import path from 'node:path';
import { root as safeRoot } from '@openclaw/fs-safe/root';
import { ensureFsSafeAttestation } from '../src/config/safe-repository-access.js';
import { extractArchive } from '@openclaw/fs-safe/archive';
import {
  releaseIdPattern,
  releaseState,
  decodeReleaseStateBytes,
  releaseSourceBinding,
  readSelectedTarball,
  packedDistribution,
  assertReleaseRetargetSettled,
  withReleaseRepairLocks,
  retargetStateRelative,
  type BoundCommittedReleaseSource,
  type CommittedReleaseEvidence,
  type InstallBasis,
} from './local-release-artifacts.ts';
import {
  captureReleaseEntry,
  requireRelease as require,
  releaseDigest as sha,
  releaseDirectory,
  releaseJSON as json,
  releasePath,
  releaseRelative,
  releaseStatIdentity as identityOf,
  readReleaseBytes as read,
  parseReleasePackMetadata as packMetadata,
  parseReleaseVersion,
} from '../src/config/local-release-artifacts-boundary.ts';
import {
  assertCandidateSealFields,
  assertRepairPhase,
  candidateFields,
  candidateSealFields,
  keys,
  jsonValue,
  nativeManifest,
  object,
  observationPath,
  retainedCustodyEntry,
  unseal,
  type CustodyEntry,
  type FileIdentity,
  type JsonRecord,
  type JsonValue,
  type ReadObservation,
  type StandaloneManifest,
} from '../src/config/repair-release-retarget-boundary.ts';
import { structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { SHA256_HEX } from '../src/contracts/check-primitives.ts';

type InventoryCapture = Map<string, { bytes: Buffer; sha256: string } | null>;

// Producer: eligible() spreads the digest-bound releaseState read and re-declares the identity fields after
// assertEligibleIdentity/assertEligibleMetadata; the closed record is the full eligible-release contract.
type EligibleRelease = {
  operation_id: string;
  version: string;
  status: 'awaiting_assurance';
  source_binding: string;
  tarball_sha256: string;
  pack_metadata: [PackMetadataEntry];
  install_basis?: InstallBasis;
  install_started?: unknown;
};

// Producer: parseReleasePackFile (local-release-artifacts-boundary) validates path/size on the parsed record;
// the packed-file contract is exactly path and size.
type PackFile = { path: string; size: number };

// Producer: nativeCandidate() gates the parsed candidate via keys() + identity requires and re-declares every
// field; the candidate contract is exactly the declared fields.
type NativeCandidate = {
  schema: string;
  operation_id: string;
  version: string;
  source_binding: string;
  archive: string;
  pack_metadata: [PackMetadataEntry];
  target?: 'bun-linux-x64' | 'bun-windows-x64';
};

// Producer: parseReleasePackMetadata (local-release-artifacts-boundary) validates filename/files on the parsed
// entry; the pack-entry contract is exactly filename and files.
type PackMetadataEntry = { filename: string; files: PackFile[] };

// Producer: candidateSeal() unseals the digest-bound stage file (assertCandidateSealFields gates the schema and
// field family) and re-declares pack_metadata; the sealed contract is exactly the declared fields.
type RetargetSeal = {
  schema: 'VidaNativeRetargetStage/v1' | 'VidaNativeRetargetStage/v2';
  operation_id: string;
  version: string;
  source_binding: string;
  pack_metadata: [PackMetadataEntry];
  archive_sha256: string;
  entries: Array<{ path: string; sha256: string }>;
  digest: string;
};

// Producer: loadPlan() unseals the digest-bound plan behind the keys-exact planFields gate and
// assertRetargetPlan validates every field family; the plan contract is exactly the declared fields.
type RetargetPlan = {
  schema: 'VidaReleaseRetargetPlan/v1';
  operation_id: string;
  version: string;
  actor: string;
  source_binding: string;
  candidate_digest: string;
  before: ReadObservation[];
  custody: CustodyEntry[];
  release_after: EligibleRelease;
  archive_before: string;
  archive_after: string;
  digest: string;
};

type RetargetPlanBody = Pick<
  RetargetPlan,
  | 'schema'
  | 'operation_id'
  | 'version'
  | 'actor'
  | 'source_binding'
  | 'candidate_digest'
  | 'before'
  | 'custody'
  | 'release_after'
  | 'archive_before'
  | 'archive_after'
>;

const binaryLimit = 512 * 1024 * 1024;
const textLimit = 8 * 1024 * 1024;

const base = (operation: string): string => '.agent/work/agent-local-release/' + operation;

const repair = (operation: string): string => base(operation) + '/retarget';

const archivePath = (operation: string, name: string): string => '.tmp/releases/' + operation + '/' + name;

const sealed = <T extends object>(body: T): T & { digest: string } => ({ ...body, digest: sha(json(body)) });

function identityAtPath(file: string, directory: boolean): FileIdentity | null {
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });

  if (!stat) return null;
  require(!stat.isSymbolicLink() &&
    (stat.isDirectory() || (stat.isFile() && stat.nlink === 1n)), 'linked or non-regular path');
  require(directory ? stat.isDirectory() : stat.isFile(), 'repair input must be regular');

  return identityOf(stat);
}

function identity(root: string, relative: string, directory: boolean = false): FileIdentity | null {
  return identityAtPath(releasePath(root, relative, true), directory);
}

function observation(
  root: string,
  relative: string,
  limit: number = textLimit,
  before = identity(root, relative),
): ReadObservation {
  if (!before) return { path: relative, sha256: null, identity: null };
  const bytes = read(root, relative, limit);
  require(json(before) === json(identity(root, relative)), 'repair input changed during read');

  return { path: relative, sha256: sha(bytes), identity: before };
}

function observePublishedImage(root: string, relative: string, expected: string): ReadObservation {
  const image = observation(root, relative);
  require(image.sha256 === expected, 'repair write readback differs: ' + relative);

  return image;
}

function observeMovedArchive(root: string, archive: string, publication: ReadObservation): ReadObservation {
  const before = publication.identity;
  const after = identity(root, archive);
  // The pinned rename retains the file, size and mtime. Record the new ctime for later checks.
  require(isStringValue(publication.sha256) &&
    before &&
    after &&
    before.slice(0, 4).every((value, index) => value === after[index]), 'published archive identity differs');

  return { path: archive, sha256: publication.sha256, identity: after };
}

function observeSelectedTarball(root: string, relative: string, metadata: [PackMetadataEntry], version: string) {
  const before = identity(root, relative);
  require(before, 'path missing');
  const archive = releasePath(root, relative);
  const selected = readSelectedTarball(metadata, path.dirname(archive), version);
  require(selected.path === archive, 'selected archive location differs');
  const observed = { path: relative, sha256: sha(selected.bytes), identity: before };
  sameObservations(root, [observed]);

  return { archive, observed };
}

function repairObservationParent(root: string, relative: string) {
  const file = releasePath(root, relative, true);
  const stat = lstatSync(file, { bigint: true, throwIfNoEntry: false });

  if (!stat?.isDirectory() || stat.isSymbolicLink() || stat.dev === 0n || stat.ino === 0n) return null;

  return { root, relative, file, dev: stat.dev, ino: stat.ino };
}

type ObservationParents = Map<string, ReturnType<typeof repairObservationParent>>;

function checkObservation(root: string, entry: ReadObservation, parents: ObservationParents, grouped: boolean) {
  const sourceRoot = entry.sourceRoot ?? root;
  const relative = releaseRelative(entry.path);
  const slash = relative.lastIndexOf('/');
  const directory = entry.kind === 'directory';
  let parent;
  // An absent leaf has no identity to fence a grouped lookup.

  if (entry.identity !== null && slash !== -1 && grouped) {
    const name = relative.slice(0, slash);
    const key = sourceRoot + '\0' + name;
    parent = parents.get(key);

    if (parent === undefined) {
      parent = repairObservationParent(sourceRoot, name);
      parents.set(key, parent);
    }
  }

  const current = parent
    ? identityAtPath(path.join(parent.file, relative.slice(slash + 1)), directory)
    : identity(sourceRoot, relative, directory);

  require(json(current) === json(entry.identity), 'repair input changed: ' + relative);
}

function recheckObservationParents(parents: ObservationParents) {
  for (const parent of parents.values()) {
    if (!parent) continue;
    const current = repairObservationParent(parent.root, parent.relative);
    require(current &&
      current.file === parent.file &&
      current.dev === parent.dev &&
      current.ino === parent.ino, 'repair input changed: ' + parent.relative);
  }
}

function sameObservations(root: string, observations: readonly ReadObservation[]) {
  const parents: ObservationParents = new Map();

  for (const entry of observations) checkObservation(root, entry, parents, observations.length > 1);
  recheckObservationParents(parents);
}

function readBoundRetargetSource(sourceRoot: string, boundSource: BoundCommittedReleaseSource) {
  require(boundSource.sourceRoot === sourceRoot, 'frozen committed Source root differs');

  return boundSource.readBinding();
}

function assertBoundRetargetSourceCurrent(boundSource?: BoundCommittedReleaseSource): void {
  require(!boundSource || boundSource.matchesSource(), 'frozen committed Source changed');
}

function sourceObservations(
  sourceRoot: string,
  expected: string,
  boundSource?: BoundCommittedReleaseSource,
): ReadObservation[] {
  if (boundSource) {
    // The locked transition rechecks this same committed tree before writing.
    require(readBoundRetargetSource(sourceRoot, boundSource).source_binding === expected, 'frozen Source differs');

    return [];
  }

  const source = releaseSourceBinding(sourceRoot, true);
  require(source.source_binding === expected, 'frozen Source differs');
  require(source.observations, 'source observations missing');

  return source.observations.map((entry) => ({ ...entry, sourceRoot }));
}

async function access(root: string): Promise<Awaited<ReturnType<typeof safeRoot>>> {
  releasePath(root, 'packages/agent/package.json');

  // Installs the Windows close bridge before fs-safe is used directly.
  await ensureFsSafeAttestation();

  return safeRoot(root, { hardlinks: 'reject', symlinks: 'reject', maxBytes: binaryLimit, mode: 0o600 });
}

function reserve(root: string, relative: string) {
  releaseDirectory(root, path.posix.dirname(relative));
  // Root.copyIn overwrites. Only this exclusive reservation grants ownership of its destinations.
  mkdirSync(releasePath(root, relative, true), { mode: 0o700 });
}

function visitReleaseFiles(
  root: string,
  relative: string,
  visit: (file: string, entry: ReturnType<typeof captureReleaseEntry>) => void,
): void {
  for (const name of readdirSync(releasePath(root, relative)).sort()) {
    const file = relative + '/' + name;
    const entry = captureReleaseEntry(root, file);

    if (entry.stat.isDirectory()) visitReleaseFiles(root, file, visit);
    else visit(file, entry);
  }
}

function inventory(
  root: string,
  relative: string,
  {
    validated,
    capture,
  }: {
    validated?: ReadonlyMap<string, ReadObservation>;
    capture?: InventoryCapture | undefined;
  } = {},
): ReadObservation[] {
  const result: ReadObservation[] = [];
  visitReleaseFiles(root, relative, (file, entry) => {
    const { stat } = entry;

    if (validated) {
      const prior = validated.get(file);
      require(prior &&
        stat.isFile() &&
        stat.nlink === 1n &&
        json(prior.identity) === json(identityOf(stat)), 'candidate staged inventory changed');
      result.push(prior);
    } else {
      require(stat.isFile() && stat.nlink === 1n, 'repair input must be regular');
      const retained = capture?.has(file) ? capture : undefined;
      const bytes = entry.read(retained ? textLimit : binaryLimit);
      const sha256 = sha(bytes);
      retained?.set(file, { bytes, sha256 });
      result.push({ path: file, sha256, identity: identityOf(stat) });
    }
  });
  require(!validated || result.length === validated.size, 'candidate staged inventory changed');

  return result;
}

function captureNativeMetadata(folder: string) {
  const manifestPath = folder + '/payload/dist/standalone/manifest.json';
  const pinPath = folder + '/payload/.bun-version';

  const files: InventoryCapture = new Map([
    [manifestPath, null],
    [pinPath, null],
  ]);

  return {
    files,
    read() {
      const manifest = files.get(manifestPath);
      const pin = files.get(pinPath);
      require(manifest && pin, 'candidate native metadata missing');

      return { manifest, pin: pin.bytes.toString('utf8').trim() };
    },
  };
}

function retargetSourceManifest(sourceRoot: string, committedSource?: CommittedReleaseEvidence): JsonValue {
  return committedSource
    ? jsonValue(JSON.parse(committedSource.readManifest().toString('utf8')))
    : object(sourceRoot, 'packages/agent/package.json');
}

function eligible(
  root: string,
  operation: string,
  sourceRoot?: string,
  committedSource?: CommittedReleaseEvidence,
): EligibleRelease {
  require(releaseIdPattern.test(operation), 'operation invalid');
  const state = releaseState(releasePath(root, base(operation) + '/release.json'));
  const pending = releaseState(releasePath(root, '.agent/work/agent-local-release/pending.json'));
  const manifest = retargetSourceManifest(sourceRoot ?? root, committedSource);
  require(isRecord(manifest), 'package manifest invalid');
  assertEligibleIdentity(state, pending, manifest, operation);
  assertEligibleMetadata(state);

  return {
    ...state,
    status: state.status,
    source_binding: state.source_binding,
    tarball_sha256: state.tarball_sha256,
    pack_metadata: packMetadata(state.pack_metadata),
  };
}

function assertEligibleIdentity(
  state: ReturnType<typeof releaseState>,
  pending: ReturnType<typeof releaseState>,
  manifest: JsonRecord,
  operation: string,
): asserts state is ReturnType<typeof releaseState> & { status: 'awaiting_assurance' } {
  require(state.operation_id === operation &&
    pending.operation_id === operation &&
    state.version === pending.version &&
    state.version === manifest.version &&
    state.status === 'awaiting_assurance' &&
    !state.install_started, 'original operation is not eligible');
}

function assertEligibleMetadata(state: ReturnType<typeof releaseState>): asserts state is ReturnType<
  typeof releaseState
> & {
  source_binding: string;
  tarball_sha256: string;
  pack_metadata: unknown[];
} {
  require(Array.isArray(state.pack_metadata) &&
    isStringValue(state.source_binding) &&
    SHA256_HEX.test(state.source_binding) &&
    isStringValue(state.tarball_sha256) &&
    SHA256_HEX.test(state.tarball_sha256), 'original operation is not eligible');
}

function archiveName(value: [PackMetadataEntry]): string {
  return packMetadata(value)[0].filename;
}

type NativeReleaseTarget = 'bun-linux-x64' | 'bun-windows-x64';

function candidateLayout(operation: string, target?: NativeReleaseTarget) {
  if (target === undefined)
    return {
      folder: repair(operation) + '/candidate',
      header: { schema: 'VidaNativeRetargetStage/v1' },
      fields: candidateSealFields,
    };

  require(target === 'bun-linux-x64' || target === 'bun-windows-x64', 'candidate target invalid');

  return {
    folder: repair(operation) + '/candidates/' + target,
    header: { schema: 'VidaNativeRetargetStage/v2', target },
    fields: [...candidateSealFields, 'target'],
  };
}

function candidateSeal(
  root: string,
  operation: string,
  layout = candidateLayout(operation),
  capture?: InventoryCapture,
) {
  const { folder, header, fields } = layout;
  const sealPath = folder + '/seal.json';
  const sealBytes = read(root, sealPath);
  const sealValue = unseal(JSON.parse(sealBytes.toString('utf8')), header.schema, fields);

  require(sealValue.target === header.target, 'candidate sealed target differs');
  assertCandidateSealFields(sealValue, operation);
  const entries = inventory(root, folder, { capture });
  const sealObservation = entries.find((entry) => entry.path === sealPath);
  require(sealObservation?.sha256 === sha(sealBytes), 'candidate seal changed during inventory');
  const actual = entries.filter((entry) => entry.path !== sealPath);
  require(json(actual.map(({ path: file, sha256 }) => ({ path: file, sha256 }))) ===
    json(sealValue.entries), 'candidate stage changed');
  const seal: RetargetSeal = { ...sealValue, pack_metadata: packMetadata(sealValue.pack_metadata) };
  sameObservations(root, [sealObservation]);

  return {
    seal,
    observations: actual.concat(sealObservation),
  };
}

function assertNativeBuildInputs(
  packageRoot: string,
  manifest: StandaloneManifest,
  folder: string,
  observations: ReadObservation[],
  packaged: readonly PackFile[],
  expected: readonly string[] = standaloneBuildInputInventory(packageRoot),
  sourceDigests?: ReadonlyMap<string, string>,
) {
  require(json(manifest.inputs.map(observationPath)) ===
    json(expected), 'candidate complete build input inventory differs');
  const shipped = new Set(packaged.map((file) => releaseRelative(file.path)));
  const observedByPath = new Map(observations.map((item) => [item.path, item]));

  for (const entry of manifest.inputs) {
    const relative = releaseRelative(entry.path);
    const observed = observedByPath.get(folder + '/payload/' + relative);

    if (!shipped.has(relative)) {
      // The packer omits declared build inputs (bun pm pack drops bun.lock, which ships as
      // dist/portable/bun.lock); only that known-un packaged input may be absent.
      require(entry.path === 'bun.lock' && !observed, 'candidate build input bytes differ');

      if (sourceDigests)
        require(sourceDigests.get('packages/agent/' + entry.path) ===
          entry.sha256, 'candidate build input bytes differ');
      continue;
    }

    require(observed &&
      observed.identity &&
      observed.sha256 === entry.sha256 &&
      observed.identity[2] === entry.bytes, 'candidate build input bytes differ');
  }
}

function committedResourcePaths(root: string, relative: string, files: string[], budget: { nodes: number }): void {
  const directory = lstatSync(path.join(root, relative));

  if (!directory.isDirectory() || directory.isSymbolicLink())
    throw new Error('Committed resource directory is unsafe.');
  const entries = readdirSync(path.join(root, relative), { withFileTypes: true });

  if ((budget.nodes += entries.length) > 16384) throw new Error('Committed resource inventory exceeds the path bound.');

  for (const entry of entries.filter(isInventorySourceEntry)) {
    const file = relative + '/' + entry.name;

    if (entry.isSymbolicLink()) throw new Error('Committed source link forbidden.');

    if (entry.isDirectory()) committedResourcePaths(root, file, files, budget);
    else {
      if (!entry.isFile()) throw new Error('Committed source must be regular.');
      files.push(file);
    }
  }
}

/**
 * Build input path contract for a sealed committed Source tree. The committed tree
 * carries no CI build output, so the deterministic dist closure (expected runtime
 * modules plus the schemas mirror) is derived from committed paths; staged payload
 * bytes are still verified against the manifest input digests.
 */
function committedReleaseBuildInputs(packageRoot: string): string[] {
  const executable = runtimeExecutableInventory(packageRoot, 'source');
  const schemaJson = executable.filter((file) => /^schemas\/.+\.json$/.test(file));

  const files = [
    ...executable,
    ...expectedJavascriptFiles.map((file) => 'dist/src/' + file),
    ...schemaJson.map((file) => 'dist/schemas/' + file.slice('schemas/'.length)),
    ...standaloneBuildInputFiles,
  ];

  const budget = { nodes: 0 };

  for (const directory of ['instructions', 'templates', 'schemas'])
    committedResourcePaths(packageRoot, directory, files, budget);

  return [...new Set(files)].sort();
}

function targetEligibility(
  root: string,
  operation: string,
  sourceTree: string,
  committedSource?: CommittedReleaseEvidence,
) {
  const release = base(operation) + '/release.json';
  const pendingFile = '.agent/work/agent-local-release/pending.json';
  const observed = [release, pendingFile].map((file) => observation(root, file));
  const state = releaseState(releasePath(root, base(operation) + '/release.json'));
  const pending = releaseState(releasePath(root, pendingFile));
  const manifest = retargetSourceManifest(sourceTree, committedSource);
  require(isRecord(manifest) &&
    state.operation_id === operation &&
    pending.operation_id === operation &&
    state.version === pending.version &&
    state.version === manifest.version &&
    ['awaiting_assurance', 'running'].includes(state.status) &&
    !state.install_started, 'target-indexed operation is not eligible');
  sameObservations(root, observed);

  return observed;
}

function candidateAsset(
  folder: string,
  manifest: ReturnType<typeof nativeManifest>,
  seal: RetargetSeal,
  observations: readonly ReadObservation[],
) {
  const relative = 'dist/standalone/' + releaseRelative(manifest.asset?.file);
  const assetPath = folder + '/payload/' + relative;
  const assetObserved = observations.find((entry) => entry.path === assetPath);
  const archiveObserved = observations.find((entry) => entry.path === folder + '/archive.tgz');
  require(assetObserved?.identity &&
    assetObserved.identity[2] === manifest.asset.bytes &&
    assetObserved?.sha256 === manifest.asset.sha256 &&
    archiveObserved?.sha256 === seal.archive_sha256, 'candidate native bytes differ');

  return { relative, assetPath };
}

function publishedCandidateObservations(root: string, operation: string, seal: RetargetSeal) {
  const state = releaseState(releasePath(root, base(operation) + '/release.json'));
  const canonicalArchive = observation(root, archivePath(operation, archiveName(seal.pack_metadata)), binaryLimit);
  require(state.operation_id === operation &&
    state.version === seal.version &&
    state.source_binding === seal.source_binding &&
    state.tarball_sha256 === seal.archive_sha256 &&
    json(state.pack_metadata) === json(seal.pack_metadata) &&
    canonicalArchive.sha256 === seal.archive_sha256, 'published candidate differs');

  return [
    ...[
      base(operation) + '/release.json',
      '.agent/work/agent-local-release/pending.json',
      retargetStateRelative(operation),
      repair(operation) + '/plan.json',
    ].map((file) => observation(root, file, binaryLimit)),
    canonicalArchive,
  ];
}

function candidateSource(
  sourceTree: string,
  seal: RetargetSeal,
  boundSource?: BoundCommittedReleaseSource,
  committedSource?: CommittedReleaseEvidence,
) {
  const source = committedSource || boundSource ? null : releaseSourceBinding(sourceTree, true);

  const sourceBinding = boundSource
    ? readBoundRetargetSource(sourceTree, boundSource).source_binding
    : (committedSource?.source_binding ?? source?.source_binding);

  const packageManifest = retargetSourceManifest(sourceTree, committedSource);
  require(isRecord(packageManifest) &&
    seal.version === packageManifest.version &&
    seal.source_binding === sourceBinding, 'candidate Source differs');

  return { source, packageManifest };
}

function candidateManifest(
  metadata: ReturnType<typeof captureNativeMetadata>,
  version: string,
  target: NativeReleaseTarget | undefined,
  packageManifest?: ReturnType<typeof candidateSource>['packageManifest'],
) {
  const { manifest: observedManifest, pin } = metadata.read();
  const manifestValue: unknown = JSON.parse(observedManifest.bytes.toString('utf8'));
  require(parseReleaseVersion(pin) !== null, 'candidate source Bun pin differs');

  if (packageManifest)
    require(isRecord(packageManifest.engines) &&
      packageManifest.engines.bun === pin &&
      packageManifest.packageManager === `bun@${pin}`, 'candidate source Bun pin differs');
  const manifest = nativeManifest(manifestValue, version, pin);

  if (target !== undefined) require(manifest.target === target, 'candidate manifest target differs');

  return { manifest, observedManifest };
}

/** Read only: exact sealed archive-owned bytes; no generated Source output or qualification. */

export function readNativeRetargetCandidate({
  root,
  operation,
  published = false,
  target,
  sourceRoot,
  boundSource,
  committedSource,
}: {
  root: string;
  operation: string;
  published?: boolean;
  target?: NativeReleaseTarget;
  sourceRoot?: string | undefined;
  boundSource?: BoundCommittedReleaseSource | undefined;
  committedSource?: CommittedReleaseEvidence | undefined;
}) {
  require(releaseIdPattern.test(operation), 'operation invalid');
  require(target === undefined || !published, 'target-indexed candidate has not acquired published authority');

  if (committedSource)
    require(!boundSource &&
      sourceRoot === undefined &&
      committedSource.repositoryRoot === realpathSync(root), 'committed retarget Source belongs to another repository');
  const sourceTree = sourceRoot ?? root;

  const eligibilityObservations =
    target === undefined ? [] : targetEligibility(root, operation, sourceTree, committedSource);

  if (published) assertReleaseRetargetSettled(root, operation);
  const layout = candidateLayout(operation, target);
  const { folder } = layout;
  const metadata = captureNativeMetadata(folder);
  const { seal, observations } = candidateSeal(root, operation, layout, metadata.files);
  observations.push(...eligibilityObservations);
  const { source, packageManifest } = candidateSource(sourceTree, seal, boundSource, committedSource);
  const { manifest, observedManifest } = candidateManifest(metadata, seal.version, target, packageManifest);
  assertNativeBuildInputs(
    releasePath(root, folder + '/payload'),
    manifest,
    folder,
    observations,
    seal.pack_metadata[0].files,
  );
  const { relative, assetPath } = candidateAsset(folder, manifest, seal, observations);

  if (published) observations.push(...publishedCandidateObservations(root, operation, seal));

  if (source) {
    require(source.observations, 'Source observations missing');
    observations.push(...source.observations.map((entry) => ({ ...entry, sourceRoot: sourceTree })));
  }

  return {
    operation_id: operation,
    version: seal.version,
    source_binding: seal.source_binding,
    candidate_digest: seal.digest,
    pack_metadata: seal.pack_metadata,
    archive_sha256: seal.archive_sha256,
    manifest,
    manifest_sha256: observedManifest.sha256,
    asset: { ...manifest.asset, path: releasePath(root, assetPath), relative, target: manifest.target },
    observations,
  };
}

/** Recheck the same read observation after an asynchronous controller boundary without a second byte scan. */

export function recheckNativeRetargetCandidate(root: string, candidate: { observations: ReadObservation[] }) {
  sameObservations(root, candidate.observations);
}

function candidateSchema(candidate: JsonRecord) {
  const { schema } = candidate;
  const target = schema === 'VidaNativeRetargetCandidate/v2' ? candidate.target : undefined;
  keys(candidate, target === undefined ? candidateFields : [...candidateFields, 'target']);
  require(schema === 'VidaNativeRetargetCandidate/v1' ||
    (schema === 'VidaNativeRetargetCandidate/v2' &&
      (target === 'bun-linux-x64' || target === 'bun-windows-x64')), 'candidate identity differs');

  return { schema, target };
}

function nativeCandidate(candidateValue: JsonValue, operation: string): NativeCandidate {
  require(isRecord(candidateValue), 'candidate identity differs');
  const { schema, target } = candidateSchema(candidateValue);
  require(candidateValue.operation_id === operation &&
    isStringValue(candidateValue.version) &&
    isStringValue(candidateValue.source_binding) &&
    SHA256_HEX.test(candidateValue.source_binding) &&
    isStringValue(candidateValue.archive), 'candidate identity differs');

  const candidate: NativeCandidate = {
    ...candidateValue,
    schema,
    operation_id: candidateValue.operation_id,
    version: candidateValue.version,
    source_binding: candidateValue.source_binding,
    archive: candidateValue.archive,
    pack_metadata: packMetadata(candidateValue.pack_metadata),
  };

  if (target !== undefined) Object.assign(candidate, { target });

  return candidate;
}

function candidateArchiveLayout(files: readonly PackFile[]) {
  require(files.length <= 16384 &&
    new Set(files.map((file) => file.path.toLowerCase())).size ===
      files.length, 'candidate inventory ambiguous or oversized');
  const fileSizes = new Map(files.map(({ path: name, size }) => ['package/' + name, size]));
  const directories = new Set(['package']);

  for (const file of fileSizes.keys()) {
    let parent = path.posix.dirname(file);

    while (!directories.has(parent)) {
      directories.add(parent);
      parent = path.posix.dirname(parent);
    }
  }

  return { fileSizes, directories };
}

function checkedCandidatePayload(
  root: string,
  folder: string,
  sourceTree: string,
  sourceEntries: Readonly<ReturnType<typeof releaseSourceBinding>['entries']>,
  fileSizes: ReadonlyMap<string, number>,
) {
  const metadata = captureNativeMetadata(folder);
  const payload = inventory(root, folder + '/payload', { capture: metadata.files });
  require(payload.length === fileSizes.size, 'candidate payload inventory differs');
  const sourceDigests = new Map(sourceEntries.map(({ path: file, sha256 }) => [file, sha256]));

  for (const entry of payload) {
    const relative = entry.path.slice((folder + '/payload/').length);
    require(entry.identity && fileSizes.get('package/' + relative) === entry.identity[2], 'candidate payload differs');

    if (!relative.startsWith('dist/')) {
      const sourceFile = 'packages/agent/' + relative;
      const expected = sourceDigests.get(sourceFile) ?? sha(read(sourceTree, sourceFile, binaryLimit));
      require(expected === entry.sha256, 'candidate packaged Source differs');
    }
  }

  return { metadata, payload, sourceDigests };
}

function assertCandidateAsset(folder: string, payload: readonly ReadObservation[], native: StandaloneManifest) {
  const asset = payload.find(
    (entry) => entry.path === folder + '/payload/dist/standalone/' + releaseRelative(native.asset?.file),
  );

  require(asset &&
    asset.identity &&
    asset.sha256 === native.asset.sha256 &&
    asset.identity[2] === native.asset.bytes, 'native asset differs');
}

function requireStageChannel(candidate: NativeCandidate, original: EligibleRelease) {
  require(packedDistribution(original.pack_metadata) === 'npm' &&
    candidate.version === original.version &&
    packedDistribution(candidate.pack_metadata) === 'native', 'candidate channel or version differs');
}

function requireStageArchive(operation: string, candidate: NativeCandidate, original: EligibleRelease) {
  releaseRelative(candidate.archive);
  require(candidate.pack_metadata[0].filename === original.pack_metadata[0].filename &&
    candidate.archive !==
      archivePath(operation, original.pack_metadata[0].filename), 'candidate archive location differs');
}

function requireMatchingStage(seal: RetargetSeal, candidate: NativeCandidate, input: ReadObservation) {
  require(seal.source_binding === candidate.source_binding &&
    json(seal.pack_metadata) === json(candidate.pack_metadata) &&
    seal.archive_sha256 === input.sha256, 'existing candidate stage differs');
}

/** Consume an already formed archive. This does not build, execute, install or qualify it. */

export async function stageNativeRetargetCandidate({
  root,
  operation,
  candidateFile,
  sourceRoot,
  boundSource,
  guard,
}: {
  root: string;
  operation: string;
  candidateFile: string;
  sourceRoot?: string | undefined;
  boundSource?: BoundCommittedReleaseSource | undefined;
  guard?: (() => void) | undefined;
}): Promise<{ status: 'staged'; operation_id: string; version: string }> {
  require(isStringValue(candidateFile) &&
    !path.isAbsolute(candidateFile), 'candidate input must be repository relative');
  const candidateValue = object(root, releaseRelative(candidateFile));
  const candidate = nativeCandidate(candidateValue, operation);
  const sourceTree = sourceRoot ?? root;
  require(!boundSource || boundSource.sourceRoot === sourceTree, 'candidate committed Source root differs');

  const guardStage = () => {
    guard?.();

    if (boundSource) require(boundSource.matchesSource(), 'Source changed during staging');
  };

  const original = eligible(root, operation, sourceTree);
  requireStageChannel(candidate, original);

  const candidateEntries = () => {
    const source = boundSource?.readBinding() ?? releaseSourceBinding(sourceTree);
    require(candidate.source_binding === source.source_binding, 'candidate Source differs');

    return source.entries;
  };

  const unboundEntries = boundSource ? undefined : candidateEntries();
  requireStageArchive(operation, candidate, original);

  const { archive: selected, observed: input } = observeSelectedTarball(
    root,
    candidate.archive,
    candidate.pack_metadata,
    candidate.version,
  );

  const files = candidate.pack_metadata[0].files;
  const { fileSizes, directories } = candidateArchiveLayout(files);

  const layout = candidateLayout(operation, candidate.target),
    { folder } = layout,
    api = await access(root);

  guard?.();
  const sourceEntries = unboundEntries ?? candidateEntries();
  sameObservations(root, [input]);

  if (identity(root, folder + '/seal.json')) {
    const { seal } = candidateSeal(root, operation, layout);
    requireMatchingStage(seal, candidate, input);
    sameObservations(root, [input]);

    return { status: 'staged', operation_id: operation, version: seal.version };
  }

  reserve(root, folder); // Existing incomplete staging is UNKNOWN and is never reconstructed.
  await api.copyIn(folder + '/archive.tgz', selected);
  const archive = observation(root, folder + '/archive.tgz', binaryLimit);
  require(archive.sha256 && archive.sha256 === input.sha256, 'candidate staged archive differs');
  guardStage();
  sameObservations(root, [input, archive]);
  releaseDirectory(root, folder + '/payload');
  await extractArchive({
    archivePath: releasePath(root, folder + '/archive.tgz'),
    destDir: releasePath(root, folder + '/payload'),
    kind: 'tar',
    tarGzip: true,
    stripComponents: 1,
    timeoutMs: 0,
    entryModes: 'clamp',
    onFiltered: 'reject-archive',
    limits: {
      maxArchiveBytes: binaryLimit,
      maxEntries: 32768,
      maxExtractedBytes: 1024 * 1024 * 1024,
      maxEntryBytes: binaryLimit,
      maxMetaEntryBytes: textLimit,
      maxEntryPathComponents: 64,
    },
    entryFilter: (entry) => {
      const name = entry.path.replace(/\/$/, '');

      if (entry.kind === 'directory' && directories.has(name)) return 'extract';

      return entry.kind === 'file' && fileSizes.get(name) === entry.size ? 'extract' : 'skip';
    },
  });
  sameObservations(root, [input, archive]);

  const { metadata, payload, sourceDigests } = checkedCandidatePayload(
    root,
    folder,
    sourceTree,
    sourceEntries,
    fileSizes,
  );

  const { manifest: native } = candidateManifest(metadata, candidate.version, candidate.target);
  const packageRoot = path.join(sourceTree, 'packages/agent');
  assertNativeBuildInputs(
    packageRoot,
    native,
    folder,
    payload,
    files,
    sourceRoot === undefined ? undefined : committedReleaseBuildInputs(packageRoot),
    sourceDigests,
  );

  assertCandidateAsset(folder, payload, native);
  sameObservations(root, [input]);

  if (!boundSource)
    require(candidate.source_binding ===
      releaseSourceBinding(sourceTree).source_binding, 'Source changed during staging');
  guardStage();
  sameObservations(root, [input, archive]);
  const validated = new Map([archive, ...payload].map((entry) => [entry.path, entry]));
  const entries = inventory(root, folder, { validated }).map(({ path: file, sha256 }) => ({ path: file, sha256 }));

  const staged = {
    ...layout.header,
    operation_id: operation,
    version: candidate.version,
    source_binding: candidate.source_binding,
    pack_metadata: candidate.pack_metadata,
    archive_sha256: archive.sha256,
    entries,
  };

  await api.create(folder + '/seal.json', json(sealed(staged)));

  return { status: 'staged', operation_id: operation, version: candidate.version };
}

// Preserve receipt files and their referenced logs. Source-seal entries are Source inputs, not receipts.

function isRetainedReceipt(relative: string, operation: string) {
  return (
    relative.endsWith('.json') &&
    relative !== base(operation) + '/preparation.json' &&
    !relative.endsWith('/source-seal.json') &&
    !relative.endsWith('/release.json')
  );
}

function retainedFiles(root: string, operation: string, original: EligibleRelease): string[] {
  const files = new Set([
    base(operation) + '/release.json',
    '.agent/work/agent-local-release/pending.json',
    archivePath(operation, archiveName(original.pack_metadata)),
  ]);

  const retainDirectory = (relative: string) =>
    visitReleaseFiles(root, relative, (file, { stat }) => {
      require(stat.isFile() &&
        stat.nlink === 1n &&
        stat.size <= BigInt(binaryLimit), 'release file unsafe or oversized');
      files.add(file);
      require(files.size <= 4096, 'receipt closure oversized');
    });

  const retainPath = (relative: string) => {
    const stat = lstatSync(releasePath(root, relative));
    require(stat.isFile() || stat.isDirectory(), 'release file unsafe or oversized');

    if (stat.isDirectory()) retainDirectory(relative);
    else files.add(relative);
  };

  const success = '.agent/work/agent-local-release/successful.json';

  if (identity(root, success)) files.add(success);

  for (const name of readdirSync(releasePath(root, base(operation)))) {
    if (name === 'retarget' || /^worker\.sqlite(?:-wal|-shm|-journal)?$/.test(name)) continue;
    retainPath(base(operation) + '/' + name);
  }

  const rejectStagingReference = (relative: string) => {
    const staging = repair(operation);
    require(relative !== staging && !relative.startsWith(staging + '/'), 'receipt cannot reference repair staging');
  };

  const retainInputs = (inputs: JsonValue): void => {
    if (!Array.isArray(inputs)) return visit(inputs);

    for (const input of inputs) {
      if (!isStringValue(input)) continue;
      rejectStagingReference(input);

      if (input.startsWith('.tmp/')) {
        releaseRelative(input);
        retainPath(input);
      }
    }
  };

  const visit = (value: JsonValue) => {
    if (!value || !isObjectValue(value)) return;

    for (const [key, child] of Object.entries(value)) {
      if (['path', 'reverse_path', 'scope_path', 'clear_path'].includes(key) && isStringValue(child)) {
        releaseRelative(child);
        rejectStagingReference(child);
        files.add(child);
      } else if (key === 'inputs') {
        retainInputs(child);
      } else if (key !== 'entries' && key !== 'files') visit(child);
    }
  };

  for (const relative of files) {
    require(files.size <= 4096, 'receipt closure oversized');

    if (isRetainedReceipt(relative, operation)) visit(object(root, relative));
  }

  return [...files].sort();
}

const planFields = [
  'schema',
  'operation_id',
  'version',
  'actor',
  'source_binding',
  'candidate_digest',
  'before',
  'custody',
  'release_after',
  'archive_before',
  'archive_after',
];

const stateFields = ['schema', 'operation_id', 'plan_digest', 'phase', 'release_after_sha256'];

function assertPlanAttribution(plan: JsonRecord, operation: string) {
  require(plan.operation_id === operation &&
    releaseIdPattern.test(operation) &&
    isStringValue(plan.actor) &&
    plan.actor.trim() &&
    plan.actor.length <= 256, 'repair plan identity or closure differs');
}

function assertPlanClosure(plan: JsonRecord, operation: string): asserts plan is JsonRecord & { custody: unknown[] } {
  require(Array.isArray(plan.before) &&
    plan.before.length === 3 &&
    json(plan.before.map(observationPath)) ===
      json([
        '.agent/work/agent-local-release/pending.json',
        '.agent/work/agent-local-release/successful.json',
        base(operation) + '/release.json',
      ]) &&
    Array.isArray(plan.custody) &&
    plan.custody.length > 0 &&
    plan.custody.length <= 4096, 'repair plan identity or closure differs');
}

function assertRetargetPlan(plan: JsonRecord): asserts plan is RetargetPlan {
  require(isStringValue(plan.version) &&
    isStringValue(plan.source_binding) &&
    isStringValue(plan.candidate_digest) &&
    isStringValue(plan.archive_before) &&
    isStringValue(plan.archive_after) &&
    isStringValue(plan.digest) &&
    isRecord(plan.release_after) &&
    Array.isArray(plan.before) &&
    Array.isArray(plan.custody), 'repair plan fields invalid');
}

function loadPlan(root: string, operation: string): RetargetPlan {
  const plan = unseal(object(root, repair(operation) + '/plan.json'), 'VidaReleaseRetargetPlan/v1', planFields);
  assertPlanAttribution(plan, operation);
  assertPlanClosure(plan, operation);

  for (const [index, entry] of plan.custody.entries()) {
    keys(entry, ['path', 'sha256', 'copy']);
    require(isStringValue(entry.path) &&
      isStringValue(entry.sha256) &&
      isStringValue(entry.copy), 'custody fields invalid');
    releaseRelative(entry.path);
    require(entry.copy === repair(operation) + '/custody/files/' + index &&
      SHA256_HEX.test(entry.sha256), 'custody entry differs');
  }

  require(new Set(plan.custody.map((entry) => observationPath(entry).toLowerCase())).size ===
    plan.custody.length, 'custody aliases');
  assertRetargetPlan(plan);
  require(plan.archive_before !== plan.archive_after, 'archive images must differ');

  return plan;
}

function observePlan(root: string, operation: string, plan: RetargetPlan): ReadObservation {
  const image = observation(root, repair(operation) + '/plan.json');
  require(loadPlan(root, operation).digest === plan.digest, 'repair plan changed');

  return image;
}

async function savePhase(
  api: Awaited<ReturnType<typeof safeRoot>>,
  operation: string,
  plan: RetargetPlan,
  phase: string,
  assertBeforeMutation: () => void,
): Promise<string> {
  const image = json(
    sealed({
      schema: 'VidaReleaseRetargetState/v1',
      operation_id: operation,
      plan_digest: plan.digest,
      phase,
      release_after_sha256: sha(json(plan.release_after)),
    }),
  );

  await api.write(retargetStateRelative(operation), image, { assertBeforeMutation });

  return sha(image);
}

function pointers(root: string, operation: string): ReadObservation[] {
  return [
    '.agent/work/agent-local-release/pending.json',
    '.agent/work/agent-local-release/successful.json',
    base(operation) + '/release.json',
  ].map((file) => observation(root, file));
}

export async function inspectReleaseRetarget({
  root,
  operation,
  sourceRoot,
}: {
  root: string;
  operation: string;
  sourceRoot?: string | undefined;
}): Promise<Record<string, CanonicalJsonValue>> {
  const original = eligible(root, operation, sourceRoot);
  const file = repair(operation) + '/plan.json';

  if (identity(root, file)) {
    const plan = loadPlan(root, operation);
    const state = planningState(root, operation, plan);

    return {
      status: structuredJsonValue(state?.phase ?? 'unknown_missing_phase'),
      operation_id: operation,
      version: plan.version,
      qualified: false,
    };
  }

  return { status: 'requires_staged_candidate', operation_id: operation, version: original.version, qualified: false };
}

function planningState(root: string, operation: string, plan: RetargetPlan): JsonRecord | null {
  if (!identity(root, retargetStateRelative(operation))) return null;
  const state = decodeRetargetRecord(read(root, retargetStateRelative(operation)), 'VidaReleaseRetargetState/v1');
  require(state.operation_id === operation &&
    state.plan_digest === plan.digest &&
    state.release_after_sha256 === sha(json(plan.release_after)), 'planning reservation differs');

  return state;
}

function custodyAbsent(root: string, operation: string): boolean {
  return !lstatSync(releasePath(root, repair(operation) + '/custody', true), { throwIfNoEntry: false });
}

type RetargetPhaseOptions = {
  onPhase?: ((phase: string) => void | Promise<void>) | undefined;
  guard?: (() => void) | undefined;
  boundSource?: BoundCommittedReleaseSource | undefined;
};

async function finishPlanning(
  root: string,
  operation: string,
  plan: RetargetPlan,
  { onPhase, guard, sourceRoot, boundSource }: RetargetPhaseOptions & { sourceRoot?: string | undefined } = {},
  frozenInputs?: ReadObservation[],
  frozenCandidate?: { seal: RetargetSeal; observations: ReadObservation[] },
): Promise<Record<string, CanonicalJsonValue>> {
  const { seal, observations: staged } = frozenCandidate ?? candidateSeal(root, operation),
    original = eligible(root, operation, sourceRoot);

  require(seal.digest === plan.candidate_digest &&
    seal.version === plan.version &&
    original.tarball_sha256 === plan.archive_before &&
    json({
      ...original,
      pack_metadata: seal.pack_metadata,
      source_binding: seal.source_binding,
      tarball_sha256: seal.archive_sha256,
    }) === json(plan.release_after), 'planning continuity differs');

  const stable =
    frozenInputs ??
    plan.custody
      .map((entry) => {
        const observed = observation(root, entry.path, binaryLimit);
        require(observed.sha256 === entry.sha256, 'planning preimage changed');

        return observed;
      })
      .concat(staged, sourceObservations(sourceRoot ?? root, plan.source_binding, boundSource));

  require(json(retainedFiles(root, operation, original)) ===
    json(plan.custody.map((entry) => entry.path)), 'planning receipt closure changed');
  const before = pointers(root, operation);
  require(json(before.map((entry) => entry.sha256)) ===
    json(plan.before.map((entry) => entry.sha256)), 'planning pointers changed');
  stable.push(observePlan(root, operation, plan));
  const api = await access(root);
  const custody = repair(operation) + '/custody';
  const stateFile = retargetStateRelative(operation);

  const checkInputs = (phaseImage: ReadObservation) => {
    guard?.();
    assertBoundRetargetSourceCurrent(boundSource);
    eligible(root, operation, sourceRoot);
    sameObservations(root, stable.concat(before, phaseImage));
  };

  await withReleaseRepairLocks(root, operation, async () => {
    let phaseImage = observation(root, stateFile);
    const existingPhase = planningState(root, operation, plan);
    require(!existingPhase || existingPhase.phase === 'planning', 'planning phase differs');

    if (!existingPhase) {
      const expected = await savePhase(api, operation, plan, 'planning', () => checkInputs(phaseImage));
      phaseImage = observePublishedImage(root, stateFile, expected);
      await onPhase?.('planning_recovered');
    }

    checkInputs(phaseImage);
    require(custodyAbsent(root, operation), 'partial custody UNKNOWN; no reconstruction');
    reserve(root, custody);
  });
  await onPhase?.('custody_reserved');

  for (const entry of plan.custody) await api.copyIn(entry.copy, releasePath(root, entry.path), { mkdir: true });

  for (const entry of plan.custody) {
    const copy = observation(root, entry.copy, binaryLimit);
    require(copy.sha256 === entry.sha256, 'custody copy differs');
    stable.push(copy);
  }

  const sealPath = custody + '/seal.json';

  const sealBytes = json(
    sealed({ schema: 'VidaReleaseRetargetCustody/v1', operation_id: operation, entries: plan.custody }),
  );

  await api.create(sealPath, sealBytes);
  stable.push(observePublishedImage(root, sealPath, sha(sealBytes)));
  await api.copyIn(custody + '/publication.tgz', releasePath(root, repair(operation) + '/candidate/archive.tgz'));
  const publication = observation(root, custody + '/publication.tgz', binaryLimit);
  require(publication.sha256 === plan.archive_after, 'custody publication differs');
  stable.push(publication);
  await onPhase?.('custody_ready');
  await withReleaseRepairLocks(root, operation, () => {
    const phaseImage = observation(root, stateFile);
    require(planningState(root, operation, plan)?.phase === 'planning', 'planning reservation changed');

    return savePhase(api, operation, plan, 'custody', () => checkInputs(phaseImage));
  });

  return { status: 'planned', operation_id: operation, version: plan.version };
}

export async function planReleaseRetarget(
  {
    root,
    operation,
    actor,
    sourceRoot,
  }: { root: string; operation: string; actor: unknown; sourceRoot?: string | undefined },
  { onPhase, guard, boundSource }: RetargetPhaseOptions = {},
): Promise<Record<string, CanonicalJsonValue>> {
  require(isStringValue(actor) && actor.trim() && actor.length <= 256, 'repair actor missing');
  const existing = repair(operation) + '/plan.json';

  if (identity(root, existing)) {
    const plan = loadPlan(root, operation);
    require(plan.actor === actor, 'repair attribution differs');
    const state = planningState(root, operation, plan);

    if (!state || state.phase === 'planning')
      return finishPlanning(root, operation, plan, { onPhase, guard, sourceRoot, boundSource });

    return inspectReleaseRetarget({ root, operation, sourceRoot });
  }

  const sourceTree = sourceRoot ?? root,
    original = eligible(root, operation, sourceTree),
    { seal, observations: staged } = candidateSeal(root, operation);

  require(packedDistribution(original.pack_metadata) === 'npm' &&
    seal.version === original.version, 'original or candidate binding differs');
  const sources = sourceObservations(sourceTree, seal.source_binding, boundSource);
  const archive = archivePath(operation, archiveName(original.pack_metadata));
  const { observed: archiveBefore } = observeSelectedTarball(root, archive, original.pack_metadata, original.version);
  require(archiveBefore.sha256 === original.tarball_sha256, 'original archive differs');
  require(archiveBefore.sha256 !== seal.archive_sha256, 'archive images must differ');

  const before = pointers(root, operation),
    retained = retainedFiles(root, operation, original).map((file) =>
      file === archive ? archiveBefore : observation(root, file, file.endsWith('.tgz') ? binaryLimit : textLimit),
    );

  const api = await access(root),
    custody = repair(operation) + '/custody';

  const preserved = retained.map((entry, i) => retainedCustodyEntry(entry, custody + '/files/' + i));

  const release_after = {
    ...original,
    pack_metadata: seal.pack_metadata,
    source_binding: seal.source_binding,
    tarball_sha256: seal.archive_sha256,
  };

  const releaseAfter: EligibleRelease = release_after;

  const planBody: RetargetPlanBody = {
    schema: 'VidaReleaseRetargetPlan/v1',
    operation_id: operation,
    version: original.version,
    actor,
    source_binding: seal.source_binding,
    candidate_digest: seal.digest,
    before,
    custody: preserved,
    release_after: releaseAfter,
    archive_before: original.tarball_sha256,
    archive_after: seal.archive_sha256,
  };

  const plan = sealed(planBody);
  const stable = retained.concat(staged, sources);

  const checkInputs = (effects: ReadObservation[]) => {
    guard?.();
    assertBoundRetargetSourceCurrent(boundSource);
    eligible(root, operation, sourceTree);
    sameObservations(root, stable.concat(before, effects));
  };

  await withReleaseRepairLocks(root, operation, async () => {
    const stateFile = retargetStateRelative(operation);
    const absentPhase = observation(root, stateFile);
    require(absentPhase.identity === null, 'planning reservation differs');
    const planImage = json(plan);
    await api.create(existing, planImage, { assertBeforeMutation: () => checkInputs([absentPhase]) });
    const planReadback = observePublishedImage(root, existing, sha(planImage));
    await savePhase(api, operation, plan, 'planning', () => checkInputs([planReadback, absentPhase]));
  });
  await onPhase?.('planning');

  return finishPlanning(root, operation, plan, { onPhase, guard, sourceRoot, boundSource }, stable, {
    seal,
    observations: staged,
  });
}

function readRetargetPreviousRelease(root: string, plan: RetargetPlan) {
  const previousReleasePath = base(plan.operation_id) + '/release.json';
  const previousCopy = plan.custody.find((entry) => entry.path === previousReleasePath);
  require(previousCopy &&
    previousCopy.sha256 ===
      plan.before[2]?.sha256, 'completed retarget previous release custody differs from the frozen before pointer');
  const bytes = read(root, previousCopy.copy);
  require(sha(bytes) === previousCopy.sha256, 'completed retarget custody copy differs');

  const previous = decodeReleaseStateBytes(bytes);
  const previousArchivePath = archivePath(plan.operation_id, archiveName(packMetadata(previous.pack_metadata)));
  const previousArchive = plan.custody.find((entry) => entry.path === previousArchivePath);
  require(previousArchive?.sha256 === plan.archive_before, 'completed retarget previous archive receipt differs');

  return previous;
}

function decodeRetargetRecord(bytes: Buffer, schema: 'VidaReleaseRetargetState/v1' | 'VidaReleaseRetargetCustody/v1') {
  const fields = schema === 'VidaReleaseRetargetState/v1' ? stateFields : ['schema', 'operation_id', 'entries'];

  return unseal(jsonValue(JSON.parse(bytes.toString('utf8'))), schema, fields);
}

function observeCustodySeal(root: string, plan: RetargetPlan, phase: 'apply' | 'handoff'): ReadObservation {
  const file = repair(plan.operation_id) + '/custody/seal.json';
  const before = identity(root, file);
  const bytes = read(root, file);
  require(before && json(before) === json(identity(root, file)), 'repair input changed during read');

  const seal = decodeRetargetRecord(bytes, 'VidaReleaseRetargetCustody/v1');

  require(seal.operation_id === plan.operation_id && json(seal.entries) === json(plan.custody), phase === 'handoff'
    ? 'completed retarget custody seal differs'
    : 'custody seal differs');

  return { path: file, identity: before, sha256: sha(bytes) };
}

function observeRetainedCustody(
  root: string,
  plan: RetargetPlan,
  observations: ReadObservation[],
  phase: 'apply' | 'handoff',
) {
  const archive = archivePath(plan.operation_id, archiveName(plan.release_after.pack_metadata));
  const completed = phase === 'handoff';

  for (const entry of plan.custody) {
    const copy = observation(root, entry.copy, binaryLimit);
    require(copy.sha256 === entry.sha256, completed ? 'completed retarget custody copy differs' : 'custody changed');
    observations.push(copy);

    if (entry.path === archive || plan.before.some((before) => before.path === entry.path)) continue;
    const retained = observation(root, entry.path, entry.path.endsWith('.tgz') ? binaryLimit : textLimit);
    require(retained.sha256 === entry.sha256, completed
      ? 'completed retarget retained receipt differs'
      : 'retained receipt changed');
    observations.push(retained);
  }
}

function readRetargetPointers(root: string, plan: RetargetPlan) {
  const current = pointers(root, plan.operation_id);
  const unchangedPointers = current.slice(0, 2);

  for (const pointer of plan.before.slice(0, 2))
    require(unchangedPointers.find((entry) => entry.path === pointer.path)?.sha256 ===
      pointer.sha256, 'original pointer changed');
  const currentRelease = current[2];
  const beforeRelease = plan.before[2];
  require(currentRelease && beforeRelease, 'release pointer observations missing');
  const releaseHash = currentRelease.sha256;
  const beforeHash = beforeRelease.sha256;
  const afterBytes = json(plan.release_after);
  const afterHash = sha(afterBytes);
  require(beforeHash !== afterHash && (releaseHash === beforeHash || releaseHash === afterHash), 'release UNKNOWN');

  return { unchangedPointers, currentRelease, afterBytes, afterHash, releasePublished: releaseHash === afterHash };
}

// A write can lead its acknowledgement by one effect. Missing or planning state precedes both writes.
function repairResumePhase(phase: string | undefined, archivePublished: boolean, releasePublished: boolean) {
  if (phase === undefined || phase === 'planning') {
    require(!archivePublished && !releasePublished, phase === undefined
      ? 'missing phase after effects'
      : 'planning phase effects UNKNOWN');

    return 'custody';
  }

  if (phase === 'complete') return phase;

  const permitted =
    phase === 'custody' ? !releasePublished : archivePublished && (phase === 'archive' || releasePublished);

  require(permitted, 'mixed repair phase UNKNOWN');

  return phase;
}

function matchesPreviousRelease(
  previousState: ReturnType<typeof readRetargetPreviousRelease>,
  plan: RetargetPlan,
  candidateMetadata: [PackMetadataEntry],
) {
  return (
    previousState.operation_id === plan.operation_id &&
    previousState.version === plan.version &&
    previousState.status === 'awaiting_assurance' &&
    !previousState.install_started &&
    previousState.tarball_sha256 === plan.archive_before &&
    packedDistribution(previousState.pack_metadata) === 'npm' &&
    packedDistribution(candidateMetadata) === 'native'
  );
}

function retargetAfterImage(
  original: ReturnType<typeof readRetargetPreviousRelease>,
  seal: Pick<RetargetSeal, 'pack_metadata' | 'source_binding' | 'archive_sha256'>,
) {
  return {
    ...original,
    pack_metadata: seal.pack_metadata,
    source_binding: seal.source_binding,
    tarball_sha256: seal.archive_sha256,
  };
}

function assertFrozenContinuity(root: string, operation: string, plan: RetargetPlan, seal: RetargetSeal) {
  const original = readRetargetPreviousRelease(root, plan);

  require(original.operation_id === operation &&
    matchesPreviousRelease(original, plan, seal.pack_metadata) &&
    seal.archive_sha256 === plan.archive_after &&
    seal.version === plan.version &&
    seal.source_binding === plan.source_binding &&
    json(retargetAfterImage(original, seal)) === json(plan.release_after), 'frozen three-field continuity differs');
}

/** Known-phase reconciliation only. The optional observer is a fault-test seam, never a CLI input. */

export async function applyReleaseRetarget(
  { root, operation, sourceRoot }: { root: string; operation: string; sourceRoot?: string | undefined },
  { onPhase, guard, boundSource }: RetargetPhaseOptions = {},
): Promise<Record<string, CanonicalJsonValue>> {
  const sourceTree = sourceRoot ?? root;
  const plan = loadPlan(root, operation);
  const phase = planningState(root, operation, plan);

  if ((!phase || phase.phase === 'planning') && custodyAbsent(root, operation))
    await finishPlanning(root, operation, plan, { onPhase, guard, sourceRoot, boundSource });
  const { seal, observations: staged } = candidateSeal(root, operation);
  require(seal.digest === plan.candidate_digest, 'frozen candidate differs');

  const stable = staged.concat(
    observeCustodySeal(root, plan, 'apply'),
    sourceObservations(sourceTree, plan.source_binding, boundSource),
  );

  observeRetainedCustody(root, plan, stable, 'apply');

  assertFrozenContinuity(root, operation, plan, seal);
  const archive = archivePath(operation, archiveName(plan.release_after.pack_metadata));
  const observedArchive = observation(root, archive, binaryLimit);
  const publication = observation(root, repair(operation) + '/custody/publication.tgz', binaryLimit);
  require(observedArchive.sha256 === plan.archive_before ||
    observedArchive.sha256 === plan.archive_after, 'archive UNKNOWN');
  const expectedPublication = observedArchive.sha256 === plan.archive_before ? plan.archive_after : null;
  require(publication.sha256 === expectedPublication, 'publication stage missing or changed');
  stable.push(observePlan(root, operation, plan));
  const api = await access(root);

  return withReleaseRepairLocks(root, operation, async () => {
    const original = eligible(root, operation, sourceTree);

    const { unchangedPointers, currentRelease, afterBytes, afterHash, releasePublished } = readRetargetPointers(
      root,
      plan,
    );

    let releaseImage = currentRelease;
    require(original.version === plan.version, 'original version changed');
    const stateFile = retargetStateRelative(operation);
    const stateIdentity = identity(root, stateFile);
    const stateBytes = stateIdentity && read(root, stateFile);

    const state = stateBytes && decodeRetargetRecord(stateBytes, 'VidaReleaseRetargetState/v1');

    assertRepairPhase(state, operation, plan.digest, afterHash);

    let stateImage: ReadObservation = {
      path: stateFile,
      identity: stateIdentity,
      sha256: stateBytes && sha(stateBytes),
    };

    let archiveImage = observedArchive;
    let publicationImage = publication;

    const assertCurrent = () => {
      guard?.();
      assertBoundRetargetSourceCurrent(boundSource);
      sameObservations(
        root,
        stable.concat(unchangedPointers, releaseImage, stateImage, archiveImage, publicationImage),
      );
    };

    const acknowledge = async (next: string) => {
      const expected = await savePhase(api, operation, plan, next, assertCurrent);
      stateImage = observePublishedImage(root, stateFile, expected);
    };

    const archivePublished = observedArchive.sha256 === plan.archive_after;
    const phase = repairResumePhase(state?.phase, archivePublished, releasePublished);

    if (phase === 'complete') {
      assertCurrent();
      require(releasePublished && archivePublished, 'complete postcondition changed');

      return { status: 'complete', operation_id: operation, version: plan.version, qualified: false };
    }

    if (!archivePublished) {
      await api.move(publication.path, archive, { overwrite: true, assertBeforeMutation: assertCurrent });
      archiveImage = observeMovedArchive(root, archive, publication);
      publicationImage = { path: publication.path, identity: null, sha256: null };
      await onPhase?.('archive_effect');
    }

    if (phase === 'custody') {
      await acknowledge('archive');
      await onPhase?.('archive');
    }

    if (!releasePublished) {
      await api.write(releaseImage.path, afterBytes, { assertBeforeMutation: assertCurrent });
      releaseImage = observePublishedImage(root, releaseImage.path, afterHash);
      await onPhase?.('release_effect');
    }

    if (phase !== 'release') {
      await acknowledge('release');
      await onPhase?.('release');
    }

    await acknowledge('complete');

    return { status: 'complete', operation_id: operation, version: plan.version, qualified: false };
  });
}

type CompletedRetargetHandoff = {
  operation_id: string;
  version: string;
  plan_digest: string;
  previous: ReturnType<typeof completedRetargetPreviousRelease>;
  previous_archive_sha256: string;
  current: EligibleRelease;
  current_archive_sha256: string;
};

function completedRetargetPlan(
  root: string,
  operation: string,
): { plan: RetargetPlan; planBefore: ReadObservation; stateBefore: ReadObservation } | null {
  require(releaseIdPattern.test(operation), 'operation invalid');
  const planBefore = observation(root, repair(operation) + '/plan.json');

  if (planBefore.identity === null) return null;
  assertReleaseRetargetSettled(root, operation);

  const plan = loadPlan(root, operation),
    stateBefore = observation(root, retargetStateRelative(operation)),
    state = planningState(root, operation, plan);

  require(state?.phase === 'complete', 'retarget handoff is not at its exact complete phase');

  return { plan, planBefore, stateBefore };
}

/** Read the historical SDK image for a refusal before opening the native payload. */
export function readCompletedPublicationRetargetBeforeimage(
  root: string,
  operation: string,
): Pick<CompletedRetargetHandoff, 'previous' | 'previous_archive_sha256'> | null {
  const phase = retargetStateRelative(operation);

  if (!identity(root, repair(operation) + '/plan.json') || !identity(root, phase)) return null;
  const state = object(root, phase);

  if (!isRecord(state) || state.phase !== 'complete') return null;
  const completed = completedRetargetPlan(root, operation);
  const basis = completed?.plan.release_after.install_basis;

  if (!completed || basis?.mode !== 'publication') return null;
  const { plan, planBefore, stateBefore } = completed;
  const previous = completedRetargetPreviousRelease(root, plan, plan.release_after.pack_metadata);

  if (json(previous.install_basis) !== json(basis)) return null;
  sameObservations(root, [planBefore, stateBefore]);

  return { previous, previous_archive_sha256: plan.archive_before };
}

function assertCompletedCandidate(
  operation: string,
  plan: RetargetPlan,
  published: ReturnType<typeof readNativeRetargetCandidate>,
) {
  require(published.candidate_digest === plan.candidate_digest &&
    published.operation_id === operation &&
    published.version === plan.version &&
    published.source_binding === plan.source_binding &&
    published.archive_sha256 === plan.archive_after, 'completed retarget candidate differs from the frozen plan');
}

function completedRetargetCustody(
  root: string,
  plan: RetargetPlan,
  published: ReturnType<typeof readNativeRetargetCandidate>,
) {
  return {
    previous: completedRetargetPreviousRelease(root, plan, published.pack_metadata),
    observations: completedRetargetCustodyObservations(root, plan, published),
  };
}

function completedRetargetCustodyObservations(
  root: string,
  plan: RetargetPlan,
  published: ReturnType<typeof readNativeRetargetCandidate>,
): ReadObservation[] {
  const observations = [...published.observations, observeCustodySeal(root, plan, 'handoff')];

  observeRetainedCustody(root, plan, observations, 'handoff');

  return observations;
}

function completedRetargetPreviousRelease(root: string, plan: RetargetPlan, candidateMetadata: [PackMetadataEntry]) {
  const previousState = readRetargetPreviousRelease(root, plan);
  require(matchesPreviousRelease(
    previousState,
    plan,
    candidateMetadata,
  ), 'completed retarget previous release image differs');

  const previous = {
    ...previousState,
    status: previousState.status,
    source_binding: previousState.source_binding,
    tarball_sha256: previousState.tarball_sha256,
    pack_metadata: packMetadata(previousState.pack_metadata),
  };

  return previous;
}

function assertCompletedContinuity(
  plan: RetargetPlan,
  published: ReturnType<typeof readNativeRetargetCandidate>,
  previous: ReturnType<typeof completedRetargetPreviousRelease>,
) {
  const expectedCurrent = retargetAfterImage(previous, published);

  require(published.version === plan.version &&
    json(expectedCurrent) === json(plan.release_after), 'completed retarget three-field continuity differs');
}

function matchesReleaseIdentity(record: JsonRecord, current: EligibleRelease) {
  return (
    record.operation_id === current.operation_id &&
    record.version === current.version &&
    record.source_binding === current.source_binding
  );
}

function ordinarySuccessorObservations(
  root: string,
  current: EligibleRelease,
  basis: Extract<InstallBasis, { mode: 'ordinary' }>,
  plan: RetargetPlan,
): ReadObservation[] {
  const publicationPath = base(current.operation_id) + '/publication-qualification';
  require(identity(root, publicationPath, true) ===
    null, 'completed retarget ordinary install conflicts with publication');
  const receiptPath = base(current.operation_id) + '/ordinary-install-admission.json';
  const receipt = observation(root, receiptPath);
  const admission = object(root, receiptPath);
  keys(admission, ['schema', 'operation_id', 'version', 'source_binding', 'candidate_sha256', 'formation']);
  require(receipt.sha256 === basis.admission_sha256 &&
    sha(json(admission)) === receipt.sha256 &&
    admission.schema === 'VidaOrdinaryInstallAdmission/v1' &&
    matchesReleaseIdentity(admission, current) &&
    admission.candidate_sha256 === current.tarball_sha256 &&
    basis.candidate_sha256 === current.tarball_sha256, 'completed retarget ordinary install admission differs');

  const formation = unseal(admission.formation, 'VidaLocalReleaseFormation/v2', [
    'schema',
    'authority',
    'operation_id',
    'version',
    'source_binding',
    'targets',
  ]);

  require(formation.authority === 'local_consistency_only' &&
    matchesReleaseIdentity(formation, current) &&
    Array.isArray(formation.targets) &&
    formation.targets.length === 2, 'completed retarget ordinary install formation differs');

  const results = formation.targets.map((row, index) => {
    keys(row, ['target', 'request_id', 'run_id', 'run_attempt', 'artifact_id', 'result_sha256']);
    require(row.target === (index === 0 ? 'bun-linux-x64' : 'bun-windows-x64') &&
      isStringValue(row.request_id) &&
      SHA256_HEX.test(row.request_id) &&
      isStringValue(row.result_sha256) &&
      SHA256_HEX.test(row.result_sha256), 'completed retarget ordinary install target differs');
    const target = base(current.operation_id) + '/ci/' + row.request_id;
    require(plan.custody.some(
      (entry) => entry.path === target + '/request.json',
    ), 'completed retarget ordinary install request is outside custody');
    const result = observation(root, target + '/result.json');
    require(result.sha256 === row.result_sha256, 'completed retarget ordinary install result differs');

    return result;
  });

  return [receipt, ...results, { path: publicationPath, kind: 'directory', identity: null }];
}

function completedRetargetAfterimage(
  root: string,
  operation: string,
  plan: RetargetPlan,
  observations: ReadObservation[],
  sourceRoot?: string,
  committedSource?: CommittedReleaseEvidence,
): EligibleRelease {
  const current = eligible(root, operation, sourceRoot, committedSource);
  const currentPointers = pointers(root, operation);

  if (json(current) !== json(plan.release_after)) {
    const { install_basis: basis, ...afterimage } = current;
    require(basis?.mode === 'ordinary' &&
      json(afterimage) === json(plan.release_after), 'completed retarget release afterimage differs');
    observations.push(...ordinarySuccessorObservations(root, current, basis, plan));
  }

  require(plan.before.length === 3 &&
    current.version === plan.version &&
    currentPointers.length === 3 &&
    plan.before[0]?.sha256 === currentPointers[0]?.sha256 &&
    plan.before[1]?.sha256 === currentPointers[1]?.sha256 &&
    currentPointers[2]?.sha256 === sha(json(current)), 'completed retarget before/after pointers differ');
  observations.push(...currentPointers);
  const currentArchivePath = archivePath(operation, archiveName(current.pack_metadata));
  const currentArchive = observation(root, currentArchivePath, binaryLimit);
  const publication = observation(root, repair(operation) + '/custody/publication.tgz', binaryLimit);
  require(currentArchive.sha256 === plan.archive_after &&
    publication.sha256 === null, 'completed retarget archive afterimage differs');
  observations.push(currentArchive, publication);

  return current;
}

/** Recheck only the exact completed npm-to-native receipt. This function has no repair effects. */

export async function verifyCompletedReleaseRetargetHandoff({
  root,
  operation,
  sourceRoot,
  committedSource,
}: {
  root: string;
  operation: string;
  sourceRoot?: string | undefined;
  committedSource?: CommittedReleaseEvidence | undefined;
}): Promise<CompletedRetargetHandoff | null> {
  const completed = completedRetargetPlan(root, operation);

  if (!completed) return null;
  const { plan, planBefore, stateBefore } = completed;
  // The completed afterimage below owns the canonical archive and journal checks.
  const candidate = readNativeRetargetCandidate({ root, operation, sourceRoot, committedSource });
  assertCompletedCandidate(operation, plan, candidate);

  const custody = completedRetargetCustody(root, plan, candidate),
    observations = custody.observations.concat(planBefore, stateBefore);

  assertCompletedContinuity(plan, candidate, custody.previous);
  const current = completedRetargetAfterimage(root, operation, plan, observations, sourceRoot, committedSource);
  sameObservations(root, observations);

  return Object.freeze({
    operation_id: operation,
    version: plan.version,
    plan_digest: plan.digest,
    previous: freezeReleaseImage(custody.previous),
    previous_archive_sha256: plan.archive_before,
    current: freezeReleaseImage(current),
    current_archive_sha256: plan.archive_after,
  });
}

function freezeReleaseImage<T extends Pick<EligibleRelease, 'pack_metadata'>>(image: T): Readonly<T> {
  for (const metadata of image.pack_metadata) {
    for (const file of metadata.files) Object.freeze(file);
    Object.freeze(metadata.files);
    Object.freeze(metadata);
  }

  Object.freeze(image.pack_metadata);

  return Object.freeze(image);
}

function retargetArgument(
  key: string | undefined,
  value: string | undefined,
  values: Record<string, string>,
  allowedOptions: string[],
) {
  require(isStringValue(key) &&
    isStringValue(value) &&
    value.length > 0 &&
    allowedOptions.includes(key) &&
    !Object.hasOwn(values, key), 'retarget arguments invalid');

  return { key, value };
}

export async function runReleaseRetarget(
  args: readonly string[],
  options: { onPhase?: ((phase: string) => void | Promise<void>) | undefined },
): Promise<Record<string, CanonicalJsonValue>> {
  const values: Record<string, string> = {};
  const allowedOptions = reconcileAllowedOptions('release-retarget');
  require(args.length % 2 === 0, 'retarget argument pairs differ');

  for (let i = 0; i < args.length; i += 2) {
    const key = args[i];
    const value = args[i + 1];
    const pair = retargetArgument(key, value, values, allowedOptions);
    values[pair.key] = pair.value;
  }

  assertReconcileOptionKeys(values, 'release-retarget', values['--mode'], 'retarget arguments differ from declaration');
  const rootArg = values['--project-root'];
  const operationArg = values['--operation'];
  const modeArg = values['--mode'];
  const contract = reconcileCliContracts['release-retarget'];
  require(contract, 'retarget command declaration missing');
  require(values['--kind'] === 'release-retarget' &&
    isStringValue(rootArg) &&
    isStringValue(operationArg) &&
    isStringValue(modeArg) &&
    path.isAbsolute(rootArg) &&
    releaseIdPattern.test(operationArg) &&
    contract.modes.includes(modeArg), 'retarget operation arguments invalid');
  const root = rootArg;
  const operation = operationArg;
  const input = { root, operation, actor: values['--actor'] };

  if (values['--mode'] === 'inspect') {
    require(!input.actor, 'inspect accepts no actor');

    return inspectReleaseRetarget(input);
  }

  if (values['--mode'] === 'plan') return planReleaseRetarget(input, options);
  require(!input.actor, 'apply/resume use frozen attribution');

  return applyReleaseRetarget(input, options);
}
