import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { STORAGE_ADMISSION_GATE_FILE } from '../src/config/project-paths.js';
import { rejectionReason } from './helpers/expect-rejection.js';
import { withGateTestContext } from '../tooling/gate-parallel.js';
import { repositoryTestContextFiles } from '../tooling/bun-coverage-evidence.js';
import { cleanupOwnedWorkspace, ownedTempWorkspace } from '../tooling/owned-staging.js';

const suites = [
  'tests/admitted-development-packet.test.ts',
  'tests/admitted-packet-stages.test.ts',
  'tests/admitted-synthesis-projection.test.ts',
  'tests/fuzz-config.test.ts',
  'tests/property.test.ts',
  'tests/zombies.test.ts',
  'tests/fuzz-authorization.test.ts',
  'tests/cedar-validation.test.ts',
  'tests/smoke.test.ts',
  'tests/source-preflight.test.ts',
  'tests/source-preflight-producer.test.ts',
  'tests/observed-testing.test.ts',
  // Each handoff shard imports the configured fixture before filtering cases.
  ...Array.from({ length: 4 }, () => 'tests/bun/persistent-session-handoff.test.ts'),
];

test('concurrent config readers get independent consumer bytes until each process settles', async () => {
  const root = ownedTempWorkspace('gate-origin-');
  const children = new Set<string>();
  const env = { VIDA_TEST_JOBS: '3' };

  try {
    const source = 'packages/agent/TESTING.md';

    for (const file of [...repositoryTestContextFiles, source]) {
      const target = path.join(root.dir, file);
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, file);
    }

    await Promise.all(
      suites.map((file) =>
        withGateTestContext([file], root.dir, env, async (child) => {
          const dir = child.AGENT_RUNTIME_TEST_CONTEXT_ROOT!;
          expect(dir).toBeDefined();
          children.add(dir);
          expect(child.VIDA_TEST_JOBS).toBe('3');
          expect(dir).not.toBe(root.dir);
          await Promise.resolve();

          for (const name of repositoryTestContextFiles) expect(readFileSync(path.join(dir, name), 'utf8')).toBe(name);

          if (file === 'tests/observed-testing.test.ts' || file === 'tests/admitted-packet-stages.test.ts')
            expect(readFileSync(path.join(dir, source), 'utf8')).toBe(source);
          writeFileSync(path.join(dir, 'reader.lock'), file, { flag: 'wx' });
        }),
      ),
    );

    expect(children.size).toBe(suites.length);
    expect([...children].some((dir) => existsSync(dir))).toBe(false);
    expect(env).not.toHaveProperty('AGENT_RUNTIME_TEST_CONTEXT_ROOT');
    const failure = new Error('worker failed');
    let failedRoot = '';

    const result = withGateTestContext([suites[0]!], root.dir, env, async (child) => {
      failedRoot = child.AGENT_RUNTIME_TEST_CONTEXT_ROOT!;

      throw failure;
    });

    expect(await rejectionReason(result)).toBe(failure);
    expect(failedRoot).not.toBe('');
    expect(existsSync(failedRoot)).toBe(false);
    const project = path.join(root.dir, '.vida');
    mkdirSync(project);
    expect(await withGateTestContext([suites[0]!], root.dir, env, async (child) => child)).toBe(env);
    writeFileSync(path.join(project, STORAGE_ADMISSION_GATE_FILE), 'reader control');

    await withGateTestContext([suites[0]!], root.dir, env, async (child) => {
      expect(child.AGENT_RUNTIME_TEST_CONTEXT_ROOT).toBeDefined();
      expect(existsSync(path.join(child.AGENT_RUNTIME_TEST_CONTEXT_ROOT!, '.vida'))).toBe(false);
    });

    writeFileSync(path.join(project, 'project.yaml'), 'unfinished activation');
    expect(await withGateTestContext([suites[0]!], root.dir, env, async (child) => child)).toBe(env);
  } finally {
    cleanupOwnedWorkspace(root);
  }
});

test('explicit context, repository root and unrelated or mixed selections keep their own environment', async () => {
  const file = suites[0]!;

  for (const env of [{ AGENT_RUNTIME_TEST_CONTEXT_ROOT: 'context' }, { AGENT_RUNTIME_TEST_REPOSITORY_ROOT: 'repo' }]) {
    expect(await withGateTestContext([file], 'unused', env, async (child) => child)).toBe(env);
  }

  for (const files of [['tests/other.test.ts'], [file, 'tests/other.test.ts']]) {
    const env = {};
    expect(await withGateTestContext(files, 'unused', env, async (child) => child)).toBe(env);
  }
});
