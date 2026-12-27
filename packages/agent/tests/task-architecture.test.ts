import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stagedTaskProof, runTaskProof, requireExecutedProof, requireFocusedCases } from '../tooling/task-proof.js';
import { snapshot, report, runFixtureProof } from './helpers/task-proof-fixture.ts';
import { releaseSourceProfileFiles } from '../tooling/windows-push-profile.js';

const source = 'packages/agent/src/value.ts';
const suite = 'packages/agent/tests/value.test.ts';
const header = "import {test,expect} from 'bun:test';import {value} from '../src/value.js';";
const example = header + "test('one',()=>expect(value).toBe(1));";
const other = 'packages/agent/tests/other.test.ts';

function reduceSuite(before: string, after?: string) {
  return {
    ...snapshot(after === undefined ? { [other]: example } : { [suite]: after }, []),
    previousBlob: () => before,
    stagedDelta: (after === undefined ? ':100644 000000 abc 000 D\0' : ':100644 100644 abc def M\0') + suite + '\0',
  };
}

test('a child preload is selected only when passed to the Bun process', () => {
  const harness =
    "import {fileURLToPath} from 'node:url';const file=fileURLToPath(new URL('../src/value.ts',import.meta.url));";

  const plan = (arg: string) => {
    const child = harness + "Bun.spawn([process.execPath,'test','--preload'," + arg + ']);';

    return stagedTaskProof(snapshot({ [source]: 'export const value=1;', [suite]: child }, [source]), true);
  };

  expect(plan('file')?.automatic).toEqual([suite]);
  expect(() => plan('other')).toThrow(/matching test architecture/u);
});

test('Bun filtering can skip only cases outside the selected scope', () => {
  const xml = report(['a.ts'], ['chosen'], ['other']);

  const verify = (names: string[]) => requireFocusedCases(xml, ['a.ts'], names);

  expect(() => verify(['chosen'])).not.toThrow();
  expect(() => verify(['chosen', 'other'])).toThrow(/Unexpected focused/u);
  expect(() => verify(['chosen', 'missing'])).toThrow(/Incomplete focused/u);
});

test('release assurance includes configured context, issued recovery, and archive checks', () => {
  for (const platform of ['linux-x64', 'win32-x64'] as const) {
    const files = releaseSourceProfileFiles(platform);

    for (const suite of [
      'tests/configured-context.test.ts',
      'tests/recover-issued-source-report-cli.test.ts',
      'tests/host-ledger-archive.test.ts',
    ])
      expect(files, platform).toContain(suite);
  }
});

test('existing correction scenarios cannot discharge unrelated Host changes', () => {
  const host = 'packages/agent/src/host-state.ts';
  const capture = 'packages/agent/tests/stopped-source-capture.test.ts';
  const before = 'export class HostStateStore { authorizeCorrectiveExecution(){return 1;} }';

  const plan = (extra: string) => {
    const files = {
      [host]: before.replace('return 1', 'return 2') + extra,
      [capture]: "import {HostStateStore} from '../src/host-state.ts';",
    };

    const stagedDelta = ':100644 100644 abc def M\0' + host + '\0';

    return stagedTaskProof({ ...snapshot(files, []), previousBlob: () => before, stagedDelta }, true);
  };

  expect(plan('')?.focused.get(capture)).toContain('A2b late conflicting');
  expect(() => plan('export const unrelated=1;')).toThrow(/matching test architecture/u);
});

test('erased declarations need strict compilation while runtime changes require evidence', () => {
  const plan = (text: string) => stagedTaskProof(snapshot({ [source]: text }, [source]), true);
  expect(plan("export type Phase = 'ready'|'failed';")?.types).toEqual([source]);

  for (const code of ['export const value=1;', 'export enum Phase { Ready }', "import './boot';export type Phase=1;"])
    expect(() => plan(code)).toThrow(/matching test architecture/u);
  expect(() => plan('export const value=JSON.parse(input);')).toThrow(/schema decoder/u);
});

