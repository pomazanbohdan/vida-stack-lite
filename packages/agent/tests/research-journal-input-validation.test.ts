import { expect, test } from 'bun:test';
import {
  asRecord,
  contextValue,
  digest,
  hasErrorCode,
  MAX_JSON_BYTES,
  parseResearchJson,
  scalarText,
  type ActivationContextInput,
} from '../src/research-journal-contract.ts';

test('research JSON checks byte size before parsing and preserves record errors', () => {
  const atLimit = '{"ї":1}' + ' '.repeat(MAX_JSON_BYTES - 8);
  expect(parseResearchJson(atLimit, 'row')).toEqual({ ї: 1 });
  expect(() => parseResearchJson(atLimit + ' ', 'row')).toThrow('invalid JSON source: row');
  expect(() => parseResearchJson('[]'.padEnd(MAX_JSON_BYTES + 1), 'row')).toThrow('invalid JSON source: row');
  expect(() => parseResearchJson('{', 'row')).toThrow('invalid JSON source: row');
  expect(() => parseResearchJson('[]', 'row')).toThrow('row must be a plain object');
});

test('asRecord refuses values that are not plain canonical JSON objects', () => {
  for (const value of [null, undefined, 'text', 7, [1], new Date(0)])
    expect(() => asRecord(value, 'row')).toThrow('row must be a plain object');

  expect(() => asRecord({ a: undefined }, 'row')).toThrow('non-JSON value');
  expect(() => digest({ a: () => 1 })).toThrow('non-canonical JSON value at $.a');
});

test('activation context refuses non-text fields and unsafe source bindings', () => {
  const refused: readonly (readonly [ActivationContextInput, string])[] = [
    [{ lane: 7 }, 'activation lane must be a string'],
    [{ phase: 1, lifecycle_phase: 2 }, 'activation phase aliases conflict'],
    [{ source_bindings: { br_id: ['BR-1', 7] } }, 'activation source binding br_id[1] is unsafe'],
    [{ source_bindings: { br_id: 'token' } }, 'activation source binding br_id is unsafe'],
  ];

  for (const [input, message] of refused) expect(() => contextValue(input)).toThrow(message);
});

test('activation context drops source bindings that are not a record of text', () => {
  for (const source_bindings of [null, 'br', ['br'], { br_id: 7 }, { other: 'kept-out' }])
    expect(contextValue({ source_bindings }).source_bindings).toEqual({});

  expect(contextValue({ source_bindings: { br_id: ['BR-1'], other: 'kept-out' } }).source_bindings).toStrictEqual({
    br_id: ['BR-1'],
  });
  expect(scalarText({ phase: 'plan' })).toBeNull();
  expect(scalarText(3)).toBe('3');
});

test('hasErrorCode matches only a missing-file code on an object or function', () => {
  expect(hasErrorCode(Object.assign(new Error('x'), { code: 'ENOENT' }))).toBe(true);
  expect(hasErrorCode(Object.assign(() => 1, { code: 'ENOENT' }))).toBe(true);

  for (const value of [null, undefined, 'ENOENT', 7, {}, { code: 'EEXIST' }]) expect(hasErrorCode(value)).toBe(false);
});
