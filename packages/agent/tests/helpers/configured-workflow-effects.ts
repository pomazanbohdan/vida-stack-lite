import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import * as fx from './configured-workflow-fixture.ts';

export const effectsCases: readonly fx.WorkflowCase[] = [
  fx.scenario('provider failure after approval entry remains uncertain and cannot redispatch', async () => {
    fx.useFeature();
    let dispatched = 0;

    const host = await fx.composeApproved(() => {
      dispatched++;
      throw new Error('provider failed');
    }, fx.fixtureAttempts());

    const input = fx.developmentRequest();
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), 'provider failed');
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), /reconciliation/);
    expect(dispatched).toBe(1);
  }),
  fx.scenario('a protected provider result is validated before its attempt can complete', async () => {
    fx.useFeature();
    const attempts = fx.fixtureAttempts();
    let dispatched = 0;

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      () => {
        dispatched++;

        return { invalid: true };
      },
      () => {
        throw new Error('artifact validation failed');
      },
      fx.fixtureWorkContext,
      attempts,
    );

    const input = fx.developmentRequest();
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), /artifact validation failed/);
    expect(dispatched).toBe(1);
    expect(attempts.attemptCount()).toBe(1);
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), /reconciliation/);
    expect(dispatched).toBe(1);
  }),
  fx.scenario('malformed protected claim receipt is aborted before provider entry', async () => {
    fx.useFeature();
    const attempts = fx.fixtureAttempts();
    const claim = attempts.claimWorkflowAssignmentWithApproval.bind(attempts);
    attempts.claimWorkflowAssignmentWithApproval = async function (invocation, requestDigest, action) {
      const authorization = await claim(invocation, requestDigest, action);

      return {
        ...authorization,
        receipt: {
          ...authorization.receipt,
          attempt: { ...authorization.receipt.attempt, request_digest: '0'.repeat(64) },
        },
      };
    };

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      () => {
        throw new Error('malformed claim must not dispatch');
      },
      () => {},
      fx.fixtureWorkContext,
      attempts,
    );

    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, fx.developmentRequest()), /attempt/);
    expect(attempts.attemptCount()).toBe(0);
  }),
  fx.scenario('aborts a protected attempt when pre-effect context refresh fails', async () => {
    fx.useFeature();
    const attempts = fx.fixtureAttempts();
    let contextReads = 0;
    let dispatched = 0;

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      () => {
        dispatched++;

        return { accepted: true };
      },
      () => {},
      (invocation) => {
        if (++contextReads === 3) throw new Error('pre-effect context unavailable');

        return fx.fixtureWorkContext(invocation);
      },
      attempts,
    );

    await expectRejection(
      fx.dispatchFixture(host.workflowExecutionCapability, fx.developmentRequest()),
      'pre-effect context unavailable',
    );
    expect(dispatched).toBe(0);
    expect(attempts.attemptCount()).toBe(0);
  }),
  fx.scenario('rechecks the live lease after approval and before a provider effect', async () => {
    fx.useFeature();
    let dispatched = 0;

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      () => {
        dispatched++;

        return { accepted: true };
      },
      () => {},
      fx.fixtureWorkContext,
      fx.fixtureAttempts(),
      undefined,
      async (_invocation, _action, _digest, apply) => {
        fx.contextState.expiresAt = new Date(Date.now() - 1000).toISOString();

        return apply();
      },
    );

    const input = fx.developmentRequest();
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), /lease/);
    expect(dispatched).toBe(0);
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input));
    expect(dispatched).toBe(0);
  }),
  fx.scenario('requires the declared operation permission even for a research assignment', async () => {
    const host = await fx.compose(['workflow']);
    await expectRejection(fx.dispatchCurrent(host), /runtime.write/);
    expect(fx.calls).toHaveLength(0);
  }),
  ...(
    [
      { project_id: 'foreign-project' },
      { id: 'foreign-work' },
      { canonical_kind: 'task' },
      { intent: 'task_execution' },
      { provider_type: 'Unknown' },
      { risk_flags: ['security', 'security'] },
    ] satisfies readonly Partial<fx.WorkflowWorkItem>[]
  ).map<fx.WorkflowCase>((override) =>
    fx.scenario(`rejects invalid authoritative work-item binding ${JSON.stringify(override)}`, async () => {
      const host = await fx.compose();
      fx.bindWorkItem(override);
      await expectRejection(fx.dispatchCurrent(host));
      expect(fx.calls).toHaveLength(0);
    }),
  ),
  fx.scenario('rejects an allowlisted workflow that does not match the authoritative work item', async () => {
    const host = await fx.compose();
    await expectRejection(
      fx.dispatchFixture(
        host.workflowExecutionCapability,
        fx.request({
          workflowId: 'task_execution',
          stageId: fx.requireFixtureValue(fx.config.workflows.task_execution).entry_stage,
        }),
      ),
      /route binding/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('does not accept caller-supplied risk flags in place of host work-item risks', async () => {
    fx.workItem.risk_flags = ['security'];
    const host = await fx.compose();
    await expectRejection(
      fx.dispatchFixture(host.workflowExecutionCapability, fx.request({ riskFlags: [] })),
      /fields are invalid/,
    );
    expect(fx.calls).toHaveLength(0);
  }),
  fx.scenario('propagates service failure without a synthetic successful result', async () => {
    const host = await fx.compose(['workflow', 'runtime.write'], async () => {
      throw new Error('assignment failed');
    });

    await expectRejection(fx.dispatchCurrent(host), 'assignment failed');
  }),
];
