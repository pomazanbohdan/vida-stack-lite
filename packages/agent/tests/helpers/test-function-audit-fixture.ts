import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { auditSources } from '../../tooling/test-function-audit.js';

export function withAuditRoot<T>(
  label: string,
  layout: 'package' | 'repository' | 'cli',
  run: (root: string, repository: string) => T,
): T {
  const repository = mkdtempSync(path.join(os.tmpdir(), 'function-audit-' + label));
  const root = layout === 'repository' ? path.join(repository, 'packages/agent') : repository;

  try {
    mkdirSync(path.join(root, 'src'), { recursive: true });

    if (layout === 'cli') mkdirSync(path.join(root, 'bin'));
    mkdirSync(path.join(root, 'tests'));

    return run(root, repository);
  } finally {
    rmSync(repository, { recursive: true, force: true });
  }
}

type FixtureMatrix = { schemaVersion: number; functions: readonly object[]; sourceHashes?: Record<string, string> };

export function runFixture(source: string, tests: Record<string, string>, matrix?: FixtureMatrix) {
  return runSourcesFixture({ 'src/subject.ts': source }, tests, matrix);
}

export function runSourcesFixture(
  sourceFiles: Record<string, string>,
  tests: Record<string, string>,
  matrix?: FixtureMatrix,
  helpers: Record<string, string> = {},
) {
  return withAuditRoot('', 'package', (root) => {
    function write(files: Record<string, string>, base = root) {
      for (const [file, contents] of Object.entries(files)) {
        const dest = path.join(base, file);
        mkdirSync(path.dirname(dest), { recursive: true });
        writeFileSync(dest, contents);
      }
    }

    write(sourceFiles);
    write(tests, path.join(root, 'tests'));
    write(helpers);

    if (matrix !== undefined) writeFileSync(path.join(root, 'matrix.json'), JSON.stringify(matrix));

    const auditOptions: Parameters<typeof auditSources>[0] = {
      root,
      sourcePaths: Object.keys(sourceFiles),
      testPaths: Object.keys(tests).map((name) => `tests/${name}`),
    };

    if (matrix !== undefined) Object.assign(auditOptions, { matrixPath: 'matrix.json' });

    return auditSources(auditOptions);
  });
}

export const targetSource = 'export function target() { return 1; }';
