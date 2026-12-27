import { expect, spyOn } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { expectAsyncReturned, expectReturned, rejectionReason } from './expect-rejection.ts';
import {
  prepareInitialSourceFrontier,
  withInitialSourceCleanup,
  hostStore as initialSourceHostStore,
  hostLedger as initialSourceHostLedger,
  hostDatabase as initialSourceHostDatabase,
  type InitialWorkFixture,
  currentJournal as initialSourceJournal,
} from './initial-source-work-fixture.ts';
import { requireHostState } from './task-source-host-fixture.ts';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  MastraSessionLedger,
  openConfiguredMastraSessionLedger,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { pauseReadonlyDispatchHostFixture, withReadonlyDispatchHostFixture } from './readonly-dispatch-host-fixture.ts';
import { prepareNativeUnnormalizedSynthesis } from './native-synthesis-correction-fixture.ts';
import { createPrewriterPreparationObservation, runPreparationFixtureInProcess } from './public-prewriter-fixture.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.ts';
import {
  withAdmittedHandoffFixture,
  mastraObservation,
  requiredValue,
  sessionResources,
  mastraLedger,
  bridgeRequest,
  mastraItemAt,
  requiredMastraSnapshot,
} from './handoff-fixture.ts';
import { configureReadonlyPrewriter } from './handoff-authorization.ts';

async function checkReadonlyReport() {
  await withReadonlyDispatchHostFixture(async (fixture, deadline) => {
    const { store, ledger, item, plan, journal, db } = pauseReadonlyDispatchHostFixture(fixture);
    expect(expectReturned(() => store.commitReadOnlyDispatchRepair(plan))).toEqual(plan);
    const logicalAction = () => [fixture.identity.work_id, 1, item.request.action_id] as const;
    expect(ledger.preparedReadOnlyReplacement(...logicalAction())).toEqual({
      native_session_handle: plan.prior_native_handle,
      plan_digest: plan.digest,
    });
    expect(ledger.preparedReadOnlyReplacement(fixture.identity.work_id, 1, '0'.repeat(64))).toBeNull();
    expect(ledger.replacementDispatch(...logicalAction())).toBeNull();
    expect(ledger.replacementNativeHandle(...logicalAction())).toBeNull();

    const activated = expectReturned(() =>
      ledger.activateReadOnlyReplacement(fixture.identity.work_id, 1, journal.version, item.request.action_id),
    );

    expect(ledger.preparedReadOnlyReplacement(...logicalAction())).toBeNull();
    expect(ledger.replacementDispatch(...logicalAction())).toEqual(activated.dispatch);
    expect(ledger.replacementNativeHandle(...logicalAction())).toBe(plan.prior_native_handle);
    expect(ledger.replacementDispatch(fixture.identity.work_id, 1, '0'.repeat(64))).toBeNull();
    const source = journal.state.source_scope;

    if (!source) throw new Error('Prepared readonly source scope is missing');
    const summary = 'Cooperative replacement report';

    const raw = expectReturned(() =>
      parseSessionBridgeObservation({
        schema: 'VidaSessionObservation/v1',
        action_id: activated.dispatch.dispatch_action_id,
        issue_id: activated.dispatch.issue_id,
        agent_id: 'fixture:replacement',
        tool_call_ref: 'fixture:replacement-report',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: [],
      }),
    );

    const rows = () => ({
      host: db.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all(),
      journal: db.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt').all(),
      plan: db.query('SELECT * FROM agent_host_readonly_dispatch_repair').all(),
      activation: db.query('SELECT * FROM agent_host_readonly_dispatch_activation').all(),
      schema: db.query('SELECT name,sql FROM sqlite_master ORDER BY name').all(),
    });

    const before = rows();

    const report = (
      observation: SessionBridgeObservation,
      scope: NonNullable<typeof source> = source,
      workId = fixture.identity.work_id,
    ) => ledger.reportReadOnlyReplacement(workId, 1, activated.snapshot.version, observation, scope);

    for (const changed of [
      { ...raw, action_id: '0'.repeat(64) },
      { ...raw, issue_id: '11111111-1111-4111-8111-111111111111' },
      { ...raw, host_attempt_id: '0'.repeat(64) },
    ]) {
      expect(() => report(changed)).toThrow('replacement report has no matching read-only dispatch');
      expect(rows()).toEqual(before);
    }

    expect(() => report({ ...raw, output_digest: '0'.repeat(64) })).toThrow(
      'replacement output digest or tool reference differs',
    );
    expect(rows()).toEqual(before);
    expect(() => report(raw, { ...source, digest: '0'.repeat(64) })).toThrow(
      'replacement current issue or source binding changed',
    );
    expect(rows()).toEqual(before);
    expect(() => report(raw, source, fixture.identity.work_id + '-foreign')).toThrow(
      'replacement report CAS version changed',
    );
    expect(rows()).toEqual(before);

    const reported = expectReturned(() => report(raw));

    const projected = { ...raw, action_id: item.request.action_id };
    expect(reported.state.items[0]?.observation).toEqual(projected);
    expect(reported.state.items[0]?.issue_id).toBe(plan.replacement_issue_id);

    const row = db
      .query<{ payload: string; digest: string }, [string, string, number, string]>(
        'SELECT payload,digest FROM agent_host_readonly_dispatch_outcome WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=?',
      )
      .get(store.workspaceId, fixture.identity.work_id, 1, item.request.action_id);

    if (!row) throw new Error('Readonly replacement outcome is missing');
    const outcome: unknown = JSON.parse(row.payload);

    if (!isPlainRecord(outcome)) throw new Error('Readonly replacement outcome is not a record');
    expect(canonicalJsonDigest(outcome)).toBe(row.digest);
    expect(outcome).toEqual({
      schema: 'VidaReadOnlyDispatchOutcome/v1',
      plan_digest: plan.digest,
      dispatch_action_id: activated.dispatch.dispatch_action_id,
      logical_action_id: item.request.action_id,
      issue_id: plan.replacement_issue_id,
      raw_observation: raw,
      projected_observation_digest: canonicalJsonDigest(projected),
    });
    const after = rows();
    expect(after.host).toEqual(before.host);
    expect(after.plan).toEqual(before.plan);
    expect(after.activation).toEqual(before.activation);
    expect(performance.now()).toBeLessThan(deadline);
  });
}

