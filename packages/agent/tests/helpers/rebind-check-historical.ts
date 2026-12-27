import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync, rmSync, renameSync } from 'node:fs';
import path from 'node:path';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type WorkState } from '../../src/host-state.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import {
  approveProfilePlan,
  checkedFixtureWork,
  checkedSqliteInteger,
  checkedString,
  databaseState,
  expectMissingFixtureContextRead,
  firstJournalItem,
  fixture,
  fixtureContextPath,
  historicalFixture,
  invokeConfiguredContextFixture,
  json,
  parseFixtureJson,
  querySqliteRow,
  readSessionLedgerSqlRow,
  requiredCliObject,
  requiredRuntimeAgentProfile,
  requiredRuntimeWorkflow,
  run,
  seedReadonlyUnknown,
  seedState,
  withDatabase,
} from './runtime-config-rebind-fixture.ts';
import type { FixtureJournal, HostStateRowIdPayload } from './runtime-config-rebind-fixture.ts';
import {
  configuredRoute,
  expectPopulatedContext,
  captureHistoricalFiles,
  omitFixtureContext,
  reviewReservations,
  executorDeltaError,
  captureRecoveryEngine,
  expectHostUnchanged,
} from './rebind-check-recovery.ts';
import { applyProfilePlan, expectProfilePlanRefusal } from './rebind-check-profile.ts';

const rejectFileDrift = async (route: string, kind: string, drift: string) => {
  const historical = configuredRoute(route);

  const { f, state } = historical,
    configuredContexts = historical.configuredContexts;

  if (!configuredContexts) throw Error('Configured context fixture data is missing');
  expectPopulatedContext(configuredContexts, false);
  const relative = kind === 'local source' ? fixtureContextPath : '.codex/skills/historical-review/SKILL.md';
  const absolute = path.join(f.root, relative);

  if (drift === 'changed')
    f.put(relative, readFileSync(absolute, 'utf8') + '\nChanged after original request construction.\n');
  else rmSync(absolute);

  const before = databaseState(f);
  const assertFilesUnchanged = captureHistoricalFiles(f.root, state);

  const invoke = () => invokeConfiguredContextFixture(historical);

  if (drift === 'missing' && kind === 'local source') {
    let missingReferenceFailure;

    try {
      await invoke();
    } catch (error) {
      missingReferenceFailure = error;
    }

    expectMissingFixtureContextRead(missingReferenceFailure, `required reference ${fixtureContextPath}`, absolute);
  } else {
    const expected =
      drift === 'changed'
        ? /historical original configured requests differ/
        : /configured context \.codex\/skills\/historical-review\/SKILL\.md/;

    await Promise.resolve(expect(invoke()).rejects.toThrow(expected));
  }

  expect(databaseState(f)).toEqual(before);
  assertFilesUnchanged();
};

const rejectConfigDrift = async (route: string, drift: string) => {
  const subject = configuredRoute(route);
  const { f, state } = subject;

  if ('input' in subject) f.put('.tmp/recovery-input.json', json(subject.input));

  const changedConfig =
    drift === 'context-source selection'
      ? omitFixtureContext(f.target)
      : f.target.replace(
          /(^    executor:\r?\n      model: gpt-6-luna\r?\n      reasoning: max\r?\n      execution_mode: )standard/m,
          '$1fast',
        );

  expect(changedConfig).not.toBe(f.target);
  f.put('agent-runtime.config.v1.yaml', changedConfig);
  const current = loadRuntimeConfig(f.root);

  if (drift === 'context-source selection')
    expect(
      requiredRuntimeWorkflow(current, 'task_execution').stages.find((stage) => stage.id === 'synthesize_task')
        ?.context_source_ids,
    ).toEqual(['project-context']);
  else expect(requiredRuntimeAgentProfile(current, 'executor').execution_mode).toBe('fast');

  const intakePath = `.agent/work/${state.work_id}/intake.json`,
    before = databaseState(f),
    assertFilesUnchanged = captureHistoricalFiles(
      f.root,
      state,
      'release.json',
      intakePath,
      ...(route === 'review prepare' ? ['.tmp/recovery-input.json'] : []),
    );

  expect(reviewReservations(before)).toHaveLength(0);
  const invoke = () => invokeConfiguredContextFixture(subject);
  await Promise.resolve(expect(invoke()).rejects.toThrow(executorDeltaError));
  const after = databaseState(f);
  expect(after).toEqual(before);
  expect(reviewReservations(after)).toHaveLength(0);
  assertFilesUnchanged();
};

