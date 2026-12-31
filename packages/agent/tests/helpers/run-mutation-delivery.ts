import { expect, setSystemTime } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { run } from '../../bin/run.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { CanonicalJsonObject, CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { compareScopedSourceSnapshots } from '../../src/orchestration/scoped-source-snapshot-comparison.ts';
import { inspectHostWorkspaceDatabase, type StateVersion, type WorkState } from '../../src/host-state.ts';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { readSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import { type SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.js';
import {
  admittedInput,
  continuationState,
  createInitialSourceWorkFixture,
  expiredOwnerTime,
  issueInitialSourceFixtureWriter,
  prepareInitialSourceFrontier,
  workLease,
} from './initial-source-work-fixture.js';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from './failed-final-correction-fixture.ts';
import { markInitialSourceTimingPhase } from './initial-source-run-timing-diagnostic.ts';
import {
  parseJsonUnknown,
  parseTestRunPayload,
  requireIssuedActions,
  requireRecord,
  requireStateVersion,
} from './run-entrypoint-test-support.ts';
import { runSuccessfully, snapshotAuthorityFixture } from './run-entrypoint-shared.ts';
import { repositoryRelative } from './run-entrypoint-mutation-support.ts';
import { sourceRunArguments, expectedVersionArgs } from './run-mutation-inputs.ts';

function currentWriterAuthorization(work: WorkState) {
  return work.lifecycle.references.find(
    (reference) =>
      reference.kind === 'execution_approval' &&
      reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
      reference.disposition === 'current' &&
      reference.decision === 'approved',
  );
}

type AssuranceRecord = Record<string, CanonicalJsonValue>;

function issuedAssuranceActions(actions: CanonicalJsonValue | undefined, label: string) {
  assert.ok(Array.isArray(actions));

  // SAFETY: publicRun decodes canonical JSON. requireRecord verifies each member is an object but loses its JSON value type.
  return actions.map((action) => requireRecord(action, label) as AssuranceRecord);
}

function expectedPerspectives(kind: 'review' | 'reverse') {
  return ['correctness', 'security', 'assurance'].map((perspective) => [kind, perspective]);
}

// Producer: issued/reverse action records and the persisted review observation are JSON-representable
// payloads serialized into report files via JSON.stringify and parsed by the CLI's report gate.
function assuranceReportBody(action: AssuranceRecord, kind: 'review' | 'reverse', review?: AssuranceRecord) {
  const packet = requireRecord(action.packet, 'issued assurance packet');

  const actionId = action.action_id,
    issueId = action.issue_id;

  if (!isStringValue(actionId) || !isStringValue(issueId))
    throw new Error('Issued assurance action lacks its returned IDs.');

  if (!isStringValue(action.perspective)) throw new Error('Issued assurance action lacks its perspective.');

  let reviewActionId: string | undefined,
    reviewIssueId: string | undefined,
    agentId = `fixture:reviewer-${String(action.perspective)}`,
    historyId = `fixture:review-history-${String(action.perspective)}`;

  if (kind === 'reverse') {
    const acceptedReview = requireRecord(review, 'accepted review observation');

    if (
      !isStringValue(acceptedReview.action_id) ||
      !isStringValue(acceptedReview.issue_id) ||
      !isStringValue(acceptedReview.agent_id) ||
      !isStringValue(acceptedReview.history_id)
    )
      throw new Error('Accepted review observation lacks its returned bindings.');
    reviewActionId = acceptedReview.action_id;
    reviewIssueId = acceptedReview.issue_id;
    agentId = acceptedReview.agent_id;
    historyId = acceptedReview.history_id;
  }

  const report = {
    schema: kind === 'review' ? 'FinalAssuranceReview/v1' : 'FinalAssuranceReverse/v1',
    work_id: packet.work_id,
    attempt: packet.attempt,
    packet_id: packet.packet_id,
    action_id: actionId,
    issue_id: issueId,
    generation: packet.generation,
    implementation_fingerprint: packet.implementation_fingerprint,
    scope_id: packet.scope_id,

    ...(kind === 'review'
      ? { perspective: action.perspective }
      : { review_action_id: reviewActionId, review_issue_id: reviewIssueId }),
    agent_id: agentId,
    history_id: historyId,
    tool_call_ref: `fixture:${kind}-${String(action.perspective)}`,
    verdict: 'pass',
    evidence_refs: [`local://fixture/${kind}-${String(action.perspective)}`],
    checks: {
      scope_and_trace: 'pass',
      tests_security_rollback: 'pass',
      evidence_invalidation_binding: 'pass',
    },
  };

  return kind === 'review' ? { ...report, findings: [] } : report;
}

function prepareAcceptedDelivery(fixture: FailedFinalCorrectionFixture) {
  const delivery = fixture.journal.state.completed
    .flatMap((wave) => wave.items)
    .find((item) => item.request.stage_id === 'prepare_delivery');

  assert.ok(delivery?.issue_id && delivery.observation);
  expect(delivery.observation).toMatchObject({
    action_id: delivery.request.action_id,
    issue_id: delivery.issue_id,
    status: 'reported_complete',
  });

  const deliveryProposal = requireRecord(
    parseJsonUnknown(delivery.observation.summary),
    'accepted delivery proposal summary',
  );

  expect(deliveryProposal).toMatchObject({
    schema: 'VidaDeliveryProposal/v1',
    destination: 'isolated-fixture',
  });

  const work = fixture.store.readHostStateSnapshot(fixture.identity).work;
  assert.ok(work);
  const noEffectAttempt = work.execution.assignment_attempts.find((attempt) => attempt.status === 'no_effect');
  const writerAttempt = work.execution.assignment_attempts.find((attempt) => attempt.stage_id === 'develop_task');
  assert.ok(noEffectAttempt?.reconciliation && writerAttempt);
  expect(noEffectAttempt.stage_id).not.toBe(writerAttempt.stage_id);
  expect(writerAttempt.status).toBe('completed');
  expect(writerAttempt.previous_attempt_id).toBeNull();
  const sourceScope = fixture.journal.state.source_scope;
  assert.ok(sourceScope);

  const preparation = requireRecord(
    parseJsonUnknown(readFileSync(path.join(fixture.root, fixture.preparationPath), 'utf8')),
    'fixture final assurance preparation',
  );

  if (!isStringValue(preparation.delivery_manifest_path))
    throw new Error('Fixture preparation has no declared delivery manifest path.');
  const deliveryManifestPath = preparation.delivery_manifest_path;
  expect(deliveryManifestPath).toBe(`.agent/work/${fixture.identity.work_id}/delivery.json`);
  expect(sourceScope.entries.some((entry) => entry.path === deliveryManifestPath)).toBe(false);
  writeFileSync(
    path.join(fixture.root, ...deliveryManifestPath.split('/')),
    JSON.stringify({
      schema: 'FinalAssuranceDelivery/v1',
      work_id: fixture.identity.work_id,
      implementation_fingerprint: sourceScope.digest,
      destination: deliveryProposal.destination,
      order: deliveryProposal.order,
      post_deployment_checks: deliveryProposal.post_deployment_checks,
      created_files: deliveryProposal.created,
      modified_files: deliveryProposal.modified,
      repository_only_files: deliveryProposal.do_not_deploy,
    }),
  );
  const projectId = fixture.identity.project_ids[0];
  assert.ok(projectId);

  return { work, sourceScope, deliveryManifestPath, deliveryProposal, preparation, projectId };
}

function finalReceiptPath(fixture: FailedFinalCorrectionFixture, actionId: string) {
  return path.join(fixture.root, '.agent', 'work', fixture.identity.work_id, `final-${actionId}.json`);
}

function expectCompletedDelivery(
  fixture: FailedFinalCorrectionFixture,
  reverseResult: AssuranceRecord,
  currentVersion: StateVersion,
) {
  const finalAssurance = fixture.store.readFinalAssurance(fixture.identity, 1);
  assert.ok(finalAssurance);
  expect(finalAssurance.version).toEqual(currentVersion);
  expect(finalAssurance.state.actions.every((action) => action.issue_id && action.observation)).toBe(true);

  for (const action of finalAssurance.state.actions) {
    const observation = action.observation;
    assert.ok(observation);

    if (!isStringValue(action.issue_id)) throw new Error('Persisted assurance issue ID is absent.');
    expect(parseJsonUnknown(readFileSync(finalReceiptPath(fixture, action.action_id), 'utf8'))).toEqual(observation);
    expect(observation.action_id).toBe(action.action_id);
    expect(observation.issue_id).toBe(action.issue_id);

    if (action.kind === 'reverse') {
      if (observation.schema !== 'FinalAssuranceReverse/v1')
        throw new Error('Persisted reverse action has a non-reverse observation.');

      const pairedReview = finalAssurance.state.actions.find(
        (candidate) => candidate.kind === 'review' && candidate.perspective === action.perspective,
      );

      if (!pairedReview || !isStringValue(pairedReview.issue_id) || !pairedReview.observation)
        throw new Error('Persisted reverse action lacks its accepted review binding.');
      expect(observation.schema).toBe('FinalAssuranceReverse/v1');
      expect(observation.review_action_id).toBe(pairedReview.action_id);
      expect(observation.review_issue_id).toBe(pairedReview.issue_id);
    }
  }

  const completedHost = fixture.store.readHostStateSnapshot(fixture.identity);
  assert.ok(completedHost.work);
  expect(completedHost.work.lifecycle.phase).toBe('DELIVERY');
  const deliveryManifest = requireRecord(reverseResult.delivery_manifest, 'public delivery manifest');

  const deliveryReference = completedHost.work.lifecycle.references.find(
    (reference) => reference.kind === 'delivery_manifest' && reference.disposition === 'current',
  );

  assert.ok(deliveryReference);
  assert.ok(isStringValue(deliveryManifest.path));
  expect(deliveryReference.path).toBe(deliveryManifest.path);
  markInitialSourceTimingPhase('case.assurance.complete');
}

async function verifyDeliveryWitness(
  fixture: FailedFinalCorrectionFixture,
  terminalJournal: NonNullable<ReturnType<FailedFinalCorrectionFixture['ledger']['resume']>>,
  runArgs: string[],
) {
  const witnessHost = fixture.store.readHostStateSnapshot(fixture.identity);
  const witnessGeneration = 'fixture-completed-delivery';

  const payloadManifest = Buffer.from(
    JSON.stringify({
      schema: 'FixtureEvidencePayload/v1',
      journal: terminalJournal.version,
      runtime_acceptance: false,
    }),
  );

  const payloadManifestPath = path.join(fixture.root, 'fixture-evidence-payload.json');
  writeFileSync(payloadManifestPath, payloadManifest, { flag: 'wx' });
  const payloadManifestSha256 = createHash('sha256').update(payloadManifest).digest('hex');

  const witnessArgs = [
    ...runArgs,
    '--export-staged-witness',
    witnessGeneration,
    '--payload-manifest-sha256',
    payloadManifestSha256,
  ];

  const exported = requireRecord(await runSuccessfully(witnessArgs), 'completed staged witness export');
  expect(exported.status).toBe('staged_witness_exported');
  const exportDirectory = path.join(fixture.root, '.agent', 'cutover', witnessGeneration);
  const witnessBytes = readFileSync(path.join(exportDirectory, 'witness.json'));
  const witness = requireRecord(parseJsonUnknown(witnessBytes.toString('utf8')), 'native staged witness');
  expect(witness).toMatchObject({
    schema: 'VidaStagedRuntimeWitness/v1',
    payload_manifest_sha256: payloadManifestSha256,
    work_id: fixture.identity.work_id,
    attempt: 1,
    run_id: terminalJournal.state.run_id,
    ledger_revision: terminalJournal.version.revision,
    ledger_digest: terminalJournal.version.digest,
    mastra_status: 'success',
  });
  expect(witness.ledger_state).toEqual(terminalJournal.state);
  const witnessEvidenceBytes = readFileSync(path.join(exportDirectory, 'staged_runtime.json'));
  expect(exported.path).toBe(`.agent/cutover/${witnessGeneration}/staged_runtime.json`);
  expect(exported.sha256).toBe(createHash('sha256').update(witnessEvidenceBytes).digest('hex'));

  const witnessEvidence = requireRecord(
    parseJsonUnknown(witnessEvidenceBytes.toString('utf8')),
    'staged witness evidence',
  );

  expect(witnessEvidence.witness).toEqual({
    path: `.agent/cutover/${witnessGeneration}/witness.json`,
    sha256: createHash('sha256').update(witnessBytes).digest('hex'),
  });

  const expectedObservations = terminalJournal.state.completed.flatMap((wave) =>
    wave.items.map((item) => item.observation),
  );

  assert.ok(Array.isArray(witnessEvidence.observations));
  expect(witnessEvidence.observations).toHaveLength(expectedObservations.length);

  for (const [index, reference] of witnessEvidence.observations.entries()) {
    const ref = requireRecord(reference, 'staged observation reference');
    expect(ref.path).toBe(`.agent/cutover/${witnessGeneration}/observation-${index}.json`);
    const bytes = readFileSync(path.join(exportDirectory, `observation-${index}.json`));
    expect(ref.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
    const parsedObservation: unknown = parseJsonUnknown(bytes.toString('utf8'));
    expect(parsedObservation).toEqual(expectedObservations[index]);
  }

  const exportBeforeRetry = snapshotAuthorityFixture(exportDirectory);
  await assert.rejects(run(witnessArgs), { code: 'EEXIST' });
  expect(snapshotAuthorityFixture(exportDirectory)).toEqual(exportBeforeRetry);
  expect(readFileSync(payloadManifestPath)).toEqual(payloadManifest);
  expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(witnessHost);
  expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
  markInitialSourceTimingPhase('case.export.complete');
}

const validateProposal = async () => {
  let fixture: FailedFinalCorrectionFixture | undefined;

  let completed = false,
    pendingAssuranceIssue = false;

  try {
    fixture = await createFailedFinalCorrectionFixture('passing', { noEffectRetry: 'next-writer' });
    const assuranceFixture = fixture;

    const readHost = () => assuranceFixture.store.readHostStateSnapshot(assuranceFixture.identity);
    const readJournal = () => assuranceFixture.ledger.resume(assuranceFixture.identity.work_id, 1);
    const readAssurance = () => assuranceFixture.store.readFinalAssurance(assuranceFixture.identity, 1);

    const { work, sourceScope, deliveryManifestPath, deliveryProposal, preparation, projectId } =
      prepareAcceptedDelivery(fixture);

    const version = fixture.journal.version;

    const runArgs = sourceRunArguments(
        fixture,
        projectId,
        'AGENT.sidecar.md',
        work.binding.work_source_revision,
        fixture.producerInput.selection,
        fixture.producerInput.workflowId,
      ),
      // Producer: the run payload is the CLI's VidaAgentRunResult/v1 JSON contract (parseTestRunPayload below
      // validates its identity members); every member is emitted as a structural JSON value.
      publicRun = async (
        args: string[],
      ): Promise<Record<string, CanonicalJsonValue> & { state_version: StateVersion }> => {
        // SAFETY: the run result is the emitted JSON payload contract, so its members are structural canonical
        // values; the shared requireRecord gate cannot narrow to canonical, so assert at this single producer
        // gate for the spread return below.
        const result = requireRecord(
          await run([...runArgs, ...args]),
          'public final assurance operation result',
        ) as Record<string, CanonicalJsonValue>;

        const typedResult = parseTestRunPayload({
          schema: result.schema,
          status: result.status,
          state_version: result.state_version,
        });

        // SAFETY: state_version is the payload's validated JSON member (requireStateVersion checks its shape);
        // the object it returns is a structural JSON record, so satisfy the canonical index contract of the
        // narrowed return annotation.
        return {
          ...result,
          state_version: requireStateVersion(typedResult.state_version) as StateVersion & CanonicalJsonObject,
        };
      };

    const publicReport = (at: StateVersion, reportPath: string) =>
      publicRun([...expectedVersionArgs(at), '--report', reportPath]);

    const issueWave = (at: StateVersion) => publicRun([...expectedVersionArgs(at), '--issue-wave', 'true']);

    const terminalHost = readHost();
    const terminalJournal = readJournal();
    assert.ok(terminalJournal);

    const expectTerminalUnchanged = () => {
      expect(readHost()).toEqual(terminalHost);
      expect(readJournal()).toEqual(terminalJournal);
    };

    expect(terminalJournal.resume_status).toBe('blocked');
    const terminal = await publicRun([]);
    expect(terminal.resume_status).toBe('complete');
    expect(terminal.state_version).toEqual(terminalJournal.version);
    expect(terminal.next_actions).toEqual([]);
    expect(terminal.issued_actions).toEqual([]);
    // SAFETY: terminal.delivery_instruction is a member of the emitted JSON payload contract (narrowed above),
    // so its members are structural canonical values; the shared requireRecord gate cannot narrow to canonical,
    // so assert at this single producer gate for the toEqual comparisons below.

    const instruction = requireRecord(terminal.delivery_instruction, 'terminal delivery instruction') as Record<
      string,
      CanonicalJsonValue
    >;

    expect(instruction).toMatchObject({
      implementation_fingerprint: sourceScope.digest,
      destination: deliveryProposal.destination,
      order: deliveryProposal.order,
    });
    expect(terminal.delivery_evidence).toEqual({
      classification: 'caller_report_consistency',
      test_execution_verified: false,
    });
    expectTerminalUnchanged();
    const currentSourcePath = path.join(fixture.root, 'AGENT.sidecar.md');
    const currentSourceBytes = readFileSync(currentSourcePath);

    try {
      writeFileSync(currentSourcePath, Buffer.concat([currentSourceBytes, Buffer.from('\nchanged terminal Source\n')]));
      await assert.rejects(run(runArgs), { code: 'GAP-VIDA-RUN-CONTEXT-001' });
      expectTerminalUnchanged();
    } finally {
      writeFileSync(currentSourcePath, currentSourceBytes);
    }

    expect(readFileSync(currentSourcePath)).toEqual(currentSourceBytes);
    const terminalRetry = await publicRun([]);
    expect(terminalRetry.delivery_instruction).toEqual(instruction);
    expect(terminalRetry.delivery_evidence).toEqual(terminal.delivery_evidence);
    expect(terminalRetry.state_version).toEqual(terminalJournal.version);
    expectTerminalUnchanged();
    assert.ok(work.execution.run_id);

    const engineBinding = {
      repositoryRoot: fixture.root,
      config: fixture.config,
      selection: fixture.producerInput.selection,
      context: fixture.producerInput.context,
      workflowId: fixture.producerInput.workflowId,
      runId: work.execution.run_id,
    };

    const beforeStaleEngine = readSessionEngineSnapshot(engineBinding);
    assert.ok(beforeStaleEngine);
    const preparationPath = path.join(fixture.root, fixture.preparationPath);
    const preparationBytes = readFileSync(preparationPath);
    assert.ok(isStringValue(preparation.clear_path));

    const preservedPaths = [
      'docs/agent-instructions/documentation-policy.v1.json',
      preparation.clear_path,
      deliveryManifestPath,
    ].map((relative) => path.join(assuranceFixture.root, relative));

    const preservedBytes = preservedPaths.map((file) => readFileSync(file));
    const retrySourcePaths = sourceScope.entries.map((entry) => entry.path);
    const beforeRetrySource = snapshotDeclaredSources(requireSafeRepositoryAccess(fixture.root), retrySourcePaths);

    const expectPreparationInputsUnchanged = () => {
      expect(readFileSync(preparationPath)).toEqual(preparationBytes);
      expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
      expect(
        compareScopedSourceSnapshots(
          beforeRetrySource,
          snapshotDeclaredSources(requireSafeRepositoryAccess(assuranceFixture.root), retrySourcePaths),
        ),
      ).toEqual([]);
    };

    expect(readAssurance()).toBeNull();
    expect(version).toEqual(terminalJournal.version);
    const staleVersion = { ...version, digest: (version.digest[0] === 'a' ? 'b' : 'a') + version.digest.slice(1) };
    await assert.rejects(
      run([...runArgs, ...expectedVersionArgs(staleVersion), '--prepare-assurance', preparationPath]),
      {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'Assurance preparation journal version is stale.',
      },
    );
    expectTerminalUnchanged();
    expect(readAssurance()).toBeNull();
    expect(readSessionEngineSnapshot(engineBinding)).toEqual(beforeStaleEngine);
    expectPreparationInputsUnchanged();
    markInitialSourceTimingPhase('case.assurance.started');
    const assurance = await publicRun([...expectedVersionArgs(version), '--prepare-assurance', preparationPath]);
    expect(assurance.status).toBe('assurance_resumed');
    expect(assurance.assurance_status).toBe('ready');
    expect(assurance.issued_actions).toEqual([]);
    assert.ok(Array.isArray(assurance.next_actions));
    const nextActions = assurance.next_actions.map((action) => requireRecord(action, 'final assurance action'));
    expect(
      nextActions.map((action) => requireRecord(action.packet, 'current assurance packet').implementation_fingerprint),
    ).toEqual([sourceScope.digest, sourceScope.digest, sourceScope.digest]);
    expect(nextActions.map((action) => [action.kind, action.perspective, action.issue_id])).toEqual([
      ['review', 'correctness', null],
      ['review', 'security', null],
      ['review', 'assurance', null],
    ]);
    expect(nextActions.every((action) => action.tool === 'spawn_agent')).toBe(true);
    const beforeRetryHost = readHost();
    const beforeRetryJournal = readJournal();
    const beforeRetryAssurance = readAssurance();
    assert.ok(beforeRetryJournal && beforeRetryAssurance);
    const beforeRetryEngine = readSessionEngineSnapshot(engineBinding);
    assert.ok(beforeRetryEngine);
    const alternatePreparationPath = path.join(path.dirname(preparationPath), 'foreign-preparation.json');
    expect(existsSync(alternatePreparationPath)).toBe(false);
    await assert.rejects(
      run([
        ...runArgs,
        ...expectedVersionArgs(assurance.state_version),
        '--prepare-assurance',
        alternatePreparationPath,
      ]),
      {
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'Assurance preparation retry differs from the current packet.',
      },
    );
    expect(existsSync(alternatePreparationPath)).toBe(false);
    expectPreparationInputsUnchanged();
    expect(readHost()).toEqual(beforeRetryHost);
    expect(readJournal()).toEqual(beforeRetryJournal);
    expect(readAssurance()).toEqual(beforeRetryAssurance);
    expect(readSessionEngineSnapshot(engineBinding)).toEqual(beforeRetryEngine);
    pendingAssuranceIssue = true;

    const issueReviews = await issueWave(requireStateVersion(assurance.state_version));
    expect(issueReviews.status).toBe('assurance_wave_issued');
    expect(issueReviews.assurance_status).toBe('issued_outcome_uncertain');
    expect(issueReviews.next_actions).toEqual([]);

    const issuedReviews = issuedAssuranceActions(issueReviews.issued_actions, 'issued final assurance review');
    expect(issuedReviews.map((action) => [action.kind, action.perspective])).toEqual(expectedPerspectives('review'));
    expect(issuedReviews.every((action) => isStringValue(action.issue_id))).toBe(true);

    // Producer: issued/reverse action records build the report file names below; they are JSON-representable.
    const reportPathFor = (kind: string, action: AssuranceRecord) => {
      if (!isStringValue(action.perspective)) throw new Error('Issued action lacks its perspective.');

      return path.join(
        assuranceFixture.root,
        '.agent',
        'work',
        assuranceFixture.identity.work_id,
        `${kind}-${action.perspective}.json`,
      );
    };

    const writeReview = (action: AssuranceRecord) => {
      const file = reportPathFor('final-review', action);
      writeFileSync(file, JSON.stringify(assuranceReportBody(action, 'review')));

      return file;
    };

    const firstReview = issuedReviews[0];
    assert.ok(firstReview);

    const firstReviewPath = writeReview(firstReview);

    const hostBeforeStaleReport = readHost(),
      finalBeforeStaleReport = readAssurance();

    assert.ok(finalBeforeStaleReport);
    await Promise.resolve(
      expect(publicReport(requireStateVersion(assurance.state_version), firstReviewPath)).rejects.toMatchObject({
        code: 'GAP-VIDA-RUN-CONTEXT-001',
        message: 'Final assurance journal version is stale.',
      }),
    );
    expect(readHost()).toEqual(hostBeforeStaleReport);
    expect(readAssurance()).toEqual(finalBeforeStaleReport);

    let currentVersion = requireStateVersion(issueReviews.state_version),
      finalReviewResult: Record<string, CanonicalJsonValue> | undefined;

    for (const [index, review] of issuedReviews.entries()) {
      const reportPath = writeReview(review);
      const expectedBeforeReport = currentVersion;
      const reported = await publicReport(currentVersion, reportPath);
      expect(reported.status).toBe('assurance_reported');
      currentVersion = requireStateVersion(reported.state_version);
      finalReviewResult = reported;

      if (review === firstReview) {
        const retry = await publicReport(currentVersion, reportPath);
        expect(retry.status).toBe('assurance_report_retrieved');
        expect(retry.state_version).toEqual(reported.state_version);

        const hostBeforeConflict = readHost(),
          finalBeforeConflict = readAssurance(),
          conflictingReportPath = reportPathFor('conflicting-final-review', review);

        writeFileSync(
          conflictingReportPath,
          JSON.stringify({ ...assuranceReportBody(review, 'review'), findings: ['conflicting retry'] }),
        );
        await Promise.resolve(
          expect(publicReport(currentVersion, conflictingReportPath)).rejects.toThrow(
            /changed report retry conflicts/u,
          ),
        );
        expect(readHost()).toEqual(hostBeforeConflict);
        expect(readAssurance()).toEqual(finalBeforeConflict);
      }

      if (index < issuedReviews.length - 1) {
        expect(reported.assurance_status).toBe('issued_outcome_uncertain');
        expect(reported.next_actions).toEqual([]);
      } else {
        assert.ok(Array.isArray(reported.next_actions));

        const reportedReverseActions = reported.next_actions.map((action) =>
          requireRecord(action, 'third-review response reverse action'),
        );

        expect(reportedReverseActions.map((action) => [action.kind, action.perspective])).toEqual(
          expectedPerspectives('reverse'),
        );

        const hostBeforeRetry = readHost(),
          finalBeforeRetry = readAssurance(),
          retry = await publicReport(expectedBeforeReport, reportPath);

        assert.ok(finalBeforeRetry);
        expect(finalBeforeRetry.version).toEqual(reported.state_version);
        expect(retry.status).toBe('assurance_report_retrieved');
        expect(retry.state_version).toEqual(finalBeforeRetry.version);
        expect(retry.assurance_status).toBe('ready');
        expect(retry.next_actions).toEqual(reported.next_actions);
        expect(readHost()).toEqual(hostBeforeRetry);
        expect(readAssurance()).toEqual(finalBeforeRetry);
        finalReviewResult = retry;
      }
    }

    assert.ok(finalReviewResult);
    expect(finalReviewResult.assurance_status).toBe('ready');
    assert.ok(Array.isArray(finalReviewResult.next_actions));

    const reverseActions = finalReviewResult.next_actions.map((action) =>
      requireRecord(action, 'public next final assurance reverse action'),
    );

    expect(reverseActions.map((action) => [action.kind, action.perspective])).toEqual(expectedPerspectives('reverse'));

    for (const reverse of reverseActions) {
      expect(reverse.issue_id).toBeNull();
      expect(reverse.target_agent_id).toBeNull();
      expect(reverse.tool).toBe('followup_task');
      const review = requireRecord(reverse.review, 'perspective-bound accepted review');
      expect(review.schema).toBe('FinalAssuranceReview/v1');
      expect(review.perspective).toBe(reverse.perspective);
      expect(review.verdict).toBe('pass');
      expect(review.action_id).toBe(
        issuedReviews.find((candidate) => candidate.perspective === reverse.perspective)?.action_id,
      );
      expect(review.issue_id).toBe(
        issuedReviews.find((candidate) => candidate.perspective === reverse.perspective)?.issue_id,
      );
    }

    const issueReverses = await issueWave(currentVersion);
    expect(issueReverses.status).toBe('assurance_wave_issued');

    const issuedReverses = issuedAssuranceActions(issueReverses.issued_actions, 'issued final assurance reverse');
    expect(issuedReverses.map((action) => [action.kind, action.perspective])).toEqual(expectedPerspectives('reverse'));
    currentVersion = requireStateVersion(issueReverses.state_version);
    let reverseResult: Record<string, CanonicalJsonValue> | undefined;

    for (const [index, reverse] of issuedReverses.entries()) {
      // SAFETY: the persisted observation round-trips through the host-state store as JSON, so its members
      // are structural canonical values; the shared requireRecord gate cannot narrow to canonical, so assert
      // at this single gate for the assuranceReportBody third-argument call below.
      const acceptedReview = requireRecord(
        readAssurance()?.state.actions.find(
          (action) => action.kind === 'review' && action.perspective === reverse.perspective,
        )?.observation,
        'persisted perspective review observation',
      ) as Record<string, CanonicalJsonValue>;

      expect(reverse.target_agent_id).toBe(acceptedReview.agent_id);
      const reportPath = reportPathFor('final-reverse', reverse);
      writeFileSync(reportPath, JSON.stringify(assuranceReportBody(reverse, 'reverse', acceptedReview)));

      if (index === issuedReverses.length - 1) {
        const hostBeforeDelivery = readHost();
        const journalBeforeDelivery = readJournal();
        const manifestFile = path.join(fixture.root, deliveryManifestPath);
        const manifestBytes = readFileSync(manifestFile);
        const manifest = requireRecord(parseJsonUnknown(manifestBytes.toString('utf8')), 'delivery manifest');
        let blocked: Awaited<ReturnType<typeof publicRun>>;

        try {
          writeFileSync(manifestFile, JSON.stringify({ ...manifest, work_id: 'foreign-work' }));
          blocked = await publicReport(currentVersion, reportPath);
        } finally {
          writeFileSync(manifestFile, manifestBytes);
        }

        expect(blocked.status).toBe('assurance_reported');
        expect(blocked.assurance_status).toBe('reviewed');
        expect(blocked.delivery_gap).toBe('GAP-FINAL-ASSURANCE-001: current explicit delivery manifest missing');
        expect(blocked.delivery_manifest).toBeNull();
        expect(readHost()).toEqual(hostBeforeDelivery);
        expect(readJournal()).toEqual(journalBeforeDelivery);
        const accepted = readAssurance();
        assert.ok(accepted);
        expect(accepted.version).toEqual(blocked.state_version);
        expect(accepted.state.actions.every((entry) => entry.issue_id && entry.observation)).toBe(true);

        for (const entry of accepted.state.actions) {
          expect(existsSync(finalReceiptPath(fixture, entry.action_id))).toBe(false);
        }

        expectPreparationInputsUnchanged();
        currentVersion = blocked.state_version;
      }

      const reported = await publicReport(currentVersion, reportPath);
      expect(reported.delivery_gap).toBeNull();
      expect(reported.status).toBe(index === issuedReverses.length - 1 ? 'delivery' : 'assurance_reported');
      currentVersion = requireStateVersion(reported.state_version);
      reverseResult = reported;
    }

    assert.ok(reverseResult);
    expect(reverseResult.assurance_status).toBe('reviewed');

    expectCompletedDelivery(fixture, reverseResult, currentVersion);
    await verifyDeliveryWitness(fixture, terminalJournal, runArgs);
    pendingAssuranceIssue = false;
    completed = true;
  } finally {
    fixture?.close(() => completed && !pendingAssuranceIssue);
  }
};

const acceptWriterReport = async () => {
  let root: string | undefined;
  let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  let completed = false;
  let clockHeld = false;
  const failures: unknown[] = [];

  try {
    fixture = await createInitialSourceWorkFixture({ onRoot: (value) => (root = value) });
    const sourceFixture = fixture;
    const input = admittedInput(sourceFixture);
    const clockFloor = expiredOwnerTime(sourceFixture);
    setSystemTime(new Date(clockFloor));
    clockHeld = true;
    await prepareInitialSourceFrontier(sourceFixture, 'writer');
    const originalReceipt = sourceFixture.store?.readInitialSourceContinuationReceipt(sourceFixture.identity, 1);
    assert.ok(originalReceipt);
    const issued = await issueInitialSourceFixtureWriter(sourceFixture);
    const before = continuationState(sourceFixture);
    const item = before.journal.items[0];
    const sourceScope = before.journal.source_scope;
    assert.ok(item?.issue_id && sourceScope && sourceFixture.store);
    expect(item.issue_id).toBe(issued.writer.issue_id);
    expect(item.host_reservation?.approvalAction).toBe('source.write');
    expect(item.host_reservation?.receipt.attempt.attempt_id).toBe(issued.hostAttemptId);
    expect(item.request.scope_digest).toBe(originalReceipt.request.currentSourceScope.digest);
    expect(sourceScope.digest).toBe(originalReceipt.request.currentSourceScope.digest);
    expect(item.observation).toBeNull();
    expect(item.host_reservation?.authorization).toMatchObject({
      receipt: { attempt: { status: 'started' } },
      approval: { status: 'commit_unknown' },
    });
    assert.ok(sourceFixture.bridge);
    const engineBeforeRetirement = await sourceFixture.bridge.snapshot();

    const sourceBeforeRetirement = snapshotDeclaredSources(
      requireSafeRepositoryAccess(sourceFixture.root),
      sourceFixture.documents,
    );

    expect(compareScopedSourceSnapshots(sourceScope, sourceBeforeRetirement)).toEqual([]);

    const retirementPath = path.join(
      sourceFixture.root,
      '.agent',
      'work',
      sourceFixture.identity.work_id,
      'interrupted-source-inspect.json',
    );

    const retirementBytes = Buffer.from(JSON.stringify({ identity: sourceFixture.identity, attempt: 1 }));
    writeFileSync(retirementPath, retirementBytes, { flag: 'wx' });

    const retirementArgs = [
      '--retire-interrupted-source-owner',
      'true',
      '--mode',
      'inspect',
      '--project-root',
      sourceFixture.root,
      '--native-session-handle',
      input.nativeSessionHandle,
      '--request',
      repositoryRelative(sourceFixture.root, retirementPath),
    ];

    const expectRetirementFilesUnchanged = () => {
      expect(readFileSync(retirementPath)).toEqual(retirementBytes);
      assert.deepEqual(
        snapshotDeclaredSources(requireSafeRepositoryAccess(sourceFixture.root), sourceFixture.documents),
        sourceBeforeRetirement,
      );
    };

    const foreignOwnerArgs = [...retirementArgs];
    foreignOwnerArgs[foreignOwnerArgs.indexOf('--native-session-handle') + 1] = input.nativeSessionHandle + '-foreign';
    await assert.rejects(run(foreignOwnerArgs), {
      message: 'Interrupted Source retirement current owner or project binding differs',
    });
    expect(continuationState(sourceFixture)).toEqual(before);
    expect(await sourceFixture.bridge.snapshot()).toEqual(engineBeforeRetirement);
    expectRetirementFilesUnchanged();
    const retirement = requireRecord(await runSuccessfully(retirementArgs), 'Interrupted Source inspection');
    expect(retirement).toEqual({
      status: 'interrupted_source_retirement_inspected',
      request: {
        identity: sourceFixture.identity,
        attempt: 1,
        actionId: item.request.action_id,
        issueId: item.issue_id,
        expectedWork: before.workVersion,
        expectedLedger: before.ledgerVersion,
        expectedJournal: before.journalVersion,
        expectedMaintenanceGeneration: before.maintenanceGeneration,
      },
      owner_thread_id: input.nativeSessionHandle,
      rights_granted: false,
      attempt_outcome_resolved: false,
    });
    expect(continuationState(sourceFixture)).toEqual(before);
    expect(await sourceFixture.bridge.snapshot()).toEqual(engineBeforeRetirement);
    expectRetirementFilesUnchanged();
    const projectId = sourceFixture.identity.project_ids[0];
    assert.ok(projectId);

    const args = sourceRunArguments(
      sourceFixture,
      projectId,
      sourceFixture.documents[0],
      originalReceipt.request.currentSourceScope.digest,
      input.selection,
      'task_execution',
    );

    const changedPath = sourceFixture.documents[0];

    const sourceAuthorizationReference = currentWriterAuthorization(before.work);

    assert.ok(sourceAuthorizationReference);
    const sourceAuthorizationBytes = readFileSync(path.join(sourceFixture.root, sourceAuthorizationReference.path));
    expect(createHash('sha256').update(sourceAuthorizationBytes).digest('hex')).toBe(
      sourceAuthorizationReference.sha256,
    );

    const sourceAuthorization = requireRecord(
      parseJsonUnknown(sourceAuthorizationBytes.toString('utf8')),
      'initial Source writer authorization',
    );

    expect(sourceAuthorization.scope_digest).not.toBe(before.work.binding.work_source_revision);
    await assert.rejects(
      run([
        ...args,
        ...expectedVersionArgs(before.journalVersion),
        '--renew-lease',
        'true',
        '--native-session-handle',
        input.nativeSessionHandle,
        '--lease-generation',
        String(workLease(before.work).generation),
      ]),
      { code: 'GAP-VIDA-RUN-CONTEXT-001', message: 'Writer heartbeat source authority changed.' },
    );
    expect(continuationState(sourceFixture)).toEqual(before);
    writeFileSync(
      path.join(sourceFixture.root, changedPath),
      readFileSync(path.join(sourceFixture.root, changedPath), 'utf8') + 'public initial-source writer report\n',
    );

    const sourceAfter = snapshotDeclaredSources(
      requireSafeRepositoryAccess(sourceFixture.root),
      sourceFixture.documents,
    );

    const changedPaths = compareScopedSourceSnapshots(sourceScope, sourceAfter)
      .map((change) => change.path)
      .sort();

    expect(changedPaths).toEqual([changedPath]);

    const reportPath = path.join(
      sourceFixture.root,
      '.agent',
      'work',
      sourceFixture.identity.work_id,
      'initial-source-writer-report.json',
    );

    const summary = 'The issued initial Source writer changed one implementation path.';

    const observation: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: item.issue_id,
      host_attempt_id: issued.hostAttemptId,
      agent_id: 'fixture:initial-source-public-writer',
      tool_call_ref: 'fixture:initial-source-public-writer-call',
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      changed_paths: changedPaths,
      evidence_refs: ['fixture://initial-source-public-writer'],
    };

    const rejectChangedScope = async (flag: '--issue-wave' | '--report', value: string) => {
      await assert.rejects(
        run([...args, ...expectedVersionArgs(before.journalVersion), flag, value]),
        /Initial Source continuation does not match the current scoped Source snapshot/,
      );
      expect(continuationState(sourceFixture)).toEqual(before);
    };

    await rejectChangedScope('--issue-wave', 'true');
    const foreignReportPath = path.join(path.dirname(reportPath), 'initial-source-writer-foreign-report.json');
    writeFileSync(
      foreignReportPath,
      JSON.stringify({ ...observation, action_id: canonicalJsonDigest('foreign initial-source action') }),
      { flag: 'wx' },
    );

    await rejectChangedScope('--report', foreignReportPath);
    const incompletePath = path.join(path.dirname(reportPath), 'initial-source-incomplete-report.json');
    writeFileSync(incompletePath, JSON.stringify({ ...observation, changed_paths: [] }), { flag: 'wx' });
    await rejectChangedScope('--report', incompletePath);
    writeFileSync(reportPath, JSON.stringify(observation), { flag: 'wx' });

    const reportWriter = (at: StateVersion) =>
      runSuccessfully([...args, ...expectedVersionArgs(at), '--report', reportPath]);

    const raw = requireRecord(
      await reportWriter(before.journalVersion),
      'accepted public initial Source writer report',
    );

    const result = parseTestRunPayload(raw);
    expect(raw.mastra_run_id).toBe(before.work.execution.run_id);
    const after = continuationState(sourceFixture);
    expect(result.state_version).toEqual(after.journalVersion);
    expect(sourceFixture.store.readInitialSourceContinuationReceipt(sourceFixture.identity, 1)).toEqual(
      originalReceipt,
    );

    const observedItem = [...after.journal.completed.flatMap((wave) => wave.items), ...after.journal.items].find(
      (candidate) => candidate.request.action_id === item.request.action_id,
    );

    expect(observedItem?.observation).toEqual(observation);

    const completedAttempt = after.work.execution.assignment_attempts.find(
      (attempt) => attempt.attempt_id === issued.hostAttemptId,
    );

    expect(completedAttempt).toMatchObject({
      status: 'completed',
      result: observation,
      result_digest: canonicalJsonDigest(observation),
    });
    expect(after.journal.source_scope).toEqual(sourceAfter);
    expect(after.work.execution.run_id).toBe(before.work.execution.run_id);
    expect(
      after.ledger.claims.some(
        (claim) => claim.status === 'active' && claim.resources.some((resource) => resource.startsWith('file:')),
      ),
    ).toBe(false);
    const reportBytes = readFileSync(reportPath);

    const retried = requireRecord(
      await reportWriter(after.journalVersion),
      'retried public initial Source writer report',
    );

    expect(retried.mastra_run_id).toBe(before.work.execution.run_id);
    expect(continuationState(sourceFixture)).toEqual(after);
    expect(readFileSync(reportPath).equals(reportBytes)).toBe(true);
    completed = true;
  } catch (error) {
    failures.push(error);
  } finally {
    try {
      await fixture?.close();
    } catch (error) {
      failures.push(error);
    }

    try {
      if (clockHeld) setSystemTime();
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length > 0 || !completed) {
    if (root) process.stderr.write(`Retained failed initial Source public report fixture: ${root}\n`);

    if (failures.length === 1) throw failures[0];

    if (failures.length > 1)
      throw new AggregateError(failures, 'Initial Source public report assertions or resource close failed');
    throw new Error('Initial Source public report fixture did not complete');
  }

  if (root) rmSync(root, { recursive: true, force: true });
};

const recoverLease = async () => {
  let root: string | undefined;
  let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
  let completed = false;

  try {
    fixture = await createInitialSourceWorkFixture({
      researchSynthesis: true,
      onRoot: (value) => (root = value),
    });
    const sourceFixture = fixture;
    const input = admittedInput(sourceFixture);
    const initial = continuationState(sourceFixture);
    const initialSourceScope = initial.journal.source_scope;
    assert.ok(initialSourceScope && sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);
    expect(initial.work.lifecycle.phase).toBe('INTAKE');
    expect(initial.work.execution.assignment_attempts).toEqual([]);

    const initialAuthority = currentWriterAuthorization(initial.work);

    assert.ok(initialAuthority);
    const initialAuthorityBytes = readFileSync(path.join(sourceFixture.root, initialAuthority.path));
    expect(createHash('sha256').update(initialAuthorityBytes).digest('hex')).toBe(initialAuthority.sha256);
    const projectId = sourceFixture.identity.project_ids[0];
    assert.ok(projectId);

    const args = sourceRunArguments(
      sourceFixture,
      projectId,
      sourceFixture.documents[0],
      initialSourceScope.digest,
      input.selection,
      'task_execution',
    );

    await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);
    await sourceFixture.bridge.close();
    sourceFixture.bridge = null;
    sourceFixture.ledger.close();
    sourceFixture.ledger = null;
    sourceFixture.database?.close(true);
    sourceFixture.database = null;
    sourceFixture.store = null;

    const prepared = parseTestRunPayload(await run(args));
    const preparedVersion = requireStateVersion(prepared.state_version);

    const issued = parseTestRunPayload(
      await run([...args, ...expectedVersionArgs(preparedVersion), '--issue-wave', 'true']),
    );

    const issuedActions = requireIssuedActions(issued);
    expect(issuedActions).toHaveLength(1);
    const issuedAction = issuedActions[0];
    assert.ok(issuedAction?.issue_id);
    expect(issuedAction.action.stage_id).toBe('research_parallel');
    const issuedVersion = requireStateVersion(issued.state_version);
    const sourceEntry = initialSourceScope.entries[0];
    assert.ok(sourceEntry);
    const sourceId = 'accepted-initial-source';

    const question = 'What does the admitted fixture document support?';

    const summary = JSON.stringify({
      schema: 'VidaResearchObservationOutput/v1',
      topic: 'Initial source recovery prerequisite',
      objective: 'Accept the read-only research prerequisite.',
      question,
      source_refs: [
        {
          source_id: sourceId,
          source_kind: 'internal',
          locator: sourceEntry.path,
          title: 'Admitted fixture document',
          claim: 'AC-INITIAL-SOURCE SR-INITIAL-SOURCE: the accepted source supports the initial work item.',
          retrieved_at: '2026-10-07T00:00:00Z',
          version_or_date: '2026-10-07',
          independence_group: 'fixture',
          digest: sourceEntry.sha256,
        },
      ],
      findings: [
        {
          finding_id: sourceId,
          statement: 'The admitted fixture document is present.',
          source_ids: [sourceId],
          evidence_class: 'Code',
          status: 'confirmed',
        },
      ],
      uncertainties: [],
      conflicts: [],
      evidence_classes: ['Code'],
      br_ids: [],
      sr_ids: ['SR-INITIAL-SOURCE'],
      ac_ids: ['AC-INITIAL-SOURCE'],
      gap_ids: [],
      options: [
        {
          option_id: 'retain',
          label: 'Retain accepted evidence',
          description: 'Use the bounded read-only result.',
          evidence_refs: [sourceId],
        },
      ],
      recommendation: {
        option_id: 'retain',
        rationale: 'The admitted fixture document supports the result.',
        evidence_refs: [sourceId],
      },
      completeness: {
        status: 'pass',
        required_questions: [question],
        answered_questions: [question],
        missing_questions: [],
        material_gaps: [],
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'not_required',
          live_check: null,
        },
      },
      readiness: 'informational',
    });

    const reportPath = path.join(
      sourceFixture.root,
      '.agent',
      'work',
      sourceFixture.identity.work_id,
      'initial-research-report.json',
    );

    writeFileSync(
      reportPath,
      JSON.stringify({
        schema: 'VidaSessionObservation/v1',
        action_id: issuedAction.action.action_id,
        issue_id: issuedAction.issue_id,
        agent_id: 'fixture:accepted-researcher',
        tool_call_ref: 'fixture:accepted-initial-source-research',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: [sourceId],
      }),
    );

    const reported = requireRecord(
      await run([...args, ...expectedVersionArgs(issuedVersion), '--report', reportPath]),
      'accepted initial research report',
    );

    expect(reported.resume_status).toBe('ready');

    const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);

    const databaseRelativePath = repositoryRelative(
      sourceFixture.root,
      sessionHandoffDatabasePath(sourceFixture.root, sourceFixture.config),
    );

    const inspectRecoveryState = () =>
      inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);

    const beforeRecovery = inspectRecoveryState();
    const recoveryWork = beforeRecovery.work[0];
    const recoveryJournal = beforeRecovery.journals[0];
    assert.ok(recoveryWork?.state.lease && beforeRecovery.ledger && recoveryJournal);
    const recoveryLease = recoveryWork.state.lease;

    const recoveryTicket = beforeRecovery.ledger.tickets.find((ticket) => ticket.ticket_id === recoveryLease.ticket_id);

    assert.ok(recoveryTicket?.expires_at);

    const recoveryClaims = beforeRecovery.ledger.claims.filter(
      (claim) => claim.ticket_id === recoveryLease.ticket_id && claim.status === 'active',
    );

    expect(recoveryClaims).toHaveLength(1);
    expect(recoveryClaims[0]).toMatchObject({
      work_id: recoveryWork.identity.work_id,
      thread_id: recoveryLease.thread_id,
      generation: recoveryLease.generation,
      lease_expires_at: recoveryTicket.expires_at,
    });
    expect(recoveryWork.state.lifecycle.phase).toBe('INTAKE');
    expect(recoveryWork.state.execution.assignment_attempts).toEqual([]);
    expect(recoveryJournal.state.completed.length).toBeGreaterThan(0);
    expect(
      recoveryJournal.state.completed.every(
        (wave) =>
          wave.items.length > 0 &&
          wave.items.every(
            (item) =>
              item.issue_id !== null &&
              item.observation?.status === 'reported_complete' &&
              item.host_reservation === undefined &&
              item.research_normalization !== undefined,
          ),
      ),
    ).toBe(true);
    expect(
      recoveryJournal.state.items.every(
        (item) => item.issue_id === null && item.observation === null && item.host_reservation === undefined,
      ),
    ).toBe(true);

    const approvedAuthority = currentWriterAuthorization(recoveryWork.state);

    assert.ok(approvedAuthority);
    expect(approvedAuthority.sha256).toBe(initialAuthority.sha256);
    const recoveryVersion = recoveryJournal.version;

    const recoveryExpiresAt = expiredOwnerTime(sourceFixture, {
      work: recoveryWork.state,
      ledger: beforeRecovery.ledger,
    });

    try {
      setSystemTime(new Date(recoveryExpiresAt));

      const recovered = requireRecord(
        await run([
          ...args,
          ...expectedVersionArgs(recoveryVersion),
          '--recover-expired-lease',
          'true',
          '--rebind-current-bundle',
          'true',
          '--native-session-handle',
          input.nativeSessionHandle,
          '--lease-generation',
          String(recoveryLease.generation),
        ]),
        'authorized expired initial-source recovery',
      );

      expect(recovered.status).toBe('inspected');
      expect(recovered.work_id).toBe(sourceFixture.identity.work_id);
      const afterRecovery = inspectRecoveryState();
      const recoveredWork = afterRecovery.work[0];
      assert.ok(recoveredWork?.state.lease && afterRecovery.journals[0] && afterRecovery.ledger);
      expect(recoveredWork.state.lease.thread_id).toBe(recoveryLease.thread_id);
      expect(recoveredWork.state.lease.generation).toBe(recoveryLease.generation);
      expect(recoveredWork.state.lease.ticket_id).not.toBe(recoveryLease.ticket_id);

      const retiredTicket = afterRecovery.ledger.tickets.find((ticket) => ticket.ticket_id === recoveryLease.ticket_id);

      const retiredClaim = afterRecovery.ledger.claims.find((claim) => claim.ticket_id === recoveryLease.ticket_id);

      const successorTicket = afterRecovery.ledger.tickets.find(
        (ticket) => ticket.ticket_id === recoveredWork.state.lease!.ticket_id,
      );

      const successorClaims = afterRecovery.ledger.claims.filter(
        (claim) => claim.ticket_id === recoveredWork.state.lease!.ticket_id && claim.status === 'active',
      );

      const rebind = afterRecovery.ledger.rebinds.find((entry) => entry.previous_ticket_id === recoveryLease.ticket_id);

      expect({ retiredTicket: retiredTicket?.status, retiredClaim: retiredClaim?.status }).toEqual({
        retiredTicket: 'read_only',
        retiredClaim: 'recovered',
      });
      expect(successorTicket).toMatchObject({
        status: 'active',
        thread_id: recoveryLease.thread_id,
        generation: beforeRecovery.ledger.open_generation,
      });
      expect(successorClaims).toHaveLength(1);
      expect(successorClaims[0]).toMatchObject({
        work_id: recoveredWork.identity.work_id,
        thread_id: recoveryLease.thread_id,
        generation: beforeRecovery.ledger.open_generation,
        lease_expires_at: successorTicket!.expires_at,
      });
      expect(rebind).toMatchObject({
        previous_ticket_id: recoveryLease.ticket_id,
        ticket_id: recoveredWork.state.lease.ticket_id,
        thread_id: recoveryLease.thread_id,
        decided_by: recoveryLease.thread_id,
        reason: 'expired same-owner quiescent lease recovery',
      });
      expect(afterRecovery.journals[0]!.state).toEqual(recoveryJournal.state);
      expect(afterRecovery.admission_attempts).toEqual(beforeRecovery.admission_attempts);
      completed = true;
    } finally {
      setSystemTime();
    }
  } finally {
    try {
      await fixture?.close();
    } finally {
      if (root && completed) rmSync(root, { recursive: true, force: true });
      else if (root) process.stderr.write(`Retained authorized recovery fixture: ${root}\n`);
    }
  }
};

export { validateProposal, acceptWriterReport, recoverLease };
