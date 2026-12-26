import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  confirmedRunnerOutcome,
  junitOutcome,
  nativeMutationActivationHitCount,
  observeJUnitCases,
  parseMutationBodyEvents,
  type MutationJUnitCase,
} from '../tooling/mutation-evidence.js';
import { requireSynchronousChildSuccess } from './helpers/synchronous-child-outcome.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import {
  readMutationPerTestCapture,
  validateMutationPerTestJoin,
  validateMutationPerTestRegistration,
} from '../tooling/mutation-per-test-evidence.ts';
import { generateMutationImage } from '../tooling/mutation-generation.ts';
import { isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

const preloadPath = fileURLToPath(new URL('../tooling/mutation-test-preload.ts', import.meta.url));
const elapsedMatcher: unknown = expect.any(Number);

async function withAdapterRoot(prefix: string, run: (root: string) => Promise<void>, retainOnFailure?: string | true) {
  const root = await mkdtemp(path.join(os.tmpdir(), prefix));
  let passed = false;

  try {
    await run(root);
    passed = true;
  } finally {
    if (passed || retainOnFailure === undefined) await rm(root, { recursive: true, force: true });
    else if (isStringValue(retainOnFailure)) console.error(retainOnFailure + root);
  }
}

function validElapsed(value: number): boolean {
  return Number.isFinite(value) && value >= 0;
}

function readCoverageText(root: string, suffix: string) {
  const file = path.join(root, 'adapters-' + suffix, 'per-test-coverage.json');

  return readFile(file, 'utf8');
}

type AssertionSource = 'node-assert' | 'bun-expect' | null;

function bodyCause(id: number, source: AssertionSource, causedFailure: boolean) {
  return { kind: 'body' as const, body_id: id, assertion_cause: causedFailure, assertion_source: source };
}

function expectedBody(file: string, id: number, source: AssertionSource, causedFailure: boolean) {
  return { schema: 'MutationBodyEvent/v1' as const, test_file: file, ...bodyCause(id, source, causedFailure) };
}

function childOutcome(child: Awaited<ReturnType<typeof runAdapterChild>>, record?: (row: MutationJUnitCase) => void) {
  return junitOutcome(child.junit, [child.selectedTest], [], child.events, record);
}

function expectUnprovenFailure(child: Awaited<ReturnType<typeof runAdapterChild>>) {
  expect(() => childOutcome(child)).toThrow('JUnit failure is not proven to be a Bun assertion failure.');
}

function generateAdapterImage(file: string, source: Buffer, partition: string, runId: string) {
  return generateMutationImage(
    path.resolve(import.meta.dir, '..'),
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

async function copyRejectionHelper(root: string) {
  const helperPath = fileURLToPath(new URL('./helpers/expect-rejection.ts', import.meta.url));
  const copiedHelperPath = path.join(root, 'tests', 'helpers', 'expect-rejection.ts');
  await mkdir(path.dirname(copiedHelperPath), { recursive: true });
  const helperBytes = await readFile(helperPath);
  await writeFile(copiedHelperPath, helperBytes);
  expect(await readFile(copiedHelperPath)).toEqual(helperBytes);

  return copiedHelperPath;
}

async function checkModuleInitialization(root: string, localId: string) {
  const initialization = await runAdapterChild(
    root,
    `import { test, expect } from 'bun:test';
import { createRequire } from 'node:module';
const requireSubject = createRequire(import.meta.url);
test('fresh module initialization belongs to the asserting body', () => {
  const file = requireSubject.resolve('../src/flag.ts');
  delete requireSubject.cache[file];
  const first = requireSubject(file);
  delete requireSubject.cache[file];
  const second = requireSubject(file);
  expect(first).not.toBe(second);
  expect(second.schema).toBe('schema/v1');
});
`,
    'module-initialization',
    { activeMutantId: localId, exitCode: 1 },
  );

  const initializationOutcome = childOutcome(initialization);

  const initializationHits = nativeMutationActivationHitCount(initialization.events, localId);
  expect(initializationHits).toBe(2);
  expect(confirmedRunnerOutcome(initialization.exitCode, initializationOutcome.outcome, initializationHits)).toBe(
    'killed',
  );
}

async function checkStaleActivation(root: string, localId: string) {
  const stale = await runAdapterChild(
    root,
    `import { beforeEach, expect, test } from 'bun:test';
import { flag } from '../src/flag.ts';
beforeEach(() => expect(flag()).toBe(false));
test('prior passing body executes the selected mutant', () => expect(flag()).toBe(false));
test('later unrelated assertion after the passing body', () => expect(1).toBe(2));
test('unrelated assertion after a later activating hook', () => expect(3).toBe(4));
`,
    'stale-body-activation',
    { activeMutantId: localId, maxConcurrency: 1, exitCode: 1 },
  );

  const staleCases: MutationJUnitCase[] = [];

  const staleOutcome = childOutcome(stale, (row) => staleCases.push(row));

  expect(staleOutcome).toMatchObject({ tests: 3, failures: 2, errors: 0, outcome: 'killed' });

  const staleFailureIds = staleCases
    .flatMap((row) => {
      if (row.outcome !== 'failed') return [];

      const match = /^\[mutation-body:(\d+)\]/u.exec(row.name);

      if (!match) throw new Error(`Failed JUnit case has no body identity: ${row.name}`);

      return [Number(match[1])];
    })
    .sort((left, right) => left - right);

  const staleAssertionEvents = stale.events.filter((event) => event.kind === 'body' && event.assertion_cause);
  expect(
    staleAssertionEvents.map((event) => (event.kind === 'body' ? event.body_id : -1)).sort((a, b) => a - b),
  ).toEqual(staleFailureIds);
  expect(staleAssertionEvents).toHaveLength(2);

  for (const event of staleAssertionEvents) {
    expect(event.kind).toBe('body');

    if (event.kind !== 'body') throw new Error('Expected a body assertion event.');
    expect(event.activation).toEqual({ mutant_id: localId, hit_count: 0 });
  }

  const staleHitCount = nativeMutationActivationHitCount(stale.events, localId);
  expect(staleHitCount).toBe(0);
  expect(confirmedRunnerOutcome(stale.exitCode, staleOutcome.outcome, staleHitCount)).toBe('unknown');
}

async function checkAwaitedActivation(root: string, localId: string) {
  const awaited = await runAdapterChild(
    root,
    `import { expect, test } from 'bun:test';
import { flag } from '../src/flag.ts';
test('awaited selected mutant branch', async () => {
  await Promise.resolve();
  const result = await Promise.resolve(flag());
  expect(result).toBe(true);
});
`,
    'awaited-activation',
    { activeMutantId: localId, maxConcurrency: 1, exitCode: 1 },
  );

  const awaitedOutcome = childOutcome(awaited);
  const awaitedEvent = awaited.events.find((event) => event.kind === 'body' && event.assertion_cause);
  expect(awaitedOutcome.outcome).toBe('killed');
  expect(awaitedEvent?.kind).toBe('body');

  if (awaitedEvent?.kind !== 'body') throw new Error('Awaited mutant assertion has no body receipt.');
  expect(awaitedEvent.activation?.mutant_id).toBe(localId);
  expect(awaitedEvent.activation?.hit_count).toBeGreaterThan(0);
  expect(confirmedRunnerOutcome(awaited.exitCode, awaitedOutcome.outcome, awaitedEvent.activation?.hit_count)).toBe(
    'killed',
  );
}

async function checkLateActivation(root: string, localId: string) {
  const late = await runAdapterChild(
    root,
    `import { expect, test } from 'bun:test';
import { flag } from '../src/flag.ts';
let releaseLate!: () => void;
let lateResult!: Promise<boolean>;
test('passing body leaves a late task', () => {
  lateResult = new Promise<void>((resolve) => { releaseLate = resolve; }).then(() => flag());
});
test('later unrelated assertion waits for the settled body task', async () => {
  releaseLate();
  expect(await lateResult).toBe(false);
  expect(1).toBe(2);
});
`,
    'late-settled-activation',
    { activeMutantId: localId, maxConcurrency: 1, exitCode: 1 },
  );

  const lateCases: MutationJUnitCase[] = [];
  const lateOutcome = childOutcome(late, (row) => lateCases.push(row));
  expect(lateOutcome).toMatchObject({ tests: 2, failures: 1, errors: 0, outcome: 'killed' });
  const lateFailure = late.events.find((event) => event.kind === 'body' && event.assertion_cause);
  expect(lateFailure?.kind).toBe('body');

  if (lateFailure?.kind !== 'body') throw new Error('Late-task control has no body assertion event.');
  expect(lateCases.filter((row) => row.outcome === 'failed')).toHaveLength(1);
  expect(lateFailure.activation).toEqual({ mutant_id: localId, hit_count: 0 });
  const lateHitCount = nativeMutationActivationHitCount(late.events, localId);
  expect(lateHitCount).toBe(0);
  expect(confirmedRunnerOutcome(late.exitCode, lateOutcome.outcome, lateHitCount)).toBe('unknown');
}

async function checkFailedClassification(root: string, localId: string) {
  const classified = await runAdapterChild(
    root,
    `import { expect, test } from 'bun:test';
import { flag } from '../src/flag.ts';
import { bodyContext } from ${JSON.stringify(pathToFileURL(path.join(root, 'adapters-throwing-result', 'mutation-assertion-context.ts')).href)};
let state: ReturnType<typeof bodyContext.getStore>;
let releaseLate!: () => void;
let lateResult!: Promise<boolean>;
test('result classification throws after the body returns', () => {
  state = bodyContext.getStore();
  lateResult = new Promise<void>((resolve) => { releaseLate = resolve; }).then(() => flag());
  let probes = 0;
  return new Proxy({}, { has() {
    if (++probes === 2) throw new Error('result classification failed');
    return false;
  } });
});
test('failed result classification settles its body before a late task', async () => {
  releaseLate();
  expect(await lateResult).toBe(false);
  expect(state?.active).toBe(false);
  expect(state?.activationHits).toBe(0);
});
`,
    'throwing-result',
    { activeMutantId: localId, maxConcurrency: 1, exitCode: 1 },
  );

  expectUnprovenFailure(classified);
  // Structured JUnit cases bind the sibling outcome; console pass lines are
  // not emitted for piped (non-TTY) Bun reporters.
  const classifiedCases: MutationJUnitCase[] = [];
  observeJUnitCases(classified.junit, [classified.selectedTest], (row) => classifiedCases.push(row));
  expect(classifiedCases).toEqual([
    {
      test_file: classified.selectedTest,
      name: '[mutation-body:1] result classification throws after the body returns',
      outcome: 'failed',
    },
    {
      test_file: classified.selectedTest,
      name: '[mutation-body:2] failed result classification settles its body before a late task',
      outcome: 'passed',
    },
  ]);
}

test('module constant consumption keeps opaque capability identity and rejects unrelated activation', async () => {
  const source = `const schema = 'schema/v1';
const owned = new WeakSet<object>();
export function mint() { const value = { schema }; owned.add(value); return value; }
export function owns(value: object) { return owned.has(value); }
export function read() { return schema; }
export function shadow(schema: string) { return schema; }
export function kind() { return typeof schema; }
export function wrappedKind() { return typeof (schema as string); }
export function assertedKind() { return typeof (<string>schema); }
export function nonNullKind() { return typeof schema!; }
export function typeOnly(): typeof schema { return 'schema/v1'; }
`;

  const image = await generateAdapterImage(
    'src/state.ts',
    Buffer.from(source),
    'module-state',
    '00000000-0000-4000-8000-000000000002',
  );

  const mutant = image.universe.mutants.find((row) => row.location.start.line === 1 && row.replacement === '""');

  if (!mutant) throw new Error('Module constant mutation is missing.');
  await withAdapterRoot(
    'vida-module-consumption-',
    async (root) => {
      await mkdir(path.join(root, 'src'));
      await writeFile(path.join(root, 'src/state.ts'), image.files[0]!.content);

      const scenario = `import { test, expect } from 'bun:test';
import * as subject from '../src/state.ts';
test('constant value is consumed through one live capability owner', async () => {
  const value = subject.mint();
  expect(subject.owns(value)).toBe(true);
  const same = await import('../src/state.ts');
  expect(same.owns(value)).toBe(true);
  expect(subject.read()).toBe('schema/v1');
});`;

      const baseline = await runAdapterChild(root, scenario, 'module-baseline', { exitCode: 0 });
      expect(childOutcome(baseline).outcome).toBe('passed');
      const positive = await runAdapterChild(root, scenario, 'module-consumption', { activeMutantId: mutant.local_id });
      const positiveOutcome = childOutcome(positive);
      expect(
        confirmedRunnerOutcome(
          positive.exitCode,
          positiveOutcome.outcome,
          nativeMutationActivationHitCount(positive.events, mutant.local_id),
        ),
      ).toBe('killed');

      for (const hook of [false, true]) {
        const negative = await runAdapterChild(
          root,
          `import { beforeAll, test, expect } from 'bun:test';
import * as subject from '../src/state.ts';
${hook ? 'beforeAll(() => { subject.read(); });' : ''}
test('shadow and typeof do not consume the changed value in this body', () => {
  expect(subject.shadow('unchanged')).toBe('unchanged');
  expect(subject.kind()).toBe('string');
  expect(subject.wrappedKind()).toBe('string');
  expect(subject.assertedKind()).toBe('string');
  expect(subject.nonNullKind()).toBe('string');
  expect(subject.typeOnly()).toBe('schema/v1');
  expect(false).toBe(true);
});`,
          `module-unrelated-${hook}`,
          { activeMutantId: mutant.local_id },
        );

        const outcome = childOutcome(negative);
        expect(nativeMutationActivationHitCount(negative.events, mutant.local_id)).toBe(0);
        expect(confirmedRunnerOutcome(negative.exitCode, outcome.outcome, 0)).toBe('unknown');
      }
    },
    true,
  );
});

async function runAdapterChild(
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
  await mkdir(path.join(root, 'tests'), { recursive: true });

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

  const junit = await readFile(junitFile, 'utf8').catch((error: unknown) => {
    if (options.ci === 'true' && isRecord(error) && error.code === 'ENOENT') return '';
    throw new Error(`Adapter child did not produce JUnit: ${stderr}`, { cause: error });
  });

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

test('native CLI activation belongs to the failing child assertion', async () => {
  const source = Buffer.from("const allowed = true;\nconsole.log('child result');\nprocess.exit(allowed ? 0 : 17);\n");

  const image = await generateAdapterImage(
    'src/cli.ts',
    source,
    'cli-activation',
    '00000000-0000-4000-8000-000000000003',
  );

  const mutant = image.universe.mutants.find((row) => row.location.start.line === 1 && row.replacement === 'false');

  if (!mutant) throw new Error('CLI condition mutation is missing.');

  await withAdapterRoot(
    'vida-cli-activation-',
    async (root) => {
      await mkdir(path.join(root, 'src'));
      await writeFile(path.join(root, 'src/cli.ts'), image.files[0]!.content);
      await writeFile(
        path.join(root, 'src/missing-frame.ts'),
        "process.removeAllListeners('exit'); process.exit(17);\n",
      );

      const scenario = (assertions: string) => `import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { assertCliSubprocess } from '../tooling/mutation-cli-child.ts';
const run = (entry: string, expected: number) => assertCliSubprocess(
  {
    executable: process.execPath,
    argv: ['--no-env-file', '--no-install', entry],
    options: { encoding: 'utf8', timeout: 1000 },
  },
  (result) => {
    assert.equal(result.status, expected);
    assert.equal(result.stdout, 'child result\\n');
    assert.equal(result.stderr, '');
  },
);
test('checks and attributes only the observed child', () => { ${assertions} });`;

      const nativeCliAssertion = process.platform === 'linux';
      const selected = { activeMutantId: mutant.local_id, nativeCliAssertion } as const;

      const baseline = await runAdapterChild(root, scenario("run('src/cli.ts', 0);"), 'cli-baseline', {
        exitCode: 0,
        nativeCliAssertion,
      });

      expect(childOutcome(baseline).outcome).toBe('passed');
      const positive = await runAdapterChild(root, scenario("run('src/cli.ts', 0);"), 'cli-positive', selected);
      const positiveHits = nativeMutationActivationHitCount(positive.events, mutant.local_id);
      expect(positiveHits).toBe(nativeCliAssertion ? 1 : 0);
      expect(childOutcome(positive).outcome).toBe('killed');

      for (const [name, commands] of [
        ['other-assertion', "run('src/cli.ts', 17); assert.fail('unrelated');"],
        ['caught-assertion', "try { run('src/cli.ts', 0); } catch {} assert.fail('later');"],
      ] as const) {
        const negative = await runAdapterChild(root, scenario(commands), name, selected);
        expect(nativeMutationActivationHitCount(negative.events, mutant.local_id)).toBe(0);
      }

      if (nativeCliAssertion) {
        const missing = await runAdapterChild(
          root,
          scenario("run('src/missing-frame.ts', 0);"),
          'cli-missing-frame',
          selected,
        );

        expect(missing.stderr).toContain('Mutation CLI activation frame has an invalid size.');
        expect(nativeMutationActivationHitCount(missing.events, mutant.local_id)).toBeUndefined();
        expectUnprovenFailure(missing);
      }
    },
    true,
  );
});

test('generated image activation records only the selected local ID at a failing body', async () => {
  const source = Buffer.from("export const flag = () => true;\nexport const schema = 'schema/v1';\n");

  const image = await generateAdapterImage(
    'src/flag.ts',
    source,
    'activation-test',
    '00000000-0000-4000-8000-000000000001',
  );

  const mutant = image.universe.mutants.find((row) => row.replacement === 'false');
  expect(mutant).toBeDefined();
  await withAdapterRoot(
    'vida-mutation-activation-',
    async (root) => {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'src/flag.ts'), image.files[0]!.content);
      const body = `import { test, expect } from 'bun:test';\nimport { flag } from '../src/flag.ts';\ntest('generated selected branch', () => { expect(flag()).toBe(true); expect(false).toBe(true); });\n`;

      const selected = await runAdapterChild(root, body, 'selected', {
        activeMutantId: mutant!.local_id,
        exitCode: 1,
      });

      const selectedEvent = selected.events.find(
        (event) => event.kind === 'body' && event.assertion_cause && event.activation?.mutant_id === mutant!.local_id,
      );

      const selectedHitCount = selectedEvent?.kind === 'body' ? selectedEvent.activation?.hit_count : undefined;
      expect(selectedHitCount).toBeDefined();

      if (selectedHitCount === undefined) throw new Error('Selected generated branch has no activation observation.');
      expect(selectedHitCount).toBeGreaterThan(0);
      expect(childOutcome(selected).outcome).toBe('killed');
      expect(nativeMutationActivationHitCount(selected.events, mutant!.local_id)).toBeGreaterThan(0);
      expect(confirmedRunnerOutcome(selected.exitCode, 'killed', selectedHitCount)).toBe('killed');

      const initializationMutant = image.universe.mutants.find((row) => row.replacement === '""');

      if (!initializationMutant) throw new Error('Generated image has no schema initialization mutant.');

      await checkModuleInitialization(root, initializationMutant.local_id);
      await checkStaleActivation(root, mutant!.local_id);
      await checkAwaitedActivation(root, mutant!.local_id);
      await checkLateActivation(root, mutant!.local_id);
      await checkFailedClassification(root, mutant!.local_id);

      const foreign = await runAdapterChild(root, body, 'foreign', {
        activeMutantId: `foreign-${mutant!.local_id}`,
        exitCode: 1,
      });

      const foreignEvent = foreign.events.find((event) => event.kind === 'body' && event.assertion_cause);
      expect(foreignEvent?.kind === 'body' ? foreignEvent.activation : undefined).toEqual({
        mutant_id: `foreign-${mutant!.local_id}`,
        hit_count: 0,
      });
      const foreignHitCount = foreignEvent?.kind === 'body' ? foreignEvent.activation?.hit_count : undefined;
      expect(foreignHitCount).toBe(0);
      expect(childOutcome(foreign).outcome).toBe('killed');
      expect(confirmedRunnerOutcome(foreign.exitCode, 'killed', foreignHitCount)).toBe('unknown');
      expect(() => nativeMutationActivationHitCount(foreign.events, mutant!.local_id)).toThrow(
        'foreign mutant activation',
      );
    },
    'Retained generated-image activation fixture: ',
  );
});

const perTestSubject = `
import { test, expect, beforeEach, afterAll } from 'bun:test';
const ns = globalThis.__stryker__;
function hit(id) {
  const coverage=ns.mutantCoverage??={static:{},perTest:{}};
  const map=ns.currentTestId ? coverage.perTest[ns.currentTestId]??={} : coverage.static;
  map[id]=(map[id]??0)+1;
}
hit('module');
beforeEach(()=>hit('before-each'));
afterAll(()=>hit('after-all'));
let releaseFirst,releaseSecond;
const first=new Promise(resolve=>{releaseFirst=resolve;});
const second=new Promise(resolve=>{releaseSecond=resolve;});
test.concurrent('first',async()=>{hit('first');releaseFirst();await second;hit('first');expect(1).toBe(1);});
test.concurrent('second',async()=>{hit('second');releaseSecond();await first;hit('second');expect(2).toBe(2);});
test.each([{value:1},{value:2}])('row $value',({value})=>{hit('row-'+value);expect(value).toBeGreaterThan(0);});
test.failing('expected assertion',()=>{hit('expected');expect(1).toBe(2);});
`;

test('per-test diagnostic capture isolates concurrent bodies, expanded rows and static lifecycle hits', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-',
    async (root) => {
      const child = await runAdapterChild(root, perTestSubject, 'coverage', { capture: true, exitCode: 0 });

      const capture = readMutationPerTestCapture(JSON.parse(await readCoverageText(root, 'coverage')));

      expect(capture.schema).toBe('MutationPerTestCapture/v2');
      expect(capture.coverage_observed).toBe(true);
      expect(capture.registrations).toEqual(
        [1, 2, 3, 4, 5].map((id) => ({
          test_file: child.selectedTest,
          body_id: id,
          expected_failure: id === 5,
          describe_ids: [],
        })),
      );
      expect(
        capture.invocations
          .filter((entry) => entry.kind === 'body')
          .map((entry) => entry.id)
          .sort((left, right) => left - right),
      ).toEqual([1, 2, 3, 4, 5]);
      expect(capture.invocations.some((entry) => entry.outcome === 'pending')).toBe(false);
      expect(capture.invocations.find((entry) => entry.kind === 'body' && entry.id === 5)?.outcome).toBe('threw');
      expect(capture.invocations.every((entry) => validElapsed(entry.elapsed_ms))).toBe(true);
      expect(capture.mutant_coverage.static).toEqual({ module: 1, 'before-each': 5, 'after-all': 1 });
      expect(capture.mutant_coverage.perTest).toEqual(
        Object.fromEntries(
          (
            [
              ['first', 2],
              ['second', 2],
              ['row-1', 1],
              ['row-2', 1],
              ['expected', 1],
            ] as const
          ).map(([key, count], index) => [`${child.selectedTest}#body:${index + 1}`, { [key]: count }]),
        ),
      );
      expect(childOutcome(child).outcome).toBe('passed');
    },
    'Retained per-test capture fixture: ',
  );
});

