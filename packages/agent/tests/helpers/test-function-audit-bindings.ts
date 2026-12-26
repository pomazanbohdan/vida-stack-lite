import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect } from 'bun:test';
import { parse } from '@babel/parser';
import { auditSources, buildQueue } from '../../tooling/test-function-audit.js';
import { functionInventory } from '../../tooling/function-inventory.ts';
import { runFixture, runSourcesFixture, withAuditRoot, targetSource } from './test-function-audit-fixture.ts';

function auditBinding(file: string, body: string) {
  return runFixture(targetSource, {
    [file]: `import { test, expect } from 'bun:test';
import { target } from '../src/subject.js';
${body}`,
  });
}

export const bindingCases = {
  'resolves default export and default import as an exact direct function call'() {
    const report = runFixture('export default function target(value: number) { return value + 1; }', {
      'default.test.mjs': `import { test, expect } from 'bun:test';\nimport run from '../src/subject.ts'; test('default export', () => { expect(run(1)).toBe(2); });`,
    });

    expect(report.functions).toHaveLength(1);
    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.cases[0]?.name).toBe('default export');
  },

  'resolves class identity separately from methods and links only explicit construction'() {
    const report = runSourcesFixture(
      {
        'src/subject.ts': `export class Subject { constructor() {} run() { return 1; } other() { return 2; } } export class Empty {}`,
        'src/barrel.ts': `export { Subject as Renamed, Empty } from './subject.js';`,
      },
      {
        'class.test.ts': `import { test, expect } from 'bun:test'; import { Renamed as Local, Empty } from '../src/barrel.js';
test('constructs explicit', () => { expect(new Local()).toBeInstanceOf(Local); });
test('constructs implicit', () => { expect(new Empty()).toBeInstanceOf(Empty); });`,
      },
    );

    expect(report.status).toBe('reported');
    expect(report.diagnostics).toEqual([]);
    const constructor = report.functions.find((row) => row.name === 'method:constructor');
    expect(constructor?.cases.map((item) => item.name)).toEqual(['constructs explicit']);
    expect(constructor?.testStatus).toBe('present');

    for (const name of ['run', 'other']) {
      const method = report.functions.find((row) => row.name === `method:${name}`);
      expect(method?.cases).toEqual([]);
      expect(method?.testStatus).toBe('unresolved');
    }

    expect(report.functions).toHaveLength(3);
  },

  'runtime TypeScript enum and namespace bindings shadow imports in their lexical scopes'() {
    const report = runFixture(targetSource, {
      'runtime-shadow.test.ts': `import { test, expect } from 'bun:test'; import { target } from '../src/subject.js';
test('enum shadow', () => { enum target { Value = 1 }; expect(target.Value).toBe(1); });
test('namespace shadow', () => { namespace target { export const Value = 1; } expect(target.Value).toBe(1); });`,
    });

    expect(report.functions[0]?.testStatus).toBe('no-direct-reference');
    expect(report.functions[0]?.cases).toEqual([]);

    const independent = runFixture(targetSource, {
      'runtime-expression.test.ts': `import { test, expect } from 'bun:test'; import { target } from '../src/subject.js';
test('enum initializer', () => { enum Local { Value = target() }; expect(Local.Value).toBe(1); });
test('unshadowed', () => { expect(target()).toBe(1); });`,
    });

    expect(independent.functions[0]?.cases.map((item) => item.name)).toEqual(['enum initializer', 'unshadowed']);
  },

  'type-only barrel exports cannot establish runtime function or constructor links'() {
    const report = runSourcesFixture(
      {
        'src/subject.ts': 'export function target() { return 1; } export class Subject { constructor() {} }',
        'src/barrel.ts': `export type { target, Subject } from './subject.js';`,
      },
      {
        'invalid-export.test.ts': `import { test, expect } from 'bun:test'; import { target, Subject } from '../src/barrel.js'; test('invalid', () => { expect(target()).toBe(1); expect(new Subject()).toBeTruthy(); });`,
      },
    );

    expect(report.status).toBe('unknown');
    expect(report.functions.every((row) => row.cases.length === 0)).toBe(true);
  },

  'default and namespace constructors retain exact rows while deferred and ambiguous construction stays unresolved'() {
    const report = runSourcesFixture(
      {
        'src/subject.ts': 'export default class { constructor() {} } export class Named { constructor() {} run() {} }',
      },
      {
        'construct.test.ts': `import { test, expect } from 'bun:test'; import Default, * as Models from '../src/subject.js';
test('default', () => { expect(new Default()).toBeTruthy(); });
test('namespace', () => { expect(new Models.Named()).toBeTruthy(); });
test('deferred', () => { const build = () => new Models.Named(); expect(build).toBeFunction(); });`,
      },
    );

    expect(report.status).toBe('reported');
    expect(
      report.functions
        .filter((row) => row.name === 'method:constructor')
        .map((row) => row.cases.map((item) => item.name)),
    ).toEqual([['default'], ['namespace']]);

    const ambiguous = runSourcesFixture(
      {
        'src/a.ts': 'export class Subject { constructor() {} }',
        'src/b.ts': 'export class Subject { constructor() {} }',
        'src/barrel.ts': `export * from './a.js'; export * from './b.js';`,
      },
      {
        'ambiguous.test.ts': `import { test, expect } from 'bun:test'; import { Subject } from '../src/barrel.js'; test('ambiguous', () => { expect(new Subject()).toBeTruthy(); });`,
      },
    );

    expect(ambiguous.status).toBe('unknown');
    expect(ambiguous.functions.every((row) => row.cases.length === 0)).toBe(true);
  },

  'keeps imported class public methods unresolved without call-flow proof'() {
    const report = runFixture('export class Subject { run() { return 1; } }', {
      'class.test.mjs': `import { test, expect } from 'bun:test';\nimport { Subject } from '../src/subject.ts'; test('class method', () => { expect(new Subject().run()).toBe(1); });`,
    });

    const method = report.functions.find((row) => row.identity.includes('class:Subject/method:run#'));
    expect(method?.testStatus).toBe('unresolved');
    expect(method?.evidence).toBe('unresolved-private-or-indirect');
    expect(buildQueue(report).find((job) => job.functions.some((row) => row.identity === method?.identity))?.kind).toBe(
      'review',
    );
  },

  'uses lexical bindings for destructured callback shadows without hiding a different scope'() {
    const report = runFixture(targetSource, {
      'shadow.test.mjs': `import { test as caseTest, expect as check } from 'bun:test';\nimport { target } from '../src/subject.ts'; function unrelated(caseTest, check) { caseTest('ignored', () => check(target())); } caseTest('shadowed parameter', ({ target }) => { check(target()).toBe(1); });`,
    });

    expect(report.functions[0]?.testStatus).toBe('unresolved');

    const unrelated = runFixture(targetSource, {
      'shadow.test.mjs': `import { test as caseTest, expect as check } from 'bun:test';\nimport { target } from '../src/subject.ts'; function unrelated(caseTest, check) { caseTest('ignored', () => check(target())); } caseTest('real case', () => { check(target()).toBe(1); });`,
    });

    expect(unrelated.functions[0]?.testStatus).toBe('present');
  },

  'lexical shadows stay inside their block, loop and catch environments'() {
    const report = auditBinding(
      'lexical.test.ts',
      `test('block', () => { expect(target()).toBe(1); { const target = () => 2; const expect = () => ({ toBe() {} }); expect(target()).toBe(2); } expect(target()).toBe(1); });
test('loop', () => { for (let target of [() => 2]) { target(); } expect(target()).toBe(1); });
test('catch', () => { try { throw 2; } catch (target) { const expect = () => ({ toBe() {} }); expect(target).toBe(2); } expect(target()).toBe(1); });
{ const target = () => 2; const test = (name, callback) => callback(); test('local test', () => target()); }
test('outside block', () => { expect(target()).toBe(1); });`,
    );

    expect(report.functions[0]?.cases.map(({ name }) => name)).toEqual(['block', 'loop', 'catch', 'outside block']);
    expect(report.cases.map(({ name, assertion }) => ({ name, assertion }))).toEqual(
      ['block', 'loop', 'catch', 'outside block'].map((name) => ({ name, assertion: true })),
    );
    expect(report.analysis).toMatchObject({ sourceAstParses: 1, sourceInventoryCalls: 1, testParserCalls: 1 });
  },

  'lexical shadows inherited by nested cases cannot produce imported calls or assertions'() {
    const report = auditBinding(
      'inherited.test.ts',
      `function outer(target, expect) { test('inherited shadow', () => { expect(target()).toBe(1); }); }
test('block var', () => { { var target = () => 2; } expect(target()).toBe(2); });`,
    );

    expect(report.functions[0]?.testStatus).toBe('no-direct-reference');
    expect(report.functions[0]?.cases).toEqual([]);
    expect(report.cases.map(({ name, assertion }) => ({ name, assertion }))).toEqual([
      { name: 'inherited shadow', assertion: false },
      { name: 'block var', assertion: true },
    ]);
  },

  'lexical declarations do not hide switch discriminants or destructuring references'() {
    const report = auditBinding(
      'environments.test.ts',
      `test('switch discriminant', () => { switch (expect(target()).toBe(1)) { case 1: let expect; let target; } });
test('destructuring initializer', () => { const { [target()]: value = target(), target: local } = {}; expect(target()).toBe(1); });
test('default callback parameter', (value = target()) => { var target = () => 2; expect(value).toBe(1); });`,
    );

    expect(report.functions[0]?.cases.map(({ name }) => name)).toEqual([
      'switch discriminant',
      'destructuring initializer',
      'default callback parameter',
    ]);
    expect(report.cases.every(({ assertion }) => assertion)).toBe(true);
  },

  'lexical self names and method parameters hide imports only in their own environments'() {
    const report = auditBinding(
      'self.test.ts',
      `const named = function target() { test('named self', () => { expect(target()).toBe(1); }); };
const methods = { method(target, expect) { test('method shadows', () => { expect(target()).toBe(1); }); } };
class Subject { #method(target, expect) { test('private method shadows', () => { expect(target()).toBe(1); }); } }
const Derived = class target extends target { method() { test('class self', () => { expect(target()).toBe(1); }); } };
test('outside self names', () => { expect(target()).toBe(1); });`,
    );

    expect(report.functions[0]?.cases.map(({ name }) => name)).toEqual(['outside self names']);
    expect(report.cases.find(({ name }) => name === 'method shadows')?.assertion).toBe(false);
    expect(report.cases.find(({ name }) => name === 'private method shadows')?.assertion).toBe(false);
    expect(report.cases.find(({ name }) => name === 'outside self names')?.assertion).toBe(true);
  },

  'uses one Source AST per inventory and export index across many tests'() {
    withAuditRoot('multiple-', 'package', (root) => {
      writeFileSync(path.join(root, 'src', 'one.ts'), targetSource);
      writeFileSync(path.join(root, 'src', 'two.ts'), 'export function other() { return 3; }');

      for (const name of ['one', 'two', 'three'])
        writeFileSync(
          path.join(root, 'tests', `${name}.test.mjs`),
          `import { test, expect } from 'bun:test';\nimport { target } from '../src/one.ts'; test('${name}', () => { expect(target()).toBe(1); });`,
        );

      const report = auditSources({
        root,
        sourcePaths: ['src/one.ts', 'src/two.ts'],
        testPaths: ['tests/one.test.mjs', 'tests/two.test.mjs', 'tests/three.test.mjs'],
      });

      expect(report.status).toBe('reported');
      expect(report.analysis).toEqual({
        sourceInventoryCalls: 2,
        sourceAstParses: 2,
        sourceHashes: 2,
        testParserCalls: 3,
        testHashes: 3,
        resolutionAstParses: 0,
        resolutionHashes: 0,
      });
    });
  },

  'preserves two-argument inventory identities and complexity when reusing a parsed AST'() {
    const source = `export class Outer {
      run(value: boolean) { if (value && (false || true)) return 1; return 0; }
      inner = class Inner { compute(value: boolean) { return value ?? false; } };
    }
    export const nested = (value: number) => value > 0 ? value : -value;`;

    const parsed = parse(source, { sourceType: 'module', plugins: ['typescript'] });
    const expected = functionInventory(source, 'src/parity.ts');
    const actual = functionInventory(source, 'src/parity.ts', parsed);
    expect(actual.map(({ identity, complexity }) => ({ identity, complexity }))).toEqual(
      expected.map(({ identity, complexity }) => ({ identity, complexity })),
    );
  },

  'ignores skipped cases and fails closed for malformed test files'() {
    const report = runFixture(targetSource, {
      'skip.test.mjs': `import { test, expect } from 'bun:test';\nimport { target } from '../src/subject.ts'; test.skip('target', () => target());`,
      'broken.test.mjs': `import { test } from 'bun:test'; test('broken', () => {`,
    });

    expect(report.functions[0]?.testStatus).toBe('unresolved');
    expect(report.diagnostics.some((entry) => entry.file === 'tests/broken.test.mjs')).toBe(true);
    expect(report.status).toBe('unknown');
  },

  'leaves duplicate same-name Source exports unresolved'() {
    const report = runFixture(
      'function first() { return 1; } function second() { return 2; } export { first as target, second as target };',
      {
        'target.test.mjs': `import { test, expect } from 'bun:test';\nimport { target } from '../src/subject.ts'; test('ambiguous target', () => { expect(target()).toBe(1); });`,
      },
    );

    expect(report.functions.filter((row) => row.name === 'fn:first' || row.name === 'fn:second')).toHaveLength(2);
    expect(report.functions.every((row) => row.testStatus === 'unresolved')).toBe(true);
    expect(report.status).toBe('unknown');
    const queue = buildQueue(report);
    expect(queue.length).toBeGreaterThan(0);
    expect(queue.every((job) => job.kind === 'blocked')).toBe(true);
  },

  'reports zero and one boundaries as labels, not semantic pattern proof'() {
    const report = runFixture('export function target(value: number) { return value; }', {
      'target.test.mjs': `import { test, expect } from 'bun:test';\nimport { target } from '../src/subject.ts'; test('target zero one boundary', () => { expect(target(0)).toBe(0); expect(target(1)).toBe(1); });`,
    });

    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.patterns.status).toBe('unreviewed');
    expect(report.functions[0]?.patterns.present).toEqual([]);
  },
};
