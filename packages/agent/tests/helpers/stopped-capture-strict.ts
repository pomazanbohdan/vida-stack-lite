import { sourceCaptureRecord } from '../../src/config/receipt-payload-boundary.ts';
import { expectRejection } from './expect-rejection.ts';
import { expect } from 'bun:test';
import { linkSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { openHostStateDatabase } from '../../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { run } from '../../bin/run.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import {
  withReleaseFixture,
  expectCaptureRollback,
  captureStopped,
  strictDriftCandidate,
  unchangedCaptureState,
  prepareStrictDrift,
  stoppedSourceArgs,
} from './stopped-capture-release.ts';
import { assertMalformedSiblingRefusals } from './stopped-capture-retired.ts';
import { required, completeHost, currentJournal, at, publicRun, writeJson } from './stopped-capture-contracts.ts';

const publicRollback = async () => {
  await withReleaseFixture({}, (f) => {
    const c = f.captureInput(),
      before = f.inspect(),
      ddl = f.ddl();

    expectCaptureRollback(f, c, 'synthetic post-settlement fault');
    expect(f.inspect()).toEqual(before);
    expect(f.ddl()).toEqual(ddl);
    assertMalformedSiblingRefusals(
      f,
      required(c.operation.observation, 'Stopped-source observation').action_id,
      (expectedJournal, fault) => {
        const request = {
          ...c.operation,
          expectedJournal,
          verifyCurrent: c.verifyCurrent,
        };

        if (fault) Object.assign(request, { fault });

        return f.store.captureStoppedSourceObservation(request);
      },
      'other issued outcome remains pending',
      'stopped',
    );
    expect(c.cli('inspect').status).toBe('inspect_current');
    const planRef = '.agent/work/stopped/capture-plan-stopped.json';
    expect(c.cli('plan')).toMatchObject({ status: 'planned', plan_ref: planRef });
    const plan = path.join(f.root, planRef);
    const alias = plan + '.link';

    function rejectLinkedPlan(mode: 'apply' | 'resume') {
      const state = f.inspect();
      const schema = f.ddl();
      linkSync(plan, alias);

      try {
        expect(() => c.cli(mode)).toThrow('blocked by runtime validation');
        expect(f.inspect()).toEqual(state);
        expect(f.ddl()).toEqual(schema);
      } finally {
        unlinkSync(alias);
      }
    }

    rejectLinkedPlan('apply');
    const result = c.cli('apply');
    expect(result).toMatchObject({
      status: 'captured_partial_source_released',
      rights_granted: false,
      canonical_acceptance: false,
    });

    const settled = completeHost(f.store.readHostStateSnapshot(f.identity)),
      journal = currentJournal(f.ledger, 'stopped', 1);

    expect(settled.work.lease).toBeNull();
    expect(settled.work.execution.status).toBe('suspended');
    expect(settled.work.lifecycle.phase).toBe(at(before.work, 0, 'Before Host work').state.lifecycle.phase);
    expect(at(settled.work.execution.assignment_attempts, 0, 'Settled attempt').result).toEqual(
      c.operation.observation,
    );
    expect(at(journal.state.items, 0, 'Captured journal item').observation).toEqual(c.operation.observation);
    expect(journal.state.source_scope).toEqual(f.source);
    rejectLinkedPlan('resume');
    expect(c.cli('resume').work_version).toEqual(result.work_version);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(settled);

    const changed = {
      ...c.operation,
      observation: {
        ...required(c.operation.observation, 'Stopped-source observation'),
        tool_call_ref: 'local:synthetic-changed',
      },
    };

    expect(() => f.store.captureStoppedSourceObservation({ ...changed, verifyCurrent: c.verifyCurrent })).toThrow(
      'retry differs',
    );

    const next = {
      ...settled.work,
      revision: settled.work.revision + 1,
      lifecycle: {
        ...settled.work.lifecycle,
        revision: settled.work.lifecycle.revision + 1,
        next_action: 'Synthetic later dependent write',
      },
    };

    f.store.compareAndSwapHostState({
      expectedWork: settled.workVersion,
      expectedLedger: settled.ledgerVersion,
      nextWork: next,
      nextLedger: { ...settled.ledger, revision: settled.ledger.revision + 1 },
    });
    expect(() => captureStopped(f, c)).toThrow('dependent work write');
  });
};

const releaseRights = async () => {
  await withReleaseFixture({ readonlyPaths: ['AGENTS.md', 'later-external.md'] }, (f) => {
    const c = f.captureInput({ containedReviews: false, drift: true });
    expect(c.operation.candidateSnapshot.schema).toBe('StoppedSourceDriftCandidate/v1');
    const candidate = strictDriftCandidate(c);
    expect(candidate.external_changes).toHaveLength(2);
    expect(candidate.external_changes[1]?.terminal.presence).toBe('absent');
    expect(candidate.external_changes[1]?.current.presence).toBe('present');

    const assertUnchanged = unchangedCaptureState(f);
    expectCaptureRollback(f, c, 'Synthetic capture rollback');
    assertUnchanged();
    const result = captureStopped(f, c);
    expect(captureStopped(f, c)).toEqual(result);

    const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
      journal = currentJournal(f.ledger, 'stopped', 1);

    expect(result.workVersion).toEqual(host.workVersion);
    expect(host.work.lease).toBeNull();
    expect(host.work.execution.status).toBe('suspended');
    expect(at(host.work.execution.assignment_attempts, 0, 'Captured partial attempt').result).toEqual(
      c.operation.observation,
    );
    expect(at(journal.state.items, 0, 'Captured partial item').observation).toEqual(c.operation.observation);
    expect(journal.state.source_scope).toEqual(f.source);
  });
};

const rejectOverwrite = async () => {
  await withReleaseFixture({ readonlyPaths: ['AGENTS.md'] }, (f) => {
    const { c, candidate, assertUnchanged } = prepareStrictDrift(f);
    const later = Buffer.from('Post-I/O overwrite of the already observed owned output');
    writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), later);
    c.operation.candidateSnapshot = {
      ...candidate,
      entries: candidate.entries.map((entry) =>
        entry.path === 'AGENT.sidecar.md'
          ? {
              path: entry.path,
              presence: 'present' as const,
              sha256: createHash('sha256').update(later).digest('hex'),
              size: later.length,
            }
          : entry,
      ),
    };
    expect(() => captureStopped(f, c)).toThrow('stopped-source owned or external changes differ');
    assertUnchanged();
  });
};

