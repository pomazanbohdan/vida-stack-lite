import { describe, expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { isLinuxHost } from '../tooling/admission-gate-fixture.js';
import { loadSimulationCases } from './helpers/safe-repository-linux-simulation-suite.ts';

const isolated = process.env.LINUX_SIMULATION_ISOLATED === '1';
const underStryker = process.env.STRYKER_MUTATOR_WORKER !== undefined;
const active = isLinuxHost() && (isolated || underStryker);
const simulationCases = await loadSimulationCases(active);

const caseNames = [
  'rejects a native candidate that differs from the selected simulated module identity',
  'releases CAS locks at the filename byte boundary without stranding custody',
  'closes every owned descriptor after repeated traversal open and create faults',
  'publishes complete old or new bytes to raw readers through forced copy fallback',
  'denies a second writer until failed replacement recovery completes',
  'retains original replacement and recovery-probe failures together',
  'real Linux FIFO and repeated traversal faults stay prompt and leak-free',
  'performs descriptor-bound reads, creates, locks, and compare-reserve-replace',
  'releases the source parent when the destination parent fails after probing',
  'keeps a same-content replacement after a move error in UNKNOWN custody',
  'locks an existing payload without changing it and excludes other holders',
  'rejects unsafe paths, wrong node types, hard links, and bounded-size violations',
  'reclaims stale locks and refuses live, invalid, or guarded lock ownership',
  'keeps stale reclaim guards fail-closed when owner evidence is live, malformed, or mixed',
  'rejects an unsafe reclaim guard node without changing outside data',
  'rejects private backup inode substitution without overwriting the target',
  'preserves original backup when orphan target is substituted after descriptor verification',
  'preserves original backup when rollback target is substituted after descriptor verification',
  'copies without reflink using explicit offsets and completes partial writes',
  'cleans only its failed exclusive copies and preserves uncertain foreign or partial targets',
  'recovers orphan backups and restores the original after clone failure',
];

if (active && (simulationCases?.size !== caseNames.length || new Set(caseNames).size !== caseNames.length))
  throw new Error('Linux simulation case count differs from the registered suite');

test('runs Linux descriptor simulation in an isolated Bun process', async () => {
  if (isolated || underStryker) return;

  const { requireSafeRepositoryAccess, safeRepositoryProviderAvailable } =
    await import('../src/config/safe-repository-access.ts');

  if (!safeRepositoryProviderAvailable) {
    expect(() => requireSafeRepositoryAccess(process.cwd())).toThrow(/provider is not available/);

    return;
  }

  const access = requireSafeRepositoryAccess(process.cwd());
  expect(access.platform).toBe(process.platform);
  expect(access.provider).toBe(isLinuxHost() ? 'linux-proc-fd' : 'fs-safe-windows');

  if (!isLinuxHost()) return;

  const child = spawnSync(process.execPath, ['test', 'tests/safe-repository-linux-simulation.test.ts'], {
    cwd: process.cwd(),
    env: { ...process.env, LINUX_SIMULATION_ISOLATED: '1' },
    encoding: 'utf8',
    timeout: 120_000,
  });

  const output = `${child.stdout ?? ''}\n${child.stderr ?? ''}`;
  expect(child.error).toBeUndefined();
  expect(child.signal).toBe(null);
  expect(child.status, output).toBe(0);
  expect(output).toContain('BUN_TEST_SUITE_COMPLETE:Linux descriptor-bound safe repository simulation');
}, 180_000);

describe('Linux descriptor-bound safe repository simulation', () => {
  for (const name of caseNames) {
    test(name, async () => {
      if (!active) return;
      const run = simulationCases?.get(name);

      if (!run) throw new Error('Missing Linux simulation: ' + name);
      await run();
    });
  }
});
