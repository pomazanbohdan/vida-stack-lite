import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { prepareRelease } from '../../../../tooling/agent/release-local.ts';
import {
  validateCIProducerFormationMembers,
  validateCIDeliveryFormationMembers,
} from '../../../../tooling/agent/release-ci-evidence.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

import {
  seedPackage,
  writeFixture,
  selectedBunPin,
  historicalBunPin,
  digest,
  json,
  deliveryRequest,
} from './version-policy-fixtures.ts';

function seedPending(root: string) {
  const installed = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: 'local-installed',
    version: '0.1.2',
    status: 'successful',
  };

  const pending = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: 'local-formed',
    version: '0.1.3',
    status: 'awaiting_assurance',
  };

  const packageManifest = seedPackage(root, pending.version);
  const request = deliveryRequest(pending.operation_id, pending.version);

  const result = {
    schema: 'VidaCIDeliveryResult/v1',
    request_id: request.request_id,
    operation_id: request.operation_id,
    version: request.version,
    repository_id: request.repository_id,
    project_ids: request.project_ids,
    target: request.target,
    source_binding: request.source_binding,
    archive_sha256: digest('archive'),
    manifest_sha256: digest('manifest'),
    payload_id: digest('payload'),
    asset: { file: 'vida-agent-bun-windows-x64.exe', bytes: 1, sha256: digest('asset') },
    issuer: 'github-actions',
    run_id: '123',
    run_attempt: 1,
    checks: [{ id: 'native-build', status: 'passed' }],
  };

  const resultBytes = Buffer.from(json(result));

  const formationBody = {
    schema: 'VidaLocalReleaseFormation/v1',
    authority: 'local_consistency_only',
    operation_id: pending.operation_id,
    request_id: request.request_id,
    version: pending.version,
    source_binding: request.source_binding,
    run_id: result.run_id,
    run_attempt: result.run_attempt,
    artifact_id: '456',
    result_sha256: digest(resultBytes),
  };

  writeFixture(root, `.agent/work/agent-local-release/${installed.operation_id}/release.json`, installed);
  writeFixture(root, '.agent/work/agent-local-release/successful.json', installed);
  writeFixture(root, `.agent/work/agent-local-release/${pending.operation_id}/release.json`, pending);
  writeFixture(root, '.agent/work/agent-local-release/pending.json', pending);

  const dir = `.agent/work/agent-local-release/${pending.operation_id}/ci/${request.request_id}`;
  writeFixture(root, dir + '/request.json', request);
  writeFixture(root, dir + '/result.json', resultBytes);
  writeFixture(root, '.agent/work/agent-local-release/formed.json', {
    ...formationBody,
    digest: digest(json(formationBody)),
  });

  return { pending, packageManifest };
}

export async function checkPending() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-release-version-policy-'));

  try {
    const { pending, packageManifest } = seedPending(root);
    writeFixture(root, 'packages/agent/.bun-version', Buffer.from(`${historicalBunPin}\n`));
    await Promise.resolve(assert.rejects(prepareRelease(root), /Bun manifest mirrors differ from \.bun-version/));
    writeFixture(root, 'packages/agent/.bun-version', Buffer.from(`${selectedBunPin}\n`));
    writeFixture(root, 'packages/agent/package.json', {
      ...packageManifest,
      packageManager: `bun@${historicalBunPin}`,
    });
    await Promise.resolve(assert.rejects(prepareRelease(root), /stable Bun pin/));
    writeFixture(root, 'packages/agent/package.json', packageManifest);

    const unchangedFiles = [
      'packages/agent/package.json',
      '.agent/work/agent-local-release/pending.json',
      `.agent/work/agent-local-release/${pending.operation_id}/release.json`,
      '.agent/work/agent-local-release/formed.json',
    ].map((relative): readonly [string, Buffer] => [relative, readFileSync(path.join(root, relative))]);

    assert.deepEqual(await prepareRelease(root), pending);
    assert.deepEqual(await prepareRelease(root, { mode: 'exact', version: pending.version, explicit: true }), pending);
    await Promise.resolve(
      assert.rejects(
        prepareRelease(root, { mode: 'exact', version: '0.1.4', explicit: true }),
        /Pending build retains its version/,
      ),
    );

    for (const [relative, bytes] of unchangedFiles)
      assert.deepEqual(readFileSync(path.join(root, relative)), bytes, `${relative} remains unchanged`);
  } finally {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('vida-release-version-policy-'));
    rmSync(root, { recursive: true, force: true });
  }
}