const rejectTerminal = async () => {
  await withReleaseFixture({ readonlyPaths: ['AGENTS.md', 'later-external.md'] }, (f) => {
    const { c, candidate, assertUnchanged } = prepareStrictDrift(f);

    const terminal = candidate.terminal_inventory,
      first = required(terminal.entries[0], 'First terminal entry'),
      event = required(candidate.external_changes[0], 'First external event'),
      actor = required(terminal.actors[0], 'Original actor');

    const withEntries = (entries: typeof terminal.entries) => ({
      ...candidate,
      terminal_inventory: { ...terminal, entries },
    });

    const withActor = (changed: typeof actor) => ({
      ...candidate,
      terminal_inventory: { ...terminal, actors: [changed] },
    });

    const present = { path: first.path, presence: 'present' as const, sha256: '0'.repeat(64), size: 0 };
    const absent = { path: first.path, presence: 'absent' as const, sha256: null, size: null };

    for (const invalid of [
      { ...present, sha256: 'x'.repeat(64) },
      { ...present, size: -1 },
      { ...present, size: 0.5 },
      { ...absent, extra: null },
      Object.assign({ ...absent }, { size: 0 }),
    ]) {
      for (const [candidateSnapshot, reason] of [
        [{ ...candidate, entries: [invalid] }, 'presence candidate inventory invalid'],
        [withEntries([invalid]), 'stopped-source drift evidence invalid'],
        [{ ...candidate, external_changes: [{ ...event, current: invalid }] }, 'stopped-source drift evidence invalid'],
      ] as const) {
        expect(() =>
          f.store.captureStoppedSourceObservation({
            ...c.operation,
            candidateSnapshot,
            verifyCurrent: c.verifyCurrent,
          }),
        ).toThrow(reason);
        assertUnchanged();
      }
    }

    const variants: (typeof candidate)[] = [
      withEntries(terminal.entries.slice(1)),
      withEntries(terminal.entries.map(() => first)),
      withEntries(
        terminal.entries.map((entry, index) => (index === 0 ? { ...entry, path: 'outside-original-scope.md' } : entry)),
      ),
      withEntries(
        terminal.entries.map((entry) =>
          entry.path === 'AGENT.sidecar.md' && entry.presence === 'present'
            ? { ...entry, sha256: '0'.repeat(64) }
            : entry,
        ),
      ),
      withEntries(
        terminal.entries.map((entry) =>
          entry.path === 'AGENT.sidecar.md'
            ? { path: entry.path, presence: 'absent', sha256: null, size: null }
            : entry,
        ),
      ),
      withEntries(terminal.entries.map((entry) => (entry.path === event.path ? event.current : entry))),

      withActor({ ...actor, actor_id: 'foreign-original-actor' }),
      withActor({ ...actor, changed_paths: [] }),
      withActor({ ...actor, changed_paths: [...actor.changed_paths, ...actor.changed_paths] }),
      { ...candidate, external_changes: candidate.external_changes.slice(1) },
      { ...candidate, external_changes: candidate.external_changes.map(() => event) },
      ...[
        { ...event, actor_id: actor.actor_id },
        { ...event, observed_at: candidate.source_io_ended_at },
        { ...event, observed_at: new Date(Date.parse(candidate.source_io_ended_at) - 1).toISOString() },
        { ...event, before: event.current },
        { ...event, terminal: event.current },
        { ...event, current: event.before },
      ].map((changed) => ({
        ...candidate,
        external_changes: candidate.external_changes.map((entry, index) => (index === 0 ? changed : entry)),
      })),
    ];

    for (const changed of variants) {
      expect(() =>
        f.store.captureStoppedSourceObservation({
          ...c.operation,
          candidateSnapshot: changed,
          verifyCurrent: c.verifyCurrent,
        }),
      ).toThrow();
      assertUnchanged();
    }

    for (const foreign of [
      {
        ...c.operation,
        expectedWork: { ...c.operation.expectedWork, revision: c.operation.expectedWork.revision + 1 },
      },
      { ...c.operation, nativeSessionHandle: 'foreign-owner' },
      {
        ...c.operation,
        observation: { ...required(c.operation.observation, 'Observation'), issue_id: 'foreign-issue' },
      },
      {
        ...c.operation,
        observation: { ...required(c.operation.observation, 'Observation'), status: 'reported_complete' as const },
      },
    ]) {
      expect(() => f.store.captureStoppedSourceObservation({ ...foreign, verifyCurrent: c.verifyCurrent })).toThrow();
      assertUnchanged();
    }

    expect(captureStopped(f, c).work?.lease).toBeNull();
  });
};

