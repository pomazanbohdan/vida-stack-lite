import { readFixtureHostRows } from './host-state-test-shared.ts';
import { next as nextHostWrite, readPresentSnapshot } from './host-state-test-shared.ts';
import { fixtureDrain, writeFixtureLedger } from './ledger-rollover-fixture.ts';
import { expect, spyOn } from 'bun:test';
import { Database, type Changes, type SQLQueryBindings } from 'bun:sqlite';
import { expectRejection } from './expect-rejection.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  assertWorkspaceDatabaseAdmission,
  closeWorkspaceDatabaseWithAdmission,
  openAdmittedWorkspaceDatabase,
} from '../../src/config/storage-read-admission.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.ts';
import {
  HostStateStore,
  initializeTaskSourceBindingWorkProjectionSchema,
  type HostStateSnapshot,
} from '../../src/host-state.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import {
  runtimeConfigDigest,
  runtimePackageAccess,
  readRuntimePackageResourceBytes,
} from '../../src/config/runtime-config.ts';
import { executeTaskSourceBindingOperation } from '../../src/orchestration/task-source-binding-operations.ts';
import { type TaskSourceBindingRequest } from '../../src/orchestration/task-source-binding.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import {
  openConfiguredMastraSessionLedger,
  sessionHandoffDatabasePath,
  type MastraLedgerItem,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { run } from '../../bin/run.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import {
  makePrewriterHostFixture,
  fixtureActionForRole,
  preparationRecord,
  acceptedPreparationObservation,
  requiredLedgerIssueId,
  makeConfiguredFixtureRoot,
  hostWork,
} from './binding-case-prewriter.ts';
import { openFixtureDatabase, packageRoot, requireFixtureHostSnapshot } from './binding-case-state.ts';

function issuePolicyWave(fixture: ReturnType<typeof makePrewriterHostFixture>) {
  const journal = fixture.ledger.resume(fixture.workId, 1);
  assert.ok(journal);

  return fixture.ledger.issueWave(fixture.workId, 1, journal.version);
}

function issuePolicyPair(fixture: ReturnType<typeof makePrewriterHostFixture>) {
  const issued = issuePolicyWave(fixture);
  const items = new Map(issued.state.items.map((item) => [item.request.role, item]));
  expect([...items.keys()].sort()).toEqual(['security-prewriter', 'source-planner']);

  return { issued, items };
}

function policyObservation(
  fixture: ReturnType<typeof makePrewriterHostFixture>,
  role: string,
  item: MastraLedgerItem | undefined,
  status: 'pass' | 'gap' = 'pass',
) {
  assert.ok(item);

  const action = fixtureActionForRole(fixture, role),
    kind = role === 'source-planner' ? 'source_plan' : 'implementation_policy',
    record = preparationRecord(fixture, action, kind, status),
    observation = acceptedPreparationObservation(action, record, requiredLedgerIssueId(item));

  return { action, observation };
}

function issuePlannerObservation(fixture: ReturnType<typeof makePrewriterHostFixture>, status: 'pass' | 'gap') {
  const issued = issuePolicyWave(fixture);
  const planner = issued.state.items.find((item) => item.request.role === 'source-planner');

  return { issued, ...policyObservation(fixture, 'source-planner', planner, status) };
}

