import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';
import authorizationSchema from '../../schemas/authorization-request.v1.schema.json' with { type: 'json' };
import governedWriteIntentSchema from '../../schemas/governed-write-intent.v1.schema.json' with { type: 'json' };
import governedWriteSchema from '../../schemas/governed-write.v1.schema.json' with { type: 'json' };

export type AuthorizationAction = 'read' | 'invoke' | 'write' | 'approve';

export interface ProjectAuthorizationRequest {
  readonly principal: string;
  readonly role: string;
  readonly action: AuthorizationAction;
  readonly tenant: string;
  readonly project: string;
  readonly resourceTenant: string;
  readonly resourceProject: string;
  readonly registryHash: string;
  readonly operationHash?: string;
}

export interface TrustedProjectIdentity {
  readonly schema: 'TrustedProjectIdentity/v1';
  readonly source: 'authenticated-context';
  readonly principal: string;
  readonly role: string;
  readonly tenant: string;
  readonly project: string;
  readonly registry_hash: string;
}

export interface AuthorizationReceipt {
  readonly schema: 'AuthorizationReceipt/v1';
  readonly source: 'cedar';
  readonly decision: 'allow';
  readonly decision_id: string;
  readonly principal: string;
  readonly role: string;
  readonly action: AuthorizationAction;
  readonly tenant: string;
  readonly project: string;
  readonly resourceTenant: string;
  readonly resourceProject: string;
  readonly registry_hash: string;
  readonly operation_hash: string;
  readonly issued_at: string;
}

export interface ApprovalEvidence {
  readonly decision: 'approved';
  readonly decision_id: string;
  readonly approver: string;
  readonly tenant: string;
  readonly project: string;
  readonly operation_hash: string;
  readonly approved_at: string;
  readonly expires_at: string;
}

export interface VerifiedApprovalEvidence extends ApprovalEvidence {
  readonly verified: true;
  readonly issuer: string;
  readonly verification_id: string;
  readonly verified_at: string;
}

const authorizationSchemaSnapshot = structuredClone(authorizationSchema);
const governedWriteIntentSchemaSnapshot = structuredClone(governedWriteIntentSchema);
const governedWriteSchemaSnapshot = structuredClone(governedWriteSchema);
let authorizationValidator: ValidateFunction<ProjectAuthorizationRequest> | undefined;
let governedWriteIntentValidator: ValidateFunction<GovernedWriteIntent> | undefined;
let governedWriteValidator: ValidateFunction<GovernedWriteRequest> | undefined;

export {
  MAX_CANONICAL_BYTES,
  isPlainRecord,
  canonicalJson,
  canonicalJsonAtDepth,
  canonicalJsonDigest,
  optionalCanonicalJsonDigest,
  assertCanonicalJsonValue,
} from './canonical-json-core.js';

import {
  assertCanonicalJsonValue,
  canonicalJsonDigest,
  canonicalJsonImageWithNodeLimit,
  MAX_CANONICAL_NODES,
} from './canonical-json-core.js';
import { isObjectValue, isStringValue } from './predicate-primitives.js';

function reject(conditions: readonly boolean[], message: string): void {
  if (conditions.some(Boolean)) throw new Error(message);
}

function errorText(errors: ErrorObject[] | null | undefined): string {
  if (!Array.isArray(errors)) return '';

  return errors
    .map(
      (error) =>
        `${error.instancePath === undefined ? '/' : error.instancePath} ${error.message === undefined ? 'invalid' : error.message}`,
    )
    .join('; ');
}

export function computeWriteOperationHash(input: {
  readonly operation: string;
  readonly payload: Record<string, unknown>;
  readonly principal: string;
  readonly role: string;
  readonly tenant: string;
  readonly project: string;
  readonly resourceTenant: string;
  readonly resourceProject: string;
  readonly registryHash: string;
}): string {
  assertCanonicalJsonValue(input.payload, '$.payload');

  return canonicalJsonDigest({
    operation: input.operation,
    payload: input.payload,
    principal: input.principal,
    role: input.role,
    action: 'write',
    tenant: input.tenant,
    project: input.project,
    resourceTenant: input.resourceTenant,
    resourceProject: input.resourceProject,
    registryHash: input.registryHash,
  });
}

export function validateAuthorizationRequest(value: unknown): ProjectAuthorizationRequest {
  const { image } = canonicalJsonImageWithNodeLimit(value, 0, MAX_CANONICAL_NODES);

  const validator = (authorizationValidator ??= new Ajv2020({ allErrors: true }).compile<ProjectAuthorizationRequest>(
    authorizationSchemaSnapshot,
  ));

  if (!validator(image)) throw new Error(`authorization request rejected: ${errorText(validator.errors)}`);

  return freezeJsonValue(image);
}