type PausedDispatch = ReturnType<typeof pauseReadonlyDispatchHostFixture>;

function activateReportedReplacement(
  fixture: InitialWorkFixture,
  { store, plan, journal, item }: PausedDispatch,
  ledger: PausedDispatch['ledger'],
) {
  expectReturned(() => store.commitReadOnlyDispatchRepair(plan));

  return expectReturned(() =>
    ledger.activateReadOnlyReplacement(fixture.identity.work_id, 1, journal.version, item.request.action_id),
  );
}

const checkPrefixTool = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      await prepareInitialSourceFrontier(fixture, 'readonly');
      const paused = pauseReadonlyDispatchHostFixture(fixture);
      const { store, ledger, item, journal } = paused;
      expect(journal.state.completed.length).toBeGreaterThan(0);

      const prior = journal.state.completed
        .flatMap((wave) => wave.items)
        .find((entry) => entry.observation !== null)?.observation;

      if (!prior) throw new Error('Readonly frontier fixture has no completed-prefix observation');
      const activated = activateReportedReplacement(fixture, paused, ledger);

      const source = activated.snapshot.state.source_scope;

      if (!source) throw new Error('Readonly replacement has no native source scope');

      const observation = mastraObservation(
        { ...item.request, action_id: activated.dispatch.dispatch_action_id },
        activated.dispatch.issue_id,
        prior.tool_call_ref,
      );

      const hostBefore = store.readHostStateSnapshot(fixture.identity);
      expect(() =>
        ledger.reportReadOnlyReplacement(fixture.identity.work_id, 1, activated.snapshot.version, observation, source),
      ).toThrow('replacement output digest or tool reference differs');
      expect(ledger.resume(fixture.identity.work_id, 1)).toEqual(activated.snapshot);
      expect(store.readHostStateSnapshot(fixture.identity)).toEqual(hostBefore);
      const fresh = { ...observation, tool_call_ref: 'fixture:completed-prefix-replacement' };

      const reported = expectReturned(() =>
        ledger.reportReadOnlyReplacement(fixture.identity.work_id, 1, activated.snapshot.version, fresh, source),
      );

      expect(reported.state.completed).toEqual(journal.state.completed);
      expect(reported.state.items[0]?.observation).toEqual({ ...fresh, action_id: item.request.action_id });
      expect(store.readHostStateSnapshot(fixture.identity)).toEqual(hostBefore);
    },
    {
      cooperativeSynthesis: true,
      holdExpiredOwnerClock: true,
      configure: configureReadonlyPrewriter('Readonly prewriter fixture needs the configured architect'),
    },
    20_000,
  );
};

