// Shared host-state fixture lifecycle state and hooks for tests/bun/host-state.test.ts and the
// extracted host-state chunk suites. Moved state variables are exported live bindings so test
// bodies observe per-test updates. The three fixture-held variables (store, database,
// preserveHostFixtureRoot) remain in each test file; hooks mirror them through accessors and
// write mirrors back at every exit path. Fixture-shared helpers below read the registered
// accessors so moved helpers keep observing the caller file's current fixture variables.

import { afterEach, beforeAll, beforeEach, expect, mock } from 'bun:test';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  HostStateStore,
  openHostStateDatabase,
  type CoordinationClaim,
  type CoordinationLedger,
  type CoordinationTicket,
  type HostStateSnapshot,
  type MaintenanceFenceBinding,
  type MaintenanceReleaseVerifier,
  type ReconciliationGateBinding,
  type StateVersion,
  type WorkIdentity,
  type WorkMigrationLineage,
  type WorkState,
  type WorkflowAttemptApprovalVerifier,
  type WorkflowAttemptReceipt,
  type WorkflowAttemptReconciliationAuthorization,
  type WorkflowAttemptReconciliationVerifier,
} from '../../src/host-state.ts';
import { validateLifecycleAggregate, type LifecycleState } from '../../src/lifecycle/lifecycle-state.ts';
import { validateCoordinationLedgerV1 } from '../../src/contracts/envelopes.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { configuredTestContext } from '../configured-context.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import { completeOwnedCleanup, type OwnedCleanupStatus } from '../../tooling/owned-cleanup-completion.ts';
import { validateInitialSourceContinuationLineage } from '../../src/orchestration/admitted-development-packet.ts';
import { acquireLocalSourceWriterLease, admitLocalSessionWork } from '../../src/orchestration/local-work-admission.ts';
import { expectRejection } from '../helpers/expect-rejection.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { bindControlledRuntimeInitialization } from '../helpers/controlled-runtime-initialization-fixture.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import {
  openConfiguredMastraSessionLedger,
  type MastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  createInitialSourceWorkFixture,
  hostDatabase as initialSourceHostDatabase,
  hostStore as initialSourceHostStore,
} from '../helpers/initial-source-work-fixture.ts';
import { prepareQueuedInitialSourceTaskSource } from '../helpers/queued-initial-source-tasksource-fixture.ts';
import { createWorkflowReconciliationAuthorization } from '../helpers/workflow-reconciliation-authorization-fixture.ts';
import {
  createLocalSessionReconciliationVerifier,
  reconcileUnissuedLocalSessionAction,
} from '../../src/orchestration/local-session-reconciliation.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { computeEdictumWorkflowApprovalEvidenceDigest } from '../../src/governance/edictum-boundary.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { createTestTrustedHostLauncherCapability } from '../../src/runtime-kernel.ts';
import { trustedTaskSourcePolicyDecision } from './task-source-host-fixture.ts';
import { sqliteCatalogRows, type MaintenanceSqlRow } from './host-state-sql-readers.ts';

export const workspace = 'a'.repeat(64);

export const runtimeConfigPrefix = (value: string): string => {
  const cleaned = value.toUpperCase().replace(/[^A-Z0-9]/g, '');

  return /^[A-Z]/.test(cleaned) ? cleaned : `P${cleaned}`;
};

export const bundleRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

export const identity = {
  repository_id: 'project-repository',
  project_ids: ['project'],
  integrations_digest: 'e'.repeat(64),
  work_id: 'work',
} satisfies WorkIdentity;

export let root!: string;
export let configuredInstructionRoot!: string;

type HostFixtureInputs = { instructions: Buffer; sidecar: Buffer; runtimeTemplate: string };

let hostFixtureInputs!: HostFixtureInputs;

export let databasePath!: string;

export const handles: Database[] = [];
export const admittedHostDatabases = new WeakSet<Database>();
export const children: import('node:child_process').ChildProcess[] = [];
export const producerRoots: string[] = [];
export const failedProducerRoots = new Set<string>();

export let sourceLeaseConfig: ReturnType<typeof loadRuntimeConfig>;

export function firstOf<T>(values: readonly T[], label: string): T {
  const first = values[0];

  if (first === undefined) throw new Error(`${label} fixture is missing`);

  return first;
}

export type HostStateFixtureHookAccessors = {
  getStore: () => HostStateStore;
  setStore: (store: HostStateStore) => void;
  getDatabase: () => Database;
  setDatabase: (database: Database) => void;
  getPreserveHostFixtureRoot: () => boolean | 'expected UNKNOWN' | 'case failed or timed out';
  setPreserveHostFixtureRoot: (value: boolean | 'expected UNKNOWN' | 'case failed or timed out') => void;
};

let fixtureHookAccessors: HostStateFixtureHookAccessors | undefined;

export function registerHostStateFixtureHooks(accessors: HostStateFixtureHookAccessors): void {
  fixtureHookAccessors = accessors;
  beforeAll(() => {
    fixtureHookAccessors = accessors;
  });

  const { getStore, setStore, getDatabase, setDatabase, getPreserveHostFixtureRoot, setPreserveHostFixtureRoot } =
    accessors;

  beforeAll(() => {
    configuredInstructionRoot = configuredTestContext().repositoryRoot;
    hostFixtureInputs = {
      instructions: readFileSync(path.join(configuredInstructionRoot, 'AGENTS.md')),
      sidecar: readFileSync(path.join(configuredInstructionRoot, 'AGENT.sidecar.md')),
      runtimeTemplate: readFileSync(path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8'),
    };
  });

  beforeEach(async () => {
    let store = getStore();
    let database = getDatabase();
    let preserveHostFixtureRoot = getPreserveHostFixtureRoot();
    preserveHostFixtureRoot = false;
    root = await mkdtemp(path.join(tmpdir(), 'host-state-'));

    try {
      writeFileSync(path.join(root, 'AGENTS.md'), hostFixtureInputs.instructions);
      writeFileSync(path.join(root, 'AGENT.sidecar.md'), hostFixtureInputs.sidecar);
      const policyRoot = path.join(root, 'docs/agent-instructions');
      mkdirSync(policyRoot, { recursive: true });
      writeFileSync(
        path.join(policyRoot, 'documentation-policy.v1.json'),
        JSON.stringify(
          {
            schema: 'DocumentationPolicy/v1',
            policy_id: 'host-state-test-documentation',
            project_id: firstOf(identity.project_ids, 'fixture project identity'),
            source_path: 'docs/agent-instructions/documentation-policy.v1.json',
            owner: 'project:host-state-test',
            required: true,
            canonical_roots: ['docs/agent-instructions'],
            map_paths: ['docs/agent-instructions/index.md'],
            excluded_roots: ['.agent', '.planning'],
            changelog_required: false,
            changelog_path: null,
            relations: ['documents'],
            updated_at: '2026-10-13T00:00:00.000Z',
          },
          null,
          2,
        ) + '\n',
      );
      writeFileSync(path.join(policyRoot, 'index.md'), '# Fixture documentation map\n');

      const runtimeTemplate = hostFixtureInputs.runtimeTemplate
        .replaceAll('{{REPOSITORY}}', identity.repository_id)
        .replaceAll('{{REPOSITORY_PREFIX}}', runtimeConfigPrefix(identity.repository_id))
        .replaceAll('{{PROJECT}}', firstOf(identity.project_ids, 'project identity'))
        .replaceAll('{{PRODUCT_PREFIX}}', runtimeConfigPrefix(firstOf(identity.project_ids, 'project identity')))
        .replaceAll('{{BUNDLE}}', 'vida-agent');

      writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), runtimeTemplate);
      // The configured development-lifecycle source is package-owned and is resolved through runtimePackageAccess.
      sourceLeaseConfig = loadRuntimeConfig(root);
      databasePath = path.join(root, 'authority.db');
      database = openHostStateDatabase(root, 'authority.db', workspace);
      admittedHostDatabases.add(database);
      handles.push(database);
      store = new HostStateStore(database, workspace);
    } catch (error) {
      preserveHostFixtureRoot = true;
      throw error;
    } finally {
      setStore(store);
      setDatabase(database);
      setPreserveHostFixtureRoot(preserveHostFixtureRoot);
    }
  });

  afterEach(async () => {
    let preserveHostFixtureRoot = getPreserveHostFixtureRoot();

    try {
      identity.integrations_digest = 'e'.repeat(64);

      for (const child of children.splice(0)) if (child.exitCode === null) child.kill();

      for (const handle of handles.splice(0)) {
        if (admittedHostDatabases.has(handle)) closeWorkspaceDatabaseWithAdmission(handle);
        else handle.close();
      }

      for (const fixtureRoot of producerRoots.splice(0)) {
        if (
          path.dirname(fixtureRoot) !== path.resolve(tmpdir()) ||
          !path.basename(fixtureRoot).startsWith('vida-producer-')
        )
          throw new Error('unsafe producer fixture cleanup');

        if (failedProducerRoots.delete(fixtureRoot)) {
          console.error('Failed producer fixture retained: ' + fixtureRoot);
          continue;
        }

        try {
          await rm(fixtureRoot, { recursive: true, force: true });
        } catch (error) {
          if (!(error instanceof Error) || !('code' in error) || error.code !== 'EBUSY') throw error;
          console.error('Closed producer fixture retained (OS EBUSY): ' + fixtureRoot);
        }
      }

      const relative = path.relative(path.resolve(tmpdir()), path.resolve(root));

      if (!relative.startsWith('host-state-') || relative.includes(path.sep)) throw new Error('unsafe scratch cleanup');

      if (preserveHostFixtureRoot) {
        const reason = isStringValue(preserveHostFixtureRoot) ? preserveHostFixtureRoot : 'setup failed';
        preserveHostFixtureRoot = false;
        console.error(`Host fixture ${reason}; scratch root retained: ${root}`);

        return;
      }

      await rm(root, { recursive: true, force: true });
    } finally {
      setPreserveHostFixtureRoot(preserveHostFixtureRoot);
    }
  });
}

