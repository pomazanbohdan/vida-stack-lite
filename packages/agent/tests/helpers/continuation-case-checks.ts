import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import type { SessionBridgeSnapshot } from '../../src/orchestration/mastra-session-bridge.ts';
import {
  canonicalJson,
  canonicalJsonAtDepth,
  isPlainRecord,
  MAX_CANONICAL_BYTES,
} from '../../src/contracts/public-ingress.ts';
import {
  parseSessionBridgeObservation,
  parseSessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge.ts';
import { isFunctionValue, isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

function requireFixtureValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`Fixture is missing ${label}`);

  return value;
}

function isDatabaseClose(value: unknown): value is Database['close'] {
  return isFunctionValue(value);
}

type NestedContinuationValue = null | { v: NestedContinuationValue };

function assertFixtureValue<T>(value: T | null | undefined, label: string): asserts value is T {
  if (value === null || value === undefined) throw new Error(`Fixture is missing ${label}`);
}

function requireFixtureTextColumn<T>(row: T, column: string): string {
  if (!isPlainRecord(row)) throw new Error(`Fixture query returned no row for ${column}`);
  const value: unknown = row[column];

  if (!isStringValue(value)) throw new Error(`Fixture row has no text value for ${column}`);

  return value;
}

function requireFixtureNumberColumn<T>(row: T, column: string): number {
  if (!isPlainRecord(row)) throw new Error(`Fixture query returned no row for ${column}`);
  const value: unknown = row[column];

  if (!isNumberValue(value)) throw new Error(`Fixture row has no numeric value for ${column}`);

  return value;
}

function requireFixturePayloadDigest<T>(row: T) {
  return {
    payload: requireFixtureTextColumn(row, 'payload'),
    digest: requireFixtureTextColumn(row, 'digest'),
  };
}

function requireFixtureJournalRow<T>(row: T) {
  if (!isPlainRecord(row) || !isNumberValue(row.revision))
    throw new Error('Fixture journal query returned no numeric revision');

  return { revision: row.revision, ...requireFixturePayloadDigest(row) };
}

function requireSessionBridgeSnapshot<T>(value: T): SessionBridgeSnapshot {
  if (!isPlainRecord(value)) throw new Error('Fixture bridge snapshot is not an object');
  const status = value.status;

  if (
    !isStringValue(value.run_id) ||
    !(
      status === 'suspended' ||
      status === 'success' ||
      status === 'failed' ||
      status === 'canceled' ||
      status === 'unknown'
    ) ||
    !(value.step_id === null || isStringValue(value.step_id)) ||
    !Array.isArray(value.requests) ||
    !Array.isArray(value.observations)
  )
    throw new Error('Fixture bridge snapshot has an invalid shape');

  return {
    run_id: value.run_id,
    status,
    step_id: value.step_id,
    requests: value.requests.map((request) => parseSessionBridgeRequest(request)),
    observations: value.observations.map((observation) => parseSessionBridgeObservation(observation)),
  };
}

const depth = () => {
  const nodes = Array.from({ length: 9999 }, () => null);
  expect(canonicalJsonAtDepth(nodes, 2)).toBe(canonicalJson(nodes));
  expect(() => canonicalJsonAtDepth([...nodes, null], 2)).toThrow(/node budget/);
  const text = 'x'.repeat(MAX_CANONICAL_BYTES);
  expect(canonicalJsonAtDepth(text, 2).length).toBe(MAX_CANONICAL_BYTES + 2);
  expect(() => canonicalJsonAtDepth(text + 'x', 2)).toThrow(/byte budget/);

  for (const depth of [-1, 65, 0.5, Infinity])
    expect(() => canonicalJsonAtDepth(null, depth)).toThrow(/root depth invalid/);
};

export {
  depth,
  requireFixtureTextColumn,
  requireFixtureValue,
  assertFixtureValue,
  type NestedContinuationValue,
  requireFixtureJournalRow,
  requireFixturePayloadDigest,
  requireSessionBridgeSnapshot,
  isDatabaseClose,
  requireFixtureNumberColumn,
};
