import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as retargetOwner from '../../bin/repair-release-retarget.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import * as releaseAssurance from '../../../../tooling/agent/release-assurance.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type RetargetCase,
  folder,
  pending,
  mockedFetch,
  operation,
  version,
  archive,
} from './release-retarget-core.ts';
import { withPairedQualifiedFixture } from './release-retarget-host.ts';
import { sealedRetargetFixture } from './release-retarget-sealed.ts';
import { write } from './release-retarget-candidate.ts';
import { read } from './release-retarget-data.ts';
import { withPairProvider } from './release-retarget-provider.ts';

const publicationCases: RetargetCase[] = [];
const pairedPublicationBudgetMs = process.platform === 'win32' ? 60_000 : 30_000;

publicationCases.push([
  'sealed publication joins failed original producer pair and rejects producer and manifest drift',
  async () => {
    const started = performance.now();
    await withPairedQualifiedFixture();
    const elapsed = performance.now() - started;
    assert.ok(elapsed <= pairedPublicationBudgetMs, `Paired publication assertions took ${Math.round(elapsed)} ms`);
  },
  pairedPublicationBudgetMs,
]);

publicationCases.push([
  'publication qualification refuses an existing archive-only retarget before provider access',
  async () => {
    const { root } = await sealedRetargetFixture(true);
    const stagedArchive = folder + '/retarget/candidate/archive.tgz';
    write(root, stagedArchive, 'retained partial staging');
    const protectedPaths = [stagedArchive, pending, folder + '/release.json', folder + '/native-pair.json'];
    const before = protectedPaths.map((relative) => read(root, relative));
    const previousFetch = globalThis.fetch;
    const openSource = spyOn(ciEvidence, 'openNativePairCommittedSource');
    let fetches = 0;
    globalThis.fetch = mockedFetch(previousFetch, async () => {
      fetches++;
      throw Error('incomplete retarget reached the provider');
    });

    try {
      await assert.rejects(
        releaseAssurance.qualifyApprovedGitHubPublication({
          root,
          operation,
          run_id: '123',
          run_attempt: 2,
          token: 'fixture',
        }),
        /Qualification retarget is incomplete; preserve UNKNOWN/,
      );
      assert.equal(fetches, 0);
      assert.equal(openSource.mock.calls.length, 0);
      assert.deepEqual(
        protectedPaths.map((relative) => read(root, relative)),
        before,
      );
      assert.deepEqual(readdirSync(path.join(root, folder, 'retarget')), ['candidate']);
      assert.deepEqual(readdirSync(path.join(root, folder, 'retarget/candidate')), ['archive.tgz']);
      assert.equal(existsSync(path.join(root, folder, 'publication-qualification')), false);
    } finally {
      globalThis.fetch = previousFetch;
      openSource.mockRestore();
    }
  },
]);

publicationCases.push([
  'publication qualification rejects an incomplete retarget that appears during producer observation',
  async () => {
    const value = await sealedRetargetFixture(true);
    const { root } = value;
    const stagedArchive = folder + '/retarget/candidate/archive.tgz';
    const protectedPaths = [pending, folder + '/release.json', folder + '/native-pair.json'];
    const before = protectedPaths.map((relative) => read(root, relative));
    const readMembers = ciEvidence.readCIProducerFormationMembers;
    let observed = false;

    const reader = spyOn(ciEvidence, 'readCIProducerFormationMembers').mockImplementation(async (input) => {
      const members = await readMembers(input);

      if (!observed) {
        write(root, stagedArchive, 'retarget started during producer observation');
        observed = true;
      }

      return members;
    });

    try {
      await assert.rejects(
        withPairProvider(value, operation, version, folder, pending, async () => {}),
        /Qualification retarget is incomplete; preserve UNKNOWN/,
      );
      assert.equal(observed, true);
      assert.deepEqual(
        protectedPaths.map((relative) => read(root, relative)),
        before,
      );
      assert.equal(read(root, stagedArchive).toString('utf8'), 'retarget started during producer observation');
      assert.equal(existsSync(path.join(root, folder, 'publication-qualification')), false);
    } finally {
      reader.mockRestore();
    }
  },
  pairedPublicationBudgetMs,
]);

