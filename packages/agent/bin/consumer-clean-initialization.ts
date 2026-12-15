import { createHash } from 'node:crypto';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import schema from '../schemas/consumer-clean-initialization-operation.v1.schema.json' with { type: 'json' };
import { canonicalJsonImageWithNodeLimit } from '../src/contracts/canonical-json-core.js';
import { freezeJsonValue } from '../src/contracts/public-ingress.js';
import { projectMappings } from './project-mapping-contract.ts';
import { isObjectValue } from '../src/contracts/predicate-primitives.ts';

type EffectState = 'not-started' | 'issued' | 'completed';

type CleanInventoryEntry =
  | {
      readonly type: 'file';
      readonly path: string;
      readonly identity: string;
      readonly size: number;
      readonly sha256: string;
    }
  | {
      readonly type: 'directory';
      readonly path: string;
      readonly identity: string;
      readonly children: readonly string[];
    };

interface CleanMove {
  readonly kind: 'archive' | 'project';
  readonly source: string;
  readonly target: string;
  readonly source_identity: string;
  readonly type: 'file' | 'directory';
  readonly state: EffectState;
}

interface CleanContainer {
  readonly path: string;
  readonly state: EffectState;
  readonly identity: string | null;
}

interface CleanPreparedInitialization {
  readonly intent: string;
  readonly rootIdentity: string;
  readonly bundleIdentity: string;
  readonly projectIdentities: readonly string[];
  readonly resourceDigest: string;
}

export interface ConsumerCleanInitializationOperation {
  readonly schema: 'ConsumerCleanInitializationOperation/v1';
  readonly version: 1;
  readonly operation_id: string;
  readonly root: string;
  readonly root_identity: string;
  readonly workspace_id: string;
  readonly request: {
    readonly projectRoot: string;
    readonly repository: string;
    readonly projectMappings: readonly string[];
    readonly reconcileExisting?: false;
  };
  readonly runtime: { readonly version: string; readonly bundle_identity: string; readonly resource_digest: string };
  readonly archive_root: string;
  readonly inventory: readonly CleanInventoryEntry[];
  readonly moves: readonly CleanMove[];
  readonly containers: readonly CleanContainer[];
  readonly phase: 'intent' | 'archiving' | 'archive_complete' | 'initializing' | 'complete';
  readonly prepared: CleanPreparedInitialization | null;
  readonly initialization: EffectState;
  readonly binding: string;
}

const matchesCleanInitializationSchema = new Ajv2020({
  strict: true,
  allErrors: false,
  ownProperties: true,
}).compile<ConsumerCleanInitializationOperation>(schema);

const MAX_BYTES = 8 * 1024 * 1024;
// Closed inventory, moves, containers, mappings, and prepared IDs plus directory child closure.

const MAX_NODES = 32 * 10000 + 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });

const outputs = new Map<string, 'file' | 'directory'>([
  ['AGENTS.md', 'file'],
  ['AGENT.sidecar.md', 'file'],
  ['agent-runtime.config.v1.yaml', 'file'],
  ['docs/agent-instructions/documentation-policy.v1.json', 'file'],
  ['.agent/work', 'directory'],
]);

function fail(message: string): never {
  throw new Error('Invalid clean initialization journal: ' + message);
}

const capture = (value: unknown) => canonicalJsonImageWithNodeLimit(value, 0, MAX_NODES);
const folded = (value: string) => value.toLowerCase();
const contains = (parent: string, child: string) => child === parent || child.startsWith(parent + '/');
const overlap = (a: string, b: string) => contains(a, b) || contains(b, a);

function hasControlCharacters(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);

    if (code < 32 || code === 127) return true;
  }

  return false;
}

function safePath(value: string): void {
  if (
    !value ||
    value.length > 4096 ||
    value.includes('\\') ||
    value.includes(':') ||
    hasControlCharacters(value) ||
    value.split('/').some((part) => !part || part === '.' || part === '..')
  )
    fail('unsafe relative path');
}

function lexicalRoot(root: string): void {
  const windows = path.win32.isAbsolute(root) && path.win32.normalize(root) === root;
  const posix = path.posix.isAbsolute(root) && path.posix.normalize(root) === root;

  if ((!windows && !posix) || hasControlCharacters(root)) fail('root is not absolute and normalized');
}

function uniquePaths(paths: readonly string[], disjoint: boolean): void {
  const seen = new Set<string>();

  for (const item of paths) {
    safePath(item);
    const key = folded(item);

    if (seen.has(key)) fail('duplicate paths');
    seen.add(key);
  }

  if (disjoint) {
    for (const item of seen) {
      let parent = item;

      while (parent.includes('/')) {
        parent = parent.slice(0, parent.lastIndexOf('/'));

        if (seen.has(parent)) fail('overlapping paths');
      }
    }
  }
}

function consistentPathCase(paths: readonly string[]): void {
  const spellings = new Map<string, string>();

  for (const item of paths) {
    let prefix = '';

    for (const part of item.split('/')) {
      prefix = prefix ? `${prefix}/${part}` : part;
      const key = folded(prefix);
      const previous = spellings.get(key);

      if (previous !== undefined && previous !== prefix) fail('path case collision');
      spellings.set(key, prefix);
    }
  }
}

