import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import {
  HostStateStore,
  firstProfileRolloverGrantDigest,
  type MaintenanceFenceReceipt,
  type MaintenanceReleaseVerifier,
} from '../src/host-state.ts';
import { rolloverSuccessor } from '../src/config/host-ledger-archive.ts';
import { insertSharedLedger, writeFixtureLedger } from './helpers/ledger-rollover-fixture.ts';
import { installLedgerRolloverSchemaOnCopy, ledgerDrainActive } from '../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import type { CoordinationLedger } from '../src/contracts/envelopes.ts';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { fixture, maintenanceBinding, maintenanceVerifier, workspace } from './helpers/host-state-test-shared.ts';
import { registerHostStateFixture } from './helpers/host-state-fixture.ts';

const suite = registerHostStateFixture();

function host(
  verifyFirstProfileRollover?: MaintenanceReleaseVerifier['verifyFirstProfileRollover'],
  verifyAcquisition = () => {},
) {
  const base = { ...maintenanceVerifier, verifyAcquisition };
  const verifier = verifyFirstProfileRollover ? { ...base, verifyFirstProfileRollover } : base;

  return new HostStateStore(suite.database, workspace, undefined, undefined, undefined, verifier);
}

function ordinaryLedger() {
  const db = suite.database;
  const { nextLedger } = fixture();
  nextLedger.tickets = [];
  nextLedger.claims = [];
  const head = insertSharedLedger(db, nextLedger);
  installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));

  return { db, head, nextLedger };
}

async function afterProfile() {
  const { db, head, nextLedger } = ordinaryLedger();
  const store = host();
  const profile = store.acquireMaintenanceFence(maintenanceBinding());
  const released = await store.releaseMaintenanceFence(profile);

  const binding = {
    ...maintenanceBinding(),
    operation_id: 'first-archive',
    bindings_digest: canonicalJsonDigest(released),
    request_digest: canonicalJsonDigest({ head, terminal_requests: [] }),
  };

  return { db, head, released, binding, profile, token: randomUUID(), nextLedger };
}

async function assertReleaseRequiresSuccessor(receipt: MaintenanceFenceReceipt, archived: CoordinationLedger) {
  const db = suite.database;
  const store = host();
  const successor = rolloverSuccessor(archived);
  db.exec("CREATE TEMP TABLE saved_ledger AS SELECT * FROM main.agent_host_state WHERE kind='ledger'");
  // Replace the head while release awaits its independent authorization.
  const release = store.releaseMaintenanceFence(receipt);
  writeFixtureLedger(db, { ...successor, next_sequence: successor.next_sequence + 1 });
  const drift = sha256Hex(db.serialize());
  await expect(release).rejects.toThrow(/compare-and-swap/);
  expect(sha256Hex(db.serialize())).toBe(drift);
  expect(store.readMaintenanceFence()).toEqual(receipt.fence);
  writeFixtureLedger(db, archived);
  const stale = sha256Hex(db.serialize());
  await expect(store.releaseMaintenanceFence(receipt)).rejects.toThrow(/compare-and-swap/);
  expect(sha256Hex(db.serialize())).toBe(stale);
  db.exec("DELETE FROM main.agent_host_state WHERE kind='ledger'");
  const missing = sha256Hex(db.serialize());
  await expect(store.releaseMaintenanceFence(receipt)).rejects.toThrow(/compare-and-swap/);
  expect(sha256Hex(db.serialize())).toBe(missing);
  db.exec('INSERT INTO main.agent_host_state SELECT * FROM temp.saved_ledger; DROP TABLE temp.saved_ledger');
}

