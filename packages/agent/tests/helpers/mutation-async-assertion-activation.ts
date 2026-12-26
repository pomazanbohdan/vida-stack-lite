import { expect } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  confirmedRunnerOutcome,
  nativeMutationActivationHitCount,
  observeJUnitCases,
  type MutationJUnitCase,
} from '../../tooling/mutation-evidence.js';
import * as adapter from './mutation-async-assertion-child.ts';

function selectedBody(root: string, id: string, suffix: string) {
  return adapter.script(root, suffix, { activeMutantId: id, maxConcurrency: 1, exitCode: 1 });
}

async function checkModuleInitialization(root: string, localId: string) {
  const initialization = await adapter.script(root, 'module-initialization', {
    activeMutantId: localId,
    exitCode: 1,
  })`import { test, expect } from 'bun:test';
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
`;

  const { outcome } = adapter.outcome(initialization);

  const hits = nativeMutationActivationHitCount(initialization.events, localId);
  expect(hits).toBe(2);
  expect(confirmedRunnerOutcome(initialization.exitCode, outcome, hits)).toBe('killed');
}

async function checkStaleActivation(root: string, localId: string) {
  const stale = await selectedBody(
    root,
    localId,
    'stale-body-activation',
  )`import { beforeEach, expect, test } from 'bun:test';
import { flag } from '../src/flag.ts';
beforeEach(() => expect(flag()).toBe(false));
test('prior passing body executes the selected mutant', () => expect(flag()).toBe(false));
test('later unrelated assertion after the passing body', () => expect(1).toBe(2));
test('unrelated assertion after a later activating hook', () => expect(3).toBe(4));
`;

  const staleCases: MutationJUnitCase[] = [];

  const staleOutcome = adapter.outcome(stale, (row) => staleCases.push(row));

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
  const awaited = await selectedBody(root, localId, 'awaited-activation')`import { expect, test } from 'bun:test';
import { flag } from '../src/flag.ts';
test('awaited selected mutant branch', async () => {
  await Promise.resolve();
  const result = await Promise.resolve(flag());
  expect(result).toBe(true);
});
`;

  const awaitedOutcome = adapter.outcome(awaited);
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
  const late = await selectedBody(root, localId, 'late-settled-activation')`import { expect, test } from 'bun:test';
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
`;

  const lateCases: MutationJUnitCase[] = [];
  const lateOutcome = adapter.outcome(late, (row) => lateCases.push(row));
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
  const classified = await selectedBody(root, localId, 'throwing-result')`import { expect, test } from 'bun:test';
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
`;

  adapter.expectUnproven(classified);
  // Structured JUnit cases bind the sibling outcome; console pass lines are
  // not emitted for piped (non-TTY) Bun reporters.
  const classifiedCases: MutationJUnitCase[] = [];
  observeJUnitCases(classified.junit, [classified.selectedTest], (row) => classifiedCases.push(row));
  expect(classifiedCases).toEqual([
    adapter.junitCase(
      classified.selectedTest,
      '[mutation-body:1] result classification throws after the body returns',
      'failed',
    ),
    adapter.junitCase(
      classified.selectedTest,
      '[mutation-body:2] failed result classification settles its body before a late task',
      'passed',
    ),
  ]);
}

export async function moduleOwner() {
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

  const image = await adapter.image(
    'src/state.ts',
    Buffer.from(source),
    'module-state',
    '00000000-0000-4000-8000-000000000002',
  );

  const mutant = image.universe.mutants.find((row) => row.location.start.line === 1 && row.replacement === '""');

  if (!mutant) throw new Error('Module constant mutation is missing.');
  await adapter.withRoot(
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

      const baseline = await adapter.run(root, scenario, 'module-baseline', { exitCode: 0 });
      expect(adapter.outcome(baseline).outcome).toBe('passed');

      const positive = await adapter.run(root, scenario, 'module-consumption', {
        activeMutantId: mutant.local_id,
      });

      const positiveOutcome = adapter.outcome(positive);
      expect(
        confirmedRunnerOutcome(
          positive.exitCode,
          positiveOutcome.outcome,
          nativeMutationActivationHitCount(positive.events, mutant.local_id),
        ),
      ).toBe('killed');

      for (const hook of [false, true]) {
        const negative = await adapter.run(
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

        const outcome = adapter.outcome(negative);
        expect(nativeMutationActivationHitCount(negative.events, mutant.local_id)).toBe(0);
        expect(confirmedRunnerOutcome(negative.exitCode, outcome.outcome, 0)).toBe('unknown');
      }
    },
    true,
  );
}

