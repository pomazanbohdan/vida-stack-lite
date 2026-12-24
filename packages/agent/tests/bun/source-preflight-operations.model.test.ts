import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import * as fc from 'fast-check';

import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { CoordinationLedger } from '../../src/contracts/envelopes.ts';
import type { HostStateStore } from '../../src/host-state.ts';
import type { HostStateSnapshot, StateVersion, WorkState } from '../../src/host-state-types.ts';
import { transitionLifecycleState, type LifecyclePhase } from '../../src/lifecycle/lifecycle-state.ts';
import { HostStateError } from '../../src/orchestration/host-state-error.ts';
import type {
  SessionBridgeObservation,
  SessionBridgeRequest,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import type {
  MastraLedgerItem,
  MastraSessionLedgerSnapshot,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { attachObservedSourcePreparation } from '../../src/orchestration/source-preflight-operations.ts';
import { registerHostStateStoreInstance } from '../../src/research-journal-contract.ts';
import { assertProperty } from '../helpers/assert-property.js';

const BUNDLE = path.resolve(import.meta.dirname, '../..');
const WORKSPACE = 'a'.repeat(64);
const WORK_ID = 'fixture-work';
const RUN_ID = 'fixture-run';
const SOURCE_REVISION = 'd'.repeat(64);
const ACTION_ID = 'f'.repeat(64);
const ISSUE_ID = '279e9eac-4f4e-4a1e-9d63-4f4e4a1e9d63';

const hash = (character: string) => character.repeat(64);

const roots: string[] = [];

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });

  roots.length = 0;
});

function buildRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-preflight-model-'));
  roots.push(root);
  const template = readFileSync(path.join(BUNDLE, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8');

  writeFileSync(path.join(root, 'AGENTS.md'), '# Fixture repository policy\n');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), '# Fixture sidecar\n');
  writeFileSync(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    template
      .replaceAll('{{REPOSITORY}}', 'fixture-repository')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'FIXTUREREPOSITORY')
      .replaceAll('{{PROJECTS}}', 'fixture-project')
      .replaceAll('{{PROJECT}}', 'fixture-project')
      .replaceAll('{{PRODUCT_PREFIX}}', 'FIXTUREPROJECT')
      .replaceAll('{{BUNDLE}}', 'vida-agent')
      .replaceAll('{{CREATED_AT}}', '2026-09-30T00:00:00.000Z'),
  );

  return root;
}

function seedReference(kind: 'acceptance_manifest' | 'implementation_scope', recordId: string, fileName: string) {
  return {
    schema: 'LifecycleArtifactReference/v1' as const,
    kind,
    artifact_schema: kind === 'acceptance_manifest' ? 'AcceptanceManifest/v1' : 'ImplementationScope/v1',
    record_id: recordId,
    path: 'contracts/' + fileName,
    sha256: hash('7'),
    source_revision: SOURCE_REVISION,
    scope_id: 'scope-1',
    ac_ids: ['AC-1'],
    generation: null,
    implementation_fingerprint: null,
    delivery_cycle_id: null,
    principal: null,
    decision: null,
    disposition: 'current' as const,
  };
}

