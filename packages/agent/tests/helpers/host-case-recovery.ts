import { expect } from 'bun:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { openHostStateDatabase } from '../../src/host-state.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import {
  admittedHostDatabases,
  commitHostState,
  databasePath,
  firstOf,
  fixture,
  handles,
  identity,
  includeExistingLedger,
  readPresentSnapshot,
  reopenStore,
  root,
  setFixtureField,
  workspace,
} from './host-state-test-shared.ts';
import {
  type SqliteBusyTimeoutRow,
  type SqliteJournalModeRow,
  type SqliteSynchronousRow,
} from './host-state-sql-readers.ts';
import { suspendPresent } from './continuation-fixture.ts';
import { quiescentJournal } from './owner-recovery-fixture.ts';
import { store, ownerRecoveryContext, database } from './host-case-context.ts';

const followUps = () => {
  commitHostState(fixture());
  let currentId = 'work';

  for (let index = 1; index <= 10; index++) {
    const currentIdentity = { ...identity, work_id: currentId };
    const prior = readPresentSnapshot(store, currentIdentity);

    const request: Parameters<typeof suspendLocalWork>[0] = {
      store,
      identity: currentIdentity,
      journal: quiescentJournal(ownerRecoveryContext, currentId, `run-${currentId}`),
      expectedWork: prior.workVersion,
      expectedLedger: prior.ledgerVersion,
      nativeSessionHandle: 'thread',
      userRequestPointer: `user-request:thread/${index}`,
      requestIntent: 'next_work',
      documentationContext: {
        repository_root: root,
        repository_id: identity.repository_id,
        project_id: firstOf(identity.project_ids, 'project identity'),
        work_id: currentId,
      },
    };

    const suspended = suspendPresent(request);
    expect(suspended.work.lifecycle.phase).toBe('INTAKE');
    expect(suspended.work.execution.status).toBe('suspended');
    expect(suspended.work.lease).toBeNull();
    expect(suspendLocalWork(request).workVersion).toEqual(suspended.workVersion);
    const nextId = `work-${index}`;
    const admission = includeExistingLedger(fixture(nextId), suspended.ledger);
    admission.expectedLedger = suspended.ledgerVersion;
    commitHostState(admission);
    currentId = nextId;
  }

  const latest = readPresentSnapshot(store, { ...identity, work_id: currentId });
  expect(latest.ledger.operations.filter((entry) => entry.kind === 'release')).toHaveLength(10);
  expect(latest.ledger.claims.filter((entry) => entry.status === 'active')).toHaveLength(1);
};

const suspension = () => {
  const initial = commitHostState(fixture());

  const request: Parameters<typeof suspendLocalWork>[0] = {
    store,
    identity: { ...identity },
    journal: quiescentJournal(ownerRecoveryContext),
    expectedWork: initial.workVersion,
    expectedLedger: initial.ledgerVersion,
    nativeSessionHandle: 'other-thread',
    userRequestPointer: 'user-request:foreign',
    requestIntent: 'next_work',
    documentationContext: {
      repository_root: root,
      repository_id: identity.repository_id,
      project_id: firstOf(identity.project_ids, 'project identity'),
      work_id: identity.work_id,
    },
  };

  expect(() => suspendLocalWork(request)).toThrow(/same-thread lease/);
  const uncertain = quiescentJournal(ownerRecoveryContext);
  uncertain.resume_status = 'issued_outcome_uncertain';
  setFixtureField(uncertain.state, 'items', [{ issue_id: 'issued', observation: null }]);
  uncertain.version.digest = canonicalJsonDigest(uncertain.state);
  expect(() => suspendLocalWork({ ...request, nativeSessionHandle: 'thread', journal: uncertain })).toThrow(
    /issued|uncertain|quiescent/,
  );
  expect(readPresentSnapshot(store, identity).workVersion).toEqual(initial.workVersion);
};

const databaseSettings = () => {
  expect(path.isAbsolute(databasePath)).toBe(true);
  expect(database.query<SqliteJournalModeRow, []>('PRAGMA journal_mode').get()?.journal_mode).toBe('wal');
  expect(database.query<SqliteSynchronousRow, []>('PRAGMA synchronous').get()?.synchronous).toBe(2);
  expect(database.query<SqliteBusyTimeoutRow, []>('PRAGMA busy_timeout').get()?.timeout).toBe(1000);
  const saved = commitHostState(fixture());
  reopenStore();
  expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  const namedMemory = openHostStateDatabase(root, ':memory:', workspace);
  admittedHostDatabases.add(namedMemory);
  handles.push(namedMemory);
  expect(namedMemory.filename).toBe(path.join(root, ':memory:'));
  expect(existsSync(path.join(root, ':memory:'))).toBe(true);
  expect(() => openHostStateDatabase(root, '../relative.sqlite', workspace)).toThrow(/relative|path/i);
};

export { followUps, suspension, databaseSettings };
