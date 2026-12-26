import { expect } from 'bun:test';
import { plan, result } from './mutation-map-fixture.ts';
import {
  assertGlobalMutationMap,
  globalMutationMap,
  mutationMapIdentity,
  mutationPartitionMap,
  mutationResultMapRow,
  planMutationBatches,
  mutationGeneratedUniverse,
  validateMutationMapEvents,
  validateMutationPartitionMap,
  type MutationMapBinding,
} from '../../tooling/mutation-map.ts';
import { root, binding, sources } from './mutation-map-binding.ts';

export function generated() {
  const item = plan('17');
  const generated = mutationGeneratedUniverse(root, binding, [item.mutant]);
  expect(generated.schema).toBe('MutationGeneratedUniverse/v1');
  expect(generated.mutants[0]?.identity).toBe(mutationMapIdentity(root, sources, item.mutant, 0).identity);
  expect(generated.mutants[0]).not.toHaveProperty('plan');
  expect(generated.mutants[0]).not.toHaveProperty('engine_status');
  expect(planMutationBatches(root, binding, generated, 64).batches[0]?.local_ids).toEqual(['17']);
  expect(() => validateMutationPartitionMap(generated, root, binding)).toThrow('parent');
  expect(() => mutationGeneratedUniverse(root, binding, [item.mutant, { ...item.mutant, id: '18' }])).toThrow(
    'duplicate',
  );
  expect(() => mutationGeneratedUniverse(root, binding, [{ ...item.mutant, fileName: '/foreign.ts' }])).toThrow(
    'Source binding',
  );
}

export function ranges() {
  const items = [plan('0'), plan('1'), plan('2'), plan('3', 'src/two.ts')];
  items[0]!.mutant.location = { start: { line: 0, column: 0 }, end: { line: 8, column: 0 } };
  items[1]!.mutant.location = { start: { line: 1, column: 0 }, end: { line: 2, column: 0 } };
  items[2]!.mutant.location = { start: { line: 9, column: 0 }, end: { line: 9, column: 4 } };
  const universe = mutationPartitionMap(root, binding, items);
  const planned = planMutationBatches(root, binding, universe, 2);
  expect(planned.qualification).toBe('planning-only');
  expect(planned.batches.map((batch) => batch.identities.length)).toEqual([2, 2]);
  expect(planned.batches.every((batch) => !('mutate' in batch) && !('excludedMutations' in batch))).toBe(true);
  expect(planned.batches.flatMap((batch) => batch.identities).sort()).toEqual(
    universe.mutants.map((m) => m.identity).sort(),
  );
  expect(
    planMutationBatches(root, binding, { ...universe, mutants: [...universe.mutants].reverse() }, 2).batches,
  ).toEqual(planned.batches);
  expect(planMutationBatches(root, binding, universe, 1).batches).toHaveLength(4);
}

export function invalidLimits() {
  const universe = mutationPartitionMap(root, binding, [plan()]);

  for (const limit of [0, -1, 1.5, Infinity])
    expect(() => planMutationBatches(root, binding, universe, limit)).toThrow('batch limit');
  expect(() => planMutationBatches(root, { ...binding, test_fingerprint: '0'.repeat(64) }, universe, 2)).toThrow(
    'parent',
  );
  expect(() =>
    planMutationBatches(root, binding, { ...universe, mutants: [...universe.mutants, universe.mutants[0]] }, 2),
  ).toThrow('duplicate');
  expect(() => planMutationBatches(root, binding, mutationPartitionMap(root, binding, []), 2)).toThrow('empty');
}

