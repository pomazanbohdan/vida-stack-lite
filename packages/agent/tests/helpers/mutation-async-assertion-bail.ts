import { expect } from 'bun:test';
import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { confirmedRunnerOutcome, junitOutcome, type MutationJUnitCase } from '../../tooling/mutation-evidence.js';
import { readMutationPerTestCapture, validateMutationPerTestJoin } from '../../tooling/mutation-per-test-evidence.ts';
import * as adapter from './mutation-async-assertion-child.ts';

export const first = adapter.scenario(
  'vida-mutation-bail-diagnostic-',
  async (root) => {
    const selected = 'tests/child-bail-diagnostic.test.ts';
    const laterBody = path.join(root, 'later-body-ran');
    const registered = path.join(root, 'all-cases-registered');

    const child = await adapter.script(root, 'bail-diagnostic', { bail: true })`import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test('first causal failure', () => expect(1).toBe(2));
test('later registered case', () => writeFileSync(${JSON.stringify(laterBody)}, 'ran'));
writeFileSync(${JSON.stringify(registered)}, 'registered');
`;

    const cases: MutationJUnitCase[] = [];
    const outcome = junitOutcome(child.junit, [selected], [], child.events, (row) => cases.push(row));
    expect(outcome).toMatchObject({ tests: 1, failures: 1, skipped: 0, outcome: 'killed' });
    expect(cases).toHaveLength(1);
    expect(cases.filter((row) => row.outcome === 'skipped')).toHaveLength(0);
    adapter.expectConfirmed(child, 'bun-expect', false);
    expect(existsSync(laterBody)).toBe(false);
    expect(existsSync(registered)).toBe(true);
  },
  'Retained expected-Bun-bail diagnostic fixture: ',
);

export const partial = adapter.scenario(
  'vida-mutation-bail-multifile-',
  async (root) => {
    const firstLoaded = path.join(root, 'first-file-loaded');
    const sameFileLaterBody = path.join(root, 'same-file-later-body-ran');
    const secondFileLoaded = path.join(root, 'second-file-loaded');
    const secondFileBody = path.join(root, 'second-file-body-ran');

    const passingFirstFile = `import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test('first causal assertion', () => expect(1).toBe(1));
test('later same-file body', () => writeFileSync(${JSON.stringify(sameFileLaterBody)}, 'ran'));
writeFileSync(${JSON.stringify(firstLoaded)}, 'loaded');
`;

    const failingFirstFile = passingFirstFile.replace('expect(1).toBe(1)', 'expect(1).toBe(2)');
    expect(failingFirstFile).not.toBe(passingFirstFile);

    const secondFile = `import { test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test('later selected file body', () => writeFileSync(${JSON.stringify(secondFileBody)}, 'ran'));
writeFileSync(${JSON.stringify(secondFileLoaded)}, 'loaded');
`;

    const markers = [firstLoaded, sameFileLaterBody, secondFileLoaded, secondFileBody];
    const additionalFiles = [{ suffix: 'bail-multifile-later', body: secondFile }];

    const baseline = await adapter.run(root, passingFirstFile, 'bail-multifile', {
      additionalFiles,
      exitCode: 0,
    });

    expect(baseline.selectedTests).toEqual([
      'tests/child-bail-multifile.test.ts',
      'tests/child-bail-multifile-later.test.ts',
    ]);
    expect(baseline.events).toEqual([]);
    expect(junitOutcome(baseline.junit, baseline.selectedTests, [], baseline.events)).toMatchObject({
      tests: 3,
      failures: 0,
      errors: 0,
      skipped: 0,
      outcome: 'passed',
    });

    for (const marker of markers) expect(existsSync(marker)).toBe(true);

    await Promise.all(markers.map((marker) => rm(marker, { force: true })));

    const bailed = await adapter.run(root, failingFirstFile, 'bail-multifile', {
      additionalFiles,
      bail: true,
    });

    expect(bailed.selectedTests).toEqual(baseline.selectedTests);
    expect(existsSync(firstLoaded)).toBe(true);
    expect(existsSync(sameFileLaterBody)).toBe(false);
    expect(existsSync(secondFileLoaded)).toBe(false);
    expect(existsSync(secondFileBody)).toBe(false);

    const cases: MutationJUnitCase[] = [];

    const incompleteKilled = junitOutcome(
      bailed.junit,
      bailed.selectedTests,
      [],
      bailed.events,
      (row) => cases.push(row),
      true,
    );

    expect(incompleteKilled).toMatchObject({ tests: 1, failures: 1, errors: 0, skipped: 0, outcome: 'killed' });
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ test_file: bailed.selectedTests[0], outcome: 'failed' });
    expect(bailed.events).toEqual([adapter.expectedBody(bailed.selectedTests[0]!, 1, 'bun-expect', true)]);
    expect(confirmedRunnerOutcome(bailed.exitCode, incompleteKilled.outcome)).toBe('killed');
    expect(() => junitOutcome(bailed.junit, bailed.selectedTests, [], bailed.events)).toThrow(
      'JUnit suite files do not match the selected test files.',
    );
    expect(junitOutcome(bailed.junit, bailed.selectedTests, [], [], undefined, true).outcome).toBe('unproven');

    const partialPass = await adapter.run(root, passingFirstFile, 'bail-multifile', { exitCode: 0 });
    expect(
      junitOutcome(partialPass.junit, bailed.selectedTests, [], partialPass.events, undefined, true),
    ).toMatchObject({ errors: 0, failures: 0, outcome: 'unproven' });
  },
  'Retained expected multi-file Bun-bail diagnostic fixture: ',
);

