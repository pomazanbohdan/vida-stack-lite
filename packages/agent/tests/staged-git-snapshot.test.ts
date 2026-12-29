import { stagedHistoryEnvironment } from '../tooling/knip-precommit.js';
import { rejects } from 'node:assert/strict';
import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stagedTaskProof } from '../tooling/task-proof.js';
import { withStagedGitSnapshot } from '../tooling/staged-git-snapshot.js';

interface Fixture {
  readonly root: string;
  readonly cleanup: () => void;
}

function command(root: string, args: readonly string[], input?: string, env: NodeJS.ProcessEnv = process.env): string {
  const spawnOptions = { cwd: root, env, encoding: 'utf8' as const, windowsHide: true };

  if (input !== undefined) Object.assign(spawnOptions, { input });

  const result = spawnSync('git', [...args], spawnOptions);

  if (result.error || result.signal || result.status !== 0)
    throw new Error(`git ${args[0] ?? 'command'} failed: ${result.stderr ?? result.error?.message ?? result.signal}`);

  return result.stdout;
}

function commitBaseline(root: string) {
  command(root, ['-c', 'user.email=fixture@example.invalid', '-c', 'user.name=Fixture', 'commit', '-qm', 'baseline']);
}

function fixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), 'vida staged snapshot '));
  mkdirSync(path.join(root, 'src'));
  writeFileSync(path.join(root, 'src/value.ts'), 'export const value = "base";\n');
  writeFileSync(path.join(root, 'src/deleted.ts'), 'export const deleted = true;\n');
  command(root, ['init', '-q']);
  command(root, ['add', '.']);
  commitBaseline(root);

  return { root, cleanup: () => rmSync(root, { recursive: true, force: true }) };
}

function indexFile(root: string): string {
  return path.resolve(root, command(root, ['rev-parse', '--git-path', 'index']).trim());
}

