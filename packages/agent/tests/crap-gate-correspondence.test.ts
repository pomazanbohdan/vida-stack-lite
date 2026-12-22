import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  captureRuntimeInputClosure,
  coverageToolInputs,
  instrumentSource,
  sha256,
} from '../tooling/bun-coverage-evidence.ts';
import {
  assertReviewedCurrentSourceBindings,
  latestScopedCrapBudgetRef,
  scopedCrapDispositionProof,
} from '../tooling/crap-gate.ts';
import { functionInventory } from '../tooling/function-inventory.js';
import type { FileCoverageData } from 'istanbul-lib-instrument';
import { prepareCrapRuntimeFixture } from './helpers/crap-gate-fixture.ts';
import { linkCoverageDependencies } from './helpers/coverage-fixture.ts';

const packageRoot = fileURLToPath(new URL('../', import.meta.url));

const tools = new Map(
  coverageToolInputs
    .filter((file) => file.startsWith('tooling/'))
    .map((file) => [file, readFileSync(path.join(packageRoot, file))]),
);

await captureRuntimeInputClosure(packageRoot, [...tools.keys()], [], [], tools);

function unitCounters(file: string, source: string): FileCoverageData {
  const data = instrumentSource(file, source).fileCoverage;

  for (const id of Object.keys(data.s)) data.s[id] = 1;

  for (const id of Object.keys(data.f)) data.f[id] = 1;

  for (const id of Object.keys(data.b)) data.b[id] = data.b[id]!.map(() => 1);

  return data;
}

test('main-envelopes selects its latest registered reviewed CRAP budget', () => {
  expect(latestScopedCrapBudgetRef('main-envelopes', ['src/contracts/envelopes.ts'], {})).toBe(
    '4b9fa9adf90a4cb9af424f84efd246bd720e01e1',
  );
});

test('scoped CRAP current Source bindings match the exact validated selection and bytes', () => {
  const digestA = 'a'.repeat(64);
  const digestB = 'b'.repeat(64);
  const selected = ['src/a.ts', 'src/b.ts'];

  const current = [
    { path: 'src/a.ts', sha256: digestA },
    { path: 'src/b.ts', sha256: digestB },
  ] as const;

  const review = {
    current_source_bindings: [
      { file: 'src/b.ts', sha256: digestB },
      { file: 'src/a.ts', sha256: digestA },
    ],
  };

  expect(() => assertReviewedCurrentSourceBindings(review, selected, current)).not.toThrow();

  for (const [candidate, sources] of [
    [{}, current],
    [{ current_source_bindings: [{ file: 'src/a.ts', sha256: digestA }] }, current],
    [{ current_source_bindings: [...review.current_source_bindings, { file: 'src/a.ts', sha256: digestA }] }, current],
    [
      { current_source_bindings: [...review.current_source_bindings, { file: 'src/c.ts', sha256: 'c'.repeat(64) }] },
      current,
    ],
    [
      { current_source_bindings: [{ file: 'src/a.ts', sha256: '0'.repeat(64) }, review.current_source_bindings[0]] },
      current,
    ],
    [review, [...current, { path: 'src/a.ts', sha256: digestA }]],
    [review, [{ path: 'src/a.ts', sha256: '0'.repeat(64) }, current[1]]],
    [
      {
        current_source_bindings: [
          { file: 'src/a.ts', sha256: digestA, extra: true },
          review.current_source_bindings[1],
        ],
      },
      current,
    ],
  ] as const)
    expect(() => assertReviewedCurrentSourceBindings(candidate, selected, sources)).toThrow();
});