test('per-test file token can select one expanded row while preserving registration and causal assertions', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-filter-',
    async (root) => {
      const selected = 'tests/child-filter.test.ts';
      const token = Buffer.from(selected).toString('base64url');

      const child = await runAdapterChild(root, perTestSubject, 'filter', {
        capture: true,
        exitCode: 0,
        pattern: `\\[mutation-body:4\\] \\[mutation-file:${token}\\] `,
      });

      const capture = readMutationPerTestCapture(JSON.parse(await readCoverageText(root, 'filter')));

      expect(capture.registrations).toHaveLength(5);
      expect(capture.invocations.filter((entry) => entry.kind === 'body').map((entry) => entry.id)).toEqual([4]);
      expect(capture.mutant_coverage.perTest).toEqual({ [`${selected}#body:4`]: { 'row-2': 1 } });
      expect(capture.mutant_coverage.static).toEqual({ module: 1, 'before-each': 1, 'after-all': 1 });
      // Bun retains filtered registrations in JUnit as skipped; one invocation is
      // not a one-case report. Future subset admission must reconcile both sets.
      const cases: MutationJUnitCase[] = [];
      expect(junitOutcome(child.junit, [selected], [], child.events, (row) => cases.push(row))).toMatchObject({
        tests: 5,
        skipped: 4,
      });
      expect(cases).toHaveLength(5);
      expect(cases.filter((row) => row.outcome === 'passed')).toEqual([
        { test_file: selected, name: `[mutation-body:4] [mutation-file:${token}] row 2`, outcome: 'passed' },
      ]);
      expect(cases.filter((row) => row.outcome === 'skipped')).toHaveLength(4);
    },
    'Retained per-test filter fixture: ',
  );
});

