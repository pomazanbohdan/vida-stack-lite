import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spyOn } from 'bun:test';
import { releaseState } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseAssurance from '../../../../tooling/agent/release-assurance.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { type RetargetCase, folder, pending, mockedFetch, operation } from './release-retarget-core.ts';
import { sealedRetargetFixture } from './release-retarget-sealed.ts';
import { read } from './release-retarget-data.ts';
import { write } from './release-retarget-candidate.ts';

const qualificationCases: RetargetCase[] = [
  [
    'publication qualification refuses incompatible basis before Source and provider effects',
    async () => {
      const value = await sealedRetargetFixture(true);
      const journal = path.join(value.root, folder, 'release.json');
      const original = readFileSync(journal);
      const state = releaseState(journal);
      const protectedPaths = [pending, folder + '/native-pair.json'];
      const protectedBefore = protectedPaths.map((item) => read(value.root, item));
      let fetches = 0;
      const priorFetch = globalThis.fetch;
      globalThis.fetch = mockedFetch(priorFetch, async () => {
        fetches++;
        throw Error('unexpected provider');
      });
      const opened = spyOn(ciEvidence, 'openNativePairCommittedSource');

      try {
        for (const body of [
          {
            schema: 'VidaReleaseInstallBasis/v1',
            mode: 'ordinary',
            operation_id: operation,
            admission_sha256: 'a'.repeat(64),
            candidate_sha256: 'b'.repeat(64),
          },
          {
            schema: 'VidaReleaseInstallBasis/v1',
            mode: 'publication',
            operation_id: operation,
            intent_sha256: 'c'.repeat(64),
            formation_digest: 'd'.repeat(64),
          },
        ]) {
          const install_basis = { ...body, digest: sha(json(body)) };
          writeFileSync(journal, json({ ...state, install_basis }));
          const before = readFileSync(journal);
          await assert.rejects(
            releaseAssurance.qualifyApprovedGitHubPublication({
              root: value.root,
              operation,
              run_id: '123',
              run_attempt: 2,
              token: 'fixture',
            }),
            /Existing install basis cannot be rebound/,
          );
          assert.deepEqual(readFileSync(journal), before);
          assert.deepEqual(
            protectedPaths.map((item) => read(value.root, item)),
            protectedBefore,
          );
          assert.equal(existsSync(path.join(value.root, folder, 'publication-qualification')), false);
        }

        const body = {
          schema: 'VidaReleaseInstallBasis/v1',
          mode: 'publication',
          operation_id: operation,
          intent_sha256: 'c'.repeat(64),
          formation_digest: 'd'.repeat(64),
        };

        const intent = folder + '/publication-qualification/123-2/intent.json';
        write(value.root, intent, 'wrong retained intent');
        writeFileSync(journal, json({ ...state, install_basis: { ...body, digest: sha(json(body)) } }));
        const before = readFileSync(journal);
        await assert.rejects(
          releaseAssurance.qualifyApprovedGitHubPublication({
            root: value.root,
            operation,
            run_id: '123',
            run_attempt: 2,
            token: 'fixture',
          }),
          /Existing install basis cannot be rebound/,
        );
        assert.deepEqual(readFileSync(journal), before);
        assert.equal(read(value.root, intent).toString(), 'wrong retained intent');
        assert.deepEqual(
          protectedPaths.map((item) => read(value.root, item)),
          protectedBefore,
        );
        assert.equal(fetches, 0);
        assert.equal(opened.mock.calls.length, 0);
      } finally {
        opened.mockRestore();
        globalThis.fetch = priorFetch;
        writeFileSync(journal, original);
      }
    },
  ],
];

export { qualificationCases };
