import { expect } from 'bun:test';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { currentState, inspectHistoricalOwnerContext } from '../../bin/runtime-config-rebind.ts';
import { inspectHistoricalOwnerWork } from '../../src/orchestration/suspend-local-work.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  HostStateStore,
  type HistoricalTerminalSynthesisCaptureReceipt,
  type WorkState,
} from '../../src/host-state.ts';
import { type MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  advanceFixtureHostSnapshot,
  checkedString,
  databaseState,
  firstJournalItem,
  historicalFixture,
  json,
  requiredCliObject,
  requiredElement,
  requiredJournalObservation,
  requiredProfile,
  requiredResearchOperationReference,
  requiredStateVersion,
  requiredWorkflow,
  run,
  seedHistoricalResearchLineage,
  seedKnownTerminalSynthesisCustody,
  sha,
  withDatabase,
  withoutProducedSchema,
} from './runtime-config-rebind-fixture.ts';
import {
  pendingSynthesisFixture,
  verifyResearchRelease,
  prepareNormalizationResume,
} from './rebind-check-inspection.ts';
import { expectProfilePlanRefusal } from './rebind-check-profile.ts';

const acceptExactPredicate = () => {
  const terminal = pendingSynthesisFixture(2);

  const original = inspectHistoricalOwnerContext(
    terminal.f.root,
    'baseline.yaml',
    terminal.request.identity,
    terminal.request.attempt,
  );

  const target = original.journal.state.items.find((item) => item.issue_id !== null && item.observation === null);

  if (!target || target.issue_id === null) throw Error('Terminal synthesis fixture action is missing');

  const workflow = requiredWorkflow(original.config, target.request.workflow_id),
    stage = workflow.stages.find((entry) => entry.id === target.request.stage_id);

  if (!stage) throw Error('Terminal synthesis fixture stage is missing');

  const assignment = requiredElement(stage.assignments, target.request.assignment_index, 'terminal fixture assignment'),
    profile = requiredProfile(original.config, assignment.profile);

  expect(stage.id).toBe('synthesize_task');
  const egressPolicy = original.config.agents.egress_policies[profile.egress_policy];

  if (!egressPolicy) throw Error('Terminal synthesis fixture egress policy is missing');
  expect(egressPolicy.allowed_hosts.length).toBeGreaterThan(0);

  const capture = {
    actionId: target.request.action_id,
    issueId: target.issue_id,
    bodyBytes: Buffer.from(
      json({
        schema: 'VidaSessionObservation/v1',
        action_id: target.request.action_id,
        issue_id: target.issue_id,
        status: 'reported_complete',
        agent_id: 'fixture:research-synthesizer',
        tool_call_ref: 'fixture:terminal-body',
        summary: 'Known terminal synthesis fixture',
        output_digest: '0'.repeat(64),
        evidence_refs: [],
      }),
    ),
    provenance: {
      schema: 'HistoricalTerminalSynthesisProvenance/v1',
      body_ref: '.tmp/synthesis-body.json',
      input_ref: '.tmp/synthesis-input.json',
      report_ref: '.tmp/synthesis-report.json',
      followup_ref: 'fixture:terminal-body',
      original_actor_id: 'fixture:research-synthesizer',
      denial_status: 'blocked',
      denial_code: 'GAP-VIDA-RUN-EXECUTION-001',
      denial_message: 'The requested run was blocked by runtime validation.',
      denial_reason_gap: 'GAP-VIDA-RUN-EXECUTION-001',
      input_bytes_base64: '',
      report_bytes_base64: '',
      predecessor_refs: [
        { result_id: 'result-one', digest: 'a'.repeat(64) },
        { result_id: 'result-two', digest: 'b'.repeat(64) },
      ],
    },
  } satisfies NonNullable<Parameters<typeof inspectHistoricalOwnerWork>[0]['capture']>;

  const terminalInput: Omit<Parameters<typeof inspectHistoricalOwnerWork>[0], 'store'> = {
    identity: terminal.request.identity,
    journal: {
      state: original.journal.state,
      version: original.journal.version,
      resume_status: 'issued_outcome_uncertain',
    },
    expectedWork: requiredStateVersion(original.owner.version, 'terminal Work version'),
    expectedLedger: requiredStateVersion(original.workspace.ledger_version, 'terminal Coordination version'),
    expectedMaintenanceGeneration: original.maintenanceGeneration,
    nativeSessionHandle: 'fixture-thread',
    userRequestPointer: terminal.request.userRequestPointer,
    requestIntent: terminal.request.requestIntent,
    config: original.config,
    predicate: 'terminal_synthesis_unaccepted',
    capture,
    documentationContext: {
      repository_root: terminal.f.root,
      repository_id: terminal.request.identity.repository_id,
      project_id: requiredElement(terminal.request.identity.project_ids, 0, 'terminal project id'),
      work_id: terminal.request.identity.work_id,
    },
  };

  const terminalBefore = databaseState(terminal.f),
    terminalEngine = readFileSync(path.join(terminal.f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  withDatabase(terminal.f, (db) =>
    expect(() =>
      inspectHistoricalOwnerWork({ store: new HostStateStore(db, terminal.f.workspace), ...terminalInput }),
    ).not.toThrow(),
  );
  expect(databaseState(terminal.f)).toEqual(terminalBefore);
  expect(readFileSync(path.join(terminal.f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(terminalEngine);

  const wrongStage: MastraSessionLedgerState = {
    ...terminalInput.journal.state,
    items: terminalInput.journal.state.items.map((item, index) =>
      index === 0 ? { ...item, request: { ...item.request, stage_id: 'develop_change' } } : item,
    ),
  };

  const wrongStageInput = {
    ...terminalInput,
    journal: {
      ...terminalInput.journal,
      state: wrongStage,
      version: { ...terminalInput.journal.version, digest: canonicalJsonDigest(wrongStage) },
    },
  };

  withDatabase(terminal.f, (db) =>
    expect(() =>
      inspectHistoricalOwnerWork({ store: new HostStateStore(db, terminal.f.workspace), ...wrongStageInput }),
    ).toThrow(/historical synthesis candidate is not one known-terminal/),
  );
  expect(databaseState(terminal.f)).toEqual(terminalBefore);

  const unknown = historicalFixture('unknown_readonly', { officialDocs: true }),
    unknownOriginal = inspectHistoricalOwnerContext(
      unknown.f.root,
      'baseline.yaml',
      unknown.request.identity,
      unknown.request.attempt,
    ),
    unknownTarget = firstJournalItem(unknownOriginal.journal.state),
    unknownWorkflow = requiredWorkflow(unknownOriginal.config, unknownTarget.request.workflow_id),
    unknownStage = unknownWorkflow.stages.find((entry) => entry.id === unknownTarget.request.stage_id);

  if (!unknownStage) throw Error('Unknown readonly fixture stage is missing');

  const unknownAssignment = requiredElement(
    unknownStage.assignments,
    unknownTarget.request.assignment_index,
    'unknown readonly fixture assignment',
  );

  const unknownProfile = requiredProfile(unknownOriginal.config, unknownAssignment.profile);
  const unknownEgressPolicy = unknownOriginal.config.agents.egress_policies[unknownProfile.egress_policy];

  if (!unknownEgressPolicy) throw Error('Unknown readonly fixture egress policy is missing');
  expect(unknownEgressPolicy.allowed_hosts.length).toBeGreaterThan(0);

  const unknownBefore = databaseState(unknown.f),
    unknownEngine = readFileSync(path.join(unknown.f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  withDatabase(unknown.f, (db) =>
    expect(() =>
      inspectHistoricalOwnerWork({
        store: new HostStateStore(db, unknown.f.workspace),
        identity: unknown.request.identity,
        journal: {
          state: unknownOriginal.journal.state,
          version: unknownOriginal.journal.version,
          resume_status: 'issued_outcome_uncertain',
        },
        expectedWork: requiredStateVersion(unknownOriginal.owner.version, 'unknown Work version'),
        expectedLedger: requiredStateVersion(unknownOriginal.workspace.ledger_version, 'unknown Coordination version'),
        expectedMaintenanceGeneration: unknownOriginal.maintenanceGeneration,
        nativeSessionHandle: 'fixture-thread',
        userRequestPointer: unknown.request.userRequestPointer,
        requestIntent: unknown.request.requestIntent,
        config: unknownOriginal.config,
        predicate: 'unknown_readonly',
        documentationContext: {
          repository_root: unknown.f.root,
          repository_id: unknown.request.identity.repository_id,
          project_id: requiredElement(unknown.request.identity.project_ids, 0, 'unknown readonly project id'),
          work_id: unknown.request.identity.work_id,
        },
      }),
    ).toThrow(/native action or host assignment is still active or uncertain/),
  );
  expect(databaseState(unknown.f)).toEqual(unknownBefore);
  expect(readFileSync(path.join(unknown.f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(unknownEngine);
};

const denyInvalidReceipt = async (change: string) => {
  const { f, request, state } = pendingSynthesisFixture(2);
  seedKnownTerminalSynthesisCustody(f, request, state, ({ db, capture: _capture, before, journal, candidate }) => {
    const receipt = new HostStateStore(db, f.workspace).readHistoricalTerminalSynthesisCapture(
      request.identity,
      request.attempt,
      candidate.request.action_id,
    );

    if (!receipt) throw Error('Fixture terminal synthesis receipt is missing');

    if (change === 'missing receipt') {
      db.query(
        'DELETE FROM agent_host_historical_terminal_synthesis_capture WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
      ).run(f.workspace, request.identity.work_id, request.attempt, candidate.request.action_id);
    } else {
      let altered: HistoricalTerminalSynthesisCaptureReceipt = receipt;

      if (change === 'tampered receipt')
        altered = { ...receipt, body_base64: Buffer.from('tampered').toString('base64') };
      else if (change === 'stale journal') {
        const changedRequest = {
          ...receipt.request,
          expected_journal: {
            ...receipt.request.expected_journal,
            revision: receipt.request.expected_journal.revision + 1,
          },
        };

        altered = {
          ...receipt,
          journal_version: changedRequest.expected_journal,
          request: changedRequest,
          request_digest: canonicalJsonDigest(changedRequest),
        };
      } else if (change === 'denial provenance') {
        const provenance = { ...receipt.provenance, denial_message: 'foreign denial' },
          changedRequest = { ...receipt.request, provenance };

        altered = {
          ...receipt,
          provenance,
          request: changedRequest,
          request_digest: canonicalJsonDigest(changedRequest),
        };
      } else if (change === 'predecessor references') {
        const provenance = {
            ...receipt.provenance,
            predecessor_refs: receipt.provenance.predecessor_refs.map((entry, index) =>
              index === 0 ? { ...entry, digest: 'f'.repeat(64) } : entry,
            ),
          },
          changedRequest = { ...receipt.request, provenance };

        altered = {
          ...receipt,
          provenance,
          request: changedRequest,
          request_digest: canonicalJsonDigest(changedRequest),
        };
      } else {
        const body = Buffer.from([0xff]),
          bodyBase64 = body.toString('base64'),
          changedRequest = { ...receipt.request, body_base64: bodyBase64 };

        altered = {
          ...receipt,
          body_base64: bodyBase64,
          body_byte_length: body.byteLength,
          body_sha256: sha(body),
          request: changedRequest,
          request_digest: canonicalJsonDigest(changedRequest),
        };
      }

      db.query(
        'UPDATE agent_host_historical_terminal_synthesis_capture SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
      ).run(
        json(altered),
        canonicalJsonDigest(altered),
        f.workspace,
        request.identity.work_id,
        request.attempt,
        candidate.request.action_id,
      );
    }

    return { before, journal };
  });
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  f.put('proposed.yaml', f.target);
  const beforeInspect = databaseState(f);
  await expectProfilePlanRefusal(
    f.root,
    change === 'stale journal' ? /Host versions/i : /pending\/unknown|custody|denial|UTF-8|digest/i,
  );
  expect(databaseState(f)).toEqual(beforeInspect);
};

const denyUnjournaled = () => {
  const { f, request, state } = pendingSynthesisFixture();
  seedKnownTerminalSynthesisCustody(f, request, state);

  const before = databaseState(f),
    config = withoutProducedSchema(
      loadRuntimeConfig(f.root),
      'implementation_new',
      'synthesize_task',
      'ResearchSynthesis/v1',
    );

  withDatabase(f, (db) =>
    expect(() => currentState(db, f.workspace, f.root, config)).toThrow(
      'vida runtime-config rebind: issued native outcome is pending/unknown: vida runtime-config rebind: bound original configuration is unavailable',
    ),
  );
  expect(databaseState(f)).toEqual(before);
};

const releaseLineage = async () => {
  const owner = historicalFixture('settled_research');

  const { f, request, state } = owner,
    { work } = seedHistoricalResearchLineage(f, request, state);

  return verifyResearchRelease(owner, work, 'settled_research');
};

const normalizeResearch = async () => {
  const { f, request, materials, recordPath, changelogPath, recordBefore, changelogBefore, requestPath, resumeArgs } =
    prepareNormalizationResume('resume');

  if (recordBefore === undefined) throw new Error('Expected normalization record before resume');

  const beforeInspect = databaseState(f),
    inspected = await run(resumeArgs('inspect'));

  const originalOperationReference = requiredResearchOperationReference(
    requiredElement(materials, 0, 'research fixture material').scopeBytes,
  );

  expect(inspected.status).toBe('historical_normalization_resume_inspected');
  expect(inspected.record_missing).toBe(false);
  expect(inspected.caller_identity_authenticated).toBe(false);
  expect(inspected.caller_authorization_required).toBe(true);
  expect(
    checkedString(
      requiredCliObject(
        requiredCliObject(inspected, 'request', 'resume inspection request'),
        'inspection',
        'resume inspection',
      ).original_operation_reference,
      'inspected original operation reference',
    ),
  ).toBe(originalOperationReference);
  expect(inspected.rights_granted).toBe(false);
  expect(inspected.runtime_acceptance).toBe(false);
  expect(databaseState(f)).toEqual(beforeInspect);
  f.put(requestPath, json(inspected.request));

  const frozenRequest = readFileSync(path.join(f.root, requestPath), 'utf8'),
    applied = await run(resumeArgs('apply'));

  expect(applied.status).toBe('historical_normalization_resumed');
  expect(applied.replay).toBe(false);
  expect(applied.caller_identity_authenticated).toBe(false);
  expect(applied.caller_authorization_required).toBe(true);
  expect(checkedString(applied.original_operation_reference, 'applied original operation reference')).toBe(
    originalOperationReference,
  );
  expect(applied.rights_granted).toBe(false);
  expect(applied.runtime_acceptance).toBe(false);
  expect(readFileSync(recordPath, 'utf8')).toBe(recordBefore);
  expect(readFileSync(changelogPath, 'utf8')).toBe(changelogBefore);
  expect(databaseState(f)).toEqual(beforeInspect);
  f.put(requestPath, frozenRequest);
  const replayed = await run(resumeArgs('resume'));
  expect(replayed.status).toBe('historical_normalization_resumed');
  expect(replayed.replay).toBe(true);
  expect(databaseState(f)).toEqual(beforeInspect);

  const maintenanceBinding = {
      schema: 'MaintenanceFenceBinding/v1',
      project_ids: request.identity.project_ids,
      operation_id: 'historical-resume-fixture',
      manifest_digest: 'a'.repeat(64),
      request_digest: 'b'.repeat(64),
      bindings_digest: 'c'.repeat(64),
      closure_digest: 'd'.repeat(64),
      bundle_digest: 'e'.repeat(64),
    },
    maintenanceFence = {
      schema: 'MaintenanceFence/v1',
      workspace_id: f.workspace,
      revision: 1,
      generation: 1,
      status: 'released',
      binding: maintenanceBinding,
      token_digest: 'f'.repeat(64),
    };

  withDatabase(f, (db) =>
    db
      .query('INSERT INTO agent_host_maintenance VALUES(?,?,?,?)')
      .run(f.workspace, 1, json(maintenanceFence), canonicalJsonDigest(maintenanceFence)),
  );
  const afterMaintenance = databaseState(f);
  await Promise.resolve(expect(run(resumeArgs('resume'))).rejects.toThrow(/maintenance|original|reserved/));
  expect(databaseState(f)).toEqual(afterMaintenance);
};

const rejectForeignResearch = async () => {
  const { f, request, recordPath, changelogPath, requestPath, resumeArgs } = prepareNormalizationResume('stale');
  const inspected = await run(resumeArgs('inspect'));
  f.put(requestPath, json(inspected.request));

  const beforeForeign = {
    database: databaseState(f),
    record: readFileSync(recordPath, 'utf8'),
    changelog: readFileSync(changelogPath, 'utf8'),
  };

  f.put(requestPath, json({ ...inspected.request, action_id: 'foreign-action' }));
  await Promise.resolve(expect(run(resumeArgs('apply'))).rejects.toThrow(/original|inspection|action/i));
  expect(readFileSync(recordPath, 'utf8')).toBe(beforeForeign.record);
  expect(readFileSync(changelogPath, 'utf8')).toBe(beforeForeign.changelog);
  expect(databaseState(f)).toEqual(beforeForeign.database);

  f.put(requestPath, json({ ...inspected.request, identity: { ...request.identity, work_id: 'foreign-work' } }));
  await Promise.resolve(
    expect(run(resumeArgs('apply'))).rejects.toThrow(/historical work\/journal missing or ambiguous/i),
  );
  expect(readFileSync(recordPath, 'utf8')).toBe(beforeForeign.record);
  expect(readFileSync(changelogPath, 'utf8')).toBe(beforeForeign.changelog);
  expect(databaseState(f)).toEqual(beforeForeign.database);

  f.put(requestPath, json(inspected.request));
  const staleDatabase = databaseState(f);
  withDatabase(f, (db) => {
    const store = new HostStateStore(db, f.workspace),
      before = store.readHostStateSnapshot(request.identity);

    store.compareAndSwapHostState(advanceFixtureHostSnapshot(before));
  });

  const changedHost = databaseState(f),
    beforeStale = { record: readFileSync(recordPath, 'utf8'), changelog: readFileSync(changelogPath, 'utf8') };

  await Promise.resolve(expect(run(resumeArgs('apply'))).rejects.toThrow(/changed|CAS|state|maintenance/i));
  expect(readFileSync(recordPath, 'utf8')).toBe(beforeStale.record);
  expect(readFileSync(changelogPath, 'utf8')).toBe(beforeStale.changelog);
  expect(databaseState(f)).toEqual(changedHost);
  expect(changedHost).not.toEqual(staleDatabase);
};

const releaseCompleted = async () => {
  const owner = historicalFixture('readonly_bookkeeping');

  const { f, request, state } = owner,
    unnormalizedIndex = 1,
    { work } = seedHistoricalResearchLineage(f, request, state, { unnormalizedIndex }),
    unnormalized = requiredElement(state.items, unnormalizedIndex, 'unnormalized journal item');

  expect(requiredJournalObservation(unnormalized).status).toBe('reported_complete');
  expect(unnormalized.research_activation).toBeTruthy();
  expect(unnormalized.research_normalization).toBeUndefined();
  expect(work.artifacts.some((artifact) => artifact.artifact_id === 'research-' + unnormalizedIndex)).toBe(false);

  return verifyResearchRelease(owner, work, 'readonly_bookkeeping');
};

const commitNormalization = async () => {
  const owner = historicalFixture('readonly_bookkeeping');

  const { f, request, state } = owner,
    { work } = seedHistoricalResearchLineage(f, request, state),
    normalized = firstJournalItem(state),
    plan = normalized.research_normalization;

  if (!plan) throw Error('Readonly normalization fixture has no retained plan');
  expect(existsSync(path.join(f.root, plan.record_path))).toBe(true);

  const workWithoutNormalizedArtifact: WorkState = {
    ...work,
    artifacts: work.artifacts.filter((artifact) => artifact.path !== plan.record_path),
  };

  expect(workWithoutNormalizedArtifact.artifacts.some((artifact) => artifact.path === plan.record_path)).toBe(false);
  withDatabase(f, (db) =>
    db
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(json(workWithoutNormalizedArtifact), canonicalJsonDigest(workWithoutNormalizedArtifact)),
  );

  return verifyResearchRelease(owner, workWithoutNormalizedArtifact, 'readonly_bookkeeping', plan.record_path);
};

export {
  acceptExactPredicate,
  denyInvalidReceipt,
  denyUnjournaled,
  releaseLineage,
  normalizeResearch,
  rejectForeignResearch,
  releaseCompleted,
  commitNormalization,
};
