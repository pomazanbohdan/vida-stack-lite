import { isRecord } from './run-request-fields.ts';
import { projectMappings } from './project-mapping-contract.ts';
import { cliCommandContracts } from './cli-command-contracts.ts';
import { installerProtectedFiles } from './cli-metadata.ts';

export { installerProtectedFiles } from './cli-metadata.ts';

import { spawnSync } from 'node:child_process';
import { lstatSync, readFileSync, type Stats } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkManifest, findNpmCli, positiveExitStatus, readPin, runPinnedBun, standaloneRuntime } from './bun.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { STABLE_VERSION } from '../src/contracts/check-primitives.ts';

const bundleRoot = fileURLToPath(new URL('../', import.meta.url));
const [manifestPath, ...protectedPaths] = installerProtectedFiles;

const nodeProbeOptions = { encoding: 'utf8', timeout: 30_000, windowsHide: true } as const;

const dependencyResolutionProgram =
  "import { statSync } from 'node:fs'; import { fileURLToPath } from 'node:url'; for (const dependency of JSON.parse(process.argv[1])) { if (!statSync(fileURLToPath(import.meta.resolve(dependency))).isFile()) throw new Error('Dependency entrypoint must be a file.'); }";

function isSingleLinkFile(info: Stats | undefined): boolean {
  return info?.isFile() === true && info.nlink === 1;
}

/** @param {string} root */
function packedLockfilePath(root: string): string {
  directoryChain(root);
  const lockfile = path.join(root, 'bun.lock');

  if (lstatSync(lockfile, { throwIfNoEntry: false })) return 'bun.lock';
  const embedded = path.join(root, 'dist', 'portable', 'bun.lock');
  directoryChain(path.dirname(embedded));
  const stat = lstatSync(embedded, { throwIfNoEntry: false });

  if (!isSingleLinkFile(stat)) {
    throw new Error('Portable bundle is missing its lockfile.');
  }

  return 'dist/portable/bun.lock';
}

/** @param {string} [root] @returns {Buffer} */
export function readPortableLock(root: string = bundleRoot): Buffer {
  const file = path.join(root, packedLockfilePath(root));
  const info = lstatSync(file);

  if (!isSingleLinkFile(info)) throw new Error('Installer lockfile must be a regular unlinked file.');

  return readFileSync(file);
}

/** @param {string} directory */
function requireDirectory(directory: string): void {
  const stat = lstatSync(directory);

  if (!stat.isDirectory()) throw new Error('Installer requires non-link directories.');
}

/** @param {string} directory */
function directoryChain(directory: string): void {
  const absolute = path.resolve(directory);
  const suffix = absolute.slice(path.parse(absolute).root.length);
  let current = absolute;
  requireDirectory(current);

  if (suffix.length === 0) return;

  for (const _segment of suffix.split(path.sep)) {
    current = path.dirname(current);
    requireDirectory(current);
  }
}

/** @param {string} root */
function snapshot(root: string) {
  const hasher = new Bun.CryptoHasher('sha256');
  const length = Buffer.alloc(8);

  const read = (relative: string): Buffer => {
    const file = path.join(root, relative === 'bun.lock' ? packedLockfilePath(root) : relative);
    directoryChain(path.dirname(file));
    const stat = lstatSync(file);

    if (!isSingleLinkFile(stat)) {
      throw new Error('Installer input must be a regular unlinked file: ' + relative);
    }

    const bytes = readFileSync(file);
    length.writeBigUInt64BE(BigInt(bytes.length));
    hasher.update(length).update(bytes);

    return bytes;
  };

  const manifest = read(manifestPath);
  protectedPaths.forEach(read);

  return { fingerprint: hasher.digest('hex'), manifest };
}

interface InstallEngines {
  node: string | undefined;
  npm: string | undefined;
}

interface InstallManifest {
  engines: InstallEngines | undefined;
  dependencyNames: string[];
}

/** @param {unknown} value @returns {value is Record<string, string>} */
function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => isStringValue(entry));
}

/** @param {Record<string, unknown>} value @returns {InstallEngines|undefined} */
function readManifestEngines(value: Record<string, unknown>): InstallEngines | undefined {
  const rawEngines = value.engines;

  if (rawEngines === undefined) return;

  if (!isRecord(rawEngines)) throw new Error('package.json engines must contain an object.');
  const { node, npm } = rawEngines;

  if ((node !== undefined && !isStringValue(node)) || (npm !== undefined && !isStringValue(npm))) {
    throw new Error('package.json engines.node and engines.npm must be strings.');
  }

  return { node, npm };
}

