import { expect } from 'bun:test';
import { contourAttempts, mergeContourProgress } from '../../tooling/contour-progress.ts';
import { receipt, empty } from './contour-progress-fixture.ts';
import {
  type ScopedCrapFunctionFixture,
  currentScopedCrapFunction,
  mainConfigAddedSources,
  frozenCrapV3,
  frozenCrapV4,
  frozenCrapV3WithAdapter,
} from './contour-progress-budgets.ts';

export function crossRoleFailure(kind: string) {
  const report = frozenCrapV4();
  const malformedList = { ...report, cross_role_identity_reuses: {} };
  const first = report.cross_role_identity_reuses[0]!;

  if (kind === 'missing-field') Reflect.deleteProperty(report, 'cross_role_identity_reuses');
  else if (kind === 'missing-edge') report.cross_role_identity_reuses.pop();
  else if (kind === 'duplicate') report.cross_role_identity_reuses.push({ ...first });
  else if (kind === 'foreign') first.identity = 'src/foreign.ts#role';
  else if (kind === 'wrong-owner') first.current_owner_original_identity = 'src/config/runtime-config.ts#predicate4';
  else if (kind === 'removed-owner') first.current_owner_original_identity = first.identity;
  else if (kind === 'surplus')
    report.cross_role_identity_reuses.push({ ...first, identity: 'src/config/runtime-config.ts#predicate4' });
  else if (kind === 'extra-field') Object.assign(first, { unreviewed_claim: true });
  else if (kind === 'inherited-field') {
    Object.setPrototypeOf(first, { rationale: first.rationale });
    Reflect.deleteProperty(first, 'rationale');
    Object.assign(first, { unreviewed_claim: true });
  }

  if (kind === 'cap-transfer') currentScopedCrapFunction(report.functions[0]!).maximum_complexity = 6;
  else if (kind === 'uncovered') currentScopedCrapFunction(report.functions[0]!).coverage = 0;
  else if (kind === 'legacy-version') report.schema = 'VidaScopedCrapBudgetReport/v3';
  expect(() => contourAttempts(kind === 'malformed-list' ? malformedList : report, receipt)).toThrow();
}

export function claim(kind: string) {
  const report = frozenCrapV3();

  if (kind === 'duplicate-edge') report.source_mappings.push({ ...report.source_mappings[0]! });
  else if (kind === 'foreign-edge')
    report.source_mappings.push({
      original_path: 'src/foreign.ts',
      current_path: 'src/config/runtime-config.ts',
      rationale: 'Foreign source endpoint.',
    });

  if (kind === 'missing-pair') report.source_mappings.splice(1, 1);
  else if (kind === 'cap-transfer') currentScopedCrapFunction(report.functions[2]!).maximum_complexity = 4;
  else if (kind === 'duplicate-function') report.functions.push({ ...report.functions[0]! });
  else if (kind === 'missing-kind') Reflect.deleteProperty(report, 'source_mapping_kind');
  else if (kind === 'missing-reuses') Reflect.deleteProperty(report, 'identity_reuses');
  else if (kind === 'extra-field') Object.assign(report, { unreviewed_claim: true });
  expect(() => contourAttempts(report, receipt)).toThrow();
}

export function invalidDisposition(kind: string) {
  const report = frozenCrapV3();

  if (kind === 'missing-new') Reflect.deleteProperty(report, 'new_source_paths');
  else if (kind === 'missing-removed') Reflect.deleteProperty(report, 'removed_source_paths');
  else if (kind === 'mapped-new') report.new_source_paths.push('src/config/project-context.ts');
  else if (kind === 'mapped-removed') report.removed_source_paths.push('src/config/runtime-config.ts');
  else if (kind === 'duplicate-inventory') report.sources.push({ ...report.sources[0]! });
  else if (kind === 'downgrade') report.schema = 'VidaScopedCrapBudgetReport/v2';
  expect(() => contourAttempts(report, receipt)).toThrow();
}

export function reuse(kind: string) {
  const report = frozenCrapV3WithAdapter();

  if (kind === 'missing') report.identity_reuses = [];
  else if (kind === 'duplicate') report.identity_reuses.push({ ...report.identity_reuses[0]! });
  else if (kind === 'foreign') report.identity_reuses[0]!.original_identity = 'src/foreign.ts#caller';
  else if (kind === 'same-identity')
    report.identity_reuses[0]!.successor_identity = report.identity_reuses[0]!.original_identity;
  else if (kind === 'wrong-successor')
    report.identity_reuses[0]!.successor_identity = 'src/config/project-context.ts#other';
  else if (kind === 'no-adapter') report.functions.pop();
  else if (kind === 'uncapped-adapter') currentScopedCrapFunction(report.functions[3]!).maximum_complexity = 11;
  else if (kind === 'extra-field') Object.assign(report.identity_reuses[0]!, { unreviewed_claim: true });
  expect(() => contourAttempts(report, receipt)).toThrow();
}

