import { createHash } from 'node:crypto';
import { checkedStringArray } from './runtime-config-rebind-fixture.ts';

const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

type RebindPlanFields = {
  project_ids?: unknown;
  operation_id?: unknown;
  selector_digest?: unknown;
  state_digest?: unknown;
  baseline_receipt?: unknown;
  target_config_digest?: unknown;
  bundle_digest?: unknown;
};

/** One-field plan substitutions for retained rebind operation records. */
export const rebindPlanSubstitutions: readonly ((plan: RebindPlanFields) => void)[] = [
  (plan) => {
    plan.project_ids = [...checkedStringArray(plan.project_ids, 'rebind plan project IDs'), 'foreign-project'];
  },
  (plan) => {
    plan.operation_id = 'foreign-operation';
  },
  (plan) => {
    plan.selector_digest = digestOf('foreign-selector');
  },
  (plan) => {
    plan.state_digest = digestOf('foreign-state');
  },
  (plan) => {
    plan.baseline_receipt = String(plan.baseline_receipt) + '\n';
  },
  (plan) => {
    plan.target_config_digest = digestOf('foreign-target');
  },
  (plan) => {
    plan.bundle_digest = digestOf('foreign-bundle');
  },
];