publicationCases.push([
  'publication observer and qualification use independent single Source scopes',
  async () => {
    const value = await sealedRetargetFixture(true);
    await withPairProvider(value, operation, version, folder, pending, async () => {}, false, true);
  },
  30000,
]);

publicationCases.push([
  'paired qualification marker retries offline with identical retained bytes',
  async () => {
    const readSource = releaseArtifacts.releaseSourceBinding;
    const stageCandidate = retargetOwner.stageNativeRetargetCandidate;
    let staging = false;
    let stages = 0;
    const duplicateSourceScans: string[] = [];

    const reader = spyOn(releaseArtifacts, 'releaseSourceBinding').mockImplementation((...args) => {
      const callers = new Error().stack ?? '';

      if (staging || callers.includes('sourceObservations') || callers.includes('verifyCIDeliveryFormationPair'))
        duplicateSourceScans.push(args[0] ?? '<cwd>');

      return readSource(...args);
    });

    const stager = spyOn(retargetOwner, 'stageNativeRetargetCandidate').mockImplementation(async (options) => {
      staging = true;
      stages++;

      try {
        return await stageCandidate(options);
      } finally {
        staging = false;
      }
    });

    try {
      await withPairedQualifiedFixture(async ({ root, operation, base }) => {
        const marker = base + '/qualification.json';
        const before = read(root, marker);
        const previousFetch = globalThis.fetch;
        let fetches = 0;
        globalThis.fetch = mockedFetch(previousFetch, async () => {
          fetches++;
          throw Error('unexpected retry fetch');
        });

        try {
          const result = await releaseLocal.main(['--qualify-published-pair', operation, '123', '2'], root);
          assert.deepEqual(result, JSON.parse(before.toString('utf8')));
          assert.deepEqual(read(root, marker), before);
          assert.equal(fetches, 0);
        } finally {
          globalThis.fetch = previousFetch;
        }
      });
      assert.equal(stages, 2);
      assert.deepEqual(duplicateSourceScans, [], 'qualification phases share the descriptor-verified committed Source');
    } finally {
      stager.mockRestore();
      reader.mockRestore();
    }
  },
  60000,
]);

for (const [driftGuard, testName] of [
  [1, 'qualified staging refuses committed Source drift before reservation'],
  [2, 'qualified staging refuses committed Source drift after archive copy'],
  [3, 'qualified staging refuses committed Source drift just before the seal'],
] as const) {
  publicationCases.push([
    testName,
    async () => {
      const value = await sealedRetargetFixture(true);
      const stageCandidate = retargetOwner.stageNativeRetargetCandidate;
      const protectedPaths = [pending, folder + '/release.json', archive];
      let protectedBefore: Buffer[] | undefined;
      let scans = 0;
      const scansBeforeGuard: number[] = [];

      const stager = spyOn(retargetOwner, 'stageNativeRetargetCandidate').mockImplementation((options) => {
        const sourceRoot = options.sourceRoot;
        assert.ok(isStringValue(sourceRoot) && sourceRoot.includes('vida-committed-source-'));
        protectedBefore = protectedPaths.map((file) => read(value.root, file));
        const bound = options.boundSource;
        assert.ok(bound);

        return stageCandidate({
          ...options,
          boundSource: {
            ...bound,
            readBinding() {
              scans++;

              return bound.readBinding();
            },
            matchesSource() {
              scans++;

              return bound.matchesSource();
            },
          },
          guard: () => {
            options.guard?.();
            scansBeforeGuard.push(scans);

            if (scansBeforeGuard.length !== driftGuard) return;
            const pin = path.join(sourceRoot, 'packages/agent/.bun-version');
            const bytes = readFileSync(pin);
            bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
            writeFileSync(pin, bytes);
          },
        });
      });

      try {
        await assert.rejects(
          withPairProvider(value, operation, version, folder, pending, async () => {}),
          /committed Source changed|Source changed during staging/,
        );
        assert.deepEqual(scansBeforeGuard, [0, 1, 2].slice(0, driftGuard), 'one Source scan per stage boundary');

        const stages = ['candidate', 'candidates/bun-linux-x64', 'candidates/bun-windows-x64'].map((relative) =>
          path.join(value.root, folder, 'retarget', relative),
        );

        assert.equal(stages.filter(existsSync).length, driftGuard > 1 ? 1 : 0);
        assert.equal(
          stages.filter((stage) => existsSync(path.join(stage, 'archive.tgz'))).length,
          driftGuard > 1 ? 1 : 0,
        );
        assert.equal(
          stages.filter((stage) => existsSync(path.join(stage, 'payload'))).length,
          driftGuard === 3 ? 1 : 0,
        );
        assert.ok(protectedBefore);
        assert.deepEqual(
          protectedPaths.map((file) => read(value.root, file)),
          protectedBefore,
        );

        for (const stage of ['candidate', 'candidates/bun-linux-x64', 'candidates/bun-windows-x64'])
          assert.equal(existsSync(path.join(value.root, folder, 'retarget', stage, 'seal.json')), false);
        assert.equal(existsSync(path.join(value.root, folder, 'retarget/plan.json')), false);
      } finally {
        stager.mockRestore();
      }
    },
    60000,
  ]);
}

