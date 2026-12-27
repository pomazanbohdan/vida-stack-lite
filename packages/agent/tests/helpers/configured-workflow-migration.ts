import { isUnknownFunction } from './untrusted-call.ts';
import { expect, mock } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { stringify } from 'yaml';
import { expectRejection } from './expect-rejection.ts';
import type { TrustedHostComposition } from '../../src/runtime-kernel.ts';
import type { MigrationRebindVerifier } from '../../src/host-state.ts';
import {
  loadRuntimeConfig,
  createRuntimeKernelHostProofForCompositionRoot,
  createTestTrustedHostLauncherCapability,
} from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

function verifyMigrationRebindFixture<T, S extends object>(
  verifier: NonNullable<TrustedHostComposition['migrationRebindVerifier']>,
  requestValue: T,
  state: S,
) {
  const verify: unknown = verifier.verify;

  if (!isUnknownFunction(verify)) throw new TypeError('migration rebind verifier is not a function');

  return verify.call(verifier, requestValue, state);
}

function requireMigrationRebindVerifier(
  host: TrustedHostComposition,
): NonNullable<TrustedHostComposition['migrationRebindVerifier']> {
  const verifier = host.migrationRebindVerifier;

  if (verifier === null) throw new Error('migration rebind fixture did not produce its verifier');

  return verifier;
}

function callNegativeSourceBoundary<T>(source: T): void {
  if (!isUnknownFunction(source)) throw new Error('negative Source boundary must be callable');

  source.call(undefined, {});
}

export const migrationCases: readonly fx.WorkflowCase[] = [
  fx.scenario('test-only trusted host issuers reject a production process', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';

    try {
      expect(() => callNegativeSourceBoundary(createTestTrustedHostLauncherCapability)).toThrow(
        /outside a test process/,
      );
      expect(() => callNegativeSourceBoundary(createRuntimeKernelHostProofForCompositionRoot)).toThrow(
        /outside a test process/,
      );
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previous;
    }
  }),
  fx.scenario('binds migration rebind verification to the authenticated work and principal', async () => {
    const verify: MigrationRebindVerifier['verify'] = mock(
      (
        _request: Parameters<MigrationRebindVerifier['verify']>[0],
        _state: Parameters<MigrationRebindVerifier['verify']>[1],
      ) => null,
    );

    const verifier = { principal: 'fixture:executor', verify };
    const host = await fx.compose(undefined, undefined, undefined, undefined, undefined, verifier);

    const request = {
      identity: {
        repository_id: fx.config.repository.repository_id,
        project_ids: ['example-project'],
        integrations_digest: fx.fixtureIntegrationsDigest(),
        work_id: 'work-1',
      },
    };

    const state = {
      work: {
        binding: {
          repository_id: fx.config.repository.repository_id,
          project_ids: ['example-project'],
          integrations_digest: fx.fixtureIntegrationsDigest(),
          lifecycle_work_id: 'work-1',
        },
      },
    };

    const rebindVerifier = requireMigrationRebindVerifier(host);
    expect(rebindVerifier.principal).toBe('fixture:executor');
    expect(verifyMigrationRebindFixture(rebindVerifier, request, state)).toBeNull();
    expect(verify).toHaveBeenCalledTimes(1);

    const foreignRequests = [
      {
        identity: { ...request.identity, repository_id: 'foreign-repository' },
        work: { binding: { ...state.work.binding, repository_id: 'foreign-repository' } },
      },
      {
        identity: { ...request.identity, project_ids: ['foreign-project'] },
        work: { binding: { ...state.work.binding, project_ids: ['foreign-project'] } },
      },
    ];

    for (const foreign of foreignRequests)
      expect(() =>
        verifyMigrationRebindFixture(rebindVerifier, { identity: foreign.identity }, { work: foreign.work }),
      ).toThrow(/not bound to authenticated work/);

    const malformedBindingFields: readonly (readonly [
      'repository_id' | 'project_ids' | 'lifecycle_work_id',
      string | readonly string[],
    ])[] = [
      ['repository_id', 'foreign-repository'],
      ['project_ids', ['foreign-project']],
      ['lifecycle_work_id', 'foreign-work'],
    ];

    for (const [field, value] of malformedBindingFields)
      expect(() =>
        verifyMigrationRebindFixture(rebindVerifier, request, {
          work: { binding: { ...state.work.binding, [field]: value } },
        }),
      ).toThrow(/not bound to authenticated work/);
    expect(() => verifyMigrationRebindFixture(rebindVerifier, request, { work: null })).toThrow(
      /not bound to authenticated work/,
    );

    for (const malformed of [null, 'invalid', { identity: null }, { identity: 'invalid' }])
      expect(() => verifyMigrationRebindFixture(rebindVerifier, malformed, state)).toThrow(
        /migration rebind identity is invalid/,
      );
    const callableRequest = () => {};

    Reflect.set(callableRequest, 'identity', request.identity);
    expect(() => verifyMigrationRebindFixture(rebindVerifier, callableRequest, state)).toThrow(
      /migration rebind identity is invalid/,
    );
    expect(verify).toHaveBeenCalledTimes(1);
    await expectRejection(
      fx.compose(undefined, undefined, undefined, undefined, undefined, { principal: 'foreign-principal', verify }),
      /principal is not authenticated/,
    );
    await expectRejection(
      fx.compose(undefined, undefined, undefined, undefined, undefined, { principal: ' fixture:executor ', verify }),
      /trusted migration rebind verifier is invalid/,
    );
    await expectRejection(
      fx.compose(['runtime.read'], undefined, undefined, undefined, undefined, verifier),
      /runtime.write/,
    );
  }),
  fx.scenario('requires a trusted result validator before issuing execution authority', async () => {
    expect(
      (await fx.compose(['workflow', 'runtime.write'], async () => ({}), null)).workflowExecutionCapability,
    ).toBeNull();
  }),
  fx.scenario('rejects an unsupported standalone barrier stage during configuration loading', async () => {
    const fixture = fx.mutableFixtureConfig();
    fx.setFixtureField(
      fx.requireFixtureValue(fx.requireFixtureValue(fixture.workflows.information_research_light).stages[0]),
      'mode',
      'barrier',
    );
    await writeFile(path.join(fx.root, 'agent-runtime.config.v1.yaml'), stringify(fixture));
    expect(() => loadRuntimeConfig(fx.root)).toThrow(
      /mode.*allowed values|must be equal to one of the allowed values/i,
    );
    expect(fx.calls).toHaveLength(0);
  }),
];
