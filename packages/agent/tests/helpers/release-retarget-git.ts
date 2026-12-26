import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  releaseSourceBinding,
  getReleaseSourceRoots,
  withCommittedReleaseSource,
} from '../../bin/local-release-artifacts.ts';
import { withReleaseAdmission } from '../../../../tooling/agent/release-local.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import * as releasePreparation from '../../bin/release-preparation.ts';
import { testFile, roots, version, operation } from './release-retarget-core.ts';
import { write } from './release-retarget-candidate.ts';
import { read } from './release-retarget-data.ts';

const initializedFixtureOverlays = [
  'packages/agent/bin/repair-release-retarget.ts',
  'packages/agent/bin/local-release-artifacts.ts',
  'packages/agent/bin/recover-completed-source-report.ts',
  'packages/agent/docs/installation.md',
  'packages/agent/tests/bun/ordinary-terminal-code-adoption.test.ts',
  'packages/agent/tests/release-github-publication.test.ts',
  'packages/agent/tests/release-retarget-state.test.ts',
  'tooling/agent/release-assurance.ts',
  'tooling/agent/release-ci-evidence.ts',
  'tooling/agent/release-local.ts',
];

function fixtureGit(root: string, args: string[], input?: string): string {
  const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-C', root, ...args], {
    encoding: 'utf8',
    input,
    windowsHide: true,
  });

  assert.equal(result.status, 0, 'fixture git ' + args[0] + ' failed: ' + result.stderr);

  return result.stdout.trim();
}

function commitInitializedFixture(root: string, sourceCommit: string): string {
  const base = path.resolve(path.dirname(testFile), '../../..');

  const objectDirectory = nodeFs.realpathSync(
    fixtureGit(base, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
  );

  assert.ok(path.isAbsolute(objectDirectory) && !/[\r\n]/.test(objectDirectory));
  writeFileSync(path.join(root, '.git/objects/info/alternates'), objectDirectory.replaceAll('\\', '/') + '\n');
  const sourcePaths = [...getReleaseSourceRoots().map(({ path: source }) => source), 'install/install.sh'];
  const tree = fixtureGit(base, ['ls-tree', '-r', '-z', sourceCommit, '--', ...sourcePaths]);

  const entries = tree
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const match = /^(100644|100755) blob ([0-9a-f]{40})\t([^\r\n]+)$/.exec(entry);
      assert.ok(match, 'fixture baseline must contain regular blobs');

      return `${match[1]} ${match[2]}\t${match[3]}\0`;
    });

  assert.ok(entries.length > 0);
  fixtureGit(root, ['update-index', '-z', '--index-info'], entries.join(''));
  fixtureGit(root, [
    'add',
    '--',
    ...initializedFixtureOverlays,
    'AGENT.sidecar.md',
    'agent-runtime.config.v1.yaml',
    'packages/agent/package.json',
  ]);
  const index = fixtureGit(root, ['ls-files', '--stage', '-z']);
  assert.ok(!index.includes('\tpackages/agent/dist/'));

  for (const executable of ['.githooks/pre-commit', '.githooks/pre-push', 'install/install.sh'])
    assert.match(index, new RegExp(`100755 [0-9a-f]{40} 0\\t${executable.replaceAll('.', '\\.')}\\0`));
  fixtureGit(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);

  return fixtureGit(root, ['rev-parse', 'HEAD']);
}

function commitFixture(root: string): string {
  if (!existsSync(path.join(root, '.git', 'HEAD'))) {
    if (existsSync(path.join(root, '.git'))) assert.equal(readdirSync(path.join(root, '.git')).length, 0);
    fixtureGit(root, ['init', '-q', '-b', 'main']);
  }

  const sources: string[] = getReleaseSourceRoots().map(({ path: source }) => source);

  if (existsSync(path.join(root, 'install/install.sh'))) sources.push('install/install.sh');
  fixtureGit(root, ['add', '--', ...sources]);
  fixtureGit(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);

  return fixtureGit(root, ['rev-parse', 'HEAD']);
}

function committedFixtureBinding(root: string, commit: string): string {
  return withCommittedReleaseSource(root, commit, (sourceRoot) => releaseSourceBinding(sourceRoot).source_binding);
}

async function nativePairFixture(config?: string, manifestExtra: Record<string, CanonicalJsonValue> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);

  for (const source of getReleaseSourceRoots()) {
    const file = source.kind === 'directory' ? source.path + '/fixture.txt' : source.path;
    write(root, file, '{}\n');
  }

  const manifest = {
    name: 'vida-agent',
    version,
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    packageManager: 'bun@1.4.5',
    engines: { bun: '1.4.5' },
    ...manifestExtra,
  };

  write(root, 'packages/agent/package.json', manifest);
  write(root, 'packages/agent/.bun-version', '1.4.5\n');
  write(root, 'packages/agent/lib.js', 'export const inert = 1;\n');
  const sourceRoot = path.resolve(path.dirname(testFile), '../../..');
  write(root, 'agent-runtime.config.v1.yaml', config ?? read(sourceRoot, 'agent-runtime.config.v1.yaml'));
  write(root, 'AGENTS.md', 'fixture policy\n');

  const state = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operation,
    version,
    status: 'awaiting_assurance',
  } as const;

  await withReleaseAdmission(root, () => releasePreparation.publishReleasePreparation(root, state, manifest, null));

  return { root, input: { root, operation } };
}

export {
  fixtureGit,
  initializedFixtureOverlays,
  commitInitializedFixture,
  committedFixtureBinding,
  nativePairFixture,
  commitFixture,
};