publicationCases.push([
  'qualified retarget refuses committed Source drift before replacing the SDK archive',
  async () => {
    const value = await sealedRetargetFixture(true);
    const apply = retargetOwner.applyReleaseRetarget;
    const protectedPaths = [pending, folder + '/release.json', archive, folder + '/retarget/state.json'];
    let before: Buffer[] | undefined;
    let injected = false;

    const applying = spyOn(retargetOwner, 'applyReleaseRetarget').mockImplementation((input, options) => {
      assert.ok(options?.boundSource);
      const pin = path.join(options.boundSource.sourceRoot, 'packages/agent/.bun-version');
      before = protectedPaths.map((file) => read(value.root, file));

      return apply(input, {
        ...options,
        guard: () => {
          options.guard?.();
          writeFileSync(pin, 'drift during retarget');
          injected = true;
        },
      });
    });

    try {
      await assert.rejects(
        withPairProvider(value, operation, version, folder, pending, async () => {}),
        /frozen committed Source changed/,
      );
      assert.ok(injected && before);
      assert.deepEqual(
        protectedPaths.map((file) => read(value.root, file)),
        before,
      );
    } finally {
      applying.mockRestore();
    }
  },
  30000,
]);

publicationCases.push([
  'qualification refuses committed Source drift after local test evidence before formation writes',
  async () => {
    const value = await sealedRetargetFixture(true);
    const verify = ciEvidence.verifyCIDeliveryFormationPair;
    let injected = false;

    const forming = spyOn(ciEvidence, 'verifyCIDeliveryFormationPair').mockImplementation((options) => {
      assert.ok(options.boundSource);
      const pin = path.join(options.boundSource.sourceRoot, 'packages/agent/.bun-version');

      return verify({
        ...options,
        recheckLocalTests: () => {
          options.recheckLocalTests();
          writeFileSync(pin, 'drift after local test checks');
          injected = true;
        },
      });
    });

    try {
      await assert.rejects(
        withPairProvider(value, operation, version, folder, pending, async () => {}),
        /Committed producer Source changed during formation/,
      );
      assert.ok(injected);
      assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
      assert.equal(
        existsSync(path.join(value.root, folder, 'publication-qualification/123-2/qualification.json')),
        false,
      );

      for (const request of [value.pair.linux, value.pair.windows])
        assert.equal(existsSync(path.join(value.root, folder, 'ci', request.request_id, 'result.json')), false);
    } finally {
      forming.mockRestore();
    }
  },
  30000,
]);

publicationCases.push([
  'paired publication refuses a swapped transport after provider download',
  async () => {
    const value = await sealedRetargetFixture(true);
    await withPairProvider(value, operation, version, folder, pending, undefined, false, false, 'swap');
  },
  30000,
]);

publicationCases.push([
  'paired publication refuses provider-authenticated invalid candidate bytes',
  async () => {
    const value = await sealedRetargetFixture(true);
    await withPairProvider(value, operation, version, folder, pending, undefined, false, false, 'candidate');
  },
  30000,
]);

export { publicationCases };
