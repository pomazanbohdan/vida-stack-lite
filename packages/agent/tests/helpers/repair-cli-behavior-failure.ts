import * as fs from 'node:fs';
import path from 'node:path';
import { runReconcileArtifacts, retainRepairFixture } from './repair-cli-behavior-fixture.ts';
import { parseRecord, maintenanceStatus, firstItem, researchPlan, parseRecords } from './repair-cli-behavior-plans.ts';
import {
  injectRepairFilesystemFaults,
  type RepairCallOutcome,
  repairCallOutcome,
  expectRepairFailures,
} from './repair-cli-behavior-faults.ts';
import { planning, researchIdentityRepairFixture, repairApplyArgs } from './repair-cli-behavior-research.ts';
import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync } from 'node:fs';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

async function plannedResearch() {
  const data = researchIdentityRepairFixture();
  const { context, recordsFile } = data;
  await runReconcileArtifacts(planning(context, 'plan', ['--records', recordsFile]));
  const planPath = path.join(context.root, '.agent/work/repair-test/repair-plan.v1.json');

  return { ...data, planPath, planBytes: readFileSync(planPath) };
}

async function runWithFaults(
  root: string,
  faults: Parameters<typeof injectRepairFilesystemFaults>[1],
  args = repairApplyArgs(root),
) {
  const filesystem = await injectRepairFilesystemFaults(root, faults);

  try {
    const outcome = await repairCallOutcome(() => runReconcileArtifacts(args));

    return { events: filesystem.events, outcome };
  } finally {
    await filesystem.restore();
  }
}

