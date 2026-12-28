import { fixtureSha256 as digest } from './helpers/fixture-sha256.ts';
import { withWriterHandoffs } from './helpers/ledger-rollover-fixture.ts';
import { Database } from 'bun:sqlite';
import { expect, spyOn, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { coordinationLedgerJson, type CoordinationLedger } from '../src/contracts/envelopes.ts';
import { canonicalJson } from '../src/contracts/public-ingress.ts';
import { HostStateStore } from '../src/host-state.ts';
import {
  assertStoppedReleaseContinuity,
  insertWorkspaceLedgerArchive,
  rolloverSuccessor,
} from '../src/config/host-ledger-archive.ts';
import {
  assertNoPausedLocalContenders,
  rolloverReleaseSelector,
  validatePausedLocalReleaseProvenance,
} from '../src/orchestration/resume-paused-local-work.ts';

const workspace_id = 'a'.repeat(64);

const identity = {
  repository_id: 'repository',
  project_ids: ['agent'],
  integrations_digest: 'b'.repeat(64),
  work_id: 'paused-work',
};

const date = '2026-12-20T00:00:00.000Z';
const resource = 'execution:' + identity.work_id;

const owner = {
  ticket_id: 'paused-ticket',
  work_id: identity.work_id,
  thread_id: 'paused-thread',
};

const emptyLedger: CoordinationLedger = {
  schema: 'CoordinationLedger/v1',
  workspace_id,
  revision: 10,
  open_generation: 2,
  next_sequence: 2,
  tickets: [],
  claims: [],
  operations: [],
  notices: [],
  dispositions: [],
  contours: [],
  batches: [],
  rebinds: [],
  retirements: [],
};

const originalId = 'session-release-' + 'a'.repeat(40);
const otherId = 'session-release-' + 'b'.repeat(40);

const historical: CoordinationLedger = {
  ...emptyLedger,
  revision: 9,
  open_generation: 1,
  tickets: [
    {
      ...identity,
      ...owner,
      schema: 'CoordinationTicket/v1',
      sequence: 1,
      generation: 1,
      source_revision: 'source-1',
      contour_keys: [resource],
      exclusive_resources: [resource],
      status: 'released',
      claim_ids: ['paused-claim'],
      active_resources: [],
      blocked_resources: [],
      expires_at: null,
      created_at: date,
    },
  ],
  claims: [
    {
      ...owner,
      schema: 'WorkstreamClaim/v1',
      claim_id: 'paused-claim',
      generation: 1,
      resources: [resource],
      lease_expires_at: '2026-12-20T01:00:00.000Z',
      status: 'released',
      created_at: date,
      renewed_at: date,
    },
  ],
  operations: [
    {
      ...owner,
      schema: 'CoordinationOperation/v1',
      operation_id: originalId,
      kind: 'release',
      source_revision: 'source-1',
      resources: [resource],
      decided_by: owner.thread_id,
      decision_pointer: 'work/pause',
      from_ledger_revision: 5,
      to_ledger_revision: 6,
      created_at: date,
    },
  ],
};

test('rollover separates pauses but keeps conflicting history for the same ticket', () => {
  const other = { work_id: 'other', ticket_id: 'other-ticket', thread_id: 'other-owner' };
  const resources = ['execution:other'];
  const release = historical.operations[0]!;
  const claim = historical.claims[0]!;

  const ledger = {
    ...historical,
    tickets: [
      { ...historical.tickets[0]!, ...other, sequence: 2, exclusive_resources: resources, claim_ids: ['other-claim'] },
      ...historical.tickets,
    ],
    claims: [claim, { ...claim, ...other, resources, claim_id: 'other-claim' }],
    operations: [{ ...release, ...other, resources, decided_by: other.thread_id, operation_id: otherId }, release],
  };

  const select = rolloverReleaseSelector(ledger);

  expect(select([resource], identity, 'source-1', { retainedReleaseId: originalId })).toEqual({
    ticket_id: owner.ticket_id,
    claim_id: claim.claim_id,
    release_operation_id: originalId,
  });
  expect(
    select(resources, { ...identity, work_id: other.work_id }, 'source-1', { retainedReleaseId: otherId }),
  ).toEqual({
    ticket_id: other.ticket_id,
    claim_id: 'other-claim',
    release_operation_id: otherId,
  });

  const later = { ...release, kind: 'renew', work_id: other.work_id, operation_id: 'later', to_ledger_revision: 7 };

  const chain = withWriterHandoffs(historical);
  const proof = { retainedReleaseId: originalId };
  const linked = rolloverReleaseSelector(chain);
  expect(linked([resource], identity, 'source-1', proof).ticket_id).toBe('execution-ticket-two');
  expect(() => linked(['file:other'], identity, 'source-1', proof)).toThrow(/no exact owner/u);

  for (const index of [0, 3]) {
    const tickets = chain.tickets.map((ticket, i) => (i === index ? { ...ticket, project_ids: ['other'] } : ticket));
    const invalid = rolloverReleaseSelector({ ...chain, tickets });
    expect(() => invalid([resource], identity, 'source-1', proof)).toThrow(/exactly one released ticket/u);
  }

  for (const drift of [
    { claims: [...ledger.claims, { ...claim, work_id: other.work_id, claim_id: 'unexpected' }] },
    { operations: [...ledger.operations, later] },
  ]) {
    const invalid = rolloverReleaseSelector({ ...ledger, ...drift });

    expect(() => invalid([resource], identity, 'source-1', { retainedReleaseId: originalId })).toThrow(
      /retained history differs/u,
    );
  }
});

function fixture(database: Database) {
  const store = new HostStateStore(database, workspace_id);
  const active = coordinationLedgerJson(emptyLedger);
  const archived = coordinationLedgerJson(historical);
  const key = { workspace_id, revision: historical.revision, digest: digest(archived) };

  const receipt = {
    schema: 'LedgerRolloverReceipt/v2',
    held_fence_digest: 'b'.repeat(64),
    workspace_id,
    operation_id: 'rollover-fixture',
    start_head: { revision: 8, digest: 'c'.repeat(64) },
    archived_head: { revision: key.revision, digest: key.digest },
    new_head: { revision: emptyLedger.revision, digest: digest(active) },
    maintenance_generation: 1,
  };

  const payload = canonicalJson(receipt);

  database.exec(
    'CREATE TABLE agent_host_ledger_archive (' +
      'workspace_id TEXT NOT NULL, archived_revision INTEGER NOT NULL, archived_digest TEXT NOT NULL, ' +
      'operation_id TEXT NOT NULL, ledger_bytes BLOB NOT NULL, receipt_payload TEXT NOT NULL, receipt_digest TEXT NOT NULL, ' +
      'PRIMARY KEY (workspace_id, archived_revision), UNIQUE (workspace_id, operation_id))',
  );
  database
    .query('INSERT INTO agent_host_state VALUES (?,?,?,?,?,?)')
    .run(workspace_id, 'ledger', 'shared', emptyLedger.revision, active, digest(active));

  database
    .query('INSERT INTO agent_host_ledger_archive VALUES (?,?,?,?,?,?,?)')
    .run(workspace_id, key.revision, key.digest, receipt.operation_id, Buffer.from(archived), payload, digest(payload));

  return { store, key, receipt, archived };
}

function withArchiveDatabase(verify: (database: Database) => void) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-ledger-archive-'));

  {
    using database = new Database(path.join(root, 'archive.sqlite'));

    verify(database);
  }

  rmSync(root, { recursive: true, force: true });
}

