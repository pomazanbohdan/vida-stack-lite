import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parseCloudToolLock } from '../../../tooling/agent/cloud-tooling-contracts.js';
import { stagedTaskProof, runTaskProof } from './task-proof.js';
import { withStagedGitSnapshot } from './staged-git-snapshot.js';
import { classifyMaintainedSourcePath, findMaintainedJavaScriptViolations } from './ts-only-source-gate.js';
import { tsukaStagedStages } from './lint-tsuka.js';
import { runOrderedStages, type Stage, type StageContext } from './precommit-stages.js';
import { createCompilerProject } from './quality-current.js';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.js';

export interface FocusedTestGuard {
  (packageRoot: string, files: readonly string[]): Promise<void> | void;
}

export interface KnipPrecommitOptions {
  readonly repositoryRoot: string;
  readonly bunExecutable: string;
  readonly requireImplementation?: boolean;
  readonly mutate?: boolean;
  readonly rejectFocusedTests: FocusedTestGuard;
}

interface PackageManifest {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly engines?: { readonly bun?: string; readonly node?: string };
  readonly packageManager?: string;
}

function stringRecordFrom(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;

  const record: Record<string, string> = {};

  for (const [name, entry] of Object.entries(value)) {
    if (!isStringValue(entry)) return undefined;
    record[name] = entry;
  }

  return record;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => isStringValue(entry));
}

function isolatedEnvironment(source: NodeJS.ProcessEnv, packageRoot: string): NodeJS.ProcessEnv {
  const env = { ...source };

  for (const key of Object.keys(env))
    if (
      /^(?:NODE_OPTIONS|NODE_PATH|BUN_OPTIONS|BUN_INSTALL|VIDA_STANDALONE_.*|VIDA_TASK_(?:REUSE|PROOF_FILE)|BUN_BE_BUN|COVERAGE_GATE_ROOT|CRAP_GATE_ROOT|BUN_NATIVE_COVERAGE_.*)$/iu.test(
        key,
      )
    )
      delete env[key];
  env.COVERAGE_GATE_ROOT = packageRoot;
  env.CRAP_GATE_ROOT = packageRoot;
  env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = '0';
  env.JITI_FS_CACHE = 'false';
  env.npm_config_offline = 'true';

  return env;
}

function output(executable: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): string {
  const result = spawnSync(executable, [...args], { cwd, env, encoding: 'utf8', windowsHide: true });

  if (result.error || result.signal || !Number.isInteger(result.status) || result.status !== 0)
    throw new Error(
      `${path.basename(executable)} ${args[0] ?? ''} failed: ${result.stderr || result.error?.message || result.signal || result.status}`,
    );

  return result.stdout.trim();
}

