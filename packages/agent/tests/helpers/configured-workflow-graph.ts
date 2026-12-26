import { expect } from 'bun:test';
import { stringify } from 'yaml';
import { expectRejection } from './expect-rejection.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import { engineFault, runtimeConfigDigest, prepareWorkflowExecution } from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

function arrayValues<T>(value: T): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('expected an array of object records');

  return value;
}

export const graphCases: readonly fx.WorkflowCase[] = [
  fx.scenario('does not trust preview risk flags to omit a mandatory assignment', async () => {
    fx.useFeature();
    fx.workItem.risk_flags = ['high'];
    // One researcher preserves synthesis while avoiding unrelated host dispatches.
    await fx.keepOneResearchAssignment('implementation_new');
    const compiled = compileDevelopmentWorkflow(fx.config, 'default-development', 'implementation_new', ['high']);
    expect(
      compiled.waves
        .flat()
        .find((stage) => stage.id === 'review_source_prewrite')
        ?.assignments.map(({ role }) => role),
    ).toEqual(['source-planner', 'security-prewriter']);

    const host = await fx.compose(['workflow', 'runtime.write'], async (call) => {
      fx.calls.push(call);

      if (call.stage.kind === 'develop') throw new Error('fixture stopped after developer input inspection');

      return { observed: call.assignment.role };
    });

    const graph = fx.configuredGraph(host, {
      kind: 'feature',
      intent: 'implementation_new',
      project: 'example-project',
      team: 'default-development',
      risk_flags: [],
      labels: [],
    });

    await expectRejection(graph.dispatch(fx.workItem.id), /fixture stopped after developer input inspection/);
    const expectedRoles = ['security-prewriter', 'source-planner'];
    const prewriterCalls = fx.calls.filter((call) => call.stage.id === 'review_source_prewrite');
    expect(prewriterCalls.map((call) => call.assignment.role).sort((left, right) => left.localeCompare(right))).toEqual(
      expectedRoles,
    );
    expect(prewriterCalls.find((call) => call.assignment.role === 'source-planner')?.assignment).toMatchObject({
      role: 'source-planner',
      profile: 'architect',
    });
    expect(prewriterCalls.find((call) => call.assignment.role === 'security-prewriter')?.assignment).toMatchObject({
      role: 'security-prewriter',
      profile: 'reviewer-security',
    });
    expect(
      prewriterCalls.every(
        (call) => fx.readRecordField(fx.readRecordField(call.input, 'stage_outputs'), 'synthesize_task') !== undefined,
      ),
    ).toBe(true);
    const developer = fx.calls.find((call) => call.stage.kind === 'develop');
    expect(developer).toBeDefined();
    expect(
      arrayValues(fx.readRecordField(fx.readRecordField(developer?.input, 'stage_outputs'), 'review_source_prewrite'))
        .map((value) => fx.readRecordField(value, 'role'))
        .sort((left, right) => String(left).localeCompare(String(right))),
    ).toEqual(expectedRoles);
  }),
  fx.scenario('pins the authoritative work item and rejects drift before assignment', async () => {
    const host = await fx.compose();

    const prepared = await prepareWorkflowExecution(fx.requireWorkflowCapability(host), {
      repositoryRoot: fx.root,
      configDigest: runtimeConfigDigest(fx.config),
      teamId: 'default-development',
      workItemId: fx.workItem.id,
    });

    fx.workItem.title = 'Changed after preparation';
    await expectRejection(
      fx.dispatchFixture(host.workflowExecutionCapability, fx.request({ workItemDigest: prepared.workItemDigest })),
      /changed after preparation/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('rejects invalid host results before any downstream stage consumes them', async () => {
    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      async (call) => {
        fx.calls.push(call);

        return { invalid: true };
      },
      () => {
        throw new Error('artifact validation failed');
      },
    );

    await expectRejection(fx.configuredGraph(host).dispatch(fx.workItem.id), /execution failed/);
    expect(fx.calls.every((call) => call.stage.kind === 'research')).toBe(true);
  }),
  fx.scenario('waits for parallel peers after failure and never starts the dependent stage', async () => {
    const { promise: started, resolve: markStarted } = Promise.withResolvers<void>();
    const { promise: blocked, resolve: unblock } = Promise.withResolvers<void>();

    let peerFinished = false;

    const host = await fx.compose(['workflow', 'runtime.write'], async (call) => {
      fx.calls.push(call);

      if (fx.calls.length === 1) throw new Error('first branch failure');
      markStarted();
      await blocked;
      peerFinished = true;

      return { observed: call.assignment.role };
    });

    let settled = false;
    const run = fx.configuredGraph(host).dispatch(fx.workItem.id);

    const markSettled = () => {
      settled = true;
    };

    void run.then(markSettled, markSettled);

    try {
      const startObserved = await Promise.race([
        started.then(() => true),
        run.then(
          () => false,
          () => false,
        ),
      ]);

      expect(startObserved).toBe(true);
      expect(settled).toBe(false);
      expect(peerFinished).toBe(false);
    } finally {
      unblock();
      await Promise.allSettled([run]);
    }

    await expectRejection(run, /execution failed/);
    expect(peerFinished).toBe(true);
    expect(fx.calls.every((call) => call.stage.kind === 'research')).toBe(true);
  }),
  fx.scenario('drains started host calls when the engine start promise rejects unexpectedly', async () => {
    const { promise: rejection, reject: rejectEngine } = Promise.withResolvers<never>();
    engineFault.rejection = rejection;

    const { promise: started, resolve: markStarted } = Promise.withResolvers<void>();
    const { promise: blocked, resolve: unblock } = Promise.withResolvers<void>();

    let finished = 0;

    const host = await fx.compose(['workflow', 'runtime.write'], async (call) => {
      fx.calls.push(call);

      if (
        fx.calls.length ===
        fx.requireFixtureValue(fx.requireFixtureValue(fx.config.workflows.information_research_light).stages[0])
          .assignments.length
      )
        markStarted();
      await blocked;
      finished++;

      return { observed: call.assignment.role };
    });

    let settled = false;
    const run = fx.configuredGraph(host).dispatch(fx.workItem.id);

    const markSettled = () => {
      settled = true;
    };

    void run.then(markSettled, markSettled);

    try {
      const startObserved = await Promise.race([
        started.then(() => true),
        run.then(
          () => false,
          () => false,
        ),
      ]);

      expect(startObserved).toBe(true);
      rejectEngine(new Error('injected engine rejection'));
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(settled).toBe(false);
      expect(finished).toBe(0);
    } finally {
      unblock();
      await Promise.allSettled([run, ...engineFault.pending]);
    }

    await expectRejection(run, 'injected engine rejection');
    await Promise.allSettled(engineFault.pending);
    expect(finished).toBe(fx.calls.length);
    expect(fx.calls.every((call) => call.stage.kind === 'research')).toBe(true);
  }),
  fx.scenario('joins independent stage branches before synthesis and keeps both outputs', async () => {
    const fixture = fx.mutableFixtureConfig();
    const workflow = fx.requireFixtureValue(fixture.workflows.information_research_light);
    const entry = fx.requireFixtureValue(workflow.stages[0]);

    const branches = ['branch-a', 'branch-b'].map((id) => ({
      ...structuredClone(entry),
      id,
      mode: 'single',
      assignments: [structuredClone(entry.assignments[0])],
      required_after: [entry.id],
    }));

    fx.setFixtureField(
      fx.requireFixtureValue(workflow.stages[1]),
      'required_after',
      branches.map((branch) => branch.id),
    );
    fx.setFixtureField(workflow, 'stages', [...workflow.stages.slice(0, 1), ...branches, ...workflow.stages.slice(1)]);
    fx.setFixtureField(
      workflow,
      'edges',
      branches.flatMap((branch) => [
        [entry.id, branch.id],
        [branch.id, 'synthesize_research'],
      ]),
    );
    await fx.reloadYaml(stringify(fixture));
    const pending = new Map<string, () => void>();
    let bothStarted: () => void = () => {};

    const joined = new Promise<void>((resolve) => {
      bothStarted = resolve;
    });

    const host = await fx.compose(['workflow', 'runtime.write'], async (call) => {
      fx.calls.push(call);

      if (call.stage.id.startsWith('branch-')) {
        await new Promise<void>((resolve) => {
          pending.set(call.stage.id, resolve);

          if (pending.size === 2) bothStarted();
        });
      }

      return { stage: call.stage.id };
    });

    const run = fx.configuredGraph(host).dispatch(fx.workItem.id);
    await joined;
    expect(fx.calls.some((call) => call.stage.kind === 'synthesize')).toBe(false);
    fx.requireFixtureValue(pending.get('branch-b'))();
    fx.requireFixtureValue(pending.get('branch-a'))();
    const result = await run;
    const synthesis = fx.requireFixtureValue(fx.calls.find((call) => call.stage.kind === 'synthesize'));

    for (const branch of branches) {
      expect(fx.requireFixtureValue(fx.requireFixtureValue(result.stageOutputs[branch.id])[0]).output).toEqual({
        stage: branch.id,
      });
      expect(fx.readRecordField(fx.readRecordField(synthesis.input, 'stage_outputs'), branch.id)).toEqual(
        fx.requireFixtureValue(result.stageOutputs[branch.id]),
      );
    }
  }),
];
