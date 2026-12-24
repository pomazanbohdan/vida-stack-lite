import type { StateVersion, WorkIdentity } from '../src/host-state.ts';
import { exactKeys, isRecord, isString } from './run-request-fields.ts';
import { isStateVersion, isWorkIdentity } from '../src/contracts/run-state-guards.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { SHA256_HEX } from '../src/contracts/check-primitives.ts';

export type TerminalOwnerSuspension = Parameters<
  typeof import('../src/orchestration/suspend-local-work.ts').suspendTerminalOwnerWork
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
    isString(value.path) &&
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
    isBoundedIdentifier(value.ownerTicketId, 256) &&
    isBoundedIdentifier(value.ownerClaimId, 256) &&
    Number.isSafeInteger(value.ownerGeneration) &&
    isBoundedIdentifier(value.nativeSessionHandle, 256)
  );
}

function isSha256(value: unknown): value is string {
  return isStringValue(value) && SHA256_HEX.test(value);
}

function isBoundedIdentifier(value: unknown, max: number): value is string {
  return isStringValue(value) && value.length > 0 && value.length <= max && !/\p{Cc}/u.test(value);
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
    !isString(value.userRequestPointer) ||
    value.userRequestPointer.length > 2048 ||
    !value.userRequestPointer.length ||
    /\p{Cc}/u.test(value.userRequestPointer) ||
    (value.requestIntent !== 'next_work' && value.requestIntent !== 'linked_correction') ||
    !isString(value.kind) ||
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
