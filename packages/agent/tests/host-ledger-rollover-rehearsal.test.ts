import { expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  assertLedgerRolloverSchema,
  hasLedgerRolloverSchema,
  installLedgerRolloverSchemaOnCopy,
} from '../src/config/host-ledger-rollover-schema.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  checkedMaintenanceFence,
  HostStateStore,
  initializeHostDatabaseSchema,
  type MaintenanceFenceBinding,
  type MaintenanceFenceReceipt,
} from '../src/host-state.ts';

import { fixture, workspace } from './helpers/host-state-test-shared.ts';
import { insertSharedLedger } from './helpers/ledger-rollover-fixture.ts';

const rolloverTableDefinitions: { name: string; sql: string }[] = [
  {
    name: 'agent_host_ledger_archive',
    sql: 'CREATE TABLE agent_host_ledger_archive (workspace_id TEXT NOT NULL, archived_revision INTEGER NOT NULL, archived_digest TEXT NOT NULL, operation_id TEXT NOT NULL, ledger_bytes BLOB NOT NULL, receipt_payload TEXT NOT NULL, receipt_digest TEXT NOT NULL, PRIMARY KEY (workspace_id, archived_revision), UNIQUE (workspace_id, operation_id))',
  },
  {
    name: 'agent_host_ledger_archive_locator',
    sql: 'CREATE TABLE agent_host_ledger_archive_locator (workspace_id TEXT NOT NULL, kind TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, run_id TEXT NOT NULL, work_revision INTEGER NOT NULL, operation_id TEXT NOT NULL, archived_revision INTEGER NOT NULL, archived_digest TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY (workspace_id, kind, work_id, attempt, run_id, work_revision))',
  },
  {
    name: 'agent_host_ledger_drain',
    sql: 'CREATE TABLE agent_host_ledger_drain (workspace_id TEXT NOT NULL PRIMARY KEY)',
  },
  {
    name: 'agent_host_ledger_rollover_pending',
    sql: 'CREATE TABLE agent_host_ledger_rollover_pending (workspace_id TEXT NOT NULL PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL)',
  },
];

const rolloverTables = rolloverTableDefinitions.map(({ name }) => name);

const maintenanceVerifier = {
  principal: 'fixture:ledger-rollover',
  projectIds: ['fixture-project'],
  verifyAcquisition: () => {},
  verify: (fence: MaintenanceFenceReceipt['fence']) => ({
    schema: 'MaintenanceReleaseAuthorization/v1' as const,
    principal: 'fixture:ledger-rollover',
    fence_digest: canonicalJsonDigest(fence),
    closure_digest: fence.binding.closure_digest,
    bundle_digest: fence.binding.bundle_digest,
  }),
};

function maintenanceBinding(operationId = 'rollover-rehearsal'): MaintenanceFenceBinding {
  return {
    schema: 'MaintenanceFenceBinding/v1',
    project_ids: ['fixture-project'],
    operation_id: operationId,
    manifest_digest: 'b'.repeat(64),
    request_digest: 'c'.repeat(64),
    bindings_digest: 'd'.repeat(64),
    closure_digest: 'e'.repeat(64),
    bundle_digest: 'f'.repeat(64),
  };
}

function databaseDigest(database: Database): string {
  return createHash('sha256').update(database.serialize()).digest('hex');
}

async function withHostDatabase<T>(run: (database: Database) => T | Promise<T>): Promise<T> {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-ledger-rollover-'));
  const database = new Database(path.join(root, 'host.sqlite'), { strict: true });

  try {
    database.exec('PRAGMA journal_mode=DELETE');
    database.exec('PRAGMA synchronous=FULL');
    initializeHostDatabaseSchema(database);

    return await run(database);
  } finally {
    database.close();
    rmSync(root, { recursive: true, force: true });
  }
}

function rolloverTableNames(database: Database): string[] {
  return database
    .query<{ name: string }, []>("SELECT name FROM main.sqlite_schema WHERE type = 'table' ORDER BY name")
    .all()
    .map((row) => row.name)
    .filter((name) => rolloverTables.includes(name));
}

function installRolloverSchema(database: Database): void {
  installLedgerRolloverSchemaOnCopy(database, databaseDigest(database));
}

function seedSentinel(database: Database): void {
  database
    .query('INSERT INTO agent_host_state VALUES (?,?,?,?,?,?)')
    .run(workspace, 'fixture', 'sentinel', 1, '{}', '0'.repeat(64));
}

