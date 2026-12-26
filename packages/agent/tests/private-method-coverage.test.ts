import assert from 'node:assert/strict';
import { test } from 'bun:test';
import path from 'node:path';
import os from 'node:os';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { instrumentSource } from '../tooling/bun-coverage-evidence.ts';
import { functionInventory } from '../tooling/function-inventory.ts';
import { baselineFunctionEvidenceForSource } from '../tooling/coverage-math.ts';

const counterSchema = z.number().int().nonnegative();

const instrumentedCoverageSchema = z.object({
  path: z.string(),
  statementMap: z.record(z.string(), z.unknown()),
  fnMap: z.record(z.string(), z.unknown()),
  branchMap: z.record(z.string(), z.unknown()),
  s: z.record(z.string(), counterSchema),
  f: z.record(z.string(), counterSchema),
  b: z.record(z.string(), z.array(counterSchema)),
});

type FixtureMethodReceiver = Record<string, unknown> | Function;

type FixtureMethod<Return> = (this: FixtureMethodReceiver, ...args: unknown[]) => Return;

const isFixtureMethod = (value: unknown): boolean => value instanceof Function;

const runMethodSchema = z.custom<FixtureMethod<number>>(isFixtureMethod);
const laterMethodSchema = z.custom<FixtureMethod<Promise<number>>>(isFixtureMethod);
const itemsMethodSchema = z.custom<FixtureMethod<number[]>>(isFixtureMethod);
const twiceMethodSchema = z.custom<FixtureMethod<number>>(isFixtureMethod);
const hasMethodSchema = z.custom<FixtureMethod<boolean>>(isFixtureMethod);

function readCoverageEntry(file: string) {
  const registry: unknown = Object.getOwnPropertyDescriptor(globalThis, '__vidaAgentCoverage__')?.value;
  assert.ok(isRecord(registry));

  return instrumentedCoverageSchema.parse(registry[file]);
}

function removeCoverageEntry(file: string): void {
  const registry: unknown = Object.getOwnPropertyDescriptor(globalThis, '__vidaAgentCoverage__')?.value;

  if (isRecord(registry)) delete registry[file];
}

test('instrumentation exposes original function identities before counter insertion', () => {
  const source = 'class Box { #hidden() { return [1].map(value => value + 1); } run() { return this.#hidden(); } }';
  const expected = functionInventory(source, 'src/observed.ts');
  let observed: typeof expected | undefined;

  const result = instrumentSource('/tmp/vida-observed.ts', source, (ast) => {
    observed = functionInventory(source, 'src/observed.ts', ast);
  });

  assert.deepEqual(observed, expected);
  assert.equal(Object.keys(result.fileCoverage.fnMap).length, expected.length);
});

test('instrumentation preserves statement, function and branch counters at runtime', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-coverage-counter-target-'));
  const file = path.join(root, 'counter.ts');

  try {
    const source = 'export function choose(flag: boolean) { if (flag) return 1; return 0; }';
    const result = instrumentSource(file, source);
    assert.equal(Object.keys(result.fileCoverage.s).length, Object.keys(result.fileCoverage.statementMap).length);
    assert.equal(Object.keys(result.fileCoverage.f).length, Object.keys(result.fileCoverage.fnMap).length);
    assert.equal(Object.keys(result.fileCoverage.b).length, Object.keys(result.fileCoverage.branchMap).length);

    writeFileSync(file, result.code);

    const loaded = z
      .object({ choose: z.function({ input: [z.boolean()], output: z.number() }) })
      .parse(await import(pathToFileURL(file).href));

    assert.equal(loaded.choose(true), 1);
    assert.equal(loaded.choose(false), 0);
    const executed = readCoverageEntry(file);
    assert.deepEqual(Object.keys(executed.s), Object.keys(result.fileCoverage.s));
    assert.ok(Object.keys(executed.s).length > 0);
    assert.ok(Object.values(executed.s).every((count) => count > 0));
    assert.deepEqual(Object.keys(executed.f), Object.keys(result.fileCoverage.f));
    assert.deepEqual(Object.values(executed.f), [2]);
    assert.deepEqual(Object.keys(executed.b), Object.keys(result.fileCoverage.b));
    assert.deepEqual(Object.values(executed.b), [[1, 1]]);
  } finally {
    removeCoverageEntry(file);
    rmSync(root, { recursive: true, force: true });
  }
});

test('instrumentation rejects invalid syntax and previously instrumented Source without weakening subsequent maps', () => {
  const file = path.resolve('/tmp/vida-private-method-invalid.ts');
  assert.throws(() => instrumentSource(file, 'class C { #hidden( { }'));
  assert.throws(() => instrumentSource(file, 'return 1;'), /outside of function/u);
  const source = 'class C { #hidden() { return 1; } }';
  const result = instrumentSource(file, source);
  assert.throws(() => instrumentSource(file, result.code), /did not produce a fresh coverage map/u);
  assert.deepEqual(instrumentSource(file, source).fileCoverage, result.fileCoverage);
});

