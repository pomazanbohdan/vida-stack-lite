import { expect, test } from 'bun:test';
import { planReadOnlyDispatchRepair } from '../../bin/read-only-dispatch-repair.ts';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { resumePausedLocalWork } from '../../src/orchestration/resume-paused-local-work.ts';
import { MastraSessionLedger } from '../../src/orchestration/mastra-session-ledger.ts';
import { admittedInput } from '../helpers/initial-source-work-fixture.ts';
import { acquireRolloverFence, rolloverStore } from '../helpers/ledger-rollover-fixture.ts';
import {
  pauseReadonlyDispatchHostFixture,
  withReadonlyDispatchHostFixture,
} from '../helpers/readonly-dispatch-host-fixture.ts';
import { requireHostState } from '../helpers/task-source-host-fixture.ts';

test('read-only replacement after rollover plans from the archive and carries the pause link to resume', async () => {
  await withReadonlyDispatchHostFixture(async (current) => {
    const { store, item, paused, db } = pauseReadonlyDispatchHostFixture(current);
    const { work_id: workId } = current.identity;
    const actionId = item.request.action_id;
    const nativeHandle = admittedInput(current).nativeSessionHandle;

    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    const maintenance = rolloverStore(db, current.identity.project_ids);
    const receipt = acquireRolloverFence(maintenance, 'rollover-replacement', current.identity.project_ids);
    maintenance.commitLedgerRollover(receipt, paused.ledgerVersion);
    await maintenance.releaseMaintenanceFence(receipt);

    const journalStore = new MastraSessionLedger(db, store.workspaceId, current.config, current.root, store);

    const locators = db.query<{ payload: string }, []>('SELECT payload FROM agent_host_ledger_archive_locator');

    const expectLocator = (version: { revision: number; digest: string }) => {
      const rows = locators.all();
      expect(rows).toHaveLength(1);
      const locator: unknown = JSON.parse(rows[0]!.payload);
      expect(locator).toMatchObject({ journal_version: version });
    };

    const beforePlan = db.serialize();

    const plan = planReadOnlyDispatchRepair({
      database: db,
      repositoryRoot: current.root,
      config: current.config,
      workspaceId: store.workspaceId,
      projectIds: current.identity.project_ids,
      workId,
      attempt: 1,
      actionId,
      issueId: item.issue_id!,
      nativeHandle,
      repairId: 'fixture-rolled-over-repair',
      actor: 'fixture-readonly-operator',
      timestamp: new Date().toISOString(),
    });

    expect(db.serialize()).toEqual(beforePlan);
    store.commitReadOnlyDispatchRepair(plan);
    const activated = journalStore.activateReadOnlyReplacement(workId, 1, plan.mastra_version, actionId);
    expectLocator(activated.snapshot.version);

    const summary = 'fixture replacement report';

    const reported = journalStore.reportReadOnlyReplacement(
      workId,
      1,
      activated.snapshot.version,
      {
        schema: 'VidaSessionObservation/v1',
        action_id: plan.dispatch_action_id,
        agent_id: 'fixture:replacement',
        evidence_refs: [],
        issue_id: plan.replacement_issue_id,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        tool_call_ref: 'fixture:replacement-tool-call',
      },
      activated.snapshot.state.source_scope!,
    );

    expect(reported.version.revision).toBeGreaterThan(activated.snapshot.version.revision);
    expectLocator(reported.version);

    const host = store.readHostStateSnapshot(current.identity);
    requireHostState(host);

    const resumed = resumePausedLocalWork({
      store,
      ledger: journalStore,
      identity: current.identity,
      attempt: 1,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: reported.version,
      nativeSessionHandle: nativeHandle,
      configDigest: runtimeConfigDigest(current.config),
      sourceDigest: host.work.binding.work_source_revision,
    });

    expect(resumed.status).toBe('resumed');
  });
}, 30_000);