test('historical lookup binds the final closed head without changing the active Ledger', () =>
  withArchiveDatabase((database) => {
    const { store, key } = fixture(database);
    const before = database.serialize();

    expect(store.readHistoricalCoordinationLedger(key)).toEqual(historical);
    expect(store.readHostStateSnapshot(identity).ledger).toEqual(emptyLedger);
    expect(() => store.readHistoricalCoordinationLedger({ ...key, revision: 6 })).toThrow(/exactly one archive/u);
    expect(() => store.readHistoricalCoordinationLedger({ ...key, digest: 'd'.repeat(64) })).toThrow(
      /exactly one archive/u,
    );
    expect(() => store.readHistoricalCoordinationLedger({ ...key, workspace_id: 'd'.repeat(64) })).toThrow(
      /another workspace/u,
    );
    expect(database.serialize()).toEqual(before);
  }));

function releasedAt(revision: number): CoordinationLedger {
  const resources = [resource, 'file:src/Task.ts'];

  return {
    ...historical,
    revision,
    open_generation: 2,
    next_sequence: 3,
    tickets: historical.tickets.map((ticket) => ({
      ...ticket,
      generation: 2,
      sequence: 2,
      contour_keys: resources,
      exclusive_resources: resources,
    })),
    claims: historical.claims.map((claim) => ({ ...claim, generation: 2, resources })),
    operations: historical.operations.map((operation) => ({
      ...operation,
      resources,
      from_ledger_revision: revision - 1,
      to_ledger_revision: revision,
    })),
  };
}

