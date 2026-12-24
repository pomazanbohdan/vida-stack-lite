import { spawnSync, type SpawnSyncOptionsWithStringEncoding, type SpawnSyncReturns } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  rmdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { functionInventory as sharedFunctionInventory } from './function-inventory.js';
import { rejectFocusedTests } from './focused-test-guard.js';
import { environmentPath, isolatedToolEnvironment, prependEnvironmentPath } from './environment-path.js';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.js';

export { rejectFocusedTests };

type SyncResult = SpawnSyncReturns<string>;

type Environment = Record<string, string | undefined>;

type StagedEntry = { oid: string | undefined; mode: string | undefined };

type FileCapture = readonly [file: string, contents: Buffer];

type FunctionComplexityInventory = Map<string, number>;

type CrapFunctionRow = {
  file: string;
  start_offset: number;
  end_offset: number;
  status?: unknown;
  complexity: number;
  coverage: number;
  crap: number;
  identity: string;
  maximum_complexity: number;
  maximum_crap: number;
};

type CrapMaxima = { maximum_crap: number; maximum_complexity: number };

function optionalRecord(value: unknown): Record<string, unknown> | undefined {
  return isRecord(value) ? value : undefined;
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(message);

  return value;
}

function requireString(value: unknown, message: string): string {
  if (!isStringValue(value)) throw new Error(message);

  return value;
}

function hasFiniteCrapBudgets(value: Record<string, unknown>): boolean {
  return (
    isNumberValue(value.maximum_complexity) &&
    Number.isFinite(value.maximum_complexity) &&
    isNumberValue(value.maximum_crap) &&
    Number.isFinite(value.maximum_crap)
  );
}

function isCrapFunctionRow(value: unknown): value is CrapFunctionRow {
  return (
    isRecord(value) &&
    isStringValue(value.file) &&
    isNumberValue(value.start_offset) &&
    isNumberValue(value.end_offset) &&
    isNumberValue(value.complexity) &&
    isNumberValue(value.coverage) &&
    isNumberValue(value.crap) &&
    isStringValue(value.identity) &&
    hasFiniteCrapBudgets(value)
  );
}

function currentCrapRow(value: unknown): CrapFunctionRow | undefined {
  if (isRecord(value) && value.status === 'removed') return undefined;

  if (!isCrapFunctionRow(value)) throw new Error('Malformed, unmapped or incomplete CRAP function report.');

  return value;
}

const formula = 'CC^2 * (1 - function_coverage)^3 + CC';

