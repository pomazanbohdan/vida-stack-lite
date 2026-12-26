import { expect } from 'bun:test';
import {
  confirmedRunnerOutcome,
  junitOutcome,
  parseMutationBodyEvents,
  type MutationJUnitCase,
} from '../../tooling/mutation-evidence.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { readMutationPerTestCapture } from '../../tooling/mutation-per-test-evidence.ts';
import { isNumberValue } from '../../src/contracts/predicate-primitives.ts';
import * as adapter from './mutation-async-assertion-child.ts';

const successfulCapture = { capture: true, exitCode: 0 } as const;

const perTestSubject = `
import { test, expect, beforeEach, afterAll } from 'bun:test';
const ns = globalThis.__stryker__;
function hit(id) {
  const coverage=ns.mutantCoverage??={static:{},perTest:{}};
  const map=ns.currentTestId ? coverage.perTest[ns.currentTestId]??={} : coverage.static;
  map[id]=(map[id]??0)+1;
}
hit('module');
beforeEach(()=>hit('before-each'));
afterAll(()=>hit('after-all'));
let releaseFirst,releaseSecond;
const first=new Promise(resolve=>{releaseFirst=resolve;});
const second=new Promise(resolve=>{releaseSecond=resolve;});
test.concurrent('first',async()=>{hit('first');releaseFirst();await second;hit('first');expect(1).toBe(1);});
test.concurrent('second',async()=>{hit('second');releaseSecond();await first;hit('second');expect(2).toBe(2);});
test.each([{value:1},{value:2}])('row $value',({value})=>{hit('row-'+value);expect(value).toBeGreaterThan(0);});
test.failing('expected assertion',()=>{hit('expected');expect(1).toBe(2);});
`;

export const concurrent = adapter.scenario(
  'vida-mutation-per-test-',
  async (root) => {
    const child = await adapter.run(root, perTestSubject, 'coverage', successfulCapture);

    const capture = readMutationPerTestCapture(await adapter.captured(root, 'coverage'));

    expect(capture.schema).toBe('MutationPerTestCapture/v2');
    expect(capture.coverage_observed).toBe(true);
    expect(capture.registrations).toEqual(adapter.registrations(child.selectedTest, 5, 5));
    expect(
      capture.invocations
        .filter((entry) => entry.kind === 'body')
        .map((entry) => entry.id)
        .sort((left, right) => left - right),
    ).toEqual([1, 2, 3, 4, 5]);
    expect(capture.invocations.some((entry) => entry.outcome === 'pending')).toBe(false);
    expect(capture.invocations.find((entry) => entry.kind === 'body' && entry.id === 5)?.outcome).toBe('threw');
    expect(capture.invocations.every((entry) => adapter.validElapsed(entry.elapsed_ms))).toBe(true);
    expect(capture.mutant_coverage.static).toEqual({ module: 1, 'before-each': 5, 'after-all': 1 });
    expect(capture.mutant_coverage.perTest).toEqual(
      Object.fromEntries(
        (
          [
            ['first', 2],
            ['second', 2],
            ['row-1', 1],
            ['row-2', 1],
            ['expected', 1],
          ] as const
        ).map(([key, count], index) => [`${child.selectedTest}#body:${index + 1}`, { [key]: count }]),
      ),
    );
    expect(adapter.outcome(child).outcome).toBe('passed');
  },
  'Retained per-test capture fixture: ',
);

