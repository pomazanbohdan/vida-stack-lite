import { Database } from 'bun:sqlite';
import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { sessionBridgeDatabaseRelativePath } from '../src/config/project-paths.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { admitLocalSessionWork } from '../src/orchestration/local-work-admission.ts';
import { withAutomaticWorkAdmissionCase } from './helpers/automatic-work-admission-fixture.ts';

test('Host prepares one Journal and repeats the original request without new effects', async () => {
  await withAutomaticWorkAdmissionCase(({ createFixture }) => {
    const f = createFixture(false, true);
    const admission = f.prepare('unprepared-journal', 'fixture:preparation-owner');
    const intakePath = '.agent/work/unprepared-journal/intake.json';

    const intake = {
      schema: 'VidaLocalSessionIntake/v1',
      work_item: admission.workItem,
      native_session_handle: admission.nativeSessionHandle,
    };

    const inputFile = path.join(f.root, intakePath);
    writeFileSync(inputFile, JSON.stringify(intake));

    const { host } = admitLocalSessionWork({ ...admission, intakePath });

    if (!(host.work && host.workVersion && host.ledgerVersion)) throw new Error('Missing fixture admission.');

    const work = host.work;
    const { repository_id, project_ids, integrations_digest } = work.binding;
    const identity = { repository_id, project_ids, integrations_digest, work_id: admission.context.work_id };

    const request = {
      identity,
      intakePath,
      attempt: admission.context.attempt,
      operatorHandle: admission.nativeSessionHandle,
      config: f.config,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
    };

    const engineFile = path.join(f.root, sessionBridgeDatabaseRelativePath(f.config));
    expect(() => f.store.prepareUnpreparedWork(request)).toThrow(/preparation engine unavailable/u);
    expect(existsSync(engineFile)).toBe(false);
    expect(f.store.readWorkSessionJournal(identity)).toBeNull();
    expect(f.store.readHostStateSnapshot(identity)).toEqual(host);
    mkdirSync(path.dirname(engineFile), { recursive: true });

    const db = new Database(engineFile);

    try {
      db.exec('CREATE TABLE mastra_workflow_snapshot (workflow_name TEXT,run_id TEXT,snapshot TEXT)');
    } finally {
      db.close();
    }

    const engine = readFileSync(engineFile);
    const prepared = f.store.prepareUnpreparedWork(request);
    expect(prepared.host).toEqual(host);
    expect(prepared.journal.state).toMatchObject({
      work_id: identity.work_id,
      attempt: request.attempt,
      run_id: work.execution.run_id,
      pre_engine_preparation: true,
      step_id: null,
      items: [],
      completed: [],
    });
    expect(prepared.journal.state.source_scope?.digest).toBe(work.binding.work_source_revision);
    expect(prepared.journal.version).toEqual({ revision: 1, digest: canonicalJsonDigest(prepared.journal.state) });
    expect(f.store.prepareUnpreparedWork(request)).toEqual(prepared);

    function expectUnchanged() {
      expect(f.store.readWorkSessionJournal(identity)).toEqual(prepared.journal);
      expect(f.store.readHostStateSnapshot(identity)).toEqual(host);
      expect(readFileSync(engineFile)).toEqual(engine);
    }

    expectUnchanged();

    for (const [invalid, message] of [
      [{ operatorHandle: 'foreign-owner' }, /original unstarted same-owner intake/u],
      [{ expectedWork: { ...request.expectedWork, revision: 99 } }, /version|compare-and-swap/u],
      [{ expectedLedger: { ...request.expectedLedger, revision: 99 } }, /version|compare-and-swap/u],
      [{ expectedMaintenanceGeneration: 99 }, /maintenance/u],
    ] as const) {
      expect(() => f.store.prepareUnpreparedWork({ ...request, ...invalid })).toThrow(message);
      expectUnchanged();
    }

    writeFileSync(inputFile, JSON.stringify({ ...intake, risk: 'high' }));
    expect(() => f.store.prepareUnpreparedWork(request)).toThrow(/requested intake differs/u);
    expectUnchanged();
  });
});