function requireFixtureHookAccessors(): HostStateFixtureHookAccessors {
  if (!fixtureHookAccessors) throw new Error('host-state fixture hooks are not registered');

  return fixtureHookAccessors;
}

export const nativeHostWorkflowCaseTimeoutMs = 60_000;

export const failedFinalHostCaseTimeoutMs = 20_000;
// These integration cases exercise the real workflow and writer reservation during setup.

export type HostStateWrite = Parameters<HostStateStore['compareAndSwapHostState']>[0];

export type DeepMutable<T> = T extends (...args: never[]) => infer _FunctionReturn
  ? T
  : T extends readonly (infer Item)[]
    ? DeepMutable<Item>[]
    : T extends object
      ? { -readonly [Key in keyof T]: DeepMutable<T[Key]> }
      : T;

export type HostSnapshot = HostStateSnapshot;

export type PresentHostSnapshot = HostSnapshot & {
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
};

export type GovernanceSqlRow = {
  readonly workspace_id: string;
  readonly store_id: string;
  readonly kind: string;
  readonly record_key: string;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
};

export type HostStateSqlRow = {
  readonly workspace_id: string;
  readonly kind: string;
  readonly id: string;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
};

export type SessionLedgerSqlRow = {
  readonly workspace_id: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
};

export type RevisionPayloadDigestSqlRow = {
  readonly revision: number;
  readonly payload: string;
  readonly digest: string;
};

export type ProducerInput = Parameters<HostStateStore['beginSessionProducer']>[1];

type ProducerOperationSqlRow = { readonly revision: number; readonly payload: string };

type BridgeOpenArgs = Parameters<typeof MastraSessionBridge.open>[0];

type ProducerInputBase = Omit<
  ProducerInput,
  'phase' | 'runId' | 'expectedWork' | 'expectedLedger' | 'expectedJournal' | 'maintenanceGeneration'
>;

export type MutableHostStateWrite = DeepMutable<HostStateWrite>;

type WorkBinding = WorkState['binding'];

export function readFixtureHostRows(db: Database) {
  return {
    host: db
      .query<HostStateSqlRow, []>(
        'SELECT workspace_id,kind,id,revision,payload,digest FROM agent_host_state ORDER BY workspace_id,kind,id',
      )
      .all(),
    journal: db
      .query<SessionLedgerSqlRow, []>(
        'SELECT workspace_id,work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt',
      )
      .all(),
  };
}

export function withCorruptedFixtureWorkRow(
  db: Database,
  host: HostStateStore,
  identity: WorkIdentity,
  work: WorkState,
  changed: WorkState,
  verify: () => void,
): void {
  const originalRows = readFixtureHostRows(db);
  const originalPayload = canonicalJson(work);

  const workRows = originalRows.host.filter(
    (row) => row.workspace_id === host.workspaceId && row.kind === 'work' && row.payload === originalPayload,
  );

  expect(workRows).toHaveLength(1);
  const originalRow = requiredValue(workRows[0], 'Persisted fixture Work');
  const changedDigest = canonicalJsonDigest(changed);

  const writeTarget = db.query(
    "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=?",
  );

  expect(
    writeTarget.run(
      canonicalJson(changed),
      changedDigest,
      host.workspaceId,
      originalRow.id,
      originalRow.revision,
      originalRow.digest,
    ).changes,
  ).toBe(1);
  const corruptRows = readFixtureHostRows(db);
  let primaryFailure: { error: unknown } | undefined;

  try {
    verify();
    expect(readFixtureHostRows(db)).toEqual(corruptRows);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          expect(
            writeTarget.run(
              originalRow.payload,
              originalRow.digest,
              host.workspaceId,
              originalRow.id,
              originalRow.revision,
              changedDigest,
            ).changes,
          ).toBe(1);
        },
      ],
      primaryFailure,
    );
  }

  expect(readFixtureHostRows(db)).toEqual(originalRows);
  expect(host.readHostStateSnapshot(identity).work).toEqual(work);
}

export function expectTerminalHostResultMutationDenied(
  db: Database,
  host: HostStateStore,
  identity: WorkIdentity,
  work: WorkState,
  message: string,
): void {
  expect(work.execution.assignment_attempts[0]?.status).toBe('completed');
  const changedResult = { fixture_only: true, operation: 'tampered-readonly-preparation' };

  const changed = {
    ...work,
    execution: {
      ...work.execution,
      assignment_attempts: work.execution.assignment_attempts.map((attempt, index) =>
        index === 0
          ? {
              ...attempt,
              result: changedResult,
              result_digest: canonicalJsonDigest(changedResult),
            }
          : attempt,
      ),
    },
  };

  withCorruptedFixtureWorkRow(db, host, identity, work, changed, () => {
    expect(() => host.readHostStateSnapshot(identity)).toThrow(message);
  });
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function presentSnapshot(snapshot: HostSnapshot): PresentHostSnapshot {
  const { work, ledger, workVersion, ledgerVersion } = snapshot;

  if (!work || !ledger || !workVersion || !ledgerVersion) throw new Error('expected populated Host snapshot');

  return {
    ...snapshot,
    work,
    ledger,
    workVersion,
    ledgerVersion,
  };
}

// Producer note: the fixture payload strings callers pass are parsed below; every parsed member is a
// structural JSON value (canonical-json-core domain).
export function parseJsonRecord(source: string): Record<string, CanonicalJsonValue> {
  const parsed: unknown = JSON.parse(source);

  if (!isPlainRecord(parsed)) throw new Error('expected JSON object fixture');

  // SAFETY: JSON.parse output gated by isPlainRecord is structural canonical JSON (canonical-json-core domain).
  return parsed as Record<string, CanonicalJsonValue>;
}

function readFixtureTaskSourceRows(db: Database) {
  return [
    'agent_host_task_source_binding_operation',
    'agent_host_task_source_binding_action',
    'agent_host_task_source_resource_transition',
  ].map((table) => ({
    table,
    rows: db.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(table)
      ? db.query('SELECT * FROM ' + table + ' ORDER BY workspace_id,operation_id').all()
      : [],
  }));
}

function withTaskSourceProofCorruption(
  db: Database,
  store: HostStateStore,
  identity: WorkIdentity,
  operationId: string,
  kind: 'receipt' | 'prepared',
  // Producer: the payload row holds canonical JSON (written by the host-state producer fixtures and
  // re-serialized through canonicalJson in this helper's rehash path); the SAFETY cast below asserts that
  // domain for the mutate callbacks, which perturb only canonical members with JSON-representable values.
  mutate: ((value: Record<string, CanonicalJsonValue>) => void) | undefined,
  error: string,
  rehash = true,
): void {
  const table =
    kind === 'receipt' ? 'agent_host_task_source_resource_transition' : 'agent_host_task_source_binding_operation';

  const row = () =>
    db
      .query<Record<string, SQLQueryBindings>, [string, string]>(
        'SELECT * FROM ' + table + ' WHERE workspace_id=? AND operation_id=?',
      )
      .get(store.workspaceId, operationId);

  const original = requiredValue(row(), 'TaskSource proof before corruption'),
    before = readFixtureHostRows(db),
    taskSourceBefore = readFixtureTaskSourceRows(db),
    ddl = db.query('SELECT name,sql FROM sqlite_master ORDER BY name').all();

  if (!isStringValue(original.payload) || !isStringValue(original.digest))
    throw new Error('TaskSource fixture proof lacks canonical payload/digest strings');
  // SAFETY: the payload row holds canonical JSON (see the producer note on mutate above), so its members
  // are structural canonical values; parseJsonRecord's shared gate cannot narrow to canonical, so assert
  // at this single boundary for the mutate callbacks below.
  const changed = parseJsonRecord(original.payload) as Record<string, CanonicalJsonValue>;
  mutate?.(changed);

  const payload = canonicalJson(changed),
    digest = rehash ? canonicalJsonDigest(changed) : '0'.repeat(64);

  let installed = false,
    failure: { error: unknown } | undefined;

  try {
    const result = mutate
      ? db
          .query(
            'UPDATE ' +
              table +
              ' SET payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND payload=? AND digest=?',
          )
          .run(payload, digest, store.workspaceId, operationId, original.payload!, original.digest!)
      : db
          .query('DELETE FROM ' + table + ' WHERE workspace_id=? AND operation_id=? AND payload=? AND digest=?')
          .run(store.workspaceId, operationId, original.payload!, original.digest!);

    installed = result.changes === 1;
    expect(installed).toBe(true);
    expect(() => store.readHostStateSnapshot(identity)).toThrow(error);
    expect(readFixtureHostRows(db)).toEqual(before);
    expect(db.inTransaction).toBe(false);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (installed) {
            if (mutate)
              expect(
                db
                  .query(
                    'UPDATE ' +
                      table +
                      ' SET payload=?,digest=? WHERE workspace_id=? AND operation_id=? AND payload=? AND digest=?',
                  )
                  .run(original.payload!, original.digest!, store.workspaceId, operationId, payload, digest).changes,
              ).toBe(1);
            else {
              expect(row()).toBeNull();
              const columns = Object.keys(original);
              expect(columns.every((name) => /^[a-z_]+$/.test(name))).toBe(true);
              expect(
                db
                  .query(
                    'INSERT INTO ' +
                      table +
                      ' (' +
                      columns.join(',') +
                      ') VALUES(' +
                      columns.map(() => '?').join(',') +
                      ')',
                  )
                  .run(...Object.values(original)).changes,
              ).toBe(1);
            }
          }

          expect(row()).toEqual(original);
          expect(readFixtureHostRows(db)).toEqual(before);
          expect(readFixtureTaskSourceRows(db)).toEqual(taskSourceBefore);
          expect(db.query('SELECT name,sql FROM sqlite_master ORDER BY name').all()).toEqual(ddl);
          expect(db.inTransaction).toBe(false);
        },
      ],
      failure,
    );
  }
}