export interface GovernedWriteIntent {
  readonly operation: string;
  readonly payload: Record<string, unknown>;
  readonly authorization: Pick<
    ProjectAuthorizationRequest,
    'principal' | 'role' | 'action' | 'tenant' | 'project' | 'resourceTenant' | 'resourceProject' | 'registryHash'
  >;
  readonly approval: ApprovalEvidence;
}

export interface GovernedWriteRequest {
  readonly operation: string;
  readonly payload: Record<string, unknown>;
  readonly authorization: AuthorizationReceipt;
  readonly approval: VerifiedApprovalEvidence;
  readonly ingress_token?: string;
}

export const UTC_LEAP_SECOND_DATES: readonly string[] = Object.freeze([
  '1972-06-30',
  '1972-12-31',
  '1973-12-31',
  '1974-12-31',
  '1975-12-31',
  '1976-12-31',
  '1977-12-31',
  '1978-12-31',
  '1979-12-31',
  '1981-06-30',
  '1982-06-30',
  '1983-06-30',
  '1985-06-30',
  '1987-12-31',
  '1989-12-31',
  '1990-12-31',
  '1992-06-30',
  '1993-06-30',
  '1994-06-30',
  '1995-12-31',
  '1997-06-30',
  '1998-12-31',
  '2005-12-31',
  '2008-12-31',
  '2012-06-30',
  '2015-06-30',
  '2016-12-31',
]);

const utcLeapSecondDates = new Set(UTC_LEAP_SECOND_DATES);

const RFC3339_TIMESTAMP =
  /^(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])T((?:[01]\d|2[0-3])):([0-5]\d):([0-5]\d|60)(?:\.\d{1,9})?(Z|[+-](?:0\d|1\d|2[0-3]):[0-5]\d)$/;

export function rfc3339TimestampMilliseconds(value: unknown): number | null {
  if (!isStringValue(value)) return null;
  const match = RFC3339_TIMESTAMP.exec(value);

  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const second = Number(match[6]);
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  // The matched month is 01..12, so this index always selects a calendar month.
  const daysInMonth = [31, leapYear ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1]!;

  if (day > daysInMonth) return null;
  const leapSecond = second === 60;
  const normalized = leapSecond ? value.replace(':60', ':59') : value;
  const parsed = Date.parse(normalized);

  if (!Number.isFinite(parsed)) return null;

  if (leapSecond) {
    const utc = new Date(parsed);

    if (
      !utcLeapSecondDates.has(utc.toISOString().slice(0, 10)) ||
      utc.getUTCHours() !== 23 ||
      utc.getUTCMinutes() !== 59
    )
      return null;
  }

  return parsed + (leapSecond ? 1_000 : 0);
}

export function isStrictRfc3339Timestamp(value: unknown): value is string {
  return rfc3339TimestampMilliseconds(value) !== null;
}

type EvidenceTimes<T> = readonly [issued: T, approved: T, expires: T, verified: T];

function assertEvidenceTimes(times: EvidenceTimes<number | null>): asserts times is EvidenceTimes<number> {
  if (times.includes(null)) throw new Error('governed write evidence timestamps invalid');
}

function assertFresh(issuedAt: string, approvedAt: string, expiresAt: string, verifiedAt: string): void {
  const now = Date.now();

  const times: EvidenceTimes<number | null> = [
    rfc3339TimestampMilliseconds(issuedAt),
    rfc3339TimestampMilliseconds(approvedAt),
    rfc3339TimestampMilliseconds(expiresAt),
    rfc3339TimestampMilliseconds(verifiedAt),
  ];

  assertEvidenceTimes(times);
  reject([!Number.isSafeInteger(now)], 'governed write clock invalid');
  const [issued, approved, expires, verified] = times;
  const latest = now + 60_000;
  reject([issued > latest, approved > latest, verified > latest], 'governed write evidence is from the future');
  reject([approved < issued], 'approval evidence predates authorization receipt');
  reject([expires <= now, expires < approved, expires < verified], 'approval evidence is expired');
  reject([verified < approved], 'approval verification predates approval evidence');
  // Earlier ordering guards establish issued <= approved <= verified.
  reject([now - issued > 5 * 60_000], 'governed write evidence is stale');
}

