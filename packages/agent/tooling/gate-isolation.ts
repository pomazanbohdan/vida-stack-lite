// Gate-runner isolation boundary for the Windows-native-binding interference
// class (.agent/work/bun-1.5-migration/PARITY-TRACE-INTERFERENCE.md §5 option 1).
// The canonical gate stays one sequential shared-process `bun test` run; the
// rebind family and its shared module/native-state neighbors run in dedicated
// processes so the fail-closed native-binding revalidation cannot be
// invalidated across files inside one shared process. The ordered canary pair
// (polluter first, delivery second) runs in its own bunfig-free process as the
// detector that fires if the class ever reproduces. Coverage is identical:
// every file a gate script lists runs exactly once, in exactly one group.
import { lstatSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isNumberValue } from '../src/contracts/predicate-primitives.js';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const perTestTimeoutMs = 5000;

export function skipCopiedBundleRecovery(env: NodeJS.ProcessEnv) {
  return env.AGENT_RUNTIME_MUTATION_PART === 'bun' || env.AGENT_RUNTIME_V8_COVERAGE === '1';
}

export const rebindIsolationFamily = [
  'tests/runtime-config-rebind.test.ts',
  'tests/runtime-config-rebind-delivery.test.ts',
  'tests/runtime-config-rebind-limits.test.ts',
  'tests/runtime-config-rebind-source.test.ts',
  'tests/runtime-config-rebind-fixture-lifecycle.test.ts',
  'tests/bun/runtime-initialization.test.ts',
  'tests/standalone-resource-custody-contract.test.ts',
  'tests/windows-live-attestation.test.ts',
  'tests/repair-cli-behavior.test.ts',
];

export const interferenceCanaryPair = [
  'tests/runtime-config-rebind.test.ts',
  'tests/runtime-config-rebind-delivery.test.ts',
];

export const correctionSuite = 'tests/automatic-work-correction.test.ts';

export function targetedCorrection(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
  selected = selectedGateFiles(args),
) {
  if (args.length !== 1 || selected?.[0] !== correctionSuite) return false;

  return (
    !env.VIDA_ISOLATED_TEST_FILE &&
    !env.VIDA_RETAINED_PAIR_FIXTURE &&
    !env.AGENT_RUNTIME_MUTATION_PART &&
    !env.AGENT_RUNTIME_V8_COVERAGE &&
    !env.AGENT_RUNTIME_NATIVE_COVERAGE_MAIN &&
    !env.VIDA_BUN_COVERAGE_RUN_ID &&
    !env.VIDA_BUN_COVERAGE_CLI_LAUNCH
  );
}

export type IsolationGroupKind = 'canary-pair' | 'isolated-file' | 'shared-pool';

export type IsolationGroup = {
  kind: IsolationGroupKind;
  files: readonly string[];
};

const gateFilePattern = /^(?:\.\.\/\.\.\/)?tests\/\S+[._](?:test|spec)\.[cm]?[jt]sx?$/u;

/** Bun also accepts directories and substring filters. Only exact paths can rule out SDK consumers. */
export function selectedGateFiles(args: readonly string[]): string[] | undefined {
  const files: string[] = [];
  const junitOptions = new Set<string>();

  let optionValue = false;

  for (const arg of args) {
    if (optionValue) {
      optionValue = false;
      continue;
    }

    if (['-t', '--test-name-pattern', '--timeout', '--seed'].includes(arg)) {
      optionValue = true;
      continue;
    }

    if (/^--(?:timeout|seed|test-name-pattern)=/u.test(arg) || arg === '--randomize') continue;

    if (arg === '--reporter=junit' || /^--reporter-outfile=\S/u.test(arg)) {
      const name = arg.slice(0, arg.indexOf('='));

      if (junitOptions.has(name)) return undefined;
      junitOptions.add(name);
      continue;
    }

    if (/[*?{}[\]]/u.test(arg)) return undefined;
    const file = path.relative(packageRoot, path.resolve(packageRoot, arg.replaceAll('\\', '/'))).replaceAll('\\', '/');

    if (!gateFilePattern.test(file) || !lstatSync(path.join(packageRoot, file), { throwIfNoEntry: false })?.isFile())
      return undefined;
    files.push(process.platform === 'win32' ? file.toLowerCase() : file);
  }

  if (junitOptions.size === 1) return undefined;

  return files.length ? files : undefined;
}

export async function prepareGateInputs(files: readonly string[] | undefined): Promise<void> {
  const { ensureSdkCoverageInputsForTests } = await import('../../../tooling/agent/sdk-coverage-readiness.ts');
  await ensureSdkCoverageInputsForTests({ root: packageRoot, ...(files && { tests: files }) });
}

/** Literal test-file tokens of one gate script, in script order. */
export function phaseTestFiles(script: string): string[] {
  const files: string[] = [];

  for (const match of script.matchAll(/tests\/(\S+\.(?:test|spec)\.(?:ts|mts|cts|tsx))(?=\s|$)/gu)) {
    const file = match[1];

    if (file) files.push(`tests/${file}`);
  }

  return files;
}

