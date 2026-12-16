import assert from 'node:assert/strict';
import { describe, expect, test, spyOn } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { acquireStorageReadAdmission } from '../src/config/storage-read-admission.ts';
import { sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import {
  HostStateStore,
  inspectHostWorkspaceDatabase,
  type CoordinationLedger,
  type WorkIdentity,
  type WorkState,
} from '../src/host-state.ts';
import { openConfiguredMastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { finishWorkspaceDatabaseClose, type DatabaseWorkOutcome } from '../src/config/workspace-database-raw.ts';
import { sessionBridgeRunId } from '../src/orchestration/mastra-session-bridge.ts';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { run } from '../bin/run.ts';
import { inspectLocalSession } from '../src/orchestration/inspect-local-session.ts';
import { writeControlledRuntimeInitializationReceipt } from './helpers/controlled-runtime-initialization-fixture.js';
import { validateCoordinationLedgerV1 } from '../src/contracts/envelopes.ts';
import type { AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { parseJsonUnknown, requireRecord } from './helpers/run-entrypoint-test-support.ts';
import { canonicalJsonDigest, isPlainRecord, rfc3339TimestampMilliseconds } from '../src/contracts/public-ingress.ts';
import { deriveWorkspaceId, loadRuntimeConfig, runtimeConfigDigest } from '../src/index.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import {
  type QuerySpyHandle,
  proxyForwardedValue,
  requireFixtureWorkState,
  requireTypedFunction,
  runSuccessfully,
} from './helpers/run-entrypoint-shared.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function observeDatabaseQuery(database: Database, observe: (sql: string) => void): QuerySpyHandle {
  const actualQuery: typeof database.query = database.query.bind(database);

  const observedQuery: typeof database.query = (sql) => {
    observe(sql);

    return actualQuery(sql);
  };

  return spyOn(database, 'query').mockImplementation(observedQuery);
}

function failDatabaseQueryRun(database: Database, matches: (sql: string) => boolean, message: string): QuerySpyHandle {
  const actualQuery: typeof database.query = database.query.bind(database);

  const failingQuery: typeof database.query = <Result, Bindings extends SQLQueryBindings | SQLQueryBindings[]>(
    sql: string,
  ): ReturnType<typeof actualQuery<Result, Bindings>> => {
    const statement = actualQuery<Result, Bindings>(sql);

    if (!matches(sql)) return statement;

    return new Proxy(statement, {
      get(target, property, receiver) {
        if (property === 'run')
          return () => {
            throw Error(message);
          };

        const forwardedValue: unknown = proxyForwardedValue(target, property, receiver);

        return forwardedValue;
      },
    });
  };

  return spyOn(database, 'query').mockImplementation(failingQuery);
}

function parseUnpreparedRecoveryResult(value: unknown): Record<string, unknown> {
  const record = requireRecord(value, 'unprepared recovery result');

  if (
    (record.status !== 'unprepared_recovery_inspected' && record.status !== 'unprepared_execution_released') ||
    record.rights_granted !== false ||
    record.runtime_acceptance !== false
  )
    throw Error('unprepared recovery result identity is invalid');

  if (record.status === 'unprepared_recovery_inspected') {
    if (record.next_operation !== 'release_unprepared_work' || !isPlainRecord(record.request))
      throw Error('unprepared recovery inspection result is invalid');
  } else {
    const version = (candidate: unknown): boolean =>
      isPlainRecord(candidate) &&
      isNumberValue(candidate.revision) &&
      Number.isSafeInteger(candidate.revision) &&
      candidate.revision > 0 &&
      isStringValue(candidate.digest) &&
      /^[a-f0-9]{64}$/u.test(candidate.digest);

    if (
      record.next_operation !== null ||
      !isStringValue(record.gap) ||
      !version(record.work_version) ||
      !version(record.ledger_version)
    )
      throw Error('unprepared recovery release result is invalid');
  }

  return record;
}

function initializeRecoveryInspectionFixture(root: string): AgentRuntimeConfig {
  const yaml = readFileSync(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
    .replaceAll('{{REPOSITORY}}', 'recovery-repository')
    .replaceAll('{{REPOSITORY_PREFIX}}', 'RECOVERYREPOSITORY')
    .replaceAll('{{PRODUCT_PREFIX}}', 'PROJECT')
    .replaceAll('{{PROJECT}}', 'project')
    .replaceAll('{{BUNDLE}}', 'vida-agent');

  writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), yaml);
  writeFileSync(path.join(root, 'baseline.yaml'), yaml);
  writeFileSync(path.join(root, 'AGENTS.md'), 'Fixture policy');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Fixture sources');
  mkdirSync(path.join(root, 'docs/agent-instructions'), { recursive: true });
  writeFileSync(path.join(root, 'docs/agent-instructions/documentation-policy.v1.json'), '{}');
  const config = loadRuntimeConfig(root);
  writeControlledRuntimeInitializationReceipt(root, config);

  return config;
}

// A interrupted admission fixture: real Host CAS, no Mastra producer or installation.
type UnpreparedRecoveryFixture = {
  readonly root: string;
  readonly file: string;
  readonly engineFile: string;
  readonly identity: WorkIdentity;
  readonly workspace: string;
  readonly config: AgentRuntimeConfig;
  readonly input: Parameters<HostStateStore['inspectUnpreparedWorkRecovery']>[0];
  readonly context: { readonly work_id: string; readonly attempt: number; readonly scope_digest: string };
  readonly observed: () => ReturnType<typeof inspectHostWorkspaceDatabase>;
  readonly db: Database;
  readonly store: HostStateStore;
  complete(): void;
  fail(error: unknown): void;
  reopen(): void;
  close(): void;
};