test('per-test filtered failure binds the exact expanded body to coverage, assertion and complete JUnit', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-filter-cause-',
    async (root) => {
      const selected = 'tests/child-selected-failure.test.ts';
      const token = Buffer.from(selected).toString('base64url');

      const child = await runAdapterChild(
        root,
        `import { test, expect } from 'bun:test';
test.each([0,1,2])('row %i',value=>{
  const ns=globalThis.__stryker__;
  const coverage=ns.mutantCoverage??={static:{},perTest:{}};
  coverage.perTest[ns.currentTestId]={target:1};
  expect(value).toBe(0);
});`,
        'selected-failure',
        { capture: true, pattern: `\\[mutation-body:2\\] \\[mutation-file:${token}\\] ` },
      );

      const capture: unknown = JSON.parse(await readCoverageText(root, 'selected-failure'));

      expect(capture).toEqual({
        schema: 'MutationPerTestCapture/v2',
        describes: [],
        hooks: [],
        registrations: [1, 2, 3].map((body_id) => ({
          test_file: selected,
          body_id,
          expected_failure: false,
          describe_ids: [],
        })),
        invocations: [{ test_file: selected, kind: 'body', id: 2, outcome: 'threw', elapsed_ms: elapsedMatcher }],
        coverage_observed: true,
        mutant_coverage: { static: {}, perTest: { [`${selected}#body:2`]: { target: 1 } } },
      });
      expect(child.events).toEqual([
        {
          schema: 'MutationBodyEvent/v1',
          test_file: selected,
          kind: 'body',
          body_id: 2,
          assertion_cause: true,
          assertion_source: 'bun-expect',
        },
      ]);
      const outcome = junitOutcome(child.junit, [selected], [], child.events);
      expect(outcome).toMatchObject({ tests: 3, skipped: 2, failures: 1, errors: 0, outcome: 'killed' });
      expect(confirmedRunnerOutcome(child.exitCode, outcome.outcome)).toBe('killed');

      for (const change of [{ body_id: 1 }, { test_file: 'tests/foreign.test.ts' }, { assertion_cause: false }]) {
        const mismatched = child.events.map((event) => ({ ...event, ...change }));
        const unproven = junitOutcome(child.junit, [selected], [], mismatched);
        expect(unproven.outcome).toBe('unproven');
        expect(confirmedRunnerOutcome(child.exitCode, unproven.outcome)).toBe('unknown');
      }

      expect(() =>
        parseMutationBodyEvents(
          Buffer.from(JSON.stringify({ ...child.events[0], test_file: 'tests/foreign.test.ts' })),
          [selected],
        ),
      ).toThrow('invalid test binding');
      expect(junitOutcome(child.junit, [selected], [], []).outcome).toBe('unproven');
    },
    'Retained filtered assertion fixture: ',
  );
});

