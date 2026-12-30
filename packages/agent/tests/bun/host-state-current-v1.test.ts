import { describe, expect, setSystemTime, test } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import type { FlowIntent, WorkItemKind } from '../../src/config/runtime-config.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { reconcileUnissuedLocalSessionAction } from '../../src/orchestration/local-session-reconciliation.ts';
import {
  atIndex,
  artifact,
  attemptRequest,
  children,
  clone,
  commitHostState,
  databasePath,
  fixture,
  governanceRows,
  handles,
  identity,
  includeExistingLedger,
  next,
  operationKey,
  prepareLocalNoEffectRetryFixture,
  presentSnapshot,
  readPresentSnapshot,
  reconciliationAuthorization,
  reconciliationRequest,
  registerHostStateFixtureHooks,
  requiredLease,
  requiredValue,
  requestDigest,
  root,
  verifyingStore,
  workspace,
  type HostSnapshot,
} from '../helpers/host-state-test-shared.ts';
import { hostFixture, database, store, startAttempt } from '../helpers/host-state-current-v1-context.ts';
import { runWorkflow } from '../helpers/host-state-current-v1-workflow.ts';
import { invalidCreates, invalidUpdates } from '../helpers/host-state-current-v1-invalid-writes.ts';
import { reconciliationCases } from '../helpers/host-state-current-v1-reconciliation.ts';
import { approvalCases } from '../helpers/host-state-current-v1-approval.ts';
import { attemptCases } from '../helpers/host-state-current-v1-attempt.ts';
import { migrationCases } from '../helpers/host-state-current-v1-migration.ts';
import { rebindCases } from '../helpers/host-state-current-v1-rebind.ts';
import { persistenceCases } from '../helpers/host-state-current-v1-persistence.ts';
import { historyCases } from '../helpers/host-state-current-v1-history.ts';
import { retirementCases } from '../helpers/host-state-current-v1-retirement.ts';
import { batchCases, checkBatchDecision } from '../helpers/host-state-current-v1-batch.ts';
import { databaseCases } from '../helpers/host-state-current-v1-database.ts';

registerHostStateFixtureHooks(hostFixture);

