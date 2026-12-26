import os from 'node:os';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { describe, expect, test } from 'bun:test';
import { auditSources, buildQueue } from '../tooling/test-function-audit.js';
import { z } from 'zod';
import { runFixture, runSourcesFixture, withAuditRoot, targetSource } from './helpers/test-function-audit-fixture.ts';

import { exportCases } from './helpers/test-function-audit-exports.ts';
import { callCases } from './helpers/test-function-audit-calls.ts';
import { bindingCases } from './helpers/test-function-audit-bindings.ts';
import { queueCases } from './helpers/test-function-audit-queue.ts';
import { cliCases } from './helpers/test-function-audit-cli.ts';

function symlinksSupported(): boolean {
  const root = mkdtempSync(path.join(os.tmpdir(), 'function-audit-symlink-probe-'));

  try {
    const target = path.join(root, 'target.txt');
    writeFileSync(target, 'probe');
    symlinkSync(target, path.join(root, 'link.txt'));

    return true;
  } catch {
    return false;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

const canCreateSymlinks = symlinksSupported();

function expectCapture(report: ReturnType<typeof auditSources>, resolutionFiles: number, testFiles = 1) {
  expect(report.status).toBe('reported');
  expect(report.functions).toHaveLength(1);
  expect(report.analysis).toMatchObject({
    sourceAstParses: 1,
    sourceInventoryCalls: 1,
    testParserCalls: testFiles,
    resolutionAstParses: resolutionFiles,
    resolutionHashes: resolutionFiles,
    testHashes: testFiles,
  });
}

describe('function test audit', () => {
  test('repository tooling resolution requires an explicit bounded ancestor and adds no product functions', () => {
    withAuditRoot('repository-', 'repository', (root, repository) => {
      mkdirSync(path.join(repository, 'tooling/agent'), { recursive: true });
      writeFileSync(path.join(root, 'src/subject.ts'), 'export function target() {}');
      writeFileSync(
        path.join(root, 'tests/repository.test.ts'),
        `import { test, expect } from 'bun:test'; import { run } from '../../../tooling/agent/barrel.js'; test('run', () => expect(run()).toBe(1));`,
      );
      writeFileSync(path.join(repository, 'tooling/agent/barrel.ts'), `export { run } from './run.js';`);
      writeFileSync(path.join(repository, 'tooling/agent/run.ts'), 'export function run() { return 1; }');
      const options = { root, sourcePaths: ['src/subject.ts'], testPaths: ['tests/repository.test.ts'] };
      expect(auditSources(options).status).toBe('unknown');
      const report = auditSources({ ...options, resolutionRoot: repository });
      expectCapture(report, 2, 1);
      expect(report.functions[0]?.cases).toEqual([]);

      expect(Object.keys(report.inputHashes.resolution)).toEqual([
        '../../tooling/agent/barrel.ts',
        '../../tooling/agent/run.ts',
      ]);
      writeFileSync(path.join(repository, 'tooling/agent/run.ts'), 'export function run() { return 2; }');
      expect(auditSources({ ...options, resolutionRoot: repository }).inputHashes.config).not.toBe(
        report.inputHashes.config,
      );
      expect(auditSources({ ...options, resolutionRoot: path.dirname(repository) }).status).toBe('unknown');
    });
  });

  test('repository barrel reexports resolve back to the captured package function identity', () => {
    withAuditRoot('repository-reexport-', 'repository', (root, repository) => {
      mkdirSync(path.join(repository, 'tooling/agent'), { recursive: true });
      writeFileSync(path.join(root, 'src/subject.ts'), 'export function target() { return 1; }');
      writeFileSync(
        path.join(repository, 'tooling/agent/barrel.ts'),
        `export { target as run } from '../../packages/agent/src/subject.js';`,
      );
      writeFileSync(
        path.join(root, 'tests/repository.test.ts'),
        `import { test, expect } from 'bun:test'; import { run } from '../../../tooling/agent/barrel.js'; test('run', () => expect(run()).toBe(1));`,
      );

      const report = auditSources({
        root,
        resolutionRoot: repository,
        sourcePaths: ['src/subject.ts'],
        testPaths: ['tests/repository.test.ts'],
      });

      expectCapture(report, 1, 1);
      expect(report.functions[0]?.testStatus).toBe('present');
      expect(report.functions[0]?.cases).toEqual([{ file: 'tests/repository.test.ts', name: 'run' }]);

      expect(Object.keys(report.inputHashes.resolution)).toEqual(['../../tooling/agent/barrel.ts']);
    });
  });

  test.skipIf(!canCreateSymlinks)(
    'repository resolution refuses linked tooling and imports outside tooling/agent',
    () => {
      for (const forbidden of ['file-link', 'directory-link', 'outside']) {
        withAuditRoot('repo-denial-', 'repository', (root, repository) => {
          mkdirSync(path.join(repository, 'tooling/other'), { recursive: true });
          writeFileSync(path.join(root, 'src/subject.ts'), 'export function target() {}');
          writeFileSync(path.join(repository, 'tooling/other/run.ts'), 'export function run() {}');

          if (forbidden === 'directory-link')
            symlinkSync(path.join(repository, 'tooling/other'), path.join(repository, 'tooling/agent'), 'dir');
          else {
            mkdirSync(path.join(repository, 'tooling/agent'));

            if (forbidden === 'file-link')
              symlinkSync(path.join(repository, 'tooling/other/run.ts'), path.join(repository, 'tooling/agent/run.ts'));
          }

          const importPath =
            forbidden === 'outside' ? '../../../tooling/other/run.js' : '../../../tooling/agent/run.js';

          writeFileSync(
            path.join(root, 'tests/denial.test.ts'),
            `import { test } from 'bun:test'; import { run } from '${importPath}'; test('run', () => run());`,
          );

          const report = auditSources({
            root,
            resolutionRoot: repository,
            sourcePaths: ['src/subject.ts'],
            testPaths: ['tests/denial.test.ts'],
          });

          expect(report.status).toBe('unknown');
          expect(report.inputHashes.resolution).toEqual({});
          expect(report.functions).toHaveLength(1);
          expect(report.functions[0]?.cases).toEqual([]);
        });
      }
    },
  );
  test('non-native host adapter retains bounded read-only audit captures', () => {
    withAuditRoot('portable-', 'package', (root) => {
      writeFileSync(path.join(root, 'src/subject.ts'), 'export function target() { return 1; }');
      writeFileSync(
        path.join(root, 'tests/subject.test.ts'),
        `import { test, expect } from 'bun:test'; import { target } from '../src/subject.js'; test('target', () => expect(target()).toBe(1));`,
      );
      const moduleUrl = new URL('../tooling/test-function-audit.ts', import.meta.url).href;

      const script = `Object.defineProperty(process, 'platform', {value: 'darwin'});
        const {auditSources} = await import(${JSON.stringify(moduleUrl)});
        const report = auditSources({root: ${JSON.stringify(root)}, sourcePaths: ['src/subject.ts'], testPaths: ['tests/subject.test.ts']});
        process.stdout.write(JSON.stringify({status: report.status, diagnostics: report.diagnostics, row: report.functions[0]}));`;

      const child = spawnSync(process.execPath, ['--eval', script], { cwd: root, encoding: 'utf8', timeout: 10000 });

      if (child.status !== 0) process.stderr.write(child.stderr);
      expect(child.error).toBeUndefined();
      expect(child.signal).toBeNull();
      expect(child.status).toBe(0);
      expect(child.stderr).toBe('');

      const report = z
        .object({
          status: z.string(),
          row: z.object({
            testStatus: z.string(),
            cases: z.array(z.unknown()),
          }),
        })
        .parse(JSON.parse(child.stdout));

      const { row } = report;

      expect(report.status).toBe('reported');
      expect(row.testStatus).toBe('present');
      expect(row.cases).toEqual([{ file: 'tests/subject.test.ts', name: 'target' }]);
    });
  });

  test.skipIf(!canCreateSymlinks)('selected Source and tests reject linked inputs before hashes or evidence', () => {
    for (const kind of ['source', 'test']) {
      const root = mkdtempSync(path.join(os.tmpdir(), 'function-audit-selected-links-'));
      const outside = mkdtempSync(path.join(os.tmpdir(), 'function-audit-outside-links-'));

      try {
        mkdirSync(path.join(root, 'src'));
        mkdirSync(path.join(root, 'tests'));
        const source = 'export function target() { return 1; }';
        const testText = `import { test, expect } from 'bun:test'; import { target } from '../src/subject.js'; test('target', () => expect(target()).toBe(1));`;
        writeFileSync(path.join(outside, 'foreign.ts'), kind === 'source' ? source : testText);
        writeFileSync(
          path.join(root, kind === 'source' ? 'tests/subject.test.ts' : 'src/subject.ts'),
          kind === 'source' ? testText : source,
        );
        symlinkSync(
          path.join(outside, 'foreign.ts'),
          path.join(root, kind === 'source' ? 'src/subject.ts' : 'tests/subject.test.ts'),
        );
        const report = auditSources({ root, sourcePaths: ['src/subject.ts'], testPaths: ['tests/subject.test.ts'] });
        expect(report.status).toBe('unknown');
        expect(report.diagnostics.some((issue) => issue.code === `${kind}-read`)).toBe(true);
        expect(kind === 'source' ? report.inputHashes.sources : report.inputHashes.tests).toEqual({});
        expect(report.functions.every((row) => row.cases.length === 0)).toBe(true);
      } finally {
        rmSync(root, { recursive: true, force: true });
        rmSync(outside, { recursive: true, force: true });
      }
    }
  });

  test('selected source and test bytes require lossless UTF-8 before hashes or evidence', () => {
    for (const invalid of ['source', 'test']) {
      withAuditRoot('selected-bytes-', 'package', (root) => {
        const source = Buffer.from('export function target() { return 1; } //');

        const testSource = Buffer.from(
          `import { test, expect } from 'bun:test'; import { target } from '../src/subject.js'; test('target', () => expect(target()).toBe(1)); //`,
        );

        writeFileSync(
          path.join(root, 'src/subject.ts'),
          invalid === 'source' ? Buffer.concat([source, Buffer.from([0xff])]) : source,
        );
        writeFileSync(
          path.join(root, 'tests/subject.test.ts'),
          invalid === 'test' ? Buffer.concat([testSource, Buffer.from([0xff])]) : testSource,
        );
        const report = auditSources({ root, sourcePaths: ['src/subject.ts'], testPaths: ['tests/subject.test.ts'] });
        expect(report.status).toBe('unknown');
        expect(report.diagnostics.some((issue) => issue.code === `${invalid}-read`)).toBe(true);
        expect(invalid === 'source' ? report.inputHashes.sources : report.inputHashes.tests).toEqual({});
        expect(report.functions.every((row) => row.cases.length === 0)).toBe(true);
      });
    }
  });

  test('failed helper Babel parsing counts one attempted call and blocks the queue', () => {
    const report = runSourcesFixture(
      { 'src/subject.ts': 'export function target() {}' },
      {
        'helper.test.ts': `import { test } from 'bun:test'; import { run } from './helpers/run.js'; test('run', () => run());`,
      },
      undefined,
      { 'tests/helpers/run.ts': 'export function run( {' },
    );

    expect(report.status).toBe('unknown');
    expect(report.analysis.resolutionAstParses).toBe(1);
    expect(report.diagnostics.some((issue) => issue.code === 'resolution-input')).toBe(true);
    expect(buildQueue(report).every((job) => job.kind === 'blocked')).toBe(true);
  });
  test.each(['schemas', 'templates'])(
    'JSON default imports from %s bind data without Babel parses or function rows',
    (directory) => {
      const jsonFile = directory + '/data.json';
      const sources = { 'src/subject.ts': 'export function target() {}' };

      const tests = {
        'data.test.ts': `import { test, expect } from 'bun:test'; import data from '../${jsonFile}' with { type: 'json' }; test('data', () => expect(data.value).toBe(1));`,
      };

      const report = runSourcesFixture(sources, tests, undefined, { [jsonFile]: '{"value":1}' });
      expect(report.status).toBe('reported');
      expect(report.functions).toHaveLength(1);
      expect(report.functions[0]?.cases).toEqual([]);
      expect(report.analysis).toMatchObject({ resolutionAstParses: 0, resolutionHashes: 1 });
      const changed = runSourcesFixture(sources, tests, undefined, { [jsonFile]: '{"value":2}' });
      expect(changed.inputHashes.config).not.toBe(report.inputHashes.config);
      const invalid = runSourcesFixture(sources, tests, undefined, { [jsonFile]: '{' });
      expect(invalid.status).toBe('unknown');
      expect(invalid.diagnostics.some((issue) => issue.code === 'resolution-json-invalid')).toBe(true);

      const named = runSourcesFixture(
        sources,
        {
          'named.test.ts': `import { test } from 'bun:test'; import { value } from '../${jsonFile}'; test('named', () => value());`,
        },
        undefined,
        { [jsonFile]: '{"value":1}' },
      );

      expect(named.status).toBe('unknown');
      expect(named.functions[0]?.cases).toEqual([]);
    },
  );

  test('invalid UTF-8 JSON bytes cannot be normalized into a trusted resolution input', () => {
    withAuditRoot('json-bytes-', 'package', (root) => {
      mkdirSync(path.join(root, 'schemas'));
      writeFileSync(path.join(root, 'src/subject.ts'), 'export function target() {}');
      writeFileSync(
        path.join(root, 'tests/data.test.ts'),
        `import { test } from 'bun:test'; import data from '../schemas/data.json'; test('data', () => data);`,
      );
      writeFileSync(path.join(root, 'schemas/data.json'), Buffer.from([0x22, 0xff, 0x22]));
      const report = auditSources({ root, sourcePaths: ['src/subject.ts'], testPaths: ['tests/data.test.ts'] });
      expect(report.status).toBe('unknown');
      expect(report.diagnostics.some((issue) => issue.code === 'resolution-json-invalid')).toBe(true);
      expect(report.inputHashes.resolution).toEqual({});
    });
  });
  test('selected test-module fixture exports resolve from existing captured ASTs without product evidence', () => {
    const report = runFixture(targetSource, {
      'fixture.test.ts': `import { target } from '../src/subject.js'; export function fixture() { return target(); }`,
      'consumer.test.ts': `import { test, expect } from 'bun:test'; import { fixture } from './fixture.test.js'; test('fixture', () => expect(fixture()).toBe(1));`,
    });

    expectCapture(report, 0, 2);
    expect(report.functions[0]?.cases).toEqual([]);
  });
  test('resolves captured helper exports without adding functions or inferring helper-mediated execution', () => {
    const sources = { 'src/subject.ts': 'export function target() { return 1; }' };

    const tests = {
      'helper.test.ts': `import { test, expect } from 'bun:test'; import { run } from './helpers/barrel.js'; test('helper', () => { expect(run()).toBe(1); });`,
    };

    const helpers = {
      'tests/helpers/barrel.ts': `export { run } from './run.js';`,
      'tests/helpers/run.ts': `import { target } from '../../src/subject.js'; export function run() { return target(); }`,
    };

    const report = runSourcesFixture(sources, tests, undefined, helpers);
    expect(report.diagnostics).toEqual([]);
    expectCapture(report, 2, 1);
    expect(report.functions[0]?.cases).toEqual([]);
    expect(report.functions[0]?.testStatus).toBe('no-direct-reference');

    expect(buildQueue(report).every((job) => job.kind !== 'blocked')).toBe(true);

    const changed = runSourcesFixture(sources, tests, undefined, {
      ...helpers,
      'tests/helpers/run.ts': helpers['tests/helpers/run.ts'] + '\n// revised helper',
    });

    expect(changed.inputHashes.config).not.toBe(report.inputHashes.config);
    expect(changed.inputHashes.sources).toEqual(report.inputHashes.sources);
    expect(changed.inputHashes.tests).toEqual(report.inputHashes.tests);
  });

  test('missing, ambiguous and type-only helper exports remain blocking runtime uncertainties', () => {
    for (const helper of [
      { 'tests/helpers/run.ts': 'export const different = 1;' },
      {
        'tests/helpers/run.ts': `export * from './a.js'; export * from './b.js';`,
        'tests/helpers/a.ts': 'export function run() {}',
        'tests/helpers/b.ts': 'export function run() {}',
      },
      {
        'tests/helpers/run.ts': `export type { run } from './a.js';`,
        'tests/helpers/a.ts': 'export function run() {}',
      },
    ]) {
      const report = runSourcesFixture(
        { 'src/subject.ts': 'export function target() {}' },
        {
          'helper.test.ts': `import { test } from 'bun:test'; import { run } from './helpers/run.js'; test('run', () => { run(); });`,
        },
        undefined,
        helper,
      );

      expect(report.status).toBe('unknown');
      expect(report.diagnostics.some((issue) => issue.code === 'source-export-unresolved')).toBe(true);
      expect(buildQueue(report).every((job) => job.kind === 'blocked')).toBe(true);
    }
  });

  test.skipIf(!canCreateSymlinks)('helper symlinks cannot escape the bounded resolution input tree', () => {
    withAuditRoot('link-', 'package', (root) => {
      writeFileSync(path.join(root, 'src/subject.ts'), 'export function target() {}');
      writeFileSync(
        path.join(root, 'tests/helper.test.ts'),
        `import { test } from 'bun:test'; import { run } from './run.js'; test('run', () => run());`,
      );
      writeFileSync(path.join(root, 'outside.ts'), 'export function run() {}');
      symlinkSync(path.join(root, 'outside.ts'), path.join(root, 'tests/run.ts'));
      const report = auditSources({ root, sourcePaths: ['src/subject.ts'], testPaths: ['tests/helper.test.ts'] });
      expect(report.status).toBe('unknown');
      expect(report.inputHashes.resolution).toEqual({});
      expect(report.functions).toHaveLength(1);
    });
  });

  test.each([
    ...Object.entries(exportCases),
    ...Object.entries(callCases),
    ...Object.entries(bindingCases),
    ...Object.entries(queueCases),
    ...Object.entries(cliCases),
  ])('%s', (_title, check) => check());
});