test('first ordinary rollover cannot be abandoned or republished after losing its only archive', async () => {
  const { db, nextLedger } = ordinaryLedger();
  const store = host();
  const binding = maintenanceBinding();
  const token = randomUUID();
  const observed = store.preflightLedgerRolloverFence(binding);
  const owner = fixture().nextLedger.tickets[0]!;

  const blocked = {
    ...owner,
    status: 'blocked' as const,
    claim_ids: [],
    active_resources: [],
    blocked_resources: owner.exclusive_resources,
    expires_at: null,
  };

  const refuse = (reason: RegExp) => {
    const unchanged = sha256Hex(db.serialize());
    expect(() => store.acquireLedgerRolloverFence(binding, token, observed)).toThrow(reason);
    expect(() => store.preflightLedgerRolloverFence(binding)).toThrow(reason);
    expect(store.readMaintenanceFence()).toBeNull();
    expect(sha256Hex(db.serialize())).toBe(unchanged);
  };

  writeFixtureLedger(db, { ...nextLedger, tickets: [blocked] });
  refuse(/open coordination tickets/);

  for (const field of ['revision', 'open_generation'] as const) {
    writeFixtureLedger(db, { ...nextLedger, [field]: Number.MAX_SAFE_INTEGER });
    refuse(/rollover counter exhausted/);
  }

  db.exec("DELETE FROM main.agent_host_state WHERE kind='ledger'");
  refuse(/requires a shared Ledger/);

  nextLedger.revision = Number.MAX_SAFE_INTEGER - 1;
  nextLedger.open_generation = Number.MAX_SAFE_INTEGER - 1;
  const head = insertSharedLedger(db, nextLedger);
  const receipt = store.acquireLedgerRolloverFence(binding, token, null);
  const prior = store.preflightLedgerRolloverFence(binding);
  const published = store.commitLedgerRollover(receipt, head);
  expect(published.new_head.revision).toBe(Number.MAX_SAFE_INTEGER);
  expect(host().preflightLedgerRolloverFence(binding)).toBe(prior);
  expect(host().acquireLedgerRolloverFence(binding, token, prior)).toEqual(receipt);
  db.exec(
    'CREATE TEMP TABLE saved_first AS SELECT * FROM main.agent_host_ledger_archive; DELETE FROM main.agent_host_ledger_archive',
  );
  const lost = sha256Hex(db.serialize());
  await expect(host().releaseMaintenanceFence(receipt)).rejects.toThrow(/stale or forged/);
  expect(() => host().acquireLedgerRolloverFence(binding, token, prior)).toThrow(/stale or forged/);
  expect(() => host().commitLedgerRollover(receipt, published.new_head)).toThrow(/stale or forged/);
  expect(sha256Hex(db.serialize())).toBe(lost);
  const altered = writeFixtureLedger(db, { ...nextLedger, next_sequence: nextLedger.next_sequence + 1 });
  expect(() => store.commitLedgerRollover(receipt, altered)).toThrow(/stale or forged/);
  writeFixtureLedger(db, rolloverSuccessor(nextLedger));
  db.exec('INSERT INTO main.agent_host_ledger_archive SELECT * FROM temp.saved_first; DROP TABLE temp.saved_first');
  expect(host().commitLedgerRollover(receipt, head)).toEqual(published);
  expect((await store.releaseMaintenanceFence(receipt)).status).toBe('released');
});