const policyMode = async (mode: 'prepare' | 'issue') => {
  const fixture = makeConfiguredFixtureRoot(),
    { repositoryRoot, config, project } = fixture,
    workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot),
    databasePath = sessionHandoffDatabasePath(repositoryRoot, config),
    databaseRelativePath = path.relative(repositoryRoot, databasePath).replaceAll('\\', '/'),
    requestPath = '.agent/work/task-source-close-fault-request.json';

  let closeSpy: { mockRestore(): void } | undefined;
  let execSpy: { mockRestore(): void } | undefined;
  let issueSpy: { mockRestore(): void } | undefined;

  type SourceCapture = { handle?: Database };

  const source: SourceCapture = {};
  const gateHandles: Database[] = [];
  let issueBodyError: unknown;
  let passed = false;

  const restoreSpies = () => {
    closeSpy?.mockRestore();
    closeSpy = undefined;
    execSpy?.mockRestore();
    execSpy = undefined;
    issueSpy?.mockRestore();
    issueSpy = undefined;
  };

  try {
    mkdirSync(path.dirname(databasePath), { recursive: true });
    const setupDatabase = openFixtureDatabase(repositoryRoot, databasePath, workspaceId);
    new HostStateStore(setupDatabase, workspaceId, undefined, undefined, undefined, undefined, repositoryRoot);
    closeWorkspaceDatabaseWithAdmission(setupDatabase);
    const setupLedger = openConfiguredMastraSessionLedger(repositoryRoot);
    setupLedger.close();
    const schemaDatabase = openFixtureDatabase(repositoryRoot, databasePath, workspaceId);
    initializeTaskSourceBindingWorkProjectionSchema(schemaDatabase);
    closeWorkspaceDatabaseWithAdmission(schemaDatabase);

    const databaseBefore = readFileSync(databasePath),
      request: TaskSourceBindingRequest = {
        schema: 'TaskSourceBindingRequest/v1',
        operation: 'propose-create',
        operation_id: 'task-source-close-fault-operation',
        request_id: 'task-source-close-fault-request',
        branch_ref: 'refs/heads/codex/task-source-close-fault',
        expected_host: {
          work: { revision: 1, digest: 'a'.repeat(64) },
          ledger: { revision: 1, digest: 'b'.repeat(64) },
          journal: { attempt: 1, version: { revision: 1, digest: 'c'.repeat(64) } },
          maintenance_generation: 0,
        },
        canonical_host_root: repositoryRoot,
        work_id: 'task-source-close-fault-work',
        attempt: 1,
        thread_id: 'task-source-close-fault-thread',
        repository_id: config.repository.repository_id,
        project_ids: [...project.project_ids],
        config_digest: runtimeConfigDigest(config),
        project_context_digest: project.project_context_digest,
      };

    mkdirSync(path.dirname(path.join(repositoryRoot, requestPath)), { recursive: true });
    writeFileSync(path.join(repositoryRoot, requestPath), canonicalJson(request));

    const databaseMethods = Object.getOwnPropertyDescriptors(Database.prototype),
      hostMethods = Object.getOwnPropertyDescriptors(HostStateStore.prototype),
      closeError = new Error('injected admitted Host native close failure'),
      originalClose = databaseMethods.close.value,
      originalExec = databaseMethods.exec.value,
      originalIssue = hostMethods.issueTaskSourceBindingOperation.value,
      gatePath = path.join(repositoryRoot, '.vida/storage-admission.v1.sqlite'),
      closeHandles: Database[] = [];

    if (originalClose === undefined || originalExec === undefined || originalIssue === undefined)
      throw new Error('Missing prototype methods for the native close failure fixture');

    assert.ok(existsSync(gatePath), 'fixture setup must bootstrap the native admission gate before injection');
    closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, force?: boolean): void {
      if (path.resolve(this.filename) === databasePath) {
        closeHandles.push(this);

        if (closeHandles.length === 1) throw closeError;
      }

      originalClose.call(this, force);
    });
    execSpy = spyOn(Database.prototype, 'exec').mockImplementation(function <ParamsType extends SQLQueryBindings[]>(
      this: Database,
      sql: string,
      ...bindings: ParamsType[]
    ): Changes {
      if (path.resolve(this.filename) === databasePath && sql === 'PRAGMA synchronous=FULL' && !source.handle) {
        assertWorkspaceDatabaseAdmission(this, repositoryRoot, databaseRelativePath, workspaceId);
        source.handle = this;
      }

      if (path.resolve(this.filename) === gatePath && sql.trim().toUpperCase() === 'BEGIN DEFERRED')
        gateHandles.push(this);

      return originalExec.call(this, sql, ...bindings);
    });

    if (mode === 'issue')
      issueSpy = spyOn(HostStateStore.prototype, 'issueTaskSourceBindingOperation').mockImplementation(function (
        this: HostStateStore,
        input: Parameters<HostStateStore['issueTaskSourceBindingOperation']>[0],
      ) {
        return originalIssue.call(this, input).catch(<T>(error: T) => {
          issueBodyError = error;
          throw error;
        });
      });

    const failure: unknown = await executeTaskSourceBindingOperation({
      repositoryRoot,
      mode,
      requestPath,
    }).then(
      () => undefined,
      <T>(error: T) => error,
    );

    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('TaskSource prepare did not preserve both failures');
    expect(failure.errors).toHaveLength(2);

    const bodyError: unknown = failure.errors[0],
      cleanupError: unknown = failure.errors[1];

    expect(bodyError).toBeInstanceOf(Error);
    expect(bodyError).toHaveProperty('code', 'GAP-HOST-STATE-001');

    if (mode === 'prepare') expect(bodyError).toHaveProperty('message', 'task source preparation Host work is missing');
    else {
      expect(bodyError).toHaveProperty('message', 'task source operation must be prepared before issue');
      expect(issueBodyError).toBe(bodyError);
    }

    expect(cleanupError).toBeInstanceOf(AggregateError);

    if (!(cleanupError instanceof AggregateError)) throw new Error('Native close failure was not retained');
    expect(cleanupError.errors).toEqual([closeError]);
    expect(cleanupError.errors[0]).toBe(closeError);
    const admittedSource = source.handle;
    const admittedGate = gateHandles.at(-1);
    expect(admittedSource).toBeInstanceOf(Database);
    expect(admittedGate).toBeInstanceOf(Database);

    if (!admittedSource || !admittedGate) throw new Error('Admitted source or its paired gate was not captured');
    expect(closeHandles).toEqual([admittedSource]);
    expect(admittedSource.query<{ value: number }, []>('SELECT 1 AS value').get()?.value).toBe(1);
    expect(admittedGate.inTransaction).toBe(true);
    expect(
      admittedSource
        .query<{ operation_id: string }, [string, string]>(
          'SELECT operation_id FROM agent_host_task_source_binding_operation WHERE workspace_id=? AND operation_id=?',
        )
        .get(workspaceId, request.operation_id),
    ).toBeNull();
    expect(readFileSync(databasePath)).toEqual(databaseBefore);

    retryPendingWorkspaceDatabaseCloses();
    expect(closeHandles).toEqual([admittedSource, admittedSource]);
    expect(() => admittedSource.query('SELECT 1 AS value').get()).toThrow();
    expect(() => admittedGate.query('SELECT 1 AS value').get()).toThrow();
    restoreSpies();
    const admitted = openAdmittedWorkspaceDatabase(repositoryRoot, databaseRelativePath, workspaceId, false);
    closeWorkspaceDatabaseWithAdmission(admitted);
    expect(readFileSync(databasePath)).toEqual(databaseBefore);
    passed = true;
  } finally {
    restoreSpies();

    try {
      retryPendingWorkspaceDatabaseCloses();
    } catch {
      // Preserve the fixture if the registered close owner still cannot settle.
    }

    if (passed) rmSync(repositoryRoot, { recursive: true, force: true });
  }
};