export async function lockProbe() {
  const { context, paths, beforeRecords, planPath, planBytes } = await plannedResearch();
  const lockPath = path.join(context.root, '.agent/work/repair-test/repair-lock.v1.json');
  const databasePath = path.resolve(context.root, sessionHandoffDatabaseRelativePath(context.config));
  const accessError = Object.assign(new Error('injected repair lock probe denial'), { code: 'EACCES' });
  retainRepairFixture(context.root, 'unknown maintenance fence after lock probe denial');

  const { events, outcome } = await runWithFaults(context.root, {
    owner: 'lock',
    lstat: { value: accessError },
  });

  expect(events).toEqual(['lstat']);
  expectRepairFailures(outcome, [accessError]);
  expect(readFileSync(planPath)).toEqual(planBytes);
  expect(fs.existsSync(lockPath)).toBe(false);
  expect(paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(beforeRecords);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-journal.v1.jsonl'))).toBe(false);
  const observer = new Database(databasePath);

  try {
    expect(maintenanceStatus(new HostStateStore(observer, context.workspace))).toBe('held');
  } finally {
    observer.close(true);
  }
}

export async function planClose() {
  const { context, paths, recordsFile, beforeRecords } = researchIdentityRepairFixture();
  const planPath = path.join(context.root, '.agent/work/repair-test/repair-plan.v1.json');
  const writeError = new Error('injected initial plan write failure');
  const closeError = new Error('injected initial plan close failure');
  retainRepairFixture(context.root, 'initial plan write/close afterimage');

  const { events, outcome } = await runWithFaults(
    context.root,
    {
      owner: 'plan',
      write: { value: writeError },
      close: { value: closeError },
    },
    planning(context, 'plan', ['--records', recordsFile]),
  );

  expect(events).toEqual(['write', 'close']);
  expectRepairFailures(outcome, [writeError, closeError]);
  expect(fs.existsSync(planPath)).toBe(true);
  expect(fs.readFileSync(planPath)).toEqual(Buffer.alloc(0));
  expect(paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(beforeRecords);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-lock.v1.json'))).toBe(false);
}

export async function lockClose() {
  const { context, paths, beforeRecords, planPath, planBytes } = await plannedResearch();
  const lockPath = path.join(context.root, '.agent/work/repair-test/repair-lock.v1.json');
  const closeError = new Error('injected research repair lock close failure');
  retainRepairFixture(context.root, 'repair lock write/close afterimage');

  const { events, outcome } = await runWithFaults(context.root, {
    owner: 'lock',
    write: { value: undefined },
    close: { value: closeError },
  });

  expect(events).toEqual(['write', 'close']);
  expectRepairFailures(outcome, [undefined, closeError]);
  expect(fs.readFileSync(planPath)).toEqual(planBytes);
  expect(fs.existsSync(lockPath)).toBe(true);
  expect(fs.readFileSync(lockPath)).toEqual(Buffer.alloc(0));
  expect(paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(beforeRecords);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-journal.v1.jsonl'))).toBe(false);
}

export async function journalClose() {
  const { context, paths, beforeRecords, planPath, planBytes } = await plannedResearch();
  const plan = researchPlan.parse(parseRecord(readFileSync(planPath, 'utf8'), 'research repair plan'));
  const firstChange = firstItem(plan.changes, 'research repair changes');
  const firstPath = firstItem(paths, 'research result paths');
  const journalPath = path.join(context.root, '.agent/work/repair-test/repair-journal.v1.jsonl');
  const fsyncError = new Error('injected research repair journal fsync failure');
  const closeError = new Error('injected research repair journal close failure');
  retainRepairFixture(context.root, 'repair journal fsync/close afterimage');

  const { events, outcome } = await runWithFaults(context.root, {
    owner: 'journal',
    fsync: { value: fsyncError },
    close: { value: closeError },
  });

  expect(events).toEqual(['fsync', 'close']);
  expectRepairFailures(outcome, [fsyncError, closeError]);
  expect(fs.readFileSync(planPath)).toEqual(planBytes);
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-lock.v1.json'))).toBe(true);
  expect(readFileSync(path.join(context.root, firstPath), 'utf8')).toBe(firstChange.after);
  expect(paths.slice(1).map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(
    beforeRecords.slice(1),
  );
  expect(fs.readFileSync(journalPath, 'utf8')).toBe(
    `${JSON.stringify({ schema: 'VidaResearchRepairEvent/v1', repair_id: 'repair-test', phase: 'record_0' })}\n`,
  );
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
}

export async function databaseClose() {
  const { context, paths, beforeRecords, planPath, planBytes } = await plannedResearch();
  const plan = researchPlan.parse(parseRecord(planBytes.toString('utf8'), 'research repair plan'));
  const firstChange = firstItem(plan.changes, 'research repair changes');
  const sourceDatabasePath = path.resolve(context.root, sessionHandoffDatabaseRelativePath(context.config));
  const bodyError = new Error('injected research repair record-phase failure');
  const closeError = new Error('injected admitted research repair database close failure');
  const events: string[] = [];
  retainRepairFixture(context.root, 'record-phase and admitted database close afterimage');
  let closeSpy: { mockRestore(): void } | undefined;

  let outcome: RepairCallOutcome<unknown>;

  try {
    outcome = await repairCallOutcome(() =>
      runReconcileArtifacts(repairApplyArgs(context.root), {
        onPhase(phase) {
          if (phase !== 'record_0') return;
          events.push(phase);
          const spy = spyOn(Database.prototype, 'close');
          const originalClose = spy.getMockImplementation();

          if (originalClose === undefined) {
            spy.mockRestore();
            throw new Error('Native SQLite close method is required for the repair fixture');
          }

          closeSpy = spy;
          spy.mockImplementation(function (this: Database, force?: boolean) {
            const sourceClose = path.resolve(this.filename) === sourceDatabasePath && events.length === 1;
            originalClose.call(this, sourceClose ? true : force);

            if (sourceClose) {
              events.push('source_close');
              throw closeError;
            }
          });
          throw bodyError;
        },
      }),
    );
  } finally {
    closeSpy?.mockRestore();
    retryPendingWorkspaceDatabaseCloses();
  }

  expect(events).toEqual(['record_0', 'source_close']);
  expectRepairFailures(outcome, [bodyError, closeError]);
  expect(readFileSync(planPath)).toEqual(planBytes);
  expect(readFileSync(path.join(context.root, firstChange.path), 'utf8')).toBe(firstChange.after);
  expect(paths.slice(1).map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(
    beforeRecords.slice(1),
  );
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
  expect(readFileSync(path.join(context.root, '.agent/work/repair-test/repair-journal.v1.jsonl'), 'utf8')).toBe(
    `${JSON.stringify({ schema: 'VidaResearchRepairEvent/v1', repair_id: 'repair-test', phase: 'record_0' })}\n`,
  );
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-lock.v1.json'))).toBe(true);

  const observer = new Database(sourceDatabasePath);

  try {
    expect(maintenanceStatus(new HostStateStore(observer, context.workspace))).toBe('held');
  } finally {
    observer.close(true);
  }
}

export async function pendingCleanup() {
  const { context, paths, beforeRecords, planPath, planBytes } = await plannedResearch();
  const plan = researchPlan.parse(parseRecord(readFileSync(planPath, 'utf8'), 'research repair plan'));
  const firstChange = firstItem(plan.changes, 'research repair changes');
  const pendingWriteError = new Error('injected research replacement write failure');
  const closeError = new Error('injected research replacement close failure');
  const unlinkError = new Error('injected pending-file cleanup failure');
  retainRepairFixture(context.root, 'pending replacement cleanup failure');

  const { events, outcome } = await runWithFaults(context.root, {
    owner: 'pending',
    write: { value: pendingWriteError },
    close: { value: closeError },
    unlink: { value: unlinkError },
  });

  expect(events).toEqual(['write', 'close', 'unlink']);
  expectRepairFailures(outcome, [pendingWriteError, closeError, unlinkError]);
  expect(fs.readFileSync(planPath)).toEqual(planBytes);
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-lock.v1.json'))).toBe(true);
  expect(paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(beforeRecords);
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-journal.v1.jsonl'))).toBe(false);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');

  const pendingFiles = fs
    .readdirSync(path.dirname(path.join(context.root, firstChange.path)))
    .filter((name) => name.startsWith(`${path.basename(firstChange.path)}.pending-`));

  expect(pendingFiles).toHaveLength(1);
  expect(
    fs.readFileSync(
      path.join(
        path.dirname(path.join(context.root, firstChange.path)),
        firstItem(pendingFiles, 'owned pending files'),
      ),
    ),
  ).toEqual(Buffer.alloc(0));
}

export async function foreignPending() {
  const { context, paths, beforeRecords, planPath, planBytes } = await plannedResearch();
  const plan = researchPlan.parse(parseRecord(planBytes.toString('utf8'), 'research repair plan'));
  const change = firstItem(plan.changes, 'research repair changes');
  const foreignBytes = 'foreign pending owner bytes';
  retainRepairFixture(context.root, 'foreign pending file exclusive-creation denial');

  const { events, outcome } = await runWithFaults(context.root, {
    owner: 'pending',
    openCollision: foreignBytes,
  });

  expect(events).toEqual(['open-collision']);

  if (!outcome.threw || !isRecord(outcome.error)) throw new Error('exclusive creation denial is missing');
  expect(outcome.error.code).toBe('EEXIST');
  const directory = path.dirname(path.join(context.root, change.path));
  const pending = fs.readdirSync(directory).filter((name) => name.startsWith(`${path.basename(change.path)}.pending-`));
  expect(pending).toHaveLength(1);
  expect(readFileSync(path.join(directory, firstItem(pending, 'foreign pending files')), 'utf8')).toBe(foreignBytes);
  expect(readFileSync(planPath)).toEqual(planBytes);
  expect(paths.map((relative) => readFileSync(path.join(context.root, relative), 'utf8'))).toEqual(beforeRecords);
  expect(readFileSync(path.join(context.root, context.changelog), 'utf8')).toBe('\n');
  expect(fs.existsSync(path.join(context.root, '.agent/work/repair-test/repair-journal.v1.jsonl'))).toBe(false);
}

export async function rename() {
  const { context, recordsFile } = researchIdentityRepairFixture();
  await runReconcileArtifacts(planning(context, 'plan', ['--records', recordsFile]));
  const planPath = path.join(context.root, '.agent/work/repair-test/repair-plan.v1.json');
  const plan = researchPlan.parse(parseRecord(readFileSync(planPath, 'utf8'), 'research repair plan'));
  const change = firstItem(plan.changes, 'research repair changes');
  const foreignBytes = 'foreign bytes after owned rename';
  retainRepairFixture(context.root, 'foreign pending-path afterimage after successful rename');
  const { events, outcome } = await runWithFaults(context.root, { owner: 'pending', afterRename: foreignBytes });

  expect(events).toEqual(['rename-then-foreign']);

  if (outcome.threw) throw outcome.error;
  expect(isRecord(outcome.value) && outcome.value.status).toBe('complete');
  const directory = path.dirname(path.join(context.root, change.path));
  const pending = fs.readdirSync(directory).filter((name) => name.startsWith(`${path.basename(change.path)}.pending-`));
  expect(pending).toHaveLength(1);
  expect(readFileSync(path.join(directory, firstItem(pending, 'foreign pending afterimages')), 'utf8')).toBe(
    foreignBytes,
  );

  for (const item of plan.changes) expect(readFileSync(path.join(context.root, item.path), 'utf8')).toBe(item.after);
  expect(parseRecords(readFileSync(path.join(context.root, context.changelog), 'utf8'), 'lineage events')).toHaveLength(
    2,
  );
}