test('first archive consumes one grant and authenticated retries return the original result across generations', async () => {
  const { db, head, released, binding, token, nextLedger } = await afterProfile();
  let approvals = 0;

  const store = host((prior, held) => {
    expect(db.inTransaction).toBe(true);
    expect(prior).toEqual(released);
    expect(held.binding).toEqual(binding);
    approvals++;

    return canonicalJsonDigest(held);
  });

  const run = () => store.commitFirstProfileRollover(released, binding, token, head);
  const first = run();
  expect(first.rollover.archived_head).toEqual(head);
  expect(run()).toEqual(first);
  await assertReleaseRequiresSuccessor(first.receipt, nextLedger);
  await store.releaseMaintenanceFence(first.receipt);
  const next = { ...maintenanceBinding(), operation_id: 'second-archive' };
  const observation = store.preflightLedgerRolloverFence(next, first.receipt);
  const second = store.acquireLedgerRolloverFence(next, randomUUID(), observation, first.receipt);
  const published = store.commitLedgerRollover(second, first.rollover.new_head);
  db.exec(
    "CREATE TEMP TABLE saved_second AS SELECT * FROM main.agent_host_ledger_archive WHERE operation_id='second-archive'",
  );
  expect(db.query("DELETE FROM main.agent_host_ledger_archive WHERE operation_id='second-archive'").run().changes).toBe(
    1,
  );
  const lost = sha256Hex(db.serialize());
  await expect(store.releaseMaintenanceFence(second)).rejects.toThrow(/stale or forged/);
  expect(() => store.commitLedgerRollover(second, published.new_head)).toThrow(/stale or forged/);
  expect(sha256Hex(db.serialize())).toBe(lost);
  db.exec('INSERT INTO main.agent_host_ledger_archive SELECT * FROM temp.saved_second');
  expect(store.commitLedgerRollover(second, first.rollover.new_head)).toEqual(published);
  await assertReleaseRequiresSuccessor(second, rolloverSuccessor(nextLedger));
  await store.releaseMaintenanceFence(second);
  const before = sha256Hex(db.serialize());
  expect(host().commitFirstProfileRollover(released, binding, token, head)).toEqual(first);
  expect(() => store.commitFirstProfileRollover(released, binding, randomUUID(), head)).toThrow(/forged/);
  expect(() => store.commitLedgerRollover(first.receipt, first.rollover.new_head)).toThrow(/first rollover request/);
  expect(sha256Hex(db.serialize())).toBe(before);
  expect(approvals).toBe(1);

  const unused = { ...maintenanceBinding(), operation_id: 'unpublished' };
  const prior = store.preflightLedgerRolloverFence(unused, second);
  const archived = rolloverSuccessor(nextLedger);
  writeFixtureLedger(db, archived);
  const disconnected = sha256Hex(db.serialize());
  expect(() => store.preflightLedgerRolloverFence(unused, second)).toThrow(/archive continuity differs/);
  expect(() => store.acquireLedgerRolloverFence(unused, randomUUID(), prior, second)).toThrow(
    /archive continuity differs/,
  );
  expect(sha256Hex(db.serialize())).toBe(disconnected);
  writeFixtureLedger(db, rolloverSuccessor(archived));
  db.exec('CREATE TABLE main.pragma_schema_version(schema_version INTEGER)');
  const restored = sha256Hex(db.serialize());

  const temporary = host(undefined, () => {
    db.exec('CREATE TEMP TABLE verifier_side_effect(id INTEGER)');
  });

  expect(() => temporary.acquireLedgerRolloverFence(unused, randomUUID(), prior, second)).toThrow(
    /verifier changed storage/,
  );
  expect(db.query("SELECT 1 FROM temp.sqlite_schema WHERE name='verifier_side_effect'").get()).toBeNull();
  expect(sha256Hex(db.serialize())).toBe(restored);

  const drift = host(undefined, () => {
    db.exec("DELETE FROM main.agent_host_ledger_archive WHERE operation_id='second-archive'");
  });

  expect(() => drift.acquireLedgerRolloverFence(unused, randomUUID(), prior, second)).toThrow(
    /verifier changed storage/,
  );
  expect(sha256Hex(db.serialize())).toBe(restored);
  db.exec('DROP TABLE main.pragma_schema_version');
  const abandoned = store.acquireLedgerRolloverFence(unused, randomUUID(), prior, second);
  db.exec("DELETE FROM main.agent_host_ledger_archive WHERE operation_id='second-archive'");
  const gap = sha256Hex(db.serialize());
  await expect(store.releaseMaintenanceFence(abandoned)).rejects.toThrow(/rollover archive continuity differs/);
  expect(() => store.commitLedgerRollover(abandoned, published.new_head)).toThrow(
    /rollover archive continuity differs/,
  );
  expect(sha256Hex(db.serialize())).toBe(gap);
  db.exec('INSERT INTO main.agent_host_ledger_archive SELECT * FROM temp.saved_second; DROP TABLE temp.saved_second');
  expect((await store.releaseMaintenanceFence(abandoned)).status).toBe('released');
});

