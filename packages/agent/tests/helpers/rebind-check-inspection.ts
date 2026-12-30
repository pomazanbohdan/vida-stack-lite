import { expect, spyOn } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { inspectHistoricalOwnerContext } from '../../bin/runtime-config-rebind.ts';
import { suspendHistoricalOwnerWork } from '../../src/orchestration/suspend-local-work.ts';
import * as runtimeConfig from '../../src/config/runtime-config.ts';
import { parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore, type WorkIdentity, type WorkState } from '../../src/host-state.ts';
import {
  admittedResearchResultsForSynthesis,
  synthesisSourceCatalog,
} from '../../src/orchestration/observed-synthesis-result.ts';
import { mastraLedgerStatus } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  approveProfilePlan,
  checkedCliObject,
  checkedFixtureInitializationReceipt,
  checkedFixtureWork,
  checkedMutableFixtureLedger,
  checkedResearchChangelogEvent,
  checkedString,
  cliChildDiagnostic,
  configureProfile,
  databaseState,
  firstConfiguredContext,
  firstJournalItem,
  fixtureContextPath,
  historicalFixture,
  json,
  parseFixtureJson,
  parseSessionJournalPayload,
  profileEffectArgs,
  querySqliteRow,
  withHistoricalInspectionFixtureCustody,
  requiredElement,
  requiredHostStatePayload,
  requiredResearchNormalizationItem,
  requiredSessionLedgerPayload,
  requiredSourceScope,
  run,
  seedHistoricalResearchLineage,
  seedKnownTerminalSynthesisCustody,
  sha,
  source,
  withAgentProfileChange,
  withDatabase,
} from './runtime-config-rebind-fixture.ts';
import type { HostStateRowIdPayload } from './runtime-config-rebind-fixture.ts';
import { applyProfilePlan } from './rebind-check-profile.ts';

const preserveDefault = () =>
  withHistoricalInspectionFixtureCustody(() => {
    const { f, request } = historicalFixture('unknown_readonly'),
      before = databaseState(f),
      engineBefore = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite')),
      nativeAccess = runtimeConfig.runtimePackageAccess(),
      originalReadBytes = nativeAccess.readBytes,
      originalVerifiedRead = nativeAccess.readVerifiedCaptureBytes,
      verifiedSchemaReads: Buffer[] = [];

    let rawSchemaReads = 0;

    if (!originalVerifiedRead)
      throw new Error('Historical inspection requires the native verified package-byte reader');

    const accessSpy = spyOn(runtimeConfig, 'runtimePackageAccess').mockImplementation(() => ({
      ...nativeAccess,
      readBytes(target: string, label: string): Buffer {
        if (target === 'schemas/runtime-initialization.v1.schema.json') rawSchemaReads += 1;

        return originalReadBytes.call(nativeAccess, target, label);
      },
      readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
        const bytes = originalVerifiedRead.call(nativeAccess, target, label, maxBytes);

        if (target === 'schemas/runtime-initialization.v1.schema.json') verifiedSchemaReads.push(Buffer.from(bytes));

        return bytes;
      },
    }));

    try {
      expect(() =>
        inspectHistoricalOwnerContext(f.root, 'baseline.yaml', request.identity, request.attempt, undefined),
      ).not.toThrow();
    } finally {
      accessSpy.mockRestore();
    }

    expect(verifiedSchemaReads).toHaveLength(2);
    expect(rawSchemaReads).toBe(0);

    const retainedReceipt = checkedFixtureInitializationReceipt(
      f,
      readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8'),
    );

    for (const [index, schemaBytes] of verifiedSchemaReads.entries()) {
      expect(sha(schemaBytes), `verified historical schema read ${index + 1}`).toBe(retainedReceipt.schema_sha256);
    }

    expect(() => inspectHistoricalOwnerContext(f.root, 'baseline.yaml', request.identity, request.attempt, [])).toThrow(
      /original context collection must be a nonempty array/,
    );
    expect(() => inspectHistoricalOwnerContext(f.root, 'baseline.yaml', request.identity, request.attempt + 1)).toThrow(
      /historical work\/journal missing or ambiguous/,
    );
    expect(databaseState(f)).toEqual(before);
    expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engineBefore);
  });

