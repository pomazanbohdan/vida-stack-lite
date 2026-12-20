import { expect, test } from 'bun:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { selectWorkflow } from '../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { admitLocalSessionWork } from '../src/orchestration/local-work-admission.ts';
import { MastraSessionBridge } from '../src/orchestration/mastra-session-bridge.ts';
import { parseSessionBridgeRequest } from '../src/orchestration/mastra-session-bridge-contract.ts';
import { MastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { captureMethod } from './helpers/capture-method.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import {
  createAutomaticWorkAdmissionFixture,
  withAutomaticWorkAdmissionCase,
} from './helpers/automatic-work-admission-fixture.ts';

async function preparedStartFixture(createFixture: typeof createAutomaticWorkAdmissionFixture) {
  const f = createFixture(false, true);
  const id = 'prepared-start';
  const admission = f.prepare(id, 'fixture:preparation-owner');
  const intakePath = `.agent/work/${id}/intake.json`;

  const intake = {
    schema: 'VidaLocalSessionIntake/v1',
    work_item: admission.workItem,
    native_session_handle: admission.nativeSessionHandle,
  };

  writeFileSync(path.join(f.root, intakePath), JSON.stringify(intake));
  const { host } = admitLocalSessionWork({ ...admission, intakePath });

  if (!(host.work && host.workVersion && host.ledgerVersion)) throw new Error('Missing fixture admission.');

  const work = host.work,
    ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store),
    workflowId = selectWorkflow(f.config, admission.selection).workflow_id,
    identity = {
      repository_id: work.binding.repository_id,
      project_ids: work.binding.project_ids,
      integrations_digest: work.binding.integrations_digest,
      work_id: id,
    },
    args = {
      repositoryRoot: f.root,
      config: f.config,
      ledger,
      projectIds: ['sample'],
      selection: admission.selection,
      context: admission.context,
      workflowId,
      workspaceId: f.store.workspaceId,
    };

  const seedBridge = await MastraSessionBridge.open(args);

  try {
    expect(await seedBridge.snapshot()).toBeNull();
  } finally {
    await seedBridge.close();
  }

  const request = {
      identity,
      intakePath,
      attempt: admission.context.attempt,
      operatorHandle: admission.nativeSessionHandle,
      config: f.config,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
    },
    prepared = f.store.prepareUnpreparedWork(request);

  return { f, id, admission, intake, work, ledger, workflowId, identity, args, request, prepared };
}

test(
  'protected start consumes prepared Journal into the first suspended wave and replays readback',
  async () => {
    await withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
      const s = await preparedStartFixture(createFixture),
        { f, id, ledger, args, prepared, identity } = s,
        source = prepared.journal.state.source_scope;

      let bridge: MastraSessionBridge | undefined;

      try {
        if (!source) throw new Error('Prepared Journal has no source scope.');

        const hostBefore = f.store.readHostStateSnapshot(identity);
        bridge = await MastraSessionBridge.open(args);
        expect(await bridge.snapshot()).toBeNull();
        expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);

        await expectRejection(bridge.start(null), /source scope changed/u);
        expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);
        expect(await bridge.snapshot()).toBeNull();

        const started = await bridge.start(source),
          journal = ledger.resume(id, 1);

        if (!journal) throw new Error('Started Journal is missing.');
        expect(started.status).toBe('suspended');
        expect(started.step_id).not.toBeNull();
        expect(journal.version.revision).toBe(2);
        expect(journal.version.digest).toBe(canonicalJsonDigest(journal.state));
        expect(journal.state.pre_engine_preparation).toBeUndefined();
        expect(journal.state.step_id).toBe(started.step_id);
        expect(journal.state.items.map((item) => item.request)).toEqual([...started.requests]);
        expect(journal.state.completed).toEqual([]);
        expect(journal.state.source_scope).toEqual(source);
        expect(f.store.readWorkSessionJournal(identity)).toEqual({
          attempt: 1,
          version: journal.version,
          state: journal.state,
        });
        expect(f.store.readHostStateSnapshot(identity)).toEqual(hostBefore);

        await bridge.close();
        bridge = await MastraSessionBridge.open(args);
        expect(await bridge.snapshot()).toEqual(started);
        expect(ledger.resume(id, 1)).toEqual(journal);
        await expectRejection(bridge.start(source), /already exists/u);
        expect(f.store.readWorkSessionJournal(identity)).toEqual({
          attempt: 1,
          version: journal.version,
          state: journal.state,
        });
      } finally {
        if (bridge) await bridge.close();
        ledger.close();
      }
    }, 30_000);
  },
  { timeout: 30_000 },
);

