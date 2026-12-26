import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { snapshotRuntimeManifestSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import type { DeliveredContinuationProof } from '../../src/orchestration/delivered-work-continuation.ts';
import { json, sha, digestOf, livePlanes } from './historical-corrective-rebind-support.ts';

export function parentManifestDigestFor(config: AgentRuntimeConfig): string {
  const live = livePlanes(config),
    bundle = config.runtime.bundle,
    inputs = live.entries.map((entry) => ({
      path: entry.path.slice(bundle.length + 1),
      bytes: entry.bytes ?? 1,
      sha256: digestOf('parent:' + entry.path),
    }));

  return snapshotRuntimeManifestSources({ schema: 'VidaStandaloneBuild/v1', inputs }, bundle, [...live.codePaths])
    .digest;
}

/** Fabricate a closed-config rebind proof (bundle-delivering branch) with retained manifests. */
export function historicalRebindProof(input: {
  readonly root: string;
  readonly workspaceId: string;
  readonly identity: {
    readonly repository_id: string;
    readonly project_ids: readonly string[];
    readonly work_id: string;
  };
  readonly config: AgentRuntimeConfig;
  readonly baselineConfigDigest: string;
  readonly targetConfigDigest: string;
  readonly baselineYaml: string;
  readonly integrationsDigest: string;
  readonly live: ReturnType<typeof livePlanes>;
  readonly intakePaths: readonly string[];
  readonly intakeRef: { readonly path: string; readonly sha256: string };
}): DeliveredContinuationProof {
  const operationId = 'historical-rebind-' + randomUUID(),
    systemUpdateId = 'historical-system-update-' + randomUUID(),
    directory = `.agent/work/${operationId}`,
    bundle = input.config.runtime.bundle,
    initializationSchemaDigest = digestOf('initialization-schema:' + operationId),
    plan = {
      operation_id: operationId,
      actor: 'fixture:a2',
      instruction_ref: 'fixture:a2-rebind',
      created_at: new Date().toISOString(),
      repository_root: input.root,
      repository_id: input.identity.repository_id,
      project_ids: [...input.identity.project_ids],
      workspace_id: input.workspaceId,
      baseline_yaml: input.baselineYaml,
      target_yaml: '# fixture target configuration\n',
      baseline_receipt: '{}',
      old_config_digest: input.baselineConfigDigest,
      target_config_digest: input.targetConfigDigest,
      initialization_schema_digest: initializationSchemaDigest,
      selector_digest: digestOf('selector:' + operationId),
      bundle_digest: digestOf('rebind-bundle:' + operationId),
      state_digest: digestOf('state:' + operationId),
      token: randomUUID(),
    },
    planDigest = canonicalJsonDigest(plan),
    operationPath = `${directory}/runtime-config-rebind-operation.v1.json`,
    receiptPath = `${directory}/historical-rebind-receipt.json`,
    operationBytes = Buffer.from(
      json({
        schema: 'ConfigRebindOperation/v1',
        revision: 2,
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
        repository_id: input.identity.repository_id,
        project_ids: [...input.identity.project_ids],
        integrations_digest: input.integrationsDigest,
        workspace_id: input.workspaceId,
        workspace_binding_status: 'pending',
        bundle,
        config_digest: input.targetConfigDigest,
        schema_sha256: initializationSchemaDigest,
      }),
    ),
    parentInputs = input.live.entries.map((entry) => ({
      path: entry.path.slice(bundle.length + 1),
      bytes: entry.bytes ?? 1,
      sha256: digestOf('parent:' + entry.path),
    })),
    parentManifest = { schema: 'VidaStandaloneBuild/v1', inputs: parentInputs },
    parentDigest = snapshotRuntimeManifestSources(parentManifest, bundle, [...input.intakePaths]).digest,
    successorInputs = input.live.entries.map((entry) => ({
      path: entry.path.slice(bundle.length + 1),
      bytes: entry.bytes ?? 1,
      sha256: entry.sha256 ?? digestOf('missing:' + entry.path),
    })),
    successorManifest = { schema: 'VidaStandaloneBuild/v1', inputs: successorInputs },
    parentManifestRef = `${directory}/parent-manifest.json`,
    successorManifestRef = `${directory}/successor-manifest.json`,
    systemUpdateRef = `${directory}/system-update.json`,
    sourceCorrectionRef = `${directory}/source-correction.json`,
    parentBytes = Buffer.from(json(parentManifest)),
    successorBytes = Buffer.from(json(successorManifest)),
    systemUpdateBytes = Buffer.from(
      json({
        schema: 'FixtureSystemUpdate/v1',
        operation_id: systemUpdateId,
        status: 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED',
        runtime_accepted: false,
        developer_unblocked: false,
        version: '0.1.34',
      }),
    ),
    correctionEntries = [{ path: 'AGENT.sidecar.md', sha256: digestOf('correction-entry') }],
    sourceCorrectionBytes = Buffer.from(
      json({
        schema: 'FixtureSourceCorrection/v1',
        operation_id: operationId,
        commit: 'a'.repeat(40),
        project: { repository_id: input.identity.repository_id, config_digest: input.targetConfigDigest },
        source_inventory: {
          entries: correctionEntries,
          source_binding: sha(Buffer.from(JSON.stringify(correctionEntries))),
        },
      }),
    );

  mkdirSync(path.join(input.root, directory), { recursive: true });
  writeFileSync(path.join(input.root, operationPath), operationBytes);
  writeFileSync(path.join(input.root, receiptPath), receiptBytes);
  writeFileSync(path.join(input.root, parentManifestRef), parentBytes);
  writeFileSync(path.join(input.root, successorManifestRef), successorBytes);
  writeFileSync(path.join(input.root, systemUpdateRef), systemUpdateBytes);
  writeFileSync(path.join(input.root, sourceCorrectionRef), sourceCorrectionBytes);

  const transition = {
    schema: 'ConfiguredRuntimeEndpointTransition/v1' as const,
    workspace_id: input.workspaceId,
    repository_id: input.identity.repository_id,
    project_ids: [...input.identity.project_ids],
    operation_path: operationPath,
    operation_sha256: sha(operationBytes),
    operation_plan_digest: planDigest,
    operation_release_digest: digestOf('release:' + operationId),
    target_config_digest: input.targetConfigDigest,
    target_schema_digest: input.live.schemaDigest,
    target_yaml_sha256: digestOf('yaml:' + operationId),
    receipt_path: receiptPath,
    receipt_sha256: sha(receiptBytes),
    prior_runtime_code_digest: parentDigest,
    target_runtime_code_digest: input.live.codeDigest,
    parent_manifest_digest: sha(parentBytes),
    successor_manifest_digest: sha(successorBytes),
    parent_manifest_ref: parentManifestRef,
    successor_manifest_ref: successorManifestRef,
    system_update_operation_id: systemUpdateId,
    system_update_ref: systemUpdateRef,
    system_update_sha256: sha(systemUpdateBytes),
    source_correction_ref: sourceCorrectionRef,
    source_correction_sha256: sha(sourceCorrectionBytes),
    native_self_attestation_digest: digestOf('attestation:' + operationId),
    original_intake_ref: input.intakeRef.path,
    original_intake_sha256: input.intakeRef.sha256,
    runtime_accepted: false as const,
  };

  return {
    status: 'closed_config_rebind_proven',
    operation_id: operationId,
    baseline_config_digest: input.baselineConfigDigest,
    transition,
    transition_digest: canonicalJsonDigest(transition),
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  };
}
