import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { forwardUpdateAuthority } from '../../bin/run.ts';
import { parseForwardJournal } from '../../src/documentation/forward-journal.ts';
import { record } from './run-entrypoint-shared.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';

const authorityRefusalSelector: Parameters<typeof forwardUpdateAuthority>[1] = {
  schema: 'ActiveRuntimeSelector/v1',
  generation: 'selected-generation',
  runtime: 'vida-agent',
  bundle_root: 'vida-agent',
  config_path: 'agent-runtime.config.v1.yaml',
  archive_manifest_sha256: 'a'.repeat(64),
  plan_sha256: 'b'.repeat(64),
};

const snapshotAuthorityMetadata = (file: string) => {
  const info = lstatSync(file, { bigint: true });

  return {
    device: info.dev,
    inode: info.ino,
    mode: info.mode,
    size: info.size,
    modified: info.mtimeNs,
    changed: info.ctimeNs,
  };
};

const checkForwardParser = () => {
  const events = [
    { schema: 'VidaForwardUpdateEvent/v1', phase: 'documentation_closeout_verified', operation_id: 'first' },
    { schema: 'VidaForwardUpdateEvent/v1', phase: 'retained', operation_id: 'second' },
  ];

  expect(parseForwardJournal(events.map((event) => JSON.stringify(event)).join('\n'))).toEqual(events);
  expect(() => parseForwardJournal('[]')).toThrow('leaf forward journal event is invalid');
};

function authorityBytesDigest(bytes: string | Uint8Array) {
  return createHash('sha256').update(bytes).digest('hex');
}

function authorityRecordDigest<T>(value: T) {
  return authorityBytesDigest(record(value));
}

function authorityFailure(invokeReader: () => void) {
  try {
    invokeReader();
  } catch (error) {
    return error;
  }
}

