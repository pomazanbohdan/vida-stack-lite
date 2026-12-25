import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { type CoordinationTicket, type WorkIdentity } from '../../src/host-state.ts';
import type { SessionBridgeRequest } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  MastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { run } from '../../bin/run.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { issueObservedResearchActivation } from '../../src/orchestration/observed-research-activation.ts';
import {
  bundle,
  requireHostWork,
  requireHostLedger,
  requireSessionJournal,
  requireWorkLease,
  requireWorkRunId,
  requireTicketValue,
  persistedReservationFixture,
  requireTicketExpiry,
  fixture,
  assertCompleteHostSnapshot,
  acquireLocalSourceWriterLease,
} from './automatic-work-absorption-support.ts';

export async function publicReportRetrievesDurableObservation() {
  const f = fixture(false, true);

  try {
    const input = f.prepare('ack', 'user:ack');
    input.intakePath = '.agent/work/ack/raw-intake.json';
    writeFileSync(
      path.join(f.root, input.intakePath),
      JSON.stringify({
        schema: 'VidaLocalSessionIntake/v1',
        work_item: input.workItem,
        native_session_handle: input.nativeSessionHandle,
        scope_path: input.scopePath,
        acceptance_path: input.acceptancePath,
        runtime_code_paths: input.runtimeCodePaths,
        route: input.route,
        risk: input.risk,
        change_kind: input.changeKind,
      }),
    );

    const initial = f.admit(input),
      work = initial.host.work;

    writeFileSync(
      path.join(f.root, '.agent', 'runtime-initialization.v1.json'),
      JSON.stringify({
        schema: 'RuntimeInitialization/v1',
        version: 1,
        repository_id: f.config.repository.repository_id,
        project_ids: ['sample'],
        integrations_digest: canonicalJsonDigest(f.config.integrations),
        workspace_id: f.store.workspaceId,
        workspace_binding_status: 'pending',
        bundle: f.config.runtime.bundle,
        config_digest: runtimeConfigDigest(f.config),
        schema_sha256: createHash('sha256')
          .update(readFileSync(path.join(bundle, 'schemas/runtime-initialization.v1.schema.json')))
          .digest('hex'),
        templates: fixtureInitializationTemplates(f.root, bundle),
        created_at: new Date().toISOString(),
      }),
    );
    f.database.query('DELETE FROM agent_host_mastra_session_ledger WHERE work_id=?').run('ack');
    const ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store);

    const request: SessionBridgeRequest = {
      schema: 'VidaSessionRequest/v1',
      run_id: requireWorkRunId(work),
      workflow_id: work.binding.workflow_id,
      wave_index: 0,
      action_id: '2'.repeat(64),
      assignment_index: 0,
      stage_id: 'research_parallel',
      role: 'facts-researcher',
      config_digest: work.binding.config_digest,
      scope_digest: work.binding.work_source_revision,
      bindings_manifest_ref: '3'.repeat(64),
    };

    const runId = requireWorkRunId(work);
    let journal = requireSessionJournal(ledger.sync('ack', 1, runId, 'research_parallel', [request], f.source));
    journal = requireSessionJournal(ledger.issueWave('ack', 1, journal.version));

    const activation = await issueObservedResearchActivation({
      repositoryRoot: f.root,
      config: f.config,
      ledger,
      identity: {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: 'ack',
      },
      journal,
      actionId: request.action_id,
    });

    journal = requireSessionJournal(ledger.markResearchWaveExposurePossible('ack', 1, activation.journal.version));
    const firstItem = journal.state.items[0];

    if (!firstItem?.issue_id) throw new Error('issued readonly fixture request has no issue id');

    const summary = 'Observed readonly fixture result',
      observation: Parameters<MastraSessionLedger['report']>[3] = {
        schema: 'VidaSessionObservation/v1',
        action_id: request.action_id,
        issue_id: firstItem.issue_id,
        agent_id: 'fixture-reader',
        tool_call_ref: 'fixture-ack',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: ['fixture:observed-result'],
      };

    const recorded = ledger.report('ack', 1, journal.version, observation, f.source),
      report = path.join(f.root, 'report.json');

    writeFileSync(report, JSON.stringify(observation));
    writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'changed source after accepted report');

    const args = [
      '--project-root',
      f.root,
      '--repository',
      f.config.repository.repository_id,
      '--project',
      'sample',
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      'ack',
      '--attempt',
      '1',
      '--scope-digest',
      f.source.digest,
      '--team',
      'default-development',
      '--kind',
      'research',
      '--intent',
      'information_research',
      '--workflow',
      'information_research_light',
      '--report',
      report,
      '--expected-revision',
      String(journal.version.revision),
      '--expected-digest',
      journal.version.digest,
    ];

    const before = f.store.readHostStateSnapshot({
      repository_id: work.binding.repository_id,
      project_ids: work.binding.project_ids,
      integrations_digest: work.binding.integrations_digest,
      work_id: 'ack',
    });

    assertCompleteHostSnapshot(before);
    const result: unknown = await run(args);

    if (!isPlainRecord(result) || result.status !== 'report_retrieved')
      throw new Error('run did not return the exact durable report receipt');
    expect(result.status).toBe('report_retrieved');
    expect(result.state_version).toEqual(recorded.version);
    expect(result.issued_actions).toEqual([]);
    expect(ledger.resume('ack', 1)).toEqual(recorded);
    expect(
      f.store.readHostStateSnapshot({
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: 'ack',
      }),
    ).toEqual(before);
    expect(
      f.database
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE name='mastra_workflow_snapshot'")
        .get(),
    ).toBeNull();
    writeFileSync(
      report,
      JSON.stringify({ ...observation, summary: 'changed retry', output_digest: canonicalJsonDigest('changed retry') }),
    );
    await Promise.resolve(expect(run(args)).rejects.toThrow(/retry differs/));
  } finally {
    f.close();
  }
}

