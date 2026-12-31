import {
  type CoordinationLedger,
  coordinationLedgerJson,
  type CoordinationTicket,
  sameCoordinationStrings,
  ticketReleaseId,
} from '../contracts/envelopes.js';
import type {
  HistoricalTerminalSynthesisProvenance,
  HostStateSnapshot,
  HostStateStore,
  StateVersion,
  WorkIdentity,
  WorkState,
} from '../host-state.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import type { DocumentationVerificationContext } from '../lifecycle/lifecycle-state.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { terminalReleaseId } from '../contracts/terminal-owner-release-request.js';
import type { MastraSessionLedgerSnapshot } from './persistent-session-handoff.js';
import {
  type AgentRuntimeConfig,
  type WorkflowStage,
  type AgentRoleProfile,
  loadRuntimeConfig,
  runtimeConfigDigest,
} from '../config/runtime-config.js';
import {
  configuredReadonlyAssignment,
  lifecyclePreparationObservationSchema,
  settledSessionItems,
  validateWorkSessionBindingAndReturnCorrectiveAuthority,
} from './final-assurance.js';
import type { SessionBridgeSnapshot } from './mastra-session-bridge.js';
import type { CorrectiveExecution } from './final-assurance.js';
import { parseObservedTesterVerdict, parseObservedValidatorVerdict } from './observed-verdicts.js';
import { parseObservedDeliveryProposal } from './observed-delivery.js';
import {
  readHistoricalObservedResearchLineage,
  readHistoricalObservedActivationUse,
  validateObservedResearchRecordPlan,
  validateObservedActivationUseWritePlan,
  validateActivationUse,
} from '../research-decision.js';
import { compareScopedSourceSnapshots } from './scoped-source-snapshot-comparison.js';
import { type ScopedSourceSnapshot } from './scoped-source-snapshot.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { SHA256_HEX } from '../contracts/check-primitives.js';

function requireSuspension(value: unknown, message: string): asserts value {
  if (!value) throw new Error(`local work suspension: ${message}`);
}

/** Release only this admitted work's exact lease after all observed native activity is quiescent. */
type SuspensionInput = {
  readonly store: HostStateStore;
  readonly identity: WorkIdentity;
  readonly journal: MastraSessionLedgerSnapshot;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly nativeSessionHandle: string;
  readonly userRequestPointer: string;
  readonly requestIntent: 'linked_correction' | 'next_work';
  readonly documentationContext: DocumentationVerificationContext;
  readonly config?: AgentRuntimeConfig;
  readonly expectedMaintenanceGeneration?: number;
};

type ConfiguredSuspensionInput = SuspensionInput & { readonly config: AgentRuntimeConfig };

export function suspendLocalWork(input: SuspensionInput): HostStateSnapshot {
  return suspendLocalWorkCore(input, deliverySuspensionOptions(input));
}

function deliverySuspensionOptions(input: SuspensionInput): SuspensionOptions {
  if (input.config !== undefined) {
    const configured: ConfiguredSuspensionInput = { ...input, config: input.config },
      failedDelivery = settledDeliveryFailureItem(configured);

    if (failedDelivery !== null) {
      const current = input.store.readWorkSessionSnapshot(input.identity, input.journal.state.attempt),
        { work, ledger } = current.host;

      const expiresAt = ledger?.tickets.find((ticket) => ticket.ticket_id === work?.lease?.ticket_id)?.expires_at;
      const expired = isStringValue(expiresAt) && Date.parse(expiresAt) <= Date.now();

      if (expired) {
        requireSuspension(
          work &&
            ledger &&
            current.journal &&
            canonicalJsonDigest(current.journal.version) === canonicalJsonDigest(input.journal.version) &&
            canonicalJsonDigest(current.journal.state) === canonicalJsonDigest(input.journal.state) &&
            runtimeConfigDigest(configured.config) === work.binding.config_digest,
          'settled delivery failure journal, work or configuration differs',
        );
        requireSettledDeliveryFailure(configured, work, ledger, failedDelivery);
      }

      return { capturedHost: current.host, settledDeliveryFailure: expired };
    }
  }

  return {};
}

export type CompletedSourceWorkflowSuspensionInput = SuspensionInput & {
  readonly config: AgentRuntimeConfig;
  readonly expectedMaintenanceGeneration: number;
};

export type TerminalOwnerSuspensionInput = SuspensionInput & {
  readonly config: AgentRuntimeConfig;
  readonly expectedMaintenanceGeneration: number;
  readonly kind:
    | 'corrective_source_frontier'
    | 'observed_terminal_readonly'
    | 'completed_source_workflow'
    | 'ordinary_completed_writer_failed_test';
  readonly engineSnapshot?: SessionBridgeSnapshot;
  readonly ownerTicketId: string;
  readonly ownerClaimId: string;
  readonly ownerGeneration: number;
  readonly terminalIssue?: { readonly action_id: string; readonly issue_id: string };
  readonly verifiedCurrentSource?: ScopedSourceSnapshot;
};

type TerminalOwnerCoreBinding = {
  readonly kind: TerminalOwnerSuspensionInput['kind'];
  readonly requestDigest: string;
  readonly ownerTicketId: string;
  readonly ownerClaimId: string;
  readonly ownerGeneration: number;
  readonly correctiveExecution?: CorrectiveExecution;
  readonly verifiedCurrentSource?: ScopedSourceSnapshot;
};

/** Release one exact terminal owner after the public caller has reread its bound evidence. */
export function suspendTerminalOwnerWork(
  input: TerminalOwnerSuspensionInput,
  requestDigest: string,
): HostStateSnapshot {
  return releaseTerminalOwner(input, requestDigest, false);
}

/** Read-only eligibility check for the exact terminal-owner release request. */
export function inspectTerminalOwnerWork(
  input: TerminalOwnerSuspensionInput,
  requestDigest: string,
): HostStateSnapshot {
  return releaseTerminalOwner(input, requestDigest, true);
}

function readTerminalOwner(input: TerminalOwnerSuspensionInput, requestDigest: string) {
  const current = input.store.readWorkSessionSnapshot(input.identity, input.journal.state.attempt),
    work = current.host.work,
    state = input.journal.state,
    items = [...state.completed.flatMap((wave) => wave.items), ...state.items];

  requireSuspension(
    work &&
      current.journal &&
      canonicalJsonDigest(current.journal.version) === canonicalJsonDigest(input.journal.version) &&
      canonicalJsonDigest(current.journal.state) === canonicalJsonDigest(state) &&
      SHA256_HEX.test(requestDigest),
    'terminal owner journal or request binding differs',
  );
  requireSuspension(
    input.identity.project_ids.length === 1 &&
      input.documentationContext.repository_id === input.identity.repository_id &&
      input.documentationContext.project_id === input.identity.project_ids[0] &&
      input.documentationContext.work_id === input.identity.work_id &&
      work.binding.config_digest === runtimeConfigDigest(input.config),
    'terminal owner configuration or work binding differs',
  );

  return { host: current.host, work, items };
}

function requireCompletedOwner(input: TerminalOwnerSuspensionInput, work: WorkState, host: HostStateSnapshot) {
  requireCompletedSourceWorkflow(input, work);
  requireSuspension(
    !input.journal.state.corrective_execution &&
      work.execution.assignment_attempts.length > 0 &&
      work.execution.assignment_attempts.every((attempt) => attempt.status === 'completed'),
    'completed Source owner has unsettled assignment history',
  );

  if (work.lease) {
    const ticket = host.ledger?.tickets.find((entry) => entry.ticket_id === work.lease?.ticket_id);
    requireSuspension(
      ticket?.expires_at &&
        Date.parse(ticket.expires_at) <= Date.now() &&
        sameCoordinationStrings(ticket.exclusive_resources, [`execution:${input.identity.work_id}`]),
      'completed Source owner requires the exact expired execution ticket',
    );
  }
}

function releaseTerminalOwner(
  input: TerminalOwnerSuspensionInput,
  requestDigest: string,
  inspectOnly: boolean,
): HostStateSnapshot {
  const { host, work, items } = readTerminalOwner(input, requestDigest);
  let correctiveExecution: CorrectiveExecution | undefined;

  if (input.kind === 'corrective_source_frontier') {
    correctiveExecution = requireCorrectiveTerminalFrontier(input, work, items);
  } else if (input.kind === 'ordinary_completed_writer_failed_test') {
    requireOrdinaryFailedTest(input, work, host);
  } else if (input.kind === 'observed_terminal_readonly') {
    requireObservedTerminalReadonly(input, work, items);
  } else {
    requireCompletedOwner(input, work, host);
  }

  const terminalOwner: TerminalOwnerCoreBinding = {
    kind: input.kind,
    requestDigest,
    ownerTicketId: input.ownerTicketId,
    ownerClaimId: input.ownerClaimId,
    ownerGeneration: input.ownerGeneration,
  };

  if (correctiveExecution) Object.assign(terminalOwner, { correctiveExecution });

  if (input.kind === 'ordinary_completed_writer_failed_test')
    Object.assign(terminalOwner, { verifiedCurrentSource: input.verifiedCurrentSource });

  return suspendLocalWorkCore(input, {
    capturedHost: host,
    inspectOnly,
    terminalOwner,
  });
}

const failedTesterFrontier = 'ordinary failed tester frontier, configuration or Source effects differ';
const failedTesterAction = 'ordinary failed tester action or observation differs';

function requireFailedTester(input: TerminalOwnerSuspensionInput) {
  const state = input.journal.state;
  const tester = state.items[0];
  requireSuspension(
    input.journal.resume_status === 'ready_to_resume' &&
      state.step_id !== null &&
      state.items.length === 1 &&
      tester &&
      tester.issue_id &&
      tester.observation &&
      tester.observation.status === 'reported_failed' &&
      input.terminalIssue?.action_id === tester.request.action_id &&
      input.terminalIssue.issue_id === tester.issue_id,
    failedTesterFrontier,
  );

  return { tester, observation: tester.observation };
}

function requireFailedTesterSource(
  input: TerminalOwnerSuspensionInput,
  work: WorkState,
  inert: readonly SettledWorkflowItem[],
) {
  const state = input.journal.state;
  const source = input.verifiedCurrentSource;
  requireSuspension(
    !state.corrective_execution &&
      work.lifecycle.assurance.correction_count === 0 &&
      inert.length === 0 &&
      state.source_scope &&
      source &&
      runtimeConfigDigest(loadRuntimeConfig(input.documentationContext.repository_root)) ===
        work.binding.config_digest &&
      work.execution.assignment_attempts.length === 1 &&
      work.execution.assignment_attempts.every((attempt) => attempt.status === 'completed'),
    failedTesterFrontier,
  );
  compareScopedSourceSnapshots(state.source_scope, source);

  return source;
}

function requireTesterAssignment(input: TerminalOwnerSuspensionInput, work: WorkState, tester: SettledWorkflowItem) {
  const stage = input.config.workflows[work.binding.workflow_id]?.stages.find(
    (entry) => entry.id === tester.request.stage_id,
  );

  const assignment = stage?.assignments[tester.request.assignment_index],
    profile = assignment && input.config.agents.profiles[assignment.profile],
    tools = profile && input.config.agents.tool_policies[profile.tools_policy];

  requireSuspension(
    stage?.kind === 'test' &&
      stage.assignments.length === 1 &&
      assignment?.role === tester.request.role &&
      profile?.mutation_scope === 'none' &&
      tools?.source_write === false,
    failedTesterAction,
  );
}

