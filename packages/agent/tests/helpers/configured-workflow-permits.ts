import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { expectRejection } from './expect-rejection.ts';
import type { WorkExecutionContext } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import { canonicalJsonDigest } from './configured-workflow-runtime.ts';
import * as fx from './configured-workflow-fixture.ts';

const unsafeScopedPathCases: readonly (readonly [string, (context: WorkExecutionContext) => void])[] = [
  '.git/config',
  'a/CON.txt',
  'a/file.',
  'a/file ',
  'a/*.ts',
  '~user/file',
  'a/COM¹',
  'a/\u0000file',
].map((unsafePath): readonly [string, (context: WorkExecutionContext) => void] => [
  'unsafe scoped path ' + JSON.stringify(unsafePath),
  (context) => {
    fx.setFixtureField(context.binding, 'implementation_paths', [unsafePath]);
    fx.setFixtureField(context.binding, 'allowed_resources', ['file:' + unsafePath]);
    fx.setFixtureField(context.permit.lease, 'active_resources', ['file:' + unsafePath]);
  },
]);

const mutations: readonly (readonly [string, (c: WorkExecutionContext) => void])[] = [
  ['unrecognized schema', (c) => fx.setFixtureField(c, 'schema', 'WorkExecutionContext/v2')],
  ['unknown field', (c) => fx.setFixtureField(c, 'checkpoint_protocol', 'old')],
  ['foreign project', (c) => fx.setFixtureField(c.binding, 'provider_work_item_id', 'foreign-project-work')],
  ['foreign work item', (c) => fx.setFixtureField(c.binding, 'provider_work_item_id', 'foreign')],
  ['changed work item', (c) => fx.setFixtureField(c.binding, 'work_item_digest', '0'.repeat(64))],
  ['foreign config', (c) => fx.setFixtureField(c.binding, 'config_digest', '0'.repeat(64))],
  ['stale runtime revision', (c) => fx.setFixtureField(c.permit, 'runtime_current_revision', 9)],
  ['foreign stage', (c) => fx.setFixtureField(c.permit, 'stage_id', 'foreign')],
  ['foreign assignment', (c) => fx.setFixtureField(c.permit, 'assignment_index', 12)],
  ['revoked dispatch', (c) => fx.setFixtureField(c.permit, 'dispatch_authorized', false)],
  ['expired lease', (c) => fx.setFixtureField(c.permit.lease, 'expires_at', '2020-01-01T00:00:00Z')],
  ['blocked lease', (c) => fx.setFixtureField(c.permit.lease, 'blocked_resources', ['file:src/task.ts'])],
  ['unowned scope path', (c) => fx.setFixtureField(c.permit.lease, 'active_resources', [])],
  ['path traversal', (c) => fx.setFixtureField(c.binding, 'implementation_paths', ['../task.ts'])],
  [
    'out-of-scope lease resource',
    (c) =>
      fx.setFixtureField(c.permit.lease, 'active_resources', [...c.permit.lease.active_resources, 'file:src/other.ts']),
  ],
  [
    'unsafe allowed resource',
    (c) => fx.setFixtureField(c.binding, 'allowed_resources', [...c.binding.allowed_resources, 'file:.git/config']),
  ],
  [
    'zero runtime revision',
    (c) => {
      fx.setFixtureField(c.permit, 'runtime_current_revision', 0);
      fx.contextState.runtimeRevision = 0;
    },
  ],
  ...unsafeScopedPathCases,
  [
    'duplicate acceptance ID',
    (c) => {
      fx.setFixtureField(c.binding, 'ac_ids', [...c.binding.ac_ids, 'AC-UNIT']);
    },
  ],
];

