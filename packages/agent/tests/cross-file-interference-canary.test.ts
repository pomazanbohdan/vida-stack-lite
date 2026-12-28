// Cross-file interference canary (PARITY-TRACE-INTERFERENCE.md §5 option 1):
// pins the gate-runner isolation boundary that keeps the rebind family and its
// shared module/native-state neighbors out of the shared gate process, and the
// ordered polluter-first canary pair that detects the class if it ever
// reproduces. Structural and fast; the pair detector itself runs in the
// repair gate (tooling/gate-isolation.ts).
import assert from 'node:assert/strict';
import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import {
  interferenceCanaryPair,
  isolationPlan,
  phaseTestFiles,
  rebindIsolationFamily,
  targetedIsolationPlan,
} from '../tooling/gate-isolation.js';

const gatePhases = ['test:pinned', 'test:repair:pinned'] as const;

function gateScripts() {
  const manifest: unknown = Bun.JSONC.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

  if (!isRecord(manifest) || !isRecord(manifest.scripts)) throw new Error('Malformed package manifest scripts.');

  return manifest.scripts;
}

const scripts = gateScripts();

function gatePlan(phase: (typeof gatePhases)[number]) {
  const script = scripts[phase];

  if (!isStringValue(script)) throw new Error('Missing gate script ' + phase);
  const files = phaseTestFiles(script);

  return { phase, script, files, plan: isolationPlan(files) };
}

const [pinned, repair] = [gatePlan(gatePhases[0]), gatePlan(gatePhases[1])] as const;
const gates = [pinned, repair];

test('gate phase scripts route the rebind family through the isolation runner', () => {
  const live = 'tests/windows-live-attestation.test.ts';
  const metadata = 'tests/windows-readonly-metadata.test.ts';
  const cli = 'tests/repair-cli-behavior.test.ts';
  const host = 'tests/host-state-cas-contract.test.ts';
  assert.deepEqual(targetedIsolationPlan([host, cli]), [
    { kind: 'isolated-file', files: [cli] },
    { kind: 'shared-pool', files: [host] },
  ]);

  assert.deepEqual(targetedIsolationPlan([live, metadata]), [
    { kind: 'isolated-file', files: [live] },
    { kind: 'shared-pool', files: [metadata] },
  ]);

  for (const { phase, script, files, plan } of gates) {
    assert.ok(
      script.includes('tooling/gate-isolation.ts'),
      `${phase} must run through the gate-runner isolation boundary`,
    );

    assert.ok(files.length > 0, `${phase} must list its test files`);

    const isolated = new Set(plan.filter((group) => group.kind !== 'shared-pool').flatMap((group) => group.files));

    for (const file of files) {
      if (!rebindIsolationFamily.includes(file)) continue;

      assert.ok(
        isolated.has(file),
        `${phase}: ${file} shares the gate pool with the rebind family; the interference class can reproduce`,
      );
    }
  }
});

test('the ordered interference canary pair is registered polluter-first for the repair gate', () => {
  const repairPairs = repair.plan.filter((group) => group.kind === 'canary-pair');

  assert.equal(repairPairs.length, 1, 'the repair gate must register one ordered interference canary pair');

  const pair = repairPairs[0];

  assert.ok(pair, 'the repair gate canary pair must exist');
  const reverse = [...interferenceCanaryPair].reverse().map((file) => './' + file);
  assert.deepEqual(targetedIsolationPlan(reverse), [pair]);
  assert.equal(targetedIsolationPlan(reverse.slice(1)), undefined);
  const neighbor = 'tests/first-profile-operation.test.ts';

  for (const member of interferenceCanaryPair) {
    assert.deepEqual(targetedIsolationPlan([neighbor, member]), [
      { kind: 'isolated-file', files: [member] },
      { kind: 'shared-pool', files: [neighbor] },
    ]);
    assert.throws(() => isolationPlan([neighbor, member]), /listed as a whole/);
  }

  assert.equal(targetedIsolationPlan([...reverse, '-t', 'profile']), undefined);
  assert.equal(targetedIsolationPlan([...reverse, '--randomize']), undefined);
  assert.deepEqual(
    [...pair.files],
    [...interferenceCanaryPair],
    'the canary pair must run the rebind polluter before the delivery file',
  );
  assert.equal(
    pinned.plan.filter((group) => group.kind === 'canary-pair').length,
    0,
    'the pinned gate must not register a pair its file list does not carry',
  );
});

test('isolation groups run every gate file exactly once', () => {
  for (const { phase, files, plan } of gates) {
    const planned: string[] = plan.flatMap((group) => [...group.files]);

    assert.deepEqual([...planned].sort(), [...files].sort(), `${phase}: groups must cover the gate list exactly`);
    assert.equal(new Set(planned).size, planned.length, `${phase}: no file may run in two groups`);
  }
});

test('the shared pool stays one canonical process and isolated files run alone', () => {
  for (const { phase, plan } of gates) {
    const pools = plan.filter((group) => group.kind === 'shared-pool');

    assert.equal(pools.length, 1, `${phase} must keep exactly one shared-process pool`);

    const pool = pools[0];

    assert.ok(pool, `${phase} shared pool must exist`);
    assert.ok(pool.files.length > 0, `${phase} shared pool must not be empty`);

    for (const group of plan.filter((entry) => entry.kind === 'isolated-file'))
      assert.equal(group.files.length, 1, `${phase}: an isolated group must run exactly one file alone`);
  }
});
