import { expect, spyOn, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { randomUUID } from 'node:crypto';
import { linkSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { runtimeConfigDigest } from '../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  readRetainedUnissuedSessionEngineSnapshot,
  readSessionEngineSnapshot,
} from '../src/orchestration/session-engine-snapshot.ts';
import { parseMastraSessionLedgerState } from '../src/orchestration/mastra-session-ledger-codec.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../src/config/workspace-database-raw.ts';
import { assertWorkspaceDatabaseAdmission } from '../src/config/storage-read-admission.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import {
  exceedSnapshotLimit,
  withFixture,
  correctiveFixture,
  withDatabase,
  persist,
  type FrontierFixture,
} from './helpers/session-engine-frontier-fixture.ts';
import { thrownBy, flattenErrors, inspectStats, traceGates } from './helpers/workspace-close-fixture.ts';

function databasePrototypeMethod<Key extends 'close' | 'exec'>(key: Key): Database[Key] {
  return Database.prototype[key];
}

const validationMessage = 'Session engine: retained original run is not a suspended snapshot';

function read({ binding, work, journal }: FrontierFixture) {
  return readRetainedUnissuedSessionEngineSnapshot(binding, { work, journal });
}

function parsedRead({ binding, work, journal }: FrontierFixture) {
  return readRetainedUnissuedSessionEngineSnapshot(binding, { work, journal: parseMastraSessionLedgerState(journal) });
}

function withObservers(body: (addCleanup: (cleanup: () => void) => void) => void) {
  const cleanup: (() => void)[] = [];
  const failures: unknown[] = [];

  try {
    body((fn) => cleanup.push(fn));
  } catch (error) {
    failures.push(error);
  }

  for (const fn of [...cleanup, retryPendingWorkspaceDatabaseCloses]) {
    try {
      fn();
    } catch (error) {
      failures.push(error);
    }
  }

  if (failures.length === 1) throw failures[0];

  if (failures.length) throw new AggregateError(failures, 'frontier validation and close retry failed');
}

test('retains unknown frontier validation with its admitted source close failure and retries the same owner', () => {
  const started = process.hrtime.bigint();
  withFixture((value) => {
    const { snapshot, databasePath, binding } = value;
    snapshot.status = 'unknown';
    persist(value);
    const validation = thrownBy(() => parsedRead(value));
    expect(validation).toBeInstanceOf(Error);
    expect(validation).toHaveProperty('message', validationMessage);
    const closeError = new Error('injected admitted source close interruption');
    const closeOrder: string[] = [];
    const handles: Partial<Record<'source' | 'gate', Database>> = {};
    withObservers((addCleanup) => {
      const originalExec = databasePrototypeMethod('exec');

      const execSpy = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, sql: string) {
        const statement = sql.trim();

        if (statement === 'BEGIN DEFERRED') handles.gate = this;
        const result = originalExec.call(this, sql);

        if (path.resolve(this.filename) === databasePath && statement === 'PRAGMA busy_timeout=1000') {
          assertWorkspaceDatabaseAdmission(
            this,
            binding.repositoryRoot,
            path.relative(binding.repositoryRoot, databasePath).split(path.sep).join('/'),
            deriveWorkspaceId(binding.config.repository.repository_id, binding.repositoryRoot),
          );
          handles.source = this;
        }

        return result;
      });

      addCleanup(() => execSpy.mockRestore());
      const originalClose = databasePrototypeMethod('close');

      const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
        this: Database,
        force?: boolean,
      ) {
        if (this === handles.source) {
          closeOrder.push('source');

          if (closeOrder.length === 1) throw closeError;
        }

        if (this === handles.gate) closeOrder.push('gate');

        return originalClose.call(this, force);
      });

      addCleanup(() => closeSpy.mockRestore());
      const failure = thrownBy(() => parsedRead(value));
      const { source, gate } = handles;
      expect(source).toBeDefined();

      if (!source || !gate) throw new Error('admitted source or paired gate was not captured');
      expect(failure).toBeInstanceOf(AggregateError);
      const causes = flattenErrors(failure);
      expect(causes.some((error) => error === closeError)).toBe(true);
      expect(causes.some((error) => error instanceof Error && error.message === validationMessage)).toBe(true);
      expect(closeOrder).toEqual(['source']);
      expect(source.query('PRAGMA busy_timeout').get()).toBeDefined();
      expect(gate.inTransaction).toBe(true);
      expect(
        gate
          .query<{ schema: string; workspace_id: string }, []>(
            'SELECT schema,workspace_id FROM storage_admission_meta WHERE id=1',
          )
          .get()?.schema,
      ).toBe('VidaStorageAdmission/v1');
    });

    const { source: admittedSource, gate: pairedGate } = handles;

    if (!admittedSource || !pairedGate) throw new Error('expected admitted handles');

    expect(() => admittedSource.query('PRAGMA busy_timeout').get()).toThrow();
    expect(() => pairedGate.query('SELECT workspace_id FROM storage_admission_meta').get()).toThrow();
    snapshot.status = 'suspended';
    persist(value);
    expect(parsedRead(value).status).toBe('suspended');

    if (process.hrtime.bigint() - started >= 5_000_000_000n)
      throw new Error('frontier validation and close retry exceeded the default five-second deadline');
  });
});

