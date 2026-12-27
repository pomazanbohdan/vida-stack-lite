import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  rmdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { spyOn } from 'bun:test';
import JSZip from 'jszip';
import { loadRuntimeConfig, runtimePackageCodePaths } from '../../src/config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import * as endpointOwner from '../../bin/recover-completed-source-report.ts';
import * as installedRuntime from '../../bin/runtime-config-rebind.ts';
import * as sourceSnapshots from '../../src/orchestration/scoped-source-snapshot.ts';
import { linkFixturePath } from '../../tooling/admission-gate-fixture.js';
import { dependencyCacheFixture } from './release-retarget-fixtures.ts';
import { releaseState } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import { executeRelease, runCommand } from '../../../../tooling/agent/release-local.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import { testInputBinding, verifyLocalReleaseAssurance } from '../../../../tooling/agent/release-assurance.ts';
import * as releaseAssurance from '../../../../tooling/agent/release-assurance.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { isUnknownSynchronousChild } from './synchronous-child-outcome.ts';
import { sdkCompatibilityManifest } from '../../tooling/pack-sdk.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type CIDeliveryRequest,
  testFile,
  custody,
  type CIDeliveryCandidate,
  mockedFetch,
  fetchURL,
  successful,
} from './release-retarget-core.ts';
import { type PairedQualifiedFixture, readFixtureManifest } from './release-retarget-paired.ts';
import { isArchiveReader, read, candidateManifest, packMetadata } from './release-retarget-data.ts';
import { write } from './release-retarget-candidate.ts';
import { captureTargetFixtureInputs, targetCandidateFixture } from './release-retarget-target.ts';

function pairRunJobs() {
  const step = (name: string, number: number, start: string, end: string) => ({
    name,
    number,
    status: 'completed',
    conclusion: 'success',
    started_at: `2026-10-04T${start}Z`,
    completed_at: `2026-10-04T${end}Z`,
  });

  const job = (
    id: number,
    name: string,
    run_attempt: number,
    start: string,
    end: string,
    steps: ReturnType<typeof step>[],
  ) => ({
    id,
    name,
    run_id: 123,
    run_attempt,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-04T' + start + 'Z',
    completed_at: '2026-10-04T' + end + 'Z',
    steps,
  });

  const nativeJobs = ['linux', 'windows'].map((platform, index) =>
    job(index + 10, 'native-' + platform + '-x64', 1, '09:00:00', '09:01:00', [
      step('native-build', 1, '09:00:05', '09:00:20'),
    ]),
  );

  const quality = job(9, 'release-assurance', 1, '08:58:00', '08:59:00', [
    step('release-assurance', 1, '08:58:05', '08:58:50'),
  ]);

  const publisherJob = job(30, 'publish-public-release', 2, '09:02:00', '09:03:00', [
    step('publish-release', 1, '09:02:05', '09:02:15'),
    step('upload-publication-receipt', 2, '09:02:20', '09:02:40'),
  ]);

  return { nativeJobs, quality, publisherJob };
}

function pairAggregateFailure(expected: string) {
  return (error: Error) => {
    assert.ok(error instanceof AggregateError);
    assert.ok(error.errors.some((item) => item instanceof Error && item.message.includes(expected)));

    return true;
  };
}

