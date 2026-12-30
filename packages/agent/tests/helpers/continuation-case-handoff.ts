import { invokeUntrusted } from './untrusted-call.ts';
import { coordinationLedgerDigest, coordinationLedgerJson } from '../../src/contracts/envelopes.ts';
import { bindConfiguredFrontierCurrentRuntimeEndpoint } from './configured-frontier-host-fixture.ts';
import { expect, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runRuntimeCodeRebind } from '../../bin/runtime-code-rebind.ts';
import type { CoordinationLedger, WorkState } from '../../src/host-state.ts';
import type { SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge.ts';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import * as runtimeConfigModule from '../../src/config/runtime-config.ts';
import { assertAdmittedRuntimeCodeCurrent } from '../../src/orchestration/admitted-session-execution.ts';
import * as continuationProjection from '../../src/orchestration/delivered-work-continuation.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  continuationFixture,
  continuationRequestFor,
  fixtureContinuationPlan,
  fixtureWorkspace,
  requestFixture,
  continuationFixtureConfig,
  runtimeRoot,
  trackContinuationFixtureRoot,
} from './delivered-work-continuation-fixture.ts';
import {
  projectHistoricalTerminalReviewAction,
  validateClosedConfigTransitionProof,
  validateDeliveredWorkContinuationAuthorization,
  validateDeliveredWorkContinuationRequest,
} from '../../src/orchestration/delivered-work-continuation.ts';
import { applyDeliveredWorkContinuationPlan } from '../../bin/runtime-code-rebind.ts';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';
import { requireFixtureValue, requireFixtureTextColumn } from './continuation-case-checks.ts';

/** Construct parser-contract fixture data only; these values are not native delivery or acceptance evidence. */

type ContinuationCaseFixture = Awaited<ReturnType<typeof continuationFixture>>;

type RuntimeEndpoint = ReturnType<typeof bindConfiguredFrontierCurrentRuntimeEndpoint>;

function expectVerifiedEndpointSchema(
  f: ContinuationCaseFixture,
  root: string,
  { access, request, sourceTransition }: RuntimeEndpoint,
) {
  const verifiedReader = access.readVerifiedCaptureBytes;

  if (!verifiedReader) throw new Error('Configured continuation requires the native verified package-byte reader');
  const schemaTarget = 'schemas/agent-runtime-config.v1.schema.json';
  let rawSchemaReads = 0;
  const verifiedSchemaReads: Buffer[] = [];

  const accessSpy = spyOn(runtimeConfigModule, 'runtimePackageAccess').mockImplementation(() => ({
    ...access,
    readBytes(target: string, label: string): Buffer {
      if (target === schemaTarget) rawSchemaReads += 1;

      return access.readBytes.call(access, target, label);
    },
    readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
      const bytes = verifiedReader.call(access, target, label, maxBytes);

      if (target === schemaTarget) verifiedSchemaReads.push(Buffer.from(bytes));

      return bytes;
    },
  }));

  try {
    expect(assertAdmittedRuntimeCodeCurrent(root, f.store, f.identity).native_session_handle).toBe(
      request.nativeSessionHandle,
    );
  } finally {
    accessSpy.mockRestore();
  }

  expect(rawSchemaReads).toBe(0);
  // The endpoint check and the full package snapshot each capture this file.
  expect(verifiedSchemaReads).toHaveLength(2);
  const capturedSchema = verifiedSchemaReads[0];

  if (!capturedSchema) throw new Error('Configured continuation did not capture its current package schema');
  expect(verifiedSchemaReads[1]).toEqual(capturedSchema);
  const persistedWork = f.store.readWorkSessionSnapshot(f.identity).host.work;

  if (!persistedWork) throw new Error('Configured continuation Host work is missing after admission');
  const capturedSchemaDigest = createHash('sha256').update(capturedSchema).digest('hex');
  expect(capturedSchemaDigest).toBe(persistedWork.binding.schema_digest);
  expect(capturedSchemaDigest).toBe(persistedWork.lifecycle.config_binding.schema_digest);
  expect(capturedSchemaDigest).toBe(request.targetSchemaDigest);
  expect(capturedSchemaDigest).toBe(sourceTransition.transition.target_schema_digest);
}

