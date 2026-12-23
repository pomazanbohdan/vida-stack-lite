import {
  canonicalJsonImageWithNodeLimit,
  MAX_CANONICAL_NODES,
  structuredJsonValue,
  type CanonicalJsonValue,
} from '../contracts/canonical-json-core.js';
import { isPlainRecord } from '../contracts/public-ingress.js';
import type { HostStateSnapshot, StateVersion, WorkIdentity } from '../host-state-types.js';
import { parseScopedSourceSnapshot, type ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import { parseSessionBridgeObservation, type SessionBridgeObservation } from './mastra-session-bridge-contract.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { expiredLeaseCompletedReportReason } from './completed-source-journal.js';
import { isNumberValue, isStringValue } from '../contracts/predicate-primitives.js';

export { expiredLeaseCompletedReportReason };

/** The only recovery marker a Host-issued expired-lease Source report may carry. */

export interface ExpiredIssuedSourceReportRecoveryRequest {
  readonly schema: 'ExpiredIssuedSourceReportRecoveryRequest/v1';
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly hostAttemptId: string;
  readonly nativeSessionHandle: string;
  readonly leaseGeneration: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly expectedMaintenanceGeneration: number;
  /** The retained caller report body; the Host adds the recovery marker itself. */
  readonly observation: unknown;
  /** The evolved scoped Source snapshot covering the exact declared entries. */
  readonly sourceScope: unknown;
  readonly decisionPointer: string;
}

export type ExpiredIssuedSourceReportRecoveryInspectionRequest = Omit<
  ExpiredIssuedSourceReportRecoveryRequest,
  'expectedWork' | 'expectedLedger' | 'expectedJournal' | 'expectedMaintenanceGeneration'
>;

export interface ExpiredIssuedSourceReportRecoveryState {
  readonly host: HostStateSnapshot;
  readonly journal: { readonly version: StateVersion; readonly state: MastraSessionLedgerState };
}

export type ExpiredIssuedSourceReportRecoveryVerifyCurrent = (
  request: ExpiredIssuedSourceReportRecoveryRequest,
  state: ExpiredIssuedSourceReportRecoveryState,
) => CanonicalJsonValue;

export interface ExpiredIssuedSourceReportRecoveryInspection {
  readonly schema: 'ExpiredIssuedSourceReportRecoveryInspection/v1';
  readonly action_id: string;
  readonly issue_id: string;
  readonly host_attempt_id: string;
  readonly lease_generation: number;
  readonly lease_expires_at: string;
  readonly changed_paths: readonly string[];
  readonly marked_observation_digest: string;
  readonly expected_work: StateVersion;
  readonly expected_ledger: StateVersion;
  readonly expected_journal: StateVersion;
  readonly expected_maintenance_generation: number;
  readonly journal_resume_status: 'ready' | 'ready_to_resume';
  readonly source_write_rights: false;
  readonly runtime_acceptance: false;
}

const hashPattern = /^[a-f0-9]{64}$/;

const baseKeys = [
  'schema',
  'identity',
  'attempt',
  'actionId',
  'issueId',
  'hostAttemptId',
  'nativeSessionHandle',
  'leaseGeneration',
  'observation',
  'sourceScope',
  'decisionPointer',
] as const;

const requestKeys = [
  ...baseKeys.slice(0, 8),
  'expectedWork',
  'expectedLedger',
  'expectedJournal',
  'expectedMaintenanceGeneration',
  ...baseKeys.slice(8),
] as const;

const inspectionKeys = [
  'schema',
  'action_id',
  'issue_id',
  'host_attempt_id',
  'lease_generation',
  'lease_expires_at',
  'changed_paths',
  'marked_observation_digest',
  'expected_work',
  'expected_ledger',
  'expected_journal',
  'expected_maintenance_generation',
  'journal_resume_status',
  'source_write_rights',
  'runtime_acceptance',
] as const;

function requireRecovery(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('expired issued Source report recovery: ' + message);
}

function exactEnvelope(value: unknown, keys: readonly string[], label: string) {
  requireRecovery(isPlainRecord(value), `${label} must be a plain record`);
  const actualKeys = Reflect.ownKeys(value);
  requireRecovery(
    actualKeys.length === keys.length &&
      actualKeys.every((key) => isStringValue(key) && keys.some((expected) => expected === key)),
    `${label} fields differ`,
  );

  return Object.fromEntries(
    keys.map((key): readonly [string, unknown] => {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      requireRecovery(
        descriptor?.enumerable &&
          Object.hasOwn(descriptor, 'value') &&
          descriptor.get === undefined &&
          descriptor.set === undefined,
        `${label} fields must be data properties`,
      );

      return [key, descriptor.value];
    }),
  );
}

function parseHash(value: unknown, label: string): string {
  requireRecovery(isStringValue(value) && hashPattern.test(value), `${label} is invalid`);

  return value;
}

function parseText(value: unknown, label: string, maximum: number): string {
  requireRecovery(
    isStringValue(value) &&
      value.length > 0 &&
      value.length <= maximum &&
      value.trim() === value &&
      !/\p{Cc}/u.test(value),
    `${label} is invalid`,
  );

  return value;
}

function parseInteger(value: unknown, label: string, minimum: number): number {
  requireRecovery(isNumberValue(value) && Number.isSafeInteger(value) && value >= minimum, `${label} is invalid`);

  return value;
}

function parseStateVersion(value: unknown, label: string): StateVersion {
  const fields = exactEnvelope(value, ['revision', 'digest'], label);

  return {
    revision: parseInteger(fields.revision, `${label} revision`, 1),
    digest: parseHash(fields.digest, `${label} digest`),
  };
}

function parseIdentity(value: unknown): WorkIdentity {
  const fields = exactEnvelope(value, ['repository_id', 'project_ids', 'integrations_digest', 'work_id'], 'identity');
  const projectIdsValue = capturePayload(fields.project_ids);
  requireRecovery(Array.isArray(projectIdsValue), 'identity project_ids must be an array');

  const projectIdsInput: readonly unknown[] = projectIdsValue;
  const projectIds: string[] = [];

  for (const projectId of projectIdsInput) projectIds.push(parseText(projectId, 'identity project id', 256));

  return {
    repository_id: parseText(fields.repository_id, 'identity repository_id', 256),
    project_ids: projectIds,
    integrations_digest: parseHash(fields.integrations_digest, 'identity integrations_digest'),
    work_id: parseText(fields.work_id, 'identity work_id', 256),
  };
}

function parseSourcePaths(value: unknown): readonly string[] {
  const captured = capturePayload(value);
  requireRecovery(
    Array.isArray(captured) && captured.length > 0 && captured.length <= 512,
    'changed_paths are invalid',
  );
  const pathsInput: readonly unknown[] = captured;
  const paths: string[] = [];

  for (const entry of pathsInput) {
    requireRecovery(
      isStringValue(entry) &&
        entry.length > 0 &&
        entry.length <= 512 &&
        !entry.includes('\\') &&
        !entry.startsWith('/') &&
        !/^[A-Za-z]:/.test(entry) &&
        entry.split('/').every((part) => part.length > 0 && part !== '.' && part !== '..'),
      'changed_paths contain an invalid path',
    );
    paths.push(entry);
  }

  requireRecovery(new Set(paths).size === paths.length, 'changed_paths contain duplicate paths');

  return paths;
}

function capturePayload(value: unknown): CanonicalJsonValue {
  try {
    return structuredJsonValue(canonicalJsonImageWithNodeLimit(value, 0, MAX_CANONICAL_NODES).image);
  } catch {
    throw new Error('expired issued Source report recovery: payload is not canonical JSON data');
  }
}

interface ParsedRecoveryPayloads {
  readonly observation: SessionBridgeObservation;
  readonly sourceScope: ScopedSourceSnapshot;
}

interface ParsedBasisFields extends ParsedRecoveryPayloads {
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly actionId: string;
  readonly issueId: string;
  readonly hostAttemptId: string;
  readonly nativeSessionHandle: string;
  readonly leaseGeneration: number;
  readonly decisionPointer: string;
}

function parseBasisFields(value: Record<string, unknown>): ParsedBasisFields {
  requireRecovery(value.schema === 'ExpiredIssuedSourceReportRecoveryRequest/v1', 'request schema is invalid');

  return {
    identity: parseIdentity(value.identity),
    attempt: parseInteger(value.attempt, 'attempt', 1),
    actionId: parseText(value.actionId, 'actionId', 256),
    issueId: parseText(value.issueId, 'issueId', 256),
    hostAttemptId: parseText(value.hostAttemptId, 'hostAttemptId', 256),
    nativeSessionHandle: parseText(value.nativeSessionHandle, 'nativeSessionHandle', 256),
    leaseGeneration: parseInteger(value.leaseGeneration, 'leaseGeneration', 0),
    observation: parseSessionBridgeObservation(capturePayload(value.observation)),
    sourceScope: parseScopedSourceSnapshot(capturePayload(value.sourceScope)),
    decisionPointer: parseText(value.decisionPointer, 'decisionPointer', 2048),
  };
}

function parseJournalResumeStatus(value: unknown): 'ready' | 'ready_to_resume' {
  requireRecovery(value === 'ready' || value === 'ready_to_resume', 'journal_resume_status is invalid');

  return value;
}

function requireFalse(value: unknown, label: string): false {
  requireRecovery(value === false, `${label} must be false`);

  return false;
}

function parseInspection(value: unknown): ExpiredIssuedSourceReportRecoveryInspection {
  const fields = exactEnvelope(value, inspectionKeys, 'inspection');
  requireRecovery(fields.schema === 'ExpiredIssuedSourceReportRecoveryInspection/v1', 'inspection schema is invalid');

  return {
    schema: 'ExpiredIssuedSourceReportRecoveryInspection/v1',
    action_id: parseText(fields.action_id, 'action_id', 256),
    issue_id: parseText(fields.issue_id, 'issue_id', 256),
    host_attempt_id: parseText(fields.host_attempt_id, 'host_attempt_id', 256),
    lease_generation: parseInteger(fields.lease_generation, 'lease_generation', 0),
    lease_expires_at: parseText(fields.lease_expires_at, 'lease_expires_at', 64),
    changed_paths: parseSourcePaths(fields.changed_paths),
    marked_observation_digest: parseHash(fields.marked_observation_digest, 'marked_observation_digest'),
    expected_work: parseStateVersion(fields.expected_work, 'expected_work'),
    expected_ledger: parseStateVersion(fields.expected_ledger, 'expected_ledger'),
    expected_journal: parseStateVersion(fields.expected_journal, 'expected_journal'),
    expected_maintenance_generation: parseInteger(
      fields.expected_maintenance_generation,
      'expected_maintenance_generation',
      0,
    ),
    journal_resume_status: parseJournalResumeStatus(fields.journal_resume_status),
    source_write_rights: requireFalse(fields.source_write_rights, 'source_write_rights'),
    runtime_acceptance: requireFalse(fields.runtime_acceptance, 'runtime_acceptance'),
  };
}

export function validateExpiredIssuedSourceReportRecoveryRequest(
  value: unknown,
): ExpiredIssuedSourceReportRecoveryRequest & ParsedRecoveryPayloads {
  const fields = exactEnvelope(value, requestKeys, 'request');
  const basis = parseBasisFields(fields);

  return {
    schema: 'ExpiredIssuedSourceReportRecoveryRequest/v1',
    ...basis,
    expectedWork: parseStateVersion(fields.expectedWork, 'expectedWork'),
    expectedLedger: parseStateVersion(fields.expectedLedger, 'expectedLedger'),
    expectedJournal: parseStateVersion(fields.expectedJournal, 'expectedJournal'),
    expectedMaintenanceGeneration: parseInteger(
      fields.expectedMaintenanceGeneration,
      'expectedMaintenanceGeneration',
      0,
    ),
  };
}

export function validateExpiredIssuedSourceReportRecoveryInspectionRequest(
  value: unknown,
): ExpiredIssuedSourceReportRecoveryInspectionRequest & ParsedRecoveryPayloads {
  const fields = exactEnvelope(value, baseKeys, 'inspection request');
  const basis = parseBasisFields(fields);

  return { schema: 'ExpiredIssuedSourceReportRecoveryRequest/v1', ...basis };
}

export function validateExpiredIssuedSourceReportRecoveryInspection(
  value: unknown,
): ExpiredIssuedSourceReportRecoveryInspection {
  return parseInspection(value);
}