async function withPairProvider(
  value: { root: string; commit: string; pair: { linux: CIDeliveryRequest; windows: CIDeliveryRequest } },
  operation: string,
  version: string,
  folder: string,
  pending: string,
  onReady?: (fixture: PairedQualifiedFixture) => Promise<void>,
  initialized = false,
  measureOpenings = false,
  transportProbe: 'swap' | 'candidate' | 'workflow-count' | 'workflow-drift' | 'run-drift' | null = null,
  formationGuardProbe: 'pending' | 'tests' | null = null,
): Promise<void> {
  const sourceRoot = path.resolve(path.dirname(testFile), '../../..');

  const readerEntry = createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve(
    '@openclaw/fs-safe/archive',
  );

  const reader: unknown = await import(readerEntry);
  assert.ok(isArchiveReader(reader));
  const { commit, pair } = value;
  const partialBase = `${folder}/publication-qualification/123-2`;

  const partialIntent: unknown =
    initialized && existsSync(path.join(value.root, partialBase, 'intent.json'))
      ? JSON.parse(read(value.root, `${partialBase}/intent.json`).toString('utf8'))
      : null;

  const boundProducers =
    isFixtureRecord(partialIntent) &&
    isFixtureRecord(partialIntent.binding) &&
    Array.isArray(partialIntent.binding.producers)
      ? partialIntent.binding.producers
      : null;

  async function retainedZip(zip: InstanceType<typeof JSZip>, digest: string, near: Date): Promise<Buffer> {
    const anchor = Math.floor(near.getTime() / 2000) * 2000;

    for (let offset = -20; offset <= 20; offset += 2) {
      for (const file of Object.values(zip.files)) file.date = new Date(anchor + offset * 1000);
      const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });

      if (sha(bytes) === digest) return bytes;
    }

    throw Error('Retained provider ZIP cannot be reconstructed from exact observed digest; preserve UNKNOWN.');
  }

  const sdkManifest = sdkCompatibilityManifest({ root: path.join(value.root, 'packages/agent') }).bytes;
  let sdk: Buffer;

  if (initialized)
    sdk = read(
      value.root,
      boundProducers ? `${partialBase}/sdk.tgz` : `.tmp/releases/${operation}/vida-agent-${version}.tgz`,
    );
  else {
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
    sdk = read(value.root, '.tmp/sdk-input/package.tgz');
  }

  const members = new Map<string, Buffer>();
  const transports = new Map<string, Buffer>();
  const artifacts = new Map<string, Record<string, CanonicalJsonValue>>();
  const producers = [];
  const proofCandidates = [];
  const sharedInputs = boundProducers ? undefined : captureTargetFixtureInputs(value.root);

  for (const [index, target] of (['bun-linux-x64', 'bun-windows-x64'] as const).entries()) {
    const request = target === 'bun-linux-x64' ? pair.linux : pair.windows;

    const item = boundProducers
      ? { candidatePath: `.tmp/${target}.json`, bytes: read(value.root, `.tmp/${target}/vida-agent-${version}.tgz`) }
      : await targetCandidateFixture(
          value.root,
          target,
          target,
          operation,
          version,
          sharedInputs,
          request.source_binding,
        );

    const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
    assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));

    const manifest =
      'manifestBytes' in item
        ? item.manifestBytes
        : await reader.readArchiveEntry(
            path.join(value.root, descriptor.archive),
            'package/dist/standalone/manifest.json',
            { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
          );

    const manifestValue = candidateManifest(JSON.parse(manifest.toString()));

    const asset =
      'asset' in item
        ? item.asset
        : await reader.readArchiveEntry(
            path.join(value.root, descriptor.archive),
            'package/dist/standalone/' + manifestValue.asset.file,
            { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
          );

    const candidate: CIDeliveryCandidate = {
      operation_id: operation,
      version,
      source_binding: request.source_binding,
      pack_metadata: packMetadata(descriptor.pack_metadata),
      archive_sha256: sha(item.bytes),
      manifest_sha256: sha(manifest),
      manifest: manifestValue,
    };

    const native = {
      schema: 'VidaCIPhaseResult/v2',
      request_id: request.request_id,
      run_id: '123',
      run_attempt: 1,
      source_binding: request.source_binding,
      archive_sha256: candidate.archive_sha256,
      phase: 'native-build',
      status: 'passed',
      dependency_cache: initialized
        ? { ...dependencyCacheFixture(), key: `vida-bun-install-v1-lock-bun-${manifestValue.pin}-${'a'.repeat(64)}` }
        : dependencyCacheFixture(),
    };

    const zip = new JSZip()
      .file('candidate.json', json(candidate))
      .file('manifest.json', manifest)
      .file(manifestValue.asset.file, asset)
      .file(candidate.pack_metadata[0]!.filename, item.bytes)
      .file('native-build.result.json', json(native));

    if (index === 0)
      zip.file('sdk-package.tgz', sdk).file(
        'sdk-package.receipt.json',
        json({
          schema: 'VidaCISdkPack/v1',
          operation_id: operation,
          version,
          source_commit: commit,
          source_binding: request.source_binding,
          request_id: request.request_id,
          run_id: '123',
          run_attempt: 1,
          archive_sha256: sha(sdk),
          archive_size: sdk.length,
          manifest_sha256: sha(sdkManifest),
        }),
      );
    else zip.file('install-windows.ps1', read(value.root, 'packages/agent/tooling/install-windows.ps1'));
    const savedProducer: unknown = boundProducers?.[index];

    if (boundProducers) assert.ok(isFixtureRecord(savedProducer) && isStringValue(savedProducer.transport_sha256));

    const transport =
      boundProducers && isFixtureRecord(savedProducer) && isStringValue(savedProducer.transport_sha256)
        ? await retainedZip(
            zip,
            savedProducer.transport_sha256,
            lstatSync(path.join(value.root, `.tmp/${target}/vida-agent-${version}.tgz`)).mtime,
          )
        : await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });

    const id = String(index + 1);
    transports.set(id, transport);
    artifacts.set(id, {
      id: Number(id),
      name: ciEvidence.nativeBuildArtifactName(request.request_id, '123', 1),
      expired: false,
      created_at: '2026-10-04T09:00:30Z',
      digest: 'sha256:' + sha(transport),
      workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
    });
    producers.push({ request, run_id: '123', run_attempt: 1, artifact_id: id });
    proofCandidates.push({
      target,
      request_id: request.request_id,
      archive_sha256: candidate.archive_sha256,
      manifest_sha256: candidate.manifest_sha256,
      payload_id: manifestValue.payloadId,
      payload_bytes: manifestValue.asset.bytes,
      payload_sha256: manifestValue.asset.sha256,
      executable: { file: manifestValue.asset.file, bytes: asset.length, sha256: sha(asset) },
    });
    members.set(manifestValue.asset.file, asset);
    members.set(`vida-agent-${target}.manifest.json`, manifest);
    members.set(
      index === 0 ? 'install.sh' : 'install-windows.ps1',
      read(value.root, index === 0 ? 'install/install.sh' : 'packages/agent/tooling/install-windows.ps1'),
    );
    members.set(
      index === 0 ? 'SHA256SUMS-linux-x64' : 'SHA256SUMS-windows-x64',
      Buffer.from(`${sha(manifest)}  vida-agent-${target}.manifest.json\n${sha(asset)}  ${manifestValue.asset.file}\n`),
    );
  }

  members.set(
    'publication-provenance.json',
    Buffer.from(
      json({
        schema: 'VidaGitHubProducerProof/v1',
        source_commit: commit,
        version,
        source_binding: pair.linux.source_binding,
        producers,
        candidates: proofCandidates,
      }) + '\n',
    ),
  );

  if (!initialized) {
    mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
    linkFixturePath(
      path.join(value.root, 'packages/agent/node_modules/@openclaw'),
      path.join(sourceRoot, 'packages/agent/node_modules/@openclaw'),
    );
  }

  const sourceWorkflow = read(value.root, '.github/workflows/agent-native-delivery.yml');

  const baseRun = {
    id: 123,
    head_sha: commit,
    workflow_id: 374583166,
    path: '.github/workflows/agent-native-delivery.yml',
    event: 'workflow_dispatch',
    status: 'completed',
    repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
    head_repository: { id: 1340911900 },
  };

  const { nativeJobs, quality, publisherJob } = pairRunJobs();

  const retainedInputs = ['packages/agent/lib.js'];

  if (!initialized) {
    const retainedTests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = `.tmp/pair-${lane}-fixture.json`;
      write(value.root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

      return {
        lane,
        path: file,
        inputs: retainedInputs,
        sha256: sha(read(value.root, file)),
        input_binding: testInputBinding(value.root, retainedInputs),
      };
    });

    write(value.root, folder + '/tests.json', { operation_id: operation, version, tests: retainedTests });
  }

  const before = [pending, folder + '/release.json', folder + '/native-pair.json'].map((name) =>
    read(value.root, name),
  );

  const priorFetch = globalThis.fetch;

  try {
    const variants = transportProbe
      ? ([
          transportProbe === 'swap'
            ? 'transport-swap'
            : transportProbe === 'candidate'
              ? 'candidate-drift'
              : transportProbe,
        ] as const)
      : onReady || initialized
        ? (['qualification'] as const)
        : (['valid', 'wrong-producer', 'wrong-manifest', 'wrong-target', 'cas-drift', 'qualification'] as const);

    for (const variant of variants) {
      const currentTransports = new Map(transports);
      const currentArtifacts = new Map(artifacts);

      if (variant === 'candidate-drift') {
        const altered = await JSZip.loadAsync(transports.get('1')!);
        const candidateEntry = altered.file('candidate.json');
        assert.ok(candidateEntry);
        const originalCandidate: unknown = JSON.parse(await candidateEntry.async('string'));
        assert.ok(isFixtureRecord(originalCandidate));
        altered.file('candidate.json', json({ ...originalCandidate, operation_id: 'local-foreign' }));
        const bytes = await altered.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
        currentTransports.set('1', bytes);
        currentArtifacts.set('1', { ...artifacts.get('1'), digest: 'sha256:' + sha(bytes) });
      }

      const assets = new Map(members);

      if (variant === 'wrong-manifest')
        assets.set('vida-agent-bun-windows-x64.manifest.json', Buffer.from('different manifest'));

      const selectedProducers = producers.map((producer, index) => {
        if (index !== 0) return producer;

        if (variant === 'wrong-producer') return { ...producer, artifact_id: '3' };

        if (variant === 'wrong-target') {
          const { request_id: _ignored, ...body } = producer.request;
          const wrong = { ...body, target: 'bun-windows-x64' };

          return { ...producer, request: { ...wrong, request_id: sha(json(wrong)) } };
        }

        return producer;
      });

      const claim = {
        schema: 'VidaGitHubPublication/v1',
        operation_id: operation,
        version,
        source_commit: commit,
        source_binding: pair.linux.source_binding,
        producers: selectedProducers,
        assets: [...assets]
          .map(([file, bytes]) => ({ file, bytes: bytes.length, sha256: sha(bytes) }))
          .sort((x, y) => x.file.localeCompare(y.file)),
      };

      const claimDigest = sha(json(claim));

      const receipt = {
        schema: 'VidaGitHubPublicationReceipt/v1',
        tag: `v${version}`,
        release_id: 77,
        url: `https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v${version}`,
        claim_sha256: claimDigest,
        status: 'published',
      };

      const publicationZip = new JSZip().file('receipt.json', JSON.stringify(receipt) + '\n');

      const publisher: unknown = boundProducers
        ? JSON.parse(read(value.root, `${partialBase}/publisher.json`).toString('utf8'))
        : null;

      if (boundProducers)
        assert.ok(
          isFixtureRecord(publisher) && isFixtureRecord(publisher.artifact) && isStringValue(publisher.artifact.digest),
        );

      const receiptZip =
        boundProducers &&
        isFixtureRecord(publisher) &&
        isFixtureRecord(publisher.artifact) &&
        isStringValue(publisher.artifact.digest)
          ? await retainedZip(
              publicationZip,
              publisher.artifact.digest.replace(/^sha256:/, ''),
              lstatSync(path.join(value.root, partialBase, 'intent.json')).mtime,
            )
          : await publicationZip.generateAsync({ type: 'nodebuffer' });

      const receiptArtifact = {
        id: 99,
        name: 'vida-publication-123-2',
        expired: false,
        created_at: '2026-10-04T09:02:30Z',
        digest: 'sha256:' + sha(receiptZip),
        workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
      };

      const remoteAssets = [...assets].map(([name, bytes], index) => ({
        id: 100 + index,
        name,
        size: bytes.length,
        state: 'uploaded',
      }));

      const release = {
        id: 77,
        tag_name: `v${version}`,
        target_commitish: commit,
        name: `VIDA Agent v${version}`,
        body: `VIDA-CI-PUBLICATION/v1\n${claimDigest}\n`,
        draft: false,
        prerelease: false,
      };

      const tagSha = 'c'.repeat(40),
        tagMessage = 'VIDA-CI-PUBLICATION/v1\n' + json(claim);

      const counts = {
        workflow: 0,
        publisherRun: 0,
        producerRun: 0,
        publisherJobs: 0,
        producerJobs: 0,
        publisherArtifact: 0,
        producerArtifacts: 0,
        producerRedirects: 0,
        producerStorage: 0,
      };

      const counted = <T>(key: keyof typeof counts, payload: T) => {
        counts[key]++;

        return Response.json(payload);
      };

      const attempts = '/actions/runs/123/attempts/';
      const storage = 'https://productionresults.blob.core.windows.net/';

      globalThis.fetch = mockedFetch(priorFetch, async (input, init) => {
        const url = fetchURL(input);

        if (url.startsWith(storage)) {
          assert.equal(new Headers(init?.headers).has('Authorization'), false);
          const id = url.split('/').at(-1)!;

          if (id !== '99') counts.producerStorage++;

          return new Response(id === '99' ? receiptZip : currentTransports.get(id === '3' ? '2' : id));
        }

        const base = 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite';
        assert.ok(url.startsWith(base));
        const suffix = url.slice(base.length);

        if (suffix === attempts + '2') {
          counts.publisherRun++;

          if (variant === 'cas-drift')
            write(value.root, pending, {
              schema: 'VidaLocalReleaseState/v1',
              operation_id: operation,
              version: '0.1.99',
              status: 'awaiting_assurance',
            });

          return Response.json({ ...baseRun, run_attempt: 2, conclusion: 'success' });
        }

        if (suffix === attempts + '1') {
          counts.producerRun++;

          const producerRunResponse = { ...baseRun, run_attempt: 1, conclusion: 'failure' };

          if (variant === 'run-drift' && counts.producerRun === 2)
            Object.assign(producerRunResponse, { head_sha: 'e'.repeat(40) });

          return Response.json(producerRunResponse);
        }

        if (suffix.includes('/contents/')) {
          counts.workflow++;
          assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture');

          return Response.json({
            encoding: 'base64',
            content: (variant === 'workflow-drift' && counts.workflow === 2
              ? Buffer.from('foreign workflow')
              : sourceWorkflow
            ).toString('base64'),
          });
        }

        if (suffix === attempts + '2/jobs?per_page=100')
          return counted('publisherJobs', { total_count: 1, jobs: [publisherJob] });

        if (suffix === attempts + '1/jobs?per_page=100')
          return counted('producerJobs', { total_count: 3, jobs: [quality, ...nativeJobs] });

        if (suffix === '/actions/runs/123/artifacts?per_page=100')
          return Response.json({ total_count: 1, artifacts: [receiptArtifact] });

        if (suffix === '/actions/artifacts/99') return counted('publisherArtifact', receiptArtifact);

        if (suffix === '/actions/artifacts/1' || suffix === '/actions/artifacts/2')
          return counted('producerArtifacts', currentArtifacts.get(suffix.slice(-1)));

        if (suffix === '/actions/artifacts/3') return Response.json({ ...artifacts.get('2'), id: 3 });

        if (/^\/actions\/artifacts\/\d+\/zip$/.test(suffix)) {
          if (!suffix.includes('/99/')) counts.producerRedirects++;

          return new Response(null, {
            status: 302,
            headers: { location: storage + suffix.split('/')[3] },
          });
        }

        if (suffix === `/git/ref/tags/v${version}`)
          return Response.json({ ref: `refs/tags/v${version}`, object: { type: 'tag', sha: tagSha } });

        if (suffix === `/git/tags/${tagSha}`)
          return Response.json({ tag: `v${version}`, message: tagMessage, object: { type: 'commit', sha: commit } });

        if (suffix === '/releases?per_page=100') return Response.json([release]);

        if (suffix === '/releases/77/assets?per_page=100') return Response.json(remoteAssets);
        const asset = /^\/releases\/assets\/(\d+)$/.exec(suffix);

        if (asset) return new Response(assets.get(remoteAssets.find((item) => item.id === Number(asset[1]))!.name));
        throw Error('unexpected fixture provider request: ' + suffix);
      });

      const input = {
        root: value.root,
        operation,
        version,
        source_commit: commit,
        run_id: '123',
        run_attempt: 2,
        linux: { request_id: pair.linux.request_id, artifact_id: '1', transport_path: 'unused' },
        windows: { request_id: pair.windows.request_id, artifact_id: '2', transport_path: 'unused' },
        token: 'fixture',
      };

      const observe = () => releaseAssurance.observeApprovedGitHubPublication(input);

      if (variant === 'workflow-count') {
        for (let invocation = 1; invocation <= 2; invocation++) {
          const observed = await observe();
          assert.equal(observed.producers.length, 2);
          assert.deepEqual(counts, {
            workflow: 2 * invocation,
            publisherRun: invocation,
            producerRun: 2 * invocation,
            publisherJobs: invocation,
            producerJobs: 2 * invocation,
            publisherArtifact: invocation,
            producerArtifacts: 2 * invocation,
            producerRedirects: 2 * invocation,
            producerStorage: 2 * invocation,
          });
        }

        console.error('WORKFLOW_GETS per_observation publisher=1 producers=1 independent_observations=2');
      } else if (variant === 'workflow-drift' || variant === 'run-drift') {
        const expected = variant === 'workflow-drift' ? 'workflow definition differs' : 'selected download run differs';
        await assert.rejects(observe(), pairAggregateFailure(expected));
        assert.equal(counts.producerArtifacts, variant === 'workflow-drift' ? 0 : 1);
        assert.equal(counts.producerRedirects, variant === 'workflow-drift' ? 0 : 1);
      } else if (variant === 'candidate-drift') {
        await assert.rejects(observe(), (error: Error) => {
          assert.ok(error instanceof AggregateError);
          const messages = error.errors.map((item) => (item instanceof Error ? item.message : String(item)));
          assert.ok(
            messages.some((message: string) => message.includes('candidate, manifest, archive or request differs')),
            messages.join('; '),
          );

          return true;
        });
      } else if (variant === 'transport-swap') {
        const original = nodeFs.readFileSync;
        let changed = false;
        let swapped: Buffer | undefined;

        // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
        const readSpy = spyOn(nodeFs, 'readFileSync').mockImplementation(((
          ...args: Parameters<typeof nodeFs.readFileSync>
        ) => {
          const bytes = original(...args);
          const file = String(args[0]);

          if (!changed && file.includes('vida-release-producer-pair-') && file.endsWith('.zip')) {
            assert.ok(Buffer.isBuffer(bytes));
            swapped = Buffer.concat([bytes, Buffer.from([0])]);
            writeFileSync(file, swapped);
            changed = true;
          }

          return bytes;
        }) as typeof nodeFs.readFileSync);

        try {
          await assert.rejects(
            observe(),
            pairAggregateFailure('producer transport digest differs from provider artifact'),
          );
          assert.ok(changed && swapped);
          const originalNames = Object.keys((await JSZip.loadAsync(transports.get('1')!)).files).sort();
          assert.deepEqual(Object.keys((await JSZip.loadAsync(swapped)).files).sort(), originalNames);
          assert.equal(existsSync(path.join(value.root, folder, 'publication-qualification')), false);
        } finally {
          readSpy.mockRestore();
        }
      } else if (variant === 'valid') {
        const originalOpen = ciEvidence.openNativePairCommittedSource;
        let observedSource: string | undefined;

        const opened = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...args) => {
          const source = originalOpen(...args);
          observedSource = source.sourceRoot;

          return source;
        });

        const provider = globalThis.fetch;
        let tampered = false;
        globalThis.fetch = mockedFetch(provider, async (request, options) => {
          if (!tampered) {
            assert.ok(observedSource);
            writeFileSync(path.join(observedSource, 'install/install.sh'), 'changed installer');
            tampered = true;
          }

          return provider(request, options);
        });

        try {
          await assert.rejects(observe(), /Committed producer Source changed/);
          assert.ok(tampered);
          assert.ok(observedSource && !existsSync(observedSource), 'observer Source custody must close after refusal');
          assert.equal(existsSync(path.join(value.root, folder, 'publication-qualification')), false);
        } finally {
          globalThis.fetch = provider;
          opened.mockRestore();
        }

        const originalRead = nodeFs.readFileSync;
        const reads = new Map<string, number>();

        // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
        const readSpy = spyOn(nodeFs, 'readFileSync').mockImplementation(((
          ...args: Parameters<typeof nodeFs.readFileSync>
        ) => {
          const file = String(args[0]);

          if (file.includes('vida-release-producer-pair-') && file.endsWith('.zip'))
            reads.set(file, (reads.get(file) ?? 0) + 1);

          return originalRead(...args);
        }) as typeof nodeFs.readFileSync);

        let result: Awaited<ReturnType<typeof releaseAssurance.observeApprovedGitHubPublication>>;

        try {
          result = await observe();
        } finally {
          readSpy.mockRestore();
        }

        assert.deepEqual(
          [...reads.values()].sort((left, right) => left - right),
          [3, 3],
        );
        console.error('PRODUCER_ZIP_READS each=3 downloader=1 reader=2');
        assert.equal(result.producers.length, 2);
        assert.deepEqual(
          result.producers.map((item) => item.provider.run.conclusion),
          ['failure', 'failure'],
        );
        assert.deepEqual(
          result.producers.map((item) => item.provider.run.run_attempt),
          [1, 1],
        );
        assert.equal(result.publisher.run_attempt, 2);
      } else if (variant === 'qualification') {
        const oldToken = process.env.GITHUB_TOKEN;
        process.env.GITHUB_TOKEN = 'fixture';

        try {
          const args = ['--qualify-published-pair', operation, '123', '2'];
          const base = folder + '/publication-qualification/123-2';

          if (formationGuardProbe) {
            const originalRead = nodeFs.readFileSync;
            const pendingBytes = read(value.root, pending);
            const evidencePath = path.join(value.root, '.tmp/pair-retained-behavior-fixture.json');
            const evidenceBytes = readFileSync(evidencePath);
            let injected = false;

            // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
            const witness = spyOn(nodeFs, 'readFileSync').mockImplementation(((
              ...readArgs: Parameters<typeof nodeFs.readFileSync>
            ) => {
              if (
                !injected &&
                String(readArgs[0]).includes('pair-retained-behavior-fixture.json') &&
                new Error().stack?.includes('recheckLocalReleaseTests')
              ) {
                injected = true;

                if (formationGuardProbe === 'tests') writeFileSync(evidencePath, 'changed test evidence');
                else writeFileSync(path.join(value.root, pending), Buffer.concat([pendingBytes, Buffer.from(' ')]));
              }

              return originalRead(...readArgs);
            }) as typeof nodeFs.readFileSync);

            try {
              await assert.rejects(
                releaseLocal.main(args, value.root),
                formationGuardProbe === 'tests'
                  ? /Local test evidence changed during CI observation/
                  : /Qualification Source or pending changed/,
              );
              assert.ok(injected);
              assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
              assert.equal(existsSync(path.join(value.root, base, 'qualification.json')), false);

              for (const request of [pair.linux, pair.windows])
                assert.equal(existsSync(path.join(value.root, folder, 'ci', request.request_id, 'result.json')), false);
            } finally {
              witness.mockRestore();
              writeFileSync(path.join(value.root, pending), pendingBytes);
              writeFileSync(evidencePath, evidenceBytes);
            }

            return;
          }

          if (!onReady && !initialized) {
            const originalOpen = ciEvidence.openNativePairCommittedSource;
            const originalFormation = ciEvidence.createTargetFormation;
            let observedSource: string | undefined;

            const opened = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...openArgs) => {
              const source = originalOpen(...openArgs);
              observedSource = source.sourceRoot;

              return source;
            });

            const formation = spyOn(ciEvidence, 'createTargetFormation').mockImplementation((...formationArgs) => {
              const result = originalFormation(...formationArgs);
              assert.ok(observedSource);
              writeFileSync(path.join(observedSource, 'install/install.sh'), 'changed after observation');

              return result;
            });

            try {
              await assert.rejects(releaseLocal.main(args, value.root), /Qualification Source or pending changed/);
              assert.ok(
                observedSource && !existsSync(observedSource),
                'qualification Source custody must close after refusal',
              );
              assert.equal(existsSync(path.join(value.root, base)), false);
              assert.deepEqual(
                [pending, folder + '/release.json', folder + '/native-pair.json'].map((name) => read(value.root, name)),
                before,
              );
            } finally {
              formation.mockRestore();
              opened.mockRestore();
            }

            const receiptFile = path.join(value.root, base + '/receipt.json');
            const original = nodeFs.openSync;
            let interrupted = 0;

            const fault = spyOn(nodeFs, 'openSync').mockImplementation(
              (...openArgs: Parameters<typeof nodeFs.openSync>) => {
                if (String(openArgs[0]) === receiptFile && openArgs[1] === 'wx') {
                  interrupted++;
                  throw Error('fixture interruption after install basis');
                }

                return original(...openArgs);
              },
            );

            try {
              await assert.rejects(releaseLocal.main(args, value.root), /fixture interruption after install basis/);
              assert.equal(interrupted, 1);
              assert.equal(
                releaseState(path.join(value.root, folder, 'release.json')).install_basis?.mode,
                'publication',
              );
              assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
            } finally {
              fault.mockRestore();
            }
          }

          const originalOpen = ciEvidence.openNativePairCommittedSource;
          let qualificationOpens = 0;

          const opened = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...openArgs) => {
            if (new Error().stack?.includes('openNativePairSelection')) qualificationOpens++;

            return originalOpen(...openArgs);
          });

          let result: Awaited<ReturnType<typeof releaseLocal.main>>;

          try {
            if (measureOpenings) {
              await observe();
              assert.equal(qualificationOpens, 1, 'standalone observer must open one sealed Source scope');
            }

            result = await releaseLocal.main(args, value.root);
            assert.equal(qualificationOpens, measureOpenings ? 2 : 1, 'qualification must use one sealed Source scope');

            if (measureOpenings) console.error('SOURCE_SCOPE_OPENINGS standalone_plus_qualifier=2 qualifier=1');
          } finally {
            opened.mockRestore();
          }

          if (initialized) return;
          const marker = read(value.root, base + '/qualification.json');
          assert.deepEqual(JSON.parse(marker.toString()), result);
          const installBinding = releaseLocal.verifyPairedNativeInstallBinding(value.root, operation);
          assert.ok(installBinding && installBinding.mode === 'publication');
          assert.equal(installBinding.target, process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64');
          assert.equal(installBinding.run_id, '123');
          assert.equal(installBinding.run_attempt, 1);
          assert.deepEqual(await verifyLocalReleaseAssurance({ root: value.root, operation, version }), {
            source_binding: pair.linux.source_binding,
          });

          if (!onReady) {
            assert.deepEqual(await releaseLocal.main(args, value.root), result);
            rmSync(path.join(value.root, base + '/qualification.json'));
            assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation));
            const journalBefore = read(value.root, folder + '/release.json');
            let installEffects = 0;
            await assert.rejects(
              executeRelease({
                root: value.root,
                operation,
                qualify: async () => {
                  installEffects++;

                  return { source_binding: pair.linux.source_binding };
                },
                command: async () => {
                  installEffects++;

                  return '';
                },
              }),
            );
            assert.equal(installEffects, 0);
            assert.deepEqual(read(value.root, folder + '/release.json'), journalBefore);
            const receiptBefore = read(value.root, base + '/receipt.json');
            write(value.root, base + '/receipt.json', 'conflicting receipt');
            await assert.rejects(releaseLocal.main(args, value.root), /completed retarget retained receipt differs/);
            assert.equal(existsSync(path.join(value.root, base + '/qualification.json')), false);
            assert.equal(read(value.root, base + '/receipt.json').toString(), 'conflicting receipt');
            write(value.root, base + '/receipt.json', receiptBefore);
            const markerFile = path.join(value.root, base + '/qualification.json');
            const originalOpen = nodeFs.openSync;
            let injected = 0;

            const fault = spyOn(nodeFs, 'openSync').mockImplementation(
              (...openArgs: Parameters<typeof nodeFs.openSync>) => {
                if (String(openArgs[0]) === markerFile && openArgs[1] === 'wx') {
                  injected++;
                  throw Error('fixture interruption before marker creation');
                }

                return originalOpen(...openArgs);
              },
            );

            try {
              await assert.rejects(releaseLocal.main(args, value.root), /fixture interruption before marker creation/);
              assert.equal(injected, 1);
              assert.equal(existsSync(markerFile), false);
            } finally {
              fault.mockRestore();
            }

            assert.deepEqual(await releaseLocal.main(args, value.root), result);
            assert.deepEqual(read(value.root, base + '/qualification.json'), marker);
            assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(value.root, operation), installBinding);
            write(value.root, base + '/receipt.json', 'conflicting receipt');
            assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation));
            await assert.rejects(releaseLocal.main(args, value.root));
            assert.deepEqual(read(value.root, base + '/qualification.json'), marker);
            write(value.root, base + '/receipt.json', receiptBefore);
          }

          const target = installBinding.target;
          const manifestFile = `vida-agent-${target}.manifest.json`;
          const executableFile = `vida-agent-${target}${process.platform === 'win32' ? '.exe' : ''}`;
          const nativeManifestBytes = members.get(manifestFile);
          const nativeExecutableBytes = members.get(executableFile);
          assert.ok(nativeManifestBytes && nativeExecutableBytes);
          assert.equal(existsSync(path.join(value.root, 'packages/agent/dist/standalone/manifest.json')), false);
          assert.equal(existsSync(path.join(value.root, 'packages/agent/dist/standalone', executableFile)), false);
          const dataHome = path.join(value.root, '.tmp/synthetic-user');
          mkdirSync(dataHome, { recursive: true });
          const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: dataHome, XDG_DATA_HOME: dataHome };
          const locations = releaseLocal.nativeInstallationPaths({ version, operation, target, env });
          env.PATH = locations.prefix + path.delimiter + (process.env.PATH ?? '');

          const command: typeof runCommand = async (_command, callArgs, options) => {
            const label = path.basename(options?.log ?? '');

            if (label === 'native-version.json') return JSON.stringify({ name: 'vida-agent', version });

            if (label === 'native-instructions.json')
              return JSON.stringify({
                version,
                path: path.join(locations.installed_root, 'instructions/development-lifecycle.md'),
              });

            if (label === 'native-check.json')
              return JSON.stringify({ status: 'prerequisites_valid', bun_pin: '1.4.2', runtime: 'embedded' });

            if (label === 'native-path-observe.json' || label === 'native-path-verify.json') return locations.prefix;

            if (label === 'native-machine-path-observe.json') return '';
            throw Error('unexpected synthetic installer command: ' + JSON.stringify(callArgs));
          };

          const installed = await executeRelease({
            root: value.root,
            operation,
            qualify: verifyLocalReleaseAssurance,
            command,
            env,
            npmCli: path.join(sourceRoot, 'packages/agent/package.json'),
          });

          assert.equal(installed.status, 'successful');
          assert.equal(installed.path_command, locations.path_command);
          assert.deepEqual(readFileSync(locations.path_command), nativeExecutableBytes);
          assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(value.root, operation), installBinding);

          if (onReady) {
            releaseLocal.verifyInstalledReleaseReceipt(value.root, installed);

            try {
              await onReady({
                root: value.root,
                operation,
                version,
                base,
                executable: locations.path_command,
                installedRoot: locations.installed_root,
                manifestBytes: nativeManifestBytes,
                target,
                runId: installBinding.run_id,
                artifactId: installBinding.artifact_id,
                archiveSha256: installBinding.archive_sha256,
              });
            } catch (error) {
              custody.outcomeUnknown = true;
              throw error;
            }
          } else {
            // The full publication case owns destructive receipt and installation probes.
            const installedManifest = path.join(locations.installed_root, 'package.json');
            const verifyReceipt = () => releaseLocal.verifyInstalledReleaseReceipt(value.root, installed);

            const installedManifestBefore = readFileSync(installedManifest);

            try {
              writeFileSync(installedManifest, Buffer.concat([installedManifestBefore, Buffer.from(' ')]));
              assert.throws(verifyReceipt, /release tree differs/);
              const successfulFile = path.join(value.root, successful);
              const heldSuccessful = path.join(value.root, '.tmp/held-successful-release.json');
              const journalBeforeRecovery = read(value.root, folder + '/release.json');
              renameSync(successfulFile, heldSuccessful);

              try {
                await assert.rejects(
                  releaseLocal.prepareRelease(value.root),
                  /Completed publication must be reconciled against installed bytes/,
                );
                assert.equal(existsSync(successfulFile), false);
                assert.deepEqual(read(value.root, folder + '/release.json'), journalBeforeRecovery);
              } finally {
                renameSync(heldSuccessful, successfulFile);
              }
            } finally {
              writeFileSync(installedManifest, installedManifestBefore);
            }

            const extraDirectory = path.join(locations.installed_root, 'unexpected-directory');
            mkdirSync(extraDirectory);

            try {
              assert.throws(verifyReceipt, /unknown directory/);
            } finally {
              rmdirSync(extraDirectory);
            }

            const extraLink = path.join(locations.installed_root, 'unexpected-linked-directory');
            symlinkSync(path.join(value.root, '.tmp'), extraLink, process.platform === 'win32' ? 'junction' : 'dir');

            try {
              assert.throws(verifyReceipt, /linked entry/);
            } finally {
              nodeFs.unlinkSync(extraLink);
            }

            const heldManifest = path.join(value.root, '.tmp/held-installed-manifest');
            renameSync(installedManifest, heldManifest);

            try {
              assert.throws(verifyReceipt);
            } finally {
              renameSync(heldManifest, installedManifest);
            }

            const retainedMarker = path.join(value.root, base, 'qualification.json');
            const markerBytes = readFileSync(retainedMarker);

            try {
              writeFileSync(retainedMarker, 'changed qualification');
              assert.throws(verifyReceipt);
            } finally {
              writeFileSync(retainedMarker, markerBytes);
            }

            releaseLocal.verifyInstalledReleaseReceipt(value.root, installed);
            let installCalls = 0;

            const expectBlockedInstall = async (journal: Buffer, executable: Buffer, reason?: RegExp) => {
              const attempt = executeRelease({
                root: value.root,
                operation,
                qualify: verifyLocalReleaseAssurance,
                env,
                command: async () => {
                  installCalls++;
                  throw Error('unexpected install');
                },
              });

              if (reason) await assert.rejects(attempt, reason);
              else await assert.rejects(attempt);
              assert.equal(installCalls, 0);
              assert.deepEqual(read(value.root, folder + '/release.json'), journal);
              assert.deepEqual(readFileSync(locations.path_command), executable);
            };

            const formationFile = path.join(value.root, '.agent/work/agent-local-release/formed.json');
            const formationBefore = readFileSync(formationFile);
            const journalBeforeFormationDrift = read(value.root, folder + '/release.json');
            writeFileSync(
              formationFile,
              json({ ...JSON.parse(formationBefore.toString('utf8')), digest: 'e'.repeat(64) }),
            );

            try {
              await expectBlockedInstall(journalBeforeFormationDrift, nativeExecutableBytes);
            } finally {
              writeFileSync(formationFile, formationBefore);
            }

            const qualificationDir = path.join(value.root, folder, 'publication-qualification');
            const heldQualificationDir = path.join(value.root, '.tmp/held-publication-qualification');
            renameSync(qualificationDir, heldQualificationDir);

            try {
              assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation));
              const plan = path.join(value.root, folder, 'retarget/plan.json');
              const heldPlan = path.join(value.root, '.tmp/held-qualification-retarget-plan.json');
              renameSync(plan, heldPlan);

              try {
                assert.throws(
                  () => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation),
                  /Retarget attribution missing/,
                );
              } finally {
                renameSync(heldPlan, plan);
              }
            } finally {
              renameSync(heldQualificationDir, qualificationDir);
            }

            const retargetDir = path.join(value.root, folder, 'retarget');
            const heldRetargetDir = path.join(value.root, '.tmp/held-publication-retarget');
            const journalBeforeLoss = read(value.root, folder + '/release.json');
            const executableBeforeLoss = readFileSync(locations.path_command);
            renameSync(qualificationDir, heldQualificationDir);
            renameSync(retargetDir, heldRetargetDir);

            installCalls = 0;

            try {
              await expectBlockedInstall(
                journalBeforeLoss,
                executableBeforeLoss,
                /Qualified installation custody missing/,
              );

              const { install_basis: _lostBasis, ...unbound } = releaseState(
                path.join(value.root, folder, 'release.json'),
              );

              write(value.root, folder + '/release.json', unbound);
              const lostJournal = read(value.root, folder + '/release.json');

              try {
                await expectBlockedInstall(lostJournal, executableBeforeLoss, /Install basis is unavailable/);
              } finally {
                writeFileSync(path.join(value.root, folder, 'release.json'), journalBeforeLoss);
              }
            } finally {
              renameSync(heldRetargetDir, retargetDir);
              renameSync(heldQualificationDir, qualificationDir);
            }

            const oldGhToken = process.env.GH_TOKEN;
            const beforeOfflineFetch = globalThis.fetch;
            delete process.env.GITHUB_TOKEN;
            delete process.env.GH_TOKEN;
            globalThis.fetch = mockedFetch(beforeOfflineFetch, async () => {
              throw Error('offline retry must not access provider');
            });

            try {
              assert.deepEqual(await releaseLocal.main(args, value.root), result);
            } finally {
              globalThis.fetch = beforeOfflineFetch;
              process.env.GITHUB_TOKEN = 'fixture';

              if (oldGhToken !== undefined) process.env.GH_TOKEN = oldGhToken;
            }

            const journalPath = folder + '/release.json';
            const beforeEndpoint = read(value.root, journalPath);

            const endpointManifestPath =
              base + '/' + (process.platform === 'win32' ? 'windows' : 'linux') + '/manifest.json';

            const endpointManifest = readFixtureManifest(read(value.root, endpointManifestPath));
            const executable = locations.path_command;
            assert.equal(sha(readFileSync(executable)), endpointManifest.asset.sha256);

            const install = {
              schema: 'VidaNativeInstallationResult/v1',
              action: 'install',
              runtime_accepted: false,
              cleanup_complete: true,
              version,
              sha256: endpointManifest.asset.sha256,
              bytes: endpointManifest.asset.bytes,
              path: executable,
            };

            const oldPath = '.tmp/paired-endpoint/old-manifest.json';
            const oldInstallPath = '.tmp/paired-endpoint/old-install.json';
            const currentInstallPath = '.tmp/paired-endpoint/current-install.json';
            const updatePath = '.tmp/paired-endpoint/update.json';
            write(value.root, oldPath, endpointManifest);
            write(value.root, oldInstallPath, install);
            write(value.root, currentInstallPath, install);

            const update = {
              status: 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED',
              operation_id: operation,
              entry: executable,
              version,
              run_id: installBinding.run_id,
              artifact_id: installBinding.artifact_id,
              runtime_accepted: false,
              developer_unblocked: false,
              installation_observation: install,
            };

            write(value.root, updatePath, update);

            const attestation = {
              schema: 'VidaAgentNativeSelfAttestation/v1' as const,
              executable_path: executable,
              executable_bytes: install.bytes,
              executable_sha256: install.sha256,
              package_name: 'vida-agent',
              package_version: version,
              package_manifest_sha256: 'b'.repeat(64),
              bun_version: endpointManifest.pin,
              runtime_root: value.root,
              resource_payload_id: endpointManifest.payloadId,
            };

            const self = spyOn(installedRuntime, 'currentNativeSelfAttestation').mockReturnValue(attestation);
            const snapshot = spyOn(sourceSnapshots, 'snapshotRuntimeManifestSources');
            const installedSnapshot = spyOn(sourceSnapshots, 'snapshotRuntimePackageSources');

            try {
              const config = loadRuntimeConfig(value.root);
              const paths = [...runtimePackageCodePaths(config.runtime.bundle)].sort();
              const versionStamp = { revision: 1, digest: 'a'.repeat(64) };

              const request = {
                schema: 'QualifiedRuntimeCodeContinuationRequest/v1' as const,
                identity: {
                  repository_id: 'vida-agent',
                  project_ids: ['agent'],
                  integrations_digest: 'b'.repeat(64),
                  work_id: 'fixture',
                },
                attempt: 1,
                nativeSessionHandle: 'fixture',
                leaseGeneration: 1,
                expectedWork: versionStamp,
                expectedLedger: versionStamp,
                expectedJournal: versionStamp,
                expectedMaintenanceGeneration: 0,
                originalSourceScopeDigest: 'c'.repeat(64),
                journalSourceScopeDigest: 'd'.repeat(64),
                nativeSelfAttestationDigest: 'e'.repeat(64),
                oldManifestRef: oldPath,
                oldManifestDigest: sha(read(value.root, oldPath)),
                currentManifestRef: endpointManifestPath,
                currentManifestDigest: installBinding.manifest_sha256,
                oldInstallRef: oldInstallPath,
                currentInstallRef: currentInstallPath,
                systemUpdateRef: updatePath,
                systemUpdateOperationId: operation,
                oldRuntimeCodePaths: paths,
                currentRuntimeCodePaths: paths,
                oldRuntimeCodeDigest: '1'.repeat(64),
                currentRuntimeCodeDigest: '2'.repeat(64),
              };

              const previous: sourceSnapshots.ScopedSourceSnapshot = {
                schema: 'ScopedSourceSnapshot/v1',
                entries: [],
                digest: request.oldRuntimeCodeDigest,
              };

              const next: ReturnType<typeof sourceSnapshots.snapshotRuntimePackageSources> = {
                schema: 'ScopedSourceSnapshot/v1',
                entries: [],
                digest: request.currentRuntimeCodeDigest,
              };

              let manifestRead = 0;
              snapshot.mockImplementation(() => (manifestRead++ % 2 === 0 ? previous : next));
              installedSnapshot.mockReturnValue(next);
              const access = requireSafeRepositoryAccess(value.root);

              const verify = () =>
                endpointOwner.verifyQualifiedRuntimeCodeEndpoints(value.root, config, access, request);

              assert.equal(verify().systemUpdate.operationId, operation);
              write(value.root, updatePath, { ...update, artifact_id: '999' });
              assert.throws(verify, /paired qualification, selected target or installed executable differs/);
              write(value.root, updatePath, update);
              const executableBefore = readFileSync(executable);
              writeFileSync(executable, 'tampered native executable');

              try {
                self.mockReturnValue({
                  ...attestation,
                  executable_bytes: Buffer.byteLength('tampered native executable'),
                  executable_sha256: sha('tampered native executable'),
                });
                assert.throws(verify, /current native manifest asset differs from self/);
              } finally {
                writeFileSync(executable, executableBefore);
                self.mockReturnValue(attestation);
              }

              renameSync(
                path.join(value.root, base + '/qualification.json'),
                path.join(value.root, '.tmp/paired-marker-held.json'),
              );

              try {
                assert.throws(verify);
              } finally {
                renameSync(
                  path.join(value.root, '.tmp/paired-marker-held.json'),
                  path.join(value.root, base + '/qualification.json'),
                );
              }

              assert.deepEqual(read(value.root, journalPath), beforeEndpoint);
            } finally {
              installedSnapshot.mockRestore();
              snapshot.mockRestore();
              self.mockRestore();
            }
          }
        } finally {
          if (oldToken === undefined) delete process.env.GITHUB_TOKEN;
          else process.env.GITHUB_TOKEN = oldToken;
        }
      } else if (variant === 'wrong-target') {
        await assert.rejects(observe(), /producer targets invalid/);
      } else if (variant === 'cas-drift') {
        try {
          await assert.rejects(
            releaseAssurance.qualifyApprovedGitHubPublication({
              root: value.root,
              operation,
              run_id: '123',
              run_attempt: 2,
              token: 'fixture',
            }),
            /native pair selection differs from the current journals/,
          );
          assert.equal(existsSync(path.join(value.root, folder + '/publication-qualification')), false);
        } finally {
          write(value.root, pending, before[0]!);
        }
      } else {
        await assert.rejects(observe(), (error: Error) => {
          assert.ok(error instanceof AggregateError);
          const messages = error.errors.map((item) => (item instanceof Error ? item.message : String(item)));
          assert.ok(
            messages.some((message: string) =>
              variant === 'wrong-producer'
                ? message.includes('artifact differs from selected Source/run attempt interval')
                : message.includes('Producer bytes differ from published asset'),
            ),
          );

          return true;
        });
      }

      if (variant !== 'qualification') {
        assert.deepEqual(
          [pending, folder + '/release.json', folder + '/native-pair.json'].map((name) => read(value.root, name)),
          before,
        );
        assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
        assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
      }
    }
  } finally {
    globalThis.fetch = priorFetch;
  }
}

export { withPairProvider };