export const concurrent = adapter.scenario(
  'vida-mutation-bail-concurrent-slot-',
  async (root) => {
    const secondStarted = path.join(root, 'second-concurrent-body-started');
    const secondSettled = path.join(root, 'second-concurrent-body-settled');

    const child = await adapter.script(root, 'bail-concurrent-slot', {
      bail: true,
      maxConcurrency: 1,
    })`import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
test.concurrent('first causal failure', async () => {
  await Promise.resolve();
  expect(1).toBe(2);
});
test.concurrent('second queued body', async () => {
  writeFileSync(${JSON.stringify(secondStarted)}, 'started');
  await new Promise((resolve) => setTimeout(resolve, 25));
  writeFileSync(${JSON.stringify(secondSettled)}, 'settled');
});
`;

    const cases: MutationJUnitCase[] = [];
    const outcome = adapter.outcome(child, (row) => cases.push(row));
    expect(outcome).toMatchObject({ tests: 1, assertions: 0, failures: 1, errors: 0, skipped: 0, outcome: 'unproven' });
    expect(cases).toHaveLength(1);
    expect(child.events).toMatchObject([adapter.bodyCause(1, 'bun-expect', true)]);
    expect(existsSync(secondStarted)).toBe(false);
    expect(existsSync(secondSettled)).toBe(false);
  },
  'Retained expected concurrent-slot Bun-bail diagnostic fixture: ',
);

export const unproven = adapter.scenario(
  'vida-mutation-bail-negative-controls-',
  async (root) => {
    const selected = 'tests/child-bail-runtime-error.test.ts';

    const later = `import { test } from 'bun:test';
test('later file body', () => {});
`;

    const runtimeError = await adapter.script(root, 'bail-runtime-error', {
      additionalFiles: [{ suffix: 'bail-runtime-error-later', body: later }],
      bail: true,
    })`import { test } from 'bun:test';
test('runtime error', () => { throw new Error('runtime failure'); });
`;

    expect(runtimeError.selectedTests).toContain(selected);
    expect(() =>
      junitOutcome(runtimeError.junit, runtimeError.selectedTests, [], runtimeError.events, undefined, true),
    ).toThrow('JUnit failure is not proven to be a Bun assertion failure.');

    const hookFailure = await adapter.script(root, 'bail-hook-error', {
      additionalFiles: [{ suffix: 'bail-hook-error-later', body: later }],
      bail: true,
    })`import { beforeEach, test } from 'bun:test';
beforeEach(() => { throw new Error('hook failure'); });
test('body blocked by hook', () => {});
`;

    const hookFile = hookFailure.selectedTest;
    expect(hookFailure.events).toContainEqual({
      schema: 'MutationBodyEvent/v1',
      test_file: hookFile,
      kind: 'hook',
      hook: 'beforeEach',
      error_observed: true,
    });
    expect(() =>
      junitOutcome(hookFailure.junit, hookFailure.selectedTests, [hookFile], hookFailure.events, undefined, true),
    ).toThrow('JUnit failure is not proven to be a Bun assertion failure.');
    expect(hookFailure.events.some((event) => event.kind === 'body')).toBe(false);
  },
  'Retained expected incomplete-bail negative-control fixture: ',
);