const exactRetry = async (
  firstRole: 'source-planner' | 'security-prewriter',
  secondRole: 'security-prewriter' | 'source-planner',
) => {
  const reportOrder = [firstRole, secondRole];
  const fixture = makePrewriterHostFixture();

  try {
    const clear = fixtureDrain(fixture.database, fixture.store.workspaceId);
    const beforeIssue = fixture.database.serialize();
    expect(() => issuePolicyWave(fixture)).toThrow(/admission stopped until rollover/);
    expect(fixture.database.serialize()).toEqual(beforeIssue);
    clear();

    const snapshot = () => fixture.store.readHostStateSnapshot(fixture.workIdentity);
    const ledger = snapshot().ledger!;
    // Four preparation writes, one owner release, one rollover.
    const boundary = { ...ledger, revision: Number.MAX_SAFE_INTEGER - 6 };
    writeFixtureLedger(fixture.database, { ...boundary, revision: boundary.revision + 1 });
    const shortIssue = readFixtureHostRows(fixture.database);
    expect(() => issuePolicyWave(fixture)).toThrow(/release revision capacity/);
    expect(readFixtureHostRows(fixture.database)).toEqual(shortIssue);
    writeFixtureLedger(fixture.database, { ...boundary, revision: boundary.revision - 1 });
    expect(() => issuePolicyWave(fixture)).toThrow(/admission stopped until rollover/);
    clear();
    const { issued, items } = issuePolicyPair(fixture);
    const spare = readPresentSnapshot(fixture.store, fixture.workIdentity);
    fixture.store.compareAndSwapHostState(nextHostWrite(spare));
    const current = readPresentSnapshot(fixture.store, fixture.workIdentity);
    expect(current.ledger.revision).toBe(boundary.revision);
    const compete = () => fixture.store.compareAndSwapHostState(nextHostWrite(current));
    expect(compete).toThrow(/release revision capacity/);
    expect(snapshot()).toEqual(current);
    let journal = issued;
    let planObservation: ReturnType<typeof acceptedPreparationObservation> | undefined;

    for (const role of reportOrder) {
      const { observation } = policyObservation(fixture, role, items.get(role));

      if (role === 'source-planner') planObservation = observation;
      const report = () => fixture.ledger.report(fixture.workId, 1, journal.version, observation, fixture.taskScope);

      if (role === secondRole) {
        const before = snapshot();
        writeFixtureLedger(fixture.database, { ...before.ledger!, revision: before.ledger!.revision + 1 });
        const dir = path.join(fixture.repositoryRoot, fixture.config.control.work_root, fixture.workId, 'preparations');

        const files = () => (existsSync(dir) ? readdirSync(dir).sort() : []);

        const original = files();
        const short = snapshot();
        expect(report).toThrow(/release revision capacity/);
        expect(snapshot()).toEqual(short);
        expect(files()).toEqual(original);
        writeFixtureLedger(fixture.database, before.ledger!);
      }

      journal = report();

      const { phase, references } = hostWork(fixture.store.readHostStateSnapshot(fixture.workIdentity)).lifecycle;

      const expectCurrent = (expectedPhase: 'INTAKE' | 'PLAN', plans: number, policies: number) => {
        expect(phase).toBe(expectedPhase);
        expect(
          references.filter((entry) => entry.kind === 'source_plan' && entry.disposition === 'current'),
        ).toHaveLength(plans);
        expect(
          references.filter((entry) => entry.kind === 'implementation_policy' && entry.disposition === 'current'),
        ).toHaveLength(policies);
      };

      if (role === 'security-prewriter' && reportOrder[0] === 'security-prewriter') expectCurrent('INTAKE', 0, 0);
      else if (role === 'source-planner') expectCurrent('PLAN', 1, reportOrder[0] === 'source-planner' ? 0 : 1);
    }

    assert.ok(planObservation);
    const retry = fixture.ledger.report(fixture.workId, 1, issued.version, planObservation, fixture.taskScope);
    const afterRetry = fixture.store.readHostStateSnapshot(fixture.workIdentity);
    expect(afterRetry.ledger!.revision).toBe(Number.MAX_SAFE_INTEGER - 2);
    expect(retry.version).toEqual(journal.version);
    const { phase, references } = hostWork(afterRetry).lifecycle;
    expect(phase).toBe('PLAN');
    const sourcePlans = references.filter((entry) => entry.kind === 'source_plan');
    assert.ok(sourcePlans[0]);
    expect(sourcePlans).toHaveLength(1);
    expect(references.filter((entry) => entry.kind === 'implementation_policy')).toHaveLength(1);
  } finally {
    fixture.close();
  }
};