export function localIds() {
  const other = plan('1');
  other.mutant.mutatorName = 'BlockStatement';
  const universe = mutationPartitionMap(root, binding, [plan(), other]);
  const planned = planMutationBatches(root, binding, universe, 2);
  expect(planned.batches).toHaveLength(1);
  expect(planned.batches[0]?.local_ids.slice().sort()).toEqual(['0', '1']);

  for (const batch of planned.batches)
    for (const [index, identity] of batch.identities.entries())
      expect(universe.mutants.find((row) => row.identity === identity)?.local_id).toBe(batch.local_ids[index]);
  expect(planned.universe_sha256).toMatch(/^[a-f0-9]{64}$/u);
  const renumbered = mutationPartitionMap(root, binding, [plan('999'), other]);
  expect(planMutationBatches(root, binding, renumbered, 2).universe_sha256).not.toBe(planned.universe_sha256);
}

export function largeUniverse() {
  const items = Array.from({ length: 1000 }, (_, index) => {
    const item = plan(String(index));
    item.mutant.location = { start: { line: index * 2, column: 0 }, end: { line: index * 2, column: 4 } };

    return item;
  });

  const universe = mutationPartitionMap(root, binding, items);
  const forward = planMutationBatches(root, binding, universe, 64);
  const reversed = planMutationBatches(root, binding, { ...universe, mutants: [...universe.mutants].reverse() }, 64);
  expect(forward.universe_sha256).toBe(reversed.universe_sha256);
  expect(forward.batches.flatMap((batch) => batch.identities)).toHaveLength(1000);
  expect(new Set(forward.batches.flatMap((batch) => batch.identities)).size).toBe(1000);
}

export function coordinates() {
  const before = plan();
  const renumbered = plan('999');
  const key = mutationMapIdentity(root, sources, before.mutant, 0);
  expect(mutationMapIdentity(root, sources, renumbered.mutant, 0)).toEqual(key);
  expect(mutationMapIdentity(root, sources, result(before), 1)).toEqual(key);
  expect(key.location).toEqual({ start: { line: 1, column: 1 }, end: { line: 1, column: 5 } });

  for (const changed of [
    { ...before.mutant, replacement: 'true' },
    { ...before.mutant, mutatorName: 'Other' },
    { ...before.mutant, location: { start: { line: 0, column: 1 }, end: { line: 0, column: 4 } } },
  ])
    expect(mutationMapIdentity(root, sources, changed, 0).identity).not.toBe(key.identity);
  expect(mutationMapIdentity(root, [{ ...sources[0]!, sha256: '0'.repeat(64) }], before.mutant, 0).identity).not.toBe(
    key.identity,
  );
}

export function foreign() {
  expect(() => mutationPartitionMap(root, binding, [plan('0', '../foreign.ts')])).toThrow('Source binding');
  expect(() => mutationPartitionMap(root, binding, [plan(), plan('1')])).toThrow('duplicate');
  const map = mutationPartitionMap(root, binding, [plan(), plan('1', 'src/two.ts')]);

  const reported = [plan(), plan('1', 'src/two.ts')].map((item) => ({
    file: item.mutant.fileName,
    mutant: result(item),
  }));

  expect(validateMutationPartitionMap(map, root, binding, reported).sourceCounts).toEqual({
    'src/one.ts': 1,
    'src/two.ts': 1,
  });

  for (const rows of [
    reported.slice(0, 1),
    [...reported, reported[0]!],
    [{ ...reported[0]!, mutant: { ...reported[0]!.mutant, replacement: 'changed' } }],
  ])
    expect(() => validateMutationPartitionMap(map, root, binding, rows)).toThrow();
  expect(() => validateMutationPartitionMap(map, root, { ...binding, test_fingerprint: '0'.repeat(64) })).toThrow(
    'parent inputs',
  );
  expect(map.mutants.every((mutant) => mutant.confirmed_status === 'unconfirmed')).toBe(true);
}