test('selects a real rejection suite for a schema and a generated model for transitions', () => {
  const proof = (code: string, tests: string) =>
    stagedTaskProof(snapshot({ [source]: code, [suite]: header + tests }, [source]), true);

  const schema = "import {z} from 'zod';export const value=z.string();";
  expect(proof(schema, "test('reject',()=>expect(()=>value.parse(null)).toThrow());")?.automatic).toEqual([suite]);
  const transition = 'export function transitionValue(n:number){return n+1;}';
  expect(() => proof(transition, '')).toThrow(/model/u);

  const generator =
    "import fc from 'fast-check';import {assertProperty} from './helpers/assert-property.js';test('model',()=>assertProperty(fc.property(fc.commands([op]), cmds=>fc.modelRun(()=>({model:{},real:value}),cmds))));";

  expect(() => proof(transition, generator.replace('()=>assertProperty(', '()=>void ('))).toThrow(/model/u);
  expect(() => proof(schema, "test('unrelated',()=>expect(()=>other.parse(null)).toThrow());")).toThrow(
    /matching test/u,
  );
  expect(proof(transition, generator)?.automatic).toEqual([suite]);
});

test('an indirect I/O dependency fails even when only the helper changed', () => {
  const files = {
    'packages/agent/src/core.pure.ts': "import {value} from './value.js';export const get=()=>value;",
    [source]: "import {readFile} from 'node:fs';export const value=readFile;",
    [suite]: example,
  };

  expect(() => stagedTaskProof(snapshot(files, [source, suite]), true)).toThrow(/Unverified pure dependency/u);
});

test('file and scenario budgets apply even to test-only commits', () => {
  const check = (text: string, reuse?: string) => stagedTaskProof(snapshot({ [suite]: text }, [suite]), false, reuse);

  const why = JSON.stringify([{ test: suite, defect: 'value differs from 1' }]);

  for (const [body, reason] of [
    ['\n'.repeat(501) + example, /lines/u],
    [header + "test('long',()=>{" + '\n'.repeat(101) + '});', /caseLines/u],
    [header + "test('a',()=>expect(value).toBe(1));".repeat(21), /registrations/u],
    [' '.repeat(32768) + example, /bytes/u],
  ] as const)
    expect(() => check(body)).toThrow(reason);
  expect(() => check(example)).toThrow(/defect they catch/u);
  expect(check(example, why)?.tests).toEqual([suite]);

  for (const fn of ['test.skipIf(false)', 'test.if(true)', 'test.todoIf(false)'])
    expect(check(example.replace('test(', 'const run=' + fn + ';run('), why)?.tests).toEqual([suite]);
  expect(() => check(example.replace('test(', 'test.skipIf(flag)('))).toThrow(/disabled/u);
  expect(() => check(header + "test('empty',()=>{});")).toThrow(/empty test/u);

  const long = example + '\n'.repeat(520) + '// end';
  const edit = (text: string, reuse?: string) => stagedTaskProof(reduceSuite(long, text), false, reuse);

  expect(() => edit(long.replace('\n', '').replace('toBe(1)', 'toBe(2)'))).not.toThrow();
  expect(() => edit(long.replace('\n', '').replace('toBe(1)', 'toBe(2)'), why)).toThrow(/Defect declaration/u);
  expect(() => edit(long.replace('toBe(1)', 'toBe(2)'))).toThrow(/lines/u);
  expect(() => edit(long.replace('toBe(1)', 'toBe(2)') + '\n// more')).toThrow(/lines/u);
});

test('a retirement declaration must match one staged removal', () => {
  const two = example + "test('gone',()=>expect(value).toBe(2));";
  const reason = 'the behaviour was removed';
  const retired = { line: 1, column: two.indexOf("test('gone'") + 1 };
  const declare = (...entries: object[]) => JSON.stringify(entries);
  const entry = { test: suite, retired, reason };

  const edit = (reuse?: string, before = two, after: string | undefined = example) =>
    stagedTaskProof(reduceSuite(before, after), false, reuse);

  expect(() => edit()).toThrow(/replacement proof or a retirement/u);
  expect(edit(declare(entry))?.retirements).toMatchObject([{ reason, removedBlob: 'abc' }]);

  for (const wrong of [
    declare({ ...entry, reason: ' ' }),
    declare({ test: suite, retired }),
    declare({ ...entry, source }),
    declare({ ...entry, retired: { line: 1 } }),
  ])
    expect(() => edit(wrong)).toThrow(/"code"/u);

  for (const wrong of [
    declare({ ...entry, retired: { line: 2, column: 1 } }),
    declare({ ...entry, test: other }),
    declare(entry, entry),
    declare(entry, { ...entry, retired: 'script' }),
  ])
    expect(() => edit(wrong)).toThrow(/must name one staged/u);

  const script = "import assert from 'node:assert';assert.ok(true);";
  const whole = declare({ test: suite, retired: 'script', reason });
  const drop = (reuse?: string, before = script) => stagedTaskProof(reduceSuite(before), false, reuse);

  expect(() => drop()).toThrow(/Cannot inventory/u);
  expect(drop(whole)?.retirements).toMatchObject([{ retired: 'script' }]);
  expect(() => drop(whole, example)).toThrow(/without registrations/u);

  const native = "import test from 'node:test';test('a',()=>{});";
  expect(() => drop(whole, native)).toThrow(/without registrations/u);
  expect(() => edit(undefined, native, native.replace("'a',", "'a',{skip:true},"))).toThrow(/disabled/u);
});

