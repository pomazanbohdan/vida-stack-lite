import { expect } from 'bun:test';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { confirmedRunnerOutcome, type MutationJUnitCase } from '../../tooling/mutation-evidence.js';
import { requireSynchronousChildSuccess } from './synchronous-child-outcome.ts';
import * as adapter from './mutation-async-assertion-child.ts';

export const fulfilled = adapter.scenario('vida-mutation-rejection-helper-', async (root) => {
  const copiedHelperPath = await adapter.copyHelper(root, 'expect-rejection.ts');

  const child = await adapter.script(
    root,
    'helper',
  )`import { test } from 'bun:test';\nimport { expectRejection } from ${JSON.stringify(copiedHelperPath)};\ntest('fulfilled operation fails the helper assertion', async () => { await expectRejection(Promise.resolve('unexpected fulfillment')); });\n`;

  adapter.expectConfirmed(child, 'bun-expect', false);
});

export const asyncReturn = adapter.scenario(
  'vida-mutation-async-returned-helper-',
  async (root) => {
    const copiedHelperPath = await adapter.copyHelper(root, 'expect-rejection.ts');

    const child = await adapter.script(
      root,
      'async-returned-helper',
    )`import { test } from 'bun:test';\nimport { expectAsyncReturned } from ${JSON.stringify(copiedHelperPath)};\ntest('fulfilled undefined is returned', async () => { const value = await expectAsyncReturned(async () => undefined); if (value !== undefined) throw new Error('undefined fulfillment was not preserved'); });\ntest('rejected undefined fails the success helper', async () => { await expectAsyncReturned(async () => { throw undefined; }); });\ntest('synchronous TypeError fails the success helper', async () => { await expectAsyncReturned(() => { throw new TypeError('optional result failed before returning a promise'); }); });\n`;

    expect(child.events).toEqual([
      adapter.expectedBody(child.selectedTest, 2, 'node-assert', true),
      adapter.expectedBody(child.selectedTest, 3, 'node-assert', true),
    ]);

    const cases: MutationJUnitCase[] = [];
    const outcome = adapter.outcome(child, (row) => cases.push(row));
    expect(outcome).toMatchObject({ tests: 3, assertions: 0, failures: 2, errors: 0, skipped: 0, outcome: 'killed' });
    expect(cases).toEqual([
      adapter.junitCase(child.selectedTest, '[mutation-body:1] fulfilled undefined is returned', 'passed'),
      adapter.junitCase(child.selectedTest, '[mutation-body:2] rejected undefined fails the success helper', 'failed'),
      adapter.junitCase(
        child.selectedTest,
        '[mutation-body:3] synchronous TypeError fails the success helper',
        'failed',
      ),
    ]);
    expect(confirmedRunnerOutcome(child.exitCode, outcome.outcome)).toBe('killed');
  },
  'Retained failed async-return helper attribution: ',
);

export const health = adapter.scenario('vida-mutation-child-health-', async (root) => {
  const helperPath = await adapter.copyHelper(root, 'synchronous-child-outcome.ts');

  const cases = [
    { status: 1, signal: null, stdout: 'COMPLETE', stderr: '' },
    { status: null, signal: 'SIGKILL', stdout: 'COMPLETE', stderr: '' },
    { status: null, signal: null, error: { code: 'ETIMEDOUT' }, stdout: '', stderr: '' },
    { status: 0, signal: null, stdout: '', stderr: '' },
    { status: 0, signal: null, error: null, stdout: 'COMPLETE', stderr: '' },
    { status: 0, stdout: 'COMPLETE', stderr: '' },
    { status: 0, signal: '', stdout: 'COMPLETE', stderr: '' },
  ];

  const child = await adapter.run(
    root,
    `import { test } from 'bun:test';\nimport { requireSynchronousChildSuccess } from ${JSON.stringify(helperPath)};\n${cases.map((result, index) => `test('child health ${index}', () => requireSynchronousChildSuccess(${JSON.stringify(result)}, 'COMPLETE'));`).join('\n')}\n`,
    'child-health',
  );

  expect(child.exitCode).toBe(1);
  expect(child.events).toHaveLength(cases.length);

  for (const event of child.events)
    expect(event).toMatchObject({ kind: 'body', assertion_cause: false, assertion_source: null });
  adapter.expectUnproven(child);
  requireSynchronousChildSuccess({ status: 0, signal: null, stdout: 'COMPLETE', stderr: '' }, 'COMPLETE');
});

export const consumed = adapter.scenario('vida-mutation-helper-consumed-', async (root) => {
  const helperPath = path.join(root, 'tests', 'helpers', 'consumed.ts');
  await mkdir(path.dirname(helperPath), { recursive: true });
  await writeFile(
    helperPath,
    `import { expect } from 'bun:test';\nexport function consumedFailure() { let saved: unknown; expect(() => { try { expect(1).toBe(2); } catch (error) { saved = error; throw error; } }).toThrow(); return saved; }\n`,
  );

  const child = await adapter.script(
    root,
    'helper-consumed',
  )`import { test } from 'bun:test';\nimport { consumedFailure } from ${JSON.stringify(helperPath)};\ntest('consumed helper failure', async () => { await Promise.resolve(); throw consumedFailure(); });\n`;

  adapter.expectConsumed(child);
});

export const overlap = adapter.scenario('vida-mutation-helper-overlap-', async (root) => {
  const helperPath = await adapter.copyHelper(root, 'expect-rejection.ts');

  const child = await adapter.script(
    root,
    'helper-overlap',
  )`import { test } from 'bun:test';\nimport { expectRejection } from ${JSON.stringify(helperPath)};\nlet arrived = 0; let release: () => void; const joined = new Promise<void>(resolve => { release = resolve; }); function rendezvous() { if (++arrived === 2) release(); return joined; }\ntest.concurrent('helper assertion', async () => { await rendezvous(); await expectRejection(Promise.resolve('fulfilled')); });\ntest.concurrent('runtime failure', async () => { await rendezvous(); throw new Error('unrelated runtime failure'); });\n`;

  expect(child.events).toHaveLength(2);

  for (const expected of [adapter.bodyCause(1, 'bun-expect', true), adapter.bodyCause(2, null, false)]) {
    const event = child.events.find((entry) => entry.kind === 'body' && entry.body_id === expected.body_id);
    expect(event).toMatchObject({ ...expected, test_file: child.selectedTest });
  }

  adapter.expectUnproven(child);
});