const settleFailure = async () => {
  await withReleaseFixture({ readonlyPaths: ['AGENTS.md'] }, async (f) => {
    const c = f.captureInput({ containedReviews: false, recordedFailure: true }),
      recorded = currentJournal(f.ledger, 'stopped', 1),
      assertUnchanged = unchangedCaptureState(f),
      observation = required(c.operation.observation, 'Recorded Source failure'),
      candidate = c.operation.candidateSnapshot;

    if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw Error('Complete terminal inventory required.');
    expect(at(recorded.state.items, 0, 'Recorded Source item').observation).toEqual(observation);
    expect(observation.evidence_refs).not.toContain(c.operation.terminalEvidence.observation_ref);

    for (const [rejected, reason] of [
      [
        { ...c.operation, observation: { ...observation, tool_call_ref: 'local:changed-report' } },
        'stopped-source recorded failure requires the exact observation',
      ],
      [
        {
          ...c.operation,
          candidateSnapshot: { schema: 'StoppedSourceCandidatePresence/v1', entries: candidate.entries },
        },
        'stopped-source recorded failure requires the exact observation',
      ],
      [
        {
          ...c.operation,
          candidateSnapshot: {
            ...candidate,
            terminal_inventory: {
              ...candidate.terminal_inventory,
              entries: candidate.terminal_inventory.entries.slice(1),
            },
          },
        },
        'stopped-source owned or external changes differ',
      ],
    ] as const) {
      expect(() => f.store.captureStoppedSourceObservation({ ...rejected, verifyCurrent: c.verifyCurrent })).toThrow(
        reason,
      );
      assertUnchanged();
    }

    expectCaptureRollback(f, c, 'synthetic recorded capture rollback');
    assertUnchanged();

    const plan = await publicRun(stoppedSourceArgs(f, c, 'plan'));

    expect(plan).toMatchObject({
      status: 'planned',
      request_digest: canonicalJsonDigest(c.operation),
    });

    const settled = completeHost(captureStopped(f, c));

    expect(settled.work.lease).toBeNull();
    expect(settled.work.execution.status).toBe('suspended');
    expect(at(settled.work.execution.assignment_attempts, 0, 'Settled attempt')).toMatchObject({
      status: 'completed',
      result: observation,
    });
    expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(recorded);
    expect(captureStopped(f, c)).toEqual(settled);
    expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(recorded);
  });
};

