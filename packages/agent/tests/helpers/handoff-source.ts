import { expect, spyOn } from 'bun:test';
import { link, lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { expectAsyncReturned, expectReturned } from './expect-rejection.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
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
import { parseSessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  MastraSessionLedger,
  openConfiguredMastraSessionLedger,
  openConfiguredSessionHandoffStore,
  sessionHandoffDatabasePath,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import {
  withAdmittedHandoffFixture,
  sessionResources,
  configuredFactoryFixture,
  mastraLedger,
  scratchPath,
  workspaceId,
  root,
  config,
  mastraLedgers,
  actualFocusedValidatorRequests,
} from './handoff-fixture.ts';

async function reservedSourceWriter(fixture: InitialWorkFixture) {
  await expectAsyncReturned(() => prepareInitialSourceFrontier(fixture, 'writer'));
  const issued = await expectAsyncReturned(() => issueInitialSourceFixtureWriter(fixture));

  const host = initialSourceHostStore(fixture),
    ledger = initialSourceHostLedger(fixture);

  const item = issued.journal.state.items[0],
    reservation = item?.host_reservation;

  if (!item || !reservation) throw new Error('Native writer reservation is missing');

  const observe = (summary: string, changedPath?: string) => {
    const complete = changedPath !== undefined;

    type ObservationPaths = { changed_paths?: string[] };

    const paths: ObservationPaths = {};

    if (complete) paths.changed_paths = [changedPath];
    const reference = complete ? 'host-source-report' : 'uncertain-source-report';

    return expectReturned(() =>
      parseSessionBridgeObservation({
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: item.issue_id,
        host_attempt_id: reservation.receipt.attempt.attempt_id,
        ...paths,
        agent_id: 'fixture:host-source-writer',
        tool_call_ref: 'fixture:' + reference,
        status: complete ? 'reported_complete' : 'reported_failed',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['fixture://' + reference],
      }),
    );
  };

  const snapshot = () => ({
    host: host.readHostStateSnapshot(fixture.identity),
    journal: ledger.resume(fixture.identity.work_id, 1),
  });

  return { issued, host, ledger, reservation, observe, snapshot };
}

const checkCompletedSource = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      const { issued, host, ledger, reservation, observe, snapshot } = await reservedSourceWriter(fixture);

      const changedPath = fixture.documents[0],
        file = path.join(fixture.root, changedPath);

      await writeFile(file, Buffer.concat([await readFile(file), Buffer.from('controlled source result\n')]));
      const sourceAfter = snapshotDeclaredSources(requireSafeRepositoryAccess(fixture.root), fixture.documents);
      const summary = 'Controlled fixture Source result';
      const observation = observe(summary, changedPath);

      expectReturned(() => host.completeWorkflowAttempt(reservation.receipt, observation));

      const before = snapshot();

      expect(() =>
        ledger.report(fixture.identity.work_id, 1, issued.journal.version, observation, {
          ...sourceAfter,
          digest: 'f'.repeat(64),
        }),
      ).toThrow();
      expect(host.readHostStateSnapshot(fixture.identity)).toEqual(before.host);
      expect(ledger.resume(fixture.identity.work_id, 1)).toEqual(before.journal);
      expect(initialSourceHostDatabase(fixture).inTransaction).toBe(false);

      const accepted = expectReturned(() =>
        ledger.report(fixture.identity.work_id, 1, issued.journal.version, observation, sourceAfter),
      );

      expect(accepted.state.source_scope).toEqual(sourceAfter);
      expect(accepted.state.items[0]?.host_reservation).toEqual(reservation);
      expect(accepted.state.items[0]?.observation).toEqual(observation);
      const after = host.readHostStateSnapshot(fixture.identity);
      expect(
        after.work?.execution.assignment_attempts.find(
          (attempt) => attempt.attempt_id === reservation.receipt.attempt.attempt_id,
        ),
      ).toMatchObject({ status: 'completed', result: observation, result_digest: canonicalJsonDigest(observation) });
      expect(expectReturned(() => ledger.report(fixture.identity.work_id, 1, accepted.version, observation))).toEqual(
        accepted,
      );
      expect(() =>
        ledger.report(
          fixture.identity.work_id,
          1,
          accepted.version,
          {
            ...observation,
            summary: 'changed report',
            output_digest: canonicalJsonDigest('changed report'),
          },
          sourceAfter,
        ),
      ).toThrow('retry differs');
      expect(host.readHostStateSnapshot(fixture.identity)).toEqual(after);
      expect(ledger.resume(fixture.identity.work_id, 1)).toEqual(accepted);
    },
    { holdExpiredOwnerClock: true },
    20_000,
  );
};

