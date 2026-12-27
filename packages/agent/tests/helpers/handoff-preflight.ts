import { expect, spyOn } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { type WorkIdentity } from '../../src/host-state.ts';
import { expectAsyncReturned, rejectionReason } from './expect-rejection.ts';
import {
  prepareInitialSourceFrontier,
  issueInitialSourceFixtureWriter,
  withInitialSourceCleanup,
  hostStore as initialSourceHostStore,
  hostLedger as initialSourceHostLedger,
  hostDatabase as initialSourceHostDatabase,
  type InitialWorkFixture,
} from './initial-source-work-fixture.ts';
import type { MastraSessionLedgerSnapshot } from '../../src/orchestration/persistent-session-handoff.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import { withAdmittedHandoffFixture } from './handoff-fixture.ts';

function preflightOwner(fixture: InitialWorkFixture) {
  const host = initialSourceHostStore(fixture),
    ledger = initialSourceHostLedger(fixture),
    database = initialSourceHostDatabase(fixture);

  const nativeRows = nativeDatabaseSnapshotReader(database);
  const claim = host.claimWorkflowAssignmentWithApproval.bind(host);

  return { fixture, host, ledger, database, nativeRows, claim };
}

type PreflightOwner = ReturnType<typeof preflightOwner>;

function restorePreflightSpy(spy: { mockRestore(): void }) {
  return () => {
    spy.mockRestore();

    return undefined;
  };
}

function expectWriterReservation(issued: Awaited<ReturnType<typeof issueInitialSourceFixtureWriter>>) {
  expect(issued.journal.state.items[0]?.host_reservation?.receipt.attempt.attempt_id).toBe(issued.hostAttemptId);
  expect(issued.journal.state.items[0]?.observation).toBeNull();
  expect(issued.journal.state.items[0]?.issue_id).toBe(issued.writer.issue_id);
}

function expectApprovalDenial<T>(denial: T) {
  expect(() => {
    throw denial;
  }).toThrow('workflow approval denied');
}

async function refuseMissingHost(
  { fixture, host, database, nativeRows }: PreflightOwner,
  retry: () => ReturnType<PreflightOwner['claim']>,
  refused: string[],
) {
  const hostPreimage = nativeRows();
  const hostRows = hostPreimage.tables.agent_host_state;

  if (!hostRows) throw new Error('Configured preflight snapshot has no Host table');

  const ownerRow = database
    .query<{ id: string; revision: number; payload: string; digest: string }, [string, string]>(
      "SELECT id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
    )
    .get(host.workspaceId, fixture.identity.work_id);

  if (!ownerRow) throw new Error('Configured preflight fixture has no original Host owner');

  const coordinationRow = database
    .query<{ revision: number; payload: string; digest: string }, [string]>(
      "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
    )
    .get(host.workspaceId);

  if (!coordinationRow) throw new Error('Configured preflight fixture has no original coordination row');
  const readHost = host.readHostStateSnapshot.bind(host);
  const readLineage = host.readInitialSourceContinuationLineageView.bind(host);

  let armed = false,
    removedHost = false,
    removedCoordination = false,
    hostReadCompleted = false;

  let observedIdentity: WorkIdentity | undefined;
  let observedWork: ReturnType<typeof readHost>['work'] | undefined;

  const lineageBoundary = spyOn(host, 'readInitialSourceContinuationLineageView').mockImplementationOnce((...input) => {
    const actual = readLineage(...input);
    armed = true;

    return actual;
  });

  const hostBoundary = spyOn(host, 'readHostStateSnapshot').mockImplementation((identity) => {
    if (!armed) return readHost(identity);
    armed = false;
    observedIdentity = identity;

    const changes = database
      .transaction(() => ({
        work: database
          .query("DELETE FROM agent_host_state WHERE workspace_id=? AND kind='work' AND id=?")
          .run(host.workspaceId, ownerRow.id).changes,
        ledger: database
          .query("DELETE FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'")
          .run(host.workspaceId).changes,
      }))
      .immediate();

    removedHost = changes.work === 1;
    removedCoordination = changes.ledger === 1;
    const actual = readHost(identity);
    observedWork = actual.work;
    hostReadCompleted = true;

    return actual;
  });

  await withInitialSourceCleanup(
    async () => {
      const denial = await rejectionReason(retry());
      expectApprovalDenial(denial);
      expect(lineageBoundary).toHaveBeenCalledTimes(1);
      expect(observedIdentity).toEqual(fixture.identity);
      expect(removedHost).toBe(true);
      expect(removedCoordination).toBe(true);
      expect(hostReadCompleted).toBe(true);
      expect(observedWork ?? null).toBeNull();
      expect(database.inTransaction).toBe(false);
      expect(nativeRows()).toEqual({
        ...hostPreimage,
        tables: {
          ...hostPreimage.tables,
          agent_host_state: hostRows.filter(
            (row) =>
              !(
                isPlainRecord(row) &&
                ((row.kind === 'work' && row.id === ownerRow.id) || (row.kind === 'ledger' && row.id === 'shared'))
              ),
          ),
        },
      });
      refused.push('host');
    },
    () =>
      completeOwnedCleanup([
        restorePreflightSpy(hostBoundary),
        restorePreflightSpy(lineageBoundary),
        () => {
          if (removedHost)
            expect(
              database
                .query(
                  "INSERT INTO agent_host_state (workspace_id,kind,id,revision,payload,digest) VALUES (?,'work',?,?,?,?)",
                )
                .run(host.workspaceId, ownerRow.id, ownerRow.revision, ownerRow.payload, ownerRow.digest).changes,
            ).toBe(1);

          return undefined;
        },
        () => {
          if (removedCoordination)
            expect(
              database
                .query(
                  "INSERT INTO agent_host_state (workspace_id,kind,id,revision,payload,digest) VALUES (?,'ledger','shared',?,?,?)",
                )
                .run(host.workspaceId, coordinationRow.revision, coordinationRow.payload, coordinationRow.digest)
                .changes,
            ).toBe(1);

          return undefined;
        },
      ]),
    'Configured preflight Host disappearance and exact restoration',
  );
  expect(nativeRows()).toEqual(hostPreimage);
}

