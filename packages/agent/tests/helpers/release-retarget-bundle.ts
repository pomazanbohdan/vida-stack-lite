import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { readRuntimeConfigIdentityForObservation } from '../../src/config/runtime-config.js';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { type RetargetCase, folder, pending, testFile, operation, version } from './release-retarget-core.ts';
import { nativePairFixture, commitFixture, committedFixtureBinding } from './release-retarget-git.ts';
import { read, requireNativePairIssueResult } from './release-retarget-data.ts';

const bundleCases: RetargetCase[] = [];
const pairBundles = ['vida-agent', 'packages/agent'] as const;

bundleCases.push([
  'approved native pair rechecks one shared journal snapshot before request writes',
  async () => {
    const value = await nativePairFixture();
    const commit = commitFixture(value.root);
    const pendingPath = path.join(value.root, '.agent/work/agent-local-release/pending.json');
    const journalPath = path.join(value.root, folder, 'release.json');
    const pendingBefore = readFileSync(pendingPath);
    const journalBefore = readFileSync(journalPath);
    const committed = releaseArtifacts.readCommittedReleaseEvidence;
    let injected = false;

    const drift = spyOn(releaseArtifacts, 'readCommittedReleaseEvidence').mockImplementation((...args) => {
      const result = committed(...args);

      if (!injected && args[0] === value.root) {
        injected = true;
        writeFileSync(pendingPath, Buffer.concat([pendingBefore, Buffer.from(' ')]));
      }

      return result;
    });

    try {
      await assert.rejects(
        ciEvidence.issueApprovedNativePair({ ...value.input, commit }),
        /request operation differs or installation started/,
      );
      assert.ok(injected);
      assert.deepEqual(JSON.parse(readFileSync(pendingPath, 'utf8')), JSON.parse(pendingBefore.toString()));
      assert.deepEqual(readFileSync(journalPath), journalBefore);
      assert.equal(existsSync(path.join(value.root, folder, 'native-pair.json')), false);
      assert.equal(existsSync(path.join(value.root, folder, 'ci')), false);
    } finally {
      drift.mockRestore();
      writeFileSync(pendingPath, pendingBefore);
    }

    const originalRead = releaseBoundary.readReleaseBytes;
    const reads: string[] = [];

    const witness = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
      if (args[0] === value.root && [folder + '/release.json', pending].includes(args[1])) reads.push(args[1]);

      return originalRead(...args);
    });

    const materialization = spyOn(releaseArtifacts, 'materializeCommittedReleaseSource');

    try {
      const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
      assert.equal(materialization.mock.calls.length, 0, 'pair issuance needs no executable Source tree');
      assert.equal(reads.filter((file) => file === folder + '/release.json').length, 2);
      assert.equal(reads.filter((file) => file === pending).length, 2);
      reads.length = 0;
      assert.deepEqual(await ciEvidence.issueApprovedNativePair({ ...value.input, commit }), pair);
      assert.equal(reads.filter((file) => file === folder + '/release.json').length, 2);
      assert.equal(reads.filter((file) => file === pending).length, 2);
      assert.equal(materialization.mock.calls.length, 0, 'exact retry needs no executable Source tree');
      console.error('PAIR_JOURNAL_READS initial=2 fresh=2 retry_initial=2 retry_fresh=2');
    } finally {
      materialization.mockRestore();
      witness.mockRestore();
    }
  },
]);

function fixtureConfigForBundle(bundle: (typeof pairBundles)[number]): string {
  const config = read(path.resolve(path.dirname(testFile), '../../..'), 'agent-runtime.config.v1.yaml').toString(
    'utf8',
  );

  return bundle === 'packages/agent'
    ? config.replaceAll('vida-agent/', 'packages/agent/').replace('bundle: vida-agent', 'bundle: packages/agent')
    : config;
}

for (const bundle of pairBundles) {
  bundleCases.push([
    'approved native pair issuance binds both dispatch requests to the operation and Source for ' + bundle,
    async () => {
      const { issueApprovedNativePair } = ciEvidence;
      const value = await nativePairFixture(fixtureConfigForBundle(bundle));
      assert.equal(readRuntimeConfigIdentityForObservation(value.root).bundle, bundle);
      const commit = commitFixture(value.root);
      const pair = await issueApprovedNativePair({ ...value.input, commit });
      assert.equal(pair.linux.schema, 'VidaCIDeliveryRequest/v1');
      assert.equal(pair.windows.schema, 'VidaCIDeliveryRequest/v1');
      assert.equal(pair.linux.target, 'bun-linux-x64');
      assert.equal(pair.windows.target, 'bun-windows-x64');
      assert.equal(pair.linux.operation_id, operation);
      assert.equal(pair.windows.operation_id, operation);
      assert.equal(pair.linux.version, version);
      assert.equal(pair.windows.version, version);
      assert.equal(pair.linux.source_binding, pair.windows.source_binding);
      assert.equal(pair.linux.source_binding, committedFixtureBinding(value.root, commit));
      assert.equal(pair.linux.source_binding, releaseSourceBinding(value.root).source_binding);
      assert.equal(pair.linux.repository_id, 'vida-agent');
      assert.deepEqual(pair.linux.project_ids, ['agent']);
      assert.deepEqual(pair.windows.project_ids, ['agent']);
      assert.notEqual(pair.linux.request_id, pair.windows.request_id);
      assert.deepEqual(await issueApprovedNativePair({ ...value.input, commit }), pair);

      for (const request of [pair.linux, pair.windows]) {
        assert.deepEqual(
          JSON.parse(read(value.root, folder + '/ci/' + request.request_id + '/request.json').toString()),
          request,
        );
      }
    },
  ]);
}

for (const bundle of pairBundles) {
  bundleCases.push([
    'release CLI issues the native dispatch pair for ' + bundle,
    async () => {
      const value = await nativePairFixture(fixtureConfigForBundle(bundle));
      assert.equal(readRuntimeConfigIdentityForObservation(value.root).bundle, bundle);
      const commit = commitFixture(value.root);

      const pair = requireNativePairIssueResult(
        await releaseLocal.main(['--issue-native-pair', operation, commit], value.root),
      );

      assert.equal(pair.linux.schema, 'VidaCIDeliveryRequest/v1');
      assert.equal(pair.windows.schema, 'VidaCIDeliveryRequest/v1');
      assert.equal(pair.linux.target, 'bun-linux-x64');
      assert.equal(pair.windows.target, 'bun-windows-x64');
      assert.equal(pair.linux.operation_id, operation);
      assert.equal(pair.windows.operation_id, operation);
      assert.equal(pair.linux.version, version);
      assert.equal(pair.windows.version, version);
      assert.equal(pair.linux.source_binding, pair.windows.source_binding);
      assert.equal(pair.linux.repository_id, 'vida-agent');
      assert.deepEqual(pair.linux.project_ids, ['agent']);
      assert.deepEqual(pair.windows.project_ids, ['agent']);
      assert.notEqual(pair.linux.request_id, pair.windows.request_id);
      assert.deepEqual(pair.publication_inputs, {
        source_commit: commit,
        request: json(pair.windows),
        request_linux: json(pair.linux),
        publish: true,
      });
      assert.equal(
        pair.publication_admission,
        ['publish', commit, sha(pair.publication_inputs.request), sha(pair.publication_inputs.request_linux)].join(':'),
      );
    },
  ]);
}

export { bundleCases };