const checkExactReplay = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      const ledger = initialSourceHostLedger(fixture);
      const host = ledger.hostState;
      const admitted = host.readHostStateSnapshot(fixture.identity);
      requireHostState(admitted);
      await bindControlledRuntimeInitialization(fixture.root, fixture.config, host);

      const journal = await runPreparationFixtureInProcess(
        {
          args: [],
          publicRun: () => {
            throw new Error('Prewriter replay fixture must not enter the public CLI');
          },
          sync: () => initialSourceJournal(fixture),
          repositoryRoot: fixture.root,
          workId: fixture.identity.work_id,
          attempt: 1,
          work: admitted.work,
        },
        {
          ledger,
          bridge: requiredValue(fixture.bridge, 'Native preparation bridge'),
          source: fixture.originalSource,
        },
      );

      const item = requiredValue(
        journal.state.completed.flatMap((wave) => wave.items).find((entry) => entry.request.role === 'source-planner'),
        'Accepted source planner',
      );

      const observation = requiredValue(item.observation, 'Accepted source planner observation');
      const before = host.readHostStateSnapshot(fixture.identity);
      const readWorkspace = host.readWorkspaceSnapshot.bind(host);
      const readHost = host.readHostStateSnapshot.bind(host);
      const reads: string[] = [];

      const workspace = spyOn(host, 'readWorkspaceSnapshot').mockImplementation(() => {
        reads.push('workspace');

        return readWorkspace();
      });

      const work = spyOn(host, 'readHostStateSnapshot').mockImplementation((identity) => {
        reads.push('work');

        return readHost(identity);
      });

      try {
        expect(ledger.retrieveReportedObservation(fixture.identity.work_id, 1, observation)).toEqual({
          snapshot: journal,
          item,
        });
        expect(reads.slice(0, 2)).toEqual(['workspace', 'work']);
      } finally {
        workspace.mockRestore();
        work.mockRestore();
      }

      expect(host.readHostStateSnapshot(fixture.identity)).toEqual(before);
    },
    {},
    20_000,
  );
};

const checkCooperativeReport = async () => {
  sessionResources.caseDeadline = performance.now() + 5_000;
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-ownerless-prewriter-'));
  sessionResources.retainScratch = true;
  const { instance, workId } = mastraLedger('ownerless-prewriter');

  const request = bridgeRequest({
    actionId: 'a'.repeat(64),
    workflowId: 'task_execution',
    stageId: 'review_source_prewrite',
    assignmentIndex: 0,
  });

  let journal = instance.sync(workId, 1, request.run_id, request.stage_id, [request]);
  const before = instance.hostState.readWorkspaceSnapshot();
  expect(before.work).toEqual([]);
  journal = instance.issueWave(workId, 1, journal.version);
  const item = mastraItemAt(journal, 0);
  expect(item.host_reservation).toBeUndefined();
  const observation = mastraObservation(item.request, item.issue_id, 'fixture:cooperative-prewriter');
  const reported = expectReturned(() => instance.report(workId, 1, journal.version, observation));
  expect(reported.state.items[0]?.observation).toEqual(observation);
  expect(instance.retrieveReportedObservation(workId, 1, observation)).toEqual({
    snapshot: reported,
    item: mastraItemAt(reported, 0),
  });
  expect(instance.hostState.readWorkspaceSnapshot()).toEqual(before);
  expect(instance.resume(workId, 1)).toEqual(reported);
  expect(performance.now()).toBeLessThan(sessionResources.caseDeadline);
  sessionResources.retainScratch = false;
};

