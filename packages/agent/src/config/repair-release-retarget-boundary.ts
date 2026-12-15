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
 * archiveName stays in the bin because its only dependency,
 * parseReleasePackMetadata, is bin-local until the pack-metadata layer
 * moves (B-E20bn). Pilot B-E20by extends the moved set with
 * observationPath, the shared observation-record path extractor called
 * by both the plan-validation and native-manifest families; its isRecord
 * gate resolves to the byte-identical verified src owner.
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
