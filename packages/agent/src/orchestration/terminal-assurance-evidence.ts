import z from 'zod';
import { loadProjectSetContext } from '../config/project-context.js';
import {
  loadRuntimeConfig,
  readRuntimePackageResourceBytes,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
} from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJson, canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { HostWorkSessionSnapshot, WorkIdentity } from '../host-state-types.js';
import {
  ordinaryTerminalBinding,
  requireOrdinaryTerminalSuccess,
  requireTerminalEvidence,
} from './ordinary-terminal-engine.js';
import { finalAssurancePreparationSchema, settledSessionItems } from './final-assurance.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import { parseObservedTesterVerdict, parseObservedValidatorVerdict } from './observed-verdicts.js';
import {
  projectQualifiedRuntimeCodeAncestor,
  type QualifiedRuntimeCodeEndpoints,
} from './qualified-runtime-code-continuation.js';
import { snapshotDeclaredSources, snapshotRuntimePackageSources } from './scoped-source-snapshot.js';
import { createSessionActionProjector, type SessionAgentAction } from './session-handoff.js';
import { SHA256_HEX, sha256Hex } from '../contracts/check-primitives.js';

const terminalAssuranceAuthorizationSchema = z
  .object({
    schema: z.literal('TerminalAssurancePreparationAuthorization/v1'),
    action: z.literal('assurance.prepare'),
    owner_session_handle: z.string().min(1).max(256),
    owner_decision_ref: z
      .string()
      .min(1)
      .max(2048)
      .regex(/^[^\p{Cc}]+$/u),
    request_digest: z.string().regex(SHA256_HEX),
    expires_at: z.string().datetime(),
  })
  .strict();

export function captureTerminalAssurancePreparation(root: string, preparationPath: string) {
  const access = requireSafeRepositoryAccess(root);
  const bytes = access.readCapturedBytes(preparationPath, 'terminal assurance preparation', 65536);
  const preparation = finalAssurancePreparationSchema.parse(JSON.parse(bytes.toString('utf8')));
  const paths = [preparation.documentation_precheck_path, ...preparation.prerequisites.map(({ path }) => path)];
  const files = new Map([[preparationPath, bytes]]);

  const inputs = paths.map((path) => {
    let captured = files.get(path);

    if (!captured) {
      captured = access.readCapturedBytes(path, 'terminal assurance prerequisite', 65536);
      files.set(path, captured);
    }

    return { path, sha256: sha256Hex(captured) };
  });

  return {
    files,
    digest: canonicalJsonDigest({
      preparation_path: preparationPath,
      preparation_sha256: sha256Hex(bytes),
      inputs,
    }),
  };
}

export function requireTerminalAssuranceAuthorization(
  root: string,
  path: string,
  ownerSessionHandle: string,
  requestDigest: string,
) {
  const bytes = requireSafeRepositoryAccess(root).readCapturedBytes(
    path,
    'terminal assurance owner authorization',
    32768,
  );

  const received = terminalAssuranceAuthorizationSchema.parse(JSON.parse(bytes.toString('utf8')));
  requireTerminalEvidence(
    received.owner_session_handle === ownerSessionHandle &&
      received.request_digest === requestDigest &&
      Date.parse(received.expires_at) > Date.now(),
    'owner authorization differs or expired',
  );

  return {
    decisionRef: received.owner_decision_ref,
    authorizationDigest: sha256Hex(bytes),
  };
}

interface TerminalWorkEvidenceInput {
  readonly repositoryRoot: string;
  readonly sourceRoot: string;
  readonly identity: WorkIdentity;
  readonly current: HostWorkSessionSnapshot;
}

/** Verify rows selected by the Host while it owns the producer transaction. */
export function verifyTerminalAssuranceEvidence(input: TerminalWorkEvidenceInput) {
  return verifyTerminalWorkEvidence(input);
}

/** The adoption owner authenticates the parent through its native endpoint verifier before this call. */
export function verifyOrdinaryTerminalCodeAdoptionEvidence(
  input: TerminalWorkEvidenceInput,
  endpoints: QualifiedRuntimeCodeEndpoints,
) {
  return verifyTerminalWorkEvidence(input, endpoints.oldRuntime);
}

function activeTerminalWork({ host, journal }: HostWorkSessionSnapshot) {
  const work = host.work;
  const runId = work?.execution.run_id;
  requireTerminalEvidence(
    work?.lease &&
      host.workVersion &&
      host.ledgerVersion &&
      isOriginalPlan(work) &&
      runId &&
      journal &&
      !journal.state.corrective_execution,
    'original active PLAN work and Journal are required',
  );

  return { work, runId, journal, lease: work.lease, workVersion: host.workVersion, ledgerVersion: host.ledgerVersion };
}

