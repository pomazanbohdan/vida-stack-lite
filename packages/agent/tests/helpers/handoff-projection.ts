import { expect } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import {
  buildSessionBridgeRequest,
  type SessionBridgeObservation,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { configuredContextForStage } from '../../src/orchestration/configured-context.ts';
import { sessionActionsForWave } from '../../src/orchestration/session-handoff.ts';
import { compileDevelopmentWorkflow } from '../../src/orchestration/workflow-plan.ts';
import {
  actualFocusedValidatorRequests,
  selection,
  config,
  root,
  workspaceId,
  mastraLedger,
  mastraItemAt,
  mastraObservation,
  requiredMastraSnapshot,
  sessionResources,
} from './handoff-fixture.ts';

function nextConfiguredWave(
  fixture: ReturnType<typeof actualFocusedValidatorRequests>,
  priorResults: readonly SessionBridgeObservation[],
) {
  const workflowId = 'task_execution';
  const selected = selection('task', workflowId);
  const compiled = compileDevelopmentWorkflow(config, selected.team, workflowId, selected.risk_flags);
  const waveIndex = fixture.waveIndex + 1;

  if (compiled.waves[waveIndex] === undefined) throw new Error('configured workflow has no next wave');
  const actions = sessionActionsForWave(config, selected, fixture.requestContext, workflowId, waveIndex, []);
  const firstAction = actions[0];

  if (firstAction === undefined) throw new Error('configured next wave has no session actions');
  const stepId = firstAction.stage_id;

  if (actions.some((action) => action.stage_id !== stepId))
    throw new Error('configured next wave spans more than one Mastra step');

  const requests = actions.map((action) =>
    buildSessionBridgeRequest({
      runId: fixture.runId,
      workflowId,
      configDigest: runtimeConfigDigest(config),
      context: fixture.requestContext,
      waveIndex,
      action,
      configuredContext: configuredContextForStage(root, config, workflowId, action.stage_id, fixture.requestContext),
      priorResults,
    }),
  );

  return { stepId, waveIndex, requests };
}

function persistedRow(database: Database, workId: string) {
  return database
    .query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
      'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
    )
    .get(workspaceId, workId, 1);
}

const checkExactSync = async () =>
  withLedgerDeadline('mastra-lifecycle-replay-', (checkDeadline) => {
    const workId = 'mastra-lifecycle-incomplete-advance';
    const fixture = actualFocusedValidatorRequests(workId);
    const { database, instance } = mastraLedger(workId);

    let current = instance.sync(
      workId,
      fixture.requestContext.attempt,
      fixture.runId,
      'validate_focused',
      fixture.requests,
    );

    checkDeadline();

    const exactReplay = instance.sync(
      workId,
      fixture.requestContext.attempt,
      fixture.runId,
      'validate_focused',
      fixture.requests,
    );

    expect(exactReplay).toEqual(current);
    expect(exactReplay.version).toEqual(current.version);

    current = instance.issueWave(workId, fixture.requestContext.attempt, current.version);
    expect(current.state.items.every((item) => item.host_reservation === undefined)).toBe(true);
    const issued = mastraItemAt(current, 0);
    const firstObservation = mastraObservation(issued.request, issued.issue_id, 'incomplete-advance-validator');
    current = instance.report(workId, fixture.requestContext.attempt, current.version, firstObservation);
    checkDeadline();

    const next = nextConfiguredWave(fixture, [firstObservation]);
    const before = persistedRow(database, workId);
    expect(before).toBeDefined();
    expect(() =>
      instance.sync(workId, fixture.requestContext.attempt, fixture.runId, next.stepId, next.requests),
    ).toThrow(/advanced without all unique observed effects/);
    expect(persistedRow(database, workId)).toEqual(before);
    expect(requiredMastraSnapshot(instance.resume(workId, fixture.requestContext.attempt))).toEqual(current);
    checkDeadline();
  });

