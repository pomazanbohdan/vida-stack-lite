import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { type AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { sourceCaptureRecord } from '../../src/config/receipt-payload-boundary.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { installLedgerRolloverSchemaOnCopy, ledgerDrainActive } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { openHostStateDatabase, type WorkIdentity } from '../../src/host-state.ts';
import { acquireRolloverFence, rolloverStore } from './ledger-rollover-fixture.ts';

interface CaptureFixture {
  root: string;
  config: AgentRuntimeConfig;
  workspace: string;
  identity: WorkIdentity;
  inspect: () => object;
}

export function checkCaptureDrift(f: CaptureFixture, reacquire: () => void) {
  const db = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);

  try {
    const row = db
      .query<{ payload: string; digest: string }, [string]>(
        'SELECT payload,digest FROM agent_host_stopped_source_capture WHERE workspace_id=?',
      )
      .get(f.workspace);

    if (!row) throw new Error('Missing writer capture');

    const record: unknown = JSON.parse(row.payload);

    if (!isRecord(record) || !isRecord(record.release_operation)) throw new Error('Missing capture release');
    const update = db.query('UPDATE agent_host_stopped_source_capture SET payload=?,digest=? WHERE workspace_id=?');

    for (const change of [
      { released_claims: [] },
      { release_operation: { ...record.release_operation, decision_pointer: 'foreign' } },
    ]) {
      const altered = sourceCaptureRecord({ ...record, ...change });

      expect(update.run(altered.payload, altered.digest, f.workspace).changes).toBe(1);
      const suspended = f.inspect();

      expect(reacquire).toThrow('released lineage changed');
      expect(f.inspect()).toEqual(suspended);
    }

    expect(update.run(row.payload, row.digest, f.workspace).changes).toBe(1);
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}

export async function archiveCapturedWriter(f: CaptureFixture, retry: () => void, reacquire: () => void) {
  const db = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);

  try {
    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    const store = rolloverStore(db, f.identity.project_ids);
    const head = () => store.readHostStateSnapshot(f.identity).ledgerVersion!;
    const before = store.readHostStateSnapshot(f.identity);
    db.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(f.workspace);
    retry();
    const paused = store.readHostStateSnapshot(f.identity);
    expect(paused.work?.execution.status).toBe('suspended');
    expect(paused.work?.lease).toBeNull();
    expect(paused.ledger?.next_sequence).toBe(before.ledger?.next_sequence);
    expect(paused.ledger?.revision).toBe(before.ledger!.revision + 1);
    expect(paused.ledger?.operations.at(-1)?.operation_id).toMatch(/^stopped-source-release-[a-f0-9]{64}$/u);
    expect(reacquire).toThrow(/admission stopped until rollover/u);
    retry();
    expect(store.readHostStateSnapshot(f.identity)).toEqual(paused);
    const first = head();
    const prior = acquireRolloverFence(store, 'capture-first', f.identity.project_ids);
    const published = await store.settleLedgerDrain(prior, first);
    expect(published).not.toBeNull();
    expect(ledgerDrainActive(db, f.workspace)).toBe(false);
    expect(await store.settleLedgerDrain(prior, first)).toEqual(published);
    retry();

    const duplicate = db.query(`INSERT INTO agent_host_stopped_source_capture
      SELECT workspace_id,work_id,attempt+?,coalesce(?,action_id),payload,digest
      FROM agent_host_stopped_source_capture WHERE workspace_id=? AND work_id=?`);

    for (const [offset, action] of [
      [0, randomUUID()],
      [1, null],
    ] as const) {
      const inserted = duplicate.run(offset, action, f.workspace, f.identity.work_id);
      expect(inserted.changes).toBe(1);

      try {
        const before = sha256Hex(db.serialize());
        expect(retry).toThrow(/ambiguous stopped capture/u);
        expect(reacquire).toThrow(/ambiguous stopped capture/u);
        expect(sha256Hex(db.serialize())).toBe(before);
      } finally {
        db.query('DELETE FROM agent_host_stopped_source_capture WHERE rowid=?').run(inserted.lastInsertRowid);
      }
    }

    const journal = store.readWorkSessionJournal(f.identity)!;

    const point = {
      identity: { ...f.identity, project_ids: [...f.identity.project_ids] },
      attempt: journal.attempt,
      run_id: journal.state.run_id,
      work_version: store.readHostStateSnapshot(f.identity).workVersion!,
      journal_version: journal.version,
    };

    expect(() => store.readPausedReleaseArchive(point)).toThrow(/requires writer correction/u);

    const row = db
      .query<{ payload: string }, []>(
        "SELECT payload FROM agent_host_ledger_archive_locator WHERE kind='stopped_release'",
      )
      .get()!;

    const locator: unknown = JSON.parse(row.payload);

    if (!isRecord(locator)) throw new Error('missing stopped locator');

    const rewrite = db.query(
      "UPDATE agent_host_ledger_archive_locator SET payload=?, digest=? WHERE kind='stopped_release'",
    );

    const wrong = canonicalJson({ ...locator, capture_digest: '0'.repeat(64) });

    rewrite.run(wrong, sha256Hex(wrong));
    expect(retry).toThrow(/locator differs/u);
    expect(reacquire).toThrow(/locator differs/u);
    rewrite.run(row.payload, sha256Hex(row.payload));

    const next = head();
    const binding = { ...prior.fence.binding, operation_id: 'capture-second' };

    const receipt = store.acquireLedgerRolloverFence(
      binding,
      randomUUID(),
      store.preflightLedgerRolloverFence(binding, prior),
      prior,
    );

    db.exec(`CREATE TEMP TRIGGER corrupt_stopped_locator AFTER INSERT ON agent_host_ledger_archive BEGIN
      UPDATE agent_host_ledger_archive_locator SET digest='invalid' WHERE kind='stopped_release';
    END`);
    expect(() => store.commitLedgerRollover(receipt, next)).toThrow();
    db.exec('DROP TRIGGER temp.corrupt_stopped_locator');
    store.commitLedgerRollover(receipt, next);
    await store.releaseMaintenanceFence(receipt);
    retry();
    db.query(
      'CREATE TEMP TABLE missing_segment AS SELECT * FROM agent_host_ledger_archive WHERE archived_revision=?',
    ).run(next.revision);

    try {
      db.query('DELETE FROM agent_host_ledger_archive WHERE archived_revision=?').run(next.revision);
      expect(retry).toThrow(/continuity/u);
      expect(reacquire).toThrow(/continuity/u);
    } finally {
      db.exec('INSERT INTO agent_host_ledger_archive SELECT * FROM missing_segment; DROP TABLE temp.missing_segment');
    }

    retry();
  } finally {
    closeWorkspaceDatabaseWithAdmission(db);
  }
}