export function events() {
  const item = plan();
  const map = mutationPartitionMap(root, binding, [item]);
  const validated = validateMutationPartitionMap(map, root, binding);
  expect(Object.keys(validated).sort()).toEqual(['localIds', 'mutants', 'sourceCounts']);
  const event = mutationResultMapRow(root, binding, result(item));
  expect(event.confirmed_status).toBe('unconfirmed');
  const statuses = new Map([['0', 'Killed']]);
  expect(() => validateMutationMapEvents([event], validated.localIds, statuses)).not.toThrow();

  for (const events of [
    [],
    [event, event],
    [{ ...event, identity: '0'.repeat(64) }],
    [{ ...event, engine_status: 'Timeout' }],
    [{ ...event, confirmed_status: 'Killed' }],
  ])
    expect(() => validateMutationMapEvents(events, validated.localIds, statuses)).toThrow();
}

export function metadata() {
  const map = mutationPartitionMap(root, binding, [plan()]);
  const reordered: MutationMapBinding = { ...binding };

  for (const key of Object.keys(reordered)) Reflect.deleteProperty(reordered, key);

  for (const [key, value] of Object.entries(binding).reverse()) Reflect.set(reordered, key, value);
  expect(() => validateMutationPartitionMap({ ...map, binding: reordered }, root, binding)).not.toThrow();
}

export function platforms() {
  const partitions = [
    { name: 'linux', environment: 'linux', sources: ['src/one.ts'] },
    { name: 'windows', environment: 'windows', sources: ['src/one.ts'] },
    { name: 'pending', environment: 'pending', sources: ['src/two.ts'] },
  ];

  const map = globalMutationMap(
    binding,
    sources,
    partitions,
    ['linux'],
    new Set(),
    new Map([
      [
        'linux',
        {
          status: 'assertion-confirmed-killed',
          source_counts: { 'src/one.ts': 2 },
          map: { file: 'linux.map-plan.json', bytes: 100, sha256: '1'.repeat(64), mutants: 15 },
        },
      ],
    ]),
  );

  expect(map.globally_qualified).toBe(false);
  expect(
    map.sources[0]?.assignments.map(({ partition, status, mutant_count }) => ({ partition, status, mutant_count })),
  ).toEqual([
    { partition: 'linux', status: 'assertion-confirmed-killed', mutant_count: 2 },
    { partition: 'windows', status: 'omitted-from-execution', mutant_count: null },
  ]);
  expect(map.sources[1]?.assignments[0]).toMatchObject({ status: 'pending-behavior-tests', mutant_count: null });
  expect(() => assertGlobalMutationMap({ ...map, globally_qualified: true }, binding, sources, partitions)).toThrow(
    'unqualified',
  );
}

export function complete() {
  const partitions = ['linux', 'windows'].map((name) => ({
    name,
    environment: name,
    sources: sources.map(({ path }) => path),
  }));

  const observations = new Map(
    partitions.map(({ name }) => [
      name,
      {
        status: 'assertion-confirmed-killed',
        source_counts: { 'src/one.ts': 1, 'src/two.ts': 2 },
        map: { file: `${name}.map-plan.json`, bytes: 500, sha256: '1'.repeat(64), mutants: 3 },
      },
    ]),
  );

  const map = {
    ...globalMutationMap(binding, sources, partitions, ['linux', 'windows'], new Set(), observations),
    globally_qualified: true,
  };

  expect(() => assertGlobalMutationMap(map, binding, sources, partitions)).not.toThrow();

  const missingPlatform = {
    ...map,
    sources: map.sources.map((source, index) =>
      index ? source : { ...source, assignments: source.assignments.slice(0, 1) },
    ),
  };

  expect(() => assertGlobalMutationMap(missingPlatform, binding, sources, partitions)).toThrow('partition matrix');
  expect(() =>
    assertGlobalMutationMap({ ...map, sources: map.sources.slice(0, 1) }, binding, sources, partitions),
  ).toThrow();
  expect(() =>
    assertGlobalMutationMap(map, { ...binding, tool_fingerprint: '0'.repeat(64) }, sources, partitions),
  ).toThrow();
}