function requireTesterEngine(input: TerminalOwnerSuspensionInput, tester: SettledWorkflowItem) {
  const state = input.journal.state,
    engine = input.engineSnapshot;

  requireSuspension(
    engine?.run_id === state.run_id &&
      engine.status === 'suspended' &&
      engine.step_id === state.step_id &&
      engine.requests.length === 1 &&
      canonicalJsonDigest(engine.requests[0]) === canonicalJsonDigest(tester.request),
    failedTesterAction,
  );

  return engine;
}

function matchesObservationIdentity(
  item: SettledWorkflowItem,
  observation: NonNullable<SettledWorkflowItem['observation']>,
) {
  return observation.action_id === item.request.action_id && observation.issue_id === item.issue_id;
}

function matchesOrdinaryObservation(
  item: SettledWorkflowItem,
  work: WorkState,
  runId: string,
): item is SettledWorkflowItem & { observation: NonNullable<SettledWorkflowItem['observation']> } {
  return (
    item.issue_id !== null &&
    item.observation !== null &&
    !item.research_activation &&
    !item.research_normalization &&
    !item.request.corrective_execution &&
    matchesWorkflowRequest(item.request, work, runId) &&
    item.request.scope_digest === work.binding.work_source_revision &&
    matchesObservationIdentity(item, item.observation)
  );
}

function matchesWorkflowRequest(request: SettledWorkflowItem['request'], work: WorkState, runId: string) {
  return (
    request.run_id === runId &&
    request.workflow_id === work.binding.workflow_id &&
    request.config_digest === work.binding.config_digest
  );
}

function requireTesterPredecessors(
  input: TerminalOwnerSuspensionInput,
  work: WorkState,
  tester: SettledWorkflowItem,
  observed: readonly SettledWorkflowItem[],
  engine: SessionBridgeSnapshot,
) {
  const predecessors = observed.filter((item) => item !== tester);
  requireSuspension(
    canonicalJsonDigest(engine.observations) === canonicalJsonDigest(predecessors.map((item) => item.observation)),
    'ordinary failed tester engine observations differ from the completed journal',
  );
  const kinds = predecessors.map((item) => completedWorkflowItemKind(input, work, item));
  requireSuspension(
    !tester.host_reservation &&
      kinds.filter((kind) => kind === 'develop').length === 1 &&
      kinds.includes('validate-code') &&
      !kinds.includes('test') &&
      !kinds.includes('deliver') &&
      predecessors.filter((item) => item.host_reservation).length === 1,
    'ordinary failed tester predecessors differ',
  );
}

function requireExpiredTesterLease(
  input: TerminalOwnerSuspensionInput,
  work: WorkState,
  host: HostStateSnapshot,
  source: ScopedSourceSnapshot,
) {
  const ticket = host.ledger?.tickets.find((entry) => entry.ticket_id === work.lease?.ticket_id);
  requireSuspension(
    ticket?.expires_at &&
      Date.parse(ticket.expires_at) <= Date.now() &&
      host.ledger?.tickets.filter((entry) => entry.work_id === input.identity.work_id && entry.status === 'active')
        .length === 1 &&
      host.ledger.claims.filter((entry) => entry.work_id === input.identity.work_id && entry.status === 'active')
        .length === 1 &&
      sameCoordinationStrings(ticket.exclusive_resources, [`execution:${input.identity.work_id}`]),
    'ordinary failed tester requires the exact expired execution ticket',
  );
  requireSuspension(
    input.store.snapshotHistoricalTaskSourceSources({
      identity: input.identity,
      threadId: input.nativeSessionHandle,
      canonicalHostRoot: input.documentationContext.repository_root,
      paths: source.entries.map((entry) => entry.path),
      attempt: input.journal.state.attempt,
    }).digest === source.digest,
    'ordinary failed tester current Source differs from inspected binding',
  );
}

function requireOrdinaryFailedTest(
  input: TerminalOwnerSuspensionInput,
  work: WorkState,
  host: HostStateSnapshot,
): void {
  const state = input.journal.state;
  const { observed, inert } = settledSessionItems(state);
  const { tester, observation } = requireFailedTester(input);
  const source = requireFailedTesterSource(input, work, inert);
  requireTesterAssignment(input, work, tester);
  const engine = requireTesterEngine(input, tester);
  requireSuspension(
    parseObservedTesterVerdict(observation).status === 'fail' &&
      observed.length > 1 &&
      observed.at(-1) === tester &&
      new Set(observed.map((item) => item.request.action_id)).size === observed.length &&
      observed.every(
        (item) =>
          matchesOrdinaryObservation(item, work, state.run_id) &&
          item.observation.output_digest === canonicalJsonDigest(item.observation.summary),
      ),
    failedTesterAction,
  );
  requireTesterPredecessors(input, work, tester, observed, engine);

  if (work.lease) requireExpiredTesterLease(input, work, host, source);
}

function requireCorrectiveAuthority(input: TerminalOwnerSuspensionInput, work: WorkState) {
  const state = input.journal.state,
    execution = state.corrective_execution;

  requireSuspension(execution, 'corrective terminal frontier has no persisted execution');

  const authority = validateWorkSessionBindingAndReturnCorrectiveAuthority(
    work,
    { attempt: state.attempt, run_id: state.run_id, corrective_execution: execution },
    input.documentationContext.repository_root,
  );

  requireSuspension(
    authority &&
      execution.base_run_id === work.execution.run_id &&
      execution.engine_run_id === state.run_id &&
      execution.correction_generation === work.lifecycle.assurance.correction_count &&
      canonicalJsonDigest(authority.stage_ids) === canonicalJsonDigest(execution.stage_ids) &&
      input.engineSnapshot?.run_id === execution.engine_run_id &&
      state.items.every((item) => item.issue_id !== null && item.observation !== null) &&
      work.execution.assignment_attempts.length > 0 &&
      work.execution.assignment_attempts.every((attempt) => attempt.status === 'completed'),
    'corrective authority, persisted frontier or Source effects are unsettled',
  );

  return { execution, engine: input.engineSnapshot };
}

function correctiveStages(input: TerminalOwnerSuspensionInput, work: WorkState, execution: CorrectiveExecution) {
  const workflow = input.config.workflows[work.binding.workflow_id],
    stages = execution.stage_ids.map((stageId) => workflow?.stages.find((stage) => stage.id === stageId));

  requireSuspension(
    workflow &&
      execution.stage_ids.length === 3 &&
      new Set(execution.stage_ids).size === 3 &&
      stages.every(Boolean) &&
      stages.filter((stage) => stage?.kind === 'develop').length === 1 &&
      stages.filter((stage) => stage?.kind === 'validate').length === 1 &&
      stages.filter((stage) => stage?.kind === 'test').length === 1,
    'corrective stage subset differs from the configured develop/validate/test frontier',
  );

  return stages;
}

function matchesCorrectiveRequest(
  request: SettledWorkflowItem['request'],
  work: WorkState,
  execution: CorrectiveExecution,
  runId: string,
  role: string,
) {
  return (
    matchesWorkflowRequest(request, work, runId) &&
    request.corrective_execution !== undefined &&
    canonicalJsonDigest(request.corrective_execution) === canonicalJsonDigest(execution) &&
    request.role === role
  );
}

function matchesCorrectiveVerdict(stage: WorkflowStage, observation: NonNullable<SettledWorkflowItem['observation']>) {
  if (stage.kind === 'validate')
    return observation.status === 'reported_complete' && parseObservedValidatorVerdict(observation).verdict === 'pass';

  return (
    stage.kind === 'test' &&
    ['reported_complete', 'reported_failed'].includes(observation.status) &&
    ((parseObservedTesterVerdict(observation).status === 'pass' && observation.status === 'reported_complete') ||
      (parseObservedTesterVerdict(observation).status === 'fail' && observation.status === 'reported_failed'))
  );
}

function matchesCorrectiveOutcome(
  stage: WorkflowStage,
  work: WorkState,
  item: SettledWorkflowItem,
  observation: NonNullable<SettledWorkflowItem['observation']>,
  profile: AgentRoleProfile | undefined,
  policy: AgentRuntimeConfig['agents']['tool_policies'][string] | undefined,
) {
  if (stage.kind === 'develop')
    return Boolean(
      profile?.mutation_scope === 'repository_source' &&
      item.host_reservation &&
      observation.status === 'reported_complete' &&
      completedSourceJournalObservationMatches(work, item),
    );

  if (item.host_reservation || profile?.mutation_scope !== 'none' || policy?.source_write !== false) return false;

  return matchesCorrectiveVerdict(stage, observation);
}

function requireCorrectiveAssignments(
  input: TerminalOwnerSuspensionInput,
  work: WorkState,
  execution: CorrectiveExecution,
  stages: readonly (WorkflowStage | undefined)[],
  items: readonly SettledWorkflowItem[],
) {
  const state = input.journal.state;

  const expected = stages.flatMap((stage) =>
    stage!.assignments.map((assignment, assignmentIndex) => ({ stage: stage!, assignment, assignmentIndex })),
  );

  requireSuspension(
    items.length === expected.length &&
      expected.every(({ stage, assignment, assignmentIndex }) => {
        const matches = items.filter(
          (item) => item.request.stage_id === stage.id && item.request.assignment_index === assignmentIndex,
        );

        if (matches.length !== 1) return false;

        const item = matches[0]!,
          request = item.request,
          profile = input.config.agents.profiles[assignment.profile],
          policy = profile && input.config.agents.tool_policies[profile.tools_policy],
          observation = item.observation;

        if (
          !matchesCorrectiveRequest(request, work, execution, state.run_id, assignment.role) ||
          !item.issue_id ||
          !observation ||
          !matchesObservationIdentity(item, observation) ||
          item.research_activation ||
          item.research_normalization
        )
          return false;

        return matchesCorrectiveOutcome(stage, work, item, observation, profile, policy);
      }),
    'corrective Source assignments or typed Code/test outcomes differ',
  );
}

function matchesCorrectiveEngine(
  engine: SessionBridgeSnapshot,
  tester: SettledWorkflowItem,
  observation: NonNullable<SettledWorkflowItem['observation']>,
  observations: readonly SettledWorkflowItem['observation'][],
) {
  return engine.status === 'success'
    ? engine.step_id === null &&
        engine.requests.length === 0 &&
        observation.status === 'reported_complete' &&
        canonicalJsonDigest(engine.observations) === canonicalJsonDigest(observations)
    : engine.status === 'suspended' &&
        engine.step_id !== null &&
        engine.requests.length === 1 &&
        observation.status === 'reported_failed' &&
        canonicalJsonDigest(engine.requests[0]) === canonicalJsonDigest(tester.request) &&
        canonicalJsonDigest(engine.observations) ===
          canonicalJsonDigest(observations.filter((entry) => entry !== observation));
}

function requireCorrectiveTerminalFrontier(
  input: TerminalOwnerSuspensionInput,
  work: WorkState,
  items: readonly SettledWorkflowItem[],
): CorrectiveExecution {
  const { execution, engine } = requireCorrectiveAuthority(input, work);
  const stages = correctiveStages(input, work, execution);
  requireCorrectiveAssignments(input, work, execution, stages, items);
  const tester = items.find((item) => stages.find((stage) => stage?.kind === 'test')?.id === item.request.stage_id);
  requireSuspension(tester?.observation, 'corrective terminal tester observation is missing');
  const observations = items.map((item) => item.observation);
  requireSuspension(
    matchesCorrectiveEngine(engine, tester, tester.observation, observations),
    'corrective engine requests or observations differ from the terminal journal',
  );

  return execution;
}