test('prepared marker denies generic writes, mismatched CAS, source scope and initialization handles', async () => {
  await withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const s = await preparedStartFixture(createFixture),
      { f, id, ledger, args, prepared, identity, work } = s,
      source = prepared.journal.state.source_scope;

    try {
      if (!source) throw new Error('Prepared Journal has no source scope.');

      const host = f.store.readHostStateSnapshot(identity),
        request = parseSessionBridgeRequest({
          schema: 'VidaSessionRequest/v1',
          run_id: prepared.journal.state.run_id,
          workflow_id: args.workflowId,
          wave_index: 0,
          action_id: '1'.repeat(64),
          assignment_index: 0,
          stage_id: 'synthesize_task',
          role: 'research-synthesizer',
          config_digest: work.binding.config_digest,
          scope_digest: s.admission.context.scope_digest,
          bindings_manifest_ref: '2'.repeat(64),
        }),
        input = {
          repositoryRoot: f.root,
          config: f.config,
          selection: s.admission.selection,
          context: s.admission.context,
          workflowId: args.workflowId,
          runId: prepared.journal.state.run_id,
          projectIds: ['sample'],
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          expectedJournal: prepared.journal.version,
          maintenanceGeneration: host.maintenanceGeneration,
          sourceScope: source,
        };

      const wave = [id, 1, prepared.journal.state.run_id, 'wave-0', [request], source, 'suspended'] as const;
      expect(() => ledger.sync(...wave)).toThrow(/protected engine start/u);
      expect(() => ledger.issueWave(id, 1, prepared.journal.version)).toThrow(/no engine wave/u);
      expect(() =>
        ledger.hostState.beginSessionProducer(ledger, {
          ...input,
          phase: 'start',
          sourceScope: { ...source, digest: 'd'.repeat(64) },
        }),
      ).toThrow(/source scope changed/u);
      expect(() =>
        ledger.hostState.beginSessionProducer(ledger, {
          ...input,
          phase: 'start',
          expectedWork: { ...host.workVersion!, revision: 99 },
        }),
      ).toThrow(/version|compare-and-swap/u);

      const initHandle = ledger.hostState.beginSessionProducer(ledger, { ...input, phase: 'initialize' });

      expect(() => ledger.syncFromSessionProducer({ ...initHandle }, ...wave)).toThrow(/foreign, stale or settled/u);
      expect(() => ledger.syncFromSessionProducer(initHandle, ...wave)).toThrow(/protected engine start/u);
      expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);
      expect(f.store.readHostStateSnapshot(identity)).toEqual(host);
      ledger.hostState.settleSessionProducer(initHandle, prepared.journal.version);
      expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);

      const startHandle = ledger.hostState.beginSessionProducer(ledger, { ...input, phase: 'start' });
      expect(() => ledger.syncFromSessionProducer(startHandle, ...wave)).toThrow(/persisted first engine wave/u);
      expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);
    } finally {
      ledger.close();
    }
  }, 30_000);
});

test('prepared marker survives a partial engine start and denies replay', async () => {
  await withAutomaticWorkAdmissionCase(async ({ createFixture }) => {
    const s = await preparedStartFixture(createFixture),
      { f, ledger, args, prepared, identity } = s,
      source = prepared.journal.state.source_scope,
      original = captureMethod(MastraSessionLedger.prototype, 'syncFromSessionProducer');

    let bridge: MastraSessionBridge | undefined;

    try {
      if (!source) throw new Error('Prepared Journal has no source scope.');

      bridge = await MastraSessionBridge.open(args);
      MastraSessionLedger.prototype.syncFromSessionProducer = function (handle, ...wave) {
        wave[3] = 'different-wave';

        return original.call(this, handle, ...wave);
      };

      await expectRejection(bridge.start(source), /persisted first engine wave/u);
      MastraSessionLedger.prototype.syncFromSessionProducer = original;
      expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);
      const partial = await bridge.snapshot();
      expect(partial?.status).toBe('suspended');
      expect(partial?.step_id).not.toBeNull();
      await expectRejection(bridge.start(source), /pending or unknown/u);
      expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);
    } finally {
      MastraSessionLedger.prototype.syncFromSessionProducer = original;

      if (bridge) await bridge.close();
      ledger.close();
    }
  }, 30_000);
});