export const filter = adapter.scenario(
  'vida-mutation-per-test-filter-',
  async (root) => {
    const selected = 'tests/child-filter.test.ts';
    const token = Buffer.from(selected).toString('base64url');

    const child = await adapter.run(root, perTestSubject, 'filter', {
      capture: true,
      exitCode: 0,
      pattern: `\\[mutation-body:4\\] \\[mutation-file:${token}\\] `,
    });

    const capture = readMutationPerTestCapture(await adapter.captured(root, 'filter'));

    expect(capture.registrations).toHaveLength(5);
    expect(capture.invocations.filter((entry) => entry.kind === 'body').map((entry) => entry.id)).toEqual([4]);
    expect(capture.mutant_coverage.perTest).toEqual({ [`${selected}#body:4`]: { 'row-2': 1 } });
    expect(capture.mutant_coverage.static).toEqual({ module: 1, 'before-each': 1, 'after-all': 1 });
    // Bun retains filtered registrations in JUnit as skipped; one invocation is
    // not a one-case report. Future subset admission must reconcile both sets.
    const cases: MutationJUnitCase[] = [];
    expect(junitOutcome(child.junit, [selected], [], child.events, (row) => cases.push(row))).toMatchObject({
      tests: 5,
      skipped: 4,
    });
    expect(cases).toHaveLength(5);
    expect(cases.filter((row) => row.outcome === 'passed')).toEqual([
      { test_file: selected, name: `[mutation-body:4] [mutation-file:${token}] row 2`, outcome: 'passed' },
    ]);
    expect(cases.filter((row) => row.outcome === 'skipped')).toHaveLength(4);
  },
  'Retained per-test filter fixture: ',
);

export const failure = adapter.scenario(
  'vida-mutation-per-test-filter-cause-',
  async (root) => {
    const selected = 'tests/child-selected-failure.test.ts';
    const token = Buffer.from(selected).toString('base64url');

    const child = await adapter.script(root, 'selected-failure', {
      capture: true,
      pattern: `\\[mutation-body:2\\] \\[mutation-file:${token}\\] `,
    })`import { test, expect } from 'bun:test';
test.each([0,1,2])('row %i',value=>{
  const ns=globalThis.__stryker__;
  const coverage=ns.mutantCoverage??={static:{},perTest:{}};
  coverage.perTest[ns.currentTestId]={target:1};
  expect(value).toBe(0);
});`;

    const capture = await adapter.captured(root, 'selected-failure');

    expect(capture).toEqual({
      schema: 'MutationPerTestCapture/v2',
      describes: [],
      hooks: [],
      registrations: adapter.registrations(selected, 3),
      invocations: [{ test_file: selected, kind: 'body', id: 2, outcome: 'threw', elapsed_ms: adapter.elapsedMatcher }],
      coverage_observed: true,
      mutant_coverage: { static: {}, perTest: { [`${selected}#body:2`]: { target: 1 } } },
    });
    expect(child.events).toEqual([adapter.expectedBody(selected, 2, 'bun-expect', true)]);
    const outcome = junitOutcome(child.junit, [selected], [], child.events);
    expect(outcome).toMatchObject({ tests: 3, skipped: 2, failures: 1, errors: 0, outcome: 'killed' });
    expect(confirmedRunnerOutcome(child.exitCode, outcome.outcome)).toBe('killed');

    for (const change of [{ body_id: 1 }, { test_file: 'tests/foreign.test.ts' }, { assertion_cause: false }]) {
      const mismatched = child.events.map((event) => ({ ...event, ...change }));
      const unproven = junitOutcome(child.junit, [selected], [], mismatched);
      expect(unproven.outcome).toBe('unproven');
      expect(confirmedRunnerOutcome(child.exitCode, unproven.outcome)).toBe('unknown');
    }

    expect(() =>
      parseMutationBodyEvents(Buffer.from(JSON.stringify({ ...child.events[0], test_file: 'tests/foreign.test.ts' })), [
        selected,
      ]),
    ).toThrow('invalid test binding');
    expect(junitOutcome(child.junit, [selected], [], []).outcome).toBe('unproven');
  },
  'Retained filtered assertion fixture: ',
);

