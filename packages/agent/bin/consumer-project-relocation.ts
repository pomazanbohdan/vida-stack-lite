import { isRecord as isPolicyRecord } from './run-request-fields.ts';

export interface ConsumerProjectMove {
  readonly id: string;
  readonly oldRoot: string;
  readonly newRoot: string;
}

function checkProjectPath(value: string) {
  if (value.includes('\\') || value.startsWith('/') || value.split('/').includes('..'))
    throw new Error('Ambiguous project path');
}

export function rebaseProjectPath(value: string, moves: readonly ConsumerProjectMove[]): string {
  checkProjectPath(value);
  const wildcard = value.search(/[?*[\]{}!]/);

  for (const move of moves) {
    if (value === move.oldRoot || value.startsWith(move.oldRoot + '/')) {
      if (wildcard >= 0 && wildcard < move.oldRoot.length + 1) throw new Error('Ambiguous project glob');

      return move.newRoot + value.slice(move.oldRoot.length);
    }

    if (wildcard >= 0 && wildcard < move.oldRoot.length && move.oldRoot.startsWith(value.slice(0, wildcard)))
      throw new Error('Ambiguous project glob');
  }

  return value;
}

export function rebaseDocumentationPolicy(text: string, moves: readonly ConsumerProjectMove[]): string {
  if (!moves.length) return text;
  const policy: unknown = JSON.parse(text);

  if (!isPolicyRecord(policy)) throw new Error('Invalid documentation policy');
  const object = policy;
  let changed = false;

  const rebase = (entry: string) => {
    const next = rebaseProjectPath(entry, moves);
    changed ||= next !== entry;

    return next;
  };

  for (const key of ['canonical_roots', 'map_paths', 'excluded_roots'] as const) {
    const values = object[key];

    if (!Array.isArray(values) || values.some((entry) => !isStringValue(entry)))
      throw new Error('Unsupported documentation policy paths');
    object[key] = values.map(rebase);
  }

  if (object.changelog_path !== null) {
    if (!isStringValue(object.changelog_path)) throw new Error('Unsupported documentation changelog path');
    object.changelog_path = rebase(object.changelog_path);
  }

  return changed ? JSON.stringify(object, null, 2) + '\n' : text;
}

const idPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;
const reserved = new Set(['.git', '.vida', '.agent', '.planning']);

export function isRelocationEntryName(part: string): boolean {
  return (
    /^[A-Za-z0-9._-]+$/.test(part) &&
    part !== '.' &&
    part !== '..' &&
    !part.endsWith('.') &&
    !reserved.has(part.toLowerCase()) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part)
  );
}

function validRoot(value: string): boolean {
  return value.split('/').every(isRelocationEntryName);
}