function splitProofInputs(): Parameters<typeof scopedCrapDispositionProof> {
  return [
    [
      { identity: 'src/original.ts#alpha', file: 'src/original.ts', complexity: 2 },
      { identity: 'src/original.ts#beta', file: 'src/original.ts', complexity: 4 },
    ],
    [
      { identity: 'src/alpha.ts#alpha', file: 'src/alpha.ts', complexity: 1, coverage: 1, crap: 1 },
      { identity: 'src/beta.ts#beta', file: 'src/beta.ts', complexity: 3, coverage: 1, crap: 3 },
    ],
    [
      {
        kind: 'retained',
        identity: 'src/original.ts#alpha',
        current_identity: 'src/alpha.ts#alpha',
        max_complexity: 2,
        max_crap: 3,
        rationale: 'Reviewed alpha implementation move.',
      },
      {
        kind: 'retained',
        identity: 'src/original.ts#beta',
        current_identity: 'src/beta.ts#beta',
        max_complexity: 4,
        max_crap: 5,
        rationale: 'Reviewed beta implementation move.',
      },
    ],
    [
      {
        original_path: 'src/original.ts',
        current_path: 'src/alpha.ts',
        rationale: 'Reviewed alpha module extraction.',
      },
      { original_path: 'src/original.ts', current_path: 'src/beta.ts', rationale: 'Reviewed beta module extraction.' },
    ],
    ['src/original.ts'],
    ['src/alpha.ts', 'src/beta.ts'],
    [],
    [],
    new Map([
      ['src/original.ts#alpha', { max_complexity: 2, max_crap: 3 }],
      ['src/original.ts#beta', { max_complexity: 4, max_crap: 5 }],
    ]),
    { source_mapping_kind: 'reviewed-pairs', identity_reuses: [] },
  ];
}

function crossRoleProofInputs(): Parameters<typeof scopedCrapDispositionProof> {
  const file = 'src/workflow.ts';

  const removed = `${file}#predicate2`,
    previous3 = `${file}#predicate3`,
    previous4 = `${file}#predicate4`;

  return [
    [
      { identity: removed, file, complexity: 1 },
      { identity: previous3, file, complexity: 3 },
      { identity: previous4, file, complexity: 5 },
    ],
    [
      { identity: removed, file, complexity: 2, coverage: 1, crap: 2 },
      { identity: previous3, file, complexity: 4, coverage: 1, crap: 4 },
    ],
    [
      { kind: 'removed', identity: removed, rationale: 'Retired empty compatibility map predicate.' },
      {
        kind: 'retained',
        identity: previous3,
        current_identity: removed,
        max_complexity: 3,
        max_crap: 3,
        rationale: 'Existing result predicate shifts lexical position.',
      },
      {
        kind: 'retained',
        identity: previous4,
        current_identity: previous3,
        max_complexity: 5,
        max_crap: 5,
        rationale: 'Existing stage predicate shifts lexical position.',
      },
    ],
    [{ original_path: file, current_path: file, rationale: 'Same module with one retired callable.' }],
    [file],
    [file],
    [],
    [],
    new Map([
      [previous3, { max_complexity: 3, max_crap: 3 }],
      [previous4, { max_complexity: 5, max_crap: 5 }],
    ]),
    {
      source_mapping_kind: 'reviewed-pairs',
      identity_reuses: [],
      cross_role_identity_reuses: [
        {
          identity: removed,
          current_owner_original_identity: previous3,
          rationale: 'Result predicate owns this lexical identity.',
        },
        {
          identity: previous3,
          current_owner_original_identity: previous4,
          rationale: 'Stage predicate owns this lexical identity.',
        },
      ],
    },
  ];
}

test('scoped CRAP v4 keeps retired roles successor-free and retained ceilings with their actual owners', () => {
  const result = scopedCrapDispositionProof(...crossRoleProofInputs());
  expect(result[0]).toEqual({
    kind: 'removed',
    identity: 'src/workflow.ts#predicate2',
    file: 'src/workflow.ts',
    rationale: 'Retired empty compatibility map predicate.',
  });
  expect(result[1]).toMatchObject({
    identity: 'src/workflow.ts#predicate3',
    current_identity: 'src/workflow.ts#predicate2',
    original_source_complexity: 3,
    maximum_complexity: 3,
    maximum_crap: 3,
    complexity: 2,
  });
  expect(result[2]).toMatchObject({
    identity: 'src/workflow.ts#predicate4',
    current_identity: 'src/workflow.ts#predicate3',
    original_source_complexity: 5,
    maximum_complexity: 5,
    maximum_crap: 5,
    complexity: 4,
  });
});