function insertUnrelatedLocator(owner = workspace) {
  suite.database
    .query(
      "INSERT INTO main.agent_host_ledger_archive_locator VALUES(?,'paused','other',1,'run',1,'lost',1,'digest','{}','digest')",
    )
    .run(owner);
}

test('first archive refuses a general token, missing authority, verifier drift and stale Ledger without consuming the grant', async () => {
  const { db, head, released, binding, token, profile } = await afterProfile();
  const before = sha256Hex(db.serialize());
  const store = host((_, held) => canonicalJsonDigest(held));
  expect(() => host().commitFirstProfileRollover(released, binding, token, head)).toThrow(/verifier required/);
  expect(() => store.commitFirstProfileRollover(released, binding, profile.token, head)).toThrow(/fresh/);
  expect(() => host(() => '0'.repeat(64)).commitFirstProfileRollover(released, binding, token, head)).toThrow(
    /grant differs/,
  );
  const stale = { ...head, revision: head.revision + 1 };
  const changed = { ...binding, request_digest: canonicalJsonDigest({ head: stale, terminal_requests: [] }) };
  expect(() => store.commitFirstProfileRollover(released, changed, token, stale)).toThrow(/compare-and-swap/);
  expect(sha256Hex(db.serialize())).toBe(before);

  const drift = host((_, held) => {
    insertUnrelatedLocator();

    return canonicalJsonDigest(held);
  });

  expect(() => drift.commitFirstProfileRollover(released, binding, token, head)).toThrow(/empty archive/);
  expect(sha256Hex(db.serialize())).toBe(before);
  let approvals = 0;

  const crossWorkspace = host(
    (_, held) => {
      approvals++;

      return canonicalJsonDigest(held);
    },
    () => insertUnrelatedLocator('another-workspace'),
  );

  expect(() => crossWorkspace.commitFirstProfileRollover(released, binding, token, head)).toThrow(
    /verifier changed storage/,
  );
  expect(approvals).toBe(0);
  expect(sha256Hex(db.serialize())).toBe(before);

  const changedProfile = host((_, held) => {
    insertUnrelatedLocator('another-workspace');

    return canonicalJsonDigest(held);
  });

  expect(() => changedProfile.commitFirstProfileRollover(released, binding, token, head)).toThrow(
    /verifier changed storage/,
  );
  expect(sha256Hex(db.serialize())).toBe(before);
  insertUnrelatedLocator();
  const orphan = sha256Hex(db.serialize());
  expect(() => host().commitFirstProfileRollover(released, binding, token, head)).toThrow(/empty archive/);
  expect(sha256Hex(db.serialize())).toBe(orphan);
  db.query('DELETE FROM main.agent_host_ledger_archive_locator WHERE workspace_id=?').run(workspace);
  expect(store.commitFirstProfileRollover(released, binding, token, head).rollover.archived_head).toEqual(head);
});

test('maintenance admission leaves a revision to release the first archive fence', async () => {
  const { db, head, released, binding, token } = await afterProfile();
  const store = host((_, held) => canonicalJsonDigest(held));

  function atRevision(revision: number) {
    const prior = { ...released, revision };
    const bindings_digest = canonicalJsonDigest(prior);
    const next = { ...binding, bindings_digest };
    expect(
      db
        .query('UPDATE agent_host_maintenance SET revision=?,payload=?,digest=? WHERE workspace_id=?')
        .run(revision, canonicalJson(prior), bindings_digest, workspace).changes,
    ).toBe(1);

    return {
      grant: () => firstProfileRolloverGrantDigest(prior, next, token),
      commit: () => store.commitFirstProfileRollover(prior, next, token, head),
    };
  }

  const short = atRevision(Number.MAX_SAFE_INTEGER - 1);
  const before = sha256Hex(db.serialize());
  expect(short.grant).toThrow(/maintenance release revision/);
  expect(short.commit).toThrow(/maintenance release revision/);
  expect(() => store.acquireMaintenanceFence(maintenanceBinding())).toThrow(/maintenance release revision/);
  expect(sha256Hex(db.serialize())).toBe(before);

  const exact = atRevision(Number.MAX_SAFE_INTEGER - 2);
  const approved = exact.grant();
  const first = exact.commit();
  expect(canonicalJsonDigest(first.receipt.fence)).toBe(approved);
  expect((await store.releaseMaintenanceFence(first.receipt)).revision).toBe(Number.MAX_SAFE_INTEGER);
  const final = sha256Hex(db.serialize());
  expect(exact.commit()).toEqual(first);
  expect(sha256Hex(db.serialize())).toBe(final);
});

