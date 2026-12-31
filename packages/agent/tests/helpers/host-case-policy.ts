import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { expect, mock } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { createTaskSourceHostFixture, trustedTaskSourcePolicyDecision } from './task-source-host-fixture.ts';
import {
  createTaskSourceBinding,
  type TaskSourceBindingReport,
  type TaskSourceBindingRequest,
} from '../../src/orchestration/task-source-binding.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import type { CoordinationLedger } from '../../src/host-state.ts';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HostStateStore, createTaskSourceMutationPolicyRequest } from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  clone,
  identity,
  parseJsonRecord,
  presentSnapshot,
  readFixtureHostRows,
  requiredLease,
  requiredValue,
  root,
  completeDeadlineFixtureClose,
  trustedTaskSourcePolicy,
  withCompletedFixtureCleanup,
} from './host-state-test-shared.ts';
import { sqliteSchemaRows } from './host-state-sql-readers.ts';
import {
  taskSourceBindingActionVersion,
  taskSourceBindingReport,
  taskSourceBindingSideTables,
} from './task-source-binding-rows.ts';
import { preserveFixture } from './host-case-context.ts';

const unknownActions = async () => {
  const retainedResources = ['branch:refs/heads/accepted-source', 'execution:task-source-expiry'];

  const policy = trustedTaskSourcePolicy();

  const f = createTaskSourceHostFixture({
    policyVerifier: policy,
    retainedResources,
    configuredHost: { repositoryRoot: root, identity: { ...identity } },
  });
  // Keep both the native action DB and its configured Host root for the expected UNKNOWN.

  preserveFixture('expected UNKNOWN');
  await withCompletedFixtureCleanup(
    async (markCompleted) => {
      const predecessor = f.rotateOwnerReservation();
      expect(predecessor.work?.lease?.ticket_id).not.toBe(f.initial.work?.lease?.ticket_id);
      const input = { request: f.request, identity: f.identity };
      const observation = { ...input, verifyCurrent: f.trustedVerifyCurrent };
      const sourceRoot = path.resolve(requiredValue(f.request.source_root, 'TaskSource proposed root'));
      expect(existsSync(sourceRoot)).toBe(false);
      expect(f.store.inspectTaskSourceBindingAction(observation).status).toBe('not_found');
      f.prepare();
      expect(f.store.inspectTaskSourceBindingAction(observation)).toMatchObject({
        status: 'prepared',
        action: null,
        state_version: null,
        command_argv: null,
      });
      const issued = await f.store.issueTaskSourceBindingOperation(input);

      const version = taskSourceBindingActionVersion(f.database, f.request.operation_id);

      if (!version) throw new Error('Expected one native issued Task-source action.');
      expect(issued).toMatchObject({
        schema: 'TaskSourceBindingActionResult/v1',
        status: 'issued',
        operation_id: f.request.operation_id,
        request_id: f.request.request_id,
        state_version: version,
        action: { status: 'issued', report: null, revision: 1 },
      });
      expect(issued.command_argv).toEqual([
        ['-C', root, 'worktree', 'add', '-b', 'codex/task-source', f.request.source_root],
      ]);
      expect(policy).toHaveBeenCalledTimes(1);

      const expectUnknownBinding = () => {
        expect(() => f.store.readCurrentTaskSourceBinding(f.identity, f.request.thread_id, 1)).toThrow(
          'task source action outcome remains unknown; Source root resolution is blocked',
        );
      };

      expectUnknownBinding();
      const reserved = f.store.readHostStateSnapshot(f.identity);
      const verifiedInput = requiredValue(policy.mock.calls[0]?.[0], 'Original TaskSource policy input');

      const retainedPolicy = createTaskSourceMutationPolicyRequest({
        repositoryRoot: root,
        operation: verifiedInput.operation,
        preparedStateVersion: verifiedInput.stateVersion,
        hostSnapshot: reserved,
      });

      const expectedPolicy = {
        schema: 'TaskSourceMutationPolicyRequest/v1' as const,
        action: 'source.write' as const,
        operation_id: f.request.operation_id,
        request_id: f.request.request_id,
        work_id: f.request.work_id,
        thread_id: f.request.thread_id,
        scope_digest: requiredValue(f.initial.work, 'Original TaskSource Work').binding.work_source_revision,
        config_digest: f.request.config_digest,
        lease: requiredValue(reserved.work?.lease, 'Current TaskSource lease'),
        branch_ref: 'refs/heads/codex/task-source',
        source_root: sourceRoot,
        proposed_argv: ['git', '-C', root, 'worktree', 'add', '-b', 'codex/task-source', sourceRoot],
        prepared_record_cas: { operation_id: f.request.operation_id, state_version: verifiedInput.stateVersion },
      };

      expect(retainedPolicy).toEqual({ ...expectedPolicy, operation_hash: canonicalJsonDigest(expectedPolicy) });
      expect(retainedPolicy.operation_hash).not.toBe(verifiedInput.request.operation_hash);
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
      expect(policy).toHaveBeenCalledTimes(1);
      expect(existsSync(sourceRoot)).toBe(false);
      const ticketId = `task-source-ticket:${f.request.work_id}:${f.request.attempt}:${f.request.operation_id}`;
      expect(reserved.work?.lease?.ticket_id).toBe(ticketId);
      expect(reserved.ledger?.tickets.find((ticket) => ticket.ticket_id === ticketId)).toMatchObject({
        status: 'active',
        work_id: f.request.work_id,
        thread_id: f.request.thread_id,
      });

      const expectedResources = [
        ...retainedResources,
        'file:src/task.ts',
        `branch:${f.request.branch_ref}`,
        `worktree:${process.platform === 'win32' ? sourceRoot.toLocaleLowerCase('en-US') : sourceRoot}`,
      ].sort();

      const nativeTicket = requiredValue(
        reserved.ledger?.tickets.find((ticket) => ticket.ticket_id === ticketId),
        'issued TaskSource ticket',
      );

      expect(nativeTicket.exclusive_resources).toEqual(expectedResources);
      expect(nativeTicket.active_resources).toEqual(expectedResources);
      expect(reserved.ledger?.claims.filter((claim) => claim.ticket_id === ticketId)).toMatchObject([
        { status: 'active', resources: expectedResources },
      ]);
      expect(
        reserved.ledger?.tickets.find((ticket) => ticket.ticket_id === f.initial.work?.lease?.ticket_id),
      ).toMatchObject({
        status: 'released',
        active_resources: [],
        blocked_resources: [],
        expires_at: null,
      });
      expect(
        reserved.ledger?.claims.filter((claim) => claim.ticket_id === f.initial.work?.lease?.ticket_id),
      ).toMatchObject([{ status: 'released', resources: ['file:src/task.ts', ...retainedResources].sort() }]);

      const predecessors = requiredValue(reserved.ledger, 'Issued ledger').tickets.filter((ticket) =>
        [f.initial.work?.lease?.ticket_id, predecessor.work?.lease?.ticket_id].includes(ticket.ticket_id),
      );

      expect(predecessors).toHaveLength(2);

      for (const prior of predecessors) {
        expect(prior).toMatchObject({
          status: 'released',
          active_resources: [],
          blocked_resources: [],
          expires_at: null,
        });
        expect(reserved.ledger?.claims.filter((claim) => claim.ticket_id === prior.ticket_id)).toMatchObject([
          { status: 'released', resources: prior.exclusive_resources },
        ]);
      }

      expect(await f.store.issueTaskSourceBindingOperation(input)).toEqual({
        ...issued,
        status: 'already_issued',
        command_argv: null,
      });
      expect(f.store.inspectTaskSourceBindingAction(observation)).toEqual({ ...issued, command_argv: null });
      expect(policy).toHaveBeenCalledTimes(1);

      const unknown = {
        ...taskSourceBindingReport(f.request, 'native-unit-unknown', 'unknown', null),
        reason: 'controlled cooperative report, no command executed',
      };

      expect(() =>
        f.store.reportTaskSourceBindingOperation({
          ...input,
          expectedActionStateVersion: { ...version, revision: version.revision + 1 },
          report: unknown,
        }),
      ).toThrow('task source report action CAS is stale');
      expect(f.store.inspectTaskSourceBindingAction(observation)).toEqual({ ...issued, command_argv: null });

      const uncertain = f.store.reportTaskSourceBindingOperation({
        ...input,
        expectedActionStateVersion: version,
        report: unknown,
      });

      const uncertainVersion = { revision: version.revision + 1, digest: canonicalJsonDigest(uncertain.action) };
      expect(uncertain).toMatchObject({
        status: 'unknown',
        command_argv: null,
        state_version: uncertainVersion,
        action: { status: 'unknown', report: unknown, recovery_report: null, revision: 2 },
      });
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
      expect(f.store.inspectTaskSourceBindingAction(observation)).toEqual(uncertain);
      expectUnknownBinding();
      expect(await f.store.issueTaskSourceBindingOperation(input)).toEqual({ ...uncertain, status: 'already_issued' });
      expect(policy).toHaveBeenCalledTimes(1);
      expect(() =>
        f.store.reportTaskSourceBindingOperation({
          ...input,
          expectedActionStateVersion: uncertainVersion,
          report: unknown,
        }),
      ).toThrow('uncertain task source action accepts only one later observed recovery report');

      if (!reserved.workVersion || !reserved.ledgerVersion) throw new Error('Expected native reservation CAS.');

      const second = {
        ...f.request,
        operation_id: 'blocked-second-operation',
        request_id: 'blocked-second-request',
        expected_host: { ...f.request.expected_host, work: reserved.workVersion, ledger: reserved.ledgerVersion },
      };

      f.store.prepareTaskSourceBindingOperation({
        request: second,
        identity: f.identity,
        verifyCurrent: f.trustedVerifyCurrent,
      });
      await Promise.resolve(
        expect(f.store.issueTaskSourceBindingOperation({ request: second, identity: f.identity })).rejects.toThrow(
          'TaskSource resources are already claimed',
        ),
      );
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
      expect(
        f.database
          .query<{ count: number }, []>('SELECT count(*) AS count FROM agent_host_task_source_binding_action')
          .get()?.count,
      ).toBe(1);
      expect(f.store.inspectTaskSourceBindingAction(observation)).toEqual(uncertain);
      expect(f.store.readWorkSessionJournal(f.identity)?.version).toEqual(f.request.expected_host.journal.version);
      expect(existsSync(sourceRoot)).toBe(false);
      markCompleted();
    },
    (completed) => [
      () => {
        f.close(false, completed() ? 'expected UNKNOWN' : 'failed');
      },
    ],
  );
};