// Producer: the plan/authorization/parent/evidence literals below; every member is a JSON.parse-representable
// value, the fixtures round-trip through record() (JSON.stringify), and each change case perturbs only these
// fields with JSON-representable values.
const buildForwardRefusalFixture = (
  root: string,
  change: (records: {
    plan: Record<string, CanonicalJsonValue>;
    authorization: Record<string, CanonicalJsonValue>;
    parent: Record<string, CanonicalJsonValue>;
    evidence: Record<string, CanonicalJsonValue>[];
  }) => void,
) => {
  const generation = 'fixture-forward-child';
  const parentGeneration = 'fixture-forward-parent';
  const archiveManifestSha256 = 'a'.repeat(64);
  const oldPayloadManifestSha256 = 'c'.repeat(64);
  const newPayloadManifestSha256 = 'e'.repeat(64);

  const parent = {
    schema: 'ActiveRuntimeSelector/v1',
    generation: parentGeneration,
    runtime: 'vida-agent',
    bundle_root: 'vida-agent',
    config_path: 'agent-runtime.config.v1.yaml',
    archive_manifest_sha256: archiveManifestSha256,
    plan_sha256: 'b'.repeat(64),
    payload_manifest_sha256: oldPayloadManifestSha256,
    state_policy: 'forward_only_preserve_work',
    activation_decision_sha256: '8'.repeat(64),
  };

  const changed = [
    {
      path: 'vida-agent/bin/run.mjs',
      old_sha256: 'd'.repeat(64),
      new_sha256: 'e'.repeat(64),
      old_size: 1,
      new_size: 1,
    },
  ];

  // Producer: the evidence entries below are JSON.parse-representable literals serialized into the
  // authorization fixture via record().
  const evidence: Record<string, CanonicalJsonValue>[] = [
    {
      kind: 'assurance',
      path: 'fixture-assurance.json',
      sha256: '1'.repeat(64),
      reverse_path: 'fixture-assurance-reverse.json',
      reverse_sha256: '2'.repeat(64),
      status: 'passed',
    },
    {
      kind: 'correctness',
      path: 'fixture-correctness.json',
      sha256: '3'.repeat(64),
      reverse_path: 'fixture-correctness-reverse.json',
      reverse_sha256: '4'.repeat(64),
      status: 'passed',
    },
    {
      kind: 'security',
      path: 'fixture-security.json',
      sha256: '5'.repeat(64),
      reverse_path: 'fixture-security-reverse.json',
      reverse_sha256: '6'.repeat(64),
      status: 'passed',
    },
  ];

  const plan = {
    schema: 'VidaForwardUpdateMaintenance/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    parent_generation: parentGeneration,
    parent_selector_sha256: authorityRecordDigest(parent),
    parent_cutoff_sha256: '7'.repeat(64),
    first_admitted_work_attempt: null,
    old_payload_manifest_sha256: oldPayloadManifestSha256,
    new_payload_manifest_sha256: newPayloadManifestSha256,
    changed,
    preserved_mutable_outputs: [],
  };

  const authorization = {
    schema: 'VidaForwardUpdateAuthorization/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    outcome: 'approved',
    pointer: 'fixture:untrusted-forward-parser-input',
    plan_sha256: authorityRecordDigest(plan),
    evidence,
  };

  change({ plan, authorization, parent, evidence });
  plan.parent_selector_sha256 = authorityRecordDigest(parent);
  authorization.plan_sha256 = authorityRecordDigest(plan);

  const decision = {
    schema: 'VidaForwardUpdateDecision/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    plan_sha256: authorityRecordDigest(plan),
    authorization_sha256: authorityRecordDigest(authorization),
    selector_intent_sha256: '',
    outcome: 'approved',
  };

  const selectorIntent: Parameters<typeof forwardUpdateAuthority>[1] = {
    schema: 'ActiveRuntimeSelector/v1',
    generation,
    runtime: 'vida-agent',
    bundle_root: 'vida-agent',
    config_path: 'agent-runtime.config.v1.yaml',
    archive_manifest_sha256: parent.archive_manifest_sha256,
    plan_sha256: authorityRecordDigest(plan),
    payload_manifest_sha256: newPayloadManifestSha256,
    state_policy: 'forward_only_preserve_work',
  };

  decision.selector_intent_sha256 = authorityRecordDigest(selectorIntent);
  const selector = { ...selectorIntent, activation_decision_sha256: authorityRecordDigest(decision) };
  const selectorSha = authorityRecordDigest(selector);

  const commit = {
    schema: 'VidaForwardUpdateSelectorCommit/v1',
    operation_id: generation,
    plan_sha256: selector.plan_sha256,
    decision_sha256: selector.activation_decision_sha256,
    selector_sha256: selectorSha,
  };

  const cutoff = {
    schema: 'VidaNewWorkCutoffWitness/v1',
    generation,
    selector_sha256: selectorSha,
    first_admitted_work_attempt: plan.first_admitted_work_attempt,
  };

  const release = {
    schema: 'VidaForwardUpdateRelease/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    lock_sha256: authorityRecordDigest(plan),
    status: 'released_by_explicit_operator_action',
  };

  mkdirSync(root, { recursive: true });
  writeFileSync(path.join(root, 'forward-intent.v1.json'), record(plan));
  writeFileSync(path.join(root, 'forward-authorization.v1.json'), record(authorization));
  writeFileSync(path.join(root, 'forward-decision.v1.json'), record(decision));
  writeFileSync(path.join(root, 'forward-selector-commit.v1.json'), record(commit));
  writeFileSync(path.join(root, 'parent-selector.v1.json'), record(parent));
  writeFileSync(path.join(root, 'maintenance-lock.released.v1.json'), record(plan));
  writeFileSync(path.join(root, 'maintenance-release.v1.json'), record(release));
  writeFileSync(path.join(root, 'cutoff-witness.json'), record(cutoff));

  return { selector, selectorSha };
};

