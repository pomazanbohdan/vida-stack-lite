import { expect } from 'bun:test';
import type { SQLQueryBindings } from 'bun:sqlite';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { CoordinationLedger } from '../../src/host-state.ts';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture as FailedFinalFixture,
} from './failed-final-correction-fixture.ts';
import { stripFixtureAssignmentAuthority } from './host-state-config-fixture.ts';
import { sqliteCatalogRows } from './host-state-sql-readers.ts';
import {
  arrayAt,
  failedFinalHostCaseTimeoutMs,
  parseJsonRecord,
  readPresentSnapshot,
  recordAt,
  requiredValue,
  withCompletedFixtureCleanup,
  type GovernanceSqlRow,
  type SessionLedgerSqlRow,
} from './host-state-test-shared.ts';
import { hostStateRows } from './session-ledger-readers.ts';

type PreparedCorrectionFixture = Omit<FailedFinalFixture, 'preparationPath'>;

function normalizeCorrectionStage(f: PreparedCorrectionFixture, deadline: number) {
  if (performance.now() >= deadline)
    throw new Error('Host failed-final fixture preparation exceeded the case deadline.');
  const before = readPresentSnapshot(f.store, f.identity);
  const journal = f.store.readWorkSessionJournal(f.identity);

  if (!journal) throw new Error('Terminal repair journal is missing.');
  expect(before.work.execution.assignment_attempts.length).toBeGreaterThan(0);
  expect(
    before.work.execution.assignment_attempts.every((attempt) => ['completed', 'no_effect'].includes(attempt.status)),
  ).toBe(true);
  const legacyWork = parseJsonRecord(canonicalJson(before.work));
  const legacyJournal = parseJsonRecord(canonicalJson(journal.state));
  const execution = recordAt(legacyWork, 'execution');

  for (const attempt of arrayAt(execution, 'assignment_attempts')) stripFixtureAssignmentAuthority(attempt);
  legacyWork.lease = null;
  execution.status = 'suspended';

  const releasedLedger: CoordinationLedger = {
    ...before.ledger,
    claims: before.ledger.claims.map((claim) => ({ ...claim, status: 'released' })),
    tickets: before.ledger.tickets.map((ticket) => ({
      ...ticket,
      status: 'released',
      active_resources: [],
      blocked_resources: [],
      expires_at: null,
    })),
  };

  const items = [...arrayAt(legacyJournal, 'items')];

  for (const wave of arrayAt(legacyJournal, 'completed')) {
    if (!isPlainRecord(wave)) throw new Error('Terminal repair wave is not a record.');
    items.push(...arrayAt(wave, 'items'));
  }

  let reservations = 0;

  for (const item of items) {
    if (!isPlainRecord(item)) throw new Error('Terminal repair item is not a record.');

    if (!item.host_reservation) continue;
    const reservation = recordAt(item, 'host_reservation');
    stripFixtureAssignmentAuthority(recordAt(reservation, 'receipt').attempt);

    if (reservation.authorization)
      stripFixtureAssignmentAuthority(recordAt(recordAt(reservation, 'authorization'), 'receipt').attempt);
    reservations++;
  }

  expect(reservations).toBeGreaterThan(0);
  f.database
    .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
    .run(canonicalJson(legacyWork), canonicalJsonDigest(legacyWork));
  f.database
    .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
    .run(canonicalJson(releasedLedger), canonicalJsonDigest(releasedLedger));
  f.database
    .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=?')
    .run(canonicalJson(legacyJournal), canonicalJsonDigest(legacyJournal), f.identity.work_id);
  const rows = () => hostStateRows(f.database);

  const journals = () =>
    f.database
      .query<SessionLedgerSqlRow, []>('SELECT * FROM agent_host_mastra_session_ledger ORDER BY work_id,attempt')
      .all();

  const retainedRows = rows(),
    retainedJournals = journals();

  const request = { operationId: 'terminal-journal-generation-repair' };
  const inspection = f.store.repairCorrectionGeneration({ ...request, mode: 'inspect' });

  const unboundJournal = parseJsonRecord(canonicalJson(legacyJournal));
  const unboundItems = [...arrayAt(unboundJournal, 'items')];

  for (const wave of arrayAt(unboundJournal, 'completed')) {
    if (!isPlainRecord(wave)) throw new Error('Terminal repair wave is not a record.');
    unboundItems.push(...arrayAt(wave, 'items'));
  }

  const reservedItem = unboundItems.find((item) => isPlainRecord(item) && item.host_reservation);

  if (!isPlainRecord(reservedItem)) throw new Error('Terminal repair reservation is missing.');
  recordAt(reservedItem, 'host_reservation').authorization = null;

  const retainedJournal = requiredValue(
    retainedJournals.find((row) => row.work_id === f.identity.work_id && row.attempt === journal.state.attempt),
    'terminal repair Journal row',
  );

  const replaceJournal = f.database.query<never, SQLQueryBindings[]>(
    'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND payload=? AND digest=?',
  );

  const governanceRows = () =>
    f.database
      .query<GovernanceSqlRow, []>('SELECT * FROM agent_host_governance ORDER BY workspace_id,store_id,kind,record_key')
      .all();

  const retainedGovernance = governanceRows();
  const schema = sqliteCatalogRows(f.database);
  const terminalAuthorizationJournal = parseJsonRecord(canonicalJson(legacyJournal));
  const terminalItems = [...arrayAt(terminalAuthorizationJournal, 'items')];

  for (const wave of arrayAt(terminalAuthorizationJournal, 'completed')) {
    if (!isPlainRecord(wave)) throw new Error('Terminal authorization wave is not a record.');
    terminalItems.push(...arrayAt(wave, 'items'));
  }

  const terminalItem = terminalItems.find((item) => {
    if (!isPlainRecord(item) || !item.host_reservation || !isPlainRecord(item.observation)) return false;
    const observation = item.observation;

    return (
      observation.status === 'reported_complete' &&
      before.work.execution.assignment_attempts.some(
        (attempt) => attempt.status === 'completed' && attempt.attempt_id === observation.host_attempt_id,
      )
    );
  });

  if (!isPlainRecord(terminalItem)) throw new Error('Genuine terminal reservation is missing.');
  const terminalObservation = recordAt(terminalItem, 'observation');

  const completedAttempt = requiredValue(
    before.work.execution.assignment_attempts.find(
      (attempt) => attempt.attempt_id === terminalObservation.host_attempt_id,
    ),
    'Genuine completed Host attempt',
  );

  expect(completedAttempt.result).toEqual(terminalObservation);
  expect(completedAttempt.result_digest).toBe(canonicalJsonDigest(terminalObservation));
  const terminalReservation = recordAt(terminalItem, 'host_reservation');
  expect(recordAt(recordAt(recordAt(terminalReservation, 'authorization'), 'receipt'), 'attempt')).toMatchObject({
    status: 'started',
    result: null,
    result_digest: null,
  });
  const authorizationReceipt = recordAt(recordAt(terminalReservation, 'authorization'), 'receipt');
  const originalGeneration = requiredValue(authorizationReceipt.maintenanceGeneration, 'Authorization generation');
  authorizationReceipt.maintenanceGeneration = originalGeneration === 1 ? 2 : 1;
  const mismatchedGenerationJournal = structuredClone(terminalAuthorizationJournal);
  authorizationReceipt.maintenanceGeneration = originalGeneration;

  const legacyCompletedAttempt = parseJsonRecord(canonicalJson(completedAttempt));
  stripFixtureAssignmentAuthority(legacyCompletedAttempt);
  recordAt(terminalReservation, 'receipt').attempt = legacyCompletedAttempt;
  terminalObservation.host_attempt_id = canonicalJsonDigest({ foreign_attempt: completedAttempt.attempt_id });

  return {
    before,
    f,
    governanceRows,
    inspection,
    journal,
    journals,
    legacyJournal,
    releasedLedger,
    replaceJournal,
    request,
    retainedGovernance,
    retainedJournal,
    retainedJournals,
    retainedRows,
    rows,
    schema,
    mismatchedGenerationJournal,
    terminalAuthorizationJournal,
    unboundJournal,
  };
}

export type NormalizedCorrectionStage = ReturnType<typeof normalizeCorrectionStage>;

export async function withNormalizedCorrectionStage(run: (stage: NormalizedCorrectionStage) => Promise<void> | void) {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  const f = await createFailedFinalCorrectionFixture('failed', { preparationInputs: false });
  await withCompletedFixtureCleanup(
    async (markCompleted) => {
      const stage = normalizeCorrectionStage(f, deadline);
      await run(stage);
      markCompleted();
    },
    (completed) => [
      () => {
        f.close(() => completed() && performance.now() < deadline);
      },
    ],
  );
}
