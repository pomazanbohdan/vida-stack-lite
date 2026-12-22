import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { MaintenanceFenceBinding } from './maintenance-fence.js';

/** Only the validated plan fields the fence binding is derived from. */
export type RebindFenceBindingPlan = {
  readonly project_ids: readonly string[];
  readonly operation_id: string;
  readonly selector_digest: string;
  readonly state_digest: string;
  readonly baseline_receipt: string;
  readonly target_config_digest: string;
  readonly bundle_digest: string;
};

/**
 * Maps an already-validated operation plan to its maintenance-fence binding.
 * Input checks, released proof, and Host comparison stay with the callers.
 */
export function fenceBinding(plan: RebindFenceBindingPlan, planDigest: string): MaintenanceFenceBinding {
  return {
    schema: 'MaintenanceFenceBinding/v1',
    project_ids: plan.project_ids,
    operation_id: plan.operation_id,
    manifest_digest: planDigest,
    request_digest: planDigest,
    bindings_digest: canonicalJsonDigest({ selector: plan.selector_digest, state: plan.state_digest }),
    closure_digest: canonicalJsonDigest({ old_receipt: plan.baseline_receipt, target: plan.target_config_digest }),
    bundle_digest: plan.bundle_digest,
  };
}
