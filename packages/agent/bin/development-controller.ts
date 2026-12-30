#!/usr/bin/env bun
import { isRecord } from './run-request-fields.ts';
import { developmentControllerContract } from './cli-command-contracts.ts';
import { cliCommandEntrypoint } from './cli-metadata.ts';
import {
  existsSync,
  lstatSync,
  realpathSync,
  readFileSync,
  readdirSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  renameSync,
  type BigIntStats,
} from 'node:fs';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { resolvePinnedBun, runPinnedBun, readPin, assertManifestPin, writeDiagnosticSync } from './bun.ts';
import { invokeObservedControllerChild } from './development-controller-observation.ts';
import { readPortableLock } from './install.ts';
import { withOwnedHandle } from '../tooling/owned-cleanup-completion.ts';
import { assertRuntimePackageExports, runtimeExecutableInventory } from '../tooling/maintained-source-inventory.ts';
import { isBooleanValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { SHA256_HEX, LOOSE_VERSION } from '../src/contracts/check-primitives.ts';

type FileEntry = { readonly path: string; readonly bytes: number; readonly sha256: string };

type LinkEntry = { readonly path: string; readonly target: string };

type PackageFile = { readonly relative: string; readonly identity: BigIntStats };

type PackageBinding = {
  readonly files: FileEntry[];
  readonly links: LinkEntry[];
  readonly digest: string;
  readonly runtime_paths: readonly string[];
};

type ChildResult = {
  readonly status: number | null;
  readonly signal: NodeJS.Signals | null;
  readonly stdout: Buffer | Uint8Array | string | null;
  readonly stderr: Buffer | Uint8Array | string | null;
  readonly error?: unknown;
  readonly observation_complete?: boolean;
};

type Qualification = {
  readonly schema: 'DevelopmentControllerQualification/v1';
  readonly status: string;
  readonly package_binding: string;
  readonly checks: readonly unknown[];
  readonly fixture_root: string;
};

type ControllerState = {
  readonly schema: 'VidaDevelopmentController/v1';
  readonly controller_root: string;
  readonly entrypoint: string;
  readonly invocation: { readonly executable: string; readonly args: string[] };
  readonly status: 'prepared' | 'ready';
  readonly target: string;
  readonly identity: { readonly repository_id: string; readonly project_ids: string[]; readonly bundle: string };
  readonly package_root: string;
  readonly engine: string;
  readonly engine_sha256: string;
  readonly package_binding: PackageBinding;
  readonly elapsed_ms: number;
  readonly qualification?: Qualification;
};

type ControllerInput = { readonly target?: string | undefined; readonly controllerRoot: string };

type ExecuteInput = { readonly controllerRoot: string; readonly command: string; readonly args?: string[] };

type ControllerAction = keyof typeof developmentControllerContract.modes;

type ModeContract = (typeof developmentControllerContract.modes)[ControllerAction];

type PackageManifest = { readonly name?: unknown; readonly version?: unknown };

type RuntimeConfigModule = Pick<
  typeof import('../src/config/runtime-config.ts'),
  'readRuntimeConfigIdentityForObservation'
>;

function requireRuntimeConfigModule(value: unknown): asserts value is RuntimeConfigModule {
  if (!isRecord(value) || typeof value.readRuntimeConfigIdentityForObservation !== 'function')
    throw new Error('Development controller runtime config API is invalid.');
}

function isFileEntry(value: unknown): value is FileEntry {
  return (
    isRecord(value) &&
    isStringValue(value.path) &&
    isNumberValue(value.bytes) &&
    Number.isSafeInteger(value.bytes) &&
    value.bytes >= 0 &&
    isStringValue(value.sha256)
  );
}

function isLinkEntry(value: unknown): value is LinkEntry {
  return isRecord(value) && isStringValue(value.path) && isStringValue(value.target);
}

function isPackageBinding(value: unknown): value is PackageBinding {
  return (
    isRecord(value) &&
    Array.isArray(value.files) &&
    value.files.every(isFileEntry) &&
    Array.isArray(value.links) &&
    value.links.every(isLinkEntry) &&
    isStringValue(value.digest) &&
    SHA256_HEX.test(value.digest) &&
    Array.isArray(value.runtime_paths) &&
    value.runtime_paths.every((entry) => isStringValue(entry))
  );
}

function isQualification(value: unknown): value is Qualification {
  return (
    isRecord(value) &&
    value.schema === 'DevelopmentControllerQualification/v1' &&
    isStringValue(value.status) &&
    isStringValue(value.package_binding) &&
    isStringValue(value.fixture_root) &&
    Array.isArray(value.checks)
  );
}

function isControllerInvocation(value: unknown): value is ControllerState['invocation'] {
  return (
    isRecord(value) &&
    isStringValue(value.executable) &&
    Array.isArray(value.args) &&
    value.args.every((arg) => isStringValue(arg))
  );
}

function isControllerIdentity(value: unknown): value is ControllerState['identity'] {
  return (
    isRecord(value) &&
    isStringValue(value.repository_id) &&
    Array.isArray(value.project_ids) &&
    value.project_ids.every((id) => isStringValue(id)) &&
    isStringValue(value.bundle)
  );
}

function hasControllerStateFields(value: Record<string, unknown>) {
  return hasControllerOperationalFields(value) && hasControllerRuntimeFields(value);
}

function hasControllerOperationalFields(value: Record<string, unknown>) {
  return (
    value.schema === 'VidaDevelopmentController/v1' &&
    isStringValue(value.controller_root) &&
    isStringValue(value.entrypoint) &&
    (value.status === 'prepared' || value.status === 'ready') &&
    isStringValue(value.target)
  );
}

function hasControllerRuntimeFields(value: Record<string, unknown>) {
  return (
    isStringValue(value.package_root) &&
    isStringValue(value.engine) &&
    isStringValue(value.engine_sha256) &&
    isPackageBinding(value.package_binding) &&
    isNumberValue(value.elapsed_ms) &&
    Number.isFinite(value.elapsed_ms) &&
    (value.qualification === undefined || isQualification(value.qualification))
  );
}

function isControllerState(value: unknown): value is ControllerState {
  return (
    isRecord(value) &&
    hasControllerStateFields(value) &&
    isControllerInvocation(value.invocation) &&
    isControllerIdentity(value.identity)
  );
}

function isControllerAction(value: unknown): value is ControllerAction {
  return value === 'prepare' || value === 'inspect' || value === 'verify' || value === 'exec';
}

function requiredOption(options: Record<string, string>, key: string) {
  const value = options[key];

  if (!value) throw new Error('Required controller option is missing.');

  return value;
}

function isPackageManifest(value: unknown): value is PackageManifest {
  return (
    isRecord(value) &&
    (value.name === undefined || isStringValue(value.name)) &&
    (value.version === undefined || isStringValue(value.version))
  );
}

function readControllerState(file: string) {
  const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));

  if (!isControllerState(raw)) throw new Error('Controller operational metadata is malformed.');

  return raw;
}

