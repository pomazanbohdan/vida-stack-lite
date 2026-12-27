import { seedFrontierHostFixture } from './configured-frontier-host-fixture.ts';
import { prewriterProjectionFixture, configuredFrontierRepairFixture } from './configured-frontier-fixture.ts';
import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import * as continuationProjection from '../../src/orchestration/delivered-work-continuation.ts';
import {
  continuationFixture,
  continuationRequestFor,
  continuationFixtureConfig,
} from './delivered-work-continuation-fixture.ts';
import { projectConfiguredFrontierContinuationAction } from '../../src/orchestration/delivered-work-continuation.ts';
import { validateConfiguredFrontierRepairReceipt } from '../../bin/repair-delivered-work-continuation.ts';
import { invokeUntrusted } from './envelopes-boundary-fixture.ts';
import { requireFixtureValue } from './continuation-case-checks.ts';
import { captureBridgeState } from './continuation-case-bridge.ts';

const configuredProjection = () => {
  const { engine, journal, source, oldRequest } = prewriterProjectionFixture();
  const targetConfigDigest = runtimeConfigDigest(continuationFixtureConfig());

  const project = <T>(input: T) => invokeUntrusted(projectConfiguredFrontierContinuationAction, [input]);
  // Positive control: the exact wholly-unissued developer frontier projects.

  expect(project({ engine, journal, targetConfigDigest, currentSourceScope: source })).toMatchObject({
    kind: 'configured_frontier',
    request: oldRequest,
  });
  const item = requireFixtureValue(journal.items[0], 'A1 fixture journal item');

  const prefixObservation = requireFixtureValue(
    requireFixtureValue(journal.completed[0], 'A1 fixture completed wave').items[0]?.observation,
    'A1 fixture prefix observation',
  );

  const issuedJournal = {
    ...journal,
    items: journal.items.map((entry) => ({ ...entry, issue_id: '22222222-2222-4222-8222-222222222222' })),
  };

  const observedJournal = {
    ...journal,
    items: journal.items.map((entry) => ({
      ...entry,
      observation: {
        ...structuredClone(prefixObservation),
        action_id: oldRequest.action_id,
        issue_id: '22222222-2222-4222-8222-222222222222',
        status: 'reported_complete' as const,
      },
    })),
  };

  const failedJournal = {
    ...journal,
    items: journal.items.map((entry) => ({
      ...entry,
      observation: {
        ...structuredClone(prefixObservation),
        action_id: oldRequest.action_id,
        issue_id: '22222222-2222-4222-8222-222222222222',
        status: 'reported_failed' as const,
      },
    })),
  };

  const reservedJournal = {
    ...journal,
    items: journal.items.map((entry) => ({ ...entry, host_reservation: { issued: true } })),
  };

  const mixedJournal = {
    ...journal,
    items: [item, { ...item, issue_id: '33333333-3333-4333-8333-333333333333' }],
  };

  const multiEngine = { ...engine, requests: [oldRequest, { ...oldRequest, action_id: '9'.repeat(64) }] };

  const multiJournal = {
    ...journal,
    items: [item, { request: { ...oldRequest, action_id: '9'.repeat(64) }, issue_id: null, observation: null }],
  };

  const unknownEngine = { ...engine, status: 'unknown' as const };

  const cases: ReadonlyArray<readonly [string, unknown]> = [
    ['U-2 issued', { engine, journal: issuedJournal, targetConfigDigest, currentSourceScope: source }],
    ['U-2 observed', { engine, journal: observedJournal, targetConfigDigest, currentSourceScope: source }],
    ['U-2 reserved', { engine, journal: reservedJournal, targetConfigDigest, currentSourceScope: source }],
    ['U-5 failed', { engine, journal: failedJournal, targetConfigDigest, currentSourceScope: source }],
    ['U-4 mixed', { engine, journal: mixedJournal, targetConfigDigest, currentSourceScope: source }],
    [
      'U-7 multi-request',
      { engine: multiEngine, journal: multiJournal, targetConfigDigest, currentSourceScope: source },
    ],
    ['U-3a unknown-status', { engine: unknownEngine, journal, targetConfigDigest, currentSourceScope: source }],
  ];

  for (const [label, input] of cases) {
    const before = structuredClone(input);
    expect(() => project(input), label).toThrow();
    expect(input, label).toEqual(before);
  }

  expect({ engine, journal }).toEqual(structuredClone({ engine, journal }));
};

const correctiveInput = () => {
  const { binding, journal } = prewriterProjectionFixture();

  const correctiveJournal = {
    ...structuredClone(journal),
    corrective_execution: { schema: 'CorrectiveExecution/v1' },
  };

  const changed = { ...binding, journal: correctiveJournal };
  const beforeEngine = structuredClone(changed.engine);
  const beforeJournal = structuredClone(changed.journal);
  expect(() =>
    invokeUntrusted(continuationProjection.projectConfiguredPrewriterContinuationRequests, [changed]),
  ).toThrow(/current prewriter context or original journal differs/);
  expect(changed.engine).toEqual(beforeEngine);
  expect(changed.journal).toEqual(beforeJournal);
};

