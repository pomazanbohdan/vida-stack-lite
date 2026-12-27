import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sha256 } from '../tooling/bun-coverage-evidence.ts';
import { runCorrespondence } from './helpers/crap-correspondence-cli.ts';
import { splitProofInputs, crossRoleProofInputs, reuseProofInputs } from './helpers/crap-correspondence-proofs.ts';
import {
  assertPublishedToolInputs,
  assertReviewedCurrentSourceBindings,
  latestScopedCrapBudgetRef,
  matchesBudgetDelta,
  scopedCrapDispositionProof,
} from '../tooling/crap-gate.ts';

test('budget deltas match exact identities independently of insertion order and locale', () => {
  const a = 'requireCompletedSnapshotObservations';
  const b = 'requireCompleteHostSnapshot';
  const actual = new Set([a, 'kept', b]);
  const retained = new Set(['kept', 'other']);
  const matches = (...ids: string[]) => matchesBudgetDelta(actual, retained, new Map(ids.map((id) => [id, 1])));

  expect(matches(b, a)).toBe(true);
  expect(matches(a, 'kept')).toBe(false);
  expect(matches(a)).toBe(false);
  expect(matches(a, b, 'other')).toBe(false);
});

test('only declared measurement tools absent from the published package may supply overlay bytes', () => {
  const check = (file: string, original: string | null, contract = false) => {
    const entry = { path: file, sha256: sha256('overlay') };
    assertPublishedToolInputs(
      {
        tool_inputs: [entry],
        test_selection: {
          mode: 'published-baseline-bun-native',
          tests: [],
          published_contract_inputs: contract ? [entry] : [],
        },
      },
      () => original,
    );
  };

  const tool = 'src/contracts/check-primitives.ts';
  check(tool, null);
  expect(() => check(tool, 'published')).toThrow(/differs from the selected commit/);
  expect(() => check(tool, null, true)).toThrow(/differs from the selected commit/);
  expect(() => check('schemas/unrelated.json', null)).toThrow(/differs from the selected commit/);
  expect(() => check('tooling/unrelated.ts', null)).toThrow(/differs from the selected commit/);
  expect(() => check('package.json', null)).toThrow(/differs from the selected commit/);
});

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

  const a = { file: 'src/a.ts', sha256: digestA };
  const b = { file: 'src/b.ts', sha256: digestB };
  const review = { current_source_bindings: [b, a] };
  const mismatch = 'exact current Source selection and bytes';
  const duplicate = 'duplicate paths';
  expect(() => assertReviewedCurrentSourceBindings(review, selected, current)).not.toThrow();

  for (const [candidate, sources, reason] of [
    [{}, current, 'explicit current Source bindings'],
    [{ current_source_bindings: [a] }, current, mismatch],
    [{ current_source_bindings: [b, a, a] }, current, duplicate],
    [{ current_source_bindings: [b, a, { file: 'src/c.ts', sha256: 'c'.repeat(64) }] }, current, mismatch],
    [{ current_source_bindings: [{ ...a, sha256: '0'.repeat(64) }, b] }, current, mismatch],
    [review, [...current, current[0]], duplicate],
    [review, [{ ...current[0], sha256: '0'.repeat(64) }, current[1]], mismatch],
    [{ current_source_bindings: [{ ...a, extra: true }, a] }, current, 'binding is malformed'],
  ] as const)
    expect(() => assertReviewedCurrentSourceBindings(candidate, selected, sources)).toThrow(reason);
});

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

  const reason = {
    missing: 'reuse inventory is incomplete',
    'legacy-policy': 'cannot reset a shared original/current identity',
    'cap-transfer': 'retained ceilings differ from frozen caps',
    uncovered: 'retained current function is uncovered',
    'extra-field': 'reuse record is malformed',
    'inherited-field': 'reuse record is malformed',
    'empty-rationale': 'reuse record is malformed',
  };

  const expected =
    kind === 'duplicate' ||
    kind === 'foreign' ||
    kind === 'removed-owner' ||
    kind === 'wrong-owner' ||
    kind === 'surplus'
      ? 'does not bind its actual retained owner'
      : reason[kind];

  expect(() => scopedCrapDispositionProof(...input)).toThrow(expected);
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
  const result = scopedCrapDispositionProof(...splitProofInputs('merge'));
  expect(result.map((row) => [row.identity, row.current_identity, row.maximum_complexity, row.maximum_crap])).toEqual([
    ['src/alpha.ts#alpha', 'src/merged.ts#alpha', 2, 3],
    ['src/beta.ts#beta', 'src/merged.ts#beta', 4, 5],
  ]);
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

  const expected = {
    'duplicate-edge': 'source mapping is invalid',
    'foreign-edge': 'source mapping is invalid',
    'missing-edge': 'retained correspondence is missing',
    'duplicate-original': 'retained correspondence is missing',
    'removed-edge': 'do not partition exact source inventories',
    'new-edge': 'do not partition exact source inventories',
    'cap-transfer': 'retained ceilings differ from frozen caps',
  };

  expect(() => scopedCrapDispositionProof(...input)).toThrow(expected[kind]);
});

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
  expect(() => scopedCrapDispositionProof(...input)).toThrow('removed function is missing or duplicated');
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

  const invalid = {
    missing: [],
    duplicate: [reuse, reuse],
    foreign: [{ ...reuse, original_identity: 'src/foreign.ts#alpha' }],
    'same-identity': [{ ...reuse, successor_identity: reuse.original_identity }],
    'wrong-successor': [{ ...reuse, successor_identity: 'src/beta.ts#beta' }],
  };

  if (kind !== 'no-adapter' && kind !== 'uncapped-adapter')
    input[9] = { source_mapping_kind: 'reviewed-pairs', identity_reuses: invalid[kind] };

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

  const expected =
    kind === 'missing'
      ? 'cannot reset a shared original/current identity'
      : kind === 'uncapped-adapter'
        ? 'new function has no independently published positive caps'
        : 'identity reuse does not bind a retained successor';

  expect(() => scopedCrapDispositionProof(...input)).toThrow(expected);
});