function buildWork(configDigest: string): WorkState {
  return {
    schema: 'WorkState/v1',
    workspace_id: WORKSPACE,
    revision: 1,
    binding: {
      repository_id: 'fixture-repository',
      project_ids: ['fixture-project'],
      integrations_digest: hash('2'),
      team_id: 'default-development',
      workflow_id: 'implementation_new',
      provider_work_item_id: 'fixture-item',
      lifecycle_work_id: WORK_ID,
      work_item_digest: hash('6'),
      work_source_revision: SOURCE_REVISION,
      scope_id: 'scope-1',
      scope_contract_digest: hash('7'),
      acceptance_manifest_digest: hash('8'),
      ac_ids: ['AC-1'],
      implementation_paths: ['src'],
      allowed_resources: ['file:src'],
      config_digest: configDigest,
      runtime_source_revision: SOURCE_REVISION,
      schema_digest: hash('4'),
      runtime_code_digest: hash('5'),
    },
    contracts: {
      scope: { schema: 'ContractReference/v1', path: 'contracts/scope.json', sha256: hash('7') },
      acceptance: { schema: 'ContractReference/v1', path: 'contracts/acceptance.json', sha256: hash('7') },
      decisions: [],
    },
    lease: { ticket_id: 'ticket-1', thread_id: 'thread-1', generation: 1 },
    execution: {
      run_id: RUN_ID,
      input_digest: hash('9'),
      phase: 'prewrite',
      status: 'active',
      assignment_attempts: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'INTAKE',
      source_revision: SOURCE_REVISION,
      next_action: 'Continue.',
      route: 'R2',
      risk: 'low',
      change_kind: 'feature',
      config_binding: { config_digest: configDigest, schema_digest: hash('4'), runtime_code_digest: hash('5') },
      scope: {
        scope_id: 'scope-1',
        allowed_paths: ['src'],
        fingerprint_paths: [],
        implementation_paths: ['src'],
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
      references: [
        seedReference('acceptance_manifest', 'acceptance-manifest-1', 'acceptance-manifest-1.json'),
        seedReference('implementation_scope', 'implementation-scope-1', 'implementation-scope-1.json'),
      ],
    },
    artifacts: [],
  };
}

function buildJournal(configDigest: string, report: 'pass' | 'gap') {
  const summary = JSON.stringify({
    schema: 'LifecyclePreparationObservation/v1',
    record_id: 'prewriter-plan',
    kind: 'source_plan',
    work_id: WORK_ID,
    attempt: 1,
    source_revision: SOURCE_REVISION,
    scope_id: 'scope-1',
    config_digest: configDigest,
    ac_ids: ['AC-1'],
    observed_at: '2026-06-01T00:00:00.000Z',
    observer_id: 'planner-agent',
    status: report,
    evidence_refs: ['docs/evidence.md'],
    observations: [
      { mechanic: 'scope_acceptance_trace', actual: 'Traced AC-1 onto src.', evidence_ref: 'docs/evidence.md' },
      { mechanic: 'verification_rollback', actual: 'Rollback documented in docs.', evidence_ref: 'docs/evidence.md' },
    ],
    gaps: report === 'pass' ? [] : ['Trace incomplete.'],
  });

  const observation: SessionBridgeObservation = {
    schema: 'VidaSessionObservation/v1',
    action_id: ACTION_ID,
    issue_id: ISSUE_ID,
    agent_id: 'planner-agent',
    tool_call_ref: 'tool-1',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    evidence_refs: ['docs/evidence.md'],
  };

  const request: SessionBridgeRequest = {
    schema: 'VidaSessionRequest/v1',
    run_id: RUN_ID,
    workflow_id: 'implementation_new',
    wave_index: 0,
    action_id: ACTION_ID,
    assignment_index: 0,
    stage_id: 'review_source_prewrite',
    role: 'source-planner',
    config_digest: configDigest,
    scope_digest: SOURCE_REVISION,
    bindings_manifest_ref: hash('9'),
  };

  const item: MastraLedgerItem = { request, issue_id: ISSUE_ID, observation };

  const state = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: WORKSPACE,
    work_id: WORK_ID,
    attempt: 1,
    run_id: RUN_ID,
    step_id: null,
    items: [item],
    completed: [],
  };

  // SAFETY: the literal carries exactly version/state/resume_status, so it is a MastraSessionLedgerSnapshot over the freshly built state.
  return {
    journal: {
      version: { revision: 1, digest: canonicalJsonDigest(state) },
      state,
      resume_status: 'ready',
    } as MastraSessionLedgerSnapshot,
    observation,
  };
}

function buildLedger(): CoordinationLedger {
  return {
    schema: 'CoordinationLedger/v1',
    workspace_id: WORKSPACE,
    revision: 1,
    open_generation: 0,
    next_sequence: 1,
    tickets: [],
    claims: [],
    notices: [],
    dispositions: [],
    contours: [],
    batches: [],
    rebinds: [],
    operations: [],
    retirements: [],
  };
}

function versions(work: WorkState, ledger: CoordinationLedger) {
  return {
    workVersion: { revision: work.revision, digest: canonicalJsonDigest(work) },
    ledgerVersion: { revision: ledger.revision, digest: canonicalJsonDigest(ledger) },
  };
}

