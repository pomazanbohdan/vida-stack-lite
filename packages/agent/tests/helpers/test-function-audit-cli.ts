import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { expect } from 'bun:test';
import { structuredJsonValue, type CanonicalJsonValue } from '../../src/contracts/canonical-json-core.js';
import { z } from 'zod';
import { withAuditRoot, targetSource } from './test-function-audit-fixture.ts';

const auditScript = fileURLToPath(new URL('../../tooling/test-function-audit.ts', import.meta.url));

export const cliCases = {
  'CLI binds the same captured manifest that selected its Source scope'() {
    withAuditRoot('manifest-capture-', 'cli', (root) => {
      writeFileSync(path.join(root, 'src/first.ts'), 'export function first() {}');
      writeFileSync(path.join(root, 'src/second.ts'), 'export function second() {}');
      const initial = '\uFEFF' + JSON.stringify({ files: ['src/first.ts'], bin: {} });
      const changed = JSON.stringify({ files: ['src/second.ts'], bin: {} });
      writeFileSync(path.join(root, 'package.json'), initial);
      const preload = path.join(root, 'capture-hook.ts');
      writeFileSync(
        preload,
        `import * as fs from 'node:fs'; import {spyOn} from 'bun:test';
        const target = ${JSON.stringify(path.join(root, 'package.json'))};
        const sourceDirectory = ${JSON.stringify(path.join(root, 'src'))};
        const originalReadDirectory = fs.readdirSync; let changed = false;
        spyOn(fs, 'readdirSync').mockImplementation((directory, ...args) => {
          if (!changed && directory === sourceDirectory) {
            changed = true; fs.writeFileSync(target, ${JSON.stringify(changed)});
          }
          return originalReadDirectory(directory, ...args);
        });`,
      );

      const child = spawnSync(process.execPath, ['--preload', preload, auditScript, '--queue=json'], {
        cwd: root,
        encoding: 'utf8',
        timeout: 10000,
      });

      if (child.status !== 0) process.stderr.write(child.stderr);
      expect(child.error).toBeUndefined();
      expect(child.signal).toBeNull();
      expect(child.status).toBe(0);
      expect(child.stderr).toBe('');

      const report = z
        .object({
          functions: z.array(z.object({ file: z.string() })),
          inputHashes: z.object({ resolution: z.record(z.string(), z.string()) }),
        })
        .parse(JSON.parse(child.stdout));

      const functions = report.functions.map((row) => row.file);
      const { resolution } = report.inputHashes;

      expect(functions).toEqual(['src/first.ts']);
      expect(resolution['package.json']).toBe(createHash('sha256').update(initial).digest('hex'));
      expect(JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8'))).toEqual(JSON.parse(changed));
    });
  },

  'file CLI resolves declared Source exports without inventorying unrelated functions or reading their implementation imports'() {
    withAuditRoot('source-cli-', 'cli', (root) => {
      const subject = 'src/subject.ts';
      const bridge = 'src/bridge.ts';
      const other = 'src/other.ts';
      const testFile = 'tests/links.test.ts';

      const resolutionInputs = Object.entries({
        'package.json': JSON.stringify({ name: 'audit-fixture', files: ['src/**'], bin: {} }),
        [bridge]:
          "import { implementation } from './implementation.js'; import { target } from './subject.js'; export { target as exposed };",
        [other]: 'export function target() { return 2; }',
      });

      for (const [file, content] of resolutionInputs) writeFileSync(path.join(root, file), content);
      writeFileSync(path.join(root, subject), targetSource);
      writeFileSync(path.join(root, 'src/implementation.ts'), 'export const implementation = 0;');
      writeFileSync(
        path.join(root, testFile),
        "import { test, expect } from 'bun:test'; import { exposed } from '../src/bridge.js'; import { target } from '../src/other.js'; test('selected alias', () => expect(exposed()).toBe(1)); test('other target', () => expect(target()).toBe(2));",
      );

      const invoke = (exitCode: number): CanonicalJsonValue => {
        const result = spawnSync(process.execPath, [auditScript, '--source=' + subject, '--format=json'], {
          cwd: root,
          encoding: 'utf8',
        });

        expect(result.stderr).toBe('');
        expect(result.status).toBe(exitCode);
        const report: unknown = JSON.parse(result.stdout);

        return structuredJsonValue(report);
      };

      expect(invoke(0)).toMatchObject({
        status: 'reported',
        functions: [{ file: subject, cases: [{ file: testFile, name: 'selected alias' }] }],
        analysis: { sourceAstParses: 1, sourceInventoryCalls: 1, resolutionAstParses: 2, resolutionHashes: 3 },
        inputHashes: {
          resolution: Object.fromEntries(
            resolutionInputs.map(([file, content]) => [file, createHash('sha256').update(content).digest('hex')]),
          ),
        },
      });

      const unresolvedExport = [{ code: 'source-export-unresolved', file: testFile }];
      writeFileSync(path.join(root, bridge), "export * from './subject.js'; export * from './other.js';");
      writeFileSync(
        path.join(root, testFile),
        "import { test, expect } from 'bun:test'; import { target } from '../src/bridge.js'; test('ambiguous', () => expect(target()).toBe(1));",
      );
      expect(invoke(2)).toMatchObject({
        status: 'unknown',
        functions: [{ file: subject, cases: [] }],
        diagnostics: unresolvedExport,
      });

      writeFileSync(path.join(root, subject), 'export class Target { constructor() {} }');
      writeFileSync(path.join(root, other), 'export function Target() {}');
      writeFileSync(
        path.join(root, testFile),
        "import { test, expect } from 'bun:test'; import { Target } from '../src/bridge.js'; test('constructor', () => expect(new Target()).toBeTruthy());",
      );
      expect(invoke(2)).toMatchObject({
        status: 'unknown',
        functions: [{ name: 'method:constructor', cases: [] }],
        diagnostics: unresolvedExport,
      });

      writeFileSync(path.join(root, bridge), "export { Target } from './subject.js'; export * from './other.js';");
      expect(invoke(0)).toMatchObject({
        status: 'reported',
        functions: [{ name: 'method:constructor', cases: [{ file: testFile, name: 'constructor' }] }],
      });
    });
  },

  'queue CLI prints a plan without writing files or starting workers'() {
    withAuditRoot('cli-', 'cli', (root) => {
      writeFileSync(
        path.join(root, 'package.json'),
        JSON.stringify({ name: 'audit-fixture', files: ['src/**'], bin: {} }),
      );
      writeFileSync(path.join(root, 'src', 'subject.ts'), targetSource);
      writeFileSync(
        path.join(root, 'tests', 'existing.test.mjs'),
        `import { test, expect } from 'bun:test';\ntest('unrelated', () => { expect(true).toBe(true); });`,
      );
      const before = readdirSync(root, { recursive: true }).sort((a, b) => String(a).localeCompare(String(b)));

      const child = spawnSync(
        process.execPath,
        [auditScript, '--source=src/subject.ts', '--queue=json', '--workers=2'],
        {
          cwd: root,
          encoding: 'utf8',
        },
      );

      expect(child.status).toBe(0);
      const result = z.object({ queue: z.array(z.object({ workerHint: z.string() })) }).parse(JSON.parse(child.stdout));
      expect(result.queue[0]?.workerHint).toBe('worker-1');
      expect(child.stderr).toBe('');
      expect(readdirSync(root, { recursive: true }).sort((a, b) => String(a).localeCompare(String(b)))).toEqual(before);
    });
  },
};