function requireObservedTerminalReadonly(
  input: TerminalOwnerSuspensionInput,
  work: WorkState,
  items: readonly SettledWorkflowItem[],
): void {
  const state = input.journal.state,
    pending = items.filter((item) => item.issue_id !== null && item.observation === null);

  requireSuspension(
    !state.corrective_execution &&
      input.journal.resume_status === 'issued_outcome_uncertain' &&
      pending.length === 1 &&
      input.terminalIssue?.action_id === pending[0]!.request.action_id &&
      input.terminalIssue.issue_id === pending[0]!.issue_id &&
      items.every(
        (item) =>
          !item.host_reservation &&
          !item.research_activation &&
          !item.research_normalization &&
          item.issue_id !== null &&
          (item === pending[0]
            ? item.observation === null
            : item.observation?.status === 'reported_complete' &&
              configuredReadonlyAssignment(input.config, item.request)),
      ) &&
      configuredReadonlyAssignment(input.config, pending[0]!.request) &&
      work.execution.assignment_attempts.length === 0,
    'observed terminal readonly issue differs or retains a writer effect',
  );
}

/** Dispose only exact settled execution ownership; task acceptance remains unchanged. */
export function suspendCompletedSourceWorkflowWork(input: CompletedSourceWorkflowSuspensionInput): HostStateSnapshot {
  const current = input.store.readWorkSessionSnapshot(input.identity, input.journal.state.attempt);
  requireSuspension(current.host.work && current.journal, 'completed Source workflow is not persisted');
  requireSuspension(
    canonicalJsonDigest(current.journal.version) === canonicalJsonDigest(input.journal.version) &&
      canonicalJsonDigest(current.journal.state) === canonicalJsonDigest(input.journal.state) &&
      runtimeConfigDigest(input.config) === current.host.work.binding.config_digest &&
      runtimeConfigDigest(loadRuntimeConfig(input.documentationContext.repository_root)) ===
        current.host.work.binding.config_digest,
    'completed Source workflow journal or configuration differs',
  );
  requireCompletedSourceWorkflow(input, current.host.work);

  return suspendLocalWorkCore(input, { capturedHost: current.host, settledWriter: true });
}

/** The one current issued delivery whose persisted terminal report is a decline, if any. */
function settledDeliveryFailureItem(input: ConfiguredSuspensionInput): SettledWorkflowItem | null {
  const state = input.journal.state;

  if (state.step_id === null) return null;

  const deliveries = state.items.filter((item) => {
    const stage = input.config.workflows[item.request.workflow_id]?.stages.find(
      (entry) => entry.id === item.request.stage_id,
    );

    return (
      stage?.kind === 'deliver' &&
      item.request.run_id === state.run_id &&
      item.issue_id !== null &&
      item.observation?.status === 'reported_failed'
    );
  });

  return deliveries.length === 1 ? deliveries[0]! : null;
}

const deliveryJournalMismatch = 'settled delivery failure journal, scope or lifecycle is not frozen terminal';
const deliveryMismatch = 'settled delivery failure is not the exact persisted declined delivery';
const deliveryLeaseMismatch = 'settled delivery failure owner is not the exact expired ticket and claim';

function requireDeliveryJournal(input: ConfiguredSuspensionInput, work: WorkState, delivery: SettledWorkflowItem) {
  const state = input.journal.state,
    { observed, inert } = settledSessionItems(state);

  requireSuspension(
    input.journal.resume_status === 'blocked' &&
      state.step_id !== null &&
      state.items.includes(delivery) &&
      inert.length === 0 &&
      observed.length > 0 &&
      observed.at(-1) === delivery &&
      new Set(observed.map((item) => item.request.action_id)).size === observed.length &&
      observed.every((item) => matchesOrdinaryObservation(item, work, state.run_id)),
    deliveryJournalMismatch,
  );

  return observed;
}

function requireDeliveryLifecycle(input: ConfiguredSuspensionInput, work: WorkState) {
  const state = input.journal.state;
  requireSuspension(
    !state.corrective_execution &&
      state.source_scope !== undefined &&
      state.source_scope !== null &&
      state.source_scope.digest !== work.binding.work_source_revision &&
      work.lifecycle.seal === null &&
      work.lifecycle.assurance.review_generation === 0 &&
      work.lifecycle.assurance.delivery_cycle_id === null &&
      work.execution.assignment_attempts.length > 0 &&
      work.execution.assignment_attempts.every((attempt) => attempt.status === 'completed'),
    deliveryJournalMismatch,
  );
}

function requireDeliveryPredecessors(
  input: ConfiguredSuspensionInput,
  work: WorkState,
  delivery: SettledWorkflowItem,
  observed: readonly SettledWorkflowItem[],
) {
  const kinds = observed.map((item) => (item === delivery ? 'deliver' : completedWorkflowItemKind(input, work, item)));
  const writers = observed.filter((item) => item.host_reservation);
  requireSuspension(
    kinds.filter((kind) => kind === 'deliver').length === 1 &&
      kinds.includes('develop') &&
      kinds.includes('validate-code') &&
      kinds.includes('test') &&
      writers.length === 1 &&
      kinds[observed.indexOf(writers[0]!)] === 'develop',
    'settled delivery failure lacks its unique declined delivery and accepted writer/test predecessors',
  );
}

function requireDeclinedDelivery(input: ConfiguredSuspensionInput, delivery: SettledWorkflowItem) {
  const request = delivery.request,
    observation = delivery.observation,
    stage = input.config.workflows[request.workflow_id]?.stages.find((entry) => entry.id === request.stage_id),
    assignment = stage?.assignments[request.assignment_index],
    profile = assignment && input.config.agents.profiles[assignment.profile];

  requireSuspension(
    stage?.kind === 'deliver' &&
      assignment?.role === request.role &&
      profile?.mutation_scope === 'none' &&
      input.config.agents.tool_policies[profile.tools_policy]?.source_write === false,
    deliveryMismatch,
  );
  requireSuspension(
    !delivery.host_reservation &&
      delivery.issue_id !== null &&
      observation !== null &&
      observation.status === 'reported_failed' &&
      matchesObservationIdentity(delivery, observation) &&
      observation.output_digest === canonicalJsonDigest(observation.summary),
    deliveryMismatch,
  );
}

function requireDeliveryTicket(
  input: ConfiguredSuspensionInput,
  work: WorkState,
  lease: NonNullable<WorkState['lease']>,
  ticket: CoordinationTicket | undefined,
): asserts ticket is CoordinationTicket {
  requireSuspension(
    ticket?.status === 'active' &&
      ticket.thread_id === input.nativeSessionHandle &&
      ticket.work_id === input.identity.work_id &&
      ticket.generation === lease.generation &&
      ticket.repository_id === input.identity.repository_id &&
      sameCoordinationStrings(ticket.project_ids, input.identity.project_ids) &&
      ticket.integrations_digest === input.identity.integrations_digest &&
      ticket.source_revision === work.binding.work_source_revision &&
      ticket.expires_at !== null &&
      Date.parse(ticket.expires_at) <= Date.now(),
    deliveryLeaseMismatch,
  );
}

function requireDeliveryLease(input: ConfiguredSuspensionInput, work: WorkState, ledger: CoordinationLedger) {
  const lease = work.lease;
  requireSuspension(lease !== null, 'settled delivery failure has no owner lease');

  const ticket = ledger.tickets.find((entry) => entry.ticket_id === lease.ticket_id),
    claims = ledger.claims.filter((entry) => entry.ticket_id === lease.ticket_id && entry.status === 'active'),
    resources = [...(ticket?.exclusive_resources ?? [])].sort();

  requireDeliveryTicket(input, work, lease, ticket);
  requireSuspension(
    claims.length === 1 &&
      claims[0]!.thread_id === input.nativeSessionHandle &&
      claims[0]!.work_id === input.identity.work_id &&
      claims[0]!.generation === lease.generation &&
      claims[0]!.lease_expires_at === ticket.expires_at &&
      Date.parse(claims[0]!.lease_expires_at) <= Date.now() &&
      sameCoordinationStrings([...claims[0]!.resources].sort(), resources) &&
      !ledger.claims.some(
        (other) =>
          other.ticket_id !== lease.ticket_id &&
          other.status === 'active' &&
          other.resources.some((resource) => resources.includes(resource)),
      ),
    deliveryLeaseMismatch,
  );
}

/** Release only the expired owner of a settled workflow whose exact configured delivery declined.
 * This grants no lease renewal, delivery instruction, source right or task acceptance.
 */
function requireSettledDeliveryFailure(
  input: ConfiguredSuspensionInput,
  work: WorkState,
  ledger: CoordinationLedger,
  delivery: SettledWorkflowItem,
): void {
  const observed = requireDeliveryJournal(input, work, delivery);
  requireDeliveryLifecycle(input, work);
  requireDeliveryPredecessors(input, work, delivery, observed);
  requireDeclinedDelivery(input, delivery);
  requireDeliveryLease(input, work, ledger);
}

type SettledWorkflowItem = MastraSessionLedgerSnapshot['state']['items'][number];

function requireCompletedSourceWorkflow(input: CompletedSourceWorkflowSuspensionInput, work: WorkState): void {
  const state = input.journal.state,
    { observed, inert } = settledSessionItems(state);

  requireSuspension(
    input.journal.resume_status === 'complete' &&
      state.step_id === null &&
      state.items.length === 0 &&
      inert.length === 0,
    'Source workflow is not terminal',
  );
  requireSuspension(
    observed.length > 0 && new Set(observed.map((item) => item.request.action_id)).size === observed.length,
    'Source workflow actions are missing or duplicated',
  );
  const kinds = observed.map((item) => completedWorkflowItemKind(input, work, item));
  requireSuspension(
    kinds.includes('develop') &&
      kinds.includes('validate-code') &&
      kinds.includes('test') &&
      kinds.at(-1) === 'deliver',
    'Source workflow lacks completed Code/test/delivery stages',
  );
}

function completedWorkflowAssignment(input: ConfiguredSuspensionInput, work: WorkState, item: SettledWorkflowItem) {
  const request = item.request;
  requireSuspension(
    request.run_id === input.journal.state.run_id &&
      request.workflow_id === work.binding.workflow_id &&
      request.config_digest === work.binding.config_digest &&
      item.observation?.status === 'reported_complete',
    'Source workflow has foreign, failed or UNKNOWN activity',
  );
  const stage = input.config.workflows[request.workflow_id]?.stages.find((entry) => entry.id === request.stage_id);

  const assignment = stage?.assignments[request.assignment_index],
    profile = assignment && input.config.agents.profiles[assignment.profile];

  requireSuspension(
    stage && assignment?.role === request.role && profile && !item.research_activation && !item.research_normalization,
    'Source workflow assignment differs',
  );

  return { stage, profile };
}

function completedWorkflowItemKind(
  input: ConfiguredSuspensionInput,
  work: WorkState,
  item: SettledWorkflowItem,
): string {
  const { stage, profile } = completedWorkflowAssignment(input, work, item);

  if (item.host_reservation) {
    requireSuspension(
      stage.kind === 'develop' &&
        profile.mutation_scope === 'repository_source' &&
        completedSourceJournalObservationMatches(work, item),
      'Source result lacks its accepted Host reservation',
    );

    return 'develop';
  }

  requireSuspension(
    profile.mutation_scope === 'none' &&
      input.config.agents.tool_policies[profile.tools_policy]?.source_write === false,
    'completed workflow action is not configured readonly',
  );

  return completedReadonlyWorkflowKind(input.config, stage, item);
}