const releaseOriginal = async (predicate: Parameters<typeof historicalFixture>[0]) => {
  const { f, args, state } = historicalFixture(predicate),
    before = databaseState(f),
    engineBefore = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  const inspected = await run(args('inspect'));
  expect(inspected.caller_identity_authenticated).toBe(false);
  expect(databaseState(f)).toEqual(before);
  f.put('release.json', json(inspected.request));
  const result = await run(args('apply'));
  expect(result.status).toBe('historical_owner_released');
  const after = databaseState(f);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);

  const workBefore = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(before, 'work')), f),
    workAfter = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(after, 'work')), f);

  expect(workAfter.lease).toBeNull();
  expect(workAfter.binding).toEqual(workBefore.binding);
  expect(workAfter.execution.assignment_attempts).toEqual(workBefore.execution.assignment_attempts);
  expect(workAfter.lifecycle.phase).toBe(workBefore.lifecycle.phase);
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite')).equals(engineBefore)).toBe(true);
  expect(JSON.parse(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'), 'utf8'))).toEqual(
    f.receipt,
  );
  expect((await run(args('apply'))).work_version).toEqual(result.work_version);
  expect(requiredSourceScope(state).digest).toBeTruthy();
};

const inspectUnrelated = () => {
  const { f, args } = historicalFixture('completed_readonly'),
    before = databaseState(f);

  const actual = spawnSync(process.execPath, [path.join(source, 'bin/run.ts'), ...args('inspect')], {
    cwd: tmpdir(),
    encoding: 'utf8',
    windowsHide: true,
    timeout: 30000,
  });

  expect(actual.status, cliChildDiagnostic('historical inspect child', actual)).toBe(0);
  expect(actual.error, cliChildDiagnostic('historical inspect child', actual)).toBeUndefined();
  expect(checkedCliObject(parseFixtureJson(actual.stdout), 'historical CLI result').status).toBe(
    'historical_owner_release_inspected',
  );
  expect(databaseState(f)).toEqual(before);
};

const releaseUnissued = async () => {
  const { f, args, state, request } = historicalFixture('unissued_prepared'),
    before = databaseState(f),
    engine = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  const legacy = { ...request, schema: 'HistoricalOwnerReleaseRequest/v1', predicate: 'completed_readonly' };
  f.put('release.json', json(legacy));
  const oldArgs = args('inspect');
  oldArgs[0] = '--release-historical-owner';
  await Promise.resolve(expect(run(oldArgs)).rejects.toThrow('completed readonly'));
  expect(databaseState(f)).toEqual(before);
  f.put('release.json', json(request));
  const wrongOwner = args('inspect');
  wrongOwner[7] = 'foreign-owner';
  await Promise.resolve(expect(run(wrongOwner)).rejects.toThrow('original owner differs'));
  const inspected = await run(args('inspect'));
  expect(inspected.status).toBe('historical_owner_release_inspected');
  expect(databaseState(f)).toEqual(before);
  f.put('release.json', json(inspected.request));
  const result = await run(args('apply'));
  expect(result.rights_granted).toBe(false);

  const after = databaseState(f),
    work = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(after, 'work')), f);

  expect(work.lease).toBeNull();
  expect(work.execution.status).toBe('suspended');
  expect(work.lifecycle.next_action).toContain('unissued frontier remains inert');
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite')).equals(engine)).toBe(true);
  expect(state.items.every((item) => item.issue_id === null && item.observation === null)).toBe(true);
  expect((await run(args('apply'))).work_version).toEqual(result.work_version);
};