test.each([
  'missing',
  'duplicate',
  'foreign',
  'removed-owner',
  'wrong-owner',
  'surplus',
  'extra-field',
  'inherited-field',
  'empty-rationale',
  'legacy-policy',
  'cap-transfer',
  'uncovered',
] as const)('scoped CRAP v4 rejects %s cross-role claims without waiving ordinary proof', (kind) => {
  const input = crossRoleProofInputs();
  const policy = input[9];

  if (policy?.source_mapping_kind !== 'reviewed-pairs' || !policy.cross_role_identity_reuses)
    throw new Error('Missing cross-role fixture policy');
  const edges = [...policy.cross_role_identity_reuses];
  const first = edges[0]!;

  if (kind === 'missing') edges.pop();

  if (kind === 'duplicate') edges.push(first);

  if (kind === 'foreign') edges[0] = { ...first, identity: 'src/foreign.ts#unknown' };

  if (kind === 'removed-owner') edges[0] = { ...first, current_owner_original_identity: first.identity };

  if (kind === 'wrong-owner') edges[0] = { ...first, current_owner_original_identity: 'src/workflow.ts#predicate4' };

  if (kind === 'surplus') edges.push({ ...first, identity: 'src/workflow.ts#predicate4' });

  if (kind === 'extra-field') Object.assign(first, { unreviewed_claim: true });

  if (kind === 'inherited-field') {
    Object.setPrototypeOf(first, { rationale: first.rationale });
    Reflect.deleteProperty(first, 'rationale');
    Object.assign(first, { unreviewed_claim: true });
  }

  if (kind === 'empty-rationale') edges[0] = { ...first, rationale: ' ' };
  input[9] =
    kind === 'legacy-policy'
      ? { source_mapping_kind: 'reviewed-pairs', identity_reuses: [] }
      : { ...policy, cross_role_identity_reuses: edges };

  if (kind === 'cap-transfer') {
    const retained = input[2][1];

    if (retained?.kind !== 'retained') throw new Error('Missing retained fixture role');
    input[2] = [input[2][0]!, { ...retained, max_complexity: 5, max_crap: 5 }, input[2][2]!];
  }

  if (kind === 'uncovered') input[1] = [{ ...input[1][0]!, coverage: 0 }, input[1][1]!];
  expect(() => scopedCrapDispositionProof(...input)).toThrow();
});

test('scoped CRAP v3 preserves individual frozen caps across a reviewed source split', () => {
  expect(
    scopedCrapDispositionProof(...splitProofInputs()).map((row) => [
      row.identity,
      row.current_identity,
      row.maximum_complexity,
      row.maximum_crap,
    ]),
  ).toEqual([
    ['src/original.ts#alpha', 'src/alpha.ts#alpha', 2, 3],
    ['src/original.ts#beta', 'src/beta.ts#beta', 4, 5],
  ]);
  const legacy = splitProofInputs();
  legacy[9] = { source_mapping_kind: 'one-to-one' };
  expect(() => scopedCrapDispositionProof(...legacy)).toThrow('source mapping');
});

test('scoped CRAP v3 preserves individual frozen caps across a reviewed source merge', () => {
  const input = splitProofInputs();
  input[0] = input[0].map((row, index) => ({
    ...row,
    file: index ? 'src/beta.ts' : 'src/alpha.ts',
    identity: index ? 'src/beta.ts#beta' : 'src/alpha.ts#alpha',
  }));
  input[1] = input[1].map((row, index) => ({
    ...row,
    file: 'src/merged.ts',
    identity: index ? 'src/merged.ts#beta' : 'src/merged.ts#alpha',
  }));
  input[2] = [
    {
      kind: 'retained',
      identity: 'src/alpha.ts#alpha',
      current_identity: 'src/merged.ts#alpha',
      max_complexity: 2,
      max_crap: 3,
      rationale: 'Reviewed alpha merge responsibility.',
    },
    {
      kind: 'retained',
      identity: 'src/beta.ts#beta',
      current_identity: 'src/merged.ts#beta',
      max_complexity: 4,
      max_crap: 5,
      rationale: 'Reviewed beta merge responsibility.',
    },
  ];
  input[3] = ['src/alpha.ts', 'src/beta.ts'].map((file) => ({
    original_path: file,
    current_path: 'src/merged.ts',
    rationale: 'Reviewed source merge.',
  }));
  input[4] = ['src/alpha.ts', 'src/beta.ts'];
  input[5] = ['src/merged.ts'];
  input[8] = new Map([
    ['src/alpha.ts#alpha', { max_complexity: 2, max_crap: 3 }],
    ['src/beta.ts#beta', { max_complexity: 4, max_crap: 5 }],
  ]);
  expect(scopedCrapDispositionProof(...input).map((row) => row.maximum_complexity)).toEqual([2, 4]);
});