function ordered(paths: readonly string[]): void {
  if (paths.some((entry, index) => index > 0 && paths[index - 1]! >= entry)) fail('path order');
}

type ConsumerCleanInitializationPlan = Omit<
  ConsumerCleanInitializationOperation,
  'phase' | 'prepared' | 'initialization' | 'binding' | 'moves' | 'containers'
> & {
  readonly moves: readonly Omit<CleanMove, 'state'>[];
  readonly containers: readonly string[];
};

function plan(record: ConsumerCleanInitializationOperation): ConsumerCleanInitializationPlan {
  return {
    schema: record.schema,
    version: record.version,
    operation_id: record.operation_id,
    root: record.root,
    root_identity: record.root_identity,
    workspace_id: record.workspace_id,
    request: record.request,
    runtime: record.runtime,
    archive_root: record.archive_root,
    inventory: record.inventory,
    moves: record.moves.map(({ state: _state, ...move }) => move),
    containers: record.containers.map(({ path: containerPath }) => containerPath),
  };
}

function planBinding(record: ConsumerCleanInitializationOperation): string {
  return createHash('sha256')
    .update(capture(plan(record)).json, 'utf8')
    .digest('hex');
}

const protectedProjectRoots = ['.agent', '.vida', '.git', '.tmp'];

function overlapsProtectedProjectRoot(value: string): boolean {
  const candidate = folded(value);

  return protectedProjectRoots.some((root) => overlap(candidate, root));
}

function checkMoveDestination(move: CleanMove, archiveRoot: string, mappingCounts: ReadonlyMap<string, number>): void {
  if (move.kind === 'archive') {
    if (outputs.get(move.source) !== move.type || move.target !== `${archiveRoot}/${move.source}`) fail('archive move');

    return;
  }

  if (
    move.type !== 'directory' ||
    overlapsProtectedProjectRoot(move.source) ||
    overlapsProtectedProjectRoot(move.target) ||
    mappingCounts.get(move.target) !== 1
  )
    fail('project move');
}

function checkMoves(
  moves: readonly CleanMove[],
  archiveRoot: string,
  mappings: ReturnType<typeof projectMappings>,
  entries: ReadonlyMap<string, CleanInventoryEntry>,
): void {
  const mappingCounts = new Map<string, number>();

  for (const { root } of mappings) mappingCounts.set(root, (mappingCounts.get(root) ?? 0) + 1);

  for (const move of moves) {
    checkMoveDestination(move, archiveRoot, mappingCounts);
    const root = entries.get(move.source);

    if (!root || root.type !== move.type || root.identity !== move.source_identity) fail('move inventory root');
  }
}

function inventoryChildNames(inventory: readonly CleanInventoryEntry[]): Map<string, string[]> {
  const directChildren = new Map<string, string[]>();

  for (const entry of inventory) {
    const separator = entry.path.lastIndexOf('/');

    if (separator < 0) continue;
    const parent = entry.path.slice(0, separator);
    const children = directChildren.get(parent) ?? [];
    children.push(entry.path.slice(separator + 1));
    directChildren.set(parent, children);
  }

  return directChildren;
}

function inventoryMoveOwner(entryPath: string, moveRoots: ReadonlyMap<string, CleanMove>): CleanMove | undefined {
  let candidate = entryPath;
  let owner = moveRoots.get(candidate);

  while (!owner) {
    const separator = candidate.lastIndexOf('/');

    if (separator < 0) return undefined;
    candidate = candidate.slice(0, separator);
    owner = moveRoots.get(candidate);
  }

  return owner;
}

function checkDirectoryChildren(children: readonly string[], captured: string[] | undefined): void {
  for (const child of children) {
    safePath(child);

    if (child.includes('/')) fail('child is not a direct name');
  }

  if (new Set(children.map(folded)).size !== children.length) fail('duplicate paths');
  const actual = (captured ?? []).sort();

  if (children.length !== actual.length || children.some((child, index) => child !== actual[index]))
    fail('directory closure or order');
}

function checkInventory(
  inventory: readonly CleanInventoryEntry[],
  moves: readonly CleanMove[],
  entries: ReadonlyMap<string, CleanInventoryEntry>,
): void {
  const moveRoots = new Map(moves.map((move) => [move.source, move]));
  const directChildren = inventoryChildNames(inventory);
  // The schema bounds each file size before the aggregate is computed.
  let bytes = 0;

  for (const entry of inventory) {
    const owner = inventoryMoveOwner(entry.path, moveRoots);

    if (!owner || (owner.type === 'file' && entry.path !== owner.source)) fail('inventory ownership');

    if (entry.type === 'file') {
      bytes += entry.size;

      if (bytes > 512 * 1024 * 1024) fail('aggregate size');
    }

    if (entry.path !== owner.source) {
      const parent = entry.path.slice(0, entry.path.lastIndexOf('/'));

      if (entries.get(parent)?.type !== 'directory') fail('missing inventory parent');
    }

    if (entry.type === 'directory') checkDirectoryChildren(entry.children, directChildren.get(entry.path));
  }
}

