import { captureMethod } from '../helpers/capture-method.js';
import { invokeUntrusted } from '../helpers/untrusted-call.ts';
import { checkFinalAssurance } from '../helpers/host-case-assurance.ts';
import assert from 'node:assert/strict';
import { expect, spyOn, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { HostStateStore, type TaskSourceWriterReport } from '../../src/host-state.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import {
  createTaskSourceBinding,
  parseTaskSourceGitObservation,
  taskSourceGitArgv,
  type TaskSourceBindingReport,
  type TaskSourceBindingRequest,
} from '../../src/orchestration/task-source-binding.ts';
import { executeTaskSourceBindingOperation } from '../../src/orchestration/task-source-binding-operations.ts';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from '../helpers/failed-final-correction-fixture.ts';

type Fixture = Pick<FailedFinalCorrectionFixture, 'root' | 'config' | 'store' | 'database' | 'identity' | 'journal'>;

const gitHooks = (root: string) => path.join(root, '.agent', 'fixture-empty-git-hooks');

function git(root: string, args: readonly string[]): string {
  const result = spawnSync('git', ['-c', 'core.hooksPath=' + gitHooks(root), ...args], {
    cwd: root,
    encoding: 'utf8',
    windowsHide: true,
    timeout: 15000,
  });

  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr);

  return result.stdout;
}

function checkQueryCounts(owner: Fixture, check: () => void, expected: readonly [number] | readonly [number, number]) {
  using queries = spyOn(owner.database, 'query');
  check();
  const count = (suffix: string) => queries.mock.calls.filter(([sql]) => sql.endsWith(suffix)).length;
  const states = count(' FROM agent_host_state WHERE workspace_id=? AND kind=? AND id=?');

  const journals = count(
    ' FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? ORDER BY attempt DESC LIMIT 1',
  );

  if (expected.length === 1) expect(states).toBe(expected[0]);
  else expect([states, journals]).toEqual([...expected]);
}

function createWriterWorktree(root: string) {
  const sourceRoot = path.join(root, '.agent', 'task-source');
  mkdirSync(gitHooks(root));
  git(root, ['init', '--quiet']);
  git(root, ['add', '--', 'AGENT.sidecar.md']);
  git(root, [
    '-c',
    'user.name=TaskSource fixture',
    '-c',
    'user.email=fixture@example.invalid',
    'commit',
    '--quiet',
    '-m',
    'Capture original Source',
  ]);
  git(root, ['worktree', 'add', '-b', 'fixture-ordinary-terminal-task-source', sourceRoot]);

  return sourceRoot;
}

async function bindSplitRootForWriter(f: Fixture): Promise<string> {
  assert.match(path.basename(f.root), /^vida-absorption-/u);
  const root = realpathSync.native(f.root);
  assert.equal(f.root, root);
  const sourceRoot = createWriterWorktree(root);
  const current = f.store.readWorkSessionSnapshot(f.identity, 1);
  assert(current.host.work?.lease && current.host.workVersion && current.host.ledgerVersion && current.journal);
  assert.deepEqual(current.journal.version, f.journal.version);
  const lease = current.host.work.lease;
  const project = loadProjectSetContext(root, f.config, f.identity.repository_id, f.identity.project_ids);

  const request: TaskSourceBindingRequest = {
    schema: 'TaskSourceBindingRequest/v1',
    operation: 'propose-adopt',
    operation_id: 'fixture-ordinary-terminal-task-source',
    request_id: 'fixture-ordinary-terminal-task-source-request',
    branch_ref: 'refs/heads/fixture-ordinary-terminal-task-source',
    canonical_host_root: root,
    source_root: sourceRoot,
    work_id: f.identity.work_id,
    attempt: 1,
    thread_id: lease.thread_id,
    repository_id: f.identity.repository_id,
    project_ids: f.identity.project_ids,
    config_digest: runtimeConfigDigest(f.config),
    project_context_digest: project.project_context_digest,
    expected_host: {
      work: current.host.workVersion,
      ledger: current.host.ledgerVersion,
      journal: { attempt: 1, version: current.journal.version },
      maintenance_generation: current.host.maintenanceGeneration,
    },
  };

  const scope = await reportBinding(
    root,
    request,
    current.host.work.lifecycle.scope.allowed_paths,
    current.host.work.binding.work_source_revision,
  );

  assert.equal(f.store.readCurrentTaskSourceBinding(f.identity, lease.thread_id, 1)?.source_root, sourceRoot);

  checkQueryCounts(f, () => {
    const captured = f.store.snapshotCurrentTaskSourceSources(
      f.identity,
      lease.thread_id,
      scope.entries.map(({ path }) => path),
      1,
    );

    expect(captured).toEqual(scope);
  }, [2]);

  return sourceRoot;
}