export const skipped = adapter.scenario(
  'vida-mutation-per-test-skipped-',
  async (root) => {
    const child = await adapter.script(root, 'skipped', successfulCapture)`import { test, expect } from 'bun:test';
test('ordinary',()=>expect(true).toBe(true));
test.skip('skipped',()=>{throw new Error('skipped body ran');});
test.skipIf(true)('conditional skipped',()=>{throw new Error('conditional skipped body ran');});
test.each([1,2]).skip('each skipped %i',()=>{throw new Error('skipped row ran');});
test.skipIf(false)('conditional active',()=>expect(true).toBe(true));
test.failingIf(true)('expected assertion',()=>expect(true).toBe(false));`;

    const capture = await adapter.captured(root, 'skipped');

    expect(capture).toEqual({
      schema: 'MutationPerTestCapture/v2',
      describes: [],
      hooks: [],
      registrations: adapter.registrations(child.selectedTest, 7, 7),
      invocations: [1, 6, 7].map((id) => ({
        test_file: child.selectedTest,
        kind: 'body',
        id,
        outcome: id === 7 ? 'threw' : 'returned',
        elapsed_ms: adapter.elapsedMatcher,
      })),
      coverage_observed: false,
      mutant_coverage: { static: {}, perTest: {} },
    });
    expect(child.events).toEqual([]);
    expect(adapter.outcome(child)).toMatchObject({
      tests: 7,
      skipped: 4,
      failures: 0,
      errors: 0,
      outcome: 'passed',
    });
  },
  'Retained skipped per-test fixture: ',
);

export const ancestry = adapter.scenario(
  'vida-mutation-per-test-scopes-',
  async (root) => {
    const selected = 'tests/child-scopes.test.ts';
    const token = Buffer.from(selected).toString('base64url');

    const child = await adapter.script(root, 'scopes', {
      capture: true,
      exitCode: 0,
      pattern: `\\[mutation-body:4\\] \\[mutation-file:${token}\\] `,
    })`import { test, expect, describe, beforeAll, beforeEach, afterEach, afterAll } from 'bun:test';
const ns=globalThis.__stryker__;
function hit(id) { const c=ns.mutantCoverage??={static:{},perTest:{}}; const m=ns.currentTestId?c.perTest[ns.currentTestId]??={}:c.static; m[id]=(m[id]??0)+1; }
function hooks(scope) {
  beforeAll(()=>hit(scope+':beforeAll'));beforeEach(()=>hit(scope+':beforeEach'));
  afterEach(()=>hit(scope+':afterEach'));afterAll(()=>hit(scope+':afterAll'));
}
describe('outer',()=>{
  hooks('outer');
  test('outer body',()=>{throw new Error('outer body ran');});
  describe('inner',()=>{hooks('inner');test('selected',()=>{hit('body');expect(true).toBe(true);});});
  describe('sibling',()=>{hooks('sibling');test('sibling body',()=>{throw new Error('sibling body ran');});});
  test('outer after scopes',()=>{throw new Error('outer after scopes ran');});
});
test('root body',()=>{throw new Error('root body ran');});`;

    const capture = await adapter.captured(root, 'scopes');

    if (!Array.isArray(capture.invocations)) throw new Error('Missing scoped capture invocations');
    expect(capture.schema).toBe('MutationPerTestCapture/v2');
    expect(capture.describes).toEqual([
      { test_file: selected, describe_id: 1, parent_ids: [], title: 'outer' },
      { test_file: selected, describe_id: 2, parent_ids: [1], title: 'inner' },
      { test_file: selected, describe_id: 3, parent_ids: [1], title: 'sibling' },
    ]);
    expect(capture.registrations).toEqual(
      [[], [1], [1], [1, 2], [1, 3]].map((describe_ids, index) => ({
        test_file: selected,
        body_id: index + 1,
        expected_failure: false,
        describe_ids,
      })),
    );
    const hookNames = ['beforeAll', 'beforeEach', 'afterEach', 'afterAll'];
    expect(capture.hooks).toEqual(
      [[1], [1, 2], [1, 3]].flatMap((describe_ids, index) =>
        hookNames.map((hook, offset) => ({
          test_file: selected,
          hook_id: index * 4 + offset + 1,
          hook,
          describe_ids,
        })),
      ),
    );

    const invocations = capture.invocations.map((entry) => {
      if (!isRecord(entry) || !isNumberValue(entry.elapsed_ms) || !adapter.validElapsed(entry.elapsed_ms))
        throw new Error('Invalid scoped invocation');
      const { elapsed_ms: _elapsed_ms, ...identity } = entry;

      return identity;
    });

    expect(invocations.filter((entry) => entry.kind === 'body')).toEqual([
      { test_file: selected, kind: 'body', id: 4, outcome: 'returned' },
    ]);
    const hookInvocations = invocations.filter((entry) => entry.kind === 'hook');
    expect(new Set(hookInvocations.map((entry) => entry.id)).size).toBe(8);
    expect(
      hookInvocations.map(({ id: _id, ...entry }) => entry).sort((a, b) => Number(a.hook_id) - Number(b.hook_id)),
    ).toEqual(
      [1, 2, 3, 4, 5, 6, 7, 8].map((hook_id) => ({
        test_file: selected,
        kind: 'hook',
        hook_id,
        hook: hookNames[(hook_id - 1) % 4],
        outcome: 'returned',
      })),
    );
    expect(capture.mutant_coverage).toEqual({
      static: Object.fromEntries(
        ['outer', 'inner'].flatMap((scope) => hookNames.map((hook) => [scope + ':' + hook, 1])),
      ),
      perTest: { [`${selected}#body:4`]: { body: 1 } },
    });
    expect(junitOutcome(child.junit, [selected], [], child.events)).toMatchObject({
      tests: 5,
      skipped: 4,
      outcome: 'passed',
    });
  },
  'Retained scoped capture fixture: ',
);

