import { expect } from 'bun:test';
import { expectRejection } from './expect-rejection.ts';
import { invokeUntrusted } from './untrusted-call.ts';
import { evaluateTaskSourceMutationPolicy } from '../../src/orchestration/source-preflight-operations.ts';
import { Database } from 'bun:sqlite';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, linkSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { linkOutside, readOutsideLink } from '../../tooling/admission-gate-fixture.js';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { HostStateStore, type StateVersion } from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import {
  assertExistingTaskSourceHostDatabase,
  createTaskSourceMutationPolicyRequest,
} from '../../src/orchestration/task-source-binding-operations.ts';
import {
  createTaskSourceBinding,
  resolveCurrentTaskSourceFileRoot,
  resolveTaskSourceFileRoot,
  type TaskSourceBindingRequest,
  type TaskSourceBindingReport,
} from '../../src/orchestration/task-source-binding.ts';
import {
  snapshotAdmittedTaskSources,
  snapshotDeclaredSources,
  type ScopedSourceSnapshot,
} from '../../src/orchestration/scoped-source-snapshot.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  prepare,
  inspect,
  sourceRootFor,
  reportAction,
  request,
  identity,
  journal,
  database,
  selectTaskSource,
  root,
  initial,
  operationRequest,
  store,
  openFixtureDatabase,
  workspace,
  verifyCurrent,
  setPolicyStore,
  allowTaskSourcePolicy,
  issue,
  inspectAction,
  makeWorkAndLedger,
  issueOn,
  reportOn,
  withTaskSourceHostIdentityFixture,
} from './binding-case-state.ts';

function expectInspectedPreparation(prepared: ReturnType<typeof prepare>) {
  const inspected = inspect();
  expect(inspected).toMatchObject({
    schema: 'TaskSourceBindingOperationResult/v1',
    status: 'inspected',
    operation: prepared.operation,
    state_version: prepared.state_version,
  });

  return inspected;
}

function expectSingleBindingRow(db: Database, table: 'operation' | 'action') {
  const row = db
    .query<{ count: number }, []>(
      table === 'operation'
        ? 'SELECT COUNT(*) AS count FROM agent_host_task_source_binding_operation'
        : 'SELECT COUNT(*) AS count FROM agent_host_task_source_binding_action',
    )
    .get();

  assert.ok(row);
  expect(row.count).toBe(1);
}

function expectAbsentBindingTable(db: Database, table: 'operation' | 'action') {
  expect(
    db
      .query<{ name: string }, []>(
        table === 'operation'
          ? "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_task_source_binding_operation'"
          : "SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_task_source_binding_action'",
      )
      .get(),
  ).toBeNull();
}

function fixtureSourceBinding(
  candidate: TaskSourceBindingRequest,
  scope: ScopedSourceSnapshot,
  commonDir: string,
  alternate?: string,
) {
  return createTaskSourceBinding({
    request: candidate,
    source_scope: scope,
    canonical_host_common_dir: commonDir,
    git: {
      source_root: alternate ?? sourceRootFor(candidate),
      common_dir: commonDir,
      branch: 'codex/task-source',
      head: 'a'.repeat(40),
      cwd: alternate ?? sourceRootFor(candidate),
    },
  });
}

function fixtureBindingReport(
  candidate: TaskSourceBindingRequest,
  reportId: string,
  outcome: Pick<TaskSourceBindingReport, 'status' | 'binding' | 'reason'>,
): TaskSourceBindingReport {
  return {
    schema: 'TaskSourceBindingReport/v1',
    operation: candidate.operation,
    operation_id: candidate.operation_id,
    request_id: candidate.request_id,
    report_id: reportId,
    expected_host: candidate.expected_host,
    ...outcome,
  };
}

function reportIssuedBinding(version: StateVersion, report: TaskSourceBindingReport) {
  return reportAction({ request, identity, expectedActionStateVersion: version, report });
}

