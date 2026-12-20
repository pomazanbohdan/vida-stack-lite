import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { stagedTaskProof, runTaskProof, requireExecutedProof, requireFocusedCases } from '../tooling/task-proof.js';
import type { StagedGitSnapshotContext } from '../tooling/staged-git-snapshot.js';

const source = 'packages/agent/src/value.ts';
const suite = 'packages/agent/tests/value.test.ts';
const header = "import {test,expect} from 'bun:test';import {value} from '../src/value.js';";
const example = header + "test('one',()=>expect(value).toBe(1));";

function snapshot(files: Record<string, string>, changed: string[]): StagedGitSnapshotContext {
  return {
    env: {},
    snapshotRoot: 'fixture',
    trackedFiles: Object.keys(files),
    stagedText: (file) => files[file],
    previousBlob: () => {
      throw new Error('unexpected prior revision');
    },
    stagedDelta: changed.map((file, index) => ':000000 100644 000 ' + (index + 1) + ' A\0' + file + '\0').join(''),
  };
}

test('a child preload is selected only when passed to the Bun process', () => {
  const harness =
    "import {fileURLToPath} from 'node:url';const file=fileURLToPath(new URL('../src/value.ts',import.meta.url));";

  const plan = (arg: string) =>
    stagedTaskProof(
      snapshot(
        {
          [source]: 'export const value=1;',
          [suite]: harness + "Bun.spawn([process.execPath,'test','--preload'," + arg + ']);',
        },
        [source],
      ),
      true,
    );

  expect(plan('file')?.automatic).toEqual([suite]);
  expect(() => plan('other')).toThrow(/matching test architecture/u);
});

test('Bun filtering can skip only cases outside the selected scope', () => {
  const counts = 'tests="2" assertions="1" failures="0" skipped="1" errors="0"';

  const xml = `<testsuites name="bun test" ${counts}><testsuite name="a.ts" file="a.ts" ${counts}>
    <testcase file="a.ts" name="chosen" assertions="1"/>
    <testcase file="a.ts" name="other" assertions="0"><skipped/></testcase></testsuite></testsuites>`;

  const verify = (names: string[]) => requireFocusedCases(xml, ['a.ts'], names);

  expect(() => verify(['chosen'])).not.toThrow();
  expect(() => verify(['chosen', 'other'])).toThrow(/Unexpected focused/u);
  expect(() => verify(['chosen', 'missing'])).toThrow(/Incomplete focused/u);
});

test('existing correction scenarios cannot discharge unrelated Host changes', () => {
  const host = 'packages/agent/src/host-state.ts';
  const capture = 'packages/agent/tests/stopped-source-capture.test.ts';
  const before = 'export class HostStateStore { authorizeCorrectiveExecution(){return 1;} }';

  const plan = (extra: string) =>
    stagedTaskProof(
      {
        ...snapshot(
          {
            [host]: before.replace('return 1', 'return 2') + extra,
            [capture]: "import {HostStateStore} from '../src/host-state.ts';",
          },
          [],
        ),
        previousBlob: () => before,
        stagedDelta: ':100644 100644 abc def M\0' + host + '\0',
      },
      true,
    );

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
  const check = (text: string) => stagedTaskProof(snapshot({ [suite]: text }, [suite]));

  for (const [body, reason] of [
    ['\n'.repeat(501) + example, /lines/u],
    [header + "test('long',()=>{" + '\n'.repeat(101) + '});', /caseLines/u],
    [header + "test('a',()=>expect(value).toBe(1));".repeat(21), /registrations/u],
    [' '.repeat(32768) + example, /bytes/u],
  ] as const)
    expect(() => check(body)).toThrow(reason);
  expect(check(example)).toBeUndefined();
  expect(() => check(example.replace('test(', 'test.skipIf(flag)('))).toThrow(/disabled/u);
  expect(() => check(header + "test('empty',()=>{});")).toThrow(/empty test/u);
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

    const run = (tests = [selected]) =>
      runTaskProof(
        { ...plan, tests: tests.map((file) => 'packages/agent/' + file) },
        root,
        'bun',
        {},
        (_, args, cwd) => {
          if (args[0] === 'tooling/build-package.ts') {
            builds++;

            return;
          }

          expect(args[0]).toBe('test');
          const files = args.slice(3).map((arg) => arg.slice(2));
          seen.push(...files);

          const suites = files.map((file) => {
            const extra = incomplete && file === 'tests/campaign-evidence.test.ts';
            writeFileSync(path.join(cwd, file), example + (extra ? "test('two',()=>expect(value).toBe(2));" : ''));

            return `<testsuite name="${file}" file="${file}" tests="1" assertions="1" failures="0" skipped="0" errors="0"><testcase file="${file}" name="one" assertions="1"/></testsuite>`;
          });

          writeFileSync(
            args[2]!.slice('--reporter-outfile='.length),
            `<testsuites name="bun test" tests="${files.length}" assertions="${files.length}" failures="0" skipped="0" errors="0">${suites.join('')}</testsuites>`,
          );
        },
        true,
      );

    run();
    expect(builds).toBe(0);
    expect(seen.sort()).toEqual([
      'tests/campaign-evidence.test.ts',
      'tests/contour-measurements.test.ts',
      'tests/final-crap-evidence.test.ts',
      selected,
    ]);
    run(['tests/run-entrypoint-prepared-work.test.ts', 'tests/run-entrypoint.test.ts']);
    expect(builds).toBe(1);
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