test('diagnostic: Bun bail omits unexecuted cases while classifying the first causal assertion', async () => {
  await withAdapterRoot(
    'vida-mutation-bail-diagnostic-',
    async (root) => {
      const selected = 'tests/child-bail-diagnostic.test.ts';
      const laterBody = path.join(root, 'later-body-ran');
      const registered = path.join(root, 'all-cases-registered');

      const child = await runAdapterChild(
        root,
        `import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test('first causal failure', () => expect(1).toBe(2));
test('later registered case', () => writeFileSync(${JSON.stringify(laterBody)}, 'ran'));
writeFileSync(${JSON.stringify(registered)}, 'registered');
`,
        'bail-diagnostic',
        { bail: true },
      );

      const cases: MutationJUnitCase[] = [];
      const outcome = junitOutcome(child.junit, [selected], [], child.events, (row) => cases.push(row));
      expect(outcome).toMatchObject({ tests: 1, failures: 1, skipped: 0, outcome: 'killed' });
      expect(cases).toHaveLength(1);
      expect(cases.filter((row) => row.outcome === 'skipped')).toHaveLength(0);
      expect(child.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
      expect(confirmedRunnerOutcome(child.exitCode, outcome.outcome)).toBe('killed');
      expect(existsSync(laterBody)).toBe(false);
      expect(existsSync(registered)).toBe(true);
    },
    'Retained expected-Bun-bail diagnostic fixture: ',
  );
});

test('diagnostic: bail keeps the full two-file selection and accepts only a causal partial Killed report', async () => {
  await withAdapterRoot(
    'vida-mutation-bail-multifile-',
    async (root) => {
      const firstLoaded = path.join(root, 'first-file-loaded');
      const sameFileLaterBody = path.join(root, 'same-file-later-body-ran');
      const secondFileLoaded = path.join(root, 'second-file-loaded');
      const secondFileBody = path.join(root, 'second-file-body-ran');

      const passingFirstFile = `import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test('first causal assertion', () => expect(1).toBe(1));
test('later same-file body', () => writeFileSync(${JSON.stringify(sameFileLaterBody)}, 'ran'));
writeFileSync(${JSON.stringify(firstLoaded)}, 'loaded');
`;

      const failingFirstFile = passingFirstFile.replace('expect(1).toBe(1)', 'expect(1).toBe(2)');
      expect(failingFirstFile).not.toBe(passingFirstFile);

      const secondFile = `import { test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test('later selected file body', () => writeFileSync(${JSON.stringify(secondFileBody)}, 'ran'));
writeFileSync(${JSON.stringify(secondFileLoaded)}, 'loaded');
`;

      const baseline = await runAdapterChild(root, passingFirstFile, 'bail-multifile', {
        additionalFiles: [{ suffix: 'bail-multifile-later', body: secondFile }],
        exitCode: 0,
      });

      expect(baseline.selectedTests).toEqual([
        'tests/child-bail-multifile.test.ts',
        'tests/child-bail-multifile-later.test.ts',
      ]);
      expect(baseline.events).toEqual([]);
      expect(junitOutcome(baseline.junit, baseline.selectedTests, [], baseline.events)).toMatchObject({
        tests: 3,
        failures: 0,
        errors: 0,
        skipped: 0,
        outcome: 'passed',
      });

      for (const marker of [firstLoaded, sameFileLaterBody, secondFileLoaded, secondFileBody])
        expect(existsSync(marker)).toBe(true);

      await Promise.all(
        [firstLoaded, sameFileLaterBody, secondFileLoaded, secondFileBody].map((marker) => rm(marker, { force: true })),
      );

      const bailed = await runAdapterChild(root, failingFirstFile, 'bail-multifile', {
        additionalFiles: [{ suffix: 'bail-multifile-later', body: secondFile }],
        bail: true,
      });

      expect(bailed.selectedTests).toEqual(baseline.selectedTests);
      expect(existsSync(firstLoaded)).toBe(true);
      expect(existsSync(sameFileLaterBody)).toBe(false);
      expect(existsSync(secondFileLoaded)).toBe(false);
      expect(existsSync(secondFileBody)).toBe(false);

      const cases: MutationJUnitCase[] = [];

      const incompleteKilled = junitOutcome(
        bailed.junit,
        bailed.selectedTests,
        [],
        bailed.events,
        (row) => cases.push(row),
        true,
      );

      expect(incompleteKilled).toMatchObject({ tests: 1, failures: 1, errors: 0, skipped: 0, outcome: 'killed' });
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({ test_file: bailed.selectedTests[0], outcome: 'failed' });
      expect(bailed.events).toEqual([
        {
          schema: 'MutationBodyEvent/v1',
          test_file: bailed.selectedTests[0]!,
          kind: 'body',
          body_id: 1,
          assertion_cause: true,
          assertion_source: 'bun-expect',
        },
      ]);
      expect(confirmedRunnerOutcome(bailed.exitCode, incompleteKilled.outcome)).toBe('killed');
      expect(() => junitOutcome(bailed.junit, bailed.selectedTests, [], bailed.events)).toThrow(
        'JUnit suite files do not match the selected test files.',
      );
      expect(junitOutcome(bailed.junit, bailed.selectedTests, [], [], undefined, true).outcome).toBe('unproven');

      const partialPass = await runAdapterChild(root, passingFirstFile, 'bail-multifile', { exitCode: 0 });
      expect(
        junitOutcome(partialPass.junit, bailed.selectedTests, [], partialPass.events, undefined, true),
      ).toMatchObject({ errors: 0, failures: 0, outcome: 'unproven' });
    },
    'Retained expected multi-file Bun-bail diagnostic fixture: ',
  );
});

test('diagnostic: bail serializes concurrent bodies while zero assertion counts stay unproven', async () => {
  await withAdapterRoot(
    'vida-mutation-bail-concurrent-slot-',
    async (root) => {
      const secondStarted = path.join(root, 'second-concurrent-body-started');
      const secondSettled = path.join(root, 'second-concurrent-body-settled');

      const child = await runAdapterChild(
        root,
        `import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test.concurrent('first causal failure', async () => {
  await Promise.resolve();
  expect(1).toBe(2);
});
test.concurrent('second queued body', async () => {
  writeFileSync(${JSON.stringify(secondStarted)}, 'started');
  await new Promise((resolve) => setTimeout(resolve, 25));
  writeFileSync(${JSON.stringify(secondSettled)}, 'settled');
});
`,
        'bail-concurrent-slot',
        { bail: true, maxConcurrency: 1 },
      );

      const cases: MutationJUnitCase[] = [];
      const outcome = childOutcome(child, (row) => cases.push(row));
      expect(outcome).toMatchObject({
        tests: 1,
        assertions: 0,
        failures: 1,
        errors: 0,
        skipped: 0,
        outcome: 'unproven',
      });
      expect(cases).toHaveLength(1);
      expect(child.events).toMatchObject([
        {
          kind: 'body',
          body_id: 1,
          assertion_cause: true,
          assertion_source: 'bun-expect',
        },
      ]);
      expect(existsSync(secondStarted)).toBe(false);
      expect(existsSync(secondSettled)).toBe(false);
    },
    'Retained expected concurrent-slot Bun-bail diagnostic fixture: ',
  );
});

test('incomplete bail reports with runtime errors or hook failures remain unproven', async () => {
  await withAdapterRoot(
    'vida-mutation-bail-negative-controls-',
    async (root) => {
      const selected = 'tests/child-bail-runtime-error.test.ts';

      const later = `import { test } from 'bun:test';
test('later file body', () => {});
`;

      const runtimeError = await runAdapterChild(
        root,
        `import { test } from 'bun:test';
test('runtime error', () => { throw new Error('runtime failure'); });
`,
        'bail-runtime-error',
        { additionalFiles: [{ suffix: 'bail-runtime-error-later', body: later }], bail: true },
      );

      expect(runtimeError.selectedTests).toContain(selected);
      expect(() =>
        junitOutcome(runtimeError.junit, runtimeError.selectedTests, [], runtimeError.events, undefined, true),
      ).toThrow('JUnit failure is not proven to be a Bun assertion failure.');

      const hookFailure = await runAdapterChild(
        root,
        `import { beforeEach, test } from 'bun:test';
beforeEach(() => { throw new Error('hook failure'); });
test('body blocked by hook', () => {});
`,
        'bail-hook-error',
        { additionalFiles: [{ suffix: 'bail-hook-error-later', body: later }], bail: true },
      );

      const hookFile = hookFailure.selectedTest;
      expect(hookFailure.events).toContainEqual({
        schema: 'MutationBodyEvent/v1',
        test_file: hookFile,
        kind: 'hook',
        hook: 'beforeEach',
        error_observed: true,
      });
      expect(() =>
        junitOutcome(hookFailure.junit, hookFailure.selectedTests, [hookFile], hookFailure.events, undefined, true),
      ).toThrow('JUnit failure is not proven to be a Bun assertion failure.');
      expect(hookFailure.events.some((event) => event.kind === 'body')).toBe(false);
    },
    'Retained expected incomplete-bail negative-control fixture: ',
  );
});

test.each([
  { label: 'absent', observed: false },
  { label: 'observed-empty', observed: true },
])('per-test capture preserves $label coverage', async ({ observed }) => {
  await withAdapterRoot(
    'vida-mutation-per-test-empty-',
    async (root) => {
      const child = await runAdapterChild(
        root,
        `import { test, expect } from 'bun:test';
${observed ? 'globalThis.__stryker__.mutantCoverage={static:{},perTest:{}};' : ''}
test('empty',()=>expect(true).toBe(true));`,
        'empty',
        { capture: true, exitCode: 0 },
      );

      const capture: unknown = JSON.parse(await readCoverageText(root, 'empty'));

      expect(capture).toEqual({
        schema: 'MutationPerTestCapture/v2',
        describes: [],
        hooks: [],
        registrations: [{ test_file: child.selectedTest, body_id: 1, expected_failure: false, describe_ids: [] }],
        invocations: [
          { test_file: child.selectedTest, kind: 'body', id: 1, outcome: 'returned', elapsed_ms: elapsedMatcher },
        ],
        coverage_observed: observed,
        mutant_coverage: { static: {}, perTest: {} },
      });
      expect(childOutcome(child).outcome).toBe('passed');
    },
    'Retained empty coverage fixture: ',
  );
});

test.each([
  { label: 'todo', registration: "test.todo('planned');" },
  { label: 'it-todo', registration: "it.todo('planned');" },
  { label: 'skip', registration: "test.skip('planned');" },
  { label: 'skip-if', registration: "test.skipIf(true)('planned');" },
  { label: 'each-skip', registration: "test.each([1,2]).skip('planned %i');" },
])('per-test capture refuses callback-less $label without changing ordinary execution', async ({ registration }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vida-mutation-per-test-unsupported-'));
  // A successful parent control does not dispose the child's expected UNKNOWN evidence.
  console.error('Retained unsupported per-test fixture: ' + root);

  const body = `import { test, it, expect } from 'bun:test';
test('ordinary',()=>expect(true).toBe(true));
${registration}`;

  const ordinary = await runAdapterChild(root, body, 'ordinary', { exitCode: 0 });
  expect(childOutcome(ordinary)).toMatchObject({
    outcome: 'passed',
  });
  const unsupported = await runAdapterChild(root, body, 'unsupported', { capture: true });
  expect(unsupported.stderr).toContain('Mutation per-test capture requires a callback for every test registration.');
  expect(unsupported.events).toEqual([]);
  expect(existsSync(path.join(root, 'adapters-unsupported', 'per-test-coverage.json'))).toBe(false);
  expect(() => childOutcome(unsupported)).toThrow();
  expect(confirmedRunnerOutcome(unsupported.exitCode, 'unproven')).toBe('unknown');
});

test('per-test capture accounts for skipped callbacks without rejecting conditional modifier setup', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-skipped-',
    async (root) => {
      const child = await runAdapterChild(
        root,
        `import { test, expect } from 'bun:test';
test('ordinary',()=>expect(true).toBe(true));
test.skip('skipped',()=>{throw new Error('skipped body ran');});
test.skipIf(true)('conditional skipped',()=>{throw new Error('conditional skipped body ran');});
test.each([1,2]).skip('each skipped %i',()=>{throw new Error('skipped row ran');});
test.skipIf(false)('conditional active',()=>expect(true).toBe(true));
test.failingIf(true)('expected assertion',()=>expect(true).toBe(false));`,
        'skipped',
        { capture: true, exitCode: 0 },
      );

      const capture: unknown = JSON.parse(await readCoverageText(root, 'skipped'));

      expect(capture).toEqual({
        schema: 'MutationPerTestCapture/v2',
        describes: [],
        hooks: [],
        registrations: [1, 2, 3, 4, 5, 6, 7].map((body_id) => ({
          test_file: child.selectedTest,
          body_id,
          expected_failure: body_id === 7,
          describe_ids: [],
        })),
        invocations: [1, 6, 7].map((id) => ({
          test_file: child.selectedTest,
          kind: 'body',
          id,
          outcome: id === 7 ? 'threw' : 'returned',
          elapsed_ms: elapsedMatcher,
        })),
        coverage_observed: false,
        mutant_coverage: { static: {}, perTest: {} },
      });
      expect(child.events).toEqual([]);
      expect(childOutcome(child)).toMatchObject({
        tests: 7,
        skipped: 4,
        failures: 0,
        errors: 0,
        outcome: 'passed',
      });
    },
    'Retained skipped per-test fixture: ',
  );
});