const inspectHistory = async () => {
  const { f, args, configuredContexts } = historicalFixture('completed_readonly', { configuredContext: true });
  f.put(
    'retained-run.json',
    json({
      schema: 'VidaAgentRunResult/v1',
      next_actions: configuredContexts.map((context) => ({ configured_context: context })),
    }),
  );
  f.put(fixtureContextPath, 'Current changed documentation');
  const before = databaseState(f);
  await Promise.resolve(expect(run(args('inspect'))).rejects.toThrow('original configured requests differ'));
  const withHistory = (mode: string) => [...args(mode), '--context-history', 'retained-run.json'];
  const foreign = structuredClone(firstConfiguredContext(configuredContexts));
  foreign.work_id = 'foreign-work';
  f.put(
    'retained-run.json',
    json({ schema: 'VidaAgentRunResult/v1', next_actions: [{ configured_context: foreign }] }),
  );
  await Promise.resolve(expect(run(withHistory('inspect'))).rejects.toThrow('identity invalid'));
  expect(databaseState(f)).toEqual(before);
  f.put(
    'retained-run.json',
    json({
      schema: 'VidaAgentRunResult/v1',
      next_actions: configuredContexts.map((context) => ({ configured_context: context })),
    }),
  );
  const inspected = await run(withHistory('inspect'));
  expect(inspected.status).toBe('historical_owner_release_inspected');
  expect(databaseState(f)).toEqual(before);
  f.put('release.json', json(inspected.request));
  expect((await run(withHistory('apply'))).status).toBe('historical_owner_released');
  expect((await run(withHistory('apply'))).rights_granted).toBe(false);
};

const rejectRelease = async () => {
  const { f, args, request } = historicalFixture('unknown_readonly'),
    before = databaseState(f);

  f.put('release.json', json({ ...request, schema: 'UnissuedOwnerReleaseRequest/v1', predicate: 'unissued_prepared' }));
  const signal = args('inspect');
  signal[0] = '--release-unissued-owner';
  await Promise.resolve(expect(run(signal)).rejects.toThrow('issued or reserved activity'));
  expect(databaseState(f)).toEqual(before);
};

const rejectMalformed = () => {
  const { f, request } = historicalFixture('unissued_prepared'),
    before = databaseState(f),
    original = inspectHistoricalOwnerContext(f.root, 'baseline.yaml', request.identity, 1),
    expectedWork = original.owner.version,
    expectedLedger = original.workspace.ledger_version,
    projectId = requiredElement(request.identity.project_ids, 0, 'historical owner project id');

  if (expectedWork === null || expectedLedger === null)
    throw Error('Historical owner fixture lacks current Work or Coordination versions');
  withDatabase(f, (db) => {
    const actual = new HostStateStore(db, f.workspace);
    let reads = 0;
    const readSnapshot = actual.readHostStateSnapshot.bind(actual);
    actual.readHostStateSnapshot = (identity: WorkIdentity) => {
      const snapshot = readSnapshot(identity);

      return ++reads === 2 ? { ...snapshot, maintenanceGeneration: snapshot.maintenanceGeneration + 1 } : snapshot;
    };

    try {
      expect(() =>
        suspendHistoricalOwnerWork({
          store: actual,
          identity: request.identity,
          journal: { state: original.journal.state, version: original.journal.version, resume_status: 'ready' },
          expectedWork,
          expectedLedger,
          expectedMaintenanceGeneration: original.maintenanceGeneration,
          nativeSessionHandle: 'fixture-thread',
          userRequestPointer: request.userRequestPointer,
          requestIntent: request.requestIntent,
          config: original.config,
          predicate: 'unissued_prepared',
          documentationContext: {
            repository_root: f.root,
            repository_id: request.identity.repository_id,
            project_id: projectId,
            work_id: request.identity.work_id,
          },
        }),
      ).toThrow('maintenance generation changed after inspection');
    } finally {
      actual.readHostStateSnapshot = readSnapshot;
    }
  });
  expect(databaseState(f)).toEqual(before);
};

function pendingSynthesisFixture(expectedCompleted?: number) {
  const terminal = historicalFixture('terminal_synthesis_unaccepted');
  const { f, request, state } = terminal;
  const completedResearch = state.completed.flatMap((wave) => wave.items);
  const pendingSynthesisIndex = completedResearch.length;

  if (expectedCompleted !== undefined) expect(completedResearch).toHaveLength(expectedCompleted);
  seedHistoricalResearchLineage(f, request, state, {
    includeCompleted: true,
    pendingIndex: pendingSynthesisIndex,
    activationOnlyIndex: pendingSynthesisIndex,
  });

  return terminal;
}

