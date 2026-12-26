import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, rmdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import * as retargetOwner from '../../bin/repair-release-retarget.ts';
import { releaseState } from '../../bin/local-release-artifacts.ts';
import { readNativeRetargetCandidate } from '../../bin/repair-release-retarget.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type RetargetCase, operation, version, folder, pending } from './release-retarget-core.ts';
import { sealedRetargetFixture } from './release-retarget-sealed.ts';
import { withPairProvider } from './release-retarget-provider.ts';
import { withPairedQualifiedFixture } from './release-retarget-host.ts';
import { read, invokeFixtureFunction } from './release-retarget-data.ts';

const publisherCases: RetargetCase[] = [];

for (const probe of ['workflow-count', 'workflow-drift', 'run-drift'] as const) {
  publisherCases.push([
    'paired producer workflow observation ' + probe,
    async () => {
      const value = await sealedRetargetFixture(true);
      await withPairProvider(value, operation, version, folder, pending, undefined, false, false, probe);
    },
    30000,
  ]);
}

publisherCases.push([
  'qualification rechecks Source and pending after local test evidence before formation writes',
  async () => {
    const value = await sealedRetargetFixture(true);
    await withPairProvider(value, operation, version, folder, pending, async () => {}, false, false, null, 'pending');
  },
  30000,
]);

publisherCases.push([
  'qualification rechecks local test evidence before formation writes',
  async () => {
    const value = await sealedRetargetFixture(true);
    await withPairProvider(value, operation, version, folder, pending, async () => {}, false, false, null, 'tests');
  },
  30000,
]);

publisherCases.push([
  'paired successful pointer recovery verifies sealed installed payload',
  () =>
    withPairedQualifiedFixture(async ({ root, operation }) => {
      const successFile = path.join(root, '.agent/work/agent-local-release/successful.json');
      const held = path.join(root, '.tmp/held-successful-before-recovery.json');
      const original = readFileSync(successFile);
      const journal = read(root, `.agent/work/agent-local-release/${operation}/release.json`);
      renameSync(successFile, held);
      const prepared = await releaseLocal.prepareRelease(root);
      assert.ok(prepared);
      assert.deepEqual(readFileSync(successFile), original);
      assert.deepEqual(read(root, `.agent/work/agent-local-release/${operation}/release.json`), journal);
      const retried = await releaseLocal.prepareRelease(root);
      assert.ok(retried);
      assert.equal(retried.operation_id, prepared.operation_id);
      assert.deepEqual(readFileSync(successFile), original);
      nodeFs.unlinkSync(held);
    }),
  60000,
]);

publisherCases.push([
  'qualification rejects new custody entries observed during verification',
  () =>
    withPairedQualifiedFixture(async ({ root, operation, base }) => {
      const qualification = () => releaseArtifacts.readUniquePublicationQualification(root, operation);
      const expected = qualification().digest;
      const readBytes = releaseBoundary.readReleaseBytes;

      for (const dir of [path.dirname(base), base, base + '/linux', base + '/windows']) {
        const extra = path.join(root, dir, 'unexpected');
        let added = false;

        const reader = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
          const bytes = readBytes(...args);

          if (!added && args[1] === base + '/receipt.json') {
            mkdirSync(extra);
            added = true;
          }

          return bytes;
        });

        try {
          assert.throws(qualification, /qualification custody inventory differs/);
          assert.equal(added, true);
        } finally {
          reader.mockRestore();

          if (added) rmdirSync(extra);
        }
      }

      assert.equal(qualification().digest, expected);
    }),
  30000,
]);

