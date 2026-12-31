import { installLedgerRolloverSchemaOnCopy, ledgerDrainActive } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { writeFixtureLedger } from '../helpers/ledger-rollover-fixture.ts';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, spyOn, test } from 'bun:test';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createFailedFinalCorrectionFixture } from '../helpers/failed-final-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';

type AssuranceFixture = Awaited<ReturnType<typeof createFailedFinalCorrectionFixture>>;

type Snapshot = ReturnType<AssuranceFixture['store']['readHostStateSnapshot']>;

function checkPreparationCapacity(
  fixture: AssuranceFixture,
  before: Snapshot,
  packet: string,
  prepare: (current: Snapshot) => ReturnType<AssuranceFixture['store']['prepareFinalAssuranceAtomically']>,
) {
  assert.ok(before.ledger);
  const files = () => readdirSync(path.dirname(packet)).sort();
  const initial = files();

  const open = before.ledger.tickets.filter((entry) =>
    ['active', 'queued', 'ready_for_handoff'].includes(entry.status),
  ).length;

  const short = writeFixtureLedger(fixture.database, {
    ...before.ledger,
    revision: Number.MAX_SAFE_INTEGER - open - 1 - 4,
  });

  expect(() => prepare({ ...before, ledgerVersion: short })).toThrow(/release revision capacity/);
  expect(files()).toEqual(initial);
  expect(ledgerDrainActive(fixture.database, fixture.store.workspaceId)).toBe(true);
  writeFixtureLedger(fixture.database, before.ledger);
  fixture.database.query('DELETE FROM agent_host_ledger_drain WHERE workspace_id=?').run(fixture.store.workspaceId);

  return { open, short };
}

test('ordinary assurance rolls back Host preparation when the final packet conflicts', async () => {
  const fixture = await createFailedFinalCorrectionFixture('passing');
  let completed = false;
  let failure: { error: unknown } | undefined;

  try {
    const before = fixture.store.readHostStateSnapshot(fixture.identity);
    assert.ok(before.work?.lease && before.ledger);
    expect(before.work.lifecycle.phase).toBe('PLAN');
    installLedgerRolloverSchemaOnCopy(fixture.database, sha256Hex(fixture.database.serialize()));
    const readRows = nativeDatabaseSnapshotReader(fixture.database);
    const rows = readRows();

    const directory = path.join(fixture.root, '.agent', 'work', fixture.identity.work_id);
    const generation = before.work.lifecycle.assurance.correction_count + 1;
    const packet = path.join(directory, 'final-assurance-' + generation + '-packet.json');

    const prepare = (current = before) => {
      assert.ok(current.workVersion && current.ledgerVersion);

      return fixture.store.prepareFinalAssuranceAtomically({
        identity: fixture.identity,
        attempt: 1,
        expectedWork: current.workVersion,
        expectedLedger: current.ledgerVersion,
        expectedJournal: fixture.journal.version,
        expectedMaintenanceGeneration: current.maintenanceGeneration,
        preparationPath: fixture.preparationPath,
      });
    };

    const lease = before.work.lease;
    const ticket = before.ledger?.tickets.find((entry) => entry.ticket_id === lease.ticket_id);
    assert.ok(ticket?.expires_at);
    const expiry = Date.parse(ticket.expires_at);
    const expired = spyOn(Date, 'now').mockReturnValue(expiry);

    try {
      for (const now of [expiry, expiry + 1]) {
        expired.mockReturnValue(now);
        expect(prepare).toThrow('final assurance lease expired');
        expect(readRows()).toEqual(rows);
      }
    } finally {
      expired.mockRestore();
    }

    const { open, short } = checkPreparationCapacity(fixture, before, packet, prepare);
    expect(readRows()).toEqual(rows);

    writeFileSync(packet, 'conflicting packet\n', { flag: 'wx' });

    try {
      expect(prepare).toThrow('artifact retry differs');
      expect(readRows()).toEqual(rows);
      expect(readFileSync(packet, 'utf8')).toBe('conflicting packet\n');
      expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toBeNull();
    } finally {
      unlinkSync(packet);
    }

    const exact = writeFixtureLedger(fixture.database, { ...before.ledger, revision: short.revision - 1 });
    const result = prepare({ ...before, ledgerVersion: exact });
    expect(result.version.revision).toBe(1);
    const after = fixture.store.readHostStateSnapshot(fixture.identity);
    expect(after.ledgerVersion?.revision).toBe(Number.MAX_SAFE_INTEGER - open - 1);
    expect(ledgerDrainActive(fixture.database, fixture.store.workspaceId)).toBe(true);
    expect(after.work?.lifecycle.phase).toBe('VERIFY');
    expect(after.work?.lease).toEqual(before.work.lease);
    const retained = fixture.store.readWorkSessionJournal(fixture.identity);
    expect({ version: retained?.version, state: retained?.state }).toEqual({
      version: fixture.journal.version,
      state: fixture.journal.state,
    });
    const committed = readRows();
    const contents = readFileSync(packet);
    expect(prepare(after)).toEqual(result);
    expect(readRows()).toEqual(committed);
    expect(readFileSync(packet)).toEqual(contents);
    completed = true;
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          fixture.close(completed);

          return undefined;
        },
      ],
      failure,
    );
  }
}, 20000);