const acceptKnownTerminal = async () => {
  const { f, request, state } = pendingSynthesisFixture(2);

  const before = databaseState(f),
    capture = seedKnownTerminalSynthesisCustody(f, request, state);

  expect(capture.receipt.terminal_status).toBe('known_terminal_unaccepted');
  expect(capture.receipt.accepted_result).toBe(false);
  expect(requiredSessionLedgerPayload(databaseState(f))).toBe(requiredSessionLedgerPayload(before));
  const captured = databaseState(f);
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  f.put('proposed.yaml', f.target);
  const receiptPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
  const receiptBefore = readFileSync(receiptPath);
  await approveProfilePlan(f.root);
  expect(databaseState(f)).toEqual(captured);
  expect(readFileSync(receiptPath)).toEqual(receiptBefore);
  expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(f.oldYaml);

  const journal = parseSessionJournalPayload(
    checkedString(
      requiredElement(captured.agent_host_mastra_session_ledger, 0, 'captured session ledger').payload,
      'ledger payload',
    ),
  );

  expect(requiredElement(journal.items, 0, 'captured journal item').observation).toBeNull();
  const work = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(captured, 'work')), f);
  expect(work.lifecycle.next_action).toContain('known terminal but unaccepted');
  expect(work.artifacts.some((artifact) => artifact.schema === 'ResearchSynthesis/v1')).toBe(false);
};

const retainSynthesis = async () => {
  const { f, request, state } = pendingSynthesisFixture();
  seedKnownTerminalSynthesisCustody(f, request, state);
  withDatabase(f, (db) => {
    const row = querySqliteRow<HostStateRowIdPayload>(
        db,
        "SELECT rowid,payload FROM agent_host_state WHERE workspace_id=? AND kind='ledger'",
        'terminal custody ledger',
        f.workspace,
      ),
      ledger = checkedMutableFixtureLedger(parseFixtureJson(row.payload));

    ledger.revision += 1;
    db.query('UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE rowid=?').run(
      ledger.revision,
      json(ledger),
      canonicalJsonDigest(ledger),
      row.rowid,
    );
  });
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  f.put('proposed.yaml', f.target);
  const before = databaseState(f);
  const approval = await approveProfilePlan(f.root);
  const first = await applyProfilePlan(f.root, approval, 'first rebind');
  expect(first.status).toBe('applied');
  expect(databaseState(f).agent_host_historical_terminal_synthesis_capture).toEqual(
    before.agent_host_historical_terminal_synthesis_capture,
  );
  const next = withAgentProfileChange(parseRuntimeConfigYaml(f.target), 'executor', { reasoning: 'high' });
  f.put('proposed.yaml', json(next));
  const nextOperation = 'profile-config-terminal-next';
  const nextApproval = await approveProfilePlan(f.root, nextOperation);

  const second = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'apply', nextApproval, nextOperation)),
    'second rebind',
  );

  expect(second.status).toBe('applied');
  const after = databaseState(f);
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(after.agent_host_historical_terminal_synthesis_capture).toEqual(
    before.agent_host_historical_terminal_synthesis_capture,
  );
};

