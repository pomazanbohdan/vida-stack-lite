import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { canonicalJson } from '../src/contracts/public-ingress.ts';
import { selectLinkedPausedLocalOwner } from '../src/orchestration/resume-paused-local-work.ts';
import { expectRejection } from './helpers/expect-rejection.ts';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { installLedgerRolloverSchemaOnCopy } from '../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { acquireRolloverFence, rolloverStore } from './helpers/ledger-rollover-fixture.ts';
import {
  approveProfilePlan,
  checkedCliObject,
  configureProfile,
  databaseState,
  historicalFixture,
  json,
  profileEffectArgs,
  profilePlanArgs,
  registerRuntimeConfigFixtureCleanup,
  run,
  seedHistoricalResearchLineage,
} from './helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

test('archived readonly bookkeeping keeps the pending issue UNKNOWN through profile rebind and replay', async () => {
  const { f, request, args, state } = historicalFixture('readonly_bookkeeping');
  seedHistoricalResearchLineage(f, request, state, { pendingIndex: 1 });
  const inspected = await run(args('inspect'));
  f.put('release.json', json(inspected.request));
  await run(args('apply'));
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  f.put('proposed.yaml', f.target);
  const db = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    const store = rolloverStore(db, request.identity.project_ids);
    const host = store.readHostStateSnapshot(request.identity);
    const receipt = acquireRolloverFence(store, 'bookkeeping-first', request.identity.project_ids);
    store.commitLedgerRollover(receipt, host.ledgerVersion!);
    await store.releaseMaintenanceFence(receipt);
    const { host: current, journal } = store.readWorkSessionSnapshot(request.identity, 1);
    expect(current.ledger?.tickets).toEqual([]);

    if (!current.work || !current.ledger || !current.workVersion || !journal) throw Error('missing archived fixture');

    const point = {
      identity: { ...request.identity, project_ids: [...request.identity.project_ids] },
      attempt: 1,
      run_id: journal.state.run_id,
      work_version: current.workVersion,
      journal_version: journal.version,
    };

    expect(() => store.readPausedReleaseArchive(point)).toThrow(/bookkeeping cannot resume/);
    const archive = store.readReadonlyBookkeepingArchive(point);

    if (!archive) throw Error('missing bookkeeping archive');
    const { locator } = archive;

    const relabelled = canonicalJson({
      ...point,
      schema: 'PausedReleaseArchiveLocator/v1',
      ticket_id: locator.ticket_id,
      claim_id: locator.claim_id,
      release_operation_id: locator.release_operation_id,
      operation_id: locator.operation_id,
      archive: locator.archive,
    });

    const update = db.query('UPDATE agent_host_ledger_archive_locator SET kind=?,payload=?,digest=?');
    update.run('paused_release', relabelled, sha256Hex(relabelled));
    const generic = store.readPausedReleaseArchive(point);

    const work = current.work,
      ledger = current.ledger;

    const owner = {
      identity: request.identity,
      nativeSessionHandle: locator.lease_thread_id,
      sourceDigest: work.binding.work_source_revision,
    };

    expect(() => selectLinkedPausedLocalOwner(work, ledger, owner, generic, journal.state)).toThrow(
      /pending research cannot resume/,
    );
    const frozen = databaseState(f);
    await expectRejection(
      configureProfile(profilePlanArgs(f.root, 'proposed.yaml')),
      /readonly bookkeeping locator required/,
    );
    expect(databaseState(f)).toEqual(frozen);
    const original = canonicalJson(locator);
    update.run('readonly_bookkeeping', original, sha256Hex(original));
  } finally {
    db.close();
  }

  const before = databaseState(f);
  const engine = path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite');
  const engineBefore = readFileSync(engine);
  const approval = await approveProfilePlan(f.root);
  expect(databaseState(f)).toEqual(before);

  const applied = checkedCliObject(
    await configureProfile(profileEffectArgs(f.root, 'apply', approval)),
    'archived rebind',
  );

  expect(applied.status).toBe('applied');
  expect(await configureProfile(profileEffectArgs(f.root, 'resume', approval))).toEqual(applied);
  const after = databaseState(f);
  expect(after.agent_host_state).toEqual(before.agent_host_state);
  expect(after.agent_host_mastra_session_ledger).toEqual(before.agent_host_mastra_session_ledger);
  expect(readFileSync(engine)).toEqual(engineBefore);
}, 60000);
