import assert from 'node:assert/strict';
import { existsSync, cpSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { spyOn } from 'bun:test';
import JSZip from 'jszip';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import {
  linkFixturePath,
  nativeProducerPeerTarget,
  nativeProducerTarget,
} from '../../tooling/admission-gate-fixture.js';
import { dependencyCacheFixture } from './release-retarget-fixtures.ts';
import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import {
  stageNativeRetargetCandidate,
  readNativeRetargetCandidate,
  recheckNativeRetargetCandidate,
} from '../../bin/repair-release-retarget.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import {
  testInputBinding,
  verifyLocalPackTests,
  verifyLocalReleaseAssurance,
} from '../../../../tooling/agent/release-assurance.ts';
import * as releaseAssurance from '../../../../tooling/agent/release-assurance.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { encodeCIDeliveryResult } from '../../../../tooling/agent/release-ci-evidence.ts';
import { isFunctionValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type RetargetCase,
  testFile,
  folder,
  operation,
  version,
  type CIDeliveryCandidate,
  mockedFetch,
  fetchURL,
  pending,
  successful,
  roots,
  archive,
} from './release-retarget-core.ts';
import { fixture } from './release-retarget-fixture.ts';
import {
  read,
  isArchiveReader,
  packMetadata,
  candidateManifest,
  requireCandidate,
  requireCIRequest,
  requireFormationResult,
  fixtureJSONRecord,
} from './release-retarget-data.ts';
import { write, requestForCI } from './release-retarget-candidate.ts';
import { targetCandidateFixture } from './release-retarget-target.ts';
import { ciContext } from './release-retarget-ci.ts';

