import { expect } from 'bun:test';
import { rejectionReason } from './expect-rejection.ts';
import { createFailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import { prepareLifecycleForCorrection } from '../../src/orchestration/final-assurance.ts';
import type { RuntimeCodeRebindRequest } from '../../src/host-state.ts';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { HostStateStore } from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { structuredJsonValue } from '../../src/contracts/canonical-json-core.ts';
import {
  failedFinalHostCaseTimeoutMs,
  parseJsonRecord,
  readFixtureHostRows,
  completeDeadlineFixtureClose,
  type SqliteNameRow,
} from './host-state-test-shared.ts';
import { runtimeCodeRebindVerifier } from './continuation-fixture.ts';
import { staleHostVersion, type HostPayload, withHostProbeCleanup } from './host-case-source.ts';

const focusedRuntime = async () => {
  const deadline = performance.now() + failedFinalHostCaseTimeoutMs;
  const f = await createFailedFinalCorrectionFixture();
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    if (performance.now() >= deadline) throw new Error('Native rebind fixture setup exhausted its deadline');
    prepareLifecycleForCorrection({
      root: f.root,
      config: f.config,
      store: f.store,
      identity: f.identity,
      journal: f.journal,
      preparationPath: f.preparationPath,
    });
    const before = f.store.readHostStateSnapshot(f.identity);
    const journal = f.store.readWorkSessionJournal(f.identity);

    if (
      !before.work?.lease ||
      !before.work.execution.run_id ||
      !before.workVersion ||
      !before.ledgerVersion ||
      !journal
    )
      throw new Error('Native rebind fixture is incomplete');
    expect(before.work.lifecycle.phase).toBe('VERIFY');
    expect(before.work.execution.assignment_attempts.length).toBeGreaterThan(0);
    expect(
      before.work.execution.assignment_attempts.every((entry) => ['completed', 'no_effect'].includes(entry.status)),
    ).toBe(true);
    expect(
      before.work.lifecycle.references.find(
        (ref) =>
          ref.kind === 'execution_approval' &&
          ref.disposition === 'current' &&
          ref.decision === 'approved' &&
          ref.generation === null &&
          ref.implementation_fingerprint === null,
      ),
    ).toBeDefined();

    const failed = [...journal.state.items, ...journal.state.completed.flatMap((wave) => wave.items)].find(
      (item) => item.observation?.status === 'reported_failed',
    );

    if (!failed?.issue_id) throw new Error('Native rebind needs its actual failed Journal issue');
    const principal = 'fixture:host-runtime-rebind';
    let rejectAuthorization = false;
    // Controlled qualification seam only; this does not attest installed runtime code.

    const verifier = runtimeCodeRebindVerifier(
      principal,
      (request) => ({ owner_correction_pointer: request.focusedFailureCorrection!.ownerCorrectionPointer }),
      () => (rejectAuthorization ? 'fixture:foreign-rebind' : principal),
    );

    const openCheckedStore = () =>
      new HostStateStore(f.database, f.store.workspaceId, undefined, undefined, undefined, undefined, f.root, verifier);

    const checked = openCheckedStore();

    const request: RuntimeCodeRebindRequest = {
      identity: f.identity,
      attempt: 1,
      actionId: failed.request.action_id,
      issueId: failed.issue_id,
      nativeSessionHandle: before.work.lease.thread_id,
      expectedWork: before.workVersion,
      expectedLedger: before.ledgerVersion,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: before.maintenanceGeneration,
      oldRuntimeCodeDigest: before.work.binding.runtime_code_digest,
      newRuntimeCodeDigest: canonicalJsonDigest('fixture:host-runtime-successor'),
      forwardOperationId: 'fixture-host-runtime-forward',
      parentManifestDigest: canonicalJsonDigest('fixture:host-runtime-parent-manifest'),
      successorManifestDigest: canonicalJsonDigest('fixture:host-runtime-successor-manifest'),
      focusedFailureCorrection: { ownerCorrectionPointer: 'fixture:host-correct-known-failure' },
    };

    const rowsBefore = readFixtureHostRows(f.database);

    const receiptTable = f.database.query<SqliteNameRow, []>(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_runtime_code_rebind'",
    );

    expect(receiptTable.get()).toBeNull();

    const denied: readonly [Partial<RuntimeCodeRebindRequest>, string][] = [
      [{ expectedWork: staleHostVersion(request.expectedWork) }, 'state compare-and-swap conflict'],
      [{ expectedLedger: staleHostVersion(request.expectedLedger) }, 'state compare-and-swap conflict'],
      [{ expectedJournal: staleHostVersion(request.expectedJournal) }, 'runtime-code rebind journal CAS changed'],
      [
        { expectedMaintenanceGeneration: before.maintenanceGeneration + 1 },
        'maintenance generation is stale or missing',
      ],
      [
        { nativeSessionHandle: request.nativeSessionHandle + '-foreign' },
        'runtime-code rebind owner or assurance state changed',
      ],
      [{ issueId: randomUUID() }, 'VERIFY rebind requires exact accepted negative report'],
    ];

    const expectRebindDenied = async (candidate: RuntimeCodeRebindRequest, message: string) => {
      const failure = await rejectionReason(checked.rebindRuntimeCode(candidate));
      expect(() => {
        throw failure;
      }).toThrow(message);
      expect(readFixtureHostRows(f.database)).toEqual(rowsBefore);
    };

    for (const [change, message] of denied) {
      await expectRebindDenied({ ...request, ...change }, message);
      expect(receiptTable.get()).toBeNull();
    }

    rejectAuthorization = true;
    await expectRebindDenied(request, 'runtime-code rebind authorization differs from transition');
    rejectAuthorization = false;
    f.database.exec(
      "CREATE TRIGGER reject_host_runtime_rebind AFTER UPDATE ON agent_host_state WHEN NEW.kind='work' BEGIN SELECT RAISE(ABORT,'fixture runtime rebind rollback'); END",
    );
    await expectRebindDenied(request, 'fixture runtime rebind rollback');
    expect(checked.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(receiptTable.get()).toBeNull();
    f.database.exec('DROP TRIGGER reject_host_runtime_rebind');

    if (performance.now() >= deadline) throw new Error('Native rebind denials exhausted the case deadline');
    const after = await checked.rebindRuntimeCode(request);

    if (!after.work) throw new Error('Native rebind lost its Work');
    expect(after.work.binding).toEqual({
      ...before.work.binding,
      runtime_code_digest: request.newRuntimeCodeDigest,
      runtime_source_revision: request.newRuntimeCodeDigest,
    });
    expect(after.work.execution.assignment_attempts).toEqual(before.work.execution.assignment_attempts);
    expect(after.work.lease).toEqual(before.work.lease);
    expect(after.ledger).toEqual(before.ledger);
    expect(after.ledgerVersion).toEqual(before.ledgerVersion);
    expect(after.work.lifecycle.phase).toBe('VERIFY');
    expect(after.work.lifecycle.seal).toEqual(before.work.lifecycle.seal);
    expect(after.work.lifecycle.assurance).toEqual(before.work.lifecycle.assurance);

    const implementation = before.work.lifecycle.references.find(
      (ref) => ref.kind === 'implementation_result' && ref.disposition === 'current',
    );

    if (!implementation) throw new Error('Native rebind lost its source implementation evidence');
    expect(after.work.lifecycle.references).toContainEqual(implementation);
    expect(checked.readFinalAssurance(f.identity, 1)).toBeNull();
    expect(() => checked.projectLifecycleTransition(after.work!, 'DELIVERY', 'fixture:premature-delivery')).toThrow(
      'delivery requires three reviews',
    );
    expect(checked.readWorkSessionJournal(f.identity)).toEqual(journal);

    const receiptQuery = f.database.query<{ payload: string; digest: string }, [string, string, number, string]>(
      'SELECT payload,digest FROM agent_host_runtime_code_rebind WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
    );

    const row = receiptQuery.get(f.store.workspaceId, f.identity.work_id, 1, request.actionId);

    if (!row) throw new Error('Native rebind receipt is missing');
    const receipt = parseJsonRecord(row.payload);
    expect(canonicalJsonDigest(receipt)).toBe(row.digest);
    expect(receipt).toMatchObject({
      request,
      retired_execution_approval_ids: [],
      prior_work_version: before.workVersion,
      journal_version: journal.version,
      binding_history: {
        original_work: before.work,
        original_journal: journal.state,
        successor_binding: after.work.binding,
        terminal_attempt_ids: before.work.execution.assignment_attempts.map((entry) => entry.attempt_id),
      },
    });

    const reopened = openCheckedStore();

    expect(reopened.readHostStateSnapshot(f.identity)).toEqual(after);
    expect(reopened.readWorkSessionJournal(f.identity)).toEqual(journal);
    const rowsBeforeOmission = readFixtureHostRows(f.database);
    const withoutBindingHistory = { ...receipt };
    expect(Reflect.deleteProperty(withoutBindingHistory, 'binding_history')).toBe(true);
    expect(Object.hasOwn(withoutBindingHistory, 'binding_history')).toBe(false);

    const omitted = {
      payload: canonicalJson(withoutBindingHistory),
      digest: canonicalJsonDigest(withoutBindingHistory),
    };

    const replaceReceipt = f.database.query(
      'UPDATE agent_host_runtime_code_rebind SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=? AND payload=? AND digest=?',
    );

    const writeReceipt = (next: HostPayload, expected: HostPayload) => {
      expect(
        replaceReceipt.run(
          next.payload,
          next.digest,
          f.store.workspaceId,
          f.identity.work_id,
          1,
          request.actionId,
          expected.payload,
          expected.digest,
        ).changes,
      ).toBe(1);
    };

    writeReceipt(omitted, row);
    withHostProbeCleanup(
      () => {
        expect(() => reopened.readHostStateSnapshot(f.identity)).toThrow('attempt assignment binding invalid');
        expect(readFixtureHostRows(f.database)).toEqual(rowsBeforeOmission);
        expect(f.database.inTransaction).toBe(false);
      },
      () => {
        writeReceipt(row, omitted);
        expect(receiptQuery.get(f.store.workspaceId, f.identity.work_id, 1, request.actionId)).toEqual(row);
      },
    );

    expect(readFixtureHostRows(f.database)).toEqual(rowsBeforeOmission);
    const staleRetry = await rejectionReason(checked.rebindRuntimeCode(request));
    expect(() => {
      throw staleRetry;
    }).toThrow('state compare-and-swap conflict');
    expect(reopened.readHostStateSnapshot(f.identity)).toEqual(after);

    if (!after.workVersion || !after.ledgerVersion) throw new Error('Rebound Host versions are missing');

    const correctionRequest = {
      identity: f.identity,
      attempt: 1,
      expectedWork: after.workVersion,
      expectedLedger: after.ledgerVersion,
      expectedJournal: journal.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:explicit-post-rebind-correction',
      config: f.config,
    };

    const reboundRows = readFixtureHostRows(f.database);
    expect(() => reopened.authorizeCorrectiveExecution({ ...correctionRequest, userInstructionRef: ' ' })).toThrow(
      'attributable corrective authorization missing',
    );
    expect(() => reopened.authorizeCorrectiveExecution({ ...correctionRequest, stageIds: ['develop_task'] })).toThrow(
      'corrective stage selection differs',
    );
    expect(readFixtureHostRows(f.database)).toEqual(reboundRows);
    const issued = reopened.authorizeCorrectiveExecution(correctionRequest);
    const corrected = reopened.readHostStateSnapshot(f.identity);
    const correctedJournal = reopened.readWorkSessionJournal(f.identity);

    if (!corrected.work || !correctedJournal) throw new Error('Explicit rebind correction lost its state');
    expect(corrected.work.lifecycle.phase).toBe('EXECUTE');
    expect(corrected.work.lifecycle.seal).toBeNull();
    expect(corrected.work.lifecycle.assurance.correction_count).toBe(
      before.work.lifecycle.assurance.correction_count + 1,
    );
    expect(corrected.work.lifecycle.assurance.review_generation).toBe(
      before.work.lifecycle.assurance.review_generation + 1,
    );
    expect(corrected.work.binding).toEqual(after.work.binding);
    expect(corrected.work.lease).toEqual(before.work.lease);
    expect(corrected.work.execution.assignment_attempts).toEqual(before.work.execution.assignment_attempts);
    expect(corrected.work.lifecycle.references).toContainEqual({ ...implementation, disposition: 'retired' });
    expect(correctedJournal.state.corrective_execution).toEqual(issued);
    expect(correctedJournal.state.run_id).toBe(issued.engine_run_id);
    expect(issued.correction_generation).toBe(before.work.lifecycle.assurance.correction_count + 1);
    expect(issued.base_run_id).toBe(before.work.execution.run_id);
    expect(issued.stage_ids).toEqual(correctionRequest.stageIds);
    expect(reopened.assertCorrectiveExecution(f.identity, 1, issued)).toBeUndefined();

    const recovery = parseJsonRecord(
      readFileSync(
        path.join(
          f.root,
          '.agent/work',
          f.identity.work_id,
          `correction-${issued.correction_generation}-recovery.json`,
        ),
        'utf8',
      ),
    );

    expect(recovery.original_journal).toEqual(structuredJsonValue({ version: journal.version, state: journal.state }));
    expect(recovery.original_work).toEqual(structuredJsonValue(after.work));
    expect(() => reopened.authorizeCorrectiveExecution(correctionRequest)).toThrow('state compare-and-swap conflict');
    expect(reopened.readHostStateSnapshot(f.identity)).toEqual(corrected);
    expect(reopened.readWorkSessionJournal(f.identity)).toEqual(correctedJournal);

    if (performance.now() >= deadline) throw new Error('Native rebind body exhausted its deadline');
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeDeadlineFixtureClose(f, completed, deadline, primaryFailure);
  }
};

export { focusedRuntime };