const bindCapture = () => {
  const request = requestFixture(),
    validated = validateDeliveredWorkContinuationRequest(request);

  expect(validateClosedConfigTransitionProof(request.sourceTransition).baseline_config_digest).toBe(
    request.priorConfigDigest,
  );
  expect(validated.action).toEqual(request.action);
  // The action validator is also a public ingress independent of the complete
  // request. Keep its direct normalization and fail-closed shape/binding proof.
  expect(continuationProjection.validateDeliveredWorkContinuationAction(request.action)).toEqual(validated.action);

  for (const nonobject of [null, [], 0])
    expect(() => continuationProjection.validateDeliveredWorkContinuationAction(nonobject)).toThrow(
      /next action must be an object/,
    );
  expect(() =>
    continuationProjection.validateDeliveredWorkContinuationAction({ ...request.action, unexpected: true }),
  ).toThrow(/action fields are invalid/);
  expect(() =>
    continuationProjection.validateDeliveredWorkContinuationAction({ ...request.action, run_id: 'foreign-run' }),
  ).toThrow(/action binding is invalid/);

  const authorization = {
    schema: 'VidaDeliveredWorkContinuationAuthorization/v1',
    request_digest: canonicalJsonDigest(validated),
    principal: 'vida-agent-delivered-work-continuation',
    transition_digest: validated.sourceTransition.transition_digest,
    action_digest: canonicalJsonDigest(validated.action),
  } as const satisfies Parameters<typeof validateDeliveredWorkContinuationAuthorization>[0];

  expect(
    validateDeliveredWorkContinuationAuthorization(authorization, validated, 'vida-agent-delivered-work-continuation'),
  ).toEqual(authorization);

  const wrongBaseline = {
    ...request,
    sourceTransition: { ...request.sourceTransition, baseline_config_digest: 'e'.repeat(64) },
  };

  expect(() => invokeUntrusted(validateDeliveredWorkContinuationRequest, [wrongBaseline])).toThrow();

  const wrongSource = {
    ...request,
    action: { ...request.action, source_scope_digest: 'f'.repeat(64) },
  };

  expect(() => invokeUntrusted(validateDeliveredWorkContinuationRequest, [wrongSource])).toThrow();

  const historical = projectHistoricalTerminalReviewAction({
    workflowId: 'implementation_change',
    sourceScopeDigest: request.currentSourceScope.digest,
    targetConfigDigest: request.targetConfigDigest,
    capture: {
      action_id: '1'.repeat(64),
      issue_id: 'original-terminal-issue',
      receipt_digest: '2'.repeat(64),
      body_sha256: '3'.repeat(64),
      body_ref: '.tmp/captured-body.json',
    },
    originalRequestPointer: request.originalRequestPointer,
    request: {
      ...request.action.request,
      action_id: '4'.repeat(64),
      assignment_index: 0,
      role: 'correctness-validator',
      config_digest: request.targetConfigDigest,
      bindings_manifest_ref: '5'.repeat(64),
    },
  });

  expect(historical.kind).toBe('historical_terminal_review');
  expect(continuationProjection.validateDeliveredWorkContinuationAction(historical)).toEqual(historical);
  expect(historical.request.stage_id).toBe('validate_parallel');
  expect(historical.request.role).toBe('correctness-validator');

  const pointerMismatch = {
    ...request,
    action: historical,
    originalRequestPointer: 'WORK.md#different-request',
  };

  expect(() => validateDeliveredWorkContinuationRequest(pointerMismatch)).toThrow(/action binding is invalid/);
};

const runtimeEntry = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-delivered-continuation-cli-'));
  trackContinuationFixtureRoot(root);

  const args = [
    '--kind',
    'runtime-code',
    '--mode',
    'plan',
    '--project-root',
    root,
    '--repair-id',
    'continuation-plan-20261007',
    '--actor',
    'test-owner',
    '--timestamp',
    '2026-10-07T00:00:00.000Z',
    '--projects',
    'agent',
    '--work-id',
    'audit-36-core-20261001',
    '--attempt',
    '1',
    '--action-id',
    '4'.repeat(64),
    '--issue-id',
    'original-terminal-issue',
    '--native-handle',
    'original-thread',
    '--forward-operation-id',
    'forward-20261007',
    '--owner-no-call-ref',
    'WORK.md#accepted-request',
    '--basis',
    'delivered-config-continuation',
  ];

  await Promise.resolve(expect(runRuntimeCodeRebind(args)).rejects.toThrow(/missing or unexpected arguments/));
  const completeArgs = [...args, '--source-transition-id', 'p0-delivered-config-local-20261006'];
  let message = '';

  try {
    await runRuntimeCodeRebind(completeArgs);
  } catch (error) {
    if (!(error instanceof Error))
      throw new Error('Runtime rebind failed with a non-Error fixture value', { cause: error });
    message = error.message;
  }

  expect(message.length).toBeGreaterThan(0);
  expect(message).not.toMatch(/missing or unexpected arguments/);
};

