import { expect } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { expectRejection } from './expect-rejection.ts';
import { isNumberValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import * as adapter from './mutation-async-assertion-child.ts';

export const syntax = adapter.scenario('vida-mutation-typescript-syntax-', async (root) => {
  const child = await adapter.script(root, 'syntax')`import { test, expect } from 'bun:test';
const identity = <T>(value: T): T => value;
test('generic arrow and angle assertion', () => { expect(identity(<number>1)).toBe(2); });`;

  adapter.expectConfirmed(child, 'bun-expect', false);
});

export const asyncNode = adapter.scenario('vida-mutation-async-assertion-', async (root) => {
  const assertionRun = await adapter.script(
    root,
    'assertion',
  )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('async assertion failure', async () => { await assert.rejects(Promise.resolve('unchanged')); });\ntest('passing assert rejects', async () => { await assert.rejects(Promise.reject(new Error('expected'))); });\n`;

  expect(assertionRun.exitCode).toBe(1);
  adapter.expectConfirmed(assertionRun, 'node-assert');

  const matcherRun = await adapter.script(
    root,
    'matcher',
  )`import { test, expect } from 'bun:test';\ntest('async matcher failure', async () => { await expect(Promise.resolve(1)).resolves.toBe(2); });\n`;

  adapter.expectConfirmed(matcherRun, 'bun-expect', false);

  const runtimeRun = await adapter.script(
    root,
    'runtime',
  )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('passing assert rejects', async () => { await assert.rejects(Promise.reject(new Error('expected'))); });\ntest('unrelated runtime failure', async () => { throw new Error('runtime failure'); });\n`;

  expect(runtimeRun.exitCode).toBe(1);
  expect(runtimeRun.events).toMatchObject([adapter.bodyCause(2, null, false)]);
  expect(runtimeRun.events).toHaveLength(1);
  adapter.expectUnproven(runtimeRun);
});

export const direct = adapter.scenario('vida-mutation-node-assert-positive-', async (root) => {
  const child = await adapter.script(
    root,
    'node-positive',
  )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('direct node assertion failure', () => { assert.equal(1, 2); });\n`;

  expect(child.events).toMatchObject([{ kind: 'body', assertion_cause: true, assertion_source: 'node-assert' }]);
  expect(adapter.outcome(child).outcome).toBe('killed');
});

export const rows = adapter.scenario('vida-mutation-each-rows-', async (root) => {
  for (const [suffix, body] of [
    [
      'each-rows',
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest.each([[1], [2]])('row %i', value => { assert.equal(value, 0); });\n`,
    ],
    [
      'each-object-rows',
      `import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest.each([{ value: 1 }, { value: 2 }])('object row $value', ({ value }) => { assert.equal(value, 0); });\n`,
    ],
  ] as const) {
    const child = await adapter.run(root, body, suffix);
    expect(child.events).toMatchObject([
      adapter.bodyCause(1, 'node-assert', true),
      adapter.bodyCause(2, 'node-assert', true),
    ]);
    expect(adapter.outcome(child).outcome).toBe('killed');
  }
});

export const reused = adapter.scenario('vida-mutation-each-reused-registrar-', async (root) => {
  const child = await adapter.script(
    root,
    'each-reused-registrar',
  )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\nconst tupleRows = [[1, { row: 'tuple-1' }], [2, { row: 'tuple-2' }]] as const;\nconst tupleCases = test.each(tupleRows);\ntupleCases('tuple first %i', function (value, row) { if (arguments.length !== 2 || row !== tupleRows[value - 1]?.[1]) throw new Error('tuple callback arguments or object identity changed'); assert.equal(value, 0); });\ntupleCases('tuple second %i', function (value, row) { if (arguments.length !== 2 || row !== tupleRows[value - 1]?.[1]) throw new Error('tuple callback arguments or object identity changed'); assert.equal(value, 0); });\nconst objectRows = [{ value: 3 }, { value: 4 }];\nconst objectCases = test.each(objectRows);\nobjectCases('object first $value', function (row) { if (arguments.length !== 1 || (row !== objectRows[0] && row !== objectRows[1])) throw new Error('object callback arguments or identity changed'); assert.equal(row.value, 0); });\nobjectCases('object second $value', function (row) { if (arguments.length !== 1 || (row !== objectRows[0] && row !== objectRows[1])) throw new Error('object callback arguments or identity changed'); assert.equal(row.value, 0); });\n`;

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

  expect(adapter.outcome(child).outcome).toBe('killed');
});

export const retry = adapter.scenario('vida-mutation-retry-rows-', async (root) => {
  await expectRejection(
    adapter.script(
      root,
      'retry-rows',
    )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('retry assertion failure', () => { assert.equal(1, 2); }, { retry: 1 });\n`,
    /repeats a body ID/u,
  );
});

export const wrapped = adapter.scenario('vida-mutation-property-wrapper-', async (root) => {
  const fastCheck = import.meta.resolve('fast-check');

  const wrapped = await adapter.script(
    root,
    'wrapped-property',
  )`import { test, expect } from 'bun:test';\nimport fc from ${JSON.stringify(fastCheck)};\ntest('wrapped property assertion', () => { fc.assert(fc.property(fc.constant(1), value => { expect(value).toBe(2); }), { numRuns: 1, seed: 20261010, endOnFailure: true }); });\n`;

  expect(wrapped.events).toMatchObject([adapter.bodyCause(1, 'bun-expect', false)]);
  expect(wrapped.events).toHaveLength(1);
  adapter.expectUnproven(wrapped);

  const direct = await adapter.script(
    root,
    'direct-property',
  )`import { test, expect } from 'bun:test';\ntest('direct property assertion', () => { expect(1).toBe(2); });\n`;

  adapter.expectConfirmed(direct, 'bun-expect');
});

export const original = adapter.scenario('vida-mutation-original-property-[owned].', async (root) => {
  const fastCheck = import.meta.resolve('fast-check');
  const propertyHelper = fileURLToPath(new URL('./assert-property.ts', import.meta.url));

  const propertyBody = (parameters: { seed: number; numRuns: number; path?: string }): string =>
    `import { test, expect } from 'bun:test';\nimport fc from ${JSON.stringify(fastCheck)};\nimport { assertProperty } from ${JSON.stringify(propertyHelper)};\ntest('original property assertion', () => { assertProperty(fc.property(fc.integer({ min: 1, max: 8 }), value => { process.stderr.write('VIDA_PROPERTY_SAMPLE:' + value + '\\n'); expect(value).toBe(0); }), ${JSON.stringify(parameters)}); });\n`;

  const original = await adapter.run(root, propertyBody({ numRuns: 8, seed: 20261010 }), 'original-property');

  adapter.expectConfirmed(original, 'bun-expect');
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

  const replayed = await adapter.run(
    root,
    propertyBody({ numRuns: 8, seed: replay.seed, path: replay.path }),
    'replayed-property',
  );

  expect(replayed.stderr.split('\n').filter((line) => line.startsWith('VIDA_PROPERTY_SAMPLE:'))).toEqual([
    'VIDA_PROPERTY_SAMPLE:1',
  ]);
  adapter.expectConfirmed(replayed, 'bun-expect');
});