const traceDrift = () => {
  const deadline = performance.now() + 5_000;
  const fixture = makePrewriterHostFixture();
  let completed = false;
  let bodyError: unknown;
  let cleanupError: unknown;
  let cleanupFailed = false;

  try {
    const admitted = fixture.store.readHostStateSnapshot(fixture.workIdentity),
      admittedWork = hostWork(admitted),
      admittedLedger = admitted.ledger;

    assert.ok(admittedLedger && admitted.workVersion && admitted.ledgerVersion);

    const traced = fixture.store.projectLifecycleTransition(
      admittedWork,
      'TRACE',
      'Trace the accepted source plan against the current scope and acceptance.',
    );

    const traceSnapshot = fixture.store.compareAndSwapHostState({
      expectedWork: admitted.workVersion,
      expectedLedger: admitted.ledgerVersion,
      expectedMaintenanceGeneration: admitted.maintenanceGeneration,
      nextWork: traced,
      nextLedger: { ...admittedLedger, revision: admittedLedger.revision + 1 },
    });

    expect(hostWork(traceSnapshot).lifecycle.phase).toBe('TRACE');

    const { issued, action, observation } = issuePlannerObservation(fixture, 'pass');

    const reportHost = fixture.ledger.hostState;
    const originalReadWorkspaceSnapshot = reportHost.readWorkspaceSnapshot.bind(reportHost);
    let workspaceReads = 0;
    let racedHost: HostStateSnapshot | undefined;

    const workspaceRead = spyOn(reportHost, 'readWorkspaceSnapshot').mockImplementation(() => {
      const captured = originalReadWorkspaceSnapshot();
      workspaceReads += 1;

      if (workspaceReads === 1) {
        const beforeRace = fixture.store.readHostStateSnapshot(fixture.workIdentity),
          raceWork = hostWork(beforeRace),
          raceLedger = beforeRace.ledger;

        assert.ok(raceLedger && beforeRace.workVersion && beforeRace.ledgerVersion);
        racedHost = fixture.store.compareAndSwapHostState({
          expectedWork: beforeRace.workVersion,
          expectedLedger: beforeRace.ledgerVersion,
          expectedMaintenanceGeneration: beforeRace.maintenanceGeneration,
          nextWork: {
            ...raceWork,
            revision: raceWork.revision + 1,
            lifecycle: { ...raceWork.lifecycle, revision: raceWork.lifecycle.revision + 1 },
          },
          nextLedger: { ...raceLedger, revision: raceLedger.revision + 1 },
        });
      }

      return captured;
    });

    let reportError: unknown;

    try {
      fixture.ledger.report(fixture.workId, 1, issued.version, observation, fixture.taskScope);
    } catch (error) {
      reportError = error;
    } finally {
      workspaceRead.mockRestore();
    }

    expect(workspaceReads).toBe(1);
    assert.ok(racedHost);
    const racedWork = hostWork(racedHost);
    expect(racedWork.revision).toBe(traceSnapshot.work!.revision + 1);
    expect(racedWork.lifecycle.phase).toBe('TRACE');
    expect(racedWork.lifecycle.references.filter((entry) => entry.kind === 'source_plan')).toHaveLength(0);
    expect(fixture.store.readHostStateSnapshot(fixture.workIdentity)).toEqual(racedHost);
    const retainedJournal = fixture.ledger.resume(fixture.workId, 1);
    assert.ok(retainedJournal);
    expect(
      retainedJournal.state.items.find((item) => item.request.action_id === observation.action_id)?.observation,
    ).toEqual(observation);
    expect(
      existsSync(
        path.join(
          fixture.repositoryRoot,
          fixture.config.control.work_root,
          fixture.workId,
          'preparations',
          `source-plan-${action.action_id}.v1.json`,
        ),
      ),
    ).toBe(false);
    assert.ok(reportError instanceof Error);
    expect(reportError.message).toContain('prewriter attachment Host owner, phase or configuration differs');
    assert.ok(performance.now() < deadline, 'prewriter race regression exceeded its five-second case deadline');
    completed = true;
  } catch (error) {
    bodyError = error;
  }

  try {
    fixture.close({ retainRoot: !completed, deadline });
  } catch (error) {
    cleanupError = error;
    cleanupFailed = true;
  }

  if (cleanupFailed)
    throw new AggregateError(completed ? [cleanupError] : [bodyError, cleanupError], 'Prewriter race cleanup failed');

  if (!completed) throw bodyError;
};