function isOriginalPlan(work: NonNullable<HostWorkSessionSnapshot['host']['work']>) {
  return (
    work.lifecycle.phase === 'PLAN' &&
    work.lifecycle.seal === null &&
    work.lifecycle.assurance.review_generation === 0 &&
    work.lifecycle.assurance.delivery_cycle_id === null &&
    work.execution.status === 'active'
  );
}

type TerminalWork = ReturnType<typeof activeTerminalWork>;

function terminalObservations({ journal, runId }: TerminalWork, identity: WorkIdentity) {
  const state = journal.state;
  requireTerminalEvidence(
    state.work_id === identity.work_id && state.run_id === runId && state.step_id === null && state.items.length === 0,
    'Journal is not terminal',
  );
  const { observed } = settledSessionItems(state);
  requireTerminalEvidence(
    observed.length > 0 && observed.every((item) => item.observation?.status === 'reported_complete'),
    'accepted observations are missing or failed',
  );

  return observed;
}

type Observed = ReturnType<typeof terminalObservations>;

function terminalWorkflow(
  { repositoryRoot, identity }: TerminalWorkEvidenceInput,
  { work }: TerminalWork,
  observed: Observed,
) {
  const config = loadRuntimeConfig(repositoryRoot);
  const configDigest = runtimeConfigDigest(config);
  const project = loadProjectSetContext(repositoryRoot, config, identity.repository_id, identity.project_ids);
  const workflow = config.workflows[work.binding.workflow_id];
  requireTerminalEvidence(
    workflow &&
      configDigest === work.binding.config_digest &&
      project.integrations_digest === identity.integrations_digest,
    'current project, configuration or workflow differs',
  );

  const terminalStages = workflow.stages.filter(
    (stage) => stage.kind === 'deliver' && workflow.terminal_stages.includes(stage.id),
  );

  requireTerminalEvidence(
    terminalStages.length === 1 &&
      observed.filter((item) => item.request.stage_id === terminalStages[0]?.id).length === 1,
    'one configured terminal delivery observation is required',
  );

  return { config, configDigest, workflow };
}

type TerminalWorkflow = ReturnType<typeof terminalWorkflow>;

function runtimeInventory(config: TerminalWorkflow['config'], parent?: QualifiedRuntimeCodeEndpoints['oldRuntime']) {
  const packageAccess = runtimePackageAccess();
  const runtimePaths = parent?.codePaths ?? runtimePackageCodePaths(config.runtime.bundle, packageAccess);

  const runtimeDigest =
    parent?.codeDigest ?? snapshotRuntimePackageSources(packageAccess, config.runtime.bundle, runtimePaths).digest;

  const schemaDigest = sha256Hex(
    readRuntimePackageResourceBytes(
      packageAccess,
      'schemas/agent-runtime-config.v1.schema.json',
      'current runtime schema',
    ),
  );

  return { runtimePaths, runtimeDigest, schemaDigest };
}

function verifyRuntimeInventory(
  { host }: HostWorkSessionSnapshot,
  { work, journal, lease }: TerminalWork,
  intake: ReturnType<typeof ordinaryTerminalBinding>['intake'],
  { runtimePaths, runtimeDigest, schemaDigest }: ReturnType<typeof runtimeInventory>,
) {
  const history = host.runtimeCodeContinuations;
  const firstAdoption = history?.[0]?.request;
  const adoption = history?.at(-1)?.request;

  if (adoption) projectQualifiedRuntimeCodeAncestor(work, history);

  const matchesAdoption = () =>
    !adoption ||
    (adoption.attempt === journal.attempt &&
      adoption.nativeSessionHandle === lease.thread_id &&
      adoption.leaseGeneration === lease.generation &&
      adoption.journalSourceScopeDigest === journal.state.source_scope?.digest &&
      canonicalJson(adoption.currentRuntimeCodePaths) === canonicalJson(runtimePaths));

  requireTerminalEvidence(
    canonicalJson(intake.runtime_code_paths) === canonicalJson(firstAdoption?.oldRuntimeCodePaths ?? runtimePaths) &&
      matchesAdoption() &&
      runtimeDigest === work.binding.runtime_code_digest &&
      schemaDigest === work.binding.schema_digest,
    'admitted runtime inventory or schema differs',
  );
}

type TerminalBinding = ReturnType<typeof ordinaryTerminalBinding>['binding'];

function matchesConfiguredAction(
  request: Observed[number]['request'],
  action: SessionAgentAction | undefined,
  binding: TerminalBinding,
  configDigest: string,
  waveIndex: number,
) {
  return (
    action &&
    request.run_id === binding.runId &&
    request.workflow_id === binding.workflowId &&
    request.config_digest === configDigest &&
    request.scope_digest === binding.context.scope_digest &&
    request.wave_index === waveIndex &&
    request.stage_id === action.stage_id &&
    request.assignment_index === action.assignment_index &&
    request.role === action.role &&
    request.corrective_execution === undefined
  );
}

