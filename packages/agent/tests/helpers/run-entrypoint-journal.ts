import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { documentationPolicyTransitionFence } from '../../src/documentation/policy-transition.ts';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { forwardUpdateAuthority } from '../../bin/run.ts';
import { executeDocumentationClearFromWork } from '../../src/documentation/clear.ts';
import { preparedFixture } from './documentation-policy-fixture.ts';
import { requireRecord } from './run-entrypoint-test-support.ts';
import { record, snapshotAuthorityFixture } from './run-entrypoint-shared.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { isFunctionValue, isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  authorityBytesDigest,
  buildForwardLeafFixture,
  authorityRecordDigest,
  snapshotAuthorityMetadata,
  authorityFailure,
} from './run-entrypoint-forward.ts';
import { buildRepairParentFixture } from './run-entrypoint-parent.ts';

function isReconcileArtifactsModule(value: unknown): value is typeof import('../../bin/reconcile-artifacts.ts') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'runReconcileArtifacts' in value &&
    isFunctionValue(value.runReconcileArtifacts)
  );
}

const runForwardAuthorityJournalFixture = async (extraMappedDocument?: {
  readonly path: string;
  readonly originalBytes: string;
}) => {
  const prepared = await preparedFixture(extraMappedDocument ? { extraMappedDocument } : undefined);
  const { f, input, baseline, targetPolicy, args } = prepared;
  const root = f.root;
  const extraDocumentBytes = Buffer.from('# Forward extra document after the admitted transition\n');
  let completed = false;

  try {
    const bundleRoot = path.join(root, 'vida-agent');

    const includeBundleFile = (file: string): boolean =>
      !['node_modules', '.tmp', 'coverage'].includes(path.basename(file)) &&
      !/^\..+\.cas\.lock(?:\.|$)/u.test(path.basename(file));

    rmSync(bundleRoot, { recursive: true, force: true });
    cpSync(f.bundle, bundleRoot, { recursive: true, filter: includeBundleFile });
    const installedDeps = path.join(f.bundle, 'node_modules');
    symlinkSync(installedDeps, path.join(bundleRoot, 'node_modules'), 'junction');
    const lock = existsSync(path.join(f.bundle, 'bun.lock')) ? 'bun.lock' : 'dist/portable/bun.lock';
    const lockBytes = readFileSync(path.join(f.bundle, lock));
    const pinBytes = readFileSync(path.join(f.bundle, '.bun-version'));
    writeFileSync(path.join(bundleRoot, 'bun.lock'), lockBytes);
    writeFileSync(path.join(bundleRoot, '.bun-version'), pinBytes);

    const parentLauncher = Buffer.from('fixture repaired forward launcher\n');
    const originalLauncher = Buffer.from('fixture original forward launcher\n');
    const historyLauncher = Buffer.from('fixture forward history launcher\n');
    const selectedLauncher = Buffer.from('fixture selected forward launcher\n');
    const documentPath = 'vida-agent/instructions/development-lifecycle.md';
    const documentFile = path.join(bundleRoot, 'instructions', 'development-lifecycle.md');
    const oldDocumentBytes = readFileSync(documentFile);

    const newDocumentBytes = Buffer.concat([
      oldDocumentBytes,
      Buffer.from('\nForward parent fixture document change.\n'),
    ]);

    writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), parentLauncher);

    const payloadRoot = path.join(root, 'forward-candidate-payload');
    const payloadBundle = path.join(payloadRoot, 'vida-agent');
    mkdirSync(payloadRoot);

    if (extraMappedDocument) {
      const extraPayloadPath = path.join(payloadRoot, extraMappedDocument.path);
      mkdirSync(path.dirname(extraPayloadPath), { recursive: true });
      writeFileSync(extraPayloadPath, extraMappedDocument.originalBytes);
    }

    cpSync(bundleRoot, payloadBundle, { recursive: true, filter: includeBundleFile });
    writeFileSync(path.join(payloadBundle, 'bin', 'run.mjs'), historyLauncher);
    writeFileSync(path.join(payloadBundle, 'instructions', 'development-lifecycle.md'), newDocumentBytes);
    const payloadPolicyPath = path.join(payloadRoot, ...f.policyPath.split('/'));
    mkdirSync(path.dirname(payloadPolicyPath), { recursive: true });
    writeFileSync(payloadPolicyPath, targetPolicy);

    const payloadFiles: { path: string; sha256: string; size: number }[] = [];

    const walkPayload = (relative = ''): void => {
      for (const name of readdirSync(path.join(payloadRoot, relative)).sort()) {
        const file = relative ? `${relative}/${name}` : name;
        const absolute = path.join(payloadRoot, ...file.split('/'));
        const info = lstatSync(absolute);

        if (info.isSymbolicLink()) throw new Error('forward candidate fixture contains a symlink');

        if (info.isDirectory()) walkPayload(file);
        else if (info.isFile()) {
          const bytes = readFileSync(absolute);
          payloadFiles.push({ path: file, sha256: authorityBytesDigest(bytes), size: bytes.length });
        } else throw new Error('forward candidate fixture contains an unsupported entry');
      }
    };

    walkPayload();
    payloadFiles.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));

    const candidateManifest = {
      schema: 'VidaAgentPreparedPayload/v1',
      files: payloadFiles,
      unresolved_integration_paths: [],
    };

    let candidateManifestBytes = Buffer.from(record(candidateManifest));
    const candidateManifestPath = path.join(payloadRoot, 'vida-agent-payload.manifest.v1.json');
    writeFileSync(candidateManifestPath, candidateManifestBytes);
    const oldPolicyBytes = readFileSync(path.join(root, ...f.policyPath.split('/')));

    const withPreimages = (launcher: Uint8Array) => ({
      schema: candidateManifest.schema,
      files: payloadFiles.map((entry) =>
        entry.path === 'vida-agent/bin/run.mjs'
          ? { path: entry.path, sha256: authorityBytesDigest(launcher), size: launcher.length }
          : entry.path === f.policyPath
            ? { path: entry.path, sha256: authorityBytesDigest(oldPolicyBytes), size: oldPolicyBytes.length }
            : entry.path === documentPath
              ? { path: entry.path, sha256: authorityBytesDigest(oldDocumentBytes), size: oldDocumentBytes.length }
              : entry,
      ),
      unresolved_integration_paths: candidateManifest.unresolved_integration_paths,
    });

    const grandparentManifest = withPreimages(originalLauncher);
    const repairSuccessorManifest = withPreimages(parentLauncher);
    const lineage = buildRepairParentFixture(root, grandparentManifest, repairSuccessorManifest);

    const history = buildForwardLeafFixture(
      root,
      lineage.selector,
      lineage.selectorSha,
      lineage.cutoffSha,
      repairSuccessorManifest,
      undefined,
      { path: f.policyPath, bytes: Buffer.from(targetPolicy) },
      {
        generation: 'fixture-forward-history',
        launcher: historyLauncher,
        additionalChanges: [
          { path: documentPath, bytes: newDocumentBytes },
          ...(extraMappedDocument ? [{ path: extraMappedDocument.path, bytes: extraDocumentBytes }] : []),
        ],
      },
    );

    if (extraMappedDocument) {
      const entry = payloadFiles.find((candidate) => candidate.path === extraMappedDocument.path);

      if (!entry) throw new Error('forward extra mapped document preimage is missing');
      entry.sha256 = authorityBytesDigest(extraDocumentBytes);
      entry.size = extraDocumentBytes.length;
      writeFileSync(path.join(payloadRoot, extraMappedDocument.path), extraDocumentBytes);
      candidateManifestBytes = Buffer.from(record(candidateManifest));
      writeFileSync(candidateManifestPath, candidateManifestBytes);
    }

    const forwardRoot = path.join(root, '.agent', 'cutover', 'fixture-forward-leaf');

    const forward = buildForwardLeafFixture(
      root,
      history.selector,
      history.selectorSha,
      history.cutoffSha,
      history.successorManifest,
      undefined,
      undefined,
      { launcher: selectedLauncher },
    );

    const historyIntentBytes = readFileSync(path.join(history.generationRoot, 'forward-intent.v1.json'));
    const successorManifestSha = history.selector.payload_manifest_sha256;

    if (!isStringValue(successorManifestSha)) throw new Error('forward candidate manifest digest is absent');
    expect(authorityBytesDigest(candidateManifestBytes)).toBe(successorManifestSha);
    writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(lineage.selector));
    writeFileSync(path.join(lineage.repairRoot, 'maintenance-lock.v1.json'), historyIntentBytes);

    const reconcilerUrl = pathToFileURL(path.join(bundleRoot, 'bin', 'reconcile-artifacts.ts')).href;
    const importedReconciler: unknown = await import(reconcilerUrl);

    if (!isReconcileArtifactsModule(importedReconciler)) throw new Error('reconcile entrypoint export is absent');
    const runTransition = importedReconciler.runReconcileArtifacts;

    const transitionArgs = (mode: string): string[] => {
      const values = args(mode);
      const repairIndex = values.indexOf('--repair-id');

      if (repairIndex < 0) throw new Error('documentation policy fixture repair option is absent');
      const targetIndex = values.indexOf('--target-policy');
      values[repairIndex + 1] = history.selector.generation;

      if (targetIndex >= 0) values[targetIndex + 1] = f.policyPath;
      else if (mode === 'plan') throw new Error('documentation policy fixture target option is absent');
      values.push('--forward-operation', history.selector.generation, '--payload-root', payloadRoot);

      return values;
    };

    const planResult = requireRecord(
      await runTransition(transitionArgs('plan')),
      'forward documentation transition plan result',
    );

    expect(planResult.status).toBe('planned');

    const applyResult = requireRecord(
      await runTransition(transitionArgs('apply')),
      'forward documentation transition apply result',
    );

    expect(applyResult.status).toBe('author_policy_required');
    f.put(f.policyPath, targetPolicy);

    if (extraMappedDocument) f.put(extraMappedDocument.path, extraDocumentBytes);

    const resumeResult = requireRecord(
      await runTransition(transitionArgs('resume')),
      'forward documentation transition resume result',
    );

    expect(resumeResult.status).toBe('applied');

    const transitionPath = `.agent/work/${f.work}/documentation-policy-transition.v1.json`;
    const transitionFile = path.join(root, ...transitionPath.split('/'));
    const transitionBytes = readFileSync(transitionFile);
    const transition = requireRecord(JSON.parse(transitionBytes.toString('utf8')), 'applied policy transition');
    // SAFETY: the transition file is JSON.parse output written by the CLI, so its plan member is a structural
    // canonical value; the shared requireRecord gate cannot narrow to canonical, so assert at this single gate
    // for the rebind updates below.

    const transitionPlan = requireRecord(transition.plan, 'applied policy transition plan') as Record<
      string,
      CanonicalJsonValue
    >;

    const historyPlan = requireRecord(JSON.parse(historyIntentBytes.toString('utf8')), 'forward history plan');
    const sourceAdmission = requireRecord(transitionPlan.source_admission, 'verified forward source admission');
    const closeout = requireRecord(transition.closeout, 'applied policy closeout');
    expect(sourceAdmission.operation_id).toBe(history.selector.generation);
    expect(sourceAdmission.payload_root).toBe(payloadRoot);
    expect(sourceAdmission.parent_selector_sha256).toBe(historyPlan.parent_selector_sha256);
    expect(sourceAdmission.parent_manifest_sha256).toBe(historyPlan.old_payload_manifest_sha256);
    expect(sourceAdmission.successor_manifest_sha256).toBe(historyPlan.new_payload_manifest_sha256);
    expect(sourceAdmission.intent_sha256).toBe(authorityBytesDigest(historyIntentBytes));
    expect(sourceAdmission.target_path).toBe(f.policyPath);
    expect(sourceAdmission.target_sha256).toBe(authorityBytesDigest(Buffer.from(targetPolicy)));
    assert.ok(isStringValue(closeout.path));
    assert.ok(isStringValue(closeout.sha256));
    const closeoutPath = closeout.path;
    const closeoutBytes = readFileSync(path.join(root, ...closeoutPath.split('/')));
    expect(authorityBytesDigest(closeoutBytes)).toBe(closeout.sha256);
    const baselineBytes = readFileSync(path.join(root, ...baseline.path.split('/')));
    const baselineRecord = requireRecord(JSON.parse(baselineBytes.toString('utf8')), 'actual CLEAR baseline');
    const receiptPath = 'documentation-forward.v1.json';

    const binding = {
      schema: 'VidaForwardLifecycleClearBinding/v1',
      operation_id: history.selector.generation,
      baseline_path: baseline.path,
      baseline_digest: baselineRecord.digest,
      policy_sha256: sourceAdmission.target_sha256,
      parent_manifest_sha256: historyPlan.old_payload_manifest_sha256,
      successor_manifest_sha256: historyPlan.new_payload_manifest_sha256,
    };

    const event = {
      schema: 'VidaForwardUpdateEvent/v1',
      phase: 'documentation_closeout_verified',
      operation_id: history.selector.generation,
      lock_sha256: authorityRecordDigest(historyPlan),
      receipt_path: `.agent/cutover/${history.selector.generation}/${receiptPath}`,
      closeout_sha256: closeout.sha256,
    };

    writeFileSync(path.join(history.generationRoot, receiptPath), record(binding));

    const forwardJournalPath = path.join(history.generationRoot, 'forward-journal.v1.jsonl'),
      forwardJournalBytes = Buffer.from(JSON.stringify(event) + '\n');

    writeFileSync(forwardJournalPath, forwardJournalBytes);
    unlinkSync(path.join(lineage.repairRoot, 'maintenance-lock.v1.json'));

    const agentRoot = path.join(root, '.agent');
    const databasePath = path.join(agentRoot, 'work', 'session-handoff.v1.sqlite');
    const policyPath = path.join(root, ...f.policyPath.split('/'));
    const changelogPath = path.join(root, ...f.oldPolicy.changelog_path.split('/'));
    const workRoot = path.join(root, '.agent', 'work', f.work);
    const launcherPath = path.join(bundleRoot, 'bin', 'run.mjs');

    const snapshot = () => ({
      agent: snapshotAuthorityFixture(agentRoot, true),
      database: readFileSync(databasePath),
      policy: readFileSync(policyPath),
      changelog: readFileSync(changelogPath),
      launcher: readFileSync(launcherPath),
      document: readFileSync(documentFile),
      candidateManifest: readFileSync(candidateManifestPath),
      candidatePolicy: readFileSync(payloadPolicyPath),
      extraDocument: extraMappedDocument ? readFileSync(path.join(root, extraMappedDocument.path)) : null,
      extraPayloadDocument: extraMappedDocument ? readFileSync(path.join(payloadRoot, extraMappedDocument.path)) : null,
      evidenceMetadata: [
        snapshotAuthorityMetadata(databasePath),
        snapshotAuthorityMetadata(agentRoot),
        snapshotAuthorityMetadata(policyPath),
        snapshotAuthorityMetadata(changelogPath),
        snapshotAuthorityMetadata(launcherPath),
        snapshotAuthorityMetadata(documentFile),
        snapshotAuthorityMetadata(workRoot),
        snapshotAuthorityMetadata(candidateManifestPath),
        snapshotAuthorityMetadata(payloadPolicyPath),
        ...(extraMappedDocument ? [snapshotAuthorityMetadata(path.join(root, extraMappedDocument.path))] : []),
        ...(extraMappedDocument ? [snapshotAuthorityMetadata(path.join(payloadRoot, extraMappedDocument.path))] : []),
      ],
    });

    const expectReadOnly = (before: ReturnType<typeof snapshot>) => expect(snapshot()).toEqual(before);

    const withRestoredBytes = (file: string, bytes: string | Uint8Array, action: () => void) => {
      const original = readFileSync(file);
      writeFileSync(file, bytes);

      try {
        action();
      } finally {
        writeFileSync(file, original);
      }
    };

    const expectAuthorityRefusal = (
      selector: Parameters<typeof forwardUpdateAuthority>[1],
      selectorSha: string,
      generationRoot: string,
      reason: string,
    ) => {
      const before = snapshot();
      const caught = authorityFailure(() => forwardUpdateAuthority(root, selector, selectorSha, generationRoot));

      expect(caught).toMatchObject({
        code: 'GAP-VIDA-RUN-SELECTOR-001',
        message: `Forward policy proof invalid: ${reason}`,
      });
      expectReadOnly(before);
    };

    // Producer: the withoutForwardSourceAdmission/withoutForwardCloseout call sites below pass
    // JSON-representable update literals that round-trip through record() into the transition file.
    const rebindForwardTransition = (updates: Record<string, CanonicalJsonValue>) => {
      const { operation_digest: _operationDigest, ...operationBody } = transition;
      const nextBody = { ...operationBody, ...updates };

      return { ...nextBody, operation_digest: canonicalJsonDigest(nextBody) };
    };

    const withoutForwardSourceAdmission = () => {
      const plan = { ...transitionPlan, source_admission: null };

      Object.assign(plan, { fence_binding: documentationPolicyTransitionFence(plan) });

      return rebindForwardTransition({ plan, plan_digest: canonicalJsonDigest(plan) });
    };

    const withoutForwardCloseout = () =>
      rebindForwardTransition({ closeout: null, phase: 'fenced', maintenance_released: false });

    const encodeEvents = (events: unknown[]) =>
      Buffer.from(events.map((event) => JSON.stringify(event)).join('\n') + '\n');

    writeFileSync(documentFile, newDocumentBytes);
    writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), historyLauncher);
    const beforeHistory = snapshot();

    if (extraMappedDocument) {
      expectAuthorityRefusal(
        history.selector,
        history.selectorSha,
        history.generationRoot,
        'leaf canonical identity differs',
      );
      completed = true;

      return;
    }

    expect(forwardUpdateAuthority(root, history.selector, history.selectorSha, history.generationRoot)).toBeNull();
    expectReadOnly(beforeHistory);

    withRestoredBytes(forwardJournalPath, Buffer.concat([forwardJournalBytes, forwardJournalBytes]), () =>
      expectAuthorityRefusal(
        history.selector,
        history.selectorSha,
        history.generationRoot,
        'leaf forward journal/receipt differs',
      ),
    );

    withRestoredBytes(transitionFile, record(withoutForwardCloseout()), () =>
      expectAuthorityRefusal(
        history.selector,
        history.selectorSha,
        history.generationRoot,
        'leaf closeout work path differs',
      ),
    );

    withRestoredBytes(transitionFile, record(withoutForwardSourceAdmission()), () =>
      expectAuthorityRefusal(
        history.selector,
        history.selectorSha,
        history.generationRoot,
        'leaf transition plan is invalid',
      ),
    );

    writeFileSync(documentFile, oldDocumentBytes);
    const historicalBaseline = await executeDocumentationClearFromWork(input, 'baseline');
    expect(historicalBaseline.status).toBe('pass');
    writeFileSync(documentFile, newDocumentBytes);
    const beforeHistoricalChangelog = readFileSync(changelogPath);

    const matchingPolicyEvent = beforeHistoricalChangelog
      .toString('utf8')
      .trim()
      .split('\n')
      .map((line) => requireRecord(JSON.parse(line), 'actual policy transition event'))
      .find(
        (entry) =>
          entry.path_after === f.policyPath &&
          entry.before_sha256 === authorityBytesDigest(oldPolicyBytes) &&
          entry.after_sha256 === sourceAdmission.target_sha256,
      );

    if (
      !matchingPolicyEvent ||
      !isStringValue(matchingPolicyEvent.actor) ||
      !isStringValue(matchingPolicyEvent.pointer)
    )
      throw new Error('applied transition policy event is absent');

    const historicalDocumentEvent = {
      schema: 'DocumentationChangeEvent/v1',
      event_id: 'fixture-forward-parent-document-finalize',
      logical_edit_id: 'fixture-forward-parent-document-finalize',
      work_id: f.work,
      source_revision: input.source_revision,
      operation: 'finalize',
      document_id: documentPath,
      path_before: documentPath,
      path_after: documentPath,
      before_sha256: authorityBytesDigest(oldDocumentBytes),
      after_sha256: authorityBytesDigest(newDocumentBytes),
      actor: matchingPolicyEvent.actor,
      pointer: matchingPolicyEvent.pointer,
      timestamp: new Date().toISOString(),
    };

    const historicalChangelogBytes = Buffer.concat([
      beforeHistoricalChangelog,
      Buffer.from(JSON.stringify(historicalDocumentEvent) + '\n'),
    ]);

    writeFileSync(changelogPath, historicalChangelogBytes);
    unlinkSync(transitionFile);
    let historicalCloseout: Awaited<ReturnType<typeof executeDocumentationClearFromWork>>;

    try {
      historicalCloseout = await executeDocumentationClearFromWork(input, 'closeout');
    } finally {
      writeFileSync(transitionFile, transitionBytes);
    }

    expect(historicalCloseout.status).toBe('pass');

    writeFileSync(path.join(bundleRoot, 'bin', 'run.mjs'), selectedLauncher);
    writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(forward.selector));
    const beforeLeaf = snapshot();
    expect(forwardUpdateAuthority(root, forward.selector, forward.selectorSha, forwardRoot)).toBeNull();
    expectReadOnly(beforeLeaf);

    const installedPolicyBytes = readFileSync(policyPath);

    const installedPolicy = requireRecord(
      JSON.parse(installedPolicyBytes.toString('utf8')),
      'installed policy identity',
    );

    const missingChangelogPolicy = record({ ...installedPolicy, changelog_path: null, changelog_required: false });
    withRestoredBytes(policyPath, missingChangelogPolicy, () =>
      expectAuthorityRefusal(
        forward.selector,
        forward.selectorSha,
        forwardRoot,
        'committed policy changelog path is invalid',
      ),
    );

    withRestoredBytes(changelogPath, encodeEvents([historicalDocumentEvent]), () =>
      expectAuthorityRefusal(
        forward.selector,
        forward.selectorSha,
        forwardRoot,
        'committed policy event missing or ambiguous',
      ),
    );
    const invalidWorkEvent = { ...matchingPolicyEvent, work_id: 'bad work id' };
    withRestoredBytes(changelogPath, encodeEvents([invalidWorkEvent, historicalDocumentEvent]), () =>
      expectAuthorityRefusal(forward.selector, forward.selectorSha, forwardRoot, 'committed event work invalid'),
    );
    withRestoredBytes(changelogPath, encodeEvents([matchingPolicyEvent]), () =>
      expectAuthorityRefusal(
        forward.selector,
        forward.selectorSha,
        forwardRoot,
        'committed policy event/CLEAR closure missing or ambiguous',
      ),
    );

    const malformedCheckpoint = path.join(workRoot, 'documentation-baseline-9999.v1.json');
    writeFileSync(malformedCheckpoint, '{}\n');

    try {
      const beforeMalformedCheckpoint = snapshot();
      expect(forwardUpdateAuthority(root, forward.selector, forward.selectorSha, forwardRoot)).toBeNull();
      expectReadOnly(beforeMalformedCheckpoint);
    } finally {
      rmSync(malformedCheckpoint, { force: true });
    }

    const excessCheckpoints = Array.from({ length: 257 }, (_, index) =>
      path.join(workRoot, `documentation-baseline-${String(7000 + index).padStart(4, '0')}.v1.json`),
    );

    for (const file of excessCheckpoints) writeFileSync(file, '');

    try {
      expectAuthorityRefusal(
        forward.selector,
        forward.selectorSha,
        forwardRoot,
        'committed checkpoint inventory exceeds bound',
      );
    } finally {
      for (const file of excessCheckpoints) rmSync(file, { force: true });
    }

    const incompleteHistory = buildForwardLeafFixture(
      root,
      lineage.selector,
      lineage.selectorSha,
      lineage.cutoffSha,
      repairSuccessorManifest,
      undefined,
      { path: f.policyPath, bytes: Buffer.from(targetPolicy) },
      {
        generation: 'fixture-forward-history-missing-change',
        launcher: historyLauncher,
        additionalChanges: [{ path: documentPath, bytes: newDocumentBytes }],
        omitPlanChangedPaths: [f.policyPath],
      },
    );

    const incompleteOuter = buildForwardLeafFixture(
      root,
      incompleteHistory.selector,
      incompleteHistory.selectorSha,
      incompleteHistory.cutoffSha,
      incompleteHistory.successorManifest,
      undefined,
      undefined,
      { generation: 'fixture-forward-leaf-missing-change', launcher: selectedLauncher },
    );

    writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(incompleteOuter.selector));
    expectAuthorityRefusal(
      incompleteOuter.selector,
      incompleteOuter.selectorSha,
      incompleteOuter.generationRoot,
      'committed policy change is missing',
    );
    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed admitted forward journal fixture: ${root}\n`);
  }
};

const checkClearJournal = async () => {
  await runForwardAuthorityJournalFixture();
  await runForwardAuthorityJournalFixture({
    path: 'docs/agent-instructions/zz-forward-extra.md',
    originalBytes: '# Forward extra document before the admitted transition\n',
  });
};

export { checkClearJournal };