const checkFailedSource = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      const { issued, host, ledger, reservation, observe, snapshot } = await reservedSourceWriter(fixture);

      expectReturned(() => host.markWorkflowAttemptUncertain(reservation.receipt));
      const summary = 'Writer outcome remains uncertain';
      const observation = observe(summary);
      const before = snapshot();

      expect(() =>
        ledger.report(fixture.identity.work_id, 1, issued.journal.version, {
          ...observation,
          host_attempt_id: '0'.repeat(64),
        }),
      ).toThrow('host attempt identity differs');
      expect(host.readHostStateSnapshot(fixture.identity)).toEqual(before.host);
      expect(ledger.resume(fixture.identity.work_id, 1)).toEqual(before.journal);

      const reported = expectReturned(() =>
        ledger.report(fixture.identity.work_id, 1, issued.journal.version, observation),
      );

      expect(reported.resume_status).toBe('blocked');
      expect(reported.state.items[0]?.observation).toEqual(observation);
      expect(reported.state.items[0]?.host_reservation).toEqual(reservation);
      const retained = host.readHostStateSnapshot(fixture.identity);
      expect(
        retained.work?.execution.assignment_attempts.find(
          (attempt) => attempt.attempt_id === reservation.receipt.attempt.attempt_id,
        ),
      ).toMatchObject({ status: 'uncertain', result: null, result_digest: null });
      expect(expectReturned(() => ledger.report(fixture.identity.work_id, 1, reported.version, observation))).toEqual(
        reported,
      );
      expect(host.readHostStateSnapshot(fixture.identity)).toEqual(retained);
    },
    { holdExpiredOwnerClock: true },
    20_000,
  );
};

const checkUnsafePaths = async () => {
  sessionResources.caseDeadline = performance.now() + 5_000;
  const repositoryRoot = await configuredFactoryFixture('unsafe-database');
  sessionResources.retainScratch = true;
  const fixtureConfig = loadRuntimeConfig(repositoryRoot);
  const file = sessionHandoffDatabasePath(repositoryRoot, fixtureConfig);
  const target = path.join(repositoryRoot, 'unsafe-database-target');
  const bytes = Buffer.from('inert native path refusal control');
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(target, bytes);
  const kinds: string[] = ['hardlink', 'directory'];

  try {
    const probe = path.join(repositoryRoot, 'unsafe-database-symlink-probe');
    await symlink(target, probe);
    await rm(probe, { force: true });
    kinds.unshift('symlink');
  } catch (error) {
    if (
      !(error instanceof Error) ||
      !('code' in error) ||
      (error.code !== 'EPERM' && error.code !== 'EACCES' && error.code !== 'UNKNOWN')
    )
      throw error;
  }

  for (const kind of kinds) {
    await withInitialSourceCleanup(
      async () => {
        if (kind === 'symlink') await symlink(target, file);
        else if (kind === 'hardlink') await link(target, file);
        else await mkdir(file);
        const entry = await lstat(file);
        const symlinkTarget = kind === 'symlink' ? await readlink(file) : null;
        expect(() => openConfiguredSessionHandoffStore(repositoryRoot)).toThrow(
          'session handoff database path is unsafe',
        );
        expect(() => openConfiguredMastraSessionLedger(repositoryRoot)).toThrow(
          'Mastra session ledger database path is unsafe',
        );
        expect(await lstat(file)).toMatchObject({
          dev: entry.dev,
          ino: entry.ino,
          mode: entry.mode,
          nlink: entry.nlink,
          size: entry.size,
        });

        if (symlinkTarget !== null) expect(await readlink(file)).toBe(symlinkTarget);
        expect(await readFile(target)).toEqual(bytes);
      },
      () => rm(file, { recursive: true, force: true }),
      'Unsafe database path refusal and controlled pathname restoration',
    );
  }

  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  sessionResources.retainScratch = false;
};