async function checkReportedPeer() {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      await prepareInitialSourceFrontier(fixture, 'readonly');
      const ledger = initialSourceHostLedger(fixture);
      const first = requiredMastraSnapshot(ledger.resume(fixture.identity.work_id, 1));
      expect(first.state.items).toHaveLength(2);
      let observed = ledger.issueWave(fixture.identity.work_id, 1, first.version);
      const host = initialSourceHostStore(fixture);
      const owner = host.readHostStateSnapshot(fixture.identity);
      requireHostState(owner);
      const peers = observed.state.items.filter((entry) => entry.request.role === 'source-planner');
      expect(peers).toHaveLength(1);

      for (const peer of peers) {
        if (!peer.issue_id) throw new Error('Readonly prewriter peer was not issued');

        const preparation = createPrewriterPreparationObservation(
          { request: peer.request, issue_id: peer.issue_id },
          { work: owner.work, workId: fixture.identity.work_id },
          1,
        );

        const observation = {
          ...mastraObservation(
            peer.request,
            peer.issue_id,
            'fixture:readonly-peer:' + peer.request.action_id,
            JSON.stringify(preparation),
            preparation.observer_id,
          ),
          evidence_refs: preparation.evidence_refs,
        };

        observed = expectReturned(() =>
          ledger.report(fixture.identity.work_id, 1, observed.version, observation, observed.state.source_scope),
        );
        expect(
          observed.state.items.find((entry) => entry.request.action_id === peer.request.action_id)?.observation,
        ).toEqual(observation);
      }

      const paused = pauseReadonlyDispatchHostFixture(fixture);
      const { store, item, journal } = paused;
      const originalPeers = observed.state.items.filter((entry) => entry.request.action_id !== item.request.action_id);
      expect(originalPeers).toHaveLength(1);
      const activated = activateReportedReplacement(fixture, paused, ledger);

      expect(
        activated.snapshot.state.items.filter((entry) => entry.request.action_id !== item.request.action_id),
      ).toEqual(originalPeers);
      const source = activated.snapshot.state.source_scope;

      if (!source) throw new Error('Readonly peer fixture has no native Source scope');
      const hostBefore = store.readHostStateSnapshot(fixture.identity);

      const observation = mastraObservation(
        { ...item.request, action_id: activated.dispatch.dispatch_action_id },
        activated.dispatch.issue_id,
        'fixture:replacement-with-peer',
      );

      const reported = expectReturned(() =>
        ledger.reportReadOnlyReplacement(fixture.identity.work_id, 1, activated.snapshot.version, observation, source),
      );

      expect(reported.state.items.filter((entry) => entry.request.action_id !== item.request.action_id)).toEqual(
        originalPeers,
      );
      expect(
        reported.state.items.find((entry) => entry.request.action_id === item.request.action_id)?.observation,
      ).toEqual({ ...observation, action_id: item.request.action_id });
      expect(reported.state.completed).toEqual(journal.state.completed);
      expect(store.readHostStateSnapshot(fixture.identity)).toEqual(hostBefore);
    },
    {
      cooperativeSynthesis: true,
      holdExpiredOwnerClock: true,
      riskFlags: ['high'],
      configure: configureReadonlyPrewriter('Readonly peer fixture needs both configured prewriter profiles', true),
    },
    20_000,
  );
}