/** @param {Record<string, unknown>} value @returns {string[]} */
function readManifestDependencies(value: Record<string, unknown>): string[] {
  const dependencies = value.dependencies;

  if (dependencies === undefined) return [];

  if (!isStringRecord(dependencies))
    throw new Error('package.json dependencies must map package names to version strings.');

  return Object.keys(dependencies);
}

/** @param {Buffer} bytes @returns {InstallManifest} */
function readInstallManifest(bytes: Buffer): InstallManifest {
  const value: unknown = JSON.parse(bytes.toString('utf8'));

  if (!isRecord(value)) throw new Error('package.json must contain an object.');

  return {
    engines: readManifestEngines(value),
    dependencyNames: readManifestDependencies(value),
  };
}

interface InstallValues {
  projects: string[];
  '--project-root'?: string;
  '--repository'?: string;
}

interface InstallArguments {
  check: boolean;
  init: string[];
}

interface InstallIdentity {
  projectRoot: string;
  repository: string;
}

type InstallOption = (typeof cliCommandContracts.install.options)[number];

function invalidInstallArguments(): Error {
  return new Error(`Usage: ${cliCommandContracts.install.syntax}`);
}

/** @param {InstallValues} values @param {string|undefined} value @param {InstallOption|undefined} option */
function recordInstallOption(
  values: InstallValues,
  value: string | undefined,
  option: InstallOption | undefined,
): void {
  if (option?.arity !== 1 || !value) throw invalidInstallArguments();

  if ('repeatable' in option) {
    values.projects.push(value);
  } else {
    if (Object.hasOwn(values, option.name)) throw invalidInstallArguments();
    values[option.name] = value;
  }
}

/** @param {readonly string[]} args */
function collectInstallArguments(args: readonly string[]) {
  const values = { projects: [] };
  let check = false;
  const argumentsToRead = args.values();

  for (const key of argumentsToRead) {
    const option = cliCommandContracts.install.options.find(({ name }) => name === key);

    if (option?.arity === 0) {
      if (check) throw invalidInstallArguments();
      check = true;
      continue;
    }

    recordInstallOption(values, argumentsToRead.next().value, option);
  }

  return { values, check };
}

/** @param {InstallValues} values @param {boolean} check */
function validateInstallCombination(values: InstallValues, check: boolean): InstallIdentity | undefined {
  if (Object.keys(values).length === 1 && values.projects.length === 0) return;
  const projectRoot = values['--project-root'];
  const repository = values['--repository'];

  if (check || !projectRoot || !repository || values.projects.length === 0) {
    throw new Error('Initialization arguments must be all present, without --check.');
  }

  return { projectRoot, repository };
}

/** @param {string} projectRoot */
function requireInstallProjectRoot(projectRoot: string): void {
  if (!path.isAbsolute(projectRoot) || path.resolve(projectRoot) !== projectRoot)
    throw new Error('Initialization requires a canonical absolute project root.');
}

/** @param {InstallIdentity} identity */
function validateInstallIdentity({ projectRoot, repository }: InstallIdentity): void {
  requireInstallProjectRoot(projectRoot);

  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(repository))
    throw new Error('Repository must be a lowercase slug of 1–64 characters.');
}

/** @param {InstallIdentity|undefined} identity @param {readonly string[]} projects */
function initializationArgv(identity: InstallIdentity | undefined, projects: readonly string[]): string[] {
  if (!identity) return [];
  const { projectRoot, repository } = identity;
  validateInstallIdentity(identity);
  projectMappings(projects);
  directoryChain(projectRoot);

  return [
    '--project-root',
    projectRoot,
    '--repository',
    repository,
    ...projects.flatMap((entry) => ['--project', entry]),
  ];
}

/** @param {readonly string[]} args @returns {InstallArguments} */
function argumentsFor(args: readonly string[]): InstallArguments {
  const { values, check } = collectInstallArguments(args);
  const identity = validateInstallCombination(values, check);

  return { check, init: initializationArgv(identity, values.projects) };
}

/** @param {{error?: Error|null, signal?: NodeJS.Signals|null, status: number|null}} result @param {string} label */
function requireSuccess(
  result: { error?: Error | null; signal?: NodeJS.Signals | null; status: number | null },
  label: string,
): void {
  if (result.error || result.signal || result.status !== 0) {
    throw Object.assign(new Error(label + ' failed.'), {
      exitCode: positiveExitStatus(result.status),
    });
  }
}