function completedReadonlyWorkflowKind(
  config: AgentRuntimeConfig,
  stage: AgentRuntimeConfig['workflows'][string]['stages'][number],
  item: SettledWorkflowItem,
): string {
  const observation = item.observation;
  requireSuspension(observation, 'completed workflow observation is missing');

  if (stage.kind === 'test') {
    requireSuspension(parseObservedTesterVerdict(observation).status === 'pass', 'completed workflow tester failed');

    return 'test';
  }

  if (stage.kind === 'deliver') {
    parseObservedDeliveryProposal(observation);

    return 'deliver';
  }

  requireSuspension(
    configuredReadonlyAssignment(config, item.request, 'settled-validation'),
    'completed workflow readonly policy differs',
  );

  if (stage.kind === 'validate' && stage.produces.includes('ValidationReceipt/v1')) {
    requireSuspension(
      parseObservedValidatorVerdict(observation).verdict === 'pass',
      'completed workflow validator failed',
    );

    return 'validate-code';
  }

  if (stage.kind === 'validate' && stage.produces.includes('LifecyclePreparationObservation/v1')) {
    const preparation = lifecyclePreparationObservationSchema.parse(JSON.parse(observation.summary));
    requireSuspension(
      preparation.status === 'pass' && preparation.gaps.length === 0,
      'completed workflow prewrite remains GAP',
    );
  }

  return stage.kind;
}

/** Close a completed readonly owner's exact lease, including an expired one.
 * This grants no lease, fencing generation, source rights or task acceptance.
 * The admitted capture entrypoint validates original configured readonly rights.
 */
export function suspendCompletedReadOnlyWork(input: SuspensionInput): HostStateSnapshot {
  requireCompletedReadonly(input);

  return suspendLocalWorkCore(input, { completedReadonly: true });
}

function requireCompletedReadonly(input: SuspensionInput): void {
  // Trusted older callers already validate configured rights and omit config.
  const issues = input.config
    ? settledSessionItems(input.journal.state).observed
    : [...input.journal.state.completed.flatMap((step) => step.items), ...input.journal.state.items];

  requireSuspension(
    issues.length > 0 &&
      issues.every(
        (item) =>
          item.issue_id !== null &&
          item.observation?.status === 'reported_complete' &&
          matchesObservationIdentity(item, item.observation) &&
          !item.host_reservation &&
          !item.research_activation &&
          !item.research_normalization &&
          (!input.config || configuredReadonlyAssignment(input.config, item.request, 'completed-readonly')),
      ),
    'completed readonly owner still has unobserved, failed or reserved activity',
  );
}

type HistoricalSuspensionInput = SuspensionInput & {
  readonly config: AgentRuntimeConfig;
  readonly predicate:
    | 'completed_readonly'
    | 'unknown_readonly'
    | 'settled_writer_failed_validators'
    | 'unissued_prepared'
    | 'settled_research'
    | 'readonly_bookkeeping'
    | 'terminal_synthesis_unaccepted';
  readonly expectedMaintenanceGeneration: number;
  readonly preimage?: ScopedSourceSnapshot | undefined;
  readonly capture?: {
    readonly actionId: string;
    readonly issueId: string;
    readonly bodyBytes: Uint8Array;
    readonly provenance: HistoricalTerminalSynthesisProvenance;
  };
};

type HistoricalTerminalSynthesisCaptureInput = HistoricalSuspensionInput & {
  readonly predicate: 'terminal_synthesis_unaccepted';
  readonly capture: NonNullable<HistoricalSuspensionInput['capture']>;
};

function matchesResearchBinding(
  input: HistoricalSuspensionInput,
  work: WorkState,
  item: SettledWorkflowItem,
  binding: ReturnType<typeof validateObservedActivationUseWritePlan>['binding'],
) {
  const state = input.journal.state;

  return (
    binding.work_id === work.binding.lifecycle_work_id &&
    binding.attempt === state.attempt &&
    binding.run_id === state.run_id &&
    binding.action_id === item.request.action_id &&
    binding.issue_id === item.issue_id &&
    binding.config_digest === work.binding.config_digest &&
    binding.scope_digest === state.source_scope?.digest &&
    binding.source_scope_digest === state.source_scope?.digest &&
    binding.source_revision === work.binding.work_source_revision &&
    binding.scope_id === work.binding.scope_id
  );
}

function matchesResearchLease(
  input: HistoricalSuspensionInput,
  work: WorkState,
  ledger: HostStateSnapshot['ledger'],
  binding: ReturnType<typeof validateObservedActivationUseWritePlan>['binding'],
) {
  const ticket = ledger?.tickets.find((entry) => entry.ticket_id === binding.lease_ticket_id);

  return (
    ticket?.work_id === work.binding.lifecycle_work_id &&
    ticket.thread_id === input.nativeSessionHandle &&
    binding.lease_thread_id === input.nativeSessionHandle &&
    binding.lease_generation === ticket.generation &&
    ticket.repository_id === input.identity.repository_id &&
    sameCoordinationStrings(ticket.project_ids, input.identity.project_ids) &&
    ticket.integrations_digest === input.identity.integrations_digest
  );
}

function requireBookkeepingActivation(
  input: HistoricalSuspensionInput,
  work: WorkState,
  item: SettledWorkflowItem,
  ledger: HostStateSnapshot['ledger'],
) {
  if (!item.research_activation) return;
  const activation = validateObservedActivationUseWritePlan(item.research_activation.plan);
  requireSuspension(
    matchesResearchBinding(input, work, item, activation.binding) &&
      matchesResearchLease(input, work, ledger, activation.binding),
    'readonly bookkeeping original activation binding differs',
  );
  readHistoricalObservedActivationUse({
    root: input.documentationContext.repository_root,
    feature: input.config.research_decision,
    plan: activation,
    use: item.research_activation.use,
  });
}

function requireBookkeepingNormalization(
  input: HistoricalSuspensionInput,
  work: WorkState,
  item: SettledWorkflowItem,
  stage: WorkflowStage,
) {
  if (!item.research_normalization) return;
  requireSuspension(
    item.research_activation && item.observation?.status === 'reported_complete',
    'readonly bookkeeping normalization lacks activation or completion',
  );

  const plan = validateObservedResearchRecordPlan(item.research_normalization),
    schema = plan.schema === 'ObservedSynthesisRecordPlan/v1' ? 'ResearchSynthesis/v1' : 'ResearchResult/v1';

  requireSuspension(
    canonicalJsonDigest(plan.binding) === canonicalJsonDigest(item.research_activation.plan.binding) &&
      plan.observation_digest === canonicalJsonDigest(item.observation) &&
      stage.produces.includes(schema) &&
      work.artifacts
        .filter((artifact) => artifact.path === plan.record_path)
        .every(
          (artifact) =>
            artifact.schema === schema &&
            artifact.sha256 === plan.record_sha256 &&
            artifact.stage_id === item.request.stage_id,
        ),
    'readonly bookkeeping normalized artifact differs',
  );
  readHistoricalObservedResearchLineage({
    root: input.documentationContext.repository_root,
    feature: input.config.research_decision,
    plan,
    activation_plan: item.research_activation.plan,
    activation_use: item.research_activation.use,
  });
}

function requireBookkeepingIssue(
  input: HistoricalSuspensionInput,
  item: SettledWorkflowItem,
  stage: WorkflowStage,
  terminalSynthesisTarget?: HistoricalSuspensionInput['capture'],
) {
  if (item.observation === null) {
    const profile = input.config.agents.profiles[stage.assignments[item.request.assignment_index]!.profile]!;

    const exactTerminalTarget =
      terminalSynthesisTarget !== undefined &&
      terminalSynthesisTarget.actionId === item.request.action_id &&
      terminalSynthesisTarget.issueId === item.issue_id;

    requireSuspension(
      (exactTerminalTarget || input.config.agents.egress_policies[profile.egress_policy]!.allowed_hosts.length === 0) &&
        !item.research_normalization,
      'readonly bookkeeping pending issue has egress or normalization',
    );
  } else
    requireSuspension(
      matchesObservationIdentity(item, item.observation) &&
        ['reported_complete', 'reported_failed'].includes(item.observation.status),
      'readonly bookkeeping observation is not terminal',
    );
}

function requireBookkeepingAssignment(input: HistoricalSuspensionInput, work: WorkState, item: SettledWorkflowItem) {
  const state = input.journal.state;
  requireSuspension(
    !item.host_reservation &&
      item.request.run_id === state.run_id &&
      item.request.workflow_id === work.binding.workflow_id &&
      item.request.config_digest === work.binding.config_digest &&
      item.request.scope_digest === state.source_scope?.digest &&
      configuredReadonlyAssignment(input.config, item.request),
    'readonly bookkeeping assignment or original scope differs',
  );
}

function requireBookkeepingItem(
  input: HistoricalSuspensionInput,
  work: WorkState,
  item: SettledWorkflowItem,
  ledger: HostStateSnapshot['ledger'],
  terminalSynthesisTarget?: HistoricalSuspensionInput['capture'],
) {
  requireBookkeepingAssignment(input, work, item);

  if (item.issue_id === null) {
    requireSuspension(
      item.observation === null && !item.research_activation && !item.research_normalization,
      'readonly bookkeeping successor is not inert',
    );

    return;
  }

  const stage = input.config.workflows[item.request.workflow_id]!.stages.find(
    (stage) => stage.id === item.request.stage_id,
  )!;

  requireBookkeepingIssue(input, item, stage, terminalSynthesisTarget);
  requireBookkeepingActivation(input, work, item, ledger);
  requireBookkeepingNormalization(input, work, item, stage);
}

function requireReadonlyBookkeeping(
  input: HistoricalSuspensionInput,
  host: HostStateSnapshot,
  terminalSynthesisTarget?: HistoricalSuspensionInput['capture'],
): void {
  const work = host.work,
    ledger = host.ledger,
    state = input.journal.state;

  requireSuspension(
    work && ledger && state.source_scope && work.execution.assignment_attempts.length === 0,
    'readonly bookkeeping has writer history or missing scope',
  );
  const items = [...state.completed.flatMap((wave) => wave.items), ...state.items];
  requireSuspension(
    items.some((item) => item.research_activation) &&
      items.filter((item) => item.issue_id !== null && item.observation === null).length <= 1,
    'readonly bookkeeping requires committed activation and at most one pending issue',
  );

  for (const item of items) requireBookkeepingItem(input, work, item, ledger, terminalSynthesisTarget);
}

function matchesSynthesisCapture(
  target: SettledWorkflowItem,
  capture: HistoricalTerminalSynthesisCaptureInput['capture'],
  stage: WorkflowStage | undefined,
) {
  return (
    target.request.action_id === capture.actionId &&
    target.issue_id === capture.issueId &&
    target.request.stage_id === 'synthesize_task' &&
    stage?.kind === 'synthesize' &&
    stage.produces.includes('ResearchSynthesis/v1') &&
    target.research_activation &&
    !target.research_normalization &&
    !target.host_reservation
  );
}

function requireSynthesisCandidate(input: HistoricalSuspensionInput, work: WorkState) {
  const state = input.journal.state;
  const capture = input.capture;
  requireSuspension(capture, 'historical terminal synthesis capture is missing');

  const items = [...state.items, ...state.completed.flatMap((wave) => wave.items)],
    pending = items.filter((item) => item.issue_id !== null && item.observation === null),
    target = pending[0],
    stage =
      target &&
      input.config.workflows[target.request.workflow_id]?.stages.find((entry) => entry.id === target.request.stage_id);

  requireSuspension(
    pending.length === 1 &&
      target &&
      matchesSynthesisCapture(target, capture, stage) &&
      state.source_scope?.digest === work.binding.work_source_revision &&
      items
        .filter((item) => item !== target)
        .every((item) => item.issue_id !== null && item.observation?.status === 'reported_complete') &&
      work.execution.assignment_attempts.length === 0,
    'historical synthesis candidate is not one known-terminal unaccepted readonly action',
  );

  return capture;
}

