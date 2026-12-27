import { expect } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  sessionResources,
  actualFocusedValidatorRequests,
  mastraLedger,
  mastraItemAt,
  mastraObservation,
  bridgeRequest,
  mastraState,
  requestAt,
  seedMastraLedger,
  requiredMastraSnapshot,
} from './handoff-fixture.ts';

const checkValidatorBatch = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-batch-report-'));
  const workId = 'batch-report';
  const { requestContext, runId, requests } = actualFocusedValidatorRequests(workId);
  expect(requests).toHaveLength(2);
  expect(new Set(requests.map((request) => request.action_id)).size).toBe(2);
  expect(new Set(requests.map((request) => request.bindings_manifest_ref)).size).toBe(2);
  expect(requests.map((request) => request.role).sort()).toEqual(['correctness-validator', 'requirements-validator']);
  const { instance } = mastraLedger(workId);
  let current = instance.sync(workId, requestContext.attempt, runId, 'validate_focused', requests);
  current = instance.issueWave(workId, requestContext.attempt, current.version);
  expect(current.state.items.every((item) => item.host_reservation === undefined)).toBe(true);
  const sharedRef = 'one-controlled-tool-invocation';
  const firstItem = mastraItemAt(current, 0);
  const secondItem = mastraItemAt(current, 1);
  expect(firstItem.issue_id).not.toBe(secondItem.issue_id);
  const first = mastraObservation(firstItem.request, firstItem.issue_id, sharedRef, undefined, 'same-agent');
  current = instance.report(workId, requestContext.attempt, current.version, first);
  const exactRetry = instance.report(workId, requestContext.attempt, current.version, first);
  expect(exactRetry.version).toEqual(current.version);
  expect(exactRetry).toEqual(current);
  expect(() =>
    instance.report(workId, requestContext.attempt, current.version, {
      ...first,
      summary: 'conflicting duplicate slot',
    }),
  ).toThrow(/retry differs/);
  current = instance.report(
    workId,
    requestContext.attempt,
    current.version,
    mastraObservation(secondItem.request, secondItem.issue_id, sharedRef, undefined, 'same-agent'),
  );
  expect(current.state.items.map((item) => item.observation?.tool_call_ref)).toEqual([sharedRef, sharedRef]);
  expect(instance.currentSnapshot(workId)).toEqual(current);
  expect(instance.currentSnapshot('unrecorded-work')).toBeNull();
};

const checkInvalidBindings = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-batch-bindings-'));

  const changes: readonly [
    string,
    (request: SessionBridgeRequest, fixture: ReturnType<typeof actualFocusedValidatorRequests>) => SessionBridgeRequest,
  ][] = [
    [
      'context',
      (request) => ({
        ...request,
        configured_context_digest: 'c'.repeat(64),
        configured_context_files: [{ path: 'packages/agent/TESTING.md', sha256: 'd'.repeat(64) }],
      }),
    ],
    ['role', (request) => ({ ...request, role: 'code-researcher' })],
    ['stage', (request) => ({ ...request, stage_id: 'synthesize_task' })],
    ['wave', (request, fixture) => ({ ...request, wave_index: fixture.waveIndex + 1 })],
    ['scope', (request) => ({ ...request, scope_digest: 'c'.repeat(64) })],
  ];

  for (const [label, change] of changes) {
    const workId = `batch-mismatch-${label}`;
    const fixture = actualFocusedValidatorRequests(workId);
    const requests = fixture.requests.map((request, index) => (index === 1 ? change(request, fixture) : request));
    const { instance } = mastraLedger(workId);
    expect(() => {
      let current = instance.sync(workId, fixture.requestContext.attempt, fixture.runId, 'validate_focused', requests);

      current = instance.issueWave(workId, fixture.requestContext.attempt, current.version);
      const left = mastraItemAt(current, 0);
      const right = mastraItemAt(current, 1);
      const sharedRef = `mismatch-${label}`;
      current = instance.report(
        workId,
        fixture.requestContext.attempt,
        current.version,
        mastraObservation(left.request, left.issue_id, sharedRef, undefined, 'same-agent'),
      );
      instance.report(
        workId,
        fixture.requestContext.attempt,
        current.version,
        mastraObservation(right.request, right.issue_id, sharedRef, undefined, 'same-agent'),
      );
    }).toThrow(/outside an allowed read-only slot batch/);
  }

  const workId = 'batch-mismatch-run';
  const fixture = actualFocusedValidatorRequests(workId);
  const firstRequest = fixture.requests[0];
  const secondRequest = fixture.requests[1];

  if (!firstRequest || !secondRequest) throw new Error('validator pair fixture did not retain both requests');
  const requests = [firstRequest, { ...secondRequest, run_id: 'foreign-run' }];
  const { instance } = mastraLedger(workId);
  expect(() =>
    instance.sync(workId, fixture.requestContext.attempt, fixture.runId, 'validate_focused', requests),
  ).toThrow(/invalid suspended requests/);
};

