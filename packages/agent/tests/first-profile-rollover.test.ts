import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { HostStateStore, type MaintenanceReleaseVerifier } from '../src/host-state.ts';
import { installLedgerRolloverSchemaOnCopy } from '../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { coordinationLedgerJson } from '../src/contracts/envelopes.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { fixture, maintenanceBinding, maintenanceVerifier, workspace } from './helpers/host-state-test-shared.ts';
import { registerHostStateFixture } from './helpers/host-state-fixture.ts';

const suite = registerHostStateFixture();

function host(verifyFirstProfileRollover?: MaintenanceReleaseVerifier['verifyFirstProfileRollover']) {
  const base = { ...maintenanceVerifier, verifyAcquisition: () => {} };
  const verifier = verifyFirstProfileRollover ? { ...base, verifyFirstProfileRollover } : base;

  return new HostStateStore(suite.database, workspace, undefined, undefined, undefined, verifier);
}

async function afterProfile() {
  const db = suite.database;
  const { nextLedger } = fixture();
  nextLedger.tickets = [];
  nextLedger.claims = [];
  const payload = coordinationLedgerJson(nextLedger);
  const head = { revision: nextLedger.revision, digest: sha256Hex(payload) };
  db.query("INSERT INTO agent_host_state VALUES(?,'ledger','shared',?,?,?)").run(
    workspace,
    head.revision,
    payload,
    head.digest,
  );
  installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
  const store = host();
  const profile = store.acquireMaintenanceFence(maintenanceBinding());
  const released = await store.releaseMaintenanceFence(profile);

  const binding = {
    ...maintenanceBinding(),
    operation_id: 'first-archive',
    bindings_digest: canonicalJsonDigest(released),
    request_digest: canonicalJsonDigest({ head, terminal_requests: [] }),
  };

  return { db, head, released, binding, profile, token: randomUUID() };
}

test('first archive consumes one grant and authenticated retries return the original result across generations', async () => {
  const { db, head, released, binding, token } = await afterProfile();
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
  await store.releaseMaintenanceFence(first.receipt);
  const next = { ...maintenanceBinding(), operation_id: 'second-archive' };
  const observation = store.preflightLedgerRolloverFence(next, first.receipt);
  const second = store.acquireLedgerRolloverFence(next, randomUUID(), observation, first.receipt);
  store.commitLedgerRollover(second, first.rollover.new_head);
  await store.releaseMaintenanceFence(second);
  const before = sha256Hex(db.serialize());
  expect(host().commitFirstProfileRollover(released, binding, token, head)).toEqual(first);
  expect(() => store.commitFirstProfileRollover(released, binding, randomUUID(), head)).toThrow(/forged/);
  expect(() => store.commitLedgerRollover(first.receipt, first.rollover.new_head)).toThrow(/first rollover request/);
  expect(sha256Hex(db.serialize())).toBe(before);
  expect(approvals).toBe(1);
});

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
  const completed = recover();
  expect(completed.receipt.fence).toEqual(fence);
  expect(completed.rollover.archived_head).toEqual(head);
  await store.releaseMaintenanceFence(completed.receipt);
});
