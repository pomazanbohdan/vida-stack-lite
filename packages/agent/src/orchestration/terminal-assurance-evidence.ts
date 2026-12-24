import z from 'zod';
import { createHash } from 'node:crypto';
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
import { readAdmittedSessionIntakeForWork } from './admitted-session-execution.js';
import { finalAssurancePreparationSchema, settledSessionItems } from './final-assurance.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import { parseObservedTesterVerdict, parseObservedValidatorVerdict } from './observed-verdicts.js';
import {
  projectQualifiedRuntimeCodeAncestor,
  type QualifiedRuntimeCodeEndpoints,
} from './qualified-runtime-code-continuation.js';
import { snapshotDeclaredSources, snapshotRuntimePackageSources } from './scoped-source-snapshot.js';
import { readSessionEngineSnapshot } from './session-engine-snapshot.js';
import { createSessionActionProjector } from './session-handoff.js';
import { workflowWorkItemSchema } from './workflow-session-reservation-contract.js';
import { SHA256_HEX } from '../contracts/check-primitives.js';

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

    return { path, sha256: createHash('sha256').update(captured).digest('hex') };
  });

  return {
    files,
    digest: canonicalJsonDigest({
      preparation_path: preparationPath,
      preparation_sha256: createHash('sha256').update(bytes).digest('hex'),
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
    authorizationDigest: createHash('sha256').update(bytes).digest('hex'),
  };
}

function requireTerminalEvidence(condition: unknown, detail: string): asserts condition {
  if (!condition) throw new Error('Terminal assurance evidence: ' + detail);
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

function verifyTerminalWorkEvidence(
  input: TerminalWorkEvidenceInput,
  parent?: QualifiedRuntimeCodeEndpoints['oldRuntime'],
) {
  const {
    repositoryRoot,
    sourceRoot,
    identity,
    current: { host, journal },
  } = input;

  const work = host.work;
  const runId = work?.execution.run_id;
  requireTerminalEvidence(
    work?.lease &&
      host.workVersion &&
      host.ledgerVersion &&
      work.lifecycle.phase === 'PLAN' &&
      work.lifecycle.seal === null &&
      work.lifecycle.assurance.review_generation === 0 &&
      work.lifecycle.assurance.delivery_cycle_id === null &&
      work.execution.status === 'active' &&
      runId &&
      journal &&
      !journal.state.corrective_execution,
    'original active PLAN work and Journal are required',
  );
  const state = journal.state;
  requireTerminalEvidence(
    state.run_id === runId && state.step_id === null && state.items.length === 0,
    'Journal is not terminal',
  );
  const { observed } = settledSessionItems(state);
  requireTerminalEvidence(
    observed.length > 0 && observed.every((item) => item.observation?.status === 'reported_complete'),
    'accepted observations are missing or failed',
  );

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

  const intake = readAdmittedSessionIntakeForWork(repositoryRoot, work);
  const packageAccess = runtimePackageAccess();
  const runtimePaths = parent?.codePaths ?? runtimePackageCodePaths(config.runtime.bundle, packageAccess);

  const runtimeDigest =
    parent?.codeDigest ?? snapshotRuntimePackageSources(packageAccess, config.runtime.bundle, runtimePaths).digest;

  const schemaDigest = createHash('sha256')
    .update(
      readRuntimePackageResourceBytes(
        packageAccess,
        'schemas/agent-runtime-config.v1.schema.json',
        'current runtime schema',
      ),
    )
    .digest('hex');

  const history = host.runtimeCodeContinuations;
  const firstAdoption = history?.[0]?.request;
  const adoption = history?.at(-1)?.request;

  if (adoption) projectQualifiedRuntimeCodeAncestor(work, history);
  requireTerminalEvidence(
    canonicalJson(intake.runtime_code_paths) === canonicalJson(firstAdoption?.oldRuntimeCodePaths ?? runtimePaths) &&
      (!adoption ||
        (adoption.attempt === journal.attempt &&
          adoption.nativeSessionHandle === work.lease.thread_id &&
          adoption.leaseGeneration === work.lease.generation &&
          adoption.journalSourceScopeDigest === state.source_scope?.digest &&
          canonicalJson(adoption.currentRuntimeCodePaths) === canonicalJson(runtimePaths))) &&
      runtimeDigest === work.binding.runtime_code_digest &&
      schemaDigest === work.binding.schema_digest,
    'admitted runtime inventory or schema differs',
  );
  const workItem = workflowWorkItemSchema.parse(intake.work_item);
  requireTerminalEvidence(
    intake.native_session_handle === work.lease.thread_id &&
      workItem.id === identity.work_id &&
      work.binding.project_ids.length === 1 &&
      work.binding.project_ids[0] === workItem.project_id,
    'admitted work item or owner differs',
  );

  const selection = {
    team: work.binding.team_id,
    kind: workItem.canonical_kind,
    intent: workItem.intent,
    project: workItem.project_id,
    risk_flags: [...workItem.risk_flags],
    labels: [...workItem.labels],
  };

  const context = {
    work_id: identity.work_id,
    attempt: journal.attempt,
    scope_digest: work.binding.work_source_revision,
  };

  const actionProjector = createSessionActionProjector(
    config,
    selection,
    work.binding.workflow_id,
    work.lifecycle.risk,
  );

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

    for (const { request } of persisted.items) {
      const action = expected.find((entry) => entry.action_id === request.action_id);
      requireTerminalEvidence(
        action &&
          request.run_id === runId &&
          request.workflow_id === work.binding.workflow_id &&
          request.config_digest === configDigest &&
          request.scope_digest === context.scope_digest &&
          request.wave_index === waveIndex &&
          request.stage_id === action.stage_id &&
          request.assignment_index === action.assignment_index &&
          request.role === action.role &&
          request.corrective_execution === undefined,
        'completed request differs from configured action',
      );
    }
  }

  const engine = readSessionEngineSnapshot({
    repositoryRoot,
    config,
    selection,
    context,
    workflowId: work.binding.workflow_id,
    runId,
    lifecycleRisk: work.lifecycle.risk,
  });

  requireTerminalEvidence(
    engine?.status === 'success' &&
      engine.run_id === runId &&
      engine.step_id === null &&
      engine.requests.length === 0 &&
      canonicalJson(engine.observations) === canonicalJson(observed.map(({ observation }) => observation)),
    'persisted engine and Journal do not prove the same success',
  );

  const writers = new Set<string>();
  let validationReports = 0;
  let testReports = 0;

  for (const item of observed) {
    const { request, observation } = item;
    const stage = workflow.stages.find(({ id }) => id === request.stage_id);
    const assignment = stage?.assignments[request.assignment_index];
    const profile = assignment && config.agents.profiles[assignment.profile];
    requireTerminalEvidence(stage && profile && assignment.role === request.role && observation, 'assignment differs');

    if (profile.mutation_scope === 'repository_source' || item.host_reservation) {
      const writerId = item.host_reservation?.receipt.attempt.attempt_id;
      requireTerminalEvidence(
        writerId && !writers.has(writerId) && completedSourceJournalObservationMatches(work, item),
        'accepted writer and Host result differ',
      );
      writers.add(writerId);
    }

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

  const source = snapshotDeclaredSources(requireSafeRepositoryAccess(sourceRoot), work.lifecycle.scope.allowed_paths);
  requireTerminalEvidence(source.digest === state.source_scope?.digest, 'scoped Source differs');
  requireTerminalEvidence(
    runtimeConfigDigest(loadRuntimeConfig(repositoryRoot)) === configDigest,
    'configuration changed during inspection',
  );

  return Object.freeze({
    runId,
    journal: journal.version,
    work: host.workVersion,
    ledger: host.ledgerVersion,
    maintenanceGeneration: host.maintenanceGeneration,
    engineDigest: canonicalJsonDigest(engine),
    sourceDigest: source.digest,
    writers: writers.size,
    validationReports,
    testReports,
  });
}
