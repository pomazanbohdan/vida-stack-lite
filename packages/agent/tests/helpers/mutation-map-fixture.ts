import path from 'node:path';
import { PlanKind, type Mutant, type MutantResult, type MutantTestPlan } from '@stryker-mutator/api/core';
import { canonicalMutationLocation } from '../../tooling/mutation-map.ts';

const root = path.resolve('/mutation-map-fixture');

export function plan(id = '0', file = 'src/one.ts'): MutantTestPlan {
  const mutant: Mutant = {
    id,
    fileName: path.join(root, file),
    mutatorName: 'BooleanLiteral',
    replacement: 'false',
    location: { start: { line: 0, column: 0 }, end: { line: 0, column: 4 } },
  };

  return {
    plan: PlanKind.Run,
    mutant,
    netTime: 1,
    runOptions: {
      timeout: 1000,
      disableBail: true,
      activeMutant: mutant,
      sandboxFileName: mutant.fileName,
      mutantActivation: 'runtime',
      reloadEnvironment: true,
      testFilter: ['test:1'],
    },
  };
}

export function result(item = plan()): MutantResult {
  return {
    ...item.mutant,
    status: 'Killed',
    location: canonicalMutationLocation(item.mutant.location, 0),
    testsCompleted: 1,
    killedBy: ['test:1'],
  };
}
