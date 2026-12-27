import { serviceOperationLaunchCapabilityDigest } from '../../src/config/service-operation-launch-capability.js';
import { reconcileServiceOperationCustody } from '../../src/config/service-operation-custody.js';
import { expectReturned } from './expect-rejection.js';
import { openCustodyFixture } from './service-custody-fixture.js';
import { isFunctionValue, isObjectValue } from '../../src/contracts/predicate-primitives.ts';

const workspaceId = 'a'.repeat(64);
const requestDigest = 'b'.repeat(64);
const operationId = 'release-operation';
const capability = '11111111-1111-4111-8111-111111111111';
const otherCapability = '22222222-2222-4222-8222-222222222222';
const pid = 7312;

interface LegacyReleaseAdapter {
  reserveReleaseWorker(root: string, operation: string, launch: () => number): Promise<never>;
  claimReleaseWorker(root: string, operation: string, pid: number): Promise<never>;
}

type ServiceOperationProof = Awaited<ReturnType<Parameters<typeof reconcileServiceOperationCustody>[7]>>;

function withRuntimeField<Target extends object, Value>(target: Target, key: PropertyKey, value: Value): void {
  Object.defineProperty(target, key, { configurable: true, enumerable: true, value, writable: true });
}

function member<Target extends object, Key extends keyof Target>(target: Target, key: Key): Target[Key] {
  return target[key];
}

function isUnknownFunction(value: unknown): value is (...args: unknown[]) => void {
  return isFunctionValue(value);
}

function isLegacyReleaseAdapter(value: unknown): value is LegacyReleaseAdapter {
  return (
    isObjectValue(value) &&
    value !== null &&
    'reserveReleaseWorker' in value &&
    isFunctionValue(value.reserveReleaseWorker) &&
    'claimReleaseWorker' in value &&
    isFunctionValue(value.claimReleaseWorker)
  );
}

interface LaunchingImage {
  workspace_id: string;
  owner_kind: string;
  operation_id: string;
  request_digest: string;
  owner_token: string | null;
  revision: number;
  phase: string;
  evidence_digest: string | null;
  launch_pid: number | null;
  handoff_digest: string | null;
  handoff_from_kind: string | null;
  handoff_from_phase: string | null;
  handoff_from_request_digest: string | null;
  handoff_from_revision: number | null;
  handoff_from_evidence_digest: string | null;
}

function launchingRow(overrides: Partial<LaunchingImage> = {}): LaunchingImage {
  return {
    workspace_id: workspaceId,
    owner_kind: 'release-pack-worker',
    operation_id: operationId,
    request_digest: requestDigest,
    owner_token: expectReturned(() => serviceOperationLaunchCapabilityDigest(capability)),
    revision: 2,
    phase: 'launching',
    evidence_digest: 'c'.repeat(64),
    launch_pid: pid,
    handoff_digest: null,
    handoff_from_kind: null,
    handoff_from_phase: null,
    handoff_from_request_digest: null,
    handoff_from_revision: null,
    handoff_from_evidence_digest: null,
    ...overrides,
  };
}

function retainExpectedUnknownFixture(root: string, reason: string): void {
  console.error('SERVICE_CUSTODY_EXPECTED_UNKNOWN_FIXTURE_RETAINED', {
    root,
    reason,
    externalProcessStarted: false,
  });
}

type LaunchFixture = ReturnType<typeof openCustodyFixture>;

export {
  type LaunchFixture,
  retainExpectedUnknownFixture,
  operationId,
  requestDigest,
  type LaunchingImage,
  workspaceId,
  pid,
  capability,
  otherCapability,
  launchingRow,
  withRuntimeField,
  type ServiceOperationProof,
  member,
  isUnknownFunction,
  isLegacyReleaseAdapter,
};