type StoreState = {
  work: WorkState;
  ledger: CoordinationLedger;
  workVersion: StateVersion;
  ledgerVersion: StateVersion;
  maintenanceGeneration: number;
  journal: MastraSessionLedgerSnapshot;
};

type Model = {
  phase: LifecyclePhase;
  planAttached: boolean;
  workRevision: number;
  ledgerRevision: number;
  journalFenced: boolean;
};

type Real = {
  store: HostStateStore;
  state: StoreState;
  journal: MastraSessionLedgerSnapshot;
  observation: SessionBridgeObservation;
  root: string;
};

type InitialRun = { model: Model; real: Real };

function buildStore(initial: StoreState) {
  const state = { ...initial };

  const snapshot = (): HostStateSnapshot => ({
    work: state.work,
    ledger: state.ledger,
    workVersion: state.workVersion,
    ledgerVersion: state.ledgerVersion,
    maintenanceGeneration: state.maintenanceGeneration,
  });

  const store = {
    readWorkspaceSnapshot: () => ({
      schema: 'HostWorkspaceSnapshot/v1' as const,
      workspace_id: state.work.workspace_id,
      maintenance_generation: state.maintenanceGeneration,
      work: [{ work: state.work, workVersion: state.workVersion, maintenanceGeneration: state.maintenanceGeneration }],
      ledger: state.ledger,
      ledger_version: state.ledgerVersion,
    }),
    readHostStateSnapshot: () => snapshot(),
    projectLifecycleTransition: (work: WorkState, target: LifecyclePhase, nextAction: string) =>
      transitionLifecycleState(work, target, nextAction),
    compareAndSwapHostState: (input: {
      expectedWork: StateVersion | null;
      expectedLedger: StateVersion | null;
      expectedMaintenanceGeneration?: number;
      expectedSessionJournal?: { readonly attempt: number; readonly version: StateVersion };
      nextWork: WorkState;
      nextLedger: CoordinationLedger;
    }) => {
      const matches = (actual: StateVersion, expected: StateVersion | null) =>
        expected === null || (actual.revision === expected.revision && actual.digest === expected.digest);

      const fence = input.expectedSessionJournal;

      const journalStale =
        fence !== undefined &&
        (state.journal.state.attempt !== fence.attempt ||
          state.journal.version.revision !== fence.version.revision ||
          state.journal.version.digest !== fence.version.digest);

      if (
        !matches(state.workVersion, input.expectedWork) ||
        !matches(state.ledgerVersion, input.expectedLedger) ||
        state.maintenanceGeneration !== (input.expectedMaintenanceGeneration ?? state.maintenanceGeneration) ||
        journalStale
      ) {
        throw new HostStateError('Workspace versions changed; reload and reconcile.');
      }

      state.work = structuredClone(input.nextWork);
      state.ledger = structuredClone(input.nextLedger);
      Object.assign(state, versions(state.work, state.ledger));

      return snapshot();
    },
  };

  // SAFETY: the module demands only the registered brand plus these four methods; the real class's private SQLite state is unreachable from this JSON-shaped fixture.
  return { store: store as never, state };
}

function planAttached(real: Real): boolean {
  const plans = real.state.work.lifecycle.references.filter((reference) => reference.kind === 'source_plan');

  return plans.filter((reference) => reference.disposition === 'current').length === 1;
}

function rejectsHostState(action: () => HostStateSnapshot | null): boolean {
  try {
    action();

    return false;
  } catch (error) {
    return error instanceof HostStateError;
  }
}

/** Mirrors the real attachment order: INTAKE trace, plan artifact in TRACE, then the pass-only PLAN move. */
function expectedMoves(model: Model, report: 'pass' | 'gap') {
  const traced = model.phase === 'INTAKE';
  const tracedPhase = traced ? 'TRACE' : model.phase;
  const artifact = tracedPhase === 'TRACE' && !model.planAttached;
  const plan = tracedPhase === 'TRACE' && (model.planAttached || artifact) && report === 'pass';

  return { count: (traced ? 1 : 0) + (artifact ? 1 : 0) + (plan ? 1 : 0), phase: plan ? 'PLAN' : tracedPhase };
}

type MovePlan = {
  report: 'pass' | 'gap';
  moves: { count: number; phase: LifecyclePhase };
  applied: boolean;
  before: readonly [number, number];
};