const captureVersions = async () => {
  for (const presence of [false, true]) {
    await withReleaseFixture({}, (f) => {
      const c = f.captureInput({ containedReviews: false });

      if (presence)
        c.operation.candidateSnapshot = {
          schema: 'StoppedSourceCandidatePresence/v1',
          entries: c.operation.candidateSnapshot.entries.map((entry) => ({
            path: entry.path,
            presence: 'present',
            sha256: required(entry.sha256, 'Legacy digest'),
            size: required(entry.size, 'Legacy size'),
          })),
        };
      expect(captureStopped(f, c).work?.lease).toBeNull();
      expect(currentJournal(f.ledger, 'stopped', 1).state.source_scope).toEqual(f.source);
    });
  }
};

const verifyTerminal = async () => {
  await withReleaseFixture({ readonlyPaths: ['AGENTS.md', 'later-external.md'] }, async (f) => {
    const { c, candidate, assertUnchanged } = prepareStrictDrift(f);
    const actor = required(candidate.terminal_inventory.actors[0], 'Original actor');
    c.operation.candidateSnapshot = {
      ...candidate,
      terminal_inventory: {
        ...candidate.terminal_inventory,
        actors: [...candidate.terminal_inventory.actors, { ...actor, actor_id: 'synthetic-coauthor' }],
      },
    };
    const terminalPath = path.join(f.root, c.operation.terminalEvidence.observation_ref);
    const terminal: unknown = JSON.parse(readFileSync(terminalPath, 'utf8'));

    if (!isRecord(terminal)) throw new Error('Terminal fixture record missing.');
    terminal.terminal_inventory = c.operation.candidateSnapshot.terminal_inventory;
    writeJson(f.root, c.operation.terminalEvidence.observation_ref, terminal);
    writeJson(f.root, c.requestRef, { workspace_id: f.workspace, ...c.operation });

    const invoke = (mode: 'inspect' | 'plan') => run(stoppedSourceArgs(f, c, mode));

    for (const native_status of ['active', 'unknown']) {
      writeJson(f.root, c.operation.terminalEvidence.observation_ref, { ...terminal, native_status });
      await expectRejection(invoke('inspect'), 'Actual stopped SOURCE turn provenance incomplete');
      assertUnchanged();
    }

    writeJson(f.root, c.operation.terminalEvidence.observation_ref, terminal);
    const identity = { ...c.operation.identity, integrations_digest: 'a'.repeat(64) };
    writeJson(f.root, c.requestRef, { workspace_id: f.workspace, ...c.operation, identity });

    for (const mode of ['inspect', 'plan'] as const) {
      await expectRejection(invoke(mode), 'Capture work identity differs');
      assertUnchanged();
    }

    writeJson(f.root, c.requestRef, { workspace_id: f.workspace, ...c.operation });
    expect(await invoke('inspect')).toMatchObject({ status: 'inspect_current' });
    expect(await invoke('plan')).toMatchObject({ status: 'planned' });
    assertUnchanged();
  });
};

const denyWriterDrift = async () => {
  await withReleaseFixture({ readonlyPaths: ['AGENTS.md'] }, (f) => {
    const { c, candidate, assertUnchanged } = prepareStrictDrift(f);

    const actor = candidate.terminal_inventory.actors[0],
      observation = c.operation.observation;

    if (!actor || !observation) throw new Error('Strict drift fixture actor or observation missing.');
    c.operation.candidateSnapshot = {
      ...candidate,
      terminal_inventory: {
        ...candidate.terminal_inventory,
        actors: candidate.terminal_inventory.actors.map((entry, index) =>
          index === 0 ? { ...entry, changed_paths: [...entry.changed_paths, 'AGENTS.md'] } : entry,
        ),
      },
    };
    c.operation.observation = {
      ...observation,
      changed_paths: [...required(observation.changed_paths, 'Stopped-source changed paths'), 'AGENTS.md'],
    };
    expect(() => captureStopped(f, c)).toThrow('stopped-source owned or external changes differ');
    assertUnchanged();
  });
};