test('per-test capture binds nested hook registrations to the selected describe ancestry', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-scopes-',
    async (root) => {
      const selected = 'tests/child-scopes.test.ts';
      const token = Buffer.from(selected).toString('base64url');

      const child = await runAdapterChild(
        root,
        `import { test, expect, describe, beforeAll, beforeEach, afterEach, afterAll } from 'bun:test';
const ns=globalThis.__stryker__;
function hit(id) { const c=ns.mutantCoverage??={static:{},perTest:{}}; const m=ns.currentTestId?c.perTest[ns.currentTestId]??={}:c.static; m[id]=(m[id]??0)+1; }
function hooks(scope) {
  beforeAll(()=>hit(scope+':beforeAll'));beforeEach(()=>hit(scope+':beforeEach'));
  afterEach(()=>hit(scope+':afterEach'));afterAll(()=>hit(scope+':afterAll'));
}
describe('outer',()=>{
  hooks('outer');
  test('outer body',()=>{throw new Error('outer body ran');});
  describe('inner',()=>{hooks('inner');test('selected',()=>{hit('body');expect(true).toBe(true);});});
  describe('sibling',()=>{hooks('sibling');test('sibling body',()=>{throw new Error('sibling body ran');});});
  test('outer after scopes',()=>{throw new Error('outer after scopes ran');});
});
test('root body',()=>{throw new Error('root body ran');});`,
        'scopes',
        { capture: true, exitCode: 0, pattern: `\\[mutation-body:4\\] \\[mutation-file:${token}\\] ` },
      );

      const capture: unknown = JSON.parse(await readCoverageText(root, 'scopes'));

      if (!isRecord(capture) || !Array.isArray(capture.invocations))
        throw new Error('Missing scoped capture invocations');
      expect(capture.schema).toBe('MutationPerTestCapture/v2');
      expect(capture.describes).toEqual([
        { test_file: selected, describe_id: 1, parent_ids: [], title: 'outer' },
        { test_file: selected, describe_id: 2, parent_ids: [1], title: 'inner' },
        { test_file: selected, describe_id: 3, parent_ids: [1], title: 'sibling' },
      ]);
      expect(capture.registrations).toEqual(
        [[], [1], [1], [1, 2], [1, 3]].map((describe_ids, index) => ({
          test_file: selected,
          body_id: index + 1,
          expected_failure: false,
          describe_ids,
        })),
      );
      const hookNames = ['beforeAll', 'beforeEach', 'afterEach', 'afterAll'];
      expect(capture.hooks).toEqual(
        [[1], [1, 2], [1, 3]].flatMap((describe_ids, index) =>
          hookNames.map((hook, offset) => ({
            test_file: selected,
            hook_id: index * 4 + offset + 1,
            hook,
            describe_ids,
          })),
        ),
      );

      const invocations = capture.invocations.map((entry) => {
        if (!isRecord(entry) || !isNumberValue(entry.elapsed_ms) || !validElapsed(entry.elapsed_ms))
          throw new Error('Invalid scoped invocation');
        const { elapsed_ms: _elapsed_ms, ...identity } = entry;

        return identity;
      });

      expect(invocations.filter((entry) => entry.kind === 'body')).toEqual([
        { test_file: selected, kind: 'body', id: 4, outcome: 'returned' },
      ]);
      const hookInvocations = invocations.filter((entry) => entry.kind === 'hook');
      expect(new Set(hookInvocations.map((entry) => entry.id)).size).toBe(8);
      expect(
        hookInvocations.map(({ id: _id, ...entry }) => entry).sort((a, b) => Number(a.hook_id) - Number(b.hook_id)),
      ).toEqual(
        [1, 2, 3, 4, 5, 6, 7, 8].map((hook_id) => ({
          test_file: selected,
          kind: 'hook',
          hook_id,
          hook: hookNames[(hook_id - 1) % 4],
          outcome: 'returned',
        })),
      );
      expect(capture.mutant_coverage).toEqual({
        static: Object.fromEntries(
          ['outer', 'inner'].flatMap((scope) => hookNames.map((hook) => [scope + ':' + hook, 1])),
        ),
        perTest: { [`${selected}#body:4`]: { body: 1 } },
      });
      expect(junitOutcome(child.junit, [selected], [], child.events)).toMatchObject({
        tests: 5,
        skipped: 4,
        outcome: 'passed',
      });
    },
    'Retained scoped capture fixture: ',
  );
});

test.each([
  { label: 'each', registration: "describe.each([1,2])('suite %i',()=>test('body',()=>expect(true).toBe(true)));" },
  { label: 'skip', registration: "describe.skip('suite',()=>test('body',()=>expect(true).toBe(true)));" },
  { label: 'skip-if', registration: "describe.skipIf(true)('suite',()=>test('body',()=>expect(true).toBe(true)));" },
  { label: 'only', registration: "describe.only('suite',()=>test('body',()=>expect(true).toBe(true)));" },
  {
    label: 'async',
    registration: "describe('suite',async()=>{await Promise.resolve();test('body',()=>expect(true).toBe(true));});",
  },
])('per-test scope capture refuses unsupported describe $label', async ({ label, registration }) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vida-mutation-per-test-unsupported-describe-'));
  console.error('Retained unsupported describe fixture: ' + root);

  const body = `import { describe, test, expect } from 'bun:test';
test('ordinary',()=>expect(true).toBe(true));
${registration}`;

  const syntheticOnlyCI = label === 'only' ? { ci: 'false' as const } : {};
  const ordinary = await runAdapterChild(root, body, 'ordinary', { exitCode: 0, ...syntheticOnlyCI });
  expect(childOutcome(ordinary).outcome).toBe('passed');
  const unsupported = await runAdapterChild(root, body, 'unsupported-describe', { capture: true, ...syntheticOnlyCI });
  expect(unsupported.stderr).toContain('Mutation per-test capture does not support');
  expect(existsSync(path.join(root, 'adapters-unsupported-describe', 'per-test-coverage.json'))).toBe(false);
  expect(() => childOutcome(unsupported)).toThrow();
  expect(confirmedRunnerOutcome(unsupported.exitCode, 'unproven')).toBe('unknown');

  if (label === 'only') {
    const nativeGuard = await runAdapterChild(root, body, 'native-only-ci-guard', { capture: true, ci: 'true' });
    expect(nativeGuard.stderr).toContain('.only is disabled in CI environments');
    expect(nativeGuard.events).toEqual([]);
    expect(nativeGuard.bodyEventBytes).toHaveLength(0);
    const nativeCapture = path.join(root, 'adapters-native-only-ci-guard', 'per-test-coverage.json');

    if (existsSync(nativeCapture)) {
      const capture: unknown = JSON.parse(await readFile(nativeCapture, 'utf8'));
      expect(() =>
        validateMutationPerTestRegistration({
          capture,
          junit: nativeGuard.junit,
          bodyEvents: nativeGuard.bodyEventBytes,
          exitCode: nativeGuard.exitCode,
          tests: [nativeGuard.selectedTest.replaceAll('\\', '/')],
        }),
      ).toThrow('Per-test registration probe executed work or has invalid coverage/exit evidence.');
    }

    expect(confirmedRunnerOutcome(nativeGuard.exitCode, 'unproven')).toBe('unknown');
  }
});

test('per-test scope capture stays invalid after an unsupported registration error is caught', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vida-mutation-per-test-caught-scope-'));
  console.error('Retained caught unsupported describe fixture: ' + root);

  const child = await runAdapterChild(
    root,
    `import { describe, test, expect } from 'bun:test';
try { describe.each([1])('unsupported',()=>{}); } catch {}
test('survives catch',()=>expect(true).toBe(true));`,
    'caught-scope',
    { capture: true },
  );
  // Structured JUnit cases bind the surviving body; console pass lines are
  // not emitted for piped (non-TTY) Bun reporters.

  const caughtCases: MutationJUnitCase[] = [];
  observeJUnitCases(child.junit, [child.selectedTest], (row) => caughtCases.push(row));
  expect(caughtCases).toEqual([
    {
      test_file: child.selectedTest,
      name: `[mutation-body:1] [mutation-file:${Buffer.from(child.selectedTest).toString('base64url')}] survives catch`,
      outcome: 'passed',
    },
    { test_file: child.selectedTest, name: '(unnamed)', outcome: 'failed' },
  ]);
  expect(child.stderr).toContain('Mutation per-test capture does not support describe.each.');
  expect(existsSync(path.join(root, 'adapters-caught-scope', 'per-test-coverage.json'))).toBe(false);
  expect(() => childOutcome(child)).toThrow();
  expect(confirmedRunnerOutcome(child.exitCode, 'unproven')).toBe('unknown');
});

test('per-test capture keeps duplicate hook registrations distinct across concurrent bodies', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-duplicate-hooks-',
    async (root) => {
      const child = await runAdapterChild(
        root,
        `import { describe, test, expect, beforeEach } from 'bun:test';
describe('concurrent',()=>{
  beforeEach(()=>{});beforeEach(()=>{});
  let releaseFirst,releaseSecond;
  const first=new Promise(resolve=>{releaseFirst=resolve;});const second=new Promise(resolve=>{releaseSecond=resolve;});
  test.concurrent('first',async()=>{releaseFirst();await second;expect(true).toBe(true);});
  test.concurrent('second',async()=>{releaseSecond();await first;expect(true).toBe(true);});
});`,
        'duplicate-hooks',
        { capture: true, exitCode: 0 },
      );

      const capture: unknown = JSON.parse(await readCoverageText(root, 'duplicate-hooks'));

      if (!isRecord(capture) || !Array.isArray(capture.invocations)) throw new Error('Missing duplicate hook capture');
      expect(capture.hooks).toEqual(
        [1, 2].map((hook_id) => ({ test_file: child.selectedTest, hook_id, hook: 'beforeEach', describe_ids: [1] })),
      );

      const hooks = capture.invocations.filter(
        (entry): entry is Record<string, unknown> => isRecord(entry) && entry.kind === 'hook',
      );

      expect(hooks.map((entry) => entry.hook_id).sort((a, b) => Number(a) - Number(b))).toEqual([1, 1, 2, 2]);
      expect(new Set(hooks.map((entry) => entry.id)).size).toBe(4);
      expect(hooks.every((entry) => entry.outcome === 'returned')).toBe(true);
      expect(capture.invocations.filter((entry) => isRecord(entry) && entry.kind === 'body')).toEqual(
        [1, 2].map((id) => ({
          test_file: child.selectedTest,
          kind: 'body',
          id,
          outcome: 'returned',
          elapsed_ms: elapsedMatcher,
        })),
      );
      expect(childOutcome(child)).toMatchObject({
        tests: 2,
        skipped: 0,
        outcome: 'passed',
      });
    },
    'Retained duplicate hook fixture: ',
  );
});