// Producer: callers feed canonical fixture records (parseJsonRecord output, recordAt chains, and
// isPlainRecord-gated members of JSON-parsed journals); the looked-up member is gated by isPlainRecord
// below. The generic constraint keeps the input contract opaque because callers type arguments through
// isPlainRecord predicates and the SnapshotMutation alias (both Record<string, unknown>).
export function recordAt<R extends Record<string, unknown>>(
  record: R,
  key: string,
): Record<string, CanonicalJsonValue> {
  const value = record[key];

  if (!isPlainRecord(value)) throw new Error(`expected record at ${key}`);

  // SAFETY: callers feed canonical fixture records (parseJsonRecord output, recordAt chains, isPlainRecord-gated
  // JSON-parsed journal members); the looked-up member is structural canonical JSON.
  return value as Record<string, CanonicalJsonValue>;
}

export function requiredValue<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`${label} fixture is missing`);

  return value;
}

export function requiredLease(work: WorkState): NonNullable<WorkState['lease']>;
export function requiredLease(work: DeepMutable<WorkState>): NonNullable<DeepMutable<WorkState>['lease']>;
export function requiredLease(
  work: WorkState | DeepMutable<WorkState>,
): NonNullable<WorkState['lease']> | NonNullable<DeepMutable<WorkState>['lease']> {
  const lease = work.lease;

  if (!lease) throw new Error('fixture lease is missing');

  return lease;
}

// SAFETY: structuredClone deep-clones the runtime value unchanged; DeepMutable<T> only relaxes readonly modifiers, so the clone introduces no shape change.

export const clone = <T>(value: T): DeepMutable<T> => structuredClone(value) as DeepMutable<T>;

function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return typeof value === 'function';
}

export function invokeUnknownFunction(target: unknown, receiver: unknown, args: readonly unknown[]): unknown {
  if (!isUnknownFunction(target)) throw new Error('Host-state delegation target is not callable');

  return target.call(receiver, ...args);
}

// Producer: the same canonical fixture records as recordAt above; members are structural canonical values.
// The generic constraint keeps the input contract opaque because callers type arguments through
// isPlainRecord predicates (both Record<string, unknown>).
export function arrayAt<R extends Record<string, unknown>>(record: R, key: string): unknown[] {
  const value = record[key];

  if (!Array.isArray(value)) throw new Error(`expected array at ${key}`);

  return value;
}

export function requiredRuntimeWorkflow(
  config: ReturnType<typeof loadRuntimeConfig>,
  workflowId: string,
): NonNullable<ReturnType<typeof loadRuntimeConfig>['workflows'][string]> {
  const workflow = config.workflows[workflowId];

  if (!workflow) throw new Error(`runtime fixture workflow ${workflowId} is missing`);

  return workflow;
}

export function setFixtureField<Target extends object>(target: Target, key: PropertyKey, value: unknown): void {
  if (!Reflect.set(target, key, value)) throw new Error(`could not set malformed fixture field ${String(key)}`);
}