function isMissingPathError(error: unknown) {
  return isRecord(error) && error.code === 'ENOENT';
}

function readQualification(output: string) {
  const value: unknown = JSON.parse(output.trim().split(/\r?\n/).at(-1) ?? '');

  if (!isQualification(value)) throw new Error('Controller qualification metadata is malformed.');

  return value;
}

function requireMatchingQualification(qualification: Qualification, state: ControllerState) {
  if (
    qualification.schema !== 'DevelopmentControllerQualification/v1' ||
    qualification.status !== 'pass' ||
    qualification.package_binding !== state.package_binding.digest
  )
    throw new Error('Controller qualification did not establish the current package.');
}

function requireReadyQualification(state: ControllerState): void {
  if (state.status !== 'ready') return;

  if (state.qualification === undefined) throw new Error('Ready controller qualification is missing.');
  requireMatchingQualification(state.qualification, state);
}

function errorMessage(value: unknown) {
  return value instanceof Error ? value.message : isStringValue(value) ? value : 'Unknown failure';
}

const executingRoot = realpathSync(path.resolve(import.meta.dirname, '..'));
const hash = (bytes: Uint8Array): string => new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

const entryArguments = (root: string): string[] => [
  '--no-env-file',
  '--no-install',
  '--config=' + path.join(root, 'bunfig.toml'),
  path.join(root, 'bin/development-controller.ts'),
];