export const permitsCases: readonly fx.WorkflowCase[] = [
  ...mutations.map<fx.WorkflowCase>(([label, modify]) =>
    fx.scenario(`rejects ${label} before dispatch`, async () => {
      const host = await fx.compose(
        ['workflow', 'runtime.write'],
        fx.observeAssignment,
        () => {},
        (invocation) => {
          const value = fx.fixtureWorkContext(invocation);
          modify(value);
          fx.setFixtureField(value.permit, 'context_digest', canonicalJsonDigest(value.binding));

          return value;
        },
      );

      await expectRejection(fx.dispatchCurrent(host));
      expect(fx.calls).toHaveLength(0);
    }),
  ),
  fx.scenario('permits monotonic checkpoint progress and lease renewal without changing authority', async () => {
    const validated: WorkExecutionContext[] = [];

    const host = await fx.compose(undefined, undefined, (invocation) => {
      validated.push(invocation.workContext);
    });

    const input = fx.request();
    await assert.doesNotReject(() => fx.dispatchFixture(host.workflowExecutionCapability, input));
    fx.contextState.checkpointRevision++;
    fx.contextState.checkpointDigest = 'f'.repeat(64);
    fx.contextState.runtimeRevision++;
    fx.contextState.ledgerRevision++;
    fx.contextState.expiresAt = new Date(Date.parse(fx.contextState.expiresAt) + 3600000).toISOString();
    await assert.doesNotReject(() => fx.dispatchFixture(host.workflowExecutionCapability, input));
    expect(fx.calls).toHaveLength(1);
    expect(fx.requireFixtureValue(validated[1]).permit.checkpoint_revision).toBe(2);
  }),
  ...(['checkpoint', 'ledger', 'runtime'] as const).map<fx.WorkflowCase>((kind) =>
    fx.scenario(`rejects ${kind} revision regression`, async () => {
      fx.contextState.checkpointRevision = fx.contextState.ledgerRevision = fx.contextState.runtimeRevision = 2;
      const host = await fx.compose();
      const input = fx.request();
      await assert.doesNotReject(() => fx.dispatchFixture(host.workflowExecutionCapability, input));
      fx.contextState[
        kind === 'checkpoint' ? 'checkpointRevision' : kind === 'ledger' ? 'ledgerRevision' : 'runtimeRevision'
      ] = 1;
      await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), /revision regressed/);
      expect(fx.calls).toHaveLength(1);
    }),
  ),
  fx.scenario('rejects changed checkpoint bytes without a new revision', async () => {
    const host = await fx.compose();
    const input = fx.request();
    await assert.doesNotReject(() => fx.dispatchFixture(host.workflowExecutionCapability, input));
    fx.contextState.checkpointDigest = 'f'.repeat(64);
    await expectRejection(fx.dispatchFixture(host.workflowExecutionCapability, input), /without revision/);
    expect(fx.calls).toHaveLength(1);
  }),
  ...(
    ['schema_digest', 'scope_contract_digest', 'acceptance_manifest_digest', 'runtime_code_digest'] as const
  ).map<fx.WorkflowCase>((field) =>
    fx.scenario(`requires explicit rebind after ${field} changes, even with a caller-recomputed digest`, async () => {
      let changed = false;

      const resolve = (invocation: Parameters<typeof fx.fixtureWorkContext>[0]) => {
        const value = fx.fixtureWorkContext(invocation);

        if (changed) fx.setFixtureField(value.binding, field, 'f'.repeat(64));
        value.permit.context_digest = canonicalJsonDigest(value.binding);

        return value;
      };

      const host = await fx.compose(['workflow', 'runtime.write'], fx.observeAssignment, () => {}, resolve);

      await assert.doesNotReject(() => fx.dispatchCurrent(host));
      changed = true;

      const changedContext = resolve({
        workItem: fx.workItem,
        teamId: 'default-development',
        workflowId: 'information_research_light',
        stageId: 'research_parallel',
        assignmentIndex: 0,
      });

      await expectRejection(
        fx.dispatchFixture(
          host.workflowExecutionCapability,
          fx.request({ workContextDigest: fx.contextAuthorityDigest(changedContext) }),
        ),
        /explicit rebind/,
      );
      expect(fx.calls).toHaveLength(1);
    }),
  ),
  fx.scenario('does not release a result after its permit was revoked during execution', async () => {
    let revoked = false;

    const host = await fx.compose(
      ['workflow', 'runtime.write'],
      async (call) => {
        fx.calls.push(call);
        revoked = true;

        return {};
      },
      () => {},
      (invocation) => {
        const value = fx.fixtureWorkContext(invocation);
        value.permit.dispatch_authorized = !revoked;

        return value;
      },
    );

    await expectRejection(fx.dispatchCurrent(host), /not authorized/);
    expect(fx.calls).toHaveLength(1);
  }),
];