function captureBindingRows(db: Database, workspaceId: string) {
  const snapshot = (sql: string) => {
    const rows = db.query(sql).all(workspaceId);

    return { rows, expectUnchanged: () => expect(db.query(sql).all(workspaceId)).toEqual(rows) };
  };

  const state = snapshot(
    'SELECT kind,id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? ORDER BY kind,id',
  );

  const session = snapshot(
    'SELECT work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? ORDER BY work_id,attempt',
  );

  const action = snapshot(
    'SELECT operation_id,request_id,revision,payload,digest FROM agent_host_task_source_binding_action WHERE workspace_id=? ORDER BY operation_id',
  );

  const transition = snapshot(
    'SELECT work_id,operation_id,successor_work_revision,payload,digest FROM agent_host_task_source_resource_transition WHERE workspace_id=? ORDER BY work_id,successor_work_revision',
  );

  expect(transition.rows.length).toBeGreaterThan(0);

  return () => {
    state.expectUnchanged();
    session.expectUnchanged();
    action.expectUnchanged();
    transition.expectUnchanged();
  };
}

function closeBindingDatabase(db: Database, fixtureRoot: string, failure: { error: unknown } | undefined) {
  completeOwnedCleanup(
    [
      () => {
        closeWorkspaceDatabaseWithAdmission(db);
        rmSync(fixtureRoot, { recursive: true, force: true });
      },
    ],
    failure,
  );
}

const prepareRetry = () => {
  const prepared = prepare();
  expect(prepared).toMatchObject({
    schema: 'TaskSourceBindingOperationResult/v1',
    status: 'prepared',
    operation_id: request.operation_id,
    request_id: request.request_id,
    operation: {
      schema: 'TaskSourceBindingOperation/v1',
      status: 'prepared',
      operation_id: request.operation_id,
      request_id: request.request_id,
      request,
      authority: {
        source_authorization_sha256: 'c'.repeat(64),
        source_scope_digest: journal.source_scope.digest,
      },
      revision: 1,
    },
  });
  assert.equal(prepared.state_version.revision, 1);
  assert.match(prepared.state_version.digest, /^[a-f0-9]{64}$/);
  expect(prepare()).toEqual(prepared);
  expectInspectedPreparation(prepared);
  expectSingleBindingRow(database, 'operation');
};

const policyDto = async () => {
  selectTaskSource();
  const prepared = prepare();

  const policyInput = {
    repositoryRoot: root,
    operation: prepared.operation,
    preparedStateVersion: prepared.state_version,
  };

  const dto = createTaskSourceMutationPolicyRequest({ ...policyInput, hostSnapshot: initial });

  expect(dto).toMatchObject({
    schema: 'TaskSourceMutationPolicyRequest/v1',
    action: 'source.write',
    operation_id: request.operation_id,
    request_id: request.request_id,
    work_id: request.work_id,
    thread_id: request.thread_id,
    branch_ref: request.branch_ref,
    source_root: sourceRootFor(request),
    proposed_argv: ['git', '-C', root, 'worktree', 'add', '-b', 'codex/task-source', sourceRootFor(request)],
    prepared_record_cas: { operation_id: request.operation_id, state_version: prepared.state_version },
  });
  const { operation_hash, ...unsigned } = dto;
  expect(operation_hash).toBe(canonicalJsonDigest(unsigned));

  const invalidFields = [
    { operation_id: 'invalid id' },
    { request_id: '' },
    { operation_hash: 'x'.repeat(64) },
    { work_id: '' },
    { thread_id: '' },
    { scope_digest: '0' },
    { config_digest: null },
    { branch_ref: 'refs/tags/other' },
    { source_root: 'relative' },
    { proposed_argv: ['git', ''] },
  ];

  for (const { patch, reason } of [
    ...invalidFields.map((patch) => ({ patch, reason: 'task-source policy request is invalid' })),
    { patch: { extra: true, operation_id: '' }, reason: 'task-source policy request has unexpected fields' },
    { patch: { prepared_record_cas: null }, reason: 'task-source prepared-record CAS is invalid' },
  ]) {
    const request = { ...dto, ...patch };
    await expectRejection(
      invokeUntrusted(evaluateTaskSourceMutationPolicy, [{ repositoryRoot: root, request }]),
      reason,
    );
  }

  expect(() =>
    createTaskSourceMutationPolicyRequest({
      ...policyInput,
      hostSnapshot: { ...initial, workVersion: { ...initial.workVersion, digest: 'd'.repeat(64) } },
    }),
  ).toThrow(/stale/);
};