test.each([
  ['identity', 'success'],
  ['identity', 'failure'],
] as const)('post-close %s fence retains the frontier outcome after read %s', (fence, outcome) => {
  const bodyFails = outcome === 'failure';
  const started = process.hrtime.bigint();
  withFixture(
    (value) => {
      const { root, databasePath, snapshot } = value;
      expect(read(value).status).toBe('suspended');

      if (bodyFails) {
        snapshot.status = 'unknown';
        persist(value);
      }

      const beforeBytes = readFileSync(databasePath);

      const closedSources: Database[] = [],
        closedGates: Database[] = [],
        closeOrder: string[] = [];

      let failure: unknown;
      withObservers((addCleanup) => {
        const pairedGates = traceGates(addCleanup, root).handles;
        const originalClose = databasePrototypeMethod('close');

        const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
          this: Database,
          force?: boolean,
        ) {
          const source = path.resolve(this.filename) === databasePath;
          const gate = this === pairedGates[0];
          const result = originalClose.call(this, force);

          if (gate) {
            closedGates.push(this);
            closeOrder.push('gate');
          }

          if (source) {
            closedSources.push(this);
            closeOrder.push('source');

            if (fence === 'identity') {
              renameSync(databasePath, databasePath + '.original');
              writeFileSync(databasePath, beforeBytes, { flag: 'wx' });
            }
          }

          return result;
        });

        addCleanup(() => closeSpy.mockRestore());
        failure = thrownBy(() => read(value));
      });
      expect(closeOrder).toEqual(['source', 'gate']);

      for (const handles of [closedSources, closedGates]) {
        expect(handles).toHaveLength(1);

        for (const handle of handles) expect(() => handle.query('SELECT 1').get()).toThrow();
      }

      const fenceError: unknown = bodyFails && failure instanceof AggregateError ? failure.errors[1] : failure;

      if (bodyFails) {
        expect(failure).toBeInstanceOf(AggregateError);

        if (!(failure instanceof AggregateError))
          throw new Error('frontier validation was lost at its post-close fence');
        expect(failure.errors).toHaveLength(2);
        expect(failure.errors[0]).toHaveProperty('message', validationMessage);
      }

      expect(fenceError).toBeInstanceOf(Error);

      if (!(fenceError instanceof Error)) throw new Error('post-close fence did not reject');
      expect(fenceError.message).toMatch(/database was substituted/u);
    },
    { disposeWhen: () => process.hrtime.bigint() - started < 5_000_000_000n },
  );
});

test('reads a retained unissued developer frontier and verifies the successful old prefix', () => {
  withFixture(
    ({ binding, work, journal, snapshot, frontierRequest, prefixObservation, prefixOutput, databasePath }) => {
      // The current config's storage path is valid even though the protected old config digest differs.
      expect(binding.config.repository.repository_id).toBe(work.binding.repository_id);
      expect(binding.config.control.work_root).toBe('.agent/current-work');
      expect(runtimeConfigDigest(binding.config)).not.toBe(work.binding.config_digest);

      const stored = () =>
        withDatabase(
          databasePath,
          (db) => {
            const row = db
              .query<{ snapshot: string }, []>('SELECT json(snapshot) AS snapshot FROM mastra_workflow_snapshot')
              .get();

            if (!row) throw new Error('retained fixture snapshot is missing');

            return row.snapshot;
          },
          true,
        );

      const before = stored();
      const persistedJournal = parseMastraSessionLedgerState(journal);
      expect(Object.getPrototypeOf(persistedJournal.items[0]!.request)).toBeNull();
      expect(Object.isFrozen(persistedJournal.items[0]!.request)).toBe(true);
      expect(readRetainedUnissuedSessionEngineSnapshot(binding, { work, journal: persistedJournal })).toEqual({
        run_id: work.execution.run_id,
        status: 'suspended',
        step_id: journal.step_id,
        requests: [frontierRequest],
        observations: [prefixObservation],
      });
      expect(stored()).toBe(before);
      expect(snapshot.context['wave-0'].output).toEqual(prefixOutput);
    },
  );
});