const resumeCapture = async () => {
  const { f, request } = pendingSynthesisFixture();

  const original = inspectHistoricalOwnerContext(f.root, 'baseline.yaml', request.identity, request.attempt),
    item = firstJournalItem(original.journal.state),
    predecessors = admittedResearchResultsForSynthesis({
      repositoryRoot: f.root,
      config: original.config,
      journal: { ...original.journal, resume_status: mastraLedgerStatus(original.journal.state) },
      work: original.owner.state,
      workflowId: item.request.workflow_id,
    }),
    source = requiredElement(synthesisSourceCatalog(predecessors).sources, 0, 'synthesis source'),
    sourceRef = source.key,
    summary = json({
      schema: 'VidaSynthesisObservationOutput/v1',
      topic: 'Bounded terminal synthesis evidence',
      findings: [
        {
          finding_id: 'synthesis-finding',
          statement: 'The admitted sources support the scoped conclusion.',
          source_refs: [sourceRef],
          evidence_class: 'Static',
          status: 'confirmed',
        },
      ],
      uncertainties: [],
      conflicts: [],
      br_ids: ['BR-1'],
      sr_ids: ['SR-1'],
      ac_ids: ['AC-1'],
      gap_ids: [],
      options: [
        {
          option_id: 'option-evidence',
          label: 'Use admitted evidence',
          description: 'Keep the conclusion within the accepted sources.',
          evidence_refs: [sourceRef],
        },
      ],
      recommendation: {
        option_id: 'option-evidence',
        rationale: 'The admitted evidence supports the scoped conclusion.',
        evidence_refs: [sourceRef],
      },
      completeness: {
        status: 'blocked',
        required_questions: [],
        answered_questions: [],
        missing_questions: [],
        material_gaps: ['GAP-VIDA-RUN-EXECUTION-001'],
        external_validation: {
          required: true,
          source_count: 2,
          minimum_sources: 2,
          status: 'blocked',
          live_check: false,
        },
      },
      readiness: 'blocked',
    }),
    body = {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: item.issue_id,
      agent_id: 'fixture:research-synthesizer',
      tool_call_ref: 'fixture:terminal-followup',
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: [sourceRef],
    },
    bodyRef = '.tmp/synthesis-body.json',
    inputRef = '.tmp/synthesis-input.json',
    reportRef = '.tmp/synthesis-report.json',
    reportBodyRef = '.tmp/synthesis-report-body.json',
    requestRef = '.tmp/terminal-synthesis-capture.json',
    denial = {
      schema: 'VidaAgentRunResult/v1',
      status: 'blocked',
      code: 'GAP-VIDA-RUN-EXECUTION-001',
      message: 'The requested run was blocked by runtime validation.',
    },
    input = { status: body.status, agent_id: body.agent_id, tool_call_ref: body.tool_call_ref },
    report = {
      exit_code: 1,
      input_path: path.resolve(f.root, inputRef),
      command: ['vida-agent', '--report', path.resolve(f.root, reportBodyRef)],
      stderr: json(denial).trim(),
    },
    base = {
      schema: 'HistoricalTerminalSynthesisCaptureRequest/v1',
      identity: request.identity,
      attempt: request.attempt,
      action_id: item.request.action_id,
      issue_id: item.issue_id,
      body_ref: bodyRef,
      input_ref: inputRef,
      report_ref: reportRef,
      followup_ref: body.tool_call_ref,
      userRequestPointer: request.userRequestPointer,
      requestIntent: request.requestIntent,
    };

  f.put(bodyRef, json(body));
  f.put(inputRef, json(input));
  f.put(reportRef, json(report));
  f.put(reportBodyRef, json(body));
  f.put(requestRef, json(base));

  const args = (mode: string): string[] => [
    '--capture-historical-terminal-synthesis',
    'true',
    '--mode',
    mode,
    '--project-root',
    f.root,
    '--native-session-handle',
    'fixture-thread',
    '--baseline-config',
    'baseline.yaml',
    '--request',
    requestRef,
  ];

  const inspected = await run(args('inspect'));
  expect(inspected.status).toBe('historical_terminal_synthesis_capture_inspected');
  f.put(requestRef, json(inspected.request));
  const applied = await run(args('apply'));
  expect(applied.status).toBe('historical_terminal_synthesis_captured');
  expect(applied.rights_granted).toBe(false);
  expect(applied.accepted_result).toBe(false);

  const beforeResume = databaseState(f),
    engineBeforeResume = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  f.put(requestRef, json(base));
  const reinspected = await run(args('inspect'));
  expect(reinspected.status).toBe('historical_terminal_synthesis_capture_inspected');
  expect(reinspected.custody_receipt_present).toBe(true);
  expect(reinspected.request_digest).toBe(applied.request_digest);
  expect(databaseState(f)).toEqual(beforeResume);
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engineBeforeResume);
  f.put(requestRef, json(reinspected.request));
  const resumed = await run(args('resume'));
  expect(resumed.status).toBe('historical_terminal_synthesis_captured');
  expect(resumed.receipt).toEqual(applied.receipt);
  expect(resumed.rights_granted).toBe(false);
  expect(resumed.caller_authorization_required).toBe(true);
  expect(databaseState(f)).toEqual(beforeResume);
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engineBeforeResume);
};

