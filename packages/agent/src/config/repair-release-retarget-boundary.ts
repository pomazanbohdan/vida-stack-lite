/**
 * Boundary for the repair-release-retarget JSON gate helpers migrated
 * verbatim from bin/repair-release-retarget.ts (anti-slop campaign
 * pilot B-E20bq). Each symbol keeps its legacy body, rejection message,
 * and declaration order byte-for-byte; the bin imports them single-owner
 * from here, together with the JsonRecord/JsonValue types it still
 * annotates against. The moved set is the effect-free JSON gate family:
 * the file-wide record view, the exact-key gate, the recursive JSON
 * value validator and its domain type, the manifest byte reader, and
 * the sealed-document gate. Every release-helper dependency
 * (requireRelease, releaseDigest, releaseJSON, readReleaseBytes) is
 * single-owner in local-release-artifacts-boundary.ts. Pilot B-E20bw
 * extends the moved set with the candidate seal gate field family
 * (candidateFields, candidateSealFields, assertCandidateSealFields);
 * archiveName stays in the bin until its own move; its dependency
 * parseReleasePackMetadata is now single-owner in
 * local-release-artifacts-boundary.ts (pilot B-E20bz). Pilot B-E20by
 * extends the moved set with
 * observationPath, the shared observation-record path extractor called
 * by both the plan-validation and native-manifest families; its isRecord
 * gate resolves to the byte-identical verified src owner. Pilot B-E20ca
 * extends the moved set with the native candidate manifest parsing family
 * (nativeString, nativeBytes, nativeAsset, nativeInput, nativeInputs,
 * nativeManifest, and the StandaloneManifest type). The adjacent
 * assertNativeBuildInputs stays in the bin: its PackFile and
 * standaloneBuildInputInventory dependencies are bin-local until the
 * pack-input layer moves. Within that family only nativeManifest and
 * StandaloneManifest are exported — they are the bin's remaining
 * consumers; the five field gates stay module-private exactly as they
 * were module-private in the bin. Pilot B-E20cb extends the moved set
 * with the custody/phase gate family (retainedCustodyEntry,
 * assertRepairPhase, and their direct types CustodyEntry, ReadObservation,
 * FileIdentity); the bin consumes all five, so all five are exported
 * single-owner. The plan-shape gates (planFields, stateFields,
 * assertPlanAttribution, assertPlanClosure) stay in the bin for a later
 * lane: their releaseIdPattern and base dependencies are bin-side shared
 * owners, not boundary-owned.
 */
import {
  requireRelease as require,
  releaseDigest as sha,
  releaseJSON as json,
  readReleaseBytes as read,
} from './local-release-artifacts-boundary.js';
import { isRecord } from '../contracts/forward-controller-values.js';

// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim move (B-E20bq): the file-wide record view of the repair JSON gates; the keys gate validates the record form and exact key set before typed field use.
export type JsonRecord = Record<string, unknown>;

export function keys(value: unknown, expected: readonly string[]): asserts value is JsonRecord {
  require(value &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20bq): the object-form check is part of the legacy compound gate; the exact key-set comparison establishes the contract fields before typed use.
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join() === expected.slice().sort().join(), 'repair contract fields differ');
}

export type JsonValue = string | number | boolean | null | readonly JsonValue[] | { readonly [key: string]: JsonValue };

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim move (B-E20bq): boundary entry: the parsed JSON payload arrives unvalidated; this recursive validator returns the JsonValue domain or throws 'repair JSON value is invalid'.
export function jsonValue(value: unknown): JsonValue {
  if (Array.isArray(value)) return value.map((item) => jsonValue(item));

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20bq): legacy guard chain of the recursive JSON validator: the primitive form checks are the validation itself.
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')
    return value;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20bq): legacy guard chain of the recursive JSON validator: the object-form check is the validation itself.
  if (typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([key, item]): [string, JsonValue] => [key, jsonValue(item)]));

  throw new Error('repair JSON value is invalid');
}

export const object = (root: string, relative: string): JsonValue =>
  jsonValue(JSON.parse(read(root, relative).toString('utf8')));

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim move (B-E20bq): boundary entry: the sealed JSON arrives unvalidated; the keys gate proves the contract fields plus the digest before typed use.
export function unseal(value: unknown, schema: string, expected: readonly string[]): JsonRecord {
  keys(value, [...expected, 'digest']);
  const { digest, ...body } = value;
  require(value.schema === schema && digest === sha(json(body)), 'repair seal differs');

  return value;
}

export const candidateFields = ['schema', 'operation_id', 'version', 'source_binding', 'archive', 'pack_metadata'];

export const candidateSealFields = [
  'schema',
  'operation_id',
  'version',
  'source_binding',
  'pack_metadata',
  'archive_sha256',
  'entries',
];

export function assertCandidateSealFields(
  sealValue: JsonRecord,
  operation: string,
): asserts sealValue is JsonRecord & {
  schema: 'VidaNativeRetargetStage/v1' | 'VidaNativeRetargetStage/v2';
  operation_id: string;
  version: string;
  source_binding: string;
  archive_sha256: string;
  digest: string;
  entries: Array<{ path: string; sha256: string }>;
} {
  require(sealValue.operation_id === operation &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20bw): legacy compound gate of the candidate seal: the digest form check is the validation itself.
    typeof sealValue.digest === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20bw): legacy compound gate of the candidate seal: the version form check is the validation itself.
    typeof sealValue.version === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20bw): legacy compound gate of the candidate seal: the source-binding form check is the validation itself.
    typeof sealValue.source_binding === 'string' &&
    /^[a-f0-9]{64}$/.test(sealValue.source_binding) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20bw): legacy compound gate of the candidate seal: the archive-digest form check is the validation itself.
    typeof sealValue.archive_sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(sealValue.archive_sha256) &&
    Array.isArray(sealValue.entries), 'candidate seal fields invalid');
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim move (B-E20by): boundary entry: the observation record arrives unvalidated; the path form gate validates before the field read.
export function observationPath(value: unknown): string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20by): legacy path form gate of the observation record: the string form check is the validation itself.
  require(isRecord(value) && typeof value.path === 'string', 'observation path is invalid');

  return value.path;
}

