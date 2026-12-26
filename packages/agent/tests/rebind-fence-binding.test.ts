import { expect, test } from 'bun:test';
import { fenceBinding } from '../src/orchestration/rebind-fence-binding.ts';

test('fenceBinding maps the validated plan fields to the exact MaintenanceFenceBinding shape', () => {
  const plan = {
    project_ids: ['project-a', 'project-b'],
    operation_id: 'rebind-operation-1',
    selector_digest: 'a'.repeat(64),
    state_digest: 'b'.repeat(64),
    baseline_receipt: 'c'.repeat(64),
    target_config_digest: 'd'.repeat(64),
    bundle_digest: 'e'.repeat(64),
  };

  const planDigest = 'f'.repeat(64);

  // Fixed SHA-256 vectors over sorted compact JSON keep the oracle independent of the production digest helper.
  expect(fenceBinding(plan, planDigest)).toStrictEqual({
    schema: 'MaintenanceFenceBinding/v1',
    project_ids: ['project-a', 'project-b'],
    operation_id: 'rebind-operation-1',
    manifest_digest: planDigest,
    request_digest: planDigest,
    bindings_digest: '84087df8d8ce820eea8c7c662f24811f436f824428071d2dee68fb7dc55aa53f',
    closure_digest: '8a92e78dcf40b3cc1631c909eda3c3b05ef6ff3606a6558b51dc7208393c9d38',
    bundle_digest: plan.bundle_digest,
  });
});