const historicalActions = async (reportMode: 'direct' | 'recovered-unknown') => {
  const deadline = performance.now() + 5_000;
  preserveFixture('case failed or timed out');
  mkdirSync(path.join(root, 'src'), { recursive: true });
  writeFileSync(path.join(root, 'src/task.ts'), 'host');
  const sourceScope = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['src/task.ts']);

  const f = createTaskSourceHostFixture({
    sourceScope,
    configuredHost: { repositoryRoot: root, identity: { ...identity } },
    policyVerifier: async ({ request }) => trustedTaskSourcePolicyDecision(request),
  });

  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const taskRoot = requiredValue(f.request.source_root, 'task source root');
    mkdirSync(path.join(taskRoot, 'src'), { recursive: true });
    writeFileSync(path.join(taskRoot, 'src/task.ts'), 'task');

    const input = {
      identity: f.identity,
      threadId: f.request.thread_id,
      attempt: 1,
      canonicalHostRoot: root,
      paths: ['src/task.ts'],
    };

    const hostEntry = {
      path: 'src/task.ts',
      exists: true,
      bytes: 4,
      sha256: createHash('sha256').update('host').digest('hex'),
    };

    const taskEntry = { ...hostEntry, sha256: createHash('sha256').update('task').digest('hex') };
    const readHistory = () => f.store.snapshotHistoricalTaskSourceSources(input);
    const currentBinding = () => f.store.readCurrentTaskSourceBinding(f.identity, f.request.thread_id, 1);

    const expectTaskEntry = () => {
      expect(readHistory().entries).toEqual([taskEntry]);
    };

    const expectHostEntry = () => {
      expect(readHistory().entries).toEqual([hostEntry]);
    };

    expectHostEntry();
    expect(() =>
      f.store.snapshotCurrentTaskSourceSources(f.identity, f.request.thread_id, ['src/task.ts', 'src/task.ts.bak'], 1),
    ).toThrow('task source snapshot paths exceed current Work scope');
    const beforeReadSchema = sqliteSchemaRows(f.database);
    expect(currentBinding()).toBeNull();
    expect(sqliteSchemaRows(f.database)).toEqual(beforeReadSchema);
    const { branch_ref: _branch, ...inspectBase } = f.request;

    const inspectRequest = {
      ...inspectBase,
      operation: 'inspect' as const,
      operation_id: 'historical-source-inspect',
      request_id: 'historical-source-inspect-request',
      source_root: root,
    };

    const inspectInput = { request: inspectRequest, identity: f.identity };
    f.store.prepareTaskSourceBindingOperation({ ...inspectInput, verifyCurrent: f.trustedVerifyCurrent });
    expect((await f.store.issueTaskSourceBindingOperation(inspectInput)).status).toBe('issued');

    const inspectVersion = requiredValue(
      taskSourceBindingActionVersion(f.database, inspectRequest.operation_id),
      'historical fixture inspection version',
    );

    const inspected = f.store.reportTaskSourceBindingOperation({
      ...inspectInput,
      expectedActionStateVersion: inspectVersion,
      report: taskSourceBindingReport(
        inspectRequest,
        'cooperative-unit-host-inspected',
        'observed',
        createTaskSourceBinding({
          request: inspectRequest,
          source_scope: sourceScope,
          canonical_host_common_dir: path.join(root, '.git'),
          git: {
            source_root: root,
            common_dir: path.join(root, '.git'),
            branch: 'main',
            head: '1'.repeat(40),
            cwd: root,
          },
        }),
      ),
    });

    expect(inspected.status).toBe('reported');
    expect(currentBinding()).toBeNull();
    expect(readHistory()).toEqual(sourceScope);
    f.prepare();
    expectHostEntry();

    if (performance.now() >= deadline) throw new Error('TaskSource setup exhausted its case deadline.');
    const issued = await f.store.issueTaskSourceBindingOperation({ request: f.request, identity: f.identity });
    const issuedVersion = issued.state_version;

    if (!isPlainRecord(issuedVersion) || !isNumberValue(issuedVersion.revision) || !isStringValue(issuedVersion.digest))
      throw new Error('Expected issued TaskSource CAS.');
    let version = { revision: issuedVersion.revision, digest: issuedVersion.digest };
    expect(issued.status).toBe('issued');
    const reserved = f.store.readHostStateSnapshot(f.identity);
    const journalBefore = f.store.readWorkSessionJournal(f.identity);
    expect(readHistory).toThrow('historical task source effect remains issued or unknown');

    const moveAction = f.database.query(
      'UPDATE agent_host_task_source_binding_action SET workspace_id=? WHERE workspace_id=? AND operation_id=?',
    );

    const workspace = f.store.workspaceId;
    const foreign = workspace + '-other';
    expect(moveAction.run(foreign, workspace, f.request.operation_id).changes).toBe(1);

    try {
      expect(currentBinding).toThrow(/^reserved task source ticket has no retained effect record$/u);
      expect(readHistory).toThrow(/^historical reserved task source ticket has no retained effect record$/u);
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
    } finally {
      expect(moveAction.run(workspace, foreign, f.request.operation_id).changes).toBe(1);
    }

    const unknownReport: TaskSourceBindingReport | null =
      reportMode === 'recovered-unknown'
        ? {
            ...taskSourceBindingReport(f.request, 'cooperative-unit-pending-observation', 'unknown', null),
            reason: 'fresh fixture observation pending; no command executed',
          }
        : null;

    if (unknownReport) {
      installLedgerRolloverSchemaOnCopy(f.database, sha256Hex(f.database.serialize()));
      f.database.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(workspace);

      const uncertain = f.store.reportTaskSourceBindingOperation({
        request: f.request,
        identity: f.identity,
        expectedActionStateVersion: version,
        report: unknownReport,
      });

      const uncertainVersion = requiredValue(
        taskSourceBindingActionVersion(f.database, f.request.operation_id),
        'fresh unknown action version',
      );

      expect(uncertain).toMatchObject({
        status: 'unknown',
        command_argv: null,
        state_version: uncertainVersion,
        action: { report: unknownReport, recovery_report: null },
      });
      expect(uncertainVersion).toEqual({
        revision: version.revision + 1,
        digest: canonicalJsonDigest(uncertain.action),
      });
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
      expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
      expect(readHistory).toThrow('historical task source effect remains issued or unknown');
      version = uncertainVersion;
    }

    const report = taskSourceBindingReport(
      f.request,
      'cooperative-unit-observed',
      'observed',
      createTaskSourceBinding({
        request: f.request,
        source_scope: requiredValue(f.journal.source_scope, 'journal scope'),
        canonical_host_common_dir: path.join(root, '.git'),
        git: {
          source_root: taskRoot,
          common_dir: path.join(root, '.git'),
          branch: 'codex/task-source',
          head: '1'.repeat(40),
          cwd: taskRoot,
        },
      }),
    );

    const reportInput = { request: f.request, identity: f.identity, expectedActionStateVersion: version, report };
    expect(() =>
      f.store.reportTaskSourceBindingOperation({
        ...reportInput,
        expectedActionStateVersion: { ...version, revision: version.revision + 1 },
      }),
    ).toThrow('task source report action CAS is stale');
    const observed = f.store.reportTaskSourceBindingOperation(reportInput);
    expect(f.store.readHostStateSnapshot(f.identity).ledgerVersion).toEqual(reserved.ledgerVersion);

    // Restore the injected marker before the independent peer-admission checks.
    if (unknownReport)
      expect(f.database.query('DELETE FROM agent_host_ledger_drain WHERE workspace_id=?').run(workspace).changes).toBe(
        1,
      );

    expect(observed).toMatchObject({
      status: 'reported',
      command_argv: null,
      action: {
        status: 'reported',
        report: unknownReport ?? report,
        recovery_report: unknownReport ? report : null,
        revision: version.revision + 1,
      },
    });
    expect(f.store.reportTaskSourceBindingOperation(reportInput)).toEqual(observed);
    expectTaskEntry();
    expect(currentBinding).toThrow('current task Source bytes differ from the durable Host journal scope');
    const beforeHealthyRead = readFixtureHostRows(f.database);
    writeFileSync(path.join(taskRoot, 'src/task.ts'), 'host');
    let healthyReadFailure: { error: unknown } | undefined;

    try {
      const current = presentSnapshot(reserved);

      const pendingInput = {
        identity: f.identity,
        request: {
          ...f.request,
          operation_id: 'historical-source-unissued',
          request_id: 'historical-source-unissued-request',
          source_root: path.join(f.root, 'unissued-task-source'),
          branch_ref: 'refs/heads/codex/unissued-task-source',
          expected_host: {
            ...f.request.expected_host,
            work: current.workVersion,
            ledger: current.ledgerVersion,
            maintenance_generation: current.maintenanceGeneration,
          },
        },
        verifyCurrent: f.trustedVerifyCurrent,
      };

      const pending = f.store.prepareTaskSourceBindingOperation(pendingInput);
      expect(pending.status).toBe('prepared');
      expect(f.store.prepareTaskSourceBindingOperation(pendingInput)).toEqual(pending);
      expect(currentBinding()).toEqual(report.binding);
      expect(readHistory()).toEqual(sourceScope);
      expect(f.store.inspectTaskSourceBindingOperation(pendingInput)).toEqual({ ...pending, status: 'inspected' });
      expect(f.store.inspectTaskSourceBindingAction(pendingInput)).toMatchObject({
        status: 'prepared',
        action: null,
        state_version: null,
        command_argv: null,
      });

      const actionRows = f.database.query('SELECT * FROM agent_host_task_source_binding_action ORDER BY operation_id');

      const beforeDuplicateIssue = actionRows.all();
      await expectRejection(
        f.store.issueTaskSourceBindingOperation({ request: pendingInput.request, identity: pendingInput.identity }),
        /this TaskSource attempt already has a reported observed binding/,
      );
      expect(actionRows.all()).toEqual(beforeDuplicateIssue);
      expect(f.store.inspectTaskSourceBindingOperation(pendingInput)).toEqual({ ...pending, status: 'inspected' });
      expect(f.store.inspectTaskSourceBindingAction(pendingInput)).toMatchObject({
        status: 'prepared',
        action: null,
      });
      expect(existsSync(pendingInput.request.source_root)).toBe(false);
      expect(readFixtureHostRows(f.database)).toEqual(beforeHealthyRead);
      expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
    } catch (error) {
      healthyReadFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            writeFileSync(path.join(taskRoot, 'src/task.ts'), 'task');
          },
        ],
        healthyReadFailure,
      );
    }

    expectTaskEntry();
    expect(readFileSync(path.join(root, 'src/task.ts'), 'utf8')).toBe('host');

    for (const [changed, reason] of [
      [{ attempt: 0 }, 'historical task source read context is invalid'],
      [{ canonicalHostRoot: taskRoot }, 'historical task source canonical Host root differs'],
      [{ threadId: 'foreign-owner' }, 'historical task source original owner differs'],
      [{ paths: [] }, 'historical task source paths differ from original fingerprint scope'],
      [{ attempt: 2 }, 'historical task source original journal is missing or changed'],
    ] as const) {
      expect(() => f.store.snapshotHistoricalTaskSourceSources({ ...input, ...changed })).toThrow(reason);
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
    }

    expect(() => f.database.transaction(() => readHistory()).deferred()).toThrow(
      'historical task source read context is invalid',
    );

    const actionRow = requiredValue(
      f.database
        .query<{ payload: string; digest: string }, [string]>(
          'SELECT payload,digest FROM agent_host_task_source_binding_action WHERE operation_id=?',
        )
        .get(f.request.operation_id),
      'retained action',
    );

    const updateAction = f.database.query(
      'UPDATE agent_host_task_source_binding_action SET payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND digest=?',
    );

    const writeAction = (payload: string, digest: string, expected: string) => {
      expect(updateAction.run(payload, digest, f.store.workspaceId, f.request.operation_id, expected).changes).toBe(1);
    };

    const checkCorruptAction = (reason: string, restore: () => undefined, verifyJournal = false) => {
      let failure: { error: unknown } | undefined;

      try {
        expect(readHistory).toThrow(reason);
        expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);

        if (verifyJournal) expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
      } catch (error) {
        failure = { error };
        throw error;
      } finally {
        completeOwnedCleanup([restore], failure);
      }
    };

    for (const [patch, reason] of [
      [{ revision: 90 }, 'historical task source action/preparation integrity differs'],
      [{ created_at: 'not-a-date' }, 'historical task source action/preparation integrity differs'],
      [{ status: 'unknown' }, 'historical task source effect remains issued or unknown'],
      [{ report_digest: '0'.repeat(64) }, 'historical task source has no valid retained observed result'],
      ...(unknownReport
        ? ([
            [
              { recovery_report_digest: '0'.repeat(64) },
              'historical task source has no valid retained observed result',
            ],
            [
              { report, report_digest: canonicalJsonDigest(report) },
              'historical task source effect remains issued or unknown',
            ],
          ] as const)
        : []),
    ] as const) {
      const changed = { ...parseJsonRecord(actionRow.payload), ...patch };
      const changedDigest = canonicalJsonDigest(changed);
      writeAction(canonicalJson(changed), changedDigest, actionRow.digest);
      checkCorruptAction(reason, () => {
        writeAction(actionRow.payload, actionRow.digest, changedDigest);
      });

      expectTaskEntry();
    }

    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
    expect(f.store.reportTaskSourceBindingOperation(reportInput)).toEqual(observed);

    const changeActionRequest = f.database.query(
      'UPDATE agent_host_task_source_binding_action SET request_id=? WHERE workspace_id=? AND operation_id=? AND request_id=?',
    );

    const mismatchedRequest = 'historical-action-foreign-request';

    const setActionRequest = (request: string, expected: string) =>
      changeActionRequest.run(request, f.store.workspaceId, f.request.operation_id, expected).changes;

    expect(setActionRequest(mismatchedRequest, f.request.request_id)).toBe(1);
    checkCorruptAction(
      'historical task source action/preparation integrity differs',
      () => {
        expect(setActionRequest(f.request.request_id, mismatchedRequest)).toBe(1);
      },
      true,
    );

    expectTaskEntry();
    const peer = f.seedPeerReservation({ workId: 'historical-source-peer', executionOnly: true });
    const peerHost = presentSnapshot(peer.host);
    const peerRoot = path.join(f.root, 'foreign-unissued-task-source');

    const peerRequest: TaskSourceBindingRequest = {
      ...f.request,
      operation_id: 'foreign-source-prepared',
      request_id: 'foreign-source-prepared-request',
      work_id: peer.identity.work_id,
      thread_id: peer.thread_id,
      source_root: peerRoot,
      branch_ref: 'refs/heads/codex/foreign-unissued-source',
      expected_host: {
        work: peerHost.workVersion,
        ledger: peerHost.ledgerVersion,
        journal: { attempt: 1, version: peer.journal.version },
        maintenance_generation: peerHost.maintenanceGeneration,
      },
    };

    const peerPrepared = f.store.prepareTaskSourceBindingOperation({
      request: peerRequest,
      identity: peer.identity,
      verifyCurrent: f.trustedVerifyCurrent,
    });

    expect(peerPrepared.status).toBe('prepared');
    const withPeerRows = readFixtureHostRows(f.database);

    const preparedPeerRows = f.database.query(
      'SELECT * FROM agent_host_task_source_binding_operation ORDER BY operation_id',
    );

    const withPeerPreparations = preparedPeerRows.all();
    expect(f.store.readCurrentTaskSourceBinding(peer.identity, peer.thread_id, 1)).toBeNull();
    expect(currentBinding).toThrow('current task Source bytes differ from the durable Host journal scope');
    expectTaskEntry();
    expect(readFixtureHostRows(f.database)).toEqual(withPeerRows);
    expect(preparedPeerRows.all()).toEqual(withPeerPreparations);
    expect(existsSync(peerRoot)).toBe(false);
    const renewalBefore = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
    const renewalJournal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'TaskSource renewal journal');
    const renewalLease = requiredValue(renewalBefore.work.lease, 'TaskSource renewal lease');
    expect(() =>
      f.store.renewActiveLocalLease({
        identity: f.identity,
        attempt: f.request.attempt,
        nativeSessionHandle: f.request.thread_id,
        generation: renewalLease.generation,
        expectedWork: renewalBefore.workVersion,
        expectedLedger: renewalBefore.ledgerVersion,
        expectedJournal: renewalJournal.version,
        expectedMaintenanceGeneration: renewalBefore.maintenanceGeneration,
        verifyCurrent: (work, journal, sourceRoot) => {
          expect(work).toEqual(renewalBefore.work);
          expect(journal).toEqual(renewalJournal.state);
          expect(sourceRoot).toBe(requiredValue(report.binding, 'Observed TaskSource binding').source_root);
          throw new Error('controlled TaskSource renewal source verification refusal');
        },
      }),
    ).toThrow('controlled TaskSource renewal source verification refusal');
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(renewalBefore);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(renewalJournal);
    expect(readFixtureHostRows(f.database)).toEqual(withPeerRows);
    expect(preparedPeerRows.all()).toEqual(withPeerPreparations);

    const successorJournal = { ...f.journal, attempt: input.attempt + 1, run_id: 'historical-source-successor' };
    expect(
      f.database
        .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
        .run(
          f.store.workspaceId,
          f.identity.work_id,
          successorJournal.attempt,
          1,
          canonicalJson(successorJournal),
          canonicalJsonDigest(successorJournal),
        ).changes,
    ).toBe(1);
    const withSuccessor = readFixtureHostRows(f.database);

    const retainedActions = f.database.query(
      'SELECT * FROM agent_host_task_source_binding_action ORDER BY operation_id',
    );

    const actionBeforeSuccessorRead = retainedActions.all();
    expect(f.store.readCurrentTaskSourceBinding(f.identity, input.threadId, successorJournal.attempt)).toBeNull();
    expect(
      f.store.snapshotHistoricalTaskSourceSources({ ...input, attempt: successorJournal.attempt }).entries,
    ).toEqual([hostEntry]);
    expectTaskEntry();
    expect(readFixtureHostRows(f.database)).toEqual(withSuccessor);
    expect(retainedActions.all()).toEqual(actionBeforeSuccessorRead);
    expect(preparedPeerRows.all()).toEqual(withPeerPreparations);
    expect(f.database.inTransaction).toBe(false);
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeDeadlineFixtureClose(
      f,
      completed,
      deadline,
      primaryFailure,
      'TaskSource fixture exhausted its case deadline.',
    );

    if (completed) preserveFixture(false);
  }
};

