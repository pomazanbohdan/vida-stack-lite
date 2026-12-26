import assert from 'node:assert/strict';
import { existsSync, cpSync, closeSync, openSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { nativeProducerJob, nativeProducerTarget } from '../../tooling/admission-gate-fixture.js';
import { dependencyCacheFixture } from './release-retarget-fixtures.ts';
import { releaseDigest as sha } from '../../src/config/local-release-artifacts-boundary.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import { isUnknownSynchronousChild } from './synchronous-child-outcome.ts';
import { withWorkspaceDatabaseClose } from '../../src/config/workspace-database-raw.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type RetargetCase, custody, testFile, operation, version, roots } from './release-retarget-core.ts';
import { fixture } from './release-retarget-fixture.ts';
import { pinRunningBun, targetCandidateFixture } from './release-retarget-target.ts';
import { write, requestForCI } from './release-retarget-candidate.ts';
import { ciContext, nativeBuildEnvironment } from './release-retarget-ci.ts';
import { read, isArchiveReader } from './release-retarget-data.ts';

const buildCases: RetargetCase[] = [
  [
    'native build reports the failed build child and retains its issued intent',
    async () => {
      const deadline = performance.now() + 4000;
      const target = process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';
      const job = process.platform === 'win32' ? 'native-windows-x64' : 'native-linux-x64';

      for (const oversized of [false, true]) {
        const value = await fixture();
        pinRunningBun(value.root, { scripts: { 'ci:pinned': 'bun fail-ci.ts' } });
        write(
          value.root,
          'packages/agent/fail-ci.ts',
          `${oversized ? "console.error('x'.repeat(8 * 1024 * 1024 + 1));" : ''} console.log('build stdout marker'); console.error('build stderr marker'); process.exit(7);\n`,
        );
        const request = requestForCI({ ...value.input, context: ciContext, target });
        const base = mkdtempSync(path.join(tmpdir(), 'vida-native-build-failure-'));
        const temporary = path.join(base, 'runner');
        const source = path.join(temporary, 'source');
        const checkout = path.join(base, 'checkout');
        mkdirSync(temporary);
        cpSync(value.root, source, { recursive: true });
        cpSync(value.root, checkout, { recursive: true });
        const commit = 'a'.repeat(40);
        const stdoutFile = path.join(base, 'stdout');
        const stderrFile = path.join(base, 'stderr');

        if (performance.now() >= deadline) {
          custody.outcomeUnknown = true;
          assert.fail('Native build fixture deadline elapsed before child; retain fixture: ' + base);
        }

        const stdoutFd = openSync(stdoutFile, 'wx');
        let result: ReturnType<typeof spawnSync>;

        try {
          result = withWorkspaceDatabaseClose(
            stdoutFd,
            () => {
              const stderrFd = openSync(stderrFile, 'wx');

              return withWorkspaceDatabaseClose(
                stderrFd,
                () =>
                  spawnSync(
                    process.execPath,
                    [
                      path.resolve(path.dirname(testFile), '../../../tooling/agent/native-ci-delivery.ts'),
                      '--phase',
                      'native-build',
                    ],
                    {
                      stdio: ['ignore', stdoutFd, stderrFd],
                      timeout: Math.max(1, Math.floor(deadline - performance.now())),
                      env: {
                        ...process.env,
                        ...nativeBuildEnvironment(request, commit),
                        GITHUB_JOB: job,
                        GITHUB_RUN_ID: '123',
                        GITHUB_RUN_ATTEMPT: '1',
                        VIDA_CI_CACHE_ID: '1',
                        VIDA_CI_CACHE_KEY: 'vida-bun-install-v1-lock-bun-' + Bun.version + '-' + 'a'.repeat(64),
                        VIDA_CI_CACHE_REF: 'refs/heads/main',
                        VIDA_CI_CACHE_VERSION: 'inert fixture cache version',
                        VIDA_CI_CACHE_BYTES: '1',
                        VIDA_CI_CACHE_RESTORE: 'miss',
                        VIDA_CI_CACHE_MATCHED_KEY: '',
                        VIDA_CI_CACHE_SAVE: 'confirmed',
                        VIDA_CI_CACHE_SAVE_ACTION: 'success',
                        VIDA_CI_SOURCE_ROOT: source,
                        GITHUB_WORKSPACE: checkout,
                        RUNNER_TEMP: temporary,
                      },
                    },
                  ),
                closeSync,
                'native build stderr cleanup failed',
              );
            },
            closeSync,
            'native build stdout cleanup failed',
          );
        } catch (error) {
          custody.outcomeUnknown = true;
          throw error;
        }

        if (isUnknownSynchronousChild(result) || performance.now() >= deadline) {
          custody.outcomeUnknown = true;
          assert.fail('UNKNOWN native build child; retain fixture: ' + base);
        }

        const stdout = readFileSync(stdoutFile, 'utf8');
        const stderr = readFileSync(stderrFile, 'utf8');
        assert.equal(result.status, 1, stderr + stdout);
        assert.match(stdout, /"status": "issued"/);

        if (oversized) {
          assert.match(stderr, /Native build diagnostics failed:.*unsafe\/oversized CI file/);
          assert.match(stderr, /build stdout marker/);
        } else {
          assert.match(stdout, /build stdout marker/, stderr);
        }

        assert.match(stderr, /build stderr marker/);
        assert.match(stderr, /Command failed: run ci:pinned/);
        const operationRoot = path.join(temporary, 'vida-ci-operation-123-1');
        assert.equal(existsSync(path.join(operationRoot, 'phases/native-build.intent.json')), true);
        assert.equal(existsSync(path.join(operationRoot, 'phases/native-build.result.json')), false);
      }
    },
  ],
  [
    'the native producer emits candidate beside the formation result and archive',
    async () => {
      const value = await fixture();
      pinRunningBun(value.root, {});
      write(value.root, 'packages/agent/tooling/install-windows.ps1', '# inert windows installer\n');
      const item = await targetCandidateFixture(value.root, nativeProducerTarget());
      const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
      assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));
      const sourceRoot = path.resolve(path.dirname(testFile), '../../..');

      const readerEntry = createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve(
        '@openclaw/fs-safe/archive',
      );

      const reader: unknown = await import(readerEntry);
      assert.ok(isArchiveReader(reader), 'qualified archive reader is unavailable');
      const tar = path.join(value.root, descriptor.archive);

      const manifestBytes = await reader.readArchiveEntry(tar, 'package/dist/standalone/manifest.json', {
        kind: 'tar',
        maxBytes: 8 * 1024 * 1024,
      });

      const manifest: unknown = JSON.parse(manifestBytes.toString());
      assert.ok(isFixtureRecord(manifest) && isFixtureRecord(manifest.asset) && isStringValue(manifest.asset.file));

      const asset = await reader.readArchiveEntry(tar, 'package/dist/standalone/' + manifest.asset.file, {
        kind: 'tar',
        maxBytes: 1024 * 1024,
      });

      write(value.root, 'packages/agent/dist/standalone/manifest.json', manifestBytes);
      write(value.root, 'packages/agent/dist/standalone/' + manifest.asset.file, asset);
      const request = requestForCI({ ...value.input, context: ciContext, target: nativeProducerTarget() });

      const candidate = {
        operation_id: operation,
        version,
        source_binding: request.source_binding,
        pack_metadata: descriptor.pack_metadata,
        archive_sha256: sha(item.bytes),
        manifest_sha256: sha(manifestBytes),
        manifest,
      };

      const base = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-producer-'));
      roots.add(base);
      const temporary = path.join(base, 'runner');
      const source = path.join(temporary, 'source');
      const checkout = path.join(base, 'checkout');
      mkdirSync(temporary);
      cpSync(value.root, source, { recursive: true });
      cpSync(value.root, checkout, { recursive: true });
      const operationRoot = path.join(temporary, 'vida-ci-operation-123-1');
      mkdirSync(operationRoot);
      write(operationRoot, 'candidate.json', candidate);
      write(operationRoot, 'output/vida-agent-' + version + '.tgz', item.bytes);
      write(operationRoot, 'package/dist/standalone/manifest.json', manifestBytes);
      write(operationRoot, 'package/dist/standalone/' + manifest.asset.file, asset);
      const key = 'vida-bun-install-v1-lock-bun-' + Bun.version + '-' + 'a'.repeat(64);
      const cache = { ...dependencyCacheFixture(), key };
      write(operationRoot, 'phases/native-build.result.json', {
        schema: 'VidaCIPhaseResult/v2',
        request_id: request.request_id,
        run_id: '123',
        run_attempt: 1,
        source_binding: request.source_binding,
        archive_sha256: candidate.archive_sha256,
        phase: 'native-build',
        status: 'passed',
        dependency_cache: cache,
      });
      const output = path.join(base, 'github-output');
      writeFileSync(output, '');
      const commit = 'a'.repeat(40);

      const environment = {
        ...process.env,
        ...nativeBuildEnvironment(request, commit),
        GITHUB_JOB: nativeProducerJob(),
        GITHUB_RUN_ID: '123',
        GITHUB_RUN_ATTEMPT: '1',
        VIDA_CI_CACHE_ID: '1',
        VIDA_CI_CACHE_KEY: key,
        VIDA_CI_CACHE_REF: 'refs/heads/main',
        VIDA_CI_CACHE_VERSION: cache.version,
        VIDA_CI_CACHE_BYTES: '1',
        VIDA_CI_CACHE_RESTORE: 'miss',
        VIDA_CI_CACHE_MATCHED_KEY: '',
        VIDA_CI_CACHE_SAVE: 'confirmed',
        VIDA_CI_CACHE_SAVE_ACTION: 'success',
        VIDA_CI_SOURCE_ROOT: source,
        GITHUB_WORKSPACE: checkout,
        RUNNER_TEMP: temporary,
        GITHUB_OUTPUT: output,
      };

      const preload = path.join(base, 'mock-sdk.mjs');
      const sdkOwner = pathToFileURL(path.join(sourceRoot, 'packages/agent/tooling/pack-sdk.ts')).href;
      const producerOwner = path.join(sourceRoot, 'tooling/agent/native-ci-delivery.ts');
      writeFileSync(
        preload,
        `
import { mock } from 'bun:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const sdk = await import(${JSON.stringify(sdkOwner)});
mock.module(${JSON.stringify(sdkOwner)}, () => ({
  ...sdk,
  packSdkCompatibility: async ({ destination }) => {
    const archive = path.join(destination, 'fixture-sdk.tgz');
    writeFileSync(archive, 'inert SDK archive');
    return { archive, manifest: { value: { version: ${JSON.stringify(version)} }, bytes: Buffer.from('inert SDK manifest') } };
  }
}));
`,
      );

      const result = spawnSync(
        process.execPath,
        ['--no-env-file', '--no-install', '--preload', preload, producerOwner, '--phase', 'emit-build'],
        {
          env: environment,
          encoding: 'utf8',
        },
      );

      assert.equal(result.status, 0, result.stderr + result.stdout);
      const formationCandidate = path.join(operationRoot, 'output/candidate.json');
      assert.equal(existsSync(formationCandidate), true, 'formation artifact has candidate metadata');
      assert.deepEqual(readFileSync(formationCandidate), readFileSync(path.join(operationRoot, 'candidate.json')));
      assert.equal(existsSync(path.join(operationRoot, 'output/result.json')), true);
      assert.deepEqual(read(operationRoot, 'publication/candidate.json'), readFileSync(formationCandidate));
      assert.deepEqual(read(operationRoot, 'publication/vida-agent-' + version + '.tgz'), item.bytes);

      if (nativeProducerTarget() === 'bun-linux-x64')
        assert.equal(read(operationRoot, 'publication/sdk-package.tgz').toString(), 'inert SDK archive');
      else
        assert.equal(read(operationRoot, 'publication/install-windows.ps1').toString(), '# inert windows installer\n');
    },
  ],
];

export { buildCases };
