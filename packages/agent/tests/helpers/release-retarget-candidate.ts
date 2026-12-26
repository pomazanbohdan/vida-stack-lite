import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import { readNativeRetargetCandidate } from '../../bin/repair-release-retarget.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import { recordCIDeliveryRequest } from '../../../../tooling/agent/release-ci-evidence.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type RetargetPlanFixture,
  folder,
  type NativeCandidateFixture,
  type CIDeliveryRequest,
  type NativeCICandidate,
  type CIDeliveryObservation,
  type CIDeliveryCandidate,
  type PackFile,
  version,
} from './release-retarget-core.ts';
import { typedFixtureIO, read } from './release-retarget-data.ts';

function isRetargetPlanFixture(value: unknown): value is RetargetPlanFixture {
  if (!isFixtureRecord(value) || !Array.isArray(value.custody) || !isFixtureRecord(value.release_after)) return false;

  return (
    value.custody.every(
      (entry) =>
        isFixtureRecord(entry) && isStringValue(entry.copy) && isStringValue(entry.path) && isStringValue(entry.sha256),
    ) && isStringValue(value.digest)
  );
}

const retargetPlan = (root: string): RetargetPlanFixture =>
  typedFixtureIO(read(root, folder + '/retarget/plan.json').toString('utf8'), isRetargetPlanFixture);

function readCandidate(input: { root: string; operation: string; published?: boolean }): NativeCandidateFixture {
  return readNativeRetargetCandidate(input);
}

function readCandidateWithoutSourceDist(input: {
  root: string;
  operation: string;
  published?: boolean;
}): NativeCandidateFixture {
  const sourceDist = path.join(input.root, 'packages/agent/dist'),
    heldDist = path.join(input.root, '.tmp/held-source-dist');

  renameSync(sourceDist, heldDist);

  try {
    assert.equal(existsSync(sourceDist), false);

    return readCandidate(input);
  } finally {
    renameSync(heldDist, sourceDist);
  }
}

function requestForCI(args: Parameters<typeof recordCIDeliveryRequest>[0]): CIDeliveryRequest {
  const request = recordCIDeliveryRequest(args);

  if (request.schema !== 'VidaCIDeliveryRequest/v1') throw new Error('CI request schema differs.');

  return { ...request, schema: 'VidaCIDeliveryRequest/v1' };
}

function nativeCandidateForRequest(request: CIDeliveryRequest, archive: Buffer): NativeCICandidate {
  const asset = Buffer.from('inert native asset fixture; never execute');

  return {
    operation_id: request.operation_id,
    version: request.version,
    source_binding: request.source_binding,
    archive_sha256: sha(archive),
    manifest_sha256: sha('inert native manifest'),
    pack_metadata: [
      {
        name: 'vida-agent',
        version: request.version,
        filename: 'vida-agent-' + request.version + '.tgz',
        files: [{ path: 'dist/standalone/manifest.json', size: 1 }],
      },
    ],
    manifest: {
      schema: 'VidaStandaloneBuild/v1',
      version: request.version,
      pin: '1.4.2',
      target: request.target,
      inputs: [{ path: 'src/index.ts', bytes: 1, sha256: sha('inert source') }],
      asset: { file: 'vida-agent-' + request.target, sha256: sha(asset), bytes: asset.length },
      payloadId: sha('inert payload'),
    },
  };
}

function malformedObservation(
  value: null | undefined | boolean | { schema: string } | readonly never[],
): CIDeliveryObservation {
  // SAFETY: intentionally fabricates malformed observations, including non-objects, for validators that must reject them.
  return value as CIDeliveryObservation;
}

function ciCandidateForRequest(request: CIDeliveryRequest, archive: Buffer): CIDeliveryCandidate {
  const assetBytes = Buffer.from('inert fixture native asset; never execute');

  return {
    operation_id: request.operation_id,
    version: request.version,
    source_binding: request.source_binding,
    archive_sha256: sha(archive),
    manifest_sha256: sha('inert fixture manifest'),
    pack_metadata: [
      {
        name: 'vida-agent',
        version: request.version,
        filename: 'vida-agent-' + request.version + '.tgz',
        files: [{ path: 'dist/standalone/manifest.json', size: 1 }],
      },
    ],
    manifest: {
      schema: 'VidaStandaloneBuild/v1',
      version: request.version,
      pin: '1.4.2',
      target: request.target,
      inputs: [{ path: 'src/index.ts', bytes: 1, sha256: sha('inert fixture source') }],
      payloadId: sha('inert fixture payload'),
      asset: {
        file: 'vida-agent-' + request.target + (request.target.startsWith('bun-windows-') ? '.exe' : ''),
        bytes: assetBytes.length,
        sha256: sha(assetBytes),
      },
    },
  };
}

function write<Value extends object>(
  root: string,
  file: string,
  value: string | Buffer | NodeJS.ArrayBufferView | Value,
) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });

  if (isObjectValue(value) && !Buffer.isBuffer(value)) writeFileSync(path.join(root, file), json(value));
  else if (isStringValue(value) || Buffer.isBuffer(value) || ArrayBuffer.isView(value))
    writeFileSync(path.join(root, file), value);
  else writeFileSync(path.join(root, file), json(value));
}

function metadata(bytes: Buffer, files: PackFile[], selectedVersion = version) {
  return [
    {
      name: 'vida-agent',
      version: selectedVersion,
      filename: 'vida-agent-' + selectedVersion + '.tgz',
      integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
      files,
    },
  ];
}

export {
  write,
  metadata,
  requestForCI,
  nativeCandidateForRequest,
  ciCandidateForRequest,
  readCandidate,
  readCandidateWithoutSourceDist,
  malformedObservation,
  retargetPlan,
};
