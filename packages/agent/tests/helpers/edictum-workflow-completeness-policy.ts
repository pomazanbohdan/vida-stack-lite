import { expect, onTestFinished, spyOn } from 'bun:test';
import { WorkflowsInMemory } from '@mastra/core/storage';
import { Run } from '@mastra/core/workflows';
import { randomUUID } from 'node:crypto';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { expectAsyncReturned, expectRejection } from './expect-rejection.ts';
import { PolicySession } from '../../src/governance/operation-policy.js';
import { PolicyWorkflowRuntime, type WorkflowDefinition } from '../../src/governance/policy-workflow.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { observedFailure } from './edictum-workflow-completeness-fixture.ts';

function terminalPolicyDefinition(
  tools: readonly string[],
  exit: WorkflowDefinition['stages'][number]['exit'],
): WorkflowDefinition {
  return {
    apiVersion: 'vida.agent/v1',
    kind: 'PolicyWorkflow',
    metadata: { name: 'direct-policy', description: 'Direct public policy boundary', version: '1' },
    stages: [
      { id: 'final', description: 'Final stage', tools, entry: [], checks: [], exit, approval: null, terminal: true },
    ],
  };
}

function reversibleSpy() {
  let active: { mockRestore: () => void } | undefined;

  const restore = () => {
    active?.mockRestore();
    active = undefined;

    return undefined;
  };

  return {
    restore,
    set(this: void, spy: NonNullable<typeof active>) {
      active = spy;
    },
  };
}

async function exercising(restore: () => undefined, check: () => Promise<void>) {
  onTestFinished(restore);
  let failure: { error: unknown } | undefined;

  try {
    await check();
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup([restore], failure);
  }
}

export async function exitRequired() {
  const definition = terminalPolicyDefinition(
    [],
    [{ condition: "result.accepted === 'true'", message: 'A successful result is required' }],
  );

  const candidate = new PolicyWorkflowRuntime(definition, 'exit-only-policy');
  const session = new PolicySession('exit-only-policy');

  const evaluation = await expectAsyncReturned(() =>
    candidate.evaluate(session, { toolName: 'runtime.any', args: {} }),
  );

  expect(evaluation).toMatchObject({
    action: 'block',
    reason: 'A successful result is required',
    stageId: 'final',
    records: [
      {
        passed: false,
        metadata: {
          gate_condition: "result.accepted === 'true'",
          gate_kind: 'mcp_result_matches',
          gate_evidence: '',
        },
      },
    ],
  });
  expect(evaluation.audit).not.toHaveProperty('lastRecordedEvidence');
  expect(await candidate.state(session)).toMatchObject({
    activeStage: 'final',
    completedStages: [],
    lastRecordedEvidence: null,
  });
}

export async function openStage() {
  const candidate = new PolicyWorkflowRuntime(terminalPolicyDefinition([], []), 'open-policy');
  const session = new PolicySession('open-policy');
  expect(
    await expectAsyncReturned(() => candidate.evaluate(session, { toolName: 'runtime.any', args: {} })),
  ).toMatchObject({
    action: 'allow',
    stageId: 'final',
    records: [{ passed: true, metadata: { gate_condition: 'tools', gate_evidence: 'runtime.any' } }],
  });
}

export async function ungated() {
  const candidate = new PolicyWorkflowRuntime(terminalPolicyDefinition(['runtime.commit'], []), 'ungated-policy');
  const session = new PolicySession('ungated-policy');
  const call = { toolName: 'runtime.commit', args: {} };
  expect(() => candidate.recordResult(session, 'missing-stage', call)).toThrow(
    'workflow: unknown stage "missing-stage"',
  );
  expect(() => candidate.recordResult(session, 'final', { toolName: 'runtime.foreign', args: {} })).toThrow(
    'workflow result tool is not configured for stage',
  );
  expect(await expectAsyncReturned(() => candidate.recordResult(session, 'final', call))).toEqual([]);
  expect(await candidate.state(session)).toMatchObject({
    activeStage: 'final',
    completedStages: [],
    evidence: { mcpResults: {} },
  });
  expect(await candidate.recordedStages(session)).toEqual(['final']);
}

export function empty() {
  const definition: WorkflowDefinition = {
    apiVersion: 'vida.agent/v1',
    kind: 'PolicyWorkflow',
    metadata: { name: 'empty-policy', description: 'Empty policy boundary', version: '1' },
    stages: [],
  };

  expect(() => new PolicyWorkflowRuntime(definition, 'empty-policy-session')).toThrow(
    'governance workflow needs a stage',
  );
}