publisherCases.push([
  'paired receipt rejects staged payload drift during installed read',
  () =>
    withPairedQualifiedFixture(async ({ root, operation, installedRoot }) => {
      const candidate = readNativeRetargetCandidate({ root, operation, published: true });
      const payloadRoot = path.dirname(path.dirname(path.dirname(candidate.asset.path)));
      const stagedManifest = path.join(payloadRoot, 'package.json');
      const target = path.join(installedRoot, 'package.json');
      const before = readFileSync(stagedManifest);
      const journalPath = `.agent/work/agent-local-release/${operation}/release.json`;
      const journal = read(root, journalPath);
      const state = releaseState(path.join(root, journalPath));
      const original = nodeFs.lstatSync;
      let changed = false;

      // SAFETY: spy delegates to the original lstatSync and only synthesizes stats for the targeted path; the overloaded signature cannot express the synthetic return.
      const hook = spyOn(nodeFs, 'lstatSync').mockImplementation(((...args: Parameters<typeof nodeFs.lstatSync>) => {
        if (!changed && String(args[0]) === target) {
          changed = true;
          writeFileSync(stagedManifest, Buffer.concat([before, Buffer.from(' ')]));
        }

        return original(...args);
      }) as typeof nodeFs.lstatSync);

      try {
        assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(root, state));
        assert.equal(changed, true);
        assert.deepEqual(read(root, journalPath), journal);
      } finally {
        hook.mockRestore();
        writeFileSync(stagedManifest, before);
      }

      releaseLocal.verifyInstalledReleaseReceipt(root, state);
    }),
  60000,
]);

publisherCases.push([
  'paired installed receipt checks prepared and terminal images and fences archive or basis drift',
  () =>
    withPairedQualifiedFixture(async ({ root, operation }) => {
      const journalPath = `.agent/work/agent-local-release/${operation}/release.json`;
      const journal = read(root, journalPath);
      const state = releaseState(path.join(root, journalPath));
      assert.equal(state.status, 'successful');
      assert.equal(state.install_started, true);
      assert.equal(state.install_basis?.mode, 'publication');
      const archive = path.join(root, '.tmp/releases', operation, `vida-agent-${state.version}.tgz`);
      const originalRead = nodeFs.readFileSync;
      let rawArchiveReads = 0;

      const archiveWitness = spyOn(nodeFs, 'readFileSync').mockImplementation(
        new Proxy(originalRead, {
          apply(target, receiver, args: unknown[]) {
            if (isStringValue(args[0]) && path.resolve(args[0]) === archive) rawArchiveReads++;

            return invokeFixtureFunction(target, receiver, args);
          },
        }),
      );

      const originalCandidate = retargetOwner.readNativeRetargetCandidate;
      const originalOpen = ciEvidence.openNativePairCommittedSource;
      const originalQualification = releaseArtifacts.readUniquePublicationQualification;
      let candidateChecks = 0;

      let sourceOpens = 0,
        sourceReleases = 0,
        qualificationChecks = 0;

      const sourceWitness = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...args) => {
        sourceOpens++;
        const source = originalOpen(...args);

        return {
          ...source,
          release: () => {
            sourceReleases++;
            source.release();
          },
        };
      });

      const qualificationWitness = spyOn(releaseArtifacts, 'readUniquePublicationQualification').mockImplementation(
        (...args) => {
          qualificationChecks++;

          return originalQualification(...args);
        },
      );

      const witness = spyOn(retargetOwner, 'readNativeRetargetCandidate').mockImplementation((...args) => {
        candidateChecks++;

        return originalCandidate(...args);
      });

      try {
        const terminal = releaseLocal.verifyInstalledReleaseReceipt(root, state);
        assert.equal(candidateChecks, 2);
        assert.equal(qualificationChecks, 2);
        assert.equal(sourceOpens, 1);
        assert.equal(sourceReleases, 1);
        candidateChecks = 0;
        qualificationChecks = 0;
        sourceOpens = 0;
        sourceReleases = 0;
        assert.deepEqual(
          releaseLocal.verifyInstalledReleaseReceipt(root, { ...state, status: 'installing' }),
          terminal,
        );
        assert.equal(candidateChecks, 2);
        assert.equal(qualificationChecks, 2);
        assert.equal(sourceOpens, 1);
        assert.equal(sourceReleases, 1);
        assert.equal(rawArchiveReads, 0, 'Both archive digests must use the validated descriptor bytes.');
        console.error('INSTALLED_RECEIPT_SCOPE opens=1 releases=1 qualifications=2 candidates=2');
      } finally {
        witness.mockRestore();
        sourceWitness.mockRestore();
        qualificationWitness.mockRestore();
        archiveWitness.mockRestore();
      }

      const archiveBytes = readFileSync(archive);

      try {
        writeFileSync(archive, Buffer.concat([archiveBytes, Buffer.from('x')]));
        assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(root, state));
        assert.deepEqual(read(root, journalPath), journal);
      } finally {
        writeFileSync(archive, archiveBytes);
      }

      const basis = state.install_basis;
      assert.ok(basis);
      assert.throws(() =>
        releaseLocal.verifyInstalledReleaseReceipt(root, {
          ...state,
          install_basis: { ...basis, digest: '0'.repeat(64) },
        }),
      );
      assert.deepEqual(read(root, journalPath), journal);
      releaseLocal.verifyInstalledReleaseReceipt(root, state);
    }),
  60000,
]);

