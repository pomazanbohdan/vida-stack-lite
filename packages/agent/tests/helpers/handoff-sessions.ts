import { initializeHostDatabaseSchema } from '../../src/host-state.ts';
import { fixtureDrain } from './ledger-rollover-fixture.ts';
import { expect } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import type { SessionAgentAction } from '../../src/orchestration/session-handoff.ts';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  root,
  config,
  configuredFactoryFixture,
  sessionResources,
  handoffStoreWithDatabase,
  workspaceId,
  store,
  selection,
  context,
  observed,
  requiredPersistentSnapshot,
  actionAt,
} from './handoff-fixture.ts';
import { type NativeCloseFailure, combinedConstructorAndCloseFailure } from './handoff-constructor.ts';

const checkStatePath = () => {
  expect(sessionHandoffDatabasePath(root, config)).toBe(
    path.join(root, config.control.work_root, 'session-handoff.v1.sqlite'),
  );
};

const checkConstructorFailure = async (
  name: string,
  factory: (root: string) => void,
  closeFailure: NativeCloseFailure,
) => {
  const repositoryRoot = await configuredFactoryFixture(name.replaceAll(' ', '-'));
  sessionResources.retainScratch = true;
  combinedConstructorAndCloseFailure(repositoryRoot, factory, closeFailure);
  sessionResources.retainScratch = false;
};

const checkReportBarriers = async (
  workflow: string,
  kind: WorkItemSelection['kind'],
  intent: WorkItemSelection['intent'],
) => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const active = store();
  let snapshot = active.prepare(selection(kind, intent), context);
  expect(snapshot.state.handoff.workflow_id).toBe(workflow);

  while (snapshot.resume_status === 'ready') {
    const actions = snapshot.state.handoff.actions;
    const issued: [SessionAgentAction, string][] = [];

    for (const action of actions) {
      const result = active.issue(context.work_id, context.attempt, snapshot.version, action.action_id);
      snapshot = result.snapshot;
      issued.push([action, result.issue_id]);
    }

    expect(snapshot.resume_status).toBe('issued_outcome_uncertain');

    for (const [action, issueId] of issued)
      snapshot = active.report(context.work_id, context.attempt, snapshot.version, observed(snapshot, action, issueId));
  }

  expect(snapshot.resume_status).toBe('all_reports_collected');
  expect(snapshot.state.handoff.status).toBe('all_reports_collected');
  const reopened = store();
  expect(reopened.resume(context.work_id, context.attempt)).toEqual(snapshot);
};

const checkBlockedWave = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-failed-wave-'));
  const { database, instance: active } = handoffStoreWithDatabase();
  initializeHostDatabaseSchema(database);
  const prepared = active.prepare(selection('research', 'information_research'), context);
  const clear = fixtureDrain(database, workspaceId);
  const before = database.serialize();
  const actionId = prepared.state.handoff.actions[0]!.action_id;

  const issue = () => active.issueWave(context.work_id, context.attempt, prepared.version);

  expect(() => active.issue(context.work_id, context.attempt, prepared.version, actionId)).toThrow(/admission stopped/);
  expect(issue).toThrow(/admission stopped/);
  expect(database.serialize()).toEqual(before);
  clear();
  const issued = issue();
  fixtureDrain(database, workspaceId);
  expect(issued.issuances.length).toBeGreaterThan(1);

  let snapshot = issued.snapshot;

  for (const [index, issuance] of issued.issuances.entries()) {
    const action = snapshot.state.handoff.actions.find((entry) => entry.action_id === issuance.action_id);

    if (!action) throw new Error(`issued action ${issuance.action_id} is missing from the current handoff`);
    const complete = observed(snapshot, action, issuance.issue_id);
    const failureSummary = 'The researcher reported a failed session outcome';

    const outcome =
      index === 0
        ? {
            ...complete,
            status: 'reported_failed' as const,
            summary: failureSummary,
            session_result: { ...complete.session_result, output_digest: canonicalJsonDigest(failureSummary) },
          }
        : complete;

    snapshot = active.report(context.work_id, context.attempt, snapshot.version, outcome);

    if (index < issued.issuances.length - 1) expect(snapshot.resume_status).toBe('issued_outcome_uncertain');
  }

  expect(snapshot.resume_status).toBe('blocked');
  expect(snapshot.state.handoff.status).toBe('blocked');
  expect(snapshot.state.handoff.actions).toEqual([]);
  expect(store().resume(context.work_id, context.attempt)).toEqual(snapshot);
};