const snapshotBinding = () => {
  const taskRequest = operationRequest({ source_root: path.join(root, 'task-source') });

  const binding = fixtureSourceBinding(taskRequest, journal.source_scope, path.join(root, '.git'));

  const fileContext = {
    canonicalHostRoot: root,
    binding,
    identity,
    attempt: 1,
    threadId: 'thread-1',
    configDigest: taskRequest.config_digest,
    projectContextDigest: taskRequest.project_context_digest,
    sourceScopeDigest: journal.source_scope.digest,
  };

  expect(resolveTaskSourceFileRoot({ ...fileContext })).toBe(sourceRootFor(taskRequest));
  expect(resolveTaskSourceFileRoot({ ...fileContext, binding: null })).toBe(root);
  expect(
    resolveCurrentTaskSourceFileRoot({
      store,
      host: initial,
      canonicalHostRoot: root,
      attempt: 1,
    }),
  ).toBe(root);
  expect(() => resolveTaskSourceFileRoot({ ...fileContext, configDigest: 'f'.repeat(64) })).toThrow(
    /differs from the admitted file context/,
  );

  const calls: Parameters<HostStateStore['snapshotCurrentTaskSourceSources']>[] = [];

  const sourceStore: Pick<HostStateStore, 'snapshotCurrentTaskSourceSources'> = {
    snapshotCurrentTaskSourceSources(...args) {
      calls.push(args);

      return journal.source_scope;
    },
  };

  expect(
    snapshotAdmittedTaskSources({
      store: sourceStore,
      host: initial,
      canonicalHostRoot: root,
      paths: ['src/task.ts'],
      attempt: 1,
    }),
  ).toEqual(journal.source_scope);
  expect(calls).toEqual([[identity, 'thread-1', ['src/task.ts'], 1]]);
};

const denyPayload = () => {
  const prepared = prepare();
  const hostBeforeDenials = store.readHostStateSnapshot(identity);
  const operationBeforeDenials = expectInspectedPreparation(prepared);
  expect(() => prepare(operationRequest({ branch_ref: 'refs/heads/codex/changed' }))).toThrow(/retry changed/);
  const expectedWork = request.expected_host.work;
  assert.ok(expectedWork);

  const stale = operationRequest({
    operation_id: 'task-source-op-stale',
    request_id: 'task-source-request-stale',
    expected_host: {
      ...request.expected_host,
      work: { revision: expectedWork.revision, digest: 'd'.repeat(64) },
    },
  });

  expect(() => prepare(stale)).toThrow(/compare-and-swap conflict/);

  const foreign = operationRequest({
    operation_id: 'task-source-op-foreign',
    request_id: 'task-source-request-foreign',
    thread_id: 'foreign-thread',
  });

  expect(() => prepare(foreign)).toThrow(/active Host owner/);

  expectSingleBindingRow(database, 'operation');
  expect(inspect()).toEqual(operationBeforeDenials);
  expect(store.readHostStateSnapshot(identity)).toEqual(hostBeforeDenials);
};

const inspectLazy = () => {
  expectAbsentBindingTable(database, 'operation');
  expect(inspect()).toMatchObject({ status: 'not_found', operation: null, state_version: null });
  expectAbsentBindingTable(database, 'operation');

  const missing = path.join(root, 'missing-host', 'session-handoff.v1.sqlite');
  expect(() => assertExistingTaskSourceHostDatabase(root, missing)).toThrow(/database is missing/);
  expect(existsSync(path.dirname(missing))).toBe(false);
  expect(existsSync(missing)).toBe(false);
};