function artifactFiles() {
  const request = deliveryRequest('local-formation', '0.1.3');

  const profile = {
    issuer: 'github-actions',
    repository_id: request.repository_id,
    project_ids: request.project_ids,
    target: request.target,
    required_checks: ['native-build'],
  };

  const archiveBytes = Buffer.from('native package archive');
  const assetBytes = Buffer.from('native executable');

  const manifest = {
    schema: 'VidaStandaloneBuild/v1',
    version: request.version,
    pin: selectedBunPin,
    target: request.target,
    inputs: [{ path: 'package.json', bytes: 123, sha256: 'f'.repeat(64) }],
    payloadId: 'c'.repeat(64),
    asset: {
      file: 'vida-agent-bun-windows-x64.exe',
      bytes: assetBytes.length,
      sha256: digest(assetBytes),
    },
  };

  const manifestBytes = Buffer.from(JSON.stringify(manifest));

  const candidate = {
    operation_id: request.operation_id,
    version: request.version,
    source_binding: request.source_binding,
    pack_metadata: [
      {
        name: 'vida-agent',
        version: request.version,
        filename: 'vida-agent-' + request.version + '.tgz',
        files: [
          { path: 'dist/standalone/manifest.json', size: manifestBytes.length },
          { path: 'dist/standalone/' + manifest.asset.file, size: assetBytes.length },
        ],
      },
    ],
    archive_sha256: digest(archiveBytes),
    manifest_sha256: digest(manifestBytes),
    manifest,
  };

  const candidateBytes = Buffer.from(JSON.stringify(candidate));

  return { request, profile, candidate, archiveBytes, candidateBytes, manifestBytes, assetBytes };
}

function nativeArtifact() {
  const { request, profile, candidate, archiveBytes, candidateBytes, manifestBytes, assetBytes } = artifactFiles();
  const cacheKey = `vida-bun-install-v1-main-bun-${selectedBunPin}-${'a'.repeat(64)}`;

  const nativeBuildReceipt = {
    schema: 'VidaCIPhaseResult/v2',
    request_id: request.request_id,
    run_id: '123',
    run_attempt: 1,
    source_binding: request.source_binding,
    archive_sha256: candidate.archive_sha256,
    phase: 'native-build',
    status: 'passed',
    dependency_cache: {
      id: 1,
      key: cacheKey,
      ref: 'refs/heads/main',
      version: 'v1',
      size_in_bytes: 1,
      restore: 'hit',
      matched_key: cacheKey,
      save: 'confirmed',
      save_action: 'skipped',
    },
  };

  const nativeBuildResult = Buffer.from(JSON.stringify(nativeBuildReceipt));

  const members = {
    candidate_bytes: candidateBytes,
    archive_bytes: archiveBytes,
    manifest_bytes: manifestBytes,
    asset_bytes: assetBytes,
    native_build_result_bytes: nativeBuildResult,
    installer_bytes: Buffer.from('installer'),
  };

  const providerObservation = {
    issuer: 'github-actions',
    run_id: '123',
    run_attempt: 1,
    artifact_id: '456',
  };

  return { input: { request, members, providerObservation, profile }, nativeBuildReceipt, candidate };
}