function lifecycle(binding: WorkBinding, revision = 1): DeepMutable<LifecycleState> {
  return {
    schema: 'LifecycleState/v1',
    revision,
    phase: 'INTAKE',
    source_revision: binding.work_source_revision,
    next_action: 'Trace the accepted work request.',
    route: 'R3',
    risk: 'high',
    change_kind: 'migration',
    config_binding: {
      config_digest: binding.config_digest,
      schema_digest: binding.schema_digest,
      runtime_code_digest: binding.runtime_code_digest,
    },
    scope: {
      scope_id: binding.scope_id,
      allowed_paths: binding.allowed_resources
        .filter((value) => value.startsWith('file:'))
        .map((value) => value.slice(5)),
      fingerprint_paths: binding.implementation_paths,
      implementation_paths: binding.implementation_paths,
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
  } satisfies DeepMutable<LifecycleState>;
}

export function fixture(id = 'work', resource = 'file:src/task.ts'): MutableHostStateWrite {
  const binding = {
    repository_id: 'project-repository',
    project_ids: ['project'],
    integrations_digest: 'e'.repeat(64),
    team_id: 'team',
    workflow_id: 'bug_fix',
    provider_work_item_id: 'external-' + id,
    lifecycle_work_id: id,
    work_item_digest: 'b'.repeat(64),
    work_source_revision: 'source',
    scope_id: 'scope-' + id,
    scope_contract_digest: 'c'.repeat(64),
    acceptance_manifest_digest: 'd'.repeat(64),
    ac_ids: ['AC-1'],
    implementation_paths: [resource.slice(5)],
    allowed_resources: [resource],
    config_digest: 'e'.repeat(64),
    runtime_source_revision: 'runtime-source',
    schema_digest: 'f'.repeat(64),
    runtime_code_digest: '0'.repeat(64),
  } satisfies DeepMutable<WorkState>['binding'];

  const leaseExpiresAt = new Date(Date.now() + 3600_000).toISOString();

  const claim = {
    schema: 'WorkstreamClaim/v1',
    claim_id: 'claim-' + id,
    ticket_id: 'ticket-' + id,
    work_id: id,
    thread_id: 'thread',
    generation: 1,
    resources: [resource],
    lease_expires_at: leaseExpiresAt,
    status: 'active',
    created_at: new Date().toISOString(),
    renewed_at: new Date().toISOString(),
  } satisfies DeepMutable<CoordinationClaim>;

  const ticket = {
    schema: 'CoordinationTicket/v1',
    ticket_id: 'ticket-' + id,
    repository_id: 'project-repository',
    project_ids: ['project'],
    integrations_digest: 'e'.repeat(64),
    work_id: id,
    thread_id: 'thread',
    source_revision: 'source',
    generation: 1,
    sequence: 1,
    contour_keys: ['tenant:tenant', 'project:tenant/project', resource],
    exclusive_resources: [resource],
    status: 'active',
    claim_ids: [claim.claim_id],
    expires_at: leaseExpiresAt,
    active_resources: [resource],
    blocked_resources: [],
    created_at: new Date().toISOString(),
  } satisfies DeepMutable<CoordinationTicket>;

  const value: MutableHostStateWrite = {
    expectedWork: null,
    expectedLedger: null,
    nextWork: {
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
      lease: { ticket_id: ticket.ticket_id, thread_id: ticket.thread_id, generation: ticket.generation },
      execution: {
        run_id: 'run-' + id,
        input_digest: '1'.repeat(64),
        phase: 'implementation',
        status: 'active',
        assignment_attempts: [],
      },
      lifecycle: lifecycle(binding),
      artifacts: [],
    },
    nextLedger: {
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
    },
  };

  const checkedLedger = validateCoordinationLedgerV1(value.nextLedger);

  if (!checkedLedger.ok) throw new Error('Host fixture CoordinationLedger is invalid');
  validateLifecycleAggregate(value.nextWork);

  return value;
}

export const maintenanceBinding = (): MaintenanceFenceBinding => ({
  schema: 'MaintenanceFenceBinding/v1',
  project_ids: ['project'],
  operation_id: 'reconcile-work',
  manifest_digest: '2'.repeat(64),
  request_digest: '3'.repeat(64),
  bindings_digest: '4'.repeat(64),
  closure_digest: '5'.repeat(64),
  bundle_digest: '4'.repeat(64),
});

export const maintenanceVerifier: MaintenanceReleaseVerifier = {
  principal: 'fixture:maintenance-host',
  projectIds: ['project'],
  verify: (fence) => ({
    schema: 'MaintenanceReleaseAuthorization/v1',
    principal: 'fixture:maintenance-host',
    fence_digest: canonicalJsonDigest(fence),
    closure_digest: fence.binding.closure_digest,
    bundle_digest: fence.binding.bundle_digest,
  }),
};

export async function producerFixture(name = 'producer'): Promise<{
  readonly args: BridgeOpenArgs;
  readonly input: ProducerInputBase;
  readonly ledger: MastraSessionLedger;
  readonly rows: () => ProducerOperationSqlRow[];
  readonly enginePath: string;
}> {
  const repositoryRoot = mkdtempSync(path.join(tmpdir(), 'vida-producer-' + name + '-'));
  producerRoots.push(repositoryRoot);
  writeFileSync(
    path.join(repositoryRoot, 'agent-runtime.config.v1.yaml'),
    readFileSync(path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
      .replaceAll('{{REPOSITORY}}', 'producer-repository')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'PRODUCERREPOSITORY')
      .replaceAll('{{PRODUCT_PREFIX}}', 'PROJECT')
      .replaceAll('{{PROJECT}}', 'project')
      .replaceAll('{{BUNDLE}}', 'vida-agent'),
  );
  writeFileSync(path.join(repositoryRoot, 'AGENTS.md'), 'Fixture policy');
  writeFileSync(path.join(repositoryRoot, 'AGENT.sidecar.md'), 'Fixture source map');
  mkdirSync(path.join(repositoryRoot, 'docs/agent-instructions'), { recursive: true });
  writeFileSync(path.join(repositoryRoot, 'docs/agent-instructions/documentation-policy.v1.json'), '{}');

  const config = loadRuntimeConfig(repositoryRoot),
    workspace = deriveWorkspaceId(config.repository.repository_id, repositoryRoot),
    databaseRelativePath = sessionHandoffDatabaseRelativePath(config);

  mkdirSync(path.dirname(path.join(repositoryRoot, databaseRelativePath)), { recursive: true });
  const initializationDatabase = openHostStateDatabase(repositoryRoot, databaseRelativePath, workspace);

  try {
    await bindControlledRuntimeInitialization(
      repositoryRoot,
      config,
      new HostStateStore(initializationDatabase, workspace),
    );
  } finally {
    closeWorkspaceDatabaseWithAdmission(initializationDatabase);
  }

  const ledger = openConfiguredMastraSessionLedger(repositoryRoot);
  handles.push(ledger.sessionProducerBinding().database);

  const args: BridgeOpenArgs = {
    repositoryRoot,
    config,
    ledger,
    projectIds: ['project'],
    selection: {
      team: 'default-development',
      kind: 'task',
      intent: 'task_execution',
      project: 'project',
      risk_flags: [],
      labels: [],
    },
    context: { work_id: 'producer', attempt: 1, scope_digest: 'c'.repeat(64) },
    workflowId: 'task_execution',
    workspaceId: deriveWorkspaceId(config.repository.repository_id, repositoryRoot),
  };

  const rows = (): ProducerOperationSqlRow[] =>
    ledger
      .sessionProducerBinding()
      .database.query<ProducerOperationSqlRow, []>(
        "SELECT revision,payload FROM agent_host_governance WHERE store_id='vida-session-producers' AND kind='operation'",
      )
      .all();

  const { ledger: _ledger, workspaceId: _workspaceId, ...input } = args;

  return {
    args,
    input,
    ledger,
    rows,
    enginePath: path.join(repositoryRoot, config.control.work_root, 'mastra-workflows.v1.sqlite'),
  };
}

export async function withProducerFixtureCustody<T>(
  body: (f: Awaited<ReturnType<typeof producerFixture>>) => T | Promise<T>,
  name?: string,
): Promise<T> {
  const rootsBefore = producerRoots.length;
  let f: Awaited<ReturnType<typeof producerFixture>>;

  try {
    f = await producerFixture(name);
  } catch (error) {
    for (const fixtureRoot of producerRoots.slice(rootsBefore)) failedProducerRoots.add(fixtureRoot);
    throw error;
  }

  try {
    return await body(f);
  } catch (error) {
    failedProducerRoots.add(f.args.repositoryRoot);
    throw error;
  }
}

export function completeReadonlyFixtureHostPreparation(
  current: Awaited<ReturnType<typeof createInitialSourceWorkFixture>>,
  stageId = 'fixture_readonly_preparation',
) {
  const host = initialSourceHostStore(current);
  const before = presentSnapshot(host.readHostStateSnapshot(current.identity));

  const preparation = host.claimWorkflowAttempt({
    identity: current.identity,
    expectedWork: before.workVersion,
    expectedLedger: before.ledgerVersion,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    stageId,
    assignmentIndex: 0,
    requestDigest: canonicalJsonDigest({
      fixture_only: true,
      operation: 'read-current-config',
      identity: current.identity,
    }),
    lease: requiredValue(before.work.lease, 'Readonly fixture preparation lease'),
  });

  const result = {
    fixture_only: true,
    operation: 'read-current-config',
    config_digest: runtimeConfigDigest(loadRuntimeConfig(current.root)),
  };

  expect(result.config_digest).toBe(before.work.binding.config_digest);
  const completed = host.completeWorkflowAttempt(preparation, result);
  expect(completed.attempt).toMatchObject({ status: 'completed', result, result_digest: canonicalJsonDigest(result) });

  return completed;
}

export async function prepareSameWorkQueuedTaskSource(f: Awaited<ReturnType<typeof createInitialSourceWorkFixture>>) {
  const { db, host, peerIdentity, peerIssued, queued, sourceRoot, branchRef, issueFor } =
    await prepareQueuedInitialSourceTaskSource(f);

  const target = presentSnapshot(host.readHostStateSnapshot(f.identity));

  const resourceRows = db
    .query<{ payload: string; digest: string }, [string, string]>(
      'SELECT payload,digest FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?',
    )
    .all(host.workspaceId, queued.request.operation_id);

  expect(resourceRows).toHaveLength(1);
  expect(JSON.parse(resourceRows[0]!.payload)).toMatchObject({
    ticket: { status_at_issue: 'queued' },
    request: queued.request,
  });
  expect(
    db
      .query('SELECT operation_id FROM agent_host_task_source_binding_action WHERE workspace_id=? AND operation_id=?')
      .get(host.workspaceId, queued.request.operation_id),
  ).toBeNull();
  expect(await host.issueTaskSourceBindingOperation({ request: queued.request, identity: f.identity })).toEqual(
    queued.result,
  );
  expect(host.readHostStateSnapshot(f.identity)).toEqual(target);
  withTaskSourceProofCorruption(
    db,
    host,
    f.identity,
    queued.request.operation_id,
    'receipt',
    undefined,
    'initial Source continuation binding history is not continuous',
  );

  for (const variant of [
    {
      mutate: (value: Record<string, CanonicalJsonValue>) => {
        value.authority_digest = '0'.repeat(64);
      },
      error: 'prepared request or authority differs',
    },
    {
      mutate: (value: Record<string, CanonicalJsonValue>) => {
        value.successor_binding_digest = '0'.repeat(64);
      },
      error: 'does not match successor Work/binding',
    },
    {
      mutate: (value: Record<string, CanonicalJsonValue>) => {
        value.added_resources = ['branch:foreign'];
      },
      error: 'receipt addition is not request-derived',
    },
    {
      mutate: (value: Record<string, CanonicalJsonValue>) => {
        const addedResources: unknown = value.added_resources;

        if (!isUnknownArray(addedResources)) throw new Error('fixture added_resources is invalid');
        // SAFETY: addedResources passed the isUnknownArray gate and originated from value.added_resources
        // (canonical fixture record), so the extended array holds canonical members.
        value.added_resources = [...addedResources, addedResources[0]] as CanonicalJsonValue[];
      },
      error: 'receipt schema invalid',
    },
    {
      mutate: (value: Record<string, CanonicalJsonValue>) => {
        value.unexpected = true;
      },
      error: 'receipt schema invalid',
    },
  ])
    withTaskSourceProofCorruption(
      db,
      host,
      f.identity,
      queued.request.operation_id,
      'receipt',
      variant.mutate,
      variant.error,
    );
  withTaskSourceProofCorruption(
    db,
    host,
    f.identity,
    queued.request.operation_id,
    'receipt',
    () => {},
    'checksum or identity differs',
    false,
  );
  withTaskSourceProofCorruption(
    db,
    host,
    f.identity,
    queued.request.operation_id,
    'prepared',
    (value) => {
      value.created_at = '2020-01-01T00:00:00.000Z';
    },
    'row identity, checksum, or StateVersion differs',
  );
  expect(host.readHostStateSnapshot(f.identity)).toEqual(target);

  const reopened = openHostStateDatabase(
    f.root,
    path.relative(f.root, db.filename).split(path.sep).join(path.posix.sep),
    host.workspaceId,
  );

  let reopenFailure: { error: unknown } | undefined;

  try {
    expect(new HostStateStore(reopened, host.workspaceId).readHostStateSnapshot(f.identity)).toEqual(target);
  } catch (error) {
    reopenFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          closeWorkspaceDatabaseWithAdmission(reopened);
        },
      ],
      reopenFailure,
    );
  }

  const view = requiredValue(
    host.readInitialSourceContinuationLineageView(f.identity, 1),
    'Atomic initial Source lineage view',
  );

  const checkpoint = requiredValue(view.bindingCheckpoint, 'Host resource-history binding checkpoint');
  expect(checkpoint).toEqual({
    schema: 'InitialSourceBindingCheckpoint/v1',
    continuation_id: view.receipt.continuation_id,
    request_digest: view.receipt.request_digest,
    work_version: target.workVersion,
    boundary_binding_digest: canonicalJsonDigest(view.receipt.successor_work.binding),
  });

  const validateCheckpoint = (candidate: typeof view.bindingCheckpoint) =>
    validateInitialSourceContinuationLineage(
      target.work,
      view.receipt,
      queued.journal.state,
      view.frontierCodeRebind,
      view.completedSourceReportRecovery,
      view.runtimeCodeContinuations,
      candidate,
    );

  expect(validateCheckpoint(checkpoint)).toEqual(view.receipt);
  expect(() => validateCheckpoint(undefined)).toThrow();

  for (const invalid of [
    { ...checkpoint, continuation_id: 'foreign-continuation' },
    { ...checkpoint, request_digest: '0'.repeat(64) },
    { ...checkpoint, boundary_binding_digest: '0'.repeat(64) },
    { ...checkpoint, work_version: { ...checkpoint.work_version, revision: checkpoint.work_version.revision + 1 } },
    { ...checkpoint, work_version: { ...checkpoint.work_version, digest: '0'.repeat(64) } },
    { ...checkpoint, unexpected: true },
  ])
    expect(() => validateCheckpoint(invalid)).toThrow('initial Source binding checkpoint is stale, foreign or corrupt');
  expect(host.readHostStateSnapshot(f.identity)).toEqual(target);
  expect(existsSync(sourceRoot)).toBe(false);

  const ticket = requiredValue(
    target.ledger.tickets.find(
      (entry) => entry.ticket_id === 'task-source-ticket:' + f.identity.work_id + ':1:' + queued.request.operation_id,
    ),
    'Same-Work queued ticket',
  );

  expect(ticket).toMatchObject({
    status: 'queued',
    claim_ids: [],
    active_resources: [],
    work_id: f.identity.work_id,
    thread_id: requiredLease(target.work).thread_id,
    generation: target.ledger.open_generation,
  });
  expect(ticket.blocked_resources).toContain('branch:' + branchRef);
  const peer = presentSnapshot(host.readHostStateSnapshot(peerIdentity));

  const peerTicket = requiredValue(
    peer.ledger.tickets.find((entry) => entry.ticket_id === requiredLease(peer.work).ticket_id),
    'Active TaskSource peer ticket',
  );

  const peerClaim = requiredValue(
    peer.ledger.claims.find((entry) => entry.ticket_id === peerTicket.ticket_id && entry.status === 'active'),
    'Active TaskSource peer claim',
  );

  const peerJournal = host.readWorkSessionJournal(peerIdentity);

  const rows = () => ({
    resources: db
      .query('SELECT * FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?')
      .all(host.workspaceId, peerIssued.request.operation_id),
    operation: db
      .query('SELECT * FROM agent_host_task_source_binding_operation WHERE workspace_id=? AND operation_id=?')
      .get(host.workspaceId, peerIssued.request.operation_id),
    action: db
      .query('SELECT * FROM agent_host_task_source_binding_action WHERE workspace_id=? AND operation_id=?')
      .get(host.workspaceId, peerIssued.request.operation_id),
  });

  const peerRows = rows();

  return {
    ticket,
    verifyUnsupportedBoundary: async () => {
      const before = readFixtureHostRows(db),
        resourcesBefore = db
          .query('SELECT * FROM agent_host_task_source_resource_transition ORDER BY workspace_id,operation_id')
          .all(),
        schemaBefore = db.query('SELECT name,sql FROM sqlite_master ORDER BY name').all();

      const proposal = {
        suffix: '-after-report',
        branchRef: 'refs/heads/fixture-unqualified-after-report',
        sourceRoot: f.root + '-unqualified-after-report',
      };

      await expectRejection(
        issueFor(f.identity, f.sourceAuthorizationPath, proposal),
        'TaskSource resource extension continuation boundary is not qualified',
      );
      expect(readFixtureHostRows(db)).toEqual(before);
      expect(db.inTransaction).toBe(false);
      expect(
        db.query('SELECT * FROM agent_host_task_source_resource_transition ORDER BY workspace_id,operation_id').all(),
      ).toEqual(resourcesBefore);
      expect(db.query('SELECT name,sql FROM sqlite_master ORDER BY name').all()).toEqual(schemaBefore);
      expect(
        db
          .query(
            'SELECT operation_id FROM agent_host_task_source_binding_action WHERE workspace_id=? AND operation_id=?',
          )
          .get(host.workspaceId, 'queued-source-' + f.identity.work_id + proposal.suffix),
      ).toBeNull();
      expect(existsSync(proposal.sourceRoot)).toBe(false);
    },
    verifyPreserved: () => {
      expect(
        db
          .query(
            'SELECT payload,digest FROM agent_host_task_source_resource_transition WHERE workspace_id=? AND operation_id=?',
          )
          .all(host.workspaceId, queued.request.operation_id),
      ).toEqual(resourceRows);
      expect(existsSync(sourceRoot)).toBe(false);
      const after = presentSnapshot(host.readHostStateSnapshot(peerIdentity));
      expect(after.work).toEqual(peer.work);
      expect(after.workVersion).toEqual(peer.workVersion);
      expect(after.ledger.tickets.find((entry) => entry.ticket_id === peerTicket.ticket_id)).toEqual(peerTicket);
      expect(after.ledger.claims.find((entry) => entry.claim_id === peerClaim.claim_id)).toEqual(peerClaim);
      expect(host.readWorkSessionJournal(peerIdentity)).toEqual(peerJournal);
      expect(rows()).toEqual(peerRows);
    },
  };
}