/** @param {string} root @param {string} npmCli @param {string} node @param {string|undefined} executable @param {number} timeoutMs @returns {Parameters<typeof runPinnedBun>[1]} */
function installBunOptions(
  root: string,
  npmCli: string,
  node: string,
  executable: string | undefined,
  timeoutMs: number,
): Parameters<typeof runPinnedBun>[1] {
  const bunOptions: Parameters<typeof runPinnedBun>[1] = {
    root,
    cwd: root,
    npmCli,
    node,
  };

  if (executable !== undefined) Object.assign(bunOptions, { executable });

  return Object.assign(bunOptions, { timeoutMs });
}

interface InstallOptions {
  root?: string;
  nodeVersion?: string;
  node?: string;
  spawn?: typeof spawnSync;
  runBun?: typeof runPinnedBun;
  bunExecutable?: string;
  bunTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
}

function bunInstallOptions(
  root: string,
  executable: string,
  options: InstallOptions,
): Parameters<typeof runPinnedBun>[1] {
  const bunOptions: Parameters<typeof runPinnedBun>[1] = {
    root,
    cwd: root,
    executable,
    timeoutMs: options.bunTimeoutMs ?? 300_000,
  };

  if (options.spawn) Object.assign(bunOptions, { spawn: options.spawn });

  if (options.env) Object.assign(bunOptions, { env: options.env });

  return bunOptions;
}

function initializeProject(
  root: string,
  init: string[],
  unchanged: () => void,
  run: typeof runPinnedBun,
  options: Parameters<typeof runPinnedBun>[1],
) {
  if (!init.length) return 'not_requested';
  let status: number;

  try {
    status = run([path.join(root, 'bin/init.ts'), ...init], options);
  } finally {
    unchanged();
  }

  requireSuccess({ status }, 'Project initialization');

  return 'delegated_successfully';
}

function requireAbsoluteBun(executable: string | undefined): void {
  if (executable !== undefined && !path.isAbsolute(executable))
    throw new Error('Bun executable must be an absolute path.');
}

function installBunProtocol(
  root: string,
  unchanged: () => void,
  manifest: InstallManifest,
  check: boolean,
  init: string[],
  options: InstallOptions,
) {
  const pin = readPin(root);
  checkManifest(root, pin);
  const bunVersion = process.versions.bun;

  if (bunVersion !== pin) {
    throw new Error(`Bun version must equal package.json and .bun-version: ${pin}`);
  }

  const executable = options.bunExecutable ?? process.execPath;
  requireAbsoluteBun(executable);

  unchanged();

  if (check)
    return {
      status: 'prerequisites_valid',
      bun: bunVersion,
      bun_executable: process.execPath,
      bun_pin: pin,
      runtime: 'bun',
      bun_resolution: 'not_checked',
      dependencies: 'not_checked',
      initialization: 'not_requested',
    };
  const run = options.runBun ?? runPinnedBun;
  const bunOptions = bunInstallOptions(root, executable, options);

  const dependencyCheck = run(
    [
      '--no-env-file',
      '--no-install',
      `--config=${path.join(root, 'bunfig.toml')}`,
      '--eval',
      dependencyResolutionProgram,
      JSON.stringify(manifest.dependencyNames),
    ],
    bunOptions,
  );

  requireSuccess({ status: dependencyCheck }, 'Bun dependency entrypoint check');
  unchanged();

  const initialization = initializeProject(root, init, unchanged, run, bunOptions);

  return {
    status: 'bun_dependencies_valid',
    bun_pin: pin,
    initialization,
    runtime_activation: 'not_performed',
  };
}

function checkNodeDependencyEntries(root: string, node: string, manifest: InstallManifest): void {
  const dependencyCheck = spawnSync(
    node,
    ['--input-type=module', '--eval', dependencyResolutionProgram, JSON.stringify(manifest.dependencyNames)],
    { cwd: root, ...nodeProbeOptions },
  );

  if (dependencyCheck.error || dependencyCheck.signal || dependencyCheck.status !== 0)
    throw new Error(
      'Cannot find module for a declared npm dependency: ' +
        String(dependencyCheck.stderr || dependencyCheck.error?.message || 'dependency resolution failed').slice(
          0,
          1024,
        ),
    );
}