const missingWork = () => {
  const emptyRoot = mkdtempSync(path.join(tmpdir(), 'vida-task-source-empty-'));

  const emptyDatabase = openFixtureDatabase(
    emptyRoot,
    path.join(emptyRoot, 'empty.sqlite'),
    deriveWorkspaceId(identity.repository_id, emptyRoot),
  );

  let failure: { error: unknown } | undefined;

  try {
    const emptyStore = new HostStateStore(emptyDatabase, workspace);
    expect(() =>
      emptyStore.prepareTaskSourceBindingOperation({
        request,
        identity,
        verifyCurrent,
      }),
    ).toThrow(/Host work is missing/);
    expectAbsentBindingTable(emptyDatabase, 'operation');
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    closeBindingDatabase(emptyDatabase, emptyRoot, failure);
  }
};

const policyEvidence = async () => {
  selectTaskSource();
  let evaluations = 0;
  setPolicyStore(async (input) => {
    evaluations++;

    return allowTaskSourcePolicy(input);
  });
  prepare();
  const issued = await issue(request);
  expect(issued).toMatchObject({
    schema: 'TaskSourceBindingActionResult/v1',
    status: 'issued',
    command_argv: [['-C', root, 'worktree', 'add', '-b', 'codex/task-source', sourceRootFor(request)]],
    action: {
      schema: 'TaskSourceBindingAction/v1',
      status: 'issued',
      policy_decision: { authorization: { decision: 'allow' }, edictum_evaluation: { action: 'pending_approval' } },
    },
  });
  const retry = await issue(request);
  expect(retry).toMatchObject({ status: 'already_issued', command_argv: null, action: issued.action });
  expect(evaluations).toBe(1);
  expect(inspectAction()).toMatchObject({
    status: 'issued',
    command_argv: null,
    action: issued.action,
  });

  const hooks = path.join(root, 'fixture-empty-hooks');
  mkdirSync(hooks);

  const git = (argv: readonly string[]) => {
    const result = spawnSync('git', ['-c', 'core.hooksPath=' + hooks, ...argv], {
      cwd: root,
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    });

    assert.ifError(result.error);
    assert.equal(result.status, 0, result.stderr);

    return result.stdout;
  };

  git(['init', '--quiet']);
  git([
    '-c',
    'user.name=TaskSource fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--allow-empty',
    '--quiet',
    '-m',
    'Fixture parent',
  ]);
  const commands = issued.command_argv;
  assert.ok(Array.isArray(commands) && commands.length === 1);
  const argv: unknown = commands[0];
  assert.ok(Array.isArray(argv) && argv.every((argument) => isStringValue(argument)));
  git(argv);
  expect(git(['-C', sourceRootFor(request), 'branch', '--show-current']).trim()).toBe('codex/task-source');
};

