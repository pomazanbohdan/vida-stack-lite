import path from 'node:path';
import { timestamp, runReconcileArtifacts, fixture, openRepairDatabase } from './repair-cli-behavior-fixture.ts';
import {
  parseRecord,
  recordField,
  stringField,
  sqlRow,
  arrayField,
  arrayRecord,
  observationCorrectionPlan,
} from './repair-cli-behavior-plans.ts';
import { synthesis, researchPair } from './repair-cli-behavior-research.ts';
import { persisted } from './repair-cli-behavior-ledger.ts';
import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type WorkState } from '../../src/host-state.ts';
import { expectAsyncReturned } from './expect-rejection.ts';

function correctionArgs(
  context: ReturnType<typeof fixture>,
  stored: ReturnType<typeof persisted>,
  projectIds: string[],
  mode: string,
) {
  return [
    '--kind',
    'synthesis-observation-correction',
    '--mode',
    mode,
    '--project-root',
    context.root,
    '--correction-id',
    'correction-test',
    '--projects',
    projectIds.join(','),
    '--work-id',
    'work-repair',
    '--attempt',
    '1',
    '--action-id',
    stored.item.request.action_id,
    '--issue-id',
    stored.item.issue_id,
    '--native-handle',
    'thread-test',
    '--owner-correction-pointer',
    'TEST-SETUP-owner-decision',
    '--actor',
    'test-setup',
    '--timestamp',
    timestamp,
  ];
}

export async function collision() {
  const context = fixture();
  const results = researchPair(context);
  const projectIds = ['agent', 'codex'];
  const stored = persisted(context, results, synthesis(context, results), false, projectIds);

  const args = (mode: string) => correctionArgs(context, stored, projectIds, mode);
  const database = openRepairDatabase(context);

  await rejectActiveAssignments(database, stored, args, context);
  expect(await expectAsyncReturned(() => runReconcileArtifacts(args('inspect')))).toMatchObject({
    status: 'correctable_current_v1',
    retained_native_outcome: 'reported_complete',
    prior_issue_id: stored.item.issue_id,
  });
  expect(await expectAsyncReturned(() => runReconcileArtifacts(args('plan')))).toMatchObject({
    status: 'planned',
    retained_native_outcome: 'reported_complete',
  });

  const plan = observationCorrectionPlan.parse(
    parseRecord(
      readFileSync(
        path.join(context.root, '.agent/work/correction-test/synthesis-observation-correction-plan.v1.json'),
        'utf8',
      ),
      'synthesis observation correction plan',
    ),
  );

  expect(plan.original_item.observation).toEqual(stored.item.observation);
  expect(plan.predecessor_refs).toEqual(results.map(({ result_id, digest }) => ({ result_id, digest })));
  expect(plan.project_ids).toEqual(projectIds);
  expect(stored.work.binding.project_ids).toEqual(projectIds);
  const row = sqlRow(database, 'SELECT payload FROM agent_host_mastra_session_ledger', 'Mastra session ledger');
  const rowPayload = parseRecord(stringField(row, 'payload', 'Mastra session ledger'), 'Mastra session ledger');
  expect(
    recordField(
      arrayRecord(arrayField(rowPayload, 'items', 'Mastra session ledger'), 0, 'ledger items'),
      'observation',
      'ledger item',
    ),
  ).toEqual(stored.item.observation);

  await rejectObservationDrift(database, args, context, row);
}

type InspectArgs = (mode: string) => string[];

export async function rejectInvalidCorrectionPointer() {
  const context = fixture();
  const results = researchPair(context);
  const projectIds = ['agent', 'codex'];
  const stored = persisted(context, results, synthesis(context, results), false, projectIds);
  const database = openRepairDatabase(context);
  const before = hostRows(database);
  const journal = sessionRows(database);
  const args = correctionArgs(context, stored, projectIds, 'plan');

  for (const pointer of ['owner\ndecision', '   ']) {
    const invalid = args.map((value) => (value === 'TEST-SETUP-owner-decision' ? pointer : value));
    await Promise.resolve(expect(runReconcileArtifacts(invalid)).rejects.toThrow('owner attribution invalid'));
  }

  expect(hostRows(database)).toEqual(before);
  expect(sessionRows(database)).toEqual(journal);
  expect(() =>
    readFileSync(path.join(context.root, '.agent/work/correction-test/synthesis-observation-correction-plan.v1.json')),
  ).toThrow(/ENOENT/);
}