function applyFixtureContinuation(
  f: ContinuationCaseFixture,
  plan: ReturnType<typeof fixtureContinuationPlan>,
  rebuildPlan = async () => plan,
) {
  return applyDeliveredWorkContinuationPlan({
    database: f.db,
    root: f.root,
    workspaceId: fixtureWorkspace,
    plan,
    rebuildPlan,
  });
}

function readContinuationJournalRow(f: ContinuationCaseFixture) {
  return f.db
    .query(
      'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
    )
    .get(fixtureWorkspace, f.identity.work_id, 1);
}

function expectContinuationUnchanged(f: ContinuationCaseFixture) {
  const before = f.store.readHostStateSnapshot(f.identity);
  const journal = readContinuationJournalRow(f);

  return () => {
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(readContinuationJournalRow(f)).toEqual(journal);
  };
}

function readContinuationLookup(f: ContinuationCaseFixture, label: string) {
  return requireFixtureValue(f.store.readDeliveredWorkContinuation(f.identity, 1), label);
}

export async function continueAfterEarlierRelease(expectedDenial: RegExp) {
  const f = await continuationFixture({ earlierRelease: true });
  const { snapshot } = await applyFixtureContinuation(f, fixtureContinuationPlan(continuationRequestFor(f)));
  const ledger = requireFixtureValue(snapshot.ledger, 'continued ledger');

  const released = requireFixtureValue(
    ledger.tickets.find((ticket) => ticket.ticket_id === 'ticket-original'),
    'captured ticket',
  );

  const successor = requireFixtureValue(ledger.tickets.at(-1), 'continued ticket');
  expect(snapshot.work?.lease?.ticket_id).toBe(successor.ticket_id);
  expect(successor.contour_keys).toEqual(released.contour_keys);
  expect(f.store.readDeliveredWorkContinuation(f.identity, 1)?.action_status).toBe('unissued');

  const drifted = {
    ...ledger,
    revision: ledger.revision + 1,
    tickets: ledger.tickets.map((ticket) =>
      ticket.ticket_id === successor.ticket_id ? { ...ticket, contour_keys: ['task:' + f.identity.work_id] } : ticket,
    ),
  };

  f.db
    .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger'")
    .run(drifted.revision, coordinationLedgerJson(drifted), coordinationLedgerDigest(drifted), fixtureWorkspace);
  expect(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).toThrow(expectedDenial);
}