const denyWriterDrift = async (change: string) => {
  const { f, args, state } = historicalFixture('settled_writer_failed_validators');
  const values = args('inspect');

  if (change === 'wrong owner') values[values.indexOf('--native-session-handle') + 1] = 'foreign';

  if (change === 'wrong baseline') f.put('baseline.yaml', f.target);

  if (change === 'changed rights')
    f.put('agent-runtime.config.v1.yaml', f.target.replace('tools_policy: validator', 'tools_policy: developer'));

  if (change === 'missing engine')
    withDatabase(f, () => {
      const engine = new Database(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'), { strict: true });

      try {
        engine.exec('DELETE FROM mastra_workflow_snapshot');
      } finally {
        engine.close();
      }
    });

  if (change === 'extra action')
    withDatabase(f, (db) => {
      const row = readSessionLedgerSqlRow(db, 'SELECT * FROM agent_host_mastra_session_ledger'),
        persisted = parseFixtureJson(checkedString(row.payload, 'persisted session ledger payload')),
        changed: FixtureJournal = {
          ...state,
          items: [...state.items, structuredClone(firstJournalItem(state))],
        };

      expect(persisted).toEqual(state);
      db.query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=?').run(
        json(changed),
        canonicalJsonDigest(changed),
      );
    });

  if (change === 'missing preimage')
    renameSync(path.join(f.root, 'original-scope.json'), path.join(f.root, 'retained.json'));

  if (change === 'envelope preimage')
    f.put(
      'original-scope.json',
      json({ stdout: readFileSync(path.join(f.root, 'original-scope.json'), 'utf8'), exit_code: 0 }),
    );

  if (change === 'foreign preimage')
    f.put(
      'original-scope.json',
      json(snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), ['AGENT.sidecar.md'])),
    );

  if (change === 'source drift') f.put('.githooks/pre-commit', 'Concurrent source drift');

  const before = databaseState(f),
    receipt = readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json'));

  await Promise.resolve(expect(run(values)).rejects.toThrow());
  expect(databaseState(f)).toEqual(before);
  expect(readFileSync(path.join(f.root, '.agent/runtime-initialization.v1.json')).equals(receipt)).toBe(true);
};

const denyHistoricalDrift = async (change: string) => {
  const { f, args, state } = historicalFixture('settled_writer_failed_validators');
  const inspected = await run(args('inspect'));
  f.put('release.json', json(inspected.request));

  if (change === 'preimage')
    f.put('original-scope.json', readFileSync(path.join(f.root, 'original-scope.json'), 'utf8') + '\n');
  else if (change === 'journal')
    withDatabase(f, (db) => {
      const row = readSessionLedgerSqlRow(db, 'SELECT * FROM agent_host_mastra_session_ledger'),
        persisted = parseFixtureJson(checkedString(row.payload, 'persisted session ledger payload')),
        first = firstJournalItem(state),
        observation = first.observation;

      expect(persisted).toEqual(state);

      if (!observation) throw Error('Fixture journal action has no observation to mutate');

      const changed: FixtureJournal = {
        ...state,
        items: state.items.map((item) =>
          item.request.action_id === first.request.action_id
            ? {
                ...item,
                observation: {
                  ...observation,
                  evidence_refs: [...observation.evidence_refs, 'fixture:later-evidence'],
                },
              }
            : item,
        ),
      };

      db.query('UPDATE agent_host_mastra_session_ledger SET revision=revision+1,payload=?,digest=?').run(
        json(changed),
        canonicalJsonDigest(changed),
      );
    });
  else {
    // Host fixture state cannot acquire maintenance while the historical owner is active.
    const changed = structuredClone(requiredCliObject(inspected, 'request', 'historical owner request'));

    const inspection = requiredCliObject(changed, 'inspection', 'historical owner inspection'),
      generation = checkedSqliteInteger(
        inspection.expectedMaintenanceGeneration,
        'historical expected maintenance generation',
      );

    inspection.expectedMaintenanceGeneration = generation + 1;
    changed.inspection = inspection;
    f.put('release.json', json(changed));
  }

  const before = databaseState(f);
  await Promise.resolve(expect(run(args('apply'))).rejects.toThrow(/changed/));
  expect(databaseState(f)).toEqual(before);
};

