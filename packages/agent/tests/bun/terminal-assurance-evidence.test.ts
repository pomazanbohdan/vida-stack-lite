import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, spyOn, test } from 'bun:test';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createFailedFinalCorrectionFixture } from '../helpers/failed-final-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';

test.each(['expired terminal', 'unreported delivery'] as const)(
  'reads accepted terminal assurance evidence: %s',
  async (state) => {
    const terminal = state === 'expired terminal';
    const f = await createFailedFinalCorrectionFixture('passing', terminal ? {} : { stopAfterDeliveryIssue: true });
    let completed = false;
    let failure: { error: unknown } | undefined;

    try {
      const { host, journal } = f.store.readWorkSessionSnapshot(f.identity, 1);
      assert.ok(host.work?.lease && host.workVersion && host.ledgerVersion && journal);
      const lease = host.work.lease;
      const ticket = host.ledger?.tickets.find((entry) => entry.ticket_id === host.work?.lease?.ticket_id);
      assert.ok(ticket?.expires_at);
      const readRows = nativeDatabaseSnapshotReader(f.database);
      const rows = readRows();

      const request = {
        identity: f.identity,
        attempt: 1,
        nativeSessionHandle: lease.thread_id,
        generation: lease.generation,
        expectedWork: host.workVersion,
        expectedLedger: host.ledgerVersion,
        expectedJournal: journal.version,
        expectedMaintenanceGeneration: host.maintenanceGeneration,
      };

      const read = () => f.store.inspectExpiredTerminalAssurance(request);

      if (terminal) {
        expect(read).toThrow('terminal assurance expired execution owner differs');
        expect(readRows()).toEqual(rows);
      }

      const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(ticket.expires_at) + 1);

      try {
        if (terminal) {
          const queries = spyOn(f.database, 'query');

          try {
            expect(read()).toMatchObject({
              runId: journal.state.run_id,
              journal: journal.version,
              sourceDigest: journal.state.source_scope?.digest,
              writers: 1,
              validationReports: 2,
              testReports: 1,
            });

            const gateReads = queries.mock.calls.filter(([sql]) =>
              sql.endsWith(' FROM agent_host_reconciliation WHERE workspace_id=?'),
            ).length;

            expect(gateReads).toBe(1);
          } finally {
            queries.mockRestore();
          }

          expect(readRows()).toEqual(rows);
          expect(() =>
            f.store.inspectExpiredTerminalAssurance({
              ...request,
              expectedJournal: { ...journal.version, revision: journal.version.revision + 1 },
            }),
          ).toThrow('state compare-and-swap conflict');
          expect(() =>
            f.store.inspectExpiredTerminalAssurance({
              ...request,
              nativeSessionHandle: lease.thread_id + ':foreign',
            }),
          ).toThrow('terminal assurance expired execution owner differs');
          expect(readRows()).toEqual(rows);
          const enginePath = path.join(f.root, sessionBridgeDatabaseRelativePath(f.config));
          const heldEnginePath = enginePath + '.held-for-refusal';
          renameSync(enginePath, heldEnginePath);

          try {
            expect(read).toThrow(
              'Terminal assurance evidence: persisted engine and Journal do not prove the same success',
            );
            expect(readRows()).toEqual(rows);
          } finally {
            renameSync(heldEnginePath, enginePath);
          }

          const sourcePath = path.join(f.root, 'AGENT.sidecar.md');
          const source = readFileSync(sourcePath);

          try {
            writeFileSync(sourcePath, Buffer.concat([source, Buffer.from('\nchanged scoped Source\n')]));
            expect(read).toThrow('Terminal assurance evidence: scoped Source differs');
            expect(readRows()).toEqual(rows);
          } finally {
            writeFileSync(sourcePath, source);
          }
        } else {
          expect(journal.state.items.some((item) => item.issue_id !== null && item.observation === null)).toBe(true);
          expect(read).toThrow('Terminal assurance evidence: Journal is not terminal');
        }

        expect(readRows()).toEqual(rows);
        expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();
      } finally {
        clock.mockRestore();
      }

      completed = true;
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            f.close(completed);

            return undefined;
          },
        ],
        failure,
      );
    }
  },
  20000,
);
