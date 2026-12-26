import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { runOrderedStages, type Stage } from '../tooling/precommit-stages.js';

test('reports the first declared failure and stops the process tree of every later stage', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-precommit-stages-'));
  const started = path.join(root, 'started');
  const survivor = path.join(root, 'survivor');
  const late = path.join(root, 'late.ts');
  const parent = path.join(root, 'parent.ts');
  writeFileSync(
    late,
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(started)}, String(process.pid));\nawait Bun.sleep(3000);\nwriteFileSync(${JSON.stringify(survivor)}, '');\n`,
  );
  // Detach on Windows so killing only the parent leaves a detectable survivor.
  writeFileSync(
    parent,
    `import { spawn } from 'node:child_process';\nspawn(process.execPath, [${JSON.stringify(late)}], { detached: process.platform === 'win32', stdio: 'inherit' });\n`,
  );

  let closed = false;
  const stopped = Promise.withResolvers<void>();

  const laterStage: Stage = async ({ execute }) => {
    try {
      await execute(process.execPath, [parent], root, process.env);
    } finally {
      closed = true;
      stopped.resolve();
    }
  };

  const failAfterGrandchildStarts: Stage = async () => {
    while (!existsSync(started)) {
      if (closed) throw new Error('Grandchild failed to start');
      await Bun.sleep(10);
    }

    throw new Error('second stage');
  };

  const firstFailsLast: Stage = async () => {
    await stopped.promise;
    throw new Error('first stage');
  };

  try {
    await rejects(runOrderedStages([firstFailsLast, failAfterGrandchildStarts, laterStage]), /first stage/u);

    expect(existsSync(started)).toBe(true);

    // Check the PID directly on Windows. Unix can retain a zombie until it is reaped.
    if (process.platform === 'win32') {
      const pid = Number(readFileSync(started, 'utf8'));
      expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' }));
    }

    expect(existsSync(survivor)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
