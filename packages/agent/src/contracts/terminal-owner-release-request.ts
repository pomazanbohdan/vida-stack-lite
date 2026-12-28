import { z } from 'zod';
import type { StateVersion, WorkIdentity } from '../host-state.js';
import { canonicalJsonDigest, isPlainRecord as isRecord } from './public-ingress.js';
import { isStateVersion, isWorkIdentity } from './run-state-guards.js';
import { hasExactKeys as exactKeys, isNumberValue, isStringValue } from './predicate-primitives.js';
import { SHA256_HEX, sha256Hex } from './check-primitives.js';

export type TerminalOwnerSuspension = Parameters<
  typeof import('../orchestration/suspend-local-work.js').suspendTerminalOwnerWork
>[0];

export type TerminalOwnerEvidenceReference = { path: string; sha256: string };

export type TerminalOwnerReleaseInspection = {
  expectedWork: StateVersion;
  expectedLedger: StateVersion;
  expectedJournal: StateVersion;
  expectedMaintenanceGeneration: number;
  currentConfigBinding: string;
  authorityBinding: string;
  baselineBinding: string;
  engineBinding: string | null;
  requestBinding: string;
  evidenceBinding: string | null;
  ownerTicketId: string;
  ownerClaimId: string;
  ownerGeneration: number;
  nativeSessionHandle: string;
};

type TerminalOwnerReleaseEvidence = {
  originalIssue: TerminalOwnerEvidenceReference;
  originalDispatch: TerminalOwnerEvidenceReference;
  frozenBrief: TerminalOwnerEvidenceReference;
  currentTask: TerminalOwnerEvidenceReference;
  currentThread: TerminalOwnerEvidenceReference;
};

type TerminalOwnerReleaseRequest = {
  schema: 'TerminalOwnerReleaseRequest/v1';
  kind: TerminalOwnerSuspension['kind'];
  identity: WorkIdentity;
  attempt: number;
  userRequestPointer: string;
  requestIntent: 'next_work' | 'linked_correction';
  evidence?: TerminalOwnerReleaseEvidence;
  inspection?: TerminalOwnerReleaseInspection;
};

function isTerminalOwnerEvidenceReference(value: unknown): value is TerminalOwnerEvidenceReference {
  return (
    isRecord(value) &&
    exactKeys(value, ['path', 'sha256']) &&
    isStringValue(value.path) &&
    value.path.length <= 2048 &&
    !value.path.includes('\\') &&
    !/^(?:\/|[A-Za-z]:)/.test(value.path) &&
    !/\p{Cc}/u.test(value.path) &&
    value.path.split('/').every((part) => part && part !== '.' && part !== '..') &&
    isStringValue(value.sha256) &&
    SHA256_HEX.test(value.sha256)
  );
}

function isTerminalOwnerReleaseEvidence(value: unknown): value is TerminalOwnerReleaseEvidence {
  return (
    isRecord(value) &&
    exactKeys(value, ['originalIssue', 'originalDispatch', 'frozenBrief', 'currentTask', 'currentThread']) &&
    isTerminalOwnerEvidenceReference(value.originalIssue) &&
    isTerminalOwnerEvidenceReference(value.originalDispatch) &&
    isTerminalOwnerEvidenceReference(value.frozenBrief) &&
    isTerminalOwnerEvidenceReference(value.currentTask) &&
    isTerminalOwnerEvidenceReference(value.currentThread)
  );
}

function hasInspectionVersions(value: {
  readonly expectedWork?: unknown;
  readonly expectedLedger?: unknown;
  readonly expectedJournal?: unknown;
  readonly expectedMaintenanceGeneration?: unknown;
}) {
  return (
    isStateVersion(value.expectedWork) &&
    isStateVersion(value.expectedLedger) &&
    isStateVersion(value.expectedJournal) &&
    Number.isSafeInteger(value.expectedMaintenanceGeneration)
  );
}

function hasInspectionBindings(value: {
  readonly currentConfigBinding?: unknown;
  readonly authorityBinding?: unknown;
  readonly baselineBinding?: unknown;
  readonly engineBinding?: unknown;
  readonly requestBinding?: unknown;
  readonly evidenceBinding?: unknown;
}) {
  return (
    isSha256(value.currentConfigBinding) &&
    isSha256(value.authorityBinding) &&
    isSha256(value.baselineBinding) &&
    (value.engineBinding === null || isSha256(value.engineBinding)) &&
    isSha256(value.requestBinding) &&
    (value.evidenceBinding === null || isSha256(value.evidenceBinding))
  );
}

function isTerminalOwnerReleaseInspection(value: unknown): value is TerminalOwnerReleaseInspection {
  return (
    isRecord(value) &&
    exactKeys(value, [
      'expectedWork',
      'expectedLedger',
      'expectedJournal',
      'expectedMaintenanceGeneration',
      'currentConfigBinding',
      'authorityBinding',
      'baselineBinding',
      'engineBinding',
      'requestBinding',
      'evidenceBinding',
      'ownerTicketId',
      'ownerClaimId',
      'ownerGeneration',
      'nativeSessionHandle',
    ]) &&
    hasInspectionVersions(value) &&
    hasInspectionBindings(value) &&
    isBoundedIdentifier(value.ownerTicketId) &&
    isBoundedIdentifier(value.ownerClaimId) &&
    Number.isSafeInteger(value.ownerGeneration) &&
    isBoundedIdentifier(value.nativeSessionHandle)
  );
}

