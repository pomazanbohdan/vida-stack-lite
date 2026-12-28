import { withTempRoot } from './helpers/temp-root.ts';
import { expect, test } from 'bun:test';
import { execFileSync } from 'node:child_process';
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { assertTemporaryArtifactBudget } from '../tooling/clean.js';
import { withStagedGitSnapshot } from '../tooling/staged-git-snapshot.js';

test('the Git snapshot rejects an ignored artifact before materializing staged files', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida artifact index '));
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, windowsHide: true });

  try {
    git(['init', '-q']);
    writeFileSync(path.join(root, '.gitignore'), '.tmp/\n');
    mkdirSync(path.join(root, '.tmp'));
    const artifact = '.tmp/bundle.zip';
    writeFileSync(path.join(root, artifact), 'generated');
    git(['add', '-f', '--', '.gitignore', artifact]);
    let calls = 0;

    const check = () =>
      withStagedGitSnapshot({
        repositoryRoot: root,
        run: ({ trackedFiles }) => {
          calls++;

          return trackedFiles;
        },
      });

    const rejection = await check().then(() => 'accepted', String);

    expect(rejection).toContain('Generated artifact is staged: .tmp/bundle.zip');
    expect(readFileSync(path.join(root, artifact), 'utf8')).toBe('generated');

    expect(calls).toBe(0);
    git(['rm', '--cached', '--', artifact]);
    expect(await check()).toEqual(['.gitignore']);
    expect(calls).toBe(1);
    expect(readFileSync(path.join(root, artifact), 'utf8')).toBe('generated');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('the artifact gate requires local package builds to be cleaned and preserves shared outputs', () => {
  withTempRoot('vida package build ', (root) => {
    const pkg = path.join(root, 'packages/agent');
    const localDist = path.join(pkg, 'dist');
    const shared = path.join(root, 'shared-dist');
    mkdirSync(localDist, { recursive: true });
    mkdirSync(shared);
    writeFileSync(path.join(pkg, 'package.json'), '{}');
    writeFileSync(path.join(localDist, 'index.js'), 'local build');
    writeFileSync(path.join(shared, 'index.js'), 'shared build');

    expect(() => assertTemporaryArtifactBudget(root)).toThrow(/packages\/agent\/dist/u);
    expect(readFileSync(path.join(localDist, 'index.js'), 'utf8')).toBe('local build');

    rmSync(localDist, { recursive: true });
    expect(() => assertTemporaryArtifactBudget(root)).not.toThrow();
    symlinkSync(shared, localDist, process.platform === 'win32' ? 'junction' : 'dir');
    expect(() => assertTemporaryArtifactBudget(root)).not.toThrow();
    expect(lstatSync(localDist).isSymbolicLink()).toBe(true);
    expect(readFileSync(path.join(shared, 'index.js'), 'utf8')).toBe('shared build');
  });
});

test('the artifact gate rejects staged output and obsolete Bun caches while keeping the pinned cache', () => {
  withTempRoot('vida staged artifact ', (root) => {
    const pkg = path.join(root, 'packages/agent');
    const cache = path.join(root, 'packages/.tmp/vida-bun-cache/agent');
    const current = path.join(cache, '1.4.5');
    const obsolete = path.join(cache, '1.4.4');
    mkdirSync(pkg, { recursive: true });
    mkdirSync(current, { recursive: true });
    const pinned = path.join(current, 'entry');
    writeFileSync(pinned, 'retained');
    writeFileSync(path.join(pkg, 'package.json'), '{}');
    writeFileSync(path.join(pkg, '.bun-version'), '1.4.5\n');

    for (const file of [
      'packages/agent/dist/bin.js',
      'node_modules/a/package.json',
      '.agent/work/run/scratch.tar.gz',
      'rehearsal/archive.tgz',
      'rehearsal/native-transport/producer-windows.zip',
      'rehearsal/sdk.tgz',
      'vida-agent-bun-windows-x64.exe',
    ])
      expect(() => assertTemporaryArtifactBudget(root, { stagedPaths: [file] })).toThrow(
        `Generated artifact is staged: ${file}`,
      );

    mkdirSync(obsolete);
    expect(() => assertTemporaryArtifactBudget(root)).toThrow(/vida-bun-cache\/agent\/1\.4\.4/u);

    rmdirSync(obsolete);
    expect(() =>
      assertTemporaryArtifactBudget(root, {
        stagedPaths: [
          'packages/agent/src/index.ts',
          '.agent/work/core-runtime-reactivation/crap-budgets.reviewed-partial.v1.json',
        ],
      }),
    ).not.toThrow();
    expect(readFileSync(pinned, 'utf8')).toBe('retained');
  });
});

test('scratch budget counts current files and trees without changing them or following links', () => {
  withTempRoot('vida scratch budget ', (root) => {
    const work = path.join(root, '.agent/work/lane');
    const scratch = path.join(root, '.lane-scratch');
    const outside = path.join(root, 'outside');
    mkdirSync(work, { recursive: true });
    mkdirSync(scratch);
    mkdirSync(outside);
    symlinkSync(outside, path.join(work, 'deps'), process.platform === 'win32' ? 'junction' : 'dir');
    writeFileSync(path.join(outside, 'asset'), 'foreign large bytes');
    writeFileSync(path.join(work, 'first'), '10');
    expect(() => assertTemporaryArtifactBudget(root, { byteLimit: 4, activeSince: 0 })).not.toThrow();

    const file = path.join(scratch, 'large');
    writeFileSync(file, '12345');
    expect(() => assertTemporaryArtifactBudget(root, { byteLimit: 4, activeSince: 0 })).toThrow(
      /\.lane-scratch\/large/u,
    );
    expect(readFileSync(file, 'utf8')).toBe('12345');
    rmSync(file);

    const second = path.join(work, 'second');
    writeFileSync(second, '123');
    const later = Date.now() + 60_000;
    expect(() => assertTemporaryArtifactBudget(root, { byteLimit: 4, activeSince: later })).not.toThrow();
    const nested = path.join(work, 'deep/er');
    mkdirSync(nested, { recursive: true });
    const grown = path.join(nested, 'grown');
    writeFileSync(grown, '12345');
    utimesSync(grown, later / 1000, later / 1000 + 2);
    utimesSync(work, 0, 0);
    expect(() => assertTemporaryArtifactBudget(root, { byteLimit: 4, activeSince: later })).toThrow(
      /\.agent\/work\/lane/u,
    );
    expect(() =>
      assertTemporaryArtifactBudget(root, { byteLimit: 9, recentTotalByteLimit: 4, activeSince: later }),
    ).toThrow(/recent scratch files total 5 bytes/u);
    expect(() => assertTemporaryArtifactBudget(root, { totalByteLimit: 9, activeSince: later })).toThrow(
      /all scratch directories total 10 bytes/u,
    );
    // Historical bytes change the overall leader without changing the recent one.
    const archive = path.join(scratch, 'archive');
    writeFileSync(archive, 'a'.repeat(11));
    utimesSync(archive, 0, 0);
    const limits = { activeSince: later, recentTotalByteLimit: 5, totalByteLimit: 21 };
    expect(() => assertTemporaryArtifactBudget(root, limits)).not.toThrow();
    expect(() =>
      assertTemporaryArtifactBudget(root, { ...limits, recentTotalByteLimit: 4, totalByteLimit: 20 }),
    ).toThrow(/recent scratch files total 5 bytes .*over by 1 byte.*\.agent\/work\/lane.*5 bytes/u);
    expect(() => assertTemporaryArtifactBudget(root, { ...limits, totalByteLimit: 18 })).toThrow(
      /all scratch directories total 21 bytes .*over by 3 bytes.*\.lane-scratch\/archive.*11 bytes/u,
    );
    const tied = path.join(scratch, 'recent');
    writeFileSync(tied, '12345');
    utimesSync(tied, later / 1000, later / 1000 + 2);
    expect(() => assertTemporaryArtifactBudget(root, limits)).toThrow(/largest.*\.agent\/work\/lane.*5 bytes/u);
    expect(readFileSync(second, 'utf8')).toBe('123');
    expect(readFileSync(path.join(outside, 'asset'), 'utf8')).toBe('foreign large bytes');
  });
});
