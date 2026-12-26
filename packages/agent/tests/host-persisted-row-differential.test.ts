import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { deepStrictEqual } from 'node:assert/strict';
import { decodeWorkspaceSqlRow, type WorkspaceSqlTable } from '../src/config/host-persisted-row.ts';

const WS = 'ws-test';
const state = 'agent_host_state';
const mastra = 'agent_host_mastra_session_ledger';
const governance = 'agent_host_governance';
const encoder = new TextEncoder();

function row(payload: string, canonical = payload) {
  return {
    workspace_id: WS,
    revision: 1,
    payload,
    digest: createHash('sha256').update(canonical).digest('hex'),
    raw_payload_bytes: encoder.encode(payload),
  };
}

function stateRow(payload = '{}', id = 'w1') {
  return { ...row(payload), kind: 'work', id };
}

function throwsMessage<T>(fn: () => T): string {
  try {
    fn();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }

  throw new Error('expected function to throw');
}

function stateError(overrides: Partial<Record<keyof ReturnType<typeof stateRow>, string | number | Uint8Array>>) {
  return throwsMessage(() => decodeWorkspaceSqlRow(state, { ...stateRow(), ...overrides }, WS));
}

describe('host-persisted-row legacy golden behaviors', () => {
  test('valid rows decode for every table', () => {
    const journal = { ...row('[1,2]'), work_id: 'w1', attempt: 2 };

    const record = {
      ...row(
        '"text"',
        '{"kind":"k1","payload":"text","record_key":"r1","revision":1,"store_id":"s1","workspace_id":"ws-test"}',
      ),
      store_id: 's1',
      kind: 'k1',
      record_key: 'r1',
    };

    for (const [table, input, value] of [
      [state, stateRow('{"a":1}'), { a: 1 }],
      [state, stateRow('{"b":2}', 'w2'), { b: 2 }],
      [mastra, journal, [1, 2]],
      [governance, record, 'text'],
    ] as const) {
      const { raw_payload_bytes, ...columns } = input;
      const decoded = decodeWorkspaceSqlRow(table, input, WS);
      deepStrictEqual(decoded, { ...columns, table, value, payloadBytes: raw_payload_bytes });
      expect(decoded.payloadBytes).not.toBe(raw_payload_bytes);
    }
  });

  test('projection errors precede field errors (legacy order)', () => {
    expect(throwsMessage(() => decodeWorkspaceSqlRow(state, null, WS))).toBe(
      'workspace SQL agent_host_state row is not a plain record',
    );
    const accessor = Object.defineProperty(stateRow(), 'id', { get: () => 'w1', enumerable: true });

    for (const input of [stateRow(), { ...stateRow(), revision: 0 }]) {
      expect(throwsMessage(() => decodeWorkspaceSqlRow(state, { ...input, extra: 1 }, WS))).toBe(
        'workspace SQL agent_host_state projection differs',
      );
    }

    expect(throwsMessage(() => decodeWorkspaceSqlRow(state, accessor, WS))).toBe(
      'workspace SQL agent_host_state projection contains an accessor',
    );
  });

  test('scalar field errors in legacy order', () => {
    expect(stateError({ workspace_id: 7 })).toBe('workspace SQL agent_host_state.workspace_id must be text');

    for (const revision of [1, 0])
      expect(stateError({ workspace_id: 'other', revision })).toBe(
        'workspace SQL agent_host_state row belongs to another workspace',
      );

    for (const revision of [0, -0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '3'])
      expect(stateError({ revision })).toBe('workspace SQL agent_host_state.revision must be a positive safe integer');
  });

  test('column errors', () => {
    expect(stateError({ kind: 'bogus' })).toBe('workspace SQL Host state kind is invalid');
    const journal = { ...row('{}'), work_id: 'w1', attempt: 0 };
    expect(throwsMessage(() => decodeWorkspaceSqlRow(mastra, journal, WS))).toBe(
      'workspace SQL agent_host_mastra_session_ledger.attempt must be a positive safe integer',
    );
  });

  test('payload decode errors', () => {
    expect(stateError({ payload: 5 })).toBe('workspace SQL agent_host_state.payload must be text');
    expect(stateError({ raw_payload_bytes: 'x' })).toBe(
      'workspace SQL agent_host_state payload bytes are invalid or oversized',
    );
    expect(stateError({ raw_payload_bytes: new Uint8Array([0xff, 0xfe]) })).toBe(
      'workspace SQL agent_host_state payload UTF-8 is invalid',
    );
    expect(stateError({ raw_payload_bytes: encoder.encode('{"a":1}') })).toBe(
      'workspace SQL agent_host_state payload bytes differ from text',
    );
    const malformed = { ...stateRow(), payload: '{bad', raw_payload_bytes: encoder.encode('{bad') };
    expect(() => decodeWorkspaceSqlRow(state, malformed, WS)).toThrow(SyntaxError);
  });

  test('digest errors after payload decode', () => {
    expect(stateError({ payload: 5, digest: 9 })).toBe('workspace SQL agent_host_state.payload must be text');
    expect(stateError({ digest: 9 })).toBe('workspace SQL agent_host_state.digest must be text');
    expect(stateError({ digest: 'deadbeef' })).toBe('workspace SQL agent_host_state row integrity differs');
  });

  test('unsupported table', () => {
    // SAFETY: deliberate invalid table literal to pin the legacy guard message.
    const bogus = 'bogus' as WorkspaceSqlTable;
    expect(throwsMessage(() => decodeWorkspaceSqlRow(bogus, {}, WS))).toBe('workspace SQL table is unsupported');
  });
});
