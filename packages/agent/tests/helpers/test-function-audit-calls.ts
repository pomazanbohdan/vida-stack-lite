import { expect } from 'bun:test';
import {
  buildQueue,
  configurationDigest,
  configurationFiles,
  testRegistrationSites,
} from '../../tooling/test-function-audit.js';
import { runFixture, runSourcesFixture, targetSource } from './test-function-audit-fixture.ts';

function checkNamespaceCases(setups: string[], name: string, linked: boolean) {
  const sources: Record<string, string> = {};
  const tests: Record<string, string> = {};

  // Separate modules keep each write, shadow and mock local to its own target.
  for (const [index, setup] of setups.entries()) {
    sources[`src/subject-${index}.ts`] = targetSource;
    const body = setup.replaceAll('../src/subject.', `../src/subject-${index}.`);
    tests[`dynamic-${index}.test.ts`] = `import { test, expect } from 'bun:test'; ${body}
   test('${name}', () => expect(subject.target()).toBe(1));`;
  }

  const report = runSourcesFixture(sources, tests);
  expect(report.analysis.testParserCalls).toBe(setups.length);

  for (const [index, setup] of setups.entries()) {
    const file = `tests/dynamic-${index}.test.ts`;
    const row = report.functions.find((entry) => entry.file === `src/subject-${index}.ts`);
    expect(row, setup).toBeDefined();
    expect(
      report.cases.some((item) => item.file === file && item.name === name),
      setup,
    ).toBe(true);

    if (linked) expect(row?.testStatus, setup).toBe('present');
    else expect(row?.testStatus, setup).not.toBe('present');
    expect(row?.cases, setup).toEqual(linked ? [{ file, name }] : []);
  }
}

