import { expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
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

  expect(fenceBinding(plan, planDigest)).toEqual({
    schema: 'MaintenanceFenceBinding/v1',
    project_ids: ['project-a', 'project-b'],
    operation_id: 'rebind-operation-1',
    manifest_digest: planDigest,
    request_digest: planDigest,
    bindings_digest: canonicalJsonDigest({ selector: plan.selector_digest, state: plan.state_digest }),
    closure_digest: canonicalJsonDigest({ old_receipt: plan.baseline_receipt, target: plan.target_config_digest }),
    bundle_digest: plan.bundle_digest,
  });
});