export async function loadedSnapshot() {
  const definition = terminalPolicyDefinition(
    ['runtime.commit'],
    [{ condition: "result.accepted === 'true'", message: 'A successful commit result is required' }],
  );

  const sessionId = `completion-recovery-${randomUUID()}`;
  const candidate = new PolicyWorkflowRuntime(definition, sessionId);
  const session = new PolicySession(sessionId);
  const call = { toolName: 'runtime.commit', args: {} };
  await expectAsyncReturned(() => candidate.evaluate(session, call));

  const originalLoadDescriptor = Object.getOwnPropertyDescriptor(WorkflowsInMemory.prototype, 'loadWorkflowSnapshot');

  if (!isFunctionValue(originalLoadDescriptor?.value)) throw new Error('the SDK snapshot loader is unavailable');
  let injectedLoads = 0;

  const { restore, set } = reversibleSpy();

  const installSnapshotRead = () => {
    set(
      spyOn(WorkflowsInMemory.prototype, 'loadWorkflowSnapshot').mockImplementation(async function (
        this: WorkflowsInMemory,
        input,
      ) {
        restore();
        const originalLoad = this.loadWorkflowSnapshot.bind(this);
        installSnapshotRead();
        const snapshot = await originalLoad(input);

        if (input.runId !== sessionId || injectedLoads !== 0) return snapshot;
        const state: unknown = snapshot?.value;

        if (
          !isRecord(state) ||
          state.activeStage !== 'final' ||
          !Array.isArray(state.completedStages) ||
          state.completedStages.length !== 0
        )
          throw new Error('expected the real suspended SDK policy state before completion');
        state.completedStages = ['final'];
        injectedLoads += 1;

        return snapshot;
      }),
    );
  };

  installSnapshotRead();

  await exercising(restore, async () => {
    const events = await expectAsyncReturned(() =>
      candidate.recordResult(session, 'final', call, { accepted: 'true' }),
    );

    expect(injectedLoads).toBe(1);
    expect(events).toMatchObject([
      { action: 'workflow_completed', workflow: { activeStage: '', completedStages: ['final'] } },
    ]);
    const state = await candidate.state(session);
    expect(state.activeStage).toBe('');
    expect(state.completedStages).toEqual(['final']);
    expect(state.evidence.mcpResults['runtime.commit']).toEqual([{ accepted: 'true' }]);
  });
  const healthy = await expectAsyncReturned(() => candidate.evaluate(session, { toolName: 'runtime.any', args: {} }));
  expect(healthy.action).toBe('allow');
  expect((await candidate.state(session)).completedStages).toEqual(['final']);
}

export async function differentCommand() {
  const sessionId = `missing-evaluation-${randomUUID()}`;
  const candidate = new PolicyWorkflowRuntime(terminalPolicyDefinition(['runtime.commit'], []), sessionId);
  const session = new PolicySession(sessionId);
  const call = { toolName: 'runtime.commit', args: {} };
  await expectAsyncReturned(() => candidate.evaluate(session, call));
  const before = await candidate.state(session);
  const descriptor = Object.getOwnPropertyDescriptor(Run.prototype, 'resume');

  if (!isFunctionValue(descriptor?.value)) throw new Error('the public SDK resume method is unavailable');
  let injectedResumes = 0;
  let observedStatus: string | undefined;

  const { restore, set } = reversibleSpy();

  const installResumeSpy = () => {
    set(
      spyOn(Run.prototype, 'resume').mockImplementation(async function (this: Run, params) {
        const targetRun = this.runId === sessionId;
        restore();
        const originalResume = this.resume.bind(this);
        installResumeSpy();

        if (!targetRun) return originalResume(params);

        const resumeData = params.resumeData;

        if (!isRecord(resumeData)) throw new Error('expected the real public evaluation command at the SDK boundary');
        const command = resumeData['command'];

        if (!isRecord(command) || command.kind !== 'evaluate')
          throw new Error('expected the real public evaluation command at the SDK boundary');
        injectedResumes += 1;

        const alteredResumeData = Object.assign({}, resumeData, { command: { kind: 'seek', stageId: 'final' } });

        for (const key of Reflect.ownKeys(alteredResumeData))
          if (key !== 'command' && !Reflect.deleteProperty(alteredResumeData, key))
            throw new Error('unable to isolate the injected SDK command');

        const result = await originalResume({ ...params, resumeData: alteredResumeData });

        observedStatus = result.status;

        return result;
      }),
    );
  };

  installResumeSpy();

  await exercising(restore, async () => {
    await expectRejection(candidate.evaluate(session, call), 'governance evaluation is unavailable');
    expect(injectedResumes).toBe(1);
    expect(observedStatus).toBe('suspended');
    expect(await candidate.state(session)).toEqual(before);
  });
  const healthy = await expectAsyncReturned(() => candidate.evaluate(session, call));
  expect(healthy.action).toBe('allow');
  expect(healthy.stageId).toBe('final');
}

