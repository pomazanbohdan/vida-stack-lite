import { expect, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { hasCompletedTerminalStage, run } from '../../bin/run.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import { HostStateStore, inspectHostWorkspaceDatabase } from '../../src/host-state.ts';
import { MastraSessionLedger, sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { captureMethod } from './capture-method.ts';
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  parseTestRunPayload,
  requireIssuedActions,
  requireNextActions,
  type TestRunAction,
  requireRecord,
  requireStateVersion,
} from './run-entrypoint-test-support.ts';
import { createFixture, runSuccessfully } from './run-entrypoint-shared.ts';
import {
  observeOwnedDatabaseLifetime,
  repositoryRelative,
  prepareMutationIntake,
} from './run-entrypoint-mutation-support.ts';
import { expectedVersionArgs, researchFixtureSummary } from './run-mutation-inputs.ts';

async function checkJournalFailureCleanup(args: string[], databasePath: string) {
  for (const operation of ['readFinalAssurance', 'resume'] as const) {
    const lifetime = await observeOwnedDatabaseLifetime(databasePath);
    const failure = new Error('injected ' + operation + ' failure');

    const refuse = (): never => {
      throw failure;
    };

    const read =
      operation === 'resume'
        ? spyOn(MastraSessionLedger.prototype, operation).mockImplementation(refuse)
        : spyOn(HostStateStore.prototype, operation).mockImplementation(refuse);

    try {
      await assert.rejects(run(args), (error) => error === failure);
      lifetime.assertAllClosed();
    } finally {
      read.mockRestore();
      lifetime.restore();
    }
  }
}

async function checkRetrievedReportClose(args: string[]) {
  const prototype = MastraSessionLedger.prototype;
  const retrieve = captureMethod(prototype, 'retrieveReportedObservation');
  const close = captureMethod(prototype, 'close');
  const failure = new Error('injected close failure after report retrieval');
  const retrieved = new WeakSet<MastraSessionLedger>();
  let attempts = 0;

  const retrieval = spyOn(prototype, 'retrieveReportedObservation').mockImplementation(function (
    this: MastraSessionLedger,
    ...params: Parameters<typeof retrieve>
  ) {
    const result = retrieve.apply(this, params);

    if (result) retrieved.add(this);

    return result;
  });

  const closing = spyOn(prototype, 'close').mockImplementation(function (this: MastraSessionLedger) {
    if (!retrieved.has(this)) return close.call(this);
    attempts++;

    if (attempts === 1) close.call(this);
    throw failure;
  });

  try {
    await assert.rejects(run(args), (error) => error === failure);
    expect(attempts).toBe(1);
  } finally {
    closing.mockRestore();
    retrieval.mockRestore();
  }
}

async function checkReportCommitBoundary(args: string[]) {
  const prototype = MastraSessionLedger.prototype;
  const report = captureMethod(prototype, 'report');
  const resume = captureMethod(prototype, 'resume');
  const failure = new Error('injected failure at report boundary');
  let commit = false;
  let committed: ReturnType<typeof report> | undefined;
  let recovered = false;

  const write = spyOn(prototype, 'report').mockImplementation(function (
    this: MastraSessionLedger,
    ...params: Parameters<typeof report>
  ) {
    if (commit) committed = report.apply(this, params);

    throw failure;
  });

  const read = spyOn(prototype, 'resume').mockImplementation(function (
    this: MastraSessionLedger,
    ...params: Parameters<typeof resume>
  ) {
    if (committed) {
      if (recovered) throw new Error('journal unavailable after confirmed recovery');

      recovered = true;
    }

    return resume.apply(this, params);
  });

  try {
    await assert.rejects(run(args), (error) => error === failure);
    commit = true;
    const result = parseTestRunPayload(await runSuccessfully(args));
    assert.ok(committed);
    expect(result.status).toBe('report_retrieved');
    expect(result.state_version).toEqual(committed.version);
    expect(result.recorded_observation).toEqual(committed.state.items.find((item) => item.observation)?.observation);
    expect(result.issued_actions).toEqual([]);
  } finally {
    read.mockRestore();
    write.mockRestore();
  }
}

const checkTerminalSynthesis = async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-terminal-research-'));
  let completed = false;
  let pendingIssue = false;

  try {
    const { args, config } = createFixture(root);
    const admitted = prepareMutationIntake(args, config, { sourcePath: 'AGENT.sidecar.md' });

    const prepared = parseTestRunPayload(await runSuccessfully(admitted.admissionArgs));
    let version = requireStateVersion(prepared.state_version);
    await checkJournalFailureCleanup(admitted.args, sessionHandoffDatabasePath(root, config));

    const issue = async () => {
      pendingIssue = true;

      const raw = requireRecord(
        await runSuccessfully([...admitted.args, ...expectedVersionArgs(version), '--issue-wave', 'true']),
        'Issued terminal research wave',
      );

      expect(raw.status).toBe('wave_issued');
      version = requireStateVersion(parseTestRunPayload(raw).state_version);

      return raw;
    };

    let firstReport = true;

    const report = async (
      item: ReturnType<typeof requireIssuedActions>[number],
      summary: string,
      evidenceRefs: string[],
    ) => {
      const observation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: item.issue_id,
        agent_id: 'fixture:terminal-research',
        tool_call_ref: `fixture:${item.request.action_id}`,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: evidenceRefs,
      };

      const file = path.join(root, `report-${item.request.stage_id}-${item.request.assignment_index}.json`);
      writeFileSync(file, JSON.stringify(observation), { flag: 'wx' });

      const reportArgs = [...admitted.args, ...expectedVersionArgs(version), '--report', file];

      if (firstReport) await checkReportCommitBoundary(reportArgs);

      const raw = requireRecord(await runSuccessfully(reportArgs), 'Terminal research report result');

      if (firstReport) {
        expect(raw.status).toBe('report_retrieved');
        expect(raw.recorded_observation).toEqual(observation);
        firstReport = false;
      }

      version = requireStateVersion(parseTestRunPayload(raw).state_version);

      return raw;
    };

    const researchRaw = await issue();
    const researchActions = requireIssuedActions(parseTestRunPayload(researchRaw));
    expect(researchActions).toHaveLength(3);

    const planned = requireNextActions(prepared);
    expect(planned).toHaveLength(researchActions.length);

    for (const item of researchActions) {
      const next: TestRunAction | undefined = planned.find(
        (entry) => entry.request.action_id === item.request.action_id,
      );

      assert.ok(next);
      expect(item.research_output_contract).toMatchObject({ schema: 'VidaResearchObservationOutputContract/v1' });
      expect(next.research_output_contract).toEqual(item.research_output_contract);
      expect(next.configured_context).toEqual(item.configured_context);
      expect(item.synthesis_output_contract).toBeUndefined();
      expect(item.request.stage_id).toBe('research_parallel');
      await report(item, researchFixtureSummary(item.action.action_order, admitted.sourceEntry.sha256), [
        `fixture-source-${item.action.action_order}`,
      ]);
    }

    pendingIssue = false;
    const synthesisRaw = await issue();
    const synthesisActions = requireIssuedActions(parseTestRunPayload(synthesisRaw));
    expect(synthesisActions).toHaveLength(1);
    const synthesisAction = synthesisActions[0]!;
    assert.ok(isStringValue(synthesisAction.issue_id));
    expect(synthesisAction.request.stage_id).toBe('synthesize_research');
    expect(synthesisAction.synthesis_output_contract).toMatchObject({
      schema: 'VidaSynthesisObservationOutputContract/v1',
    });
    expect(synthesisAction.research_output_contract).toBeUndefined();

    const issuedActionsValue: unknown = synthesisRaw.issued_actions;

    if (!Array.isArray(issuedActionsValue)) throw Error('Issued synthesis actions are absent');
    const issuedActions: readonly unknown[] = issuedActionsValue;

    const catalog = requireRecord(
      requireRecord(issuedActions[0], 'Issued synthesis').synthesis_source_catalog,
      'Admitted synthesis source catalog',
    );

    assert.ok(Array.isArray(catalog.sources) && catalog.sources.length > 0);
    const key = requireRecord(catalog.sources[0], 'Admitted synthesis source').key;
    assert.equal(isStringValue(key), true);

    const completeness: unknown = requireRecord(
      JSON.parse(researchFixtureSummary(0, admitted.sourceEntry.sha256)),
      'research fixture output',
    ).completeness;

    const summary = JSON.stringify({
      schema: 'VidaSynthesisObservationOutput/v1',
      topic: 'Public terminal research',
      findings: [
        {
          finding_id: 'terminal-finding',
          statement: 'AC-CLI-1 SR-CLI-1: the fixture supports read-only research.',
          source_refs: [key],
          evidence_class: 'Code',
          status: 'confirmed',
        },
      ],
      uncertainties: [],
      conflicts: [],
      br_ids: [],
      sr_ids: ['SR-CLI-1'],
      ac_ids: ['AC-CLI-1'],
      gap_ids: [],
      options: [
        {
          option_id: 'retain',
          label: 'Retain evidence',
          description: 'Preserve the admitted finding.',
          evidence_refs: [key],
        },
      ],
      recommendation: { option_id: 'retain', rationale: 'Use admitted research.', evidence_refs: [key] },
      completeness,
      readiness: 'informational',
    });

    const retryArgs = [
      ...admitted.args,
      ...expectedVersionArgs(version),
      '--report',
      path.join(root, `report-${synthesisAction.request.stage_id}-${synthesisAction.request.assignment_index}.json`),
    ];

    const result = await report(synthesisAction, summary, [String(key)]);
    pendingIssue = false;
    expect(result.resume_status).toBe('complete');
    expect(result.next_actions).toEqual([]);
    expect(result.issued_actions).toEqual([]);
    expect(result.delivery_instruction).toBeNull();
    const synthesis = requireRecord(result.research_synthesis, 'Terminal synthesis');
    expect(synthesis.schema).toBe('ResearchSynthesis/v1');
    assert.ok(isStringValue(synthesis.digest));
    const relativeDatabase = repositoryRelative(root, sessionHandoffDatabasePath(root, config));
    const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
    const before = inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId);

    const artifact = before.work[0]?.state.artifacts.find(
      (item) => item.schema === 'ResearchSynthesis/v1' && item.artifact_id === synthesis.bundle_id,
    );

    assert.ok(artifact);
    expect(before.journals).toHaveLength(1);
    await checkRetrievedReportClose(retryArgs);
    const recoveredReport = requireRecord(await runSuccessfully(retryArgs), 'Retrieved terminal synthesis report');
    expect(recoveredReport.status).toBe('report_retrieved');
    expect(recoveredReport.resume_status).toBe('complete');
    expect(recoveredReport.research_synthesis).toEqual(synthesis);
    expect(recoveredReport.state_version).toEqual(version);
    expect(recoveredReport.issued_actions).toEqual([]);
    expect(inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId)).toEqual(before);
    const terminalJournal = { ...before.journals[0]!, resume_status: 'blocked' as const };

    const observations = terminalJournal.state.completed.flatMap((wave) =>
      wave.items.map((item) => {
        assert.ok(item.observation);

        return item.observation;
      }),
    );

    const engine = {
      run_id: terminalJournal.state.run_id,
      status: 'success' as const,
      step_id: null,
      requests: [],
      observations,
    };

    const terminalStage = config.workflows.information_research_light?.stages.find(
      (stage) => stage.id === 'synthesize_research',
    );

    const qualifies = (
      snapshot: import('../../src/orchestration/mastra-session-bridge.ts').SessionBridgeSnapshot,
      journal = terminalJournal,
    ) => hasCompletedTerminalStage(journal, snapshot, terminalStage, engine.run_id, false);

    expect(qualifies(engine)).toBe(true);
    expect(qualifies({ ...engine, observations: observations.map(parseSessionBridgeObservation) })).toBe(true);
    expect(
      qualifies({
        ...engine,
        observations: observations.map((observation, index) =>
          index === 0 ? { ...observation, unexpected: true } : observation,
        ),
      }),
    ).toBe(false);
    const firstObservation = observations[0]!;
    assert.throws(() => parseSessionBridgeObservation({ ...firstObservation, summary: undefined }));
    assert.throws(() => parseSessionBridgeObservation({ ...firstObservation, unexpected: true }));
    assert.throws(() => parseSessionBridgeObservation({ ...firstObservation, summary: Symbol('non-JSON') }));

    for (const status of ['failed', 'canceled', 'unknown', 'suspended'] as const)
      expect(qualifies({ ...engine, status })).toBe(false);
    expect(qualifies({ ...engine, run_id: 'foreign-run' })).toBe(false);
    expect(qualifies({ ...engine, step_id: 'wave-0' })).toBe(false);
    expect(qualifies({ ...engine, requests: [synthesisAction.request] })).toBe(false);
    expect(qualifies({ ...engine, observations: observations.slice(1) })).toBe(false);
    expect(
      qualifies({
        ...engine,
        observations: observations.map((observation, index) =>
          index === 0 ? { ...observation, summary: 'altered retained observation' } : observation,
        ),
      }),
    ).toBe(false);
    expect(qualifies({ ...engine, observations: [...observations].reverse() })).toBe(false);
    expect(qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, step_id: 'wave-0' } })).toBe(
      false,
    );
    expect(qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, completed: [] } })).toBe(false);
    expect(hasCompletedTerminalStage(terminalJournal, engine, terminalStage, 'foreign-run', false)).toBe(false);
    expect(hasCompletedTerminalStage(terminalJournal, engine, terminalStage, engine.run_id, true)).toBe(false);
    expect(hasCompletedTerminalStage(terminalJournal, engine, undefined, engine.run_id, false)).toBe(false);
    expect(
      hasCompletedTerminalStage(
        terminalJournal,
        engine,
        { id: 'fixture-terminal-delivery', kind: 'deliver', produces: [] },
        engine.run_id,
        false,
      ),
    ).toBe(false);
    expect(
      hasCompletedTerminalStage(
        terminalJournal,
        engine,
        { id: 'fixture-terminal-synthesis', kind: 'synthesize', produces: [] },
        engine.run_id,
        false,
      ),
    ).toBe(false);
    expect(
      hasCompletedTerminalStage(
        terminalJournal,
        engine,
        { id: 'fixture-implement', kind: 'implement', produces: [] },
        engine.run_id,
        false,
      ),
    ).toBe(false);
    const deliveryStage = { id: 'fixture-terminal-delivery', kind: 'deliver', produces: [] };

    const deliveryJournal = {
      ...terminalJournal,
      state: {
        ...terminalJournal.state,
        completed: terminalJournal.state.completed.map((wave, waveIndex) => ({
          ...wave,
          items: wave.items.map((item, itemIndex) =>
            waveIndex === 0 && itemIndex === 0
              ? { ...item, request: { ...item.request, stage_id: deliveryStage.id } }
              : item,
          ),
        })),
      },
    };

    expect(hasCompletedTerminalStage(deliveryJournal, engine, deliveryStage, engine.run_id, false)).toBe(true);
    expect(
      hasCompletedTerminalStage(
        deliveryJournal,
        engine,
        { ...deliveryStage, id: 'foreign-terminal' },
        engine.run_id,
        false,
      ),
    ).toBe(false);
    expect(
      hasCompletedTerminalStage(
        {
          ...deliveryJournal,
          state: {
            ...deliveryJournal.state,
            completed: [...deliveryJournal.state.completed, deliveryJournal.state.completed[0]!],
          },
        },
        {
          ...engine,
          observations: [
            ...engine.observations,
            ...deliveryJournal.state.completed[0]!.items.map((item) => item.observation!),
          ],
        },
        deliveryStage,
        engine.run_id,
        false,
      ),
    ).toBe(false);

    const synthesisItem = before.journals[0]!.state.completed.flatMap((wave) => wave.items).find(
      (item) => item.request.action_id === synthesisAction.request.action_id,
    );

    assert.ok(synthesisItem?.research_normalization && synthesisItem.observation);
    expect(qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, run_id: 'foreign-run' } })).toBe(
      false,
    );
    expect(qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, items: [synthesisItem] } })).toBe(
      false,
    );
    expect(
      qualifies(engine, {
        ...terminalJournal,
        state: {
          ...terminalJournal.state,
          completed: [{ step_id: 'wave-0', items: [{ ...synthesisItem, observation: null }] }],
        },
      }),
    ).toBe(false);
    expect(synthesisItem.issue_id).toBe(synthesisAction.issue_id);
    expect(synthesisItem.observation.summary).toBe(summary);
    const plan = synthesisItem.research_normalization;
    expect(plan.binding.action_id).toBe(synthesisAction.request.action_id);
    expect(plan.binding.issue_id).toBe(synthesisAction.issue_id);
    expect(plan.observation_digest).toBe(canonicalJsonDigest(synthesisItem.observation));
    expect(plan.record_path).toBe(artifact.path);
    expect(plan.record_sha256).toBe(artifact.sha256);
    expect(plan.result_digest).toBe(synthesis.digest);
    expect(artifact.stage_id).toBe(synthesisAction.request.stage_id);
    const artifactPath = path.join(root, artifact.path);
    const original = readFileSync(artifactPath);
    expect(JSON.parse(original.toString())).toEqual(synthesis);
    expect(createHash('sha256').update(original).digest('hex')).toBe(artifact.sha256);

    try {
      writeFileSync(artifactPath, Buffer.concat([original, Buffer.from(' ')]));
      await assert.rejects(run(admitted.args), { message: 'Terminal synthesis bytes changed.' });

      const driftedReport = requireRecord(await runSuccessfully(retryArgs), 'Retrieved report with changed artifact');

      expect(driftedReport.status).toBe('report_retrieved');
      expect(driftedReport.resume_status).toBe('blocked');
      expect(driftedReport.research_synthesis).toBeUndefined();
      expect(driftedReport.state_version).toEqual(version);
      expect(inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId)).toEqual(before);
    } finally {
      writeFileSync(artifactPath, original);
    }

    const retried = requireRecord(await runSuccessfully(admitted.args), 'Restored terminal synthesis');
    expect(retried.research_synthesis).toEqual(synthesis);
    expect(retried.state_version).toEqual(version);
    expect(inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId)).toEqual(before);
    completed = true;
  } finally {
    if (completed && !pendingIssue) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained terminal research fixture: ${root}\n`);
  }
};

export { checkTerminalSynthesis };