describe('staged Git snapshot', () => {
  test('only staged CRAP history suites read pinned objects with independent refs and index', async () => {
    const current = fixture();

    try {
      const commit = command(current.root, ['rev-parse', 'HEAD']).trim();
      const index = readFileSync(indexFile(current.root));
      await withStagedGitSnapshot({
        repositoryRoot: current.root,
        run: ({ snapshotRoot, env }) => {
          const forSuite = (name: string) =>
            stagedHistoryEnvironment(current.root, snapshotRoot, {
              ...env,
              VIDA_ISOLATED_TEST_FILE: path.join(snapshotRoot, 'packages/agent/tests', name),
            });

          expect(forSuite('coverage-gate-cli.test.ts').GIT_DIR).toBeUndefined();

          for (const suite of ['crap-applicability.test.ts', 'crap-gate-cli.test.ts']) {
            const isolated = forSuite(suite);
            const git = (...args: string[]) => command(snapshotRoot, args, undefined, isolated);
            expect(git('show', commit + ':src/value.ts')).toBe('export const value = "base";\n');
            expect(git('for-each-ref').trim()).toBe('');
            expect(git('ls-files')).toBe('');
            git('add', 'src/value.ts');
            expect(git('ls-files').trim()).toBe('src/value.ts');
          }
        },
      });
      expect(readFileSync(indexFile(current.root))).toEqual(index);
    } finally {
      current.cleanup();
    }
  });

  test('requires staged implementation and test content in the same task snapshot', async () => {
    const current = fixture();

    try {
      const stage = (file: string, body: string) => {
        const target = path.join(current.root, 'packages/agent', file);
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, body);
        command(current.root, ['add', '--', target]);
      };

      const check = (reuse?: string) =>
        withStagedGitSnapshot({
          repositoryRoot: current.root,
          run: (snapshot) => stagedTaskProof(snapshot, true, reuse),
        });

      await rejects(check(), /implementation task/u);
      stage('src/value.ts', 'export const value = true;');
      stage('tests/helpers/value.ts', 'export const fixture = true;');
      await rejects(check(), /matching test architecture/u);
      const file = 'tests/value.test.ts';
      const suite = "import {test,expect} from 'bun:test'; import { value } from '../src/value'; ";
      const body = "test('value', () => expect(value).toBe(true));";
      const why = JSON.stringify([{ test: 'packages/agent/' + file, defect: 'value is not true' }]);

      const proof = (source: string, module = 'value.ts', extra = '') =>
        stagedTaskProof(
          {
            snapshotRoot: current.root,
            env: {},
            trackedFiles: ['packages/agent/src/' + module, 'packages/agent/' + file],
            stagedDelta:
              ':000000 100644 000 abc A\0packages/agent/src/' +
              module +
              '\0:000000 100644 000 def A\0packages/agent/tests/value.test.ts\0' +
              extra,
            previousBlob: () => {
              throw new Error('Unexpected preimage');
            },
            stagedText: (name) => (name.endsWith(file) ? source : 'export const value=true;'),
          },
          true,
          why,
        );

      for (const [source, message] of [
        [suite.replace('{ value }', '{ type value }') + body, /unrelated/u],
        [suite + "test('empty',()=>{});", /empty test/u],
        [suite.replace('../src/value', '../src/other') + body, /unrelated/u],
        [suite + body + body.replace("'value'", "'copy'"), /duplicate/u],
        [suite + body.replace('test(', 'test.skip('), /disabled/u],
        [suite + body.replace('test(', 'test.if(false)('), /disabled/u],
        [suite + body.replace('test(', 'test.skipIf(true)('), /disabled/u],
        [suite + "describe.skip('group',()=>{" + body + '});', /disabled/u],
        [suite + 'export const helper = value;', /registration/u],
      ] as const) {
        expect(() => proof(source)).toThrow(message);
      }

      expect(() => proof(suite + body, 'value.ts', ':000000 100644 000 aaa A\0packages/agent/src/other.ts\0')).toThrow(
        /Uncovered staged sources/u,
      );
      expect(proof(suite.replace('../src/value', '../src/value.js') + body, 'value.tsx')?.sources).toEqual([
        'packages/agent/src/value.tsx',
      ]);
      const table = proof(suite + "test.each([true,false])('case %s',v=>expect(value).toBe(v));");
      expect(table?.registrations).toEqual([{ file: 'packages/agent/' + file, before: 0, after: 1 }]);
      stage(file, suite + body + "test('negative',()=>expect(value).not.toBe(false));");
      await rejects(check(), /defect they catch/u);
      await check(why);
      commitBaseline(current.root);
      stage('src/value.ts', 'export const value = false;');
      stage(
        file,
        suite + body.replace("'value'", "'new label'") + "test('negative',()=>expect(value).not.toBe(false));  ",
      );
      await rejects(check(), /cosmetic/u);
      stage('src/value.ts', 'export const value: boolean = true;');
      stage(file, suite + body);
      await rejects(check(), /Removed test registrations need equivalent replacement proof/u);

      const testPath = 'packages/agent/' + file;

      const proofRecord = {
        test: testPath,
        case: 'value',
        criterion: 'The value is true and therefore never false.',
        replaces: { test: testPath, line: 1, column: suite.length + body.length + 1 },
      };

      const result = await check(JSON.stringify([proofRecord]));

      expect(result?.replacements).toMatchObject([{ ...proofRecord, removedTitle: "'negative'" }]);
    } finally {
      current.cleanup();
    }
  });

  test('materializes exact staged bytes and deletions while preserving partial staging and index custody', async () => {
    const current = fixture();

    try {
      const staged = 'export const value = "staged A";\n';
      const worktree = 'export const value = "worktree B";\n';
      writeFileSync(path.join(current.root, 'src/value.ts'), staged);
      command(current.root, ['add', '--', 'src/value.ts']);
      writeFileSync(path.join(current.root, 'src/value.ts'), worktree);
      command(current.root, ['rm', '--cached', '--', 'src/deleted.ts']);

      const index = indexFile(current.root);
      const before = readFileSync(index);
      const dependencyRoot = path.join(current.root, 'installed', 'node_modules');
      mkdirSync(dependencyRoot, { recursive: true });
      writeFileSync(path.join(dependencyRoot, 'marker'), 'installed dependency');
      let snapshotRoot = '';

      const files = await withStagedGitSnapshot({
        repositoryRoot: current.root,
        dependencyMounts: [{ workspaceRelativePath: 'packages/agent', installedNodeModules: dependencyRoot }],
        inspect: (snapshot) => {
          expect(existsSync(snapshot.snapshotRoot)).toBe(false);
          expect(snapshot.stagedText('src/value.ts')).toBe(staged);
          expect(snapshot.stagedText('src/deleted.ts')).toBeUndefined();
          snapshotRoot = snapshot.snapshotRoot;
        },
        run: ({ snapshotRoot: capturedRoot, trackedFiles }) => {
          expect(capturedRoot).toBe(snapshotRoot);
          expect(readFileSync(path.join(capturedRoot, 'src/value.ts'), 'utf8')).toBe(staged);
          expect(() => readFileSync(path.join(capturedRoot, 'src/deleted.ts'), 'utf8')).toThrow();
          expect(readFileSync(path.join(capturedRoot, 'packages/agent/node_modules/marker'), 'utf8')).toBe(
            'installed dependency',
          );
          expect(trackedFiles).toContain('src/value.ts');
          expect(trackedFiles).not.toContain('src/deleted.ts');

          return trackedFiles;
        },
      });

      expect(files).toContain('src/value.ts');
      expect(snapshotRoot).not.toBe('');
      expect(existsSync(snapshotRoot)).toBe(false);
      expect(readFileSync(path.join(current.root, 'src/value.ts'), 'utf8')).toBe(worktree);
      expect(readFileSync(path.join(current.root, 'src/deleted.ts'), 'utf8')).toContain('deleted');
      expect(readFileSync(index)).toEqual(before);
      expect(command(current.root, ['diff', '--cached', '--name-only', '-z'])).toContain('src/value.ts');
      expect(command(current.root, ['diff', '--name-only', '-z'])).toContain('src/value.ts');
    } finally {
      current.cleanup();
    }
  });

  test('rejects a missing task before materialization and dependency mounting', async () => {
    const current = fixture();

    try {
      const index = indexFile(current.root);
      const before = readFileSync(index);
      let temporary = '';
      await rejects(
        withStagedGitSnapshot({
          repositoryRoot: current.root,
          dependencyMounts: [{ workspaceRelativePath: 'missing', installedNodeModules: 'missing' }],
          inspect: (snapshot) => {
            temporary = path.dirname(snapshot.snapshotRoot);
            expect(existsSync(snapshot.snapshotRoot)).toBe(false);
            stagedTaskProof(snapshot, true);
          },
          run: () => {
            throw new Error('unexpected materialization');
          },
        }),
        /implementation task/u,
      );
      expect(temporary).not.toBe('');
      expect(existsSync(temporary)).toBe(false);
      expect(readFileSync(index)).toEqual(before);
    } finally {
      current.cleanup();
    }
  });

  test('uses the active GIT_INDEX_FILE instead of the default worktree index', async () => {
    const current = fixture();

    try {
      const alternateIndex = path.join(current.root, 'alternate-index');
      const index = indexFile(current.root);
      writeFileSync(alternateIndex, readFileSync(index));
      const gitEnv = { ...process.env, GIT_INDEX_FILE: 'alternate-index' };
      const staged = 'export const value = "alternate staged";\n';
      writeFileSync(path.join(current.root, 'src/value.ts'), staged);
      command(current.root, ['add', '--', 'src/value.ts'], undefined, gitEnv);
      const defaultIndexBefore = readFileSync(index);
      const activeIndexBefore = readFileSync(alternateIndex);

      await withStagedGitSnapshot({
        repositoryRoot: current.root,
        gitEnv,
        run: ({ snapshotRoot }) => {
          expect(readFileSync(path.join(snapshotRoot, 'src/value.ts'), 'utf8')).toBe(staged);
        },
      });

      expect(readFileSync(alternateIndex)).toEqual(activeIndexBefore);
      expect(readFileSync(index)).toEqual(defaultIndexBefore);
      expect(command(current.root, ['show', ':src/value.ts'])).toContain('base');
      expect(command(current.root, ['show', ':src/value.ts'], undefined, gitEnv)).toBe(staged);
    } finally {
      current.cleanup();
    }
  });

  test('detects index drift after a failed check and cleans the owned snapshot', async () => {
    const current = fixture();

    try {
      writeFileSync(path.join(current.root, 'src/value.ts'), 'export const value = "staged A";\n');
      command(current.root, ['add', '--', 'src/value.ts']);
      const worktree = 'export const value = "worktree B";\n';
      writeFileSync(path.join(current.root, 'src/value.ts'), worktree);
      let snapshotRoot = '';

      let failure: unknown;

      try {
        await withStagedGitSnapshot({
          repositoryRoot: current.root,
          run: ({ snapshotRoot: capturedRoot }) => {
            snapshotRoot = capturedRoot;
            command(current.root, ['add', '--', 'src/value.ts']);
            throw new Error('child check failed');
          },
        });
      } catch (error) {
        failure = error;
      }

      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('Expected child and custody failures.');
      expect(failure.errors).toHaveLength(2);
      const childFailure: unknown = failure.errors[0];
      const custodyFailure: unknown = failure.errors[1];
      expect(childFailure).toMatchObject({ message: 'child check failed' });
      expect(custodyFailure).toBeInstanceOf(Error);

      if (!(custodyFailure instanceof Error)) throw new Error('Expected index custody failure.');
      expect(custodyFailure.message).toMatch(/index (?:identity )?changed/u);

      expect(snapshotRoot).not.toBe('');
      expect(existsSync(snapshotRoot)).toBe(false);
      expect(readFileSync(path.join(current.root, 'src/value.ts'), 'utf8')).toBe(worktree);
      expect(command(current.root, ['show', ':src/value.ts'])).toBe(worktree);
    } finally {
      current.cleanup();
    }
  });

  test('uses raw staged blobs despite an active smudge filter', async () => {
    const current = fixture();

    try {
      command(current.root, ['config', 'filter.uppercase.clean', 'cat']);
      command(current.root, ['config', 'filter.uppercase.smudge', 'tr a-z A-Z']);
      writeFileSync(path.join(current.root, '.gitattributes'), 'src/*.ts filter=uppercase\n');
      const staged = 'export const value = "staged lowercase";\n';
      writeFileSync(path.join(current.root, 'src/value.ts'), staged);
      command(current.root, ['add', '--', '.gitattributes', 'src/value.ts']);
      expect(command(current.root, ['cat-file', '--filters', ':src/value.ts'])).toBe(staged.toUpperCase());
      let snapshotRoot = '';
      await withStagedGitSnapshot({
        repositoryRoot: current.root,
        run: ({ snapshotRoot: capturedRoot }) => {
          snapshotRoot = capturedRoot;
          expect(readFileSync(path.join(capturedRoot, 'src/value.ts'), 'utf8')).toBe(staged);
          expect(lstatSync(path.join(capturedRoot, 'src/value.ts')).mode & 0o111).toBe(0);
        },
      });
      expect(snapshotRoot).not.toBe('');
      expect(existsSync(snapshotRoot)).toBe(false);
      expect(readFileSync(path.join(current.root, 'src/value.ts'), 'utf8')).toBe(staged);
    } finally {
      current.cleanup();
    }
  });

  test('preserves a replaced temporary directory and fails cleanup closed', async () => {
    const current = fixture();
    let movedRoot = '';
    let replacementRoot = '';

    try {
      await Promise.resolve(
        expect(
          withStagedGitSnapshot({
            repositoryRoot: current.root,
            run: ({ snapshotRoot }) => {
              replacementRoot = path.dirname(snapshotRoot);
              movedRoot = `${replacementRoot}-moved`;
              renameSync(replacementRoot, movedRoot);
              mkdirSync(replacementRoot);
            },
          }),
        ).rejects.toThrow(/temporary directory changed identity/u),
      );
      expect(existsSync(replacementRoot)).toBe(true);
      expect(existsSync(movedRoot)).toBe(true);
    } finally {
      if (replacementRoot && existsSync(replacementRoot)) rmSync(replacementRoot, { recursive: true, force: true });

      if (movedRoot && existsSync(movedRoot)) rmSync(movedRoot, { recursive: true, force: true });
      current.cleanup();
    }
  });

  test('rejects conflict, symlink, and submodule index entries before invoking checks', async () => {
    const { root, cleanup } = fixture();

    const expectRefusal = async (reason: RegExp) => {
      let invoked = false;
      await Promise.resolve(
        expect(
          withStagedGitSnapshot({
            repositoryRoot: root,
            run: () => {
              invoked = true;
            },
          }),
        ).rejects.toThrow(reason),
      );
      expect(invoked).toBe(false);
    };

    try {
      const oid = command(root, ['rev-parse', 'HEAD:src/value.ts']).trim();
      command(root, ['update-index', '--force-remove', '--', 'src/value.ts']);
      command(root, ['update-index', '--index-info'], `100644 ${oid} 1\tsrc/value.ts\n100644 ${oid} 2\tsrc/value.ts\n`);
      await expectRefusal(/unresolved entry/u);
      command(root, ['read-tree', 'HEAD']);
      const linkBlob = command(root, ['hash-object', '-w', '--stdin'], 'value.ts').trim();
      command(root, ['update-index', '--add', '--cacheinfo', '120000,' + linkBlob + ',src/link.ts']);
      await expectRefusal(/link or submodule/u);
      command(root, ['read-tree', 'HEAD']);
      const head = command(root, ['rev-parse', 'HEAD']).trim();
      command(root, ['update-index', '--add', '--cacheinfo', '160000,' + head + ',src/nested']);
      await expectRefusal(/link or submodule/u);
    } finally {
      cleanup();
    }
  });
});