test('capture retry inspects released claims even when a later archive reuses IDs', () =>
  withArchiveDatabase((database) => {
    const { receipt } = fixture(database);

    const premature = releasedAt(historical.revision + 1);
    const later = releasedAt(13);

    expect(() => coordinationLedgerJson(premature)).not.toThrow();
    expect(() => assertStoppedReleaseContinuity(database, workspace_id, historical, premature)).toThrow(/continuity/u);

    const append = (ledger: CoordinationLedger, operation_id: string, maintenance_generation: number) => {
      const successor = rolloverSuccessor(ledger);
      const bytes = coordinationLedgerJson(ledger);
      const archivedHead = { revision: ledger.revision, digest: digest(bytes) };

      insertWorkspaceLedgerArchive(database, Buffer.from(bytes), {
        ...receipt,
        schema: 'LedgerRolloverReceipt/v2',
        operation_id,
        maintenance_generation,
        start_head: archivedHead,
        archived_head: archivedHead,
        new_head: { revision: successor.revision, digest: digest(coordinationLedgerJson(successor)) },
      });

      return { successor, archivedHead };
    };

    const { successor: live, archivedHead: head } = append(later, 'later-rollover', 2);
    const firstSnapshot = database.serialize();

    expect(() =>
      assertStoppedReleaseContinuity(database, workspace_id, historical, live, ['file:disjoint']),
    ).not.toThrow();
    expect(() =>
      assertStoppedReleaseContinuity(database, workspace_id, historical, rolloverSuccessor(historical)),
    ).toThrow(/continuity/u);
    expect(() =>
      assertStoppedReleaseContinuity(database, workspace_id, historical, live, ['file:SRC/task.ts']),
    ).toThrow(/newer scope grant/u);
    expect(() => assertStoppedReleaseContinuity(database, workspace_id, historical, live, [resource])).toThrow(
      /newer scope grant/u,
    );
    expect(() =>
      assertStoppedReleaseContinuity(database, workspace_id, historical, { ...live, next_sequence: 4 }),
    ).toThrow(/continuity/u);

    expect(database.serialize()).toEqual(firstSnapshot);
    const { successor: next, archivedHead: closing } = append(live, 'closing-rollover', 3);
    const beforeRead = database.serialize();
    const seen: number[] = [];
    const query = spyOn(database, 'query');

    try {
      assertStoppedReleaseContinuity(database, workspace_id, historical, next, undefined, ({ ledger }) => {
        seen.push(ledger.revision);
      });
      expect(seen).toEqual([later.revision, live.revision]);
      expect(query.mock.calls.filter(([sql]) => String(sql).includes('agent_host_ledger_archive'))).toHaveLength(1);
    } finally {
      query.mockRestore();
    }

    expect(() =>
      assertStoppedReleaseContinuity(database, workspace_id, historical, live, undefined, undefined, {
        ...closing,
        digest: head.digest,
      }),
    ).toThrow(/continuity/u);
    assertStoppedReleaseContinuity(database, workspace_id, historical, live, undefined, undefined, closing);
    expect(database.serialize()).toEqual(beforeRead);

    const tamper = database
      .query('UPDATE agent_host_ledger_archive SET ledger_bytes=? WHERE archived_revision=?')
      .run(Buffer.from('invalid'), later.revision);

    expect(tamper.changes).toBe(1);
    expect(() => assertStoppedReleaseContinuity(database, workspace_id, historical, next)).toThrow(/byte digest/u);
  }));