export function rejectBlankPolicyEvidence() {
  const fixture = makePrewriterHostFixture();

  try {
    const { issued, items } = issuePolicyPair(fixture);
    const planner = policyObservation(fixture, 'source-planner', items.get('source-planner'));
    const current = fixture.ledger.report(fixture.workId, 1, issued.version, planner.observation, fixture.taskScope);
    const reviewer = items.get('security-prewriter');
    assert.ok(reviewer);
    const action = fixtureActionForRole(fixture, 'security-prewriter');
    const record = preparationRecord(fixture, action, 'implementation_policy');

    const observations = record.observations.map((entry) =>
      entry.mechanic === 'root_cause_owner' ? { ...entry, actual: '   ' } : entry,
    );

    const observation = acceptedPreparationObservation(
      action,
      { ...record, observations },
      requiredLedgerIssueId(reviewer),
    );

    expect(() => fixture.ledger.report(fixture.workId, 1, current.version, observation, fixture.taskScope)).toThrow(
      /prewriter preparation is missing/,
    );
    const { phase, references } = hostWork(fixture.store.readHostStateSnapshot(fixture.workIdentity)).lifecycle;
    expect(phase).toBe('PLAN');
    expect(references.some((ref) => ref.kind === 'implementation_policy' && ref.disposition === 'current')).toBe(false);
  } finally {
    fixture.close();
  }
}

