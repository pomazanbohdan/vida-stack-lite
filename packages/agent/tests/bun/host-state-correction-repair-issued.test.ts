import { expect, test } from 'bun:test';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import { corruptToLegacyBaseline, withIssuedRepairStage } from '../helpers/correction-repair-issued-stages.ts';
import {
  commitHostState,
  failedFinalHostCaseTimeoutMs,
  fixture,
  identity,
  parseJsonRecord,
  readPresentSnapshot,
  recordAt,
  registerHostStateFixtureHooks,
  workspace,
} from '../helpers/host-state-test-shared.ts';
import { workStateRepairRow } from '../helpers/task-source-binding-rows.ts';

let database!: Database;
let store!: HostStateStore;
let preserveHostFixtureRoot: boolean | 'expected UNKNOWN' | 'case failed or timed out' = false;

registerHostStateFixtureHooks({
  getStore: () => store,
  setStore: (value) => {
    store = value;
  },
  getDatabase: () => database,
  setDatabase: (value) => {
    database = value;
  },
  getPreserveHostFixtureRoot: () => preserveHostFixtureRoot,
  setPreserveHostFixtureRoot: (value) => {
    preserveHostFixtureRoot = value;
  },
});

test(
  'correction-generation repair fixture admits a genuinely issued unknown writer, renews its live lease and keeps a disjoint peer suspended without repair writes',
  async () => {
    await withIssuedRepairStage((stage) => {
      expect(stage.renewalProofs).toBe(1);
      expect(stage.db.inTransaction).toBe(false);
      expect(stage.peerEngine.status).toBe('suspended');
      expect(stage.peerEngine.requests.length).toBeGreaterThan(0);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test(
  'correction-generation repair baseline strips assignment authority into legacy Work and Journal rows without writes',
  async () => {
    await withIssuedRepairStage((stage) => {
      const { disjoint, owner, peerOwner } = corruptToLegacyBaseline(stage);

      expect(peerOwner.status).toBe('active');
      expect(peerOwner.exclusive_resources.length).toBeGreaterThan(0);
      expect(peerOwner.exclusive_resources.some((resource) => owner.exclusive_resources.includes(resource))).toBe(
        false,
      );
      expect(owner.exclusive_resources).not.toContain(disjoint);
    });
  },
  failedFinalHostCaseTimeoutMs,
);

test('stored repair decoder rejects malformed changes, foreign identity and extra fields without Host mutation', () => {
  const original = commitHostState(fixture());
  store.repairRequestTransitionFields({ mode: 'plan', operationId: 'decoder-regression', actor: 'fixture-owner' });

  const row = workStateRepairRow(database, workspace, 'decoder-regression');

  if (!row) throw Error('Frozen repair operation missing');
  const body: unknown = parseJsonRecord(row.payload);

  if (!isPlainRecord(body) || !Array.isArray(body.changes)) throw Error('Frozen repair changes missing');
  const changes: readonly unknown[] = body.changes;
  const first = changes[0];

  if (!isPlainRecord(first)) throw Error('Frozen repair change missing');

  const malformedBinding = {
    ...body,
    changes: [{ ...first, before: { ...recordAt(first, 'before'), binding: null } }],
  };

  const variants = [
    null,
    { ...body, changes: {} },
    { ...body, changes: [] },
    { ...body, extra: true },
    { ...body, changes: [{ ...first, before: null }] },
    { ...body, changes: [{ ...first, identity: { ...identity, work_id: 'foreign' } }] },
    malformedBinding,
  ];

  for (const candidate of variants) {
    const payload = JSON.stringify(candidate);
    const digest = createHash('sha256').update(payload).digest('hex');
    database
      .query<never, SQLQueryBindings[]>(
        'UPDATE agent_host_work_state_repair SET payload=?,digest=? WHERE workspace_id=? AND operation_id=?',
      )
      .run(payload, digest, workspace, 'decoder-regression');
    expect(() => store.repairRequestTransitionFields({ mode: 'apply', operationId: 'decoder-regression' })).toThrow(
      candidate === malformedBinding ? 'work record must match current WorkState/v1' : undefined,
    );
    expect(store.readHostStateSnapshot(identity)).toEqual(original);
    expect(workStateRepairRow(database, workspace, 'decoder-regression')).toEqual({ payload, digest });
  }
});

test('stored repair plan retry validates its transformation before returning a frozen plan', () => {
  const original = commitHostState(fixture());
  store.repairRequestTransitionFields({ mode: 'plan', operationId: 'decoder-retry', actor: 'fixture-owner' });

  const row = workStateRepairRow(database, workspace, 'decoder-retry');

  if (!row) throw Error('Frozen repair operation missing');
  const candidate: unknown = parseJsonRecord(row.payload);

  if (!isPlainRecord(candidate) || !Array.isArray(candidate.changes)) throw Error('Frozen repair changes missing');
  const changes: readonly unknown[] = candidate.changes;
  const first = changes[0];

  if (!isPlainRecord(first) || !isPlainRecord(first.after) || !isPlainRecord(first.after.lifecycle))
    throw Error('Frozen repair afterimage missing');

  const changed = {
    ...candidate,
    changes: [
      {
        ...first,
        after: {
          ...first.after,
          lifecycle: { ...first.after.lifecycle, next_action: 'Unrelated frozen instruction.' },
        },
      },
    ],
  };

  const payload = JSON.stringify(changed),
    digest = createHash('sha256').update(payload).digest('hex');

  database
    .query<never, SQLQueryBindings[]>(
      'UPDATE agent_host_work_state_repair SET payload=?,digest=? WHERE workspace_id=? AND operation_id=?',
    )
    .run(payload, digest, workspace, 'decoder-retry');
  expect(() =>
    store.repairRequestTransitionFields({ mode: 'plan', operationId: 'decoder-retry', actor: 'fixture-owner' }),
  ).toThrow(/frozen transformation differs/);
  expect(store.readHostStateSnapshot(identity)).toEqual(original);
  expect(workStateRepairRow(database, workspace, 'decoder-retry')).toEqual({ payload, digest });
});

test('restored repair plan retry rejects a changed restored list without canonicalizing its custody', () => {
  commitHostState(fixture());
  store.repairRequestTransitionFields({ mode: 'plan', operationId: 'decoder-restored', actor: 'fixture-owner' });
  store.repairRequestTransitionFields({ mode: 'apply', operationId: 'decoder-restored' });
  store.repairRequestTransitionFields({ mode: 'restore', operationId: 'decoder-restored' });
  const before = readPresentSnapshot(store, identity);

  const row = workStateRepairRow(database, workspace, 'decoder-restored');

  if (!row) throw Error('Restored operation missing');
  const body: unknown = parseJsonRecord(row.payload);

  if (!isPlainRecord(body)) throw Error('Restored operation malformed');

  const payload = JSON.stringify({ ...body, restored: [] }),
    digest = createHash('sha256').update(payload).digest('hex');

  database
    .query<never, SQLQueryBindings[]>(
      'UPDATE agent_host_work_state_repair SET payload=?,digest=? WHERE workspace_id=? AND operation_id=?',
    )
    .run(payload, digest, workspace, 'decoder-restored');
  expect(() =>
    store.repairRequestTransitionFields({ mode: 'plan', operationId: 'decoder-restored', actor: 'fixture-owner' }),
  ).toThrow(/restored list differs/);
  expect(store.readHostStateSnapshot(identity)).toEqual(before);
  expect(workStateRepairRow(database, workspace, 'decoder-restored')).toEqual({ payload, digest });
});