function unpreparedRecoveryFixture(deadlineAt: number): UnpreparedRecoveryFixture {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-unprepared-state-'));

  const config = initializeRecoveryInspectionFixture(root),
    project = loadProjectSetContext(root, config, 'recovery-repository', ['project']);

  const workspace = deriveWorkspaceId(project.repository_id, root),
    identity: WorkIdentity = {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: 'partial-preparation',
    };

  const source = 'a'.repeat(64),
    resources = ['execution:' + identity.work_id],
    now = new Date().toISOString(),
    expiry = new Date(Date.now() + 3600000).toISOString(),
    owner = 'fixture-owner';

  const item = {
    schema: 'WorkItem/v1',
    id: identity.work_id,
    canonical_kind: 'task',
    intent: 'task_execution',
    project_id: 'project',
    title: 'Interrupted preparation',
    description: 'No issued work',
    risk_flags: [],
    labels: [],
    provider: 'local-project',
    provider_type: 'local',
  };

  const intakePath = '.agent/work/' + identity.work_id + '/local-session-intake.v1.json',
    intakeBytes = Buffer.from(
      JSON.stringify({ schema: 'VidaLocalSessionIntake/v1', work_item: item, native_session_handle: owner }),
    );

  mkdirSync(path.dirname(path.join(root, intakePath)), { recursive: true });
  writeFileSync(path.join(root, intakePath), intakeBytes);

  const binding: WorkState['binding'] = {
    repository_id: identity.repository_id,
    project_ids: [...identity.project_ids],
    integrations_digest: identity.integrations_digest,
    team_id: 'default-development',
    workflow_id: 'task_execution',
    provider_work_item_id: identity.work_id,
    lifecycle_work_id: identity.work_id,
    work_item_digest: canonicalJsonDigest(item),
    work_source_revision: source,
    scope_id: 'scope-preparation',
    scope_contract_digest: 'c'.repeat(64),
    acceptance_manifest_digest: 'd'.repeat(64),
    ac_ids: ['AC-PREPARATION'],
    implementation_paths: ['task.ts'],
    allowed_resources: ['file:task.ts', ...resources],
    config_digest: runtimeConfigDigest(config),
    runtime_source_revision: 'runtime-source',
    schema_digest: 'f'.repeat(64),
    runtime_code_digest: '0'.repeat(64),
  };

  const context = { work_id: identity.work_id, attempt: 1, scope_digest: source };

  const work: WorkState = {
    schema: 'WorkState/v1',
    workspace_id: workspace,
    revision: 1,
    binding,
    contracts: {
      scope: { schema: 'ImplementationScope/v1', path: '.agent/scope.json', sha256: binding.scope_contract_digest },
      acceptance: {
        schema: 'AcceptanceManifest/v1',
        path: '.agent/acceptance.json',
        sha256: binding.acceptance_manifest_digest,
      },
      decisions: [],
    },
    lease: { ticket_id: 'preparation-ticket', thread_id: owner, generation: 1 },
    execution: {
      run_id: sessionBridgeRunId(workspace, context, 'task_execution'),
      input_digest: '1'.repeat(64),
      phase: 'implementation',
      status: 'active',
      assignment_attempts: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'INTAKE',
      source_revision: source,
      next_action: 'Trace the accepted request.',
      route: 'R3',
      risk: 'high',
      change_kind: 'fix',
      config_binding: {
        config_digest: binding.config_digest,
        schema_digest: binding.schema_digest,
        runtime_code_digest: binding.runtime_code_digest,
      },
      scope: {
        scope_id: binding.scope_id,
        allowed_paths: ['task.ts'],
        fingerprint_paths: ['task.ts'],
        implementation_paths: ['task.ts'],
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'epoch-1',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [],
    },
    artifacts: [
      {
        artifact_id: 'local-session-intake',
        schema: 'VidaLocalSessionIntake/v1',
        path: intakePath,
        sha256: createHash('sha256').update(intakeBytes).digest('hex'),
        stage_id: 'intake',
        source_revision: source,
        scope_id: binding.scope_id,
        ac_ids: binding.ac_ids,
      },
    ],
  };

  const ticketId = 'preparation-ticket';

  const ticket: CoordinationLedger['tickets'][number] = {
    schema: 'CoordinationTicket/v1',
    ticket_id: ticketId,
    ...identity,
    thread_id: owner,
    source_revision: source,
    generation: 1,
    sequence: 1,
    contour_keys: resources,
    exclusive_resources: resources,
    status: 'active',
    claim_ids: ['preparation-claim'],
    expires_at: expiry,
    active_resources: resources,
    blocked_resources: [],
    created_at: now,
  };

  const claim: CoordinationLedger['claims'][number] = {
    schema: 'WorkstreamClaim/v1',
    claim_id: 'preparation-claim',
    ticket_id: ticket.ticket_id,
    work_id: identity.work_id,
    thread_id: owner,
    generation: 1,
    resources,
    lease_expires_at: expiry,
    status: 'active',
    created_at: now,
    renewed_at: now,
  };

  const ledger: CoordinationLedger = {
    schema: 'CoordinationLedger/v1',
    workspace_id: workspace,
    revision: 1,
    open_generation: 1,
    next_sequence: 2,
    tickets: [ticket],
    claims: [claim],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  };

  const file = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
  mkdirSync(path.dirname(file), { recursive: true });

  let db = new Database(file, { strict: true }),
    store = new HostStateStore(db, workspace, undefined, undefined, undefined, undefined, root);

  type FixtureOutcome =
    | { readonly status: 'pending' }
    | { readonly status: 'completed' }
    | { readonly status: 'failed'; readonly error: unknown };

  let outcome: FixtureOutcome = { status: 'pending' };
  store.compareAndSwapHostState({ expectedWork: null, expectedLedger: null, nextWork: work, nextLedger: ledger });
  const journalOwner = openConfiguredMastraSessionLedger(root);
  journalOwner.close();

  const engineFile = path.join(root, config.control.work_root, 'mastra-workflows.v1.sqlite'),
    engine = new Database(engineFile);

  engine.exec('CREATE TABLE mastra_workflow_snapshot (workflow_name TEXT,run_id TEXT,snapshot TEXT)');
  engine.close();
  const input = { identity, attempt: 1, operatorHandle: owner, decisionPointer: 'user:fixture-recovery', config };
  const observed = () => inspectHostWorkspaceDatabase(root, sessionHandoffDatabaseRelativePath(config), workspace);

  return {
    root,
    file,
    engineFile,
    identity,
    workspace,
    config,
    input,
    context,
    observed,
    get db() {
      return db;
    },
    get store() {
      return store;
    },
    complete() {
      outcome = { status: 'completed' };
    },
    fail(error) {
      outcome = { status: 'failed', error };
    },
    reopen() {
      db.close();
      db = new Database(file, { strict: true });
      store = new HostStateStore(db, workspace, undefined, undefined, undefined, undefined, root);
    },
    close() {
      const workOutcome: DatabaseWorkOutcome<void> =
        outcome.status === 'failed' ? { ok: false, error: outcome.error } : { ok: true, value: undefined };

      finishWorkspaceDatabaseClose(
        db,
        workOutcome,
        (database) => {
          try {
            database.close();
          } catch (error) {
            console.error(
              JSON.stringify({
                operation: 'unprepared-recovery-fixture',
                root,
                cleanup: 'retained',
                reason: 'database-close-failed',
              }),
            );
            throw error;
          }

          if (outcome.status === 'completed' && Number.isFinite(deadlineAt) && performance.now() < deadlineAt) {
            console.log(JSON.stringify({ operation: 'unprepared-recovery-fixture', root, cleanup: 'remove-started' }));

            try {
              rmSync(root, { recursive: true, force: true });
              console.log(JSON.stringify({ operation: 'unprepared-recovery-fixture', root, cleanup: 'removed' }));
            } catch (error) {
              console.error(
                JSON.stringify({ operation: 'unprepared-recovery-fixture', root, cleanup: 'remove-failed' }),
              );
              throw error;
            }
          } else {
            console.error(
              JSON.stringify({
                operation: 'unprepared-recovery-fixture',
                root,
                cleanup: 'retained',
                reason:
                  outcome.status === 'failed'
                    ? 'case-failed'
                    : outcome.status === 'pending'
                      ? 'completion-not-marked'
                      : !Number.isFinite(deadlineAt)
                        ? 'invalid-deadline'
                        : 'deadline-expired',
              }),
            );
          }
        },
        'Unprepared recovery fixture work and close failed',
      );
    },
  };
}

function recoveryInspectionArgs(
  root: string,
  context: { readonly work_id: string; readonly attempt: number; readonly scope_digest: string },
): string[] {
  return [
    '--project-root',
    root,
    '--repository',
    'recovery-repository',
    '--project',
    'project',
    '--work-path',
    'task.ts',
    '--work-id',
    context.work_id,
    '--attempt',
    String(context.attempt),
    '--scope-digest',
    context.scope_digest,
    '--team',
    'default-development',
    '--kind',
    'task',
    '--intent',
    'task_execution',
    '--workflow',
    'task_execution',
  ];
}

describe('unprepared recovery', () => {
  test('public inspection observes missing Host storage without creating it', async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-missing-inspection-'));
    let completed = false;

    try {
      const config = initializeRecoveryInspectionFixture(root);
      const relativeDatabase = sessionHandoffDatabaseRelativePath(config);
      const database = path.join(root, relativeDatabase);
      const gate = path.join(root, '.vida', 'storage-admission.v1.sqlite');

      const args = recoveryInspectionArgs(root, {
        work_id: 'never-admitted',
        attempt: 1,
        scope_digest: 'a'.repeat(64),
      });

      const inspectAbsent = async () => {
        expect(existsSync(database)).toBe(false);
        const gateBefore = existsSync(gate) ? readFileSync(gate) : null;
        const observed = await runSuccessfully([...args, '--inspect', 'true']);
        expect(observed).toMatchObject({
          schema: 'VidaLocalSessionInspection/v1',
          work_version: null,
          ledger_version: null,
          journal_version: null,
          diagnosis: { reason: 'session_absent', rights_granted: false },
        });
        expect(existsSync(database)).toBe(false);
        expect(existsSync(gate) ? readFileSync(gate) : null).toEqual(gateBefore);
      };

      await inspectAbsent();
      const workspace = deriveWorkspaceId(config.repository.repository_id, root);
      acquireStorageReadAdmission(root, workspace, relativeDatabase).close();
      await inspectAbsent();
      const wal = database + '-wal';
      mkdirSync(path.dirname(wal), { recursive: true });
      writeFileSync(wal, 'retained WAL bytes', { flag: 'wx' });
      await assert.rejects(run([...args, '--inspect', 'true']), {
        message: /workspace database is absent with retained sidecar: -wal/,
      });
      expect(existsSync(database)).toBe(false);
      expect(readFileSync(wal, 'utf8')).toBe('retained WAL bytes');
      unlinkSync(wal);
      const foreignGate = new Database(gate, { create: false, strict: true });

      try {
        foreignGate.query('UPDATE storage_admission_meta SET workspace_id=? WHERE id=1').run('b'.repeat(64));
      } finally {
        foreignGate.close();
      }

      const foreignBytes = readFileSync(gate);
      await assert.rejects(run([...args, '--inspect', 'true']), { message: /gate identity differs/ });
      expect(existsSync(database)).toBe(false);
      expect(readFileSync(gate)).toEqual(foreignBytes);
      completed = true;
    } finally {
      if (completed) rmSync(root, { recursive: true, force: true });
      else
        process.stderr.write(`Retained missing Host inspection fixture: ${root}
`);
    }
  });

  test('public inspection diagnoses incomplete preparation without changing retained state', async () => {
    const fixture = unpreparedRecoveryFixture(performance.now() + 5_000);

    try {
      const before = fixture.observed();
      const engineBefore = readFileSync(fixture.engineFile);
      const args = recoveryInspectionArgs(fixture.root, fixture.context);
      const hostConnections = new Set<Database>();
      const writableConnections = new Set<Database>();
      const exec: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'exec')?.value;

      requireTypedFunction<Database['exec']>(exec, 'SQLite exec method is unavailable');

      const observe = spyOn(Database.prototype, 'exec').mockImplementation(function (this: Database, sql, ...params) {
        if (this.filename === fixture.file) {
          hostConnections.add(this);

          if (sql === 'PRAGMA journal_mode=WAL') writableConnections.add(this);
        }

        return exec.call(this, sql, ...params);
      });

      let result: unknown;

      try {
        result = await runSuccessfully([...args, '--inspect', 'true']);
      } finally {
        observe.mockRestore();
      }

      expect(writableConnections.size).toBe(0);
      expect(hostConnections.size).toBe(2);
      expect(result).toMatchObject({
        schema: 'VidaLocalSessionInspection/v1',
        status: 'inspected',
        work_id: fixture.context.work_id,
        work_version: before.work[0]?.version,
        ledger_version: before.ledger_version,
        journal_version: null,
        diagnosis: {
          reason: 'preparation_incomplete',
          advisory_routes: ['recover-unprepared-work'],
          rights_granted: false,
        },
      });
      await assert.rejects(run(args), { code: 'GAP-VIDA-RUN-PREPARATION-001' });
      expect(fixture.observed()).toEqual(before);
      expect(readFileSync(fixture.engineFile)).toEqual(engineBefore);
      fixture.complete();
    } catch (error) {
      fixture.fail(error);
      throw error;
    } finally {
      fixture.close();
    }
  });

  test('read-only recovery refuses Host hard links before open and after close', async () => {
    const deadline = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadline);
    const alias = path.join(f.root, 'host-link-fixture');
    let restoreInspect: (() => void) | undefined;
    let restoreClose: (() => void) | undefined;
    let primaryFailure: { error: unknown } | undefined;
    let hostIdentity: { dev: number; ino: number } | undefined;
    let inspectionCompleted = false;
    let linked = false;

    const requireTime = () => {
      if (performance.now() >= deadline) throw Error('Unprepared recovery Host identity test deadline expired');
    };

    const removeOwnedLink = () => {
      if (!linked) return;
      const current = lstatSync(alias);

      if (!hostIdentity || current.dev !== hostIdentity.dev || current.ino !== hostIdentity.ino)
        throw Error('Unprepared recovery test link identity changed');
      unlinkSync(alias);
      linked = false;
    };

    const clean = (action: () => void): undefined => {
      try {
        action();

        return undefined;
      } catch (error) {
        f.fail(error);
        throw error;
      }
    };

    try {
      requireTime();
      writeFileSync(
        path.join(f.root, 'inspect.json'),
        JSON.stringify({
          identity: f.identity,
          attempt: 1,
          baselinePath: 'baseline.yaml',
          decisionPointer: f.input.decisionPointer,
        }),
      );

      const args = [
        '--recover-unprepared-work',
        'true',
        '--mode',
        'inspect',
        '--project-root',
        f.root,
        '--native-session-handle',
        f.input.operatorHandle,
        '--request',
        'inspect.json',
      ];

      requireTime();
      expect(parseUnpreparedRecoveryResult(await run(args)).status).toBe('unprepared_recovery_inspected');
      const before = f.observed();
      const hostBytes = readFileSync(f.file);
      const originalIdentity = lstatSync(f.file);
      hostIdentity = { dev: originalIdentity.dev, ino: originalIdentity.ino };
      expect(originalIdentity.nlink).toBe(1);
      requireTime();
      linkSync(f.file, alias);
      linked = true;
      requireTime();
      await Promise.resolve(expect(run(args)).rejects.toThrow('Unprepared recovery Host path unsafe'));
      removeOwnedLink();
      expect(readFileSync(f.file)).toEqual(hostBytes);
      expect(f.observed()).toEqual(before);
      requireTime();

      const originalInspect: unknown = Object.getOwnPropertyDescriptor(
        HostStateStore.prototype,
        'inspectUnpreparedWorkRecovery',
      )?.value;

      requireTypedFunction<HostStateStore['inspectUnpreparedWorkRecovery']>(
        originalInspect,
        'inspectUnpreparedWorkRecovery method is unavailable',
      );

      const inspectSpy = spyOn(HostStateStore.prototype, 'inspectUnpreparedWorkRecovery').mockImplementation(function (
        this: HostStateStore,
        ...parameters: Parameters<HostStateStore['inspectUnpreparedWorkRecovery']>
      ) {
        const result = originalInspect.call(this, ...parameters);

        if (this !== f.store && parameters[0].identity.work_id === f.identity.work_id) inspectionCompleted = true;

        return result;
      });

      restoreInspect = () => inspectSpy.mockRestore();
      const originalClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

      requireTypedFunction<Database['close']>(originalClose, 'SQLite close method is unavailable');

      const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
        this: Database,
        ...parameters: Parameters<Database['close']>
      ) {
        const file = path.resolve(this.filename);
        originalClose.call(this, ...parameters);

        if (inspectionCompleted && !linked && this !== f.db && file === path.resolve(f.file)) {
          linkSync(f.file, alias);
          linked = true;
        }
      });

      restoreClose = () => closeSpy.mockRestore();
      requireTime();
      await Promise.resolve(expect(run(args)).rejects.toThrow('Unprepared recovery Host substituted'));
      expect(inspectionCompleted).toBe(true);
      expect(linked).toBe(true);
      const linkedHost = lstatSync(f.file);
      const linkedAlias = lstatSync(alias);
      expect([linkedAlias.dev, linkedAlias.ino, linkedHost.nlink]).toEqual([linkedHost.dev, linkedHost.ino, 2]);
      restoreClose();
      restoreClose = undefined;
      restoreInspect();
      restoreInspect = undefined;
      removeOwnedLink();
      const after = lstatSync(f.file);
      expect([after.dev, after.ino, after.nlink]).toEqual([originalIdentity.dev, originalIdentity.ino, 1]);
      expect(readFileSync(f.file)).toEqual(hostBytes);
      expect(f.observed()).toEqual(before);
      requireTime();
      f.complete();
    } catch (error) {
      primaryFailure = { error };
      f.fail(error);
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => clean(() => restoreClose?.()),
          () => clean(() => restoreInspect?.()),
          () => clean(removeOwnedLink),
          () => clean(requireTime),
          () =>
            clean(() => {
              f.close();
              requireTime();
            }),
        ],
        primaryFailure,
      );
    }
  });

  test('current registry descriptor and path metadata are resolved without changing recovery identity', () => {
    const f = unpreparedRecoveryFixture(performance.now() + 5_000);

    try {
      const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
      const currentConfig = readFileSync(configPath, 'utf8');

      const metadataChanged = currentConfig
        .replace(
          "  - project_id: 'project'\n    title: 'project'",
          "  - project_id: 'project'\n    title: 'Current recovery descriptor'",
        )
        .replace("    prefix: 'PROJECT'\n", "    prefix: 'RECOVERY'\n")
        .replace(
          '      research: docs/research\n      decisions: docs/decisions',
          '      research: docs/recovery-research\n      decisions: docs/recovery-decisions',
        );

      if (
        metadataChanged === currentConfig ||
        !metadataChanged.includes("title: 'Current recovery descriptor'") ||
        !metadataChanged.includes("    prefix: 'RECOVERY'\n") ||
        !metadataChanged.includes('      research: docs/recovery-research\n')
      )
        throw Error('current registry metadata fixture did not apply every intended change');
      writeFileSync(configPath, metadataChanged);

      const before = f.observed();
      const beforeWork = before.work.find((row) => row.identity.work_id === f.identity.work_id);

      if (!beforeWork?.state) throw Error('original recovery work state is missing');
      const request = f.store.inspectUnpreparedWorkRecovery(f.input);
      expect(f.observed()).toEqual(before);
      expect(request.identity).toEqual(f.identity);
      expect(request.originalWork.binding.project_ids).toEqual([...f.identity.project_ids]);

      const released = f.store.releaseUnpreparedWork(f.input, request);
      expect(released.work?.execution.status).toBe('suspended');
      expect(released.work?.lease).toBeNull();
      expect(released.work?.execution.run_id).toBe(beforeWork.state.execution.run_id);
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      f.close();
    }
  });

  test('uncompleted fixture close retains its root', () => {
    const f = unpreparedRecoveryFixture(performance.now() + 5_000);
    f.close();
    expect(existsSync(f.root)).toBe(true);
  });

  test('completed fixture close removes its root before the case deadline', () => {
    const f = unpreparedRecoveryFixture(performance.now() + 5_000);
    f.complete();
    f.close();
    expect(existsSync(f.root)).toBe(false);
  });

  test('expired case deadline retains a completed fixture root', () => {
    const f = unpreparedRecoveryFixture(performance.now() - 1);
    f.complete();
    f.close();
    expect(existsSync(f.root)).toBe(true);
  });

  test('fixture close retains undefined body failure and native close cause in order', () => {
    const f = unpreparedRecoveryFixture(performance.now() + 5_000);
    const closeError = new Error('injected native close after real close');
    const nativeClose = f.db.close.bind(f.db);

    const closeSpy = spyOn(f.db, 'close').mockImplementation(() => {
      nativeClose();
      throw closeError;
    });

    f.fail(undefined);
    let didThrow = false;
    let thrown: unknown;

    try {
      f.close();
    } catch (error) {
      didThrow = true;
      thrown = error;
    } finally {
      closeSpy.mockRestore();
    }

    expect(didThrow).toBe(true);
    expect(thrown).toBeInstanceOf(AggregateError);

    if (!(thrown instanceof AggregateError)) throw Error('fixture close did not preserve both failure causes');
    const causes: unknown[] = thrown.errors;
    expect(causes).toHaveLength(2);
    expect(causes[0]).toBe(undefined);
    expect(causes[1]).toBe(closeError);
    expect(existsSync(f.root)).toBe(true);
  });

  test('held maintenance and pending FIFO ownership deny even with matching versions', () => {
    const deadlineAt = performance.now() + 5_000;

    for (const fault of ['maintenance', 'fifo']) {
      const f = unpreparedRecoveryFixture(deadlineAt);

      try {
        if (fault === 'maintenance') {
          const digest = 'a'.repeat(64),
            fence = {
              schema: 'MaintenanceFence/v1',
              workspace_id: f.workspace,
              revision: 1,
              generation: 1,
              status: 'held',
              token_digest: digest,
              binding: {
                schema: 'MaintenanceFenceBinding/v1',
                project_ids: ['project'],
                operation_id: 'fixture-maintenance',
                manifest_digest: digest,
                request_digest: digest,
                bindings_digest: digest,
                closure_digest: digest,
                bundle_digest: digest,
              },
            };

          f.db
            .query('INSERT INTO agent_host_maintenance VALUES(?,?,?,?)')
            .run(f.workspace, 1, JSON.stringify(fence), canonicalJsonDigest(fence));
        } else {
          const row: unknown = f.db
            .query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='ledger'")
            .get();

          const payload = requireRecord(row, 'ledger database row').payload;

          if (!isStringValue(payload)) throw Error('ledger database payload is invalid');
          const ledger = requireRecord(parseJsonUnknown(payload), 'ledger payload');
          const validated = validateCoordinationLedgerV1(ledger);

          if (!validated.ok) throw Error('fixture coordination ledger is invalid');
          const revision = ledger.revision;
          const nextSequence = ledger.next_sequence;
          const tickets = ledger.tickets;

          if (!isNumberValue(revision) || !isNumberValue(nextSequence) || !Array.isArray(tickets))
            throw Error('ledger publication fields are invalid');
          const ticket = requireRecord(tickets[0], 'ledger ticket');

          if (ticket.sequence !== 1) throw Error('ledger ticket sequence is invalid');
          ledger.revision = revision + 1;
          ledger.next_sequence = 3;
          ticket.sequence = 2;
          tickets.push({
            ...ticket,
            ticket_id: 'earlier-queue',
            thread_id: 'foreign-owner',
            sequence: 1,
            status: 'queued',
            claim_ids: [],
            active_resources: [],
            expires_at: null,
          });
          f.db
            .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE kind='ledger'")
            .run(revision + 1, JSON.stringify(ledger), canonicalJsonDigest(ledger));
        }

        const before = f.observed();
        expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow(
          fault === 'maintenance' ? /maintenance fence/ : /FIFO conflict/,
        );
        expect(f.observed()).toEqual(before);
        f.complete();
      } catch (error) {
        f.fail(error);
        throw error;
      } finally {
        f.close();
      }
    }
  });
  test('failure between Work and Ledger publication rolls back and same request can retry', () => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);
    let spy: QuerySpyHandle | undefined;

    try {
      const request = f.store.inspectUnpreparedWorkRecovery(f.input);
      const before = f.observed();
      let updates = 0;
      spy = failDatabaseQueryRun(
        f.db,
        (sql) => sql.startsWith('UPDATE agent_host_state SET revision=') && ++updates === 2,
        'injected ledger publication failure',
      );
      expect(() => f.store.releaseUnpreparedWork(f.input, request)).toThrow(/injected ledger publication/);
      spy.mockRestore();
      spy = undefined;
      expect(f.observed()).toEqual(before);
      const retried = f.store.releaseUnpreparedWork(f.input, request);

      if (!retried.work) throw Error('retry work state is missing');
      expect(retried.work.execution.status).toBe('suspended');
      expect(retried.work.lease).toBeNull();
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      spy?.mockRestore();
      f.close();
    }
  });
  test('read-only CLI exposes a retained request; release and lost-ack retry preserve original evidence', async () => {
    const started = performance.now();
    const deadlineAt = started + 8_000;
    const f = unpreparedRecoveryFixture(deadlineAt);

    const phase = (name: string) =>
      console.log(
        JSON.stringify({
          operation: 'unprepared-recovery-sequence',
          phase: name,
          elapsed_ms: performance.now() - started,
        }),
      );

    phase('fixture-created');

    try {
      const beforeDiagnosis = f.observed();
      phase('diagnosis-before-observed');

      const diagnosis = inspectLocalSession({
        repositoryRoot: f.root,
        config: f.config,
        projectIds: f.identity.project_ids,
        integrationsDigest: f.identity.integrations_digest,
        workId: f.identity.work_id,
        attempt: 1,
      });

      phase('diagnosis-returned');
      expect(diagnosis).toMatchObject({
        diagnosis: {
          reason: 'preparation_incomplete',
          evidence: {
            journal_version: diagnosis.journal_version,
            work_version: diagnosis.work_version,
            ledger_version: diagnosis.ledger_version,
          },
          advisory_routes: ['recover-unprepared-work'],
          rights_granted: false,
        },
      });
      expect(diagnosis.journal_version).toBeNull();
      expect(diagnosis.work_version).not.toBeNull();
      expect(diagnosis.lease).not.toBeNull();
      const diagnosedState = f.observed();
      expect(diagnosedState).toEqual(beforeDiagnosis);
      phase('diagnosis-complete');
      const baseline = readFileSync(path.join(f.root, 'baseline.yaml'));
      const delivered = baseline.toString('utf8').replace('config_revision: 1', 'config_revision: 2');
      writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), delivered);
      expect(loadRuntimeConfig(f.root).config_revision).toBe(2);
      expect(f.config.config_revision).toBe(1);
      const before = diagnosedState;
      const originalWork = before.work[0];
      const originalTicket = before.ledger?.tickets[0];

      if (!originalWork || !originalTicket || !before.ledger || !before.ledger_version)
        throw Error('seeded recovery work or ledger is missing');
      expect(before.work).toHaveLength(1);
      expect(before.ledger.tickets).toHaveLength(1);
      expect(before.ledger.claims).toHaveLength(1);
      expect(
        f.db.query('SELECT COUNT(*) AS count FROM agent_host_maintenance WHERE workspace_id=?').get(f.workspace),
      ).toEqual({ count: 0 });

      const expectedRequest = {
        identity: f.identity,
        attempt: 1,
        operatorHandle: f.input.operatorHandle,
        decisionPointer: f.input.decisionPointer,
        expectedWork: originalWork.version,
        expectedLedger: before.ledger_version,
        expectedMaintenanceGeneration: 0,
        originalWork: originalWork.state,
        originalTicket,
        originalClaims: before.ledger.claims,
      };

      const base = {
        identity: f.identity,
        attempt: 1,
        baselinePath: 'baseline.yaml',
        decisionPointer: f.input.decisionPointer,
      };

      writeFileSync(path.join(f.root, 'inspect.json'), JSON.stringify(base));

      const args = [
        '--recover-unprepared-work',
        'true',
        '--mode',
        'inspect',
        '--project-root',
        f.root,
        '--native-session-handle',
        f.input.operatorHandle,
        '--request',
        'inspect.json',
      ];

      const inspectedResult = await runSuccessfully(args);
      phase('public-inspect-returned');
      const inspected = parseUnpreparedRecoveryResult(inspectedResult);
      const inspectedEnvelope = requireRecord(inspected.request, 'unprepared recovery request envelope');

      if (
        inspected.next_operation !== 'release_unprepared_work' ||
        inspected.rights_granted !== false ||
        !isPlainRecord(inspectedEnvelope.request)
      )
        throw Error('unprepared recovery inspection result is invalid');
      const inspectedRequest = inspectedEnvelope.request;
      expect(inspectedRequest).toEqual(expectedRequest);
      expect(f.observed()).toEqual(before);
      phase('inspect-complete');
      writeFileSync(path.join(f.root, 'apply.json'), JSON.stringify(inspectedEnvelope));

      const apply = args.map((value, index) =>
        args[index - 1] === '--mode' ? 'apply' : args[index - 1] === '--request' ? 'apply.json' : value,
      );

      const releasedResult = await runSuccessfully(apply);
      phase('public-apply-returned');
      const released = parseUnpreparedRecoveryResult(releasedResult);

      if (released.status !== 'unprepared_execution_released' || released.rights_granted !== false)
        throw Error('unprepared recovery release result is invalid');
      const after = f.observed();
      const matchingWork = after.work.find((row) => row.identity.work_id === f.identity.work_id);

      if (!matchingWork?.state || !after.ledger) throw Error('released work or ledger is missing');
      const state = matchingWork.state;
      const beforeWork = before.work[0];

      if (!beforeWork) throw Error('before work snapshot is missing');
      expect(state.lease).toBeNull();
      expect(state.execution.status).toBe('suspended');
      expect(state.artifacts).toEqual(beforeWork.state.artifacts);
      expect(state.binding).toEqual(beforeWork.state.binding);
      expect(state.execution.run_id).toBe(beforeWork.state.execution.run_id);
      expect(after.journals).toEqual(before.journals);
      phase('apply-complete');

      const operation = after.ledger.operations.find(
        (item) => item.kind === 'release' && item.ticket_id === expectedRequest.originalTicket.ticket_id,
      );

      if (!operation || !isStringValue(operation.created_at)) throw Error('release operation is missing');
      expect(rfc3339TimestampMilliseconds(operation.created_at)).not.toBeNull();
      const releasedClaims = after.ledger.claims.filter((item) => item.ticket_id === operation.ticket_id);
      expect(releasedClaims.length).toBe(expectedRequest.originalClaims.length);

      for (const claim of releasedClaims) {
        expect(claim.status).toBe('released');
        expect(claim.renewed_at).toBe(operation.created_at);
      }

      f.reopen();
      const retriedResult = await runSuccessfully(apply);
      phase('public-retry-returned');
      const retried = parseUnpreparedRecoveryResult(retriedResult);
      expect(retried.work_version).toEqual(released.work_version);
      expect(retried.ledger_version).toEqual(released.ledger_version);
      expect(f.observed()).toEqual(after);
      phase('retry-complete');
      expect(readFileSync(path.join(f.root, 'baseline.yaml'))).toEqual(baseline);
      expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(delivered);
      writeFileSync(
        path.join(f.root, 'changed.json'),
        JSON.stringify({ ...inspectedEnvelope, decisionPointer: 'user:changed' }),
      );
      await Promise.resolve(
        expect(
          run(apply.map((value, index) => (apply[index - 1] === '--request' ? 'changed.json' : value))),
        ).rejects.toThrow(),
      );
      phase('changed-request-rejected');
      expect(f.observed()).toEqual(after);
      phase('changed-request-denied');
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      f.close();
    }
  }, 8_000);
  test('shape-valid impossible retained timestamp denies exact retry without effects', () => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);

    try {
      const request = f.store.inspectUnpreparedWorkRecovery(f.input);
      f.store.releaseUnpreparedWork(f.input, request);

      const row: unknown = f.db
        .query<{ payload: string }, []>("SELECT payload FROM agent_host_state WHERE kind='ledger'")
        .get();

      const payload = requireRecord(row, 'ledger database row').payload;

      if (!isStringValue(payload)) throw Error('ledger database payload is invalid');
      const ledger = requireRecord(parseJsonUnknown(payload), 'ledger payload');
      const validated = validateCoordinationLedgerV1(ledger);

      if (!validated.ok || !Array.isArray(ledger.operations)) throw Error('fixture coordination ledger is invalid');

      const operation = ledger.operations
        .map((item) => requireRecord(item, 'ledger operation'))
        .find((item) => item.kind === 'release' && item.ticket_id === request.originalTicket.ticket_id);

      if (!operation) throw Error('release operation is missing');
      expect(operation).toBeDefined();
      operation.created_at = '2026-02-31T00:00:00Z';
      f.db
        .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='ledger'")
        .run(JSON.stringify(ledger), canonicalJsonDigest(ledger));
      f.reopen();
      const before = f.observed();
      expect(() => f.store.releaseUnpreparedWork(f.input, request)).toThrow(
        'unprepared recovery operation timestamp invalid',
      );
      expect(f.observed()).toEqual(before);
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      f.close();
    }
  });
  test.each([
    ['project', 'project identity'],
    ['integration', 'integration identity'],
    ['storage', 'storage root'],
  ] as const)('retained apply rejects current selected %s drift (%s) without effects', async (fault) => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);

    try {
      const base = {
        identity: f.identity,
        attempt: 1,
        baselinePath: 'baseline.yaml',
        decisionPointer: f.input.decisionPointer,
      };

      writeFileSync(path.join(f.root, 'inspect.json'), JSON.stringify(base));

      const args = [
        '--recover-unprepared-work',
        'true',
        '--mode',
        'inspect',
        '--project-root',
        f.root,
        '--native-session-handle',
        f.input.operatorHandle,
        '--request',
        'inspect.json',
      ];

      const inspected = parseUnpreparedRecoveryResult(await run(args));
      const inspectedEnvelope = requireRecord(inspected.request, 'unprepared recovery request envelope');

      if (!isPlainRecord(inspectedEnvelope.request)) throw Error('unprepared recovery inspection request is invalid');
      const currentRequest = f.store.inspectUnpreparedWorkRecovery(f.input);
      expect(inspectedEnvelope.request).toEqual({ ...currentRequest });
      writeFileSync(path.join(f.root, 'apply.json'), JSON.stringify(inspectedEnvelope));
      const baseline = readFileSync(path.join(f.root, 'baseline.yaml'));
      const current = baseline.toString('utf8').replace('config_revision: 1', 'config_revision: 2');

      const delivered =
        fault === 'project'
          ? current.replaceAll("'project'", "'other'")
          : fault === 'integration'
            ? current.replace('tenant_id: local', 'tenant_id: changed')
            : current.replaceAll('work_root: .agent/work', 'work_root: .agent/other');

      writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), delivered);
      expect(loadRuntimeConfig(f.root).config_revision).toBe(2);

      const before = f.observed(),
        engine = readFileSync(f.engineFile);

      expect(() => f.store.releaseUnpreparedWork(f.input, currentRequest)).toThrow();
      expect(f.observed()).toEqual(before);

      const apply = args.map((value, index) =>
        args[index - 1] === '--mode' ? 'apply' : args[index - 1] === '--request' ? 'apply.json' : value,
      );

      await Promise.resolve(expect(run(apply)).rejects.toThrow());
      expect(f.observed()).toEqual(before);
      expect(readFileSync(f.engineFile)).toEqual(engine);
      expect(readFileSync(path.join(f.root, 'baseline.yaml'))).toEqual(baseline);
      expect(readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(delivered);
      expect(existsSync(path.join(f.root, '.agent/other/session-handoff.v1.sqlite'))).toBe(false);
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      f.close();
    }
  });
  test('stale Work Ledger maintenance and foreign caller deny without changes', () => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);

    try {
      const request = f.store.inspectUnpreparedWorkRecovery(f.input),
        before = f.observed();

      for (const change of [
        { expectedWork: { ...request.expectedWork, revision: 99 } },
        { expectedLedger: { ...request.expectedLedger, revision: 99 } },
        { expectedMaintenanceGeneration: 99 },
        { operatorHandle: 'foreign' },
        { attempt: 2 },
      ]) {
        expect(() => f.store.releaseUnpreparedWork(f.input, { ...request, ...change })).toThrow();
        expect(f.observed()).toEqual(before);
      }

      expect(() => f.store.inspectUnpreparedWorkRecovery({ ...f.input, operatorHandle: 'foreign' })).toThrow(
        /same-owner/,
      );
      expect(f.observed()).toEqual(before);
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      f.close();
    }
  });
  test.each([
    ['missing', 'missing engine database'],
    ['journal', 'retained session journal row'],
    ['base', 'surviving base snapshot'],
    ['alias', 'unknown alias snapshot'],
    ['malformed', 'malformed snapshot'],
    ['correction', 'corrective recovery row'],
  ] as const)('%s (%s) denies inspection with custody intact', (fault) => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);

    try {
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
            fault === 'base'
              ? requireFixtureWorkState(f.store, f.identity).execution.run_id
              : 'unknown-corrective-alias';

        const state = {
          work_id: f.identity.work_id,
          attempt: 1,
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

        engine
          .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,?)')
          .run(
            'task_execution',
            runId,
            fault === 'malformed' ? '{}' : JSON.stringify({ runId, status: 'suspended', context: { input: state } }),
          );
        engine.close();
      }

      const before = f.observed();
      expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow();
      expect(f.observed()).toEqual(before);
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      f.close();
    }
  });
  test.each(['unrelated', 'same-run', 'same-work', 'malformed', 'null', 'json5'])(
    'binary snapshot %s preserves absence controls and engine custody',
    (fault: string) => {
      const deadlineAt = performance.now() + 5_000;
      const f = unpreparedRecoveryFixture(deadlineAt);

      try {
        const workId = fault === 'same-work' ? f.identity.work_id : 'unrelated-work';
        const attempt = fault === 'same-work' ? 2 : 1;

        const runId =
          fault === 'same-run'
            ? requireFixtureWorkState(f.store, f.identity).execution.run_id
            : sessionBridgeRunId(f.workspace, { ...f.context, work_id: workId, attempt }, 'task_execution');

        if (fault === 'same-work')
          expect(runId).not.toBe(requireFixtureWorkState(f.store, f.identity).execution.run_id);

        if (fault === 'same-run') expect(workId).not.toBe(f.identity.work_id);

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

        const snapshot = JSON.stringify({ runId, status: 'success', context: { input: state } });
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
                    : snapshot.replace('{', '{/* comment */'),
              );
          } else {
            engine
              .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))')
              .run('task_execution', runId, snapshot);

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
        f.complete();
      } catch (error) {
        f.fail(error);
        throw error;
      } finally {
        f.close();
      }
    },
  );
  test('oversized engine snapshots deny before any payload census fetch', () => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);
    let guard: QuerySpyHandle | undefined;

    try {
      const engine = new Database(f.engineFile);

      try {
        engine
          .query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,?)')
          .run('unrelated', 'unrelated', 'x'.repeat(8 * 1024 * 1024 + 1));
      } finally {
        engine.close();
      }

      const before = f.observed();
      let payloadFetches = 0;
      guard = observeDatabaseQuery(f.db, (sql) => {
        if (sql.startsWith('SELECT workflow_name,run_id,')) payloadFetches++;
      });
      expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow('census bytes exceed bound');
      expect(payloadFetches).toBe(0);
      expect(f.observed()).toEqual(before);
      guard.mockRestore();
      guard = undefined;
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      guard?.mockRestore();
      f.close();
    }
  });

  test('decoded JSONB census bytes deny before fetching payloads even when storage fits', () => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);
    let guard: QuerySpyHandle | undefined;

    try {
      const engine = new Database(f.engineFile);

      try {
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
      } finally {
        engine.close();
      }

      const before = f.observed(),
        bytes = readFileSync(f.engineFile);

      let payloadFetches = 0;
      guard = observeDatabaseQuery(f.db, (sql) => {
        if (sql.startsWith('SELECT workflow_name,run_id,')) payloadFetches++;
      });
      expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow('decoded census bytes exceed bound');
      expect(payloadFetches).toBe(0);
      expect(f.observed()).toEqual(before);
      expect(readFileSync(f.engineFile)).toEqual(bytes);
      guard.mockRestore();
      guard = undefined;
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      guard?.mockRestore();
      f.close();
    }
  });

  test('pending and UNKNOWN producer markers block recovery and remain untouched', () => {
    const deadlineAt = performance.now() + 5_000;

    for (const status of ['reserved', 'commit_unknown']) {
      const f = unpreparedRecoveryFixture(deadlineAt);

      try {
        const marker = {
          schema: 'OperationReservation/v1',
          store_id: 'vida-session-producers',
          operation_key: 'b'.repeat(64),
          request_digest: 'c'.repeat(64),
          revision: 1,
          fencing_token: randomUUID(),
          status,
          created_at: new Date().toISOString(),
        };

        if (status === 'commit_unknown') Object.assign(marker, { terminal_revision: 2 });

        const generation = randomUUID();
        f.db.query('INSERT INTO agent_host_governance_stores VALUES(?,?,?,?)').run(
          f.workspace,
          marker.store_id,
          generation,
          canonicalJsonDigest({
            workspace_id: f.workspace,
            store_id: marker.store_id,
            kind: 'store',
            record_key: generation,
            revision: 1,
            payload: null,
          }),
        );
        f.db.query('INSERT INTO agent_host_governance VALUES(?,?,?,?,?,?,?)').run(
          f.workspace,
          marker.store_id,
          'operation',
          marker.operation_key,
          status === 'reserved' ? 1 : 2,
          JSON.stringify(marker),
          canonicalJsonDigest({
            workspace_id: f.workspace,
            store_id: marker.store_id,
            kind: 'operation',
            record_key: marker.operation_key,
            revision: status === 'reserved' ? 1 : 2,
            payload: marker,
          }),
        );
        const before = f.observed();
        expect(() => f.store.inspectUnpreparedWorkRecovery(f.input)).toThrow(/pending or unknown/);
        expect(f.observed()).toEqual(before);
        f.complete();
      } catch (error) {
        f.fail(error);
        throw error;
      } finally {
        f.close();
      }
    }
  });
  test("producer reservation cannot race recovery apply's Host-state writer fence", () => {
    const deadlineAt = performance.now() + 5_000;
    const f = unpreparedRecoveryFixture(deadlineAt);
    let peer: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;
    let spy: QuerySpyHandle | undefined;

    try {
      const request = f.store.inspectUnpreparedWorkRecovery(f.input);
      peer = openConfiguredMastraSessionLedger(f.root);
      const activePeer = peer;
      const originalRunId = request.originalWork.execution.run_id;

      if (!originalRunId) throw Error('recovery run identity is missing');
      let attempted = false;
      spy = observeDatabaseQuery(f.db, (sql) => {
        if (sql.startsWith('SELECT workspace_id,kind,id,revision,digest,') && !attempted) {
          attempted = true;
          expect(f.db.inTransaction).toBe(true);
          expect(() =>
            activePeer.beginSessionProducer({
              projectIds: ['project'],
              selection: {
                team: 'default-development',
                kind: 'task',
                intent: 'task_execution',
                project: 'project',
                risk_flags: [],
                labels: [],
              },
              context: f.context,
              workflowId: 'task_execution',
              runId: originalRunId,
              phase: 'start',
            }),
          ).toThrow(/locked|busy/i);
        }
      });
      f.store.releaseUnpreparedWork(f.input, request);
      expect(attempted).toBe(true);
      expect(f.observed().governance).toEqual([]);
      spy.mockRestore();
      spy = undefined;
      peer.close();
      peer = undefined;
      f.complete();
    } catch (error) {
      f.fail(error);
      throw error;
    } finally {
      spy?.mockRestore();
      peer?.close();
      f.close();
    }
  });
});
