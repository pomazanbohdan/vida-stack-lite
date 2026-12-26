import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { boundedSpawnSync } from '../../bin/bun.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { z } from 'zod';

const jsonRecord = z.looseObject({});

type JsonRecord = z.infer<typeof jsonRecord>;

export function expectStringArray(actual: ReturnType<typeof valueField>, expected: readonly string[]) {
  expect(JSON.stringify(z.array(z.string()).parse(actual))).toBe(JSON.stringify(expected));
}

export function parseRecord(bytes: string, description: string) {
  return jsonRecord.parse(JSON.parse(bytes), { error: () => description + ' must be a JSON object' });
}

export function recordField(value: JsonRecord, key: string, description: string) {
  return jsonRecord.parse(value[key], { error: () => description + '.' + key + ' must be an object' });
}

export function valueField(value: JsonRecord, key: string, description: string) {
  if (!(key in value)) throw new Error(description + '.' + key + ' is missing');

  return z.json().parse(value[key]);
}

export function stringField(value: JsonRecord, key: string, description: string) {
  return z.string().parse(value[key], { error: () => description + '.' + key + ' must be a string' });
}

export function numberField(value: JsonRecord, key: string, description: string) {
  return z.int().parse(value[key], { error: () => description + '.' + key + ' must be a safe integer' });
}

export function sqlRow(database: Database, query: string, description: string) {
  return jsonRecord.parse(database.query(query).get(), { error: () => description + ' row is missing or malformed' });
}

export function maintenanceStatus(store: HostStateStore): string {
  const fence = store.readMaintenanceFence();

  if (!fence) throw new Error('maintenance fence row is missing');

  return fence.status;
}

export function childStderr(value: ReturnType<typeof boundedSpawnSync>): string {
  if (!isRecord(value)) throw new Error('child result is missing');

  if (isStringValue(value.stderr)) return value.stderr;

  if (Buffer.isBuffer(value.stderr)) return value.stderr.toString('utf8');
  throw new Error('child stderr is missing or malformed');
}

export function arrayField(value: JsonRecord, key: string, description: string) {
  return z.array(z.json()).parse(value[key], { error: () => description + '.' + key + ' must be an array' });
}

export function arrayRecord(value: ReturnType<typeof arrayField>, index: number, description: string) {
  return jsonRecord.parse(value[index], { error: () => description + ' item ' + index + ' must be an object' });
}

export function firstItem<T>(values: readonly T[], description: string): T {
  const value = values[0];

  if (value === undefined) throw new Error(`${description} is empty`);

  return value;
}

const text = z.string();
const observation = z.looseObject({ summary: text, output_digest: text });

function withVerifiedDigest<T extends z.infer<typeof observation>>(value: T) {
  expect(value.output_digest).toBe(canonicalJsonDigest(value.summary));

  return value;
}

const payloadRow = z.object({ payload: text });

export const researchPlan = z.object({
  changes: z.array(z.object({ new_source_id: text, after: text, before: text, path: text })),
});

export const synthesisPlan = z.object({
  targets: z.array(
    z.object({
      after_record: text,
      after_observation: observation
        .extend({ issue_id: text, evidence_refs: z.array(text) })
        .transform(withVerifiedDigest),
      path: text,
      before_sha256: text,
      after_sha256: text,
      before_record: text,
      work_row: payloadRow,
      journal_row: payloadRow,
    }),
  ),
  changelog_after: text,
  changelog_before: text,
});

export const observationCorrectionPlan = z.object({
  original_item: z.object({
    observation: observation.transform(withVerifiedDigest),
  }),
  predecessor_refs: z.array(z.object({ result_id: text, digest: text })),
  project_ids: z.array(text),
});

export function parseRecords(bytes: string, description: string) {
  return bytes
    .trim()
    .split('\n')
    .map((line) => parseRecord(line, description));
}