const policyFirst = async (pendingStatus: 'issued' | 'unknown' | 'malformed_reported' | 'reported_observed') => {
  selectTaskSource();
  setPolicyStore(async () => {
    throw new Error('configured Cedar or Edictum denied');
  });
  prepare();
  await Promise.resolve(expect(issue(request)).rejects.toThrow(/denied/));
  expectAbsentBindingTable(database, 'action');

  setPolicyStore(async (input) => allowTaskSourcePolicy(input));
  const issued = await issue(request);

  if (pendingStatus === 'unknown') {
    reportIssuedBinding(
      issued.state_version,
      fixtureBindingReport(request, 'pending-task-source-unknown', {
        status: 'unknown',
        binding: null,
        reason: 'The issued command outcome is unknown.',
      }),
    );
  }

  if (pendingStatus === 'malformed_reported') {
    // Fault injection in the isolated fixture: a terminal label without a retained result.
    const malformed = { ...issued.action, status: 'reported', revision: issued.state_version.revision + 1 };
    database
      .query(
        'UPDATE agent_host_task_source_binding_action SET revision=?,payload=?,digest=? WHERE workspace_id=? AND operation_id=?',
      )
      .run(
        malformed.revision,
        canonicalJson(malformed),
        canonicalJsonDigest(malformed),
        workspace,
        request.operation_id,
      );
  }

  if (pendingStatus === 'reported_observed') {
    mkdirSync(path.join(root, '.git'));
    mkdirSync(sourceRootFor(request), { recursive: true });

    const binding = fixtureSourceBinding(request, journal.source_scope, path.join(root, '.git'));

    const observedReport = fixtureBindingReport(request, 'pending-task-source-observed', {
      status: 'observed',
      binding,
    });

    assert.ok(observedReport);
    const reported = reportIssuedBinding(issued.state_version, observedReport);
    expect(reportIssuedBinding(issued.state_version, observedReport)).toEqual(reported);
  }

  const latestHost = store.readHostStateSnapshot(identity);
  assert.ok(latestHost.workVersion && latestHost.ledgerVersion);

  const second = operationRequest({
    operation_id: 'task-source-op-2',
    request_id: 'task-source-request-2',
    branch_ref: 'refs/heads/codex/other',
    source_root: sourceRootFor(request),
    expected_host: {
      ...request.expected_host,
      work: latestHost.workVersion,
      ledger: latestHost.ledgerVersion,
      maintenance_generation: latestHost.maintenanceGeneration,
    },
  });

  prepare(second);
  const beforeDeniedIssue = store.readWorkspaceSnapshot();
  await Promise.resolve(
    expect(issue(second)).rejects.toThrow(
      pendingStatus === 'reported_observed'
        ? /already has a reported observed binding/
        : pendingStatus === 'malformed_reported'
          ? /^task source action status differs from its retained report pair$/
          : /already claimed|retained observed result/,
    ),
  );
  expect(store.readWorkspaceSnapshot()).toEqual(beforeDeniedIssue);
  expect(inspectAction(second)).toMatchObject({
    status: 'prepared',
  });

  expectSingleBindingRow(database, 'action');
  expect(issued.status).toBe('issued');

  if (pendingStatus === 'malformed_reported') {
    await Promise.resolve(
      expect(issue(request)).rejects.toThrow(/^task source action status differs from its retained report pair$/),
    );
    expect(() => inspectAction()).toThrow(/^task source action status differs from its retained report pair$/);
    expect(store.readWorkspaceSnapshot()).toEqual(beforeDeniedIssue);
  } else {
    expect((await issue(request)).command_argv).toBeNull();
    expect(inspectAction().command_argv).toBeNull();
  }
};

const unknownReport = async () => {
  selectTaskSource();
  setPolicyStore(async (input) => allowTaskSourcePolicy(input));
  prepare();
  const issued = await issue(request);

  const unknown = fixtureBindingReport(request, 'task-source-report-unknown', {
    status: 'unknown',
    binding: null,
    reason: 'caller outcome was not retained',
  });

  const first = reportIssuedBinding(issued.state_version, unknown);

  expect(first.status).toBe('unknown');
  assert.ok(first.state_version);
  expect((await issue(request)).command_argv).toBeNull();

  const recoveredReport = fixtureBindingReport(request, 'task-source-report-recovered', {
    status: 'observed',
    binding: fixtureSourceBinding(request, journal.source_scope, root),
  });

  const recovered = reportIssuedBinding(first.state_version, recoveredReport);

  expect(recovered).toMatchObject({
    status: 'reported',
    action: { report: unknown, recovery_report: { status: 'observed' } },
  });
  expect(reportIssuedBinding(first.state_version, recoveredReport)).toEqual(recovered);
  expect((await issue(request)).command_argv).toBeNull();
};

