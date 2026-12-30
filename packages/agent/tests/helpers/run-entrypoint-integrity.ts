import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { createServer } from 'node:net';
import path from 'node:path';
import { advanceCutoff, forwardUpdateAuthority, repairAuthority } from '../../bin/run.ts';
import { parseJsonUnknown, requireRecord } from './run-entrypoint-test-support.ts';
import { packageRoot, record, repositoryRoot, snapshotAuthorityFixture } from './run-entrypoint-shared.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  authorityBytesDigest,
  authorityRecordDigest,
  buildForwardLeafFixture,
  snapshotAuthorityMetadata,
  authorityFailure,
} from './run-entrypoint-forward.ts';

async function checkAuthorityInputIntegrity() {
  for (const scenario of [
    'parent-evidence-mismatch',
    'repair-review-entry-status',
    'repair-review-duplicate-path',
    'repair-review-extra-field',
    'repair-parent-selector-extra-field',
    'repair-default-installed-bundle',
    'repair-payload-delta-mismatch',
    'repair-installed-payload-drift',
    'repair-maintenance-lock-active',
    'repair-release-proof-extra-field',
    'repair-cutoff-admitted-attempt',
    'malformed-source-path',
    'malformed-payload-manifest',
    'duplicate-payload-path',
    'forward-leaf',
    'forward-payload-manifest-digest',
    'forward-installed-bundle-inventory-mismatch',
    'forward-installed-bundle-symlink',
    'forward-parent-cutoff-drift',
    'forward-parent-authority-ambiguous',
    'forward-preserved-output-overbound',
    'forward-partial-integration-retirement',
    'forward-preserved-output-pointer-mismatch',
    'forward-generated-root-agents-added',
    'forward-generated-root-agents-provenance-mismatch',
    'forward-generated-root-agents-installed-drift',
    'forward-generated-root-agents-parent-lineage',
    'forward-source-provenance-mismatch',
    'forward-installed-bundle-leaf-drift',
    'forward-changed-path-proof-mismatch',
    ...(process.platform === 'win32' ? [] : (['forward-installed-bundle-unsupported-node'] as const)),
    'forward-documentation-path-refusal',
    'forward-documentation-baseline-path-non-string',
    'forward-documentation-baseline-work-id-mismatch',
    'forward-documentation-evidence-under-bound',
    'forward-documentation-evidence-over-bound',
  ] as const) {
    const root = mkdtempSync(
      path.join(
        tmpdir(),
        scenario === 'forward-installed-bundle-unsupported-node' ? 'vuns-' : `vida-repair-${scenario}-`,
      ),
    );

    let completed = false;
    let unsupportedNodeServer: ReturnType<typeof createServer> | null = null;
    let unsupportedNodePath: string | null = null;

    try {
      const parentGeneration = 'fixture-repair-parent';
      const childGeneration = 'fixture-repair-child';
      const parentRoot = path.join(root, '.agent', 'cutover', parentGeneration);
      const childRoot = path.join(root, '.agent', 'cutover', childGeneration);
      mkdirSync(parentRoot, { recursive: true });
      mkdirSync(childRoot, { recursive: true });
      const archiveManifestSha256 = 'a'.repeat(64);
      const parentLauncherSha256 = 'c'.repeat(64);
      const successorLauncherBytes = Buffer.from('x');
      const successorLauncherSha256 = createHash('sha256').update(successorLauncherBytes).digest('hex');
      const sharedPayloadSha256 = '1'.repeat(64);
      const changelogPath = 'docs/agent-instructions/agent-instructions.changelog.jsonl';
      const documentationPath = 'docs/agent-instructions/documentation-policy.v1.json';
      const changelogBytes = Buffer.from('installed changelog fixture\n');
      const stagedChangelogBytes = Buffer.from('staged changelog fixture\n');
      const documentationOldBytes = Buffer.from('old documentation policy fixture\n');
      const documentationNewBytes = Buffer.from('forwarded documentation policy fixture\n');

      const documentationChange =
        scenario === 'forward-documentation-path-refusal' ||
        scenario === 'forward-documentation-baseline-path-non-string' ||
        scenario === 'forward-documentation-baseline-work-id-mismatch' ||
        scenario === 'forward-documentation-evidence-under-bound' ||
        scenario === 'forward-documentation-evidence-over-bound'
          ? { path: documentationPath, bytes: documentationNewBytes }
          : null;

      const forwardScenario =
        scenario === 'forward-leaf' ||
        scenario === 'forward-payload-manifest-digest' ||
        scenario === 'forward-installed-bundle-inventory-mismatch' ||
        scenario === 'forward-installed-bundle-symlink' ||
        scenario === 'forward-parent-cutoff-drift' ||
        scenario === 'forward-parent-authority-ambiguous' ||
        scenario === 'forward-preserved-output-overbound' ||
        scenario === 'forward-partial-integration-retirement' ||
        scenario === 'forward-preserved-output-pointer-mismatch' ||
        scenario === 'forward-generated-root-agents-added' ||
        scenario === 'forward-generated-root-agents-provenance-mismatch' ||
        scenario === 'forward-generated-root-agents-installed-drift' ||
        scenario === 'forward-generated-root-agents-parent-lineage' ||
        scenario === 'forward-source-provenance-mismatch' ||
        scenario === 'forward-installed-bundle-leaf-drift' ||
        scenario === 'forward-changed-path-proof-mismatch' ||
        scenario === 'forward-installed-bundle-unsupported-node' ||
        scenario === 'repair-default-installed-bundle' ||
        scenario === 'repair-installed-payload-drift' ||
        scenario === 'repair-maintenance-lock-active' ||
        documentationChange !== null;

      const configBytes = forwardScenario
        ? Buffer.from(
            readFileSync(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8').replaceAll(
              '{{BUNDLE}}',
              'vida-agent',
            ),
          )
        : null;

      const configSha256 = configBytes ? authorityBytesDigest(configBytes) : null;

      const generatedRootAgentsScenario =
        scenario === 'forward-generated-root-agents-added' ||
        scenario === 'forward-generated-root-agents-provenance-mismatch' ||
        scenario === 'forward-generated-root-agents-installed-drift' ||
        scenario === 'forward-generated-root-agents-parent-lineage';

      const agentsTemplatePath = 'vida-agent/templates/AGENTS.template.md';

      const agentsTemplateBytes = generatedRootAgentsScenario
        ? readFileSync(path.join(packageRoot, 'templates/AGENTS.template.md'))
        : null;

      const agentsTemplateSha256 = agentsTemplateBytes ? authorityBytesDigest(agentsTemplateBytes) : null;

      const generatedRootAgentsBytes = agentsTemplateBytes
        ? Buffer.from(agentsTemplateBytes.toString('utf8').replaceAll('{{BUNDLE}}', 'vida-agent'))
        : null;

      const agentsTemplateEntry =
        agentsTemplateBytes && agentsTemplateSha256
          ? {
              path: agentsTemplatePath,
              sha256: agentsTemplateSha256,
              size: agentsTemplateBytes.length,
              source_path: agentsTemplatePath,
              source_sha256: agentsTemplateSha256,
            }
          : null;

      const sidecarBytes =
        scenario === 'forward-partial-integration-retirement'
          ? readFileSync(path.join(packageRoot, '..', '..', 'AGENT.sidecar.md'))
          : null;

      const sidecarManifestEntry = sidecarBytes
        ? {
            path: 'AGENT.sidecar.md',
            sha256: authorityBytesDigest(sidecarBytes),
            size: sidecarBytes.length,
          }
        : null;

      const stagedChangelogSha256 = authorityBytesDigest(stagedChangelogBytes);

      const preservedMutableOutput =
        configSha256 === null || generatedRootAgentsScenario
          ? null
          : {
              path: changelogPath,
              config_path: 'agent-runtime.config.v1.yaml',
              config_pointer:
                scenario === 'forward-preserved-output-pointer-mismatch'
                  ? 'research_decision.paths.wrong'
                  : 'research_decision.paths.changelog',
              config_sha256: configSha256,
              staged_sha256: stagedChangelogSha256,
              installed_sha256_at_inspection: authorityBytesDigest(changelogBytes),
            };

      const preservedManifestEntries =
        configSha256 === null || !configBytes
          ? []
          : [
              { path: 'agent-runtime.config.v1.yaml', sha256: configSha256, size: configBytes.length },
              { path: changelogPath, sha256: stagedChangelogSha256, size: stagedChangelogBytes.length },
            ];

      if (configBytes) {
        mkdirSync(path.dirname(path.join(root, changelogPath)), { recursive: true });
        writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), configBytes);
        writeFileSync(path.join(root, changelogPath), changelogBytes);
      }

      if (sidecarManifestEntry && sidecarBytes) writeFileSync(path.join(root, sidecarManifestEntry.path), sidecarBytes);

      if (agentsTemplateEntry && agentsTemplateBytes && generatedRootAgentsBytes) {
        mkdirSync(path.dirname(path.join(root, agentsTemplatePath)), { recursive: true });
        writeFileSync(path.join(root, agentsTemplatePath), agentsTemplateBytes);
        writeFileSync(path.join(root, 'AGENTS.md'), generatedRootAgentsBytes);
      }

      if (documentationChange) {
        mkdirSync(path.dirname(path.join(root, documentationChange.path)), { recursive: true });
        writeFileSync(path.join(root, documentationChange.path), documentationChange.bytes);
      }

      const parentManifest = {
        schema: 'VidaAgentPreparedPayload/v1',
        files: [
          { path: 'fixture/payload.json', sha256: sharedPayloadSha256, size: 1, source_sha256: sharedPayloadSha256 },
          {
            path: 'vida-agent/bin/run.mjs',
            sha256: parentLauncherSha256,
            size: 1,
            source_sha256: parentLauncherSha256,
          },
          ...(documentationChange
            ? [
                {
                  path: documentationChange.path,
                  sha256: authorityBytesDigest(documentationOldBytes),
                  size: documentationOldBytes.length,
                  source_sha256: authorityBytesDigest(documentationOldBytes),
                },
              ]
            : []),
          ...preservedManifestEntries,
          ...(agentsTemplateEntry ? [agentsTemplateEntry] : []),
          ...(sidecarManifestEntry ? [sidecarManifestEntry] : []),
        ],
        unresolved_integration_paths: [],
      };

      const successorPayloadEntry = {
        path: 'fixture/payload.json',
        sha256: scenario === 'repair-payload-delta-mismatch' ? '2'.repeat(64) : sharedPayloadSha256,
        size: 1,
        source_path:
          forwardScenario ||
          scenario === 'duplicate-payload-path' ||
          scenario === 'repair-payload-delta-mismatch' ||
          scenario === 'repair-release-proof-extra-field' ||
          scenario === 'repair-cutoff-admitted-attempt'
            ? 'fixture/payload.json'
            : '../outside',
        source_sha256: scenario === 'repair-payload-delta-mismatch' ? '2'.repeat(64) : sharedPayloadSha256,
      };

      const successorManifest = {
        schema: 'VidaAgentPreparedPayload/v1',
        files: [
          successorPayloadEntry,
          ...(scenario === 'duplicate-payload-path' ? [successorPayloadEntry] : []),
          ...(documentationChange
            ? [
                {
                  path: documentationChange.path,
                  sha256: authorityBytesDigest(documentationOldBytes),
                  size: documentationOldBytes.length,
                  source_sha256: authorityBytesDigest(documentationOldBytes),
                },
              ]
            : []),
          ...preservedManifestEntries,
          ...(agentsTemplateEntry ? [agentsTemplateEntry] : []),
          ...(sidecarManifestEntry ? [sidecarManifestEntry] : []),
          {
            path: 'vida-agent/bin/run.mjs',
            sha256: successorLauncherSha256,
            size: 1,
            source_sha256: successorLauncherSha256,
          },
        ],
        unresolved_integration_paths: scenario === 'malformed-payload-manifest' ? ['fixture unresolved path'] : [],
      };

      const parentPayloadManifestSha256 = authorityRecordDigest(parentManifest);
      const successorPayloadManifestSha256 = authorityRecordDigest(successorManifest);

      const parentIntent = {
        schema: 'ActiveRuntimeSelector/v1',
        generation: parentGeneration,
        runtime: 'vida-agent',
        bundle_root: 'vida-agent',
        config_path: 'agent-runtime.config.v1.yaml',
        archive_manifest_sha256: archiveManifestSha256,
        plan_sha256: 'f'.repeat(64),
        payload_manifest_sha256: parentPayloadManifestSha256,
        state_policy: 'clean_start_no_ticket_transfer',
      };

      if (scenario === 'repair-parent-selector-extra-field')
        Object.assign(parentIntent, { unexpected_field: 'fixture' });

      const parentEvidence = Object.fromEntries(
        ['parity', 'security', 'assurance', 'rollback', 'dev', 'staged_runtime'].map((kind, index) => {
          const relativePath = `.agent/cutover/${parentGeneration}/${kind}-evidence.json`;
          const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
          writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

          return [
            kind,
            {
              actor: 'untrusted fixture datum',
              path: relativePath,
              pointer: `fixture:untrusted-parent-${kind}`,
              sha256:
                scenario === 'parent-evidence-mismatch' && index === 0
                  ? '0'.repeat(64)
                  : createHash('sha256').update(bytes).digest('hex'),
              status: 'passed',
            },
          ];
        }),
      );

      const parentDecision = {
        schema: 'VidaCutoverActivationDecision/v1',
        actor: 'untrusted fixture datum',
        cutover_id: parentGeneration,
        evidence: parentEvidence,
        outcome: 'approved',
        payload_manifest_sha256: parentIntent.payload_manifest_sha256,
        plan_sha256: parentIntent.plan_sha256,
        pointer: 'fixture:untrusted-parent-decision',
        selector_intent_sha256: authorityRecordDigest(parentIntent),
      };

      const parentSelector = {
        ...parentIntent,
        activation_decision_sha256: authorityRecordDigest(parentDecision),
      };

      const parentSha = authorityRecordDigest(parentSelector);

      const parentCommit = {
        schema: 'VidaPreparedSelectorCommit/v1',
        cutover_id: parentGeneration,
        plan_sha256: parentSelector.plan_sha256,
        activation_decision_sha256: parentSelector.activation_decision_sha256,
        selector_sha256: parentSha,
      };

      const parentJournal = {
        schema: 'VidaPreparedInstallJournal/v1',
        cutover_id: parentGeneration,
        plan_sha256: parentSelector.plan_sha256,
        archive_manifest_sha256: archiveManifestSha256,
        payload_manifest_sha256: parentPayloadManifestSha256,
        archive_scope: 'fixture-parent-scope',
        state_policy: parentSelector.state_policy,
        status: 'installing',
      };

      const parentReady = {
        schema: 'VidaPreparedInstallReady/v1',
        cutover_id: parentGeneration,
        plan_sha256: parentSelector.plan_sha256,
        archive_scope: parentJournal.archive_scope,
        state_policy: parentSelector.state_policy,
        status: 'ready_for_selector',
      };

      const parentLock = {
        schema: 'VidaCutoverMaintenanceLock/v1',
        cutover_id: parentGeneration,
        operator: 'fixture-owner',
        attestation: 'old_runtime_quiesced',
        archive_manifest_sha256: archiveManifestSha256,
        plan_sha256: parentSelector.plan_sha256,
        payload_manifest_sha256: parentPayloadManifestSha256,
        expected_file_count: 0,
        archive_manifest: { manifest_sha256: archiveManifestSha256 },
        plan: {
          schema: 'VidaPreparedInstallPlan/v1',
          plan_sha256: parentSelector.plan_sha256,
          payload_manifest_sha256: parentPayloadManifestSha256,
          archive_manifest_sha256: archiveManifestSha256,
        },
        state_policy: parentSelector.state_policy,
        activation_decision_path: `.agent/cutover/${parentGeneration}/activation-decision.v1.json`,
        activation_decision_sha256: parentSelector.activation_decision_sha256,
      };

      const parentRelease = {
        schema: 'VidaCutoverMaintenanceRelease/v1',
        cutover_id: parentGeneration,
        operator: parentLock.operator,
        lock_sha256: authorityRecordDigest(parentLock),
        status: 'released_by_explicit_operator_action',
      };

      const parentCutoff = {
        schema: 'VidaNewWorkCutoffWitness/v1',
        generation: parentGeneration,
        selector_sha256: parentSha,
        first_admitted_work_attempt: null,
      };

      writeFileSync(path.join(root, '.agent', 'cutover', 'active-runtime-selector.v1.json'), record(parentSelector));

      for (const [name, value] of [
        ['selector-commit.json', parentCommit],
        ['activation-decision.v1.json', parentDecision],
        ['prepared-install.json', parentJournal],
        ['install-ready.json', parentReady],
        ['maintenance-lock.released.v1.json', parentLock],
        ['maintenance-release.v1.json', parentRelease],
        ['cutoff-witness.json', parentCutoff],
      ] as const)
        writeFileSync(path.join(parentRoot, name), record(value));

      const childEvidence = ['assurance', 'correctness', 'security'].map((kind) => {
        const relativePath = `.agent/cutover/${childGeneration}/${kind}-evidence.json`;
        const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
        writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

        return {
          kind,
          path: relativePath,
          sha256: createHash('sha256').update(bytes).digest('hex'),
          status: scenario === 'repair-review-entry-status' && kind === 'assurance' ? 'failed' : 'passed',
        };
      });

      if (scenario === 'repair-review-extra-field') {
        const [entry] = childEvidence;
        assert.ok(entry);
        Object.assign(entry, { unexpected: true });
      }

      if (scenario === 'repair-review-duplicate-path') {
        const [first, second] = childEvidence;
        assert.ok(first && second);
        second.path = first.path;
        second.sha256 = first.sha256;
      }

      const repairAuthorization = {
        schema: 'VidaActiveLauncherRepairAuthorization/v1',
        repair_id: childGeneration,
        operator: 'fixture-owner',
        outcome: 'approved',
        pointer: 'fixture:untrusted-child-parser-input',
        old_generation: parentGeneration,
        old_selector_sha256: parentSha,
        old_payload_manifest_sha256: parentPayloadManifestSha256,
        old_launcher_sha256: parentLauncherSha256,
        new_payload_manifest_sha256: successorPayloadManifestSha256,
        new_launcher_sha256: successorLauncherSha256,
        evidence: childEvidence,
      };

      const repairPlan = {
        schema: 'VidaActiveLauncherRepairPlan/v1',
        repair_id: childGeneration,
        operator: 'fixture-owner',
        parent_cutover_id: parentGeneration,
        parent_selector_sha256: parentSha,
        parent_payload_manifest_sha256: parentPayloadManifestSha256,
        parent_launcher_sha256: parentLauncherSha256,
        successor_payload_manifest_sha256: successorPayloadManifestSha256,
        successor_launcher_sha256: successorLauncherSha256,
        archive_manifest_sha256: archiveManifestSha256,
        authorization_sha256: authorityRecordDigest(repairAuthorization),
      };

      const childIntent: Parameters<typeof repairAuthority>[1] = {
        schema: 'ActiveRuntimeSelector/v1',
        generation: childGeneration,
        runtime: 'vida-agent',
        bundle_root: 'vida-agent',
        config_path: 'agent-runtime.config.v1.yaml',
        archive_manifest_sha256: archiveManifestSha256,
        plan_sha256: authorityRecordDigest(repairPlan),
        payload_manifest_sha256: successorPayloadManifestSha256,
        state_policy: 'clean_start_no_ticket_transfer',
      };

      const repairDecision = {
        schema: 'VidaActiveLauncherRepairDecision/v1',
        repair_id: childGeneration,
        operator: 'fixture-owner',
        plan_sha256: childIntent.plan_sha256,
        authorization_sha256: repairPlan.authorization_sha256,
        selector_intent_sha256: authorityRecordDigest(childIntent),
        outcome: 'approved',
      };

      const childSelector = {
        ...childIntent,
        activation_decision_sha256: authorityRecordDigest(repairDecision),
      };

      const childSha = authorityRecordDigest(childSelector);

      const repairLock = {
        schema: 'VidaActiveLauncherRepairMaintenance/v1',
        repair_id: childGeneration,
        operator: repairPlan.operator,
        plan_sha256: childSelector.plan_sha256,
        decision_sha256: childSelector.activation_decision_sha256,
        selector_sha256: childSha,
      };

      const repairRelease = {
        schema: 'VidaActiveLauncherRepairRelease/v1',
        repair_id: childGeneration,
        operator: repairLock.operator,
        lock_sha256: authorityRecordDigest(repairLock),
        status: 'released_by_explicit_operator_action',
      };

      const repairCutoff = {
        schema: 'VidaNewWorkCutoffWitness/v1',
        generation: childGeneration,
        selector_sha256: childSha,
        first_admitted_work_attempt: null,
      };

      if (scenario === 'repair-release-proof-extra-field') Object.assign(repairCutoff, { unexpected_field: 'fixture' });

      const childCommit = {
        schema: 'VidaActiveLauncherRepairSelectorCommit/v1',
        repair_id: childGeneration,
        plan_sha256: childSelector.plan_sha256,
        decision_sha256: childSelector.activation_decision_sha256,
        selector_sha256: childSha,
      };

      writeFileSync(path.join(childRoot, 'repair-plan.v1.json'), record(repairPlan));
      writeFileSync(path.join(childRoot, 'repair-authorization.v1.json'), record(repairAuthorization));
      writeFileSync(path.join(childRoot, 'repair-decision.v1.json'), record(repairDecision));
      writeFileSync(path.join(childRoot, 'repair-selector-commit.v1.json'), record(childCommit));
      writeFileSync(path.join(childRoot, 'parent-selector.v1.json'), record(parentSelector));
      writeFileSync(path.join(childRoot, 'parent-payload.manifest.v1.json'), record(parentManifest));
      writeFileSync(path.join(childRoot, 'successor-payload.manifest.v1.json'), record(successorManifest));
      writeFileSync(path.join(childRoot, 'maintenance-lock.released.v1.json'), record(repairLock));
      writeFileSync(path.join(childRoot, 'maintenance-release.v1.json'), record(repairRelease));
      writeFileSync(path.join(childRoot, 'cutoff-witness.json'), record(repairCutoff));

      if (scenario === 'repair-maintenance-lock-active')
        writeFileSync(path.join(childRoot, 'maintenance-lock.v1.json'), record(repairLock));

      const buildScenarioForwardLeaf = (
        parentSelector: Parameters<typeof forwardUpdateAuthority>[1],
        parentSelectorSha: string,
        parentCutoffSha: string,
        parentManifest: Parameters<typeof buildForwardLeafFixture>[4],
        generation: string,
        launcher: Uint8Array,
        additionalSuccessorFiles: {
          path: string;
          bytes: Uint8Array;
          source_path: string;
          source_sha256: string;
        }[] = [],
      ) =>
        buildForwardLeafFixture(
          root,
          parentSelector,
          parentSelectorSha,
          parentCutoffSha,
          parentManifest,
          preservedMutableOutput ?? undefined,
          documentationChange ?? undefined,
          {
            generation,
            launcher,
            additionalPreservedMutableOutputs:
              scenario === 'forward-preserved-output-overbound' && preservedMutableOutput
                ? [preservedMutableOutput]
                : [],
            additionalRetiredPaths: scenario === 'forward-partial-integration-retirement' ? ['AGENT.sidecar.md'] : [],
            additionalSuccessorFiles,
            omitPlanChangedPaths: scenario === 'forward-changed-path-proof-mismatch' ? ['vida-agent/bin/run.mjs'] : [],
          },
        );

      const forwardRoot = path.join(root, '.agent', 'cutover', 'fixture-forward-leaf');

      const generatedAgentsSuccessorFile =
        generatedRootAgentsScenario && generatedRootAgentsBytes && agentsTemplateSha256
          ? [
              {
                path: 'AGENTS.md',
                bytes: generatedRootAgentsBytes,
                source_path: agentsTemplatePath,
                source_sha256:
                  scenario === 'forward-generated-root-agents-provenance-mismatch'
                    ? '0'.repeat(64)
                    : agentsTemplateSha256,
              },
            ]
          : [];

      const sourceProvenanceSuccessorFile =
        scenario === 'forward-source-provenance-mismatch'
          ? [
              {
                path: 'vida-agent/forward-source-provenance.txt',
                bytes: Buffer.from('forward source provenance fixture\n'),
                source_path: 'vida-agent/forward-source-provenance.txt',
                source_sha256: authorityBytesDigest(Buffer.from('different source preimage\n')),
              },
            ]
          : [];

      const changedPathProofBytes = Buffer.from('forward selector proof fixture\n');

      const changedPathProofSuccessorFile =
        scenario === 'forward-changed-path-proof-mismatch'
          ? [
              {
                path: 'vida-agent/forward-selector-proof.txt',
                bytes: changedPathProofBytes,
                source_path: 'vida-agent/forward-selector-proof.txt',
                source_sha256: authorityBytesDigest(changedPathProofBytes),
              },
            ]
          : [];

      let generatedRootParentForwardFixture: ReturnType<typeof buildForwardLeafFixture> | null = null;
      let forwardFixture: ReturnType<typeof buildForwardLeafFixture> | null = null;

      if (scenario === 'forward-generated-root-agents-parent-lineage') {
        assert.ok(generatedRootAgentsBytes);
        assert.ok(agentsTemplateSha256);
        generatedRootParentForwardFixture = buildScenarioForwardLeaf(
          childSelector,
          childSha,
          authorityRecordDigest(repairCutoff),
          successorManifest,
          'fixture-forward-generated-parent',
          Buffer.from('fixture generated-root parent launcher\n'),
          generatedAgentsSuccessorFile,
        );
        forwardFixture = buildScenarioForwardLeaf(
          generatedRootParentForwardFixture.selector,
          generatedRootParentForwardFixture.selectorSha,
          generatedRootParentForwardFixture.cutoffSha,
          generatedRootParentForwardFixture.successorManifest,
          'fixture-forward-leaf',
          Buffer.from('fixture generated-root lineage leaf launcher\n'),
        );
      } else if (forwardScenario) {
        forwardFixture = buildScenarioForwardLeaf(
          childSelector,
          childSha,
          authorityRecordDigest(repairCutoff),
          successorManifest,
          'fixture-forward-leaf',
          scenario === 'repair-default-installed-bundle' ||
            scenario === 'repair-installed-payload-drift' ||
            scenario === 'repair-maintenance-lock-active'
            ? successorLauncherBytes
            : Buffer.from('y'),
          [...generatedAgentsSuccessorFile, ...sourceProvenanceSuccessorFile, ...changedPathProofSuccessorFile],
        );
      }

      if (scenario === 'forward-generated-root-agents-installed-drift')
        writeFileSync(path.join(root, 'AGENTS.md'), 'installed generated AGENTS drift\n');

      if (scenario === 'forward-installed-bundle-leaf-drift')
        writeFileSync(path.join(root, 'vida-agent', 'bin', 'run.mjs'), 'installed forward bundle drift\n');

      if (scenario === 'forward-changed-path-proof-mismatch')
        writeFileSync(path.join(root, 'vida-agent', 'forward-selector-proof.txt'), changedPathProofBytes);

      if (scenario === 'forward-parent-cutoff-drift') {
        assert.ok(forwardFixture);
        writeFileSync(
          path.join(childRoot, 'cutoff-witness.json'),
          record({
            ...repairCutoff,
            first_admitted_work_attempt: `fixture-repository/parent-cutoff-work/1/${'e'.repeat(64)}`,
          }),
        );
      }

      if (scenario === 'forward-parent-authority-ambiguous') {
        assert.ok(forwardFixture);
        writeFileSync(
          path.join(childRoot, 'forward-intent.v1.json'),
          record({ schema: 'VidaForwardUpdateMaintenance/v1', operation_id: parentGeneration }),
        );
      }

      if (scenario === 'forward-installed-bundle-inventory-mismatch')
        writeFileSync(path.join(root, 'vida-agent', 'bin', 'unlisted.mjs'), 'unlisted installed bundle file\n');

      if (scenario === 'forward-payload-manifest-digest') {
        assert.ok(forwardFixture);
        const manifestPath = path.join(forwardFixture.generationRoot, 'parent-payload.manifest.v1.json');
        writeFileSync(manifestPath, Buffer.concat([readFileSync(manifestPath), Buffer.from(' \n')]));
      }

      const forwardEvidencePath =
        scenario === 'forward-documentation-evidence-under-bound'
          ? 'forward-evidence-under-bound.json'
          : scenario === 'forward-documentation-evidence-over-bound'
            ? 'forward-evidence-over-bound.json'
            : null;

      if (forwardEvidencePath) {
        const evidenceFile = path.join(root, forwardEvidencePath);
        writeFileSync(evidenceFile, '');

        if (scenario === 'forward-documentation-evidence-over-bound') truncateSync(evidenceFile, 16 * 1024 * 1024 + 1);
        else writeFileSync(evidenceFile, '{}\n');
      }

      if (scenario === 'forward-documentation-baseline-work-id-mismatch') {
        const baselineBody = {
          schema: 'DocumentationClearCheckpoint/v1',
          clear_id: 'fixture-forward-baseline',
          work_id: 'fixture-forward-baseline-owner',
          source_revision: 'fixture-source-revision',
          repository_id: 'fixture-repository',
          project_id: 'fixture-project',
          project_context_digest: '1'.repeat(64),
          config_digest: '2'.repeat(64),
          scope_digest: '3'.repeat(64),
          policy_id: 'fixture-policy',
          policy_path: documentationPath,
          policy_digest: '4'.repeat(64),
          inventory_digest: '5'.repeat(64),
          documents: [],
          baseline_path: null,
          baseline_digest: null,
          phase: 'baseline',
          status: 'pass',
          required: false,
          gaps: [],
          created_at: '2026-10-24T00:00:00.000Z',
        };

        const baselinePath = path.join(root, '.agent/work/decoy/documentation-baseline-0001.v1.json');
        mkdirSync(path.dirname(baselinePath), { recursive: true });
        writeFileSync(baselinePath, record({ ...baselineBody, digest: canonicalJsonDigest(baselineBody) }));
      }

      if (documentationChange)
        writeFileSync(
          path.join(forwardRoot, 'documentation-forward.v1.json'),
          record({
            schema: 'VidaForwardLifecycleClearBinding/v1',
            baseline_path:
              scenario === 'forward-documentation-baseline-work-id-mismatch'
                ? '.agent/work/decoy/documentation-baseline-0001.v1.json'
                : scenario === 'forward-documentation-baseline-path-non-string'
                  ? null
                  : (forwardEvidencePath ??
                    `.agent/work/${childGeneration}/documentation-baseline-0001.v1.json/../refused.json`),
          }),
        );
      const bundleRoot = path.join(root, 'vida-agent');
      const bundlePaths = [bundleRoot, path.join(bundleRoot, 'bin'), path.join(bundleRoot, 'bin', 'run.mjs')];

      if (scenario === 'repair-installed-payload-drift')
        writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), Buffer.from('drifted launcher'));

      const preservedPaths = [
        ...(configBytes ? ['agent-runtime.config.v1.yaml', changelogPath] : []),
        ...(scenario === 'forward-partial-integration-retirement' ? ['AGENT.sidecar.md'] : []),
        ...(generatedRootAgentsBytes ? ['AGENTS.md'] : []),
      ].map((relative) => path.join(root, relative));

      const beforePreservedBytes = preservedPaths.map((file) => readFileSync(file));
      const beforePreservedMetadata = preservedPaths.map(snapshotAuthorityMetadata);
      const beforeBundle = forwardFixture ? snapshotAuthorityFixture(bundleRoot) : null;
      const beforeBundleMetadata = forwardFixture ? bundlePaths.map(snapshotAuthorityMetadata) : null;
      const documentationFile = documentationChange ? path.join(root, documentationChange.path) : null;
      const beforeDocumentationBytes = documentationFile ? readFileSync(documentationFile) : null;
      const beforeDocumentationMetadata = documentationFile ? snapshotAuthorityMetadata(documentationFile) : null;

      const beforeForwardEvidenceBytes = forwardEvidencePath
        ? readFileSync(path.join(root, forwardEvidencePath))
        : null;

      const beforeForwardEvidenceMetadata = forwardEvidencePath
        ? snapshotAuthorityMetadata(path.join(root, forwardEvidencePath))
        : null;

      const hostDatabasePath = path.join(root, '.agent', 'work', 'session-handoff.v1.sqlite');
      expect(existsSync(hostDatabasePath)).toBe(false);

      if (scenario === 'repair-cutoff-admitted-attempt') {
        for (const file of ['agent-runtime.config.v1.yaml', 'AGENTS.md', 'AGENT.sidecar.md'])
          writeFileSync(path.join(root, file), readFileSync(path.join(repositoryRoot, file)));
        writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(childSelector));
        await advanceCutoff(
          {
            generationRoot: childRoot,
            generation: childGeneration,
            selectorSha: childSha,
            planSha256: childSelector.plan_sha256,
            archiveManifestSha256,
            repaired: true,
            forward: false,
            currentMutableOutput: null,
          },
          {
            project_root: root,
            repository: 'fixture-repository',
            work_id: 'repair-authority-cutoff-work',
            attempt: '1',
            scope_digest: 'd'.repeat(64),
          },
        );
      }

      const before = snapshotAuthorityFixture(path.join(root, '.agent'));

      if (scenario === 'forward-installed-bundle-unsupported-node') {
        const server = createServer();
        const socketPath = path.join(bundleRoot, 'bin', 'unsupported-node.sock');
        unsupportedNodeServer = server;
        unsupportedNodePath = socketPath;
        await new Promise<void>((resolve, reject) => {
          server.once('error', reject);
          server.listen(socketPath, resolve);
        });
      }

      if (scenario === 'parent-evidence-mismatch') {
        const caught = authorityFailure(() => repairAuthority(root, childSelector, childSha, childRoot, true));

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message: 'Repair parent evidence is invalid.',
        });
      } else if (scenario === 'repair-default-installed-bundle') {
        assert.ok(beforeBundle);
        assert.ok(beforeBundleMetadata);
        expect(repairAuthority(root, childSelector, childSha, childRoot)).toBeUndefined();
        expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
        expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
      } else if (
        scenario === 'malformed-source-path' ||
        scenario === 'malformed-payload-manifest' ||
        scenario === 'duplicate-payload-path' ||
        scenario === 'repair-review-entry-status' ||
        scenario === 'repair-review-duplicate-path' ||
        scenario === 'repair-review-extra-field' ||
        scenario === 'repair-parent-selector-extra-field' ||
        scenario === 'repair-payload-delta-mismatch' ||
        scenario === 'repair-release-proof-extra-field'
      ) {
        const caught = authorityFailure(() => repairAuthority(root, childSelector, childSha, childRoot, true));

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            scenario === 'malformed-payload-manifest'
              ? 'Repair payload manifest is invalid.'
              : scenario === 'repair-review-entry-status' ||
                  scenario === 'repair-review-duplicate-path' ||
                  scenario === 'repair-review-extra-field'
                ? 'Repair review bindings are invalid.'
                : scenario === 'repair-parent-selector-extra-field'
                  ? 'Repair parent authority is invalid.'
                  : scenario === 'repair-payload-delta-mismatch'
                    ? 'Repair payload delta is invalid.'
                    : scenario === 'repair-release-proof-extra-field'
                      ? 'Repair release proof is invalid.'
                      : 'Repair payload entry is invalid.',
        });
      } else if (scenario === 'repair-installed-payload-drift' || scenario === 'repair-maintenance-lock-active') {
        assert.ok(beforeBundle);
        assert.ok(beforeBundleMetadata);
        const caught = authorityFailure(() => repairAuthority(root, childSelector, childSha, childRoot));

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            scenario === 'repair-installed-payload-drift'
              ? 'Installed repair payload drift.'
              : 'Launcher repair maintenance is still active.',
        });
        expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
        expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
      } else if (
        scenario === 'forward-parent-cutoff-drift' ||
        scenario === 'forward-parent-authority-ambiguous' ||
        scenario === 'forward-preserved-output-overbound' ||
        scenario === 'forward-partial-integration-retirement' ||
        scenario === 'forward-preserved-output-pointer-mismatch' ||
        scenario === 'forward-payload-manifest-digest' ||
        scenario === 'forward-installed-bundle-inventory-mismatch' ||
        scenario === 'forward-source-provenance-mismatch' ||
        scenario === 'forward-generated-root-agents-provenance-mismatch' ||
        scenario === 'forward-generated-root-agents-installed-drift' ||
        scenario === 'forward-installed-bundle-leaf-drift' ||
        scenario === 'forward-changed-path-proof-mismatch'
      ) {
        assert.ok(forwardFixture);
        assert.ok(beforeBundle);
        assert.ok(beforeBundleMetadata);

        if (scenario === 'forward-partial-integration-retirement') {
          const parentPaths = new Set(successorManifest.files.map((entry) => entry.path));
          const childPaths = new Set(forwardFixture.successorManifest.files.map((entry) => entry.path));
          expect(parentPaths.has('AGENT.sidecar.md')).toBe(true);
          expect(parentPaths.has('agent-runtime.config.v1.yaml')).toBe(true);
          expect(childPaths.has('AGENT.sidecar.md')).toBe(false);
          expect(childPaths.has('agent-runtime.config.v1.yaml')).toBe(true);
        }

        const caught = authorityFailure(() =>
          forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot),
        );

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            scenario === 'forward-parent-cutoff-drift'
              ? 'Forward parent selector or cutoff drift.'
              : scenario === 'forward-parent-authority-ambiguous'
                ? 'Forward parent authority type is ambiguous.'
                : scenario === 'forward-preserved-output-overbound'
                  ? 'Forward manifest deletion or preservation proof invalid.'
                  : scenario === 'forward-partial-integration-retirement'
                    ? 'Only the complete project-owned integration pair may retire.'
                    : scenario === 'forward-preserved-output-pointer-mismatch'
                      ? 'Configured mutable-output preservation proof invalid.'
                      : scenario === 'forward-source-provenance-mismatch'
                        ? 'Selected source provenance differs.'
                        : scenario === 'forward-generated-root-agents-provenance-mismatch'
                          ? 'Generated root AGENTS provenance differs.'
                          : scenario === 'forward-generated-root-agents-installed-drift'
                            ? 'Installed generated root AGENTS drift.'
                            : scenario === 'forward-installed-bundle-leaf-drift'
                              ? 'Installed forward bundle drift.'
                              : scenario === 'forward-changed-path-proof-mismatch'
                                ? 'Forward changed-path proof differs.'
                                : scenario === 'forward-payload-manifest-digest'
                                  ? 'Repair payload manifest drift.'
                                  : 'Installed bundle inventory differs from forward manifest.',
        });
        expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
        expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
        expect(preservedPaths.map((file) => readFileSync(file))).toEqual(beforePreservedBytes);
        expect(preservedPaths.map(snapshotAuthorityMetadata)).toEqual(beforePreservedMetadata);

        if (scenario === 'forward-source-provenance-mismatch')
          expect(existsSync(path.join(root, 'vida-agent', 'forward-source-provenance.txt'))).toBe(false);
      } else if (scenario === 'forward-installed-bundle-symlink') {
        assert.ok(forwardFixture);
        assert.ok(beforeBundle);
        assert.ok(beforeBundleMetadata);
        const symlinkPath = path.join(bundleRoot, 'bin', 'unsafe-link.mjs');
        symlinkSync('run.mjs', symlinkPath, 'file');
        const symlinkTarget = readlinkSync(symlinkPath);
        const symlinkMetadata = snapshotAuthorityMetadata(symlinkPath);
        const binMetadata = snapshotAuthorityMetadata(path.dirname(symlinkPath));

        const caught = authorityFailure(() =>
          forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot),
        );

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message: 'Installed bundle symlink is unsafe.',
        });
        expect(readlinkSync(symlinkPath)).toBe(symlinkTarget);
        expect(snapshotAuthorityMetadata(symlinkPath)).toEqual(symlinkMetadata);
        assert.ok(beforeBundleMetadata[0]);
        expect(snapshotAuthorityMetadata(bundleRoot)).toEqual(beforeBundleMetadata[0]);
        expect(snapshotAuthorityMetadata(path.dirname(symlinkPath))).toEqual(binMetadata);
        assert.ok(beforeBundleMetadata[2]);
        expect(snapshotAuthorityMetadata(path.join(bundleRoot, 'bin', 'run.mjs'))).toEqual(beforeBundleMetadata[2]);
        unlinkSync(symlinkPath);
        expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
      } else if (scenario === 'forward-installed-bundle-unsupported-node') {
        assert.ok(forwardFixture);
        assert.ok(beforeBundle);
        assert.ok(beforeBundleMetadata);
        assert.ok(unsupportedNodePath);
        const nodeMetadata = snapshotAuthorityMetadata(unsupportedNodePath);
        const binMetadata = snapshotAuthorityMetadata(path.dirname(unsupportedNodePath));

        const caught = authorityFailure(() =>
          forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot),
        );

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message: 'Installed bundle node is unsafe.',
        });
        expect(snapshotAuthorityMetadata(unsupportedNodePath)).toEqual(nodeMetadata);
        assert.ok(beforeBundleMetadata[0]);
        expect(snapshotAuthorityMetadata(bundleRoot)).toEqual(beforeBundleMetadata[0]);
        expect(snapshotAuthorityMetadata(path.dirname(unsupportedNodePath))).toEqual(binMetadata);
        assert.ok(beforeBundleMetadata[2]);
        expect(snapshotAuthorityMetadata(path.join(bundleRoot, 'bin', 'run.mjs'))).toEqual(beforeBundleMetadata[2]);
        await new Promise<void>((resolve, reject) => {
          unsupportedNodeServer?.close((error) => (error ? reject(error) : resolve()));
        });
        unsupportedNodeServer = null;

        if (existsSync(unsupportedNodePath)) unlinkSync(unsupportedNodePath);
        expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
      } else if (
        scenario === 'forward-documentation-path-refusal' ||
        scenario === 'forward-documentation-baseline-path-non-string' ||
        scenario === 'forward-documentation-baseline-work-id-mismatch' ||
        scenario === 'forward-documentation-evidence-under-bound' ||
        scenario === 'forward-documentation-evidence-over-bound'
      ) {
        assert.ok(forwardFixture);
        assert.ok(beforeBundle);
        assert.ok(beforeBundleMetadata);
        assert.ok(documentationFile);

        const caught = authorityFailure(() =>
          forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot),
        );

        expect(caught).toMatchObject({
          code: 'GAP-VIDA-RUN-SELECTOR-001',
          message:
            scenario === 'forward-documentation-baseline-work-id-mismatch'
              ? 'Forward policy proof invalid: leaf baseline work path differs'
              : scenario === 'forward-documentation-baseline-path-non-string'
                ? 'Forward policy proof invalid: leaf baseline path is invalid'
                : scenario === 'forward-documentation-path-refusal'
                  ? 'Forward policy proof invalid: Forward documentation evidence path invalid.'
                  : scenario === 'forward-documentation-evidence-under-bound'
                    ? 'Forward policy proof invalid: forward documentation proof: CLEAR checkpoint schema invalid'
                    : 'Forward policy proof invalid: Forward documentation evidence exceeds bound.',
        });
        assert.ok(beforeDocumentationBytes);
        assert.ok(beforeDocumentationMetadata);
        expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
        expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
        expect(readFileSync(documentationFile)).toEqual(beforeDocumentationBytes);
        expect(snapshotAuthorityMetadata(documentationFile)).toEqual(beforeDocumentationMetadata);
        expect(preservedPaths.map((file) => readFileSync(file))).toEqual(beforePreservedBytes);
        expect(preservedPaths.map(snapshotAuthorityMetadata)).toEqual(beforePreservedMetadata);

        if (forwardEvidencePath) {
          assert.ok(beforeForwardEvidenceBytes);
          assert.ok(beforeForwardEvidenceMetadata);
          expect(readFileSync(path.join(root, forwardEvidencePath))).toEqual(beforeForwardEvidenceBytes);
          expect(snapshotAuthorityMetadata(path.join(root, forwardEvidencePath))).toEqual(
            beforeForwardEvidenceMetadata,
          );
        }
      } else if (scenario === 'repair-cutoff-admitted-attempt') {
        const cutoff = requireRecord(
          parseJsonUnknown(readFileSync(path.join(childRoot, 'cutoff-witness.json'), 'utf8')),
          'cutoff witness',
        );

        expect(cutoff.first_admitted_work_attempt).toBe(
          `fixture-repository/repair-authority-cutoff-work/1/${'d'.repeat(64)}`,
        );
        expect(repairAuthority(root, childSelector, childSha, childRoot, true)).toBeUndefined();
      } else {
        assert.ok(forwardFixture);
        assert.ok(beforeBundle);
        assert.ok(beforeBundleMetadata);

        if (generatedRootAgentsScenario) {
          const selectedParentManifest = generatedRootParentForwardFixture?.successorManifest ?? successorManifest;
          const parentPaths = new Set(selectedParentManifest.files.map((entry) => entry.path));

          const generatedAgentsEntry = forwardFixture.successorManifest.files.find(
            (entry) => entry.path === 'AGENTS.md',
          );

          expect(parentPaths.has(agentsTemplatePath)).toBe(true);
          expect(parentPaths.has('AGENTS.md')).toBe(scenario === 'forward-generated-root-agents-parent-lineage');
          assert.ok(agentsTemplateSha256);
          assert.ok(generatedRootAgentsBytes);
          expect(generatedAgentsEntry).toMatchObject({
            path: 'AGENTS.md',
            sha256: authorityBytesDigest(generatedRootAgentsBytes),
            size: generatedRootAgentsBytes.length,
            source_path: agentsTemplatePath,
            source_sha256: agentsTemplateSha256,
          });

          if (scenario === 'forward-generated-root-agents-parent-lineage')
            expect(selectedParentManifest.files.find((entry) => entry.path === 'AGENTS.md')).toMatchObject({
              path: 'AGENTS.md',
              sha256: authorityBytesDigest(generatedRootAgentsBytes),
              size: generatedRootAgentsBytes.length,
              source_path: agentsTemplatePath,
              source_sha256: agentsTemplateSha256,
            });
        }

        expect(forwardUpdateAuthority(root, forwardFixture.selector, forwardFixture.selectorSha, forwardRoot)).toEqual(
          preservedMutableOutput,
        );
        expect(snapshotAuthorityFixture(bundleRoot)).toEqual(beforeBundle);
        expect(bundlePaths.map(snapshotAuthorityMetadata)).toEqual(beforeBundleMetadata);
        expect(readFileSync(path.join(bundleRoot, 'bin', 'run.mjs'))).toEqual(forwardFixture.launcher);
        expect(preservedPaths.map((file) => readFileSync(file))).toEqual(beforePreservedBytes);
        expect(preservedPaths.map(snapshotAuthorityMetadata)).toEqual(beforePreservedMetadata);
      }

      expect(existsSync(hostDatabasePath)).toBe(scenario === 'repair-cutoff-admitted-attempt');
      expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(before);
      completed = true;
    } finally {
      if (unsupportedNodeServer?.listening) {
        await new Promise<void>((resolve) => unsupportedNodeServer?.close(() => resolve()));
      }

      if (unsupportedNodePath && existsSync(unsupportedNodePath)) unlinkSync(unsupportedNodePath);

      if (completed) rmSync(root, { recursive: true, force: true });
      else process.stderr.write(`Retained failed repair authority fixture (${scenario}): ${root}\n`);
    }
  }
}

export { checkAuthorityInputIntegrity };
