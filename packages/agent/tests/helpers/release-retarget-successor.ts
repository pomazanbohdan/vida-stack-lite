import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { readPin } from '../../bin/bun.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import { linkFixturePath } from '../../tooling/admission-gate-fixture.js';
import { releaseState } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import { executeRelease, runCommand } from '../../../../tooling/agent/release-local.ts';
import { testInputBinding, verifyLocalPackTests } from '../../../../tooling/agent/release-assurance.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { sdkCompatibilityManifest } from '../../tooling/pack-sdk.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type RetargetCase,
  testFile,
  pending,
  folder,
  operation,
  version,
  archive,
  roots,
} from './release-retarget-core.ts';
import { fixture } from './release-retarget-fixture.ts';
import { pinRunningBun } from './release-retarget-target.ts';
import { read } from './release-retarget-data.ts';
import { write, metadata } from './release-retarget-candidate.ts';
import { preparedNativePairFixture } from './release-retarget-sealed.ts';
import { commitFixture } from './release-retarget-git.ts';

const sdkPackManifestExtra = {
  files: ['lib.js', 'dist/src/index.js'],
  scripts: {},
  main: './lib.js',
  types: './lib.js',
  engines: { bun: '1.4.5', node: '24.0.0', npm: '12.x' },
  dependencies: {},
};