test('body edits to an existing disabled suite keep its disabled registration identity', () => {
  const before =
    header.replace('{test,', '{describe,test,') +
    "describe.skipIf(flag)('group',()=>{test('existing',()=>expect(value).toBe(1));});";

  const check = (old: string, next: string) => () => stagedTaskProof(reduceSuite(old, next));
  const direct = example.replace('test(', 'test.skipIf(flag)(');
  expect(check(before, before + direct.slice(header.length))).toThrow(/New disabled tests/u);
  expect(check(example, direct)).toThrow(/New disabled tests/u);
  expect(check(before, before.replace('toBe(1)', 'toBe(2)'))()).toBeUndefined();

  for (const matrix of ['', '.each([1,2])']) {
    const active = header + 'test' + matrix + "('one',()=>{expect(value).toBe(1)});";
    const hidden = active.replace('{expect', '{if(!available())return;expect');
    const visible = active.replace('test' + matrix + '(', 'test.skipIf(!available())' + matrix + '(');
    expect(check(hidden, visible)()).toBeUndefined();

    if (matrix) expect(check(hidden, visible.replace('[1,2]', '[1]'))).toThrow(/New disabled tests/u);
    expect(check(active, hidden)).toThrow(/silent test guards/u);
    expect(check(visible, hidden)).toThrow(/silent test guards/u);
    expect(check(hidden, visible.replace('available', 'other'))).toThrow(/New disabled tests/u);
  }

  const setup = "import * as b from 'bun:test';" + header + 'const flag=false, other=flag, opts={disabled:flag};';
  const alias = (choice: string) => setup + 'const run=' + choice + ';';

  const suiteFor = (choice: string) => example.replace(header + 'test(', alias(choice) + 'run(');
  const factories = ['test.skipIf(flag)', "test['skipIf'](flag)", 'test.if(flag)', 'test.todoIf(flag)'];

  for (const arg of ['other', 'opts.disabled', 'Boolean(flag)', 'flag as boolean']) {
    const text = suiteFor('test.skipIf(' + arg + ')');
    expect(check(text, text.replace('flag=false', 'flag=true'))).toThrow(/New disabled tests/u);
  }

  for (const choice of ['flag ? test.skip : test', ...factories, 'b.test.skipIf(flag && true)']) {
    const text = suiteFor(choice);
    expect(check(text, text.replace('toBe(1)', 'toBe(2)'))()).toBeUndefined();
    expect(check(example, text)).toThrow(/New disabled tests/u);
    expect(check(text, text.replace('flag=false', 'flag=true'))).toThrow(/New disabled tests/u);
    expect(check(text, text.replace(choice, 'flag ? test : test.skip'))).toThrow(/New disabled tests/u);
    expect(check(text, text.replace(choice, 'true ? test.skip : test'))).toThrow(/New disabled tests/u);
    const shadow = alias(choice) + "function local(run){run('hidden',()=>{});}";
    expect(check(example, shadow)).toThrow(/Missing Bun test registration/u);
  }
});

