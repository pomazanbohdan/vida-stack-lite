import { expect, test } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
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
    `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(started)}, '');\nawait Bun.sleep(1500);\nwriteFileSync(${JSON.stringify(survivor)}, '');\n`,
  );
  writeFileSync(
    parent,
    `import { spawnSync } from 'node:child_process';\nspawnSync(process.execPath, [${JSON.stringify(late)}], { stdio: 'inherit' });\n`,
  );

  const run =
    (script: string): Stage =>
    async ({ execute }) => {
      await execute(process.execPath, [script], root, process.env);
    };

  const failAfterGrandchildStarts: Stage = async () => {
    while (!existsSync(started)) await Bun.sleep(10);

    throw new Error('second stage');
  };

  const firstFailsLast: Stage = async () => {
    await Bun.sleep(1000);

    while (!existsSync(started)) await Bun.sleep(10);
    throw new Error('first stage');
  };

  try {
    await rejects(runOrderedStages([firstFailsLast, failAfterGrandchildStarts, run(parent)]), /first stage/u);
    await Bun.sleep(1200);
    expect(existsSync(survivor)).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