const runtimeFileDenial = 'Historical baseline runtime must be an in-repository regular file, not a symlink.';
const referenceDenial = 'Historical baseline runtime reference is invalid.';

const denials: ReadonlyMap<string, string> = new Map([
  ['uncovered', 'Coverage is not exact 100%'],
  ['missing-map', 'Canonical Source coverage map is missing'],
  ['baseline-cc-drift', 'Frozen baseline values differ from actual coverage evidence'],
  ['frozen-ceiling', 'Existing function exceeds its frozen complexity/CRAP budget'],
  ['runtime-traversal', 'Historical baseline runtime must remain inside the Source repository.'],
  ['runtime-nonstring', referenceDenial],
  ['runtime-absolute', referenceDenial],
  ['runtime-missing-file', 'ENOENT'],
  ['runtime-ancestor-symlink', runtimeFileDenial],
  ['runtime-final-symlink', runtimeFileDenial],
  ['runtime-directory', runtimeFileDenial],
]);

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
      const { result, calls, oldFile, oldRow, newRow, plan, planBytes, baselineBytes, payload } = runCorrespondence(
        root,
        scenario,
      );

      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      const denial = denials.get(scenario);

      if (denial) {
        expect(result.status).toBe(1);
        expect(result.stderr).toContain(denial);

        if (scenario.startsWith('runtime-')) {
          const history: unknown = JSON.parse(calls('historical-runtime'));
          expect(history).toEqual([]);
          const errorLines = result.stderr.split('\n').filter((line) => /^(?:error: |ENOENT: )/u.test(line));
          expect(errorLines).toHaveLength(1);
          expect(errorLines[0]).toContain(denial);
        }
      } else {
        expect(result.status).toBe(0);
        const report: unknown = JSON.parse(result.stdout);
        expect(report).toHaveProperty('budget_plan_sha256', sha256(planBytes));

        const correspondence =
          scenario === 'removal'
            ? { identity: oldRow.identity, status: 'removed' }
            : { identity: oldRow.identity, current_identity: newRow.identity };

        expect(report).toHaveProperty('functions', expect.arrayContaining([expect.objectContaining(correspondence)]));
        const git: unknown = JSON.parse(calls('git'));
        expect(git).toEqual(
          expect.arrayContaining([[JSON.stringify(['show', 'b549951:packages/agent/' + oldFile]), 1]]),
        );

        if (scenario === 'plan-byte-swap') expect(readFileSync(payload.planPath, 'utf8')).toBe(payload.replacement);

        if (scenario === 'runtime-valid') {
          const history: unknown = JSON.parse(calls('historical-runtime'));
          expect(history).toEqual([payload.expectedHistoricalRuntimePath]);
        }
      }

      if (scenario === 'baseline-cc-drift') {
        const bytes = readFileSync(payload.baselinePath);
        expect(bytes).toEqual(Buffer.from(baselineBytes));
        expect(plan.baseline_functions[0]?.baseline_complexity).toBe(2);
        expect(sha256(bytes)).toBe(plan.baseline_coverage_report_sha256);
      }

      passed = true;
    } finally {
      if (passed) rmSync(root, { recursive: true, force: true });
      else console.error('Preserved failed CRAP post-validation unit at ' + root);
    }
  });
}