export async function terminal() {
  const definition: WorkflowDefinition = {
    apiVersion: 'vida.agent/v1',
    kind: 'PolicyWorkflow',
    metadata: { name: 'terminal-policy', description: 'Terminal evidence policy', version: '1' },
    stages: [
      {
        id: 'commit',
        description: 'Approve and record a governed commit',
        tools: ['runtime.commit'],
        entry: [],
        checks: [],
        exit: [{ condition: "result.accepted === 'true'", message: 'A successful commit result is required' }],
        approval: { message: 'Commit approval is required' },
        terminal: true,
      },
    ],
  };

  const candidate = new PolicyWorkflowRuntime(definition, 'terminal-policy-session');
  const session = new PolicySession('terminal-policy-session');
  const unrelatedCall = { toolName: 'runtime.deploy', args: {} };
  const commitCall = { toolName: 'runtime.commit', args: {} };

  expect(() => candidate.state(new PolicySession('foreign-session'))).toThrow(/session binding differs/);
  expect(await candidate.state(session)).toMatchObject({ activeStage: 'commit', completedStages: [] });

  const missingEvidence = await candidate.evaluate(session, unrelatedCall);
  expect(missingEvidence).toMatchObject({
    action: 'block',
    reason: 'A successful commit result is required',
    records: [{ passed: false, metadata: { gate_kind: 'mcp_result_matches' } }],
  });

  expect(await candidate.recordResult(session, 'commit', commitCall, { accepted: 'true' })).toEqual([]);
  expect(await candidate.evaluate(session, unrelatedCall)).toMatchObject({
    action: 'pending_approval',
    reason: 'Commit approval is required',
    records: [{ metadata: { approval_requested_for: 'commit' } }],
  });
  await candidate.recordApproval(session, 'commit');

  expect(await candidate.evaluate(session, unrelatedCall)).toMatchObject({
    action: 'block',
    reason: 'Tool is not allowed in this workflow stage',
  });
  expect(await candidate.evaluate(session, commitCall)).toMatchObject({ action: 'allow', stageId: 'commit' });

  expect(await candidate.recordResult(session, 'commit', commitCall, { accepted: 'true' })).toMatchObject([
    { action: 'workflow_completed', workflow: { activeStage: '', completedStages: ['commit'] } },
  ]);
  expect(await candidate.evaluate(session, unrelatedCall)).toMatchObject({ action: 'allow', stageId: '' });

  await candidate.reset(session, 'commit');
  expect(await candidate.state(session)).toMatchObject({
    activeStage: 'commit',
    completedStages: [],
    approvals: {},
    evidence: { mcpResults: {} },
  });
  expect(await candidate.evaluate(session, unrelatedCall)).toMatchObject({ action: 'block' });

  expect(await candidate.recordResult(session, 'commit', commitCall, { accepted: 'true' })).toEqual([]);
  expect(await candidate.evaluate(session, unrelatedCall)).toMatchObject({ action: 'pending_approval' });
  await candidate.recordApproval(session, 'commit');
  expect(await candidate.recordResult(session, 'commit', commitCall, { accepted: 'true' })).toMatchObject([
    { action: 'workflow_completed', workflow: { activeStage: '', completedStages: ['commit'] } },
  ]);
}

export async function sharedTool() {
  const definition = terminalPolicyDefinition(
    ['runtime.commit'],
    [{ condition: "result.accepted === 'true'", message: 'A successful commit result is required' }],
  );

  const final = definition.stages[0]!;
  const first = { ...final, id: 'first', terminal: false };
  const candidate = new PolicyWorkflowRuntime({ ...definition, stages: [first, final] }, 'shared-tool');
  const session = new PolicySession('shared-tool');
  const call = { toolName: 'runtime.commit', args: {} };
  const accepted = { accepted: 'true', source: 'first' };
  await candidate.recordResult(session, first.id, call, accepted);
  await candidate.setStage(session, final.id);
  const rejected = await candidate.recordResult(session, final.id, call, { accepted: 'false' });
  await candidate.reset(session, final.id);
  const state = await candidate.state(session);

  const gates = await Promise.all(
    [first, final].map((stage) => candidate.evaluateWorkflowGates(stage, state, call, stage.exit)),
  );

  expect({
    rejected,
    retained: state.evidence.mcpResults[call.toolName],
    blocked: gates.map((gate) => gate.blocked),
  }).toEqual({ rejected: [], retained: [accepted], blocked: [false, true] });
  expect(await candidate.recordResult(session, final.id, call, { accepted: 'true' })).toMatchObject([
    { action: 'workflow_completed', workflow: { completedStages: ['first', 'final'] } },
  ]);
}

