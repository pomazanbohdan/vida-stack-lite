import { expect } from 'bun:test';
import {
  selectMutationBatchPilot,
  selectNativeMutationBatchIndices,
  selectNativeMutationBatchWindow,
} from '../../tooling/mutation-batch-pilot.ts';

export function declared(name = 'one') {
  return [{ name, sources: ['src/one.ts'], tests: ['tests/one.test.ts'], report: 'one.json', environment: 'bun' }];
}

type Declared = ReturnType<typeof declared>;

export function bounds(declared: Declared) {
  const selected = selectMutationBatchPilot(['--contour', 'one', '--batch-size', '8', '--max-batches', '2'], declared);
  expect(selected.partition).toBe(declared[0]!);
  expect(selected.batchSize).toBe(8);
  expect(selected.maxBatches).toBe(2);
  expect(selected.admitComplete).toBe(false);
  expect(selected.perTestCapture).toBeUndefined();

  const complete = selectMutationBatchPilot(
    ['--contour', 'one', '--admit-complete', '--batch-size', '128', '--max-batches', 'plan'],
    declared,
  );

  const plan = {
    limit: complete.batchSize,
    batches: Array.from({ length: 260 }, (_, i) => ({ identities: [String(i)], local_ids: [String(i)] })),
  };

  expect(selectNativeMutationBatchWindow(plan, complete.maxBatches)).toEqual({ start: 0, end: 260 });
  expect(selectNativeMutationBatchWindow(plan, 128)).toEqual({ start: 0, end: 128 });
  const captured = selectMutationBatchPilot(['--contour', 'one', '--capture-per-test-diagnostic'], declared);
  expect(captured.perTestCapture).toBe('diagnostic-v2');
  expect(captured.partition).toBe(declared[0]!);
  expect(() =>
    selectMutationBatchPilot(['--contour', 'one', '--capture-per-test-diagnostic', '--admit-complete'], declared),
  ).toThrow('cannot use complete admission');

  for (const selector of ['--diagnostic-mutant-id', '--diagnostic-mutant-ids'])
    expect(() =>
      selectMutationBatchPilot(['--contour', 'one', '--capture-per-test-diagnostic', selector, '1'], declared),
    ).toThrow('without mutant selection');
  expect(selectMutationBatchPilot(['--contour', 'one', '--admit-complete'], declared).admitComplete).toBe(true);
  expect(() => selectMutationBatchPilot(['--contour', 'one'], [{ ...declared[0]!, environment: 'windows' }])).toThrow(
    'main and Bun',
  );

  for (const args of [
    [],
    ['--contour', 'foreign'],
    ['--contour', 'one', '--batch-size', '0'],
    ['--contour', 'one', '--batch-size', '129'],
    ['--contour', 'one', '--batch-size', '1\n'],
    ['--contour', 'one', '--max-batches', 'Infinity'],
    ['--contour', 'one', '--max-batches', 'plan'],
    ['--contour', 'one', '--admit-complete', '--max-batches', '129'],
    ['--contour', 'one', '--admit-complete', '--max-batches', 'plan', '--max-batches', '1'],
    ['--contour', 'one', '--admit-complete', '--max-batches', '1', '--max-batches', 'plan'],
    ['--contour', 'one', '--tests', 'tests/foreign.ts'],
  ])
    expect(() => selectMutationBatchPilot(args, declared)).toThrow();
}

export function targeted(declared: Declared) {
  const args = ['--contour', 'one', '--batch-size', '1', '--diagnostic-mutant-id', '178'];
  const selected = selectMutationBatchPilot(args, declared);
  expect(selected).toHaveProperty('diagnosticMutantId', '178');
  expect(selected.admitComplete).toBe(false);

  for (const denied of [
    [...args, '--admit-complete'],
    [...args, '--max-batches', '2'],
    ['--contour', 'one', '--diagnostic-mutant-id', '178'],
    ['--contour', 'one', '--batch-size', '1', '--diagnostic-mutant-id', ''],
  ])
    expect(() => selectMutationBatchPilot(denied, declared)).toThrow();
}

