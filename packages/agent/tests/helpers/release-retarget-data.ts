import { readFileSync } from 'node:fs';
import path from 'node:path';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { validateCIDeliveryRequest } from '../../../../tooling/agent/release-ci-evidence.ts';
import {
  isBigIntValue,
  isFunctionValue,
  isBooleanValue,
  isNumberValue,
  isStringValue,
} from '../../src/contracts/predicate-primitives.ts';
import { type CIDeliveryRequest, type CIDeliveryCandidate } from './release-retarget-core.ts';

const read = (root: string, file: string) => readFileSync(path.join(root, file));

function fixtureJSONRecord(text: string, message: string): Record<string, CanonicalJsonValue> {
  const value: unknown = JSON.parse(text);

  if (!fixtureRecord(value)) throw new Error(message);

  return value;
}

// Proxy traps forward the original argument list, including overloaded fs calls.
function isFixtureCallable<Result>(value: (...args: never[]) => Result): value is (...args: unknown[]) => Result {
  return isFunctionValue(value);
}

function invokeFixtureFunction<Result, Receiver>(
  target: (...args: never[]) => Result,
  receiver: Receiver,
  args: unknown[],
): Result {
  if (!isFixtureCallable(target)) throw new Error('fixture call target is not callable');

  return target.call(receiver, ...args);
}

type FixtureLstatResult = { ino: number | bigint; isSymbolicLink: () => boolean };

function isFixtureLstatResult(value: unknown): value is FixtureLstatResult {
  return (
    isFixtureRecord(value) &&
    (isNumberValue(value.ino) || isBigIntValue(value.ino)) &&
    isFunctionValue(value.isSymbolicLink)
  );
}

function isArchiveReader(
  value: unknown,
): value is Pick<typeof import('@openclaw/fs-safe/archive'), 'readArchiveEntry'> {
  return isFixtureRecord(value) && isFunctionValue(value.readArchiveEntry);
}

function typedFixtureIO<T>(text: string, validate: (value: unknown) => value is T): T {
  const value: unknown = JSON.parse(text);

  if (!validate(value)) throw new Error('Fixture JSON does not satisfy its expected shape.');

  return value;
}

// Producer: both readers JSON.parse the fixture file behind this gate; parsed JSON members are structural
// canonical values (canonical-json-core domain).
function fixtureRecord(value: unknown): value is Record<string, CanonicalJsonValue> {
  return isFixtureRecord(value);
}

const obj = (root: string, file: string): Record<string, CanonicalJsonValue> =>
  typedFixtureIO(read(root, file).toString('utf8'), fixtureRecord);

function isStringRecord(value: unknown): value is Record<string, string> {
  return isFixtureRecord(value) && Object.values(value).every((entry) => isStringValue(entry));
}

// The key-set check is value-agnostic: the caller's record value domain flows through the type parameter.
function hasFixtureKeys<V>(value: Record<string, V>, required: readonly string[], optional: readonly string[] = []) {
  const keys = Object.keys(value);
  const allowed = new Set([...required, ...optional]);

  return required.every((key) => Object.hasOwn(value, key)) && keys.every((key) => allowed.has(key));
}

function isCIRequest(value: unknown): value is CIDeliveryRequest {
  try {
    validateCIDeliveryRequest(value);

    return true;
  } catch {
    return false;
  }
}

function isCandidateAsset(value: unknown): value is CIDeliveryCandidate['manifest']['asset'] {
  return (
    isFixtureRecord(value) &&
    hasFixtureKeys(value, ['file', 'bytes', 'sha256']) &&
    isStringValue(value.file) &&
    isNumberValue(value.bytes) &&
    isStringValue(value.sha256)
  );
}