const bindSnapshot = async () => {
  await withReleaseFixture({}, (f) => {
    const c = f.captureInput({ containedReviews: false }),
      ownedCandidate = structuredClone(c.operation.candidateSnapshot);

    const observation = c.operation.observation;

    if (!observation) throw new Error('Stopped capture fixture observation is absent.');
    let verified = false;

    const result = f.store.captureStoppedSourceObservation({
      ...c.operation,
      verifyCurrent: () => {
        c.verifyCurrent();
        verified = true;
        const current = c.operation.candidateSnapshot;

        if (current.schema !== 'UnverifiedSourceSnapshot/v1') throw new Error('Expected legacy byte-v1 candidate.');
        c.operation.candidateSnapshot = {
          ...current,
          entries: current.entries.map((entry, index) => (index === 0 ? { ...entry, sha256: 'a'.repeat(64) } : entry)),
        };
      },
    });

    expect(verified).toBe(true);
    expect(result.work?.execution.status).toBe('suspended');

    const db = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);

    try {
      const row = db
        .query<{ payload: string }, [string, string, number, string]>(
          'SELECT payload FROM agent_host_stopped_source_capture WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
        )
        .get(f.workspace, c.operation.identity.work_id, c.operation.attempt, observation.action_id);

      expect(row).not.toBeNull();
      const receipt: unknown = JSON.parse(row!.payload);

      if (!isRecord(receipt) || !isRecord(receipt.request)) throw new Error('Capture receipt request is not a record.');
      expect(receipt.request.candidateSnapshot).toEqual(ownedCandidate);
      expect(receipt.candidate_snapshot).toEqual(ownedCandidate);

      const { identity, attempt } = c.operation;
      const actionId = observation.action_id;
      const read = f.store.readStoppedSourceCaptureReceipt.bind(f.store);
      expect(receipt).toEqual(required(read(identity, attempt, actionId), 'Stored stopped capture'));
      const active = f.ledger.sessionProducerBinding().database;
      active.exec('SAVEPOINT misplaced_capture');

      try {
        for (const [workId, number, action] of [
          [identity.work_id, attempt + 1, actionId],
          [identity.work_id, attempt, 'other-action'],
          ['other-work', attempt, actionId],
        ] as const) {
          const copy = active
            .query(
              'INSERT INTO agent_host_stopped_source_capture SELECT workspace_id,?,?,?,payload,digest FROM agent_host_stopped_source_capture WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
            )
            .run(workId, number, action, f.workspace, identity.work_id, attempt, actionId);

          expect(copy.changes).toBe(1);
          expect(() => read({ ...identity, work_id: workId }, number, action)).toThrow(
            'stopped-source capture receipt binding differs',
          );
        }
      } finally {
        active.exec('ROLLBACK TO misplaced_capture; RELEASE misplaced_capture');
      }

      const original = sourceCaptureRecord(receipt);

      const updateReceipt = db.query(
        'UPDATE agent_host_stopped_source_capture SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
      );

      const replaceReceipt = (encoded: typeof original) => {
        expect(
          updateReceipt.run(encoded.payload, encoded.digest, f.workspace, identity.work_id, attempt, actionId).changes,
        ).toBe(1);
      };

      let verifiedRetries = 0;

      const retry = () =>
        f.store.captureStoppedSourceObservation({
          ...c.operation,
          candidateSnapshot: ownedCandidate,
          verifyCurrent: () => {
            verifiedRetries++;
            c.verifyCurrent();
          },
        });

      try {
        const work = receipt.original_work;
        const journal = receipt.original_journal;

        if (!isRecord(work) || !isRecord(work.binding) || !isRecord(journal) || !isRecord(journal.state))
          throw new Error('Missing captured work or journal');

        for (const change of [
          { original_journal: { ...journal, state: { ...journal.state, work_id: 'foreign' } } },
          { original_work: { ...work, workspace_id: 'foreign' } },
          { original_work: { ...work, binding: { ...work.binding, repository_id: 'foreign' } } },
          { original_journal: { ...journal, state: { ...journal.state, attempt: attempt + 1 } } },
          { original_journal: { ...journal, state: { ...journal.state, run_id: 'foreign' } } },
        ]) {
          replaceReceipt(sourceCaptureRecord({ ...receipt, ...change }));
          expect(() => read(identity, attempt, actionId)).toThrow('stopped-source capture receipt binding differs');
          expect(retry).toThrow('stopped-source capture receipt binding differs');
        }

        for (const change of [
          { original_work: { ...work, revision: 0 } },
          { original_journal: { ...journal, version: { ...c.operation.expectedJournal, revision: 0 } } },
          { original_journal: { ...journal, state: { ...journal.state, items: [] } } },
        ]) {
          replaceReceipt(sourceCaptureRecord({ ...receipt, ...change }));
          expect(() => read(identity, attempt, actionId)).toThrow('stopped-source capture receipt versions differ');
          expect(retry).toThrow('stopped-source capture receipt versions differ');
        }

        for (const change of [
          { request: { ...receipt.request, attempt: attempt + 1 } },
          { candidate_snapshot: c.operation.candidateSnapshot },
        ]) {
          replaceReceipt(sourceCaptureRecord({ ...receipt, ...change }));
          expect(retry).toThrow('stopped-source capture retry differs');
        }

        expect(verifiedRetries).toBe(0);
      } finally {
        replaceReceipt(original);
      }

      expect(read(identity, attempt + 1, actionId)).toBeNull();
      expect(() => read({ ...identity, repository_id: 'foreign' }, attempt, actionId)).toThrow(
        'stopped-source capture receipt binding differs',
      );

      const repeated = retry();
      expect(verifiedRetries).toBe(1);
      expect(repeated.workVersion).toEqual(result.workVersion);
      expect(repeated.work).toEqual(result.work);
    } finally {
      closeWorkspaceDatabaseWithAdmission(db);
    }
  });
};