const history = async (fault: 'orphan_action' | 'missing_preparation_table' | 'missing_reserved_action') => {
  const historyRoot = mkdtempSync(path.join(tmpdir(), 'vida-historical-task-source-')),
    historyWorkspace = deriveWorkspaceId(identity.repository_id, historyRoot),
    historyDatabase = openFixtureDatabase(historyRoot, path.join(historyRoot, 'host.sqlite'), historyWorkspace);

  let failure: { error: unknown } | undefined;

  try {
    const alternate = path.join(historyRoot, 'task-tree');
    mkdirSync(path.join(historyRoot, '.git'));
    mkdirSync(path.join(historyRoot, 'src'));
    mkdirSync(path.join(alternate, 'src'), { recursive: true });
    writeFileSync(path.join(historyRoot, 'src/task.ts'), 'Original source.\n');
    writeFileSync(path.join(alternate, 'src/task.ts'), 'Original source.\n');

    const originalScope = snapshotDeclaredSources(requireSafeRepositoryAccess(historyRoot), ['src/task.ts']),
      historyStore = new HostStateStore(
        historyDatabase,
        historyWorkspace,
        undefined,
        undefined,
        undefined,
        undefined,
        historyRoot,
        undefined,
        { verify: async (policyInput) => allowTaskSourcePolicy(policyInput) },
      ),
      seed = makeWorkAndLedger(identity, historyWorkspace, originalScope),
      originalHost = historyStore.compareAndSwapHostState({
        expectedWork: seed.expectedWork,
        expectedLedger: seed.expectedLedger,
        nextWork: seed.nextWork,
        nextLedger: seed.nextLedger,
      }),
      historyJournal = { ...journal, workspace_id: historyWorkspace, source_scope: originalScope };

    historyDatabase.exec(
      'CREATE TABLE agent_host_mastra_session_ledger (workspace_id TEXT,work_id TEXT,attempt INTEGER,revision INTEGER,payload TEXT,digest TEXT,PRIMARY KEY(workspace_id,work_id,attempt))',
    );
    assert.ok(originalHost.workVersion && originalHost.ledgerVersion);
    historyDatabase
      .query('INSERT INTO agent_host_mastra_session_ledger VALUES(?,?,?,?,?,?)')
      .run(
        historyWorkspace,
        identity.work_id,
        1,
        1,
        canonicalJson(historyJournal),
        canonicalJsonDigest(historyJournal),
      );

    const historyRequest = operationRequest({
      operation_id: 'historical-source-op',
      request_id: 'historical-source-request',
      canonical_host_root: historyRoot,
      source_root: alternate,
      expected_host: {
        work: originalHost.workVersion,
        ledger: originalHost.ledgerVersion,
        journal: { attempt: 1, version: { revision: 1, digest: canonicalJsonDigest(historyJournal) } },
        maintenance_generation: originalHost.maintenanceGeneration,
      },
    });

    historyStore.prepareTaskSourceBindingOperation({
      request: historyRequest,
      identity,
      verifyCurrent: () => ({
        source_authorization_sha256: 'c'.repeat(64),
        source_scope_digest: originalScope.digest,
      }),
    });

    const issued = await issueOn(historyStore, historyRequest, identity),
      readInput = {
        identity,
        threadId: historyRequest.thread_id,
        attempt: 1,
        canonicalHostRoot: historyRoot,
        paths: ['src/task.ts'],
      };

    expect(() => historyStore.snapshotHistoricalTaskSourceSources(readInput)).toThrow(/issued or unknown/);

    const binding = fixtureSourceBinding(historyRequest, originalScope, historyRoot, alternate);

    reportOn(historyStore, {
      request: historyRequest,
      identity,
      expectedActionStateVersion: issued.state_version,
      report: fixtureBindingReport(historyRequest, 'historical-source-observed', {
        status: 'observed',
        binding,
        reason: 'The fixture retains the observed source binding.',
      }),
    });
    writeFileSync(path.join(historyRoot, 'src/task.ts'), 'Different canonical-root source.\n');
    writeFileSync(path.join(alternate, 'src/task.ts'), 'Observed alternate-tree postimage.\n');

    const before = historyStore.readWorkspaceSnapshot(),
      expected = snapshotDeclaredSources(requireSafeRepositoryAccess(alternate), ['src/task.ts']),
      expectRowsUnchanged = captureBindingRows(historyDatabase, historyWorkspace);

    expect(historyStore.snapshotHistoricalTaskSourceSources(readInput)).toEqual(expected);
    expect(() => historyStore.snapshotHistoricalTaskSourceSources({ ...readInput, threadId: 'foreign' })).toThrow(
      /owner/,
    );
    expect(() => historyStore.snapshotHistoricalTaskSourceSources({ ...readInput, paths: ['src/extra.ts'] })).toThrow(
      /scope/,
    );
    expect(historyStore.readWorkspaceSnapshot()).toEqual(before);

    if (fault === 'orphan_action')
      historyDatabase
        .query('DELETE FROM agent_host_task_source_binding_operation WHERE workspace_id=? AND operation_id=?')
        .run(historyWorkspace, historyRequest.operation_id);
    else if (fault === 'missing_preparation_table')
      historyDatabase.exec('DROP TABLE agent_host_task_source_binding_operation');
    else
      historyDatabase
        .query('DELETE FROM agent_host_task_source_binding_action WHERE workspace_id=? AND operation_id=?')
        .run(historyWorkspace, historyRequest.operation_id);

    const expectedFault =
      fault === 'missing_preparation_table'
        ? /no such table: agent_host_task_source_binding_operation|preparation storage/
        : fault === 'orphan_action'
          ? /joined prepared payload is missing/
          : /orphan|preparation storage|effect record/;

    expect(() => historyStore.snapshotHistoricalTaskSourceSources(readInput)).toThrow(expectedFault);

    if (fault === 'missing_preparation_table' || fault === 'orphan_action') {
      expectRowsUnchanged();
    } else expect(historyStore.readWorkspaceSnapshot()).toEqual(before);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    closeBindingDatabase(historyDatabase, historyRoot, failure);
  }
};

