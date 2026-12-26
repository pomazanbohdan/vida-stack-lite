import path from 'node:path';
import {
  timestamp,
  sha,
  type PhaseBudget,
  runReconcileArtifacts,
  fixture,
  openRepairDatabase,
  repairChild,
} from './repair-cli-behavior-fixture.ts';
import {
  parseRecord,
  stringField,
  numberField,
  sqlRow,
  maintenanceStatus,
  firstItem,
  synthesisPlan,
  parseRecords,
} from './repair-cli-behavior-plans.ts';
import { planning, synthesis, researchPair, qualificationArgs } from './repair-cli-behavior-research.ts';
import { persisted } from './repair-cli-behavior-ledger.ts';
import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { z } from 'zod';

export async function rejectJournalDrift(budget: PhaseBudget) {
  const context = fixture();

  const results = researchPair(context, true);

  const stored = persisted(context, results, synthesis(context, results));
  const priorPath = `${context.records}/prior.txt`;
  const priorBytes = 'TEST SETUP prior source bytes\n';
  writeFileSync(path.join(context.root, priorPath), priorBytes);

  const priorEvent = {
    schema: 'DocumentationChangeEvent/v1',
    event_id: 'documentation-event-prior',
    logical_edit_id: priorPath,
    work_id: 'test-setup-prior',
    source_revision: context.source.digest,
    operation: 'init',
    document_id: 'prior-document',
    path_before: null,
    path_after: priorPath,
    before_sha256: sha(''),
    after_sha256: sha(priorBytes),
    actor: 'test-setup',
    pointer: 'TEST-SETUP-prior',
    timestamp,
  };

  const lineagePrefix = canonicalJson(priorEvent) + '\n';
  writeFileSync(path.join(context.root, context.changelog), lineagePrefix);
  await runReconcileArtifacts(planning(context, 'plan', ['--kind', 'synthesis-qualification']));
  const frozenPlanBytes = readFileSync(path.join(context.root, '.agent/work/repair-test/repair-plan.v1.json'), 'utf8');
  const frozenPlan = parseRecord(frozenPlanBytes, 'frozen synthesis repair plan');
  const plan = synthesisPlan.parse(frozenPlan);
  const database = openRepairDatabase(context);

  const workBefore = sqlRow(
    database,
    "SELECT payload,revision FROM agent_host_state WHERE kind='work'",
    'work state before CAS',
  );

  const journalBefore = sqlRow(
    database,
    'SELECT payload,revision FROM agent_host_mastra_session_ledger',
    'journal before CAS',
  );

  const args = qualificationArgs(context.root);

  const journalAfter = await rejectChangedJournal(database, args, workBefore, journalBefore);
  const target = firstItem(plan.targets, 'synthesis repair targets');
  expect(readFileSync(path.join(context.root, target.path), 'utf8')).toBe(target.after_record);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe(plan.changelog_after);

  verifyLineage(context, lineagePrefix, priorEvent, target);
  expect(readFileSync(path.join(context.root, priorPath), 'utf8')).toBe(priorBytes);

  const phases = readFileSync(path.join(context.root, '.agent/work/repair-test/repair-journal.v1.jsonl'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => stringField(parseRecord(line, 'repair journal event'), 'phase', 'repair journal event'));

  expect(phases).toEqual(['record_0', 'changelog']);
  const savedPlanBytes = readFileSync(path.join(context.root, '.agent/work/repair-test/repair-plan.v1.json'), 'utf8');
  expect(savedPlanBytes).toBe(frozenPlanBytes);
  expect(parseRecord(savedPlanBytes, 'saved synthesis repair plan')).toEqual(frozenPlan);
  expect(readFileSync(path.join(context.root, '.agent/work/repair-test/archive/record-0.json'), 'utf8')).toBe(
    target.before_record,
  );
  expect(plan.changelog_before).toBe(lineagePrefix);
  expect(target.work_row.payload).toBe(stringField(workBefore, 'payload', 'work state before CAS'));
  expect(target.journal_row.payload).toBe(stringField(journalBefore, 'payload', 'journal before CAS'));
  const hostState = new HostStateStore(database, context.workspace);
  expect(maintenanceStatus(hostState)).toBe('held');
  expect(() =>
    hostState.readHostStateSnapshot({
      repository_id: stored.work.binding.repository_id,
      project_ids: stored.work.binding.project_ids,
      integrations_digest: stored.work.binding.integrations_digest,
      work_id: 'work-repair',
    }),
  ).toThrow('working access blocked by maintenance fence');

  const terminalResult = parseRecord(
    repairChild(qualificationArgs(context.root, 'resume'), budget, 'repair synthesis qualification resume'),
    'repair child terminal result',
  );

  expect(stringField(terminalResult, 'status', 'repair child terminal result')).toBe('blocked');
  expect(stringField(terminalResult, 'message', 'repair child terminal result')).toContain(
    'repair journal preimage changed',
  );
  expect(
    sqlRow(database, 'SELECT payload,revision FROM agent_host_mastra_session_ledger', 'journal after terminal child'),
  ).toEqual(journalAfter);
  expect(readFileSync(path.join(context.root, target.path), 'utf8')).toBe(target.after_record);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe(plan.changelog_after);
  expect(maintenanceStatus(hostState)).toBe('held');
}

async function rejectChangedJournal(
  database: Database,
  args: string[],
  workBefore: ReturnType<typeof sqlRow>,
  journalBefore: ReturnType<typeof sqlRow>,
) {
  await Promise.resolve(
    expect(
      runReconcileArtifacts(args, {
        onPhase: (phase: string) => {
          if (phase === 'changelog')
            database.query('UPDATE agent_host_mastra_session_ledger SET revision=revision+1').run();
        },
      }),
    ).rejects.toThrow('Mastra journal CAS changed'),
  );
  expect(
    sqlRow(database, "SELECT payload,revision FROM agent_host_state WHERE kind='work'", 'work state after CAS'),
  ).toEqual(workBefore);

  const journalAfter = sqlRow(
    database,
    'SELECT payload,revision FROM agent_host_mastra_session_ledger',
    'journal after CAS',
  );

  expect(stringField(journalAfter, 'payload', 'journal after CAS')).toBe(
    stringField(journalBefore, 'payload', 'journal before CAS'),
  );
  expect(numberField(journalAfter, 'revision', 'journal after CAS')).toBe(
    numberField(journalBefore, 'revision', 'journal before CAS') + 1,
  );
  expect(
    numberField(
      sqlRow(
        database,
        "SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='agent_host_synthesis_qualification_repair'",
        'synthesis repair table count',
      ),
      'count',
      'synthesis repair table count',
    ),
  ).toBe(0);

  return journalAfter;
}

function verifyLineage(
  context: ReturnType<typeof fixture>,
  lineagePrefix: string,
  priorEvent: ReturnType<typeof parseRecord>,
  target: z.infer<typeof synthesisPlan>['targets'][number],
) {
  const lineage = readFileSync(path.join(context.root, context.changelog), 'utf8');
  expect(lineage.startsWith(lineagePrefix)).toBe(true);
  expect(parseRecords(lineage, 'lineage event')).toEqual([
    priorEvent,
    {
      schema: 'DocumentationChangeEvent/v1',
      event_id: expect.any(String),
      logical_edit_id: `ResearchSynthesis/v1:${target.path}`,
      work_id: 'work-repair',
      source_revision: context.source.digest,
      operation: 'finalize',
      document_id: 'synthesis-test',
      path_before: target.path,
      path_after: target.path,
      before_sha256: target.before_sha256,
      after_sha256: target.after_sha256,
      actor: 'test-setup',
      pointer: '.agent/work/repair-test/repair-plan.v1.json',
      timestamp,
    },
  ]);
}