function matchesOriginalWriterItem(item: SettledWorkflowItem, work: WorkState) {
  return (
    !item.research_activation &&
    !item.research_normalization &&
    item.request.run_id === work.execution.run_id &&
    item.request.workflow_id === work.binding.workflow_id &&
    item.request.config_digest === work.binding.config_digest &&
    item.request.scope_digest === work.binding.work_source_revision &&
    !item.request.corrective_execution &&
    !!item.observation &&
    matchesObservationIdentity(item, item.observation)
  );
}

function matchesWriterPreparation(input: HistoricalSuspensionInput, prep: SettledWorkflowItem) {
  return (
    prep.request.role === 'research-synthesizer' &&
    prep.request.assignment_index === 0 &&
    prep.request.wave_index === 0 &&
    prep.observation?.status === 'reported_complete' &&
    !prep.host_reservation &&
    configuredReadonlyAssignment(input.config, prep.request)
  );
}

function matchesFailedValidators(input: HistoricalSuspensionInput, validators: readonly SettledWorkflowItem[]) {
  return (
    canonicalJsonDigest(validators.map((item) => item.request.role).sort()) ===
      canonicalJsonDigest(['correctness-validator', 'requirements-validator']) &&
    validators.every(
      (item) =>
        item.request.wave_index === 2 &&
        !item.host_reservation &&
        item.observation?.status === 'reported_failed' &&
        configuredReadonlyAssignment(input.config, item.request, 'settled-validation') &&
        parseObservedValidatorVerdict(item.observation).verdict === 'fail',
    ) &&
    new Set(validators.map((item) => item.request.assignment_index)).size === 2
  );
}

function historicalWriterItems(input: HistoricalSuspensionInput, work: WorkState) {
  const state = input.journal.state;
  const { observed, inert } = settledSessionItems(state);
  const preparation = observed.filter((item) => item.request.stage_id === 'synthesize_task');
  const writers = observed.filter((item) => item.host_reservation);
  const validators = observed.filter((item) => item.request.stage_id === 'validate_focused');
  requireSuspension(
    observed.length === 4 &&
      inert.length === 0 &&
      preparation.length === 1 &&
      writers.length === 1 &&
      validators.length === 2 &&
      work.execution.assignment_attempts.length === 1 &&
      observed.every((item) => matchesOriginalWriterItem(item, work)),
    'historical writer requires exact four settled original actions',
  );

  return { prep: preparation[0]!, writer: writers[0]!, validators };
}

function settledHistoricalWriter(input: HistoricalSuspensionInput, work: WorkState) {
  const { prep, writer, validators } = historicalWriterItems(input, work);

  requireSuspension(
    matchesWriterPreparation(input, prep) &&
      writer.request.stage_id === 'develop_task' &&
      writer.request.wave_index === 1 &&
      writer.request.assignment_index === 0 &&
      completedSourceJournalObservationMatches(work, writer) &&
      matchesFailedValidators(input, validators),
    'historical writer preparation, completed result or terminal validators differ',
  );

  return writer;
}

function requireWriterTransition(input: HistoricalSuspensionInput, work: WorkState) {
  const state = input.journal.state;
  requireSuspension(input.preimage && state.source_scope, 'historical writer requires full original preimage');
  const writer = settledHistoricalWriter(input, work);
  requireSuspension(input.preimage.digest === work.binding.work_source_revision, 'historical preimage binding differs');
  requireSuspension(
    canonicalJsonDigest(input.preimage.entries.map((entry) => entry.path)) ===
      canonicalJsonDigest([...work.lifecycle.scope.fingerprint_paths].sort()),
    'historical preimage domain differs from admitted scope',
  );
  const changed = compareScopedSourceSnapshots(input.preimage, state.source_scope).map((entry) => entry.path);
  const changedDigest = canonicalJsonDigest(changed);
  requireSuspension(
    changed.length === 4 &&
      changedDigest === canonicalJsonDigest([...work.binding.implementation_paths].sort()) &&
      changedDigest === canonicalJsonDigest([...(writer.observation?.changed_paths ?? [])].sort()) &&
      compareScopedSourceSnapshots(
        state.source_scope,
        input.store.snapshotHistoricalTaskSourceSources({
          identity: input.identity,
          threadId: input.nativeSessionHandle,
          canonicalHostRoot: input.documentationContext.repository_root,
          paths: state.source_scope.entries.map((entry) => entry.path),
          attempt: state.attempt,
        }),
      ).length === 0,
    'historical full preimage/postimage/current transition differs',
  );
}

function inertHistoricalItem(item: SettledWorkflowItem) {
  return (
    item.issue_id === null &&
    item.observation === null &&
    !item.host_reservation &&
    !item.research_activation &&
    !item.research_normalization
  );
}

function settledResearchEvidence(input: HistoricalSuspensionInput, item: SettledWorkflowItem) {
  requireSuspension(
    item.issue_id !== null &&
      item.observation?.status === 'reported_complete' &&
      matchesObservationIdentity(item, item.observation) &&
      !item.host_reservation &&
      item.research_activation &&
      item.research_normalization &&
      configuredReadonlyAssignment(input.config, item.request),
    'settled research observation is not normalized readonly activity',
  );

  const plan = validateObservedResearchRecordPlan(item.research_normalization),
    activation = validateObservedActivationUseWritePlan(item.research_activation.plan),
    use = validateActivationUse(item.research_activation.use);

  return { plan, activation, use };
}

function requireSettledResearchItem(
  input: HistoricalSuspensionInput,
  work: WorkState,
  ledger: HostStateSnapshot['ledger'],
  item: SettledWorkflowItem,
) {
  const { plan, activation, use } = settledResearchEvidence(input, item);
  const binding = plan.binding;

  const stage = input.config.workflows[work.binding.workflow_id]?.stages.find(
    (stage) => stage.id === item.request.stage_id,
  );

  const schema = stage?.produces.includes('ResearchSynthesis/v1') ? 'ResearchSynthesis/v1' : 'ResearchResult/v1';
  requireSuspension(
    stage?.produces.includes(schema) &&
      matchesResearchBinding(input, work, item, binding) &&
      matchesResearchLease(input, work, ledger, binding) &&
      plan.observation_digest === canonicalJsonDigest(item.observation) &&
      work.artifacts.some(
        (artifact) =>
          artifact.schema === schema &&
          artifact.path === plan.record_path &&
          artifact.sha256 === plan.record_sha256 &&
          artifact.stage_id === item.request.stage_id,
      ),
    'settled research artifact or original binding differs',
  );

  const result = readHistoricalObservedResearchLineage({
    root: input.documentationContext.repository_root,
    feature: input.config.research_decision,
    plan,
    activation_plan: activation,
    activation_use: use,
  });

  requireResearchRecordScope(result, schema, binding);
}

function requireResearchRecordScope(
  result: ReturnType<typeof readHistoricalObservedResearchLineage>,
  schema: string,
  binding: ReturnType<typeof validateObservedActivationUseWritePlan>['binding'],
) {
  requireSuspension(
    result.schema === schema &&
      result.work_item_id === binding.work_id &&
      result.scope_id === binding.scope_id &&
      result.source_revision === binding.source_revision,
    'settled research record scope differs',
  );
}

function researchLeaseHistory(input: HistoricalSuspensionInput, work: WorkState, host: HostStateSnapshot) {
  if (work.execution.status !== 'suspended' || work.lease !== null || !host.workVersion) return host.ledger;
  const { state, version } = input.journal;

  const archive = input.store.readPausedReleaseArchive({
    identity: { ...input.identity, project_ids: [...input.identity.project_ids] },
    attempt: state.attempt,
    run_id: state.run_id,
    work_version: host.workVersion,
    journal_version: version,
  });

  return archive?.ledger ?? host.ledger;
}

function requireSettledResearch(input: HistoricalSuspensionInput, work: WorkState, host: HostStateSnapshot) {
  const state = input.journal.state;
  const { observed, inert } = settledSessionItems(state);
  requireSuspension(
    observed.length > 0 && work.execution.assignment_attempts.length === 0 && inert.every(inertHistoricalItem),
    'settled research has issued or reserved successor activity',
  );

  const history = researchLeaseHistory(input, work, host);

  for (const item of observed) requireSettledResearchItem(input, work, history, item);
}

function inspectBookkeeping(
  input: HistoricalSuspensionInput,
  work: WorkState,
  host: HostStateSnapshot,
  inspectOnly: boolean,
) {
  const state = input.journal.state;

  const archive =
    inspectOnly && work.execution.status === 'suspended' && work.lease === null && host.workVersion
      ? input.store.readReadonlyBookkeepingArchive({
          identity: { ...input.identity, project_ids: [...input.identity.project_ids] },
          attempt: state.attempt,
          run_id: state.run_id,
          work_version: host.workVersion,
          journal_version: input.journal.version,
        })
      : undefined;

  requireReadonlyBookkeeping(input, archive ? { ...host, ledger: archive.ledger } : host);

  return archive?.ledger;
}

function requireUnissuedOwner(input: HistoricalSuspensionInput, work: WorkState) {
  const state = input.journal.state;
  requireSuspension(
    input.journal.resume_status === 'ready' &&
      state.completed.length === 0 &&
      state.step_id !== null &&
      state.items.length > 0 &&
      work.execution.assignment_attempts.length === 0 &&
      state.items.every(inertHistoricalItem),
    'historical unissued owner has issued or reserved activity',
  );
}

function requireReadonlyPredicate(input: HistoricalSuspensionInput, work: WorkState, host: HostStateSnapshot) {
  const state = input.journal.state;

  if (input.predicate === 'settled_research') return requireSettledResearch(input, work, host);

  if (input.predicate === 'unissued_prepared') return requireUnissuedOwner(input, work);

  if (input.predicate === 'completed_readonly') return requireCompletedReadonly(input);

  if (input.predicate === 'terminal_synthesis_unaccepted') {
    const capture = requireSynthesisCandidate(input, work);
    requireReadonlyBookkeeping(input, host, capture);
  } else
    requireSuspension(
      input.predicate === 'unknown_readonly' &&
        input.journal.resume_status === 'issued_outcome_uncertain' &&
        [...state.items, ...state.completed.flatMap((wave) => wave.items)].filter(
          (item) => item.issue_id !== null && item.observation === null,
        ).length === 1,
      'historical readonly predicate differs',
    );
}

function requireHistoricalBase(input: HistoricalSuspensionInput) {
  requireSuspension(
    input.predicate === 'terminal_synthesis_unaccepted' ? input.capture !== undefined : input.capture === undefined,
    'historical terminal synthesis capture differs from predicate',
  );
  const host = input.store.readHostStateSnapshot(input.identity);
  requireSuspension(
    host.work && host.maintenanceGeneration === input.expectedMaintenanceGeneration,
    'historical maintenance version differs',
  );

  const work = host.work,
    state = input.journal.state;

  requireSuspension(
    runtimeConfigDigest(input.config) === work.binding.config_digest &&
      canonicalJsonDigest(state) === input.journal.version.digest &&
      state.attempt > 0 &&
      !state.corrective_execution &&
      work.lifecycle.source_revision === work.binding.work_source_revision,
    'historical original configuration, journal or base attempt differs',
  );

  return { host, work, state };
}