test('archive release provenance validates independently from active contender eligibility', () =>
  withArchiveDatabase((database) => {
    const { store, key } = fixture(database);
    const archived = store.readHistoricalCoordinationLedger(key);
    const prior = historical.tickets[0]!;
    const oldClaim = historical.claims[0]!;
    const release = historical.operations[0]!;

    expect(release.to_ledger_revision).toBeLessThan(archived.revision);

    const validate = (ledger: CoordinationLedger, ticket = owner.ticket_id) =>
      validatePausedLocalReleaseProvenance([resource], ledger, identity, owner.thread_id, 'source-1', ticket);

    const provenance = validate(archived);
    expect(provenance).toEqual({ prior, oldClaim });
    const foreign = { ...archived, operations: [{ ...release, decided_by: 'foreign-thread' }] };
    expect(() => validate(foreign)).toThrow(/released owner provenance differs/u);
    const stopped = { ...archived, operations: [{ ...release, operation_id: 'stopped-source-release-failed' }] };
    expect(() => validate(stopped)).toThrow(/requires writer correction/u);
    expect(() => validate(archived, 'foreign-ticket')).toThrow(
      /no exact owner-attributed released ticket is available/,
    );
    expect(() => assertNoPausedLocalContenders(emptyLedger, provenance.prior)).not.toThrow();

    const contender = {
      ...prior,
      ticket_id: 'live-contender-ticket',
      work_id: 'competing-work',
      thread_id: 'live-contender-thread',
      generation: emptyLedger.open_generation,
      sequence: emptyLedger.next_sequence,
      claim_ids: [],
      blocked_resources: [resource],
      status: 'queued' as const,
    };

    const active: CoordinationLedger = {
      ...emptyLedger,
      next_sequence: emptyLedger.next_sequence + 1,
      tickets: [contender],
    };

    const activePayload = coordinationLedgerJson(active);

    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
      .run(activePayload, digest(activePayload));

    expect(archived.tickets.some((ticket) => ticket.ticket_id === contender.ticket_id)).toBe(false);
    const current = store.readHostStateSnapshot(identity).ledger;

    expect(current).toEqual(active);

    if (!current) throw new Error('current contender Ledger missing');

    expect(() => assertNoPausedLocalContenders(current, provenance.prior)).toThrow(
      /overlapping earlier owner must be queued or reconciled/,
    );
  }));

test('historical lookup refuses altered bytes and an otherwise valid receipt for a different head', () =>
  withArchiveDatabase((database) => {
    const { store, key, receipt, archived } = fixture(database);
    const writeBytes = database.query('UPDATE agent_host_ledger_archive SET ledger_bytes=?');

    writeBytes.run(Buffer.from(archived + '\n'));
    const withDrift = database.serialize();

    expect(() => store.readHistoricalCoordinationLedger(key)).toThrow(/canonical byte digest/u);
    expect(database.serialize()).toEqual(withDrift);
    writeBytes.run(Buffer.from(archived));

    const payload = canonicalJson(receipt);

    for (const [wrongReceipt, storedDigest] of [
      [payload, digest(payload + '\n')],
      [payload + '\n', digest(payload + '\n')],
      [canonicalJson({ ...receipt, archived_head: { ...receipt.archived_head, revision: 6 } })],
      [
        canonicalJson({
          ...receipt,
          new_head: {
            ...receipt.new_head,
            digest: digest(coordinationLedgerJson({ ...emptyLedger, next_sequence: 3 })),
          },
        }),
      ],
    ] as const) {
      database
        .query('UPDATE agent_host_ledger_archive SET receipt_payload=?, receipt_digest=?')
        .run(wrongReceipt, storedDigest ?? digest(wrongReceipt));
      const withWrongReceipt = database.serialize();

      expect(() => store.readHistoricalCoordinationLedger(key)).toThrow(/rollover receipt differs/u);
      expect(database.serialize()).toEqual(withWrongReceipt);
    }
  }));
