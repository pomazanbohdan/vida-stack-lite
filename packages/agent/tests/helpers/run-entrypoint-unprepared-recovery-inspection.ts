import assert from 'node:assert/strict';
import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { initializeRecoveryInspectionFixture, type Recovery } from './run-entrypoint-unprepared-recovery-fixture.ts';
import { requireTypedFunction, runSuccessfully } from './run-entrypoint-shared.ts';
import { deriveWorkspaceId } from '../../src/index.ts';
import { acquireStorageReadAdmission } from '../../src/config/storage-read-admission.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { run } from '../../bin/run.ts';

function recoveryInspectionArgs(
  root: string,
  context: { readonly work_id: string; readonly attempt: number; readonly scope_digest: string },
): string[] {
  return [
    '--project-root',
    root,
    '--repository',
    'recovery-repository',
    '--project',
    'project',
    '--work-path',
    'task.ts',
    '--work-id',
    context.work_id,
    '--attempt',
    String(context.attempt),
    '--scope-digest',
    context.scope_digest,
    '--team',
    'default-development',
    '--kind',
    'task',
    '--intent',
    'task_execution',
    '--workflow',
    'task_execution',
  ];
}

export async function missingStorage() {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-missing-inspection-'));
  let completed = false;

  try {
    const config = initializeRecoveryInspectionFixture(root);
    const relativeDatabase = sessionHandoffDatabaseRelativePath(config);
    const database = path.join(root, relativeDatabase);
    const gate = path.join(root, '.vida', 'storage-admission.v1.sqlite');

    const args = recoveryInspectionArgs(root, {
      work_id: 'never-admitted',
      attempt: 1,
      scope_digest: 'a'.repeat(64),
    });

    const inspectAbsent = async () => {
      expect(existsSync(database)).toBe(false);
      const gateBefore = existsSync(gate) ? readFileSync(gate) : null;
      const observed = await runSuccessfully([...args, '--inspect', 'true']);
      expect(observed).toMatchObject({
        schema: 'VidaLocalSessionInspection/v1',
        work_version: null,
        ledger_version: null,
        journal_version: null,
        diagnosis: { reason: 'session_absent', rights_granted: false },
      });
      expect(existsSync(database)).toBe(false);
      expect(existsSync(gate) ? readFileSync(gate) : null).toEqual(gateBefore);
    };

    await inspectAbsent();
    const workspace = deriveWorkspaceId(config.repository.repository_id, root);
    acquireStorageReadAdmission(root, workspace, relativeDatabase).close();
    await inspectAbsent();
    const wal = database + '-wal';
    mkdirSync(path.dirname(wal), { recursive: true });
    writeFileSync(wal, 'retained WAL bytes', { flag: 'wx' });
    await assert.rejects(run([...args, '--inspect', 'true']), {
      message: /workspace database is absent with retained sidecar: -wal/,
    });
    expect(existsSync(database)).toBe(false);
    expect(readFileSync(wal, 'utf8')).toBe('retained WAL bytes');
    unlinkSync(wal);
    const foreignGate = new Database(gate, { create: false, strict: true });

    try {
      foreignGate.query('UPDATE storage_admission_meta SET workspace_id=? WHERE id=1').run('b'.repeat(64));
    } finally {
      foreignGate.close();
    }

    const foreignBytes = readFileSync(gate);
    await assert.rejects(run([...args, '--inspect', 'true']), { message: /gate identity differs/ });
    expect(existsSync(database)).toBe(false);
    expect(readFileSync(gate)).toEqual(foreignBytes);
    completed = true;
  } finally {
    if (completed) rmSync(root, { recursive: true, force: true });
    else
      process.stderr.write(`Retained missing Host inspection fixture: ${root}
`);
  }
}

export async function incomplete(fixture: Recovery) {
  const before = fixture.observed();
  const engineBefore = readFileSync(fixture.engineFile);
  const args = recoveryInspectionArgs(fixture.root, fixture.context);
  const hostConnections = new Set<Database>();
  const writableConnections = new Set<Database>();
  const exec: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'exec')?.value;

  requireTypedFunction<Database['exec']>(exec, 'SQLite exec method is unavailable');

  const observe = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, sql, ...params) {
    if (this.filename === fixture.file) {
      hostConnections.add(this);

      if (sql === 'PRAGMA journal_mode=WAL') writableConnections.add(this);
    }

    return exec.call(this, sql, ...params);
  });

  let result: unknown;

  try {
    result = await runSuccessfully([...args, '--inspect', 'true']);
  } finally {
    observe.mockRestore();
  }

  expect(writableConnections.size).toBe(0);
  expect(hostConnections.size).toBe(2);
  expect(result).toMatchObject({
    schema: 'VidaLocalSessionInspection/v1',
    status: 'inspected',
    work_id: fixture.context.work_id,
    work_version: before.work[0]?.version,
    ledger_version: before.ledger_version,
    journal_version: null,
    diagnosis: {
      reason: 'preparation_incomplete',
      advisory_routes: ['recover-unprepared-work'],
      rights_granted: false,
    },
  });
  await assert.rejects(run(args), { code: 'GAP-VIDA-RUN-PREPARATION-001' });
  expect(fixture.observed()).toEqual(before);
  expect(readFileSync(fixture.engineFile)).toEqual(engineBefore);
}