test('an interrupted first archive resumes only the held operation without consuming a second grant', async () => {
  const { db, head, released, binding, token } = await afterProfile();
  const store = host((_, held) => canonicalJsonDigest(held));
  db.exec(
    "CREATE TEMP TRIGGER stop_prepare BEFORE INSERT ON agent_host_ledger_rollover_pending BEGIN SELECT RAISE(ABORT, 'stop_prepare'); END",
  );
  expect(() => store.commitFirstProfileRollover(released, binding, token, head)).toThrow('stop_prepare');
  db.exec('DROP TRIGGER temp.stop_prepare');
  expect(store.readMaintenanceFence()).toEqual(released);

  const recover = () => host().commitFirstProfileRollover(released, binding, token, head);
  db.exec(
    "CREATE TEMP TRIGGER stop_publish BEFORE INSERT ON agent_host_ledger_archive BEGIN SELECT RAISE(ABORT, 'stop_publish'); END",
  );
  expect(() => store.commitFirstProfileRollover(released, binding, token, head)).toThrow('stop_publish');
  db.exec('DROP TRIGGER temp.stop_publish');
  const fence = store.readMaintenanceFence();

  if (!fence) throw Error('missing held fence');
  await expect(store.releaseMaintenanceFence({ fence, token })).rejects.toThrow(/pending/);
  const pending = sha256Hex(db.serialize());
  expect(() => store.commitFirstProfileRollover(released, binding, randomUUID(), head)).toThrow(/held fence differs/);
  expect(sha256Hex(db.serialize())).toBe(pending);
  insertUnrelatedLocator('other-workspace');
  insertUnrelatedLocator();
  const orphan = sha256Hex(db.serialize());
  expect(recover).toThrow(/empty archive/);
  expect(() => store.commitLedgerRollover({ fence, token }, head)).toThrow(/empty archive/);
  expect(sha256Hex(db.serialize())).toBe(orphan);
  db.query('DELETE FROM main.agent_host_ledger_archive_locator WHERE workspace_id=?').run(workspace);
  const completed = recover();
  expect(completed.receipt.fence).toEqual(fence);
  expect(completed.rollover.archived_head).toEqual(head);
  await store.releaseMaintenanceFence(completed.receipt);
});

test('rollover installation reserves release and archive revisions separately for each existing workspace', () => {
  const db = suite.database;
  const { nextLedger } = fixture();

  for (const remaining of [1, 2, 3]) {
    insertSharedLedger(db, {
      ...nextLedger,
      workspace_id: String(remaining).repeat(64),
      revision: Number.MAX_SAFE_INTEGER - remaining,
    });
  }

  const install = () => installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
  install();
  expect(ledgerDrainActive(db, '1'.repeat(64))).toBe(true);
  expect(ledgerDrainActive(db, '2'.repeat(64))).toBe(true);
  expect(ledgerDrainActive(db, '3'.repeat(64))).toBe(false);
  const installed = db.serialize();
  install();
  expect(db.serialize()).toEqual(installed);
});

test('an inconsistent shared head rolls back rollover installation', () => {
  const db = suite.database;
  insertSharedLedger(db, fixture().nextLedger);
  db.exec("UPDATE agent_host_state SET revision=revision+1 WHERE kind='ledger'");
  const before = db.serialize();
  expect(() => installLedgerRolloverSchemaOnCopy(db, sha256Hex(before))).toThrow(/revision/);
  expect(db.serialize()).toEqual(before);
});