export function admitDisjointInitialSourcePeers(
  current: Awaited<ReturnType<typeof createInitialSourceWorkFixture>>,
  includeQueuedPeer = true,
) {
  const store = initialSourceHostStore(current);
  const peerPath = 'docs/PEER.md';
  writeFileSync(path.join(current.root, peerPath), 'Disjoint peer source\n');

  const peers = (includeQueuedPeer ? ['initial-peer-owner', 'initial-peer-waiter'] : ['initial-peer-owner']).map(
    (id) => {
      const peerInput = current.preparePeerAdmission(id, [peerPath]);
      const peerAdmission = presentSnapshot(admitLocalSessionWork(peerInput).host);
      const peerIdentity = { ...current.identity, work_id: id };

      const acquire = () =>
        acquireLocalSourceWriterLease({
          repositoryRoot: current.root,
          config: current.config,
          store,
          identity: peerIdentity,
          nativeSessionHandle: peerInput.nativeSessionHandle,
          stageId: 'develop_task',
          assignmentIndex: 0,
          expectedWork: peerAdmission.workVersion,
          expectedLedger: peerAdmission.ledgerVersion,
        });

      if (id === 'initial-peer-owner') acquire();
      else expect(acquire).toThrow('queued behind an earlier exclusive resource');
      const peer = presentSnapshot(store.readHostStateSnapshot(peerIdentity));

      return { identity: peerIdentity, work: peer.work, version: peer.workVersion };
    },
  );

  const peerLedger = presentSnapshot(store.readHostStateSnapshot(current.identity)).ledger;

  const activePeer = requiredValue(
    peerLedger.tickets.find((ticket) => ticket.work_id === 'initial-peer-owner' && ticket.status === 'active'),
    'Disjoint active initial-source peer',
  );

  const queuedPeer = includeQueuedPeer
    ? requiredValue(
        peerLedger.tickets.find((ticket) => ticket.work_id === 'initial-peer-waiter' && ticket.status === 'queued'),
        'Disjoint queued initial-source peer',
      )
    : null;

  expect(activePeer.active_resources).toContain('file:' + peerPath);

  if (queuedPeer) expect(queuedPeer.exclusive_resources).toContain('file:' + peerPath);
  expect(activePeer.exclusive_resources.length).toBeGreaterThan(0);
  expect(
    peerLedger.claims.find((claim) => claim.ticket_id === activePeer.ticket_id && claim.status === 'active')?.resources,
  ).toEqual(activePeer.active_resources);

  const peerRows = () =>
    initialSourceHostDatabase(current)
      .query<HostStateSqlRow, []>(
        "SELECT workspace_id,kind,id,revision,payload,digest FROM agent_host_state WHERE kind='work' ORDER BY workspace_id,id",
      )
      .all();

  const originalPeerRows = peerRows().filter((row) =>
    peers.some((peer) => row.digest === peer.version.digest && row.revision === peer.version.revision),
  );

  expect(originalPeerRows).toHaveLength(peers.length);
  const peerIds = new Set(originalPeerRows.map((row) => row.id));
  const peerWorkIds = new Set(peers.map((peer) => peer.identity.work_id));
  const peerTickets = peerLedger.tickets.filter((ticket) => peerWorkIds.has(ticket.work_id));
  const peerClaims = peerLedger.claims.filter((claim) => peerWorkIds.has(claim.work_id));

  return {
    queuedTicket: queuedPeer,
    verifyUnchanged() {
      // These exact bytes/versions were validated by the public admission above.
      expect(peerRows().filter((row) => peerIds.has(row.id))).toEqual(originalPeerRows);

      const retainedLedger = presentSnapshot(
        initialSourceHostStore(current).readHostStateSnapshot(current.identity),
      ).ledger;

      expect(retainedLedger.tickets.filter((ticket) => peerWorkIds.has(ticket.work_id))).toEqual(peerTickets);
      expect(retainedLedger.claims.filter((claim) => peerWorkIds.has(claim.work_id))).toEqual(peerClaims);
      expect(readFileSync(path.join(current.root, peerPath), 'utf8')).toBe('Disjoint peer source\n');
    },
  };
}

// --- Routed from tests/bun/host-state.test.ts (lane B-E20bz134R): current-v1 chunk extraction ---
// Fixture-shared helpers moved verbatim; store/database reads go through the registered hook
// accessors so each test file observes its own current fixture variables.

export type TestJournal = DeepMutable<MastraSessionLedgerSnapshot>;

export type ScalarCountRow = { readonly count: number | bigint };

export type SqliteMasterRow = { readonly name: string; readonly sql: string | null };

export type SqliteNameRow = { readonly name: string };

export type HostWorkflowAssignment = Parameters<HostStateStore['claimWorkflowAssignment']>[0];

export function commitHostState(request: HostStateWrite): PresentHostSnapshot {
  return commitHostStateOn(requireFixtureHookAccessors().getStore(), request);
}

export function commitHostStateOn(target: HostStateStore, request: HostStateWrite): PresentHostSnapshot {
  return presentSnapshot(target.compareAndSwapHostState(request));
}

export function readPresentSnapshot(target: HostStateStore, workIdentity: WorkIdentity): PresentHostSnapshot {
  return presentSnapshot(target.readHostStateSnapshot(workIdentity));
}

export function atIndex<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];

  if (value === undefined) throw new Error(`${label} fixture entry ${index} is missing`);

  return value;
}

