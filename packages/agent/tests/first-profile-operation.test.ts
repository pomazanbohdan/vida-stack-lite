import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { firstProfileRolloverVerifier } from '../bin/runtime-config-rebind.ts';
import { HostStateStore, firstProfileRolloverGrantDigest } from '../src/trusted-host.ts';
import { installLedgerRolloverSchemaOnCopy } from '../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { coordinationLedgerJson } from '../src/contracts/envelopes.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { fixture as ledgerFixture, maintenanceVerifier, maintenanceBinding } from './helpers/host-state-test-shared.ts';
import {
  fixture,
  approveProfilePlan,
  configureProfile,
  profileEffectArgs,
  profileOperation,
  registerRuntimeConfigFixtureCleanup,
  withDatabase,
} from './helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

function seedLedger(f: ReturnType<typeof fixture>) {
  const ledger = { ...ledgerFixture().nextLedger, workspace_id: f.workspace, tickets: [], claims: [] };
  const payload = coordinationLedgerJson(ledger);
  const head = { revision: ledger.revision, digest: sha256Hex(payload) };
  withDatabase(f, (db) => {
    db.query("INSERT INTO agent_host_state VALUES(?,'ledger','shared',?,?,?)").run(
      f.workspace,
      head.revision,
      payload,
      head.digest,
    );
  });

  return head;
}

function assertPendingRecovery(
  db: Database,
  wrongToken: () => void,
  retryProfile: () => void,
  retryLedger: () => void,
) {
  const pending = sha256Hex(db.serialize());
  expect(wrongToken).toThrow(/held fence differs/);
  expect(sha256Hex(db.serialize())).toBe(pending);
  db.exec(`CREATE TEMP TABLE saved_intent AS SELECT * FROM main.agent_host_ledger_rollover_pending;
    DELETE FROM main.agent_host_ledger_rollover_pending`);
  const missing = sha256Hex(db.serialize());

  for (const recover of [retryProfile, retryLedger]) {
    expect(recover).toThrow(/pending record missing or changed/);
    expect(sha256Hex(db.serialize())).toBe(missing);
  }

  db.exec('INSERT INTO main.agent_host_ledger_rollover_pending SELECT * FROM temp.saved_intent');
}

test('first archive checks the retained profile operation and current files inside acquisition', async () => {
  const f = fixture();
  const head = seedLedger(f);
  const approval = await approveProfilePlan(f.root);
  await configureProfile(profileEffectArgs(f.root, 'apply', approval));
  const file = path.join(f.root, '.agent/work/session-handoff.v1.sqlite');
  let db = new Database(file, { strict: true });

  try {
    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    const released = new HostStateStore(db, f.workspace).readMaintenanceFence();

    if (!released) throw Error('missing profile release');
    const operationPath = '.agent/work/' + profileOperation + '/runtime-config-rebind-operation.v1.json';
    const evidence = readFileSync(path.join(f.root, operationPath));

    const binding = {
      ...maintenanceBinding(),
      project_ids: released.binding.project_ids,
      operation_id: 'first-after-profile',
      manifest_digest: sha256Hex(evidence),
      bindings_digest: canonicalJsonDigest(released),
      request_digest: canonicalJsonDigest({ head, terminal_requests: [] }),
    };

    const token = randomUUID();
    const revision = released.revision + 1;
    const generation = released.generation + 1;

    const tokenDigest = canonicalJsonDigest({
      purpose: 'first-profile-rollover',
      workspace_id: f.workspace,
      revision,
      generation,
      binding,
      token,
    });

    const held = { ...released, revision, generation, status: 'held' as const, binding, token_digest: tokenDigest };
    const approvalDigest = canonicalJsonDigest(held);
    expect(firstProfileRolloverGrantDigest(released, binding, token)).toBe(approvalDigest);

    const verifier = { ...maintenanceVerifier, projectIds: binding.project_ids, verifyAcquisition: () => {} };

    const openStore = (connection: Database, authority = verifier) =>
      new HostStateStore(connection, f.workspace, undefined, undefined, undefined, authority, f.root);

    const approved = { ...verifier, verifyFirstProfileRollover: firstProfileRolloverVerifier(f.root, approvalDigest) };
    const store = openStore(db, approved);

    const commit = () => store.commitFirstProfileRollover(released, binding, token, head);
    const before = sha256Hex(db.serialize());
    expect(() => store.commitFirstProfileRollover(released, binding, randomUUID(), head)).toThrow(
      'first archive approval differs',
    );
    f.put('agent-runtime.config.v1.yaml', f.target + '\n');
    expect(commit).toThrow();
    f.put('agent-runtime.config.v1.yaml', f.target);
    f.put(operationPath, Buffer.concat([evidence, Buffer.from('\n')]));
    expect(commit).toThrow();
    f.put(operationPath, evidence);
    expect(sha256Hex(db.serialize())).toBe(before);
    db.exec(`CREATE TEMP TRIGGER stop_ledger BEFORE UPDATE OF revision ON main.agent_host_state
      WHEN OLD.kind='ledger' BEGIN SELECT RAISE(ABORT, 'stop_ledger'); END`);
    expect(commit).toThrow('stop_ledger');
    db.close();
    db = new Database(file, { strict: true, create: false });

    const resumed = openStore(db);
    expect(resumed.readMaintenanceFence()).toEqual(held);
    expect(db.query('SELECT COUNT(*) AS n FROM agent_host_ledger_rollover_pending').get()).toEqual({ n: 1 });
    expect(db.query('SELECT COUNT(*) AS n FROM agent_host_ledger_archive').get()).toEqual({ n: 0 });
    expect(db.query("SELECT revision,digest FROM agent_host_state WHERE kind='ledger'").get()).toEqual(head);
    const retry = () => resumed.commitFirstProfileRollover(released, binding, token, head);
    assertPendingRecovery(
      db,
      () => resumed.commitFirstProfileRollover(released, binding, randomUUID(), head),
      retry,
      () => resumed.commitLedgerRollover({ fence: held, token }, head),
    );
    const first = retry();
    expect(first.rollover.archived_head).toEqual(head);
    db.close();
    db = new Database(file, { strict: true, create: false });
    const published = openStore(db);
    const replay = () => published.commitFirstProfileRollover(released, binding, token, head);
    const heldAfterPublish = sha256Hex(db.serialize());
    expect(replay()).toEqual(first);
    expect(sha256Hex(db.serialize())).toBe(heldAfterPublish);
    await published.releaseMaintenanceFence(first.receipt);
    const after = sha256Hex(db.serialize());
    expect(replay()).toEqual(first);
    expect(sha256Hex(db.serialize())).toBe(after);
    expect(db.query('SELECT COUNT(*) AS n FROM agent_host_ledger_archive').get()).toEqual({ n: 1 });
    expect(readFileSync(path.join(f.root, operationPath))).toEqual(evidence);
  } finally {
    db.close();
  }
}, 30000);
