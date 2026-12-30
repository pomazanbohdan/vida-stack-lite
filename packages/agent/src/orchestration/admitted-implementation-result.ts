import { type AgentRuntimeConfig, runtimeConfigDigest } from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { HostStateSnapshot, HostStateStore } from '../host-state.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import { buildImplementationResult, type DevelopmentTaskPacket, type ImplementationResult } from './mastra-boundary.js';
import type { MastraSessionLedgerSnapshot } from './persistent-session-handoff.js';
import { snapshotAdmittedTaskSources, snapshotDeclaredSources } from './scoped-source-snapshot.js';
import { sessionActionsForWave } from './session-handoff.js';
import { matchesObservedAction } from './observed-action-binding.js';
import { validateWorkSessionBinding, type RetainedCorrectiveObservation } from './final-assurance.js';

function requireResult(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('admitted implementation result: ' + message);
}

interface AdmittedImplementationInput {
  repositoryRoot: string;
  config: AgentRuntimeConfig;
  packet: DevelopmentTaskPacket;
  host: HostStateSnapshot;
  sourceStore?: Pick<HostStateStore, 'snapshotCurrentTaskSourceSources'>;
  ledger: MastraSessionLedgerSnapshot;
  retainedWriter?: RetainedCorrectiveObservation;
}

function currentImplementationSource(input: AdmittedImplementationInput) {
  const { repositoryRoot, config, packet, host, ledger } = input;
  const work = host.work;
  requireResult(
    work !== null &&
      work.binding.lifecycle_work_id === packet.work_item_id &&
      work.binding.work_source_revision === packet.source_revision &&
      work.binding.config_digest === runtimeConfigDigest(config) &&
      ledger.state.work_id === packet.work_item_id &&
      ledger.state.attempt === packet.attempt &&
      ledger.version.digest === canonicalJsonDigest(ledger.state),
    'admitted work or persisted run differs from packet',
  );
  validateWorkSessionBinding(work, ledger.state, repositoryRoot);
  const scopePaths = work.lifecycle.scope.allowed_paths;

  const source = input.sourceStore
    ? snapshotAdmittedTaskSources({
        store: input.sourceStore,
        host,
        canonicalHostRoot: repositoryRoot,
        paths: scopePaths,
        attempt: ledger.state.attempt,
      })
    : snapshotDeclaredSources(requireSafeRepositoryAccess(repositoryRoot), scopePaths);

  requireResult(
    ledger.state.source_scope?.digest === source.digest,
    'current source differs from the last recorded scope snapshot',
  );

  return { work, source, config, packet, ledger };
}

function developerAssignment(input: AdmittedImplementationInput, sourceDigest: string) {
  const { config, packet, ledger, retainedWriter } = input;
  requireResult(
    !retainedWriter ||
      (ledger.state.corrective_execution &&
        !ledger.state.corrective_execution.stage_ids.includes(retainedWriter.item.request.stage_id) &&
        retainedWriter.journal.state.source_scope?.digest === sourceDigest),
    'retained writer is outside this read-only correction',
  );
  const observedLedger = retainedWriter?.journal ?? ledger;

  const developers = retainedWriter
    ? [retainedWriter.item]
    : ledger.state.completed
        .flatMap((wave) => wave.items)
        .filter((item) =>
          config.workflows[packet.workflow_id]?.stages.some(
            (stage) => stage.id === item.request.stage_id && stage.kind === 'develop',
          ),
        );

  requireResult(developers.length === 1, 'one completed developer assignment is required');
  const item = developers[0]!;

  return { item, observedLedger };
}

function observedWrite(input: AdmittedImplementationInput, sourceDigest: string) {
  const { config, packet, repositoryRoot } = input;
  const { item, observedLedger } = developerAssignment(input, sourceDigest);
  const observation = item.observation;
  const reservation = item.host_reservation;

  const actions = sessionActionsForWave(
    config,
    { team: packet.team_id, ...packet.work_item },
    { work_id: packet.work_item_id, attempt: packet.attempt, scope_digest: packet.source_revision },
    packet.workflow_id,
    item.request.wave_index,
    [],
    observedLedger.state.corrective_execution ?? undefined,
  );

  requireResult(
    actions.some(
      (action) =>
        action.action_id === item.request.action_id &&
        action.stage_kind === 'develop' &&
        matchesObservedAction({ config, packet, repositoryRoot, journal: observedLedger }, action, item.request),
    ) &&
      item.issue_id !== null &&
      observation?.issue_id === item.issue_id &&
      observation.action_id === item.request.action_id &&
      observation.status === 'reported_complete' &&
      observation.output_digest === canonicalJsonDigest(observation.summary) &&
      observation.host_attempt_id === reservation?.receipt.attempt.attempt_id &&
      Array.isArray(observation.changed_paths),
    'developer action is not a matching observed source write',
  );

  return { item, observation, changedPaths: observation.changed_paths };
}

/** The result binds the observed native write to current scoped bytes; tests are proved later. */
export function buildAdmittedImplementationResult(input: AdmittedImplementationInput): ImplementationResult {
  const { work, source, packet } = currentImplementationSource(input);
  const { item, observation, changedPaths: paths } = observedWrite(input, source.digest);
  const attempt = work.execution.assignment_attempts.find((entry) => entry.attempt_id === observation.host_attempt_id);
  requireResult(
    attempt?.status === 'completed' &&
      (input.retainedWriter
        ? completedSourceJournalObservationMatches(work, item)
        : attempt.result_digest === canonicalJsonDigest(observation)) &&
      attempt.stage_id === item.request.stage_id &&
      attempt.assignment_index === item.request.assignment_index,
    'native attempt is not durably completed',
  );
  const changedPaths = [...paths].sort();
  requireResult(
    new Set(changedPaths).size === changedPaths.length &&
      changedPaths.every((entry) => packet.owned_paths.includes(entry)),
    'observed changed paths exceed packet ownership',
  );

  return buildImplementationResult(packet, {
    result_id:
      'implementation-' +
      canonicalJsonDigest({
        packet_digest: packet.digest,
        action_id: item.request.action_id,
        host_attempt_id: attempt.attempt_id,
      }).slice(0, 40),
    packet_id: packet.packet_id,
    source_revision: packet.source_revision,
    implementation_fingerprint: source.digest,
    changed_paths: changedPaths,
    test_refs: [],
  });
}