describe('current-v1 paired host state on real Bun SQLite', () => {
  test('recognizes only genuine host state store instances', () => {
    expect(HostStateStore.isHostStateStore(store)).toBe(true);
    expect(HostStateStore.isHostStateStore({})).toBe(false);
    expect(HostStateStore.isHostStateStore(null)).toBe(false);
  });

  const workflowCases: readonly (readonly [string, FlowIntent, WorkItemKind, string, string])[] = [
    ['information_research_light', 'information_research', 'research', 'internal', 'Research'],
    ['implementation_new', 'implementation_new', 'feature', 'azure', 'Feature'],
    ['implementation_change', 'implementation_change', 'feature', 'azure', 'Feature'],
    ['bug_fix', 'bug_fix', 'bug', 'azure', 'Bug'],
    ['task_execution', 'task_execution', 'task', 'azure', 'Task'],
  ];

  test.each(workflowCases)(
    'real Mastra + SQLite executes and resumes %s without repeated dispatch (fixture host identity)',
    runWorkflow,
  );

  for (const cases of [
    reconciliationCases,
    approvalCases,
    attemptCases,
    migrationCases,
    rebindCases,
    persistenceCases,
    historyCases,
    retirementCases,
    batchCases,
    databaseCases,
  ]) {
    for (const [title, check] of Object.entries(cases)) test(title, check);
  }

  test.each(['before', 'after'])('expiry %s authorization leaves local retry state unchanged', async (phase) => {
    let expiry: Date;
    const expire = () => setSystemTime(expiry);
    const prepared = await prepareLocalNoEffectRetryFixture(phase === 'after' ? { afterVerification: expire } : {});
    const before = prepared.hostStore.readHostStateSnapshot(identity);
    const expires = before.ledger?.tickets[0]?.expires_at;

    if (!expires) throw new Error('Missing lease expiry');

    expiry = new Date(Date.parse(expires) + 1);
    const reconcile = prepared.operationStore.reconcileWorkflowAttempt.bind(prepared.operationStore);
    prepared.operationStore.reconcileWorkflowAttempt = (request) => {
      if (phase === 'before') expire();

      return reconcile(request);
    };

    try {
      await Promise.resolve(
        expect(reconcileUnissuedLocalSessionAction(prepared.input)).rejects.toThrow(
          phase === 'before' ? 'reconciliation authority denied' : 'local retry lease changed or expired before commit',
        ),
      );
    } finally {
      setSystemTime();
    }

    expect(prepared.calls.verify).toBe(1);
    expect(prepared.hostStore.readHostStateSnapshot(identity)).toEqual(before);
  });

  test.each(['proof', 'decision', 'successor', 'current lease'])(
    'local no-effect helper rejects changed %s metadata without mutation',
    async (changed) => {
      const prepared = await prepareLocalNoEffectRetryFixture();
      await reconcileUnissuedLocalSessionAction(prepared.input);
      const readPersisted = prepared.hostStore.readHostStateSnapshot.bind(prepared.hostStore);
      const before = readPersisted(identity);
      const callsBefore = { ...prepared.calls };

      if (changed === 'proof') {
        prepared.writeJson(prepared.proofPath, {
          ...prepared.proof,
          native_inspection_ref: 'local-inspection#changed',
        });
      } else if (changed === 'decision') {
        prepared.writeJson(prepared.decisionPath, {
          ...prepared.decision,
          reason: 'A different recovery decision.',
        });
      } else if (changed === 'successor') {
        const changedProof = { ...prepared.proof, successor_session_handle: 'other-successor' };
        const changedProofBytes = Buffer.from(JSON.stringify(changedProof));
        writeFileSync(path.join(prepared.evidenceRoot, prepared.proofPath), changedProofBytes);
        prepared.writeJson(prepared.decisionPath, {
          ...prepared.decision,
          provider_evidence: {
            ...prepared.decision.provider_evidence,
            sha256: createHash('sha256').update(changedProofBytes).digest('hex'),
          },
          retry_lease: { ...prepared.decision.retry_lease, thread_id: 'other-successor' },
        });
      } else {
        const readCurrent = prepared.operationStore.readHostStateSnapshot.bind(prepared.operationStore);
        prepared.operationStore.readHostStateSnapshot = (requestIdentity) => {
          const current = presentSnapshot(readCurrent(requestIdentity));
          const work = clone(current.work);

          return {
            ...current,
            work: {
              ...work,
              lease: { ...requiredLease(current.work), thread_id: 'foreign-successor', generation: 3 },
            },
          };
        };
      }

      await Promise.resolve(expect(reconcileUnissuedLocalSessionAction(prepared.input)).rejects.toThrow());

      expect(readPersisted(identity)).toEqual(before);
      expect(prepared.calls).toEqual(callsBefore);
    },
  );

  test.each(['principal', 'attempt_id', 'request_digest', 'work_binding_digest', 'result_digest'])(
    'rejects foreign authorization %s without mutation',
    async (field) => {
      const started = startAttempt();

      const request = reconciliationRequest(started),
        before = store.readHostStateSnapshot(identity);

      const verified = verifyingStore(database, (input, state) => {
        const authorization = reconciliationAuthorization(input, state);
        Reflect.set(authorization, field, '9'.repeat(64));

        return authorization;
      });

      await Promise.resolve(
        expect(verified.reconcileWorkflowAttempt(request)).rejects.toThrow(/differs from transition/),
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(before);
    },
  );

  test.each(['work', 'ledger'])(
    'asynchronous reconciliation rechecks %s CAS after proof verification',
    async (kind) => {
      const started = startAttempt();
      const request = reconciliationRequest(started);
      let changed: HostSnapshot | undefined;

      const verified = verifyingStore(database, async (input, state) => {
        expect(Object.isFrozen(input)).toBe(true);
        expect(Object.isFrozen(state.work)).toBe(true);
        expect(database.inTransaction).toBe(false);

        if (kind === 'work') store.claimWorkflowAttempt(attemptRequest(undefined, 1));
        else {
          const foreign = fixture('other', 'file:src/other.ts');
          foreign.expectedLedger = state.ledgerVersion;
          const ledger = requiredValue(state.ledger, 'verified coordination ledger');
          foreign.nextLedger.revision = ledger.revision + 1;
          includeExistingLedger(foreign, ledger);
          commitHostState(foreign);
        }

        changed = store.readHostStateSnapshot(identity) ?? undefined;

        return reconciliationAuthorization(input, state);
      });

      await Promise.resolve(expect(verified.reconcileWorkflowAttempt(request)).rejects.toThrow(/compare-and-swap/));
      expect(requiredValue(changed, 'changed host snapshot')).toEqual(store.readHostStateSnapshot(identity));
    },
  );

  test.each(['completed', 'uncertain'])(
    'lost %s acknowledgment replays after reopen without another write',
    (status) => {
      const receipt = startAttempt();

      const finish = (target: HostStateStore) =>
        status === 'completed'
          ? target.completeWorkflowAttempt(receipt, { answer: 'persisted' })
          : target.markWorkflowAttemptUncertain(receipt);

      const terminal = finish(store);
      const before = readPresentSnapshot(store, identity);
      const reopened = new Database(databasePath, { strict: true });
      handles.push(reopened);
      const other = new HostStateStore(reopened, workspace);
      expect(finish(other)).toEqual(terminal);
      expect(other.readHostStateSnapshot(identity)).toEqual(before);
      expect(() => other.completeWorkflowAttempt(receipt, { answer: 'different' })).toThrow(/completion binding/);

      if (status === 'completed')
        expect(() => other.markWorkflowAttemptUncertain(receipt)).toThrow(/completion binding/);
      expect(() => other.completeWorkflowAttempt(terminal, { answer: 'persisted' })).toThrow(/original start receipt/);
      expect(other.readHostStateSnapshot(identity)).toEqual(before);
    },
  );

  test.each(invalidCreates)('rejects %s without creating either row', (_name, mutate) => {
    const input = fixture();
    mutate(input);
    expect(() => commitHostState(input)).toThrow();
    expect(store.readHostStateSnapshot(identity).work).toBeNull();
    expect(store.readHostStateSnapshot(identity).ledger).toBeNull();
  });

  test.each(invalidUpdates)('rejects %s on update and preserves both rows', (_name, mutate) => {
    const input = fixture();
    input.nextWork.artifacts.push(artifact());
    const saved = commitHostState(input);
    const data = next(saved);
    mutate(data);
    expect(() => commitHostState(data)).toThrow();
    expect(store.readHostStateSnapshot(identity)).toEqual(saved);
  });

  test.each(['explicit', 'omitted'] as const)(
    'accepts an owned scope rebind and claim disposition in one history transition (claimed resources %s)',
    (claimedResourcesMode) => {
      const withClaimedResources = claimedResourcesMode === 'explicit';
      const saved = commitHostState(fixture());
      const input = next(saved);
      input.nextLedger.dispositions.push({
        schema: 'ConflictDisposition/v1',
        disposition_id: 'disposition-recover',
        subject_kind: 'claim',
        subject_id: 'claim-work',
        kind: 'recover_expired',
        decided_by: 'principal-1',
        decision_pointer: '.agent/decisions/coordination.json',
        created_at: '2026-09-18T00:01:00.000Z',
      });

      const scopeRebind = {
        schema: 'CoordinationScopeRebind/v1' as const,
        rebind_id: 'rebind-work',
        work_id: identity.work_id,
        previous_ticket_id: null,
        previous_source_revision: null,
        ticket_id: 'ticket-work',
        thread_id: 'thread',
        source_revision: 'source',
        resources: ['file:src/task.ts'],
      };

      if (withClaimedResources) Object.assign(scopeRebind, { claimed_resources: ['file:src/task.ts'] });

      const completedScopeRebind = Object.assign(scopeRebind, {
        retired_claim_ids: [],
        reason: 'scope correction',
        decided_by: 'principal-1',
        decision_pointer: '.agent/decisions/rebind.json',
        from_ledger_revision: saved.ledger.revision,
        to_ledger_revision: input.nextLedger.revision,
        created_at: '2026-09-18T00:01:00.000Z',
      });

      input.nextLedger.rebinds.push(completedScopeRebind);
      const rebound = commitHostState(input);
      expect(atIndex(rebound.ledger.dispositions, 0, 'committed disposition').subject_id).toBe('claim-work');
      expect(atIndex(rebound.ledger.rebinds, 0, 'committed scope rebind').ticket_id).toBe('ticket-work');
      expect(atIndex(rebound.ledger.rebinds, 0, 'committed scope rebind').claimed_resources).toEqual(
        withClaimedResources ? ['file:src/task.ts'] : undefined,
      );
      expect(store.readHostStateSnapshot(identity)).toEqual(rebound);
    },
  );

  test.each(['accepted', 'feedback', 'rejected'] as const)(
    'requires contour assurance before batching and commits an attributable %s batch decision',
    (decision) => checkBatchDecision(decision, decision === 'feedback' ? 'missing' : 'empty'),
  );
  test.each(['payload', 'digest', 'revision'] as const)(
    'detects stored %s corruption before any mutation',
    (field: 'payload' | 'digest' | 'revision') => {
      commitHostState(fixture());
      const value = field === 'revision' ? 99 : 'tampered';

      const sql = {
        payload: "UPDATE agent_host_state SET payload=? WHERE kind='work'",
        digest: "UPDATE agent_host_state SET digest=? WHERE kind='work'",
        revision: "UPDATE agent_host_state SET revision=? WHERE kind='work'",
      }[field];

      database.query<never, [SQLQueryBindings]>(sql).run(value);
      expect(() => store.readHostStateSnapshot(identity)).toThrow();
    },
  );

  test.each(['work', 'ledger'] as const)(
    'rejects a missing %s row rather than recreate partial authority',
    (kind: 'work' | 'ledger') => {
      commitHostState(fixture());
      database.query<never, [string]>('DELETE FROM agent_host_state WHERE kind=?').run(kind);
      expect(() => store.readHostStateSnapshot(identity)).toThrow();
      expect(() => commitHostState(fixture())).toThrow();
    },
  );

  test.each(['work-and-ledger', 'governance-reserve', 'governance-transition'])(
    'two independent Bun processes race on %s: exactly one commits',
    async (raceKind) => {
      const saved = commitHostState(fixture());

      const reservation =
        raceKind === 'governance-transition' ? store.reserveOperation('race', operationKey, requestDigest) : null;

      const moduleUrl = new URL('../../src/host-state.ts', import.meta.url).href;

      const racers: {
        child: import('node:child_process').ChildProcessWithoutNullStreams;
        ready: Promise<void>;
        done: Promise<string>;
      }[] = [];

      for (const number of [1, 2]) {
        const input = next(saved);
        input.nextWork.execution.phase = 'racer-' + number;

        const action =
          raceKind === 'work-and-ledger'
            ? `store.compareAndSwapHostState(${JSON.stringify(input)})`
            : raceKind === 'governance-reserve'
              ? `if (!store.reserveOperation('race',${JSON.stringify(operationKey)},${JSON.stringify(requestDigest)})) throw new Error('compare-and-swap conflict')`
              : `store.transitionOperation(${JSON.stringify(reservation)},${JSON.stringify(number === 1 ? 'commit_unknown' : 'aborted')})`;

        const code = `import { HostStateStore, openHostStateDatabase } from ${JSON.stringify(moduleUrl)};
        const db=openHostStateDatabase(${JSON.stringify(root)},${JSON.stringify(path.relative(root, databasePath))},${JSON.stringify(workspace)});
        const store=new HostStateStore(db,${JSON.stringify(workspace)}); console.log('READY');
        process.stdin.once('data',()=>{try {${action};console.log('COMMITTED');}
        catch(error){console.log(/compare-and-swap|state conflict/.test(error.message)?'CONFLICT':'ERROR:'+error.message);}finally{db.close();process.exit(0);}});`;

        const child = spawn(process.execPath, ['--eval', code], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        children.push(child);

        let output = '',
          errors = '';

        let readyResolve!: () => void;

        const ready = new Promise<void>((resolve) => {
          readyResolve = resolve;
        });

        child.stdout.on('data', (data) => {
          output += data;

          if (output.includes('READY')) readyResolve();
        });
        child.stderr.on('data', (data) => {
          errors += data;
        });

        const done = new Promise<string>((resolve, reject) => {
          child.on('error', reject);
          child.on('close', (code) =>
            code === 0 ? resolve(output) : reject(new Error(errors || 'race process failed')),
          );
        });

        const racer = { child, ready, done };
        racers.push(racer);
        await racer.ready;
      }

      for (const racer of racers) racer.child.stdin.end('go\n');
      const results = await Promise.all(racers.map((racer) => racer.done));
      expect(results.filter((result) => result.includes('COMMITTED'))).toHaveLength(1);
      expect(results.filter((result) => result.includes('CONFLICT'))).toHaveLength(1);
      expect(readPresentSnapshot(store, identity).work.revision).toBe(raceKind === 'work-and-ledger' ? 2 : 1);

      if (raceKind !== 'work-and-ledger') expect(governanceRows()).toHaveLength(1);
    },
    15000,
  );
});