function requireHistoricalPredicate(
  input: HistoricalSuspensionInput,
  inspectOnly = false,
): HostStateSnapshot['ledger'] | undefined {
  const { host, work, state } = requireHistoricalBase(input);

  if (input.predicate === 'settled_writer_failed_validators') {
    requireWriterTransition(input, work);

    return;
  }

  requireSuspension(
    input.preimage === undefined && state.source_scope?.digest === work.binding.work_source_revision,
    'historical readonly scope differs',
  );

  if (input.predicate === 'readonly_bookkeeping') return inspectBookkeeping(input, work, host, inspectOnly);
  requireReadonlyPredicate(input, work, host);
}

/** Historical disposal grants no execution or configuration adoption. Engine and caller provenance are checked by the public entrypoint. */
export function suspendHistoricalOwnerWork(input: HistoricalSuspensionInput): HostStateSnapshot {
  requireHistoricalPredicate(input);

  return suspendLocalWorkCore(input, {
    completedReadonly: input.predicate === 'completed_readonly',
    settledWriter: input.predicate === 'settled_writer_failed_validators',
    unissuedPrepared: input.predicate === 'unissued_prepared',
    settledResearch: input.predicate === 'settled_research',
    readonlyBookkeeping:
      input.predicate === 'readonly_bookkeeping' || input.predicate === 'terminal_synthesis_unaccepted',
  });
}

/** Capture one known-terminal unaccepted synthesis result and dispose only its original owner. */
export function captureHistoricalTerminalSynthesisOwnerWork(
  input: HistoricalTerminalSynthesisCaptureInput,
): HostStateSnapshot {
  requireHistoricalPredicate(input);

  return suspendLocalWorkCore(input, { readonlyBookkeeping: true, terminalSynthesisCapture: input.capture });
}

export function inspectHistoricalOwnerWork(input: HistoricalSuspensionInput): HostStateSnapshot {
  const bookkeepingHistory = requireHistoricalPredicate(input, true);

  return suspendLocalWorkCore(input, {
    bookkeepingHistory,
    inspectOnly: true,
    completedReadonly: input.predicate === 'completed_readonly',
    settledWriter: input.predicate === 'settled_writer_failed_validators',
    unissuedPrepared: input.predicate === 'unissued_prepared',
    settledResearch: input.predicate === 'settled_research',
    readonlyBookkeeping:
      input.predicate === 'readonly_bookkeeping' || input.predicate === 'terminal_synthesis_unaccepted',
  });
}

type SuspensionOptions = Readonly<{
  bookkeepingHistory?: HostStateSnapshot['ledger'] | undefined;
  capturedHost?: HostStateSnapshot;
  completedReadonly?: boolean;
  settledWriter?: boolean;
  inspectOnly?: boolean;
  unissuedPrepared?: boolean;
  settledResearch?: boolean;
  readonlyBookkeeping?: boolean;
  terminalSynthesisCapture?: HistoricalTerminalSynthesisCaptureInput['capture'];
  terminalOwner?: TerminalOwnerCoreBinding;
  settledDeliveryFailure?: boolean;
}>;

function matchesSuspensionRun(
  journal: MastraSessionLedgerSnapshot,
  work: WorkState,
  terminalOwner: TerminalOwnerCoreBinding | undefined,
) {
  return (
    journal.state.run_id === work.execution.run_id ||
    (terminalOwner?.kind === 'corrective_source_frontier' &&
      terminalOwner.correctiveExecution &&
      journal.state.run_id === terminalOwner.correctiveExecution.engine_run_id &&
      terminalOwner.correctiveExecution.base_run_id === work.execution.run_id &&
      canonicalJsonDigest(journal.state.corrective_execution) ===
        canonicalJsonDigest(terminalOwner.correctiveExecution) &&
      terminalOwner.correctiveExecution.correction_generation === work.lifecycle.assurance.correction_count)
  );
}

function requireSuspensionIdentity(
  input: SuspensionInput,
  work: WorkState,
  terminalOwner: TerminalOwnerCoreBinding | undefined,
) {
  const { identity, store, journal } = input;
  requireSuspension(
    work.binding.repository_id === identity.repository_id &&
      canonicalJsonDigest(work.binding.project_ids) === canonicalJsonDigest(identity.project_ids) &&
      work.binding.integrations_digest === identity.integrations_digest &&
      work.binding.lifecycle_work_id === identity.work_id &&
      journal.state.workspace_id === store.workspaceId &&
      journal.state.work_id === identity.work_id &&
      matchesSuspensionRun(journal, work, terminalOwner),
    'work identity or journal differs',
  );
}

function readTerminalReleaseHistory(
  input: SuspensionInput,
  work: WorkState,
  workVersion: StateVersion,
  terminalOwner: TerminalOwnerCoreBinding,
  operationId: string,
) {
  const { store, identity, journal, requestIntent } = input;

  const archive = store.readTerminalReleaseArchive({
    identity: { ...identity, project_ids: [...identity.project_ids] },
    attempt: journal.state.attempt,
    run_id: work.execution.run_id!,
    work_version: workVersion,
    journal_version: journal.version,
  });

  requireSuspension(
    !archive ||
      (archive.locator.release_operation_id === operationId &&
        archive.locator.ticket_id === terminalOwner.ownerTicketId &&
        archive.locator.claim_id === terminalOwner.ownerClaimId &&
        archive.locator.terminal.requestDigest === terminalOwner.requestDigest &&
        archive.locator.terminal.kind === terminalOwner.kind &&
        archive.locator.terminal.requestIntent === requestIntent),
    'prior terminal owner archive differs',
  );

  return archive?.ledger;
}

const replayMismatch = 'prior terminal owner release differs from this exact attributed request';

function requireReleasedTicket(
  input: SuspensionInput,
  work: WorkState,
  terminalOwner: TerminalOwnerCoreBinding,
  ticket: CoordinationLedger['tickets'],
) {
  const { identity, nativeSessionHandle } = input;
  requireSuspension(
    work.execution.status === 'suspended' &&
      ticket.length === 1 &&
      ticket[0]!.status === 'released' &&
      ticket[0]!.work_id === identity.work_id &&
      ticket[0]!.thread_id === nativeSessionHandle &&
      ticket[0]!.generation === terminalOwner.ownerGeneration,
    replayMismatch,
  );

  return ticket[0]!;
}

function requireReleasedClaim(
  input: SuspensionInput,
  terminalOwner: TerminalOwnerCoreBinding,
  ticket: CoordinationTicket,
  claims: CoordinationLedger['claims'],
) {
  const { identity, nativeSessionHandle } = input;
  requireSuspension(
    claims.length === 1 &&
      claims[0]!.status === 'released' &&
      claims[0]!.ticket_id === ticket.ticket_id &&
      claims[0]!.work_id === identity.work_id &&
      claims[0]!.thread_id === nativeSessionHandle &&
      claims[0]!.generation === terminalOwner.ownerGeneration,
    replayMismatch,
  );
}

function requireTerminalReplay(
  input: SuspensionInput,
  work: WorkState,
  history: CoordinationLedger,
  terminalOwner: TerminalOwnerCoreBinding,
  operationId: string,
) {
  const { identity, nativeSessionHandle, userRequestPointer } = input;

  const tickets = history.tickets.filter((item) => item.ticket_id === terminalOwner.ownerTicketId),
    claims = history.claims.filter((item) => item.claim_id === terminalOwner.ownerClaimId),
    operations = history.operations.filter((operation) => operation.operation_id === operationId);

  const ticket = requireReleasedTicket(input, work, terminalOwner, tickets);
  requireReleasedClaim(input, terminalOwner, ticket, claims);
  requireSuspension(
    operations.length === 1 &&
      operations[0]!.kind === 'release' &&
      operations[0]!.ticket_id === ticket.ticket_id &&
      operations[0]!.work_id === identity.work_id &&
      operations[0]!.thread_id === nativeSessionHandle &&
      operations[0]!.source_revision === ticket.source_revision &&
      operations[0]!.decision_pointer === userRequestPointer,
    replayMismatch,
  );
}

function isUnissuedPreparation(work: WorkState, journal: MastraSessionLedgerSnapshot) {
  return (
    work.lifecycle.seal === null &&
    work.lifecycle.assurance.review_generation === 0 &&
    work.lifecycle.assurance.delivery_cycle_id === null &&
    work.execution.assignment_attempts.length === 0 &&
    journal.resume_status === 'ready' &&
    journal.state.step_id !== null &&
    journal.state.items.length > 0 &&
    journal.state.source_scope?.digest === work.binding.work_source_revision &&
    work.lifecycle.source_revision === work.binding.work_source_revision
  );
}

function matchesLocalRequest(work: WorkState, item: SettledWorkflowItem) {
  return (
    !item.host_reservation &&
    !item.research_activation &&
    !item.research_normalization &&
    item.request.run_id === work.execution.run_id &&
    item.request.workflow_id === work.binding.workflow_id &&
    item.request.config_digest === work.binding.config_digest &&
    item.request.scope_digest === work.binding.work_source_revision
  );
}

function permitsPendingReadonly(
  config: AgentRuntimeConfig,
  request: SettledWorkflowItem['request'],
  profile: AgentRuntimeConfig['agents']['profiles'][string] | undefined,
) {
  return (
    profile?.mutation_scope === 'none' &&
    configuredReadonlyAssignment(config, request) &&
    config.agents.tool_policies[profile.tools_policy]?.source_write === false &&
    profile.egress_policy === 'none' &&
    config.agents.egress_policies[profile.egress_policy]?.allowed_hosts.length === 0
  );
}

function hasUnissuedFrontier(work: WorkState, journal: MastraSessionLedgerSnapshot) {
  return (
    journal.state.items.every(
      (item) => item.issue_id === null && item.observation === null && matchesLocalRequest(work, item),
    ) &&
    journal.state.completed.every(
      (wave) =>
        wave.items.length > 0 &&
        wave.items.every(
          (item) =>
            item.issue_id !== null &&
            item.observation !== null &&
            matchesObservationIdentity(item, item.observation) &&
            ['reported_complete', 'reported_failed'].includes(item.observation.status),
        ),
    )
  );
}

function hasExpiredPreparationTicket(identity: WorkIdentity, work: WorkState, ticket: CoordinationTicket) {
  return (
    ticket.source_revision === work.binding.work_source_revision &&
    ticket.repository_id === identity.repository_id &&
    sameCoordinationStrings(ticket.project_ids, identity.project_ids) &&
    ticket.integrations_digest === identity.integrations_digest &&
    ticket.expires_at !== null &&
    Date.parse(ticket.expires_at) <= Date.now()
  );
}

function hasExpiredPreparationClaim(
  input: SuspensionInput,
  ticket: CoordinationTicket,
  claims: CoordinationLedger['claims'],
) {
  const { identity, nativeSessionHandle } = input;

  return (
    claims.length === 1 &&
    claims[0]!.thread_id === nativeSessionHandle &&
    claims[0]!.work_id === identity.work_id &&
    claims[0]!.lease_expires_at === ticket.expires_at &&
    Date.parse(claims[0]!.lease_expires_at) <= Date.now()
  );
}

function permitsExpiredRelease(options: SuspensionOptions, expiredUnissued: boolean, unknownReadonly: boolean) {
  const {
    completedReadonly,
    readonlyBookkeeping,
    settledResearch,
    settledWriter,
    settledDeliveryFailure,
    terminalOwner,
  } = options;

  return (
    completedReadonly ||
    readonlyBookkeeping ||
    settledResearch ||
    settledWriter ||
    settledDeliveryFailure ||
    expiredUnissued ||
    unknownReadonly ||
    terminalOwner !== undefined
  );
}