function installEmbedded(root: string, executable: string, unchanged: () => void, { check, init }: InstallArguments) {
  unchanged();

  if (check)
    return {
      status: 'prerequisites_valid',
      bun_pin: readPin(root),
      runtime: 'embedded',
      initialization: 'not_requested',
    };
  const initialization = initializeProject(root, init, unchanged, runPinnedBun, { root, cwd: root, executable });

  return {
    status: 'embedded_runtime_valid',
    bun_pin: readPin(root),
    initialization,
    runtime_activation: 'not_performed',
  };
}

function nodePrerequisites(root: string, manifest: InstallManifest, options: InstallOptions) {
  const nodeVersion = options.nodeVersion ?? process.versions.node;
  const requiredNode = manifest.engines?.node;
  const requiredNpm = manifest.engines?.npm;

  if (nodeVersion !== requiredNode || !STABLE_VERSION.test(nodeVersion)) {
    throw new Error('Node version must equal package.json engines.node: ' + requiredNode);
  }

  const npmMajor = /^(0|[1-9]\d*)\.x$/.exec(String(requiredNpm));

  if (!npmMajor) throw new Error('package.json engines.npm must declare one major as N.x.');
  const pin = readPin(root);
  checkManifest(root, pin);
  const node = options.node ?? process.execPath;
  const npmCli = findNpmCli(node);

  const probe = (options.spawn ?? spawnSync)(node, [npmCli, '--version'], {
    cwd: root,
    ...nodeProbeOptions,
  });

  requireSuccess(probe, 'Node-adjacent npm prerequisite check');
  const npmVersion = String(probe.stdout).trim();

  if (!STABLE_VERSION.test(npmVersion) || npmVersion.split('.')[0] !== npmMajor[1]) {
    throw new Error('npm version must satisfy package.json engines.npm: ' + requiredNpm);
  }

  return { nodeVersion, npmVersion, pin, node, npmCli };
}

function installNodeProtocol(
  root: string,
  unchanged: () => void,
  manifest: InstallManifest,
  { check, init }: InstallArguments,
  options: InstallOptions,
) {
  const executable = options.bunExecutable;
  requireAbsoluteBun(executable);
  const { nodeVersion, npmVersion, pin, node, npmCli } = nodePrerequisites(root, manifest, options);

  unchanged();

  if (check)
    return {
      status: 'prerequisites_valid',
      node: nodeVersion,
      npm: npmVersion,
      bun_pin: pin,
      bun_resolution: 'not_checked',
      dependencies: 'not_checked',
      initialization: 'not_requested',
    };
  checkNodeDependencyEntries(root, node, manifest);
  const run = options.runBun ?? runPinnedBun;
  const bunOptions = installBunOptions(root, npmCli, node, executable, options.bunTimeoutMs ?? 300_000);
  unchanged();
  const initialization = initializeProject(root, init, unchanged, run, bunOptions);

  return {
    status: 'npm_dependencies_valid',
    bun_pin: pin,
    initialization,
    runtime_activation: 'not_performed',
  };
}

/** @param {readonly string[]} args @param {InstallOptions} [options] */
export function install(args: readonly string[], options: InstallOptions = {}) {
  const embedded = standaloneRuntime();
  const root = path.resolve(options.root ?? embedded?.root ?? bundleRoot);

  if (embedded && root !== embedded.root) throw new Error('Embedded installer package root differs.');
  const input = argumentsFor(args);
  const { fingerprint: before, manifest: manifestBytes } = snapshot(root);
  const manifest = readInstallManifest(manifestBytes);

  const unchanged = () => {
    if (snapshot(root).fingerprint !== before)
      throw new Error('Installer inputs changed; stop and reconcile before retrying.');
  };

  if (embedded) return installEmbedded(root, embedded.executable, unchanged, input);

  if (options.node === undefined && options.nodeVersion === undefined)
    return installBunProtocol(root, unchanged, manifest, input.check, input.init, options);

  return installNodeProtocol(root, unchanged, manifest, input, options);
}

export async function main({
  args = process.argv.slice(2),
  options,
  exit = process,
}: {
  args?: readonly string[];
  options?: InstallOptions;
  exit?: Pick<NodeJS.Process, 'exit' | 'exitCode'>;
} = {}): Promise<void> {
  try {
    if (args[0] === '--help') {
      const { cliMetadataResult } = await import('./cli-metadata.ts');
      console.log(JSON.stringify(cliMetadataResult(['install', '--help'], {})));
      exit.exit(0);
    }

    console.log(JSON.stringify(install(args, options)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    const exitCode = error instanceof Error && 'exitCode' in error ? error.exitCode : undefined;
    exit.exitCode = isNumberValue(exitCode) ? exitCode : 1;
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) await main();