function isSha256(value: unknown): value is string {
  return isStringValue(value) && SHA256_HEX.test(value);
}

function isBoundedIdentifier(value: unknown): value is string {
  return isStringValue(value) && value.length > 0 && value.length <= 256 && !/\p{Cc}/u.test(value);
}

const releaseName = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function invalidReleaseIdentity(value: { readonly identity?: unknown }) {
  if (!isWorkIdentity(value.identity)) return true;

  return (
    value.identity.repository_id.length === 0 ||
    value.identity.repository_id.length > 128 ||
    !releaseName.test(value.identity.repository_id) ||
    value.identity.project_ids.length !== 1 ||
    !value.identity.project_ids.every(
      (project) => project.length > 0 && project.length <= 128 && releaseName.test(project),
    ) ||
    !isSha256(value.identity.integrations_digest) ||
    value.identity.work_id.length === 0 ||
    value.identity.work_id.length > 128 ||
    !releaseName.test(value.identity.work_id)
  );
}

function invalidReleaseAttempt(value: { readonly attempt?: unknown; readonly userRequestPointer?: unknown }) {
  return (
    !isNumberValue(value.attempt) ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt <= 0 ||
    !isStringValue(value.userRequestPointer) ||
    value.userRequestPointer.length > 2048 ||
    !value.userRequestPointer.length ||
    /\p{Cc}/u.test(value.userRequestPointer)
  );
}

function hasReleaseIntent(value: { readonly requestIntent?: unknown; readonly kind?: unknown }) {
  return (
    (value.requestIntent === 'next_work' || value.requestIntent === 'linked_correction') &&
    isStringValue(value.kind) &&
    [
      'corrective_source_frontier',
      'observed_terminal_readonly',
      'completed_source_workflow',
      'ordinary_completed_writer_failed_test',
    ].includes(value.kind)
  );
}

function hasReleaseHeader(
  value: unknown,
): value is { kind: TerminalOwnerReleaseRequest['kind']; schema?: unknown; evidence?: unknown; inspection?: unknown } {
  return isRecord(value) && !invalidReleaseIdentity(value) && !invalidReleaseAttempt(value) && hasReleaseIntent(value);
}

function releaseKeySets(inspect: readonly (keyof TerminalOwnerReleaseRequest)[]) {
  return { inspect, apply: [...inspect, 'inspection'] };
}

const releaseKeys = releaseKeySets(['schema', 'kind', 'identity', 'attempt', 'userRequestPointer', 'requestIntent']);
const readonlyReleaseKeys = releaseKeySets([...releaseKeys.inspect, 'evidence']);

export function isTerminalOwnerReleaseRequest(
  value: unknown,
  mode: 'inspect' | 'apply',
): value is TerminalOwnerReleaseRequest {
  if (!hasReleaseHeader(value)) return false;

  const readonly = value.kind === 'observed_terminal_readonly';
  const keys = readonly ? readonlyReleaseKeys : releaseKeys;

  return (
    exactKeys(value, mode === 'apply' ? keys.apply : keys.inspect) &&
    value.schema === 'TerminalOwnerReleaseRequest/v1' &&
    (!readonly || isTerminalOwnerReleaseEvidence(value.evidence)) &&
    (mode === 'inspect' || isTerminalOwnerReleaseInspection(value.inspection))
  );
}

export function terminalRequestDigest(bytes: Uint8Array, inspection: TerminalOwnerReleaseInspection) {
  return canonicalJsonDigest({ requestSha256: sha256Hex(bytes), ...inspection });
}

export function terminalReleaseId(fields: {
  work_id: string;
  attempt: number;
  nativeSessionHandle: string;
  userRequestPointer: string;
  requestIntent: TerminalOwnerReleaseRequest['requestIntent'];
  journal: string;
  kind: TerminalOwnerReleaseRequest['kind'];
  requestDigest: string;
  ownerTicketId: string;
  ownerClaimId: string;
  ownerGeneration: number;
}) {
  return 'terminal-owner-release-' + canonicalJsonDigest(fields).slice(0, 40);
}

const terminalApplySchema = z.custom<TerminalOwnerReleaseRequest & { inspection: TerminalOwnerReleaseInspection }>(
  (value) => isTerminalOwnerReleaseRequest(value, 'apply') && value.inspection !== undefined,
  'invalid terminal release request',
);

export function terminalRolloverRequests(inputs: readonly Uint8Array[]) {
  return inputs.map((input) => {
    if (!(input instanceof Uint8Array) || input.byteLength > 65536)
      throw Error('invalid terminal release request size');
    const bytes = Uint8Array.from(input);
    const request = terminalApplySchema.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));

    const { inspection, ...base } = request;

    if (canonicalJsonDigest(base) !== inspection.requestBinding) throw Error('terminal request binding differs');

    return {
      base,
      inspection,
      proof: {
        kind: request.kind,
        requestIntent: request.requestIntent,
        requestDigest: terminalRequestDigest(bytes, inspection),
        fromRevision: inspection.expectedLedger.revision,
      },
    };
  });
}
