import { test, expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { runReconcileArtifacts } from '../bin/reconcile-artifacts.ts';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { openConfiguredMastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.ts';
import * as workspaceDatabaseCli from '../bin/workspace-database-cli.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { expectRejection, rejectionReason } from './helpers/expect-rejection.ts';
import { withFixture, type Fixture } from './helpers/reconcile-readonly-fixture.ts';
import { isFunctionValue, isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';

const malformed = 'vida repair artifacts: read-only dispatch plan is not exact canonical JSON';
const planSchema = z.looseObject({ digest: z.string().regex(/^[a-f0-9]{64}$/) });
const rowSchema = z.object({ payload: z.string(), digest: z.string() });

type Ledger = ReturnType<typeof openConfiguredMastraSessionLedger>;

type PlanRow = z.infer<typeof rowSchema>;

const generation = 'WHERE workspace_id=? AND work_id=? AND attempt=? AND logical_action_id=? AND generation=1';

function withDatabase<T>(value: Fixture, run: (db: Database) => T, readonly = true) {
  const db = new Database(value.databasePath, { readonly });

  try {
    return run(db);
  } finally {
    db.close();
  }
}

function withLedger<T>(value: Fixture, run: (ledger: Ledger) => T) {
  const ledger = openConfiguredMastraSessionLedger(value.root);

  try {
    return run(ledger);
  } finally {
    ledger.close();
  }
}

function snapshot(database: Database) {
  const tables = new Set(
    database
      .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((row) => row.name),
  );

  return [
    'agent_host_state',
    'agent_host_mastra_session_ledger',
    'agent_host_readonly_dispatch_repair',
    'agent_host_readonly_dispatch_outcome',
  ].map((table) => ({
    table,
    rows: tables.has(table) ? database.query('SELECT * FROM ' + table).all() : null,
  }));
}

function savedPlan(value: Fixture) {
  return withDatabase(value, (db) =>
    rowSchema.parse(
      db
        .query('SELECT payload,digest FROM agent_host_readonly_dispatch_repair ' + generation)
        .get(value.workspaceId, value.workId, value.attempt, value.actionId),
    ),
  );
}

function replacePlan(value: Fixture, row: PlanRow, capture = false) {
  return withDatabase(
    value,
    (db) => {
      const result = db
        .query('UPDATE agent_host_readonly_dispatch_repair SET payload=?,digest=? ' + generation)
        .run(row.payload, row.digest, value.workspaceId, value.workId, value.attempt, value.actionId);

      expect(result.changes).toBe(1);

      return capture ? snapshot(db) : undefined;
    },
    false,
  );
}

async function writePlan(value: Fixture) {
  const planned = await runReconcileArtifacts(value.args('plan'));
  expect(planned).toMatchObject({
    status: 'planned',
    repair_id: 'fixture-dispatch',
    old_issue_outcome: 'unknown',
    new_dispatch_generation: 1,
  });

  return planned;
}

async function prepare(value: Fixture) {
  await writePlan(value);
  const applied = await runReconcileArtifacts(value.args('apply'));
  expect(applied).toMatchObject({ status: 'prepared', old_issue_outcome: 'unknown' });

  return applied;
}

test('sole public reconcile CLI plans and applies one paused read-only dispatch intent', async () =>
  withFixture(async (value) => {
    const inspected = await runReconcileArtifacts(value.args('inspect'));
    expect(fs.existsSync(value.planPath)).toBe(false);
    const planned = await writePlan(value);
    const { digest, ...body } = planSchema.parse(JSON.parse(fs.readFileSync(value.planPath, 'utf8')));
    expect(body.schema).toBe('VidaReadOnlyDispatchRepairPlan/v2');
    expect(body.maintenance_generation).toBe(0);
    expect(canonicalJsonDigest(body)).toBe(digest);

    const receipt = {
      repair_id: 'fixture-dispatch',
      plan_digest: digest,
      old_issue_outcome: 'unknown',
      new_dispatch_generation: 1,
    };

    expect(inspected).toEqual({ ...receipt, status: 'repairable_current_v1' });
    expect(planned).toEqual({ ...receipt, status: 'planned' });
    const applied = await runReconcileArtifacts(value.args('apply'));
    expect(applied).toEqual({ ...receipt, status: 'prepared' });
    const before = withDatabase(value, snapshot);
    expect(await runReconcileArtifacts(value.args('resume'))).toEqual(applied);
    withDatabase(value, (db) => {
      expect(snapshot(db)).toEqual(before);
      expect(db.query('SELECT COUNT(*) AS count FROM agent_host_readonly_dispatch_repair').get()).toEqual({ count: 1 });
      const row = db.query<{ payload: string }, []>('SELECT payload FROM agent_host_mastra_session_ledger').get();

      if (!row) throw new Error('Missing session ledger');

      const ledger = z
        .object({ items: z.array(z.object({ issue_id: z.string(), observation: z.unknown() })) })
        .parse(JSON.parse(row.payload));

      expect(ledger.items[1]).toEqual({ issue_id: value.issueId, observation: null });
    });
  }));

test('public read-only dispatch CLI rejects a missing required option without changing persisted state', async () =>
  withFixture(async (value) => {
    const args = value.args('inspect');
    const index = args.indexOf('--projects');

    if (index < 0) throw new Error('read-only dispatch fixture projects option is missing');
    args.splice(index, 2);
    const before = withDatabase(value, snapshot);
    await expectRejection(
      runReconcileArtifacts(args),
      'vida repair artifacts: read-only dispatch has missing or unexpected arguments',
    );
    expect(withDatabase(value, snapshot)).toEqual(before);
    expect(fs.existsSync(value.planPath)).toBe(false);
  }));

test('public read-only dispatch CLI rejects malformed generations without changing persisted state', async () =>
  withFixture(async (value) => {
    await writePlan(value);
    const original = fs.readFileSync(value.planPath);
    const plan: unknown = JSON.parse(original.toString('utf8'));

    if (!isRecord(plan)) throw new Error('Missing read-only dispatch plan');
    const before = withDatabase(value, snapshot);

    const invalid = [
      null,
      { ...plan, prior_activation: { use: {}, plan: {} } },
      ...[-1, 0.5, '0', null, Number.MAX_SAFE_INTEGER + 1].map((maintenance_generation) => ({
        ...plan,
        maintenance_generation,
      })),
    ];

    for (const candidate of invalid) {
      const bytes = JSON.stringify(candidate, null, 2) + '\n';
      fs.writeFileSync(value.planPath, bytes);
      const failure = await rejectionReason(runReconcileArtifacts(value.args('apply')));
      expect(failure).toBeInstanceOf(Error);
      expect(failure).toHaveProperty('message', malformed);
      expect(withDatabase(value, snapshot)).toEqual(before);
      expect(fs.readFileSync(value.planPath, 'utf8')).toBe(bytes);
    }

    fs.writeFileSync(value.planPath, original);
    expect(await runReconcileArtifacts(value.args('apply'))).toMatchObject({ status: 'prepared' });
  }));

function activate(value: Fixture) {
  const { workId, attempt, actionId, issueId } = value;

  const { before, changed } = withLedger(value, (ledger) => {
    const prior = ledger.resume(workId, attempt);

    if (!prior) throw new Error('Missing pre-replacement session');
    expect(prior.resume_status).toBe('issued_outcome_uncertain');

    return {
      before: prior.version,
      changed: ledger.activateReadOnlyReplacement(workId, attempt, prior.version, actionId),
    };
  });

  const { dispatch, snapshot: current } = changed;
  expect(dispatch.logical_action_id).toBe(actionId);
  expect(dispatch.dispatch_action_id).not.toBe(actionId);
  expect(dispatch.prior_issue_id).toBe(issueId);
  expect(dispatch.issue_id).not.toBe(issueId);
  expect(current.state.items.find((item) => item.request.action_id === actionId)?.issue_id).toBe(dispatch.issue_id);
  const scope = current.state.source_scope;

  if (!scope) throw new Error('Missing replacement source scope');
  withLedger(value, (ledger) => {
    expect(ledger.replacementDispatch(workId, attempt, actionId)).toEqual(dispatch);
    expect(() => ledger.activateReadOnlyReplacement(workId, attempt, before, actionId)).toThrow(
      /CAS version|already activated/,
    );
    const report: unknown = ledger.report.bind(ledger);
    const call = z.custom<(...args: unknown[]) => void>(isFunctionValue).parse(report);
    expect(() =>
      call(workId, attempt, current.version, { action_id: actionId, issue_id: issueId, host_attempt_id: undefined }),
    ).toThrow(/matching open issuance/);
    expect(ledger.resume(workId, attempt)?.version).toEqual(current.version);
  });

  return { dispatch, version: current.version, scope };
}

function rejectCorruptPlans(
  value: Fixture,
  version: ReturnType<typeof activate>['version'],
  submit: (ledger: Ledger) => void,
) {
  const original = savedPlan(value);
  const plan = planSchema.parse(JSON.parse(original.payload));

  for (const corruption of [
    { ...original, payload: canonicalJson({ ...plan, status: 'corrupt' }) },
    { ...original, payload: canonicalJson({ ...plan, repair_id: 'tampered-plan' }) },
    { ...original, digest: 'f'.repeat(64) },
  ]) {
    const before = replacePlan(value, corruption, true);

    if (!before) throw new Error('Missing pre-report storage snapshot');
    withLedger(value, (ledger) => {
      expect(() => submit(ledger)).toThrow('read-only dispatch repair plan is invalid');
      expect(ledger.resume(value.workId, value.attempt)?.version).toEqual(version);
    });
    expect(withDatabase(value, snapshot)).toEqual(before);
  }

  replacePlan(value, original);
}

test(
  'successor consumer atomically switches issue generation and rejects a late old report',
  async () =>
    withFixture(
      async (value) => {
        await prepare(value);
        const { dispatch, version, scope } = activate(value);
        const summary = 'Replacement code research completed for the same scoped request.';

        const report = {
          schema: 'VidaSessionObservation/v1',
          action_id: dispatch.dispatch_action_id,
          issue_id: dispatch.issue_id,
          agent_id: 'code-researcher',
          tool_call_ref: 'collaboration.spawn_agent:/root/replacement#action=new',
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: ['.agent/work/replacement-research.md'],
        } satisfies Parameters<Ledger['reportReadOnlyReplacement']>[3];

        const submit = (ledger: Ledger) =>
          ledger.reportReadOnlyReplacement(value.workId, value.attempt, version, report, scope);

        rejectCorruptPlans(value, version, submit);
        withLedger(value, (ledger) => {
          const observed = submit(ledger);
          expect(observed.state.items.find((item) => item.request.action_id === value.actionId)?.observation).toEqual({
            ...report,
            action_id: value.actionId,
          });
          expect(observed.resume_status).toBe('ready_to_resume');
          expect(() => submit(ledger)).toThrow(/CAS version/);
        });
        withDatabase(value, (db) => {
          const rows = db
            .query<{ payload: string }, []>('SELECT payload FROM agent_host_readonly_dispatch_outcome')
            .all();

          expect(rows).toHaveLength(1);
          const row = rows[0];

          if (!row) throw new Error('Missing persisted outcome');
          expect(JSON.parse(row.payload)).toHaveProperty('raw_observation', report);
        });
      },
      { bindRuntime: true },
    ),
  8000,
);

test('persisted v1 read-only dispatch plans remain readable', async () =>
  withFixture(
    async (value) => {
      await prepare(value);
      const body = planSchema.parse(JSON.parse(savedPlan(value).payload));

      const legacy = Object.fromEntries(
        Object.entries({ ...body, schema: 'VidaReadOnlyDispatchRepairPlan/v1' }).filter(
          ([key]) => key !== 'maintenance_generation' && key !== 'digest',
        ),
      );

      const digest = canonicalJsonDigest(legacy);
      replacePlan(value, { payload: canonicalJson({ ...legacy, digest }), digest });

      const prepared = withLedger(value, (ledger) =>
        ledger.preparedReadOnlyReplacement(value.workId, value.attempt, value.actionId),
      );

      expect(digest).toMatch(/^[a-f0-9]{64}$/);
      expect(prepared).toEqual({ native_session_handle: 'fixture-original-native-session', plan_digest: digest });
    },
    { bindRuntime: true },
  ));

async function withCleanup(run: () => Promise<void>, cleanups: (() => void)[]) {
  let failed: { error: unknown } | undefined;

  try {
    await run();
  } catch (error) {
    failed = { error };
  }

  completeOwnedCleanup(
    cleanups.map((cleanup) => () => {
      cleanup();
    }),
    failed,
  );

  if (failed) throw failed.error;
}

test('public read-only dispatch CLI preserves a body failure when admitted database close also fails', async () =>
  withFixture(async (value) => {
    await writePlan(value);
    fs.writeFileSync(value.planPath, '{}\n');
    let source: Database | undefined;
    let attempts = 0;
    const closeError = new Error('injected read-only dispatch source close interruption');
    const originalOpen = workspaceDatabaseCli.openCliWorkspaceDatabase.bind(workspaceDatabaseCli);

    const originalClose = z
      .custom<Database['close']>(isFunctionValue)
      .parse(Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value);

    const openSpy = spyOn(workspaceDatabaseCli, 'openCliWorkspaceDatabase').mockImplementation((...args) => {
      source = originalOpen(...args);

      return source;
    });

    const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, force?: boolean) {
      if (this === source) {
        attempts++;
        throw closeError;
      }

      originalClose.call(this, force);
    });

    await withCleanup(async () => {
      const failure = await rejectionReason(runReconcileArtifacts(value.args('apply')));

      if (!(failure instanceof AggregateError)) throw new Error('Body and close failures were not aggregated');
      expect(failure.errors).toHaveLength(2);
      const failures: readonly unknown[] = failure.errors;
      const [body, close] = failures;
      expect(body).toBeInstanceOf(Error);
      expect(body).toMatchObject({ message: malformed });

      if (!(close instanceof AggregateError)) throw new Error('Admitted close failure was not retained');
      expect(close.errors).toHaveLength(1);
      expect(close.errors[0]).toBe(closeError);
      expect(attempts).toBe(1);

      if (!source) throw new Error('Missing admitted handle');
      expect(source.query<{ value: number }, []>('SELECT 1 AS value').get()).toEqual({ value: 1 });
    }, [
      () => closeSpy.mockRestore(),
      () => openSpy.mockRestore(),
      () => {
        if (source && attempts > 0) closeWorkspaceDatabaseWithAdmission(source);
      },
    ]);
  }));

test.each(['error', 'undefined'] as const)(
  'public read-only dispatch planning preserves body and descriptor-close failures (%s)',
  async (failureKind) =>
    withFixture(
      async (value) => {
        const writeError =
          failureKind === 'error' ? new Error('injected read-only dispatch plan write interruption') : undefined;

        const closeError = new Error('injected read-only dispatch plan descriptor close interruption');
        const events: string[] = [];
        const { openSync, writeFileSync, closeSync } = fs;
        let descriptor: number | undefined;
        let flags: number | string | undefined;

        const openSpy = spyOn(fs, 'openSync').mockImplementation((...args: Parameters<typeof fs.openSync>) => {
          const fd = openSync(...args);

          if (isStringValue(args[0]) && path.resolve(args[0]) === value.planPath) {
            descriptor = fd;
            flags = args[1];
            events.push('open');
          }

          return fd;
        });

        const writeSpy = spyOn(fs, 'writeFileSync').mockImplementation(
          (...args: Parameters<typeof fs.writeFileSync>) => {
            if (isNumberValue(args[0]) && args[0] === descriptor) {
              events.push('write');
              throw writeError;
            }

            return writeFileSync(...args);
          },
        );

        const closeSpy = spyOn(fs, 'closeSync').mockImplementation((...args: Parameters<typeof fs.closeSync>) => {
          closeSync(...args);

          if (isNumberValue(args[0]) && args[0] === descriptor) {
            events.push('close');
            throw closeError;
          }
        });

        await withCleanup(async () => {
          const failure = await rejectionReason(runReconcileArtifacts(value.args('plan')));

          if (!(failure instanceof AggregateError))
            throw new Error('Plan write and close failures were not aggregated');
          expect(failure.errors).toHaveLength(2);
          expect(failure.errors[0]).toBe(writeError);
          expect(failure.errors[1]).toBe(closeError);

          if (descriptor === undefined || !isNumberValue(flags)) throw new Error('Missing exclusive plan descriptor');
          const fd = descriptor;
          expect(flags & fs.constants.O_EXCL).toBe(fs.constants.O_EXCL);
          expect(events).toEqual(['open', 'write', 'close']);
          expect(fs.readFileSync(value.planPath)).toEqual(Buffer.alloc(0));
          expect(fs.existsSync(value.root)).toBe(true);
          expect(() => fs.fstatSync(fd)).toThrow();
        }, [() => closeSpy.mockRestore(), () => writeSpy.mockRestore(), () => openSpy.mockRestore()]);
      },
      { retain: true },
    ),
);