test('instrumentation preserves standard import attributes with the selected Babel parser', async () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-import-attributes-'));
  const file = path.join(root, 'attributes.ts');

  try {
    const source =
      'import data from "./data.json" with { type: "json" }; export function read() { return data.value; }';

    const result = instrumentSource(file, source);

    writeFileSync(path.join(root, 'data.json'), '{"value":42}');
    writeFileSync(file, result.code);

    const loaded = z
      .object({ read: z.function({ input: [], output: z.number() }) })
      .parse(await import(pathToFileURL(file).href));

    assert.equal(loaded.read(), 42);
    const executed = readCoverageEntry(file);
    assert.deepEqual(Object.values(executed.f), [1]);
    assert.equal(Object.keys(executed.fnMap).length, functionInventory(source, 'src/attributes.ts').length);
  } finally {
    removeCoverageEntry(file);
    rmSync(root, { recursive: true, force: true });
  }
});

test('private method instrumentation retains exact inventory and unexecuted function counters', async () => {
  const source = 'class Box { #called() { return 2; } #unused() { return 3; } run() { return this.#called(); } }';
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-private-method-'));
  const file = path.join(root, 'private.ts');

  try {
    const rows = functionInventory(source, 'src/private.ts');
    const result = instrumentSource(file, source);
    assert.equal(Object.keys(result.fileCoverage.fnMap).length, rows.length);

    writeFileSync(file, result.code + '; export const result = new Box().run();');
    const loaded = z.object({ result: z.number() }).parse(await import(pathToFileURL(file).href));
    assert.equal(loaded.result, 2);
    const executed = readCoverageEntry(file);
    const evidence = baselineFunctionEvidenceForSource('src/private.ts', rows, executed);
    assert.deepEqual(
      evidence.map((row) => row.coverage),
      [1, 0, 1],
    );
    assert.deepEqual(
      evidence.map((row) => row.identity),
      rows.map((row) => row.identity),
    );
  } finally {
    removeCoverageEntry(file);
    rmSync(root, { recursive: true, force: true });
  }
});

test('instrumentation preserves private brands, accessors, static, super, async and generator behavior', async () => {
  const source = [
    'class Base { offset() { return 4; } }',
    'class Box extends Base {',
    '  #state = 0;',
    '  #change<T extends number>(value: T) { this.#state += value; return super.offset() + this.#state; }',
    '  get #value() { return this.#state; }',
    '  set #value(value: number) { this.#state = value; }',
    '  static #twice(value: number) { return value * 2; }',
    '  async #later() { return await Promise.resolve(this.#value); }',
    '  *#items() { yield this.#value; yield this.#change(1); }',
    '  run() { this.#value = 2; return this.#change(3); }',
    '  later() { return this.#later(); }',
    '  items() { return [...this.#items()]; }',
    '  static twice(value: number) { return this.#twice(value); }',
    '  static has(value: object) { return #state in value; }',
    '}',
  ].join('\n');

  const root = mkdtempSync(path.join(os.tmpdir(), 'vida-private-semantics-'));
  const file = path.join(root, 'private.ts');

  try {
    const rows = functionInventory(source, 'src/private-semantics.ts');
    const result = instrumentSource(file, source);
    assert.equal(Object.keys(result.fileCoverage.fnMap).length, rows.length);

    writeFileSync(file, result.code + '; export const BoxType = Box;');

    const loaded = z.object({ BoxType: z.instanceof(Function) }).parse(await import(pathToFileURL(file).href));
    const Box = loaded.BoxType;
    const instance: unknown = Reflect.construct(Box, []);
    assert.ok(isRecord(instance));

    const methods = z
      .object({ run: runMethodSchema, later: laterMethodSchema, items: itemsMethodSchema })
      .parse(instance);

    const twice = twiceMethodSchema.parse(Object.getOwnPropertyDescriptor(Box, 'twice')?.value);
    const has = hasMethodSchema.parse(Object.getOwnPropertyDescriptor(Box, 'has')?.value);

    assert.equal(methods.run.call(instance), 9);
    assert.equal(await methods.later.call(instance), 5);
    assert.deepEqual(methods.items.call(instance), [5, 10]);
    assert.equal(twice.call(Box, 3), 6);
    assert.equal(has.call(Box, instance), true);
    assert.equal(has.call(Box, {}), false);
    assert.throws(() => methods.run.call({}), TypeError);
    const executed = readCoverageEntry(file);
    const evidence = baselineFunctionEvidenceForSource('src/private-semantics.ts', rows, executed);
    assert.equal(evidence.length, rows.length);
    assert.ok(evidence.every((row) => row.coverage === 1));
  } finally {
    removeCoverageEntry(file);
    rmSync(root, { recursive: true, force: true });
  }
});