const checkResearchReservation = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      const ledger = initialSourceHostLedger(fixture),
        host = initialSourceHostStore(fixture),
        db = initialSourceHostDatabase(fixture);

      let reservations = 0;
      const checkpoint = new Error('Native research normalization checkpoint reached');

      const stopped = await rejectionReason(
        prepareNativeUnnormalizedSynthesis(fixture, {
          stopBeforeSynthesisReport: true,
          normalizeResearch: ({ journal, request, plan }) => {
            const before = {
              host: host.readHostStateSnapshot(fixture.identity),
              journal: ledger.resume(fixture.identity.work_id, 1),
            };

            const row = () =>
              db
                .query(
                  'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
                )
                .get(host.workspaceId, fixture.identity.work_id, 1);

            const beforeRow = row();
            const { digest: _digest, ...body } = plan;
            const wrongBody = { ...body, observation_digest: '0'.repeat(64) };

            const reserve = (actionId: string, expected: typeof journal.version, candidate: typeof plan = plan) =>
              ledger.reserveResearchNormalization(fixture.identity.work_id, 1, expected, actionId, candidate);

            expect(() =>
              reserve(request.action_id, journal.version, { ...wrongBody, digest: canonicalJsonDigest(wrongBody) }),
            ).toThrow('normalization plan differs from observation');
            expect(row()).toEqual(beforeRow);
            const unobserved = journal.state.items.find((entry) => entry.observation === null);
            expect(journal.state.items).toHaveLength(2);

            if (!unobserved) throw new Error('Native normalization fixture has no unobserved sibling');

            expect(() => reserve(unobserved.request.action_id, journal.version)).toThrow(
              'normalization needs one observed activated action',
            );
            expect(row()).toEqual(beforeRow);
            expect(host.readHostStateSnapshot(fixture.identity)).toEqual(before.host);
            expect(ledger.resume(fixture.identity.work_id, 1)).toEqual(before.journal);

            const reserved = expectReturned(() => reserve(request.action_id, journal.version));

            expect(reserved.version.revision).toBe(journal.version.revision + 1);
            expect(
              reserved.state.items.find((entry) => entry.request.action_id === request.action_id)
                ?.research_normalization,
            ).toEqual(plan);
            expect(reserved.state.items.filter((entry) => entry.request.action_id !== request.action_id)).toEqual(
              journal.state.items.filter((entry) => entry.request.action_id !== request.action_id),
            );
            const afterRow = row();

            expect(() => reserve(request.action_id, reserved.version)).toThrow(
              'normalization needs one observed activated action',
            );
            expect(row()).toEqual(afterRow);
            expect(expectReturned(() => ledger.resume(fixture.identity.work_id, 1))).toEqual(reserved);
            expect(host.readHostStateSnapshot(fixture.identity)).toEqual(before.host);
            reservations++;
            throw checkpoint;
          },
        }),
      );

      expect(stopped).toBe(checkpoint);
      expect(reservations).toBe(1);
      const beforeClose = expectReturned(() => ledger.resume(fixture.identity.work_id, 1));
      await expectAsyncReturned(() => fixture.close());
      let reopened: MastraSessionLedger | undefined;
      await withInitialSourceCleanup(
        () => {
          reopened = expectReturned(() => openConfiguredMastraSessionLedger(fixture.root));
          expect(expectReturned(() => reopened?.resume(fixture.identity.work_id, 1))).toEqual(beforeClose);
        },
        () => {
          if (reopened) reopened.close();
        },
        'Research normalization reopened ledger',
      );
    },
    { cooperativeSynthesis: true, researchSynthesis: true, researchAssignments: 2 },
    20_000,
  );
};

export {
  checkReadonlyReport,
  checkPrefixTool,
  checkExactReplay,
  checkCooperativeReport,
  checkReportedPeer,
  checkResearchReservation,
};
