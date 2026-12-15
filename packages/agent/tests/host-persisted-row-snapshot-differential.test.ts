import { describe, expect, test } from 'bun:test';
import { snapshotWorkspaceSqlProjection } from '../src/config/host-persisted-row.ts';

/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- golden fixture rows are deliberately corruptible shape carriers */
/* oxlint-disable anti-slop/no-unknown-parameters -- snapshot fixtures accept arbitrary payloads by design (corrupter cases) */

const TABLE = 'agent_host_state';

const PROJECTION = ['workspace_id', 'revision', 'payload', 'digest', 'raw_payload_bytes'] as const;

function makeInput(override?: (row: Record<string, unknown>) => void): Record<string, unknown> {
  const row: Record<string, unknown> = {
    workspace_id: 'ws-1',
    revision: 1,
    payload: '{"a":1}',
    digest: 'abc',
    raw_payload_bytes: new Uint8Array([1, 2]),
  };

  override?.(row);

  return row;
}

function throwsMessage(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }

  throw new Error('expected function to throw');
}

describe('snapshotWorkspaceSqlProjection legacy golden behaviors', () => {
  test('valid projections return a fresh snapshot copy', () => {
    const input = makeInput();
    const row = snapshotWorkspaceSqlProjection(input, PROJECTION, TABLE);

    expect(row).toEqual(input);
    expect(row).not.toBe(input);
    expect(Object.keys(row)).toEqual([...PROJECTION]);
    // values keep reference identity (copied, never cloned)
    expect(row.raw_payload_bytes).toBe(input.raw_payload_bytes);
    // input is never mutated
    expect(Object.keys(input)).toEqual([...PROJECTION]);
  });

  test('key order is irrelevant (sorted-set equivalence)', () => {
    const shuffled = {
      digest: 'd',
      raw_payload_bytes: new Uint8Array(),
      payload: 'p',
      revision: 2,
      workspace_id: 'w',
    };
    const row = snapshotWorkspaceSqlProjection(shuffled, PROJECTION, TABLE);

    expect(row.workspace_id).toBe('w');
    expect(row.revision).toBe(2);
  });

  test('non-record inputs are rejected before projection errors', () => {
    class Fixture {}

    const bad: unknown[] = [null, undefined, 42, 'text', true, [1, 2], new Date(), new Map(), () => 1, new Fixture()];

    for (const value of bad) {
      expect(throwsMessage(() => snapshotWorkspaceSqlProjection(value, PROJECTION, TABLE))).toBe(
        `workspace SQL ${TABLE} row is not a plain record`,
      );
    }
  });

  test('projection differs on missing, extra, or symbol keys', () => {
    const missing = makeInput((row) => {
      delete row.digest;
    });

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(missing, PROJECTION, TABLE))).toBe(
      `workspace SQL ${TABLE} projection differs`,
    );

    const extra = makeInput((row) => {
      row.extra = 1;
    });

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(extra, PROJECTION, TABLE))).toBe(
      `workspace SQL ${TABLE} projection differs`,
    );

    const withSymbol = Object.assign(makeInput(), { [Symbol.for('sym')]: 1 });

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(withSymbol, PROJECTION, TABLE))).toBe(
      `workspace SQL ${TABLE} projection differs`,
    );

    const both = makeInput((row) => {
      delete row.digest;
      row.extra = 1;
    });

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(both, PROJECTION, TABLE))).toBe(
      `workspace SQL ${TABLE} projection differs`,
    );
  });

  test('projection errors precede accessor errors (legacy order)', () => {
    // missing key + accessor on another key: the set check must win (legacy order)
    const mixed = makeInput((row) => {
      delete row.digest;
      Object.defineProperty(row, 'revision', { get: () => 1, enumerable: true });
    });

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(mixed, PROJECTION, TABLE))).toBe(
      `workspace SQL ${TABLE} projection differs`,
    );
  });

  test('accessor on expected key is rejected', () => {
    const withAccessor = makeInput((row) => {
      Object.defineProperty(row, 'digest', { get: () => 'abc', enumerable: true });
    });

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(withAccessor, PROJECTION, TABLE))).toBe(
      `workspace SQL ${TABLE} projection contains an accessor`,
    );
  });

  test('values are snapshotted without validation (type corruptions pass through)', () => {
    const corrupted = makeInput((row) => {
      row.revision = 'not-a-number';
      row.payload = null;
      row.digest = { nested: true };
      row.workspace_id = undefined;
    });
    const row = snapshotWorkspaceSqlProjection(corrupted, PROJECTION, TABLE);

    expect(row.revision).toBe('not-a-number');
    expect(row.payload).toBe(null);
    expect(row.digest).toEqual({ nested: true });
    expect(row.workspace_id).toBe(undefined);
  });

  test('empty expected projection', () => {
    expect(snapshotWorkspaceSqlProjection({}, [], TABLE)).toEqual({});
    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(makeInput(), [], TABLE))).toBe(
      `workspace SQL ${TABLE} projection differs`,
    );
  });

  test('null-prototype plain records are accepted', () => {
    const input = Object.assign(Object.create(null), {
      workspace_id: 'w',
      revision: 1,
      payload: 'p',
      digest: 'd',
      raw_payload_bytes: new Uint8Array(),
    });
    const row = snapshotWorkspaceSqlProjection(input, PROJECTION, TABLE);

    expect(row.workspace_id).toBe('w');
  });

  test('frozen inputs are readable without mutation', () => {
    const input = Object.freeze(makeInput());
    const row = snapshotWorkspaceSqlProjection(input, PROJECTION, TABLE);

    expect(row).toEqual(input);
  });

  test('table label interpolates into every legacy message', () => {
    const label = 'agent_host_maintenance';

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(null, PROJECTION, label))).toBe(
      `workspace SQL ${label} row is not a plain record`,
    );
    expect(throwsMessage(() => snapshotWorkspaceSqlProjection({}, PROJECTION, label))).toBe(
      `workspace SQL ${label} projection differs`,
    );

    const withAccessor = {
      workspace_id: 'w',
      revision: 1,
      payload: 'p',
      digest: 'd',
      raw_payload_bytes: new Uint8Array(),
    };

    Object.defineProperty(withAccessor, 'revision', { get: () => 1, enumerable: true });

    expect(throwsMessage(() => snapshotWorkspaceSqlProjection(withAccessor, PROJECTION, label))).toBe(
      `workspace SQL ${label} projection contains an accessor`,
    );
  });
});