test.each([
  'duplicate-edge',
  'foreign-edge',
  'missing-edge',
  'removed-edge',
  'new-edge',
  'cap-transfer',
  'duplicate-original',
] as const)('scoped CRAP v3 rejects %s with complete function budgets', (kind) => {
  const input = splitProofInputs();

  if (kind === 'duplicate-edge') input[3] = [...input[3], input[3][0]!];

  if (kind === 'foreign-edge')
    input[3] = [
      ...input[3],
      { original_path: 'src/foreign.ts', current_path: 'src/alpha.ts', rationale: 'Foreign source must fail.' },
    ];

  if (kind === 'missing-edge') {
    input[3] = [input[3][1]!];
    input[7] = ['src/alpha.ts'];
  }

  if (kind === 'removed-edge') input[6] = ['src/original.ts'];

  if (kind === 'new-edge') input[7] = ['src/alpha.ts'];

  if (kind === 'cap-transfer') {
    const row = input[2][0];

    if (row?.kind !== 'retained') throw new Error('Expected retained fixture role');
    input[2] = [{ ...row, max_complexity: 4, max_crap: 5 }, input[2][1]!];
  }

  if (kind === 'duplicate-original') input[2] = [...input[2], input[2][0]!];
  expect(() => scopedCrapDispositionProof(...input)).toThrow();
});

function reuseProofInputs(): Parameters<typeof scopedCrapDispositionProof> {
  const input = splitProofInputs();
  input[1] = [
    ...input[1],
    { identity: 'src/original.ts#alpha', file: 'src/original.ts', complexity: 1, coverage: 1, crap: 1 },
  ];
  input[2] = [
    ...input[2],
    {
      kind: 'new',
      identity: 'src/original.ts#alpha',
      max_complexity: 1,
      max_crap: 1,
      rationale: 'Separately capped thin caller with the original name.',
    },
  ];
  input[3] = [
    ...input[3],
    {
      original_path: 'src/original.ts',
      current_path: 'src/original.ts',
      rationale: 'Original module retains only a new adapter.',
    },
  ];
  input[5] = [...input[5], 'src/original.ts'];
  input[9] = {
    source_mapping_kind: 'reviewed-pairs',
    identity_reuses: [
      {
        original_identity: 'src/original.ts#alpha',
        successor_identity: 'src/alpha.ts#alpha',
        rationale: 'Original implementation moves; its name belongs to an independent thin adapter.',
      },
    ],
  };

  return input;
}

test('scoped CRAP v3 binds a reused adapter name to its retained implementation successor', () => {
  expect(scopedCrapDispositionProof(...reuseProofInputs()).map((row) => [row.kind, row.maximum_complexity])).toEqual([
    ['retained', 2],
    ['retained', 4],
    ['new', 1],
  ]);
});

test('scoped CRAP v3 requires explicit Source additions/removals rather than missing edges', () => {
  const input = splitProofInputs();
  input[0] = [input[0][0]!, { identity: 'src/retired.ts#old', file: 'src/retired.ts', complexity: 4 }];
  input[1] = [input[1][0]!, { identity: 'src/new.ts#new', file: 'src/new.ts', complexity: 1, coverage: 1, crap: 1 }];
  input[2] = [
    input[2][0]!,
    { kind: 'removed', identity: 'src/retired.ts#old', rationale: 'Reviewed retirement without allowance transfer.' },
    {
      kind: 'new',
      identity: 'src/new.ts#new',
      max_complexity: 1,
      max_crap: 1,
      rationale: 'Independent new module with its own ceiling.',
    },
  ];
  input[3] = [input[3][0]!];
  input[4] = ['src/original.ts', 'src/retired.ts'];
  input[5] = ['src/alpha.ts', 'src/new.ts'];
  input[8] = new Map([['src/original.ts#alpha', { max_complexity: 2, max_crap: 3 }]]);
  expect(() => scopedCrapDispositionProof(...input)).toThrow('partition exact source inventories');
  input[6] = ['src/retired.ts'];
  input[7] = ['src/new.ts'];
  expect(scopedCrapDispositionProof(...input).map((row) => row.kind)).toEqual(['retained', 'removed', 'new']);
});

