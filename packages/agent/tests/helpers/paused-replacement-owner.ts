import { expect } from 'bun:test';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/index.ts';
import type { StateVersion } from './paused-replacement-launcher.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';

export type SessionLedger = ReturnType<typeof openConfiguredMastraSessionLedger>;

type OwnerSnapshot = ReturnType<SessionLedger['hostState']['readHostStateSnapshot']>;

type JournalSnapshot = NonNullable<ReturnType<SessionLedger['resume']>>;

function assertOwnerSnapshot(snapshot: OwnerSnapshot): asserts snapshot is OwnerSnapshot & {
  work: NonNullable<OwnerSnapshot['work']>;
  ledger: NonNullable<OwnerSnapshot['ledger']>;
  workVersion: NonNullable<OwnerSnapshot['workVersion']>;
  ledgerVersion: NonNullable<OwnerSnapshot['ledgerVersion']>;
} {
  if (
    snapshot.work === null ||
    snapshot.ledger === null ||
    snapshot.workVersion === null ||
    snapshot.ledgerVersion === null
  )
    throw new Error('Fixture owner snapshot is incomplete.');
}

function requireVersion(version: StateVersion | null, label: string): StateVersion {
  if (version === null) throw new Error(`${label} is missing.`);

  return version;
}

function requireJournal(snapshot: ReturnType<SessionLedger['resume']>, label: string): JournalSnapshot {
  if (snapshot === null || snapshot === undefined) throw new Error(`${label} is missing.`);

  return snapshot;
}

function currentJournalVersion(ledger: SessionLedger, workId: string, label: string): StateVersion {
  return requireVersion(requireJournal(ledger.resume(workId, 1), label).version, label);
}

export function owner(root: string, workId: string, activeLedger: SessionLedger) {
  const config = loadRuntimeConfig(root);
  const project = loadProjectSetContext(root, config, 'mutation-repository', ['mutation-project']);

  const identity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: workId,
  };

  const readOwnerSnapshot = () => {
    const snapshot = activeLedger.hostState.readHostStateSnapshot(identity);
    assertOwnerSnapshot(snapshot);

    return snapshot;
  };

  const pauseFixtureOwner = (pauseId: string) => {
    const pauseAt = new Date().toISOString();
    const host = readOwnerSnapshot();

    if (host.work.lease === null) throw new Error('Fixture owner has no active lease.');
    const ticket = host.ledger.tickets.find((entry) => entry.ticket_id === host.work.lease?.ticket_id);

    if (ticket === undefined) throw new Error('Fixture owner ticket is missing.');

    const claim = host.ledger.claims.find((entry) => entry.ticket_id === ticket.ticket_id && entry.status === 'active');

    if (claim === undefined) throw new Error('Fixture owner claim is missing.');
    activeLedger.hostState.compareAndSwapHostState({
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      nextWork: {
        ...host.work,
        revision: host.work.revision + 1,
        lease: null,
        execution: { ...host.work.execution, status: 'suspended', phase: 'awaiting_followup' },
        lifecycle: {
          ...host.work.lifecycle,
          revision: host.work.lifecycle.revision + 1,
          next_action: 'Owner paused the unknown read-only research issue.',
        },
      },
      nextLedger: {
        ...host.ledger,
        revision: host.ledger.revision + 1,
        tickets: host.ledger.tickets.map((entry) =>
          entry.ticket_id === ticket.ticket_id
            ? { ...entry, status: 'released', active_resources: [], blocked_resources: [], expires_at: null }
            : entry,
        ),
        claims: host.ledger.claims.map((entry) =>
          entry.claim_id === claim.claim_id ? { ...entry, status: 'released', renewed_at: pauseAt } : entry,
        ),
        operations: [
          ...host.ledger.operations,
          {
            schema: 'CoordinationOperation/v1',
            operation_id: `pause-${pauseId}-${workId}`,
            kind: 'release',
            ticket_id: ticket.ticket_id,
            work_id: workId,
            thread_id: ticket.thread_id,
            source_revision: ticket.source_revision,
            resources: ticket.exclusive_resources,
            from_ledger_revision: host.ledger.revision,
            to_ledger_revision: host.ledger.revision + 1,
            decided_by: ticket.thread_id,
            decision_pointer: 'fixture-owner-pause',
            created_at: pauseAt,
          },
        ],
      },
    });
  };

  const journalVersion = () => currentJournalVersion(activeLedger, workId, 'Journal version');
  const checkpoint = () => ({ host: readOwnerSnapshot(), journal: journalVersion() });

  const unchanged = ({ host, journal }: ReturnType<typeof checkpoint>, full = false) => {
    const current = readOwnerSnapshot();

    if (full) {
      expect(current.work).toEqual(host.work);
      expect(current.ledger).toEqual(host.ledger);
    }

    expect(current.workVersion).toEqual(host.workVersion);
    expect(current.ledgerVersion).toEqual(host.ledgerVersion);
    expect(journalVersion()).toEqual(journal);
  };

  const resume = (
    pausedOwner: ReturnType<typeof readOwnerSnapshot>,
    pausedVersion: StateVersion,
    scope: JournalSnapshot['state']['source_scope'],
  ) => {
    if (scope == null) throw new Error('Replacement source scope is missing.');

    return resumePausedLocalWork({
      store: activeLedger.hostState,
      ledger: activeLedger,
      identity,
      attempt: 1,
      expectedWork: pausedOwner.workVersion,
      expectedLedger: pausedOwner.ledgerVersion,
      expectedJournal: pausedVersion,
      nativeSessionHandle: 'fixture-native-session',
      configDigest: runtimeConfigDigest(config),
      sourceDigest: scope.digest,
    });
  };

  const resumeJournal = (pausedOwner: ReturnType<typeof readOwnerSnapshot>, pausedVersion: StateVersion) =>
    resume(
      pausedOwner,
      pausedVersion,
      requireJournal(activeLedger.resume(workId, 1), 'Resumed journal').state.source_scope,
    );

  return {
    config,
    activeLedger,
    readOwnerSnapshot,
    pauseFixtureOwner,
    journalVersion,
    checkpoint,
    unchanged,
    resume,
    resumeJournal,
  };
}

export type Owner = ReturnType<typeof owner>;
