import assert from 'node:assert/strict';
import { existsSync, rmSync } from 'node:fs';
import path from 'node:path';
import { releaseDigest as sha } from '../../src/config/local-release-artifacts-boundary.ts';
import { withReleaseAdmission } from '../../../../tooling/agent/release-local.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import * as releasePreparation from '../../bin/release-preparation.ts';
import { nativePairFixture, commitFixture } from './release-retarget-git.ts';
import {
  operation,
  version,
  pending,
  testFile,
  folder,
  archive,
  type RetargetCase,
  mockedFetch,
} from './release-retarget-core.ts';
import { read } from './release-retarget-data.ts';
import { fixture } from './release-retarget-fixture.ts';
import { write } from './release-retarget-candidate.ts';

async function preparedNativePairFixture(manifestExtra: Record<string, CanonicalJsonValue> = {}) {
  const { committedReleaseRecipe } = releasePreparation;
  const value = await nativePairFixture(undefined, manifestExtra);

  const successor = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: 'committed-successor',
    version: '0.1.3',
    status: 'awaiting_assurance',
  } as const;

  const input = { root: value.root, operation: successor.operation_id };
  const successorFolder = `.agent/work/agent-local-release/${input.operation}`;
  const baseCommit = commitFixture(value.root);
  const { recipe, source_binding } = committedReleaseRecipe(value.root, baseCommit, successor, operation, version);
  const predecessorBytes = read(value.root, pending);

  const witness = {
    schema: 'VidaPublishedVersionBaseline/v1',
    role: 'baseline-only',
    operation_id: operation,
    version,
    tag_sha: 'a'.repeat(40),
    release_id: 1,
    claim_digest: 'b'.repeat(64),
    assets_digest: 'c'.repeat(64),
    historical_source_binding: 'd'.repeat(64),
    current_source_binding: source_binding,
    pending_digest: sha(predecessorBytes),
    journal_digest: sha(predecessorBytes),
    requests: [
      { request_id: 'one', digest: 'f'.repeat(64) },
      { request_id: 'two', digest: '0'.repeat(64) },
    ],
  };

  await withReleaseAdmission(value.root, () =>
    releasePreparation.publishCommittedReleasePreparation(value.root, successor, recipe, witness),
  );

  return { root: value.root, input, successorFolder, baseCommit, recipe };
}

/**
 * Full retarget fixture sealed by an ordinary preparation receipt, a committed
 * Source tree and an issued durable native-pair selection.
 */
async function sealedRetargetFixture(withSdkProducer = false) {
  const value = await fixture();
  const sourceRoot = path.resolve(path.dirname(testFile), '../../..');
  write(value.root, 'agent-runtime.config.v1.yaml', read(sourceRoot, 'agent-runtime.config.v1.yaml'));
  write(value.root, 'AGENTS.md', 'fixture policy\n');
  const maintained: unknown = JSON.parse(read(sourceRoot, 'packages/agent/package.json').toString());
  const declared: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
  assert.ok(isFixtureRecord(maintained) && isFixtureRecord(maintained.dependencies) && isFixtureRecord(declared));
  const declaredPackageJson = { ...declared };

  if (withSdkProducer)
    Object.assign(declaredPackageJson, { engines: { bun: '1.4.2', npm: '10.x', node: '22.0.0' }, scripts: {} });

  Object.assign(declaredPackageJson, {
    dependencies: { '@openclaw/fs-safe': maintained.dependencies['@openclaw/fs-safe'] },
  });
  write(value.root, 'packages/agent/package.json', declaredPackageJson);
  write(value.root, 'packages/agent/bun.lock', read(sourceRoot, 'packages/agent/bun.lock'));
  const journalBytes = read(value.root, folder + '/release.json');
  const testsBytes = read(value.root, folder + '/tests.json');
  const sealBytes = read(value.root, folder + '/source-seal.json');
  const archiveBytes = read(value.root, archive);
  rmSync(path.join(value.root, folder), { recursive: true, force: true });
  rmSync(path.join(value.root, '.tmp/releases', operation), { recursive: true, force: true });
  const manifest: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString('utf8'));
  await withReleaseAdmission(value.root, () =>
    releasePreparation.publishReleasePreparation(
      value.root,
      {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: operation,
        version,
        status: 'awaiting_assurance',
      },
      manifest,
      null,
    ),
  );

  if (!withSdkProducer) write(value.root, folder + '/release.json', journalBytes);
  write(value.root, folder + '/tests.json', testsBytes);
  write(value.root, folder + '/source-seal.json', sealBytes);

  if (!withSdkProducer) write(value.root, archive, archiveBytes);
  else {
    for (const name of ['install/install.sh', 'packages/agent/tooling/install-windows.ps1']) {
      write(value.root, name, read(sourceRoot, name));
    }

    write(value.root, 'packages/agent/instructions/development-lifecycle.md', '# Fixture lifecycle\n');
  }

  const commit = commitFixture(value.root);
  const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });

  return { ...value, commit, pair };
}