// Only pinned history checks need objects. Keep refs, index and writes in the owned snapshot.
export function stagedHistoryEnvironment(repository: string, root: string, env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const selected = env.VIDA_ISOLATED_TEST_FILE;

  if (
    !['crap-applicability.test.ts', 'crap-gate-cli.test.ts'].some(
      (file) => selected === path.resolve(root, 'packages/agent/tests', file),
    )
  )
    return env;

  const objects = output('git', ['rev-parse', '--path-format=absolute', '--git-path', 'objects'], repository, env);

  if (!path.isAbsolute(objects) || /[\r\n]/u.test(objects)) throw new Error('Invalid Git object directory');

  const history = mkdtempSync(path.join(path.dirname(root), 'history-'));
  output('git', ['init', '--quiet', '--template='], history, env);
  const gitDir = path.join(history, '.git');
  const alternate = process.platform === 'win32' ? objects.replaceAll('\\', '/') : objects;
  writeFileSync(path.join(gitDir, 'objects/info/alternates'), alternate + '\n', { flag: 'wx' });

  return { ...env, GIT_DIR: gitDir, GIT_WORK_TREE: root, GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1' };
}

function assertSucceeded(
  executable: string,
  args: readonly string[],
  result: {
    readonly error?: Error | undefined;
    readonly signal: NodeJS.Signals | null;
    readonly status: number | null;
  },
): void {
  if (result.error || result.signal || !Number.isInteger(result.status) || result.status !== 0)
    throw new Error(
      `${path.basename(args[0] ?? executable)} failed: ${result.error?.message ?? result.signal ?? result.status}`,
    );
}

function execute(executable: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv): void {
  assertSucceeded(
    executable,
    args,
    spawnSync(executable, [...args], { cwd, env, stdio: 'inherit', windowsHide: true }),
  );
}

async function executeStage(
  context: StageContext,
  ...[executable, args, cwd, env]: Parameters<typeof execute>
): Promise<void> {
  assertSucceeded(executable, args, await context.execute(executable, args, cwd, env));
}

function packageManifest(root: string): PackageManifest {
  const parsed: unknown = Bun.JSONC.parse(readFileSync(path.join(root, 'packages/agent/package.json'), 'utf8'));

  if (!isRecord(parsed)) throw new Error('Staged package manifest is not a JSON object.');

  const manifest: PackageManifestDraft = {};

  const dependencies = stringRecordFrom('dependencies' in parsed ? parsed.dependencies : undefined);

  if (dependencies !== undefined) manifest.dependencies = dependencies;
  const devDependencies = stringRecordFrom('devDependencies' in parsed ? parsed.devDependencies : undefined);

  if (devDependencies !== undefined) manifest.devDependencies = devDependencies;
  const enginesValue: unknown = 'engines' in parsed ? parsed.engines : undefined;

  if (isRecord(enginesValue)) {
    const engines: PackageEnginesDraft = {};

    if ('bun' in enginesValue && isStringValue(enginesValue.bun)) engines.bun = enginesValue.bun;

    if ('node' in enginesValue && isStringValue(enginesValue.node)) engines.node = enginesValue.node;
    manifest.engines = engines;
  }

  if ('packageManager' in parsed && isStringValue(parsed.packageManager))
    manifest.packageManager = parsed.packageManager;

  return manifest;
}

function lockfileFromParsed(parsed: unknown): Lockfile {
  if (!isRecord(parsed)) throw new Error('Staged Bun lockfile is not a JSON object.');

  const lockfile: LockfileDraft = {};

  const workspacesValue: unknown = 'workspaces' in parsed ? parsed.workspaces : undefined;

  if (isRecord(workspacesValue)) {
    const workspaces: Record<
      string,
      { devDependencies?: Record<string, string>; dependencies?: Record<string, string> }
    > = {};

    for (const [name, workspace] of Object.entries(workspacesValue)) {
      if (!isRecord(workspace)) continue;
      const entry: LockfileWorkspaceDraft = {};
      const devDependencies = stringRecordFrom('devDependencies' in workspace ? workspace.devDependencies : undefined);

      if (devDependencies !== undefined) entry.devDependencies = devDependencies;
      const dependencies = stringRecordFrom('dependencies' in workspace ? workspace.dependencies : undefined);

      if (dependencies !== undefined) entry.dependencies = dependencies;
      workspaces[name] = entry;
    }

    lockfile.workspaces = workspaces;
  }

  const packagesValue: unknown = 'packages' in parsed ? parsed.packages : undefined;

  if (isRecord(packagesValue)) {
    const packages: Record<string, readonly unknown[]> = {};

    for (const [name, entry] of Object.entries(packagesValue)) if (Array.isArray(entry)) packages[name] = entry;
    lockfile.packages = packages;
  }

  return lockfile;
}

function parseLockfile(root: string): Lockfile {
  const parsed: unknown = Bun.JSONC.parse(readFileSync(path.join(root, 'packages/agent/bun.lock'), 'utf8'));

  return lockfileFromParsed(parsed);
}

function verifyHost(bunExecutable: string, root: string, env: NodeJS.ProcessEnv, manifest: PackageManifest): void {
  const bunPin = readFileSync(path.join(root, 'packages/agent/.bun-version'), 'utf8').trim();

  if (bunPin.length === 0 || manifest.engines?.bun !== bunPin || manifest.packageManager !== `bun@${bunPin}`)
    throw new Error('Staged Bun pin and package manifest do not agree.');

  if (process.versions.bun !== bunPin || output(bunExecutable, ['--version'], root, env) !== bunPin)
    throw new Error(`Pre-commit must run under Bun ${bunPin}.`);
}

interface PackageEnginesDraft {
  bun?: string;
  node?: string;
}

interface PackageManifestDraft {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  engines?: PackageEnginesDraft;
  packageManager?: string;
}

interface LockfileWorkspaceDraft {
  devDependencies?: Record<string, string>;
  dependencies?: Record<string, string>;
}

interface LockfileDraft {
  workspaces?: Record<string, LockfileWorkspaceDraft>;
  packages?: Record<string, readonly unknown[]>;
}

interface InstalledPackageDraft {
  version?: string;
  bin?: string | Record<string, string>;
}

interface InstalledWrapperDraft {
  name?: string;
  version?: string;
}

interface Lockfile {
  readonly workspaces?: Record<
    string,
    { readonly devDependencies?: Record<string, string>; readonly dependencies?: Record<string, string> }
  >;
  readonly packages?: Readonly<Record<string, readonly unknown[]>>;
}

interface Toolchain {
  readonly knip: string;
  readonly oxlint: string;
  readonly tsgolintNative: string;
}

function lockedToolVersion(name: string, manifest: PackageManifest, lock: Lockfile): string {
  const expected = manifest.devDependencies?.[name] ?? manifest.dependencies?.[name];

  if (expected === undefined) throw new Error(`Staged package manifest does not pin ${name}.`);

  if (
    (lock.workspaces?.['']?.devDependencies?.[name] ?? lock.workspaces?.['']?.dependencies?.[name]) !== expected ||
    lock.packages?.[name]?.[0] !== `${name}@${expected}`
  )
    throw new Error(`Staged Bun lock does not agree with the ${name} manifest pin.`);

  return expected;
}

function installedPackage(root: string, name: string, manifest: PackageManifest, lock: Lockfile) {
  const expected = lockedToolVersion(name, manifest, lock);
  const packageRoot = path.join(root, 'packages/agent/node_modules', name);
  let metadata: string;

  try {
    metadata = readFileSync(path.join(packageRoot, 'package.json'), 'utf8');
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
    throw new Error(
      `Cannot find ${name}@${expected} in packages/agent/node_modules. ` +
        'Use a standalone hoisted install from packages/agent/bun.lock as described in packages/agent/TESTING.md.',
      { cause: error },
    );
  }

  const parsedInstalled: unknown = JSON.parse(metadata);

  if (!isRecord(parsedInstalled)) throw new Error(`Installed ${name} metadata is not a JSON object.`);

  const installed: InstalledPackageDraft = {};

  if ('version' in parsedInstalled && isStringValue(parsedInstalled.version))
    installed.version = parsedInstalled.version;
  const binValue: unknown = 'bin' in parsedInstalled ? parsedInstalled.bin : undefined;

  if (isStringValue(binValue)) installed.bin = binValue;
  else {
    const binRecord = stringRecordFrom(binValue);

    if (binRecord !== undefined) installed.bin = binRecord;
  }

  if (installed.version !== expected) throw new Error(`Installed ${name} does not match staged version ${expected}.`);

  return { packageRoot, installed };
}

function installedTool(
  root: string,
  name: string,
  manifest: PackageManifest,
  lock: Lockfile,
  selectedBin?: string,
): string {
  const { packageRoot, installed } = installedPackage(root, name, manifest, lock);
  const binName = selectedBin ?? (name === 'typescript' ? 'tsc' : name === 'oxlint-tsgolint' ? 'tsgolint' : name);
  const bin = isStringValue(installed.bin) ? installed.bin : installed.bin?.[binName];

  if (bin === undefined || path.isAbsolute(bin)) throw new Error(`Installed ${name} has no safe ${binName} CLI entry.`);
  const cli = path.resolve(packageRoot, bin);

  if (!cli.startsWith(path.resolve(packageRoot) + path.sep) || !existsSync(cli))
    throw new Error(`Installed ${name} CLI path is missing or escapes its package.`);

  return cli;
}

function installedTsgolintNative(root: string, manifest: PackageManifest, lock: Lockfile): string {
  const expected = lockedToolVersion('oxlint-tsgolint', manifest, lock);
  const requireFromPackage = createRequire(path.join(root, 'packages/agent/package.json'));
  const wrapperPackageJson = requireFromPackage.resolve('oxlint-tsgolint/package.json');

  const parsedWrapper: unknown = JSON.parse(readFileSync(wrapperPackageJson, 'utf8'));

  if (!isRecord(parsedWrapper)) throw new Error('Installed oxlint-tsgolint wrapper differs from its locked owner.');

  const wrapper: InstalledWrapperDraft = {};

  if ('name' in parsedWrapper && isStringValue(parsedWrapper.name)) wrapper.name = parsedWrapper.name;

  if ('version' in parsedWrapper && isStringValue(parsedWrapper.version)) wrapper.version = parsedWrapper.version;

  if (wrapper.name !== 'oxlint-tsgolint' || wrapper.version !== expected)
    throw new Error('Installed oxlint-tsgolint wrapper differs from its locked owner.');
  const target = `${process.platform}-${process.arch}`;
  const name = `@oxlint-tsgolint/${target}`;
  const wrapperMetadata = lock.packages?.['oxlint-tsgolint']?.[2];

  const optionalDependencies: unknown =
    isObjectValue(wrapperMetadata) && wrapperMetadata !== null && 'optionalDependencies' in wrapperMetadata
      ? wrapperMetadata.optionalDependencies
      : undefined;

  if (!isRecord(optionalDependencies) || !(name in optionalDependencies) || optionalDependencies[name] !== expected)
    throw new Error(`Staged Bun lock does not bind oxlint-tsgolint to ${name}@${expected}.`);

  if (lock.packages?.[name]?.[0] !== `${name}@${expected}`)
    throw new Error(`Staged Bun lock does not pin the ${name} native helper to ${expected}.`);
  const packageRoot = path.dirname(createRequire(wrapperPackageJson).resolve(`${name}/package.json`));

  const parsedInstalled: unknown = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

  if (!isRecord(parsedInstalled))
    throw new Error(`Installed ${name} does not match the locked platform helper ${expected}.`);

  const installedVersion: unknown = 'version' in parsedInstalled ? parsedInstalled.version : undefined;
  const installedOs: unknown = 'os' in parsedInstalled ? parsedInstalled.os : undefined;
  const installedCpu: unknown = 'cpu' in parsedInstalled ? parsedInstalled.cpu : undefined;

  if (
    installedVersion !== expected ||
    (installedOs !== undefined && (!isStringArray(installedOs) || !installedOs.includes(process.platform))) ||
    (installedCpu !== undefined && (!isStringArray(installedCpu) || !installedCpu.includes(process.arch)))
  )
    throw new Error(`Installed ${name} does not match the locked platform helper ${expected}.`);
  const executable = path.join(packageRoot, `tsgolint${process.platform === 'win32' ? '.exe' : ''}`);

  if (!existsSync(executable) || !lstatSync(executable).isFile())
    throw new Error(`Installed ${name} native executable is missing or not a regular file.`);

  return executable;
}

function toolchain(root: string, manifest: PackageManifest): Toolchain {
  const lock = parseLockfile(root);
  installedPackage(root, '@babel/parser', manifest, lock);
  installedTool(root, 'typescript', manifest, lock);

  return {
    knip: installedTool(root, 'knip', manifest, lock, 'knip-bun'),
    ...oxlintToolchain(root, manifest, lock),
  };
}

function isCodeFile(file: string): boolean {
  return /\.[cm]?[jt]sx?$/u.test(file);
}

function isTestFile(file: string): boolean {
  return /(?:^|\/)tests\//u.test(file) && isCodeFile(file);
}

function oxlintToolchain(
  root: string,
  manifest: PackageManifest,
  lock: Lockfile = parseLockfile(root),
): Pick<Toolchain, 'oxlint' | 'tsgolintNative'> {
  installedPackage(root, '@aranlucas/oxlint-plugin-anti-slop', manifest, lock);
  const expectedCli = installedTool(root, 'oxlint', manifest, lock);
  const owner = createRequire(path.join(root, 'packages/agent/package.json')).resolve('oxlint/package.json');
  const cli = path.join(path.dirname(owner), 'bin/oxlint');

  if (realpathSync(cli) !== realpathSync(expectedCli))
    throw new Error('Resolved Oxlint CLI differs from its installed owner.');

  return {
    oxlint: cli,
    tsgolintNative: installedTsgolintNative(root, manifest, lock),
  };
}

type OxlintConfigFile = 'oxlint.config.json' | 'oxlint.anti-slop.config.json';

function oxlintCommand(
  packageRoot: string,
  bunExecutable: string,
  env: NodeJS.ProcessEnv,
  oxlint: string,
  tsgolintNative: string,
  config: OxlintConfigFile,
): Parameters<typeof execute> {
  return [
    bunExecutable,
    [oxlint, '--type-aware', '--max-warnings', '0', '--config', config, 'bin', 'src', 'tests', 'tooling'],
    packageRoot,
    { ...env, OXLINT_TSGOLINT_PATH: tsgolintNative },
  ];
}

function staticGateStages(
  root: string,
  bunExecutable: string,
  env: NodeJS.ProcessEnv,
  tools: Toolchain,
  trackedFiles: readonly string[],
): Stage[] {
  const astGrep = Bun.which('ast-grep', { PATH: env.PATH ?? '' });

  const pin = parseCloudToolLock(readFileSync(path.join(root, '.codex/cloud-tooling.lock.json'), 'utf8')).tools.find(
    (tool) => tool.name === 'ast-grep',
  );

  if (!astGrep || !pin || output(astGrep, ['--version'], root, env) !== `ast-grep ${pin.version}`)
    throw new Error(`Pre-commit requires ast-grep ${pin?.version ?? 'from the cloud tooling lock'} on PATH.`);

  const pkg = path.join(root, 'packages/agent');

  const format: Parameters<typeof execute> = [
    bunExecutable,
    [
      'fmt',
      '--no-script',
      '--config',
      path.join(pkg, '.oxfmtrc.json'),
      '--check',
      ...['bin', 'src', 'tests', 'tooling', 'knip.config.ts'].map((relative) => path.join('packages/agent', relative)),
      'tooling/agent',
    ],
    root,
    env,
  ];

  const files = trackedFiles.flatMap((file) =>
    classifyMaintainedSourcePath(file) === 'typescript' ? [path.resolve(root, file)] : [],
  );
  // The snapshot owner checks and cleans this parent; keep generated config outside its raw tree.

  const configPath = path.join(path.dirname(root), 'tsconfig.staged.json');
  writeFileSync(configPath, `${JSON.stringify(createCompilerProject(pkg, root, files), null, 2)}\n`, {
    flag: 'wx',
    mode: 0o600,
  });

  const commands: Parameters<typeof execute>[] = [
    [astGrep, ['scan', '--config', 'sgconfig.yml', '.'], root, env],
    format,
    [bunExecutable, ['check', '--no-script', '--project', configPath, '--no-pretty'], pkg, env],
    oxlintCommand(pkg, bunExecutable, env, tools.oxlint, tools.tsgolintNative, 'oxlint.anti-slop.config.json'),
  ];

  return commands.map((command) => (context) => executeStage(context, ...command));
}

function runOxlintLeaf(config: OxlintConfigFile): void {
  const repositoryRoot = realpathSync(path.resolve(import.meta.dir, '../../..'));
  const packageRoot = path.join(repositoryRoot, 'packages/agent');
  const bunExecutable = realpathSync(process.execPath);
  const manifest = packageManifest(repositoryRoot);
  const env = isolatedEnvironment(process.env, packageRoot);
  verifyHost(bunExecutable, repositoryRoot, env, manifest);
  const tools = oxlintToolchain(repositoryRoot, manifest);
  execute(...oxlintCommand(packageRoot, bunExecutable, env, tools.oxlint, tools.tsgolintNative, config));
}

export function rejectStagedJavaScriptSources(files: readonly string[]): void {
  const violations = findMaintainedJavaScriptViolations(files);

  if (violations.length === 0) return;
  const details = violations.map(({ path: file, extension }) => `${file}\t${extension}`).join('\n');
  throw new Error(`Staged TS-only source gate failed:\n${details}`);
}

/** Run staged Knip and the existing commit gates on one byte-stable index snapshot. */
export async function runPreCommit(options: KnipPrecommitOptions): Promise<void> {
  const repositoryRoot = realpathSync(options.repositoryRoot);
  const bunExecutable = realpathSync(options.bunExecutable);
  const dependencyRoot = path.join(repositoryRoot, 'packages/agent/node_modules');
  const reuse = process.env.VIDA_TASK_REUSE;
  const proofFile = options.requireImplementation ? process.env.VIDA_TASK_PROOF_FILE : undefined;

  if (proofFile !== undefined && !path.isAbsolute(proofFile))
    throw new Error('VIDA_TASK_PROOF_FILE must be an absolute path to a new file.');

  let proof: ReturnType<typeof stagedTaskProof>;

  const report = await withStagedGitSnapshot({
    repositoryRoot,
    dependencyMounts: [{ workspaceRelativePath: 'packages/agent', installedNodeModules: dependencyRoot }],
    inspect: (snapshot) => {
      rejectStagedJavaScriptSources(snapshot.trackedFiles);

      if (options.requireImplementation || reuse !== undefined) proof = stagedTaskProof(snapshot, true, reuse);
    },
    run: async (snapshot) => {
      const { snapshotRoot, env: stagedEnv, trackedFiles } = snapshot;
      const packageRoot = path.join(snapshotRoot, 'packages/agent');
      const env = isolatedEnvironment({ ...stagedEnv }, packageRoot);
      const manifest = packageManifest(snapshotRoot);
      verifyHost(bunExecutable, snapshotRoot, env, manifest);
      const tools = toolchain(snapshotRoot, manifest);
      const testFiles = trackedFiles.filter(isTestFile).map((file) => path.join(snapshotRoot, file));

      // The focused-test guard stays behind Knip: a Knip finding rejects the commit before the guard runs.
      const knip: Stage = async (context) => {
        await executeStage(
          context,
          bunExecutable,
          [
            tools.knip,
            '--directory',
            snapshotRoot,
            '--config',
            'packages/agent/knip.config.ts',
            '--no-progress',
            '--max-issues',
            '0',
            '--treat-config-hints-as-errors',
            '--treat-tag-hints-as-errors',
          ],
          snapshotRoot,
          env,
        );
        await options.rejectFocusedTests(packageRoot, testFiles);
      };

      // Every stage only reads the staged tree; the tsuka profiles read it beside the other static gates.
      await runOrderedStages([
        knip,
        ...staticGateStages(snapshotRoot, bunExecutable, env, tools, trackedFiles),
        ...tsukaStagedStages({ repositoryRoot: snapshotRoot, packageRoot, bunExecutable, env, manifest }),
      ]);

      if (proof)
        return runTaskProof(
          proof,
          snapshotRoot,
          bunExecutable,
          env,
          (exe, args, cwd, childEnv) =>
            execute(exe, args, cwd, stagedHistoryEnvironment(repositoryRoot, snapshotRoot, childEnv)),
          options.mutate,
        );
      stagedTaskProof(snapshot);
    },
  });

  if (!report) return;
  const json = JSON.stringify(report);

  if (proofFile !== undefined) writeFileSync(proofFile, json + '\n', { flag: 'wx', mode: 0o600 });
  console.log(json);
}

if (import.meta.main) {
  const mode = process.argv[2];

  if (process.argv.length !== 3 || (mode !== '--lint-oxlint' && mode !== '--lint-anti-slop'))
    throw new Error('Usage: bun tooling/knip-precommit.ts --lint-oxlint|--lint-anti-slop');
  runOxlintLeaf(mode === '--lint-anti-slop' ? 'oxlint.anti-slop.config.json' : 'oxlint.config.json');
}