export function requiredMigration(work: WorkState): WorkMigrationLineage;
export function requiredMigration(work: DeepMutable<WorkState>): DeepMutable<WorkMigrationLineage>;
export function requiredMigration(
  work: WorkState | DeepMutable<WorkState>,
): WorkMigrationLineage | DeepMutable<WorkMigrationLineage> {
  const migration = work.migration;

  if (!migration) throw new Error('migration lineage fixture is missing');

  return migration;
}

export function firstTicket(ledger: DeepMutable<CoordinationLedger>): DeepMutable<CoordinationTicket>;
export function firstTicket(ledger: CoordinationLedger): CoordinationTicket;
export function firstTicket(
  ledger: CoordinationLedger | DeepMutable<CoordinationLedger>,
): CoordinationTicket | DeepMutable<CoordinationTicket> {
  return firstOf(ledger.tickets, 'coordination ticket');
}

export function firstClaim(ledger: DeepMutable<CoordinationLedger>): DeepMutable<CoordinationClaim>;
export function firstClaim(ledger: CoordinationLedger): CoordinationClaim;
export function firstClaim(
  ledger: CoordinationLedger | DeepMutable<CoordinationLedger>,
): CoordinationClaim | DeepMutable<CoordinationClaim> {
  return firstOf(ledger.claims, 'coordination claim');
}

export function next(
  snapshot: PresentHostSnapshot = presentSnapshot(
    requireFixtureHookAccessors().getStore().readHostStateSnapshot(identity),
  ),
): MutableHostStateWrite {
  const work = clone(snapshot.work),
    ledger = clone(snapshot.ledger);

  work.revision++;
  work.lifecycle.revision++;
  ledger.revision++;

  return {
    expectedWork: clone(snapshot.workVersion),
    expectedLedger: clone(snapshot.ledgerVersion),
    expectedMaintenanceGeneration: snapshot.maintenanceGeneration,
    nextWork: work,
    nextLedger: ledger,
  };
}

export function quiesceImportedState(
  states: DeepMutable<WorkState>[],
  ledger: DeepMutable<NonNullable<HostSnapshot['ledger']>>,
): void {
  for (const state of states) {
    state.lease = null;
    state.execution.status = 'suspended';
  }

  for (const claim of ledger.claims) claim.status = 'released';

  for (const ticket of ledger.tickets) {
    ticket.status = 'released';
    ticket.active_resources = [];
    ticket.blocked_resources = [];
    ticket.expires_at = null;
  }
}

export function includeExistingLedger(
  input: MutableHostStateWrite,
  existing: NonNullable<HostSnapshot['ledger']>,
): MutableHostStateWrite {
  const ownTickets = input.nextLedger.tickets;
  input.nextLedger.revision = existing.revision + 1;
  ownTickets.forEach((ticket, index) => {
    ticket.sequence = existing.next_sequence + index;
  });
  input.nextLedger.open_generation = existing.open_generation;
  input.nextLedger.next_sequence = existing.next_sequence + ownTickets.length;
  input.nextLedger.tickets = [...clone(existing.tickets), ...ownTickets];
  input.nextLedger.claims = [...clone(existing.claims), ...input.nextLedger.claims];

  for (const field of [
    'notices',
    'dispositions',
    'contours',
    'batches',
    'rebinds',
    'operations',
    'retirements',
  ] as const)
    input.nextLedger[field] = [...clone(existing[field]), ...input.nextLedger[field]];

  return input;
}

export function activeClaimFor(
  ledger: DeepMutable<CoordinationLedger>,
  ticket: DeepMutable<CoordinationLedger>['tickets'][number] = firstTicket(ledger),
) {
  return ledger.claims.find((claim) => claim.ticket_id === ticket.ticket_id && claim.status === 'active');
}

export function setActiveLease(
  ledger: DeepMutable<CoordinationLedger>,
  expiresAt: string,
  ticket: DeepMutable<CoordinationLedger>['tickets'][number] = firstTicket(ledger),
) {
  const claim = activeClaimFor(ledger, ticket);

  if (!claim) throw new Error('active fixture claim missing');
  claim.lease_expires_at = expiresAt;
  claim.renewed_at = new Date().toISOString();
  ticket.expires_at = expiresAt;

  return claim;
}

export function revokeTicket(
  ledger: DeepMutable<CoordinationLedger>,
  ticket: DeepMutable<CoordinationLedger>['tickets'][number] = firstTicket(ledger),
): void {
  const claim = activeClaimFor(ledger, ticket);

  if (claim) claim.status = 'recovered';
  ticket.status = 'read_only';
  ticket.active_resources = [];
  ticket.blocked_resources = [];
  ticket.expires_at = null;
}

export function frozenContour(ledger: DeepMutable<CoordinationLedger>, id = 'contour-work') {
  const ticket = firstTicket(ledger);

  const contour = {
    schema: 'ReleaseContour/v1',
    contour_id: id,
    generation: ticket.generation,
    work_ids: [ticket.work_id],
    ticket_ids: [ticket.ticket_id],
    frozen: true,
    created_at: '2026-09-18T00:00:00.000Z',
  };

  return { ...contour, contour_digest: canonicalJsonDigest(contour) };
}

export function artifact() {
  return {
    artifact_id: 'result',
    schema: 'ResearchResult/v1',
    path: '.agent/result.json',
    sha256: '2'.repeat(64),
    stage_id: 'research',
    source_revision: 'source',
    scope_id: 'scope-work',
    ac_ids: ['AC-1'],
  };
}

export function attemptRequest(
  state: PresentHostSnapshot = presentSnapshot(
    requireFixtureHookAccessors().getStore().readHostStateSnapshot(identity),
  ),
  assignmentIndex = 0,
): Parameters<HostStateStore['claimWorkflowAttempt']>[0] {
  const lease = state.work.lease;

  if (!lease) throw new Error('Host attempt fixture lease is missing');

  return {
    identity,
    expectedWork: state.workVersion,
    expectedLedger: state.ledgerVersion,
    stageId: 'implementation',
    assignmentIndex,
    requestDigest: '5'.repeat(64),
    lease: clone(lease),
  };
}

export const decision = { schema: 'DecisionRecord/v1', path: '.agent/retry-decision.json', sha256: '3'.repeat(64) };

export function reconciliationRequest(
  receipt: WorkflowAttemptReceipt,
  outcome: 'completed' | 'no_effect' = 'completed',
  state: PresentHostSnapshot = presentSnapshot(
    requireFixtureHookAccessors().getStore().readHostStateSnapshot(identity),
  ),
): Parameters<HostStateStore['reconcileWorkflowAttempt']>[0] {
  return {
    identity,
    expectedWork: state.workVersion,
    expectedLedger: state.ledgerVersion,
    attemptId: receipt.attempt.attempt_id,
    outcome,
    result: outcome === 'completed' ? { recovered: true } : null,
    providerEvidence: {
      schema: 'ProviderObservation/v1',
      path: '.agent/provider-evidence.json',
      sha256: '4'.repeat(64),
    },
    decision: outcome === 'no_effect' ? decision : null,
    retryLease:
      outcome === 'no_effect'
        ? { ...receipt.attempt.lease, thread_id: 'recovery', generation: receipt.attempt.lease.generation + 1 }
        : null,
  };
}

