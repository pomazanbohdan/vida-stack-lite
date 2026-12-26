import assert from 'node:assert/strict';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

export type PairedQualifiedFixture = {
  root: string;
  operation: string;
  version: string;
  base: string;
  executable: string;
  installedRoot: string;
  manifestBytes: Buffer;
  target: string;
  runId: string;
  artifactId: string;
  archiveSha256: string;
};

export function readFixtureManifest(bytes: Buffer) {
  const manifest: unknown = JSON.parse(bytes.toString('utf8'));
  assert.ok(isFixtureRecord(manifest) && isStringValue(manifest.pin) && isStringValue(manifest.payloadId));
  const asset = manifest.asset;
  assert.ok(isFixtureRecord(asset) && isStringValue(asset.sha256) && isNumberValue(asset.bytes));

  return {
    ...manifest,
    pin: manifest.pin,
    payloadId: manifest.payloadId,
    asset: { ...asset, sha256: asset.sha256, bytes: asset.bytes },
  };
}
