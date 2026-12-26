import assert from 'node:assert/strict';
import { readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import * as serviceCustody from '../../src/config/service-operation-custody.ts';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import { fixtureHasGitSource } from '../../tooling/admission-gate-fixture.js';
import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { type RetargetCase, testFile } from './release-retarget-core.ts';
import { initializedParentWorkerFixture } from './release-retarget-worker.ts';
import { read } from './release-retarget-data.ts';
import { fixtureGit, commitInitializedFixture, committedFixtureBinding } from './release-retarget-git.ts';
import { withPairProvider } from './release-retarget-provider.ts';

async function verifyWithoutMaterializingSource<T>(verify: () => Promise<T>): Promise<T> {
  const opened = spyOn(ciEvidence, 'openNativePairCommittedSource');

  try {
    const proof = await verify();
    assert.equal(opened.mock.calls.length, 0, 'read-only custody proof does not materialize Source');

    return proof;
  } finally {
    opened.mockRestore();
  }
}

const initializedHandoffBudgetMs = process.platform === 'win32' ? 120_000 : 60_000;

const terminalCases: RetargetCase[] = [
  [
    'initialized parent and child claim fence missing local proof as UNKNOWN',
    async () => {
      if (!fixtureHasGitSource(path.resolve(path.dirname(testFile), '..'))) return;
      await initializedParentWorkerFixture(false);
    },
    60000,
  ],
  [
    'initialized parent and child complete a fixture-qualified package worker',
    async () => {
      if (!fixtureHasGitSource(path.resolve(path.dirname(testFile), '..'))) return;
      await initializedParentWorkerFixture(true);
    },
    60000,
  ],
  [
    'initialized terminal pack issues sealed native producer pair',
    async () => {
      if (!fixtureHasGitSource(path.resolve(path.dirname(testFile), '..'))) return;
      const packed = await initializedParentWorkerFixture(true, true);
      assert.ok(packed);
      const journalPath = `.agent/work/agent-local-release/${packed.operation}/release.json`;
      const before = read(packed.root, journalPath);
      const gitStarted = performance.now();
      assert.equal(readdirSync(path.join(packed.root, '.git')).length, 0);
      fixtureGit(packed.root, ['init', '-q', '-b', 'main']);
      writeFileSync(path.join(packed.root, '.git/info/exclude'), '**/node_modules/\n');
      const commit = commitInitializedFixture(packed.root, packed.sourceCommit);
      console.error(
        'FIXTURE_PHASE ' +
          JSON.stringify({
            name: 'fixture_commit',
            elapsed_ms: Math.round(performance.now() - gitStarted),
            total_ms: Math.round(performance.now() - packed.scenarioStarted),
          }),
      );
      const pairStarted = performance.now();
      const pair = await ciEvidence.issueApprovedNativePair({ root: packed.root, operation: packed.operation, commit });
      console.error(
        'FIXTURE_PHASE ' +
          JSON.stringify({
            name: 'pair_issuance',
            elapsed_ms: Math.round(performance.now() - pairStarted),
            total_ms: Math.round(performance.now() - packed.scenarioStarted),
          }),
      );
      assert.equal(pair.linux.operation_id, packed.operation);
      assert.equal(pair.windows.operation_id, packed.operation);
      assert.equal(pair.linux.version, packed.version);
      assert.equal(pair.windows.version, packed.version);
      assert.equal(pair.linux.source_binding, pair.windows.source_binding);
      assert.equal(pair.linux.source_binding, releaseSourceBinding(packed.root).source_binding);
      assert.equal(pair.linux.source_binding, committedFixtureBinding(packed.root, commit));
      const selection = ciEvidence.readNativePairSelection(packed.root, packed.operation);
      assert.ok(selection);
      assert.deepEqual(selection.linux, pair.linux);
      assert.deepEqual(selection.windows, pair.windows);
      assert.deepEqual(read(packed.root, journalPath), before);
      assert.ok(
        performance.now() - packed.scenarioStarted < 60_000,
        'initialized pair scenario exceeded its existing 60s budget',
      );
    },
    60000,
  ],
  [
    'initialized terminal pack joins qualified publication and verifies handoff custody',
    async () => {
      if (!fixtureHasGitSource(path.resolve(path.dirname(testFile), '..'))) return;
      const packed = await initializedParentWorkerFixture(true, true);
      assert.ok(packed);
      fixtureGit(packed.root, ['init', '-q', '-b', 'main']);
      writeFileSync(path.join(packed.root, '.git/info/exclude'), '**/node_modules/\n');
      const commit = commitInitializedFixture(packed.root, packed.sourceCommit);
      const pair = await ciEvidence.issueApprovedNativePair({ root: packed.root, operation: packed.operation, commit });
      console.error(
        'FIXTURE_PHASE ' +
          JSON.stringify({ name: 'pair_issuance', total_ms: Math.round(performance.now() - packed.scenarioStarted) }),
      );
      const folder = `.agent/work/agent-local-release/${packed.operation}`;
      await withPairProvider(
        { root: packed.root, commit, pair },
        packed.operation,
        packed.version,
        folder,
        '.agent/work/agent-local-release/pending.json',
        undefined,
        true,
      );
      console.error(
        'FIXTURE_PHASE ' +
          JSON.stringify({ name: 'qualification', total_ms: Math.round(performance.now() - packed.scenarioStarted) }),
      );

      const database = serviceCustody.openServiceOperationDatabase(
        packed.root,
        '.vida/work/workspace.v1.sqlite',
        packed.workspace,
      );

      try {
        const row = serviceCustody.readServiceOperationCustodyForOperation(
          database,
          packed.workspace,
          packed.operation,
        );

        assert.ok(row && row.phase === 'terminal' && row.owner_kind === 'release-pack-worker');
        const journal = read(packed.root, folder + '/release.json');

        const proof = await verifyWithoutMaterializingSource(() =>
          releaseLocal.verifyRetargetHandoffProof(packed.root, packed.operation, row),
        );

        assert.ok(proof && proof.phase === 'prepared');
        assert.equal(proof.previous_evidence_digest, row.evidence_digest);

        const terminal = await verifyWithoutMaterializingSource(() =>
          releaseLocal.verifyRetargetedPackTerminalProof(packed.root, packed.operation, row),
        );

        assert.deepEqual(terminal, { phase: 'terminal', evidence_digest: row.evidence_digest });
        const staleHandoffSource = spyOn(ciEvidence, 'readNativePairCommittedEvidence');
        const staleQualification = spyOn(releaseArtifacts, 'readUniquePublicationQualification');

        try {
          await assert.rejects(
            releaseLocal.verifyRetargetHandoffProof(packed.root, packed.operation, {
              ...row,
              evidence_digest: '0'.repeat(64),
            }),
            /Terminal npm pack custody differs/,
          );
          assert.equal(staleHandoffSource.mock.calls.length, 0);
          assert.equal(staleQualification.mock.calls.length, 0);
        } finally {
          staleQualification.mockRestore();
          staleHandoffSource.mockRestore();
        }

        assert.deepEqual(
          serviceCustody.readServiceOperationCustodyForOperation(database, packed.workspace, packed.operation),
          row,
        );
        assert.deepEqual(read(packed.root, folder + '/release.json'), journal);
      } finally {
        serviceCustody.closeServiceOperationDatabase(database);
      }

      const elapsed = performance.now() - packed.scenarioStarted;
      console.error('FIXTURE_PHASE ' + JSON.stringify({ name: 'handoff_proof', total_ms: Math.round(elapsed) }));
      assert.ok(
        elapsed < initializedHandoffBudgetMs,
        `initialized release handoff exceeded ${initializedHandoffBudgetMs / 1_000}s`,
      );
    },
    initializedHandoffBudgetMs,
  ],
];

export { terminalCases, verifyWithoutMaterializingSource };