test('real Bun capture and JUnit reconcile against synthetic public dry-run inputs without granting runner admission', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-parent-',
    async (root) => {
      const file = 'tests/child-parent.test.ts';
      const token = Buffer.from(file).toString('base64url');

      const child = await runAdapterChild(
        root,
        `import { test, expect } from 'bun:test';
const ns=globalThis.__stryker__;ns.mutantCoverage={static:{'0':1},perTest:{}};
test.each([1,2])('row %i',value=>{ns.mutantCoverage.perTest[ns.currentTestId]={'0':1};expect(value).toBeGreaterThan(0);});`,
        'parent',
        { capture: true, exitCode: 0, pattern: `\\[mutation-body:1\\] \\[mutation-file:${token}\\] ` },
      );

      const capture: unknown = JSON.parse(await readCoverageText(root, 'parent'));

      const binding = {
        run_id: '00000000-0000-4000-8000-000000000001',
        partition: 'fixture-only',
        input_fingerprint: 'a'.repeat(64),
        source_fingerprint: 'b'.repeat(64),
        test_fingerprint: 'c'.repeat(64),
        tool_fingerprint: 'd'.repeat(64),
        partition_sources: [{ path: 'src/fixture.ts', sha256: 'e'.repeat(64) }],
      };

      const planned = {
        describes: [],
        hooks: [],
        registrations: [1, 2].map((body_id) => ({
          test_file: file,
          body_id,
          expected_failure: false,
          describe_ids: [],
        })),
      };
      // Public-map metadata is a fixture, not an observed Stryker run or native custody proof.

      const dryRun = {
        schema: 'MutationMapDryRun/v1',
        binding,
        confirmed_status: 'unconfirmed',
        result: {
          status: 'complete',
          tests: [1, 2].map((id) => ({
            id: 'engine-' + id,
            name: `[mutation-body:${id}] [mutation-file:${token}] row ${id}`,
            status: id === 1 ? 0 : 2,
            timeSpentMs: 1,
            fileName: file,
          })),
          mutantCoverage: { static: { '0': 1 }, perTest: { [`${file}#body:1`]: { '0': 1 } } },
        },
      };

      const result = validateMutationPerTestJoin({
        capture,
        dryRun,
        junit: child.junit,
        bodyEvents: child.bodyEventBytes,
        exitCode: child.exitCode,
        expected: {
          root,
          binding,
          tests: [file],
          planned,
          localIds: new Map([
            ['0', 'e'.repeat(64)],
            ['1', 'f'.repeat(64)],
          ]),
        },
      });

      expect(result).toMatchObject({
        qualification: 'diagnostic-only',
        origin_qualified: false,
        filtered_runner_qualified: false,
        body_mutants: [{ body: `${file}#body:1`, mutants: ['e'.repeat(64)] }],
        static_mutants: ['e'.repeat(64)],
        uncovered_mutants: ['f'.repeat(64)],
      });
    },
    'Retained per-test parent fixture: ',
  );
});

test('per-test capture preserves assertion causes and makes settled background work static', async () => {
  await withAdapterRoot(
    'vida-mutation-per-test-cause-',
    async (root) => {
      const child = await runAdapterChild(
        root,
        `
import { test, expect } from 'bun:test';
const ns=globalThis.__stryker__;
let release;
const detached=new Promise(resolve=>{release=resolve;});
function hit(id) { const c=ns.mutantCoverage??={static:{},perTest:{}};const m=ns.currentTestId?c.perTest[ns.currentTestId]??={}:c.static;m[id]=(m[id]??0)+1; }
test('first',()=>{detached.then(()=>hit('detached'));hit('first');expect(true).toBe(true);});
test('second',async()=>{release();await detached;hit('second');expect(1).toBe(2);});`,
        'cause',
        { capture: true },
      );

      const capture = readMutationPerTestCapture(JSON.parse(await readCoverageText(root, 'cause')));

      expect(capture.mutant_coverage.static).toEqual({ detached: 1 });
      expect(capture.mutant_coverage.perTest).toEqual({
        [`${child.selectedTest}#body:1`]: { first: 1 },
        [`${child.selectedTest}#body:2`]: { second: 1 },
      });
      expect(capture.invocations.map((entry) => entry.outcome)).toEqual(['returned', 'threw']);
      expect(confirmedRunnerOutcome(child.exitCode, childOutcome(child).outcome)).toBe('killed');
    },
    'Retained per-test causal fixture: ',
  );
});

test('per-test diagnostic preserves a timed-out pending body without claiming a kill', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'vida-mutation-per-test-pending-'));
  // An expected timeout is retained evidence, even when this parent control passes.
  console.error('Retained expected-timeout per-test fixture: ' + root);

  const child = await runAdapterChild(
    root,
    `
import { test } from 'bun:test';
test('pending',()=>new Promise(()=>undefined),20);`,
    'pending',
    { capture: true },
  );

  const capture: unknown = JSON.parse(await readCoverageText(root, 'pending'));

  expect(capture).toEqual({
    schema: 'MutationPerTestCapture/v2',
    describes: [],
    hooks: [],
    registrations: [{ test_file: child.selectedTest, body_id: 1, expected_failure: false, describe_ids: [] }],
    invocations: [{ test_file: child.selectedTest, kind: 'body', id: 1, outcome: 'pending', elapsed_ms: 0 }],
    coverage_observed: false,
    mutant_coverage: { static: {}, perTest: {} },
  });
  expect(confirmedRunnerOutcome(child.exitCode, 'unproven')).toBe('unknown');
});

test.each(['null', '{static:{bad:NaN},perTest:{}}', '{static:{},perTest:{foreign:{"1":1}}}'])(
  'per-test diagnostic rejects malformed or foreign coverage %s',
  async (map) => {
    await withAdapterRoot(
      'vida-mutation-per-test-invalid-',
      async (root) => {
        const child = await runAdapterChild(
          root,
          `
import { test, expect } from 'bun:test';
test('invalid map',()=>{globalThis.__stryker__.mutantCoverage=${map};expect(true).toBe(true);});`,
          'invalid',
          { capture: true },
        );

        expect(existsSync(path.join(root, 'adapters-invalid', 'per-test-coverage.json'))).toBe(false);
        expect(confirmedRunnerOutcome(child.exitCode, 'unproven')).toBe('unknown');
      },
      'Retained malformed per-test fixture: ',
    );
  },
);