const maintained = (file: string): boolean =>
  ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml', '.gitattributes'].includes(file) ||
  (file.startsWith('packages/agent/') && !/^packages\/agent\/(?:node_modules|dist|coverage|\.tmp)\//.test(file)) ||
  /^(?:tooling\/agent\/|tests\/agent\/|\.githooks\/)/.test(file);

function command(
  executable: string,
  args: string[],
  cwd: string,
  env: Environment,
  capture = true,
  input?: string | Buffer,
): SyncResult {
  const options: SpawnSyncOptionsWithStringEncoding = {
    cwd,
    env,
    encoding: 'utf8',
    stdio: capture ? 'pipe' : 'inherit',
    windowsHide: true,
    maxBuffer: 64 * 1024 * 1024,
  };

  if (input !== undefined) Object.assign(options, { input });
  const result = spawnSync(executable, args, options);

  if (result.error || result.signal || !Number.isInteger(result.status))
    throw new Error(`${executable} failed: ${result.error ?? result.signal}`);

  return result;
}

function capturedFailureOutput(result: SyncResult): string {
  return `${result.stdout ?? ''}${result.stderr ?? ''}`;
}

function checkedOutput(result: SyncResult, executable: string, args: string[]): string {
  if (result.status !== 0) throw new Error(`${executable} ${args[0]} failed:\n${capturedFailureOutput(result)}`);

  if (!isStringValue(result.stdout)) throw new Error(`${executable} ${args[0]} produced no captured output.`);

  return result.stdout;
}

function checked(executable: string, args: string[], cwd: string, env: Environment, input?: string | Buffer): string {
  return checkedOutput(command(executable, args, cwd, env, true, input), executable, args);
}

const nul = (text: string): string[] => text.split('\0').filter(Boolean);

function git(root: string, args: string[], input?: string | Buffer): string {
  return checked('git', args, root, process.env, input);
}

export function pushedHead(input: string, head: string): number {
  let count = 0;

  for (const row of input.split(/\r?\n/).filter(Boolean)) {
    const { localObject } = parsePushRefRow(row);

    if (/^0+$/.test(localObject)) continue;

    if (localObject !== head) throw new Error('Every pushed local object must be current HEAD.');
    count++;
  }

  return count;
}

function parsePushRefRow(row: string) {
  const fields = row.trim().split(/\s+/);

  if (fields.length !== 4) throw new Error('Malformed pre-push ref row.');
  const [, localObject, , remoteObject] = fields;

  if (
    !isStringValue(localObject) ||
    !isStringValue(remoteObject) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(localObject) ||
    !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(remoteObject)
  )
    throw new Error('Malformed pre-push ref row.');

  return { localObject, remoteObject };
}

function plainTextPaths(attributes: string): Set<string> {
  const fields = attributes.split('\0');

  if (fields.pop() !== '' || fields.length % 3 !== 0) throw new Error('Invalid Git attribute output.');
  const text = new Set<string>();
  const lf = new Set<string>();
  const other = new Set<string>();

  for (let index = 0; index < fields.length; index += 3) {
    const [file, attribute, value] = fields.slice(index, index + 3);

    if (!file || !attribute || value === undefined) throw new Error('Invalid Git attribute output.');

    if (attribute === 'text' && (value === 'auto' || value === 'set')) text.add(file);
    else if (attribute === 'eol' && value === 'lf') lf.add(file);
    else other.add(file);
  }

  return new Set([...lf].filter((file) => text.has(file) && !other.has(file)));
}

function hashCapturedBlobs(root: string, tempRoot: string, captures: FileCapture[]): Map<string, string> {
  const directory = mkdtempSync(path.join(tempRoot, 'vida-git-blobs-'));
  const written: string[] = [];

  try {
    // Numbered files let Git hash the captured buffers without reopening the worktree.
    for (const [, contents] of captures) {
      const file = path.join(directory, String(written.length));
      const descriptor = openSync(file, 'wx', 0o600);
      written.push(file);

      try {
        writeFileSync(descriptor, contents);
      } finally {
        closeSync(descriptor);
      }
    }

    const input = written.map((file) => file.split(path.sep).join('/')).join('\n') + '\n';
    const oids = git(root, ['hash-object', '--no-filters', '--stdin-paths'], input).trim().split(/\r?\n/u);

    if (oids.length !== captures.length) throw new Error('Invalid Git blob hash count.');
    const hashes = new Map<string, string>();

    for (const [index, [file, contents]] of captures.entries()) {
      const copy = written[index];
      const oid = oids[index];

      if (!copy || !oid || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(oid)) throw new Error('Invalid Git blob hash.');

      if (!readFileSync(copy).equals(contents)) throw new Error(`Captured Git input changed: ${file}`);
      hashes.set(file, oid);
    }

    return hashes;
  } finally {
    for (const file of written) unlinkSync(file);
    rmdirSync(directory);
  }
}

function batchPlainTextHashes(root: string, tree: string, captures: FileCapture[]) {
  const candidates = captures.filter(([file, contents]) => !file.endsWith('.gitattributes') && !contents.includes(13));

  if (candidates.length < 2) return undefined;
  const args = ['--attr-source=' + tree, 'check-attr', '--all', '--stdin', '-z'];
  const input = candidates.map(([file]) => file).join('\0') + '\0';
  const attributes = git(root, args, input);
  const plain = plainTextPaths(attributes);
  const selected = candidates.filter(([file]) => plain.has(file));

  if (selected.length < 2) return undefined;
  const tempRoot = realpathSync(tmpdir());

  if (/[\r\n]/u.test(tempRoot)) return undefined;

  return {
    hashes: hashCapturedBlobs(root, tempRoot, selected),
    verifyAttributes() {
      if (git(root, args, input) !== attributes) throw new Error('Git attributes changed after validation.');
    },
  };
}

export function stableInputs(root: string, push = false): string {
  const changed = nul(git(root, ['diff', '--name-only', '-z'])).filter(maintained);
  const unknown = nul(git(root, ['ls-files', '--others', '--exclude-standard', '-z'])).filter(maintained);
  const staged = push ? nul(git(root, ['diff', '--cached', '--name-only', '-z', 'HEAD'])).filter(maintained) : [];

  if (changed.length || unknown.length || staged.length)
    throw new Error(
      `Checked inputs differ from ${push ? 'HEAD' : 'the index'}; resolve staging first:\n${[...new Set([...changed, ...unknown, ...staged])].join('\n')}`,
    );

  const files = nul(git(root, ['ls-files', '-z']))
    .filter(maintained)
    .sort();

  const bytes = files.map((file): FileCapture => {
    const absolute = path.join(root, file);
    const stat = lstatSync(absolute, { throwIfNoEntry: false });

    if (!stat) throw new Error(`Checked input is missing: ${file}`);

    if (!stat.isFile()) throw new Error(`Checked input is not a regular file: ${file}`);

    return [file, readFileSync(absolute)];
  });

  const index = git(root, ['ls-files', '--stage', '-z']);
  const attributes = git(root, ['write-tree']).trim();

  const ordered = [...bytes].sort(
    ([left], [right]) =>
      Number(!left.endsWith('.gitattributes')) - Number(!right.endsWith('.gitattributes')) || left.localeCompare(right),
  );

  const expected = indexObjects(index),
    objects: Array<[string, string]> = [];

  const batch = batchPlainTextHashes(root, attributes, ordered);

  for (const [file, contents] of ordered) {
    const oid =
      batch?.hashes.get(file) ??
      git(root, ['--attr-source=' + attributes, 'hash-object', '--path=' + file, '--stdin'], contents).trim();

    if (expected.get(file)?.oid !== oid)
      throw new Error('Staged bytes or mode changed after validation; commit denied.');
    objects.push([file, oid]);
  }

  batch?.verifyAttributes();
  verifyStagedObjects(root, objects, index);

  return JSON.stringify([
    git(root, ['rev-parse', 'HEAD']),
    index,
    bytes.map(([file, contents]) => [file, contents.toString('base64')]),
  ]);
}

function environment(pkg: string) {
  const env = { ...process.env };

  for (const key of Object.keys(env))
    if (
      /^(?:NODE_OPTIONS|BUN_OPTIONS|VIDA_STANDALONE_.*|BUN_BE_BUN|COVERAGE_GATE_ROOT|CRAP_GATE_ROOT|BUN_NATIVE_COVERAGE_.*)$/i.test(
        key,
      )
    )
      delete env[key];
  env.COVERAGE_GATE_ROOT = pkg;
  env.CRAP_GATE_ROOT = pkg;
  env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = '0';
  env.npm_config_offline = 'true';

  return env;
}

function installedPackage(pkg: string, name: string, version: string) {
  const directory = path.join(pkg, 'node_modules', name);
  const parsedManifest: unknown = JSON.parse(readFileSync(path.join(directory, 'package.json'), 'utf8'));
  const manifest = requireRecord(parsedManifest, `Malformed package manifest: ${name}`);

  if (manifest.version !== version)
    throw new Error(`Install the frozen package tools locally: ${name} ${version} required.`);

  return { directory, manifest };
}

function installedTool(pkg: string, name: string, version: string): string {
  const { directory, manifest } = installedPackage(pkg, name, version);

  return path.join(directory, executableEntry(manifest.bin, name));
}

function executableEntry(binValue: unknown, name: string): string {
  const bin = isStringValue(binValue)
    ? binValue
    : isRecord(binValue)
      ? binValue[name === 'typescript' ? 'tsc' : name]
      : undefined;

  if (!isStringValue(bin)) throw new Error(`Malformed executable entry: ${name}`);

  return bin;
}

function installedBun(pkg: string, env: Environment): string {
  const pin = readFileSync(path.join(pkg, '.bun-version'), 'utf8').trim();
  const manifestValue: unknown = JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8'));
  const manifest = requireRecord(manifestValue, 'Bun pin/manifest mismatch.');
  const engines = optionalRecord(manifest.engines);
  const bunVersion = engines?.bun;

  if (
    !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(pin) ||
    manifest.packageManager !== `bun@${pin}` ||
    bunVersion !== pin
  )
    throw new Error('Bun pin/manifest mismatch.');

  if (process.versions.bun === pin) return realpathSync(process.execPath);

  for (const directory of environmentPath(env).split(path.delimiter).filter(Boolean)) {
    const candidate = path.resolve(
      directory.replace(/^"(.*)"$/, '$1'),
      process.platform === 'win32' ? 'bun.exe' : 'bun',
    );

    if (!existsSync(candidate)) continue;
    const executable = realpathSync(candidate);

    if (checked(executable, ['--version'], pkg, env).trim() !== pin)
      throw new Error(`PATH Bun must be ${pin}; no download fallback is permitted.`);

    return executable;
  }

  throw new Error(`Install Bun ${pin} locally and put it on PATH; no npm-exec/download fallback is permitted.`);
}

export function measuredMaxima(
  reportValue: unknown,
  status: number | null,
  inventory: FunctionComplexityInventory,
): CrapMaxima {
  const report = requireRecord(reportValue, 'Malformed CRAP report header.');

  if (report.schema !== 'VidaCrapBudgetReport/v1' || report.formula !== formula || report.status !== 'pass')
    throw new Error('Malformed CRAP report header.');

  if (status !== 0) throw new Error(`Technical CRAP failure: ${status}`);
  const rows = report.functions;

  if (!Array.isArray(rows) || !rows.length) throw new Error('Missing complete CRAP function report.');
  const keys = new Set();
  const validRows: CrapFunctionRow[] = [];

  for (const rowValue of rows) {
    const typedRow = currentCrapRow(rowValue);

    if (!typedRow) continue;
    const key = `${typedRow.file}:${typedRow.start_offset}:${typedRow.end_offset}`;
    const expected = inventory.get(key);

    if (
      !expected ||
      keys.has(key) ||
      typedRow.complexity !== expected ||
      !Number.isInteger(typedRow.complexity) ||
      typedRow.complexity < 1 ||
      typedRow.coverage !== 1 ||
      !Number.isFinite(typedRow.crap) ||
      Math.abs(typedRow.crap - (typedRow.complexity ** 2 * (1 - typedRow.coverage) ** 3 + typedRow.complexity)) >
        1e-9 ||
      typedRow.complexity > typedRow.maximum_complexity ||
      typedRow.crap > typedRow.maximum_crap
    )
      throw new Error('Malformed, unmapped or incomplete CRAP function report.');
    keys.add(key);
    validRows.push(typedRow);
  }

  if (keys.size !== inventory.size) throw new Error('CRAP function inventory is incomplete.');

  if (report.selector_receipt === undefined || !isStringValue(report.coverage_run_id))
    throw new Error('CRAP report has no bound coverage selector receipt.');

  return {
    maximum_crap: Math.max(...validRows.map((row) => row.crap)),
    maximum_complexity: Math.max(...validRows.map((row) => row.complexity)),
  };
}

async function functionInventory(pkg: string): Promise<FunctionComplexityInventory> {
  const { maintainedSourceInventory } = await import('./maintained-source-inventory.js');
  const selected = maintainedSourceInventory(pkg);
  const inventory = new Map();

  for (const file of selected.mutationSources) {
    const source = readFileSync(path.join(pkg, file), 'utf8');

    for (const row of sharedFunctionInventory(source, file))
      inventory.set(`${file}:${row.start}:${row.end}`, row.complexity);
  }

  return inventory;
}

type FreshQualitySummary = {
  schema: 'VidaSourceQualitySummary/v1';
  coverage_run_id: string;
  maximum_crap: number;
  maximum_complexity: number;
  crap_report_sha256: string;
  coverage_report_sha256: string;
};

export function validateFreshQualityReports(input: {
  crapReportBytes: Buffer;
  coverageReportBytes: Buffer;
  collectionStatus: number | null;
  inventory: FunctionComplexityInventory;
}): FreshQualitySummary {
  if (input.collectionStatus !== 0) throw new Error(`Fresh coverage test collection failed: ${input.collectionStatus}`);
  const crapValue: unknown = JSON.parse(input.crapReportBytes.toString('utf8'));
  const maxima = measuredMaxima(crapValue, input.collectionStatus, input.inventory);
  const crapReport = requireRecord(crapValue, 'Malformed CRAP report header.');

  const coverageRunId = requireString(
    crapReport.coverage_run_id,
    'CRAP report has no bound coverage selector receipt.',
  );

  if (!coverageRunId) throw new Error('CRAP report has no bound coverage selector receipt.');
  const coverageValue: unknown = JSON.parse(input.coverageReportBytes.toString('utf8'));
  const coverageReport = requireRecord(coverageValue, 'Malformed coverage report.');

  if (
    (coverageReport.schema !== 'VidaBunCoverageReport/v1' && coverageReport.schema !== 'VidaBunCoverageReport/v2') ||
    coverageReport.run_id !== coverageRunId
  )
    throw new Error('Coverage and CRAP reports do not share one qualified run.');

  return {
    schema: 'VidaSourceQualitySummary/v1',
    coverage_run_id: coverageRunId,
    ...maxima,
    crap_report_sha256: createHash('sha256').update(input.crapReportBytes).digest('hex'),
    coverage_report_sha256: createHash('sha256').update(input.coverageReportBytes).digest('hex'),
  };
}

export async function runFreshFullQuality(input: {
  packageRoot: string;
  bunExecutable: string;
  assertStableInputs: () => void;
}): Promise<FreshQualitySummary> {
  const pkg = input.packageRoot;
  const baseEnv = environment(pkg);

  if (realpathSync(input.bunExecutable) !== installedBun(pkg, baseEnv))
    throw new Error('Full quality requires the package-selected Bun executable.');
  const env = prependEnvironmentPath(baseEnv, path.dirname(input.bunExecutable));
  assertPinnedQualityTools(pkg);
  const reportFile = path.join(pkg, 'coverage/bun-unified/crap-budget-report.json');
  const coverageReportFile = path.join(pkg, 'coverage/bun-unified/coverage-final.json');

  if (existsSync(reportFile)) unlinkSync(reportFile);

  const collection = command(
    input.bunExecutable,
    ['--no-env-file', '--no-install', '--config=' + path.join(pkg, 'bunfig.toml'), 'run', 'test:coverage:pinned'],
    pkg,
    env,
    false,
  );

  input.assertStableInputs();

  if (collection.status !== 0) throw new Error('Fresh coverage test collection failed; push rejected.');
  const crapReportBytes = readFileSync(reportFile);
  const coverageReportBytes = readFileSync(coverageReportFile);

  const summary = validateFreshQualityReports({
    crapReportBytes,
    coverageReportBytes,
    collectionStatus: collection.status,
    inventory: await functionInventory(pkg),
  });

  input.assertStableInputs();

  return summary;
}

function assertPinnedQualityTools(pkg: string): void {
  const manifest = requireRecord(
    JSON.parse(readFileSync(path.join(pkg, 'package.json'), 'utf8')),
    'Malformed package manifest.',
  );

  const dependencies = requireRecord(manifest.dependencies, 'Malformed dependencies.');
  const devDependencies = requireRecord(manifest.devDependencies, 'Malformed development dependencies.');
  installedTool(pkg, 'typescript', requireString(devDependencies.typescript, 'Missing TypeScript pin.'));
  installedPackage(
    pkg,
    'istanbul-lib-coverage',
    requireString(devDependencies['istanbul-lib-coverage'], 'Missing coverage pin.'),
  );
  installedPackage(
    pkg,
    'istanbul-lib-instrument',
    requireString(devDependencies['istanbul-lib-instrument'], 'Missing instrumenter pin.'),
  );
  installedPackage(pkg, '@babel/parser', requireString(dependencies['@babel/parser'], 'Missing parser pin.'));
}

export function releaseAssuranceEnvironment(pkg: string, bun: string): Environment {
  const env = prependEnvironmentPath(isolatedToolEnvironment(environment(pkg)), path.dirname(bun));

  if (realpathSync(bun) !== installedBun(pkg, env))
    throw new Error('Release assurance requires the package-selected Bun.');
  const pin = readFileSync(path.join(pkg, '.bun-version'), 'utf8').trim();

  if (checked(bun, ['--version'], pkg, env).trim() !== pin) throw new Error('Release assurance Bun version mismatch.');
  assertPinnedQualityTools(pkg);

  return env;
}

function indexObjects(index: string): Map<string, StagedEntry> {
  return new Map(
    nul(index).map((row) => {
      const split = row.indexOf('\t'),
        metadata = row.slice(0, split).split(' ');

      if (split < 0 || metadata[2] !== '0') throw new Error('Unmerged or invalid staged input.');

      return [row.slice(split + 1), { oid: metadata[1], mode: metadata[0] }];
    }),
  );
}

export function verifyStagedObjects(root: string, objects: Array<[string, string]>, index: string): void {
  const staged = indexObjects(git(root, ['ls-files', '--stage', '-z'])),
    previous = indexObjects(index);

  const expected = new Map(previous);

  for (const [file, oid] of objects) {
    const previousEntry = previous.get(file);

    if (!previousEntry) throw new Error('Formatted input is absent from the captured index.');
    expected.set(file, { ...previousEntry, oid });
  }

  if (
    staged.size !== expected.size ||
    [...expected].some(([file, value]) => staged.get(file)?.oid !== value.oid || staged.get(file)?.mode !== value.mode)
  )
    throw new Error('Staged bytes or mode changed after validation; commit denied.');
}

async function main(mode: string | undefined, hookRoot: string | undefined): Promise<void> {
  // The pre-commit hook has already resolved the root; the snapshot owner still verifies it.
  const root = hookRoot ?? git(process.cwd(), ['rev-parse', '--show-toplevel']).trim();
  const pkg = path.join(root, 'packages/agent');
  const env = environment(pkg);

  if (mode === 'pre-commit' || mode === 'task' || mode === 'task-mutation') {
    const bun = installedBun(pkg, env);
    const { runPreCommit } = await import('./knip-precommit.js');
    await runPreCommit({
      repositoryRoot: root,
      bunExecutable: bun,
      rejectFocusedTests,
      requireImplementation: mode !== 'pre-commit',
      mutate: mode === 'task-mutation',
    });

    return;
  }

  if (mode !== 'pre-push') throw new Error('Expected pre-commit, task, task-mutation or pre-push.');
  const head = git(root, ['rev-parse', 'HEAD']).trim();

  if (!pushedHead(readFileSync(0, 'utf8'), head)) return;
  const before = stableInputs(root, true);
  const bun = installedBun(pkg, env);
  assertPinnedQualityTools(pkg);
  const gitDirectory = path.resolve(root, git(root, ['rev-parse', '--git-common-dir']).trim());
  const lock = path.join(gitDirectory, 'vida-quality-run.lock');
  mkdirSync(lock);

  try {
    const { runReleaseSourceAssurance, runWindowsPushProfile } = await import('./windows-push-profile.ts');

    if (process.platform === 'win32') {
      const summary = await runWindowsPushProfile({
        packageRoot: pkg,
        bunExecutable: bun,
        environment: prependEnvironmentPath(env, path.dirname(bun)),
        assertStableInputs: () => {
          if (stableInputs(root, true) !== before)
            throw new Error('Checked HEAD inputs changed during Windows profile.');
        },
      });

      process.stdout.write(JSON.stringify(summary) + '\n');

      return;
    }

    const summary = await runReleaseSourceAssurance({
      packageRoot: pkg,
      bunExecutable: bun,
      assertStableInputs: () => {
        if (stableInputs(root, true) !== before)
          throw new Error('Checked HEAD inputs changed during release assurance.');
      },
    });

    process.stdout.write(JSON.stringify(summary) + '\n');
  } finally {
    rmdirSync(lock);
  }
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv[2], process.argv[2] === 'pre-commit' ? process.argv[3] : undefined).catch(reportHookError);
}

function reportHookError(error: unknown): void {
  process.stderr.write(`Git quality hook: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