const policyDenials = async () => {
  const deadline = performance.now() + 5_000;
  const denial = new Error('fixture trusted policy denied');

  type PolicyDecision = Awaited<ReturnType<typeof trustedTaskSourcePolicyDecision>>;

  type InvalidDecision = (allowed: PolicyDecision) => string | null | object;

  const invalidDecisions = {
    null: () => null,
    scalar: () => 'not a policy decision',
    extra: (allowed) => ({ ...allowed, unexpected: true }),
    operation: (allowed) => ({ ...allowed, operation_id: allowed.operation_id + '-foreign' }),
    request: (allowed) => ({ ...allowed, request_id: allowed.request_id + '-foreign' }),
    hash: (allowed) => ({ ...allowed, operation_hash: '0'.repeat(64) }),
    authorization: (allowed) => ({ ...allowed, authorization: undefined }),
    deny: (allowed) => ({ ...allowed, authorization: { decision: 'deny', diagnostics: [] } }),
    'edictum-operation': (allowed) => ({ ...allowed, edictum_operation: undefined }),
    'edictum-hash': (allowed) => ({
      ...allowed,
      edictum_operation: { ...allowed.edictum_operation, operation_hash: '0'.repeat(64) },
    }),
    'edictum-evaluation': (allowed) => ({ ...allowed, edictum_evaluation: undefined }),
    'edictum-action': (allowed) => ({
      ...allowed,
      edictum_evaluation: { ...allowed.edictum_evaluation, action: 'deny' },
    }),
    cas: (allowed) => ({
      ...allowed,
      prepared_record_cas: { ...allowed.prepared_record_cas, operation_id: 'foreign-operation' },
    }),
    preflight: (allowed) => ({ ...allowed, preflight_evidence_digest: 'invalid' }),
    'source-format': (allowed) => ({ ...allowed, source_authorization_sha256: 'invalid' }),
    'source-mismatch': (allowed) => ({ ...allowed, source_authorization_sha256: 'd'.repeat(64) }),
  } satisfies Record<string, InvalidDecision>;

  const invalidModes = Object.values(invalidDecisions);
  let mode: 'throw' | 'allow' | InvalidDecision = 'throw';

  const policy = mock(
    async ({ request }: Parameters<NonNullable<ConstructorParameters<typeof HostStateStore>[8]>['verify']>[0]) => {
      if (mode === 'throw') throw denial;
      const allowed = trustedTaskSourcePolicyDecision(request);

      if (mode === 'allow') return allowed;
      // Deliberately violate the provider's static return contract at its runtime
      // trust boundary; Host must reject the actual malformed bytes/shape.

      // SAFETY: deliberate contract-violating fixture; Host must reject the malformed decision at its runtime trust boundary.
      return mode(allowed) as PolicyDecision;
    },
  );

  const retainedResources = ['execution:task-source-expiry', 'branch:refs/heads/accepted-source'];
  const f = createTaskSourceHostFixture({ policyVerifier: policy, retainedResources });
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    const peer = f.seedPeerReservation();
    const prepared = f.prepare();
    const before = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
    const peerBefore = presentSnapshot(f.store.readHostStateSnapshot(peer.identity));
    const journalBefore = f.store.readWorkSessionJournal(f.identity);
    const nativeBefore = readFixtureHostRows(f.database);

    const preparedRows = f.database.query(
      'SELECT * FROM agent_host_task_source_binding_operation ORDER BY operation_id',
    );

    const originalPreparedRows = preparedRows.all();
    const sourceRoot = path.resolve(requiredValue(f.request.source_root, 'Proposed TaskSource root'));
    expect(existsSync(sourceRoot)).toBe(false);

    for (const value of ['throw', ...invalidModes] as const) {
      mode = value;
      await Promise.resolve(
        expect(f.store.issueTaskSourceBindingOperation({ request: f.request, identity: f.identity })).rejects.toThrow(
          value === 'throw' ? denial : 'task source mutation policy evidence is invalid or denied',
        ),
      );
      // Exact validated native beforeimages cover Work, ledger and Journal
      // without re-decoding their full histories for every policy alternative.
      expect(readFixtureHostRows(f.database)).toEqual(nativeBefore);
      expect(preparedRows.all()).toEqual(originalPreparedRows);
      expect(existsSync(sourceRoot)).toBe(false);
      expect(taskSourceBindingSideTables(f.database)).toEqual([]);
    }

    expect(policy).toHaveBeenCalledTimes(invalidModes.length + 1);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
    expect(f.prepare()).toEqual(prepared);
    mode = 'allow';
    const queued = await f.store.issueTaskSourceBindingOperation({ request: f.request, identity: f.identity });
    expect(queued).toEqual({
      schema: 'TaskSourceBindingActionResult/v1',
      status: 'queued',
      operation_id: f.request.operation_id,
      request_id: f.request.request_id,
      action: null,
      state_version: null,
      command_argv: null,
    });
    const reserved = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
    const ticketId = `task-source-ticket:${f.request.work_id}:${f.request.attempt}:${f.request.operation_id}`;

    const ticket = requiredValue(
      reserved.ledger.tickets.find((item) => item.ticket_id === ticketId),
      'queued ticket',
    );

    expect(ticket).toMatchObject({
      status: 'queued',
      sequence: 3,
      claim_ids: [],
      active_resources: [],
      expires_at: null,
    });
    expect(ticket.blocked_resources).toEqual(ticket.exclusive_resources);
    expect(ticket.blocked_resources).toContain(`branch:${f.request.branch_ref}`);

    for (const resource of retainedResources) expect(ticket.blocked_resources).toContain(resource);
    const queuedNativeBefore = readFixtureHostRows(f.database);
    const queuedPolicy = requiredValue(policy.mock.calls.at(-1)?.[0], 'native queued policy input');
    // Adverse pure inputs never become persisted Host authority.
    const stalePolicyMessage = 'task source mutation request is stale, same-root, or not a create proposal';

    type PolicyInput = Parameters<typeof createTaskSourceMutationPolicyRequest>[0];

    const expectRejectedPolicy = (
      {
        hostSnapshot = reserved,
        operation = queuedPolicy.operation,
        preparedStateVersion = queuedPolicy.stateVersion,
      }: Partial<PolicyInput>,
      message = stalePolicyMessage,
    ) => {
      expect(() =>
        createTaskSourceMutationPolicyRequest({
          repositoryRoot: queuedPolicy.repositoryRoot,
          operation,
          preparedStateVersion,
          hostSnapshot,
        }),
      ).toThrow(message);
    };

    for (const revision of [reserved.workVersion.revision, f.request.expected_host.work.revision]) {
      const staleRequest = {
        ...f.request,
        expected_host: {
          ...f.request.expected_host,
          work: { revision, digest: '0'.repeat(64) },
        },
      };

      expectRejectedPolicy({ operation: { ...queuedPolicy.operation, request: staleRequest } });
    }

    const addedResources = [
      `branch:${f.request.branch_ref}`,
      `worktree:${process.platform === 'win32' ? sourceRoot.toLocaleLowerCase('en-US') : sourceRoot}`,
    ];

    for (const omitted of addedResources) {
      expect(reserved.work.binding.allowed_resources).toContain(omitted);

      const work = {
        ...reserved.work,
        binding: {
          ...reserved.work.binding,
          allowed_resources: reserved.work.binding.allowed_resources.filter((resource) => resource !== omitted),
        },
      };

      expect(work.binding.allowed_resources).not.toContain(omitted);
      expectRejectedPolicy({
        operation: {
          ...queuedPolicy.operation,
          request: {
            ...f.request,
            expected_host: {
              ...f.request.expected_host,
              work: { ...f.request.expected_host.work, digest: '0'.repeat(64) },
            },
          },
        },
        hostSnapshot: { ...reserved, work },
      });
    }

    const predecessorId = requiredLease(reserved.work).ticket_id;
    const malformedLedger = clone(reserved.ledger);

    const malformedPredecessor = requiredValue(
      malformedLedger.tickets.find((entry) => entry.ticket_id === predecessorId),
      'malformed DTO predecessor',
    );

    expect(Reflect.deleteProperty(malformedPredecessor, 'ticket_id')).toBe(true);
    expect(Object.hasOwn(malformedPredecessor, 'ticket_id')).toBe(false);

    const adverseHosts: {
      hostSnapshot: PolicyInput['hostSnapshot'];
      message: string;
    }[] = [
      { hostSnapshot: { ...reserved, work: null }, message: stalePolicyMessage },
      { hostSnapshot: { ...reserved, ledger: null }, message: stalePolicyMessage },
      {
        hostSnapshot: { ...reserved, work: { ...reserved.work, lease: null }, ledger: malformedLedger },
        message: stalePolicyMessage,
      },
    ];

    const activePeerClaim = requiredValue(
      reserved.ledger.claims.find((claim) => claim.status === 'active'),
      'existing active queued-policy peer claim',
    );

    expect(activePeerClaim.ticket_id).not.toBe(ticketId);
    adverseHosts.push({
      hostSnapshot: {
        ...reserved,
        ledger: {
          ...reserved.ledger,
          claims: reserved.ledger.claims.map((claim) =>
            claim.claim_id === activePeerClaim.claim_id ? { ...claim, ticket_id: ticketId } : claim,
          ),
        },
      },
      message: 'queued TaskSource ticket has active or incomplete ownership',
    });

    for (const key of ['repository_id', 'project_ids', 'integrations_digest'] as const) {
      const binding = clone(reserved.work.binding);
      expect(Reflect.deleteProperty(binding, key)).toBe(true);
      expect(Object.hasOwn(binding, key)).toBe(false);
      adverseHosts.push({
        hostSnapshot: { ...reserved, work: { ...reserved.work, binding } },
        message: key === 'project_ids' ? 'work identity project ids invalid' : 'work identity invalid',
      });
    }

    const projectIds = requiredValue(reserved.work.binding.project_ids, 'queued Work project IDs');
    const foreignProject = 'zz-foreign-project';
    expect(projectIds).not.toContain(foreignProject);
    adverseHosts.push({
      hostSnapshot: {
        ...reserved,
        work: {
          ...reserved.work,
          binding: { ...reserved.work.binding, project_ids: [...projectIds, foreignProject].sort() },
        },
      },
      message: 'TaskSource coordination ticket differs from its exact request',
    });

    for (const { hostSnapshot, message } of adverseHosts) expectRejectedPolicy({ hostSnapshot }, message);

    expectRejectedPolicy({
      operation: {
        ...queuedPolicy.operation,
        request: {
          ...f.request,
          expected_host: { ...f.request.expected_host, work: reserved.workVersion },
        },
      },
      preparedStateVersion: { ...queuedPolicy.stateVersion, revision: queuedPolicy.stateVersion.revision + 1 },
    });
    // These snapshots are adverse pure inputs, never persisted or supplied as current Host authority.

    const adverseLedgers: readonly { ledger: CoordinationLedger; message: string }[] = [
      {
        ledger: {
          ...reserved.ledger,
          tickets: reserved.ledger.tickets.map((entry) =>
            entry.ticket_id === ticketId
              ? {
                  ...entry,
                  status: 'released',
                  claim_ids: [],
                  active_resources: [],
                  blocked_resources: [],
                  expires_at: null,
                }
              : entry,
          ),
        },
        message: 'TaskSource ticket is terminal or not ready for issue',
      },
      ...[predecessorId, ticketId].map((omitted) => ({
        ledger: { ...reserved.ledger, tickets: reserved.ledger.tickets.filter((entry) => entry.ticket_id !== omitted) },
        message: stalePolicyMessage,
      })),
    ];

    for (const { ledger, message } of adverseLedgers)
      expectRejectedPolicy({ hostSnapshot: { ...reserved, ledger } }, message);
    expect(readFixtureHostRows(f.database)).toEqual(queuedNativeBefore);
    expect(preparedRows.all()).toEqual(originalPreparedRows);
    expect(existsSync(sourceRoot)).toBe(false);
    expect(reserved.ledger.tickets.find((item) => item.ticket_id === before.work.lease?.ticket_id)).toEqual(
      before.ledger.tickets.find((item) => item.ticket_id === before.work.lease?.ticket_id),
    );
    expect(reserved.ledger.claims.filter((claim) => claim.ticket_id === before.work.lease?.ticket_id)).toEqual(
      before.ledger.claims.filter((claim) => claim.ticket_id === before.work.lease?.ticket_id),
    );
    expect(reserved.work.lease).toEqual(before.work.lease);
    expect(reserved.ledger.claims.filter((claim) => claim.ticket_id === ticketId)).toEqual([]);
    expect(f.store.readHostStateSnapshot(peer.identity).work).toEqual(peerBefore.work);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
    expect(await f.store.issueTaskSourceBindingOperation({ request: f.request, identity: f.identity })).toEqual(queued);
    expect(policy).toHaveBeenCalledTimes(invalidModes.length + 3);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(reserved);
    expect(f.store.readHostStateSnapshot(peer.identity).work).toEqual(peerBefore.work);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journalBefore);
    expect(f.prepare()).toEqual(prepared);
    expect(taskSourceBindingSideTables(f.database)).toEqual([]);

    if (performance.now() >= deadline) throw new Error('TaskSource queued retry exhausted its case deadline');
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeDeadlineFixtureClose(
      f,
      completed,
      deadline,
      primaryFailure,
      'TaskSource queued retry cleanup exhausted its deadline',
    );
  }
};