export function diagnosticIds(declared: Declared) {
  const args = ['--contour', 'one', '--batch-size', '1', '--diagnostic-mutant-ids', '178,240'];
  const selected = selectMutationBatchPilot(args, declared);
  expect(selected).toHaveProperty('diagnosticMutantIds', ['178', '240']);
  expect(selected).toHaveProperty('diagnosticMutantId', undefined);

  for (const denied of [
    [...args, '--admit-complete'],
    [...args, '--max-batches', '2'],
    [...args, '--diagnostic-mutant-id', '178'],
    ...['', '178,', ',178', '178,178', 'x'.repeat(201), Array.from({ length: 33 }, (_, i) => String(i)).join(',')].map(
      (value) => [...args.slice(0, -1), value],
    ),
    ['--contour', 'one', '--batch-size', '2', '--diagnostic-mutant-ids', '178,240'],
  ])
    expect(() => selectMutationBatchPilot(denied, declared)).toThrow();
}

export function sparse() {
  const batches = ['85', '177', '178', '240'].map((id) => ({ identities: ['identity-' + id], local_ids: [id] }));
  const before = structuredClone(batches);
  const plan = { limit: 1, batches };
  expect(selectNativeMutationBatchIndices(plan, ['240', '177'])).toEqual([1, 3]);
  expect(selectNativeMutationBatchIndices(plan, ['identity-240', 'identity-177'])).toEqual([1, 3]);
  expect(selectNativeMutationBatchIndices(plan, ['identity-240', '177'])).toEqual([1, 3]);
  expect(() => selectNativeMutationBatchIndices(plan, ['177', 'identity-177'])).toThrow('multiple aliases');
  expect(() =>
    selectNativeMutationBatchIndices(
      {
        limit: 1,
        batches: [
          { local_ids: ['a'], identities: ['hash-a'] },
          { local_ids: ['b'], identities: ['a'] },
        ],
      },
      ['a'],
    ),
  ).toThrow('ambiguous');
  expect(
    selectNativeMutationBatchIndices({ limit: 1, batches: [{ local_ids: ['a'], identities: ['a'] }] }, ['a']),
  ).toEqual([0]);
  expect(() => selectNativeMutationBatchIndices(plan, ['177', 'foreign'])).toThrow('complete generated plan');
  expect(() => selectNativeMutationBatchIndices(plan, ['identity-177', 'identity-foreign'])).toThrow(
    'complete generated plan',
  );
  expect(() => selectNativeMutationBatchIndices({ ...plan, limit: 2 }, ['177', '240'])).toThrow('singleton batches');
  expect(() => selectNativeMutationBatchIndices(plan, ['177', '177'])).toThrow();
  expect(batches).toEqual(before);
  expect(selectNativeMutationBatchWindow(plan, 1)).toEqual({ start: 0, end: 1 });
}

export function window() {
  const batches = ['85', '177', '178'].map((id) => ({ identities: ['identity-' + id], local_ids: [id] }));
  const before = structuredClone(batches);
  const plan = { limit: 1, batches };
  expect(selectNativeMutationBatchWindow(plan, 1, '178')).toEqual({ start: 2, end: 3 });
  expect(selectNativeMutationBatchWindow(plan, 1, 'identity-178')).toEqual({ start: 2, end: 3 });
  expect(selectNativeMutationBatchWindow(plan, 2)).toEqual({ start: 0, end: 2 });
  expect(selectNativeMutationBatchWindow(plan, 8)).toEqual({ start: 0, end: 3 });
  expect(() => selectNativeMutationBatchWindow(plan, 1, 'foreign')).toThrow('complete generated plan');
  expect(() => selectNativeMutationBatchWindow({ ...plan, limit: 2 }, 1, '178')).toThrow('singleton batches');
  expect(() => selectNativeMutationBatchWindow(plan, 2, '178')).toThrow('singleton batches');
  expect(batches).toEqual(before);
}
