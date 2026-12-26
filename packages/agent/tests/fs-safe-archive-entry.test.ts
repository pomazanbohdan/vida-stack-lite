import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fsSafeArchiveEntry } from '../tooling/fs-safe-archive-entry.ts';

test('the release archive loader extracts through the native route without a libuv panic', () => {
  const packageRoot = fileURLToPath(new URL('../', import.meta.url));
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), 'vida-fs-safe-archive-')));

  try {
    expect(fsSafeArchiveEntry(packageRoot)).toContain('fs-safe');
    mkdirSync(path.join(root, 'input/package'), { recursive: true });
    mkdirSync(path.join(root, 'output'));
    writeFileSync(path.join(root, 'input/package/member.txt'), 'member');

    const script = [
      "const { create } = await import('tar');",
      `const { importFsSafeArchive } = await import(${JSON.stringify(path.join(packageRoot, 'tooling/fs-safe-archive-entry.ts'))});`,
      `const root = ${JSON.stringify(root)};`,
      "await create({ cwd: root + '/input', file: root + '/archive.tgz', gzip: true }, ['package']);",
      `const { extractArchive } = await importFsSafeArchive(${JSON.stringify(packageRoot)});`,
      "await extractArchive({ archivePath: root + '/archive.tgz', destDir: root + '/output', kind: 'tar', tarGzip: true, timeoutMs: 0, stripComponents: 1 });",
    ].join('\n');

    // A child process: without the close bridge Bun panics instead of throwing.
    const child = Bun.spawnSync([process.execPath, '--no-env-file', '--no-install', '-e', script], {
      cwd: packageRoot,
      stderr: 'pipe',
    });

    expect(child.stderr.toString()).toBe('');
    expect(child.exitCode).toBe(0);
    expect(readdirSync(path.join(root, 'output'))).toEqual(['member.txt']);
    expect(readFileSync(path.join(root, 'output/member.txt'), 'utf8')).toBe('member');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