const blockPreparation = async () => {
  const f = fixture({ sourceMode: 'historical' });
  f.put('baseline.yaml', f.oldYaml);
  const { identity } = seedState(f, { lease: true });
  f.put('agent-runtime.config.v1.yaml', f.target);
  f.put(
    'release.json',
    json({
      schema: 'HistoricalOwnerReleaseRequest/v1',
      identity,
      attempt: 1,
      userRequestPointer: 'fixture:inert',
      requestIntent: 'next_work',
      predicate: 'completed_readonly',
    }),
  );

  const args = [
    '--release-historical-owner',
    'true',
    '--mode',
    'inspect',
    '--project-root',
    f.root,
    '--native-session-handle',
    'fixture-thread',
    '--baseline-config',
    'baseline.yaml',
    '--request',
    'release.json',
  ];

  const before = databaseState(f);
  await Promise.resolve(expect(run(args)).rejects.toThrow(/inert release is unsupported/));

  for (const flag of [
    '--issue-wave',
    '--report',
    '--capture-stopped-source',
    '--retire-interrupted-source-owner',
    '--release-completed-readonly',
  ])
    await Promise.resolve(expect(run([...args, flag, 'true'])).rejects.toThrow());
  expect(databaseState(f)).toEqual(before);
};

const preserveUnknowns = async () => {
  const f = fixture();
  seedReadonlyUnknown(f);

  const before = databaseState(f),
    expectEngineUnchanged = captureRecoveryEngine(f.root);

  const approval = await approveProfilePlan(f.root);
  expect(databaseState(f)).toEqual(before);

  const applied = await applyProfilePlan(f.root, approval, 'profile rebind');

  expect(applied.status).toBe('applied');
  const after = databaseState(f);
  expectHostUnchanged(before, after);
  expectEngineUnchanged();
};

const denyOwnerBinding = async () => {
  const f = fixture();
  seedReadonlyUnknown(f);
  withDatabase(f, (db) => {
    const row = querySqliteRow<HostStateRowIdPayload>(
        db,
        "SELECT rowid,payload FROM agent_host_state WHERE kind='work'",
        'fixture work',
      ),
      work = checkedFixtureWork(parseFixtureJson(row.payload), f),
      changedWork: WorkState = {
        ...work,
        binding: {
          ...work.binding,
          integrations_digest: canonicalJsonDigest({ fixture: 'foreign project integrations' }),
        },
      };

    db.query('UPDATE agent_host_state SET payload=?,digest=? WHERE rowid=?').run(
      json(changedWork),
      canonicalJsonDigest(changedWork),
      row.rowid,
    );
  });
  const before = databaseState(f);
  await expectProfilePlanRefusal(f.root, 'readonly owner project integration binding differs');
  expect(databaseState(f)).toEqual(before);
};

export {
  rejectFileDrift,
  rejectConfigDrift,
  denyWriterDrift,
  denyHistoricalDrift,
  blockPreparation,
  preserveUnknowns,
  denyOwnerBinding,
};
