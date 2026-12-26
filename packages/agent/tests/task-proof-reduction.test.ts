import { expect, test } from 'bun:test';
import { stagedTaskProof } from '../tooling/task-proof.ts';
import { snapshot } from './helpers/task-proof-fixture.ts';

const suite = 'packages/agent/tests/fixture.test.ts';
const header = "import {test,expect} from 'bun:test';";

function revision(before: string, after: string) {
  return {
    ...snapshot({ [suite]: after }, []),
    previousBlob: () => before,
    stagedDelta: ':100644 100644 abc def M\0' + suite + '\0',
  };
}

function oversized(lines: number, count = 21) {
  const cases = Array.from(
    { length: count },
    (_, i) => "test('case " + i + "',()=>expect(" + i + ').toBe(' + i + '));',
  );

  return [header, ...cases, ...Array<string>(lines - count - 1).fill('// padding')].join('\n');
}

test('clearing the line excess counts as progress while registrations remain over budget', () => {
  const before = oversized(501);
  const after = oversized(500).replace('toBe', 'toEqual');

  expect(stagedTaskProof(revision(before, after))).toBeUndefined();
  expect(() => stagedTaskProof(revision(before, oversized(501).replace('toBe', 'toEqual')))).toThrow(/registrations/u);
});

test('clearing one excess cannot offset another growing or crossing its limit', () => {
  for (const count of [20, 21]) {
    const next = oversized(500, count + 1);

    expect(() => stagedTaskProof(revision(oversized(501, count), next))).toThrow(/registrations/u);
  }
});

const guard = "test.skipIf(process.platform !== 'linux')";

const before = [
  header,
  'const linuxTest=' + guard + ';',
  "linuxTest('a',()=>expect('a').toHaveLength(1));",
  "linuxTest('b',()=>expect('b').toHaveLength(1));",
].join('\n');

const matrix = guard + ".each(['a','b'] as const)('%s',name=>expect(name).toHaveLength(1));";

const replacements = ['a', 'b'].map((name, index) => ({
  test: suite,
  case: name,
  criterion: 'The Linux case ' + name + ' retains its single character.',
  replaces: { test: suite, line: index + 3, column: 1 },
}));

function group(body: string, proof = replacements, prior = before) {
  return stagedTaskProof(revision(prior, header + '\n' + body), true, JSON.stringify(proof));
}

test('a literal platform matrix preserves both skipped registrations and their replacement evidence', () => {
  const proof = group(matrix);
  expect(proof?.registrations).toEqual([{ file: suite, before: 2, after: 1, matrix: true }]);
  expect(proof?.replacements).toMatchObject([
    { ...replacements[0], removedBlob: 'abc', removedTitle: "'a'" },
    { ...replacements[1], removedBlob: 'abc', removedTitle: "'b'" },
  ]);
});

test('platform grouping requires a replacement for each exact original case and location', () => {
  expect(() => stagedTaskProof(revision(before, header + matrix), true)).toThrow(/New disabled tests/u);

  for (const proof of [
    replacements.slice(0, 1),
    replacements.map((row) => ({ ...row, case: 'foreign' })),
    replacements.map((row) => ({ ...row, case: row.case === 'a' ? 'b' : 'a' })),
    replacements.map((row) => ({ ...row, replaces: { ...row.replaces, column: 2 } })),
    replacements.map((row) => ({ ...row, test: 'packages/agent/tests/other.test.ts' })),
  ])
    expect(() => group(matrix, proof)).toThrow(/New disabled tests/u);
});

test('platform grouping rejects changed guards, rows, scope and extra disable options', () => {
  expect(() => group(matrix, replacements, before.replace("linuxTest('b'", "linuxTest('a'"))).toThrow(
    /New disabled tests/u,
  );
  expect(() =>
    group(
      matrix,
      replacements,
      before.replace('const linuxTest=', "const process={platform:'linux'};const linuxTest="),
    ),
  ).toThrow(/New disabled tests/u);

  for (const body of [
    matrix.replace('name=>expect(name).toHaveLength(1)', 'name=>{if(!supported())return;expect(name).toHaveLength(1)}'),
    matrix.replace('linux', 'darwin'),
    matrix.replace('!==', '==='),
    matrix.replace("'a','b'", "'a'"),
    matrix.replace("'a','b'", "'a','a'"),
    matrix.replace("'a','b'", "'a','foreign'"),
    matrix.replace("'a','b'", "'a','b','extra'"),
    "const process={platform:'win32'};" + matrix,
    'if(enabled){' + matrix + '}',
    matrix.replace("'%s',", "'%s',{skip:true},"),
  ])
    expect(() => group(body), body).toThrow(/New disabled tests/u);
});

test('regrouping cannot hide an unrelated disabled native test', () => {
  const native = "import native from 'node:test';native('other',()=>{});";
  const disabled = native.replace("'other',", "'other',{skip:true},");

  expect(() => group(matrix + disabled, replacements, before + native)).toThrow(/New disabled tests/u);
});