type SuspensionHost = HostStateSnapshot & {
  readonly work: WorkState;
  readonly ledger: CoordinationLedger;
  readonly workVersion: StateVersion;
  readonly ledgerVersion: StateVersion;
};

function readSuspensionHost(input: SuspensionInput, options: SuspensionOptions) {
  const { store, identity, journal, nativeSessionHandle, userRequestPointer, documentationContext } = input;
  const { capturedHost } = options;
  requireSuspension(
    canonicalJsonDigest(journal.state) === journal.version.digest,
    'session journal evidence differs from its version',
  );
  requireSuspension(
    nativeSessionHandle.length > 0 &&
      nativeSessionHandle.length <= 256 &&
      userRequestPointer.length > 0 &&
      userRequestPointer.length <= 2048 &&
      !/\p{Cc}/u.test(nativeSessionHandle + userRequestPointer),
    'native session or attributed request pointer is invalid',
  );
  // The joined observation supplies the release plan. The Host CAS rechecks it before mutation.
  const host = capturedHost ?? store.readHostStateSnapshot(identity);
  requireSuspension(
    input.expectedMaintenanceGeneration === undefined ||
      host.maintenanceGeneration === input.expectedMaintenanceGeneration,
    'maintenance generation changed after inspection',
  );
  requireSuspension(
    identity.project_ids.length === 1 &&
      documentationContext.repository_id === identity.repository_id &&
      documentationContext.project_id === identity.project_ids[0] &&
      documentationContext.work_id === identity.work_id,
    'documentation verification context differs from the admitted work',
  );
  requireAdmittedHost(host);

  return host;
}

function requireAdmittedHost(host: HostStateSnapshot): asserts host is SuspensionHost {
  requireSuspension(
    host.work && host.ledger && host.workVersion && host.ledgerVersion,
    'admitted work or ledger is missing',
  );
}

function permittedReadonlyItem(
  item: SettledWorkflowItem,
  pending: SettledWorkflowItem,
  config: AgentRuntimeConfig,
  work: WorkState,
) {
  const request = item.request;

  const assignment = config.workflows[work.binding.workflow_id]?.stages.find((stage) => stage.id === request.stage_id)
    ?.assignments[request.assignment_index];

  const profile = assignment && config.agents.profiles[assignment.profile];

  return (
    matchesLocalRequest(work, item) &&
    assignment?.role === request.role &&
    (item === pending
      ? permitsPendingReadonly(config, request, profile)
      : item.issue_id !== null &&
        item.observation?.status === 'reported_complete' &&
        matchesObservationIdentity(item, item.observation) &&
        configuredReadonlyAssignment(config, request))
  );
}

function unactivatedResearchPause(input: SuspensionInput, work: WorkState) {
  const { config, journal, store } = input;
  const { items, completed, research_wave_exposure } = journal.state;

  if (!config || research_wave_exposure !== 'preparing' || !items.length || !store.isLedgerDraining()) return false;

  return (
    runtimeConfigDigest(config) === work.binding.config_digest &&
    journal.state.source_scope?.digest === work.binding.work_source_revision &&
    work.lifecycle.source_revision === work.binding.work_source_revision &&
    completed.every((wave) => wave.items.every((item) => item.observation !== null)) &&
    items.every((item) => unactivatedResearchItem(config, work, item))
  );
}

function unactivatedResearchItem(config: AgentRuntimeConfig, work: WorkState, item: SettledWorkflowItem) {
  const { request } = item;
  const stage = config.workflows[work.binding.workflow_id]?.stages.find((entry) => entry.id === request.stage_id);

  return (
    item.issue_id !== null &&
    item.observation === null &&
    matchesLocalRequest(work, item) &&
    stage?.produces.includes('ResearchResult/v1') === true &&
    configuredReadonlyAssignment(config, request)
  );
}

function unknownReadonlyRelease(
  input: SuspensionInput,
  work: WorkState,
  issues: readonly SettledWorkflowItem[],
  pending: readonly SettledWorkflowItem[],
) {
  const { config, journal } = input;

  return (
    pending.length === 1 &&
    config !== undefined &&
    runtimeConfigDigest(config) === work.binding.config_digest &&
    journal.resume_status === 'issued_outcome_uncertain' &&
    journal.state.source_scope?.digest === work.binding.work_source_revision &&
    work.lifecycle.source_revision === work.binding.work_source_revision &&
    issues.every((item) => permittedReadonlyItem(item, pending[0]!, config, work))
  );
}

function validateSuspensionActivity(input: SuspensionInput, options: SuspensionOptions, work: WorkState) {
  const { journal } = input;
  const { terminalOwner, readonlyBookkeeping } = options;
  const issues = [...journal.state.completed.flatMap((step) => step.items), ...journal.state.items];
  const pending = issues.filter((item) => item.issue_id !== null && item.observation === null);
  requireSuspension(
    issues.every((item) => !item.host_reservation || completedSourceJournalObservationMatches(work, item)),
    'source observation is not an authoritative completed host result',
  );
  requireSuspensionIdentity(input, work, terminalOwner);
  const unknownReadonly = unactivatedResearchPause(input, work) || unknownReadonlyRelease(input, work, issues, pending);

  if (unknownReadonly) {
    requireSuspension(
      work.execution.assignment_attempts.length === 0,
      'issued readonly release cannot retire an earlier host writer assignment',
    );
  }

  requireSuspension(
    (readonlyBookkeeping ||
      unknownReadonly ||
      pending.length === 0 ||
      (terminalOwner?.kind === 'observed_terminal_readonly' && pending.length === 1)) &&
      !work.execution.assignment_attempts.some(
        (attempt) => attempt.status === 'started' || attempt.status === 'uncertain',
      ),
    'native action or host assignment is still active or uncertain',
  );

  return unknownReadonly;
}

function releasePrefix(options: SuspensionOptions) {
  if (options.terminalSynthesisCapture) return 'historical-terminal-synthesis-capture';

  if (options.readonlyBookkeeping) return 'readonly-bookkeeping-release';

  if (options.settledResearch) return 'settled-research-release';

  if (options.unissuedPrepared) return 'unissued-owner-release';

  if (options.settledWriter) return 'settled-writer-release';

  return options.completedReadonly ? 'completed-readonly-release' : 'session-release';
}

function suspensionOperationId(input: SuspensionInput, options: SuspensionOptions) {
  const { identity, journal, nativeSessionHandle, userRequestPointer, requestIntent } = input;
  const { terminalOwner } = options;

  return terminalOwner === undefined
    ? `${releasePrefix(options)}-${canonicalJsonDigest({
        work_id: identity.work_id,
        nativeSessionHandle,
        userRequestPointer,
        requestIntent,
        journal: journal.version.digest,
      }).slice(0, 40)}`
    : terminalReleaseId({
        work_id: identity.work_id,
        attempt: journal.state.attempt,
        nativeSessionHandle,
        userRequestPointer,
        requestIntent,
        journal: journal.version.digest,
        kind: terminalOwner.kind,
        requestDigest: terminalOwner.requestDigest,
        ownerTicketId: terminalOwner.ownerTicketId,
        ownerClaimId: terminalOwner.ownerClaimId,
        ownerGeneration: terminalOwner.ownerGeneration,
      });
}

function needsArchivedRelease(options: SuspensionOptions, recorded: boolean, input: SuspensionInput, work: WorkState) {
  const prefix = releasePrefix(options);

  if (prefix !== 'session-release')
    return (
      !recorded && ['completed-readonly-release', 'settled-research-release', 'unissued-owner-release'].includes(prefix)
    );
  const source = input.journal.state.source_scope;

  return !recorded || (source != null && source.digest !== work.binding.work_source_revision);
}

function matchesSuspensionRelease(
  input: SuspensionInput,
  options: SuspensionOptions,
  host: SuspensionHost,
  operationId: string,
) {
  const { store, identity, journal, nativeSessionHandle, userRequestPointer } = input;
  const history = options.bookkeepingHistory ?? host.ledger;

  const recorded = history.operations.some(
    (operation) =>
      operation.kind === 'release' &&
      operation.operation_id === operationId &&
      operation.decision_pointer === userRequestPointer,
  );

  if (!needsArchivedRelease(options, recorded, input, host.work)) return recorded;

  return (
    store.matchesArchivedSuspension(
      {
        identity: { ...identity, project_ids: [...identity.project_ids] },
        attempt: journal.state.attempt,
        run_id: journal.state.run_id,
        work_version: host.workVersion,
        journal_version: journal.version,
      },
      host.ledgerVersion,
      host.maintenanceGeneration,
      { operationId, nativeSessionHandle, userRequestPointer },
    ) ?? recorded
  );
}

function replaySuspension(
  input: SuspensionInput,
  options: SuspensionOptions,
  host: SuspensionHost,
  operationId: string,
) {
  const { work } = host;
  const { terminalOwner } = options;

  if (terminalOwner) {
    const history =
      readTerminalReleaseHistory(input, work, host.workVersion, terminalOwner, operationId) ?? host.ledger;

    requireTerminalReplay(input, work, history, terminalOwner, operationId);
  } else {
    requireSuspension(
      work.execution.status === 'suspended' && matchesSuspensionRelease(input, options, host, operationId),
      'prior suspension is not the same attributed request',
    );
  }

  return host;
}

function expiredPreparationRelease(
  input: SuspensionInput,
  host: SuspensionHost,
  lease: NonNullable<WorkState['lease']>,
  ticket: CoordinationTicket,
  claims: CoordinationLedger['claims'],
  expectedResources: readonly string[],
) {
  const { identity, journal } = input;
  const { work } = host;

  // An expired preparation may be released, never renewed or treated as an issued no-effect action.
  // Completed waves must already be terminally observed; only the current frontier may be unissued.
  return (
    isUnissuedPreparation(work, journal) &&
    hasUnissuedFrontier(work, journal) &&
    hasExpiredPreparationTicket(identity, work, ticket) &&
    hasExpiredPreparationClaim(input, ticket, claims) &&
    !host.ledger.claims.some(
      (other) =>
        other.ticket_id !== lease.ticket_id &&
        other.status === 'active' &&
        other.resources.some((resource) => expectedResources.includes(resource)),
    )
  );
}

function ticketMatchesWork(ticket: CoordinationTicket, input: SuspensionInput, work: WorkState) {
  const { identity } = input;

  return (
    ticket.repository_id === identity.repository_id &&
    sameCoordinationStrings(ticket.project_ids, identity.project_ids) &&
    ticket.integrations_digest === identity.integrations_digest &&
    ticket.source_revision === work.binding.work_source_revision
  );
}

function matchesReleaseTicket(
  input: SuspensionInput,
  options: SuspensionOptions,
  work: WorkState,
  lease: NonNullable<WorkState['lease']>,
  ticket: CoordinationTicket,
  allowExpired: boolean,
) {
  const { identity, nativeSessionHandle } = input;

  return (
    ticket.status === 'active' &&
    ticket.thread_id === nativeSessionHandle &&
    ticket.work_id === identity.work_id &&
    ticket.generation === lease.generation &&
    (!options.terminalOwner || ticketMatchesWork(ticket, input, work)) &&
    ticket.expires_at !== null &&
    (allowExpired || Date.parse(ticket.expires_at) > Date.now())
  );
}

function terminalClaimMatches(
  owner: SuspensionOptions['terminalOwner'],
  lease: NonNullable<WorkState['lease']>,
  claimId: string,
) {
  return (
    !owner ||
    (lease.ticket_id === owner.ownerTicketId &&
      claimId === owner.ownerClaimId &&
      lease.generation === owner.ownerGeneration)
  );
}

