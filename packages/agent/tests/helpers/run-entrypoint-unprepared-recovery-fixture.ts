import { Database } from 'bun:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import {
  HostStateStore,
  inspectHostWorkspaceDatabase,
  type CoordinationLedger,
  type WorkIdentity,
  type WorkState,
} from '../../src/host-state.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { loadProjectSetContext } from '../../src/config/project-context.ts';
import { finishWorkspaceDatabaseClose, type DatabaseWorkOutcome } from '../../src/config/workspace-database-raw.ts';
import { sessionBridgeRunId } from '../../src/orchestration/mastra-session-bridge.ts';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { writeControlledRuntimeInitializationReceipt } from './controlled-runtime-initialization-fixture.js';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { deriveWorkspaceId, loadRuntimeConfig, runtimeConfigDigest } from '../../src/index.ts';

const packageRoot = path.resolve(import.meta.dirname, '..', '..');

export function initializeRecoveryInspectionFixture(root: string): AgentRuntimeConfig {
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

// A real Host CAS interrupted before any Mastra producer is started.
export function createRecovery(deadlineAt = performance.now() + 5000) {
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

  const report = (cleanup: string, reason?: string) =>
    JSON.stringify({ operation: 'unprepared-recovery-fixture', root, cleanup, reason });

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
    fail<T>(error: T) {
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
            console.error(report('retained', 'database-close-failed'));
            throw error;
          }

          if (outcome.status === 'completed' && Number.isFinite(deadlineAt) && performance.now() < deadlineAt) {
            console.log(report('remove-started'));

            try {
              rmSync(root, { recursive: true, force: true });
              console.log(report('removed'));
            } catch (error) {
              console.error(report('remove-failed'));
              throw error;
            }
          } else {
            const reason =
              outcome.status === 'failed'
                ? 'case-failed'
                : outcome.status === 'pending'
                  ? 'completion-not-marked'
                  : !Number.isFinite(deadlineAt)
                    ? 'invalid-deadline'
                    : 'deadline-expired';

            console.error(report('retained', reason));
          }
        },
        'Unprepared recovery fixture work and close failed',
      );
    },
  };
}

export type Recovery = ReturnType<typeof createRecovery>;

export async function withRecovery(
  check: (f: Recovery) => void | Promise<void>,
  deadlineAt = performance.now() + 5000,
) {
  const f = createRecovery(deadlineAt);

  try {
    await check(f);
    f.complete();
  } catch (error) {
    f.fail(error);
    throw error;
  } finally {
    f.close();
  }
}
