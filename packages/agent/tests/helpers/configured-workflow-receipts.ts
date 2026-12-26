import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { expectRejection } from './expect-rejection.ts';
import type { WorkflowAttemptReceipt } from '../../src/host-state.ts';
import {
  canonicalJsonDigest,
  completeWorkflowAssignmentForSession,
  reserveWorkflowAssignmentForSession,
} from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

export const receiptsCases: readonly fx.WorkflowCase[] = [
  ...(['started', 'completed', 'foreign-attempt', 'foreign-work', 'malformed'] as const).map<fx.WorkflowCase>((mode) =>
    fx.scenario(`native failed session rejects an invalid uncertainty receipt: ${mode}`, async () => {
      const attempts = fx.fixtureAttempts();
      const markUncertain = attempts.markWorkflowAttemptUncertain;
      let marks = 0;
      attempts.markWorkflowAttemptUncertain = async (receipt) => {
        marks++;
        const uncertain = await markUncertain(receipt);

        if (mode === 'started') return receipt;

        if (mode === 'completed')
          return {
            ...uncertain,
            attempt: {
              ...uncertain.attempt,
              status: 'completed',
              result: null,
              result_digest: canonicalJsonDigest(null),
            },
          };

        if (mode === 'foreign-attempt') return fx.foreignAttemptReceipt(uncertain);

        if (mode === 'foreign-work')
          return { ...uncertain, identity: { ...uncertain.identity, work_id: 'foreign-work' } };
        fx.setFixtureField(uncertain, 'identity', null);

        return uncertain;
      };

      const host = await fx.compose(['workflow', 'runtime.write'], undefined, undefined, undefined, attempts);
      const capability = fx.requireWorkflowCapability(host);
      const reservation = await reserveWorkflowAssignmentForSession(capability, fx.request());
      await expectRejection(
        completeWorkflowAssignmentForSession(capability, reservation, { status: 'reported_failed' }),
        mode === 'foreign-work'
          ? /work binding invalid/
          : mode === 'malformed'
            ? /identity/
            : /uncertainty receipt invalid/,
      );
      expect(marks).toBe(1);
      expect(fx.calls).toEqual([]);
      await expectRejection(fx.dispatchFixture(capability, fx.request()), /reconciliation/);
      expect(attempts.attemptCount()).toBe(1);
    }),
  ),
  fx.scenario(
    'native failed session records uncertainty and blocks redispatch without provider execution',
    async () => {
      const attempts = fx.fixtureAttempts();
      const markUncertain = attempts.markWorkflowAttemptUncertain;
      const recorded: WorkflowAttemptReceipt[] = [];
      attempts.markWorkflowAttemptUncertain = async (receipt) => {
        const uncertain = await markUncertain(receipt);
        recorded.push(uncertain);

        return uncertain;
      };

      const host = await fx.compose(['workflow', 'runtime.write'], undefined, undefined, undefined, attempts);
      const capability = fx.requireWorkflowCapability(host);
      const reservation = await reserveWorkflowAssignmentForSession(capability, fx.request());
      await assert.doesNotReject(() =>
        completeWorkflowAssignmentForSession(capability, reservation, { status: 'reported_failed' }),
      );
      expect(recorded).toHaveLength(1);
      expect(recorded[0]).toMatchObject({
        identity: reservation.receipt.identity,
        attempt: {
          attempt_id: reservation.receipt.attempt.attempt_id,
          status: 'uncertain',
          result: null,
          result_digest: null,
        },
      });
      expect(fx.calls).toEqual([]);
      await expectRejection(fx.dispatchFixture(capability, fx.request()), /reconciliation/);
      expect(attempts.attemptCount()).toBe(1);
    },
  ),
  ...(['valid', 'foreign-attempt'] as const).map<fx.WorkflowCase>((mode) =>
    fx.scenario(`native completed session binds its exact attempt: ${mode}`, async () => {
      const attempts = fx.fixtureAttempts();
      const complete = attempts.completeWorkflowAttempt;
      let completions = 0;
      attempts.completeWorkflowAttempt = async (receipt, result) => {
        completions++;
        const completed = await complete(receipt, result);

        if (mode === 'valid') return completed;

        return fx.foreignAttemptReceipt(completed);
      };

      const host = await fx.compose(['workflow', 'runtime.write'], undefined, undefined, undefined, attempts);
      const capability = fx.requireWorkflowCapability(host);
      const reservation = await reserveWorkflowAssignmentForSession(capability, fx.request());
      const observed = { status: 'reported_complete', native_result: 'finished' };

      if (mode === 'foreign-attempt')
        await expectRejection(
          completeWorkflowAssignmentForSession(capability, reservation, observed),
          /workflow native completion receipt invalid/,
        );
      else {
        await assert.doesNotReject(() => completeWorkflowAssignmentForSession(capability, reservation, observed));
        let replayed: unknown;
        await assert.doesNotReject(async () => {
          replayed = await fx.dispatchFixture(capability, fx.request());
        });
        expect(replayed).toEqual(observed);
      }

      expect(completions).toBe(1);
      expect(fx.calls).toEqual([]);
      expect(attempts.attemptCount()).toBe(1);
    }),
  ),
  fx.scenario('unknown provider failure leaves an uncertain attempt and blocks redispatch', async () => {
    let dispatched = 0;
    let aborted = 0;
    const attempts = fx.fixtureAttempts();
    const abort = attempts.abortUnstartedWorkflowAttempt;
    attempts.abortUnstartedWorkflowAttempt = async function (authorization) {
      aborted++;

      return await abort.call(this, authorization);
    };

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      async () => {
        dispatched++;
        throw new Error('provider outcome unknown');
      },
      () => {},
      fx.fixtureWorkContext,
      attempts,
    );

    await expectRejection(fx.dispatchCurrent(host), 'provider outcome unknown');
    await expectRejection(fx.dispatchCurrent(host), 'reconciliation');
    expect(dispatched).toBe(1);
    expect(aborted).toBe(0);
  }),
  fx.scenario('requires a trusted work context service', async () => {
    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      async () => ({}),
      () => {},
      null,
    );

    expect(host.workflowExecutionCapability).toBeNull();
  }),
  fx.scenario('keeps provider and lifecycle work identities distinct and freezes the host context', async () => {
    const modified = fx.mutableFixtureConfig();
    const first = fx.requireFixtureValue(modified.projects[0]);
    fx.setFixtureField(modified, 'projects', [
      first,
      {
        ...structuredClone(first),
        project_id: 'a-project',
        prefix: 'APROJECT',
        title: 'Additional configured project',
      },
    ]);
    const integration = fx.requireFixtureValue(modified.integrations.providers[0]);
    fx.setFixtureField(modified.integrations, 'providers', [
      integration,
      { ...structuredClone(integration), id: 'a-integration', project_id: 'a-project', namespace: 'a-project' },
    ]);
    await fx.reloadYaml(stringify(modified));
    expect(fx.config.projects.map((entry) => entry.project_id)).toEqual(['example-project', 'a-project']);
    fx.refreshProjects();

    const host = await fx.compose(undefined, undefined, undefined, (invocation) => {
      const context = fx.fixtureWorkContext(invocation);
      fx.setFixtureField(
        context.binding,
        'project_ids',
        fx.config.projects.map((entry) => entry.project_id),
      );

      return context;
    });

    await assert.doesNotReject(() => fx.dispatchCurrent(host));
    const context = fx.requireFixtureValue(fx.calls[0]).workContext;
    expect(context.schema).toBe('WorkExecutionContext/v1');
    expect(context.binding.provider_work_item_id).toBe(fx.workItem.id);
    expect(context.binding.lifecycle_work_id).toBe('lifecycle-task-fixture');
    expect(context.binding.repository_id).toBe(fx.config.repository.repository_id);
    expect(context.binding.project_ids).toEqual(['a-project', 'example-project']);
    expect(context.binding.work_source_revision).not.toBe(context.binding.runtime_source_revision);
    expect(Object.isFrozen(context.binding)).toBe(true);
    expect(Object.isFrozen(context.permit.lease)).toBe(true);
  }),
];