function rejectDrift(mutate: (value: FrontierFixture) => void, update: boolean) {
  withFixture((value) => {
    mutate(value);

    if (update || value.snapshot.status !== 'suspended') persist(value);
    expect(() => read(value)).toThrow();
  });
}

test('rejects retained config, scope, run, selection, and successful-prefix drift', () => {
  const mutations: ((value: FrontierFixture) => void)[] = [
    ({ journal }) => {
      journal.items[0]!.request.config_digest = '9'.repeat(64);
    },
    ({ journal }) => {
      journal.source_scope.digest = '9'.repeat(64);
    },
    ({ journal, binding, work }) => {
      const scope = journal.source_scope;
      Object.assign(scope.entries[0]!, { extra: 'reject' });
      scope.digest = canonicalJsonDigest({ schema: scope.schema, entries: scope.entries });
      work.binding.work_source_revision = scope.digest;
      binding.context.scope_digest = scope.digest;
    },
    ({ snapshot }) => Object.assign(snapshot, { runId: 'vida-substituted-run' }),
    ({ snapshot }) => {
      const { input } = snapshot.context;
      input.selection = { ...input.selection, project: 'foreign-project' };
    },
    ({ snapshot }) => {
      snapshot.context['wave-0'].output.observations[0]!.summary = 'changed prefix';
    },
    ({ snapshot }) => Object.assign(snapshot.suspendedPaths, { 'wave-3': [3] }),
  ];

  for (const mutate of mutations) rejectDrift(mutate, true);
});

test('rejects issued and unknown frontier outcomes, and corrective work', () => {
  const mutations: ((value: FrontierFixture) => void)[] = [
    ({ journal }) => {
      journal.items[0]!.issue_id = randomUUID();
    },
    ({ journal, frontierRequest }) => {
      const issueId = randomUUID();
      journal.items[0]!.issue_id = issueId;
      journal.items[0]!.observation = {
        ...journal.completed[0]!.items[0]!.observation!,
        action_id: frontierRequest.action_id,
        issue_id: issueId,
      };
    },
    ({ snapshot }) => {
      snapshot.status = 'unknown';
    },
    ({ journal }) => {
      Object.assign(journal.items[0]!.request, { corrective_execution: { schema: 'CorrectiveExecution/v1' } });
    },
  ];

  for (const mutate of mutations) rejectDrift(mutate, false);
});

test('reads a codec-parsed corrective execution from a configured suspended engine frontier', () => {
  withFixture((value) => {
    const { actions, request, engineRunId, stepId, parsedCorrection, currentBinding, substituteStages } =
      correctiveFixture(value);

    expect(actions).toHaveLength(1);
    expect(Object.getPrototypeOf(parsedCorrection)).toBeNull();
    expect(Object.isFrozen(parsedCorrection)).toBe(true);
    let inspected: ReturnType<typeof readSessionEngineSnapshot> | undefined;
    expect(() => {
      inspected = readSessionEngineSnapshot(currentBinding);
    }).not.toThrow();
    expect(inspected).toEqual({
      run_id: engineRunId,
      status: 'suspended',
      step_id: stepId,
      requests: [request],
      observations: [],
    });

    const check = (correctiveExecution: typeof parsedCorrection) =>
      readSessionEngineSnapshot({ ...currentBinding, correctiveExecution });

    const malformedAuthorization = { ...parsedCorrection };
    Reflect.set(malformedAuthorization, 'authorization', null);

    const cases = [
      [{ ...parsedCorrection, correction_generation: 0 }, /correction_generation/],
      [malformedAuthorization, /authorization/],
      [{ ...parsedCorrection, extra: true }, /unrecognized_keys/],
      [{ ...parsedCorrection, [Symbol('extra')]: true }, 'symbol property at $.correctiveExecution'],
    ] as const;

    for (const [candidate, error] of cases) expect(() => check(candidate)).toThrow(error);

    let generationReads = 0;
    const accessor = { ...parsedCorrection };
    Object.defineProperty(accessor, 'correction_generation', {
      enumerable: true,
      get() {
        generationReads += 1;

        return 1;
      },
    });
    expect(() => check(accessor)).toThrow(
      'non-canonical property descriptor at $.correctiveExecution.correction_generation',
    );
    expect(generationReads).toBe(0);

    for (const field of ['correction_generation', 'sha256'] as const) {
      const inherited = { ...parsedCorrection, authorization: { ...parsedCorrection.authorization } },
        owner = field === 'correction_generation' ? inherited : inherited.authorization,
        previous = Object.getOwnPropertyDescriptor(Object.prototype, field);

      const value: unknown = Object.getOwnPropertyDescriptor(owner, field)?.value;
      let inheritedReads = 0;
      Reflect.deleteProperty(owner, field);
      Object.defineProperty(Object.prototype, field, {
        configurable: true,
        get() {
          inheritedReads += 1;

          return value;
        },
      });

      try {
        const rejection = thrownBy(() => check(inherited));
        expect(inheritedReads).toBe(0);
        expect(rejection).toBeInstanceOf(Error);
        expect(rejection instanceof Error ? rejection.message : rejection).toMatch(new RegExp(field));
      } finally {
        if (previous === undefined) Reflect.deleteProperty(Object.prototype, field);
        else Object.defineProperty(Object.prototype, field, previous);
      }
    }

    substituteStages();
    expect(() => readSessionEngineSnapshot(currentBinding)).toThrow(/configured frontier requests/);
  });
});