publisherCases.push([
  'paired receipt rejects committed Source and operation drift between proof passes',
  () =>
    withPairedQualifiedFixture(async ({ root, operation, installedRoot, executable }) => {
      const journalPath = `.agent/work/agent-local-release/${operation}/release.json`;
      const journal = read(root, journalPath);
      const state = releaseState(path.join(root, journalPath));
      const command = readFileSync(executable);
      const target = path.join(installedRoot, 'package.json');
      const selection = path.join(root, `.agent/work/agent-local-release/${operation}/native-pair.json`);
      const plan = path.join(root, `.agent/work/agent-local-release/${operation}/retarget/plan.json`);
      const originalOpen = ciEvidence.openNativePairCommittedSource;
      const originalStat = nodeFs.lstatSync;

      for (const kind of ['installer-bytes', 'installer-link', 'source-member', 'selection', 'plan'] as const) {
        let sourceRoot = '',
          changed = false,
          releases = 0;

        const linked = path.join(root, '.tmp/receipt-installer-hardlink');
        const ownedFile = kind === 'selection' ? selection : kind === 'plan' ? plan : null;
        const ownedBytes = ownedFile ? readFileSync(ownedFile) : null;

        const sourceWitness = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...args) => {
          const source = originalOpen(...args);
          sourceRoot = source.sourceRoot;

          return {
            ...source,
            release: () => {
              releases++;
              source.release();
            },
          };
        });

        // SAFETY: spy delegates to the original lstatSync and only synthesizes stats for the targeted path; the overloaded signature cannot express the synthetic return.
        const hook = spyOn(nodeFs, 'lstatSync').mockImplementation(((...args: Parameters<typeof nodeFs.lstatSync>) => {
          if (!changed && String(args[0]) === target) {
            changed = true;
            const installer = path.join(sourceRoot, 'install/install.sh');

            if (kind === 'installer-link') nodeFs.linkSync(installer, linked);
            else {
              const file =
                kind === 'installer-bytes'
                  ? installer
                  : kind === 'source-member'
                    ? path.join(sourceRoot, 'packages/agent/package.json')
                    : ownedFile!;

              const bytes = readFileSync(file);
              bytes[0] = bytes[0]! ^ 1;
              writeFileSync(file, bytes);
            }
          }

          return originalStat(...args);
        }) as typeof nodeFs.lstatSync);

        try {
          assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(root, state), Error, kind);
          assert.equal(changed, true, kind);
          assert.equal(releases, 1, kind);
          assert.deepEqual(read(root, journalPath), journal);
          assert.deepEqual(readFileSync(executable), command);
        } finally {
          hook.mockRestore();
          sourceWitness.mockRestore();

          if (ownedFile && ownedBytes) writeFileSync(ownedFile, ownedBytes);

          if (existsSync(linked)) nodeFs.unlinkSync(linked);
        }
      }

      const receipt = releaseLocal.verifyInstalledReleaseReceipt(root, state);
      assert.deepEqual(releaseLocal.verifyInstalledReleaseReceipt(root, state), receipt);
      assert.deepEqual(read(root, journalPath), journal);
    }),
  60000,
]);

export { publisherCases };
