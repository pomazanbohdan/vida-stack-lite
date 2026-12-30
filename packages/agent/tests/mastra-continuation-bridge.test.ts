import { isUnknownFunction } from './helpers/untrusted-call.ts';
import { afterEach, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  buildSessionBridgeRequest,
  configuredContextForStage,
  parseSessionBridgeRunState,
  type SessionBridgeSnapshot,
} from '../src/orchestration/mastra-session-bridge.ts';
import { readConfiguredContinuationSessionEngineSnapshot } from '../src/orchestration/session-engine-snapshot.ts';
import { projectConfiguredPrewriterContinuationRequests } from '../src/orchestration/delivered-work-continuation.ts';
import type { SessionBridgeObservation } from '../src/orchestration/mastra-session-bridge-contract.ts';
import { sessionActionsForWave, type SessionHandoffContext } from '../src/orchestration/session-handoff.ts';
import { compileDevelopmentWorkflow } from '../src/orchestration/workflow-plan.ts';
import type { MastraSessionLedgerState } from '../src/orchestration/persistent-session-handoff.ts';
import type { SessionEngineBinding } from '../src/orchestration/session-engine-snapshot.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { acceptedContinuation, continuationReceipt } from './helpers/mastra-continuation-receipt.ts';

const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const roots = new Set<string>();

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.clear();
});

function report(
  request: SessionBridgeSnapshot['requests'][number],
  summary: string,
  tool_call_ref: string,
): SessionBridgeObservation {
  return {
    schema: 'VidaSessionObservation/v1',
    action_id: request.action_id,
    issue_id: randomUUID(),
    agent_id: request.role,
    tool_call_ref,
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: [],
  };
}