const bridgeCapture = async () => {
  const f = await continuationFixture();

  const request = continuationRequestFor(f),
    beforeJournal = requireFixtureValue(
      f.store.readWorkSessionJournal(f.identity),
      'before continuation journal',
    ).state,
    plan = fixtureContinuationPlan(request),
    result = await applyFixtureContinuation(f, plan),
    after = result.snapshot,
    afterJournalRow = readContinuationJournalRow(f);

  if (!isPlainRecord(afterJournalRow)) throw new Error('Fixture journal query returned no row');

  const afterJournal = {
    revision: afterJournalRow.revision,
    payload: requireFixtureTextColumn(afterJournalRow, 'payload'),
    digest: requireFixtureTextColumn(afterJournalRow, 'digest'),
  };

  if (!isNumberValue(afterJournal.revision)) throw new Error('Fixture journal revision is not numeric');
  const nextJournal = requireFixtureValue(f.store.readWorkSessionJournal(f.identity), 'continued journal').state;

  const afterWork = requireFixtureValue(after.work, 'continued work'),
    afterLease = requireFixtureValue(afterWork.lease, 'continued work lease'),
    afterLedger = requireFixtureValue(after.ledger, 'continued coordination ledger');

  expect(result.status).toBe('continued');

  expect(result.action).toEqual(request.action);
  expect(afterWork.binding).toMatchObject({
    config_digest: request.targetConfigDigest,
    work_source_revision: request.currentSourceScope.digest,
    runtime_source_revision: request.targetRuntimeCodeDigest,
    runtime_code_digest: request.targetRuntimeCodeDigest,
    schema_digest: request.targetSchemaDigest,
  });
  expect(afterWork.binding.lifecycle_work_id).toBe(f.identity.work_id);
  expect(afterWork.execution.run_id).toBe('run-fixture');
  expect(afterWork.execution.status).toBe('active');
  expect(afterLease.thread_id).toBe('fixture-thread');
  expect(afterWork.lifecycle.phase).toBe('INTAKE');
  expect(afterWork.lifecycle.next_action).toContain('body remains unaccepted');
  expect(result.receipt.rights_granted).toBe(false);
  expect(result.receipt.accepted_result).toBe(false);
  expect(result.receipt.runtime_acceptance).toBe(false);
  expect(result.receipt.prior_work.binding.config_digest).toBe(request.priorConfigDigest);
  expect(result.receipt.prior_work.binding.work_source_revision).toBe(f.originalSource.digest);
  expect(result.receipt.prior_journal).toEqual(beforeJournal);
  expect(result.receipt.historical_capture).toEqual(f.capture);
  expect(nextJournal.source_scope).toEqual(request.currentSourceScope);
  expect(nextJournal.completed).toEqual([
    { step_id: requireFixtureValue(beforeJournal.step_id, 'prior journal step id'), items: beforeJournal.items },
  ]);
  expect(nextJournal.items).toEqual([{ request: request.action.request, issue_id: null, observation: null }]);
  expect(afterJournal.revision).toBe(request.expectedJournal.revision + 1);
  expect(afterJournal.digest).toBe(canonicalJsonDigest(nextJournal));
  const finalTicket = requireFixtureValue(afterLedger.tickets.at(-1), 'continued final ticket');
  expect(finalTicket.exclusive_resources).toEqual(['execution:' + f.identity.work_id]);
  expect(finalTicket.source_revision).toBe(request.currentSourceScope.digest);

  const lookup = readContinuationLookup(f, 'continued frontier lookup');

  const lookupSnapshot = lookup.snapshot,
    lookupJournal = requireFixtureValue(lookup.journal, 'continued frontier journal'),
    lookupItem = requireFixtureValue(lookup.item, 'continued frontier item'),
    lookupLedger = requireFixtureValue(lookupSnapshot.ledger, 'continued lookup ledger');

  expect(lookup.action_status).toBe('unissued');
  expect(lookup.receipt).toEqual(result.receipt);

  for (const value of [
    lookup,
    lookup.receipt,
    lookup.snapshot,
    lookupJournal,
    lookupJournal.state,
    lookupItem,
    lookup.items,
    lookup.item_statuses,
    lookupItem.request,
    requireFixtureValue(lookupLedger.tickets[0], 'continued lookup ticket').exclusive_resources,
  ])
    expect(Object.isFrozen(value)).toBe(true);
  expect(requireFixtureValue(lookupSnapshot.work, 'continued lookup work').binding).toEqual(
    result.receipt.successor_binding,
  );
  expect(lookupJournal.version).toEqual({ revision: afterJournal.revision, digest: afterJournal.digest });
  expect(lookupItem).toEqual(requireFixtureValue(nextJournal.items[0], 'continued journal item'));

  const replay: unknown = await applyFixtureContinuation(f, plan);

  if (!isPlainRecord(replay)) throw new Error('Continuation replay returned no result record');
  expect(replay.status).toBe('already_continued');
  expect(replay.action).toBeNull();
  expect(replay.snapshot).toEqual(after);
};