export const callCases = {
  'binds native inventory implementation and type changes to the configuration digest'() {
    expect(configurationFiles).toContain('tooling/function-inventory.ts');
    expect(configurationFiles).toContain('tooling/babel-syntax.ts');
    expect(configurationFiles).toContain('node_modules/bun-types/test.d.ts');

    const digest = (implementation: string, types: string, syntax: string) =>
      configurationDigest(['src/subject.ts'], ['tests/subject.test.mjs'], {
        'tooling/function-inventory.ts': implementation.repeat(64),
        'node_modules/bun-types/test.d.ts': types.repeat(64),
        'tooling/babel-syntax.ts': syntax.repeat(64),
      });

    const baseline = digest('a', 'b', 'f');
    expect(digest('c', 'b', 'f')).not.toBe(baseline);
    expect(digest('a', 'e', 'f')).not.toBe(baseline);
    expect(digest('a', 'b', 'd')).not.toBe(baseline);
  },

  'binds direct calls to named cases and does not count comments or matching strings'() {
    const report = runFixture(
      'export function target(x: number) { return x + 1; }\nexport function untouched() { return 0; }',
      {
        'subject.test.mjs': `import { test, expect } from 'bun:test';\nimport { target as increment } from '../src/subject.ts';\ntest('target works', () => { expect(increment(1)).toBe(2); });\n// target();\nconst note = 'untouched';`,
      },
    );

    expect(report.functions.find((row) => row.identity.endsWith('#fn:target#0'))?.testStatus).toBe('present');
    expect(report.functions.find((row) => row.identity.endsWith('#fn:untouched#0'))?.testStatus).toBe(
      'no-direct-reference',
    );
    expect(report.functions.find((row) => row.identity.endsWith('#fn:target#0'))?.cases[0]?.name).toBe('target works');
  },

  'resolves NodeNext .js imports through named and star TypeScript reexports'() {
    const report = runSourcesFixture(
      {
        'src/index.ts': `export { publicTarget as target } from './public-api.js';`,
        'src/public-api.ts': `export * from './subject.js';`,
        'src/subject.ts': `export function publicTarget() { return 1; }`,
      },
      {
        'target.test.mjs': `import { test, expect } from 'bun:test';\nimport { target } from '../src/index.js'; test('through index', () => { expect(target()).toBe(1); });`,
      },
    );

    expect(report.status).toBe('reported');
    expect(report.functions.find((row) => row.name === 'fn:publicTarget')?.cases[0]?.name).toBe('through index');
  },

  'reports cyclic or unresolved export edges as UNKNOWN instead of no-reference evidence'() {
    const report = runSourcesFixture(
      {
        'src/index.ts': `export * from './cycle.js';`,
        'src/cycle.ts': `export * from './index.js';`,
        'src/subject.ts': `export function target() { return 1; }`,
      },
      {
        'target.test.mjs': `import { test } from 'bun:test';\nimport { target } from '../src/index.js'; test('cyclic export', () => { target(); });`,
      },
    );

    expect(report.status).toBe('unknown');
    expect(report.diagnostics.some((entry) => entry.code === 'source-export-unresolved')).toBe(true);
  },

  'does not promote imported-but-uncalled, locally shadowed, or indirect callback functions'() {
    const report = runFixture('export function target() { return 1; }\nexport function callback() { return 2; }', {
      'indirect.test.mjs': `import { test, expect } from 'bun:test';\nimport { target, callback } from '../src/subject.ts';\ntest('misleading target callback', () => { const target = () => 1; expect(target()).toBe(1); const cb = callback; expect(cb).toBeDefined(); });`,
    });

    expect(report.functions.find((row) => row.identity.endsWith('#fn:target#0'))?.testStatus).toBe(
      'no-direct-reference',
    );
    expect(report.functions.find((row) => row.identity.endsWith('#fn:callback#0'))?.testStatus).toBe('unresolved');
    expect(
      buildQueue(report).find((job) => job.functions.some((row) => row.identity.endsWith('#fn:callback#0')))?.kind,
    ).toBe('review');
  },

  'keeps private callbacks unresolved for discovery instead of proposing cosmetic tests'() {
    const report = runFixture('export function build() { return (value: number) => value + 1; }', {
      'build.test.mjs': `import { test, expect } from 'bun:test';\nimport { build } from '../src/subject.ts'; test('build returns a callback', () => { expect(build()(1)).toBe(2); });`,
    });

    const callback = report.functions.find((row) => row.identity.includes('/closure:'));
    expect(callback?.testStatus).toBe('unresolved');
    expect(
      buildQueue(report).find((job) => job.functions.some((entry) => entry.identity === callback?.identity))?.kind,
    ).toBe('review');
  },

  'requires actual Bun test and assertion imports, including aliases and namespaces'() {
    const aliased = runFixture(targetSource, {
      'alias.test.mjs': `import { test as caseTest, expect as check } from 'bun:test';\nimport { target as run } from '../src/subject.ts'; caseTest('alias works', () => { check(run()).toBe(1); });`,
    });

    expect(aliased.functions[0]?.testStatus).toBe('present');

    const namespaced = runFixture(targetSource, {
      'namespace.test.mjs': `import * as bun from 'bun:test';\nimport * as subject from '../src/subject.ts'; bun.test('namespace works', () => { bun.expect(subject.target()).toBe(1); });`,
    });

    expect(namespaced.functions[0]?.testStatus).toBe('present');

    const fake = runFixture(targetSource, {
      'fake.test.mjs': `import { target } from '../src/subject.ts'; function test(_name, callback) { callback(); } function expect(value) { return { toBe: () => value }; } test('fake target', () => { expect(target()).toBe(1); });`,
    });

    expect(fake.functions[0]?.testStatus).toBe('unresolved');

    function titles(body: string) {
      const source = `import { test as run } from 'bun:test';\n${body}`;

      return testRegistrationSites(source, 'wrapper.test.ts').map(({ title_start, title_end }) =>
        source.slice(title_start, title_end),
      );
    }

    const wrapper = `function check(name, action) {
      if (paired) return;
      return run(name, () => { current = name; action(); });
    }`;

    expect(
      titles(`check("first", fn); ${wrapper}
      function shadow(check) { check = other; check("hidden", fn); }
      check("last", fn);`),
    ).toEqual(['"first"', '"last"']);

    for (const write of ['check = other;', '[check] = replacements;', 'for (check of replacements) {}']) {
      expect(titles(`${wrapper} ${write} check("replaced", fn);`)).toEqual(['name']);
    }

    expect(titles(`function outer() { ${wrapper} check("nested", fn); }`)).toEqual(['name']);
    expect(titles(`${wrapper} const alias = check; alias("indirect", fn);`)).toEqual(['name']);
    expect(titles('const check = name => run(name, fn); check("const");')).toEqual(['"const"']);
    expect(titles('const check = name => run(name, () => report(name)); check("read");')).toEqual(['name']);

    for (const body of [
      'name = "changed"; return run(name, fn);',
      'return run(name, () => { name++; });',
      'return run(name, (name) => fn(name));',
      'return () => run(name, fn);',
    ]) {
      expect(titles(`function check(name) { ${body} } check("ignored");`)).toEqual(['name']);
    }
  },

  'links immutable awaited literal namespaces without promoting runtime or pattern evidence'() {
    const report = runFixture('export function target(value: number) { return value + 1; }', {
      'dynamic.test.ts': `import { test, expect } from 'bun:test';
        type Subject = typeof import('../src/subject.ts');
        const subject: Subject = await import('../src/subject.ts');
        test('direct dynamic namespace', () => { expect(subject.target(1)).toBe(2); expect(subject['target'](2)).toBe(3); });`,
    });

    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.cases).toEqual([{ file: 'tests/dynamic.test.ts', name: 'direct dynamic namespace' }]);
    expect(report.functions[0]?.patterns.status).toBe('unreviewed');
    expect(report.analysis).toMatchObject({ sourceAstParses: 1, sourceInventoryCalls: 1, testParserCalls: 1 });
  },

  'captures awaited literal barrel edges using the existing resolver once'() {
    const report = runSourcesFixture(
      { 'src/subject.ts': targetSource },
      {
        'dynamic.test.ts': `import { test, expect } from 'bun:test';
          const subject = await import('./subject-barrel.js');
          test('dynamic barrel', () => expect(subject.run()).toBe(1));`,
      },
      undefined,
      { 'tests/subject-barrel.ts': `export { target as run } from '../src/subject.ts';` },
    );

    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.cases).toEqual([{ file: 'tests/dynamic.test.ts', name: 'dynamic barrel' }]);
    expect(report.analysis).toMatchObject({ resolutionAstParses: 1, resolutionHashes: 1 });
    expect(Object.keys(report.inputHashes.resolution)).toEqual(['tests/subject-barrel.ts']);
  },

  'keeps awaited namespace shadows and deferred calls out of direct case evidence'() {
    const report = runFixture(targetSource, {
      'dynamic.test.ts': `import { test, expect } from 'bun:test';
        const subject = await import('../src/subject.ts');
        test('outer namespace', () => expect(subject.target()).toBe(1));
        test('shadow namespace', () => { const subject = { target: () => 7 }; expect(subject.target()).toBe(7); });`,
    });

    expect(report.functions[0]?.cases).toEqual([{ file: 'tests/dynamic.test.ts', name: 'outer namespace' }]);

    const deferred = runFixture(targetSource, {
      'dynamic.test.ts': `import { test, expect } from 'bun:test';
        const subject = await import('../src/subject.ts');
        test('deferred namespace', () => { const later = () => subject.target(); expect(typeof later).toBe('function'); });`,
    });

    expect(deferred.functions[0]?.testStatus).toBe('unresolved');
    expect(deferred.functions[0]?.cases).toEqual([]);
  },

  'withholds awaited namespace links for unsupported bindings and same-target module mocks'() {
    const setups = [
      `let subject = await import('../src/subject.ts');`,
      `const modulePath = '../src/subject.ts'; const subject = await import(modulePath);`,
      `const subject = import('../src/subject.ts');`,
      `const subject = await Promise.resolve(import('../src/subject.ts'));`,
      `const subject = await import('../src/subject.ts', { with: { type: 'json' } });`,
      `const subject = await import('.');`,
      `const subject = await import('..');`,
      ...[
        `subject = { target: () => 1 };`,
        `subject++;`,
        `subject.target = () => 1;`,
        `({ subject } = { subject: { target: () => 1 } });`,
        `({ value: subject.target } = { value: () => 1 });`,
        `[subject.target] = [() => 1];`,
        `({ value: { nested: subject.target } } = {});`,
        `[subject.target = () => 1] = [];`,
        `[...subject.target] = [];`,
        `for ({ value: subject.target } of []) {}`,
      ].map((write) => `const subject = await import('../src/subject.ts'); ${write}`),
      `const subject = await import('../src/subject.ts'); for (subject of []) {}`,
      `type Subject = typeof import('../src/subject.ts'); const subject: Subject = { target: () => 1 };`,
      `import { mock } from 'bun:test'; mock.module('../src/subject.ts', () => ({ target: () => 1 })); const subject = await import('../src/subject.ts');`,
      `import { mock as fake } from 'bun:test'; fake.module('../src/subject.js', () => ({ target: () => 1 })); const subject = await import('../src/subject.ts');`,
      `import * as bun from 'bun:test'; bun.mock.module('../src/subject.ts', () => ({ target: () => 1 })); const subject = await import('../src/subject.ts');`,
    ];

    checkNamespaceCases(setups, 'unsupported namespace', false);
  },

  'retains awaited namespace links when other modules are mocked or local bindings are written'() {
    const report = runFixture(targetSource, {
      'dynamic.test.ts': `import { test, expect, mock } from 'bun:test';
        mock.module('../src/dependency.ts', () => ({ value: 7 }));
        const subject = await import('../src/subject.ts');
        function unrelated(subject: number) { subject++; }
        test('outer namespace', () => expect(subject.target()).toBe(1));`,
    });

    expect(report.functions[0]?.testStatus).toBe('present');
    expect(report.functions[0]?.cases).toEqual([{ file: 'tests/dynamic.test.ts', name: 'outer namespace' }]);
  },

  'keeps namespace reads in write-pattern keys and defaults distinct from written targets'() {
    const setups = [
      `let local; ({ [subject.target()]: local } = {});`,
      `let local; [local = subject.target()] = [];`,
      `const other = {}; other[subject.target()] = 7;`,
      `let local; ({ value: [local = subject.target()] } = { value: [] });`,
    ];

    checkNamespaceCases(
      setups.map((setup) => `const subject = await import('../src/subject.ts'); ${setup}`),
      'read-only namespace',
      true,
    );
  },

  'withholds namespace links through erased TypeScript assignment targets'() {
    const writes = [
      `(subject as { target: () => number }).target = () => 1;`,
      `(subject.target as (() => number)) = () => 1;`,
      `(subject.target satisfies (() => number)) = () => 1;`,
      `(<(() => number)>subject.target) = () => 1;`,
      `subject.target! = () => 1;`,
      `({ value: (subject!.target as (() => number)) } = { value: () => 1 });`,
    ];

    checkNamespaceCases(
      writes.map((write) => `const subject = await import('../src/subject.ts'); ${write}`),
      'written namespace',
      false,
    );
  },

  'preserves outer namespace links across local loop declaration heads'() {
    const loops = [
      `for (const subject of []) {}`,
      `for (let subject in {}) {}`,
      `for (const { value: subject } of []) {}`,
    ];

    checkNamespaceCases(
      loops.map((loop) => `const subject = await import('../src/subject.ts'); ${loop}`),
      'outer namespace',
      true,
    );
  },

  'does not resolve dot-prefixed bare awaited imports as captured relative barrels'() {
    for (const modulePath of ['.subject.js', '..subject.js']) {
      const report = runSourcesFixture(
        { 'src/subject.ts': targetSource },
        {
          'dynamic.test.ts': `import { test, expect } from 'bun:test';
            const subject = await import('${modulePath}');
            test('bare namespace', () => expect(subject.target()).toBe(1));`,
        },
        undefined,
        { [`tests/${modulePath.replace(/\.js$/u, '.ts')}`]: `export { target } from '../src/subject.ts';` },
      );

      expect(report.functions[0]?.testStatus).not.toBe('present');
      expect(report.functions[0]?.cases).toEqual([]);
      expect(report.analysis.resolutionAstParses).toBe(0);
    }
  },

  'does not resolve dot-prefixed bare static imports or reexports as local source'() {
    const source = { 'src/subject.ts': targetSource };
    const bareHelper = { 'tests/.subject.ts': `export { target } from '../src/subject.ts';` };

    const imported = runSourcesFixture(
      source,
      {
        'bare.test.ts': `import { test, expect } from 'bun:test'; import { target } from '.subject.js';
          test('bare static import', () => expect(target()).toBe(1));`,
      },
      undefined,
      bareHelper,
    );

    expect(imported.functions[0]?.testStatus).not.toBe('present');
    expect(imported.analysis.resolutionAstParses).toBe(0);

    const reexported = runSourcesFixture(
      source,
      {
        'bare.test.ts': `import { test, expect } from 'bun:test'; import { target } from './barrel.js';
          test('bare reexport', () => expect(target()).toBe(1));`,
      },
      undefined,
      { ...bareHelper, 'tests/barrel.ts': `export { target } from '.subject.js';` },
    );

    expect(reexported.functions[0]?.testStatus).not.toBe('present');
    expect(reexported.analysis.resolutionAstParses).toBe(1);
  },
};