async function rejectActiveAssignments(
  database: Database,
  stored: ReturnType<typeof persisted>,
  args: InspectArgs,
  context: ReturnType<typeof fixture>,
) {
  const hostRowsBefore = hostRows(database);

  const sessionRowsBefore = sessionRows(database);

  const replaceWork = (work: WorkState): void => {
    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work' AND id=?")
      .run(canonicalJson(work), canonicalJsonDigest(work), stored.identityKey);
  };

  for (const status of ['started', 'uncertain'] as const) {
    const lease = { ticket_id: 'ticket-test', thread_id: 'thread-test', generation: 1 };

    const assignment_id = canonicalJsonDigest({
      binding: stored.work.binding,
      run_id: stored.work.execution.run_id,
      input_digest: stored.work.execution.input_digest,
      stage_id: stored.item.request.stage_id,
      assignment_index: stored.item.request.assignment_index,
    });

    const request_digest = canonicalJsonDigest(stored.item.request);

    const attempt: WorkState['execution']['assignment_attempts'][number] = {
      assignment_id,
      attempt_id: canonicalJsonDigest({ assignment_id, request_digest, lease, previous_attempt_id: null }),
      previous_attempt_id: null,
      request_digest,
      stage_id: stored.item.request.stage_id,
      assignment_index: stored.item.request.assignment_index,
      correction_generation: 0,
      correction_authorization: null,
      lease,
      status,
      result: null,
      result_digest: null,
      reconciliation: null,
    };

    replaceWork({
      ...stored.work,
      execution: { ...stored.work.execution, assignment_attempts: [attempt] },
    });

    const hostBefore = hostRows(database);

    const sessionBefore = sessionRows(database);

    await Promise.resolve(
      expect(runReconcileArtifacts(args('inspect'))).rejects.toThrow(
        'owner, wave, result or native effect differs from correction scope',
      ),
    );
    expect(hostRows(database)).toEqual(hostBefore);
    expect(sessionRows(database)).toEqual(sessionBefore);
    expect(() =>
      readFileSync(
        path.join(context.root, '.agent/work/correction-test/synthesis-observation-correction-plan.v1.json'),
      ),
    ).toThrow();
  }

  replaceWork(stored.work);

  for (const projectIds of ['agent,agent', 'codex,agent']) {
    const invalidProjects = args('inspect');
    invalidProjects[invalidProjects.indexOf('--projects') + 1] = projectIds;
    await Promise.resolve(
      expect(runReconcileArtifacts(invalidProjects)).rejects.toThrow(
        'correction identity or owner attribution invalid',
      ),
    );
    expect(hostRows(database)).toEqual(hostRowsBefore);
    expect(sessionRows(database)).toEqual(sessionRowsBefore);
    expect(() =>
      readFileSync(
        path.join(context.root, '.agent/work/correction-test/synthesis-observation-correction-plan.v1.json'),
      ),
    ).toThrow();
  }
}

async function rejectObservationDrift(
  database: Database,
  args: InspectArgs,
  context: ReturnType<typeof fixture>,
  row: ReturnType<typeof sqlRow>,
) {
  const hostBeforeWrongIssue = hostRows(database);

  const sessionBeforeWrongIssue = sessionRows(database);

  const wrongIssue = args('inspect');
  wrongIssue[wrongIssue.indexOf('--issue-id') + 1] = 'foreign-issue';
  await Promise.resolve(expect(runReconcileArtifacts(wrongIssue)).rejects.toThrow('correction scope'));

  const unchanged = sqlRow(
    database,
    'SELECT payload FROM agent_host_mastra_session_ledger',
    'Mastra session ledger after denial',
  );

  expect(stringField(unchanged, 'payload', 'Mastra session ledger after denial')).toBe(
    stringField(row, 'payload', 'Mastra session ledger'),
  );
  expect(hostRows(database)).toEqual(hostBeforeWrongIssue);
  expect(sessionRows(database)).toEqual(sessionBeforeWrongIssue);
  writeFileSync(path.join(context.root, 'packages/agent/TESTING.md'), 'changed source\n');
  await Promise.resolve(expect(runReconcileArtifacts(args('inspect'))).rejects.toThrow('declared source changed'));
  await Promise.resolve(
    expect(runReconcileArtifacts(applyCorrection(context.root))).rejects.toThrow('declared source changed'),
  );

  const unchangedAfterDrift = sqlRow(
    database,
    'SELECT payload FROM agent_host_mastra_session_ledger',
    'Mastra session ledger after source drift',
  );

  expect(stringField(unchangedAfterDrift, 'payload', 'Mastra session ledger after source drift')).toBe(
    stringField(row, 'payload', 'Mastra session ledger'),
  );
  database.close();
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
}

export async function prepareIssue() {
  const context = fixture();
  const results = researchPair(context);
  const stored = persisted(context, results, synthesis(context, results), false);

  await runReconcileArtifacts(correctionArgs(context, stored, ['agent'], 'plan'));

  const args = applyCorrection(context.root);

  expect(await runReconcileArtifacts(args)).toMatchObject({
    status: 'prepared',
    retained_native_outcome: 'reported_complete',
  });
  const database = openRepairDatabase(context);

  const journal = sqlRow(
    database,
    'SELECT payload,revision FROM agent_host_mastra_session_ledger',
    'Mastra session ledger after correction',
  );

  const journalState = parseRecord(
    stringField(journal, 'payload', 'Mastra session ledger after correction'),
    'Mastra session ledger',
  );

  expect(arrayRecord(arrayField(journalState, 'items', 'Mastra session ledger'), 0, 'ledger items')).toEqual({
    request: stored.item.request,
    issue_id: null,
    observation: null,
  });

  const correction = sqlRow(
    database,
    'SELECT payload FROM agent_host_synthesis_observation_correction',
    'synthesis correction row',
  );

  const correctionState = parseRecord(
    stringField(correction, 'payload', 'synthesis correction row'),
    'synthesis correction row',
  );

  expect(
    recordField(
      recordField(correctionState, 'original_item', 'synthesis correction row'),
      'observation',
      'original item',
    ),
  ).toEqual(stored.item.observation);
  args[args.indexOf('--mode') + 1] = 'resume';
  expect(await runReconcileArtifacts(args)).toMatchObject({ status: 'already_prepared' });

  const journalReplay = sqlRow(
    database,
    'SELECT payload FROM agent_host_mastra_session_ledger',
    'journal replay after correction',
  );

  expect(stringField(journalReplay, 'payload', 'journal replay after correction')).toBe(
    stringField(journal, 'payload', 'Mastra session ledger after correction'),
  );
}

function hostRows(database: Database) {
  return database.query('SELECT kind,id,revision,payload,digest FROM agent_host_state ORDER BY kind,id').all();
}

function sessionRows(database: Database) {
  return database.query('SELECT work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger').all();
}

function applyCorrection(root: string) {
  return [
    '--kind',
    'synthesis-observation-correction',
    '--mode',
    'apply',
    '--project-root',
    root,
    '--correction-id',
    'correction-test',
  ];
}
