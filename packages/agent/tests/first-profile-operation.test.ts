import { expect, test } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { firstProfileRolloverVerifier } from '../bin/runtime-config-rebind.ts';
import { HostStateStore, firstProfileRolloverGrantDigest } from '../src/host-state.ts';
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

test('first archive checks the retained profile operation and current files inside acquisition', async () => {
  const f = fixture();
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
  const approval = await approveProfilePlan(f.root);
  await configureProfile(profileEffectArgs(f.root, 'apply', approval));
  const file = path.join(f.root, '.agent/work/session-handoff.v1.sqlite');
  const db = new Database(file, { strict: true });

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
    const approvalDigest = firstProfileRolloverGrantDigest(released, binding, token);

    const store = new HostStateStore(
      db,
      f.workspace,
      undefined,
      undefined,
      undefined,
      {
        ...maintenanceVerifier,
        projectIds: binding.project_ids,
        verifyAcquisition: () => {},
        verifyFirstProfileRollover: firstProfileRolloverVerifier(f.root, approvalDigest),
      },
      f.root,
    );

    const commit = () => store.commitFirstProfileRollover(released, binding, token, head);
    const before = sha256Hex(db.serialize());
    f.put('agent-runtime.config.v1.yaml', f.target + '\n');
    expect(commit).toThrow();
    f.put('agent-runtime.config.v1.yaml', f.target);
    f.put(operationPath, Buffer.concat([evidence, Buffer.from('\n')]));
    expect(commit).toThrow();
    f.put(operationPath, evidence);
    expect(sha256Hex(db.serialize())).toBe(before);
    const first = commit();
    await store.releaseMaintenanceFence(first.receipt);
    const after = sha256Hex(db.serialize());
    expect(commit()).toEqual(first);
    expect(sha256Hex(db.serialize())).toBe(after);
    expect(readFileSync(path.join(f.root, operationPath))).toEqual(evidence);
  } finally {
    db.close();
  }
}, 30000);