const sealedCases: RetargetCase[] = [
  [
    'approved native pair requires the intact committed preparation for the operation',
    async () => {
      const value = await preparedNativePairFixture();
      const { input, successorFolder, baseCommit, recipe } = value;
      const recipeFile = successorFolder + '/committed-source.json';
      const sealedRecipe = read(value.root, recipeFile);
      rmSync(path.join(value.root, recipeFile));
      await assert.rejects(
        ciEvidence.issueApprovedNativePair({ ...input, commit: baseCommit }),
        /committed release recipe differs/,
      );
      write(value.root, recipeFile, '{}\n');
      await assert.rejects(
        ciEvidence.issueApprovedNativePair({ ...input, commit: baseCommit }),
        /committed release recipe differs/,
      );
      assert.equal(existsSync(path.join(value.root, successorFolder, 'native-pair.json')), false);
      write(value.root, recipeFile, sealedRecipe);
      write(value.root, 'packages/agent/package.json', Buffer.from(recipe.manifest_after, 'base64'));
      const finalCommit = commitFixture(value.root);
      const pair = await ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit });
      assert.equal(pair.linux.source_binding, recipe.expected_source_binding);
      rmSync(path.join(value.root, successorFolder, 'preparation.json'));
      await assert.rejects(
        ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit }),
        /preparation receipt is missing/,
      );
    },
  ],
  [
    'approved native pair rejects a published successor with changed committed Source',
    async () => {
      const { root, input, successorFolder, recipe } = await preparedNativePairFixture();
      write(root, 'packages/agent/package.json', Buffer.from(recipe.manifest_after, 'base64'));
      write(root, 'packages/agent/lib.js', 'export const changed = true;\n');
      const drift = commitFixture(root);
      await assert.rejects(
        ciEvidence.issueApprovedNativePair({ ...input, commit: drift }),
        /prepared release afterimage/,
      );
      assert.equal(existsSync(path.join(root, successorFolder, 'native-pair.json')), false);
    },
  ],
  [
    'sealed native pair refuses a missing selection for a committed operation before provider access',
    async () => {
      const { root, input, successorFolder, baseCommit } = await preparedNativePairFixture();
      const previousFetch = globalThis.fetch;
      let fetches = 0;
      globalThis.fetch = mockedFetch(previousFetch, async () => {
        fetches++;
        throw Error('provider fetch must not run for a refused selection');
      });

      try {
        const selection = [
          input.operation,
          baseCommit,
          '123',
          '1',
          'a'.repeat(64),
          '1',
          '.tmp/linux.zip',
          'b'.repeat(64),
          '2',
          '.tmp/windows.zip',
        ];

        for (const step of ['--stage-observe-native-pair', '--observe-native-pair']) {
          const args = [step, ...selection, ...(step === '--stage-observe-native-pair' ? ['fixture controller'] : [])];
          await assert.rejects(releaseLocal.main(args, root), /native pair selection is missing/);
        }

        rmSync(path.join(root, successorFolder, 'committed-source.json'));
        assert.throws(
          () => ciEvidence.readNativePairSelection(root, input.operation, 'historical'),
          /native pair selection is missing/,
        );
        assert.equal(fetches, 0);
        assert.equal(existsSync(path.join(root, successorFolder, 'retarget')), false);
      } finally {
        globalThis.fetch = previousFetch;
      }
    },
  ],
  [
    'sealed native pair historical read survives installation and a successor pending release',
    async () => {
      const value = await nativePairFixture();
      const commit = commitFixture(value.root);
      const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
      write(value.root, folder + '/release.json', {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: operation,
        version,
        status: 'successful',
        install_started: true,
      });
      write(value.root, pending, {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: 'later-operation',
        version: '0.1.3',
        status: 'awaiting_assurance',
      });
      assert.throws(() => ciEvidence.readNativePairSelection(value.root, operation), /current journals/);
      const retained = ciEvidence.readNativePairSelection(value.root, operation, 'historical');
      assert.deepEqual(retained?.linux, pair.linux);
      assert.deepEqual(retained?.windows, pair.windows);
    },
  ],
  [
    'sealed native pair stage and observe refuse drifted selection before any provider fetch',
    async () => {
      const value = await nativePairFixture();
      const commit = commitFixture(value.root);
      const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });

      const main = releaseLocal.main;

      const stageArgs = [
        '--stage-observe-native-pair',
        operation,
        commit,
        '123',
        '1',
        pair.linux.request_id,
        '1',
        '.tmp/linux.zip',
        pair.windows.request_id,
        '2',
        '.tmp/windows.zip',
        'isolated fixture controller',
      ];

      const observeArgs = [
        '--observe-native-pair',
        operation,
        commit,
        '123',
        '1',
        pair.linux.request_id,
        '1',
        '.tmp/linux.zip',
        pair.windows.request_id,
        '2',
        '.tmp/windows.zip',
      ];

      const previousFetch = globalThis.fetch;
      let fetches = 0;
      globalThis.fetch = mockedFetch(previousFetch, async () => {
        fetches++;
        throw Error('provider fetch must not run for a refused selection');
      });

      try {
        await assert.rejects(
          main(
            stageArgs.map((arg, index) => (index === 2 ? 'b'.repeat(40) : arg)),
            value.root,
          ),
          /commit differs/,
        );
        await assert.rejects(
          main(
            stageArgs.map((arg, index) => (index === 5 ? 'f'.repeat(64) : arg)),
            value.root,
          ),
          /request selection differs/,
        );
        write(value.root, folder + '/native-pair.json', '{"tampered":true}\n');
        await assert.rejects(main(stageArgs, value.root), /contract fields differ|selection is invalid/);
        await assert.rejects(main(observeArgs, value.root), /contract fields differ|selection is invalid/);
        assert.equal(fetches, 0);
        assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
      } finally {
        globalThis.fetch = previousFetch;
      }
    },
  ],
];

export { sealedCases, sealedRetargetFixture, preparedNativePairFixture };