const symlink = () => {
  withTaskSourceHostIdentityFixture(({ hostRoot, hostDatabasePath, outsideDatabasePath, outsideBytes }) => {
    assert.ok(outsideDatabasePath && outsideBytes);
    const link = path.join(hostRoot, 'host-symlink.sqlite');
    linkOutside(outsideDatabasePath, link);

    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(() => assertExistingTaskSourceHostDatabase(hostRoot, link)).toThrow(/database is unsafe/);
    expect(readFileSync(outsideDatabasePath)).toEqual(outsideBytes);
    expect(readOutsideLink(outsideDatabasePath, link)).toEqual(outsideBytes);

    rmSync(link);
    expect(readFileSync(outsideDatabasePath)).toEqual(outsideBytes);
    expect(() => assertExistingTaskSourceHostDatabase(hostRoot, hostDatabasePath)).not.toThrow();
  }, true);
};

const hardLink = () => {
  withTaskSourceHostIdentityFixture(({ hostRoot, hostDatabasePath, hostBytes }) => {
    const hardLinkPath = path.join(hostRoot, 'host-hard-link.sqlite');
    linkSync(hostDatabasePath, hardLinkPath);

    expect(lstatSync(hardLinkPath).nlink).toBe(2);
    expect(() => assertExistingTaskSourceHostDatabase(hostRoot, hardLinkPath)).toThrow(/database is unsafe/);
    expect(readFileSync(hostDatabasePath)).toEqual(hostBytes);
    expect(readFileSync(hardLinkPath)).toEqual(hostBytes);

    rmSync(hardLinkPath);
    expect(readFileSync(hostDatabasePath)).toEqual(hostBytes);
    expect(() => assertExistingTaskSourceHostDatabase(hostRoot, hostDatabasePath)).not.toThrow();
  });
};

const outside = () => {
  withTaskSourceHostIdentityFixture(({ hostRoot, hostDatabasePath, outsideDatabasePath, outsideBytes }) => {
    assert.ok(outsideDatabasePath && outsideBytes);
    expect(lstatSync(outsideDatabasePath).isFile()).toBe(true);
    expect(lstatSync(outsideDatabasePath).nlink).toBe(1);
    expect(() => assertExistingTaskSourceHostDatabase(hostRoot, outsideDatabasePath)).toThrow(
      /outside the configured Host root/,
    );
    expect(existsSync(outsideDatabasePath)).toBe(true);
    expect(readFileSync(outsideDatabasePath)).toEqual(outsideBytes);
    expect(() => assertExistingTaskSourceHostDatabase(hostRoot, hostDatabasePath)).not.toThrow();
  }, true);
};

export {
  prepareRetry,
  policyDto,
  snapshotBinding,
  denyPayload,
  inspectLazy,
  missingWork,
  policyEvidence,
  policyFirst,
  unknownReport,
  history,
  symlink,
  hardLink,
  outside,
};
