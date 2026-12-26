import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import type { WorkflowAttemptReceipt } from '../../src/host-state.ts';
import type { ApprovalConsumer } from './configured-workflow-unit-host.ts';
import {
  completeWorkflowAssignmentForSession,
  reserveWorkflowAssignmentForSession,
} from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

type ApprovalAdmissionCase = readonly [string, ApprovalConsumer, RegExp];

const protectedApprovalCases: readonly (readonly [string, 'source.write' | 'delivery.execute'])[] = [
  ['develop_change', 'source.write'],
  ['prepare_delivery', 'delivery.execute'],
];

function protectedSourceRequest(): ReturnType<typeof fx.request> {
  fx.useFeature();

  return fx.developmentRequest();
}

export const approvalsCases: readonly fx.WorkflowCase[] = [
  ...(
    [
      ['provider', 'reserved'],
      ['provider', 'foreign-fence'],
      ['provider', 'missing-approval'],
      ['native', 'reserved'],
      ['native', 'foreign-fence'],
      ['native', 'missing-approval'],
    ] as const
  ).map<fx.WorkflowCase>(([surface, malformed]) =>
    fx.scenario(
      `keeps a protected effect fenced when entry acknowledgement is invalid: ${surface}/${malformed}`,
      async () => {
        const input = protectedSourceRequest();
        const attempts = fx.fixtureAttempts();
        const begin = attempts.beginWorkflowAttemptEffect.bind(attempts);
        attempts.beginWorkflowAttemptEffect = async (authorization) => {
          const entered = await begin(authorization);

          if (malformed === 'reserved') return authorization;

          if (malformed === 'missing-approval') return { ...entered, approval: null };

          return {
            ...entered,
            approval: {
              ...fx.requireFixtureValue(entered.approval ?? undefined),
              fencing_token: '00000000-0000-0000-0000-000000000000',
            },
          };
        };

        const mark = attempts.markWorkflowAttemptUncertain.bind(attempts);
        let uncertain: WorkflowAttemptReceipt | undefined;
        attempts.markWorkflowAttemptUncertain = async (receipt) => {
          uncertain = await mark(receipt);

          return uncertain;
        };

        const abort = attempts.abortUnstartedWorkflowAttempt.bind(attempts);
        let aborts = 0;
        attempts.abortUnstartedWorkflowAttempt = async (authorization) => {
          aborts++;

          return abort(authorization);
        };

        let dispatched = 0;

        const host = await fx.composeApproved(() => {
          dispatched++;

          return { accepted: true };
        }, attempts);

        const capability = fx.requireWorkflowCapability(host);

        if (surface === 'provider')
          await expectRejection(fx.dispatchFixture(capability, input), /workflow approval entry receipt invalid/);
        else
          await expectRejection(
            reserveWorkflowAssignmentForSession(capability, input),
            /workflow approval entry receipt invalid/,
          );
        expect(dispatched).toBe(0);
        expect(aborts).toBe(0);
        expect(uncertain?.attempt.status).toBe('uncertain');
        await expectRejection(fx.dispatchFixture(capability, input), /reconciliation/);
      },
    ),
  ),
  ...(
    [
      ['provider', 'commit-unknown'],
      ['provider', 'foreign-fence'],
      ['native', 'commit-unknown'],
      ['native', 'foreign-fence'],
    ] as const
  ).map<fx.WorkflowCase>(([surface, malformed]) =>
    fx.scenario(
      `rejects a completed attempt without its matching applied approval acknowledgement: ${surface}/${malformed}`,
      async () => {
        const input = protectedSourceRequest();
        const attempts = fx.fixtureAttempts();
        const complete = attempts.completeWorkflowAttemptWithApproval.bind(attempts);
        attempts.completeWorkflowAttemptWithApproval = async (authorization, result) => {
          const completed = await complete(authorization, result);
          const approval = fx.requireFixtureValue(completed.approval ?? undefined);

          return {
            ...completed,
            approval:
              malformed === 'commit-unknown'
                ? { ...approval, status: 'commit_unknown' as const }
                : { ...approval, fencing_token: '00000000-0000-0000-0000-000000000000' },
          };
        };

        let dispatched = 0;

        const host = await fx.composeApproved(() => {
          dispatched++;

          return { accepted: true };
        }, attempts);

        const capability = fx.requireWorkflowCapability(host);

        if (surface === 'provider')
          await expectRejection(fx.dispatchFixture(capability, input), /workflow approval completion receipt invalid/);
        else {
          const reservation = await reserveWorkflowAssignmentForSession(capability, input);
          await expectRejection(
            completeWorkflowAssignmentForSession(capability, reservation, {
              status: 'reported_complete',
              native_result: 'finished',
            }),
            /workflow approval completion receipt invalid/,
          );
        }

        expect(dispatched).toBe(surface === 'provider' ? 1 : 0);
      },
    ),
  ),
  ...(
    [
      ['transition error', new Error('uncertainty persistence failed')],
      ['undefined transition error', undefined],
    ] as const
  ).map<fx.WorkflowCase>(([label, transitionFailure]) =>
    fx.scenario(`retains provider and uncertainty transition errors in order: ${label}`, async () => {
      const attempts = fx.fixtureAttempts();
      const providerFailure = new Error('provider outcome unknown');
      attempts.markWorkflowAttemptUncertain = async () => {
        throw transitionFailure;
      };

      const host = await fx.compose(
        ['workflow', 'runtime.write'],
        () => {
          throw providerFailure;
        },
        () => {},
        fx.fixtureWorkContext,
        attempts,
      );

      let failure: unknown;

      try {
        await fx.dispatchCurrent(host);
      } catch (error) {
        failure = error;
      }

      expect(failure).toBeInstanceOf(AggregateError);

      if (!(failure instanceof AggregateError)) throw new Error('both workflow failures must be retained');
      expect(failure.errors).toHaveLength(2);
      expect(failure.errors[0]).toBe(providerFailure);
      expect(failure.errors[1]).toBe(transitionFailure);
      expect(attempts.attemptCount()).toBe(1);
      await expectRejection(fx.dispatchCurrent(host), /reconciliation/);
    }),
  ),
  ...protectedApprovalCases.map<fx.WorkflowCase>(([stageId, action]) =>
    fx.scenario(`consumes the configured ${stageId} approval before provider dispatch`, async () => {
      fx.useFeature();
      const order: string[] = [];

      const host = await fx.compose(
        ['workflow', 'runtime.write'],
        () => {
          order.push('provider');

          return { accepted: true };
        },
        () => {},
        fx.fixtureWorkContext,
        fx.fixtureAttempts(),
        undefined,
        async (invocation, protectedAction, requestDigest, apply) => {
          expect(protectedAction).toBe(action);
          expect(requestDigest).toBe(fx.requireFixtureValue(invocation.attempt).request_digest);
          expect(invocation.workContext.binding.project_ids).toEqual(['example-project']);
          expect(fx.requireFixtureValue(invocation.attempt).status).toBe('started');
          order.push('approval');

          return apply();
        },
      );

      const input = fx.request({ workflowId: 'implementation_new', stageId });
      expect(await fx.dispatchFixture(host.workflowExecutionCapability, input)).toEqual({ accepted: true });
      expect(order).toEqual(['approval', 'provider']);
      // A completed protected assignment returns the recorded result without another effect or approval consumption.
      expect(await fx.dispatchFixture(host.workflowExecutionCapability, input)).toEqual({ accepted: true });
      expect(order).toEqual(['approval', 'provider']);
    }),
  ),
  fx.scenario('does not require HITL approval for a research assignment', async () => {
    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      async () => ({ observed: true }),
      () => {},
      fx.fixtureWorkContext,
      fx.fixtureAttempts(),
      undefined,
      null,
    );

    expect(await fx.dispatchCurrent(host)).toEqual({
      observed: true,
    });
  }),
  ...(
    [
      [
        'denied',
        async () => {
          throw new Error('approval denied');
        },
        /approval denied/,
      ],
      ['missing callback', async () => ({ accepted: true }), /did not invoke the authorization callback/],
      [
        'callback replay',
        async (_invocation, _action, _digest, apply) => {
          await apply();

          return apply();
        },
        /callback replay/,
      ],
      [
        'post-callback failure',
        async (_invocation, _action, _digest, apply) => {
          await apply();
          throw new Error('approval commit failed');
        },
        /approval commit failed/,
      ],
    ] satisfies readonly ApprovalAdmissionCase[]
  ).map<fx.WorkflowCase>(([label, consume, error]) =>
    fx.scenario(`does not claim an attempt when host approval admission is ${label}`, async () => {
      fx.useFeature();
      let dispatched = 0;
      const attempts = fx.fixtureAttempts();

      const host = await fx.compose(
        ['workflow', 'runtime.write'],
        () => {
          dispatched++;

          return { accepted: true };
        },
        () => {},
        fx.fixtureWorkContext,
        attempts,
        undefined,
        consume,
      );

      const input = fx.developmentRequest();
      await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), error);
      expect(dispatched).toBe(0);
      expect(attempts.attemptCount()).toBe(0);
      await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), error);
      expect(dispatched).toBe(0);
      expect(attempts.attemptCount()).toBe(0);
    }),
  ),
];