const checkIssueWave = async (
  workflow: string,
  kind: WorkItemSelection['kind'],
  intent: WorkItemSelection['intent'],
) => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const first = store();
  let snapshot = first.prepare(selection(kind, intent), context);
  expect(snapshot.state.handoff.workflow_id).toBe(workflow);

  while (snapshot.resume_status === 'ready') {
    const actions = snapshot.state.handoff.actions;
    const issued = first.issueWave(context.work_id, context.attempt, snapshot.version);
    expect(issued.issuances.map((item) => item.action_id)).toEqual(actions.map((action) => action.action_id));
    expect(new Set(issued.issuances.map((item) => item.issue_id)).size).toBe(actions.length);
    expect(issued.snapshot.version.revision).toBe(snapshot.version.revision + 1);
    expect(issued.snapshot.resume_status).toBe('issued_outcome_uncertain');
    const restarted = store();
    snapshot = requiredPersistentSnapshot(restarted.resume(context.work_id, context.attempt));
    expect(snapshot).toEqual(issued.snapshot);
    expect(() => restarted.issueWave(context.work_id, context.attempt, snapshot.version)).toThrow(/already issued/);

    for (const [index, action] of actions.entries()) {
      const issuance = issued.issuances[index];

      if (!issuance) throw new Error(`wave issuance ${index} is missing`);
      snapshot = restarted.report(
        context.work_id,
        context.attempt,
        snapshot.version,
        observed(snapshot, action, issuance.issue_id),
      );

      if (index < actions.length - 1) {
        expect(snapshot.state.handoff.wave_index).toBe(action.wave_index);
        expect(snapshot.resume_status).toBe('issued_outcome_uncertain');
      }
    }
  }

  expect(snapshot.resume_status).toBe('all_reports_collected');
};

const checkInvocationReference = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-same-invocation-'));
  const active = store();
  let snapshot = active.prepare(selection('task', 'task_execution'), context);
  let sharedValidatorRef: string | undefined;

  while (snapshot.resume_status === 'ready') {
    const issued = active.issueWave(context.work_id, context.attempt, snapshot.version);
    snapshot = issued.snapshot;

    for (const { action_id, issue_id } of issued.issuances) {
      const action = snapshot.state.handoff.actions.find((entry) => entry.action_id === action_id);

      if (!action) throw new Error(`issued action ${action_id} is missing from the current handoff`);
      const share = action.stage_id === 'validate_focused';
      const reportOptions: Parameters<typeof observed>[3] = {};

      if (share)
        Object.assign(reportOptions, {
          toolCallRef: (sharedValidatorRef ??= 'one-focused-validator-invocation'),
          agentId: 'same-validator',
        });
      snapshot = active.report(
        context.work_id,
        context.attempt,
        snapshot.version,
        observed(snapshot, action, issue_id, reportOptions),
      );
    }
  }

  expect(snapshot.resume_status).toBe('all_reports_collected');

  const outcomes = snapshot.state.handoff.outcomes.filter(
    (item) => item.session_result.tool_call_ref === sharedValidatorRef,
  );

  expect(outcomes.map((item) => item.role).sort()).toEqual(['correctness-validator', 'requirements-validator']);
  expect(new Set(outcomes.map((item) => item.session_result.issue_id)).size).toBe(2);
};

const checkStaleWave = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const first = store();
  const prepared = first.prepare(selection('research', 'information_research'), context);
  const action = actionAt(prepared, 0);
  const partial = first.issue(context.work_id, context.attempt, prepared.version, action.action_id);
  const restarted = store();
  expect(() => restarted.issueWave(context.work_id, context.attempt, prepared.version)).toThrow(/compare-and-swap/);
  expect(() => restarted.issueWave(context.work_id, context.attempt, partial.snapshot.version)).toThrow(
    /already issued/,
  );
  expect(restarted.resume(context.work_id, context.attempt)).toEqual(partial.snapshot);
};