function protectedRows(database: Database) {
  return {
    database: databaseDigest(database),
    maintenance: database.query('SELECT * FROM agent_host_maintenance ORDER BY workspace_id').all(),
    state: database.query('SELECT * FROM agent_host_state ORDER BY kind,id').all(),
  };
}

function openStore(database: Database): HostStateStore {
  return new HostStateStore(database, workspace, undefined, undefined, undefined, maintenanceVerifier);
}

function prepareFence(database: Database) {
  installRolloverSchema(database);
  seedSentinel(database);

  const { nextLedger } = fixture();
  const head = insertSharedLedger(database, { ...nextLedger, tickets: [], claims: [] });

  return { store: openStore(database), binding: maintenanceBinding(), head };
}

test('rollover schema copy install refuses a wrong beforeimage digest and preserves bytes', async () => {
  await withHostDatabase((database) => {
    const before = database.serialize();
    const actual = databaseDigest(database);
    const wrong = (actual.startsWith('0') ? '1' : '0') + actual.slice(1);
    expect(wrong).not.toBe(actual);
    expect(() => installLedgerRolloverSchemaOnCopy(database, wrong)).toThrow(
      'Ledger rollover SQLite beforeimage differs',
    );
    expect(database.serialize()).toEqual(before);
    expect(rolloverTableNames(database)).toEqual([]);
    expect(database.inTransaction).toBe(false);
  });
});

test('rollover schema copy install creates the three tables with their exact columns', async () => {
  await withHostDatabase((database) => {
    installRolloverSchema(database);
    expect(rolloverTableNames(database)).toEqual(rolloverTables);

    const columns = (table: string) =>
      database
        .query<{ name: string }, [string]>('SELECT name FROM pragma_table_info(?) ORDER BY cid')
        .all(table)
        .map((row) => row.name);

    expect(columns('agent_host_ledger_rollover_pending')).toEqual(['workspace_id', 'revision', 'payload', 'digest']);
    expect(columns('agent_host_ledger_archive')).toEqual(
      'workspace_id archived_revision archived_digest operation_id ledger_bytes receipt_payload receipt_digest'.split(
        ' ',
      ),
    );
    expect(columns('agent_host_ledger_archive_locator')).toEqual(
      'workspace_id kind work_id attempt run_id work_revision operation_id archived_revision archived_digest payload digest'.split(
        ' ',
      ),
    );
    expect(() => assertLedgerRolloverSchema(database)).not.toThrow();
    expect(
      database
        .query<{ name: string; sql: string | null }, []>(
          "SELECT name,sql FROM main.sqlite_schema WHERE type='table' AND name LIKE 'agent_host_ledger_%' ORDER BY name",
        )
        .all(),
    ).toEqual(rolloverTableDefinitions);
    database.exec('CREATE INDEX rollover_extra_archive ON agent_host_ledger_archive(archived_revision)');
    expect(() => assertLedgerRolloverSchema(database)).toThrow('Ledger rollover schema differs from the bundle');
  });
});

test('rollover schema copy install repeats idempotently with the post-install digest', async () => {
  await withHostDatabase((database) => {
    const beforeImage = databaseDigest(database);
    installLedgerRolloverSchemaOnCopy(database, beforeImage);
    const installed = database.serialize();
    const installedDigest = databaseDigest(database);
    expect(installedDigest).not.toBe(beforeImage);
    expect(() => installLedgerRolloverSchemaOnCopy(database, installedDigest)).not.toThrow();
    expect(database.serialize()).toEqual(installed);
    expect(() => installLedgerRolloverSchemaOnCopy(database, beforeImage)).toThrow(
      'Ledger rollover SQLite beforeimage differs',
    );
    expect(database.serialize()).toEqual(installed);
    expect(rolloverTableNames(database)).toEqual(rolloverTables);
  });
});

test('rollover schema copy install rejects a differing pre-existing table and preserves bytes', async () => {
  await withHostDatabase((database) => {
    database.exec('CREATE TABLE agent_host_ledger_rollover_pending (workspace_id TEXT PRIMARY KEY)');
    const before = database.serialize();
    const beforeImage = databaseDigest(database);
    expect(() => installLedgerRolloverSchemaOnCopy(database, beforeImage)).toThrow(
      'Ledger rollover schema differs from the bundle',
    );
    expect(database.serialize()).toEqual(before);
    expect(rolloverTableNames(database)).toEqual(['agent_host_ledger_rollover_pending']);
    expect(
      database
        .query<{ sql: string | null }, []>(
          "SELECT sql FROM main.sqlite_schema WHERE type = 'table' AND name = 'agent_host_ledger_rollover_pending'",
        )
        .get()?.sql,
    ).toContain('workspace_id TEXT PRIMARY KEY');
  });
});

