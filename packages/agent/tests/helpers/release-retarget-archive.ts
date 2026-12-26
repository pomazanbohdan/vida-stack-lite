import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { spyOn } from 'bun:test';
import JSZip from 'jszip';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import { readCIProducerFormationMembers } from '../../../../tooling/agent/release-ci-evidence.ts';
import { isUnknownSynchronousChild } from './synchronous-child-outcome.ts';
import { sdkCompatibilityManifest } from '../../tooling/pack-sdk.ts';
import {
  type RetargetCase,
  testFile,
  roots,
  version,
  custody,
  operation,
  folder,
  pending,
  archive,
} from './release-retarget-core.ts';
import { read } from './release-retarget-data.ts';
import { write, requestForCI } from './release-retarget-candidate.ts';
import { fixture } from './release-retarget-fixture.ts';
import { ciContext } from './release-retarget-ci.ts';

const archiveCases: RetargetCase[] = [
  [
    'CI SDK proof binds the real Bun archive and replays one legacy beforeimage',
    async () => {
      const packageSource = path.resolve(path.dirname(testFile), '../../..');
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-ci-sdk-'));
      roots.add(root);
      const transportRoot = path.join(packageSource, '.tmp');
      mkdirSync(transportRoot, { recursive: true });
      const zipDirectory = mkdtempSync(path.join(transportRoot, 'vida-ci-sdk-'));

      try {
        const packageDir = path.join(root, 'sdk');
        const manifestValue: unknown = JSON.parse(read(packageSource, 'packages/agent/package.json').toString('utf8'));
        assert.ok(isFixtureRecord(manifestValue));
        write(root, 'packages/agent/package.json', { ...manifestValue, version });
        write(root, 'packages/agent/bun.lock', read(packageSource, 'packages/agent/bun.lock'));
        const installer = read(packageSource, 'install/install.sh');
        write(root, 'install/install.sh', installer);
        const expected = sdkCompatibilityManifest({ root: path.join(root, 'packages/agent') }).bytes;
        write(root, 'sdk/package.json', expected);
        write(root, 'sdk/dist/src/index.js', 'export const sdk = true;\n');
        write(root, 'sdk/dist/src/trusted-host.js', 'export const host = true;\n');

        const pack = spawnSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--filename', 'sdk-package.tgz'], {
          cwd: packageDir,
          encoding: 'utf8',
          timeout: 3000,
          windowsHide: true,
        });

        if (isUnknownSynchronousChild(pack)) custody.outcomeUnknown = true;
        assert.equal(pack.status, 0, pack.stderr);
        const archiveBytes = read(root, 'sdk/sdk-package.tgz');

        const before = {
          schema: 'VidaLocalReleaseState/v1',
          operation_id: operation,
          version,
          status: 'awaiting_assurance',
        };

        write(root, folder + '/release.json', before);
        write(root, pending, before);
        const requestId = 'c'.repeat(64);
        const identity = { source_commit: 'a'.repeat(40), run_id: '123', run_attempt: 1 };
        const requestFixture = await fixture();
        const request = requestForCI({ ...requestFixture.input, context: ciContext, target: 'bun-linux-x64' });

        const sdkReceipt = {
          schema: 'VidaCISdkPack/v1',
          operation_id: operation,
          version,
          source_commit: identity.source_commit,
          source_binding: request.source_binding,
          request_id: request.request_id,
          run_id: identity.run_id,
          run_attempt: identity.run_attempt,
          archive_sha256: sha(archiveBytes),
          archive_size: archiveBytes.length,
          manifest_sha256: sha(expected),
        };

        const members = {
          'candidate.json': Buffer.from('{}'),
          [`vida-agent-${version}.tgz`]: Buffer.from('native archive'),
          'manifest.json': Buffer.from('{}'),
          'vida-agent-bun-linux-x64': Buffer.from('inert native executable'),
          'native-build.result.json': Buffer.from('{}'),
          'sdk-package.tgz': archiveBytes,
        };

        const verify = async (name: string, receipt: typeof sdkReceipt) => {
          const zip = new JSZip();

          for (const [file, bytes] of Object.entries(members)) zip.file(file, bytes);
          zip.file('sdk-package.receipt.json', json(receipt));
          const absolute = path.join(zipDirectory, name + '.zip');
          writeFileSync(absolute, await zip.generateAsync({ type: 'nodebuffer' }), { flag: 'wx' });

          return readCIProducerFormationMembers({
            root: packageSource,
            source_root: root,
            request,
            transport_path: path.relative(packageSource, absolute).split(path.sep).join('/'),
            installer_bytes: installer,
            sdk: identity,
          });
        };

        await assert.rejects(
          verify('wrong-operation', { ...sdkReceipt, operation_id: 'local-foreign' }),
          /SDK archive receipt differs/,
        );
        const observed = await verify('valid', sdkReceipt);
        assert.ok(observed.sdk);
        const pendingBefore = read(root, pending);

        const intake = (): Parameters<typeof releaseLocal.recordCISdkBeforeimage>[0] => ({
          root,
          operation,
          version,
          sourceBinding: request.source_binding,
          sdk: observed.sdk!,
          runId: identity.run_id,
          runAttempt: identity.run_attempt,
          pair: [
            { request_id: request.request_id, artifact_id: '1', transport_sha256: sha('linux') },
            { request_id: requestId, artifact_id: '2', transport_sha256: sha('windows') },
          ],
          expectedJournal: read(root, folder + '/release.json'),
          expectedPending: pendingBefore,
          recheck: () => {
            assert.equal(existsSync(path.join(root, '.vida/project.yaml')), false);
          },
        });

        const first = intake();
        await releaseLocal.recordCISdkBeforeimage(first);
        const committed = read(root, folder + '/release.json');
        const committedState = releaseArtifacts.decodeReleaseStateBytes(committed);
        const intakeReceipt = read(root, folder + '/ci-sdk-intake.json');
        assert.deepEqual(read(root, archive), archiveBytes);
        assert.equal(committedState.tarball_sha256, sha(archiveBytes));
        const archivePath = releaseBoundary.releasePath(root, archive);
        const openArchive = nodeFs.openSync;
        let archiveOpens = 0;

        const reader = spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
          if (args[0] === archivePath) archiveOpens++;

          return openArchive(...args);
        });

        try {
          await releaseLocal.recordCISdkBeforeimage(intake());
        } finally {
          reader.mockRestore();
        }

        assert.equal(archiveOpens, 1, 'the retry must validate integrity and bytes from one archive descriptor');
        assert.deepEqual(read(root, folder + '/release.json'), committed);
        assert.deepEqual(read(root, folder + '/ci-sdk-intake.json'), intakeReceipt);
        await assert.rejects(
          releaseLocal.recordCISdkBeforeimage({ ...intake(), pair: [first.pair[0]!] }),
          /receipt or beforeimage differs/,
        );
        const archiveFolder = path.dirname(archivePath);
        assert.throws(
          () =>
            releaseArtifacts.readSelectedTarball(committedState.pack_metadata, archiveFolder, version, {
              root,
              limit: archiveBytes.length - 1,
            }),
          /release file unsafe or oversized/,
        );
        const linkedAncestor = path.join(root, '.tmp', 'link-to-releases');
        symlinkSync(path.dirname(archiveFolder), linkedAncestor, process.platform === 'win32' ? 'junction' : 'dir');
        assert.throws(
          () =>
            releaseArtifacts.readSelectedTarball(
              committedState.pack_metadata,
              path.join(linkedAncestor, operation),
              version,
              {
                root,
                limit: archiveBytes.length,
              },
            ),
          /linked or non-regular path/,
        );
        assert.deepEqual(read(root, pending), pendingBefore);
      } finally {
        if (!custody.outcomeUnknown) {
          assert.equal(path.dirname(zipDirectory), transportRoot);
          rmSync(zipDirectory, { recursive: true, force: true });
        }
      }
    },
  ],
];

export { archiveCases };
