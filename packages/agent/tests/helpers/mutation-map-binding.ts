import path from 'node:path';
import { type MutationMapBinding } from '../../tooling/mutation-map.ts';

export const root = path.resolve('/mutation-map-fixture');

export const sources = [
  { path: 'src/one.ts', sha256: 'a'.repeat(64) },
  { path: 'src/two.ts', sha256: 'b'.repeat(64) },
];

export const binding: MutationMapBinding = {
  run_id: '00000000-0000-4000-8000-000000000001',
  partition: 'one',
  input_fingerprint: 'c'.repeat(64),
  source_fingerprint: 'd'.repeat(64),
  test_fingerprint: 'e'.repeat(64),
  tool_fingerprint: 'f'.repeat(64),
  partition_sources: sources,
};