test('scoped CRAP v3 reuses an adapter identity independently of disposition order', () => {
  const input = reuseProofInputs();
  input[0] = [...input[0], { identity: 'src/original.ts#discarded', file: 'src/original.ts', complexity: 1 }];
  input[2] = [
    input[2][2]!,
    {
      kind: 'removed',
      identity: 'src/original.ts#discarded',
      rationale: 'Reviewed independent removal with no ceiling transfer.',
    },
    ...input[2].slice(0, 2),
  ];
  expect(scopedCrapDispositionProof(...input).map((row) => row.kind)).toEqual([
    'new',
    'removed',
    'retained',
    'retained',
  ]);
  input[2] = [
    ...input[2],
    {
      kind: 'removed',
      identity: 'src/original.ts#alpha',
      rationale: 'A retained implementation cannot also be removed.',
    },
  ];
  expect(() => scopedCrapDispositionProof(...input)).toThrow();
});

test.each([
  'missing',
  'duplicate',
  'foreign',
  'same-identity',
  'wrong-successor',
  'no-adapter',
  'uncapped-adapter',
] as const)('scoped CRAP v3 rejects %s identity reuse', (kind) => {
  const input = reuseProofInputs();

  const reuse = {
    original_identity: 'src/original.ts#alpha',
    successor_identity: 'src/alpha.ts#alpha',
    rationale: 'Explicit reviewed implementation and new adapter roles.',
  };

  if (kind === 'missing') input[9] = { source_mapping_kind: 'reviewed-pairs', identity_reuses: [] };

  if (kind === 'duplicate') input[9] = { source_mapping_kind: 'reviewed-pairs', identity_reuses: [reuse, reuse] };

  if (kind === 'foreign')
    input[9] = {
      source_mapping_kind: 'reviewed-pairs',
      identity_reuses: [{ ...reuse, original_identity: 'src/foreign.ts#alpha' }],
    };

  if (kind === 'same-identity')
    input[9] = {
      source_mapping_kind: 'reviewed-pairs',
      identity_reuses: [{ ...reuse, successor_identity: reuse.original_identity }],
    };

  if (kind === 'wrong-successor')
    input[9] = {
      source_mapping_kind: 'reviewed-pairs',
      identity_reuses: [{ ...reuse, successor_identity: 'src/beta.ts#beta' }],
    };

  if (kind === 'no-adapter') {
    input[1] = input[1].slice(0, 2);
    input[2] = input[2].slice(0, 2);
  }

  if (kind === 'uncapped-adapter')
    input[2] = [
      ...input[2].slice(0, 2),
      {
        kind: 'new',
        identity: 'src/original.ts#alpha',
        max_complexity: 11,
        max_crap: 11,
        rationale: 'An adapter cannot inherit an original allowance.',
      },
    ];
  expect(() => scopedCrapDispositionProof(...input)).toThrow();
});