export type StandaloneManifest = {
  schema: string;
  version: string;
  pin: string;
  target: string;
  inputs: Array<{ path: string; bytes: number; sha256: string }>;
  payloadId: string;
  asset: { file: string; bytes: number; sha256: string };
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- verbatim move (B-E20ca): the schema-derived manifest record view; the field gates below establish the concrete per-field contract before typed use.
} & Record<string, unknown>;

function nativeString(value: JsonRecord, key: string, label: string): string {
  const result = value[key];
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20ca): legacy string form gate of the candidate manifest field: the typeof check is the validation itself.
  require(typeof result === 'string', label);

  return result;
}

function nativeBytes(value: JsonRecord, key: string, label: string): number {
  const result = value[key];
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20ca): legacy number form gate of the candidate manifest field: the typeof check is the validation itself.
  require(typeof result === 'number' && Number.isSafeInteger(result), label);

  return result;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim move (B-E20ca): boundary entry: the candidate asset value arrives unvalidated; the keys gate validates the record form and exact key set before typed field use.
function nativeAsset(value: unknown): StandaloneManifest['asset'] {
  keys(value, ['file', 'bytes', 'sha256']);

  return {
    file: nativeString(value, 'file', 'candidate native asset fields invalid'),
    bytes: nativeBytes(value, 'bytes', 'candidate native asset fields invalid'),
    sha256: nativeString(value, 'sha256', 'candidate native asset fields invalid'),
  };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim move (B-E20ca): boundary entry: the candidate input value arrives unvalidated; the keys gate validates the record form and exact key set before typed field use.
function nativeInput(value: unknown): StandaloneManifest['inputs'][number] {
  keys(value, ['path', 'bytes', 'sha256']);

  return {
    path: nativeString(value, 'path', 'candidate input fields invalid'),
    bytes: nativeBytes(value, 'bytes', 'candidate input fields invalid'),
    sha256: nativeString(value, 'sha256', 'candidate input fields invalid'),
  };
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim move (B-E20ca): boundary entry: the candidate input inventory arrives unvalidated; the array-form gate validates before the per-item parse and duplicate-path check.
function nativeInputs(value: unknown): StandaloneManifest['inputs'] {
  require(Array.isArray(value) && value.length > 0, 'candidate build input inventory differs');
  const inputs = value.map(nativeInput);
  require(new Set(inputs.map(observationPath)).size === inputs.length, 'candidate build input inventory differs');

  return inputs;
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim move (B-E20ca): boundary entry: the candidate manifest payload arrives unvalidated; the keys gate validates the record form and exact key set before typed field use.
export function nativeManifest(value: unknown, version: string, pin: string): StandaloneManifest {
  keys(value, ['schema', 'version', 'pin', 'target', 'inputs', 'payloadId', 'asset']);

  const manifest = {
    schema: nativeString(value, 'schema', 'candidate native manifest fields invalid'),
    version: nativeString(value, 'version', 'candidate native manifest fields invalid'),
    pin: nativeString(value, 'pin', 'candidate native manifest fields invalid'),
    target: nativeString(value, 'target', 'candidate native manifest fields invalid'),
    payloadId: nativeString(value, 'payloadId', 'candidate native manifest fields invalid'),
    inputs: nativeInputs(value.inputs),
    asset: nativeAsset(value.asset),
  };

  require(manifest.schema === 'VidaStandaloneBuild/v1' &&
    manifest.version === version &&
    manifest.pin === pin &&
    /^bun-(windows|linux|darwin)-(x64|arm64)(-baseline)?$/.test(manifest.target), 'candidate native manifest differs');
  require(/^[a-f0-9]{64}$/.test(manifest.payloadId), 'candidate build input inventory differs');
  require(manifest.asset.file ===
    'vida-agent-' +
      manifest.target +
      (manifest.target.startsWith('bun-windows-') ? '.exe' : ''), 'candidate target asset name differs');

  return manifest;
}

export type FileIdentity = readonly [number, number, number, number, number];

export type ReadObservation = {
  path: string;
  sha256?: string | null;
  identity: FileIdentity | null;
  kind?: 'directory';
  sourceRoot?: string | undefined;
};

export type CustodyEntry = { path: string; sha256: string; copy: string };

export function retainedCustodyEntry(entry: ReadObservation, copy: string): CustodyEntry {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20cb): the retained custody source form check is the validation itself.
  require(typeof entry.sha256 === 'string' && /^[a-f0-9]{64}$/.test(entry.sha256), 'retained custody source missing');

  return { path: entry.path, sha256: entry.sha256, copy };
}

export function assertRepairPhase(
  state: JsonRecord | null,
  operation: string,
  planDigest: string,
  afterHash: string,
): asserts state is (JsonRecord & { phase: string }) | null {
  require(state === null ||
    (state.operation_id === operation &&
      state.plan_digest === planDigest &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- verbatim move (B-E20cb): the persisted phase form check is the validation itself.
      typeof state.phase === 'string' &&
      ['planning', 'custody', 'archive', 'release', 'complete'].includes(state.phase) &&
      state.release_after_sha256 === afterHash), 'repair phase UNKNOWN');
}