test('rollover fence methods refuse without the installed rollover schema', async () => {
  await withHostDatabase((database) => {
    seedSentinel(database);
    const store = openStore(database);
    const binding = maintenanceBinding();
    const before = protectedRows(database);
    expect(() => assertLedgerRolloverSchema(database)).toThrow('Ledger rollover schema is unavailable');
    expect(() => store.preflightLedgerRolloverFence(binding)).toThrow('Ledger rollover schema is unavailable');
    expect(() => store.acquireLedgerRolloverFence(binding, randomUUID(), null)).toThrow(
      'Ledger rollover schema is unavailable',
    );
    expect(protectedRows(database)).toEqual(before);
    expect(database.inTransaction).toBe(false);
  });
});

test('rollover schema copy install requires exact Host base table DDL and preserves bytes', async () => {
  const malformed = [
    [
      'agent_host_state',
      'CREATE TABLE agent_host_state (workspace_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT, PRIMARY KEY (workspace_id, kind, id))',
    ],
    [
      'agent_host_maintenance',
      'CREATE TABLE agent_host_maintenance (workspace_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT, digest TEXT NOT NULL)',
    ],
  ] as const;

  for (const [name, sql] of malformed) {
    await withHostDatabase((database) => {
      database.exec(`DROP TABLE ${name}`);
      database.exec(sql);
      const before = database.serialize();
      const beforeimageDigest = databaseDigest(database);

      expect(() => installLedgerRolloverSchemaOnCopy(database, beforeimageDigest)).toThrow(
        `Ledger rollover requires the exact ${name} schema`,
      );
      expect(database.serialize()).toEqual(before);
      expect(rolloverTableNames(database)).toEqual([]);
      expect(database.inTransaction).toBe(false);
    });
  }
});

