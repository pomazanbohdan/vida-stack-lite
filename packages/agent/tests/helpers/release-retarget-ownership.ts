import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import * as ownedStaging from '../../tooling/owned-staging.ts';
import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { recordCIDeliveryRequest } from '../../../../tooling/agent/release-ci-evidence.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import * as releasePreparation from '../../bin/release-preparation.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type RetargetCase, testFile, pending, folder, operation, version } from './release-retarget-core.ts';
import { read, invokeFixtureFunction, fixtureJSONRecord } from './release-retarget-data.ts';
import { nativePairFixture, commitFixture, committedFixtureBinding, fixtureGit } from './release-retarget-git.ts';
import { write } from './release-retarget-candidate.ts';

const ownershipCases: RetargetCase[] = [
  [
    'release CLI rejects foreign repository, bundle and missing project without request effects',
    async () => {
      const sourceRoot = path.resolve(path.dirname(testFile), '../../..');
      const config = read(sourceRoot, 'agent-runtime.config.v1.yaml').toString('utf8');

      const main = releaseLocal.main;

      const invalidConfigs = [
        config.replace('repository_id: vida-agent', 'repository_id: foreign'),
        config.replaceAll('vida-agent/', 'foreign-bundle/').replace('bundle: vida-agent', 'bundle: foreign-bundle'),
        config
          .replaceAll('project_id: agent', 'project_id: agent-foreign')
          .replace('      - agent\n      - codex', '      - agent-foreign\n      - codex'),
      ];

      for (const invalidConfig of invalidConfigs) {
        const value = await nativePairFixture(invalidConfig);

        const pendingBefore = read(value.root, pending),
          releaseBefore = read(value.root, folder + '/release.json');

        await assert.rejects(
          main(['--issue-native-pair', operation, 'f'.repeat(40)], value.root),
          /approved repository project identity differs/,
        );
        assert.equal(existsSync(path.join(value.root, folder, 'ci')), false);
        assert.deepEqual(read(value.root, pending), pendingBefore);
        assert.deepEqual(read(value.root, folder + '/release.json'), releaseBefore);
      }
    },
  ],
  [
    'approved native pair ignores dirty WIP and untracked files and resumes only matching requests',
    async () => {
      const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

      const value = await nativePairFixture();
      const commit = commitFixture(value.root);
      const pair = await issueApprovedNativePair({ ...value.input, commit });
      const liveBefore = releaseSourceBinding(value.root).source_binding;
      assert.equal(pair.linux.source_binding, committedFixtureBinding(value.root, commit));
      assert.equal(liveBefore, pair.linux.source_binding);
      const selectionBytes = read(value.root, folder + '/native-pair.json');
      const linuxBytes = read(value.root, folder + '/ci/' + pair.linux.request_id + '/request.json');
      const windowsRelative = folder + '/ci/' + pair.windows.request_id + '/request.json';
      const foreignRelative = '.agent/work/agent-local-release/foreign-op/ci/' + 'a'.repeat(64) + '/request.json';
      write(value.root, foreignRelative, '{"foreign":"preserved"}\n');
      const foreignBytes = read(value.root, foreignRelative);
      rmSync(path.join(value.root, windowsRelative));
      write(value.root, 'packages/agent/lib.js', 'export const inert = 1;\r\n');
      write(value.root, 'tooling/agent/release-ci-evidence.ts', 'changed in-scope consumer\n');
      write(value.root, 'tooling/agent/untracked-wip.ts', 'export const wip = true;\n');
      assert.notEqual(releaseSourceBinding(value.root).source_binding, pair.linux.source_binding);
      const resumed = await issueApprovedNativePair({ ...value.input, commit });
      assert.deepEqual(resumed, pair);
      assert.deepEqual(read(value.root, folder + '/native-pair.json'), selectionBytes);
      assert.deepEqual(read(value.root, folder + '/ci/' + pair.linux.request_id + '/request.json'), linuxBytes);
      assert.deepEqual(read(value.root, windowsRelative), Buffer.from(json(pair.windows)));
      assert.deepEqual(read(value.root, foreignRelative), foreignBytes);
      assert.deepEqual(JSON.parse(read(value.root, pending).toString()), {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: operation,
        version,
        status: 'awaiting_assurance',
      });
    },
  ],
  [
    'sealed native pair reads each canonical request once per validation boundary',
    async () => {
      const value = await nativePairFixture();
      const commit = commitFixture(value.root);
      const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
      const linux = `${folder}/ci/${pair.linux.request_id}/request.json`;
      const windows = `${folder}/ci/${pair.windows.request_id}/request.json`;
      const reads: string[] = [];
      const originalRead = releaseBoundary.readReleaseBytes;

      const reader = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
        if (args[0] === value.root && (args[1] === linux || args[1] === windows)) reads.push(args[1]);

        return originalRead(...args);
      });

      try {
        const selection = ciEvidence.readNativePairSelection(value.root, value.input.operation);
        assert.ok(selection);
        assert.deepEqual(reads.splice(0), [linux, windows]);
        ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection);
        assert.deepEqual(reads.splice(0), [linux, windows]);

        const request = path.join(value.root, windows);
        const bytes = readFileSync(request);
        writeFileSync(request, Buffer.concat([bytes, Buffer.from(' ')]));
        assert.throws(
          () => ciEvidence.readNativePairSelection(value.root, value.input.operation),
          /changed native pair request/,
        );
        assert.throws(
          () => ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection),
          /native pair request bytes changed/,
        );
        writeFileSync(request, bytes);

        const foreign = path.join(value.root, folder, 'ci', 'foreign');
        mkdirSync(foreign);
        assert.throws(
          () => ciEvidence.readNativePairSelection(value.root, value.input.operation),
          /CI namespace differs/,
        );
        assert.throws(
          () => ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection),
          /CI namespace differs/,
        );
        rmdirSync(foreign);

        rmSync(request);
        rmdirSync(path.dirname(request));
        assert.throws(() => ciEvidence.readNativePairSelection(value.root, value.input.operation), /request custody/);
        assert.throws(
          () => ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection),
          /request custody/,
        );
        assert.deepEqual(await ciEvidence.issueApprovedNativePair({ ...value.input, commit }), pair);
        ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection);
      } finally {
        reader.mockRestore();
      }
    },
  ],
  [
    'owned committed Source binds canonical inputs and reads every materialized blob by descriptor',
    async () => {
      const value = await nativePairFixture();
      write(value.root, 'packages/agent/shape/item.txt', 'directory before its same-prefix sibling');
      const sharedBlob = 'same Git blob';
      write(value.root, 'packages/agent/shape.txt', sharedBlob);
      write(value.root, 'packages/agent/coverage', 'a regular file with an excluded directory name');
      write(value.root, 'packages/agent/shape/dist/generated.txt', sharedBlob);
      write(value.root, 'install/install.sh', '#!/bin/sh\n');
      const commit = commitFixture(value.root);
      const binding = committedFixtureBinding(value.root, commit);
      const committedManifest = read(value.root, 'packages/agent/package.json');
      const installerDigest = sha(read(value.root, 'install/install.sh'));
      write(value.root, 'install/install.sh', '#!/bin/sh\n# working-tree drift\n');
      write(value.root, 'packages/agent/shape/item.txt', 'working-tree drift');

      const evidence = releaseArtifacts.readCommittedReleaseEvidence(value.root, commit, {
        expectedSourceBinding: binding,
      });

      assert.equal(evidence.source_binding, binding);
      assert.equal(evidence.linuxInstallerSha256, installerDigest);
      assert.deepEqual(evidence.readManifest(), committedManifest);
      assert.throws(
        () =>
          releaseArtifacts.readCommittedReleaseEvidence(value.root, commit, { expectedSourceBinding: '0'.repeat(64) }),
        /committed Source differs/,
      );
      const directReads: string[] = [];
      const originalRead = nodeFs.readFileSync;

      const reader = spyOn(nodeFs, 'readFileSync').mockImplementation(
        new Proxy(originalRead, {
          apply(target, receiver, args: unknown[]) {
            const file = args[0];

            if (isStringValue(file) && file.includes('vida-committed-source-')) directReads.push(file);

            return invokeFixtureFunction(target, receiver, args);
          },
        }),
      );

      let owned: ReturnType<typeof releaseArtifacts.materializeCommittedReleaseSource> | undefined;

      try {
        owned = releaseArtifacts.materializeCommittedReleaseSource(value.root, commit, {
          linuxInstaller: true,
          expectedSourceBinding: binding,
        });
        assert.deepEqual(directReads, []);
        assert.equal(owned.matchesSource?.(), true);
        writeFileSync(path.join(owned.sourceRoot, 'packages/agent/shape/dist/generated.txt'), sharedBlob.toUpperCase());
        assert.equal(owned.matchesSource?.(), false);
      } finally {
        reader.mockRestore();
        owned?.release();
      }
    },
  ],
  [
    'owned native pair Source rejects byte drift and preserves a substituted path on cleanup',
    async () => {
      const value = await nativePairFixture();
      write(value.root, 'install/install.sh', '#!/bin/sh\n');
      const commit = commitFixture(value.root);
      await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
      const selection = ciEvidence.readNativePairSelection(value.root, value.input.operation);
      assert.ok(selection);

      const originalWrite = nodeFs.writeFileSync;
      const installerPath = path.join('install', 'install.sh');
      let alteredInstaller = false;

      const installerWrite = spyOn(nodeFs, 'writeFileSync').mockImplementation(
        new Proxy(originalWrite, {
          apply(target, receiver, args: unknown[]) {
            if (
              isStringValue(args[0]) &&
              args[0].includes('vida-committed-source-') &&
              args[0].endsWith(installerPath) &&
              Buffer.isBuffer(args[1])
            ) {
              const bytes = Buffer.from(args[1]);
              bytes[0] = bytes[0]! ^ 1;
              args[1] = bytes;
              alteredInstaller = true;
            }

            return invokeFixtureFunction(target, receiver, args);
          },
        }),
      );

      let unexpected: ReturnType<typeof ciEvidence.openNativePairCommittedSource> | undefined;

      try {
        assert.throws(() => {
          unexpected = ciEvidence.openNativePairCommittedSource(value.root, selection);
        }, /native pair committed Source differs/);
        assert.equal(alteredInstaller, true);
      } finally {
        installerWrite.mockRestore();
        unexpected?.release();
      }

      const changed = ciEvidence.openNativePairCommittedSource(value.root, selection);

      try {
        assert.equal(changed.matchesSource(), true);
        const file = path.join(changed.sourceRoot, 'packages/agent/lib.js');
        const before = lstatSync(file, { bigint: true });
        const originalOpen = nodeFs.openSync;
        const originalRead = nodeFs.readSync;
        let selected: number | undefined;
        let alteredRead = false;

        const open = spyOn(nodeFs, 'openSync').mockImplementation(
          new Proxy(originalOpen, {
            apply(target, receiver, args: unknown[]) {
              const result = invokeFixtureFunction(target, receiver, args);

              if (!isNumberValue(result) || !Number.isInteger(result) || result < 0)
                throw new Error('fixture open returned an invalid descriptor');
              const descriptor = result;
              selected = args[0] === file ? descriptor : undefined;

              return descriptor;
            },
          }),
        );

        const read = spyOn(nodeFs, 'readSync').mockImplementation(
          new Proxy(originalRead, {
            apply(target, receiver, args: unknown[]) {
              const result = invokeFixtureFunction(target, receiver, args);

              if (!isNumberValue(result) || !Number.isInteger(result) || result < 0)
                throw new Error('fixture read returned an invalid byte count');
              const count = result;
              const [, buffer, offset] = args;

              if (args[0] === selected && count > 0 && Buffer.isBuffer(buffer) && isNumberValue(offset)) {
                buffer[offset] = buffer[offset]! ^ 1;
                alteredRead = true;
              }

              return count;
            },
          }),
        );

        try {
          assert.equal(changed.matchesSource(), false);
          assert.equal(alteredRead, true);
          const after = lstatSync(file, { bigint: true });
          assert.equal(after.mtimeNs, before.mtimeNs);
          assert.equal(after.ctimeNs, before.ctimeNs);
          assert.equal(after.ino, before.ino);
        } finally {
          read.mockRestore();
          open.mockRestore();
        }
      } finally {
        changed.release();
      }

      const owned = ciEvidence.openNativePairCommittedSource(value.root, selection);
      const original = owned.sourceRoot;
      const parked = original + '-fixture-parked';
      const identity = ownedStaging.ownedDirectoryIdentity(original);
      const marker = path.join(original, 'foreign.txt');

      try {
        assert.equal(owned.matchesSource(), true);
        renameSync(original, parked);
        mkdirSync(original);
        writeFileSync(marker, 'foreign replacement\n');
        assert.equal(owned.matchesSource(), false);
        assert.throws(() => owned.release(), /committed Source cleanup ownership UNKNOWN/);
        assert.equal(readFileSync(marker, 'utf8'), 'foreign replacement\n');
      } finally {
        if (existsSync(parked)) {
          if (existsSync(marker)) rmSync(marker);

          if (existsSync(original)) rmdirSync(original);
          assert.equal(ownedStaging.removeOwnedDirectoryOrThrow(parked, identity), 'removed');
        } else {
          owned.release();
        }
      }
    },
  ],
  [
    'approved native pair refuses earlier requests for the same operation before sealing',
    async () => {
      const value = await nativePairFixture();

      const earlier = recordCIDeliveryRequest({
        ...value.input,
        context: { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] },
        target: 'bun-linux-x64',
      });

      const earlierPath = `${folder}/ci/${earlier.request_id}/request.json`;
      const before = [pending, folder + '/release.json', earlierPath].map((file) => read(value.root, file));

      await assert.rejects(
        ciEvidence.issueApprovedNativePair({ ...value.input, commit: 'a'.repeat(40) }),
        /existing CI requests have no native pair selection/,
      );

      assert.equal(existsSync(path.join(value.root, folder, 'native-pair.json')), false);
      assert.deepEqual(readdirSync(path.join(value.root, folder, 'ci')), [earlier.request_id]);
      assert.deepEqual(
        [pending, folder + '/release.json', earlierPath].map((file) => read(value.root, file)),
        before,
      );
    },
  ],
  [
    'approved native pair rejects a different commit with the same Source digest and a tampered seal',
    async () => {
      const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

      const value = await nativePairFixture();
      const commit = commitFixture(value.root);
      const pair = await issueApprovedNativePair({ ...value.input, commit });
      fixtureGit(value.root, [
        '-c',
        'user.name=fixture',
        '-c',
        'user.email=fixture@invalid',
        'commit',
        '--allow-empty',
        '-qm',
        'same tree',
      ]);
      const sameTreeCommit = fixtureGit(value.root, ['rev-parse', 'HEAD']);
      assert.notEqual(sameTreeCommit, commit);
      assert.equal(releaseSourceBinding(value.root).source_binding, pair.linux.source_binding);
      await assert.rejects(issueApprovedNativePair({ ...value.input, commit: sameTreeCommit }), /selection differs/);
      write(value.root, folder + '/native-pair.json', '{"tampered":true}\n');
      await assert.rejects(issueApprovedNativePair({ ...value.input, commit }), /selection differs/);
      const fresh = await nativePairFixture();
      await assert.rejects(
        issueApprovedNativePair({ ...fresh.input, commit: 'a'.repeat(40) }),
        /committed Source Git reader failed|repository root differs/,
      );
      await assert.rejects(
        issueApprovedNativePair({ ...fresh.input, commit: commit.toUpperCase() }),
        /exact committed Source SHA/,
      );
    },
  ],
  [
    'approved native pair rejects a committed manifest version differing from the pending journal',
    async () => {
      const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

      const value = await nativePairFixture();

      const manifest = fixtureJSONRecord(
        read(value.root, 'packages/agent/package.json').toString('utf8'),
        'native pair fixture manifest is malformed',
      );

      manifest.version = '0.1.3';
      write(value.root, 'packages/agent/package.json', manifest);
      const commit = commitFixture(value.root);
      await assert.rejects(
        issueApprovedNativePair({ ...value.input, commit }),
        /committed manifest identity or version differs/,
      );
      assert.equal(existsSync(path.join(value.root, folder, 'native-pair.json')), false);
    },
  ],
  [
    'approved native pair rejects unsafe committed Source entries',
    async () => {
      const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

      const value = await nativePairFixture();
      fixtureGit(value.root, ['init', '-q', '-b', 'main']);
      fixtureGit(value.root, ['add', '-A']);
      const linkBlob = fixtureGit(value.root, ['hash-object', '-w', '--stdin'], 'target-path\n');
      fixtureGit(value.root, [
        'update-index',
        '--add',
        '--cacheinfo',
        '120000,' + linkBlob + ',packages/agent/evil-link',
      ]);
      fixtureGit(value.root, [
        '-c',
        'user.name=fixture',
        '-c',
        'user.email=fixture@invalid',
        'commit',
        '-qm',
        'fixture',
      ]);
      const commit = fixtureGit(value.root, ['rev-parse', 'HEAD']);
      await assert.rejects(issueApprovedNativePair({ ...value.input, commit }), /not a regular blob/);
    },
  ],
  [
    'committed release recipe binds the exact pre-version commit and expected final inventory',
    async () => {
      const { committedReleaseRecipe } = releasePreparation;
      const value = await nativePairFixture();
      const baseCommit = commitFixture(value.root);

      const prepared = {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: 'local-committed-successor',
        version: '0.1.3',
        status: 'awaiting_assurance',
      } as const;

      const result = committedReleaseRecipe(value.root, baseCommit, prepared, 'published-predecessor', '0.1.2');
      assert.equal(result.recipe.schema, 'VidaCommittedReleaseSource/v1');
      assert.equal(result.recipe.operation_id, prepared.operation_id);
      assert.equal(result.recipe.predecessor_operation_id, 'published-predecessor');
      assert.equal(result.recipe.commit, baseCommit);
      assert.equal(result.recipe.version, '0.1.3');
      assert.equal(result.recipe.manifest_path, 'packages/agent/package.json');
      assert.equal(result.source_binding, releaseSourceBinding(value.root).source_binding);

      const manifest = fixtureJSONRecord(
        read(value.root, 'packages/agent/package.json').toString('utf8'),
        'native pair fixture manifest is malformed',
      );

      manifest.version = '0.1.3';
      write(value.root, 'packages/agent/package.json', manifest);
      const finalCommit = commitFixture(value.root);
      assert.notEqual(finalCommit, baseCommit);
      assert.equal(committedFixtureBinding(value.root, finalCommit), result.recipe.expected_source_binding);
      write(value.root, 'tooling/agent/untracked-wip.ts', 'export const wip = true;\n');
      assert.notEqual(releaseSourceBinding(value.root).source_binding, result.recipe.expected_source_binding);
    },
  ],
];

export { ownershipCases };