function fixture({ afterBoundary = false }: { afterBoundary?: boolean } = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-mastra-continuation-'));
  roots.add(root);
  writeFileSync(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    readFileSync(path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
      .replaceAll('{{REPOSITORY}}', 'continuation-fixture')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'CONTINUATIONFIXTURE')
      .replaceAll('{{PROJECT}}', 'sample')
      .replaceAll('{{PRODUCT_PREFIX}}', 'SAMPLE')
      .replaceAll('{{BUNDLE}}', 'vida-agent')
      .replaceAll('.agent/work', '.agent/current-work'),
  );
  writeFileSync(path.join(root, 'AGENTS.md'), 'Fixture policy');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Fixture source map');
  mkdirSync(path.join(root, 'docs', 'agent-instructions'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'agent-instructions', 'documentation-policy.v1.json'), '{}');

  const seed = acceptedContinuation(root);

  const {
    config,
    work,
    workId,
    attempt,
    workflowId,
    runId,
    priorConfigDigest,
    targetConfigDigest,
    originalScope,
    currentScope,
    selection,
  } = seed;

  const oldContext: SessionHandoffContext = { work_id: workId, attempt, scope_digest: originalScope.digest },
    currentContext = { ...oldContext, scope_digest: currentScope.digest },
    plan = compileDevelopmentWorkflow(config, selection.team, workflowId, selection.risk_flags, 'high'),
    boundaryWave = plan.waves.findIndex((wave) => wave.some((stage) => stage.id === 'review_source_prewrite')),
    developerWave = plan.waves.findIndex((wave) => wave.some((stage) => stage.kind === 'develop'));

  expect(boundaryWave).toBeGreaterThanOrEqual(0);
  expect(developerWave).toBe(boundaryWave + 1);

  const input = parseSessionBridgeRunState({
    work_id: workId,
    attempt,
    workflow_id: workflowId,
    scope_digest: originalScope.digest,
    config_digest: priorConfigDigest,
    selection,
    observations: [],
  });

  const requestFor = (
    waveIndex: number,
    action: Parameters<typeof buildSessionBridgeRequest>[0]['action'],
    context: Parameters<typeof buildSessionBridgeRequest>[0]['context'],
    configDigest: string,
    priorResults: typeof input.observations,
  ) =>
    buildSessionBridgeRequest({
      runId,
      workflowId,
      configDigest,
      context,
      waveIndex,
      action,
      configuredContext: configuredContextForStage(root, config, workflowId, action.stage_id, context),
      priorResults,
    });

  const actionsFor = (index: number, context: SessionHandoffContext) =>
    sessionActionsForWave(config, selection, context, workflowId, index, [], undefined, 'high');

  const waveContexts: Record<string, unknown> = { input };
  let prefixState = input;
  const completed: MastraSessionLedgerState['completed'][number][] = [];
  const originalObservations = [...input.observations];

  for (let waveIndex = 0; waveIndex < boundaryWave; waveIndex++) {
    const actions = actionsFor(waveIndex, oldContext);
    expect(actions.length).toBeGreaterThan(0);

    const items = actions.map((action) => {
      const request = requestFor(waveIndex, action, oldContext, priorConfigDigest, originalObservations),
        observation = report(request, `Original completed wave ${waveIndex}`, `fixture-wave-${waveIndex}`);

      return { request, issue_id: observation.issue_id, observation };
    });

    const step_id = `wave-${waveIndex}`;
    completed.push({ step_id, items });
    const observations = items.map((item) => item.observation);
    originalObservations.push(...observations);
    const output = { ...prefixState, observations: [...originalObservations] };
    waveContexts[step_id] = {
      status: 'success',
      payload: prefixState,
      suspendPayload: { requests: items.map((item) => item.request) },
      resumePayload: { observations },
      output,
    };
    prefixState = output;
  }

  const developerAction = actionsFor(developerWave, oldContext)[0];

  if (!developerAction) throw new Error('configured developer action is missing');

  const oldDeveloperRequest = requestFor(
      boundaryWave,
      developerAction,
      oldContext,
      priorConfigDigest,
      originalObservations,
    ),
    journal: MastraSessionLedgerState = {
      schema: 'MastraSessionLedger/v1',
      workspace_id: work.workspace_id,
      work_id: workId,
      attempt,
      run_id: runId,
      source_scope: originalScope,
      step_id: `wave-${boundaryWave}`,
      items: [{ request: oldDeveloperRequest, issue_id: null, observation: null }],
      completed,
    },
    beforeEngine: SessionBridgeSnapshot = {
      run_id: runId,
      status: 'suspended',
      step_id: journal.step_id,
      requests: [oldDeveloperRequest],
      observations: originalObservations,
    },
    binding: SessionEngineBinding = {
      repositoryRoot: root,
      config,
      selection,
      context: currentContext,
      workflowId,
      runId,
      lifecycleRisk: 'high',
    },
    currentRequests = projectConfiguredPrewriterContinuationRequests({
      repositoryRoot: root,
      config,
      selection,
      context: currentContext,
      workflowId,
      engine: beforeEngine,
      journal,
      currentSourceScope: currentScope,
      lifecycleRisk: 'high',
    }),
    receipt = continuationReceipt(seed, journal, beforeEngine, currentRequests);

  const boundaryStepId = journal.step_id;

  if (boundaryStepId === null) throw new Error('configured frontier step is missing');
  let currentObservations: SessionBridgeObservation[] = [];
  let suspendedPaths = { [boundaryStepId]: [boundaryWave] };

  if (afterBoundary) {
    const boundaryObservations = currentRequests.map((request, index) =>
        report(request, `Current prewriter report ${index}`, `fixture-prewriter-${index}`),
      ),
      boundaryOutput = {
        ...prefixState,
        config_digest: targetConfigDigest,
        scope_digest: currentScope.digest,
        observations: [...prefixState.observations, ...boundaryObservations],
      };

    currentObservations = boundaryObservations;
    waveContexts[boundaryStepId] = {
      status: 'success',
      payload: prefixState,
      suspendPayload: { requests: currentRequests },
      resumePayload: { observations: boundaryObservations },
      output: boundaryOutput,
    };

    const laterActions = actionsFor(developerWave, currentContext),
      laterRequests = laterActions.map((action) =>
        requestFor(developerWave, action, currentContext, targetConfigDigest, boundaryOutput.observations),
      ),
      executedWaves = [...plan.waves.entries()].filter(
        ([, wave]) => !wave.every((stage) => stage.assignments.length === 0),
      ),
      executionIndex = executedWaves.findIndex(([index]) => index === developerWave);

    waveContexts[`wave-${developerWave}`] = {
      status: 'suspended',
      payload: boundaryOutput,
      suspendPayload: { requests: laterRequests },
    };
    suspendedPaths = { [`wave-${developerWave}`]: [executionIndex] };
  } else {
    waveContexts[boundaryStepId] = {
      status: 'suspended',
      payload: prefixState,
      suspendPayload: { requests: [oldDeveloperRequest] },
    };
  }

  const persisted = { runId, status: 'suspended', context: waveContexts, suspendedPaths },
    databasePath = path.join(root, config.control.work_root, 'mastra-workflows.v1.sqlite');

  mkdirSync(path.dirname(databasePath), { recursive: true });
  mkdirSync(path.join(root, '.agent', 'work'), { recursive: true });
  writeFileSync(path.join(root, '.agent', 'work', 'mastra-workflows.v1.sqlite'), 'old-config decoy');
  const database = new Database(databasePath, { create: true, strict: true });

  try {
    database.exec('CREATE TABLE mastra_workflow_snapshot (workflow_name TEXT,run_id TEXT,snapshot TEXT)');
    database
      .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,?)')
      .run(workflowId, runId, JSON.stringify(persisted));
  } finally {
    database.close();
  }

  return {
    databasePath,
    runId,
    binding,
    receipt,
    persisted,
    currentRequests,
    boundaryWave,
    developerWave,
    originalObservations,
    currentObservations,
  };
}