export async function prepareLocalNoEffectRetryFixture({
  loseFinalAcknowledgement = false,
}: { loseFinalAcknowledgement?: boolean } = {}) {
  const evidenceRoot = path.join(root, 'local-no-effect-retry');
  mkdirSync(path.join(evidenceRoot, 'src'), { recursive: true });
  mkdirSync(path.join(evidenceRoot, '.agent'), { recursive: true });
  writeFileSync(path.join(evidenceRoot, 'src', 'task.ts'), 'export const task = true;\n');
  const sourceScope = snapshotDeclaredSources(requireSafeRepositoryAccess(evidenceRoot), ['src/task.ts']);
  const initial = fixture();
  const sourceRevision = '6'.repeat(64);
  initial.nextWork.binding.work_source_revision = sourceRevision;
  initial.nextWork.lifecycle.source_revision = sourceRevision;
  firstTicket(initial.nextLedger).source_revision = sourceRevision;
  commitHostState(initial);

  const verifier = createLocalSessionReconciliationVerifier(evidenceRoot);
  const calls = { compareAndSwapHostState: 0, reconcileWorkflowAttempt: 0, verify: 0 };

  const countedVerifier: WorkflowAttemptReconciliationVerifier = {
    principal: verifier.principal,
    verify: (request, state) => {
      calls.verify++;

      return verifier.verify(request, state);
    },
  };

  const hostStore = new HostStateStore(requireFixtureHookAccessors().getDatabase(), workspace, countedVerifier);
  const started = hostStore.claimWorkflowAttempt(attemptRequest(readPresentSnapshot(hostStore, identity)));
  const proofPath = '.agent/local-no-effect.json';
  const decisionPath = '.agent/local-no-effect-decision.json';
  const actionId = '7'.repeat(64);

  const proof = {
    schema: 'LocalSessionNoEffectEvidence/v1',
    work_id: identity.work_id,
    attempt: 1,
    action_id: actionId,
    host_attempt_id: started.attempt.attempt_id,
    request_digest: started.attempt.request_digest,
    workflow_id: initial.nextWork.binding.workflow_id,
    config_digest: initial.nextWork.binding.config_digest,
    scope_digest: sourceRevision,
    source_snapshot_digest: sourceScope.digest,
    native_session_handle: started.attempt.lease.thread_id,
    successor_session_handle: 'recovery',
    ticket_id: started.attempt.lease.ticket_id,
    lease_generation: started.attempt.lease.generation,
    native_inspection_ref: 'local-inspection#1',
    decision_path: decisionPath,
    inspected_by: started.attempt.lease.thread_id,
    inspected_at: new Date().toISOString(),
    finding: 'confirmed_not_invoked_and_quiescent',
  };

  const proofBytes = Buffer.from(JSON.stringify(proof));

  const providerEvidence = {
    schema: proof.schema,
    path: proofPath,
    sha256: createHash('sha256').update(proofBytes).digest('hex'),
  };

  const decision = {
    schema: 'WorkflowAttemptRecoveryDecision/v1',
    work_id: identity.work_id,
    work_item_id: initial.nextWork.binding.provider_work_item_id,
    source_revision: sourceRevision,
    scope_id: initial.nextWork.binding.scope_id,
    ac_ids: [...initial.nextWork.binding.ac_ids],
    action_id: actionId,
    host_attempt_id: started.attempt.attempt_id,
    provider_evidence: providerEvidence,
    outcome: 'no_effect',
    retry_lease: {
      ticket_id: started.attempt.lease.ticket_id,
      thread_id: proof.successor_session_handle,
      generation: started.attempt.lease.generation + 1,
    },
    decided_by: proof.inspected_by,
    decided_at: proof.inspected_at,
    reason: 'The native session confirms the action was never issued and is quiescent.',
  };

  const writeJson = (relativePath: string, value: unknown) =>
    writeFileSync(path.join(evidenceRoot, relativePath), JSON.stringify(value));

  writeFileSync(path.join(evidenceRoot, proofPath), proofBytes);
  writeJson(decisionPath, decision);

  const journal: TestJournal = {
    version: { revision: 1, digest: '8'.repeat(64) },
    state: {
      schema: 'MastraSessionLedger/v1',
      workspace_id: workspace,
      work_id: identity.work_id,
      attempt: 1,
      run_id: 'run-work',
      source_scope: {
        schema: sourceScope.schema,
        entries: sourceScope.entries.map((entry) => ({ ...entry })),
        digest: sourceScope.digest,
      },
      step_id: 'wave0',
      items: [
        {
          request: {
            schema: 'VidaSessionRequest/v1',
            run_id: 'run-work',
            workflow_id: initial.nextWork.binding.workflow_id,
            wave_index: 0,
            action_id: actionId,
            assignment_index: started.attempt.assignment_index,
            stage_id: started.attempt.stage_id,
            role: 'implementation-writer',
            config_digest: initial.nextWork.binding.config_digest,
            scope_digest: sourceRevision,
            bindings_manifest_ref: '8'.repeat(64),
          },
          issue_id: null,
          observation: null,
        },
      ],
      completed: [],
    },
    resume_status: 'ready',
  };

  const input: Parameters<typeof reconcileUnissuedLocalSessionAction>[0] = {
    root: evidenceRoot,
    proofPath,
    store: hostStore,
    identity,
    journal,
    configDigest: initial.nextWork.binding.config_digest,
  };

  let loseAcknowledgement = loseFinalAcknowledgement;
  const operationStore = hostStore;
  const compareAndSwapHostState = hostStore.compareAndSwapHostState.bind(hostStore);
  operationStore.compareAndSwapHostState = (request) => {
    calls.compareAndSwapHostState++;
    const saved = compareAndSwapHostState(request);
    const nextLease = request.nextWork.lease;

    if (
      loseAcknowledgement &&
      nextLease?.thread_id === proof.successor_session_handle &&
      nextLease.generation === started.attempt.lease.generation + 1
    ) {
      loseAcknowledgement = false;
      throw new Error('simulated lost retry-fence acknowledgement');
    }

    return saved;
  };

  const reconcileWorkflowAttempt = hostStore.reconcileWorkflowAttempt.bind(hostStore);
  operationStore.reconcileWorkflowAttempt = (request) => {
    calls.reconcileWorkflowAttempt++;

    return reconcileWorkflowAttempt(request);
  };

  return {
    calls,
    decision,
    decisionPath,
    evidenceRoot,
    hostStore,
    input,
    journal,
    operationStore,
    proof,
    proofPath,
    started,
    writeJson,
  };
}

export function verifyingStore(
  handle: Database,
  verify: WorkflowAttemptReconciliationVerifier['verify'],
): HostStateStore {
  return new HostStateStore(handle, workspace, { principal: 'runtime:test-verifier', verify });
}

export function invokeMalformedReconciliationResponse(
  handle: Database,
  request: Parameters<HostStateStore['reconcileWorkflowAttempt']>[0],
  response: unknown,
) {
  const target = invokeUnknownFunction(verifyingStore, undefined, [handle, () => response]);

  if (!(target instanceof HostStateStore)) throw new Error('malformed verifier fixture did not create a Host store');

  return Promise.resolve(target.reconcileWorkflowAttempt(request));
}

export function invokeMalformedReconciliationRequest(target: HostStateStore, request: unknown): Promise<unknown> {
  return Promise.resolve(invokeUnknownFunction(target.reconcileWorkflowAttempt.bind(target), undefined, [request]));
}

export function reconciliationAuthorization(
  request: Parameters<HostStateStore['reconcileWorkflowAttempt']>[0],
  state: HostSnapshot,
): WorkflowAttemptReconciliationAuthorization {
  return createWorkflowReconciliationAuthorization('runtime:test-verifier', request, state);
}

export const operationKey = '6'.repeat(64);

export const requestDigest = '7'.repeat(64);

export const approvalBinding = () => ({
  stage_id: 'review',
  approval_id: 'approval-1',
  operation_hash: operationKey,
  tenant: 'tenant',
  project: 'project',
});

export const governanceRows = (): GovernanceSqlRow[] =>
  requireFixtureHookAccessors()
    .getDatabase()
    .query<GovernanceSqlRow, []>('SELECT * FROM agent_host_governance ORDER BY store_id,kind,record_key')
    .all();

export function protectedInvocation(initial: PresentHostSnapshot) {
  return workflowAssignmentFixture(initial);
}

export function workflowAssignmentFixture(initial: PresentHostSnapshot): HostWorkflowAssignment {
  const config = sourceLeaseConfig;
  const workflow = requiredRuntimeWorkflow(config, initial.work.binding.workflow_id);
  const stage = firstOf(workflow.stages, 'workflow assignment stage');
  const assignment = firstOf(stage.assignments, 'workflow assignment');

  const operation = requiredValue(
    config.operations.registry.find((entry) => entry.id === 'executeConfiguredWorkflow'),
    'configured workflow execution operation',
  );

  const profile = requiredValue(config.agents.profiles[assignment.profile], 'workflow assignment profile');
  const roleInstruction = requiredValue(config.agents.role_instructions[assignment.role], 'workflow role instruction');
  const projectContext = loadProjectSetContext(root, config, identity.repository_id, identity.project_ids);
  const ticket = firstTicket(initial.ledger);

  const authentication: HostWorkflowAssignment['authentication'] = {
    schema: 'TrustedHostAuthentication/v1',
    repositoryRoot: root,
    repositoryId: identity.repository_id,
    projectIds: identity.project_ids,
    integrationsDigest: identity.integrations_digest,
    principal: 'fixture:host',
    configRevision: config.config_revision,
    permittedOperations: ['workflow'],
  };

  const workItem: HostWorkflowAssignment['workItem'] = {
    schema: 'WorkItem/v1',
    id: initial.work.binding.provider_work_item_id,
    provider: 'azure',
    provider_type: 'Bug',
    canonical_kind: 'bug',
    intent: 'bug_fix',
    project_id: firstOf(initial.work.binding.project_ids, 'workflow assignment project'),
    title: 'Host assignment fixture',
    description: '',
    labels: [],
    risk_flags: [],
  };
  // This is host component setup: the persisted binding supplies identity, workflow and project fields,
  // while title and description remain synthetic. It does not prove kernel work-item issuance or match
  // the fixture's deliberately fixed work_item_digest.

  return {
    operation,
    authentication,
    configDigest: initial.work.binding.config_digest,
    project: projectContext,
    teamId: initial.work.binding.team_id,
    workflowId: initial.work.binding.workflow_id,
    stage,
    assignment,
    assignmentIndex: 0,
    profile,
    roleInstruction,
    roleInstructionDigest: canonicalJsonDigest(roleInstruction),
    riskFlags: assignment.risk_flags ?? [],
    workItem,
    workContext: {
      schema: 'WorkExecutionContext/v1',
      binding: initial.work.binding,
      permit: {
        context_digest: canonicalJsonDigest(initial.work.binding),
        checkpoint_revision: initial.workVersion.revision,
        checkpoint_digest: initial.workVersion.digest,
        runtime_current_revision: 1,
        stage_id: stage.id,
        assignment_index: 0,
        dispatch_authorized: true,
        lease: {
          ...requiredLease(initial.work),
          ledger_revision: initial.ledgerVersion.revision,
          expires_at: requiredValue(ticket.expires_at, 'workflow ticket expiry'),
          active_resources: [...ticket.active_resources],
          blocked_resources: [...ticket.blocked_resources],
        },
      },
    },
    input: {},
  };
}

export function verifiedWorkflowApproval(
  request: Parameters<WorkflowAttemptApprovalVerifier['verify']>[0],
  approvalId = 'approval-protected-1',
) {
  const unsigned: Parameters<typeof computeEdictumWorkflowApprovalEvidenceDigest>[0] = {
    schema: 'EdictumWorkflowApproval/v1',
    stage_id: request.stage_id,
    approval_id: approvalId,
    approver: 'fixture:approver',
    operation_hash: request.operation_hash,
    tenant: request.identity.repository_id,
    project: firstOf(request.identity.project_ids, 'approval project identity'),
    approved_at: new Date(Date.now() - 1000).toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
  };

  return { ...unsigned, evidence_digest: computeEdictumWorkflowApprovalEvidenceDigest(unsigned) };
}

