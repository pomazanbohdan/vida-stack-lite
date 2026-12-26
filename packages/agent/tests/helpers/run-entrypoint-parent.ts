import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { repairAuthority } from '../../bin/run.ts';
import { record } from './run-entrypoint-shared.ts';
import { authorityRecordDigest } from './run-entrypoint-forward.ts';

const buildRepairParentFixture = (
  root: string,
  parentManifest: {
    schema: string;
    files: { path: string; sha256: string; size: number }[];
    unresolved_integration_paths: unknown[];
  },
  successorManifest: {
    schema: string;
    files: { path: string; sha256: string; size: number }[];
    unresolved_integration_paths: unknown[];
  },
) => {
  const parentGeneration = 'fixture-forward-parent';
  const repairGeneration = 'fixture-forward-repair';
  const archiveManifestSha256 = 'a'.repeat(64);
  const parentManifestSha256 = authorityRecordDigest(parentManifest);
  const successorManifestSha256 = authorityRecordDigest(successorManifest);
  const parentLauncher = parentManifest.files.find((entry) => entry.path === 'vida-agent/bin/run.mjs');
  const successorLauncher = successorManifest.files.find((entry) => entry.path === 'vida-agent/bin/run.mjs');

  if (!parentLauncher || !successorLauncher) throw new Error('repair fixture launcher entry is missing');
  const parentRoot = path.join(root, '.agent', 'cutover', parentGeneration);
  const repairRoot = path.join(root, '.agent', 'cutover', repairGeneration);
  mkdirSync(parentRoot, { recursive: true });
  mkdirSync(repairRoot, { recursive: true });

  const parentEvidence = Object.fromEntries(
    ['parity', 'security', 'assurance', 'rollback', 'dev', 'staged_runtime'].map((kind) => {
      const relativePath = `.agent/cutover/${parentGeneration}/${kind}-evidence.json`;
      const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
      writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

      return [
        kind,
        {
          actor: 'fixture-owner',
          path: relativePath,
          pointer: `fixture:${kind}`,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          status: 'passed',
        },
      ];
    }),
  );

  const parentIntent = {
    schema: 'ActiveRuntimeSelector/v1',
    generation: parentGeneration,
    runtime: 'vida-agent',
    bundle_root: 'vida-agent',
    config_path: 'agent-runtime.config.v1.yaml',
    archive_manifest_sha256: archiveManifestSha256,
    plan_sha256: 'b'.repeat(64),
    payload_manifest_sha256: parentManifestSha256,
    state_policy: 'clean_start_no_ticket_transfer',
  };

  const parentDecision = {
    schema: 'VidaCutoverActivationDecision/v1',
    actor: 'fixture-owner',
    cutover_id: parentGeneration,
    evidence: parentEvidence,
    outcome: 'approved',
    payload_manifest_sha256: parentManifestSha256,
    plan_sha256: parentIntent.plan_sha256,
    pointer: 'fixture:prepared-parent',
    selector_intent_sha256: authorityRecordDigest(parentIntent),
  };

  const parentSelector = {
    ...parentIntent,
    activation_decision_sha256: authorityRecordDigest(parentDecision),
  };

  const parentSelectorSha = authorityRecordDigest(parentSelector);

  const parentLock = {
    schema: 'VidaCutoverMaintenanceLock/v1',
    cutover_id: parentGeneration,
    operator: 'fixture-owner',
    attestation: 'old_runtime_quiesced',
    archive_manifest_sha256: archiveManifestSha256,
    plan_sha256: parentSelector.plan_sha256,
    payload_manifest_sha256: parentManifestSha256,
    expected_file_count: 0,
    archive_manifest: { manifest_sha256: archiveManifestSha256 },
    plan: {
      schema: 'VidaPreparedInstallPlan/v1',
      plan_sha256: parentSelector.plan_sha256,
      payload_manifest_sha256: parentManifestSha256,
      archive_manifest_sha256: archiveManifestSha256,
    },
    state_policy: parentSelector.state_policy,
    activation_decision_path: `.agent/cutover/${parentGeneration}/activation-decision.v1.json`,
    activation_decision_sha256: parentSelector.activation_decision_sha256,
  };

  const parentCutoff = {
    schema: 'VidaNewWorkCutoffWitness/v1',
    generation: parentGeneration,
    selector_sha256: parentSelectorSha,
    first_admitted_work_attempt: null,
  };

  for (const [name, value] of [
    [
      'selector-commit.json',
      {
        schema: 'VidaPreparedSelectorCommit/v1',
        cutover_id: parentGeneration,
        plan_sha256: parentSelector.plan_sha256,
        activation_decision_sha256: parentSelector.activation_decision_sha256,
        selector_sha256: parentSelectorSha,
      },
    ],
    ['activation-decision.v1.json', parentDecision],
    [
      'prepared-install.json',
      {
        schema: 'VidaPreparedInstallJournal/v1',
        cutover_id: parentGeneration,
        plan_sha256: parentSelector.plan_sha256,
        archive_manifest_sha256: archiveManifestSha256,
        payload_manifest_sha256: parentManifestSha256,
        archive_scope: 'fixture-parent-scope',
        state_policy: parentSelector.state_policy,
        status: 'installing',
      },
    ],
    [
      'install-ready.json',
      {
        schema: 'VidaPreparedInstallReady/v1',
        cutover_id: parentGeneration,
        plan_sha256: parentSelector.plan_sha256,
        archive_scope: 'fixture-parent-scope',
        state_policy: parentSelector.state_policy,
        status: 'ready_for_selector',
      },
    ],
    ['maintenance-lock.released.v1.json', parentLock],
    [
      'maintenance-release.v1.json',
      {
        schema: 'VidaCutoverMaintenanceRelease/v1',
        cutover_id: parentGeneration,
        operator: 'fixture-owner',
        lock_sha256: authorityRecordDigest(parentLock),
        status: 'released_by_explicit_operator_action',
      },
    ],
    ['cutoff-witness.json', parentCutoff],
  ] as const)
    writeFileSync(path.join(parentRoot, name), record(value));

  const repairEvidence = ['assurance', 'correctness', 'security'].map((kind) => {
    const relativePath = `.agent/cutover/${repairGeneration}/${kind}-evidence.json`;
    const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
    writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

    return { kind, path: relativePath, sha256: createHash('sha256').update(bytes).digest('hex'), status: 'passed' };
  });

  const authorization = {
    schema: 'VidaActiveLauncherRepairAuthorization/v1',
    repair_id: repairGeneration,
    operator: 'fixture-owner',
    outcome: 'approved',
    pointer: 'fixture:forward-parent-repair',
    old_generation: parentGeneration,
    old_selector_sha256: parentSelectorSha,
    old_payload_manifest_sha256: parentManifestSha256,
    old_launcher_sha256: parentLauncher.sha256,
    new_payload_manifest_sha256: successorManifestSha256,
    new_launcher_sha256: successorLauncher.sha256,
    evidence: repairEvidence,
  };

  const repairPlan = {
    schema: 'VidaActiveLauncherRepairPlan/v1',
    repair_id: repairGeneration,
    operator: 'fixture-owner',
    parent_cutover_id: parentGeneration,
    parent_selector_sha256: parentSelectorSha,
    parent_payload_manifest_sha256: parentManifestSha256,
    parent_launcher_sha256: parentLauncher.sha256,
    successor_payload_manifest_sha256: successorManifestSha256,
    successor_launcher_sha256: successorLauncher.sha256,
    archive_manifest_sha256: archiveManifestSha256,
    authorization_sha256: authorityRecordDigest(authorization),
  };

  const selectorIntent: Parameters<typeof repairAuthority>[1] = {
    schema: 'ActiveRuntimeSelector/v1',
    generation: repairGeneration,
    runtime: 'vida-agent',
    bundle_root: 'vida-agent',
    config_path: 'agent-runtime.config.v1.yaml',
    archive_manifest_sha256: archiveManifestSha256,
    plan_sha256: authorityRecordDigest(repairPlan),
    payload_manifest_sha256: successorManifestSha256,
    state_policy: 'clean_start_no_ticket_transfer',
  };

  const decision = {
    schema: 'VidaActiveLauncherRepairDecision/v1',
    repair_id: repairGeneration,
    operator: 'fixture-owner',
    plan_sha256: selectorIntent.plan_sha256,
    authorization_sha256: repairPlan.authorization_sha256,
    selector_intent_sha256: authorityRecordDigest(selectorIntent),
    outcome: 'approved',
  };

  const selector = { ...selectorIntent, activation_decision_sha256: authorityRecordDigest(decision) };
  const selectorSha = authorityRecordDigest(selector);

  const lock = {
    schema: 'VidaActiveLauncherRepairMaintenance/v1',
    repair_id: repairGeneration,
    operator: 'fixture-owner',
    plan_sha256: selector.plan_sha256,
    decision_sha256: selector.activation_decision_sha256,
    selector_sha256: selectorSha,
  };

  const cutoff = {
    schema: 'VidaNewWorkCutoffWitness/v1',
    generation: repairGeneration,
    selector_sha256: selectorSha,
    first_admitted_work_attempt: null,
  };

  const release = {
    schema: 'VidaActiveLauncherRepairRelease/v1',
    repair_id: repairGeneration,
    operator: 'fixture-owner',
    lock_sha256: authorityRecordDigest(lock),
    status: 'released_by_explicit_operator_action',
  };

  for (const [name, value] of [
    ['repair-plan.v1.json', repairPlan],
    ['repair-authorization.v1.json', authorization],
    ['repair-decision.v1.json', decision],
    [
      'repair-selector-commit.v1.json',
      {
        schema: 'VidaActiveLauncherRepairSelectorCommit/v1',
        repair_id: repairGeneration,
        plan_sha256: selector.plan_sha256,
        decision_sha256: selector.activation_decision_sha256,
        selector_sha256: selectorSha,
      },
    ],
    ['parent-selector.v1.json', parentSelector],
    ['parent-payload.manifest.v1.json', parentManifest],
    ['successor-payload.manifest.v1.json', successorManifest],
    ['maintenance-lock.released.v1.json', lock],
    ['maintenance-release.v1.json', release],
    ['cutoff-witness.json', cutoff],
  ] as const)
    writeFileSync(path.join(repairRoot, name), record(value));

  return { selector, selectorSha, cutoffSha: authorityRecordDigest(cutoff), repairRoot };
};

export { buildRepairParentFixture };