async function refuseChangedProof(
  { fixture, host, database, nativeRows, ledger }: PreflightOwner,
  lookup: PreflightOwner['ledger']['currentSnapshot'],
  retry: () => ReturnType<PreflightOwner['claim']>,
  refused: string[],
  authorizationPath: string,
  authorizationBytes: Buffer,
) {
  for (const fault of ['journal', 'authorization'] as const) {
    const preimage = nativeRows();

    const original = database
      .query<{ revision: number; payload: string; digest: string }, [string, string]>(
        'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .get(host.workspaceId, fixture.identity.work_id);

    if (!original) throw new Error('Configured preflight fixture has no original journal');
    let removed = false;
    let observedWorkId: string | undefined;
    let observedLookup: MastraSessionLedgerSnapshot | null | undefined;
    let removalChanges: number | undefined;

    const missing = spyOn(ledger, 'currentSnapshot').mockImplementationOnce((workId) => {
      observedWorkId = workId;

      if (fault === 'journal') {
        removalChanges = database
          .query('DELETE FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1')
          .run(host.workspaceId, workId).changes;
        removed = removalChanges === 1;
      } else {
        writeFileSync(authorizationPath, Buffer.concat([authorizationBytes, Buffer.from('\n')]));
      }

      observedLookup = lookup(workId);

      return observedLookup;
    });

    await withInitialSourceCleanup(
      async () => {
        const denial = await rejectionReason(retry());
        expectApprovalDenial(denial);
        expect(missing).toHaveBeenCalledTimes(1);
        expect(observedWorkId).toBe(fixture.identity.work_id);
        expect(database.inTransaction).toBe(false);
        const after = nativeRows();

        if (fault === 'journal') {
          expect(removalChanges).toBe(1);
          expect(observedLookup).toBeNull();
          expect(after).toEqual({
            ...preimage,
            tables: { ...preimage.tables, agent_host_mastra_session_ledger: [] },
          });
        } else {
          expect(observedLookup?.version).toEqual({ revision: original.revision, digest: original.digest });
          expect(await readFile(authorizationPath)).toEqual(Buffer.concat([authorizationBytes, Buffer.from('\n')]));
          expect(after).toEqual(preimage);
        }

        refused.push(fault);
      },
      () => {
        completeOwnedCleanup([
          restorePreflightSpy(missing),
          () => {
            if (!removed) return undefined;
            expect(
              database
                .query(
                  'INSERT INTO agent_host_mastra_session_ledger (workspace_id,work_id,attempt,revision,payload,digest) VALUES (?,?,1,?,?,?)',
                )
                .run(host.workspaceId, fixture.identity.work_id, original.revision, original.payload, original.digest)
                .changes,
            ).toBe(1);

            return undefined;
          },
          () => {
            if (fault === 'authorization') writeFileSync(authorizationPath, authorizationBytes);

            return undefined;
          },
        ]);
      },
      'Configured preflight missing-journal refusal and native row restoration',
    );
    expect(nativeRows()).toEqual(preimage);
    expect<Buffer>(await readFile(authorizationPath)).toEqual(authorizationBytes);
  }
}

const checkMissingPeer = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      await prepareInitialSourceFrontier(fixture, 'writer');

      const owner = preflightOwner(fixture);
      const { host, claim, ledger } = owner;
      const lookup = ledger.currentSnapshot.bind(ledger);
      const authorizationPath = path.join(fixture.root, fixture.sourceAuthorizationPath);
      const authorizationBytes = await readFile(authorizationPath);
      const refused: string[] = [];

      const boundary = spyOn(host, 'claimWorkflowAssignmentWithApproval').mockImplementationOnce(async (...args) => {
        const retry = () => claim(...args);
        await refuseMissingHost(owner, retry, refused);
        await refuseChangedProof(owner, lookup, retry, refused, authorizationPath, authorizationBytes);

        return claim(...args);
      });

      await withInitialSourceCleanup(
        async () => {
          const issued = await expectAsyncReturned(() => issueInitialSourceFixtureWriter(fixture));
          expect(refused).toEqual(['host', 'journal', 'authorization']);
          expect(boundary).toHaveBeenCalledTimes(1);
          expectWriterReservation(issued);
        },
        () => boundary.mockRestore(),
        'Configured native writer approval observer restoration',
      );
    },
    { holdExpiredOwnerClock: true },
    20_000,
  );
};

export {
  checkMissingPeer,
  type PreflightOwner,
  restorePreflightSpy,
  expectApprovalDenial,
  preflightOwner,
  expectWriterReservation,
};
