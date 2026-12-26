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
    isStateVersion(value.expectedWork) &&
    isStateVersion(value.expectedLedger) &&
    isStateVersion(value.expectedJournal) &&
    Number.isSafeInteger(value.expectedMaintenanceGeneration) &&
    isSha256(value.currentConfigBinding) &&
    isSha256(value.authorityBinding) &&
    isSha256(value.baselineBinding) &&
    (value.engineBinding === null || isSha256(value.engineBinding)) &&
    isSha256(value.requestBinding) &&
    (value.evidenceBinding === null || isSha256(value.evidenceBinding)) &&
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

export function isTerminalOwnerReleaseRequest(
  value: unknown,
  mode: 'inspect' | 'apply',
): value is TerminalOwnerReleaseRequest {
  if (
    !isRecord(value) ||
    !isWorkIdentity(value.identity) ||
    value.identity.repository_id.length === 0 ||
    value.identity.repository_id.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.identity.repository_id) ||
    value.identity.project_ids.length !== 1 ||
    !value.identity.project_ids.every(
      (project) => project.length > 0 && project.length <= 128 && /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(project),
    ) ||
    !isSha256(value.identity.integrations_digest) ||
    value.identity.work_id.length === 0 ||
    value.identity.work_id.length > 128 ||
    !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(value.identity.work_id) ||
    !isNumberValue(value.attempt) ||
    !Number.isSafeInteger(value.attempt) ||
    value.attempt <= 0 ||
    !isStringValue(value.userRequestPointer) ||
    value.userRequestPointer.length > 2048 ||
    !value.userRequestPointer.length ||
    /\p{Cc}/u.test(value.userRequestPointer) ||
    (value.requestIntent !== 'next_work' && value.requestIntent !== 'linked_correction') ||
    !isStringValue(value.kind) ||
    ![
      'corrective_source_frontier',
      'observed_terminal_readonly',
      'completed_source_workflow',
      'ordinary_completed_writer_failed_test',
    ].includes(value.kind)
  )
    return false;

  const readonly = value.kind === 'observed_terminal_readonly',
    keys = [
      'schema',
      'kind',
      'identity',
      'attempt',
      'userRequestPointer',
      'requestIntent',
      ...(readonly ? ['evidence'] : []),
      ...(mode === 'apply' ? ['inspection'] : []),
    ];

  return (
    exactKeys(value, keys) &&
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