/** Split one gate file list into dedicated-process groups plus the shared pool. */
export function isolationPlan(files: readonly string[], mode: 'gate' | 'targeted' = 'gate'): readonly IsolationGroup[] {
  const seen = new Set<string>();

  for (const file of files) {
    if (!gateFilePattern.test(file)) throw new Error(`gate-isolation: not a gate test file: ${file}`);

    if (seen.has(file)) throw new Error(`gate-isolation: duplicate gate test file: ${file}`);

    seen.add(file);
  }

  const pair = interferenceCanaryPair.every((file) => seen.has(file)) ? interferenceCanaryPair : [];

  if (mode === 'gate' && !pair.length && interferenceCanaryPair.some((file) => seen.has(file)))
    throw new Error('gate-isolation: the interference canary pair must be listed as a whole');

  const family = rebindIsolationFamily.filter((file) => seen.has(file));
  const groups: IsolationGroup[] = [];

  if (pair.length) groups.push({ kind: 'canary-pair', files: pair });

  for (const file of family) {
    if (!pair.includes(file)) groups.push({ kind: 'isolated-file', files: [file] });
  }

  const shared = files.filter((file) => !rebindIsolationFamily.includes(file));

  if (shared.length > 0) groups.push({ kind: 'shared-pool', files: shared });

  const planned = groups.flatMap((group) => group.files);

  if (planned.length !== files.length || new Set(planned).size !== planned.length)
    throw new Error('gate-isolation: isolation groups do not partition the gate file list');

  return groups;
}

// Only literal file lists can use the gate runner without losing Bun options.
export function targetedIsolationPlan(args: readonly string[], files = selectedGateFiles(args)) {
  if (
    !files ||
    files.length !== args.length ||
    files.length < 2 ||
    !files.some((file) => rebindIsolationFamily.includes(file))
  )
    return undefined;

  return isolationPlan(files, 'targeted');
}

async function runGroup(gate: string, group: IsolationGroup, index: number, total: number): Promise<number> {
  // The canary pair needs argument order, so it runs where no bunfig.toml is
  // found (bun then keeps argument order instead of randomizing); the
  // remaining groups keep the canonical package-root environment.
  const neutral = group.kind === 'canary-pair';
  const cwd = neutral ? path.join(packageRoot, '.tmp') : packageRoot;

  if (neutral) mkdirSync(cwd, { recursive: true });

  const targets = neutral ? group.files.map((file) => path.resolve(packageRoot, file)) : [...group.files];
  const start = performance.now();

  const proc = Bun.spawn([process.execPath, 'test', '--timeout', String(perTestTimeoutMs), ...targets], {
    cwd,
    stdout: 'inherit',
    stderr: 'inherit',
    stdin: 'inherit',
  });

  const code = await proc.exited;
  const elapsed = Math.round(performance.now() - start);

  if (!isNumberValue(code)) {
    console.error(`gate-isolation: ${gate} ${group.kind} group ended without a terminal status`);

    return 1;
  }

  console.log(
    `gate-isolation: ${gate} group ${index + 1}/${total} ${group.kind} ${targets.length} file(s) exit=${code} ${elapsed}ms`,
  );

  return code;
}

async function main(): Promise<void> {
  const [gate, ...files] = process.argv.slice(2);

  const selected = gate === 'targeted' ? selectedGateFiles(files) : files;
  const plan = gate === 'targeted' ? targetedIsolationPlan(files, selected) : undefined;

  if (gate === 'targeted' && !plan) {
    if (files[0] !== '--help' && files[0] !== '-h') await prepareGateInputs(selected);

    if (targetedCorrection(files, process.env, selected)) {
      const { runTargetedCorrection } = await import('./task-shards.js');

      if (await runTargetedCorrection(packageRoot)) return;
    }

    const child = Bun.spawn([process.execPath, 'test', ...files], {
      cwd: packageRoot,
      stdout: 'inherit',
      stderr: 'inherit',
      stdin: 'inherit',
    });

    process.exitCode = await child.exited;

    return;
  }

  if ((gate !== 'repair' && gate !== 'pinned' && gate !== 'targeted') || files.length === 0) {
    console.error('usage: gate-isolation.ts <repair|pinned|targeted> <test-files...>');
    process.exitCode = 2;

    return;
  }

  const groups = plan ?? isolationPlan(files);
  await prepareGateInputs(selected);
  let failed = false;

  for (const [index, group] of groups.entries()) {
    if ((await runGroup(gate, group, index, groups.length)) !== 0) failed = true;
  }

  console.log(
    `gate-isolation: ${gate} ${failed ? 'FAILED' : 'passed'} (${groups.length} groups, ${files.length} files)`,
  );

  if (failed) process.exitCode = 1;
}

if (import.meta.main) await main();