export const dryRun = adapter.scenario(
  'vida-mutation-per-test-parent-',
  async (root) => {
    const file = 'tests/child-parent.test.ts';
    const token = Buffer.from(file).toString('base64url');

    const child = await adapter.script(root, 'parent', {
      capture: true,
      exitCode: 0,
      pattern: `\\[mutation-body:1\\] \\[mutation-file:${token}\\] `,
    })`import { test, expect } from 'bun:test';
const ns=globalThis.__stryker__;ns.mutantCoverage={static:{'0':1},perTest:{}};
test.each([1,2])('row %i',value=>{ns.mutantCoverage.perTest[ns.currentTestId]={'0':1};expect(value).toBeGreaterThan(0);});`;

    const capture: unknown = await adapter.captured(root, 'parent');

    const binding = {
      run_id: '00000000-0000-4000-8000-000000000001',
      partition: 'fixture-only',
      input_fingerprint: 'a'.repeat(64),
      source_fingerprint: 'b'.repeat(64),
      test_fingerprint: 'c'.repeat(64),
      tool_fingerprint: 'd'.repeat(64),
      partition_sources: [{ path: 'src/fixture.ts', sha256: 'e'.repeat(64) }],
    };

    const planned = {
      describes: [],
      hooks: [],
      registrations: adapter.registrations(file, 2),
    };
    // Public-map metadata is a fixture, not an observed Stryker run or native custody proof.

    const dryRun = {
      schema: 'MutationMapDryRun/v1',
      binding,
      confirmed_status: 'unconfirmed',
      result: {
        status: 'complete',
        tests: [1, 2].map((id) => ({
          id: 'engine-' + id,
          name: `[mutation-body:${id}] [mutation-file:${token}] row ${id}`,
          status: id === 1 ? 0 : 2,
          timeSpentMs: 1,
          fileName: file,
        })),
        mutantCoverage: { static: { '0': 1 }, perTest: { [`${file}#body:1`]: { '0': 1 } } },
      },
    };

    const result = validateMutationPerTestJoin({
      capture,
      dryRun,
      junit: child.junit,
      bodyEvents: child.bodyEventBytes,
      exitCode: child.exitCode,
      expected: {
        root,
        binding,
        tests: [file],
        planned,
        localIds: new Map([
          ['0', 'e'.repeat(64)],
          ['1', 'f'.repeat(64)],
        ]),
      },
    });

    expect(result).toMatchObject({
      qualification: 'diagnostic-only',
      origin_qualified: false,
      filtered_runner_qualified: false,
      body_mutants: [{ body: `${file}#body:1`, mutants: ['e'.repeat(64)] }],
      static_mutants: ['e'.repeat(64)],
      uncovered_mutants: ['f'.repeat(64)],
    });
  },
  'Retained per-test parent fixture: ',
);

export const settled = adapter.scenario(
  'vida-mutation-per-test-cause-',
  async (root) => {
    const child = await adapter.script(root, 'cause', { capture: true })`
import { test, expect } from 'bun:test';
const ns=globalThis.__stryker__;
let release;
const detached=new Promise(resolve=>{release=resolve;});
function hit(id) { const c=ns.mutantCoverage??={static:{},perTest:{}};const m=ns.currentTestId?c.perTest[ns.currentTestId]??={}:c.static;m[id]=(m[id]??0)+1; }
test('first',()=>{detached.then(()=>hit('detached'));hit('first');expect(true).toBe(true);});
test('second',async()=>{release();await detached;hit('second');expect(1).toBe(2);});`;

    const capture = readMutationPerTestCapture(await adapter.captured(root, 'cause'));

    expect(capture.mutant_coverage.static).toEqual({ detached: 1 });
    expect(capture.mutant_coverage.perTest).toEqual({
      [`${child.selectedTest}#body:1`]: { first: 1 },
      [`${child.selectedTest}#body:2`]: { second: 1 },
    });
    expect(capture.invocations.map((entry) => entry.outcome)).toEqual(['returned', 'threw']);
    expect(confirmedRunnerOutcome(child.exitCode, adapter.outcome(child).outcome)).toBe('killed');
  },
  'Retained per-test causal fixture: ',
);