function applyMoves(model: Model, real: Real, plan: MovePlan) {
  const [beforeWork, beforeLedger] = plan.before;
  const expectedWork = beforeWork + (plan.applied ? plan.moves.count : 0);
  const expectedLedger = beforeLedger + (plan.applied ? plan.moves.count : 0);

  expect(real.state.work.revision).toBe(expectedWork);
  expect(real.state.ledger.revision).toBe(expectedLedger);

  if (plan.applied) {
    model.phase = plan.moves.phase;
    model.planAttached = true;
  }

  model.workRevision = expectedWork;
  model.ledgerRevision = expectedLedger;

  expect(real.state.work.lifecycle.phase).toBe(model.phase);
  expect(planAttached(real)).toBe(model.planAttached);

  if (plan.report === 'gap') expect(real.state.work.lifecycle.phase).not.toBe('PLAN');
}

function staleJournalCommand(): fc.Command<Model, Real> {
  return {
    check: () => true,
    run(model, real) {
      const storeJournal = real.state.journal;

      const bumped = {
        ...storeJournal.state,
        attempt: storeJournal.state.attempt + 1,
        revision: storeJournal.version.revision + 1,
      };

      real.state.journal = {
        ...storeJournal,
        version: { revision: bumped.revision, digest: canonicalJsonDigest(bumped) },
        state: bumped,
      };
      model.journalFenced = false;
    },
  };
}

const externalBumpCommand: fc.Command<Model, Real> = {
  check: () => true,
  run(model, real) {
    const work = { ...structuredClone(real.state.work), revision: real.state.work.revision + 1 };
    const ledger = { ...real.state.ledger, revision: real.state.ledger.revision + 1 };
    const bumped = { ...work, lifecycle: { ...work.lifecycle, revision: work.lifecycle.revision + 1 } };

    Object.assign(real.state, { work: bumped, ledger, ...versions(bumped, ledger) });
    model.workRevision += 1;
    model.ledgerRevision += 1;

    expect(real.state.work.lifecycle.phase).toBe(model.phase);
  },
};

function prewriterCommands(attach: fc.Command<Model, Real>) {
  return fc.commands([fc.constant(attach), fc.constant(staleJournalCommand()), fc.constant(externalBumpCommand)], {
    maxCommands: 10,
  });
}

function initialRun(report: 'pass' | 'gap'): InitialRun {
  const root = buildRoot();
  const configDigest = runtimeConfigDigest(loadRuntimeConfig(root));
  const work = buildWork(configDigest);
  const ledger = buildLedger();
  const { journal, observation } = buildJournal(configDigest, report);
  const { store, state } = buildStore({ work, ledger, ...versions(work, ledger), maintenanceGeneration: 1, journal });
  registerHostStateStoreInstance(store);

  return {
    model: { phase: 'INTAKE', planAttached: false, workRevision: 1, ledgerRevision: 1, journalFenced: true },
    real: { store, state, journal, observation, root },
  };
}

for (const report of ['pass', 'gap'] as const) {
  test(
    report === 'pass'
      ? 'model: an accepted pass fences stale journals and converges retries'
      : 'model: a gap report attaches the plan in TRACE and never reaches PLAN',
    () => {
      const attach: fc.Command<Model, Real> = {
        check: () => true,
        run(model, real) {
          const before: readonly [number, number] = [real.state.work.revision, real.state.ledger.revision];
          const moves = expectedMoves(model, report);
          const applied = model.journalFenced && moves.count > 0;

          const call = () =>
            attachObservedSourcePreparation({
              repositoryRoot: real.root,
              hostState: real.store,
              workId: WORK_ID,
              attempt: real.journal.state.attempt,
              journal: real.journal,
              observation: real.observation,
            });

          if (applied) expect(call()).not.toBeNull();
          else if (moves.count > 0) expect(rejectsHostState(call)).toBe(true);
          else expect(call()).not.toBeNull();

          applyMoves(model, real, { report, moves, applied, before });
        },
      };

      assertProperty(
        fc.property(prewriterCommands(attach), (generated) => {
          fc.modelRun(() => initialRun(report), generated);
        }),
        { seed: 20261224, numRuns: 64 },
      );
    },
  );
}