test('real adapter parses plain TypeScript angle syntax and records the target assertion', async () => {
  await withAdapterRoot('vida-mutation-typescript-syntax-', async (root) => {
    const child = await runAdapterChild(
      root,
      `import { test, expect } from 'bun:test';
const identity = <T>(value: T): T => value;
test('generic arrow and angle assertion', () => { expect(identity(<number>1)).toBe(2); });`,
      'syntax',
    );

    expect(child.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
    expect(confirmedRunnerOutcome(child.exitCode, childOutcome(child).outcome)).toBe('killed');
  });
});

test('real adapter records async node assertion failures and keeps unrelated errors unproven', async () => {
  await withAdapterRoot('vida-mutation-async-assertion-', async (root) => {
    const assertionRun = await runAdapterChild(
      root,
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('async assertion failure', async () => { await assert.rejects(Promise.resolve('unchanged')); });\ntest('passing assert rejects', async () => { await assert.rejects(Promise.reject(new Error('expected'))); });\n`,
      'assertion',
    );

    expect(assertionRun.exitCode).toBe(1);
    expect(assertionRun.events).toMatchObject([bodyCause(1, 'node-assert', true)]);
    expect(assertionRun.events).toHaveLength(1);
    const assertionOutcome = childOutcome(assertionRun);
    expect(confirmedRunnerOutcome(assertionRun.exitCode, assertionOutcome.outcome)).toBe('killed');

    const matcherRun = await runAdapterChild(
      root,
      `import { test, expect } from 'bun:test';\ntest('async matcher failure', async () => { await expect(Promise.resolve(1)).resolves.toBe(2); });\n`,
      'matcher',
    );

    expect(matcherRun.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
    const matcherOutcome = childOutcome(matcherRun);
    expect(confirmedRunnerOutcome(matcherRun.exitCode, matcherOutcome.outcome)).toBe('killed');

    const runtimeRun = await runAdapterChild(
      root,
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('passing assert rejects', async () => { await assert.rejects(Promise.reject(new Error('expected'))); });\ntest('unrelated runtime failure', async () => { throw new Error('runtime failure'); });\n`,
      'runtime',
    );

    expect(runtimeRun.exitCode).toBe(1);
    expect(runtimeRun.events).toMatchObject([bodyCause(2, null, false)]);
    expect(runtimeRun.events).toHaveLength(1);
    expectUnprovenFailure(runtimeRun);
  });
});

test.each(['sync', 'async'] as const)(
  'real adapter keeps a consumed %s assertion error unproven when later thrown by the body',
  async (mode) => {
    await withAdapterRoot('vida-mutation-consumed-assertion-', async (root) => {
      const assertion = `let saved: unknown; const failingAssertion = () => { try { assert.equal(1, 2); } catch (error) { saved = error; throw error; } };`;

      const consumed =
        mode === 'sync'
          ? `expect(failingAssertion).toThrow();`
          : `try { failingAssertion(); } catch {} await expect(Promise.reject(saved)).rejects.toThrow();`;

      const child = await runAdapterChild(
        root,
        `import assert from 'node:assert/strict';\nimport { test, expect } from 'bun:test';\ntest('consumed assertion then body error', async () => { ${assertion} ${consumed} throw saved; });\n`,
        mode,
      );

      const classified = childOutcome(child).outcome;
      expect(classified).toBe('unproven');
      expect(confirmedRunnerOutcome(child.exitCode, classified)).toBe('unknown');
      expect(child.events).toMatchObject([bodyCause(1, null, false)]);
      expect(child.events).toHaveLength(1);
    });
  },
);

test.each(['sync', 'async'] as const)(
  'real adapter clears a consumed node assert %s callback failure before a later body throw',
  async (mode) => {
    await withAdapterRoot('vida-mutation-consumed-node-assert-', async (root) => {
      const failing =
        mode === 'sync'
          ? `const fail = () => { try { assert.equal(1, 2); } catch (error) { saved = error; throw error; } }; assert.throws(fail);`
          : `const fail = async () => { try { assert.equal(1, 2); } catch (error) { saved = error; throw error; } }; await assert.rejects(fail);`;

      const child = await runAdapterChild(
        root,
        `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('consumed node assertion then body error', async () => { let saved: unknown; ${failing} throw saved; });\n`,
        `node-${mode}`,
      );

      const classified = childOutcome(child).outcome;
      expect(classified).toBe('unproven');
      expect(confirmedRunnerOutcome(child.exitCode, classified)).toBe('unknown');
      expect(child.events).toMatchObject([{ kind: 'body', assertion_cause: false, assertion_source: null }]);
      expect(child.events).toHaveLength(1);
    });
  },
);

test('real adapter binds each expanded table row to its own body ID', async () => {
  await withAdapterRoot('vida-mutation-each-rows-', async (root) => {
    const child = await runAdapterChild(
      root,
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest.each([[1], [2]])('row %i', value => { assert.equal(value, 0); });\n`,
      'each-rows',
    );

    expect(child.events).toMatchObject([bodyCause(1, 'node-assert', true), bodyCause(2, 'node-assert', true)]);
    expect(childOutcome(child).outcome).toBe('killed');

    const objectRows = await runAdapterChild(
      root,
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest.each([{ value: 1 }, { value: 2 }])('object row $value', ({ value }) => { assert.equal(value, 0); });\n`,
      'each-object-rows',
    );

    expect(objectRows.events).toMatchObject([bodyCause(1, 'node-assert', true), bodyCause(2, 'node-assert', true)]);
    expect(childOutcome(objectRows).outcome).toBe('killed');
  });
});

test('real adapter assigns a fresh body ID to every row when one each registrar is reused', async () => {
  await withAdapterRoot('vida-mutation-each-reused-registrar-', async (root) => {
    const child = await runAdapterChild(
      root,
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\nconst tupleRows = [[1, { row: 'tuple-1' }], [2, { row: 'tuple-2' }]] as const;\nconst tupleCases = test.each(tupleRows);\ntupleCases('tuple first %i', function (value, row) { if (arguments.length !== 2 || row !== tupleRows[value - 1]?.[1]) throw new Error('tuple callback arguments or object identity changed'); assert.equal(value, 0); });\ntupleCases('tuple second %i', function (value, row) { if (arguments.length !== 2 || row !== tupleRows[value - 1]?.[1]) throw new Error('tuple callback arguments or object identity changed'); assert.equal(value, 0); });\nconst objectRows = [{ value: 3 }, { value: 4 }];\nconst objectCases = test.each(objectRows);\nobjectCases('object first $value', function (row) { if (arguments.length !== 1 || (row !== objectRows[0] && row !== objectRows[1])) throw new Error('object callback arguments or identity changed'); assert.equal(row.value, 0); });\nobjectCases('object second $value', function (row) { if (arguments.length !== 1 || (row !== objectRows[0] && row !== objectRows[1])) throw new Error('object callback arguments or identity changed'); assert.equal(row.value, 0); });\n`,
      'each-reused-registrar',
    );

    const bodyEvents = child.events.filter(
      (event): event is Extract<(typeof child.events)[number], { kind: 'body' }> => event.kind === 'body',
    );

    expect(bodyEvents.map((event) => event.body_id)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(bodyEvents).toMatchObject(
      Array.from({ length: 8 }, (_, index) => ({
        kind: 'body',
        body_id: index + 1,
        test_file: child.selectedTest,
        assertion_cause: true,
        assertion_source: 'node-assert',
      })),
    );
    expect(bodyEvents).toHaveLength(8);

    for (const [id, testcase] of [
      [1, 'tuple first 1'],
      [2, 'tuple first 2'],
      [3, 'tuple second 1'],
      [4, 'tuple second 2'],
      [5, 'object first 3'],
      [6, 'object first 4'],
      [7, 'object second 3'],
      [8, 'object second 4'],
    ] as const) {
      expect(child.junit).toContain(`name="[mutation-body:${id}] ${testcase}"`);
    }

    expect(childOutcome(child).outcome).toBe('killed');
  });
});

test('real adapter rejects repeated body IDs from retried executions', async () => {
  await withAdapterRoot('vida-mutation-retry-rows-', async (root) => {
    await expectRejection(
      runAdapterChild(
        root,
        `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('retry assertion failure', () => { assert.equal(1, 2); }, { retry: 1 });\n`,
        'retry-rows',
      ),
      /repeats a body ID/u,
    );
  });
});

test('real adapter preserves direct node assertion evidence when no consumer catches it', async () => {
  await withAdapterRoot('vida-mutation-node-assert-positive-', async (root) => {
    const child = await runAdapterChild(
      root,
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('direct node assertion failure', () => { assert.equal(1, 2); });\n`,
      'node-positive',
    );

    expect(child.events).toMatchObject([{ kind: 'body', assertion_cause: true, assertion_source: 'node-assert' }]);
    expect(childOutcome(child).outcome).toBe('killed');
  });
});

test.each(['sync', 'async'] as const)('real adapter confirms an escaping %s callback matcher failure', async (mode) => {
  await withAdapterRoot('vida-mutation-escaping-matcher-', async (root) => {
    const assertion =
      mode === 'sync'
        ? `expect(() => assert.equal(1, 2)).toThrow('different expected error');`
        : `await expect(Promise.reject(new Error('actual error'))).rejects.toThrow('different expected error');`;

    const child = await runAdapterChild(
      root,
      `import assert from 'node:assert/strict';\nimport { test, expect } from 'bun:test';\ntest('escaping callback matcher', async () => { ${assertion} });\n`,
      mode,
    );

    expect(child.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
    expect(child.events).toHaveLength(1);
    const outcome = childOutcome(child);
    expect(confirmedRunnerOutcome(child.exitCode, outcome.outcome)).toBe('killed');
  });
});

test('real adapter denies a mutation kill when fast-check wraps the matcher failure', async () => {
  await withAdapterRoot('vida-mutation-property-wrapper-', async (root) => {
    const fastCheck = import.meta.resolve('fast-check');

    const wrapped = await runAdapterChild(
      root,
      `import { test, expect } from 'bun:test';\nimport fc from ${JSON.stringify(fastCheck)};\ntest('wrapped property assertion', () => { fc.assert(fc.property(fc.constant(1), value => { expect(value).toBe(2); }), { numRuns: 1, seed: 20261010, endOnFailure: true }); });\n`,
      'wrapped-property',
    );

    expect(wrapped.events).toMatchObject([bodyCause(1, 'bun-expect', false)]);
    expect(wrapped.events).toHaveLength(1);
    expectUnprovenFailure(wrapped);

    const direct = await runAdapterChild(
      root,
      `import { test, expect } from 'bun:test';\ntest('direct property assertion', () => { expect(1).toBe(2); });\n`,
      'direct-property',
    );

    expect(direct.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
    expect(direct.events).toHaveLength(1);
    const directOutcome = childOutcome(direct);
    expect(confirmedRunnerOutcome(direct.exitCode, directOutcome.outcome)).toBe('killed');
  });
});

test('real adapter confirms the original property matcher error without a wrapper assertion', async () => {
  await withAdapterRoot('vida-mutation-original-property-[owned].', async (root) => {
    const fastCheck = import.meta.resolve('fast-check');
    const propertyHelper = fileURLToPath(new URL('./helpers/assert-property.ts', import.meta.url));

    const propertyBody = (parameters: { seed: number; numRuns: number; path?: string }): string =>
      `import { test, expect } from 'bun:test';\nimport fc from ${JSON.stringify(fastCheck)};\nimport { assertProperty } from ${JSON.stringify(propertyHelper)};\ntest('original property assertion', () => { assertProperty(fc.property(fc.integer({ min: 1, max: 8 }), value => { process.stderr.write('VIDA_PROPERTY_SAMPLE:' + value + '\\n'); expect(value).toBe(0); }), ${JSON.stringify(parameters)}); });\n`;

    const original = await runAdapterChild(root, propertyBody({ numRuns: 8, seed: 20261010 }), 'original-property');
    expect(original.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
    expect(original.events).toHaveLength(1);
    const originalOutcome = childOutcome(original);
    expect(confirmedRunnerOutcome(original.exitCode, originalOutcome.outcome)).toBe('killed');
    const diagnostic = original.stderr.split('\n').find((line) => line.startsWith('VIDA property replay: '));

    if (diagnostic === undefined) throw new Error('Original property failure has no replay diagnostic');
    const replay: unknown = JSON.parse(diagnostic.slice('VIDA property replay: '.length));

    if (
      !replay ||
      !isObjectValue(replay) ||
      !('seed' in replay) ||
      !isNumberValue(replay.seed) ||
      !('path' in replay) ||
      !isStringValue(replay.path)
    )
      throw new Error('Original property failure has no bound seed and shrink path');
    expect(replay.seed).toBe(20261010);
    expect(replay.path).toMatch(/^\d+(?::\d+)*$/u);
    const samples = original.stderr.split('\n').filter((line) => line.startsWith('VIDA_PROPERTY_SAMPLE:'));
    expect(samples.at(-1)).toBe('VIDA_PROPERTY_SAMPLE:1');

    const replayed = await runAdapterChild(
      root,
      propertyBody({ numRuns: 8, seed: replay.seed, path: replay.path }),
      'replayed-property',
    );

    expect(replayed.stderr.split('\n').filter((line) => line.startsWith('VIDA_PROPERTY_SAMPLE:'))).toEqual([
      'VIDA_PROPERTY_SAMPLE:1',
    ]);
    expect(replayed.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
    expect(replayed.events).toHaveLength(1);
    const replayedOutcome = childOutcome(replayed);
    expect(confirmedRunnerOutcome(replayed.exitCode, replayedOutcome.outcome)).toBe('killed');
  });
});

test.each(['false', 'runtime', 'skipped', 'interrupted'] as const)(
  'real adapter denies property %s outcomes without an escaping matcher',
  async (mode) => {
    await withAdapterRoot('vida-mutation-property-control-', async (root) => {
      const fastCheck = import.meta.resolve('fast-check');
      const propertyHelper = fileURLToPath(new URL('./helpers/assert-property.ts', import.meta.url));

      const predicate =
        mode === 'false'
          ? 'expect(value).toBe(1); return false;'
          : mode === 'runtime'
            ? "expect(value).toBe(1); throw new Error('property runtime failure');"
            : mode === 'skipped'
              ? 'fc.pre(false);'
              : "throw new Error('interrupted predicate must not execute');";

      const bounds =
        mode === 'skipped' ? ', maxSkipsPerRun: 0' : mode === 'interrupted' ? ', interruptAfterTimeLimit: 0' : '';

      const control = await runAdapterChild(
        root,
        `import { test, expect } from 'bun:test';\nimport fc from ${JSON.stringify(fastCheck)};\nimport { assertProperty } from ${JSON.stringify(propertyHelper)};\ntest('unconfirmed property ${mode}', () => { assertProperty(fc.property(fc.constant(1), value => { ${predicate} }), { numRuns: 1, seed: 20261010 ${bounds} }); });\n`,
        mode,
      );

      expect(control.events).toMatchObject([bodyCause(1, null, false)]);
      expect(control.events).toHaveLength(1);

      if (mode === 'interrupted') {
        expect(control.stderr).toContain('"interrupted":true');
        expect(control.stderr).toContain('"runs":0');
      }

      if (mode === 'skipped') {
        expect(control.stderr).toContain('Property check did not complete:');
        expect(control.stderr).toContain('"skips":1');
      }

      expectUnprovenFailure(control);
    });
  },
);

test('real adapter confirms failure when the shared rejection helper receives fulfillment', async () => {
  await withAdapterRoot('vida-mutation-rejection-helper-', async (root) => {
    const copiedHelperPath = await copyRejectionHelper(root);

    const child = await runAdapterChild(
      root,
      `import { test } from 'bun:test';\nimport { expectRejection } from ${JSON.stringify(copiedHelperPath)};\ntest('fulfilled operation fails the helper assertion', async () => { await expectRejection(Promise.resolve('unexpected fulfillment')); });\n`,
      'helper',
    );

    expect(child.events).toMatchObject([bodyCause(1, 'bun-expect', true)]);
    const outcome = childOutcome(child);
    expect(confirmedRunnerOutcome(child.exitCode, outcome.outcome)).toBe('killed');
  });
});

test('real adapter observes node assert in shared async return helper for undefined and synchronous failures', async () => {
  await withAdapterRoot(
    'vida-mutation-async-returned-helper-',
    async (root) => {
      const copiedHelperPath = await copyRejectionHelper(root);

      const child = await runAdapterChild(
        root,
        `import { test } from 'bun:test';\nimport { expectAsyncReturned } from ${JSON.stringify(copiedHelperPath)};\ntest('fulfilled undefined is returned', async () => { const value = await expectAsyncReturned(async () => undefined); if (value !== undefined) throw new Error('undefined fulfillment was not preserved'); });\ntest('rejected undefined fails the success helper', async () => { await expectAsyncReturned(async () => { throw undefined; }); });\ntest('synchronous TypeError fails the success helper', async () => { await expectAsyncReturned(() => { throw new TypeError('optional result failed before returning a promise'); }); });\n`,
        'async-returned-helper',
      );

      expect(child.events).toEqual([
        expectedBody(child.selectedTest, 2, 'node-assert', true),
        expectedBody(child.selectedTest, 3, 'node-assert', true),
      ]);

      const cases: MutationJUnitCase[] = [];
      const outcome = childOutcome(child, (row) => cases.push(row));
      expect(outcome).toMatchObject({
        tests: 3,
        assertions: 0,
        failures: 2,
        errors: 0,
        skipped: 0,
        outcome: 'killed',
      });
      expect(cases).toEqual([
        {
          test_file: child.selectedTest,
          name: '[mutation-body:1] fulfilled undefined is returned',
          outcome: 'passed',
        },
        {
          test_file: child.selectedTest,
          name: '[mutation-body:2] rejected undefined fails the success helper',
          outcome: 'failed',
        },
        {
          test_file: child.selectedTest,
          name: '[mutation-body:3] synchronous TypeError fails the success helper',
          outcome: 'failed',
        },
      ]);
      expect(confirmedRunnerOutcome(child.exitCode, outcome.outcome)).toBe('killed');
    },
    'Retained failed async-return helper attribution: ',
  );
});

// Four serial adapter children each have a 2 s custody limit; keep one explicit bounded exception.
test('real adapter attributes the maintained synchronous return helper through imported node assert', async () => {
  await withAdapterRoot(
    'vida-mutation-sync-returned-helper-',
    async (root) => {
      const sourceHelper = fileURLToPath(new URL('./helpers/expect-rejection.ts', import.meta.url));
      const candidateHelper = path.join(root, 'tests', 'helpers', 'expect-rejection.ts');
      await mkdir(path.dirname(candidateHelper), { recursive: true });
      const original = await readFile(sourceHelper, 'utf8');
      await writeFile(candidateHelper, original);
      expect(await readFile(candidateHelper, 'utf8')).toBe(original);

      const imported = JSON.stringify(candidateHelper);

      const passing = await runAdapterChild(
        root,
        `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\nimport { expectReturned } from ${imported};\ntest('ordinary return is preserved', () => { assert.equal(expectReturned(() => 42), 42); });\ntest('undefined return is preserved', () => { assert.equal(expectReturned(() => undefined), undefined); });\n`,
        'sync-return-pass',
        { exitCode: 0 },
      );

      expect(passing.events).toEqual([]);
      expect(childOutcome(passing)).toMatchObject({
        tests: 2,
        failures: 0,
        errors: 0,
        outcome: 'passed',
      });

      const thrownUndefined = await runAdapterChild(
        root,
        `import { test } from 'bun:test';\nimport { expectReturned } from ${imported};\ntest('throwing undefined is an assertion failure', () => { let caught: unknown; try { expectReturned(() => { throw undefined; }); } catch (error) { caught = error; } if (!(caught instanceof Error) || caught.name !== 'AssertionError' || !('actual' in caught) || caught.actual !== undefined) throw new Error('throw undefined did not preserve the node assertion actual'); process.stderr.write("VIDA_SYNC_THROW_UNDEFINED_ACTUAL_OK" + String.fromCharCode(10)); throw caught; });\n`,
        'sync-return-undefined',
      );

      expect(thrownUndefined.stderr).toContain('VIDA_SYNC_THROW_UNDEFINED_ACTUAL_OK');
      expect(thrownUndefined.events).toEqual([expectedBody(thrownUndefined.selectedTest, 1, 'node-assert', true)]);

      const thrownOutcome = childOutcome(thrownUndefined);

      expect(thrownOutcome).toMatchObject({ assertions: 0, failures: 1, errors: 0, outcome: 'killed' });
      expect(confirmedRunnerOutcome(thrownUndefined.exitCode, thrownOutcome.outcome)).toBe('killed');

      const invalidArgument = await runAdapterChild(
        root,
        `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('native assert argument error is not an assertion kill', () => { let caught: unknown; try { assert.doesNotThrow(null as never); } catch (error) { caught = error; } if (!(caught instanceof TypeError)) throw new Error('invalid doesNotThrow argument did not produce a TypeError'); process.stderr.write("VIDA_NATIVE_ASSERT_ARGUMENT_TYPEERROR" + String.fromCharCode(10)); throw caught; });\n`,
        'sync-return-invalid-assert-argument',
      );

      expect(invalidArgument.stderr).toContain('VIDA_NATIVE_ASSERT_ARGUMENT_TYPEERROR');
      expect(invalidArgument.events).toMatchObject([bodyCause(1, 'node-assert', true)]);
      expectUnprovenFailure(invalidArgument);

      const unrelatedRuntime = await runAdapterChild(
        root,
        `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('runtime error after successful assertion is unrelated', () => { assert.equal(1, 1); throw new Error('runtime failure'); });\n`,
        'sync-return-unrelated-runtime',
      );

      expect(unrelatedRuntime.events).toEqual([expectedBody(unrelatedRuntime.selectedTest, 1, null, false)]);
      expectUnprovenFailure(unrelatedRuntime);
    },
    'VIDA_SYNC_NODE_PILOT_RETAINED:',
  );
}, 15_000);

test('child health failures never become assertion-confirmed mutation kills', async () => {
  await withAdapterRoot('vida-mutation-child-health-', async (root) => {
    const helperPath = path.join(root, 'tests', 'helpers', 'synchronous-child-outcome.ts');
    await mkdir(path.dirname(helperPath), { recursive: true });
    await writeFile(
      helperPath,
      await readFile(fileURLToPath(new URL('./helpers/synchronous-child-outcome.ts', import.meta.url))),
    );

    const cases = [
      { status: 1, signal: null, stdout: 'COMPLETE', stderr: '' },
      { status: null, signal: 'SIGKILL', stdout: 'COMPLETE', stderr: '' },
      { status: null, signal: null, error: { code: 'ETIMEDOUT' }, stdout: '', stderr: '' },
      { status: 0, signal: null, stdout: '', stderr: '' },
      { status: 0, signal: null, error: null, stdout: 'COMPLETE', stderr: '' },
      { status: 0, stdout: 'COMPLETE', stderr: '' },
      { status: 0, signal: '', stdout: 'COMPLETE', stderr: '' },
    ];

    const child = await runAdapterChild(
      root,
      `import { test } from 'bun:test';\nimport { requireSynchronousChildSuccess } from ${JSON.stringify(helperPath)};\n${cases.map((result, index) => `test('child health ${index}', () => requireSynchronousChildSuccess(${JSON.stringify(result)}, 'COMPLETE'));`).join('\n')}\n`,
      'child-health',
    );

    expect(child.exitCode).toBe(1);
    expect(child.events).toHaveLength(cases.length);

    for (const event of child.events)
      expect(event).toMatchObject({ kind: 'body', assertion_cause: false, assertion_source: null });
    expectUnprovenFailure(child);
    requireSynchronousChildSuccess({ status: 0, signal: null, stdout: 'COMPLETE', stderr: '' }, 'COMPLETE');
  });
});

test('real adapter keeps a consumed helper assertion unproven across module boundaries', async () => {
  await withAdapterRoot('vida-mutation-helper-consumed-', async (root) => {
    const helperPath = path.join(root, 'tests', 'helpers', 'consumed.ts');
    await mkdir(path.dirname(helperPath), { recursive: true });
    await writeFile(
      helperPath,
      `import { expect } from 'bun:test';\nexport function consumedFailure() { let saved: unknown; expect(() => { try { expect(1).toBe(2); } catch (error) { saved = error; throw error; } }).toThrow(); return saved; }\n`,
    );

    const child = await runAdapterChild(
      root,
      `import { test } from 'bun:test';\nimport { consumedFailure } from ${JSON.stringify(helperPath)};\ntest('consumed helper failure', async () => { await Promise.resolve(); throw consumedFailure(); });\n`,
      'helper-consumed',
    );

    expect(child.events).toMatchObject([bodyCause(1, null, false)]);
    expect(child.events).toHaveLength(1);
    const classified = childOutcome(child).outcome;
    expect(classified).toBe('unproven');
    expect(confirmedRunnerOutcome(child.exitCode, classified)).toBe('unknown');
  });
});

test('real adapter isolates overlapping helper assertion and runtime failures', async () => {
  await withAdapterRoot('vida-mutation-helper-overlap-', async (root) => {
    const helperPath = path.join(root, 'tests', 'helpers', 'expect-rejection.ts');
    await mkdir(path.dirname(helperPath), { recursive: true });
    await writeFile(
      helperPath,
      await readFile(fileURLToPath(new URL('./helpers/expect-rejection.ts', import.meta.url))),
    );

    const child = await runAdapterChild(
      root,
      `import { test } from 'bun:test';\nimport { expectRejection } from ${JSON.stringify(helperPath)};\nlet arrived = 0; let release: () => void; const joined = new Promise<void>(resolve => { release = resolve; }); function rendezvous() { if (++arrived === 2) release(); return joined; }\ntest.concurrent('helper assertion', async () => { await rendezvous(); await expectRejection(Promise.resolve('fulfilled')); });\ntest.concurrent('runtime failure', async () => { await rendezvous(); throw new Error('unrelated runtime failure'); });\n`,
      'helper-overlap',
    );

    expect(child.events).toHaveLength(2);
    expect(child.events.find((event) => event.kind === 'body' && event.body_id === 1)).toMatchObject({
      kind: 'body',
      body_id: 1,
      test_file: child.selectedTest,
      assertion_cause: true,
      assertion_source: 'bun-expect',
    });
    expect(child.events.find((event) => event.kind === 'body' && event.body_id === 2)).toMatchObject({
      kind: 'body',
      body_id: 2,
      test_file: child.selectedTest,
      assertion_cause: false,
      assertion_source: null,
    });
    expectUnprovenFailure(child);
  });
});