const attachSecurity = async () => {
  const fixture = makePrewriterHostFixture({ lifecycleRisk: 'low', packetRiskFlags: ['high'] });

  try {
    const { issued, items } = issuePolicyPair(fixture);
    let current = issued;

    for (const role of ['source-planner', 'security-prewriter']) {
      const { observation } = policyObservation(fixture, role, items.get(role));

      current = fixture.ledger.report(fixture.workId, 1, current.version, observation, fixture.taskScope);
    }

    const { risk, references } = hostWork(fixture.store.readHostStateSnapshot(fixture.workIdentity)).lifecycle;

    const policies = references.filter(
      (entry) => entry.kind === 'implementation_policy' && entry.disposition === 'current',
    );

    expect(risk).toBe('low');
    expect(policies).toHaveLength(1);
    assert.ok(policies[0]);
    expect(JSON.parse(readFileSync(path.join(fixture.repositoryRoot, policies[0].path), 'utf8'))).toMatchObject({
      kind: 'implementation_policy',
      status: 'pass',
      observer_id: 'fixture:security-prewriter',
    });
  } finally {
    fixture.close();
  }
};

// Both public calls re-enter the full initialized runtime and verify persisted policy, wire output, and Host CAS.

const serializeIssue = async (checkReassignment: (issue: () => Promise<void>, sourceRoot: string) => Promise<void>) => {
  const fixture = makePrewriterHostFixture({ includeSourceAuthorization: true });
  let completed = false;

  try {
    const issuedPrewriter = issuePolicyWave(fixture);
    let currentJournal = issuedPrewriter;

    for (const role of ['source-planner', 'security-prewriter']) {
      const item = issuedPrewriter.state.items.find((entry) => entry.request.role === role);
      const { observation } = policyObservation(fixture, role, item);

      currentJournal = fixture.ledger.report(fixture.workId, 1, currentJournal.version, observation, fixture.taskScope);
    }

    const { repositoryRoot, config, project, workIdentity, workId, threadId } = fixture,
      workspaceId = deriveWorkspaceId(config.repository.repository_id, repositoryRoot),
      initializationPath = path.join(repositoryRoot, '.agent', 'runtime-initialization.v1.json'),
      initializationSchema = readRuntimePackageResourceBytes(
        runtimePackageAccess(),
        'schemas/runtime-initialization.v1.schema.json',
        'TaskSource public run initialization schema',
      ),
      initialization = {
        schema: 'RuntimeInitialization/v1',
        version: 1,
        repository_id: config.repository.repository_id,
        project_ids: [...project.project_ids],
        integrations_digest: canonicalJsonDigest(config.integrations),
        workspace_id: workspaceId,
        workspace_binding_status: 'pending',
        bundle: config.runtime.bundle,
        config_digest: runtimeConfigDigest(config),
        schema_sha256: createHash('sha256').update(initializationSchema).digest('hex'),
        templates: fixtureInitializationTemplates(repositoryRoot, packageRoot),
        created_at: new Date().toISOString(),
      },
      host = requireFixtureHostSnapshot(fixture.store.readHostStateSnapshot(workIdentity)),
      sourceRoot = path.join(repositoryRoot, '.tmp', 'task-source-public-issue-' + workId),
      branchRef = 'refs/heads/codex/task-source-public-' + workId,
      requestPath = `.agent/work/${workId}/task-source-binding-request.json`,
      request: TaskSourceBindingRequest = {
        schema: 'TaskSourceBindingRequest/v1',
        operation: 'propose-create',
        operation_id: 'task-source-public-operation-' + workId,
        request_id: 'task-source-public-request-' + workId,
        branch_ref: branchRef,
        source_root: sourceRoot,
        expected_host: {
          work: host.workVersion,
          ledger: host.ledgerVersion,
          journal: { attempt: 1, version: currentJournal.version },
          maintenance_generation: host.maintenanceGeneration,
        },
        work_id: workId,
        attempt: 1,
        thread_id: threadId,
        repository_id: project.repository_id,
        project_ids: [...project.project_ids],
        canonical_host_root: repositoryRoot,
        config_digest: initialization.config_digest,
        project_context_digest: project.project_context_digest,
      };

    mkdirSync(path.dirname(initializationPath), { recursive: true });
    writeFileSync(initializationPath, canonicalJson(initialization));
    mkdirSync(path.dirname(path.join(repositoryRoot, requestPath)), { recursive: true });
    writeFileSync(path.join(repositoryRoot, requestPath), canonicalJson(request));

    const runOperation = (mode: 'prepare' | 'issue') =>
      run(['--project-root', repositoryRoot, '--task-source-operation', mode, '--task-source-request', requestPath]);

    const prepared: unknown = await runOperation('prepare');
    await checkReassignment(async () => {
      await runOperation('issue');
    }, sourceRoot);

    const issued: unknown = await runOperation('issue'),
      wire: unknown = JSON.parse(JSON.stringify(issued));

    if (!isRecord(prepared) || prepared.status !== 'task_source_prepare')
      throw new Error('Public run did not return a task-source preparation result.');

    if (!isRecord(issued) || !isRecord(wire) || !isRecord(wire.operation) || !isRecord(wire.operation.action))
      throw new Error('Public run did not return a task-source issue result.');
    expect(prepared.status).toBe('task_source_prepare');
    expect(prepared.operation).toMatchObject({
      schema: 'TaskSourceBindingOperationResult/v1',
      status: 'prepared',
      operation: { schema: 'TaskSourceBindingOperation/v1', status: 'prepared' },
    });
    expect(wire).toMatchObject({
      schema: 'VidaAgentRunResult/v1',
      status: 'task_source_issue',
      operation: {
        schema: 'TaskSourceBindingActionResult/v1',
        status: 'issued',
        command_argv: [
          ['-C', repositoryRoot, 'worktree', 'add', '-b', branchRef.slice('refs/heads/'.length), sourceRoot],
        ],
        action: {
          schema: 'TaskSourceBindingAction/v1',
          status: 'issued',
          policy_decision: {
            authorization: { decision: 'allow' },
            edictum_evaluation: { action: 'pending_approval' },
          },
        },
      },
    });
    expect(wire.operation.action.issue_id).toBeTypeOf('string');

    const reportPath = `.agent/work/${workId}/task-source-binding-report.json`,
      reportAbsolutePath = path.join(repositoryRoot, reportPath);

    mkdirSync(path.dirname(reportAbsolutePath), { recursive: true });
    writeFileSync(reportAbsolutePath, '{');
    const beforeRejectedReportState = fixture.store.readHostStateSnapshot(workIdentity);
    await expectRejection(
      executeTaskSourceBindingOperation({ repositoryRoot, mode: 'report', requestPath, reportPath }),
      /task source report envelope is not valid JSON/,
    );
    expect(fixture.store.readHostStateSnapshot(workIdentity)).toEqual(beforeRejectedReportState);
    const finalJournal = fixture.ledger.resume(workId, 1);
    assert.ok(finalJournal);
    expect(finalJournal.version).toEqual(currentJournal.version);
    completed = true;
  } finally {
    fixture.close({ retainRoot: !completed });
  }
};

