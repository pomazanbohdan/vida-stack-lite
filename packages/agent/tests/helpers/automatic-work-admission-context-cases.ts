import { expect } from 'bun:test';
import { writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type WorkItemSelection } from '../../src/config/runtime-config.ts';
import { type CoordinationLedger } from '../../src/host-state.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { readAdmittedSessionExecutionContext } from '../../src/orchestration/admitted-session-execution.ts';
import { requireLiveLocalSessionAdmission } from '../../src/runtime-kernel.ts';
import {
  requireWorkLease,
  parseCoordinationLedgerJson,
  fixture,
  assertCompleteHostSnapshot,
  admitLocalSessionWork,
} from './automatic-work-absorption-support.ts';

export async function withProducerBridge<T>(
  args: Parameters<typeof MastraSessionBridge.open>[0],
  body: (bridge: MastraSessionBridge) => Promise<T>,
): Promise<T> {
  const bridge = await MastraSessionBridge.open(args);
  let result: { value: T } | { error: unknown };

  try {
    result = { value: await body(bridge) };
  } catch (error) {
    result = { error };
  }

  try {
    await bridge.close();
  } catch (error) {
    if ('error' in result)
      throw new AggregateError([result.error, error], 'Producer body and close both failed', { cause: error });
    throw error;
  }

  if ('error' in result) throw result.error;

  return result.value;
}

export async function producerBindsAdmittedRisk() {
  const f = fixture(true, true);
  let bridge: Awaited<ReturnType<typeof MastraSessionBridge.open>> | undefined;
  let primaryFailure: unknown;
  let didFail = false;

  try {
    const input = f.prepare('producer-selection', 'user:producer-selection');
    input.selection = { ...input.selection, risk_flags: ['security'], labels: ['original-label'] };
    input.workItem = { ...input.workItem, risk_flags: input.selection.risk_flags, labels: input.selection.labels };
    input.intakePath = '.agent/work/producer-selection/raw-intake.json';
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
    admitLocalSessionWork(input);
    const ledger = new MastraSessionLedger(f.database, f.store.workspaceId, f.config, f.root, f.store);

    const args = {
      repositoryRoot: f.root,
      config: f.config,
      ledger,
      projectIds: ['sample'],
      selection: input.selection,
      context: input.context,
      workflowId: 'implementation_change',
      workspaceId: f.store.workspaceId,
    };

    const enginePath = path.join(f.root, f.config.control.work_root, 'mastra-workflows.v1.sqlite');

    const selections: WorkItemSelection[] = [
      { ...input.selection, risk_flags: [] },
      { ...input.selection, labels: [] },
      { ...input.selection, kind: 'bug' },
      { ...input.selection, intent: 'task_execution' },
      { ...input.selection, project: 'foreign' },
    ];

    for (const selection of selections) {
      await Promise.resolve(expect(MastraSessionBridge.open({ ...args, selection })).rejects.toThrow());
      expect(existsSync(enginePath)).toBe(false);

      const governanceCount = f.database
        .query<{ count: number }, []>(
          "SELECT COUNT(*) AS count FROM agent_host_governance WHERE store_id='vida-session-producers'",
        )
        .get();

      if (!governanceCount) throw new Error('governance count query returned no row');
      expect(governanceCount.count).toBe(0);
    }

    bridge = await MastraSessionBridge.open(args);
    expect(await bridge.snapshot()).toBeNull();
    expect(existsSync(enginePath)).toBe(true);
  } catch (error) {
    primaryFailure = error;
    didFail = true;
  }

  const cleanupFailures: unknown[] = [];

  if (bridge) {
    try {
      await bridge.close();
    } catch (error) {
      cleanupFailures.push(error);
    }
  }

  try {
    f.close({ retainRoot: didFail });
  } catch (error) {
    cleanupFailures.push(error);
  }

  if (didFail && cleanupFailures.length > 0)
    throw new AggregateError(
      [primaryFailure, ...cleanupFailures],
      'Producer selection failed; fixture cleanup also failed',
    );

  if (didFail) throw primaryFailure;

  if (cleanupFailures.length === 1) throw cleanupFailures[0];

  if (cleanupFailures.length > 1)
    throw new AggregateError(cleanupFailures, 'Producer selection fixture cleanup failed');
}

export function admittedContextRejectsExpiredClaims() {
  const f = fixture(false, true);
  let completed = false;

  try {
    const input = f.prepare('live-context', 'user:live-context');

    if (!input.nativeSessionHandle) throw new Error('live context fixture has no native session handle');
    input.intakePath = '.agent/work/live-context/raw-intake.json';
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
    f.admit(input);

    const row = f.database
      .query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='ledger'")
      .get();

    if (!row) throw new Error('persisted coordination ledger is missing');
    const original = parseCoordinationLedgerJson(row.payload);
    const current = readAdmittedSessionExecutionContext(f.root, f.store, 'sample', 'live-context');
    expect(requireWorkLease(current.work).thread_id).toBe('session');
    const before = f.store.readHostStateSnapshot(current.identity);
    assertCompleteHostSnapshot(before);

    for (const nativeSessionHandle of ['x'.repeat(257), 'session\u0001']) {
      expect(() =>
        requireLiveLocalSessionAdmission({
          repositoryRoot: f.root,
          identity: current.identity,
          store: f.store,
          nativeSessionHandle,
        }),
      ).toThrow('native session handle is invalid');
      expect(f.store.readHostStateSnapshot(current.identity)).toEqual(before);
    }

    for (const scenario of ['ticket-expired', 'claim-expired', 'claim-inactive']) {
      const changed = parseCoordinationLedgerJson(row.payload);
      const ticket = changed.tickets.find((item) => item.work_id === 'live-context');

      if (!ticket) throw new Error('live context coordination ticket is missing');
      const claim = changed.claims.find((item) => item.ticket_id === ticket.ticket_id);

      if (!claim) throw new Error('live context coordination claim is missing');
      const expiredAt = '2020-01-01T00:00:00.000Z';

      const nextLedger: CoordinationLedger = {
        ...changed,
        tickets: changed.tickets.map((item) =>
          item.ticket_id !== ticket.ticket_id
            ? item
            : scenario === 'claim-inactive'
              ? { ...item, active_resources: [], expires_at: null }
              : scenario === 'ticket-expired'
                ? { ...item, expires_at: expiredAt }
                : item,
        ),
        claims: changed.claims.map((item) =>
          item.ticket_id !== ticket.ticket_id
            ? item
            : scenario === 'claim-inactive'
              ? { ...item, status: 'released' }
              : scenario === 'ticket-expired' || scenario === 'claim-expired'
                ? { ...item, lease_expires_at: expiredAt }
                : item,
        ),
      };

      f.database
        .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
        .run(canonicalJson(nextLedger), canonicalJsonDigest(nextLedger));
      expect(() => readAdmittedSessionExecutionContext(f.root, f.store, 'sample', 'live-context')).toThrow(
        scenario === 'claim-expired'
          ? 'ticket effective lease differs from claims'
          : 'local workflow admission or exact-path lease is stale',
      );
      f.database
        .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
        .run(canonicalJson(original), canonicalJsonDigest(original));
    }

    expect(
      requireLiveLocalSessionAdmission({
        repositoryRoot: f.root,
        identity: current.identity,
        store: f.store,
        nativeSessionHandle: requireWorkLease(current.work).thread_id,
      }),
    ).toEqual(before);
    completed = true;
  } finally {
    f.close({ retainRoot: !completed });
  }
}