export async function timestamp() {
  const runtime = new PolicyWorkflowRuntime(terminalPolicyDefinition(['runtime.commit'], []), 'failed-policy-session');

  const session = new PolicySession('failed-policy-session');
  expect(await runtime.evaluate(session, { toolName: 'runtime.commit', args: {} })).toMatchObject({
    action: 'allow',
    stageId: 'final',
  });

  const originalDescriptor = Object.getOwnPropertyDescriptor(Date.prototype, 'toISOString');

  if (!originalDescriptor || !isFunctionValue(originalDescriptor.value))
    throw new Error('Date.prototype.toISOString is unavailable for the SDK failure control');
  const injectedFailure = new Error('injected policy-step timestamp failure');
  let restored = false;

  const restore = () => {
    if (!restored) {
      Object.defineProperty(Date.prototype, 'toISOString', originalDescriptor);
      restored = true;
    }
  };

  onTestFinished(restore);
  let armed = true;
  let injectedCalls = 0;

  const injectedToISOString: Date['toISOString'] = function (this: Date) {
    if (armed) {
      armed = false;
      injectedCalls += 1;
      throw injectedFailure;
    }

    restore();
    const originalToISOString = this.toISOString.bind(this);
    Object.defineProperty(Date.prototype, 'toISOString', {
      ...originalDescriptor,
      value: injectedToISOString,
    });
    restored = false;

    return originalToISOString();
  };

  let evaluationFailure: unknown;
  Object.defineProperty(Date.prototype, 'toISOString', { ...originalDescriptor, value: injectedToISOString });

  try {
    evaluationFailure = (await observedFailure(runtime.evaluate(session, { toolName: 'runtime.foreign', args: {} })))
      .error;
  } finally {
    restore();
  }

  expect(new Date(0).toISOString()).toBe('1970-01-01T00:00:00.000Z');
  expect(injectedCalls).toBe(1);
  expect(evaluationFailure).toBeInstanceOf(Error);

  const { error: stateFailure } = await observedFailure(runtime.state(session));
  expect(stateFailure).toMatchObject({ message: 'governance policy snapshot is unavailable' });

  const { error: recordedStagesFailure } = await observedFailure(runtime.recordedStages(session));
  expect(recordedStagesFailure).toMatchObject({ message: 'governance policy snapshot is unavailable' });

  const { error: retryFailure } = await observedFailure(
    runtime.evaluate(session, { toolName: 'runtime.commit', args: {} }),
  );

  expect(retryFailure).toMatchObject({ message: 'governance policy snapshot failed; session is unavailable' });
  expect(injectedCalls).toBe(1);
}

export async function capacity() {
  const runtime = new PolicyWorkflowRuntime(
    terminalPolicyDefinition(['runtime.commit'], []),
    'result-capacity-session',
  );

  const session = new PolicySession('result-capacity-session');
  const call = { toolName: 'runtime.commit', args: {} };

  expect(await runtime.recordResult(session, 'final', call, { sequence: 0 })).toEqual([]);

  for (let sequence = 1; sequence < 1000; sequence += 1) {
    await runtime.recordResult(session, 'final', call, { sequence });
  }

  const snapshot = await runtime.state(session);
  const results = snapshot.evidence.mcpResults['runtime.commit'];
  expect(Object.isFrozen(snapshot)).toBe(true);
  expect(Object.isFrozen(snapshot.evidence)).toBe(true);
  expect(Object.isFrozen(snapshot.evidence.mcpResults)).toBe(true);
  expect(Object.isFrozen(results)).toBe(true);
  expect(results).toHaveLength(1000);
  expect(results?.slice(-2)).toEqual([{ sequence: 998 }, { sequence: 999 }]);
  const recordedStages = await runtime.recordedStages(session);
  expect(recordedStages).toEqual(['final']);
  expect(Object.isFrozen(recordedStages)).toBe(true);

  await expectRejection(
    runtime.recordResult(session, 'final', call, { sequence: 1000 }),
    'governance policy did not retain its suspended snapshot',
  );
  await expectRejection(runtime.state(session), 'governance policy snapshot is unavailable');
  await expectRejection(runtime.recordedStages(session), 'governance policy snapshot is unavailable');
  await expectRejection(
    runtime.recordResult(session, 'final', call, { sequence: 1000 }),
    'governance policy snapshot failed; session is unavailable',
  );
  await expectRejection(runtime.reset(session, 'final'), 'governance policy snapshot failed; session is unavailable');
  expect(results).toHaveLength(1000);
  expect(results?.slice(-2)).toEqual([{ sequence: 998 }, { sequence: 999 }]);
  expect(recordedStages).toEqual(['final']);
}
