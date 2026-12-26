import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { stringify } from 'yaml';
import { expectRejection } from './expect-rejection.ts';
import {
  canonicalJsonDigest,
  createRuntimeKernel,
  createRuntimeKernelHost,
  createRuntimeKernelHostProofForCompositionRoot,
  createRuntimeKernelHostWithProof,
  isRuntimeKernelHost,
} from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

export const authorityCases: readonly fx.WorkflowCase[] = [
  ...(
    [
      'valid',
      'decision',
      'unsafe-provider',
      'unsafe-decision',
      'completed-retry',
      'attempt',
      'principal',
      'future-ledger',
      'work-digest',
    ] as const
  ).map<fx.WorkflowCase>((proof) =>
    fx.scenario(`reconciled completion is revalidated without dispatch; proof=${proof}`, async () => {
      const foreign = !['valid', 'decision'].includes(proof);
      const attempts = fx.fixtureAttempts();
      attempts.reconciliationPrincipal = 'runtime:test-verifier';
      const claim = attempts.claimWorkflowAssignment;
      attempts.claimWorkflowAssignment = async (invocation, digest) => {
        const started = await claim(invocation, digest);
        const completed = await attempts.completeWorkflowAttempt(started, { recovered: true });

        return {
          ...completed,
          workVersion: { revision: started.workVersion.revision + 1, digest: 'd'.repeat(64) },
          attempt: {
            ...completed.attempt,
            reconciliation: {
              schema: 'WorkflowAttemptReconciliationAuthorization/v1',
              principal: proof === 'principal' ? 'other-machine' : 'runtime:test-verifier',
              work_binding_digest: canonicalJsonDigest(invocation.workContext.binding),
              work_version:
                proof === 'work-digest' ? { ...started.workVersion, digest: '9'.repeat(64) } : started.workVersion,
              ledger_version: {
                revision: invocation.workContext.permit.lease.ledger_revision + Number(proof === 'future-ledger'),
                digest: 'a'.repeat(64),
              },
              attempt_id: proof === 'attempt' ? '9'.repeat(64) : completed.attempt.attempt_id,
              request_digest: digest,
              outcome: 'completed',
              result_digest: completed.attempt.result_digest,
              provider_evidence: {
                schema: 'ProviderObservation/v1',
                path: proof === 'unsafe-provider' ? '../provider.json' : '.agent/provider.json',
                sha256: 'b'.repeat(64),
              },
              decision: ['decision', 'unsafe-decision'].includes(proof)
                ? {
                    schema: 'DecisionRecord/v1',
                    path: proof === 'unsafe-decision' ? '../decision.json' : '.agent/decision.json',
                    sha256: '3'.repeat(64),
                  }
                : null,
              retry_lease:
                proof === 'completed-retry'
                  ? { ...started.attempt.lease, generation: started.attempt.lease.generation + 1 }
                  : null,
            },
          },
        };
      };

      let dispatched = 0,
        validated = 0;

      const host = await fx.compose(
        ['workflow', 'runtime.write'],
        () => {
          dispatched++;

          return {};
        },
        (_invocation, result) => {
          validated++;
          expect(result).toEqual({ recovered: true });
        },
        fx.fixtureWorkContext,
        attempts,
      );

      if (foreign) await expectRejection(fx.dispatchCurrent(host), /reconciliation binding/);
      else {
        let recovered: unknown;
        await assert.doesNotReject(async () => {
          recovered = await fx.dispatchCurrent(host);
        });
        expect(recovered).toEqual({ recovered: true });
      }

      expect(dispatched).toBe(0);
      expect(validated).toBe(foreign ? 0 : 1);
    }),
  ),
  fx.scenario(
    'rejects a schema-valid configuration without the executable WorkItem contract before workflow effects',
    async () => {
      const modified = fx.mutableFixtureConfig();
      expect(Reflect.deleteProperty(modified.artifact_contracts, 'WorkItem/v1')).toBe(true);

      for (const workflow of Object.values(modified.workflows))
        for (const stage of workflow.stages) {
          fx.setFixtureField(
            stage,
            'consumes',
            stage.consumes.filter((schema) => schema !== 'WorkItem/v1'),
          );
          fx.setFixtureField(
            stage,
            'produces',
            stage.produces.filter((schema) => schema !== 'WorkItem/v1'),
          );
        }

      const changed = stringify(modified);
      expect(changed).not.toBe(fx.yaml);
      await fx.reloadYaml(changed);
      expect(Object.hasOwn(fx.config.artifact_contracts, 'WorkItem/v1')).toBe(false);
      await expectRejection(
        fx.compose(),
        /configured work item artifact contract does not match the executable schema/,
      );
      expect(fx.resolverCalls).toBe(0);
      expect(fx.calls).toEqual([]);
    },
  ),
  ...(['missing', 'extra'] as const).map<fx.WorkflowCase>((mode) =>
    fx.scenario(`rejects a schema-valid WorkItem contract with ${mode} fields before workflow effects`, async () => {
      const modified = fx.mutableFixtureConfig();
      const contract = fx.requireFixtureValue(modified.artifact_contracts['WorkItem/v1']);
      expect(contract.required_fields).toContain('id');

      const expected =
        mode === 'missing'
          ? contract.required_fields.filter((field) => field !== 'id')
          : [...contract.required_fields, 'unexpected_field'];

      fx.setFixtureField(contract, 'required_fields', expected);
      const changed = stringify(modified);
      expect(changed).not.toBe(fx.yaml);
      await fx.reloadYaml(changed);
      expect(fx.config.artifact_contracts['WorkItem/v1']?.required_fields).toEqual(expected);
      await expectRejection(
        fx.compose(),
        /configured work item artifact contract does not match the executable schema/,
      );
      expect(fx.resolverCalls).toBe(0);
      expect(fx.calls).toEqual([]);
    }),
  ),
  fx.scenario('rejects a completed attempt from a future or mismatched checkpoint version', async () => {
    const attempts = fx.fixtureAttempts();
    const claim = attempts.claimWorkflowAssignment;
    attempts.claimWorkflowAssignment = async (invocation, digest) => {
      const started = await claim(invocation, digest);
      const completed = await attempts.completeWorkflowAttempt(started, { recovered: true });

      return {
        ...completed,
        workVersion: { revision: started.workVersion.revision + 2, digest: 'f'.repeat(64) },
      };
    };

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      () => {
        throw new Error('a stale completed result must not dispatch');
      },
      () => {
        throw new Error('a stale completed result must not validate');
      },
      fx.fixtureWorkContext,
      attempts,
    );

    await expectRejection(fx.dispatchCurrent(host), /work (binding|version)/);
  }),
  fx.scenario('rejects composition without a shared durable governance owner', async () => {
    await expectRejection(
      fx.compose(
        ['workflow', 'runtime.write'],
        async () => ({}),
        () => {},
        fx.fixtureWorkContext,
        null,
      ),
      /host governance capability is required/,
    );
  }),
  fx.scenario('rejects a trusted host whose integrations digest differs from ProjectContext', async () => {
    let dispatched = 0;
    await expectRejection(
      fx.compose(
        ['workflow', 'runtime.write'],
        async () => {
          dispatched++;

          return {};
        },
        () => {},
        fx.fixtureWorkContext,
        fx.fixtureAttempts(),
        undefined,
        undefined,
        '0'.repeat(64),
      ),
      /integrations digest does not match the current project context/,
    );
    expect(dispatched).toBe(0);
    expect(fx.resolverCalls).toBe(0);
  }),
  fx.scenario('composition-root host proofs are single-use and identify only issued hosts', () => {
    const proof = createRuntimeKernelHostProofForCompositionRoot({
      repositoryRoot: fx.root,
      repositoryId: fx.config.repository.repository_id,
      projectIds: [...fx.config.projects.map((entry) => entry.project_id)].sort(),
      integrationsDigest: fx.fixtureIntegrationsDigest(),
      resolveIdentity: () => null,
      verifyApproval: () => null,
      runtimeRevision: () => ({ sourceRevision: 'fixture-source', currentRevision: 1 }),
      casWriter: () => undefined,
    });

    const host = createRuntimeKernelHostWithProof(proof);
    expect(isRuntimeKernelHost(host)).toBe(true);
    expect(isRuntimeKernelHost({})).toBe(false);
    expect(() => createRuntimeKernelHostWithProof(proof)).toThrow(/host authentication proof is required/);
  }),
  fx.scenario('production lower-level kernel rejects the file reservation fallback', async () => {
    const host = createRuntimeKernelHost({
      repositoryRoot: fx.root,
      repositoryId: fx.config.repository.repository_id,
      projectIds: [...fx.config.projects.map((entry) => entry.project_id)].sort(),
      integrationsDigest: fx.fixtureIntegrationsDigest(),
      resolveIdentity: () => null,
      verifyApproval: () => null,
      runtimeRevision: () => ({ sourceRevision: 'fixture', currentRevision: 1 }),
      casWriter: () => undefined,
    });

    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      await expectRejection(createRuntimeKernel(fx.root, host), /test-only trusted host issuer/);
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  }),
  fx.scenario('a rejected provider result leaves the effect uncertain and blocks replay', async () => {
    let dispatched = 0,
      validated = 0;

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      async (invocation) => {
        dispatched++;
        expect(fx.requireFixtureValue(invocation.attempt).status).toBe('started');

        return { result: 'observed' };
      },
      () => {
        validated++;

        if (validated === 1) throw new Error('validator unavailable');
      },
    );

    await expectRejection(fx.dispatchCurrent(host), 'validator unavailable');
    await expectRejection(fx.dispatchCurrent(host), /attempt requires reconciliation/);
    expect(dispatched).toBe(1);
    expect(validated).toBe(1);
  }),
  fx.scenario('pre-provider context failure removes an unprotected attempt for retry', async () => {
    const attempts = fx.fixtureAttempts();
    let reads = 0;

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      () => {
        throw new Error('stale context must not dispatch');
      },
      () => {},
      (value) => {
        const context = fx.fixtureWorkContext(value);

        if (++reads === 2) context.permit.checkpoint_revision = 1;

        return context;
      },
      attempts,
    );

    fx.contextState.checkpointRevision = 2;
    await expectRejection(fx.dispatchCurrent(host), /work version is not current/);
    expect(attempts.attemptCount()).toBe(0);
  }),
];