const checkLedgerRace = async () => {
  sessionResources.caseDeadline = performance.now() + 5_000;
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-insert-race-'));
  sessionResources.retainScratch = true;
  const { database, instance, workId } = mastraLedger('mastra-insert-race');
  const winnerDatabase = openHostStateDatabase(scratchPath(), 'host-0.sqlite', workspaceId);
  const winnerHost = new HostStateStore(winnerDatabase, workspaceId, undefined, undefined, undefined, undefined, root);
  const winner = new MastraSessionLedger(winnerDatabase, workspaceId, config, root, winnerHost);
  mastraLedgers.push(winner);
  const fixture = actualFocusedValidatorRequests(workId);
  const transaction = database.transaction.bind(database);
  let winning: MastraSessionLedgerSnapshot | undefined;

  const raced = spyOn(database, 'transaction').mockImplementationOnce((body) => {
    winning = winner.sync(workId, 1, fixture.runId, 'validate_focused', fixture.requests);

    return transaction(body);
  });

  await withInitialSourceCleanup(
    () => {
      const current = expectReturned(() =>
        instance.sync(workId, 1, fixture.runId, 'validate_focused', fixture.requests),
      );

      if (!winning) throw new Error('Native Mastra insertion winner did not run');
      expect(current).toEqual(winning);
      expect(current.version.revision).toBe(1);
      expect(winner.resume(workId, 1)).toEqual(current);
      expect(database.query('SELECT COUNT(*) AS count FROM agent_host_mastra_session_ledger').get()).toEqual({
        count: 1,
      });
    },
    () => raced.mockRestore(),
    'Mastra insertion race and native transaction observer restoration',
  );
  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  sessionResources.retainScratch = false;
};

const checkSecondaryWrites = () => {
  const database = new Database(':memory:');

  try {
    database.exec('CREATE TABLE state (id TEXT PRIMARY KEY,payload TEXT NOT NULL)');
    database.exec('CREATE TABLE "secondary "" records" (id INTEGER PRIMARY KEY,payload TEXT NOT NULL)');
    database.query('INSERT INTO state VALUES (?,?)').run('a', 'first');
    database.query('INSERT INTO state VALUES (?,?)').run('b', 'second');
    database.query('INSERT INTO "secondary "" records" VALUES (?,?)').run(1, 'original');
    const read = nativeDatabaseSnapshotReader(database);
    const before = read();
    database.query('UPDATE "secondary "" records" SET payload=? WHERE id=1').run('changed');
    const changed = read();
    expect(changed.schema).toEqual(before.schema);
    expect(changed.tables.state).toEqual(before.tables.state);
    expect(changed).not.toEqual(before);
    expect(changed.tables['secondary " records']).toEqual([{ id: 1, payload: 'changed' }]);
    database.query('UPDATE "secondary "" records" SET payload=? WHERE id=1').run('original');
    database.query('DELETE FROM state WHERE id=?').run('a');
    database.query('INSERT INTO state VALUES (?,?)').run('a', 'first');
    expect(read()).toEqual(before);
    database.exec('CREATE TABLE later (id TEXT)');
    const schemaChanged = read();
    expect(schemaChanged).not.toEqual(before);
    expect(schemaChanged.schema).not.toEqual(before.schema);
    expect(schemaChanged.tables.later).toEqual([]);
    database.query('INSERT INTO later VALUES (?)').run('observed');
    expect(read().tables.later).toEqual([{ id: 'observed' }]);
  } finally {
    database.close();
  }
};

export { checkCompletedSource, checkFailedSource, checkUnsafePaths, checkLedgerRace, checkSecondaryWrites };