function matchesReleaseClaim(
  input: SuspensionInput,
  options: SuspensionOptions,
  lease: NonNullable<WorkState['lease']>,
  claim: CoordinationLedger['claims'][number],
  ticket: CoordinationTicket,
  expectedResources: readonly string[],
  allowExpired: boolean,
) {
  const { identity, nativeSessionHandle } = input;
  const { terminalOwner } = options;

  return (
    claim.thread_id === nativeSessionHandle &&
    claim.work_id === identity.work_id &&
    claim.generation === lease.generation &&
    terminalClaimMatches(terminalOwner, lease, claim.claim_id) &&
    (allowExpired || Date.parse(claim.lease_expires_at) > Date.now()) &&
    claim.lease_expires_at === ticket.expires_at &&
    sameCoordinationStrings([...claim.resources].sort(), expectedResources)
  );
}

function requireReleaseLease(condition: boolean): asserts condition {
  if (!condition)
    throw new Error('local work suspension: exact active same-thread lease is missing, expired or incomplete');
}

function releaseQueue(
  input: SuspensionInput,
  options: SuspensionOptions,
  host: SuspensionHost,
  lease: NonNullable<WorkState['lease']>,
  ticket: CoordinationTicket,
  expectedResources: readonly string[],
) {
  const {
    terminalSynthesisCapture,
    terminalOwner,
    settledDeliveryFailure,
    completedReadonly,
    readonlyBookkeeping,
    settledResearch,
    settledWriter,
  } = options;

  const { identity, nativeSessionHandle } = input;

  const isOwnedQueued = (item: CoordinationTicket) =>
    item.status === 'queued' &&
    item.work_id === identity.work_id &&
    item.thread_id === nativeSessionHandle &&
    item.generation === lease.generation &&
    ticketMatchesWork(item, input, host.work);

  const checkLater = completedReadonly || readonlyBookkeeping || settledResearch || settledWriter;
  requireReleaseLease(
    !host.ledger.tickets.some(
      (other) =>
        other.ticket_id !== ticket.ticket_id &&
        !(terminalSynthesisCapture && isOwnedQueued(other)) &&
        (checkLater || other.sequence < ticket.sequence) &&
        ['queued', 'active', 'ready_for_handoff', 'blocked'].includes(other.status) &&
        other.exclusive_resources.some((resource) => expectedResources.includes(resource)),
    ),
  );
  const ownedQueued = host.ledger.tickets.filter(isOwnedQueued);

  requireSuspension(
    ownedQueued.every((item) => item.active_resources.length === 0 && item.claim_ids.length === 0),
    'queued owner has ambiguous active effects',
  );
  requireSuspension(
    !terminalOwner || ownedQueued.length === 0,
    'terminal owner has queued rights outside the exact released ticket',
  );

  return terminalSynthesisCapture || terminalOwner || settledDeliveryFailure ? [] : ownedQueued;
}

function releaseOwner(
  input: SuspensionInput,
  options: SuspensionOptions,
  host: SuspensionHost,
  lease: NonNullable<WorkState['lease']>,
  unknownReadonly: boolean,
) {
  const { work } = host;
  const { expectedWork, expectedLedger, nativeSessionHandle } = input;
  requireSuspension(
    canonicalJsonDigest(host.workVersion) === canonicalJsonDigest(expectedWork) &&
      canonicalJsonDigest(host.ledgerVersion) === canonicalJsonDigest(expectedLedger),
    'work or ledger compare-and-swap version changed',
  );
  const ticket = host.ledger.tickets.find((item) => item.ticket_id === lease.ticket_id);
  requireReleaseLease(ticket !== undefined);
  const claims = host.ledger.claims.filter((item) => item.ticket_id === lease.ticket_id && item.status === 'active');
  const expectedResources = [...ticket.exclusive_resources].sort();

  const expiredUnissued =
    !options.completedReadonly && expiredPreparationRelease(input, host, lease, ticket, claims, expectedResources);

  const allowExpired = permitsExpiredRelease(options, expiredUnissued, unknownReadonly);
  requireReleaseLease(
    work.execution.status === 'active' &&
      work.lifecycle.phase !== 'COMPLETE' &&
      expectedResources.length > 0 &&
      lease.thread_id === nativeSessionHandle &&
      matchesReleaseTicket(input, options, work, lease, ticket, allowExpired) &&
      claims.length === 1 &&
      matchesReleaseClaim(input, options, lease, claims[0]!, ticket, expectedResources, allowExpired) &&
      sameCoordinationStrings([...ticket.active_resources].sort(), expectedResources),
  );

  return { ticket, expectedResources };
}

function suspendedNextAction(input: SuspensionInput, options: SuspensionOptions) {
  const {
    terminalSynthesisCapture,
    terminalOwner,
    settledDeliveryFailure,
    readonlyBookkeeping,
    unissuedPrepared,
    settledResearch,
  } = options;

  const { requestIntent } = input;

  return terminalSynthesisCapture
    ? 'The synthesis body is known terminal but unaccepted; the task remains unfinished and continuation needs normal admission.'
    : terminalOwner
      ? 'Only the original owner rights were released; the journal and lifecycle phase remain unchanged and continuation needs normal admission.'
      : settledDeliveryFailure
        ? 'Only the expired settled delivery owner rights were released; the journal, lifecycle phase and assurance remain unchanged and continuation needs normal admission.'
        : readonlyBookkeeping
          ? 'Readonly observations, canonical artifact GAPs and pending UNKNOWN remain frozen; continuation needs normal admission.'
          : unissuedPrepared || settledResearch
            ? 'The original unissued frontier remains inert; continuation needs normal admission.'
            : requestIntent === 'linked_correction'
              ? 'Attributable correction may acquire a fresh fence; Runtime acceptance remains pending.'
              : 'Prior work awaits user testing; new work must be admitted separately.';
}

function suspendedWork(input: SuspensionInput, options: SuspensionOptions, work: WorkState) {
  const { completedReadonly, settledWriter, settledDeliveryFailure, terminalOwner } = options;
  const nextExecution = { ...work.execution };

  if (!(completedReadonly || settledWriter || settledDeliveryFailure || terminalOwner))
    Object.assign(nextExecution, { phase: 'awaiting_followup' });

  const completedExecution: WorkState['execution'] = Object.assign(nextExecution, {
    status: 'suspended' as const,
  });

  return {
    ...work,
    revision: work.revision + 1,
    lease: null,
    execution: completedExecution,
    lifecycle: {
      ...work.lifecycle,
      revision: work.revision + 1,
      next_action: suspendedNextAction(input, options),
    },
  };
}

export function suspendedLedger(
  input: Pick<SuspensionInput, 'nativeSessionHandle' | 'userRequestPointer'>,
  host: Pick<SuspensionHost, 'ledger'>,
  ticket: CoordinationTicket,
  expectedResources: readonly string[],
  ownedQueued: readonly CoordinationTicket[],
  operationId: string,
) {
  const { nativeSessionHandle, userRequestPointer } = input;
  const now = new Date().toISOString();
  const releasedIds = new Set([ticket.ticket_id, ...ownedQueued.map((item) => item.ticket_id)]);

  const release = (owner: CoordinationTicket, id: string, resources: readonly string[]) => ({
    schema: 'CoordinationOperation/v1' as const,
    operation_id: id,
    kind: 'release' as const,
    ticket_id: owner.ticket_id,
    work_id: owner.work_id,
    thread_id: owner.thread_id,
    source_revision: owner.source_revision,
    resources,
    from_ledger_revision: host.ledger.revision,
    to_ledger_revision: host.ledger.revision + 1,
    decided_by: nativeSessionHandle,
    decision_pointer: userRequestPointer,
    created_at: now,
  });

  return {
    ...host.ledger,
    revision: host.ledger.revision + 1,
    tickets: host.ledger.tickets.map((item) =>
      releasedIds.has(item.ticket_id)
        ? { ...item, status: 'released' as const, active_resources: [], blocked_resources: [], expires_at: null }
        : item,
    ),
    claims: host.ledger.claims.map((item) =>
      item.ticket_id === ticket.ticket_id && item.status === 'active'
        ? { ...item, status: 'released' as const, renewed_at: now }
        : item,
    ),
    operations: [
      ...host.ledger.operations,
      release(ticket, operationId, expectedResources),
      ...ownedQueued.map((item) =>
        release(item, ticketReleaseId(operationId + '-', item.ticket_id), item.exclusive_resources),
      ),
    ],
  };
}

function suspendLocalWorkCore(input: SuspensionInput, options: SuspensionOptions = {}): HostStateSnapshot {
  const {
    store,
    identity,
    journal,
    expectedWork,
    expectedLedger,
    nativeSessionHandle,
    userRequestPointer,
    requestIntent,
    documentationContext,
  } = input;

  const { terminalOwner, terminalSynthesisCapture, inspectOnly } = options;
  const host = readSuspensionHost(input, options);
  const { work } = host;
  const unknownReadonly = validateSuspensionActivity(input, options, work);
  const operationId = suspensionOperationId(input, options);

  if (!work.lease) return replaySuspension(input, options, host, operationId);
  const { ticket, expectedResources } = releaseOwner(input, options, host, work.lease, unknownReadonly);
  const ownedQueued = releaseQueue(input, options, host, work.lease, ticket, expectedResources);
  requireSuspension(
    !terminalOwner || !host.ledger.operations.some((operation) => operation.operation_id === operationId),
    'terminal owner release operation already exists while its ticket is active',
  );
  const nextWork = suspendedWork(input, options, work);
  const nextLedger = suspendedLedger(input, host, ticket, expectedResources, ownedQueued, operationId);

  if (inspectOnly) {
    // Match the nextLedger depth in the Host commit envelope.
    coordinationLedgerJson(nextLedger, 1);

    return host;
  }

  const stateChange = {
    expectedWork,
    expectedLedger,
    expectedMaintenanceGeneration: input.expectedMaintenanceGeneration ?? host.maintenanceGeneration,
    documentationContext,
    expectedSessionJournal: { attempt: journal.state.attempt, version: journal.version },
    nextWork,
    nextLedger,
  };

  if (terminalSynthesisCapture) {
    const result = store.captureHistoricalTerminalSynthesisAndRelease({
      schema: 'HistoricalTerminalSynthesisCapture/v1',
      identity,
      attempt: journal.state.attempt,
      actionId: terminalSynthesisCapture.actionId,
      issueId: terminalSynthesisCapture.issueId,
      nativeSessionHandle,
      userRequestPointer,
      requestIntent,
      expectedWork,
      expectedLedger,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: input.expectedMaintenanceGeneration ?? host.maintenanceGeneration,
      documentationContext,
      nextWork,
      nextLedger,
      bodyBytes: terminalSynthesisCapture.bodyBytes,
      provenance: terminalSynthesisCapture.provenance,
    });

    return result.snapshot;
  }

  if (terminalOwner?.kind === 'ordinary_completed_writer_failed_test') {
    const source = terminalOwner.verifiedCurrentSource;
    requireSuspension(
      source &&
        store.snapshotHistoricalTaskSourceSources({
          identity,
          threadId: nativeSessionHandle,
          canonicalHostRoot: documentationContext.repository_root,
          paths: source.entries.map((entry) => entry.path),
          attempt: journal.state.attempt,
        }).digest === source.digest,
      'ordinary failed tester current Source changed before CAS',
    );
  }

  return store.compareAndSwapHostState(stateChange);
}
