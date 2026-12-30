import path from 'node:path';
import { json, runReconcileArtifacts, openRepairDatabase } from './repair-cli-behavior-fixture.ts';
import {
  parseRecord,
  recordField,
  stringField,
  sqlRow,
  arrayField,
  arrayRecord,
  firstItem,
  researchPlan,
  parseRecords,
} from './repair-cli-behavior-plans.ts';
import { planning, researchIdentityRepairFixture, repairApplyArgs, synthesis } from './repair-cli-behavior-research.ts';
import { expect } from 'bun:test';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';

function readResearchPlan(root: string) {
  const file = path.join(root, '.agent/work/repair-test/repair-plan.v1.json');

  return researchPlan.parse(parseRecord(readFileSync(file, 'utf8'), 'research repair plan'));
}

function firstEntry(record: ReturnType<typeof parseRecord>, key: string) {
  return arrayRecord(arrayField(record, key, 'research result'), 0, key);
}

export async function planRewrites() {
  const { context, results, paths, recordsFile } = researchIdentityRepairFixture();
  const inspected = await runReconcileArtifacts(planning(context, 'inspect', ['--records', recordsFile]));
  expect(inspected.status).toBe('repairable_current_v1');
  expect(inspected.changed_paths).toEqual(paths);
  expect(inspected.historical_observations_changed).toBe(false);
  expect(await runReconcileArtifacts(planning(context, 'plan', ['--records', recordsFile]))).toMatchObject({
    status: 'planned',
  });

  const plan = readResearchPlan(context.root);

  const newIds = plan.changes.map((change) => change.new_source_id);
  expect(new Set(newIds).size).toBe(2);

  for (const change of plan.changes) {
    const transformed = parseRecord(change.after, 'transformed research result');

    expect(firstEntry(transformed, 'source_refs').source_id).toBe(change.new_source_id);
    expect(firstEntry(transformed, 'findings').source_ids).toEqual([change.new_source_id]);
    expect(firstEntry(transformed, 'options').evidence_refs).toEqual([change.new_source_id]);
    expect(firstEntry(transformed, 'conflicts').source_ids).toEqual([change.new_source_id, 'related']);
    expect(recordField(transformed, 'recommendation', 'research result').evidence_refs).toEqual([change.new_source_id]);
  }

  const before = paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'));
  const dependent = synthesis(context, results);
  writeFileSync(path.join(context.root, `${context.records}/dependent.synthesis.json`), json(dependent));
  await Promise.resolve(
    expect(runReconcileArtifacts(planning(context, 'inspect', ['--records', recordsFile]))).rejects.toThrow(
      'dependent synthesis',
    ),
  );
  expect(paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(before);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
}

async function rejectReplacedPlan() {
  const { context, paths, recordsFile, beforeRecords } = researchIdentityRepairFixture();
  const args = planning(context, 'plan', ['--records', recordsFile]);
  const file = path.join(context.root, '.agent/work/repair-test/repair-plan.v1.json');
  await runReconcileArtifacts(args.map((arg) => (arg === 'test-setup' ? 'other-actor' : arg)));
  const replacement = readFileSync(file);
  unlinkSync(file);
  await runReconcileArtifacts(args);
  expect(readFileSync(file)).not.toEqual(replacement);
  await Promise.resolve(
    expect(
      runReconcileArtifacts(repairApplyArgs(context.root), {
        onPhase(phase) {
          if (phase === 'maintenance_fence_verified') writeFileSync(file, replacement);
        },
      }),
    ).rejects.toThrow('repair plan differs from maintenance binding'),
  );
  expect(readFileSync(file)).toEqual(replacement);

  expect(existsSync(path.join(path.dirname(file), 'repair-lock.v1.json'))).toBe(false);
  expect(paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(beforeRecords);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
}

export async function rejectForeignBytes() {
  await rejectReplacedPlan();
  const { context, paths, recordsFile } = researchIdentityRepairFixture();
  await runReconcileArtifacts(planning(context, 'plan', ['--records', recordsFile]));
  const firstPath = firstItem(paths, 'research result paths');
  const secondPath = paths[1];

  if (!secondPath) throw new Error('second research result path is missing');
  const beforeSecond = readFileSync(path.join(context.root, secondPath), 'utf8');
  writeFileSync(path.join(context.root, firstPath), 'third-party bytes\n');
  await Promise.resolve(
    expect(runReconcileArtifacts(repairApplyArgs(context.root))).rejects.toThrow('third-party bytes'),
  );
  expect(readFileSync(path.join(context.root, firstPath), 'utf8')).toBe('third-party bytes\n');
  expect(readFileSync(path.join(context.root, secondPath), 'utf8')).toBe(beforeSecond);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
}

export async function publish() {
  const { context, results, recordsFile } = researchIdentityRepairFixture();
  await runReconcileArtifacts(planning(context, 'plan', ['--records', recordsFile]));

  const plan = readResearchPlan(context.root);

  const result = await runReconcileArtifacts(repairApplyArgs(context.root));

  expect(result.status).toBe('complete');

  for (const change of plan.changes) {
    expect(readFileSync(path.join(context.root, change.path), 'utf8')).toBe(change.after);
    const transformed = parseRecord(change.after, 'transformed research result');
    expect(firstEntry(transformed, 'findings').source_ids).toEqual([change.new_source_id]);
  }

  const events = parseRecords(readFileSync(path.join(context.root, context.changelog), 'utf8'), 'lineage event');
  expect(events.map((event) => event.document_id)).toEqual(results.map((record) => record.result_id));
  expect(events.every((event) => event.schema === 'DocumentationChangeEvent/v1')).toBe(true);
}

export async function resume() {
  const { context, paths, recordsFile } = researchIdentityRepairFixture();
  await runReconcileArtifacts(planning(context, 'plan', ['--records', recordsFile]));

  const plan = readResearchPlan(context.root);

  const args = repairApplyArgs(context.root);
  await Promise.resolve(
    expect(
      runReconcileArtifacts(args, {
        onPhase: (phase: string) => {
          if (phase === 'record_0') throw new Error('injected interruption');
        },
      }),
    ).rejects.toThrow('injected interruption'),
  );
  const firstChange = firstItem(plan.changes, 'research repair changes');
  const secondChange = plan.changes[1];

  if (!secondChange) throw new Error('research repair plan is missing its second change');
  const firstPath = firstItem(paths, 'research result paths');
  const secondPath = paths[1];

  if (!secondPath) throw new Error('second research result path is missing');
  expect(readFileSync(path.join(context.root, firstPath), 'utf8')).toBe(firstChange.after);
  expect(readFileSync(path.join(context.root, secondPath), 'utf8')).toBe(secondChange.before);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');

  const resumeArgs = ['--mode', 'resume', '--project-root', context.root, '--repair-id', 'repair-test'];
  const tokenPath = path.join(context.root, '.agent/work/repair-test/research-repair-fence-token.txt');
  const token = readFileSync(tokenPath);
  unlinkSync(tokenPath);
  await Promise.resolve(
    expect(runReconcileArtifacts(resumeArgs)).rejects.toThrow('research repair fence token must exist for resume'),
  );
  expect(existsSync(tokenPath)).toBe(false);
  writeFileSync(tokenPath, 'invalid');
  await Promise.resolve(
    expect(runReconcileArtifacts(resumeArgs)).rejects.toThrow('saved research repair fence token invalid'),
  );
  expect(readFileSync(tokenPath, 'utf8')).toBe('invalid');
  expect(readFileSync(path.join(context.root, secondPath), 'utf8')).toBe(secondChange.before);
  writeFileSync(tokenPath, token);
  const resumed = await runReconcileArtifacts(resumeArgs);

  expect(resumed.status).toBe('complete');
  expect(readFileSync(tokenPath)).toEqual(token);

  for (const change of plan.changes)
    expect(readFileSync(path.join(context.root, change.path), 'utf8')).toBe(change.after);
  const events = parseRecords(readFileSync(path.join(context.root, context.changelog), 'utf8'), 'lineage event');
  expect(events).toHaveLength(2);
  const database = openRepairDatabase(context);
  const maintenance = sqlRow(database, 'SELECT payload FROM agent_host_maintenance', 'maintenance row');
  expect(
    stringField(
      parseRecord(stringField(maintenance, 'payload', 'maintenance row'), 'maintenance row'),
      'status',
      'maintenance row',
    ),
  ).toBe('released');
}