const readReview = async () => {
  const f = await continuationFixture();

  const request = continuationRequestFor(f),
    plan = fixtureContinuationPlan(request);

  await applyFixtureContinuation(f, plan);

  const ledger = new MastraSessionLedger(f.db, fixtureWorkspace, continuationFixtureConfig(), runtimeRoot, f.store),
    beforeIssue = requireFixtureValue(ledger.resume(f.identity.work_id, 1), 'continuation journal before issue'),
    issued = ledger.issueWave(f.identity.work_id, 1, beforeIssue.version),
    issuedItem = requireFixtureValue(issued.state.items[0], 'issued continuation item'),
    firstLookup = readContinuationLookup(f, 'first continuation lookup'),
    retryLookup = readContinuationLookup(f, 'retry continuation lookup');

  expect(issuedItem.request).toEqual(request.action.request);
  expect(firstLookup.action_status).toBe('issued');
  expect(firstLookup.item.issue_id).toBe(issuedItem.issue_id);
  expect(retryLookup.item.issue_id).toBe(issuedItem.issue_id);
  expect(retryLookup.journal.version).toEqual(issued.version);
  expect(retryLookup.receipt.accepted_result).toBe(false);

  const summary = 'Current read-only review completed; captured synthesis remains unaccepted.',
    observation: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: request.action.request.action_id,
      issue_id: requireFixtureValue(issuedItem.issue_id, 'issued continuation item issue id'),
      agent_id: 'fixture:correctness-validator',
      tool_call_ref: 'fixture:review-call',
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['fixture:review-evidence'],
    },
    reported = ledger.report(f.identity.work_id, 1, issued.version, observation, request.currentSourceScope),
    retryReport = ledger.report(f.identity.work_id, 1, issued.version, observation, request.currentSourceScope),
    reportedLookup = readContinuationLookup(f, 'reported continuation lookup');

  expect(requireFixtureValue(reported.state.items[0], 'reported continuation item').observation).toEqual(observation);
  expect(retryReport.version).toEqual(reported.version);
  expect(reportedLookup.action_status).toBe('reported');
  expect(reportedLookup.item.observation).toEqual(observation);
  expect(reportedLookup.receipt.runtime_acceptance).toBe(false);
  expect(reportedLookup.receipt.accepted_result).toBe(false);
  expect(() =>
    ledger.report(
      f.identity.work_id,
      1,
      issued.version,
      { ...observation, summary: 'different' },
      request.currentSourceScope,
    ),
  ).toThrow(/retry differs/);
};

const refuseRebuild = async () => {
  const f = await continuationFixture();

  const request = continuationRequestFor(f),
    checkUnchanged = expectContinuationUnchanged(f),
    plan = fixtureContinuationPlan(request);

  await Promise.resolve(
    expect(applyFixtureContinuation(f, plan, async () => ({ ...plan, digest: 'f'.repeat(64) }))).rejects.toThrow(
      /plan, owner CAS or current Source proof changed/,
    ),
  );
  checkUnchanged();
};

const refuseCas = async () => {
  const f = await continuationFixture();

  const request = continuationRequestFor(f),
    before = f.store.readHostStateSnapshot(f.identity),
    beforeWork = requireFixtureValue(before.work, 'CAS baseline work'),
    beforeLedger = requireFixtureValue(before.ledger, 'CAS baseline ledger'),
    nextWork: WorkState = {
      ...beforeWork,
      revision: beforeWork.revision + 1,
      lifecycle: { ...beforeWork.lifecycle, revision: beforeWork.revision + 1 },
    },
    nextLedger: CoordinationLedger = { ...beforeLedger, revision: beforeLedger.revision + 1 };

  f.store.compareAndSwapHostState({
    expectedWork: requireFixtureValue(before.workVersion, 'CAS baseline work version'),
    expectedLedger: requireFixtureValue(before.ledgerVersion, 'CAS baseline ledger version'),
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    nextWork,
    nextLedger,
  });

  const checkUnchanged = expectContinuationUnchanged(f);

  await Promise.resolve(expect(f.store.continueDeliveredWork(request)).rejects.toThrow());
  checkUnchanged();
};

const refuseFifo = async () => {
  const f = await continuationFixture({ queued: true });

  const request = continuationRequestFor(f),
    checkUnchanged = expectContinuationUnchanged(f);

  await Promise.resolve(expect(f.store.continueDeliveredWork(request)).rejects.toThrow(/FIFO/));
  checkUnchanged();
};

export {
  bindCapture,
  runtimeEntry,
  bridgeCapture,
  readReview,
  refuseRebuild,
  refuseCas,
  refuseFifo,
  expectVerifiedEndpointSchema,
};