const checkUncertainRestart = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const first = store();
  const prepared = first.prepare(selection('research', 'information_research'), context);
  expect(store().resume(context.work_id, context.attempt)?.resume_status).toBe('ready');
  const action = actionAt(prepared, 0);
  const issued = first.issue(context.work_id, context.attempt, prepared.version, action.action_id);
  const restarted = store();
  const uncertain = requiredPersistentSnapshot(restarted.resume(context.work_id, context.attempt));
  expect(uncertain.resume_status).toBe('issued_outcome_uncertain');
  expect(() => restarted.issue(context.work_id, context.attempt, uncertain.version, action.action_id)).toThrow(
    /already issued/,
  );
  expect(() =>
    restarted.issue(context.work_id, context.attempt, uncertain.version, actionAt(uncertain, 1).action_id),
  ).toThrow(/uncertain after restart/);
  expect(() =>
    restarted.report(context.work_id, context.attempt, uncertain.version, observed(uncertain, action, 'wrong-issue')),
  ).toThrow(/matching open issuance/);
  expect(restarted.resume(context.work_id, context.attempt)).toEqual(uncertain);

  const recorded = restarted.report(
    context.work_id,
    context.attempt,
    uncertain.version,
    observed(uncertain, action, issued.issue_id),
  );

  expect(recorded.version.revision).toBe(uncertain.version.revision + 1);
};

const checkPartialRestart = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const first = store();
  const prepared = first.prepare(selection('research', 'information_research'), context);
  const action = actionAt(prepared, 0);
  const issued = first.issue(context.work_id, context.attempt, prepared.version, action.action_id);

  const partial = first.report(
    context.work_id,
    context.attempt,
    issued.snapshot.version,
    observed(issued.snapshot, action, issued.issue_id),
  );

  const restarted = store();
  const resumed = requiredPersistentSnapshot(restarted.resume(context.work_id, context.attempt));
  expect(resumed).toEqual(partial);
  expect(resumed.resume_status).toBe('ready');
  expect(() => restarted.issue(context.work_id, context.attempt, resumed.version, action.action_id)).toThrow(
    /already issued/,
  );
  const nextAction = actionAt(resumed, 1);
  expect(
    restarted.issue(context.work_id, context.attempt, resumed.version, nextAction.action_id).snapshot.resume_status,
  ).toBe('issued_outcome_uncertain');
};

const checkCompareIdentity = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const first = store();
  const prepared = first.prepare(selection('research', 'information_research'), context);
  expect(() => first.prepare(selection('research', 'information_research'), context)).toThrow(/already exists/);
  const action = actionAt(prepared, 0);
  first.issue(context.work_id, context.attempt, prepared.version, action.action_id);
  expect(() =>
    first.issue(context.work_id, context.attempt, prepared.version, actionAt(prepared, 1).action_id),
  ).toThrow(/compare-and-swap/);
  expect(first.resume('foreign-work', context.attempt)).toBeNull();
  expect(first.resume(context.work_id, 2)).toBeNull();
};

const checkBindScope = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'session-state-'));
  const first = store();
  const selected = selection('research', 'information_research');
  const prepared = first.prepareOrResume(selected, context);
  expect(prepared.created).toBe(true);
  const reopened = store().prepareOrResume(selected, context);
  expect(reopened.created).toBe(false);
  expect(reopened.snapshot).toEqual(prepared.snapshot);
  expect(() => first.prepareOrResume(selected, { ...context, scope_digest: 'c'.repeat(64) })).toThrow(
    /differs from persisted binding/,
  );
  expect(() => first.prepareOrResume(selection('task', 'task_execution'), context)).toThrow(
    /differs from persisted binding/,
  );
};

export {
  checkStatePath,
  checkConstructorFailure,
  checkReportBarriers,
  checkBlockedWave,
  checkIssueWave,
  checkInvocationReference,
  checkStaleWave,
  checkUncertainRestart,
  checkPartialRestart,
  checkCompareIdentity,
  checkBindScope,
};