export function reopenStore(): void {
  const accessors = requireFixtureHookAccessors();
  closeWorkspaceDatabaseWithAdmission(accessors.getDatabase());
  handles.pop();
  const database = openHostStateDatabase(root, 'authority.db', workspace);
  admittedHostDatabases.add(database);
  handles.push(database);
  accessors.setDatabase(database);
  accessors.setStore(new HostStateStore(database, workspace));
}

export const reconciliationBinding = (saved: { workVersion: StateVersion }): ReconciliationGateBinding => ({
  schema: 'ReconciliationGateBinding/v1',
  operation_id: 'reconcile-work',
  manifest_digest: '2'.repeat(64),
  request_digest: '3'.repeat(64),
  bindings_digest: '4'.repeat(64),
  closure_digest: '5'.repeat(64),
  work: [{ identity, version: saved.workVersion }],
});

export const maintenanceStore = (handle = requireFixtureHookAccessors().getDatabase()) =>
  new HostStateStore(handle, workspace, undefined, undefined, undefined, maintenanceVerifier);

function resourceFreeFixture(id = 'work', resource = 'file:src/task.ts') {
  const seed = fixture(id, resource);
  const ticket = firstTicket(seed.nextLedger);
  const resources = ['execution:' + id];
  ticket.exclusive_resources = resources;
  ticket.active_resources = resources;
  firstClaim(seed.nextLedger).resources = resources;
  seed.nextWork.binding.allowed_resources.push(...resources);

  return seed;
}

export async function writerFixture(
  id = 'work',
  resource = 'file:src/task.ts',
  config: typeof sourceLeaseConfig = sourceLeaseConfig,
) {
  await mkdir(path.join(root, 'src'), { recursive: true });
  await writeFile(path.join(root, resource.slice(5)), 'original source');
  const seed = resourceFreeFixture(id, resource);
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), [resource.slice(5)]);
  seed.nextWork.binding.work_source_revision = source.digest;
  seed.nextWork.binding.workflow_id = 'bug_fix';
  seed.nextWork.binding.config_digest = runtimeConfigDigest(config);
  seed.nextWork.lifecycle.source_revision = source.digest;
  seed.nextWork.lifecycle.config_binding.config_digest = seed.nextWork.binding.config_digest;
  firstTicket(seed.nextLedger).source_revision = source.digest;

  return { seed, source };
}

export async function withCompletedFixtureCleanup<T>(
  body: (markCompleted: () => void) => Promise<T>,
  cleanups: (completed: () => boolean) => readonly (() => OwnedCleanupStatus | undefined)[],
): Promise<T> {
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    return await body(() => {
      completed = true;
    });
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      cleanups(() => completed),
      primaryFailure,
    );
  }
}

export async function withFixtureCleanup<T>(
  body: () => Promise<T>,
  cleanups: readonly (() => OwnedCleanupStatus | undefined)[],
): Promise<T> {
  let primaryFailure: { error: unknown } | undefined;

  try {
    return await body();
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(cleanups, primaryFailure);
  }
}

export function completeDeadlineFixtureClose(
  f: { close(onClosed: () => boolean): void },
  completed: boolean,
  deadline: number,
  primaryFailure: { error: unknown } | undefined,
  deadlineError?: string,
): void {
  completeOwnedCleanup(
    [
      () => {
        f.close(() => completed && performance.now() < deadline);

        if (deadlineError !== undefined && performance.now() >= deadline) throw new Error(deadlineError);
      },
    ],
    primaryFailure,
  );
}

export function trustedTaskSourcePolicy() {
  return mock(
    async ({ request }: Parameters<NonNullable<ConstructorParameters<typeof HostStateStore>[8]>['verify']>[0]) =>
      trustedTaskSourcePolicyDecision(request),
  );
}

export function withTemporaryFixtureHostState(db: Database, suspend: () => void, verify: () => void): void {
  const before = readFixtureHostRows(db);
  const ddl = sqliteCatalogRows(db);
  let suspended: ReturnType<typeof readFixtureHostRows> | undefined;
  let primaryFailure: { error: unknown } | undefined;

  try {
    suspend();
    suspended = readFixtureHostRows(db);
    expect(suspended.journal).toEqual(before.journal);
    expect(suspended.host).toHaveLength(before.host.length);
    verify();
    expect(db.inTransaction).toBe(false);
    expect(readFixtureHostRows(db)).toEqual(suspended);
    expect(sqliteCatalogRows(db)).toEqual(ddl);
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    const changed = suspended;
    completeOwnedCleanup(
      [
        ...before.host.map((original) => (): undefined => {
          if (!changed) return;

          const current = requiredValue(
            changed.host.find(
              (row) =>
                row.workspace_id === original.workspace_id && row.kind === original.kind && row.id === original.id,
            ),
            'Suspended fixture row',
          );

          if (
            current.payload === original.payload &&
            current.digest === original.digest &&
            current.revision === original.revision
          )
            return;
          expect(
            db
              .query(
                'UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind=? AND id=? AND revision=? AND payload=? AND digest=?',
              )
              .run(
                original.revision,
                original.payload,
                original.digest,
                original.workspace_id,
                original.kind,
                original.id,
                current.revision,
                current.payload,
                current.digest,
              ).changes,
          ).toBe(1);
        }),
        () => {
          expect(readFixtureHostRows(db)).toEqual(before);
        },
      ],
      primaryFailure,
    );
  }
}

export function withTemporaryFixtureReceipt(
  db: Database,
  table: 'agent_host_delivered_work_continuation' | 'agent_host_initial_source_continuation',
  workspaceId: string,
  workId: string,
  mutate: (receipt: Record<string, CanonicalJsonValue>) => void,
  verify: () => void,
): void {
  const row = () =>
    db
      .query<{ payload: string; digest: string }, [string, string]>(
        `SELECT payload,digest FROM ${table} WHERE workspace_id=? AND work_id=? AND attempt=1`,
      )
      .get(workspaceId, workId);

  const original = requiredValue(row(), 'Native receipt before corruption');
  const before = readFixtureHostRows(db);
  const ddl = sqliteCatalogRows(db);
  const changed = parseJsonRecord(original.payload);
  mutate(changed);

  const payload = canonicalJson(changed),
    digest = canonicalJsonDigest(changed);

  const replace = db.query(
    `UPDATE ${table} SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1 AND payload=? AND digest=?`,
  );

  let installed = false;
  let failure: { error: unknown } | undefined;

  try {
    installed = replace.run(payload, digest, workspaceId, workId, original.payload, original.digest).changes === 1;
    expect(installed).toBe(true);
    verify();
    expect(readFixtureHostRows(db)).toEqual(before);
    expect(row()).toEqual({ payload, digest });
    expect(db.inTransaction).toBe(false);
    expect(sqliteCatalogRows(db)).toEqual(ddl);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (installed)
            expect(replace.run(original.payload, original.digest, workspaceId, workId, payload, digest).changes).toBe(
              1,
            );
          expect(row()).toEqual(original);
          expect(readFixtureHostRows(db)).toEqual(before);
          expect(db.inTransaction).toBe(false);
          expect(sqliteCatalogRows(db)).toEqual(ddl);
        },
      ],
      failure,
    );
  }
}

export function parseMaintenanceRow(source: string): MaintenanceSqlRow {
  const parsed = parseJsonRecord(source);

  if (!isNumberValue(parsed.revision) || !isStringValue(parsed.payload) || !isStringValue(parsed.digest))
    throw new Error('expected maintenance row from Bun fixture');

  return { revision: parsed.revision, payload: parsed.payload, digest: parsed.digest };
}

export function firstJournalItem(journal: TestJournal): TestJournal['state']['items'][number];
export function firstJournalItem(
  journal: MastraSessionLedgerSnapshot,
): MastraSessionLedgerSnapshot['state']['items'][number];
export function firstJournalItem(journal: TestJournal | MastraSessionLedgerSnapshot) {
  return firstOf(journal.state.items, 'session journal item');
}

export function cloneRuntimeConfig(config: ReturnType<typeof loadRuntimeConfig>): ReturnType<typeof loadRuntimeConfig> {
  return structuredClone(config);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters, anti-slop/no-unknown-returns -- malformed trusted-host fixtures intentionally pass unvalidated boundary values; the production entry must reject them.
export function invokeMalformedTrustedHostInput(input: unknown): unknown {
  return invokeUnknownFunction(createTestTrustedHostLauncherCapability, undefined, [input]);
}

type PreAdmission = Parameters<
  NonNullable<NonNullable<Parameters<typeof createInitialSourceWorkFixture>[0]>['beforeAdmission']>
>[0];

export async function acquireAndReleaseFixtureMaintenance({ database, store, config }: PreAdmission): Promise<void> {
  const projectIds = config.projects.map((project) => project.project_id).sort();

  const maintenance = new HostStateStore(database, store.workspaceId, undefined, undefined, undefined, {
    ...maintenanceVerifier,
    projectIds,
  });

  const receipt = maintenance.acquireMaintenanceFence({ ...maintenanceBinding(), project_ids: projectIds });
  await maintenance.releaseMaintenanceFence(receipt);
}

export const initialSourceHostContinuationTimeoutMs = 20_000;
