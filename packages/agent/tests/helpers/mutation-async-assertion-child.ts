import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  confirmedRunnerOutcome,
  junitOutcome,
  parseMutationBodyEvents,
  type MutationJUnitCase,
} from '../../tooling/mutation-evidence.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { generateMutationImage } from '../../tooling/mutation-generation.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

const preloadPath = fileURLToPath(new URL('../../tooling/mutation-test-preload.ts', import.meta.url));
export const elapsedMatcher: unknown = expect.any(Number);

export async function newRoot(prefix: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  await mkdir(path.join(root, 'tests'));

  return root;
}

export async function withRoot(prefix: string, run: (root: string) => Promise<void>, retainOnFailure?: string | true) {
  const root = await newRoot(prefix);
  let passed = false;

  try {
    await run(root);
    passed = true;
  } finally {
    if (passed || retainOnFailure === undefined) await rm(root, { recursive: true, force: true });
    else if (isStringValue(retainOnFailure)) console.error(retainOnFailure + root);
  }
}

export function validElapsed(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

export async function captured(root: string, suffix: string) {
  const file = path.join(root, 'adapters-' + suffix, 'per-test-coverage.json');

  const data: unknown = JSON.parse(await readFile(file, 'utf8'));

  if (!isRecord(data)) throw new Error('Missing capture record');

  return data;
}

type AdapterChild = Awaited<ReturnType<typeof run>>;

type AssertionSource = 'node-assert' | 'bun-expect' | null;

export function bodyCause(id: number, source: AssertionSource, causedFailure: boolean) {
  return { kind: 'body' as const, body_id: id, assertion_cause: causedFailure, assertion_source: source };
}

export function expectedBody(file: string, id: number, source: AssertionSource, causedFailure: boolean) {
  return { schema: 'MutationBodyEvent/v1' as const, test_file: file, ...bodyCause(id, source, causedFailure) };
}

export function outcome(child: AdapterChild, record?: (row: MutationJUnitCase) => void) {
  return junitOutcome(child.junit, [child.selectedTest], [], child.events, record);
}

export function expectUnproven(child: AdapterChild) {
  expect(() => outcome(child)).toThrow('JUnit failure is not proven to be a Bun assertion failure.');
}

export function image(file: string, source: Buffer, partition: string, runId: string) {
  return generateMutationImage(
    path.resolve(import.meta.dir, '../..'),
    {
      run_id: runId,
      partition,
      input_fingerprint: '1'.repeat(64),
      source_fingerprint: '2'.repeat(64),
      test_fingerprint: '3'.repeat(64),
      tool_fingerprint: '4'.repeat(64),
      partition_sources: [{ path: file, sha256: createHash('sha256').update(source).digest('hex') }],
    },
    { [file]: source },
  );
}

export async function copyHelper(root: string, name: 'expect-rejection.ts' | 'synchronous-child-outcome.ts') {
  const bytes = await readFile(new URL('./' + name, import.meta.url));
  const file = path.join(root, 'tests', 'helpers', name);

  await mkdir(path.dirname(file));
  await writeFile(file, bytes);
  expect(await readFile(file)).toEqual(bytes);

  return file;
}

export async function run(
  root: string,
  body: string,
  suffix: string,
  options: {
    additionalFiles?: readonly { suffix: string; body: string }[];
    bail?: boolean;
    capture?: boolean;
    exitCode?: 0 | 1;
    maxConcurrency?: number;
    parallel?: number;
    pattern?: string;
    ci?: 'false' | 'true';
    activeMutantId?: string;
    nativeCliAssertion?: boolean;
  } = {},
) {
  const sourceFiles = [{ suffix, body }, ...(options.additionalFiles ?? [])].map(
    ({ suffix: fileSuffix, body: fileBody }) => ({
      file: path.join(root, 'tests', `child-${fileSuffix}.test.ts`),
      body: fileBody,
    }),
  );

  const receiptFile = path.join(root, `body-${suffix}.jsonl`);
  const junitFile = path.join(root, `junit-${suffix}.xml`);

  for (const entry of sourceFiles) await writeFile(entry.file, entry.body);
  await writeFile(receiptFile, '');

  const childEnv: NodeJS.ProcessEnv = {
    ...process.env,
    AGENT_MUTATION_BODY_RECEIPTS: receiptFile,
    AGENT_MUTATION_ADAPTER_DIRECTORY: path.join(root, `adapters-${suffix}`),
    AGENT_MUTATION_PER_TEST_CAPTURE: options.capture ? '1' : undefined,
    AGENT_MUTATION_NATIVE_CLI_ASSERTION: options.nativeCliAssertion ? '1' : undefined,
  };

  if (options.activeMutantId !== undefined)
    Object.assign(childEnv, { __STRYKER_ACTIVE_MUTANT__: options.activeMutantId });

  if (options.ci !== undefined) Object.assign(childEnv, { CI: options.ci });

  const child = Bun.spawn(
    [
      process.execPath,
      '--no-env-file',
      '--no-install',
      'test',
      '--preload',
      preloadPath,
      ...sourceFiles.map(({ file }) => file),
      '--timeout=5000',
      '--reporter=junit',
      ...(options.bail ? ['--bail=1'] : []),
      ...(options.parallel === undefined ? [] : [`--parallel=${options.parallel}`]),
      ...(options.maxConcurrency === undefined ? [] : [`--max-concurrency=${options.maxConcurrency}`]),
      `--reporter-outfile=${junitFile}`,
      ...(options.pattern ? ['--test-name-pattern', options.pattern] : []),
    ],
    {
      cwd: root,
      timeout: 2000,
      env: childEnv,
      stdout: 'pipe',
      stderr: 'pipe',
    },
  );

  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);

  expect({ stdout, stderr, exitCode }).toMatchObject({ exitCode: options.exitCode ?? 1 });

  let junit: string;

  try {
    junit = await readFile(junitFile, 'utf8');
  } catch (error) {
    if (options.ci === 'true' && isRecord(error) && error.code === 'ENOENT') junit = '';
    else throw new Error(`Adapter child did not produce JUnit: ${stderr}`, { cause: error });
  }

  const bodyEventBytes = await readFile(receiptFile);
  // Evidence records bind canonical forward-slash relative paths (the preload
  // test key, MutationBodyEvent/v1 and per-test capture all emit that form);
  // derive expectations in the same form instead of the host separator.
  const selectedTests = sourceFiles.map(({ file }) => path.relative(root, file).replaceAll('\\', '/'));

  return {
    exitCode,
    stderr,
    junit,
    events: parseMutationBodyEvents(bodyEventBytes, selectedTests),
    bodyEventBytes,
    selectedTest: selectedTests[0]!,
    selectedTests,
  };
}