function isCandidateManifest(value: unknown): value is CIDeliveryCandidate['manifest'] {
  if (
    !isFixtureRecord(value) ||
    !hasFixtureKeys(value, ['schema', 'version', 'pin', 'target', 'inputs', 'payloadId', 'asset'])
  )
    return false;

  return (
    isStringValue(value.schema) &&
    isStringValue(value.version) &&
    isStringValue(value.pin) &&
    isStringValue(value.target) &&
    isStringValue(value.payloadId) &&
    Array.isArray(value.inputs) &&
    value.inputs.every(
      (input) =>
        isFixtureRecord(input) &&
        hasFixtureKeys(input, ['path', 'bytes', 'sha256']) &&
        isStringValue(input.path) &&
        isNumberValue(input.bytes) &&
        isStringValue(input.sha256),
    ) &&
    isCandidateAsset(value.asset)
  );
}

function isPackMetadata(value: unknown): value is CIDeliveryCandidate['pack_metadata'] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isFixtureRecord(entry) &&
        isStringValue(entry.filename) &&
        Array.isArray(entry.files) &&
        entry.files.every((file) => isFixtureRecord(file) && isStringValue(file.path) && isNumberValue(file.size)) &&
        (entry.name === undefined || isStringValue(entry.name)) &&
        (entry.version === undefined || isStringValue(entry.version)),
    )
  );
}

function isCandidate(value: unknown): value is CIDeliveryCandidate {
  return (
    isFixtureRecord(value) &&
    hasFixtureKeys(
      value,
      ['operation_id', 'version', 'source_binding', 'pack_metadata', 'archive_sha256', 'manifest_sha256', 'manifest'],
      ['candidate_digest', 'asset'],
    ) &&
    (!Object.hasOwn(value, 'candidate_digest') || isStringValue(value.candidate_digest)) &&
    (!Object.hasOwn(value, 'asset') || isCandidateAsset(value.asset)) &&
    isStringValue(value.operation_id) &&
    isStringValue(value.version) &&
    isStringValue(value.source_binding) &&
    isStringValue(value.archive_sha256) &&
    isStringValue(value.manifest_sha256) &&
    isCandidateManifest(value.manifest) &&
    isPackMetadata(value.pack_metadata)
  );
}

function requireCIRequest<Input>(value: Input): CIDeliveryRequest {
  validateCIDeliveryRequest(value);

  return value;
}

function fixtureParser<Result>(validate: (value: unknown) => value is Result, message: string) {
  return <Input>(value: Input): Result => {
    if (!validate(value)) throw new Error(message);

    return value;
  };
}

const requireCandidate = fixtureParser(isCandidate, 'fixture CI candidate is malformed');
const candidateManifest = fixtureParser(isCandidateManifest, 'fixture candidate manifest is malformed');
const packMetadata = fixtureParser(isPackMetadata, 'fixture pack metadata is malformed');

function isFormationResult(value: unknown): value is { schema: string; targets: unknown[] } {
  return isFixtureRecord(value) && isStringValue(value.schema) && Array.isArray(value.targets);
}

const requireFormationResult = fixtureParser(isFormationResult, 'fixture formation result is malformed');

type NativePairIssueResult = {
  linux: CIDeliveryRequest;
  windows: CIDeliveryRequest;
  publication_admission: string;
  publication_inputs: { source_commit: string; request: string; request_linux: string; publish: boolean };
};

function isNativePairIssueResult(value: unknown): value is NativePairIssueResult {
  return (
    isFixtureRecord(value) &&
    isCIRequest(value.linux) &&
    isCIRequest(value.windows) &&
    isStringValue(value.publication_admission) &&
    isFixtureRecord(value.publication_inputs) &&
    isStringValue(value.publication_inputs.source_commit) &&
    isStringValue(value.publication_inputs.request) &&
    isStringValue(value.publication_inputs.request_linux) &&
    isBooleanValue(value.publication_inputs.publish)
  );
}

const requireNativePairIssueResult = fixtureParser(
  isNativePairIssueResult,
  'fixture native pair issue result is malformed',
);

export {
  read,
  typedFixtureIO,
  fixtureRecord,
  invokeFixtureFunction,
  isFixtureLstatResult,
  requireNativePairIssueResult,
  fixtureJSONRecord,
  isArchiveReader,
  packMetadata,
  candidateManifest,
  requireFormationResult,
  obj,
  requireCandidate,
  requireCIRequest,
  isStringRecord,
};