function verifyCompletedWaves({ journal }: TerminalWork, binding: TerminalBinding, configDigest: string) {
  const state = journal.state;
  const { selection, context, config, workflowId, lifecycleRisk } = binding;
  const actionProjector = createSessionActionProjector(config, selection, workflowId, lifecycleRisk);

  const expectedWaves = actionProjector.executableWaveIndices();
  requireTerminalEvidence(
    state.completed.length === expectedWaves.length,
    'completed wave count differs from configured workflow',
  );

  for (const [position, waveIndex] of expectedWaves.entries()) {
    const persisted = state.completed[position];
    const expected = actionProjector.actionsForWave(context, waveIndex, []);
    requireTerminalEvidence(
      persisted?.step_id === 'wave-' + waveIndex && persisted.items.length === expected.length,
      'completed wave differs from configured workflow',
    );

    const remaining = new Map(expected.map((action) => [action.action_id, action]));

    for (const { request } of persisted.items) {
      const actionId = request.action_id;
      const action = remaining.get(actionId);
      requireTerminalEvidence(
        matchesConfiguredAction(request, action, binding, configDigest, waveIndex),
        'completed request differs from configured action',
      );
      remaining.delete(actionId);
    }
  }
}

function verifyReportAssignment(
  { config }: TerminalWorkflow,
  stage: TerminalWorkflow['workflow']['stages'][number] | undefined,
  { request, observation }: Observed[number],
) {
  const assignment = stage?.assignments[request.assignment_index];
  const profile = assignment && config.agents.profiles[assignment.profile];
  requireTerminalEvidence(stage && profile && assignment.role === request.role && observation, 'assignment differs');

  return { stage, profile, observation };
}

function verifyWriter(work: TerminalWork['work'], item: Observed[number], writers: Set<string>) {
  const writerId = item.host_reservation?.receipt.attempt.attempt_id;
  requireTerminalEvidence(
    writerId && !writers.has(writerId) && completedSourceJournalObservationMatches(work, item),
    'accepted writer and Host result differ',
  );
  writers.add(writerId);
}

function verifyFocusedReports({ work }: TerminalWork, configured: TerminalWorkflow, observed: Observed) {
  const stages = new Map(configured.workflow.stages.map((stage) => [stage.id, stage]));
  const writers = new Set<string>();
  let validationReports = 0;
  let testReports = 0;

  for (const item of observed) {
    const { stage, profile, observation } = verifyReportAssignment(configured, stages.get(item.request.stage_id), item);

    if (profile.mutation_scope === 'repository_source' || item.host_reservation) verifyWriter(work, item, writers);

    if (stage.kind === 'validate' && stage.produces.includes('ValidationReceipt/v1')) {
      requireTerminalEvidence(
        parseObservedValidatorVerdict(observation).verdict === 'pass',
        'focused validator failed',
      );
      validationReports++;
    }

    if (stage.kind === 'test') {
      requireTerminalEvidence(parseObservedTesterVerdict(observation).status === 'pass', 'focused tester failed');
      testReports++;
    }
  }

  requireTerminalEvidence(
    writers.size > 0 &&
      writers.size === work.execution.assignment_attempts.length &&
      validationReports > 0 &&
      testReports > 0,
    'writer or focused reports are missing',
  );

  return { writers: writers.size, validationReports, testReports };
}

function verifyTerminalWorkEvidence(
  input: TerminalWorkEvidenceInput,
  parent?: QualifiedRuntimeCodeEndpoints['oldRuntime'],
) {
  const { repositoryRoot, sourceRoot, identity, current } = input;
  const terminal = activeTerminalWork(current);
  const { work, runId, journal } = terminal;
  const observed = terminalObservations(terminal, identity);
  const configured = terminalWorkflow(input, terminal, observed);
  const { config, configDigest } = configured;
  const { intake, binding } = ordinaryTerminalBinding(repositoryRoot, config, work, journal.state);
  verifyRuntimeInventory(current, terminal, intake, runtimeInventory(config, parent));
  verifyCompletedWaves(terminal, binding, configDigest);
  const engine = requireOrdinaryTerminalSuccess(binding, observed);
  const reports = verifyFocusedReports(terminal, configured, observed);
  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(sourceRoot), work.lifecycle.scope.allowed_paths);
  requireTerminalEvidence(source.digest === journal.state.source_scope?.digest, 'scoped Source differs');
  requireTerminalEvidence(
    runtimeConfigDigest(loadRuntimeConfig(repositoryRoot)) === configDigest,
    'configuration changed during inspection',
  );

  return Object.freeze({
    runId,
    journal: journal.version,
    work: terminal.workVersion,
    ledger: terminal.ledgerVersion,
    maintenanceGeneration: current.host.maintenanceGeneration,
    engineDigest: canonicalJsonDigest(engine),
    sourceDigest: source.digest,
    ...reports,
  });
}