// Controlled post-validation CLI units: Git, maintained inventory and the report
// validator are mocked in an isolated child. Runtime tool dependencies are not
// numeric subjects. These counters are synthetic unit data, never accepted
// current/published coverage, frozen budgets, or mutation evidence.
for (const scenario of [
  'rename',
  'removal',
  'plan-byte-swap',
  'uncovered',
  'frozen-ceiling',
  'missing-map',
  'baseline-cc-drift',
  'runtime-valid',
  'runtime-ancestor-symlink',
  'runtime-final-symlink',
  'runtime-traversal',
  'runtime-absolute',
  'runtime-nonstring',
  'runtime-missing-file',
  'runtime-directory',
] as const) {
  test(`CRAP correspondence and byte custody after validated-input boundary: ${scenario}`, () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'crap-correspondence-unit-'));
    let passed = false;

    try {
      const candidate = path.join(root, 'packages/agent');
      const baseline = path.join(root, 'baseline/packages/agent');
      const oldFile = 'src/old.ts';

      const file = ['plan-byte-swap', 'uncovered', 'frozen-ceiling', 'missing-map', 'baseline-cc-drift'].includes(
        scenario,
      )
        ? oldFile
        : 'src/new.ts';

      const source = 'export function compute(): number { return 1; }\n';

      const newSource =
        scenario === 'removal'
          ? 'export function added(): number { return 1; }\n'
          : scenario === 'frozen-ceiling'
            ? 'export function compute(flag: boolean): number { if (flag) return 1; else return 2; }\n'
            : source;

      const oldRow = functionInventory(source, oldFile)[0];
      const newRow = functionInventory(newSource, file)[0];

      if (!oldRow || !newRow) throw new Error('Missing owned unit function.');

      const write = (target: string, value: string | Uint8Array) => {
        mkdirSync(path.dirname(target), { recursive: true });
        writeFileSync(target, value);
      };

      for (const [relative, bytes] of tools) write(path.join(candidate, relative), bytes);
      write(path.join(candidate, 'package.json'), JSON.stringify({ type: 'module', files: ['src/**'] }));
      write(path.join(candidate, 'bunfig.toml'), '[test]\n');
      write(path.join(candidate, file), newSource);
      linkCoverageDependencies(candidate, packageRoot);
      const testFile = 'tests/unit.test.ts';
      const testSource = '// controlled selected input, not a real executed baseline\n';

      const oldInputs = {
        sources: [{ path: oldFile, sha256: sha256(source) }],
        tests: [testFile],
        test_inputs: [{ path: testFile, sha256: sha256(testSource) }],
        tool_inputs: [],
        source_fingerprint: 'unit-source',
        test_fingerprint: 'unit-test',
        tool_fingerprint: 'unit-tool',
        test_selection: { mode: 'published-baseline-bun-native', tests: [testFile] },
        input_bytes: {},
      };

      const baselineReport = {
        ...oldInputs,
        coverage: { [path.join(baseline, oldFile)]: unitCounters(path.join(baseline, oldFile), source) },
      };

      const baselinePath = path.join(baseline, 'coverage/bun-unified/coverage-final.json');
      const baselineBytes = JSON.stringify(baselineReport);
      write(baselinePath, baselineBytes);
      const currentData = unitCounters(path.join(candidate, file), newSource);

      if (scenario === 'uncovered') currentData.f['0'] = 0;

      const currentReport = {
        ...oldInputs,
        schema: 'unit-only',
        run_id: 'unit-only',
        coverage: { [path.join(candidate, file)]: currentData },
      };

      const currentInputs = { ...oldInputs, input_bytes: { [file]: newSource } };
      const { runtimeScenario, retainedRuntimePath, runtimeReference } = prepareCrapRuntimeFixture(scenario, root);

      const planWithRuntimeReference = {
        schema: 'VidaCrapBudgetPlan/v1',
        baseline_ref: 'b549951',
        baseline_coverage_report_ref: path.relative(root, baselinePath),
        baseline_coverage_report_sha256: sha256(baselineBytes),
      };

      if (runtimeScenario)
        Object.assign(planWithRuntimeReference, { baseline_runtime_executable_ref: runtimeReference });

      const plan = Object.assign(planWithRuntimeReference, {
        baseline_functions:
          scenario === 'removal'
            ? []
            : [
                {
                  identity: oldRow.identity,
                  current_identity: newRow.identity,
                  baseline_complexity: scenario === 'baseline-cc-drift' ? 2 : 1,
                  baseline_coverage: 1,
                  baseline_crap: scenario === 'baseline-cc-drift' ? 2 : 1,
                  max_complexity: scenario === 'baseline-cc-drift' ? 2 : 1,
                  max_crap: scenario === 'baseline-cc-drift' ? 2 : 1,
                  rationale: 'reviewed unit correspondence',
                },
              ],
        new_functions:
          scenario === 'removal'
            ? [{ identity: newRow.identity, max_complexity: 1, max_crap: 1, rationale: 'reviewed unit addition' }]
            : [],
        removed_functions:
          scenario === 'removal' ? [{ identity: oldRow.identity, rationale: 'reviewed unit removal' }] : [],
        new_sources: file === oldFile ? [] : [{ path: file, rationale: 'reviewed unit source addition' }],
        removed_sources: file === oldFile ? [] : [{ path: oldFile, rationale: 'reviewed unit source removal' }],
      });

      const planPath = path.join(root, 'unit-plan.json');
      const planBytes = JSON.stringify(plan);
      write(planPath, planBytes);

      const payload = {
        root,
        currentFile: file,
        baselinePath,
        oldInputs,
        currentInputs,
        baselineReport,
        currentReport,
        canonicalSourceMaps:
          scenario === 'missing-map'
            ? {}
            : { [path.join(candidate, file)]: instrumentSource(path.join(candidate, file), newSource).fileCoverage },
        planPath,
        runtimeScenario,
        expectedHistoricalRuntimePath: scenario === 'runtime-valid' ? retainedRuntimePath : null,
        replacement: JSON.stringify({ ...plan, schema: 'changed-after-plan-read' }),
        swap: scenario === 'plan-byte-swap',
        gitFiles: { 'package.json': JSON.stringify({ files: ['src/**'] }), [oldFile]: source, [testFile]: testSource },
      };

      write(path.join(candidate, 'unit-payload.json'), JSON.stringify(payload));
      const preload = path.join(candidate, 'unit-preload.ts');
      write(
        preload,
        `import { mock } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
const data = JSON.parse(readFileSync(new URL('./unit-payload.json', import.meta.url), 'utf8'));
const gitCalls = new Map<string, number>();
const historicalRuntimeCalls: string[] = [];
const actual = await import('node:child_process');
const inventoryPath = fileURLToPath(new URL('./tooling/maintained-source-inventory.ts', import.meta.url));
const actualInventory = await import(inventoryPath);
mock.module(inventoryPath, () => ({ ...actualInventory, maintainedSourceInventory() {
  return { mutationSources: [data.currentFile] };
} }));
mock.module('node:child_process', () => ({ ...actual, spawnSync(command: string, args: string[], options: {encoding?: string}) {
  if (command !== 'git') throw new Error('Unexpected unit command: ' + command);
  const key = JSON.stringify(args); gitCalls.set(key, (gitCalls.get(key) ?? 0) + 1);
  let text: string;
  if (args[0] === 'rev-parse') text = args.includes('--show-toplevel') ? data.root + '\\n' : 'b549951-unit-commit\\n';
  else if (args[0] === 'ls-tree') text = args.includes('packages/agent/tests') ? 'packages/agent/tests/unit.test.ts\\n' : 'packages/agent/src/old.ts\\n';
  else if (args[0] === 'show') {
    const relative = args[1]!.replace('b549951:packages/agent/', '');
    if (relative === 'src/new.ts') return { status: 128, signal: null, stdout: Buffer.alloc(0), stderr: 'path does not exist in b549951' };
    if (!(relative in data.gitFiles)) throw new Error('Unexpected unit Git input: ' + relative);
    text = data.gitFiles[relative];
  } else throw new Error('Unexpected unit Git operation.');
  return { status: 0, signal: null, stdout: options.encoding === 'utf8' ? text : Buffer.from(text), stderr: '' };
} }));
mock.module(fileURLToPath(new URL('./tooling/bun-coverage-report-validator.ts', import.meta.url)), () => ({ async validateCoverageReport(reportPath: string) {
  if (reportPath === data.baselinePath) {
    if (data.swap) writeFileSync(data.planPath, data.replacement);
    return { report: data.baselineReport, coverage: data.baselineReport.coverage, inputs: data.oldInputs };
  }
  return { report: data.currentReport, coverage: data.currentReport.coverage, canonical_source_maps: data.canonicalSourceMaps, inputs: { ...data.currentInputs, input_bytes: Object.fromEntries(Object.entries(data.currentInputs.input_bytes).map(([file, text]) => [file, Buffer.from(text as string)])) } };
}, async validateHistoricalBaselineCoverageReport(reportPath: string, _packageRoot: string, runtimePath: string) {
  historicalRuntimeCalls.push(runtimePath);
  if (reportPath !== data.baselinePath) throw new Error('Historical runtime override used for the wrong report.');
  return { report: data.baselineReport, coverage: data.baselineReport.coverage, inputs: data.oldInputs };
} }));
process.on('exit', () => {
  writeFileSync(new URL('./unit-git-calls.json', import.meta.url), JSON.stringify([...gitCalls]));
  writeFileSync(new URL('./unit-historical-runtime-calls.json', import.meta.url), JSON.stringify(historicalRuntimeCalls));
});
`,
      );

      const result = spawnSync(process.execPath, ['--preload', preload, path.join(candidate, 'tooling/crap-gate.ts')], {
        cwd: candidate,
        encoding: 'utf8',
        timeout: 20_000,
        maxBuffer: 1024 * 1024,
        env: { ...process.env, BUN_OPTIONS: '', VIDA_BUN_COVERAGE_ROOT: candidate, VIDA_CRAP_BUDGET_PLAN: planPath },
      });

      write(path.join(root, 'child.stdout'), result.stdout);
      write(path.join(root, 'child.stderr'), result.stderr);
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();

      if (
        scenario === 'uncovered' ||
        scenario === 'frozen-ceiling' ||
        scenario === 'missing-map' ||
        scenario === 'baseline-cc-drift' ||
        (scenario.startsWith('runtime-') && scenario !== 'runtime-valid')
      ) {
        expect(result.status).toBe(1);

        const denial =
          scenario === 'uncovered'
            ? 'Coverage is not exact 100%'
            : scenario === 'missing-map'
              ? 'Canonical Source coverage map is missing'
              : scenario === 'baseline-cc-drift'
                ? 'Frozen baseline values differ from actual coverage evidence'
                : scenario === 'runtime-traversal'
                  ? 'Historical baseline runtime must remain inside the Source repository.'
                  : scenario === 'runtime-nonstring'
                    ? 'Historical baseline runtime reference is invalid.'
                    : scenario === 'runtime-absolute'
                      ? 'Historical baseline runtime reference is invalid.'
                      : scenario === 'runtime-missing-file'
                        ? 'ENOENT'
                        : scenario.startsWith('runtime-')
                          ? 'Historical baseline runtime must be an in-repository regular file, not a symlink.'
                          : 'Existing function exceeds its frozen complexity/CRAP budget';

        expect(result.stderr).toContain(denial);

        if (scenario.startsWith('runtime-')) {
          const calls: unknown = JSON.parse(
            readFileSync(path.join(candidate, 'unit-historical-runtime-calls.json'), 'utf8'),
          );

          expect(calls).toEqual([]);
          const errorLines = result.stderr.split('\n').filter((line) => /^(?:error: |ENOENT: )/u.test(line));
          expect(errorLines).toHaveLength(1);
          expect(errorLines[0]).toContain(denial);
        }
      } else {
        expect(result.status).toBe(0);
        const report: unknown = JSON.parse(result.stdout);
        expect(report).toHaveProperty('budget_plan_sha256', sha256(planBytes));

        if (scenario === 'removal')
          expect(report).toHaveProperty(
            'functions',
            expect.arrayContaining([expect.objectContaining({ identity: oldRow.identity, status: 'removed' })]),
          );
        else
          expect(report).toHaveProperty(
            'functions',
            expect.arrayContaining([
              expect.objectContaining({ identity: oldRow.identity, current_identity: newRow.identity }),
            ]),
          );
        const calls: unknown = JSON.parse(readFileSync(path.join(candidate, 'unit-git-calls.json'), 'utf8'));
        expect(calls).toEqual(
          expect.arrayContaining([[JSON.stringify(['show', 'b549951:packages/agent/' + oldFile]), 1]]),
        );

        if (scenario === 'plan-byte-swap') expect(readFileSync(planPath, 'utf8')).toBe(payload.replacement);

        if (scenario === 'runtime-valid') {
          const calls: unknown = JSON.parse(
            readFileSync(path.join(candidate, 'unit-historical-runtime-calls.json'), 'utf8'),
          );

          expect(calls).toEqual([payload.expectedHistoricalRuntimePath]);
        }
      }

      if (scenario === 'baseline-cc-drift') {
        expect(readFileSync(baselinePath)).toEqual(Buffer.from(baselineBytes));
        expect(plan.baseline_functions[0]?.baseline_complexity).toBe(2);
        expect(sha256(readFileSync(baselinePath))).toBe(plan.baseline_coverage_report_sha256);
      }

      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true, force: true });
      else console.error('Preserved failed CRAP post-validation unit at ' + root);
    }
  });
}
