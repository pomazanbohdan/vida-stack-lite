import { expect } from 'bun:test';
import { buildQueue, draftPatternProfiles } from '../../tooling/test-function-audit.js';
import { runFixture, runSourcesFixture, targetSource } from './test-function-audit-fixture.ts';

export const exportCases = {
  'erased default helper declarations cannot resolve as runtime exports'() {
    const report = runSourcesFixture(
      { 'src/subject.ts': 'export function target() {}' },
      {
        'helper.test.ts': `import { test } from 'bun:test'; import run from './helpers/run.js'; test('run', () => run());`,
      },
      undefined,
      { 'tests/helpers/run.ts': 'export default interface Run {}' },
    );

    expect(report.status).toBe('unknown');
    expect(report.diagnostics.some((issue) => issue.code === 'source-export-unresolved')).toBe(true);
    expect(buildQueue(report).every((job) => job.kind === 'blocked')).toBe(true);
  },

  'top-level exported function expressions retain exact inventoried links'() {
    const report = runFixture(
      `export const arrow = () => 1; const named = function inner() { return 2; }; export { named as renamed };`,
      {
        'values.test.ts': `import { test, expect } from 'bun:test'; import { arrow, renamed } from '../src/subject.js'; test('arrow', () => expect(arrow()).toBe(1)); test('renamed', () => expect(renamed()).toBe(2));`,
      },
    );

    expect(report.status).toBe('reported');
    expect(report.functions.map((row) => row.cases.map((item) => item.name))).toEqual([['arrow'], ['renamed']]);
  },

  'runtime value exports resolve without masquerading as function links'() {
    const report = runSourcesFixture(
      {
        'src/subject.ts': 'export const limit = 64; export function target() {}',
        'src/barrel.ts': `export { limit } from './subject.js';`,
      },
      {
        'values.test.ts': `import { test, expect } from 'bun:test'; import { limit } from '../src/barrel.js'; test('limit', () => expect(limit).toBe(64));`,
      },
    );

    expect(report.status).toBe('reported');
    expect(report.functions).toHaveLength(1);
    expect(report.functions[0]?.cases).toEqual([]);
    expect(report.functions[0]?.testStatus).toBe('no-direct-reference');
  },

  'local import re-exports preserve runtime identity and reject erased imported bindings'() {
    for (const typeOnly of [false, true]) {
      const report = runSourcesFixture(
        {
          'src/subject.ts': targetSource,
          'src/barrel.ts': `import ${typeOnly ? 'type ' : ''}{ target as local } from './subject.js'; export { local as run };`,
        },
        {
          'barrel.test.ts': `import { test, expect } from 'bun:test'; import { run } from '../src/barrel.js'; test('run', () => expect(run()).toBe(1));`,
        },
      );

      expect(report.status).toBe(typeOnly ? 'unknown' : 'reported');
      expect(report.functions[0]?.cases.map((item) => item.name)).toEqual(typeOnly ? [] : ['run']);
    }
  },
  'erased type imports, annotations, heritage and typeof queries do not imply runtime references'() {
    const report = runFixture('export function target() { return 1; } export interface Shape { n: number; }', {
      'types.test.ts': `import { test, expect } from 'bun:test';
import { target, Shape, type Shape as InlineShape } from '../src/subject.js';
import type * as Model from '../src/subject.js';
type Alias = typeof target;
interface Extended extends Shape {}
class Typed implements InlineShape { n = 1; }
const shape: Model.Shape = new Typed();
test('typed assertion', () => { const value: Shape = shape; expect(value.n).toBe(1); });`,
    });

    expect(report.status).toBe('reported');
    expect(report.diagnostics).toEqual([]);
    expect(report.functions[0]?.testStatus).toBe('no-direct-reference');
    expect(report.functions[0]?.cases).toEqual([]);
  },

  'runtime expressions inside TS wrappers retain direct static links and unresolved value diagnostics'() {
    const report = runFixture(targetSource, {
      'wrappers.test.ts': `import { test, expect } from 'bun:test';
import { target, missing } from '../src/subject.js';
test('wrapped call', () => { expect((target as () => number)()).toBe(1); expect(target<number>()).toBe(1); expect(target() satisfies number).toBe(1); });
test('missing wrapped call', () => { expect((missing as () => number)()).toBe(1); });`,
    });

    expect(report.status).toBe('unknown');
    expect(report.diagnostics.some((issue) => issue.message.includes(':missing.'))).toBe(true);
    expect(report.functions[0]?.cases.map((item) => item.name)).toEqual(['wrapped call']);
  },

  'TSX tests with JSX retain static source links without executing JSX'() {
    const report = runSourcesFixture(
      {
        'src/subject.ts': targetSource,
      },
      {
        'subject.test.tsx': `import { test, expect } from 'bun:test';
import { target } from '../src/subject.js';
test('direct source reference', () => { const view = <section />; void view; expect(target()).toBe(1); });`,
      },
    );

    expect(report.status).toBe('reported');
    expect(report.diagnostics).toEqual([]);
    expect(report.functions).toHaveLength(1);
    expect(report.functions[0]).toMatchObject({
      name: 'fn:target',
      testStatus: 'present',
      cases: [{ file: 'tests/subject.test.tsx', name: 'direct source reference' }],
      evidence: 'direct-import-call',
    });
    // This audit establishes a static test link only; it never runs the JSX or target.
    expect(report.analysis).toMatchObject({ sourceAstParses: 1, sourceInventoryCalls: 1, testParserCalls: 1 });
  },

  'plain TypeScript keeps generic arrows and assertions while JSX remains invalid in .ts'() {
    const valid = runSourcesFixture(
      { 'src/subject.ts': 'export const identity = <T>(value: T): T => <T>value;' },
      {
        'subject.test.ts': `import { test, expect } from 'bun:test';
import { identity } from '../src/subject.js';
test('generic identity', () => expect(identity<number>(1)).toBe(1));`,
      },
    );

    expect(valid.status).toBe('reported');
    expect(valid.diagnostics).toEqual([]);
    expect(valid.functions[0]).toMatchObject({ name: 'binding:identity', testStatus: 'present' });

    const jsxInTs = runSourcesFixture({ 'src/subject.ts': 'export const Subject = () => <button />;' }, {});
    expect(jsxInTs.status).toBe('unknown');
    expect(jsxInTs.diagnostics.some((issue) => issue.code === 'source-parse' && issue.file === 'src/subject.ts')).toBe(
      true,
    );
  },

  'type-only imported bindings used as runtime values cannot establish direct test links'() {
    const report = runFixture(targetSource, {
      'invalid-runtime.test.ts': `import { test, expect } from 'bun:test';
import type { target as erased } from '../src/subject.js';
test('invalid runtime use', () => { expect(erased()).toBe(1); });`,
    });

    expect(report.status).toBe('unknown');
    expect(report.diagnostics.some((issue) => issue.code === 'source-export-unresolved')).toBe(true);
    expect(report.functions[0]?.cases).toEqual([]);
  },

  'links a direct source call inside a Bun throw assertion as static evidence'() {
    const report = runFixture('export function target() { throw new Error("denied"); }', {
      'throw.test.ts': `import { test, expect } from 'bun:test'; import { target } from '../src/subject.js'; test('denies', () => { expect(() => target()).toThrow('denied'); });`,
    });

    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.cases.map(({ name }) => name)).toEqual(['denies']);
    expect(report.functions[0]?.evidence).toBe('direct-import-call');
    expect(report.cases[0]?.assertion).toBe(true);
    expect(report.analysis).toMatchObject({ sourceAstParses: 1, sourceInventoryCalls: 1, testParserCalls: 1 });
  },

  'links direct calls through Bun toThrowError and its modifiers only'() {
    const report = runFixture('export function target() { throw new Error("denied"); }', {
      'throw-error.test.ts': `import { test, expect as check } from 'bun:test';
import { target } from '../src/subject.js';
test('plain alias matcher', () => { check(() => target()).toThrowError('denied'); });
test('modified alias matcher', () => { check(() => target()).not.toThrowError('other'); });
test('unknown matcher', () => { check(() => target()).toInvent(); });
test('function reference', () => { const invoke = () => target(); check(invoke).toThrowError(); });
test('shadowed expect', () => { const check = (callback: () => unknown) => ({ toThrowError() {} }); check(() => target()).toThrowError(); });`,
    });

    expect(report.functions[0]?.cases.map(({ name }) => name)).toEqual([
      'plain alias matcher',
      'modified alias matcher',
    ]);
    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.evidence).toBe('direct-import-call');

    for (const name of ['plain alias matcher', 'modified alias matcher'])
      expect(report.cases.find((item) => item.name === name)?.assertion).toBe(true);
  },

  'tracks static assertion and scenario eligibility from built-in matcher calls'() {
    const report = runFixture(
      'export function target() { return 1; }\nexport async function resolved() { return 1; }\nexport async function rejected() { throw new Error("denied"); }',
      {
        'assertions.test.ts': `import { test, expect as check, expectTypeOf } from 'bun:test';
import assert from 'node:assert/strict';
import { target, resolved, rejected } from '../src/subject.ts';
test('bare expectation', () => { check(target()); });
test('not matcher', () => { check(target()).not.toBe(2); });
test('unregistered matcher', () => { check(target()).toInvent(); });
test('resolves matcher', async () => { await check(resolved()).resolves.toBe(1); });
test('rejects matcher', async () => { await check(rejected()).rejects.toThrow('denied'); });
test('type-only expectation', () => { expectTypeOf(target()).toBeNumber(); });
test('direct Node assertion', () => { assert.equal(target(), 1); });
test('shadowed expectation alias', () => { const check = (value: number) => value; check(target()); });`,
      },
    );

    const assertions = new Map(report.cases.map(({ name, assertion }) => [name, assertion]));
    expect(assertions).toEqual(
      new Map([
        ['bare expectation', false],
        ['not matcher', true],
        ['unregistered matcher', false],
        ['resolves matcher', true],
        ['rejects matcher', true],
        ['type-only expectation', false],
        ['direct Node assertion', true],
        ['shadowed expectation alias', false],
      ]),
    );
    const draft = draftPatternProfiles(report);
    const targetDraft = draft.functions.find(({ identity }) => identity.endsWith('#fn:target#0'));
    expect(targetDraft?.cases.map(({ name }) => name)).toEqual(['not matcher', 'direct Node assertion']);
    expect(draft.scenarios.map(({ id }) => id)).toHaveLength(4);
    expect(draft.profiles[0]?.patterns).toEqual({});
  },

  'recognizes a directly called named Node strict assertion'() {
    const report = runFixture(targetSource, {
      'strict.test.ts': `import { test } from 'bun:test';
import { strict as check } from 'node:assert';
import { target } from '../src/subject.ts';
test('named strict assertion', () => { check(target()); });`,
    });

    expect(report.cases[0]?.assertion).toBe(true);
    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.cases.map(({ name }) => name)).toEqual(['named strict assertion']);
  },

  'keeps shadowed, foreign, indirect and property callbacks outside direct throw links'() {
    const examples = [
      { body: `const expect = () => ({ toThrow() {} }); expect(() => target()).toThrow();`, assertion: false },
      // Node strict checks that the callback object is truthy; it does not invoke target inside that callback.
      { body: `foreign(() => target());`, assertion: true },
      { body: `const invoke = () => target(); expect(invoke).toThrow();`, assertion: true },
      { body: `fc.property(() => { expect(target()).toBe(1); });`, assertion: false },
    ];

    for (const example of examples) {
      const report = runFixture(targetSource, {
        'callback.test.ts': `import { test, expect } from 'bun:test'; import { strict as foreign } from 'node:assert'; import * as fc from 'fast-check'; import { target } from '../src/subject.js'; test('callback', () => { ${example.body} });`,
      });

      expect(report.functions[0]?.testStatus).toBe('unresolved');
      expect(report.functions[0]?.cases).toEqual([]);
      expect(report.cases[0]?.assertion).toBe(example.assertion);
    }
  },
};