const checkCompletedRetries = async () =>
  withLedgerDeadline('mastra-lifecycle-advance-', (checkDeadline) => {
    const workId = 'mastra-lifecycle-complete-advance';
    const fixture = actualFocusedValidatorRequests(workId);
    expect(fixture.requests.map((request) => request.role).sort()).toEqual([
      'correctness-validator',
      'requirements-validator',
    ]);
    const { database, instance } = mastraLedger(workId);

    let current = instance.sync(
      workId,
      fixture.requestContext.attempt,
      fixture.runId,
      'validate_focused',
      fixture.requests,
    );

    current = instance.issueWave(workId, fixture.requestContext.attempt, current.version);
    expect(current.state.items.every((item) => item.host_reservation === undefined)).toBe(true);

    const observations = current.state.items.map((item) =>
      mastraObservation(item.request, item.issue_id, `completed-focused-validator-${item.request.action_id}`),
    );

    for (const observation of observations) {
      current = instance.report(workId, fixture.requestContext.attempt, current.version, observation);
      checkDeadline();
    }

    const priorStep = current.state.step_id;

    if (priorStep === null) throw new Error('Configured validator step is already terminal');
    const priorCompleted = { step_id: priorStep, items: current.state.items };
    const next = nextConfiguredWave(fixture, observations);
    const advanced = instance.sync(workId, fixture.requestContext.attempt, fixture.runId, next.stepId, next.requests);
    expect(advanced.version.revision).toBe(current.version.revision + 1);
    expect(advanced.state.step_id).toBe(next.stepId);
    expect(advanced.state.items.map((item) => item.request)).toEqual(next.requests);
    expect(advanced.state.completed).toEqual([priorCompleted]);
    const firstObservation = observations[0];
    const firstItem = priorCompleted.items[0];

    if (firstObservation === undefined || firstItem === undefined)
      throw new Error('configured validator wave produced no observation');
    expect(instance.retrieveReportedObservation(workId, fixture.requestContext.attempt, firstObservation)).toEqual({
      snapshot: advanced,
      item: firstItem,
    });
    const beforeRetry = persistedRow(database, workId);
    expect(instance.report(workId, fixture.requestContext.attempt, advanced.version, firstObservation)).toEqual(
      advanced,
    );
    expect(() =>
      instance.retrieveReportedObservation(workId, fixture.requestContext.attempt, {
        ...firstObservation,
        summary: 'changed retry for completed history',
        output_digest: canonicalJsonDigest('changed retry for completed history'),
      }),
    ).toThrow(/retry differs from recorded terminal observation/);
    expect(persistedRow(database, workId)).toEqual(beforeRetry);
    checkDeadline();
  });

const checkTerminalReplay = async (
  workflowStatus: 'success' | 'failed' | 'canceled' | 'unknown',
  expectedStatus: 'complete' | 'blocked',
) =>
  withLedgerDeadline(`mastra-lifecycle-terminal-${workflowStatus}-`, (checkDeadline) => {
    const workId = `mastra-lifecycle-terminal-${workflowStatus}`;
    const fixture = actualFocusedValidatorRequests(workId);
    const { database, instance } = mastraLedger(workId);

    let current = instance.sync(
      workId,
      fixture.requestContext.attempt,
      fixture.runId,
      'validate_focused',
      fixture.requests,
    );

    current = instance.issueWave(workId, fixture.requestContext.attempt, current.version);

    for (const item of current.state.items) {
      current = instance.report(
        workId,
        fixture.requestContext.attempt,
        current.version,
        mastraObservation(item.request, item.issue_id, `terminal-${workflowStatus}-${item.request.action_id}`),
      );
      checkDeadline();
    }

    const terminal = instance.sync(
      workId,
      fixture.requestContext.attempt,
      fixture.runId,
      null,
      [],
      null,
      workflowStatus,
    );

    expect(terminal.resume_status).toBe(expectedStatus);
    const before = persistedRow(database, workId);
    expect(before).toBeDefined();

    const exactTerminalReplay = instance.sync(
      workId,
      fixture.requestContext.attempt,
      fixture.runId,
      null,
      [],
      null,
      workflowStatus,
    );

    expect(exactTerminalReplay).toEqual(terminal);
    expect(exactTerminalReplay.resume_status).toBe(expectedStatus);
    expect(persistedRow(database, workId)).toEqual(before);
    expect(exactTerminalReplay.state.completed).toEqual(terminal.state.completed);
    checkDeadline();
  });

async function withLedgerDeadline(prefix: string, run: (checkDeadline: () => void) => void) {
  const deadline = performance.now() + 5000;
  sessionResources.caseDeadline = deadline;

  const checkDeadline = () => {
    if (performance.now() >= deadline) throw new Error('Mastra lifecycle case exceeded its monotonic 5s deadline');
  };

  try {
    sessionResources.scratch = await mkdtemp(path.join(tmpdir(), prefix));
    checkDeadline();
    run(checkDeadline);
  } catch (error) {
    sessionResources.retainScratch = true;
    throw error;
  }
}

export { checkExactSync, checkCompletedRetries, checkTerminalReplay };
