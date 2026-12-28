import { expect, test } from 'bun:test';
import { invalidatedCorrectionStages } from '../src/orchestration/corrective-authority.ts';
import { correctiveCaseTimeoutMs, publicSameWorkCorrection } from './helpers/automatic-work-correction-cases.ts';

test('correction follows either failed branch in reverse declaration order and stops at another writer', () => {
  const stages = [
    { id: 'outside', kind: 'test', required_after: ['second'] },
    { id: 'second', kind: 'develop', required_after: ['left'] },
    { id: 'join', kind: 'test', required_after: ['left', 'right'] },
    { id: 'right', kind: 'validate', required_after: ['writer'] },
    { id: 'left', kind: 'validate', required_after: ['writer'] },
    { id: 'writer', kind: 'develop', required_after: [] },
  ] satisfies Parameters<typeof invalidatedCorrectionStages>[0];

  expect(invalidatedCorrectionStages(stages, ['left'])).toEqual(new Set(['left', 'join']));
  expect(invalidatedCorrectionStages(stages, ['right'])).toEqual(new Set(['right', 'join']));
  expect(invalidatedCorrectionStages(stages, ['writer'])).toEqual(new Set(['writer', 'left', 'right', 'join']));
});

for (const scenario of ['validate', 'test', 'runtime-rebind', 'success', 'readonly', 'test-write'] as const)
  test(
    'public same-work correction after real report resume sync ' + scenario,
    () => publicSameWorkCorrection(scenario),
    correctiveCaseTimeoutMs(scenario),
  );