const approvalCases: RetargetCase[] = [
  [
    'the approved pair stages provider-bound targets before retarget and formation',
    async () => {
      const value = await fixture();
      const sourceRoot = path.resolve(path.dirname(testFile), '../../..');
      const maintained: unknown = JSON.parse(read(sourceRoot, 'packages/agent/package.json').toString());
      const initial: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
      assert.ok(isFixtureRecord(maintained) && isFixtureRecord(maintained.dependencies) && isFixtureRecord(initial));
      write(value.root, 'packages/agent/package.json', {
        ...initial,
        dependencies: { '@openclaw/fs-safe': maintained.dependencies['@openclaw/fs-safe'] },
      });
      write(value.root, 'packages/agent/bun.lock', read(sourceRoot, 'packages/agent/bun.lock'));
      mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
      linkFixturePath(
        path.join(value.root, 'packages/agent/node_modules/@openclaw'),
        path.join(sourceRoot, 'packages/agent/node_modules/@openclaw'),
      );
      const inputs = ['packages/agent/lib.js'];

      const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
        const file = '.tmp/' + lane + '-pair-fixture.json';
        write(value.root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

        return {
          lane,
          path: file,
          inputs,
          sha256: sha(read(value.root, file)),
          input_binding: testInputBinding(value.root, inputs),
        };
      });

      write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });

      const readerEntry = createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve(
        '@openclaw/fs-safe/archive',
      );

      const archiveReader: unknown = await import(readerEntry);
      assert.ok(isArchiveReader(archiveReader), 'qualified archive reader is unavailable');
      const workflow = read(value.root, '.github/workflows/agent-native-delivery.yml');
      const commit = 'a'.repeat(40);

      const run = {
        id: 123,
        run_attempt: 1,
        head_sha: commit,
        workflow_id: 374583166,
        path: '.github/workflows/agent-native-delivery.yml',
        event: 'workflow_dispatch',
        status: 'completed',
        conclusion: 'success',
        repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
        head_repository: { id: 1340911900 },
      };

      const jobs = ['linux', 'windows'].map((platform) => ({
        name: 'native-' + platform + '-x64',
        run_id: 123,
        run_attempt: 1,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-10-04T09:00:00Z',
        completed_at: '2026-10-04T09:01:00Z',
        steps: [{ name: 'native-build', status: 'completed', conclusion: 'success' }],
      }));

      // Producer: the GitHub artifact fixture literals below; every member is a JSON.parse-representable value.
      const artifacts: Record<string, CanonicalJsonValue> = {};
      const selected: Array<{ request_id: string; artifact_id: string; transport_path: string }> = [];

      for (const [index, target] of (['bun-linux-x64', 'bun-windows-x64'] as const).entries()) {
        const item = await targetCandidateFixture(value.root, target);
        const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
        assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));

        const manifestBytes = await archiveReader.readArchiveEntry(
          path.join(value.root, descriptor.archive),
          'package/dist/standalone/manifest.json',
          { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
        );

        const candidate: CIDeliveryCandidate = {
          operation_id: operation,
          version,
          source_binding: releaseSourceBinding(value.root).source_binding,
          pack_metadata: packMetadata(descriptor.pack_metadata),
          archive_sha256: sha(item.bytes),
          manifest_sha256: sha(manifestBytes),
          manifest: candidateManifest(JSON.parse(manifestBytes.toString())),
        };

        const request = requestForCI({ ...value.input, context: ciContext, target });

        const profile = {
          issuer: 'github-actions',
          repository_id: request.repository_id,
          project_ids: request.project_ids,
          target,
          required_checks: ['native-build'],
        };

        const cache = dependencyCacheFixture();

        const result = encodeCIDeliveryResult({
          request,
          candidate,
          profile,
          observation: {
            issuer: 'github-actions',
            run_id: '123',
            run_attempt: 1,
            conclusion: 'success',
            checks: [{ id: 'native-build', status: 'passed' }],
          },
          dependency_cache: cache,
        });

        const bytes = await new JSZip()
          .file('candidate.json', json(candidate))
          .file('result.json', result)
          .file(candidate.pack_metadata[0]!.filename, item.bytes)
          .generateAsync({ type: 'nodebuffer', compression: 'STORE' });

        const transport = '.tmp/formed-' + index + '.zip';
        write(value.root, transport, bytes);
        const artifactId = String(index + 1);
        artifacts[artifactId] = {
          id: index + 1,
          name: request.request_id + '-1',
          expired: false,
          created_at: '2026-10-04T09:00:30Z',
          digest: 'sha256:' + sha(bytes),
          workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
        };
        selected.push({ request_id: request.request_id, artifact_id: artifactId, transport_path: transport });
      }

      const stageAndObserve = releaseAssurance.stageApprovedGitHubFormationPair;

      assert.ok(isFunctionValue(stageAndObserve));
      const previousFetch = globalThis.fetch;
      globalThis.fetch = mockedFetch(previousFetch, async (input) => {
        const suffix = String(fetchURL(input)).replace(
          'https://api.github.com/repos/pomazanbohdan/vida-stack-lite',
          '',
        );

        if (suffix === '/actions/runs/123/attempts/1') return Response.json(run);

        if (suffix.includes('/contents/'))
          return Response.json({ encoding: 'base64', content: workflow.toString('base64') });

        if (suffix.includes('/jobs?')) return Response.json({ total_count: jobs.length, jobs });

        if (suffix.startsWith('/actions/artifacts/'))
          return Response.json(artifacts[suffix.slice('/actions/artifacts/'.length)]);
        throw Error('Unexpected provider fixture request');
      });

      try {
        const input = {
          ...value.input,
          version,
          source_commit: commit,
          run_id: '123',
          run_attempt: 1,
          linux: selected[0]!,
          windows: selected[1]!,
          actor: 'isolated fixture controller',
        };

        const before = read(value.root, pending);
        const source = read(value.root, 'packages/agent/lib.js');
        write(value.root, 'packages/agent/lib.js', 'changed source');
        await assert.rejects(stageAndObserve(input), /Source|source/);
        assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
        write(value.root, 'packages/agent/lib.js', source);
        jobs[1]!.conclusion = 'failure';
        await assert.rejects(stageAndObserve(input), /required native job differs/);
        assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
        assert.deepEqual(read(value.root, pending), before);
        jobs[1]!.conclusion = 'success';
        const mismatchRoot = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-mismatch-'));
        cpSync(value.root, mismatchRoot, { recursive: true, dereference: true });
        linkFixturePath(
          path.join(mismatchRoot, 'packages/agent/node_modules/jszip'),
          path.join(sourceRoot, 'packages/agent/node_modules/jszip'),
        );
        const first = selected[0]!;
        const forgedZip = await new JSZip().loadAsync(read(mismatchRoot, first.transport_path));
        const forgedCandidate = requireCandidate(JSON.parse(await forgedZip.file('candidate.json')!.async('string')));
        forgedCandidate.manifest.payloadId = 'b'.repeat(64);

        const request = requireCIRequest(
          JSON.parse(read(mismatchRoot, folder + '/ci/' + first.request_id + '/request.json').toString()),
        );

        const forgedResult = encodeCIDeliveryResult({
          request,
          candidate: forgedCandidate,
          profile: {
            issuer: 'github-actions',
            repository_id: request.repository_id,
            project_ids: request.project_ids,
            target: request.target,
            required_checks: ['native-build'],
          },
          observation: {
            issuer: 'github-actions',
            run_id: '123',
            run_attempt: 1,
            conclusion: 'success',
            checks: [{ id: 'native-build', status: 'passed' }],
          },
          dependency_cache: dependencyCacheFixture(),
        });

        forgedZip.file('candidate.json', json(forgedCandidate)).file('result.json', forgedResult);
        const forgedBytes = await forgedZip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
        write(mismatchRoot, first.transport_path, forgedBytes);
        const priorArtifact = artifacts['1'];
        assert.ok(isFixtureRecord(priorArtifact));
        artifacts['1'] = { ...priorArtifact, digest: 'sha256:' + sha(forgedBytes) };
        await assert.rejects(stageAndObserve({ ...input, root: mismatchRoot }), /Staged candidate differs/);
        const forgedStage = nativeProducerTarget() === 'bun-linux-x64' ? 'candidate' : 'candidates/bun-linux-x64';
        assert.equal(existsSync(path.join(mismatchRoot, folder + '/retarget/' + forgedStage + '/seal.json')), true);
        assert.equal(existsSync(path.join(mismatchRoot, folder + '/retarget/plan.json')), false);
        assert.equal(existsSync(path.join(mismatchRoot, '.agent/work/agent-local-release/formed.json')), false);
        artifacts['1'] = priorArtifact;
        const retainedRoot = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-unknown-'));
        cpSync(value.root, retainedRoot, { recursive: true, dereference: true });
        mkdirSync(path.join(retainedRoot, folder + '/retarget/candidate'), { recursive: true });
        write(retainedRoot, folder + '/retarget/candidate/incomplete', 'retained unknown');
        await assert.rejects(stageAndObserve({ ...input, root: retainedRoot }));
        assert.equal(read(retainedRoot, folder + '/retarget/candidate/incomplete').toString(), 'retained unknown');
        assert.equal(existsSync(path.join(retainedRoot, '.agent/work/agent-local-release/formed.json')), false);
        assert.deepEqual(read(retainedRoot, pending), before);

        const formed = requireFormationResult(
          await releaseLocal.main(
            [
              '--stage-observe-native-pair',
              operation,
              commit,
              '123',
              '1',
              selected[0]!.request_id,
              selected[0]!.artifact_id,
              selected[0]!.transport_path,
              selected[1]!.request_id,
              selected[1]!.artifact_id,
              selected[1]!.transport_path,
              'isolated fixture controller',
            ],
            value.root,
          ),
        );

        assert.equal(formed.schema, 'VidaLocalReleaseFormation/v2');
        assert.equal(formed.targets.length, 2);
        assert.equal(
          readNativeRetargetCandidate({ ...value.input, published: true }).manifest.target,
          nativeProducerTarget(),
        );
        assert.equal(
          readNativeRetargetCandidate({ ...value.input, target: nativeProducerPeerTarget() }).manifest.target,
          nativeProducerPeerTarget(),
        );
        assert.equal(existsSync(path.join(value.root, successful)), false);
      } finally {
        globalThis.fetch = previousFetch;
      }
    },
  ],
  [
    'retarget proof uses the manifest bytes covered by the stage seal',
    async () => {
      const value = await fixture();
      let complete = false;

      try {
        await value.stage();
        const relative = folder + '/retarget/candidate/payload/dist/standalone/manifest.json';
        const sealed = read(value.root, relative);
        const manifest: unknown = JSON.parse(sealed.toString('utf8'));
        assert.ok(isFixtureRecord(manifest));
        const other = Buffer.from(json({ ...manifest, payloadId: sha('different manifest read') }));
        const readReleaseBytes = releaseBoundary.readReleaseBytes;

        const reread = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((root, file, limit) =>
          root === value.root && file === relative ? other : readReleaseBytes(root, file, limit),
        );

        try {
          assert.equal(readNativeRetargetCandidate(value.input).manifest_sha256, sha(sealed));
        } finally {
          reread.mockRestore();
        }

        write(value.root, relative, other);
        assert.throws(() => readNativeRetargetCandidate(value.input), /candidate stage changed/);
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
    'two target-specific stages retain separate independently validated bytes',
    async () => {
      const value = await fixture();
      let complete = false;

      try {
        const priorState = read(value.root, folder + '/release.json');
        const priorPending = read(value.root, pending);
        await value.stage();
        const legacy = readNativeRetargetCandidate(value.input);
        assert.throws(() => readNativeRetargetCandidate({ ...value.input, target: 'bun-windows-x64' }));
        const linux = await targetCandidateFixture(value.root, 'bun-linux-x64');
        const windows = await targetCandidateFixture(value.root, 'bun-windows-x64');
        await stageNativeRetargetCandidate({ ...value.input, candidateFile: linux.candidatePath });
        await stageNativeRetargetCandidate({ ...value.input, candidateFile: windows.candidatePath });
        const sealPath = folder + '/retarget/candidates/bun-linux-x64/seal.json';
        const original = read(value.root, sealPath);
        const body = fixtureJSONRecord(original.toString('utf8'), 'missing Linux stage seal');
        delete body.digest;
        body.target = 'bun-windows-x64';
        write(value.root, sealPath, { ...body, digest: sha(json(body)) });
        assert.throws(
          () => readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' }),
          /candidate sealed target differs/,
        );
        write(value.root, sealPath, original);
        const l = readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' });
        const w = readNativeRetargetCandidate({ ...value.input, target: 'bun-windows-x64' });
        assert.equal(l.manifest.target, 'bun-linux-x64');
        assert.equal(w.manifest.target, 'bun-windows-x64');
        assert.notEqual(l.archive_sha256, w.archive_sha256);
        assert.notEqual(l.manifest.asset.sha256, w.manifest.asset.sha256);
        assert.equal(l.version, w.version);
        assert.equal(l.source_binding, w.source_binding);
        assert.equal(readNativeRetargetCandidate(value.input).candidate_digest, legacy.candidate_digest);
        assert.throws(
          () => readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64', published: true }),
          /published authority/,
        );
        assert.deepEqual(read(value.root, folder + '/release.json'), priorState);
        assert.deepEqual(read(value.root, pending), priorPending);
        write(value.root, pending, {
          schema: 'VidaLocalReleaseState/v1',
          operation_id: operation,
          version: '0.1.3',
          status: 'awaiting_assurance',
        });
        assert.throws(() => readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' }), /not eligible/);
        assert.throws(() => recheckNativeRetargetCandidate(value.root, l), /changed/);
        assert.deepEqual(read(value.root, archive), value.oldBytes);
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
    'target-indexed staging rejects missing and mixed targets and retains failed staging',
    async () => {
      const value = await fixture();
      let complete = false;

      try {
        const linux = await targetCandidateFixture(value.root, 'bun-linux-x64');

        const invalid = fixtureJSONRecord(
          read(value.root, linux.candidatePath).toString('utf8'),
          'native candidate fixture is malformed',
        );

        delete invalid.target;
        write(value.root, linux.candidatePath, invalid);
        await assert.rejects(stageNativeRetargetCandidate({ ...value.input, candidateFile: linux.candidatePath }));
        assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates')), false);
        await targetCandidateFixture(value.root, 'bun-linux-x64');
        await stageNativeRetargetCandidate({ ...value.input, candidateFile: linux.candidatePath });
        const before = readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' });
        const mixed = await targetCandidateFixture(value.root, 'bun-windows-x64', 'bun-linux-x64');
        await assert.rejects(
          stageNativeRetargetCandidate({ ...value.input, candidateFile: mixed.candidatePath }),
          /candidate manifest target differs/,
        );
        assert.equal(
          readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' }).candidate_digest,
          before.candidate_digest,
        );
        assert.throws(() => readNativeRetargetCandidate({ ...value.input, target: 'bun-windows-x64' }));
        assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates/bun-windows-x64')), true);
        assert.deepEqual(read(value.root, archive), value.oldBytes);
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
    'staging rejects invalid member sizes at metadata parsing before reservation',
    async () => {
      const value = await fixture();
      let complete = false;

      try {
        const selected = await targetCandidateFixture(value.root, 'bun-linux-x64');
        const candidate: unknown = JSON.parse(read(value.root, selected.candidatePath).toString('utf8'));
        assert.ok(isObjectValue(candidate) && candidate !== null);
        assert.ok('pack_metadata' in candidate);
        const [entry] = releaseBoundary.parseReleasePackMetadata(candidate.pack_metadata);
        const journal = read(value.root, folder + '/release.json');

        for (const size of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
          write(value.root, selected.candidatePath, {
            ...candidate,
            pack_metadata: [
              { ...entry, files: entry.files.map((file, index) => (index === 0 ? { ...file, size } : file)) },
            ],
          });
          await assert.rejects(
            stageNativeRetargetCandidate({ ...value.input, candidateFile: selected.candidatePath }),
            /release pack file metadata invalid/,
          );
        }

        assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates')), false);
        assert.deepEqual(read(value.root, folder + '/release.json'), journal);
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
    'target-indexed staging rejects a different version or Source before reserving',
    async () => {
      for (const mismatch of ['version', 'source_binding'] as const) {
        const value = await fixture();
        let complete = false;

        try {
          const selected = await targetCandidateFixture(value.root, 'bun-linux-x64');
          const record: unknown = JSON.parse(read(value.root, selected.candidatePath).toString('utf8'));
          assert.ok(isFixtureRecord(record));
          const changed = { ...record, [mismatch]: mismatch === 'version' ? '0.1.3' : 'f'.repeat(64) };
          write(value.root, selected.candidatePath, changed);
          const original = read(value.root, folder + '/release.json');
          await assert.rejects(stageNativeRetargetCandidate({ ...value.input, candidateFile: selected.candidatePath }));
          assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates')), false);
          assert.deepEqual(read(value.root, folder + '/release.json'), original);
          assert.deepEqual(read(value.root, archive), value.oldBytes);
          complete = true;
        } finally {
          if (complete) {
            rmSync(value.root, { recursive: true, force: true });
            roots.delete(value.root);
          }
        }
      }
    },
  ],
  [
    'local pack qualification uses current local test evidence without granting CI or install authority',
    async () => {
      const value = await fixture();
      let complete = false;

      try {
        const inputs = ['packages/agent/lib.js'];
        const lanes = ['retained-behavior', 'static', 'release-local'];

        const tests = lanes.map((lane) => {
          const file = '.tmp/' + lane + '-fixture.json';
          const log = { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' };
          write(value.root, file, log);

          return {
            lane,
            path: file,
            inputs,
            sha256: sha(read(value.root, file)),
            input_binding: testInputBinding(value.root, inputs),
          };
        });

        write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });
        const expected = releaseSourceBinding(value.root).source_binding;
        assert.deepEqual(await verifyLocalPackTests({ ...value.input, version }), { source_binding: expected });
        await assert.rejects(verifyLocalReleaseAssurance({ ...value.input, version }), /CI evidence invalid/);
        write(value.root, '.tmp/static-fixture.json', {
          exit_code: 1,
          command: 'fixture',
          started_at: 'fixture',
          completed_at: 'fixture',
        });
        await assert.rejects(verifyLocalPackTests({ ...value.input, version }), /missing, failed or bound/);
        assert.deepEqual(read(value.root, archive), value.oldBytes);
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

export { approvalCases };
