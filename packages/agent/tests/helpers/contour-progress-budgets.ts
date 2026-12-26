import { mutationPartitions } from '../../tooling/mutation-partitions.ts';
import { digest, frozenCrapV2 } from './contour-progress-fixture.ts';

type Measured = {
  identity: string;
  current_identity: string;
  maximum_complexity: number;
  maximum_crap: number;
  complexity: number;
  coverage: number;
  crap: number;
  rationale: string;
};

export type ScopedCrapFunctionFixture =
  | (Measured & { kind: 'retained'; original_source_complexity: number })
  | (Measured & { kind: 'new' })
  | { kind: 'removed'; identity: string; file: string; rationale: string };

export function currentScopedCrapFunction(
  row: ScopedCrapFunctionFixture,
): Exclude<ScopedCrapFunctionFixture, { kind: 'removed' }> {
  if (row.kind === 'removed') throw new Error('Expected a current scoped CRAP fixture function.');

  return row;
}

type ScopedCrapIdentityReuseFixture = {
  original_identity: string;
  successor_identity: string;
  rationale: string;
};

type ScopedCrossRoleIdentityReuseFixture = {
  identity: string;
  current_owner_original_identity: string;
  rationale: string;
};

const partition = mutationPartitions().find((row) => row.name === 'main-config')!;

export const mainConfigAddedSources = partition.sources!.filter(
  (file) => !/\/(?:runtime-config|project-context)\.ts$/u.test(file),
);

export function frozenCrapV3() {
  const base = frozenCrapV2();

  const originals = ['src/config/runtime-config.ts', 'src/config/legacy-project-context.ts'];

  const currents = ['src/config/runtime-config.ts', 'src/config/project-context.ts', ...mainConfigAddedSources];

  const kept = (
    identity: string,
    current_identity: string,
    originalComplexity: number,
  ): Extract<ScopedCrapFunctionFixture, { kind: 'retained' }> => ({
    kind: 'retained',
    identity,
    current_identity,
    original_source_complexity: originalComplexity,
    maximum_complexity: originalComplexity,
    maximum_crap: originalComplexity,
    complexity: 1,
    coverage: 1,
    crap: 1,
    rationale: 'Explicit reviewed implementation responsibility.',
  });

  const functions: ScopedCrapFunctionFixture[] = [
    kept('src/config/runtime-config.ts#old-runtime', 'src/config/runtime-config.ts#runtime', 2),
    kept('src/config/runtime-config.ts#old-project', 'src/config/project-context.ts#project', 4),
    kept('src/config/legacy-project-context.ts#old-other', 'src/config/project-context.ts#other', 6),
  ];

  const identityReuses: ScopedCrapIdentityReuseFixture[] = [];

  const newSourcePaths: string[] = [...mainConfigAddedSources],
    removedSourcePaths: string[] = [];

  return {
    ...base,
    schema: 'VidaScopedCrapBudgetReport/v3',
    contour: partition.name,
    source_mapping_kind: 'reviewed-pairs',
    identity_reuses: identityReuses,
    new_source_paths: newSourcePaths,
    removed_source_paths: removedSourcePaths,
    original_sources: originals.map((file) => digest(file, 'd')),
    sources: currents.map((file) => digest(file)),
    module_inputs: currents.map((file) => digest(file)),
    test_inputs: partition.tests!.map((file) => digest(file)),
    test_selection: {
      ...base.test_selection,
      contour: partition.name,
      sources: currents,
      tests: [...partition.tests!],
    },
    source_mappings: [
      { original_path: originals[0]!, current_path: currents[0]!, rationale: 'Reviewed retained runtime module.' },
      {
        original_path: originals[0]!,
        current_path: currents[1]!,
        rationale: 'Reviewed project implementation extraction.',
      },
      {
        original_path: originals[1]!,
        current_path: currents[1]!,
        rationale: 'Reviewed merge of other project responsibility.',
      },
    ],
    functions,
  };
}

export function frozenCrapV4() {
  const report = frozenCrapV3();
  const stem = 'src/config/runtime-config.ts#predicate';
  Object.assign(report.functions[0]!, { identity: `${stem}3`, current_identity: `${stem}2` });
  Object.assign(report.functions[2]!, { identity: `${stem}4`, current_identity: `${stem}3` });
  report.functions.push({
    kind: 'removed',
    identity: `${stem}2`,
    file: 'src/config/runtime-config.ts',
    rationale: 'Retired predicate has no successor or transferred allowance.',
  });

  const edges: ScopedCrossRoleIdentityReuseFixture[] = [
    {
      identity: `${stem}2`,
      current_owner_original_identity: `${stem}3`,
      rationale: 'Existing result predicate owns the occupied identity.',
    },
    {
      identity: `${stem}3`,
      current_owner_original_identity: `${stem}4`,
      rationale: 'Existing stage predicate owns the occupied identity.',
    },
  ];

  return { ...report, schema: 'VidaScopedCrapBudgetReport/v4', cross_role_identity_reuses: edges };
}

export function frozenCrapV3WithAdapter() {
  const report = frozenCrapV3();
  report.functions.push({
    kind: 'new',
    identity: 'src/config/runtime-config.ts#old-project',
    current_identity: 'src/config/runtime-config.ts#old-project',
    maximum_complexity: 1,
    maximum_crap: 1,
    complexity: 1,
    coverage: 1,
    crap: 1,
    rationale: 'Independently capped new adapter with the old name.',
  });
  report.identity_reuses.push({
    original_identity: 'src/config/runtime-config.ts#old-project',
    successor_identity: 'src/config/project-context.ts#project',
    rationale: 'Implementation moved; the old name belongs to a new thin adapter.',
  });

  return report;
}