const checkForeignAgent = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-batch-agent-'));
  const workId = 'batch-mismatch-agent';
  const fixture = actualFocusedValidatorRequests(workId);
  const { instance } = mastraLedger(workId);

  let current = instance.sync(
    workId,
    fixture.requestContext.attempt,
    fixture.runId,
    'validate_focused',
    fixture.requests,
  );

  current = instance.issueWave(workId, fixture.requestContext.attempt, current.version);
  const left = mastraItemAt(current, 0);
  const right = mastraItemAt(current, 1);
  const sharedRef = 'different-agent-invocation';
  current = instance.report(
    workId,
    fixture.requestContext.attempt,
    current.version,
    mastraObservation(left.request, left.issue_id, sharedRef, undefined, 'first-agent'),
  );
  expect(() =>
    instance.report(
      workId,
      fixture.requestContext.attempt,
      current.version,
      mastraObservation(right.request, right.issue_id, sharedRef, undefined, 'second-agent'),
    ),
  ).toThrow(/outside an allowed read-only slot batch/);
};

const checkCrossWave = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-cross-wave-ref-'));
  const { database, instance, workId } = mastraLedger('cross-wave-ref');
  const workflowId = 'task_execution';
  const stageId = 'validate_focused';

  const oldRequest = bridgeRequest({
    actionId: 'a'.repeat(64),
    workflowId,
    stageId,
    assignmentIndex: 0,
    waveIndex: 1,
  });

  const currentRequests = [0, 1].map((assignmentIndex) =>
    bridgeRequest({
      actionId: (assignmentIndex === 0 ? 'c' : 'd').repeat(64),
      workflowId,
      stageId,
      assignmentIndex,
      waveIndex: 2,
    }),
  );

  const oldIssue = '33333333-3333-4333-8333-333333333333';

  const currentIssue: readonly [string, string] = [
    '44444444-4444-4444-8444-444444444444',
    '55555555-5555-4555-8555-555555555555',
  ];

  const sharedRef = 'reused-tool-invocation';
  const oldObservation = mastraObservation(oldRequest, oldIssue, sharedRef);

  const state = mastraState(
    workId,
    currentRequests,
    [
      { request: requestAt(currentRequests, 0), issue_id: currentIssue[0], observation: null },
      { request: requestAt(currentRequests, 1), issue_id: currentIssue[1], observation: null },
    ],
    {
      completed: [
        {
          step_id: 'prior_validate',
          items: [{ request: oldRequest, issue_id: oldIssue, observation: oldObservation }],
        },
      ],
    },
  );

  seedMastraLedger(database, state);
  const current = requiredMastraSnapshot(instance.resume(workId, 1));
  expect(() =>
    instance.report(
      workId,
      1,
      current.version,
      mastraObservation(requestAt(currentRequests, 0), currentIssue[0], sharedRef),
    ),
  ).toThrow(/outside an allowed read-only slot batch/);
};

export { checkValidatorBatch, checkInvalidBindings, checkForeignAgent, checkCrossWave };