const rejectForeign = async () => {
  await withReleaseFixture({}, (f) => {
    const c = f.captureInput({ containedReviews: false }),
      before = f.inspect();

    for (const change of [
      { identity: { ...f.identity, work_id: 'synthetic-foreign' } },
      { attempt: 2 },
      { nativeSessionHandle: 'synthetic-foreign-owner' },
      { expectedWork: { ...c.operation.expectedWork, revision: c.operation.expectedWork.revision + 1 } },
      { expectedJournal: { ...c.operation.expectedJournal, revision: c.operation.expectedJournal.revision + 1 } },
      { terminalEvidence: { ...c.operation.terminalEvidence, native_actor: 'synthetic-foreign-actor' } },
    ])
      expect(() =>
        f.store.captureStoppedSourceObservation({ ...c.operation, ...change, verifyCurrent: c.verifyCurrent }),
      ).toThrow();
    expect(f.inspect()).toEqual(before);
  });
};

const blockUncertain = async () => {
  await withReleaseFixture({}, (f) => {
    const c = f.captureInput({ containedReviews: false }),
      host = completeHost(f.store.readHostStateSnapshot(f.identity)),
      activeLease = required(host.work.lease, 'Active stopped-source writer lease'),
      receipt = f.store.claimWorkflowAttempt({
        identity: f.identity,
        expectedWork: host.workVersion,
        expectedLedger: host.ledgerVersion,
        stageId: 'validate_focused',
        assignmentIndex: 0,
        requestDigest: canonicalJsonDigest({ synthetic: 'other-pending-effect' }),
        lease: activeLease,
      });

    for (const unknown of [false, true]) {
      if (unknown) f.store.markWorkflowAttemptUncertain(receipt);

      const current = completeHost(f.store.readHostStateSnapshot(f.identity)),
        before = f.inspect();

      expect(() =>
        f.store.captureStoppedSourceObservation({
          ...c.operation,
          expectedWork: current.workVersion,
          expectedLedger: current.ledgerVersion,
          verifyCurrent: c.verifyCurrent,
        }),
      ).toThrow('another Host effect');
      expect(f.inspect()).toEqual(before);
    }
  });
};

export {
  publicRollback,
  releaseRights,
  rejectOverwrite,
  rejectTerminal,
  settleFailure,
  captureVersions,
  verifyTerminal,
  denyWriterDrift,
  bindSnapshot,
  rejectForeign,
  blockUncertain,
};