test('rejects a substituted database inode and duplicate retained run rows', () => {
  withFixture(({ binding, work, journal, databasePath }) => {
    const alias = databasePath + '.alias';
    linkSync(databasePath, alias);

    try {
      expect(() => readRetainedUnissuedSessionEngineSnapshot(binding, { work, journal })).toThrow(/unsafe/);
    } finally {
      rmSync(alias, { force: true });
    }

    withDatabase(databasePath, (db) =>
      db.exec('INSERT INTO mastra_workflow_snapshot SELECT * FROM mastra_workflow_snapshot'),
    );
    expect(() => readRetainedUnissuedSessionEngineSnapshot(binding, { work, journal })).toThrow(/ambiguous/);
  });
});

test('rejects adjacent large inode identities at the admitted snapshot close fence', () => {
  withFixture((value) => {
    const originalIno = 9_007_199_254_740_992n;
    let matchingStats = 0;
    withObservers((addCleanup) => {
      inspectStats(addCleanup, (file, options, observed) => {
        if (!observed || file !== value.databasePath || !options?.bigint) return observed;
        matchingStats += 1;
        const ino = matchingStats <= 2 ? originalIno : originalIno + 1n;

        return Object.assign(observed, { dev: originalIno, ino });
      });
      expect(() => parsedRead(value)).toThrow(/database was substituted/u);
      expect(matchingStats).toBe(3);
    });
  });
});

test('A1 retained engine census ceiling denies as availability bound, not target absence', () => {
  for (const limit of ['rows', 'bytes'] as const)
    withFixture((value) => {
      const { databasePath, runId } = value;
      expect(read(value).status).toBe('suspended');
      exceedSnapshotLimit(databasePath, limit);
      const failure = thrownBy(() => read(value));
      expect(failure).toBeInstanceOf(Error);

      if (!(failure instanceof Error)) throw failure;
      expect(failure.message).toContain(
        limit === 'bytes'
          ? 'retained unissued engine census bytes exceed bound'
          : 'retained unissued engine census exceeds bound',
      );
      expect(failure.message).not.toContain('identity is missing or ambiguous');

      if (limit === 'rows') {
        withDatabase(databasePath, (db) =>
          db.query('DELETE FROM mastra_workflow_snapshot WHERE run_id=?').run('unrelated-run-255'),
        );
        expect(read(value).status).toBe('suspended');

        const update = "UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id='unrelated-run-0'";

        const replaceUnrelated = (json: string) => withDatabase(databasePath, (db) => db.query(update).run(json));

        replaceUnrelated('null');
        expect(read(value).status).toBe('suspended');
        replaceUnrelated('{');
        expect(() => read(value)).toThrow('retained unissued engine snapshot encoding invalid');
      }

      const row = withDatabase(databasePath, (db) =>
        db
          .query<{ count: number }, [string]>('SELECT count(*) AS count FROM mastra_workflow_snapshot WHERE run_id=?')
          .get(runId),
      );

      expect(row?.count).toBe(1);
    });
});
