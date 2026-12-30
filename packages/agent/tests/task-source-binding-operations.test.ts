import * as preflight from '../src/orchestration/source-preflight.ts';
import { existsSync } from 'node:fs';
import { expectRejection } from './helpers/expect-rejection.ts';
import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import {
  openBindingCase,
  closeBindingCase,
  initial,
  database,
  workspace,
  request,
  inspectAction,
  store,
  identity,
  verifyCurrent,
} from './helpers/binding-case-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { createTaskSourceMutationPolicyRequest } from '../src/host-state.ts';
import {
  prepareRetry,
  policyDto as checkPreparedPolicy,
  snapshotBinding,
  denyPayload,
  inspectLazy,
  missingWork,
  policyEvidence,
  policyFirst,
  unknownReport as recoverUnknownReport,
  history,
  symlink,
  hardLink,
  outside,
} from './helpers/binding-case-persisted.ts';
import { inspectSource } from './helpers/binding-case-inspect.ts';
import {
  policyMode,
  exactRetry,
  traceDrift,
  attachSecurity,
  serializeIssue,
  retainGap,
} from './helpers/binding-case-policy.ts';

describe('persisted TaskSource binding operations', () => {
  beforeEach(openBindingCase);
  afterEach(closeBindingCase);
  test('prepare persists one typed Host operation and exact retries return its stored CAS payload', prepareRetry);
  test(
    'Source mutation policy DTO is Host-computed from the prepared CAS, active lease and fixed Git action',
    policyDto,
  );
  test(
    'source snapshots use only a current typed binding and preserve canonical-root behavior without one',
    snapshotBinding,
  );
  test('changed payload, stale Host CAS and foreign owner are denied without adding operation rows', denyPayload);
  test(
    'inspection without the lazy table has no database effects and missing Host storage is rejected before creation',
    inspectLazy,
  );
  test('missing Host work denies preparation before creating the operation table', missingWork);
  test(
    'create issue requires configured policy evidence and cannot replay its Git action after acknowledgement loss',
    policyEvidence,
  );
  test.each(['issued', 'unknown', 'malformed_reported', 'reported_observed'])(
    'policy denial occurs before Host issue and branch/source claims are unique (%s)',
    policyFirst,
  );
  test('unknown reports remain fenced and one late observed report can settle without reissuing', unknownReport);
  test.each(['orphan_action', 'missing_preparation_table', 'missing_reserved_action'])(
    'historical source reads retain the observed alternate tree and reject uncertain effects or foreign scope (%s)',
    history,
  );
});

async function unknownReport() {
  await recoverUnknownReport();
  const { action } = inspectAction();

  if (!action) throw new Error('Missing recovered action');

  const overwrite = database.query(
    'UPDATE agent_host_task_source_binding_action SET revision=?,payload=?,digest=? WHERE workspace_id=? AND operation_id=?',
  );

  for (const [patch, revision, reason] of [
    [{ status: ['reported'] }, 3, /action\/preparation row binding differs/],
    [{ updated_at: null }, 3, /status differs from its retained report pair/],
    [{}, 2, /status differs from its retained report pair/],
  ] as const) {
    const changed = { ...action, ...patch, revision };
    expect(
      overwrite.run(revision, canonicalJson(changed), canonicalJsonDigest(changed), workspace, request.operation_id)
        .changes,
    ).toBe(1);
    expect(() => store.inspectTaskSourceBindingAction({ request, identity, verifyCurrent })).toThrow(reason);
  }
}

async function policyDto() {
  const input = await checkPreparedPolicy();
  const { workVersion, ledgerVersion, maintenanceGeneration } = initial;

  for (const change of [
    { workVersion: { ...workVersion, digest: 'd'.repeat(64) } },
    { workVersion: { ...workVersion, revision: workVersion.revision + 1 } },
    { ledgerVersion: { ...ledgerVersion, revision: ledgerVersion.revision + 1 } },
    { ledgerVersion: { ...ledgerVersion, digest: 'd'.repeat(64) } },
    { maintenanceGeneration: maintenanceGeneration + 1 },
    { workVersion: null },
    { ledgerVersion: null },
  ]) {
    expect(() => createTaskSourceMutationPolicyRequest({ ...input, hostSnapshot: { ...initial, ...change } })).toThrow(
      /stale/,
    );
  }
}

describe('TaskSource Host database filesystem identity', () => {
  test('rejects a real symlink before following its outside target and accepts the in-root database', symlink, 5_000);
  test('rejects a real second hard link and accepts the restored single link', hardLink, 5_000);
  test('rejects a real regular database outside the configured root', outside, 5_000);
});

test(
  'configured inspect and admitted packet/result read current TaskSource bytes while Host files stay unchanged',
  inspectSource,
);

test.each(['prepare', 'issue'] as const)(
  'public TaskSource %s preserves its Host validation error when the admitted database close fails',
  policyMode,
);

test.each([
  ['source-planner', 'security-prewriter'],
  ['security-prewriter', 'source-planner'],
] as const)('real Host reports attach source plan and high-risk policy: %s then %s with exact retry', exactRetry);

test('rejects a changed Host owner after the TRACE snapshot and before source-plan publication', traceDrift, 5_000);

test('low lifecycle risk still attaches security policy when the admitted packet has the high flag', attachSecurity);

test(
  'public run awaits configured TaskSource policy and serializes the persisted Host issue result',
  () =>
    serializeIssue(async (issue, sourceRoot) => {
      const resolveRoute = preflight.configuredSourcePrewriter;

      const changed = spyOn(preflight, 'configuredSourcePrewriter').mockImplementation((...args) => {
        const route = resolveRoute(...args);

        return (
          route && {
            ...route,
            securityAssignmentIndex: route.plannerAssignmentIndex,
            plannerAssignmentIndex: route.securityAssignmentIndex,
          }
        );
      });

      try {
        await expectRejection(
          issue(),
          'high-risk task-source mutation requires a current configured prewriter security observation',
        );
        expect(existsSync(sourceRoot)).toBe(false);
      } finally {
        changed.mockRestore();
      }
    }),
  20_000,
);

test('a reported GAP source plan is retained in TRACE and does not advance lifecycle or attach policy', retainGap);