function overlaps(left: string, right: string): boolean {
  const a = left.toLowerCase();
  const b = right.toLowerCase();

  return a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

function parseMove(value: string): ConsumerProjectMove {
  if (!isStringValue(value)) throw new Error('Invalid project move');
  const match = /^([^=]+)=([^:]+):([^:]+)$/.exec(value);
  const id = match?.[1];
  const oldRoot = match?.[2];
  const newRoot = match?.[3];

  if (!id || !oldRoot || !newRoot || !idPattern.test(id) || !validRoot(oldRoot) || !validRoot(newRoot))
    throw new Error('Invalid project move');

  return { id, oldRoot, newRoot };
}

function projectPrefixes(root: string) {
  const prefixes: string[] = [];
  const key = root.toLowerCase();

  for (let slash = key.indexOf('/'); slash !== -1; slash = key.indexOf('/', slash + 1)) {
    prefixes.push(key.slice(0, slash));
  }

  return prefixes;
}

function moveOverlapIndex(moves: readonly ConsumerProjectMove[]) {
  const owners = new Map<string, string>();
  const descendants = new Map<string, Set<string>>();

  for (const move of moves) {
    for (const root of [move.oldRoot, move.newRoot]) {
      const key = root.toLowerCase();

      if (owners.has(key) || descendants.has(key)) throw new Error('Project move roots overlap');
      owners.set(key, move.id);

      for (const parent of projectPrefixes(key)) {
        if (owners.has(parent)) throw new Error('Project move roots overlap');
        const ids = descendants.get(parent) ?? new Set<string>();
        ids.add(move.id);
        descendants.set(parent, ids);
      }
    }
  }

  return (id: string, root: string) => {
    const key = root.toLowerCase();
    const below = descendants.get(key);

    if (below && (below.size > 1 || !below.has(id))) return true;

    return [key, ...projectPrefixes(key)].some((path) => owners.has(path) && owners.get(path) !== id);
  };
}

function validateMoveRoots(
  moves: readonly ConsumerProjectMove[],
  current: ReadonlyMap<string, string>,
  desired: readonly { id: string; root: string }[],
) {
  if (!moves.length) return;
  const roots = moves.flatMap((move) => [move.oldRoot, move.newRoot]);

  const integrationPaths = [
    'AGENTS.md',
    'AGENT.sidecar.md',
    'agent-runtime.config.v1.yaml',
    'docs/agent-instructions/documentation-policy.v1.json',
  ];

  for (const root of roots)
    for (const integration of integrationPaths)
      if (overlaps(root, integration)) throw new Error('Project move overlaps an integration output');

  const overlapsOtherProject = moveOverlapIndex(moves);

  for (const [id, root] of current)
    if (overlapsOtherProject(id, root)) throw new Error('Project move overlaps another current project');

  for (const project of desired)
    if (overlapsOtherProject(project.id, project.root))
      throw new Error('Project move overlaps another desired project');
}

/** Validate explicit one-to-one moves without touching the repository. */
export function parseConsumerProjectMoves(
  input: readonly string[] | undefined,
  current: ReadonlyMap<string, string>,
  desired: readonly { readonly id: string; readonly root: string }[],
): readonly ConsumerProjectMove[] {
  if (input !== undefined && !Array.isArray(input)) throw new Error('Project moves must be an array');

  const desiredRoots = new Map<string, string>();

  for (const project of desired) {
    if (!desiredRoots.has(project.id)) desiredRoots.set(project.id, project.root);
  }

  const moves = (input ?? []).map((value: string): ConsumerProjectMove => {
    const { id, oldRoot, newRoot } = parseMove(value);

    if (current.get(id) !== oldRoot || desiredRoots.get(id) !== newRoot || oldRoot === newRoot)
      throw new Error('Project move does not match the existing and desired roots');

    return { id, oldRoot, newRoot };
  });

  const moved = new Set(moves.map((move) => move.id));

  if (moved.size !== moves.length) throw new Error('Duplicate project move');

  checkSelection(current, desiredRoots, moved);
  validateMoveRoots(moves, current, desired);

  return moves.sort((a, b) => a.id.localeCompare(b.id));
}

function checkSelection(
  current: ReadonlyMap<string, string>,
  desiredRoots: ReadonlyMap<string, string>,
  moved: ReadonlySet<string>,
) {
  for (const [id, root] of current) {
    const selected = desiredRoots.get(id);

    if (selected === undefined) throw new Error('Removing or renaming a project is unsupported');

    if (selected !== root && !moved.has(id)) throw new Error('A changed project root requires an explicit move');
  }
}

import { repositoryReadOnlyObservation, requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import type { ConsumerConfigurationOperation } from './consumer-configuration-validation.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';

interface InventoryFile {
  readonly source: string;
  readonly destination: string;
  readonly identity: string;
  readonly sha256: string;
  readonly bytes: Buffer;
}

interface InventoryDirectory {
  readonly path: string;
  readonly identity: string;
  readonly entries: readonly string[];
}

export interface ConsumerProjectMoveInventory {
  readonly move: ConsumerProjectMove;
  readonly rootIdentity: string;
  readonly destinationIdentity: string;
  readonly directories: readonly InventoryDirectory[];
  readonly files: readonly InventoryFile[];
}

type FrozenMove = NonNullable<ConsumerConfigurationOperation['relocation']>['inventory'][number];

function isIdentityRecord(value: unknown): value is { dev?: unknown; ino?: unknown; birthtime_ns?: unknown } {
  return isPolicyRecord(value);
}

function inventoryDevice(identity: string): string {
  const value: unknown = JSON.parse(identity);

  if (!isIdentityRecord(value)) throw new Error('Native relocation identity is unavailable');

  if (
    ![value.dev, value.ino, value.birthtime_ns].every(
      (field) => isStringValue(field) && field.length > 0 && field !== '0',
    ) ||
    !isStringValue(value.dev)
  )
    throw new Error('Native relocation identity is unavailable');

  return value.dev;
}

type InventoryAccess = ReturnType<typeof requireSafeRepositoryAccess>;

function relocationObservation(root: string) {
  const access = requireSafeRepositoryAccess(root);
  const view = repositoryReadOnlyObservation(access);
  const identify = view.observeFileIdentity ?? access.observeFileIdentity;

  if (!identify) throw new Error('Verified relocation observation is unavailable');

  return { access, view, identify };
}

function* inventoryTree(
  access: InventoryAccess,
  sourceRoot: string,
  expectedDevice: string,
  directories: InventoryDirectory[],
): Generator<string> {
  const view = repositoryReadOnlyObservation(access);
  let fileCount = 0;

  function* walk(directory: string): Generator<string> {
    if (directories.length + fileCount >= 10000) throw new Error('Relocation inventory exceeds entry limit');
    const identity = access.directoryIdentity(directory, 'relocation directory');

    if (inventoryDevice(identity) !== expectedDevice) throw new Error('Cross-volume relocation is unsupported');
    const entries = [...view.listFiles(directory, 'relocation directory')].sort();

    if (new Set(entries.map((entry) => entry.toLowerCase())).size !== entries.length)
      throw new Error('Relocation entries collide on Windows');
    directories.push({ path: directory, identity, entries });

    for (const name of entries) {
      if (!isRelocationEntryName(name)) throw new Error('Relocation entry name is unsupported');
      const source = `${directory}/${name}`;
      let isDirectory = false;

      try {
        access.directoryIdentity(source, 'relocation directory');
        isDirectory = true;
      } catch {
        /* verified file observation follows */
      }

      if (isDirectory) yield* walk(source);
      else {
        yield source;
        fileCount++;
      }
    }
  }

  yield* walk(sourceRoot);
}

function assertInventoryDirectories(access: InventoryAccess, directories: readonly InventoryDirectory[]): void {
  const view = repositoryReadOnlyObservation(access);

  for (const directory of directories) {
    if (
      access.directoryIdentity(directory.path, 'relocation directory') !== directory.identity ||
      JSON.stringify([...view.listFiles(directory.path, 'relocation directory')].sort()) !==
        JSON.stringify(directory.entries)
    )
      throw new Error('Relocation directory changed during inventory');
  }
}

/** Reconstruct the original inventory only from the positively observed original objects. */
export function observeFrozenProjectMove(root: string, frozen: FrozenMove): ConsumerProjectMoveInventory {
  const { access, view, identify } = relocationObservation(root);

  const targetDirs = [
    { path: frozen.move.newRoot, identity: frozen.destinationIdentity },
    ...(frozen.targetDirectories ?? []),
  ];

  if (frozen.pendingDirectory) {
    const identity = access.directoryIdentity(frozen.pendingDirectory, 'pending relocation directory');

    if (view.listFiles(frozen.pendingDirectory, 'pending relocation directory').length !== 0)
      throw new Error('Pending relocation directory is not empty');
    targetDirs.push({ path: frozen.pendingDirectory, identity });
  }

  const expectedSource = new Map(frozen.directories.map((dir) => [dir.path, [...dir.entries]]));
  const expectedTarget: Map<string, string[]> = new Map(targetDirs.map((dir) => [dir.path, []]));

  const addTarget = (name: string) => {
    const slash = name.lastIndexOf('/');
    const parent = name.slice(0, slash);
    const leaf = name.slice(slash + 1);
    const entries = expectedTarget.get(parent);

    if (!entries) throw new Error('Relocation target parent is not qualified');
    entries.push(leaf);
  };

  for (const dir of targetDirs.slice(1)) addTarget(dir.path);

  for (const file of frozen.files) {
    if (file.state === 'not-started') continue;
    const slash = file.source.lastIndexOf('/');
    const entries = expectedSource.get(file.source.slice(0, slash));
    const name = file.source.slice(slash + 1);

    if (!entries || !entries.includes(name)) throw new Error('Relocation source listing differs');
    entries.splice(entries.indexOf(name), 1);
    addTarget(file.destination);
  }

  const assertDirectories = () => {
    if (access.directoryIdentity('.', 'relocation root') !== frozen.rootIdentity)
      throw new Error('Relocation root identity changed');

    for (const dir of frozen.directories) {
      if (
        access.directoryIdentity(dir.path, 'relocation source directory') !== dir.identity ||
        JSON.stringify([...view.listFiles(dir.path, 'relocation source directory')].sort()) !==
          JSON.stringify(expectedSource.get(dir.path)!.sort())
      )
        throw new Error('Relocation source directory changed');
    }

    for (const dir of targetDirs) {
      if (
        access.directoryIdentity(dir.path, 'relocation target directory') !== dir.identity ||
        JSON.stringify([...view.listFiles(dir.path, 'relocation target directory')].sort()) !==
          JSON.stringify(expectedTarget.get(dir.path)!.sort())
      )
        throw new Error('Relocation target directory changed');
    }
  };

  assertDirectories();

  const files = frozen.files.map((file): InventoryFile => {
    // An issued file remaining at source is UNKNOWN; listings reject it before this read.
    const actual = file.state === 'not-started' ? file.source : file.destination;

    if (identify(actual, 'relocation file') !== file.identity) throw new Error('Relocation file identity changed');
    const bytes = view.readBytes(actual, 'relocation file');

    if (
      identify(actual, 'relocation file') !== file.identity ||
      bytes.length !== file.size ||
      sha256Hex(bytes) !== file.sha256
    )
      throw new Error('Relocation file changed');

    return { source: file.source, destination: file.destination, identity: file.identity, sha256: file.sha256, bytes };
  });

  assertDirectories();

  return {
    move: frozen.move,
    rootIdentity: frozen.rootIdentity,
    destinationIdentity: frozen.destinationIdentity,
    directories: frozen.directories,
    files,
  };
}

/** Best-effort observation; later effects must revalidate identities under admission. */
export function captureConsumerProjectMoveInventory(
  root: string,
  move: ConsumerProjectMove,
): ConsumerProjectMoveInventory {
  const { access, view, identify } = relocationObservation(root);
  const destinationIdentity = access.directoryIdentity(move.newRoot, 'relocation destination');
  const rootIdentity = access.directoryIdentity('.', 'repository root');
  const device = inventoryDevice;

  const checkVolumes = () => {
    const expectedDevice = device(destinationIdentity);

    if (
      device(access.directoryIdentity(move.oldRoot, 'relocation source')) !== expectedDevice ||
      device(rootIdentity) !== expectedDevice
    )
      throw new Error('Cross-volume relocation is unsupported');

    return expectedDevice;
  };

  const expectedDevice = checkVolumes();

  if (view.listFiles(move.newRoot, 'relocation destination').length !== 0)
    throw new Error('Relocation destination must be empty');
  const directories: InventoryDirectory[] = [];
  const files: InventoryFile[] = [];
  let total = 0;

  for (const source of inventoryTree(access, move.oldRoot, expectedDevice, directories)) {
    const identityBefore = identify(source, 'relocation file');

    if (device(identityBefore) !== expectedDevice) throw new Error('Cross-volume relocation is unsupported');
    const bytes = view.readBytes(source, 'relocation file');
    const identityAfter = identify(source, 'relocation file');

    if (identityBefore !== identityAfter) throw new Error('Relocation file identity changed');
    total += bytes.length;

    if (total > 32 * 1024 * 1024 || directories.length + files.length >= 10000)
      throw new Error('Relocation inventory exceeds limit');
    files.push({
      source,
      destination: move.newRoot + source.slice(move.oldRoot.length),
      identity: identityBefore,
      sha256: sha256Hex(bytes),
      bytes,
    });
  }

  const recheckInventory = () => {
    assertInventoryDirectories(access, directories);

    for (const file of files) {
      if (
        identify(file.source, 'relocation file') !== file.identity ||
        !view.readBytes(file.source, 'relocation file').equals(file.bytes)
      )
        throw new Error('Relocation file changed during inventory');
    }

    if (
      access.directoryIdentity('.', 'repository root') !== rootIdentity ||
      access.directoryIdentity(move.newRoot, 'relocation destination') !== destinationIdentity ||
      view.listFiles(move.newRoot, 'relocation destination').length !== 0
    )
      throw new Error('Relocation destination changed during inventory');
  };

  recheckInventory();

  return { move, rootIdentity, destinationIdentity, directories, files };
}