export function acceptedSourceReportReleasesOwnership(scenario: string) {
  const f = fixture(true, true);

  try {
    const admissionInput = f.prepare('writer', 'user:writer'),
      initial = f.admit(admissionInput),
      identity = {
        repository_id: initial.host.work.binding.repository_id,
        project_ids: initial.host.work.binding.project_ids,
        integrations_digest: initial.host.work.binding.integrations_digest,
        work_id: 'writer',
      };

    const active = acquireLocalSourceWriterLease({
      repositoryRoot: f.root,
      config: f.config,
      store: f.store,
      identity,
      nativeSessionHandle: 'session',
      expectedWork: initial.host.workVersion,
      expectedLedger: initial.host.ledgerVersion,
      stageId: 'develop_change',
      assignmentIndex: 0,
    });

    const activeWork = requireHostWork(active),
      activeLedger = requireHostLedger(active),
      activeLease = requireWorkLease(activeWork);

    const claimed = f.store.claimWorkflowAttempt({
      identity,
      expectedWork: active.workVersion,
      expectedLedger: active.ledgerVersion,
      stageId: 'develop_change',
      assignmentIndex: 0,
      requestDigest: '1'.repeat(64),
      lease: activeLease,
    });

    f.database.query('DELETE FROM agent_host_mastra_session_ledger WHERE work_id=?').run('writer');
    const ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store);

    const request: SessionBridgeRequest = {
      schema: 'VidaSessionRequest/v1',
      run_id: requireWorkRunId(initial.host.work),
      action_id: '2'.repeat(64),
      workflow_id: 'implementation_change',
      wave_index: 0,
      assignment_index: 0,
      role: 'developer-orchestrator',
      bindings_manifest_ref: '3'.repeat(64),
      stage_id: 'develop_change',
      scope_digest: f.source.digest,
      config_digest: activeWork.binding.config_digest,
    };

    let journal = requireSessionJournal(
      ledger.sync('writer', 1, request.run_id, 'develop_change', [request], f.source),
    );

    const claimedHost = f.store.readHostStateSnapshot(identity);
    assertCompleteHostSnapshot(claimedHost);

    const reservation = persistedReservationFixture({
      repositoryRoot: f.root,
      config: f.config,
      identity,
      host: claimedHost,
      receipt: claimed,
      selection: admissionInput.selection,
      workItem: admissionInput.workItem,
      request,
      approvalAction: 'source.write',
    });

    journal = requireSessionJournal(
      ledger.issueWave('writer', 1, journal.version, { [request.action_id]: reservation }),
    );
    const summary = 'Observed completed fixture writer';
    const issueId = journal.state.items[0]?.issue_id;

    if (!issueId) throw new Error('issued source writer request has no issue id');

    const observation: Parameters<MastraSessionLedger['report']>[3] = {
      schema: 'VidaSessionObservation/v1',
      action_id: request.action_id,
      issue_id: issueId,
      host_attempt_id: claimed.attempt.attempt_id,
      agent_id: 'fixture-writer',
      tool_call_ref: 'fixture-completed-source-call',
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['fixture:observed-source-completion'],
      changed_paths: [],
    };

    const inflight = f.store.readHostStateSnapshot(identity);
    assertCompleteHostSnapshot(inflight);
    expect(
      f.store.reconcileCompletedSourceOwnership({ identity, nativeSessionHandle: 'session', verifyCurrent() {} }),
    ).toEqual(inflight);
    expect(() =>
      f.store.reconcileCompletedSourceOwnership({
        identity,
        nativeSessionHandle: 'foreign-session',
        verifyCurrent() {},
      }),
    ).toThrow(/owner differs/);
    f.store.completeWorkflowAttempt(claimed, observation);
    const peerIdentity: WorkIdentity = { ...identity, work_id: 'peer' };
    let peerQueued: CoordinationTicket | undefined;

    if (scenario === 'new-report') {
      const peer = f.admit(f.prepare('peer', 'user:peer', 'peer-session'));
      expect(() =>
        acquireLocalSourceWriterLease({
          repositoryRoot: f.root,
          config: f.config,
          store: f.store,
          identity: peerIdentity,
          nativeSessionHandle: 'peer-session',
          expectedWork: peer.host.workVersion,
          expectedLedger: peer.host.ledgerVersion,
          stageId: 'develop_change',
          assignmentIndex: 0,
        }),
      ).toThrow(/queued/);
      const peerSnapshot = f.store.readHostStateSnapshot(peerIdentity);
      assertCompleteHostSnapshot(peerSnapshot);
      peerQueued = peerSnapshot.ledger.tickets.find(
        (ticket) => ticket.work_id === 'peer' && ticket.status === 'queued',
      );

      if (!peerQueued) throw new Error('queued peer ticket was not persisted');
    }

    const originalClock = Date.now;

    if (scenario !== 'new-report') {
      const durable = { ...journal.state, items: journal.state.items.map((item) => ({ ...item, observation })) };
      f.database
        .query('UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE work_id=?')
        .run(journal.version.revision + 1, canonicalJson(durable), canonicalJsonDigest(durable), 'writer');
      journal = requireSessionJournal(ledger.resume('writer', 1));

      if (scenario === 'durable-expired')
        Date.now = () => Date.parse(requireTicketExpiry(activeLedger, activeLease.ticket_id)) + 1;

      if (scenario === 'durable-drift')
        writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'external source edit after durable success');
    }

    const publish = (): MastraSessionLedgerSnapshot =>
      scenario === 'new-report'
        ? requireSessionJournal(ledger.report('writer', 1, journal.version, observation, f.source))
        : (f.store.reconcileCompletedSourceOwnership({
            identity,
            nativeSessionHandle: 'session',
            verifyCurrent() {},
          }),
          requireSessionJournal(ledger.resume('writer', 1)));

    try {
      const before = f.store.readHostStateSnapshot(identity);
      assertCompleteHostSnapshot(before);
      f.database.exec(
        `CREATE TRIGGER source_report_fault BEFORE UPDATE ON ${scenario === 'new-report' ? 'agent_host_mastra_session_ledger' : 'agent_host_state'} BEGIN SELECT RAISE(ABORT,'source journal commit fault'); END`,
      );
      expect(publish).toThrow(/source journal commit fault/);
      expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
      expect(ledger.resume('writer', 1)).toEqual(journal);
      f.database.exec('DROP TRIGGER source_report_fault');

      const recorded = publish(),
        after = f.store.readHostStateSnapshot(identity);

      assertCompleteHostSnapshot(after);
      expect(
        after.ledger.claims
          .filter((claim) => claim.status === 'active' && claim.work_id === 'writer')
          .flatMap((claim) => claim.resources),
      ).toEqual(['execution:writer']);
      expect(after.ledger.tickets.find((ticket) => ticket.ticket_id === activeLease.ticket_id)?.status).toBe(
        'released',
      );
      expect(after.work.lifecycle.phase).toBe(before.work.lifecycle.phase);
      expect(after.work.lifecycle.assurance).toEqual(before.work.lifecycle.assurance);
      expect(after.work.artifacts).toEqual(before.work.artifacts);
      expect(requireSessionJournal(ledger.report('writer', 1, journal.version, observation, f.source))).toEqual(
        recorded,
      );
      expect(f.store.readHostStateSnapshot(identity)).toEqual(after);

      if (scenario !== 'new-report') expect(recorded).toEqual(journal);

      if (scenario === 'durable-drift')
        expect(
          snapshotDeclaredSources(
            requireSafeRepositoryAccess(f.root),
            f.source.entries.map((entry) => entry.path),
          ).digest,
        ).not.toBe(f.source.digest);
      else if (scenario === 'new-report') {
        const queuedPeerTicket = requireTicketValue(peerQueued);
        expect(after.ledger.tickets.find((ticket) => ticket.ticket_id === queuedPeerTicket.ticket_id)).toEqual(
          queuedPeerTicket,
        );
        const peer = f.store.readHostStateSnapshot(peerIdentity);
        assertCompleteHostSnapshot(peer);

        const granted = acquireLocalSourceWriterLease({
          repositoryRoot: f.root,
          config: f.config,
          store: f.store,
          identity: peerIdentity,
          nativeSessionHandle: 'peer-session',
          expectedWork: peer.workVersion,
          expectedLedger: peer.ledgerVersion,
          stageId: 'develop_change',
          assignmentIndex: 0,
        });

        const grantedLease = requireWorkLease(requireHostWork(granted));
        const current = f.store.readHostStateSnapshot(identity);
        assertCompleteHostSnapshot(current);
        expect(() =>
          acquireLocalSourceWriterLease({
            repositoryRoot: f.root,
            config: f.config,
            store: f.store,
            identity,
            nativeSessionHandle: 'session',
            expectedWork: current.workVersion,
            expectedLedger: current.ledgerVersion,
            stageId: 'develop_change',
            assignmentIndex: 0,
          }),
        ).toThrow(/queued/);
        const correction = f.store.readHostStateSnapshot(identity);
        assertCompleteHostSnapshot(correction);

        const queuedCorrection = correction.ledger.tickets.find(
          (ticket) => ticket.work_id === 'writer' && ticket.status === 'queued',
        );

        if (!queuedCorrection) throw new Error('writer correction ticket was not queued');
        expect(queuedCorrection.sequence).toBeGreaterThan(queuedPeerTicket.sequence);
        expect(requireSessionJournal(ledger.report('writer', 1, journal.version, observation, f.source))).toEqual(
          recorded,
        );
        expect(
          f.store.reconcileCompletedSourceOwnership({ identity, nativeSessionHandle: 'session', verifyCurrent() {} }),
        ).toEqual(correction);
        const peerSnapshot = f.store.readHostStateSnapshot(peerIdentity);
        assertCompleteHostSnapshot(peerSnapshot);

        const activePeerClaim = peerSnapshot.ledger.claims.find(
          (claim) => claim.ticket_id === grantedLease.ticket_id && claim.status === 'active',
        );

        if (!activePeerClaim) throw new Error('peer source writer claim disappeared after report');
        expect(activePeerClaim.resources).toContain('file:AGENT.sidecar.md');
      } else
        expect(
          acquireLocalSourceWriterLease({
            repositoryRoot: f.root,
            config: f.config,
            store: f.store,
            identity,
            nativeSessionHandle: 'session',
            expectedWork: after.workVersion,
            expectedLedger: after.ledgerVersion,
            stageId: 'develop_change',
            assignmentIndex: 0,
          })
            .ledger.claims.filter((claim) => claim.status === 'active')
            .flatMap((claim) => claim.resources),
        ).toEqual(['execution:writer', 'file:AGENT.sidecar.md']);
    } finally {
      Date.now = originalClock;
    }
  } finally {
    f.close();
  }
}