async function denyConflictingContinuations(repositoryRoot: string, requestPath: string) {
  using initial = spyOn(HostStateStore.prototype, 'readInitialSourceContinuationLineageView');
  using configured = spyOn(HostStateStore.prototype, 'readConfiguredFrontierRecoveryView');
  // Presence alone must deny the join before either receipt is interpreted.
  invokeUntrusted(initial.mockReturnValue.bind(initial), [{}]);
  invokeUntrusted(configured.mockReturnValue.bind(configured), [{}]);
  await Promise.resolve(
    expect(executeTaskSourceBindingOperation({ repositoryRoot, mode: 'prepare', requestPath })).rejects.toThrow(
      'task source operation authorization continuation is ambiguous',
    ),
  );
}

async function reportBinding(
  root: string,
  request: TaskSourceBindingRequest,
  paths: Parameters<typeof snapshotDeclaredSources>[1],
  revision: string,
) {
  const sourceRoot = request.source_root;
  assert(sourceRoot);
  const requestPath = '.agent/work/fixture-task-source-request.json';
  const stale = { ...request, project_context_digest: '0'.repeat(64) };
  writeFileSync(path.join(root, requestPath), JSON.stringify(stale));
  await Promise.resolve(
    expect(executeTaskSourceBindingOperation({ repositoryRoot: root, mode: 'prepare', requestPath })).rejects.toThrow(
      'task source configuration or ProjectContext changed during preparation',
    ),
  );
  writeFileSync(path.join(root, requestPath), JSON.stringify(request));
  await denyConflictingContinuations(root, requestPath);
  const prepared = await executeTaskSourceBindingOperation({ repositoryRoot: root, mode: 'prepare', requestPath });
  assert.equal(prepared.status, 'prepared');
  const issued = await executeTaskSourceBindingOperation({ repositoryRoot: root, mode: 'issue', requestPath });
  assert.equal(issued.status, 'issued');
  const commands = taskSourceGitArgv(sourceRoot);
  assert.deepEqual(issued.command_argv, commands);
  const outputs = commands.map((argv) => git(root, argv));
  assert.equal(outputs.length, 4);

  const gitObservation = parseTaskSourceGitObservation(
    sourceRoot,
    [outputs[0]!, outputs[1]!, outputs[2]!, outputs[3]!],
    sourceRoot,
  );

  const scope = snapshotDeclaredSources(requireSafeRepositoryAccess(sourceRoot), paths);

  assert.equal(scope.digest, revision);

  const report: TaskSourceBindingReport = {
    schema: 'TaskSourceBindingReport/v1',
    operation: request.operation,
    operation_id: request.operation_id,
    request_id: request.request_id,
    report_id: 'fixture-ordinary-terminal-task-source-report',
    expected_host: request.expected_host,
    status: 'observed',
    binding: createTaskSourceBinding({
      request,
      source_scope: scope,
      canonical_host_common_dir: path.resolve(
        root,
        git(root, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim(),
      ),
      git: gitObservation,
    }),
  };

  const reportPath = '.agent/work/fixture-task-source-report.json';
  writeFileSync(
    path.join(root, reportPath),
    JSON.stringify({
      expected_action_state_version: issued.state_version,
      report,
    }),
  );

  const reported = await executeTaskSourceBindingOperation({
    repositoryRoot: root,
    mode: 'report',
    requestPath,
    reportPath,
  });

  assert.equal(reported.status, 'reported');

  return scope;
}

async function checkCommitDrift<T>(sourceRoot: string, submit: () => Promise<T>) {
  const writerFile = path.join(sourceRoot, 'AGENT.sidecar.md');
  const reportedBytes = readFileSync(writerFile);
  const commit = captureMethod(HostStateStore.prototype, 'commitCompletedSourceReport');

  using drift = spyOn(HostStateStore.prototype, 'commitCompletedSourceReport');
  drift.mockImplementation(function (
    this: HostStateStore,
    request: Parameters<HostStateStore['commitCompletedSourceReport']>[0],
  ) {
    writeFileSync(writerFile, Buffer.concat([reportedBytes, Buffer.from('Concurrent file change.\n')]));

    try {
      return commit.call(this, request);
    } finally {
      writeFileSync(writerFile, reportedBytes);
    }
  });

  await assert.rejects(submit(), /new source report snapshot changed before atomic acceptance/u);
}

function checkAcceptedWriter(fixture: Fixture) {
  const state = fixture.store.readWorkSessionSnapshot(fixture.identity, 1);
  const owner = state.host.work?.lease;
  assert(owner && state.host.ledger && state.journal);
  const binding = fixture.store.readCurrentTaskSourceBinding(fixture.identity, owner.thread_id, 1);
  assert(binding && binding.source_root !== fixture.root);
  const changes = state.journal.state.completed.flatMap((wave) => wave.items);
  const writer = changes.find((item) => item.host_reservation !== undefined);
  expect(writer?.observation?.changed_paths).toEqual(['AGENT.sidecar.md']);
  expect(
    state.host.work?.execution.assignment_attempts.find(
      (attempt) => attempt.attempt_id === writer?.observation?.host_attempt_id,
    )?.status,
  ).toBe('completed');
  expect(state.host.ledger.tickets.find((ticket) => ticket.ticket_id === owner.ticket_id)?.active_resources).toEqual([
    'execution:' + fixture.identity.work_id,
  ]);
  const hostBytes = readFileSync(path.join(fixture.root, 'AGENT.sidecar.md'));
  const taskBytes = readFileSync(path.join(binding.source_root, 'AGENT.sidecar.md'));
  expect(hostBytes.equals(taskBytes)).toBe(false);
  expect(state.journal.state.source_scope?.digest).toBe(
    snapshotDeclaredSources(requireSafeRepositoryAccess(binding.source_root), ['AGENT.sidecar.md']).digest,
  );
}

test(
  'final assurance verifies and delivers the adopted TaskSource independently of Host bytes',
  () =>
    checkFinalAssurance('split', () =>
      createFailedFinalCorrectionFixture('passing', { bindWriterSource: bindSplitRootForWriter }),
    ),
  90_000,
);

function checkWriterReportSubstitution(
  owner: Fixture,
  expectedJournal: TaskSourceWriterReport['expectedJournal'],
  observation: TaskSourceWriterReport['observation'],
) {
  let reads = 0;
  expect(() =>
    owner.store.readTaskSourceWriterReport(owner.identity, {
      attempt: 1,
      expectedJournal,
      observation: {
        ...observation,
        get changed_paths() {
          return ++reads === 1 ? [] : observation.changed_paths;
        },
      },
    }),
  ).toThrow('task source writer report differs from owned scoped file changes');
  expect(reads).toBe(1);

  let journalReads = 0;
  expect(() =>
    owner.store.readTaskSourceWriterReport(owner.identity, {
      attempt: 1,
      get expectedJournal() {
        return ++journalReads === 1
          ? { ...expectedJournal, digest: '0'.repeat(64) }
          : { ...expectedJournal, revision: expectedJournal.revision + 1 };
      },
      observation,
    }),
  ).toThrow('task source writer report journal CAS changed');
  expect(journalReads).toBe(1);
}

test('public writer report accepts the changed bytes of the adopted TaskSource', async () => {
  let bound: { owner: Fixture; sourceRoot: string } | undefined;

  await createFailedFinalCorrectionFixture('passing', {
    bindWriterSource: async (owner) => {
      const sourceRoot = await bindSplitRootForWriter(owner);
      bound = { owner, sourceRoot };

      return sourceRoot;
    },
    verifyWriterReport: async ({ observation, submit }) => {
      assert(bound);
      const { owner, sourceRoot } = bound;
      const snapshot = () => owner.store.readWorkSessionSnapshot(owner.identity, 1);
      const before = snapshot();
      const lease = before.host.work?.lease;
      const journal = before.journal;
      assert(lease && journal);
      expect(() => owner.store.readCurrentTaskSourceBinding(owner.identity, lease.thread_id, 1)).toThrow(
        'current task Source bytes differ from the durable Host journal scope',
      );
      checkQueryCounts(owner, () => {
        const report = owner.store.readTaskSourceWriterReport(owner.identity, {
          attempt: 1,
          expectedJournal: journal.version,
          observation,
        });

        expect(report?.binding.source_root).toBe(sourceRoot);
        expect(report?.source.digest).not.toBe(journal.state.source_scope?.digest);
      }, [2, 1]);

      checkWriterReportSubstitution(owner, journal.version, observation);
      expect(snapshot()).toEqual(before);

      await assert.rejects(
        submit({
          ...observation,
          issue_id: '5bae2bfb-e4bc-427f-a185-4e443c591113',
        }),
        /task source writer report differs from the open authorized issuance/u,
      );
      await assert.rejects(
        submit({ ...observation, changed_paths: [] }),
        /task source writer report differs from owned scoped file changes/u,
      );

      const priorToolCall = journal.state.completed.flatMap((wave) => wave.items).find((item) => item.observation)
        ?.observation?.tool_call_ref;

      assert(priorToolCall);
      await assert.rejects(
        submit({ ...observation, tool_call_ref: priorToolCall }),
        /task source writer report tool call reference was already used/u,
      );
      expect(snapshot()).toEqual(before);

      await checkCommitDrift(sourceRoot, submit);
      const interrupted = snapshot();
      expect(interrupted.journal).toEqual(before.journal);
      expect(interrupted.host.ledger).toEqual(before.host.ledger);
      expect(
        interrupted.host.work?.execution.assignment_attempts.find(
          (attempt) => attempt.attempt_id === observation.host_attempt_id,
        )?.status,
      ).toBe('completed');
      const accepted = await submit();
      expect(accepted).toMatchObject({ status: 'resumed', issued_actions: [] });
      const completed = snapshot();
      expect(await submit()).toMatchObject({ status: 'report_retrieved', recorded_observation: observation });
      expect(snapshot()).toEqual(completed);
      checkAcceptedWriter(owner);
    },
  });
}, 90_000);