test('rollover rehearsal preserves WAL schema across restart and restores the exact beforeimage', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-ledger-rollover-restart-'));
  const filename = path.join(root, 'host.sqlite');
  let database = new Database(filename, { strict: true });
  let open = true;

  const closeDatabase = () => {
    database.close();
    open = false;
  };

  try {
    database.exec('PRAGMA journal_mode=WAL');
    database.exec('PRAGMA synchronous=FULL');
    initializeHostDatabaseSchema(database);
    seedSentinel(database);
    const binding = maintenanceBinding();
    const store = openStore(database);
    const released = await store.releaseMaintenanceFence(store.acquireMaintenanceFence(binding));
    const beforeimage = Buffer.from(database.serialize());
    const beforeimageDigest = createHash('sha256').update(beforeimage).digest('hex');
    const wrongDigest = (beforeimageDigest.startsWith('0') ? '1' : '0') + beforeimageDigest.slice(1);

    expect(() => installLedgerRolloverSchemaOnCopy(database, wrongDigest)).toThrow(
      'Ledger rollover SQLite beforeimage differs',
    );
    expect(database.serialize()).toEqual(beforeimage);
    installLedgerRolloverSchemaOnCopy(database, beforeimageDigest);
    expect(database.query('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' });
    expect(rolloverTableNames(database)).toEqual(rolloverTables);
    const installedDigest = databaseDigest(database);
    expect(installedDigest).not.toBe(beforeimageDigest);
    closeDatabase();
    database = new Database(filename, { strict: true });
    open = true;
    assertLedgerRolloverSchema(database);
    expect(databaseDigest(database)).toBe(installedDigest);
    expect(() => openStore(database).preflightLedgerRolloverFence(binding)).toThrow(
      'Ledger rollover cannot replace an unretired maintenance release proof',
    );
    closeDatabase();

    for (const suffix of ['-wal', '-shm']) rmSync(filename + suffix, { force: true });
    writeFileSync(filename, beforeimage);
    database = new Database(filename, { strict: true });
    open = true;
    expect(databaseDigest(database)).toBe(beforeimageDigest);
    expect(rolloverTableNames(database)).toEqual([]);
    expect(() => assertLedgerRolloverSchema(database)).toThrow('Ledger rollover schema is unavailable');
    expect(openStore(database).readMaintenanceFence()).toEqual(released);
    closeDatabase();
  } finally {
    if (open) database.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('rollover fence requires an acquisition verifier and rolls back when it throws', async () => {
  await withHostDatabase((database) => {
    installRolloverSchema(database);
    seedSentinel(database);
    const binding = maintenanceBinding();
    const before = protectedRows(database);
    const { verifyAcquisition: _omitted, ...withoutAcquisition } = maintenanceVerifier;
    const unverified = new HostStateStore(database, workspace, undefined, undefined, undefined, withoutAcquisition);
    const refusal = 'Ledger rollover requires a maintenance acquisition verifier';
    expect(() => unverified.preflightLedgerRolloverFence(binding)).toThrow(refusal);
    expect(() => unverified.acquireLedgerRolloverFence(binding, randomUUID(), null)).toThrow(refusal);

    const drifted = new HostStateStore(database, workspace, undefined, undefined, undefined, {
      ...maintenanceVerifier,
      verifyAcquisition: () => {
        throw new Error('fixture dependency drift');
      },
    });

    expect(() => drifted.acquireLedgerRolloverFence(binding, randomUUID(), null)).toThrow('fixture dependency drift');
    expect(protectedRows(database)).toEqual(before);
  });
});

test('rollover guard refuses nested transactions, temporary shadows and a missing Host base schema', async () => {
  await withHostDatabase((database) => {
    installRolloverSchema(database);
    const store = openStore(database);

    database.transaction(() => {
      expect(() => store.preflightLedgerRolloverFence(maintenanceBinding())).toThrow(
        'nested host state transaction forbidden',
      );
    })();

    const queries = spyOn(database, 'query');

    try {
      expect(hasLedgerRolloverSchema(database)).toBe(true);
      expect(queries.mock.calls).toHaveLength(1);
      database.exec('CREATE TEMP VIEW AGENT_HOST_LEDGER_ARCHIVE AS SELECT 1');
      expect(() => hasLedgerRolloverSchema(database)).toThrow('shadowed by a temporary object');
      database.exec('DROP VIEW temp.AGENT_HOST_LEDGER_ARCHIVE');
      expect(hasLedgerRolloverSchema(database)).toBe(true);
      expect(queries.mock.calls).toHaveLength(3);
    } finally {
      queries.mockRestore();
    }

    database.exec('CREATE TEMP TABLE agent_host_ledger_archive (workspace_id TEXT)');
    expect(() => assertLedgerRolloverSchema(database)).toThrow('shadowed by a temporary object');
    database.exec('DROP TABLE temp.agent_host_ledger_archive');
    database.exec('CREATE TEMP TABLE agent_host_state (workspace_id TEXT)');
    expect(() => installRolloverSchema(database)).toThrow('shadowed by a temporary object');
    database.exec('DROP TABLE temp.agent_host_state');
    database.exec('DROP TABLE main.agent_host_maintenance');
    expect(() => installRolloverSchema(database)).toThrow('agent_host_maintenance');
  });
});

test('rollover fence preflight is null and acquisition creates the first fence when no prior exists', async () => {
  await withHostDatabase((database) => {
    const { store, binding, head } = prepareFence(database);
    const token = randomUUID();
    const before = protectedRows(database);
    const query = spyOn(database, 'query');

    try {
      expect(store.preflightLedgerRolloverFence(binding)).toBeNull();
      expect(query.mock.calls.filter(([sql]) => String(sql).includes('main.sqlite_schema'))).toHaveLength(1);
    } finally {
      query.mockRestore();
    }

    expect(protectedRows(database)).toEqual(before);
    const receipt = store.acquireLedgerRolloverFence(binding, token, null);
    expect(receipt.token).toBe(token);
    const initial = { workspace_id: workspace, revision: 1, generation: 1, binding };
    expect(receipt.fence).toMatchObject({ schema: 'MaintenanceFence/v1', status: 'held', ...initial });
    expect(store.readMaintenanceFence()).toEqual(receipt.fence);
    const { token_digest, ...fields } = receipt.fence;
    expect(token_digest).toBe(canonicalJsonDigest({ purpose: 'ledger-rollover', ...initial, token, head }));
    expect(() => store.acquireMaintenanceFenceWithRecordedToken(binding, token)).toThrow(
      'maintenance fence receipt stale or forged',
    );
    expect(store.readMaintenanceFence()).toEqual(receipt.fence);
    const { operation_id, ...bindingFields } = binding;
    const inheritedToken = { ...fields, extra: true };
    const inheritedOperation = { ...bindingFields, extra: true };
    Object.setPrototypeOf(inheritedToken, { token_digest });
    Object.setPrototypeOf(inheritedOperation, { operation_id });
    expect(() => checkedMaintenanceFence(inheritedToken)).toThrow('maintenance fence invalid');
    expect(() => checkedMaintenanceFence({ ...receipt.fence, binding: inheritedOperation })).toThrow(
      'maintenance binding invalid',
    );

    for (const key of ['revision', 'generation'])
      for (const counter of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, '1'])
        expect(() => checkedMaintenanceFence({ ...receipt.fence, [key]: counter })).toThrow(
          'maintenance fence invalid',
        );

    expect(protectedRows(database).state).toEqual(before.state);
    expect(database.inTransaction).toBe(false);
  });
});

test('rollover fence preflight digests a held same-binding fence and acquisition reacquires it', async () => {
  await withHostDatabase((database) => {
    const { store, binding } = prepareFence(database);
    const token = randomUUID();
    const initial = store.acquireLedgerRolloverFence(binding, token, null);
    const before = protectedRows(database);
    const priorDigest = store.preflightLedgerRolloverFence(binding);
    expect(priorDigest).toBe(canonicalJsonDigest(initial.fence));
    const reacquired = store.acquireLedgerRolloverFence(binding, token, priorDigest);
    expect(reacquired).toEqual(initial);
    expect(protectedRows(database)).toEqual(before);
    expect(database.inTransaction).toBe(false);
  });
});

test('rollover fence refuses a foreign held fence without changing maintenance or host state', async () => {
  await withHostDatabase((database) => {
    const { store, binding } = prepareFence(database);
    const foreignBinding = maintenanceBinding('foreign-operation');
    const foreign = store.acquireMaintenanceFence(foreignBinding);
    const before = protectedRows(database);
    expect(() => store.preflightLedgerRolloverFence(binding)).toThrow(
      'held maintenance fence belongs to another operation',
    );
    expect(() => store.acquireLedgerRolloverFence(binding, randomUUID(), canonicalJsonDigest(foreign.fence))).toThrow(
      'held maintenance fence belongs to another operation',
    );
    expect(protectedRows(database)).toEqual(before);
    expect(database.inTransaction).toBe(false);
  });
});

test('rollover fence refuses a released prior without changing maintenance or host state', async () => {
  await withHostDatabase(async (database) => {
    const { store, binding } = prepareFence(database);
    const released = await store.releaseMaintenanceFence(store.acquireMaintenanceFence(binding));
    const before = protectedRows(database);
    expect(() => store.preflightLedgerRolloverFence(binding)).toThrow(/prior operation has no committed rollover/);
    expect(() => store.acquireLedgerRolloverFence(binding, randomUUID(), canonicalJsonDigest(released))).toThrow(
      /prior operation has no committed rollover/,
    );
    expect(protectedRows(database)).toEqual(before);
    expect(store.readMaintenanceFence()).toEqual(released);
    expect(database.inTransaction).toBe(false);
  });
});

test('rollover fence refuses when the prior fence changes between preflight and acquisition', async () => {
  await withHostDatabase(async (database) => {
    const { store, binding } = prepareFence(database);
    const initial = store.acquireMaintenanceFence(binding);
    const priorDigest = store.preflightLedgerRolloverFence(binding);
    expect(priorDigest).toBe(canonicalJsonDigest(initial.fence));
    const held = protectedRows(database);
    expect(() => store.acquireLedgerRolloverFence(binding, initial.token, priorDigest)).toThrow(/forged/u);
    expect(() => store.commitLedgerRollover(initial, { revision: 1, digest: 'a'.repeat(64) })).toThrow(/forged/u);
    expect(protectedRows(database)).toEqual(held);
    await store.releaseMaintenanceFence(initial);
    const replacement = store.acquireMaintenanceFence(binding);
    expect(canonicalJsonDigest(replacement.fence)).not.toBe(priorDigest);
    const before = protectedRows(database);
    expect(() => store.acquireLedgerRolloverFence(binding, randomUUID(), priorDigest)).toThrow(
      'Ledger rollover preflight maintenance fence changed',
    );
    expect(protectedRows(database)).toEqual(before);
    expect(store.readMaintenanceFence()).toEqual(replacement.fence);
    expect(database.inTransaction).toBe(false);
  });
});
