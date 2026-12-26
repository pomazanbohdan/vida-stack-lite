import { expect } from 'bun:test';
import {
  contourAttempts as observe,
  mergeContourProgress as merge,
  renderContourProgress as render,
} from '../../tooling/contour-progress.ts';
import * as data from './contour-progress-fixture.ts';

const { receipt, frozenCrap, frozenCrapV2, coverageWithTwoFunctions } = data;

const invalidMeasurements = [
  ['new-original-field', 1, { original_source_complexity: 1 }],
  ['removed-current-field', 2, { complexity: 1 }],
  ['budget-bound', 0, { maximum_complexity: 2 }],
  ['non-integer-complexity', 0, { complexity: 2.5 }],
  ['non-integer-original-complexity', 0, { original_source_complexity: 4.5 }],
  ['non-integer-budget', 0, { maximum_complexity: 2.5 }],
  ['nonpositive-crap-budget', 0, { maximum_crap: 0 }],
  ['nonfinite-crap', 0, { crap: Number.POSITIVE_INFINITY }],
  ['crap-budget-bound', 0, { maximum_crap: 2 }],
  ['retained-crap-mismatch', 0, { crap: 2 }],
  ['new-crap-mismatch', 1, { crap: 1 }],
  ['new-cap-too-high', 1, { maximum_complexity: 11 }],
  ['new-crap-cap-too-high', 1, { maximum_crap: 11 }],
  ['new-cap-noninteger', 1, { maximum_crap: 2.5 }],
  ['incomplete-coverage', 1, { coverage: 0.5 }],
] as const;

export function reject(kind: string) {
  const crap = frozenCrapV2(coverageWithTwoFunctions());

  const edit = invalidMeasurements.find(([name]) => name === kind);

  if (edit) Object.assign(crap.functions[edit[1]]!, edit[2]);
  else if (kind === 'source-map') crap.source_mappings[0]!.current_path = 'src/other.ts';
  else if (kind === 'source-overlap') crap.source_mappings.push({ ...crap.source_mappings[0]! });
  else if (kind === 'function-overlap') {
    const retained = crap.functions[0]!;

    if (retained.kind === 'removed') throw new Error('The first scoped CRAP fixture function must be retained.');
    const retainedCurrent = retained.current_identity;
    Object.assign(crap.functions[1]!, { identity: retainedCurrent, current_identity: retainedCurrent });
  }

  if (kind === 'shared-identity-reset') {
    const file = 'src/config/host-capability.ts';
    crap.original_sources.push(data.digest(file, 'e'));
    crap.functions.push({
      kind: 'removed',
      identity: `${file}#new-function`,
      file,
      rationale: 'A shared identity must not reset its retained ceiling.',
    });
  }

  if (kind === 'short-rationale') Object.assign(crap.functions[1]!, { rationale: 'short' });
  expect(() => observe(crap, receipt)).toThrow();
}

export function metadata(kind: string) {
  const crap = frozenCrap();

  if (kind === 'malformed') crap.full_qualification = true;
  else if (kind === 'selection-mode') crap.test_selection.mode = 'full-current-test-set';
  else Object.assign(crap, { global_qualification_accepted: true });
  expect(() => observe(crap, receipt)).toThrow();
}

export const cases = {
  'scoped CRAP v1 rejects measurements that contradict their original Source ceilings'() {
    const cases = [
      { original_source_complexity: 3 },
      { maximum_complexity: 3 },
      { conservative_crap_ceiling: 3 },
      { maximum_crap: 1 },
      { maximum_crap: 2.5 },
      { complexity: 3, crap: 3 },
      { complexity: 1, crap: 2 },
      { complexity: 1.5, crap: 1.5 },
    ];

    for (const changed of cases) {
      const report = frozenCrap();
      Object.assign(report.functions[0]!, changed);
      expect(() => observe(report, receipt)).toThrow(
        'Scoped CRAP v1 measurements exceed their original Source ceilings.',
      );
    }

    const valid = frozenCrap();
    valid.functions[0]!.maximum_crap = 12;
    expect(observe(valid, receipt)).toHaveLength(1);
    valid.functions[0]!.rationale = '   ';
    expect(() => observe(valid, receipt)).toThrow('Scoped CRAP v1 rationale is empty.');
  },
  'v2 projects retained and new measurements while excluding removed roles from current maxima'() {
    const c = coverageWithTwoFunctions();
    const crap = frozenCrapV2(c);
    const [attempt] = observe(crap, receipt);
    expect(attempt).toBeDefined();

    if (!attempt) throw new Error('v2 CRAP projection missing');
    expect(attempt.producer_schema).toBe('VidaScopedCrapBudgetReport/v2');
    expect(attempt.lane).toBe('frozen-crap');
    expect(attempt.function_count).toBe(2);
    expect(attempt.max_cc).toBe(3);
    expect(attempt.max_entry_crap).toBe(3);
    expect(attempt.accepted).toBe(true);

    const snapshot = merge(data.empty, [
      ...data.boundCoverage(c),
      ...observe(data.mutation(), receipt),
      ...observe(crap, receipt),
    ]);

    const report = render(snapshot);
    expect(report).toContain(data.frozenTriples(1));
    expect(report).toContain('Current freshness: unverified');
    expect(report).toContain('qualification: pending');
  },
  'v2 accepts a pure original Source removal with no function row for that file'() {
    const crap = frozenCrapV2();
    crap.original_sources.push(data.digest('src/config/retired-empty.ts', 'e'));
    const [attempt] = observe(crap, receipt);
    expect(attempt?.accepted).toBe(true);
    expect(attempt?.function_count).toBe(2);
  },
  'v2 accepts a pure current Source addition with no original Source mapping'() {
    const crap = frozenCrapV2();
    crap.original_sources = [];
    crap.source_mappings = [];
    crap.functions = [
      {
        kind: 'new',
        identity: 'src/config/host-capability.ts#new-function',
        current_identity: 'src/config/host-capability.ts#new-function',
        maximum_complexity: 2,
        maximum_crap: 3,
        complexity: 2,
        coverage: 1,
        crap: 2,
        rationale: 'New source has a bounded reviewed function.',
      },
    ];
    const [attempt] = observe(crap, receipt);
    expect(attempt?.accepted).toBe(true);
    expect(attempt?.function_count).toBe(1);
  },
};
