import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { DeliveredContinuationProof } from '../../src/orchestration/delivered-work-continuation.ts';
import { checkedString, checkedStringArray } from './runtime-config-rebind-fixture.ts';

const json = <T>(value: T) => JSON.stringify(value, null, 2) + '\n';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

type TransitionPlan = {
  readonly project_ids?: unknown;
  readonly operation_id?: unknown;
  readonly selector_digest?: unknown;
  readonly state_digest?: unknown;
  readonly baseline_receipt?: unknown;
  readonly target_config_digest?: unknown;
  readonly bundle_digest?: unknown;
};

/**
 * Owner fence binding (runtime-config-rebind.ts fenceBinding): the released
 * Host fence for a transition must carry exactly this binding, derived from
 * the retained plan and its plan digest alone.
 */
export function ownerFenceBinding(plan: TransitionPlan, planDigest: string) {
  return {
    schema: 'MaintenanceFenceBinding/v1' as const,
    project_ids: checkedStringArray(plan.project_ids, 'operation plan project_ids'),
    operation_id: checkedString(plan.operation_id, 'operation plan operation_id'),
    manifest_digest: planDigest,
    request_digest: planDigest,
    bindings_digest: canonicalJsonDigest({ selector: plan.selector_digest, state: plan.state_digest }),
    closure_digest: canonicalJsonDigest({ old_receipt: plan.baseline_receipt, target: plan.target_config_digest }),
    bundle_digest: checkedString(plan.bundle_digest, 'operation plan bundle_digest'),
  };
}

/**
 * Fabricate a closed-config transition proof backed by retained records with
 * real content shapes (applied operation plan + initialization receipt), so
 * the trusted D-3 verifier rebuilds it from the retained bytes themselves.
 * `forgeContent` writes a self-consistent but content-free operation record,
 * which the verifier must now deny.
 */
export function historicalTransitionProof(input: {
  readonly root: string;
  readonly workId: string;
  readonly workspaceId: string;
  readonly projectIds: readonly string[];
  readonly repositoryId?: string;
  readonly bundle?: string;
  readonly integrationsDigest?: string;
  readonly baselineConfigDigest: string;
  readonly targetConfigDigest: string;
  readonly baselineYaml?: string;
  readonly operationId?: string;
  readonly forgeContent?: boolean;
}): DeliveredContinuationProof {
  const operationId = input.operationId ?? 'historical-transition-' + randomUUID(),
    directory = `.agent/work/${operationId}`,
    operationPath = `${directory}/runtime-config-delivery-operation.v1.json`,
    receiptPath = `${directory}/historical-transition-receipt.json`,
    bundleDigest = digestOf('bundle:' + operationId),
    initializationSchemaDigest = digestOf('initialization-schema:' + operationId),
    plan = {
      operation_id: operationId,
      actor: 'fixture:a2',
      instruction_ref: 'fixture:a2-transition',
      created_at: new Date().toISOString(),
      repository_root: input.root,
      repository_id: input.repositoryId ?? 'fixture-repository',
      project_ids: [...input.projectIds],
      workspace_id: input.workspaceId,
      baseline_yaml:
        input.baselineYaml ??
        (() => {
          try {
            return readFileSync(path.join(input.root, 'agent-runtime.config.v1.yaml'), 'utf8');
          } catch {
            return '';
          }
        })(),
      target_yaml: '# fixture target configuration\n',
      baseline_receipt: '{}',
      old_config_digest: input.baselineConfigDigest,
      target_config_digest: input.targetConfigDigest,
      initialization_schema_digest: initializationSchemaDigest,
      selector_digest: digestOf('selector:' + operationId),
      bundle_digest: bundleDigest,
      state_digest: digestOf('state:' + operationId),
      token: randomUUID(),
    },
    // Owner-shaped delivery digest (runtime-config-rebind-fixture.ts:1848):
    // SourceDelivery operations digest {schema, plan}, never the plan alone.
    planDigest = canonicalJsonDigest({ schema: 'SourceDeliveryConfigRebindOperation/v1', plan }),
    operationBytes = input.forgeContent
      ? Buffer.from(json({ schema: 'FixtureTransitionOperation/v1', operation_id: operationId }))
      : Buffer.from(
          json({
            schema: 'SourceDeliveryConfigRebindOperation/v1',
            revision: 4,
            phase: 'applied',
            maintenance_released: true,
            plan,
            plan_digest: planDigest,
          }),
        ),
    receiptBytes = Buffer.from(
      json({
        schema: 'RuntimeInitialization/v1',
        version: 1,
        repository_id: input.repositoryId ?? 'fixture-repository',
        project_ids: [...input.projectIds],
        integrations_digest: input.integrationsDigest ?? digestOf('integrations:' + operationId),
        workspace_id: input.workspaceId,
        workspace_binding_status: 'pending',
        bundle: input.bundle ?? 'tools/agents',
        config_digest: input.targetConfigDigest,
        schema_sha256: initializationSchemaDigest,
      }),
    );

  mkdirSync(path.join(input.root, directory), { recursive: true });
  writeFileSync(path.join(input.root, operationPath), operationBytes);
  writeFileSync(path.join(input.root, receiptPath), receiptBytes);

  const transition = {
    schema: 'RuntimeConfigDeliveryTransition/v1' as const,
    operation_path: operationPath,
    operation_sha256: sha(operationBytes),
    operation_plan_digest: planDigest,
    request_id: operationId,
    request_digest: digestOf('request:' + operationId),
    report_digest: digestOf('report:' + operationId),
    source_snapshot_digest: digestOf('source:' + operationId),
    target_config_digest: input.targetConfigDigest,
    target_yaml_sha256: digestOf('yaml:' + operationId),
    receipt_path: receiptPath,
    receipt_sha256: sha(receiptBytes),
    fence: {
      schema: 'MaintenanceFence/v1' as const,
      workspace_id: input.workspaceId,
      revision: 1,
      generation: 1,
      status: 'released' as const,
      binding: ownerFenceBinding(plan, planDigest),
      token_digest: digestOf('token:' + operationId),
    },
    native_self_attestation_digest: digestOf('attestation:' + operationId),
    runtime_accepted: false as const,
  };

  return {
    status: 'closed_config_transition_proven',
    operation_id: operationId,
    baseline_config_digest: input.baselineConfigDigest,
    transition,
    transition_digest: canonicalJsonDigest(transition),
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  };
}