const retainGap = async () => {
  const fixture = makePrewriterHostFixture();

  try {
    const { issued, observation } = issuePlannerObservation(fixture, 'gap'),
      reported = fixture.ledger.report(fixture.workId, 1, issued.version, observation, fixture.taskScope),
      host = fixture.store.readHostStateSnapshot(fixture.workIdentity),
      lifecycle = hostWork(host).lifecycle,
      reference = lifecycle.references.find((entry) => entry.kind === 'source_plan');

    const reportedPlanner = reported.state.items.find((item) => item.request.role === 'source-planner');
    assert.ok(reportedPlanner);
    expect(reportedPlanner.observation).toEqual(observation);
    expect(lifecycle.phase).toBe('TRACE');
    assert.ok(reference);
    expect(reference).toMatchObject({ kind: 'source_plan', disposition: 'current' });
    expect(JSON.parse(readFileSync(path.join(fixture.repositoryRoot, reference.path), 'utf8'))).toMatchObject({
      kind: 'source_plan',
      status: 'gap',
      gaps: ['The plan does not establish a safe verification and rollback path.'],
    });
    expect(lifecycle.references.filter((entry) => entry.kind === 'implementation_policy')).toHaveLength(0);
  } finally {
    fixture.close();
  }
};

export { policyMode, exactRetry, traceDrift, attachSecurity, serializeIssue, retainGap };
