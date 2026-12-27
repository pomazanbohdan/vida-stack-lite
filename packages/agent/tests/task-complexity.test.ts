import { expect, test } from 'bun:test';
import { architecture } from '../tooling/task-architecture.js';
import { stagedTaskProof } from '../tooling/task-proof.js';
import { snapshot } from './helpers/task-proof-fixture.ts';

const file = 'packages/agent/src/value.ts';

function body(cc: number) {
  return '{' + 'if (flag) return 1;'.repeat(cc - 1) + 'return 0;}';
}

function fn(cc: number, name = 'value') {
  return 'export function ' + name + '(flag: boolean)' + body(cc);
}

function compare(before: string, after: string) {
  const input = { ...snapshot({ [file]: after }, [file]), previousBlob: () => before };

  return architecture(input, [file], new Map([[file, 'abc']]), new Set()).complexity;
}

test('staged proof rejects a new function above ten before selecting tests', () => {
  for (const path of [file, 'packages/agent/bin/run.ts']) {
    expect(() => stagedTaskProof(snapshot({ [path]: fn(11) }, [path]))).toThrow(/exceeds 10: .*fn:value.*staged 11/u);
  }

  expect(compare('', fn(10))).toEqual([{ file, checked: 1, aboveTarget: 0, reduced: 0 }]);
});

test('a reduction tightens the next ceiling and cannot offset another function', () => {
  expect(compare(fn(14), fn(14))[0]?.aboveTarget).toBe(1);
  expect(compare(fn(14), fn(12))[0]?.reduced).toBe(1);
  expect(() => compare(fn(12), fn(13))).toThrow(/exceeds 12/u);
  expect(() => compare(fn(14), fn(8) + fn(11, 'other'))).toThrow(/exceeds 10: .*fn:other/u);
  expect(() => compare(fn(14), fn(12, 'renamed'))).toThrow(/exceeds 10/u);
});

test('inserting a callback cannot borrow a repeated callback budget', () => {
  const call = (cc: number) => 'run(() =>' + body(cc) + ');';
  const prior = call(14) + call(2);

  expect(compare(prior, '\n' + prior)[0]?.checked).toBe(2);
  expect(() => compare(prior, call(11) + prior)).toThrow(/ambiguous/u);
  expect(() => compare(call(14), call(12).replace('run', 'other'))).toThrow(/ambiguous/u);
  const method = (cc: number) => 'register({ handle()' + body(cc) + ' });';

  expect(() => compare(method(14) + method(2), method(11) + method(2))).toThrow(/ambiguous/u);
});