const promoteQueue = async () => {
  const deadline = performance.now() + 5_000;

  const policy = trustedTaskSourcePolicy();

  const f = createTaskSourceHostFixture({ policyVerifier: policy });
  await withCompletedFixtureCleanup(
    async (markCompleted) => {
      const peer = f.seedPeerReservation();
      f.prepare();
      const input = { request: f.request, identity: f.identity };
      expect((await f.store.issueTaskSourceBindingOperation(input)).status).toBe('queued');

      const resourceRows = () =>
        f.database
          .query('SELECT * FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?')
          .all(f.store.workspaceId, f.request.operation_id);

      const queuedResources = resourceRows();
      expect(queuedResources).toHaveLength(1);

      const queuedResult = {
        status: 'queued',
        action: null,
        state_version: null,
        command_argv: null,
      };

      expect(await f.store.issueTaskSourceBindingOperation(input)).toMatchObject(queuedResult);
      expect(resourceRows()).toEqual(queuedResources);
      const queued = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
      const firstTicketId = `task-source-ticket:${f.request.work_id}:${f.request.attempt}:${f.request.operation_id}`;

      const firstTicketBefore = requiredValue(
        queued.ledger.tickets.find((ticket) => ticket.ticket_id === firstTicketId),
        'first queued ticket',
      );

      const peerBefore = presentSnapshot(f.store.readHostStateSnapshot(peer.identity));
      expect(peer.journal.state.items).toEqual([]);
      expect(peer.journal.state.completed).toEqual([]);

      const released = presentSnapshot(
        suspendLocalWork({
          store: f.store,
          identity: peer.identity,
          journal: peer.journal,
          expectedWork: peerBefore.workVersion,
          expectedLedger: queued.ledgerVersion,
          expectedMaintenanceGeneration: queued.maintenanceGeneration,
          nativeSessionHandle: peer.thread_id,
          userRequestPointer: 'fixture:release-idle-task-source-peer',
          requestIntent: 'next_work',
          documentationContext: {
            repository_root: f.root,
            repository_id: peer.identity.repository_id,
            project_id: requiredValue(peer.identity.project_ids[0], 'peer project'),
            work_id: peer.identity.work_id,
          },
        }),
      );

      expect(released.work.lease).toBeNull();
      expect(released.work.execution.status).toBe('suspended');
      expect(
        released.ledger.tickets.find((ticket) => ticket.ticket_id === peerBefore.work.lease?.ticket_id),
      ).toMatchObject({
        status: 'released',
        active_resources: [],
        blocked_resources: [],
        expires_at: null,
      });
      expect(
        released.ledger.claims
          .filter((claim) => claim.ticket_id === peerBefore.work.lease?.ticket_id)
          .map((claim) => claim.status),
      ).toEqual(['released']);
      const waiter = f.seedPeerReservation({ workId: 'task-source-waiter', executionOnly: true });
      const current = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
      const waiterBefore = presentSnapshot(f.store.readHostStateSnapshot(waiter.identity));
      expect(current.work).toEqual(queued.work);

      const laterRequest = {
        ...f.request,
        operation_id: f.request.operation_id + '-later',
        request_id: f.request.request_id + '-later',
        work_id: waiter.identity.work_id,
        thread_id: waiter.thread_id,
        expected_host: {
          ...f.request.expected_host,
          work: waiterBefore.workVersion,
          ledger: current.ledgerVersion,
          journal: { attempt: 1, version: waiter.journal.version },
          maintenance_generation: current.maintenanceGeneration,
        },
      };

      const laterInput = { request: laterRequest, identity: waiter.identity };
      f.store.prepareTaskSourceBindingOperation({ ...laterInput, verifyCurrent: f.trustedVerifyCurrent });
      expect((await f.store.issueTaskSourceBindingOperation(laterInput)).status).toBe('queued');
      const withWaiter = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
      const waitingOwner = presentSnapshot(f.store.readHostStateSnapshot(waiter.identity));
      const laterTicketId = `task-source-ticket:${laterRequest.work_id}:${laterRequest.attempt}:${laterRequest.operation_id}`;

      const laterTicketBefore = requiredValue(
        withWaiter.ledger.tickets.find((ticket) => ticket.ticket_id === laterTicketId),
        'later queued ticket',
      );

      expect(laterTicketBefore.sequence).toBeGreaterThan(firstTicketBefore.sequence);
      expect(laterTicketBefore.status).toBe('queued');
      expect(laterTicketBefore.claim_ids).toEqual([]);
      expect(withWaiter.work.lease).toEqual(queued.work.lease);
      expect(withWaiter.ledger.tickets.find((ticket) => ticket.ticket_id === firstTicketId)).toEqual(firstTicketBefore);
      const issued = await f.store.issueTaskSourceBindingOperation(input);
      expect(issued.status).toBe('issued');
      expect(resourceRows()).toEqual(queuedResources);
      expect(issued.command_argv).not.toBeNull();
      const after = presentSnapshot(f.store.readHostStateSnapshot(f.identity));
      expect(after.work.lease?.ticket_id).toBe(firstTicketId);

      const promoted = requiredValue(
        after.ledger.tickets.find((ticket) => ticket.ticket_id === firstTicketId),
        'promoted first ticket',
      );

      expect(promoted).toMatchObject({
        status: 'active',
        sequence: firstTicketBefore.sequence,
        exclusive_resources: firstTicketBefore.exclusive_resources,
        active_resources: firstTicketBefore.exclusive_resources,
        blocked_resources: [],
      });
      const claims = after.ledger.claims.filter((claim) => claim.ticket_id === firstTicketId);
      expect(claims).toHaveLength(1);
      expect(claims[0]).toMatchObject({ status: 'active', resources: promoted.exclusive_resources });
      expect(promoted.claim_ids).toEqual([requiredValue(claims[0], 'promoted claim').claim_id]);
      expect(after.ledger.tickets.find((ticket) => ticket.ticket_id === laterTicketId)).toEqual(laterTicketBefore);
      expect(after.ledger.claims.filter((claim) => claim.ticket_id === laterTicketId)).toEqual([]);
      expect(f.store.readHostStateSnapshot(peer.identity).work).toEqual(released.work);
      expect(f.store.readHostStateSnapshot(waiter.identity).work).toEqual(waitingOwner.work);
      expect(f.store.readWorkSessionJournal(waiter.identity)?.state).toEqual(waiter.journal.state);
      expect(f.store.readWorkSessionJournal(peer.identity)?.state).toEqual(peer.journal.state);
      expect(f.store.readWorkSessionJournal(f.identity)?.state).toEqual(f.journal);
      expect(await f.store.issueTaskSourceBindingOperation(input)).toEqual({
        ...issued,
        status: 'already_issued',
        command_argv: null,
      });
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
      expect(resourceRows()).toEqual(queuedResources);
      const nativeAfter = readFixtureHostRows(f.database);
      const policyInput = requiredValue(policy.mock.calls[0]?.[0], 'First TaskSource policy input');

      const policyRequest = {
        repositoryRoot: policyInput.repositoryRoot,
        operation: policyInput.operation,
        preparedStateVersion: policyInput.stateVersion,
        hostSnapshot: after,
      };

      expect(createTaskSourceMutationPolicyRequest(policyRequest).operation_id).toBe(f.request.operation_id);
      expect(() =>
        createTaskSourceMutationPolicyRequest({
          ...policyRequest,
          hostSnapshot: {
            ...after,
            ledger: {
              ...after.ledger,
              tickets: after.ledger.tickets.filter((ticket) => ticket.ticket_id !== queued.work.lease?.ticket_id),
            },
          },
        }),
      ).toThrow('task source mutation request is stale, same-root, or not a create proposal');
      expect(readFixtureHostRows(f.database)).toEqual(nativeAfter);
      expect(await f.store.issueTaskSourceBindingOperation(laterInput)).toMatchObject(queuedResult);
      expect(readFixtureHostRows(f.database)).toEqual(nativeAfter);
      expect(existsSync(requiredValue(f.request.source_root, 'proposed Source root'))).toBe(false);
      expect(performance.now()).toBeLessThan(deadline);
      markCompleted();
    },
    (completed) => [
      () => {
        f.close(false, completed() ? 'issued promoted proposal without observation; no replay' : 'failed or timed out');

        if (performance.now() >= deadline) throw new Error('TaskSource promotion cleanup exhausted its deadline');
      },
    ],
  );
};

export { unknownActions, historicalActions, policyDenials, promoteQueue };