export const duplicates = adapter.scenario(
  'vida-mutation-per-test-duplicate-hooks-',
  async (root) => {
    const child = await adapter.script(
      root,
      'duplicate-hooks',
      successfulCapture,
    )`import { describe, test, expect, beforeEach } from 'bun:test';
describe('concurrent',()=>{
  beforeEach(()=>{});beforeEach(()=>{});
  let releaseFirst,releaseSecond;
  const first=new Promise(resolve=>{releaseFirst=resolve;});const second=new Promise(resolve=>{releaseSecond=resolve;});
  test.concurrent('first',async()=>{releaseFirst();await second;expect(true).toBe(true);});
  test.concurrent('second',async()=>{releaseSecond();await first;expect(true).toBe(true);});
});`;

    const capture = await adapter.captured(root, 'duplicate-hooks');

    if (!Array.isArray(capture.invocations)) throw new Error('Missing duplicate hook capture');
    expect(capture.hooks).toEqual(
      [1, 2].map((hook_id) => ({ test_file: child.selectedTest, hook_id, hook: 'beforeEach', describe_ids: [1] })),
    );

    const invocations: unknown[] = capture.invocations;
    const hooks = invocations.filter(isRecord).filter((entry) => entry.kind === 'hook');

    expect(hooks.map((entry) => entry.hook_id).sort((a, b) => Number(a) - Number(b))).toEqual([1, 1, 2, 2]);
    expect(new Set(hooks.map((entry) => entry.id)).size).toBe(4);
    expect(hooks.every((entry) => entry.outcome === 'returned')).toBe(true);
    expect(capture.invocations.filter((entry) => isRecord(entry) && entry.kind === 'body')).toEqual(
      [1, 2].map((id) => ({
        test_file: child.selectedTest,
        kind: 'body',
        id,
        outcome: 'returned',
        elapsed_ms: adapter.elapsedMatcher,
      })),
    );
    expect(adapter.outcome(child)).toMatchObject({
      tests: 2,
      skipped: 0,
      outcome: 'passed',
    });
  },
  'Retained duplicate hook fixture: ',
);