function checkContainers(containers: readonly CleanContainer[], targets: readonly string[]): void {
  for (const container of containers) {
    const prefix = container.path + '/';

    if (!targets.some((target) => target.startsWith(prefix))) fail('container is not a target ancestor');

    if (
      (container.state === 'completed' && container.identity === null) ||
      (container.state === 'not-started' && container.identity !== null)
    )
      fail('container identity');
  }
}

function checkArchiveProgress(record: ConsumerCleanInitializationOperation): void {
  const effects = [...record.moves, ...record.containers];

  if (record.phase === 'intent' && effects.some((effect) => effect.state !== 'not-started')) fail('intent effects');

  if (
    ['archive_complete', 'initializing', 'complete'].includes(record.phase) &&
    effects.some((effect) => effect.state !== 'completed')
  )
    fail('incomplete archive');
}

function checkInitializationProgress(record: ConsumerCleanInitializationOperation): void {
  const { phase, prepared, initialization } = record;

  if (
    ['intent', 'archiving', 'archive_complete'].includes(phase) &&
    (prepared !== null || initialization !== 'not-started')
  )
    fail('early initialization');

  if (initialization !== 'not-started' && prepared === null) fail('missing prepared initialization');

  if (phase === 'complete' && initialization !== 'completed') fail('incomplete initialization');
}

function checkPreparedFacts(record: ConsumerCleanInitializationOperation, projectCount: number): void {
  const { prepared } = record;

  if (
    prepared &&
    (prepared.rootIdentity !== record.root_identity ||
      prepared.bundleIdentity !== record.runtime.bundle_identity ||
      prepared.resourceDigest !== record.runtime.resource_digest ||
      prepared.projectIdentities.length !== projectCount)
  )
    fail('prepared facts differ');
}

function checkSemantics(record: ConsumerCleanInitializationOperation): void {
  lexicalRoot(record.root);

  if (record.root !== record.request.projectRoot || !/^[a-z0-9][a-z0-9-]{0,63}$/u.test(record.request.repository))
    fail('request identity');
  const mappings = projectMappings(record.request.projectMappings);
  const archiveRoot = `.agent/clean-initialization-history/${record.operation_id}/payload`;

  if (record.archive_root !== archiveRoot) fail('archive root');

  const moveSources = record.moves.map((move) => move.source);
  const moveTargets = record.moves.map((move) => move.target);
  const inventoryPaths = record.inventory.map((entry) => entry.path);
  const containerPaths = record.containers.map((container) => container.path);
  const movedPaths = record.moves.flatMap((move) => [move.source, move.target]);
  uniquePaths(moveSources, true);
  uniquePaths(moveTargets, true);
  uniquePaths(inventoryPaths, false);
  uniquePaths(containerPaths, false);
  uniquePaths(movedPaths, true);
  consistentPathCase([archiveRoot, ...movedPaths, ...inventoryPaths, ...containerPaths]);
  ordered(moveSources);
  ordered(containerPaths);

  const entries = new Map(record.inventory.map((entry) => [entry.path, entry]));
  checkMoves(record.moves, archiveRoot, mappings, entries);
  checkInventory(record.inventory, record.moves, entries);
  ordered(inventoryPaths);
  checkContainers(record.containers, [archiveRoot, ...moveTargets]);
  checkArchiveProgress(record);
  checkInitializationProgress(record);
  checkPreparedFacts(record, mappings.length);
}

/** Data validity only; does not establish physical identity, authority, or effect completion. */
export function validateCleanInitializationOperation(value: unknown): ConsumerCleanInitializationOperation {
  const { image, json } = capture(value);

  if (Buffer.byteLength(json, 'utf8') > MAX_BYTES || !matchesCleanInitializationSchema(image))
    fail('shape or serialized size');
  checkSemantics(image);

  if (planBinding(image) !== image.binding) fail('binding');

  return freezeJsonValue(image);
}

/** Capture the caller before inspecting it; compute only the immutable-plan binding. */
export function sealCleanInitializationOperation(value: unknown): ConsumerCleanInitializationOperation {
  const { image } = capture(value);

  if (image === null || !isObjectValue(image) || Array.isArray(image) || Object.hasOwn(image, 'binding'))
    fail('draft shape');
  const candidate = { ...image, binding: '0'.repeat(64) };

  if (!matchesCleanInitializationSchema(candidate)) fail('draft shape');
  checkSemantics(candidate);

  return validateCleanInitializationOperation({ ...candidate, binding: planBinding(candidate) });
}

/** The pending-byte hash and authority to act are separate concerns owned by the caller. */
export function decodeCleanInitializationOperation(bytes: Uint8Array): ConsumerCleanInitializationOperation {
  if (bytes.byteLength > MAX_BYTES) fail('serialized size');

  return validateCleanInitializationOperation(JSON.parse(decoder.decode(bytes)));
}