export const cases = {
  'v4 projects exhaustive cross-role ownership without changing retained budgets or snapshot evidence'() {
    const [attempt] = contourAttempts(frozenCrapV4(), receipt);
    expect(attempt).toMatchObject({
      producer_schema: 'VidaScopedCrapBudgetReport/v4',
      accepted: true,
      function_count: 3,
    });
    const snapshot = mergeContourProgress(empty, [attempt!]);
    expect(mergeContourProgress(snapshot, []).attempts).toHaveLength(1);
  },
  'v3 projects reviewed source splits and merges and preserves its snapshot schema'() {
    const [attempt] = contourAttempts(frozenCrapV3(), receipt);
    expect(attempt).toMatchObject({
      producer_schema: 'VidaScopedCrapBudgetReport/v3',
      accepted: true,
      function_count: 3,
    });
    const snapshot = mergeContourProgress(empty, [attempt!]);
    expect(mergeContourProgress(snapshot, []).attempts).toHaveLength(1);
    const legacy = { ...frozenCrapV3(), schema: 'VidaScopedCrapBudgetReport/v2' };
    Reflect.deleteProperty(legacy, 'source_mapping_kind');
    Reflect.deleteProperty(legacy, 'identity_reuses');
    Reflect.deleteProperty(legacy, 'new_source_paths');
    Reflect.deleteProperty(legacy, 'removed_source_paths');
    expect(() => contourAttempts(legacy, receipt)).toThrow('one-to-one');
  },
  'v3 admits a reviewed implementation successor and independently capped reused adapter name'() {
    expect(contourAttempts(frozenCrapV3WithAdapter(), receipt)[0]).toMatchObject({
      accepted: true,
      function_count: 4,
      producer_schema: 'VidaScopedCrapBudgetReport/v3',
    });
  },
  'v3 requires explicit Source addition/removal paths even when every function has a disposition'() {
    const report = frozenCrapV3();
    report.source_mappings = [report.source_mappings[0]!];
    report.functions = [
      report.functions[0]!,
      {
        kind: 'removed',
        identity: 'src/config/runtime-config.ts#old-project',
        file: 'src/config/runtime-config.ts',
        rationale: 'Reviewed removal of the original project role.',
      },
      {
        kind: 'removed',
        identity: 'src/config/legacy-project-context.ts#old-other',
        file: 'src/config/legacy-project-context.ts',
        rationale: 'Reviewed retirement of the original module.',
      },
      {
        kind: 'new',
        identity: 'src/config/project-context.ts#new-project',
        current_identity: 'src/config/project-context.ts#new-project',
        maximum_complexity: 1,
        maximum_crap: 1,
        complexity: 1,
        coverage: 1,
        crap: 1,
        rationale: 'Independent new implementation with its own cap.',
      },
    ];
    expect(() => contourAttempts(report, receipt)).toThrow('Source paths');
    report.new_source_paths = ['src/config/project-context.ts', ...mainConfigAddedSources];
    report.removed_source_paths = ['src/config/legacy-project-context.ts'];
    expect(contourAttempts(report, receipt)[0]).toMatchObject({ accepted: true, function_count: 2 });
  },
  'v3 identity reuse is independent of new/retained/removed row ordering'() {
    const report = frozenCrapV3WithAdapter();

    const removed: Extract<ScopedCrapFunctionFixture, { kind: 'removed' }> = {
      kind: 'removed',
      identity: 'src/config/runtime-config.ts#discarded',
      file: 'src/config/runtime-config.ts',
      rationale: 'Reviewed removal does not transfer a ceiling.',
    };

    report.functions = [report.functions[3]!, removed, ...report.functions.slice(0, 3)];
    expect(contourAttempts(report, receipt)[0]).toMatchObject({ accepted: true, function_count: 4 });
    const overlap = frozenCrapV3WithAdapter();
    overlap.functions.push({
      kind: 'removed',
      identity: 'src/config/runtime-config.ts#old-project',
      file: 'src/config/runtime-config.ts',
      rationale: 'The retained original cannot also be removed.',
    });
    expect(() => contourAttempts(overlap, receipt)).toThrow();
  },
};
