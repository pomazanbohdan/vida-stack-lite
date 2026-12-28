import { type AgentRuntimeConfig, runtimeConfigDigest } from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import { snapshotAdmittedTaskSources, snapshotDeclaredSources } from './scoped-source-snapshot.js';
import { sessionActionsForWave } from './session-handoff.js';
import { validateWorkSessionBinding, type RetainedCorrectiveObservation } from './final-assurance.js';
import type { HostStateSnapshot, HostStateStore } from '../host-state.js';
import {
  validateImplementationResult,
  type DeliveryEvidenceAuthority,
  type DevelopmentTaskPacket,
  type ImplementationResult,
  type ValidationReceipt,
} from './mastra-boundary.js';
import type { SessionBridgeObservation, SessionBridgeRequest } from './mastra-session-bridge.js';
import type { MastraSessionLedgerSnapshot } from './persistent-session-handoff.js';
import { observedReceiptEvidenceReference } from './observed-receipt-evidence.js';
import { parseObservedValidatorVerdict } from './observed-verdicts.js';

function requireValidation(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error('observed validation: ' + message);
}

interface ObservedValidationInput {
  repositoryRoot: string;
  config: AgentRuntimeConfig;
  packet: DevelopmentTaskPacket;
  implementationResult: ImplementationResult;
  journal: MastraSessionLedgerSnapshot;
  retainedValidation?: RetainedCorrectiveObservation;
  actionId: string;
  authority: DeliveryEvidenceAuthority;
  host?: HostStateSnapshot;
  sourceStore?: Pick<HostStateStore, 'snapshotCurrentTaskSourceSources'>;
}

function persistedValidatorObservation({ retainedValidation, journal, actionId }: ObservedValidationInput) {
  requireValidation(
    !retainedValidation ||
      (journal.state.corrective_execution &&
        !journal.state.corrective_execution.stage_ids.includes(retainedValidation.item.request.stage_id)),
    'retained validation cannot replace a current corrective assignment',
  );
  const observedJournal = retainedValidation?.journal ?? journal;
  const completed = observedJournal.state.completed.flatMap((entry) => entry.items);

  const matches = (retainedValidation ? [...completed, ...observedJournal.state.items] : completed).filter(
    (item) => item.request.action_id === actionId && item.issue_id && item.observation,
  );

  requireValidation(matches.length === 1, 'validator has no unique persisted observation');
  const item = matches[0]!;
  requireValidation(!retainedValidation || retainedValidation.item === item, 'retained validation item differs');

  return { item, observedJournal };
}

function configuredValidatorRole(
  config: AgentRuntimeConfig,
  packet: DevelopmentTaskPacket,
  request: SessionBridgeRequest,
  observedJournal: RetainedCorrectiveObservation['journal'],
) {
  const selection = { team: packet.team_id, ...packet.work_item };

  const actions = sessionActionsForWave(
    config,
    selection,
    { work_id: packet.work_item_id, attempt: packet.attempt, scope_digest: packet.source_revision },
    packet.workflow_id,
    request.wave_index,
    [],
    observedJournal.state.corrective_execution ?? undefined,
  );

  const action = actions.find((item) => item.action_id === request.action_id);
  requireValidation(
    action?.stage_kind === 'validate' &&
      action.produces.includes('ValidationReceipt/v1') &&
      action.stage_id === request.stage_id &&
      action.assignment_index === request.assignment_index &&
      action.role === request.role &&
      request.scope_digest === packet.source_revision &&
      request.config_digest === runtimeConfigDigest(config),
    'validator request is outside the configured stage or packet',
  );

  return action.role;
}

export function issueObservedValidationReceipt(input: ObservedValidationInput): ValidationReceipt {
  const { repositoryRoot, config, packet, implementationResult, journal, authority } = input;

  if (journal.state.corrective_execution) {
    requireValidation(input.host?.work, 'corrective receipt requires current Host binding');
    validateWorkSessionBinding(input.host.work, journal.state, repositoryRoot);
  }

  const { item, observedJournal } = persistedValidatorObservation(input);
  const request: SessionBridgeRequest = item.request;
  const issueId = item.issue_id!;
  const observation: SessionBridgeObservation = item.observation!;
  requireValidation(
    journal.state.work_id === packet.work_item_id &&
      journal.state.attempt === packet.attempt &&
      observedJournal.state.work_id === journal.state.work_id &&
      observedJournal.state.attempt === journal.state.attempt &&
      observedJournal.state.run_id === request.run_id &&
      observedJournal.state.source_scope?.digest === implementationResult.implementation_fingerprint &&
      journal.state.source_scope?.digest === implementationResult.implementation_fingerprint,
    'persisted validation source or work binding differs',
  );
  requireValidation(
    packet.workflow_id === request.workflow_id && packet.source_revision === request.scope_digest,
    'packet binding differs',
  );
  validateImplementationResult(packet, implementationResult);
  const scope = journal.state.source_scope;
  requireValidation(scope, 'full recorded Source scope is required');
  const paths = scope.entries.map(({ path }) => path);

  const source =
    input.sourceStore && input.host
      ? snapshotAdmittedTaskSources({
          store: input.sourceStore,
          host: input.host,
          canonicalHostRoot: repositoryRoot,
          paths,
          attempt: journal.state.attempt,
        })
      : snapshotDeclaredSources(requireSafeRepositoryAccess(repositoryRoot), paths);

  requireValidation(
    source.digest === implementationResult.implementation_fingerprint,
    'source changed after implementation evidence',
  );
  const role = configuredValidatorRole(config, packet, request, observedJournal);
  requireValidation(
    observation.action_id === request.action_id &&
      observation.issue_id === issueId &&
      observation.output_digest === canonicalJsonDigest(observation.summary),
    'validator observation is not bound to the issued action',
  );
  const verdict = parseObservedValidatorVerdict(observation);

  const receiptId =
    'validation-' +
    canonicalJsonDigest({
      action_id: request.action_id,
      issue_id: issueId,
      packet_digest: packet.digest,
      implementation_fingerprint: implementationResult.implementation_fingerprint,
      observation_digest: observation.output_digest,
    }).slice(0, 40);

  return authority.issueValidationReceipt({
    receipt_id: receiptId,
    packet_id: packet.packet_id,
    packet_digest: packet.digest,
    implementation_fingerprint: implementationResult.implementation_fingerprint,
    validator_role: role,
    verdict: verdict.verdict,
    findings: verdict.findings,
    evidence_refs: [observedReceiptEvidenceReference(observedJournal, request.action_id, observation.output_digest)],
  });
}