test('type-only tasks retain gate controls once without requesting mutation', () => {
  const plan = stagedTaskProof(snapshot({ [source]: 'export type Value=1;' }, [source]), true);

  if (!plan) throw new Error('missing proof');
  const dir = mkdtempSync(path.join(tmpdir(), 'task-controls-'));
  const root = path.join(dir, 'snapshot');
  const selected = 'tests/task-architecture.test.ts';
  const seen: string[] = [];
  let builds = 0;
  let incomplete = false;

  try {
    mkdirSync(path.join(root, 'packages/agent/tests'), { recursive: true });

    const execute: NonNullable<Parameters<typeof runTaskProof>[4]> = (_, args, cwd) => {
      if (args[0] === 'tooling/build-package.ts') {
        builds++;

        return;
      }

      expect(args[0]).toBe('test');
      const files = args.slice(3).map((arg) => arg.slice(2));
      seen.push(...files);

      for (const file of files) {
        const extra = incomplete && file === 'tests/campaign-evidence.test.ts';
        writeFileSync(path.join(cwd, file), example + (extra ? "test('two',()=>expect(value).toBe(2));" : ''));
      }

      writeFileSync(args[2]!.slice('--reporter-outfile='.length), report(files, ['one']));
    };

    const run = (tests = [selected]) => {
      const targets = tests.map((file) => 'packages/agent/' + file);

      return runTaskProof({ ...plan, tests: targets }, root, 'bun', {}, execute, true);
    };

    run();
    expect(builds).toBe(0);
    expect(seen.sort()).toEqual([
      'tests/campaign-evidence.test.ts',
      'tests/contour-measurements.test.ts',
      'tests/final-crap-evidence.test.ts',
      selected,
      'tests/task-complexity.test.ts',
    ]);
    run(['tests/run-entrypoint-prepared-work.test.ts', 'tests/run-entrypoint.test.ts']);
    expect(builds).toBe(1);
    run(['tests/run-entrypoint-mutation-frontier.test.ts']);
    expect(builds).toBe(2);
    incomplete = true;
    expect(run).toThrow(/Incomplete gate control/u);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a shorter suite must execute its retained cases and requested generated runs', () => {
  const run = { seed: 42, requested: 8, runs: 8, failed: false, interrupted: false, shrinks: 0 };

  expect(requireExecutedProof(1, 3, [JSON.stringify(run)])[0]?.runs).toBe(8);
  expect(() => requireExecutedProof(2, 1, [])).toThrow('Missing executed');
  expect(() => requireExecutedProof(1, 1, [JSON.stringify({ ...run, runs: 7 })])).toThrow('Incomplete generated');
});

test('existing proof suites execute their registrations and named reused cases', () => {
  const schema = "import {z} from 'zod';export const value=z.string();";

  const multi =
    header +
    "test('reject one',()=>expect(()=>value.parse(null)).toThrow());test('reject two',()=>expect(()=>value.parse(null)).toThrow());";

  const automatic = stagedTaskProof(snapshot({ [source]: schema, [suite]: multi }, [source]), true);
  const selected = stagedTaskProof(snapshot({ [source]: 'export type Value=1;', [suite]: header }, [source]), true);
  const reuse = JSON.stringify([{ source, test: suite, case: 'one', criterion: 'Value remains one' }]);

  const reusePlan = (declaration: string) =>
    stagedTaskProof(snapshot({ [source]: 'export const value=1;', [suite]: example }, [source]), true, declaration);

  const reused = reusePlan(reuse);

  if (!automatic || !selected || !reused) throw new Error('missing proof');
  expect(reused.tests).toEqual([suite]);
  expect(reused.registrations).toEqual([]);

  const run = (plan: typeof automatic, text: string, names: string[], skipped?: string[]) =>
    runFixtureProof(suite, example, plan, text, names, skipped);

  const expanded = header + "test.each([1,2])('row %s',n=>expect(n).toBeTruthy());";
  const masked = expanded + "if(false) test('required',()=>expect(value).toBe(1));";
  const planned = { ...automatic, registrations: [{ file: suite, before: 1, after: 2 }] };

  for (const plan of [automatic, planned]) {
    expect(() => run(plan, masked, ['row 1', 'row 2'])).toThrow(/Missing executed.*required/u);
    expect(() => run(plan, masked.replace('if(false) ', ''), ['row 1', 'row 2', 'required'])).not.toThrow();
  }

  const inactive = masked.replace('if(false)', 'const enabled=false;if(enabled)');
  expect(() => run(automatic, inactive, ['row 1', 'row 2'])).toThrow(/Missing executed.*required/u);
  const runtime = masked.replace('if(false)', 'const child=process.env.CHILD_MODE;if(child)');

  for (const plan of [automatic, planned])
    expect(() => run(plan, runtime.replace(expanded, example), ['one'])).not.toThrow();

  for (const guard of ['false && process.env.CHILD', 'process.platform', 'process.env.VIDA_ISOLATED_TEST_FILE']) {
    const active = masked.replace('if(false)', 'if(' + guard + ')');
    expect(() => run(automatic, active, ['row 1', 'row 2'])).toThrow(/Missing executed.*required/u);
  }

  expect(() => run(automatic, multi, ['reject one'])).toThrow(/Missing executed test registrations/u);
  expect(() => run(selected, header, ['one'])).toThrow(/Missing Bun test registration/u);
  expect(() => run(automatic, multi, ['reject one', 'reject two'])).not.toThrow();
  const conditional = example + "test.skipIf(flag)('native',()=>expect(value).toBe(2));";

  expect(() => run(automatic, conditional, ['one'], ['native'])).not.toThrow();
  const platform = conditional.replace('test.skipIf', 'if(process.platform) test.skipIf');
  expect(() => run(automatic, platform, ['one'], ['native'])).not.toThrow();

  for (const fn of ['const run=test.if(true);run', 'test.todoIf(true)', 'const run=test.todoIf(true);run']) {
    const text = conditional.replace('test.skipIf(flag)', fn);
    expect(() => run(automatic, text, ['one'], ['native'])).toThrow(/Unexpected skipped/u);
  }

  expect(() => run(automatic, conditional, ['native', 'extra'], ['one'])).toThrow(/Unexpected skipped/u);
  expect(() => run(automatic, conditional, ['extra'], ['native'])).toThrow(/Missing executed/u);
  expect(() => run(automatic, conditional, ['one'], ['native', 'native'])).toThrow(/Unexpected skipped/u);
  const matrix = conditional.replace("('native'", ".each([0,'timeout'] as const)('native %s'");
  const rows = ['native 0', 'native timeout'];
  expect(() => run(automatic, matrix, ['one'], rows)).not.toThrow();
  expect(() => run(automatic, matrix, ['one', ...rows])).not.toThrow();
  expect(() => run(automatic, matrix, ['one', 'native 0', 'extra'])).toThrow();
  expect(() => run(automatic, matrix, ['one', ...rows, ...rows])).toThrow();
  const collision = matrix.replace("('one'", "('native 0'");
  expect(() => run(automatic, collision, ['native 0'], rows)).toThrow();

  for (const invalid of [['native 0'], ['native timeout', 'native timeout'], ['native 0', 'native other']])
    expect(() => run(automatic, matrix, ['one'], invalid)).toThrow();
  expect(() => run(automatic, matrix, ['one', 'native timeout'], ['native 0'])).toThrow();

  expect(() => run(reused, example, ['one'])).not.toThrow();
  expect(() => run(reused, example, ['one extra'])).toThrow(/Reused test case is missing/u);
  expect(() => run(reused, example, [' one '])).toThrow(/Reused test case is missing/u);

  const exact = reusePlan(reuse.replace('"one"', '" one & two "'));

  if (!exact) throw new Error('missing exact reuse proof');
  expect(() => run(exact, example.replace('one', ' one & two '), [' one &amp; two '])).not.toThrow();
  expect(() => run(reused, example, ['one', 'one'])).toThrow(/did not pass exactly once/u);
  expect(() => run(reused, header + "test('one',()=>{});", ['one'])).toThrow(/Empty test in reused suite/u);

  const change = reduceSuite(header + "\ntest('old',()=>expect(value).toEqual(1));", example);
  const replaces = { test: suite, line: 2, column: 1 };
  const trace = [{ test: suite, case: 'one', criterion: 'Value remains one', replaces }];
  const replacement = stagedTaskProof(change, true, JSON.stringify(trace));

  if (!replacement) throw new Error('missing replacement proof');
  expect(() => run(replacement, example, ['one'])).not.toThrow();
  expect(() => run(replacement, example, ['another passing case'])).toThrow(/Reused test case is missing/u);
});

test('explicit reuse is bound to unchanged suites and their linked staged runtime sources', () => {
  const files = { [source]: 'export const value=1;', [suite]: example };
  const declaration = { source, test: suite, case: 'one', criterion: 'Value remains one' };

  const plan = (entry = declaration, staged = [source], current = files) =>
    stagedTaskProof(snapshot(current, staged), true, JSON.stringify([entry]));

  expect(() => plan({ ...declaration, source: 'packages/agent/src/foreign.ts' })).toThrow(/changed runtime source/u);
  expect(() => plan({ ...declaration, test: 'packages/agent/tests/absent.test.ts' })).toThrow(
    /unchanged tracked suite/u,
  );
  expect(() => plan(declaration, [source, suite])).toThrow(/unchanged tracked suite/u);
  expect(() =>
    plan(declaration, [source], { ...files, [suite]: "import {test} from 'bun:test';test('one',()=>{});" }),
  ).toThrow(/unrelated/u);
  expect(() => plan({ ...declaration, criterion: '' })).toThrow();
  expect(() => stagedTaskProof(snapshot(files, [source]), true, JSON.stringify([declaration, declaration]))).toThrow(
    /Duplicate reused proof declaration/u,
  );

  const extra = 'packages/agent/src/extra.ts';

  const combined = {
    ...files,
    [extra]: 'export const extra=2;',
    [suite]: header + "import {extra} from '../src/extra.js';test('one',()=>expect(value+extra).toBe(3));",
  };

  const trace = JSON.stringify([declaration, { ...declaration, source: extra }]);

  expect(stagedTaskProof(snapshot(combined, [source, extra]), true, trace)?.tests).toEqual([suite]);
});

test('retired registrations need exact, complete replacement evidence even when counts are unchanged', () => {
  const before = header + "\ntest('old',()=>expect(value).toEqual(1));\ntest('second',()=>expect(value).toBe(2));";
  const removed = reduceSuite(before);
  const replaced = reduceSuite(before, example + "\ntest('second',()=>expect(value).toBe(2));");

  const withName = (file: string) => ({
    test: file,
    case: 'one',
    criterion: 'Value is one',
    replaces: { test: suite, line: 2, column: 1 },
  });

  const first = withName(other);
  const second = { ...first, replaces: { ...first.replaces, line: 3 } };
  const declare = JSON.stringify;

  expect(() => stagedTaskProof(replaced)).toThrow(/value\.test\.ts:2:1 'old'/u);
  expect(() => stagedTaskProof(removed, false, declare([first]))).toThrow(/value\.test\.ts:3:1 'second'/u);
  expect(() => stagedTaskProof(removed, true, declare([first, first]))).toThrow(/one staged removed registration/u);
  expect(() => stagedTaskProof(removed, true, declare([withName(suite)]))).toThrow(/tracked surviving suite/u);
  expect(stagedTaskProof(removed, true, declare([first, second]))?.replacements).toMatchObject([
    { ...first, removedBlob: 'abc', removedTitle: "'old'" },
    { ...second, removedBlob: 'abc', removedTitle: "'second'" },
  ]);
  expect(stagedTaskProof(replaced, true, declare([withName(suite)]))?.registrations).toEqual([
    { file: suite, before: 2, after: 2 },
  ]);
});

test('size and registration checks share one prior blob per proof and refresh it on the next proof', () => {
  const change = reduceSuite(example, example.replace('toBe', 'toEqual'));
  let reads = 0;
  let prior = example;
  change.previousBlob = () => {
    reads += 1;

    return prior;
  };

  expect(stagedTaskProof(change)).toBeUndefined();
  expect(reads).toBe(1);
  prior = example.replace('toBe', 'toEqual');
  expect(() => stagedTaskProof(change)).toThrow(/Only cosmetic test changes/u);
  expect(reads).toBe(2);
});

test('local registration inputs reveal row removal and location shifts preserve existing cases', () => {
  const register = "\ntest.each(rows)('row %s',(n)=>expect(value).toBe(n));";
  const before = header + '\nconst rows=[1,2];' + register;
  const subset = before.replace('[1,2]', '[1]');

  expect(() => stagedTaskProof(reduceSuite(before, subset))).toThrow(/value\.test\.ts:3:1 'row %s'/u);
  expect(stagedTaskProof(reduceSuite(before, '\n' + before.replace('toBe', 'toEqual')))).toBeUndefined();
  expect(() =>
    stagedTaskProof(
      reduceSuite(before, subset),
      true,
      JSON.stringify([
        { test: suite, case: 'row 1', criterion: 'Value is one', replaces: { test: suite, line: 2, column: 1 } },
      ]),
    ),
  ).toThrow(/one staged removed registration/u);
});

test('BigInt literals in registrations keep prior and current suite signatures distinguishable', () => {
  const before = header + "test('big',()=>expect(9007199254740993n).toBe(BigInt('9007199254740993')));";
  const after = before.replace('9007199254740993', '9007199254740994');

  expect(stagedTaskProof(reduceSuite(before, after))).toBeUndefined();
});
