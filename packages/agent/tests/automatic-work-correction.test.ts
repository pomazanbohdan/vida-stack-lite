import { test } from 'bun:test';
import { correctiveCaseTimeoutMs, publicSameWorkCorrection } from './helpers/automatic-work-correction-cases.ts';

for (const scenario of ['validate', 'test', 'runtime-rebind', 'success', 'readonly', 'test-write'] as const)
  test(
    'public same-work correction after real report resume sync ' + scenario,
    () => publicSameWorkCorrection(scenario),
    correctiveCaseTimeoutMs(scenario),
  );
