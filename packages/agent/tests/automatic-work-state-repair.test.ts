import { test, expect, spyOn } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { Database } from 'bun:sqlite';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { sessionHandoffDatabasePath } from '../src/config/project-paths.ts';
import * as runtimeConfig from '../src/config/runtime-config.js';
import { retryPendingWorkspaceDatabaseCloses } from '../src/config/workspace-database-raw.ts';
import { HostStateStore, inspectHostWorkspaceDatabase } from '../src/host-state.ts';
import { runWorkStateRepair, main as repairMain } from '../bin/repair-work-state.ts';
import { nativeDatabaseSnapshotReader } from './helpers/native-database-snapshot.ts';
import { fixture, member } from './helpers/automatic-work-absorption-support.ts';
import { explicitCorrectionGenerationRepair } from './helpers/automatic-work-correction-repair-cases.ts';

test('work-state repair direct entry blocks invalid selectors while imports remain inert', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'repair-direct-entry-'));
  const entry = fileURLToPath(new URL('../bin/repair-work-state.ts', import.meta.url));
  let complete = false;

  try {
    const options = { cwd: root, encoding: 'utf8' as const, timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true };

    const imported = spawnSync(
      process.execPath,
      [
        '--no-env-file',
        '--no-install',
        '--eval',
        `await import(${JSON.stringify(pathToFileURL(entry).href)}); console.log('import-ok')`,
      ],
      options,
    );

    expect(imported.error).toBeUndefined();
    expect(imported.signal).toBeNull();
    expect(imported.status).toBe(0);
    expect(imported.stdout).toBe('import-ok\n');
    expect(imported.stderr).toBe('');
    const direct = spawnSync(process.execPath, ['--no-env-file', '--no-install', entry, '--unknown', 'value'], options);
    expect(direct.error).toBeUndefined();
    expect(direct.signal).toBeNull();
    expect(direct.status).toBe(1);
    expect(direct.stdout).toBe('');
    expect(direct.stderr).toBe(
      JSON.stringify({ status: 'blocked', message: 'vida work-state repair: invalid or duplicate arguments' }) + '\n',
    );
    expect(readdirSync(root)).toEqual([]);
    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true });
    else console.error('Retained failed direct-entry fixture: ' + root);
  }
});

test('work-state repair rejects malformed selectors and attribution before reading configuration', () => {
  const base = ['--kind', 'work-state', '--mode', 'apply', '--project-root', '/never-read', '--repair-id', 'repair'];

  const cases: Array<{ args: string[]; message: string }> = [
    { args: ['--unknown', 'value'], message: 'invalid or duplicate arguments' },
    { args: ['--mode'], message: 'invalid or duplicate arguments' },
    { args: ['--mode', ''], message: 'invalid or duplicate arguments' },
    { args: ['--mode', 'inspect', '--mode', 'apply'], message: 'invalid or duplicate arguments' },
    { args: [], message: 'kind, mode or absolute project root missing' },
    { args: ['--mode', 'foreign'], message: 'kind, mode or absolute project root missing' },
    {
      args: ['--kind', 'foreign', '--mode', 'inspect', '--project-root', '/never-read'],
      message: 'kind, mode or absolute project root missing',
    },
    {
      args: ['--kind', 'work-state', '--mode', 'inspect', '--project-root', '.'],
      message: 'kind, mode or absolute project root missing',
    },
    { args: base.slice(0, -2), message: 'repair operation identity missing' },
    { args: [...base.slice(0, -1), '../escape'], message: 'repair operation identity missing' },
    { args: [...base.slice(0, -1), 'x'.repeat(81)], message: 'repair operation identity missing' },
    { args: [...base, '--actor', 'operator'], message: 'only plan accepts and requires attribution' },
    {
      args: ['--kind', 'work-state', '--mode', 'plan', '--project-root', '/never-read', '--repair-id', 'repair'],
      message: 'only plan accepts and requires attribution',
    },
    {
      args: [
        '--kind',
        'work-state',
        '--mode',
        'plan',
        '--project-root',
        '/never-read',
        '--repair-id',
        'repair',
        '--actor',
        '  ',
      ],
      message: 'only plan accepts and requires attribution',
    },
  ];

  const configRead = spyOn(runtimeConfig, 'loadRuntimeConfig');

  try {
    for (const { args, message } of cases)
      expect(() => runWorkStateRepair(args)).toThrow('vida work-state repair: ' + message);
    expect(configRead).not.toHaveBeenCalled();
  } finally {
    configRead.mockRestore();
  }
});

test('work-state repair inspects canonical state readonly and selects the default planning authority', () => {
  const f = fixture(false, true);

  try {
    const snapshot = nativeDatabaseSnapshotReader(f.database);
    const before = snapshot();
    const inspected = runWorkStateRepair(['--kind', 'work-state', '--mode', 'inspect', '--project-root', f.root]);
    expect(inspected).toEqual(
      inspectHostWorkspaceDatabase(
        f.root,
        path.relative(f.root, f.database.filename).replaceAll('\\', '/'),
        f.store.workspaceId,
      ),
    );
    expect(snapshot()).toEqual(before);
    const workspace = f.store.readWorkspaceSnapshot();
    const output: string[] = [];
    const log = spyOn(console, 'log');

    try {
      log.mockImplementation((value: unknown) => {
        output.push(String(value));
      });
      const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
      repairMain({
        args: [
          '--kind',
          'work-state',
          '--mode',
          'plan',
          '--project-root',
          f.root,
          '--repair-id',
          'public-default-plan',
          '--actor',
          'fixture-owner',
        ],
        exit,
      });
      expect(exit.exitCode).toBeUndefined();
      expect(output).toHaveLength(1);
      const result: unknown = JSON.parse(output[0]!);
      expect(result).toMatchObject({ status: 'planned' });
      expect(f.store.readWorkspaceSnapshot()).toEqual(workspace);
    } finally {
      log.mockRestore();
    }
  } finally {
    f.close();
  }
});

