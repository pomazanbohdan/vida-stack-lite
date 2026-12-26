import assert from 'node:assert/strict';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, spyOn, test } from 'bun:test';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createFailedFinalCorrectionFixture } from '../helpers/failed-final-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';

test('ordinary assurance rolls back Host preparation when the final packet conflicts', async () => {
  const fixture = await createFailedFinalCorrectionFixture('passing');
  let completed = false;
  let failure: { error: unknown } | undefined;

  try {
    const before = fixture.store.readHostStateSnapshot(fixture.identity);
    assert.ok(before.work?.lease);
    expect(before.work.lifecycle.phase).toBe('PLAN');
    const readRows = nativeDatabaseSnapshotReader(fixture.database);
    const rows = readRows();

    const packet = path.join(
      fixture.root,
      '.agent',
      'work',
      fixture.identity.work_id,
      'final-assurance-' + (before.work.lifecycle.assurance.correction_count + 1) + '-packet.json',
    );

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

    writeFileSync(packet, 'conflicting packet\n', { flag: 'wx' });

    try {
      expect(prepare).toThrow('artifact retry differs');
      expect(readRows()).toEqual(rows);
      expect(readFileSync(packet, 'utf8')).toBe('conflicting packet\n');
      expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toBeNull();
    } finally {
      unlinkSync(packet);
    }

    const result = prepare();
    expect(result.version.revision).toBe(1);
    const after = fixture.store.readHostStateSnapshot(fixture.identity);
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