async function verifyResearchRelease(
  { f, args }: ReturnType<typeof historicalFixture>,
  work: WorkState,
  predicate: 'settled_research' | 'readonly_bookkeeping',
  missingRecord?: string,
) {
  const before = databaseState(f),
    engine = readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'));

  const inspected = await run(args('inspect'));
  expect(inspected.rights_granted).toBe(false);

  if (predicate === 'readonly_bookkeeping') expect(inspected.runtime_acceptance).toBe(false);
  expect(databaseState(f)).toEqual(before);
  f.put('release.json', json(inspected.request));
  const result = await run(args('apply'));
  expect(result.rights_granted).toBe(false);
  expect(result.runtime_acceptance).toBe(false);

  const after = databaseState(f),
    released = checkedFixtureWork(parseFixtureJson(requiredHostStatePayload(after, 'work')), f);

  expect(released.lease).toBeNull();
  expect(released.artifacts).toEqual(work.artifacts);

  if (missingRecord !== undefined) {
    expect(released.artifacts.some((artifact) => artifact.path === missingRecord)).toBe(false);
    expect(released.lifecycle.next_action).toMatch(/canonical artifact GAPs/);
  } else {
    expect(released.lifecycle.phase).toBe(work.lifecycle.phase);
  }

  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(readFileSync(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'))).toEqual(engine);
  expect((await run(args('apply'))).work_version).toEqual(result.work_version);
}

function prepareNormalizationResume(scenario: 'resume' | 'stale') {
  const { f, request, state } = historicalFixture('settled_research'),
    { materials } = seedHistoricalResearchLineage(f, request, state),
    { item, plan } = requiredResearchNormalizationItem(state.items);

  const recordPath = path.join(f.root, plan.record_path);
  const changelogPath = path.join(f.root, plan.changelog_path);
  const recordBefore = scenario === 'resume' ? readFileSync(recordPath, 'utf8') : undefined;

  const changelogBefore = readFileSync(changelogPath, 'utf8'),
    priorEvents = changelogBefore
      .split('\n')
      .filter(Boolean)
      .filter(
        (line) =>
          checkedString(checkedResearchChangelogEvent(line).path_after, 'changelog event path') !== plan.record_path,
      ),
    partialChangelog = priorEvents.length ? priorEvents.join('\n') + '\n' : '';

  if (scenario === 'resume')
    expect(changelogBefore.split('\n').filter(Boolean).length).toBeGreaterThan(priorEvents.length);
  f.put(plan.changelog_path, partialChangelog);

  if (scenario === 'resume') f.put('.githooks/pre-commit', 'Current source changed after the original reservation.\n');

  const resumeRequest = {
      schema: 'HistoricalNormalizationResumeRequest/v1',
      identity: request.identity,
      attempt: 1,
      action_id: item.request.action_id,
    },
    requestPath = '.tmp/historical-normalization-' + scenario + '.json';

  f.put(requestPath, json(resumeRequest));

  const resumeArgs = (mode: string) => [
    '--resume-historical-normalization',
    'true',
    '--mode',
    mode,
    '--project-root',
    f.root,
    '--native-session-handle',
    'fixture-thread',
    '--baseline-config',
    'baseline.yaml',
    '--request',
    requestPath,
  ];

  return { f, request, materials, recordPath, changelogPath, recordBefore, changelogBefore, requestPath, resumeArgs };
}

export {
  preserveDefault,
  releaseOriginal,
  inspectUnrelated,
  releaseUnissued,
  inspectHistory,
  rejectRelease,
  rejectMalformed,
  acceptKnownTerminal,
  retainSynthesis,
  resumeCapture,
  pendingSynthesisFixture,
  verifyResearchRelease,
  prepareNormalizationResume,
};