test('callable work-state repair serializes non-Error dependency refusals with local exit state', () => {
  const error = spyOn(console, 'error');

  try {
    const output: string[] = [];
    error.mockImplementation((value: unknown) => {
      output.push(String(value));
    });
    const config = spyOn(runtimeConfig, 'loadRuntimeConfig');

    try {
      config.mockImplementation(() => {
        throw 'repair dependency refusal';
      });
      const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
      repairMain({
        args: ['--kind', 'work-state', '--mode', 'inspect', '--project-root', path.resolve(import.meta.dirname)],
        exit,
      });
      expect(exit.exitCode).toBe(1);
      expect(output).toEqual([JSON.stringify({ status: 'blocked', message: 'repair dependency refusal' })]);
      expect(config).toHaveBeenCalledTimes(1);
    } finally {
      config.mockRestore();
    }
  } finally {
    error.mockRestore();
  }
});

test('work-state inspection CLI refuses missing canonical SQLite without creating it', () => {
  const f = fixture();

  try {
    const databasePath = sessionHandoffDatabasePath(f.root, f.config);
    expect(existsSync(databasePath)).toBe(false);
    expect(() => runWorkStateRepair(['--kind', 'work-state', '--mode', 'inspect', '--project-root', f.root])).toThrow(
      /unavailable/,
    );
    expect(existsSync(databasePath)).toBe(false);
  } finally {
    f.close();
  }
});

for (const { bodyFails, closeFails } of [
  { bodyFails: false, closeFails: false },
  { bodyFails: true, closeFails: false },
  { bodyFails: false, closeFails: true },
  { bodyFails: true, closeFails: true },
])
  test(`work-state repair preserves operation and admitted-close outcomes (body=${bodyFails},close=${closeFails})`, () => {
    const f = fixture(false, true);

    try {
      const snapshot = nativeDatabaseSnapshotReader(f.database);
      const before = snapshot();

      const bodyError = new Error('repair operation failed'),
        closeError = new Error('repair database close failed');

      const originalRepair = member(HostStateStore.prototype, 'repairCorrectionGeneration');
      const originalClose = member(Database.prototype, 'close');

      let closeFaultInjected = false;
      let repairStarted = false;

      using repairSpy = spyOn(HostStateStore.prototype, 'repairCorrectionGeneration').mockImplementation(function (
        this: HostStateStore,
        input,
      ) {
        repairStarted = true;

        if (bodyFails) throw bodyError;

        return originalRepair.call(this, input);
      });

      using closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, force) {
        if (closeFails && repairStarted && !closeFaultInjected && this.filename === f.database.filename) {
          closeFaultInjected = true;
          throw closeError;
        }

        return originalClose.call(this, force);
      });

      let caught: unknown;

      try {
        const result = runWorkStateRepair([
          '--kind',
          'work-state',
          '--authority',
          'correction-generation',
          '--mode',
          'inspect',
          '--project-root',
          f.root,
          '--repair-id',
          'close-contract',
        ]);

        expect(bodyFails).toBe(false);
        expect(result).toBeDefined();
      } catch (error) {
        caught = error;
      }

      expect(repairSpy).toHaveBeenCalledTimes(1);
      expect(closeSpy).toHaveBeenCalled();
      expect(closeFaultInjected).toBe(closeFails);
      expect(snapshot()).toEqual(before);

      if (!bodyFails && !closeFails) expect(caught).toBeUndefined();

      if (bodyFails && !closeFails) expect(caught).toBe(bodyError);

      if (!bodyFails && closeFails) {
        expect(caught).toBeInstanceOf(AggregateError);

        if (!(caught instanceof AggregateError)) throw new Error('Expected admitted close failure');
        expect(caught.errors).toHaveLength(1);
        expect(caught.errors[0]).toBe(closeError);
      }

      if (bodyFails && closeFails) {
        expect(caught).toBeInstanceOf(AggregateError);

        if (!(caught instanceof AggregateError)) throw new Error('Expected repair and admitted close failures');
        expect(caught.errors).toHaveLength(2);
        expect(caught.errors[0]).toBe(bodyError);
        expect(caught.errors[1]).toBeInstanceOf(AggregateError);
        const admittedCloseError: unknown = caught.errors[1];

        if (!(admittedCloseError instanceof AggregateError)) throw new Error('Expected retained admitted close owner');
        expect(admittedCloseError.errors).toHaveLength(1);
        expect(admittedCloseError.errors[0]).toBe(closeError);
      }
    } finally {
      try {
        retryPendingWorkspaceDatabaseCloses();
      } finally {
        f.close();
      }
    }
  });

test.each(['started', 'completed'] as const)('explicit correction-generation repair (%s receipt)', (receiptStatus) =>
  explicitCorrectionGenerationRepair(receiptStatus),
);
