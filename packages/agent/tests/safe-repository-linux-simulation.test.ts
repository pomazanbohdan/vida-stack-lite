import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { isLinuxHost } from '../tooling/admission-gate-fixture.js';
import { loadSimulationCases } from './helpers/safe-repository-linux-simulation-suite.ts';

const isolated = process.env.LINUX_SIMULATION_ISOLATED === '1';
const underStryker = process.env.STRYKER_MUTATOR_WORKER !== undefined;
const simulationCases = await loadSimulationCases(isLinuxHost() && (isolated || underStryker));

test('runs Linux descriptor simulation in an isolated Bun process', () => {
  if (isolated || underStryker || !isLinuxHost()) return;

  const child = spawnSync(process.execPath, ['test', 'tests/safe-repository-linux-simulation.test.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, LINUX_SIMULATION_ISOLATED: '1' },
    encoding: 'utf8',
    timeout: 120_000,
  });

  if (!child.error && !child.signal && Number.isInteger(child.status) && child.status !== 0)
    console.error(`${child.stdout}\n${child.stderr}`);
  expect(child.error).toBeUndefined();
  expect(child.signal).toBe(null);
  expect(child.status).toBe(0);
  expect(`${child.stdout ?? ''}\n${child.stderr ?? ''}`).toContain(
    'BUN_TEST_SUITE_COMPLETE:Linux descriptor-bound safe repository simulation',
  );
}, 180_000);

describe('Linux descriptor-bound safe repository simulation', () => {
  test('rejects a native candidate that differs from the selected simulated module identity', async () => {
    const run = simulationCases?.get(
      'rejects a native candidate that differs from the selected simulated module identity',
    );

    if (!run) return;

    await run();
  });
  test('releases CAS locks at the filename byte boundary without stranding custody', async () => {
    const run = simulationCases?.get('releases CAS locks at the filename byte boundary without stranding custody');

    if (!run) return;

    await run();
  });

  test('closes every owned descriptor after repeated traversal open and create faults', async () => {
    const run = simulationCases?.get('closes every owned descriptor after repeated traversal open and create faults');

    if (!run) return;

    await run();
  });

  test('publishes complete old or new bytes to raw readers through forced copy fallback', async () => {
    const run = simulationCases?.get('publishes complete old or new bytes to raw readers through forced copy fallback');

    if (!run) return;

    await run();
  });

  test('denies a second writer until failed replacement recovery completes', async () => {
    const run = simulationCases?.get('denies a second writer until failed replacement recovery completes');

    if (!run) return;

    await run();
  });

  test('retains original replacement and recovery-probe failures together', async () => {
    const run = simulationCases?.get('retains original replacement and recovery-probe failures together');

    if (!run) return;

    await run();
  });

  test('real Linux FIFO and repeated traversal faults stay prompt and leak-free', async () => {
    const run = simulationCases?.get('real Linux FIFO and repeated traversal faults stay prompt and leak-free');

    if (!run) return;

    await run();
  });

  test('performs descriptor-bound reads, creates, locks, and compare-reserve-replace', async () => {
    const run = simulationCases?.get('performs descriptor-bound reads, creates, locks, and compare-reserve-replace');

    if (!run) return;

    await run();
  });

  test('keeps a same-content replacement after a move error in UNKNOWN custody', async () => {
    const run = simulationCases?.get('keeps a same-content replacement after a move error in UNKNOWN custody');

    if (!run) return;

    await run();
  });

  test('locks an existing payload without changing it and excludes other holders', async () => {
    const run = simulationCases?.get('locks an existing payload without changing it and excludes other holders');

    if (!run) return;

    await run();
  });

  test('rejects unsafe paths, wrong node types, hard links, and bounded-size violations', async () => {
    const run = simulationCases?.get('rejects unsafe paths, wrong node types, hard links, and bounded-size violations');

    if (!run) return;

    await run();
  });

  test('reclaims stale locks and refuses live, invalid, or guarded lock ownership', async () => {
    const run = simulationCases?.get('reclaims stale locks and refuses live, invalid, or guarded lock ownership');

    if (!run) return;

    await run();
  });

  test('keeps stale reclaim guards fail-closed when owner evidence is live, malformed, or mixed', async () => {
    const run = simulationCases?.get(
      'keeps stale reclaim guards fail-closed when owner evidence is live, malformed, or mixed',
    );

    if (!run) return;

    await run();
  });

  test('rejects an unsafe reclaim guard node without changing outside data', async () => {
    const run = simulationCases?.get('rejects an unsafe reclaim guard node without changing outside data');

    if (!run) return;

    await run();
  });

  test('rejects private backup inode substitution without overwriting the target', async () => {
    const run = simulationCases?.get('rejects private backup inode substitution without overwriting the target');

    if (!run) return;

    await run();
  });

  for (const recovery of ['orphan', 'rollback']) {
    test(`preserves original backup when ${recovery} target is substituted after descriptor verification`, async () => {
      const run = simulationCases?.get(
        `preserves original backup when ${recovery} target is substituted after descriptor verification`,
      );

      if (!run) return;

      await run();
    });
  }

  test('copies without reflink using explicit offsets and completes partial writes', async () => {
    const run = simulationCases?.get('copies without reflink using explicit offsets and completes partial writes');

    if (!run) return;

    await run();
  });

  test('cleans only its failed exclusive copies and preserves uncertain foreign or partial targets', async () => {
    const run = simulationCases?.get(
      'cleans only its failed exclusive copies and preserves uncertain foreign or partial targets',
    );

    if (!run) return;

    await run();
  });

  test('recovers orphan backups and restores the original after clone failure', async () => {
    const run = simulationCases?.get('recovers orphan backups and restores the original after clone failure');

    if (!run) return;

    await run();
  });
});