type ContinuationFixture = ReturnType<typeof fixture>;

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('fixture snapshot member must be an object');

  return value;
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) throw new Error('fixture snapshot member must be an array');

  return value;
}

function rewritePersisted(value: ContinuationFixture, mutate: (context: Record<string, unknown>) => void) {
  const changed = structuredClone(value.persisted);
  mutate(changed.context);
  const database = new Database(value.databasePath, { strict: true });

  try {
    const written = database
      .query('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
      .run(JSON.stringify(changed), value.runId);

    expect(written.changes).toBe(1);
  } finally {
    database.close();
  }
}

test('configured continuation retains the original run and presents the current prewriter wave', () => {
  const value = fixture();
  const snapshot = readConfiguredContinuationSessionEngineSnapshot(value.binding, value.receipt);
  expect(snapshot).toMatchObject({
    run_id: value.runId,
    status: 'suspended',
    step_id: `wave-${value.boundaryWave}`,
    observations: value.originalObservations,
  });
  expect(snapshot.requests.length).toBeGreaterThan(0);
  expect(snapshot.requests).toEqual(value.currentRequests);
  expect(snapshot.requests.every((request) => request.config_digest === value.receipt.request.targetConfigDigest)).toBe(
    true,
  );
  expect(
    snapshot.requests.every((request) => request.scope_digest === value.receipt.request.currentSourceScope.digest),
  ).toBe(true);
});

test('configured continuation accepts only the completed current wave and resumes the current developer suffix after restart', () => {
  const value = fixture({ afterBoundary: true }),
    first = readConfiguredContinuationSessionEngineSnapshot(value.binding, value.receipt),
    restarted = readConfiguredContinuationSessionEngineSnapshot(value.binding, value.receipt);

  expect(first).toEqual(restarted);
  expect(first.status).toBe('suspended');
  expect(first.run_id).toBe(value.runId);
  expect(first.step_id).toBe(`wave-${value.developerWave}`);
  expect(first.requests.length).toBeGreaterThan(0);
  expect(first.requests.every((request) => request.config_digest === runtimeConfigDigest(value.binding.config))).toBe(
    true,
  );
  expect(first.requests.every((request) => request.scope_digest === value.binding.context.scope_digest)).toBe(true);
  expect(first.observations).toEqual([...value.originalObservations, ...value.currentObservations]);
});

test('configured continuation rejects missing, changed and mismatched beforeimage receipts', () => {
  const value = fixture(),
    readSnapshot: unknown = readConfiguredContinuationSessionEngineSnapshot;

  if (!isUnknownFunction(readSnapshot)) throw new Error('Configured continuation snapshot reader is unavailable');

  expect(() => {
    readSnapshot.call(undefined, value.binding, null);
  }).toThrow(/receipt identity or integrity/u);
  expect(() =>
    readConfiguredContinuationSessionEngineSnapshot(value.binding, {
      ...value.receipt,
      frontier_snapshot: { ...value.receipt.frontier_snapshot, snapshot_sha256: '0'.repeat(64) },
    }),
  ).toThrow(/beforeimage encoding or digest/);
  expect(() =>
    readConfiguredContinuationSessionEngineSnapshot(value.binding, {
      ...value.receipt,
      request: { ...value.receipt.request, targetConfigDigest: '9'.repeat(64) },
    }),
  ).toThrow(/receipt identity or integrity/);
});

test('configured continuation rejects original input or successful prefix drift after the boundary', () => {
  const value = fixture({ afterBoundary: true });

  const check = (reason: RegExp, mutate: (context: Record<string, unknown>) => void) => {
    rewritePersisted(value, mutate);

    expect(() => readConfiguredContinuationSessionEngineSnapshot(value.binding, value.receipt)).toThrow(reason);
  };

  check(/original input or prefix state differs/u, (context) => {
    record(context['input'])['config_digest'] = value.receipt.request.targetConfigDigest;
  });
  check(/original input or prefix state differs/u, (context) => {
    record(context['input'])['scope_digest'] = value.binding.context.scope_digest;
  });
  check(/current state differs/u, (context) => {
    const developer = record(context[`wave-${value.developerWave}`]);
    record(developer['payload'])['config_digest'] = value.receipt.request.priorConfigDigest;
  });
  check(/original prefix resume reports differ/u, (context) => {
    const output = record(record(context['wave-0'])['output']);
    record(array(output['observations'])[0])['summary'] = 'changed old prefix';
  });
  check(/current graph wave sequence differs/u, (context) => {
    context[`wave-${String(record(context['input'])['attempt'])}`] = { status: 'success' };
  });
});

test('configured continuation rejects partial, failed, mismatched and stale-digest current reports', () => {
  const value = fixture({ afterBoundary: true });
  const priorScope = record(record(value.receipt.prior_journal)['source_scope']);
  const read = () => readConfiguredContinuationSessionEngineSnapshot(value.binding, value.receipt);

  const rewriteWave = (mutate: (wave: Record<string, unknown>) => void) =>
    rewritePersisted(value, (context) => mutate(record(context[`wave-${value.boundaryWave}`])));

  for (const report of [
    null,
    { status: 'reported_failed' },
    { action_id: 'f'.repeat(64) },
    { output_digest: 'e'.repeat(64) },
  ]) {
    rewriteWave((wave) => {
      const reports = array(record(wave['resumePayload'])['observations']);

      if (report === null) reports.pop();
      else Object.assign(record(reports[0]), report);
    });
    expect(read).toThrow(/current prewriter reports are partial or invalid/u);
  }

  for (const stale of [
    { config_digest: value.receipt.request.priorConfigDigest },
    { scope_digest: priorScope['digest'] },
  ]) {
    rewriteWave((wave) => Object.assign(record(wave['output']), stale));
    expect(read).toThrow(/current state differs/u);
  }
});