export async function checkUnsupported(root: string, body: string, suffix: string, message: string, ci?: 'false') {
  const control = ci ? { ci } : {};
  const ordinary = await run(root, body, 'ordinary', { exitCode: 0, ...control });
  expect(outcome(ordinary).outcome).toBe('passed');
  const unsupported = await run(root, body, suffix, { capture: true, ...control });
  expect(unsupported.stderr).toContain(message);
  expect(existsSync(path.join(root, 'adapters-' + suffix, 'per-test-coverage.json'))).toBe(false);
  expect(() => outcome(unsupported)).toThrow();
  expect(confirmedRunnerOutcome(unsupported.exitCode, 'unproven')).toBe('unknown');

  return unsupported;
}

export function expectConfirmed(child: AdapterChild, source: Exclude<AssertionSource, null>, single = true) {
  expect(child.events).toMatchObject([bodyCause(1, source, true)]);

  if (single) expect(child.events).toHaveLength(1);
  expect(confirmedRunnerOutcome(child.exitCode, outcome(child).outcome)).toBe('killed');
}

export function scenario(prefix: string, run: (root: string) => Promise<void>, retain?: string | true) {
  return () => withRoot(prefix, run, retain);
}

export function registrations(file: string, count: number, failing?: number) {
  return Array.from({ length: count }, (_, i) => ({
    test_file: file,
    body_id: i + 1,
    expected_failure: i + 1 === failing,
    describe_ids: [],
  }));
}

export function expectConsumed(child: AdapterChild, includeId = true) {
  const classified = outcome(child).outcome;
  expect(classified).toBe('unproven');
  expect(confirmedRunnerOutcome(child.exitCode, classified)).toBe('unknown');
  expect(child.events).toMatchObject([
    includeId ? bodyCause(1, null, false) : { kind: 'body', assertion_cause: false, assertion_source: null },
  ]);
  expect(child.events).toHaveLength(1);
}

export function script(root: string, suffix: string, options?: Parameters<typeof run>[3]) {
  // Use cooked segments so embedded child source keeps the same escapes as a plain template literal.
  return (parts: TemplateStringsArray, ...insertions: string[]) =>
    run(root, String.raw({ raw: parts }, ...insertions), suffix, options);
}

export function junitCase(test_file: string, name: string, outcome: 'passed' | 'failed') {
  return { test_file, name, outcome };
}