export function checkFormation() {
  const artifact = nativeArtifact();
  const { input, nativeBuildReceipt, candidate } = artifact;
  const { request, providerObservation, profile } = input;
  const { manifest } = candidate;
  const formed = validateCIDeliveryFormationMembers(input);
  const producer = validateCIProducerFormationMembers(input);
  assert.deepEqual(producer, {
    candidate,
    checks: [{ id: 'native-build', status: 'passed' }],
    dependency_cache: nativeBuildReceipt.dependency_cache,
  });
  assert.equal(Object.hasOwn(producer, 'observation'), false);
  assert.equal(Object.hasOwn(producer, 'result_bytes'), false);
  assert.throws(
    () =>
      validateCIProducerFormationMembers({
        ...input,
        profile: {
          ...profile,
          required_checks: [
            'native-build',
            'native-install',
            'public-routes',
            'offline-runtime',
            'native-dependencies',
            'state-preservation',
            'upgrade-recovery',
          ],
        },
      }),
    /required CI checks differ/,
  );

  for (const [observation, reason] of [
    [{ ...providerObservation, issuer: 'other' }, /producer provider identity invalid/],
    [{ ...providerObservation, run_id: 'invalid' }, /native-build result differs/],
  ] as const) {
    assert.throws(() => validateCIProducerFormationMembers({ ...input, providerObservation: observation }), reason);
  }

  const parsedResult: unknown = JSON.parse(formed.observation.result_bytes.toString('utf8'));
  assert.ok(isRecord(parsedResult));
  const result = parsedResult;
  assert.deepEqual(result, {
    schema: 'VidaCIDeliveryResult/v2',
    request_id: request.request_id,
    operation_id: request.operation_id,
    version: request.version,
    repository_id: request.repository_id,
    project_ids: request.project_ids,
    target: request.target,
    source_binding: request.source_binding,
    archive_sha256: candidate.archive_sha256,
    manifest_sha256: candidate.manifest_sha256,
    payload_id: manifest.payloadId,
    asset: manifest.asset,
    issuer: providerObservation.issuer,
    run_id: providerObservation.run_id,
    run_attempt: providerObservation.run_attempt,
    checks: [{ id: 'native-build', status: 'passed' }],
    dependency_cache: nativeBuildReceipt.dependency_cache,
  });

  checkReceipts(artifact);
}

function checkReceipts({ input, nativeBuildReceipt, candidate }: ReturnType<typeof nativeArtifact>) {
  const { members } = input;
  const { manifest } = candidate;

  const validate = (overrides: Partial<typeof members>) =>
    validateCIDeliveryFormationMembers({ ...input, members: { ...members, ...overrides } });

  const withReceipt = (receipt: typeof nativeBuildReceipt) =>
    validate({ native_build_result_bytes: Buffer.from(JSON.stringify(receipt)) });

  const missKey = `vida-bun-install-v1-main-bun-${selectedBunPin}-${'c'.repeat(64)}`;
  const fallbackKey = `${missKey.slice(0, -64)}${'d'.repeat(64)}`;

  const cacheMissReceipt = {
    ...nativeBuildReceipt,
    dependency_cache: {
      ...nativeBuildReceipt.dependency_cache,
      key: missKey,
      matched_key: fallbackKey,
      restore: 'miss',
      save_action: 'success',
    },
  };

  assert.doesNotThrow(() => withReceipt(cacheMissReceipt));

  for (const status of ['failed', 'UNKNOWN']) {
    assert.throws(
      () => withReceipt({ ...nativeBuildReceipt, status }),
      /native-build result differs from the selected request and provider run/,
    );
  }

  assert.throws(
    () => validate({ archive_bytes: Buffer.from('different archive') }),
    /candidate, manifest, archive or request differs/,
  );
  assert.throws(
    () => validate({ manifest_bytes: Buffer.from(JSON.stringify({ ...manifest, pin: selectedBunPin + '-rc.1' })) }),
    /native manifest shape invalid/,
  );
  const key = `vida-bun-install-v1-main-bun-${historicalBunPin}-${'a'.repeat(64)}`;
  assert.throws(
    () =>
      withReceipt({
        ...nativeBuildReceipt,
        dependency_cache: { ...nativeBuildReceipt.dependency_cache, key, matched_key: key },
      }),
    /CI candidate archive\/manifest\/payload differs/,
  );
}
