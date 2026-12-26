import assert from 'node:assert/strict';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import JSZip from 'jszip';
import { linkFixturePath } from '../../tooling/admission-gate-fixture.js';
import { dependencyCacheFixture } from './release-retarget-fixtures.ts';
import { releaseSourceBinding } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { testInputBinding } from '../../../../tooling/agent/release-assurance.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { isUnknownSynchronousChild } from './synchronous-child-outcome.ts';
import { sdkCompatibilityManifest } from '../../tooling/pack-sdk.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type RetargetCase,
  testFile,
  folder,
  operation,
  version,
  custody,
  type CIDeliveryCandidate,
  mockedFetch,
  fetchURL,
  successful,
} from './release-retarget-core.ts';
import { sealedRetargetFixture } from './release-retarget-sealed.ts';
import { write } from './release-retarget-candidate.ts';
import {
  read,
  isArchiveReader,
  packMetadata,
  candidateManifest,
  requireFormationResult,
} from './release-retarget-data.ts';
import { targetCandidateFixture } from './release-retarget-target.ts';

const sdkCases: RetargetCase[] = [
  [
    'sealed native pair receives a verified Linux SDK before retarget and replays',
    async () => {
      const value = await sealedRetargetFixture(true);
      const sourceRoot = path.resolve(path.dirname(testFile), '../../..');
      const inputs = ['packages/agent/lib.js'];

      const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
        const file = '.tmp/' + lane + '-sealed-fixture.json';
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
      const { commit, pair } = value;
      const committedBinding = pair.linux.source_binding;
      const sdkManifest = sdkCompatibilityManifest({ root: path.join(value.root, 'packages/agent') }).bytes;
      write(value.root, '.tmp/sdk-input/package.json', sdkManifest);
      write(value.root, '.tmp/sdk-input/dist/src/index.js', 'export const sdk = true;\n');
      write(value.root, '.tmp/sdk-input/dist/src/trusted-host.js', 'export const host = true;\n');

      const packed = spawnSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--filename', 'package.tgz'], {
        cwd: path.join(value.root, '.tmp/sdk-input'),
        encoding: 'utf8',
        timeout: 3000,
        windowsHide: true,
      });

      if (isUnknownSynchronousChild(packed)) custody.outcomeUnknown = true;
      assert.equal(packed.status, 0, packed.stderr);
      const sdkBytes = read(value.root, '.tmp/sdk-input/package.tgz');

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
      const requests = { 'bun-linux-x64': pair.linux, 'bun-windows-x64': pair.windows };

      for (const [index, target] of (['bun-linux-x64', 'bun-windows-x64'] as const).entries()) {
        const item = await targetCandidateFixture(value.root, target);
        const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
        assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));
        write(value.root, item.candidatePath, { ...descriptor, source_binding: committedBinding });

        const manifestBytes = await archiveReader.readArchiveEntry(
          path.join(value.root, descriptor.archive),
          'package/dist/standalone/manifest.json',
          { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
        );

        const candidate: CIDeliveryCandidate = {
          operation_id: operation,
          version,
          source_binding: committedBinding,
          pack_metadata: packMetadata(descriptor.pack_metadata),
          archive_sha256: sha(item.bytes),
          manifest_sha256: sha(manifestBytes),
          manifest: candidateManifest(JSON.parse(manifestBytes.toString())),
        };

        const request = requests[target];

        const nativeAsset = await archiveReader.readArchiveEntry(
          path.join(value.root, descriptor.archive),
          'package/dist/standalone/' + candidate.manifest.asset.file,
          { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
        );

        const zip = new JSZip()
          .file('candidate.json', json(candidate))
          .file('manifest.json', manifestBytes)
          .file(candidate.manifest.asset.file, nativeAsset)
          .file(candidate.pack_metadata[0]!.filename, item.bytes)
          .file(
            'native-build.result.json',
            json({
              schema: 'VidaCIPhaseResult/v2',
              request_id: request.request_id,
              run_id: '123',
              run_attempt: 1,
              source_binding: committedBinding,
              archive_sha256: candidate.archive_sha256,
              phase: 'native-build',
              status: 'passed',
              dependency_cache: dependencyCacheFixture(),
            }),
          );

        if (target === 'bun-linux-x64') {
          zip.file('sdk-package.tgz', sdkBytes).file(
            'sdk-package.receipt.json',
            json({
              schema: 'VidaCISdkPack/v1',
              operation_id: operation,
              version,
              source_commit: commit,
              source_binding: committedBinding,
              request_id: request.request_id,
              run_id: '123',
              run_attempt: 1,
              archive_sha256: sha(sdkBytes),
              archive_size: sdkBytes.length,
              manifest_sha256: sha(sdkManifest),
            }),
          );
        } else {
          zip.file('install-windows.ps1', read(value.root, 'packages/agent/tooling/install-windows.ps1'));
        }

        const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
        const transport = '.tmp/sealed-formed-' + index + '.zip';
        write(value.root, transport, bytes);
        const artifactId = String(index + 1);
        artifacts[artifactId] = {
          id: index + 1,
          name: ciEvidence.nativeBuildArtifactName(request.request_id, '123', 1),
          expired: false,
          created_at: '2026-10-04T09:00:30Z',
          digest: 'sha256:' + sha(bytes),
          workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
        };
        selected.push({ request_id: request.request_id, artifact_id: artifactId, transport_path: transport });
      }

      mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
      linkFixturePath(
        path.join(value.root, 'packages/agent/node_modules/@openclaw'),
        path.join(sourceRoot, 'packages/agent/node_modules/@openclaw'),
      );
      write(value.root, 'tooling/agent/release-ci-evidence.ts', 'changed in-scope consumer\n');
      write(value.root, 'tooling/agent/sealed-wip.ts', 'export const wip = true;\n');
      const workingManifest = Buffer.from('working manifest; not the committed package\r\n');
      write(value.root, 'packages/agent/package.json', workingManifest);
      assert.notEqual(releaseSourceBinding(value.root).source_binding, committedBinding);
      const workflow = read(value.root, '.github/workflows/agent-native-delivery.yml');
      const sealPath = folder + '/native-pair.json';
      const sealedBytes = read(value.root, sealPath);
      let driftOnObservation = true;
      const previousFetch = globalThis.fetch;
      globalThis.fetch = mockedFetch(previousFetch, async (input) => {
        const suffix = String(fetchURL(input)).replace(
          'https://api.github.com/repos/pomazanbohdan/vida-stack-lite',
          '',
        );

        if (suffix === '/actions/runs/123/attempts/1') {
          if (driftOnObservation) {
            driftOnObservation = false;
            write(value.root, sealPath, '{}\n');
          }

          return Response.json(run);
        }

        if (suffix.includes('/contents/'))
          return Response.json({ encoding: 'base64', content: workflow.toString('base64') });

        if (suffix.includes('/jobs?')) return Response.json({ total_count: jobs.length, jobs });

        if (suffix.startsWith('/actions/artifacts/'))
          return Response.json(artifacts[suffix.slice('/actions/artifacts/'.length)]);
        throw Error('Unexpected provider fixture request');
      });

      const main = releaseLocal.main;

      try {
        const stageArgs = [
          '--stage-observe-native-pair',
          operation,
          commit,
          '123',
          '1',
          ...selected.flatMap(({ request_id, artifact_id, transport_path }) => [
            request_id,
            artifact_id,
            transport_path,
          ]),
          'isolated fixture controller',
        ];

        await assert.rejects(main(stageArgs, value.root), /native pair selection changed/);
        assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
        assert.equal(existsSync(path.join(value.root, '.tmp/ci-retarget', operation)), false);
        write(value.root, sealPath, sealedBytes);
        const formed = requireFormationResult(await main(stageArgs, value.root));
        assert.equal(formed.schema, 'VidaLocalReleaseFormation/v2');
        assert.equal(formed.targets.length, 2);
        const sdkIntake = read(value.root, folder + '/ci-sdk-intake.json');
        const journal = read(value.root, folder + '/release.json');
        assert.deepEqual(await main(stageArgs, value.root), formed);
        const foreignPair = stageArgs.slice();
        foreignPair[3] = '124';
        await assert.rejects(main(foreignPair, value.root), /CI SDK pair readback differs/);
        assert.deepEqual(read(value.root, folder + '/ci-sdk-intake.json'), sdkIntake);
        assert.deepEqual(read(value.root, folder + '/release.json'), journal);
        assert.equal(existsSync(path.join(value.root, '.vida/project.yaml')), false);
        assert.notEqual(releaseSourceBinding(value.root).source_binding, committedBinding);

        const observed: unknown = await main(['--observe-native-pair', ...stageArgs.slice(1, -1)], value.root);

        assert.deepEqual(observed, formed);
        assert.deepEqual(read(value.root, 'packages/agent/package.json'), workingManifest);
        assert.equal(existsSync(path.join(value.root, successful)), false);
      } finally {
        globalThis.fetch = previousFetch;
      }
    },
    30000,
  ],
];

export { sdkCases };
