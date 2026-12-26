import path from 'node:path';
import { json, runReconcileArtifacts, fixture, openRepairDatabase } from './repair-cli-behavior-fixture.ts';
import {
  expectStringArray,
  parseRecord,
  recordField,
  valueField,
  stringField,
  numberField,
  sqlRow,
  arrayField,
  arrayRecord,
  synthesisPlan,
} from './repair-cli-behavior-plans.ts';
import {
  research,
  planning,
  synthesis,
  addSecondSynthesisRepairTarget,
  researchPair,
  qualificationArgs,
} from './repair-cli-behavior-research.ts';
import { persisted } from './repair-cli-behavior-ledger.ts';
import { expect } from 'bun:test';
import { readFileSync } from 'node:fs';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { expectAsyncReturned } from './expect-rejection.ts';

export async function freeze() {
  const context = fixture();

  const results = researchPair(context, true);

  const record = synthesis(context, results, 'work-repair', 'synthesis-test', [
    {
      conflict_id: 'conflict-1',
      statement: 'Current sources support a reconciled result.',
      source_refs: ['shared', 'related'],
      status: 'reconciled',
    },
  ]);

  const stored = persisted(context, results, record);

  const secondResults = [
    research(context, 'research-a-2', 'same-source.md', 'work-repair-2'),
    research(context, 'research-b-2', 'same-source.md', 'work-repair-2'),
  ];

  const secondRecord = synthesis(context, secondResults, 'work-repair-2', 'synthesis-test-2');
  const secondPath = addSecondSynthesisRepairTarget(context, stored, secondResults, secondRecord);
  const secondBefore = readFileSync(path.join(context.root, secondPath), 'utf8');
  const args = planning(context, 'inspect', ['--kind', 'synthesis-qualification']);
  expect(await expectAsyncReturned(() => runReconcileArtifacts(args))).toMatchObject({
    status: 'repairable_current_v1',
    changed_paths: [stored.pathToRecord, secondPath].sort(),
  });
  expect(
    await expectAsyncReturned(() =>
      runReconcileArtifacts(planning(context, 'plan', ['--kind', 'synthesis-qualification'])),
    ),
  ).toMatchObject({ status: 'planned' });

  const plan = synthesisPlan.parse(
    parseRecord(
      readFileSync(path.join(context.root, '.agent/work/repair-test/repair-plan.v1.json'), 'utf8'),
      'synthesis repair plan',
    ),
  );

  expect(plan.targets.map((target) => target.path)).toEqual([stored.pathToRecord, secondPath].sort());
  expect(plan.targets).toHaveLength(2);
  const target = plan.targets.find((candidate) => candidate.path === stored.pathToRecord);

  if (!target) throw new Error('primary synthesis repair target is missing');
  const afterRecord = parseRecord(target.after_record, 'repaired synthesis record');
  const findings = arrayField(afterRecord, 'findings', 'repaired synthesis record');
  expect(valueField(arrayRecord(findings, 0, 'synthesis findings'), 'source_refs', 'synthesis finding')).toEqual([
    'r0:shared',
  ]);
  const afterObservation = parseRecord(target.after_observation.summary, 'repaired observation summary');
  expect(recordField(afterObservation, 'recommendation', 'observation summary').evidence_refs).toEqual(['r0:shared']);
  expect(
    valueField(
      arrayRecord(arrayField(afterObservation, 'conflicts', 'observation summary'), 0, 'conflicts'),
      'source_refs',
      'conflict',
    ),
  ).toEqual(['r0:shared', 'r0:related']);
  expect(target.after_observation.issue_id).toBe(stored.item.issue_id);
  expect(target.after_observation.evidence_refs).toEqual(['r0:related', 'r0:shared']);
  const database = openRepairDatabase(context);
  const changed = { ...stored.work, execution: { ...stored.work.execution, status: 'active' } };
  database
    .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work' AND id=?")
    .run(canonicalJson(changed), canonicalJsonDigest(changed), stored.identityKey);
  database.close();
  await Promise.resolve(expect(runReconcileArtifacts(args)).rejects.toThrow('not quiescent'));
  expect(readFileSync(path.join(context.root, stored.pathToRecord), 'utf8')).toBe(json(record));
  expect(readFileSync(path.join(context.root, secondPath), 'utf8')).toBe(secondBefore);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
}

export async function replay() {
  const context = fixture();

  const results = researchPair(context, true);

  const stored = persisted(context, results, synthesis(context, results));
  await runReconcileArtifacts(planning(context, 'plan', ['--kind', 'synthesis-qualification']));

  const apply = qualificationArgs(context.root, 'apply');

  expect(await runReconcileArtifacts(apply)).toMatchObject({ status: 'applied' });
  const database = openRepairDatabase(context);
  const work = sqlRow(database, "SELECT payload,revision FROM agent_host_state WHERE kind='work'", 'work state');

  const journal = sqlRow(
    database,
    'SELECT payload,revision FROM agent_host_mastra_session_ledger',
    'Mastra session ledger',
  );

  expect(numberField(work, 'revision', 'work state')).toBe(2);
  expect(numberField(journal, 'revision', 'Mastra session ledger')).toBe(2);

  const written = parseRecord(
    readFileSync(path.join(context.root, stored.pathToRecord), 'utf8'),
    'repaired synthesis record',
  );

  expectStringArray(
    valueField(
      arrayRecord(arrayField(written, 'findings', 'synthesis record'), 0, 'synthesis findings'),
      'source_refs',
      'synthesis finding',
    ),
    ['r0:shared'],
  );
  const journalState = parseRecord(stringField(journal, 'payload', 'Mastra session ledger'), 'Mastra session ledger');
  const journalItem = arrayRecord(arrayField(journalState, 'items', 'Mastra session ledger'), 0, 'ledger items');
  const journalObservation = recordField(journalItem, 'observation', 'ledger item');
  expect(journalObservation.issue_id).toBe(stored.item.issue_id);
  expect(journalObservation.evidence_refs).toEqual(['r0:shared']);
  expect(await runReconcileArtifacts(apply)).toMatchObject({ status: 'already_applied' });
  const workReplay = sqlRow(database, "SELECT payload FROM agent_host_state WHERE kind='work'", 'work replay');
  const journalReplay = sqlRow(database, 'SELECT payload FROM agent_host_mastra_session_ledger', 'journal replay');
  expect(stringField(workReplay, 'payload', 'work replay')).toBe(stringField(work, 'payload', 'work state'));
  expect(stringField(journalReplay, 'payload', 'journal replay')).toBe(
    stringField(journal, 'payload', 'Mastra session ledger'),
  );
}

export async function partialPublication() {
  const context = fixture();

  const results = researchPair(context, true);

  persisted(context, results, synthesis(context, results));
  await runReconcileArtifacts(planning(context, 'plan', ['--kind', 'synthesis-qualification']));

  const args = qualificationArgs(context.root);

  await Promise.resolve(
    expect(
      runReconcileArtifacts(args, {
        onPhase: (phase: string) => {
          if (phase === 'record_0') throw new Error('injected interruption');
        },
      }),
    ).rejects.toThrow('injected interruption'),
  );
  expect(await runReconcileArtifacts(qualificationArgs(context.root, 'resume'))).toMatchObject({ status: 'applied' });
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8').trim().split('\n')).toHaveLength(1);
}