export function validateGovernedWriteRequest(value: unknown): GovernedWriteRequest {
  const { image } = canonicalJsonImageWithNodeLimit(value, 0, MAX_CANONICAL_NODES);

  const validator = (governedWriteValidator ??= new Ajv2020({ allErrors: true }).compile<GovernedWriteRequest>(
    governedWriteSchemaSnapshot,
  ));

  if (!validator(image)) throw new Error('governed write request rejected: ' + errorText(validator.errors));

  const request = image;
  const authorization = request.authorization;

  const expectedHash = computeWriteOperationHash({
    operation: request.operation,
    payload: request.payload,
    principal: authorization.principal,
    role: authorization.role,
    tenant: authorization.tenant,
    project: authorization.project,
    resourceTenant: authorization.resourceTenant,
    resourceProject: authorization.resourceProject,
    registryHash: authorization.registry_hash,
  });

  reject(
    [authorization.operation_hash !== expectedHash, request.approval.operation_hash !== expectedHash],
    'authorization and approval are not bound to this operation',
  );
  reject(
    [authorization.tenant !== authorization.resourceTenant, authorization.project !== authorization.resourceProject],
    'authorization resource is outside the principal tenant/project scope',
  );
  reject(
    [request.approval.tenant !== authorization.tenant, request.approval.project !== authorization.project],
    'approval scope does not match authorization scope',
  );
  assertFresh(
    authorization.issued_at,
    request.approval.approved_at,
    request.approval.expires_at,
    request.approval.verified_at,
  );

  return freezeJsonValue(request);
}

export function validateGovernedWriteIntent(value: unknown): GovernedWriteIntent {
  const { image } = canonicalJsonImageWithNodeLimit(value, 0, MAX_CANONICAL_NODES);

  const validator = (governedWriteIntentValidator ??= new Ajv2020({ allErrors: true }).compile<GovernedWriteIntent>(
    governedWriteIntentSchemaSnapshot,
  ));

  if (!validator(image)) throw new Error(`governed write intent rejected: ${errorText(validator.errors)}`);

  const intent = image;
  reject(
    [!isStrictRfc3339Timestamp(intent.approval.approved_at), !isStrictRfc3339Timestamp(intent.approval.expires_at)],
    'governed write intent timestamps invalid',
  );

  return freezeJsonValue(intent);
}

export function buildGovernedWriteRequest(
  value: GovernedWriteIntent,
  authorization: AuthorizationReceipt,
  approval: VerifiedApprovalEvidence,
): GovernedWriteRequest {
  const intent = validateGovernedWriteIntent(value);

  const authorizationFields = [
    authorization.principal === intent.authorization.principal,
    authorization.role === intent.authorization.role,
    authorization.action === intent.authorization.action,
    authorization.tenant === intent.authorization.tenant,
    authorization.project === intent.authorization.project,
    authorization.resourceTenant === intent.authorization.resourceTenant,
    authorization.resourceProject === intent.authorization.resourceProject,
    authorization.registry_hash === intent.authorization.registryHash,
  ];

  reject([!authorizationFields.every(Boolean)], 'authorization receipt is not bound to the governed write intent');

  const approvalFields = [
    approval.decision === intent.approval.decision,
    approval.decision_id === intent.approval.decision_id,
    approval.approver === intent.approval.approver,
    approval.tenant === intent.approval.tenant,
    approval.project === intent.approval.project,
    approval.operation_hash === intent.approval.operation_hash,
    approval.approved_at === intent.approval.approved_at,
    approval.expires_at === intent.approval.expires_at,
  ];

  reject([!approvalFields.every(Boolean)], 'approval evidence is not bound to the governed write intent');

  return validateGovernedWriteRequest({
    operation: intent.operation,
    payload: intent.payload,
    authorization,
    approval,
  });
}

export function freezeJsonValue<T>(value: T, seen = new WeakSet<object>()): T {
  if (value === null || !isObjectValue(value) || seen.has(value)) return value;
  seen.add(value);

  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);

    if (descriptor !== undefined && Object.hasOwn(descriptor, 'value')) {
      const child: unknown = descriptor.value;
      freezeJsonValue(child, seen);
    }
  }

  Object.freeze(value);

  return value;
}

export function computeGovernedWriteRequestDigest(value: GovernedWriteRequest): string {
  const { ingress_token: _ingressToken, ...request } = value;

  return canonicalJsonDigest(request);
}

export function toAuthorizationReceipt(
  request: ProjectAuthorizationRequest,
  decisionId: string,
  issuedAt: string,
): AuthorizationReceipt | undefined {
  const operationHash = request.operationHash;

  if (!operationHash) return undefined;

  return {
    schema: 'AuthorizationReceipt/v1',
    source: 'cedar',
    decision: 'allow',
    decision_id: decisionId,
    principal: request.principal,
    role: request.role,
    action: request.action,
    tenant: request.tenant,
    project: request.project,
    resourceTenant: request.resourceTenant,
    resourceProject: request.resourceProject,
    registry_hash: request.registryHash,
    operation_hash: operationHash,
    issued_at: issuedAt,
  };
}
