import { expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { confirmedRunnerOutcome, observeJUnitCases, type MutationJUnitCase } from '../tooling/mutation-evidence.js';
import { validateMutationPerTestRegistration } from '../tooling/mutation-per-test-evidence.ts';
import * as adapter from './helpers/mutation-async-assertion-child.ts';
import * as activation from './helpers/mutation-async-assertion-activation.ts';
import * as coverage from './helpers/mutation-async-assertion-coverage.ts';
import * as bail from './helpers/mutation-async-assertion-bail.ts';
import * as causes from './helpers/mutation-async-assertion-causes.ts';
import * as helpers from './helpers/mutation-async-assertion-helpers.ts';

test.each([
  [
    'module constant consumption keeps opaque capability identity and rejects unrelated activation',
    activation.moduleOwner,
  ],
  ['native CLI activation belongs to the failing child assertion', activation.cli],
  ['generated image activation records only the selected local ID at a failing body', activation.selected],
  [
    'per-test diagnostic capture isolates concurrent bodies, expanded rows and static lifecycle hits',
    coverage.concurrent,
  ],
  [
    'per-test file token can select one expanded row while preserving registration and causal assertions',
    coverage.filter,
  ],
  [
    'per-test filtered failure binds the exact expanded body to coverage, assertion and complete JUnit',
    coverage.failure,
  ],
  ['diagnostic: Bun bail omits unexecuted cases while classifying the first causal assertion', bail.first],
  ['diagnostic: bail keeps the full two-file selection and accepts only a causal partial Killed report', bail.partial],
  ['diagnostic: bail serializes concurrent bodies while zero assertion counts stay unproven', bail.concurrent],
  ['incomplete bail reports with runtime errors or hook failures remain unproven', bail.unproven],
  ['per-test capture accounts for skipped callbacks without rejecting conditional modifier setup', coverage.skipped],
  ['per-test capture binds nested hook registrations to the selected describe ancestry', coverage.ancestry],
  ['per-test capture keeps duplicate hook registrations distinct across concurrent bodies', coverage.duplicates],
  [
    'real Bun capture and JUnit reconcile against synthetic public dry-run inputs without granting runner admission',
    bail.dryRun,
  ],
  ['per-test capture preserves assertion causes and makes settled background work static', bail.settled],
  ['real adapter parses plain TypeScript angle syntax and records the target assertion', causes.syntax],
  ['real adapter records async node assertion failures and keeps unrelated errors unproven', causes.asyncNode],
  ['real adapter preserves direct node assertion evidence when no consumer catches it', causes.direct],
  ['real adapter binds each expanded table row to its own body ID', causes.rows],
  ['real adapter assigns a fresh body ID to every row when one each registrar is reused', causes.reused],
  ['real adapter rejects repeated body IDs from retried executions', causes.retry],
  ['real adapter denies a mutation kill when fast-check wraps the matcher failure', causes.wrapped],
  ['real adapter confirms the original property matcher error without a wrapper assertion', causes.original],
  ['real adapter confirms failure when the shared rejection helper receives fulfillment', helpers.fulfilled],
  [
    'real adapter observes node assert in shared async return helper for undefined and synchronous failures',
    helpers.asyncReturn,
  ],
  ['child health failures never become assertion-confirmed mutation kills', helpers.health],
  ['real adapter keeps a consumed helper assertion unproven across module boundaries', helpers.consumed],
  ['real adapter isolates overlapping helper assertion and runtime failures', helpers.overlap],
] as const)('%s', (_title, verify) => verify());

test.each([
  { label: 'absent', observed: false },
  { label: 'observed-empty', observed: true },
])('per-test capture preserves $label coverage', async ({ observed }) => {
  await adapter.withRoot(
    'vida-mutation-per-test-empty-',
    async (root) => {
      const child = await adapter.script(root, 'empty', {
        capture: true,
        exitCode: 0,
      })`import { test, expect } from 'bun:test';
${observed ? 'globalThis.__stryker__.mutantCoverage={static:{},perTest:{}};' : ''}
test('empty',()=>expect(true).toBe(true));`;

      const capture = await adapter.captured(root, 'empty');

      expect(capture).toEqual({
        schema: 'MutationPerTestCapture/v2',
        describes: [],
        hooks: [],
        registrations: adapter.registrations(child.selectedTest, 1),
        invocations: [
          {
            test_file: child.selectedTest,
            kind: 'body',
            id: 1,
            outcome: 'returned',
            elapsed_ms: adapter.elapsedMatcher,
          },
        ],
        coverage_observed: observed,
        mutant_coverage: { static: {}, perTest: {} },
      });
      expect(adapter.outcome(child).outcome).toBe('passed');
    },
    'Retained empty coverage fixture: ',
  );
});

test.each([
  { label: 'todo', registration: "test.todo('planned');" },
  { label: 'it-todo', registration: "it.todo('planned');" },
  { label: 'skip', registration: "test.skip('planned');" },
  { label: 'skip-if', registration: "test.skipIf(true)('planned');" },
  { label: 'each-skip', registration: "test.each([1,2]).skip('planned %i');" },
])('per-test capture refuses callback-less $label without changing ordinary execution', async ({ registration }) => {
  const root = await adapter.newRoot('vida-mutation-per-test-unsupported-');
  // A successful parent control does not dispose the child's expected UNKNOWN evidence.
  console.error('Retained unsupported per-test fixture: ' + root);

  const body = `import { test, it, expect } from 'bun:test';
test('ordinary',()=>expect(true).toBe(true));
${registration}`;

  const unsupported = await adapter.checkUnsupported(
    root,
    body,
    'unsupported',
    'Mutation per-test capture requires a callback for every test registration.',
  );

  expect(unsupported.events).toEqual([]);
});

test.each([
  { label: 'each', registration: "describe.each([1,2])('suite %i',()=>test('body',()=>expect(true).toBe(true)));" },
  { label: 'skip', registration: "describe.skip('suite',()=>test('body',()=>expect(true).toBe(true)));" },
  { label: 'skip-if', registration: "describe.skipIf(true)('suite',()=>test('body',()=>expect(true).toBe(true)));" },
  { label: 'only', registration: "describe.only('suite',()=>test('body',()=>expect(true).toBe(true)));" },
  {
    label: 'async',
    registration: "describe('suite',async()=>{await Promise.resolve();test('body',()=>expect(true).toBe(true));});",
  },
])('per-test scope capture refuses unsupported describe $label', async ({ label, registration }) => {
  const root = await adapter.newRoot('vida-mutation-per-test-unsupported-describe-');
  console.error('Retained unsupported describe fixture: ' + root);

  const body = `import { describe, test, expect } from 'bun:test';
test('ordinary',()=>expect(true).toBe(true));
${registration}`;

  await adapter.checkUnsupported(
    root,
    body,
    'unsupported-describe',
    'Mutation per-test capture does not support',
    label === 'only' ? 'false' : undefined,
  );

  if (label === 'only') {
    const nativeGuard = await adapter.run(root, body, 'native-only-ci-guard', {
      capture: true,
      ci: 'true',
    });

    expect(nativeGuard.stderr).toContain('.only is disabled in CI environments');
    expect(nativeGuard.events).toEqual([]);
    expect(nativeGuard.bodyEventBytes).toHaveLength(0);
    const nativeCapture = path.join(root, 'adapters-native-only-ci-guard', 'per-test-coverage.json');

    if (existsSync(nativeCapture)) {
      const capture: unknown = JSON.parse(await readFile(nativeCapture, 'utf8'));
      expect(() =>
        validateMutationPerTestRegistration({
          capture,
          junit: nativeGuard.junit,
          bodyEvents: nativeGuard.bodyEventBytes,
          exitCode: nativeGuard.exitCode,
          tests: [nativeGuard.selectedTest.replaceAll('\\', '/')],
        }),
      ).toThrow('Per-test registration probe executed work or has invalid coverage/exit evidence.');
    }

    expect(confirmedRunnerOutcome(nativeGuard.exitCode, 'unproven')).toBe('unknown');
  }
});

test('per-test scope capture stays invalid after an unsupported registration error is caught', async () => {
  const root = await adapter.newRoot('vida-mutation-per-test-caught-scope-');
  console.error('Retained caught unsupported describe fixture: ' + root);

  const child = await adapter.script(root, 'caught-scope', {
    capture: true,
  })`import { describe, test, expect } from 'bun:test';
try { describe.each([1])('unsupported',()=>{}); } catch {}
test('survives catch',()=>expect(true).toBe(true));`;
  // Structured JUnit cases bind the surviving body; console pass lines are
  // not emitted for piped (non-TTY) Bun reporters.

  const caughtCases: MutationJUnitCase[] = [];
  observeJUnitCases(child.junit, [child.selectedTest], (row) => caughtCases.push(row));
  expect(caughtCases).toEqual([
    {
      test_file: child.selectedTest,
      name: `[mutation-body:1] [mutation-file:${Buffer.from(child.selectedTest).toString('base64url')}] survives catch`,
      outcome: 'passed',
    },
    { test_file: child.selectedTest, name: '(unnamed)', outcome: 'failed' },
  ]);
  expect(child.stderr).toContain('Mutation per-test capture does not support describe.each.');
  expect(existsSync(path.join(root, 'adapters-caught-scope', 'per-test-coverage.json'))).toBe(false);
  expect(() => adapter.outcome(child)).toThrow();
  expect(confirmedRunnerOutcome(child.exitCode, 'unproven')).toBe('unknown');
});

test('per-test diagnostic preserves a timed-out pending body without claiming a kill', async () => {
  const root = await adapter.newRoot('vida-mutation-per-test-pending-');
  // An expected timeout is retained evidence, even when this parent control passes.
  console.error('Retained expected-timeout per-test fixture: ' + root);

  const child = await adapter.script(root, 'pending', { capture: true })`
import { test } from 'bun:test';
test('pending',()=>new Promise(()=>undefined),20);`;

  const capture = await adapter.captured(root, 'pending');

  expect(capture).toEqual({
    schema: 'MutationPerTestCapture/v2',
    describes: [],
    hooks: [],
    registrations: adapter.registrations(child.selectedTest, 1),
    invocations: [{ test_file: child.selectedTest, kind: 'body', id: 1, outcome: 'pending', elapsed_ms: 0 }],
    coverage_observed: false,
    mutant_coverage: { static: {}, perTest: {} },
  });
  expect(confirmedRunnerOutcome(child.exitCode, 'unproven')).toBe('unknown');
});

test.each(['null', '{static:{bad:NaN},perTest:{}}', '{static:{},perTest:{foreign:{"1":1}}}'])(
  'per-test diagnostic rejects malformed or foreign coverage %s',
  async (map) => {
    await adapter.withRoot(
      'vida-mutation-per-test-invalid-',
      async (root) => {
        const child = await adapter.script(root, 'invalid', { capture: true })`
import { test, expect } from 'bun:test';
test('invalid map',()=>{globalThis.__stryker__.mutantCoverage=${map};expect(true).toBe(true);});`;

        expect(existsSync(path.join(root, 'adapters-invalid', 'per-test-coverage.json'))).toBe(false);
        expect(confirmedRunnerOutcome(child.exitCode, 'unproven')).toBe('unknown');
      },
      'Retained malformed per-test fixture: ',
    );
  },
);

test.each(['sync', 'async'] as const)(
  'real adapter keeps a consumed %s assertion error unproven when later thrown by the body',
  async (mode) => {
    await adapter.withRoot('vida-mutation-consumed-assertion-', async (root) => {
      const assertion = `let saved: unknown; const failingAssertion = () => { try { assert.equal(1, 2); } catch (error) { saved = error; throw error; } };`;

      const consumed =
        mode === 'sync'
          ? `expect(failingAssertion).toThrow();`
          : `try { failingAssertion(); } catch {} await expect(Promise.reject(saved)).rejects.toThrow();`;

      const child = await adapter.script(
        root,
        mode,
      )`import assert from 'node:assert/strict';\nimport { test, expect } from 'bun:test';\ntest('consumed assertion then body error', async () => { ${assertion} ${consumed} throw saved; });\n`;

      adapter.expectConsumed(child);
    });
  },
);

test.each(['sync', 'async'] as const)(
  'real adapter clears a consumed node assert %s callback failure before a later body throw',
  async (mode) => {
    await adapter.withRoot('vida-mutation-consumed-node-assert-', async (root) => {
      const failing =
        mode === 'sync'
          ? `const fail = () => { try { assert.equal(1, 2); } catch (error) { saved = error; throw error; } }; assert.throws(fail);`
          : `const fail = async () => { try { assert.equal(1, 2); } catch (error) { saved = error; throw error; } }; await assert.rejects(fail);`;

      const child = await adapter.script(
        root,
        `node-${mode}`,
      )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('consumed node assertion then body error', async () => { let saved: unknown; ${failing} throw saved; });\n`;

      adapter.expectConsumed(child, false);
    });
  },
);

test.each(['sync', 'async'] as const)('real adapter confirms an escaping %s callback matcher failure', async (mode) => {
  await adapter.withRoot('vida-mutation-escaping-matcher-', async (root) => {
    const assertion =
      mode === 'sync'
        ? `expect(() => assert.equal(1, 2)).toThrow('different expected error');`
        : `await expect(Promise.reject(new Error('actual error'))).rejects.toThrow('different expected error');`;

    const child = await adapter.script(
      root,
      mode,
    )`import assert from 'node:assert/strict';\nimport { test, expect } from 'bun:test';\ntest('escaping callback matcher', async () => { ${assertion} });\n`;

    adapter.expectConfirmed(child, 'bun-expect');
  });
});

test.each(['false', 'runtime', 'skipped', 'interrupted'] as const)(
  'real adapter denies property %s outcomes without an escaping matcher',
  async (mode) => {
    await adapter.withRoot('vida-mutation-property-control-', async (root) => {
      const fastCheck = import.meta.resolve('fast-check');
      const propertyHelper = fileURLToPath(new URL('./helpers/assert-property.ts', import.meta.url));

      const predicate =
        mode === 'false'
          ? 'expect(value).toBe(1); return false;'
          : mode === 'runtime'
            ? "expect(value).toBe(1); throw new Error('property runtime failure');"
            : mode === 'skipped'
              ? 'fc.pre(false);'
              : "throw new Error('interrupted predicate must not execute');";

      const bounds =
        mode === 'skipped' ? ', maxSkipsPerRun: 0' : mode === 'interrupted' ? ', interruptAfterTimeLimit: 0' : '';

      const control = await adapter.script(
        root,
        mode,
      )`import { test, expect } from 'bun:test';\nimport fc from ${JSON.stringify(fastCheck)};\nimport { assertProperty } from ${JSON.stringify(propertyHelper)};\ntest('unconfirmed property ${mode}', () => { assertProperty(fc.property(fc.constant(1), value => { ${predicate} }), { numRuns: 1, seed: 20261010 ${bounds} }); });\n`;

      expect(control.events).toMatchObject([adapter.bodyCause(1, null, false)]);
      expect(control.events).toHaveLength(1);

      if (mode === 'interrupted') {
        expect(control.stderr).toContain('"interrupted":true');
        expect(control.stderr).toContain('"runs":0');
      }

      if (mode === 'skipped') {
        expect(control.stderr).toContain('Property check did not complete:');
        expect(control.stderr).toContain('"skips":1');
      }

      adapter.expectUnproven(control);
    });
  },
);

// Four serial adapter children each have a 2 s custody limit; keep one explicit bounded exception.
test('real adapter attributes the maintained synchronous return helper through imported node assert', async () => {
  await adapter.withRoot(
    'vida-mutation-sync-returned-helper-',
    async (root) => {
      const imported = JSON.stringify(await adapter.copyHelper(root, 'expect-rejection.ts'));

      const passing = await adapter.script(root, 'sync-return-pass', {
        exitCode: 0,
      })`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\nimport { expectReturned } from ${imported};\ntest('ordinary return is preserved', () => { assert.equal(expectReturned(() => 42), 42); });\ntest('undefined return is preserved', () => { assert.equal(expectReturned(() => undefined), undefined); });\n`;

      expect(passing.events).toEqual([]);
      expect(adapter.outcome(passing)).toMatchObject({
        tests: 2,
        failures: 0,
        errors: 0,
        outcome: 'passed',
      });

      const thrownUndefined = await adapter.script(
        root,
        'sync-return-undefined',
      )`import { test } from 'bun:test';\nimport { expectReturned } from ${imported};\ntest('throwing undefined is an assertion failure', () => { let caught: unknown; try { expectReturned(() => { throw undefined; }); } catch (error) { caught = error; } if (!(caught instanceof Error) || caught.name !== 'AssertionError' || !('actual' in caught) || caught.actual !== undefined) throw new Error('throw undefined did not preserve the node assertion actual'); process.stderr.write("VIDA_SYNC_THROW_UNDEFINED_ACTUAL_OK" + String.fromCharCode(10)); throw caught; });\n`;

      expect(thrownUndefined.stderr).toContain('VIDA_SYNC_THROW_UNDEFINED_ACTUAL_OK');
      expect(thrownUndefined.events).toEqual([
        adapter.expectedBody(thrownUndefined.selectedTest, 1, 'node-assert', true),
      ]);

      const thrownOutcome = adapter.outcome(thrownUndefined);

      expect(thrownOutcome).toMatchObject({ assertions: 0, failures: 1, errors: 0, outcome: 'killed' });
      expect(confirmedRunnerOutcome(thrownUndefined.exitCode, thrownOutcome.outcome)).toBe('killed');

      const invalidArgument = await adapter.script(
        root,
        'sync-return-invalid-assert-argument',
      )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('native assert argument error is not an assertion kill', () => { let caught: unknown; try { assert.doesNotThrow(null as never); } catch (error) { caught = error; } if (!(caught instanceof TypeError)) throw new Error('invalid doesNotThrow argument did not produce a TypeError'); process.stderr.write("VIDA_NATIVE_ASSERT_ARGUMENT_TYPEERROR" + String.fromCharCode(10)); throw caught; });\n`;

      expect(invalidArgument.stderr).toContain('VIDA_NATIVE_ASSERT_ARGUMENT_TYPEERROR');
      expect(invalidArgument.events).toMatchObject([adapter.bodyCause(1, 'node-assert', true)]);
      adapter.expectUnproven(invalidArgument);

      const unrelatedRuntime = await adapter.script(
        root,
        'sync-return-unrelated-runtime',
      )`import assert from 'node:assert/strict';\nimport { test } from 'bun:test';\ntest('runtime error after successful assertion is unrelated', () => { assert.equal(1, 1); throw new Error('runtime failure'); });\n`;

      expect(unrelatedRuntime.events).toEqual([adapter.expectedBody(unrelatedRuntime.selectedTest, 1, null, false)]);
      adapter.expectUnproven(unrelatedRuntime);
    },
    'VIDA_SYNC_NODE_PILOT_RETAINED:',
  );
}, 15_000);