const record = (value: unknown): string => JSON.stringify(value) + '\n';

function stageMarker(stage: string, event: string, started: number) {
  if (process.env.VIDA_CONTROLLER_DIAGNOSTICS === 'true')
    writeDiagnosticSync(
      record({ schema: 'DevelopmentControllerStage/v1', stage, event, elapsed_ms: Date.now() - started }),
    );
}

const commands = new Set(developmentControllerContract.targetCommands);

const qualificationChildren = Object.freeze([
  'qualifier-repair-inspect',
  'qualifier-repair-plan',
  'qualifier-repair-apply',
]);

function canonicalDirectory(value: string) {
  if (!path.isAbsolute(value) || path.resolve(value) !== value || realpathSync(value) !== value)
    throw new Error('Controller paths must be canonical absolute physical directories.');
  let current = value;

  for (;;) {
    const info = lstatSync(current);

    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error('Controller path contains a linked directory.');
    const parent = path.dirname(current);

    if (parent === current) break;
    current = parent;
  }

  return value;
}

function contained(parent: string, child: string) {
  const relative = path.relative(parent, child);

  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function targetRoot(value: string) {
  canonicalDirectory(value);

  if (existsSync(path.join(value, '.agent/active-runtime-selector.v1.json')))
    throw new Error('Development controller rejects an active-selector target.');

  return value;
}

function readPackageManifest(root: string): PackageManifest {
  const manifest: unknown = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'));

  if (!isPackageManifest(manifest)) throw new Error('Development controller package manifest is malformed.');

  return manifest;
}

function packageIdentityMatches(candidate: PackageManifest, manifest: PackageManifest): boolean {
  return (
    candidate.name === 'vida-agent' &&
    isStringValue(candidate.version) &&
    LOOSE_VERSION.test(candidate.version) &&
    manifest.name === candidate.name &&
    manifest.version === candidate.version
  );
}

function packageIdentity(root: string): void {
  const samePackage = root === executingRoot;
  const manifest = readPackageManifest(root);
  const candidate = samePackage ? manifest : readPackageManifest(executingRoot);

  if (!packageIdentityMatches(candidate, manifest))
    throw new Error('Development controller requires the actual current vida-agent candidate package.');
  const pin = readPin(executingRoot);

  if (!samePackage) {
    if (readPin(root) !== pin) throw new Error('Development controller Bun pin differs.');
    assertManifestPin(candidate, pin);
  }

  assertManifestPin(manifest, pin);
  assertRuntimePackageExports(root);
}

function cleanEnvironment(): NodeJS.ProcessEnv {
  const env = { ...process.env };

  for (const key of Object.keys(env))
    if (
      ['NODE_OPTIONS', 'BUN_OPTIONS', 'VIDA_STANDALONE_ROOT', 'VIDA_STANDALONE_EXECUTABLE', 'BUN_BE_BUN'].includes(
        key.toUpperCase(),
      ) ||
      key.toUpperCase().startsWith('VIDA_CONTROLLER_OBSERVATION_')
    )
      delete env[key];

  return env;
}
/** Bounded failure evidence; never include child arguments or environment. */

export function developmentControllerChildDiagnostic(result: ChildResult, elapsedMs: number) {
  const sanitize = (value: unknown) => {
    const raw = renderDiagnosticValue(value);

    const clean = raw
      .replace(/(Bearer\s+)[^\s"']+/gi, '$1[redacted]')
      .replace(/((?:password|secret|token|api[_-]?key)\s*[=:]\s*["']?)[^\s,"'\r\n]+/gi, '$1[redacted]')
      .replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, '$1[redacted]@');

    return { text: clean.slice(0, 4096), truncated: clean.length > 4096 };
  };

  return {
    status: result.status ?? null,
    signal: result.signal ?? null,
    elapsed_ms: Math.max(0, Math.round(elapsedMs)),
    stdout: sanitize(result.stdout),
    stderr: sanitize(result.stderr),
    error: childErrorDiagnostic(result.error, sanitize),
    outcome: 'child_failure_effects_unknown',
  };
}

function childErrorDiagnostic(error: unknown, sanitize: (value: unknown) => { text: string; truncated: boolean }) {
  if (!error) return null;

  return sanitize(isRecord(error) && isStringValue(error.message) ? error.message : error);
}

function renderDiagnosticValue(value: unknown) {
  if (Buffer.isBuffer(value) || value instanceof Uint8Array) return capturedOutputText(value);

  if (isStringValue(value)) return value;

  if (isNumberValue(value) || isBooleanValue(value)) return String(value);

  return '';
}

function capturedOutputText(value: Buffer | Uint8Array | string | null) {
  if (Buffer.isBuffer(value)) return value.toString('utf8');

  if (isStringValue(value)) return value;

  return value ? Buffer.from(value).toString('utf8') : '';
}

function invoke({
  executable,
  packageRoot,
  args,
  controllerRoot,
  cwd = packageRoot,
  additionalEnv = {},
  nestedChildren = [],
}: {
  readonly executable: string;
  readonly packageRoot: string;
  readonly args: string[];
  readonly controllerRoot: string;
  readonly cwd?: string;
  readonly additionalEnv?: NodeJS.ProcessEnv;
  readonly nestedChildren?: readonly string[];
}): string {
  const started = performance.now();

  const result: ChildResult = invokeObservedControllerChild({
    controllerRoot,
    executable,
    args: ['--no-env-file', '--no-install', '--config=' + path.join(packageRoot, 'bunfig.toml'), ...args],
    cwd,
    env: { ...cleanEnvironment(), ...additionalEnv },
    timeout: 120000,
    maxBuffer: 8 * 1024 * 1024,
    nestedChildren,
  });

  if (result.error || result.status !== 0)
    throw new Error(
      'Development controller child failed: ' +
        record(developmentControllerChildDiagnostic(result, performance.now() - started)).trim(),
    );

  if (!result.observation_complete) throw new Error('Development controller child observation is incomplete.');

  return capturedOutputText(result.stdout);
}

function* packageFiles(root: string, relative: string, links: LinkEntry[]): Generator<PackageFile> {
  const absolute = path.join(root, relative),
    info = lstatSync(absolute, { bigint: true });

  if (info.isSymbolicLink()) {
    const actual = realpathSync(absolute);

    if (!contained(root, actual)) throw new Error('Controller dependency link escapes its package.');
    links.push({
      path: relative.replaceAll(path.sep, '/'),
      target: path.relative(root, actual).replaceAll(path.sep, '/'),
    });

    return;
  }

  if (info.isDirectory())
    for (const item of readdirSync(absolute).sort()) yield* packageFiles(root, path.join(relative, item), links);
  else if (info.isFile()) {
    if (!(relative.startsWith('node_modules' + path.sep) && /(?:\.map|\.d\.(?:ts|mts|cts))$/.test(relative)))
      yield { relative, identity: info };
  } else throw new Error('Controller has an unsupported filesystem entry.');
}

function fileEntries(root: string, relative: string, links: LinkEntry[] = []): FileEntry[] {
  return Array.from(packageFiles(root, relative, links), ({ relative: file }) => {
    const bytes = readFileSync(path.join(root, file));

    return { path: file.replaceAll(path.sep, '/'), bytes: bytes.length, sha256: hash(bytes) };
  });
}

function snapshotRoots(root: string): string[] {
  packageIdentity(root);
  readPortableLock(root);

  return controllerPackageRoots(root, 'snapshot');
}

function controllerPackageRoots(root: string, phase: 'copy' | 'snapshot'): string[] {
  return [
    'bin',
    'src',
    'dist',
    'schemas',
    'instructions',
    'templates',
    'tooling',
    ...(phase === 'snapshot' ? ['node_modules'] : []),
    'package.json',
    ...(existsSync(path.join(root, 'bun.lock')) ? ['bun.lock'] : []),
    '.bun-version',
    'bunfig.toml',
    'TESTING.md',
  ];
}

function bindPackage(root: string, files: FileEntry[], links: LinkEntry[]): PackageBinding {
  return {
    files,
    links,
    digest: hash(Buffer.from(record({ files, links }))),
    runtime_paths: runtimeExecutableInventory(root),
  };
}

function snapshot(root: string): PackageBinding {
  const links: LinkEntry[] = [];
  const files = snapshotRoots(root).flatMap((relative) => fileEntries(root, relative, links));

  return bindPackage(root, files, links);
}

async function readDependencyEntry(
  root: string,
  { relative, identity }: PackageFile,
  buffer: Buffer,
): Promise<FileEntry> {
  const handle = await open(path.join(root, relative), 'r');

  return withOwnedHandle(handle, async () => {
    const observed = await handle.stat({ bigint: true });

    if (!observed.isFile() || observed.dev !== identity.dev || observed.ino !== identity.ino)
      throw new Error('Controller dependency identity changed during snapshot.');

    const hasher = new Bun.CryptoHasher('sha256');
    let bytes = 0;

    for (;;) {
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, null);

      if (bytesRead === 0) break;
      hasher.update(buffer.subarray(0, bytesRead));
      bytes += bytesRead;
    }

    return { path: relative.replaceAll(path.sep, '/'), bytes, sha256: hasher.digest('hex') };
  });
}

async function dependencyEntries(root: string, links: LinkEntry[]): Promise<FileEntry[]> {
  const paths = packageFiles(root, 'node_modules', links);
  const files: FileEntry[] = [];
  let fileIndex = 0;

  // Bound the Windows install snapshot to 32 dependency handles and 2 MiB of read buffers.
  const readers = Array.from({ length: 32 }, async () => {
    const buffer = Buffer.allocUnsafe(64 * 1024);

    // Claim a position before reading. A failed read closes the shared iterator.
    for (const file of paths) {
      const index = fileIndex++;

      files[index] = await readDependencyEntry(root, file, buffer);
    }
  });

  for (const result of await Promise.allSettled(readers)) if (result.status === 'rejected') throw result.reason;

  return files;
}

async function snapshotPreparedWindowsPackage(root: string): Promise<PackageBinding> {
  const files: FileEntry[][] = [];
  const links: LinkEntry[] = [];

  for (const relative of snapshotRoots(root))
    files.push(relative === 'node_modules' ? await dependencyEntries(root, links) : fileEntries(root, relative, links));

  return bindPackage(root, files.flat(), links);
}

async function targetIdentity(root: string): Promise<{ repository_id: string; project_ids: string[]; bundle: string }> {
  const runtimeConfig: unknown = await import(
    pathToFileURL(path.join(executingRoot, 'src/config/runtime-config.ts')).href
  );

  requireRuntimeConfigModule(runtimeConfig);
  const identity = runtimeConfig.readRuntimeConfigIdentityForObservation(root);

  if (identity.bundle !== 'packages/agent')
    throw new Error('Development controller is restricted to the Source logical packages/agent bundle.');

  return {
    repository_id: identity.repository_id,
    project_ids: identity.project_ids.sort(),
    bundle: identity.bundle,
  };
}

function save(file: string, value: unknown) {
  const pending = file + '.' + randomUUID() + '.pending';
  writeFileSync(pending, record(value), { flag: 'wx' });
  renameSync(pending, file);
}

function requireControllerDestination(target: string, controllerRoot: string) {
  targetRoot(target);
  canonicalDirectory(path.dirname(controllerRoot));

  if (
    !path.isAbsolute(controllerRoot) ||
    path.resolve(controllerRoot) !== controllerRoot ||
    contained(target, controllerRoot) ||
    contained(controllerRoot, target) ||
    existsSync(controllerRoot)
  )
    throw new Error('Controller destination must be new and outside the editable target.');
}

export async function prepareDevelopmentController({
  target,
  controllerRoot,
}: {
  readonly target: string;
  readonly controllerRoot: string;
}) {
  requireControllerDestination(target, controllerRoot);
  packageIdentity(executingRoot);
  const lockBytes = readPortableLock(executingRoot);

  const identity = await targetIdentity(target),
    executable = resolvePinnedBun({ root: executingRoot }),
    started = Date.now();

  mkdirSync(controllerRoot);
  const root = path.join(controllerRoot, 'package');
  mkdirSync(root);

  const roots = controllerPackageRoots(executingRoot, 'copy');
  const files = roots.flatMap((relative) => fileEntries(executingRoot, relative));

  for (const file of files) {
    const destination = path.join(root, file.path);
    mkdirSync(path.dirname(destination), { recursive: true });
    copyFileSync(path.join(executingRoot, file.path), destination);

    if (
      hash(readFileSync(destination)) !== file.sha256 ||
      hash(readFileSync(path.join(executingRoot, file.path))) !== file.sha256
    )
      throw new Error('Executing package changed during construction.');
  }

  if (!readPortableLock(executingRoot).equals(lockBytes))
    throw new Error('Executing package lock changed during construction.');
  writeFileSync(path.join(root, 'bun.lock'), lockBytes);
  const engine = path.join(controllerRoot, process.platform === 'win32' ? 'bun.exe' : 'bun');
  copyFileSync(executable, engine);
  const installStarted = Date.now();
  stageMarker('install', 'start', installStarted);
  invoke({
    executable: engine,
    packageRoot: root,
    args: ['install', '--frozen-lockfile', '--ignore-scripts', '--production', '--backend=copyfile'],
    controllerRoot,
  });
  stageMarker('install', 'end', installStarted);

  if (!readPortableLock(root).equals(lockBytes)) throw new Error('Frozen controller lock changed during installation.');
  const snapshotStarted = Date.now();
  stageMarker('snapshot', 'start', snapshotStarted);
  const packageBinding = process.platform === 'win32' ? await snapshotPreparedWindowsPackage(root) : snapshot(root);
  stageMarker('snapshot', 'end', snapshotStarted);

  const state: ControllerState = {
    schema: 'VidaDevelopmentController/v1',
    controller_root: controllerRoot,
    entrypoint: path.join(root, 'bin/development-controller.ts'),
    invocation: { executable: engine, args: entryArguments(root) },
    status: 'prepared',
    target,
    identity,
    package_root: root,
    engine,
    engine_sha256: hash(readFileSync(engine)),
    package_binding: packageBinding,
    elapsed_ms: Date.now() - started,
  };

  save(path.join(controllerRoot, 'controller.json'), state);

  return state;
}

function requireControllerMetadata(state: ControllerState, controllerRoot: string) {
  const keys = [
    'schema',
    'controller_root',
    'entrypoint',
    'invocation',
    'status',
    'target',
    'identity',
    'package_root',
    'engine',
    'engine_sha256',
    'package_binding',
    'elapsed_ms',
    'qualification',
  ];

  if (
    Object.keys(state).some((key) => !keys.includes(key)) ||
    state.schema !== 'VidaDevelopmentController/v1' ||
    state.controller_root !== controllerRoot ||
    state.entrypoint !== path.join(controllerRoot, 'package/bin/development-controller.ts') ||
    record(state.invocation) !== record({ executable: state.engine, args: entryArguments(state.package_root) }) ||
    !['prepared', 'ready'].includes(state.status) ||
    state.package_root !== path.join(controllerRoot, 'package') ||
    state.engine !== path.join(controllerRoot, process.platform === 'win32' ? 'bun.exe' : 'bun')
  )
    throw new Error('Controller operational metadata differs.');
}

export async function inspectDevelopmentController({ controllerRoot }: { readonly controllerRoot: string }) {
  try {
    canonicalDirectory(controllerRoot);
  } catch (error) {
    if (!isMissingPathError(error)) throw error;
    throw new Error('Development controller root is unavailable.', { cause: error });
  }

  const state = readControllerState(path.join(controllerRoot, 'controller.json'));

  requireControllerMetadata(state, controllerRoot);
  requireReadyQualification(state);
  targetRoot(state.target);
  canonicalDirectory(state.package_root);

  if (
    contained(state.target, controllerRoot) ||
    contained(controllerRoot, state.target) ||
    hash(readFileSync(state.engine)) !== state.engine_sha256 ||
    snapshot(state.package_root).digest !== state.package_binding.digest
  )
    throw new Error('Controller integrity drifted.');

  if (record(await targetIdentity(state.target)) !== record(state.identity))
    throw new Error('Controller target identity differs.');

  return state;
}

export async function verifyDevelopmentController({ controllerRoot }: { readonly controllerRoot: string }) {
  const started = Date.now(),
    state = await inspectDevelopmentController({ controllerRoot });

  const output = invoke({
    executable: state.engine,
    packageRoot: state.package_root,
    args: [path.join(state.package_root, 'tooling/development-controller-qualification.ts')],
    controllerRoot,
    cwd: controllerRoot,
    additionalEnv: {
      VIDA_CONTROLLER_QUALIFICATION_TARGET: state.target,
      VIDA_CONTROLLER_QUALIFICATION_BINDING: state.package_binding.digest,
      VIDA_CONTROLLER_DIAGNOSTICS: String(process.env.VIDA_CONTROLLER_DIAGNOSTICS === 'true'),
    },
    nestedChildren: qualificationChildren,
  });

  const qualification = readQualification(output);
  requireMatchingQualification(qualification, state);
  await inspectDevelopmentController({ controllerRoot });

  if (
    !isStringValue(qualification.fixture_root) ||
    path.dirname(qualification.fixture_root) !== controllerRoot ||
    !path.basename(qualification.fixture_root).startsWith('qualification-')
  )
    throw new Error('Qualification fixture ownership differs.');
  const { rm } = await import('node:fs/promises');
  await rm(qualification.fixture_root, { recursive: true, force: true });
  const ready: ControllerState = { ...state, status: 'ready', qualification, elapsed_ms: Date.now() - started };
  save(path.join(controllerRoot, 'controller.json'), ready);

  return ready;
}

export async function executeDevelopmentController({ controllerRoot, command, args = [] }: ExecuteInput) {
  const qualificationError = 'A qualified controller and supported target command are required.';
  const targetError = 'Controlled execution requires the exact original target.';

  if (!commands.has(command)) throw new Error(qualificationError);
  const forwarded = args.slice();
  const index = forwarded.indexOf('--project-root');
  const target = forwarded[index + 1];

  if (index < 0 || !target || forwarded.lastIndexOf('--project-root') !== index) throw new Error(targetError);
  const state = await inspectDevelopmentController({ controllerRoot });

  if (state.status !== 'ready' || state.qualification?.package_binding !== state.package_binding.digest)
    throw new Error(qualificationError);

  if (target !== state.target) throw new Error(targetError);

  return invoke({
    executable: state.engine,
    packageRoot: state.package_root,
    args: [path.join(state.package_root, 'bin', cliCommandEntrypoint(command)), ...forwarded],
    controllerRoot,
    cwd: state.target,
  });
}

export function developmentControllerBinding(root: string) {
  return snapshot(root).digest;
}

function parseControllerCli(args: string[]) {
  const action = args.shift();

  if (!isControllerAction(action) || !Object.hasOwn(developmentControllerContract.modes, action))
    throw new Error(
      'development-controller prepare --target ABS --controller-root NEW_ABS | inspect|verify --controller-root ABS | exec --controller-root ABS -- COMMAND --project-root EXACT_TARGET ...',
    );
  const options: Record<string, string> = {};

  while (args.length) {
    const nextArgument = args.at(0);

    if (nextArgument === '--') break;

    const key = args.shift(),
      value = args.shift();

    if (
      key === undefined ||
      value === undefined ||
      !Object.values(developmentControllerContract.modes).some((mode) => mode.options.includes(key)) ||
      !value ||
      Object.hasOwn(options, key)
    )
      throw new Error('Invalid controller option.');
    options[key] = value;
  }

  validateControllerOptions(developmentControllerContract.modes[action], options);

  return { action, options, args };
}

function controlledCommand(commandArgs: string[]) {
  if (commandArgs.shift() !== '--') throw new Error('Controlled command separator missing.');

  if (commandArgs[0] === 'vida-agent') commandArgs.shift();
  const command = commandArgs.shift();

  if (!command) throw new Error('Controlled command is missing.');

  return { command, args: commandArgs };
}

export async function main(args: string[]): Promise<void> {
  const { action, options, args: commandArgs } = parseControllerCli(args);

  const input: ControllerInput = {
    target: options['--target'],
    controllerRoot: requiredOption(options, '--controller-root'),
  };

  if (action === 'exec') {
    process.stdout.write(
      await executeDevelopmentController({ controllerRoot: input.controllerRoot, ...controlledCommand(commandArgs) }),
    );

    return;
  }

  if (commandArgs.length) throw new Error('Unexpected controller arguments.');

  const result =
    action === 'prepare'
      ? await prepareDevelopmentController({
          target: requiredOption(options, '--target'),
          controllerRoot: input.controllerRoot,
        })
      : action === 'inspect'
        ? await inspectDevelopmentController(input)
        : action === 'verify'
          ? await verifyDevelopmentController(input)
          : (() => {
              throw new Error('Controller action is not valid here.');
            })();

  process.stdout.write(
    record({
      schema: result.schema,
      status: result.status,
      controller_root: result.controller_root,
      target: result.target,
      next_action: result.status === 'prepared' ? 'verify' : 'exec',
      qualification: result.qualification
        ? { status: result.qualification.status, checks: result.qualification.checks }
        : undefined,
    }),
  );
}

function validateControllerOptions(modeContract: ModeContract, options: Record<string, string>) {
  if (modeContract.required.some((key) => !options[key])) throw new Error('Required controller option is missing.');

  if (Object.keys(options).some((key) => !modeContract.options.includes(key)))
    throw new Error('Controller option is not supported for this mode.');
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  if (typeof Bun === 'undefined')
    process.exitCode = runPinnedBun([fileURLToPath(import.meta.url), ...process.argv.slice(2)]);
  else {
    resolvePinnedBun({ executable: process.execPath });
    main(process.argv.slice(2)).catch((error: unknown) => {
      process.stderr.write(
        record({ status: 'blocked', code: 'GAP-DEVELOPMENT-CONTROLLER-001', message: errorMessage(error) }),
      );
      process.exitCode = 1;
    });
  }
}