const buildForwardLeafFixture = (
  projectRoot: string,
  parentSelector: Parameters<typeof forwardUpdateAuthority>[1],
  parentSelectorSha: string,
  parentCutoffSha: string,
  parentManifest: {
    schema: string;
    files: { path: string; sha256: string; size: number; source_path?: string; source_sha256?: string }[];
    unresolved_integration_paths: unknown[];
  },
  preservedMutableOutput?: Record<string, string>,
  documentationChange?: { path: string; bytes: Uint8Array },
  options: {
    generation?: string;
    launcher?: Uint8Array;
    additionalChanges?: { path: string; bytes: Uint8Array }[];
    additionalPreservedMutableOutputs?: Record<string, string>[];
    additionalSuccessorFiles?: {
      path: string;
      bytes: Uint8Array;
      source_path: string;
      source_sha256: string;
    }[];
    additionalRetiredPaths?: string[];
    omitPlanChangedPaths?: string[];
  } = {},
) => {
  const generation = options.generation ?? 'fixture-forward-leaf';
  const forwardRoot = path.join(projectRoot, '.agent', 'cutover', generation);
  mkdirSync(forwardRoot, { recursive: true });

  const launcher = Buffer.from(options.launcher ?? 'fixture selected forward launcher\n');
  const launcherSha = authorityBytesDigest(launcher);
  const launcherEntry = parentManifest.files.find((entry) => entry.path === 'vida-agent/bin/run.mjs');

  if (!launcherEntry) throw new Error('forward fixture parent launcher is missing');

  const documentationChanges = [
    ...(documentationChange ? [documentationChange] : []),
    ...(options.additionalChanges ?? []),
  ];

  const documentationEntries = documentationChanges.map((change) => {
    const entry = parentManifest.files.find((candidate) => candidate.path === change.path);

    if (!entry) throw new Error(`forward fixture parent documentation is missing: ${change.path}`);

    return { change, entry };
  });

  if (new Set(documentationChanges.map((change) => change.path)).size !== documentationChanges.length)
    throw new Error('forward fixture repeats a documentation path');
  const documentationChangeByPath = new Map(documentationChanges.map((change) => [change.path, change]));

  const successorManifest = {
    schema: parentManifest.schema,
    files: [
      ...parentManifest.files
        .filter((entry) => !(options.additionalRetiredPaths ?? []).includes(entry.path))
        .map((entry) => {
          const change = documentationChangeByPath.get(entry.path);

          if (entry.path === 'vida-agent/bin/run.mjs') {
            const launcherManifestEntry = {
              path: entry.path,
              sha256: launcherSha,
              size: launcher.length,
            };

            if (entry.source_sha256 !== undefined) Object.assign(launcherManifestEntry, { source_sha256: launcherSha });

            return launcherManifestEntry;
          }

          return change
            ? { path: entry.path, sha256: authorityBytesDigest(change.bytes), size: change.bytes.length }
            : entry;
        }),
      ...(options.additionalSuccessorFiles ?? []).map(({ path, bytes, source_path, source_sha256 }) => ({
        path,
        sha256: authorityBytesDigest(bytes),
        size: bytes.length,
        source_path,
        source_sha256,
      })),
    ],
    unresolved_integration_paths: parentManifest.unresolved_integration_paths,
  };

  const oldManifestSha = authorityBytesDigest(record(parentManifest));
  const newManifestSha = authorityBytesDigest(record(successorManifest));

  const changed = [
    {
      path: 'vida-agent/bin/run.mjs',
      old_sha256: launcherEntry.sha256,
      new_sha256: launcherSha,
      old_size: launcherEntry.size,
      new_size: launcher.length,
    },
    ...documentationEntries.map(({ change, entry }) => ({
      path: change.path,
      old_sha256: entry.sha256,
      new_sha256: authorityBytesDigest(change.bytes),
      old_size: entry.size,
      new_size: change.bytes.length,
    })),
    ...(options.additionalSuccessorFiles ?? []).map(({ path, bytes }) => ({
      path,
      old_sha256: null,
      new_sha256: authorityBytesDigest(bytes),
      old_size: null,
      new_size: bytes.length,
    })),
  ].sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

  const omittedPlanChanges = new Set(options.omitPlanChangedPaths ?? []);

  if ([...omittedPlanChanges].some((item) => !changed.some((entry) => entry.path === item)))
    throw new Error('forward fixture omitted plan path is not changed');

  const plan = {
    schema: 'VidaForwardUpdateMaintenance/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    parent_generation: parentSelector.generation,
    parent_selector_sha256: parentSelectorSha,
    parent_cutoff_sha256: parentCutoffSha,
    first_admitted_work_attempt: null,
    old_payload_manifest_sha256: oldManifestSha,
    new_payload_manifest_sha256: newManifestSha,
    changed: changed.filter((entry) => !omittedPlanChanges.has(entry.path)),
    preserved_mutable_outputs: [
      ...(preservedMutableOutput ? [preservedMutableOutput] : []),
      ...(options.additionalPreservedMutableOutputs ?? []),
    ],
  };

  const planSha = authorityBytesDigest(record(plan));
  // Producer: the evidence entries pushed below are JSON.parse-representable literals serialized into the
  // authorization fixture via record().
  const evidence: Record<string, CanonicalJsonValue>[] = [];

  for (const kind of ['assurance', 'correctness', 'security'] as const) {
    const reviewPath = `.agent/cutover/${generation}/${kind}-review.json`;
    const reversePath = `.agent/cutover/${generation}/${kind}-reverse.json`;
    const attribution = { actor: `fixture-${kind}`, history_id: `history-${kind}`, native_tool_ref: `tool-${kind}` };

    const review = {
      schema: 'VidaForwardReviewReceipt/v1',
      operation_id: generation,
      kind,
      ...attribution,
      sealed_fingerprint: planSha,
      fresh_blind: true,
      verdict: 'pass',
      scope_reviewed: 'complete',
    };

    const reviewSha = authorityBytesDigest(record(review));

    const reverse = {
      schema: 'VidaForwardReverseValidation/v1',
      operation_id: generation,
      kind,
      actor: attribution.actor,
      history_id: attribution.history_id,
      sealed_fingerprint: planSha,
      review_sha256: reviewSha,
      result: 'pass',
    };

    const reverseSha = authorityBytesDigest(record(reverse));
    writeFileSync(path.join(projectRoot, ...reviewPath.split('/')), record(review));
    writeFileSync(path.join(projectRoot, ...reversePath.split('/')), record(reverse));
    evidence.push({
      kind,
      path: reviewPath,
      sha256: reviewSha,
      reverse_path: reversePath,
      reverse_sha256: reverseSha,
      status: 'passed',
    });
  }

  const authorization = {
    schema: 'VidaForwardUpdateAuthorization/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    outcome: 'approved',
    pointer: 'fixture:forward-leaf-read-only-validation',
    plan_sha256: planSha,
    evidence,
  };

  const selectorIntent: Parameters<typeof forwardUpdateAuthority>[1] = {
    schema: 'ActiveRuntimeSelector/v1',
    generation,
    runtime: 'vida-agent',
    bundle_root: 'vida-agent',
    config_path: 'agent-runtime.config.v1.yaml',
    archive_manifest_sha256: parentSelector.archive_manifest_sha256,
    plan_sha256: planSha,
    payload_manifest_sha256: newManifestSha,
    state_policy: 'forward_only_preserve_work',
  };

  const decision = {
    schema: 'VidaForwardUpdateDecision/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    plan_sha256: planSha,
    authorization_sha256: authorityBytesDigest(record(authorization)),
    selector_intent_sha256: authorityBytesDigest(record(selectorIntent)),
    outcome: 'approved',
  };

  const selector = { ...selectorIntent, activation_decision_sha256: authorityBytesDigest(record(decision)) };
  const selectorSha = authorityBytesDigest(record(selector));

  const release = {
    schema: 'VidaForwardUpdateRelease/v1',
    operation_id: generation,
    operator: 'fixture-owner',
    lock_sha256: authorityBytesDigest(record(plan)),
    status: 'released_by_explicit_operator_action',
  };

  const cutoff = {
    schema: 'VidaNewWorkCutoffWitness/v1',
    generation,
    selector_sha256: selectorSha,
    first_admitted_work_attempt: null,
  };

  const commit = {
    schema: 'VidaForwardUpdateSelectorCommit/v1',
    operation_id: generation,
    plan_sha256: planSha,
    decision_sha256: selector.activation_decision_sha256,
    selector_sha256: selectorSha,
  };

  writeFileSync(path.join(forwardRoot, 'forward-intent.v1.json'), record(plan));
  writeFileSync(path.join(forwardRoot, 'forward-authorization.v1.json'), record(authorization));
  writeFileSync(path.join(forwardRoot, 'forward-decision.v1.json'), record(decision));
  writeFileSync(path.join(forwardRoot, 'forward-selector-commit.v1.json'), record(commit));
  writeFileSync(path.join(forwardRoot, 'parent-selector.v1.json'), record(parentSelector));
  writeFileSync(path.join(forwardRoot, 'parent-payload.manifest.v1.json'), record(parentManifest));
  writeFileSync(path.join(forwardRoot, 'successor-payload.manifest.v1.json'), record(successorManifest));
  writeFileSync(path.join(forwardRoot, 'maintenance-lock.released.v1.json'), record(plan));
  writeFileSync(path.join(forwardRoot, 'maintenance-release.v1.json'), record(release));
  writeFileSync(path.join(forwardRoot, 'cutoff-witness.json'), record(cutoff));
  mkdirSync(path.join(projectRoot, 'vida-agent', 'bin'), { recursive: true });
  writeFileSync(path.join(projectRoot, 'vida-agent', 'bin', 'run.mjs'), launcher);

  return {
    generation,
    generationRoot: forwardRoot,
    selector,
    selectorSha,
    cutoffSha: authorityBytesDigest(record(cutoff)),
    launcher,
    successorManifest,
  };
};

export {
  checkForwardParser,
  authorityRecordDigest,
  authorityBytesDigest,
  buildForwardLeafFixture,
  snapshotAuthorityMetadata,
  authorityFailure,
  authorityRefusalSelector,
  buildForwardRefusalFixture,
};
