// Shared host-state fixture lifecycle state and hooks for tests/bun/host-state.test.ts.
// Moved state variables are exported live bindings so test bodies observe per-test updates.
// The three fixture-held variables (store, database, preserveHostFixtureRoot) remain in the test
// file; hooks mirror them through accessors and write mirrors back at every exit path.

import { afterEach, beforeAll, beforeEach, expect } from 'bun:test';
import type { Database, SQLQueryBindings } from 'bun:sqlite';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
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
  type StateVersion,
  type WorkIdentity,
  type WorkState,
} from '../../src/host-state.ts';
import { validateLifecycleAggregate, type LifecycleState } from '../../src/lifecycle/lifecycle-state.ts';
import { validateCoordinationLedgerV1 } from '../../src/contracts/envelopes.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { configuredTestContext } from '../configured-context.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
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
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  createInitialSourceWorkFixture,
  hostDatabase as initialSourceHostDatabase,
  hostStore as initialSourceHostStore,
} from '../helpers/initial-source-work-fixture.ts';
import { prepareQueuedInitialSourceTaskSource } from '../helpers/queued-initial-source-tasksource-fixture.ts';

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

export function registerHostStateFixtureHooks(accessors: HostStateFixtureHookAccessors): void {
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

export type WorkBinding = WorkState['binding'];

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

export function parseJsonRecord(source: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(source);

  if (!isPlainRecord(parsed)) throw new Error('expected JSON object fixture');

  return parsed;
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
  mutate: ((value: Record<string, unknown>) => void) | undefined,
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
  const changed = parseJsonRecord(original.payload);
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

export function recordAt(record: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = record[key];

  if (!isPlainRecord(value)) throw new Error(`expected record at ${key}`);

  return value;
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

export function arrayAt(record: Record<string, unknown>, key: string): unknown[] {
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

export function lifecycle(binding: WorkBinding, revision = 1): DeepMutable<LifecycleState> {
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
      mutate: (value: Record<string, unknown>) => {
        value.authority_digest = '0'.repeat(64);
      },
      error: 'prepared request or authority differs',
    },
    {
      mutate: (value: Record<string, unknown>) => {
        value.successor_binding_digest = '0'.repeat(64);
      },
      error: 'does not match successor Work/binding',
    },
    {
      mutate: (value: Record<string, unknown>) => {
        value.added_resources = ['branch:foreign'];
      },
      error: 'receipt addition is not request-derived',
    },
    {
      mutate: (value: Record<string, unknown>) => {
        const addedResources: unknown = value.added_resources;

        if (!isUnknownArray(addedResources)) throw new Error('fixture added_resources is invalid');
        value.added_resources = [...addedResources, addedResources[0]];
      },
      error: 'receipt schema invalid',
    },
    {
      mutate: (value: Record<string, unknown>) => {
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
