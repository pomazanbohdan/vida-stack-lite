import assert from 'node:assert/strict';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, spyOn, test } from 'bun:test';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.js';
import { verifyTerminalAssuranceEvidence } from '../../src/orchestration/terminal-assurance-evidence.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from '../helpers/failed-final-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';

function inspection(f: FailedFinalCorrectionFixture) {
  const { host, journal } = f.store.readWorkSessionSnapshot(f.identity, 1);
  assert.ok(host.work?.lease && host.workVersion && host.ledgerVersion && journal);
  const lease = host.work.lease;
  const ticket = host.ledger?.tickets.find((entry) => entry.ticket_id === lease.ticket_id);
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

  return { journal, request, read, expiresAt: ticket.expires_at, unchanged: () => expect(readRows()).toEqual(rows) };
}

function expectEvidenceDrift(
  f: FailedFinalCorrectionFixture,
  read: ReturnType<typeof inspection>['read'],
  unchanged: () => void,
) {
  const current = f.store.readWorkSessionSnapshot(f.identity, 1);
  const journal = current.journal;
  assert.ok(journal);
  const wave = journal.state.completed.find((entry) => entry.items.length > 1);
  assert.ok(wave);
  const [first, second] = wave.items;
  assert.ok(first && second && first.request.action_id !== second.request.action_id);

  const completed = journal.state.completed.map((entry) =>
    entry === wave ? { ...entry, items: [first, first, ...entry.items.slice(2)] } : entry,
  );

  const duplicate = { ...journal, state: { ...journal.state, completed } };
  expect(() =>
    verifyTerminalAssuranceEvidence({
      repositoryRoot: f.root,
      sourceRoot: f.root,
      identity: f.identity,
      current: { ...current, journal: duplicate },
    }),
  ).toThrow('Terminal assurance evidence: completed request differs from configured action');
  unchanged();

  const enginePath = path.join(f.root, sessionBridgeDatabaseRelativePath(f.config));
  const heldEnginePath = enginePath + '.held-for-refusal';
  renameSync(enginePath, heldEnginePath);

  try {
    expect(read).toThrow('Terminal assurance evidence: persisted engine and Journal do not prove the same success');
    unchanged();
  } finally {
    renameSync(heldEnginePath, enginePath);
  }

  const sourcePath = path.join(f.root, 'AGENT.sidecar.md');
  const source = readFileSync(sourcePath);

  try {
    writeFileSync(sourcePath, Buffer.concat([source, Buffer.from('\nchanged scoped Source\n')]));
    expect(read).toThrow('Terminal assurance evidence: scoped Source differs');
    unchanged();
  } finally {
    writeFileSync(sourcePath, source);
  }
}

test.each(['expired terminal', 'unreported delivery'] as const)(
  'reads accepted terminal assurance evidence: %s',
  async (state) => {
    const terminal = state === 'expired terminal';
    const f = await createFailedFinalCorrectionFixture('passing', terminal ? {} : { stopAfterDeliveryIssue: true });
    let completed = false;
    let failure: { error: unknown } | undefined;

    try {
      const { journal, request, read, expiresAt, unchanged } = inspection(f);

      if (terminal) {
        expect(read).toThrow('terminal assurance expired execution owner differs');
        unchanged();
      }

      const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(expiresAt) + 1);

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

          unchanged();
          expect(() =>
            f.store.inspectExpiredTerminalAssurance({
              ...request,
              expectedJournal: { ...journal.version, revision: journal.version.revision + 1 },
            }),
          ).toThrow('state compare-and-swap conflict');
          expect(() =>
            f.store.inspectExpiredTerminalAssurance({
              ...request,
              nativeSessionHandle: request.nativeSessionHandle + ':foreign',
            }),
          ).toThrow('terminal assurance expired execution owner differs');
          unchanged();
          expectEvidenceDrift(f, read, unchanged);
        } else {
          expect(journal.state.items.some((item) => item.issue_id !== null && item.observation === null)).toBe(true);
          expect(read).toThrow('Terminal assurance evidence: Journal is not terminal');
        }

        unchanged();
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
