import { describe, expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/canonical-json-core.ts';
import { coordinationLedgerDigest } from '../src/contracts/envelopes.ts';
import { decodeWorkspaceSqlRow, type WorkspaceSqlTable } from '../src/config/host-persisted-row.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- golden fixture rows/columns are deliberately corruptible shape carriers */
/* oxlint-disable anti-slop/no-unknown-parameters -- fixture builders accept arbitrary payloads by design (corrupter cases) */

const WS = 'ws-test';

type Columns = Record<string, unknown>;

function digestFor(table: WorkspaceSqlTable, kind: string, value: unknown, extra: Columns): string {
  if (table === 'agent_host_state' && kind === 'ledger') return coordinationLedgerDigest(value);

  if (table === 'agent_host_governance') {
    return canonicalJsonDigest({
      workspace_id: WS,
      store_id: extra.store_id,
      kind: extra.kind,
      record_key: extra.record_key,
      revision: 1,
      payload: value,
    });
  }

  return canonicalJsonDigest(value);
}

function makeRow(table: WorkspaceSqlTable, value: unknown, mutate?: (row: Record<string, unknown>) => void) {
  const payload = JSON.stringify(value);

  const columns: Columns =
    table === 'agent_host_state'
      ? { kind: 'work', id: 'w1' }
      : table === 'agent_host_mastra_session_ledger'
        ? { work_id: 'w1', attempt: 2 }
        : { store_id: 's1', kind: 'k1', record_key: 'r1' };

  // oxlint-disable-next-line anti-slop/no-known-value-widening, anti-slop/no-unsafe-dictionary-type -- test fixture row is deliberately corruptible shape carrier for golden cases.
  const row: Record<string, unknown> = {
    workspace_id: WS,
    revision: 1,
    payload,
    digest: digestFor(table, isStringValue(columns.kind) ? columns.kind : '', value, columns),
    raw_payload_bytes: new TextEncoder().encode(payload),
    ...columns,
  };

  mutate?.(row);

  return row;
}

function throwsMessage<T>(fn: () => T): string {
  try {
    fn();
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }

  throw new Error('expected function to throw');
}

describe('host-persisted-row legacy golden behaviors', () => {
  test('valid rows decode for every table', () => {
    const state = decodeWorkspaceSqlRow('agent_host_state', makeRow('agent_host_state', { a: 1 }), WS);
    expect(state.workspace_id).toBe(WS);
    expect(state.revision).toBe(1);
    expect(state.value).toEqual({ a: 1 });

    const second = decodeWorkspaceSqlRow(
      'agent_host_state',
      makeRow('agent_host_state', { b: 2 }, (r) => {
        r.id = 'w2';
      }),
      WS,
    );

    expect(second.id).toBe('w2');

    const mastra = decodeWorkspaceSqlRow(
      'agent_host_mastra_session_ledger',
      makeRow('agent_host_mastra_session_ledger', [1, 2]),
      WS,
    );

    expect(mastra.work_id).toBe('w1');
    expect(mastra.attempt).toBe(2);
    const gov = decodeWorkspaceSqlRow('agent_host_governance', makeRow('agent_host_governance', 'text'), WS);
    expect(gov.store_id).toBe('s1');
  });

  test('projection errors precede field errors (legacy order)', () => {
    expect(throwsMessage(() => decodeWorkspaceSqlRow('agent_host_state', null, WS))).toBe(
      'workspace SQL agent_host_state row is not a plain record',
    );
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.extra = 1)),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state projection differs');
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => {
            Object.defineProperty(r, 'id', { get: () => 'w1', enumerable: true });
          }),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state projection contains an accessor');
  });

  test('scalar field errors in legacy order', () => {
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.workspace_id = 7)),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state.workspace_id must be text');
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.workspace_id = 'other')),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state row belongs to another workspace');

    for (const bad of [0, -0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53, '3']) {
      expect(
        throwsMessage(() =>
          decodeWorkspaceSqlRow(
            'agent_host_state',
            makeRow('agent_host_state', {}, (r) => (r.revision = bad)),
            WS,
          ),
        ),
      ).toBe('workspace SQL agent_host_state.revision must be a positive safe integer');
    }

    // workspace mismatch precedes revision error
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => {
            r.workspace_id = 'other';
            r.revision = 0;
          }),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state row belongs to another workspace');
  });

  test('column errors', () => {
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.kind = 'bogus')),
          WS,
        ),
      ),
    ).toBe('workspace SQL Host state kind is invalid');
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_mastra_session_ledger',
          makeRow('agent_host_mastra_session_ledger', {}, (r) => (r.attempt = 0)),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_mastra_session_ledger.attempt must be a positive safe integer');
  });

  test('payload decode errors', () => {
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.payload = 5)),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state.payload must be text');
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.raw_payload_bytes = 'x')),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state payload bytes are invalid or oversized');
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.raw_payload_bytes = new Uint8Array([0xff, 0xfe]))),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state payload UTF-8 is invalid');
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.raw_payload_bytes = new TextEncoder().encode('{"a":1}'))),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state payload bytes differ from text');
    // invalid JSON with matching bytes: raw SyntaxError propagates (not wrapped)
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => {
            r.payload = '{bad';
            r.raw_payload_bytes = new TextEncoder().encode('{bad');
          }),
          WS,
        ),
      ),
    ).not.toBe('');
  });

  test('digest errors after payload decode', () => {
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.digest = 9)),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state.digest must be text');
    expect(
      throwsMessage(() =>
        decodeWorkspaceSqlRow(
          'agent_host_state',
          makeRow('agent_host_state', {}, (r) => (r.digest = 'deadbeef')),
          WS,
        ),
      ),
    ).toBe('workspace SQL agent_host_state row integrity differs');
  });

  test('unsupported table', () => {
    // SAFETY: deliberate invalid table literal to pin the legacy guard message.
    // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- deliberate invalid table literal (see SAFETY above); double assertion is the only TS-legal route to a bogus union member.
    const bogus = 'bogus' as unknown as WorkspaceSqlTable;
    expect(throwsMessage(() => decodeWorkspaceSqlRow(bogus, {}, WS))).toBe('workspace SQL table is unsupported');
  });
});
