import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import {
  closeServiceOperationCustody,
  closeServiceOperationCustodyHandle,
  closeServiceOperationDatabase,
  handoffServiceOperationCustody,
  openServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
  recordServiceOperationLaunchPid,
  reserveServiceOperationLaunch,
  reconcileServiceOperationCustody,
  claimReservedServiceOperationLaunch,
} from '../../src/config/service-operation-custody.js';
import { expectReturned, expectRejection } from './expect-rejection.js';
import { type ServiceCustodyFixture } from './service-custody-fixture.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.js';

export const requestDigest = 'b'.repeat(64);
export const retargetDigest = 'd'.repeat(64);
export const evidenceDigest = 'e'.repeat(64);
const terminalDigest = 'f'.repeat(64);
export const handoffDigest = '9'.repeat(64);
export const operationId = 'handoff-operation';
const launchPid = 7312;

export type HandoffVerifier = Parameters<typeof handoffServiceOperationCustody>[7];

export type Route = 'handoff' | 'reconciliation';

export type Row = Awaited<ReturnType<typeof handoffServiceOperationCustody>>;

export function cleanup(primary: { error: unknown } | undefined, ...actions: (() => void)[]) {
  completeOwnedCleanup(
    actions.map((action) => () => {
      action();

      return undefined;
    }),
    primary,
  );
}

export function reopen({ root, relative, workspaceId }: ServiceCustodyFixture) {
  return expectReturned(() => openServiceOperationDatabase(root, relative, workspaceId));
}

export function read({ workspaceId }: ServiceCustodyFixture, database: Database) {
  return expectReturned(() => readServiceOperationCustodyForOperation(database, workspaceId, operationId));
}

export function reserve(
  { database, workspaceId }: ServiceCustodyFixture,
  digest = evidenceDigest,
  kind: 'release-pack-worker' | 'release-worker' = 'release-pack-worker',
) {
  return expectReturned(() =>
    reserveServiceOperationLaunch(database, workspaceId, kind, operationId, requestDigest, digest),
  );
}

export function handoff(
  { root, relative, workspaceId }: ServiceCustodyFixture,
  source: Database,
  verify: HandoffVerifier = preparedReceipt,
  prior = requestDigest,
  request = retargetDigest,
) {
  return handoffServiceOperationCustody(source, root, relative, workspaceId, operationId, prior, request, verify);
}

export function reconcile(
  { root, relative, workspaceId }: ServiceCustodyFixture,
  source: Database,
  verify: Parameters<typeof reconcileServiceOperationCustody>[7],
) {
  return reconcileServiceOperationCustody(
    source,
    root,
    relative,
    workspaceId,
    'release-pack-worker',
    operationId,
    requestDigest,
    verify,
  );
}

export function prepare(fixture: ServiceCustodyFixture, route: Route, source: Database, entered: () => void) {
  if (route === 'handoff')
    return handoff(fixture, source, async (prior) => {
      entered();

      return preparedReceipt(prior);
    });

  return reconcile(fixture, source, () => {
    entered();

    return { phase: 'prepared', evidence_digest: evidenceDigest };
  });
}

export function sourceFor(fixture: ServiceCustodyFixture, route: Route) {
  if (route === 'handoff') {
    finishOperation(fixture, 'release-pack-worker');

    return reopen(fixture);
  }

  reserve(fixture);

  return fixture.database;
}

export function finishOperation(fixture: ServiceCustodyFixture, kind: 'release-pack-worker' | 'release-worker') {
  const reservation = reserve(fixture, evidenceDigest, kind);
  expectReturned(() =>
    recordServiceOperationLaunchPid(
      fixture.database,
      fixture.workspaceId,
      kind,
      operationId,
      requestDigest,
      reservation.revision,
      launchPid,
      reservation.child_capability,
    ),
  );

  const handle = expectReturned(() =>
    claimReservedServiceOperationLaunch(
      fixture.database,
      fixture.workspaceId,
      kind,
      operationId,
      requestDigest,
      launchPid,
      reservation.child_capability,
    ),
  );

  expectReturned(() => closeServiceOperationCustody(handle, 'terminal', terminalDigest));

  const terminal = read(fixture, fixture.database);

  expectReturned(() => closeServiceOperationCustodyHandle(handle));

  if (!terminal) throw new Error('Terminal operation custody row disappeared.');

  return terminal;
}

export function expectHandoffLineage(
  result: Awaited<ReturnType<typeof handoffServiceOperationCustody>>,
  prior: Awaited<ReturnType<typeof handoffServiceOperationCustody>>,
): void {
  expect(result).not.toBeNull();
  expect(result).toBeTypeOf('object');
  expect(prior).not.toBeNull();
  expect(prior).toBeTypeOf('object');
  expect(result.workspace_id).toBeTypeOf('string');
  expect(result.owner_kind).toBeTypeOf('string');
  expect(result.operation_id).toBeTypeOf('string');
  expect(result.request_digest).toBeTypeOf('string');
  expect(result.revision).toBeTypeOf('number');
  expect(result.phase).toBeTypeOf('string');
  expect(result.owner_kind).toBe('release-worker');
  expect(result.operation_id).toBe(prior.operation_id);
  expect(result.request_digest).toBe(retargetDigest);
  expect(result.owner_token).toBeNull();
  expect(result.revision).toBe(prior.revision + 1);
  expect(result.phase).toBe('prepared');
  expect(result.evidence_digest).toBe(evidenceDigest);
  expect(result.handoff_digest).toBe(handoffDigest);
  expect(result.handoff_from_kind).toBe('release-pack-worker');
  expect(result.handoff_from_phase).toBe('terminal');
  expect(result.handoff_from_request_digest).toBe(prior.request_digest);
  expect(result.handoff_from_revision).toBe(prior.revision);
  expect(result.handoff_from_evidence_digest).toBe(prior.evidence_digest);
}

export async function expectHandoffFailure(
  fixture: ServiceCustodyFixture,
  prior: Awaited<ReturnType<typeof handoffServiceOperationCustody>>,
  verifier: HandoffVerifier,
  message: string | RegExp,
  priorRequest = requestDigest,
  request = retargetDigest,
) {
  await expectRejection(handoff(fixture, reopen(fixture), verifier, priorRequest, request), message);

  return persisted(fixture, prior.operation_id);
}

export function persisted(fixture: ServiceCustodyFixture, id = operationId) {
  const reader = reopen(fixture);

  try {
    return expectReturned(() => readServiceOperationCustodyForOperation(reader, fixture.workspaceId, id));
  } finally {
    closeServiceOperationDatabase(reader);
  }
}

export const preparedReceipt: HandoffVerifier = async () => ({
  phase: 'prepared',
  evidence_digest: evidenceDigest,
  handoff_digest: handoffDigest,
});