const characterization = () => {
  const { binding, engine, journal, source, developerIndex } = prewriterProjectionFixture();
  const stepId = 'wave-' + developerIndex;
  const frontierEngine = { ...structuredClone(engine), step_id: stepId };
  const frontierJournal = { ...structuredClone(journal), step_id: stepId };
  // Characterization under confirmed D-11(a) (WORK.md:54): the configured
  // planner's projection face returns ready for this input; only the
  // apply-time prewriter projection denies it. Not a permanent expectation
  // independent of confirmed D-11(a).
  expect(
    projectConfiguredFrontierContinuationAction({
      engine: frontierEngine,
      journal: frontierJournal,
      targetConfigDigest: runtimeConfigDigest(continuationFixtureConfig()),
      currentSourceScope: source,
    }),
  ).toMatchObject({ kind: 'configured_frontier' });
  const changedBinding = { ...binding, engine: frontierEngine, journal: frontierJournal };
  const beforeEngine = structuredClone(changedBinding.engine);
  const beforeJournal = structuredClone(changedBinding.journal);
  let message = '';

  try {
    continuationProjection.projectConfiguredPrewriterContinuationRequests(changedBinding);
  } catch (error) {
    message = error instanceof Error ? error.message : String(error);
  }

  expect(message).toContain('current prewriter does not replace the exact unissued developer wave');
  expect(message).toContain('denied without any CAS write');
  expect(message).toContain(
    'correct the current configuration to insert exactly one review_source_prewrite wave ahead of the developer',
  );
  expect(message).toContain('planner inspect is not presented as the diagnosis for this denial');
  expect(message).not.toContain('continuation_ready');
  expect(changedBinding.engine).toEqual(beforeEngine);
  expect(changedBinding.journal).toEqual(beforeJournal);
};

const missingReceipt = () => {
  const input = configuredFrontierRepairFixture(true);
  const { receipt } = input;
  expect(validateConfiguredFrontierRepairReceipt(input).branch).toBe('configured_frontier');
  const snapshotBefore = structuredClone(receipt.frontier_snapshot);
  const { frontier_snapshot: _droppedSnapshot, ...receiptWithoutSnapshot } = receipt;
  const missing = { ...input, receipt: receiptWithoutSnapshot };
  expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [missing])).toThrow(
    /immutable snapshot is malformed/,
  );

  const corrupt = {
    ...input,
    receipt: {
      ...receipt,
      frontier_snapshot: {
        ...receipt.frontier_snapshot,
        snapshot_bytes_base64: Buffer.from('changed').toString('base64'),
      },
    },
  };

  expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [corrupt])).toThrow(
    /snapshot bytes or checksum differs/,
  );
  expect(receipt.frontier_snapshot).toEqual(snapshotBefore);
};

const missingBinding = async () => {
  const input = configuredFrontierRepairFixture(true);
  const f = await continuationFixture({ identity: input.receipt.request.identity });
  seedFrontierHostFixture(f, input);
  const { frontier_snapshot: _droppedSnapshot, ...receiptWithoutSnapshot } = input.receipt;
  const payload = canonicalJson(receiptWithoutSnapshot);
  const digest = createHash('sha256').update(payload).digest('hex');
  f.db
    .query(
      'UPDATE agent_host_delivered_work_continuation SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .run(payload, digest, f.workspaceId, f.identity.work_id);
  expect(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).toThrow(
    /configured-frontier history snapshot is missing; referred to the delivered-work-continuation repair route \(reconcile-artifacts --kind delivered-work-continuation\)/,
  );
};

const hostCreation = async () => {
  const f = await continuationFixture();
  const request = continuationRequestFor(f);
  const expectStableState = captureBridgeState(f);

  const expectUnchanged = () => {
    expectStableState();
    expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 1)).toBeNull();
  };

  const action = request.action;

  if (action.kind !== 'historical_terminal_review') throw new Error('A1 Host fixture requires a historical action');
  // U-1: terminal run without the exact capture (capture binding mismatch).
  await Promise.resolve(
    expect(
      f.store.continueDeliveredWork({
        ...request,
        action: { ...action, capture: { ...action.capture, action_id: '9'.repeat(64) } },
      }),
    ).rejects.toThrow(
      'original known-terminal work, captured body, owner or current review action changed; denied at creation without any CAS write',
    ),
  );
  expectUnchanged();
  // U-10: replacement-workflow attempt (run identity differs from retained run).
  await Promise.resolve(
    expect(
      f.store.continueDeliveredWork({
        ...request,
        action: { ...action, request: { ...action.request, run_id: 'foreign-run' } },
      }),
    ).rejects.toThrow(/denied at creation without any CAS write/),
  );
  expectUnchanged();
  // Shape (1) positive: exact captured known-terminal synthesis continues,
  // and exact retry returns already_continued with no second issuance.
  const result = await f.store.continueDeliveredWork(request);
  expect(result.status).toBe('continued');
  expect(result.action).toEqual(request.action);
  const retry = await f.store.continueDeliveredWork(request);
  expect(retry).toEqual({ ...result, status: 'already_continued', action: null });
};

const unknownQueue = async () => {
  for (const [options, denial] of [
    [{ uncertain: true }, /unresolved outcome and cannot be reissued; denied at creation without any CAS write/],
    [
      { queued: true },
      /original execution owner release or FIFO position changed; denied at creation without any CAS write/,
    ],
  ] as const) {
    const f = await continuationFixture(options);
    const request = continuationRequestFor(f);
    const expectUnchanged = captureBridgeState(f);
    await Promise.resolve(expect(f.store.continueDeliveredWork(request)).rejects.toThrow(denial));
    expectUnchanged();
    expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 1)).toBeNull();
  }
};

export {
  configuredProjection,
  correctiveInput,
  characterization,
  missingReceipt,
  missingBinding,
  hostCreation,
  unknownQueue,
};