export async function cli() {
  const source = Buffer.from("const allowed = true;\nconsole.log('child result');\nprocess.exit(allowed ? 0 : 17);\n");

  const image = await adapter.image('src/cli.ts', source, 'cli-activation', '00000000-0000-4000-8000-000000000003');

  const mutant = image.universe.mutants.find((row) => row.location.start.line === 1 && row.replacement === 'false');

  if (!mutant) throw new Error('CLI condition mutation is missing.');

  await adapter.withRoot(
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

      const baseline = await adapter.run(root, scenario("run('src/cli.ts', 0);"), 'cli-baseline', {
        exitCode: 0,
        nativeCliAssertion,
      });

      expect(adapter.outcome(baseline).outcome).toBe('passed');
      const positive = await adapter.run(root, scenario("run('src/cli.ts', 0);"), 'cli-positive', selected);
      const positiveHits = nativeMutationActivationHitCount(positive.events, mutant.local_id);
      expect(positiveHits).toBe(nativeCliAssertion ? 1 : 0);
      expect(adapter.outcome(positive).outcome).toBe('killed');

      for (const [name, commands] of [
        ['other-assertion', "run('src/cli.ts', 17); assert.fail('unrelated');"],
        ['caught-assertion', "try { run('src/cli.ts', 0); } catch {} assert.fail('later');"],
      ] as const) {
        const negative = await adapter.run(root, scenario(commands), name, selected);
        expect(nativeMutationActivationHitCount(negative.events, mutant.local_id)).toBe(0);
      }

      if (nativeCliAssertion) {
        const missing = await adapter.run(
          root,
          scenario("run('src/missing-frame.ts', 0);"),
          'cli-missing-frame',
          selected,
        );

        expect(missing.stderr).toContain('Mutation CLI activation frame has an invalid size.');
        expect(nativeMutationActivationHitCount(missing.events, mutant.local_id)).toBeUndefined();
        adapter.expectUnproven(missing);
      }
    },
    true,
  );
}

export async function selected() {
  const source = Buffer.from("export const flag = () => true;\nexport const schema = 'schema/v1';\n");

  const image = await adapter.image('src/flag.ts', source, 'activation-test', '00000000-0000-4000-8000-000000000001');

  const mutant = image.universe.mutants.find((row) => row.replacement === 'false');
  expect(mutant).toBeDefined();
  await adapter.withRoot(
    'vida-mutation-activation-',
    async (root) => {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'src/flag.ts'), image.files[0]!.content);
      const body = `import { test, expect } from 'bun:test';\nimport { flag } from '../src/flag.ts';\ntest('generated selected branch', () => { expect(flag()).toBe(true); expect(false).toBe(true); });\n`;

      const selected = await adapter.run(root, body, 'selected', {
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
      expect(adapter.outcome(selected).outcome).toBe('killed');
      expect(nativeMutationActivationHitCount(selected.events, mutant!.local_id)).toBeGreaterThan(0);
      expect(confirmedRunnerOutcome(selected.exitCode, 'killed', selectedHitCount)).toBe('killed');

      const initializationMutant = image.universe.mutants.find((row) => row.replacement === '""');

      if (!initializationMutant) throw new Error('Generated image has no schema initialization mutant.');

      await checkModuleInitialization(root, initializationMutant.local_id);
      await checkStaleActivation(root, mutant!.local_id);
      await checkAwaitedActivation(root, mutant!.local_id);
      await checkLateActivation(root, mutant!.local_id);
      await checkFailedClassification(root, mutant!.local_id);

      const foreign = await adapter.run(root, body, 'foreign', {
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
      expect(adapter.outcome(foreign).outcome).toBe('killed');
      expect(confirmedRunnerOutcome(foreign.exitCode, 'killed', foreignHitCount)).toBe('unknown');
      expect(() => nativeMutationActivationHitCount(foreign.events, mutant!.local_id)).toThrow(
        'foreign mutant activation',
      );
    },
    'Retained generated-image activation fixture: ',
  );
}