const successorCases: RetargetCase[] = [
  [
    'SDK pack refuses archive corruption during requalification before recording packed bytes',
    async () => {
      const { root, input } = await fixture();
      const packageRoot = path.join(root, 'packages/agent');
      pinRunningBun(root, sdkPackManifestExtra);
      mkdirSync(path.join(packageRoot, 'node_modules'));
      linkFixturePath(
        path.join(packageRoot, 'node_modules/tar'),
        path.resolve(path.dirname(testFile), '../node_modules/tar'),
      );
      const pendingBefore = read(root, pending);
      write(root, folder + '/release.json', pendingBefore);
      const inputs = ['packages/agent/lib.js'];

      const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
        const file = `.tmp/${lane}-pack-proof.json`;
        write(root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

        return {
          lane,
          path: file,
          inputs,
          sha256: sha(read(root, file)),
          input_binding: testInputBinding(root, inputs),
        };
      });

      write(root, folder + '/tests.json', { operation_id: operation, version, tests });

      const contents = {
        'package/package.json': sdkCompatibilityManifest({ root: packageRoot }).bytes,
        'package/lib.js': read(root, 'packages/agent/lib.js'),
      };

      const packed = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

      const files = Object.entries(contents).map(([name, bytes]) => ({
        path: name.slice('package/'.length),
        size: bytes.length,
      }));

      let qualificationCount = 0;
      await assert.rejects(
        executeRelease({
          ...input,
          packOnly: true,
          distribution: 'npm',
          command: async (_command, args) => {
            assert.ok(args.includes('--pack'));
            write(root, archive, packed);

            return json(metadata(packed, files));
          },
          qualify: async (request) => {
            const qualification = await verifyLocalPackTests(request);

            if (++qualificationCount === 2) write(root, archive, packed.subarray(0, packed.length - 8));

            return qualification;
          },
        }),
      );
      assert.equal(qualificationCount, 2);
      const journal = releaseState(path.join(root, folder, 'release.json'));
      assert.equal(journal.status, 'failed');
      assert.equal(journal.tarball_sha256, undefined);
      assert.equal(journal.pack_metadata, undefined);
      assert.match(String(journal.error), /archive integrity differs/);
      assert.deepEqual(read(root, pending), pendingBefore);
    },
  ],
  [
    'sealed committed successor publishes the SDK package and refuses reuse on custody drift',
    async () => {
      const value = await preparedNativePairFixture(sdkPackManifestExtra);
      let complete = false;

      try {
        const { root, input } = value;
        const selectedVersion = '0.1.3';
        write(root, 'packages/agent/package.json', Buffer.from(value.recipe.manifest_after, 'base64'));
        const finalCommit = commitFixture(root);
        const repoRoot = path.resolve(path.dirname(testFile), '../../..');
        mkdirSync(path.join(root, 'packages/agent/node_modules'), { recursive: true });
        linkFixturePath(
          path.join(root, 'packages/agent/node_modules/tar'),
          path.join(repoRoot, 'packages/agent/node_modules/tar'),
        );
        const pair = await ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit });
        assert.equal(pair.linux.source_binding, value.recipe.expected_source_binding);
        const inputs = ['packages/agent/lib.js'];

        const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
          const file = '.tmp/' + lane + '-sealed-pack.json';
          write(root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

          return {
            lane,
            path: file,
            inputs,
            sha256: sha(read(root, file)),
            input_binding: testInputBinding(root, inputs),
          };
        });

        write(root, '.agent/work/agent-local-release/' + input.operation + '/tests.json', {
          operation_id: input.operation,
          version: selectedVersion,
          tests,
        });
        const tarballPath = '.tmp/releases/' + input.operation + '/vida-agent-' + selectedVersion + '.tgz';
        const sdkPackage = '.tmp/releases/' + input.operation + '/sdk-package';
        const sdk = sdkCompatibilityManifest({ root: path.join(root, 'packages/agent') }).bytes;
        let buildCalls = 0;
        let packCalls = 0;

        const command: typeof runCommand = async (_command, args, options) => {
          if (isStringValue(args[0]) && args[0].endsWith('build-package.ts')) {
            buildCalls++;
            assert.equal(existsSync(path.join(root, sdkPackage)), false);
            const packageRoot = options?.cwd;
            assert.ok(isStringValue(packageRoot));
            const distFile = path.join(packageRoot, 'dist', 'src', 'index.js');
            mkdirSync(path.dirname(distFile), { recursive: true });
            writeFileSync(distFile, 'export {};\n');
            const secondFile = path.join(packageRoot, 'dist', 'src', 'second.js');
            writeFileSync(secondFile, 'export const second = 1;\n');
            const manifestBytes = readFileSync(path.join(packageRoot, 'package.json'));
            const outputBytes = readFileSync(distFile);

            const receipt = {
              schema: 'CandidatePackageBuild/v1',
              version: selectedVersion,
              declared_node_engine: '24.0.0',
              declaration_runtime: 'bun',
              bun_version: readPin(packageRoot),
              production_entrypoints: ['dist/src/index.js'],
              test_issuers_shipped: false,
              schemas: 1,
              inputs: [{ path: 'package.json', bytes: manifestBytes.length, sha256: sha(manifestBytes) }],
              outputs: [
                { path: 'dist/src/index.js', bytes: outputBytes.length, sha256: sha(outputBytes) },
                {
                  path: 'dist/src/second.js',
                  bytes: readFileSync(secondFile).length,
                  sha256: sha(readFileSync(secondFile)),
                },
              ],
              dependency_custody: 'fixture',
            };

            writeFileSync(path.join(packageRoot, 'dist', 'sdk-formation.json'), json(receipt));

            return '{}';
          }

          assert.ok(args.includes('--pack'));
          packCalls++;
          const packRoot = options?.cwd;
          assert.ok(isStringValue(packRoot));
          assert.equal(packRoot, path.join(root, sdkPackage));

          const contents = {
            'package/package.json': sdk,
            'package/lib.js': readFileSync(path.join(packRoot, 'lib.js')),
          };

          const tarball = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());
          write(root, tarballPath, tarball);

          const files = Object.entries(contents).map(([name, data]) => ({
            path: name.slice('package/'.length),
            size: data.length,
          }));

          return json(metadata(tarball, files, selectedVersion));
        };

        const journalFile = '.agent/work/agent-local-release/' + input.operation + '/release.json';
        const pendingBefore = read(root, pending);

        const pack = () =>
          executeRelease({
            root,
            operation: input.operation,
            packOnly: true,
            distribution: 'npm',
            qualify: verifyLocalPackTests,
            command,
            env: process.env,
          });

        const sourceRead = releaseBoundary.readReleaseBytes;
        const stageReads = new Map<string, number>();
        const retainedReads = new Map<string, number>();
        let legacyStageReads = 0;

        const readWitness = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
          if (String(args[0]).includes('sdk-package-') && ['dist/src/index.js', 'dist/src/second.js'].includes(args[1]))
            stageReads.set(args[1], (stageReads.get(args[1]) ?? 0) + 1);

          if (args[0] === path.join(root, sdkPackage) && ['dist/src/index.js', 'dist/src/second.js'].includes(args[1]))
            retainedReads.set(args[1], (retainedReads.get(args[1]) ?? 0) + 1);

          return sourceRead(...args);
        });

        const originalFileRead = nodeFs.readFileSync;

        // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
        const legacyWitness = spyOn(nodeFs, 'readFileSync').mockImplementation(((
          ...args: Parameters<typeof nodeFs.readFileSync>
        ) => {
          const file = String(args[0]).replaceAll('\\', '/');

          if (file.includes('sdk-package-') && /\/dist\/src\/(index|second)\.js$/.test(file)) legacyStageReads++;

          return originalFileRead(...args);
        }) as typeof nodeFs.readFileSync);

        let result: Awaited<ReturnType<typeof pack>>;

        try {
          result = await pack();
        } finally {
          legacyWitness.mockRestore();
          readWitness.mockRestore();
        }

        assert.equal(stageReads.get('dist/src/index.js'), 1);
        assert.equal(stageReads.get('dist/src/second.js'), 1);
        assert.equal(retainedReads.get('dist/src/index.js'), 1);
        assert.equal(retainedReads.get('dist/src/second.js'), 1);
        assert.equal(legacyStageReads, 0);
        console.error('SDK_DIST_READS stage_each=1 post_pack_each=1 stage_legacy=0');
        assert.equal(result.status, 'awaiting_assurance');
        const journalBytes = read(root, journalFile);
        const journal: unknown = JSON.parse(journalBytes.toString('utf8'));
        assert.ok(isObjectValue(journal) && journal !== null && 'source_binding' in journal);
        assert.equal(journal.source_binding, value.recipe.expected_source_binding);
        assert.deepEqual(read(root, pending), pendingBefore);
        assert.ok(existsSync(path.join(root, tarballPath)));
        assert.ok(existsSync(path.join(root, sdkPackage, 'dist', 'sdk-formation.json')));
        const tarballBytes = read(root, tarballPath);
        const firstOutput = path.join(root, sdkPackage, 'dist/src/index.js');
        const firstBytes = readFileSync(firstOutput);

        const assertCustody = async () => {
          await assert.rejects(pack(), /SDK package custody differs; preserve UNKNOWN/);
          assert.deepEqual(read(root, journalFile), journalBytes);
          assert.deepEqual(read(root, pending), pendingBefore);
          assert.deepEqual(read(root, tarballPath), tarballBytes);
        };

        try {
          writeFileSync(firstOutput, Buffer.alloc(firstBytes.length, 120));
          await assertCustody();
        } finally {
          writeFileSync(firstOutput, firstBytes);
        }

        try {
          writeFileSync(firstOutput, Buffer.concat([firstBytes, Buffer.from('x')]));
          await assertCustody();
        } finally {
          writeFileSync(firstOutput, firstBytes);
        }

        try {
          nodeFs.truncateSync(firstOutput, 64 * 1024 * 1024 + 1);
          await assertCustody();
        } finally {
          writeFileSync(firstOutput, firstBytes);
        }

        const extra = path.join(root, sdkPackage, 'dist/src/extra.js');

        try {
          writeFileSync(extra, 'unexpected');
          await assertCustody();
        } finally {
          rmSync(extra, { force: true });
        }

        const held = firstOutput + '.held';

        try {
          renameSync(firstOutput, held);
          await assertCustody();
        } finally {
          renameSync(held, firstOutput);
        }

        try {
          renameSync(firstOutput, held);
          nodeFs.linkSync(held, firstOutput);
          await assertCustody();
        } finally {
          rmSync(firstOutput, { force: true });
          renameSync(held, firstOutput);
        }

        const srcDir = path.join(root, sdkPackage, 'dist/src');
        const heldDir = path.join(root, '.tmp/held-sdk-src');

        try {
          renameSync(srcDir, heldDir);
          symlinkSync(heldDir, srcDir, process.platform === 'win32' ? 'junction' : 'dir');
          await assertCustody();
        } finally {
          rmSync(srcDir, { force: true });
          renameSync(heldDir, srcDir);
        }

        const sdkRoot = path.join(root, sdkPackage);
        const heldRoot = path.join(root, '.tmp/held-sdk-root');

        try {
          renameSync(sdkRoot, heldRoot);
          symlinkSync(heldRoot, sdkRoot, process.platform === 'win32' ? 'junction' : 'dir');
          await assertCustody();
        } finally {
          rmSync(sdkRoot, { force: true });
          renameSync(heldRoot, sdkRoot);
        }

        const heldMidScan = path.join(root, '.tmp/held-sdk-output');

        for (const change of ['output', 'membership', 'removal'] as const) {
          let injected = false;

          const drift = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
            const bytes = sourceRead(...args);

            if (!injected && args[0] === path.join(root, sdkPackage) && args[1] === 'dist/src/second.js') {
              injected = true;

              if (change === 'output') writeFileSync(firstOutput, Buffer.alloc(firstBytes.length, 121));
              else if (change === 'membership') writeFileSync(extra, 'added during scan');
              else renameSync(firstOutput, heldMidScan);
            }

            return bytes;
          });

          try {
            await assertCustody();
            assert.ok(injected);
          } finally {
            drift.mockRestore();

            if (existsSync(heldMidScan)) renameSync(heldMidScan, firstOutput);
            writeFileSync(firstOutput, firstBytes);
            rmSync(extra, { force: true });
          }
        }

        let lateOutputReads = 0;
        let lateDriftInjected = false;

        const lateDrift = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
          const bytes = sourceRead(...args);

          if (args[0] === sdkRoot && args[1] === 'dist/src/index.js') lateOutputReads++;

          if (!lateDriftInjected && lateOutputReads === 1 && args[1] === 'packages/agent/package.json') {
            lateDriftInjected = true;
            writeFileSync(firstOutput, Buffer.alloc(firstBytes.length, 122));
          }

          return bytes;
        });

        try {
          await assertCustody();
          assert.ok(lateDriftInjected);
          assert.equal(lateOutputReads, 1, 'sealed input checking must not leave output drift to the post-pack pass');
        } finally {
          lateDrift.mockRestore();
          writeFileSync(firstOutput, firstBytes);
        }

        const link = path.join(root, sdkPackage, 'node_modules');
        renameSync(link, link + '.retained');

        try {
          await assert.rejects(pack(), /SDK package custody differs; preserve UNKNOWN.*node_modules/);
        } finally {
          renameSync(link + '.retained', link);
        }

        assert.deepEqual(read(root, journalFile), journalBytes);
        assert.deepEqual(read(root, pending), pendingBefore);
        assert.deepEqual(read(root, tarballPath), tarballBytes);
        assert.equal(buildCalls, 1);
        assert.equal(packCalls, 1);
        complete = true;
      } finally {
        if (complete) {
          rmSync(value.root, { recursive: true, force: true });
          roots.delete(value.root);
        }
      }
    },
  ],
  [
    'sealed committed successor refuses unavailable inputs and incomplete SDK publication',
    async () => {
      const value = await preparedNativePairFixture(sdkPackManifestExtra);
      let complete = false;

      try {
        const { root, input } = value;
        const selectedVersion = '0.1.3';
        write(root, 'packages/agent/package.json', Buffer.from(value.recipe.manifest_after, 'base64'));
        const finalCommit = commitFixture(root);
        await ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit });
        const inputs = ['packages/agent/lib.js'];

        const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
          const file = '.tmp/' + lane + '-sealed-denied.json';
          write(root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

          return {
            lane,
            path: file,
            inputs,
            sha256: sha(read(root, file)),
            input_binding: testInputBinding(root, inputs),
          };
        });

        write(root, '.agent/work/agent-local-release/' + input.operation + '/tests.json', {
          operation_id: input.operation,
          version: selectedVersion,
          tests,
        });
        const journalFile = '.agent/work/agent-local-release/' + input.operation + '/release.json';
        const pendingBefore = read(root, pending);
        const dependencies = path.join(root, 'packages/agent/node_modules');
        mkdirSync(dependencies);
        const journalBeforeBuild = read(root, journalFile);
        await assert.rejects(
          executeRelease({
            root,
            operation: input.operation,
            packOnly: true,
            distribution: 'npm',
            qualify: verifyLocalPackTests,
            env: process.env,
            command: async (_command, args, options) => {
              assert.ok(args[0]?.endsWith('build-package.ts'));
              assert.ok(isStringValue(options?.cwd));
              write(options.cwd, 'fixture.txt', 'changed unpackaged Source\n');

              return '{}';
            },
          }),
          /SDK package custody differs; preserve UNKNOWN.*Source inventory differs/,
        );
        assert.deepEqual(read(root, journalFile), journalBeforeBuild);
        assert.equal(existsSync(path.join(root, '.tmp/releases', input.operation, 'sdk-package')), false);
        renameSync(dependencies, dependencies + '.fixture');

        const command: typeof runCommand = async () => {
          throw new Error('pack owner must not run without qualified SDK inputs');
        };

        await assert.rejects(
          executeRelease({
            root,
            operation: input.operation,
            packOnly: true,
            distribution: 'npm',
            qualify: verifyLocalPackTests,
            command,
            env: process.env,
          }),
          /dependency inputs are unavailable/,
        );
        assert.deepEqual(read(root, pending), pendingBefore);
        const journal: unknown = JSON.parse(read(root, journalFile).toString('utf8'));
        assert.ok(isObjectValue(journal) && journal !== null && 'error' in journal);
        assert.match(String(journal.error), /dependency inputs are unavailable/);
        assert.equal(existsSync(path.join(root, '.tmp/releases', input.operation, 'sdk-package')), false);
        assert.equal(existsSync(path.join(root, '.tmp/releases', input.operation, 'pack.json')), false);
        assert.equal(
          existsSync(path.join(root, '.tmp/releases', input.operation, 'vida-agent-' + selectedVersion + '.tgz')),
          false,
        );
        complete = true;
      } finally {
        if (complete) {
          rmSync(value.root, { recursive: true, force: true });
          roots.delete(value.root);
        }
      }
    },
  ],
];

export { successorCases };
