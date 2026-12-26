import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { readFileSync, unlinkSync } from 'node:fs';
import { runtimeConfigDigest } from '../../src/index.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type QuerySpyHandle, requireFixtureWorkState } from './run-entrypoint-shared.ts';
import { requireRecord } from './run-entrypoint-test-support.ts';
import type { Recovery } from './run-entrypoint-unprepared-recovery-fixture.ts';
import { sessionBridgeRunId } from '../../src/orchestration/mastra-session-bridge.ts';

export function observeDatabaseQuery(database: Database, observe: (sql: string) => void): QuerySpyHandle {
  const actualQuery: typeof database.query = database.query.bind(database);

  const observedQuery: typeof database.query = (sql) => {
    observe(sql);

    return actualQuery(sql);
  };

  return spyOn(database, 'query').mockImplementation(observedQuery);
}

function snapshot(f: Recovery, workId: string, attempt: number, runId: string | null, status: string) {
  const state = {
    work_id: workId,
    attempt,
    workflow_id: 'task_execution',
    scope_digest: f.context.scope_digest,
    config_digest: runtimeConfigDigest(f.config),
    selection: {
      team: 'default-development',
      kind: 'task',
      intent: 'task_execution',
      project: 'project',
      risk_flags: [],
      labels: [],
    },
    observations: [],
  };

  return JSON.stringify({ runId, status, context: { input: state } });
}

export function custody(f: Recovery, fault: string) {
  if (fault === 'missing') unlinkSync(f.engineFile);
  else if (fault === 'journal') {
    const retained = {
      schema: 'MastraSessionLedger/v1',
      workspace_id: f.workspace,
      work_id: f.identity.work_id,
      attempt: 1,
      run_id: requireFixtureWorkState(f.store, f.identity).execution.run_id,
      step_id: null,
      items: [],
      completed: [],
    };

    f.db
      .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
      .run(f.workspace, f.identity.work_id, 1, 1, JSON.stringify(retained), canonicalJsonDigest(retained));
  } else if (fault === 'correction') {
    f.db.exec(
      'CREATE TABLE agent_host_corrective_recovery (workspace_id TEXT,work_id TEXT,attempt INTEGER,generation INTEGER,payload TEXT,digest TEXT)',
    );
    f.db
      .query('INSERT INTO agent_host_corrective_recovery VALUES(?,?,?,?,?,?)')
      .run(f.workspace, f.identity.work_id, 1, 1, '{}', 'a'.repeat(64));
  } else {
    const engine = new Database(f.engineFile),
      runId =
        fault === 'base' ? requireFixtureWorkState(f.store, f.identity).execution.run_id : 'unknown-corrective-alias';

    try {
      engine
        .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,?)')
        .run(
          'task_execution',
          runId,
          fault === 'malformed' ? '{}' : snapshot(f, f.identity.work_id, 1, runId, 'suspended'),
        );
    } finally {
      engine.close();
    }
  }

  const before = f.observed();
  expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow();
  expect(f.observed()).toEqual(before);
}

export function binary(f: Recovery, fault: string) {
  const workId = fault === 'same-work' ? f.identity.work_id : 'unrelated-work';
  const attempt = fault === 'same-work' ? 2 : 1;

  const runId =
    fault === 'same-run'
      ? requireFixtureWorkState(f.store, f.identity).execution.run_id
      : sessionBridgeRunId(f.workspace, { ...f.context, work_id: workId, attempt }, 'task_execution');

  if (fault === 'same-work') expect(runId).not.toBe(requireFixtureWorkState(f.store, f.identity).execution.run_id);

  if (fault === 'same-run') expect(workId).not.toBe(f.identity.work_id);

  const snapshotBytes = snapshot(f, workId, attempt, runId, 'success');
  const engine = new Database(f.engineFile);

  try {
    if (['malformed', 'null', 'json5'].includes(fault)) {
      engine
        .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,?)')
        .run(
          'task_execution',
          runId,
          fault === 'null'
            ? null
            : fault === 'malformed'
              ? Buffer.from([255, 238])
              : snapshotBytes.replace('{', '{/* comment */'),
        );
    } else {
      engine
        .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))')
        .run('task_execution', runId, snapshotBytes);

      const storageRow: unknown = engine
        .query<{ kind: string }, []>('SELECT typeof(snapshot) AS kind FROM mastra_workflow_snapshot')
        .get();

      expect(requireRecord(storageRow, 'engine storage row').kind).toBe('blob');
    }
  } finally {
    engine.close();
  }

  const before = f.observed(),
    bytes = readFileSync(f.engineFile);

  if (fault === 'unrelated') {
    const request = f.store.inspectUnpreparedWorkRecovery(f.input);
    expect(f.observed()).toEqual(before);
    const released = f.store.releaseUnpreparedWork(f.input, request);

    if (!released.work) throw Error('unrelated recovery work state is missing');
    expect(released.work.execution.status).toBe('suspended');
  } else {
    expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow();
    expect(f.observed()).toEqual(before);
  }

  expect(readFileSync(f.engineFile)).toEqual(bytes);
}

export function census(f: Recovery, decoded: boolean) {
  const engine = new Database(f.engineFile);

  try {
    if (decoded) {
      engine
        .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))')
        .run('unrelated', 'unrelated', JSON.stringify({ padding: Array(1800000).fill(null) }));

      const size = engine
        .query<{ stored: number; decoded: number }, []>(
          'SELECT length(CAST(snapshot AS BLOB)) AS stored, length(CAST(json(snapshot) AS BLOB)) AS decoded FROM mastra_workflow_snapshot',
        )
        .get();

      if (!size) throw Error('engine snapshot size row is missing');
      expect(size.stored).toBeLessThan(8 * 1024 * 1024);
      expect(size.decoded).toBeGreaterThan(8 * 1024 * 1024);
    } else {
      engine
        .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,?)')
        .run('unrelated', 'unrelated', 'x'.repeat(8 * 1024 * 1024 + 1));
    }
  } finally {
    engine.close();
  }

  const before = f.observed();
  const bytes = decoded ? readFileSync(f.engineFile) : undefined;
  let payloadFetches = 0;

  const guard = observeDatabaseQuery(f.db, (sql) => {
    if (sql.startsWith('SELECT workflow_name,run_id,')) payloadFetches++;
  });

  try {
    const error = decoded ? 'decoded census bytes exceed bound' : 'census bytes exceed bound';
    expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow(error);
    expect(payloadFetches).toBe(0);
    expect(f.observed()).toEqual(before);

    if (bytes) expect(readFileSync(f.engineFile)).toEqual(bytes);
  } finally {
    guard.mockRestore();
  }
}
