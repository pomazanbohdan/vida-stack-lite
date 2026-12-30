import {
  correctiveImplementationPaths,
  eligibleReadonlyRelinquishment,
  validateWorkSessionBindingAndReturnCorrectiveAuthority,
} from './final-assurance.js';
import type { CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import { sameCoordinationStrings, type CoordinationLedger, type CoordinationTicket } from '../contracts/envelopes.js';
import { validateAcceptanceManifestSchema as validAcceptance } from '../contracts/acceptance-manifest-schema.js';
import { validateImplementationScope as validScope } from '../contracts/implementation-scope.js';
import {
  type AgentRuntimeConfig,
  type WorkItemSelection,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
  selectWorkflow,
} from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { loadProjectSetContext, projectMayScopeRepositoryPath } from '../config/project-context.js';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { HostStateStore, type HostStateSnapshot, type WorkIdentity, type StateVersion } from '../host-state.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import {
  snapshotDeclaredSources,
  snapshotRuntimePackageSources,
  type IssuedScopedSourceSnapshot,
} from './scoped-source-snapshot.js';
import { type SessionHandoffContext } from './session-handoff.js';
import { sessionBridgeRunId } from './mastra-session-bridge-contract.js';
import type { MastraSessionLedgerState } from './persistent-session-handoff.js';
import { readLocalSourceWriteAuthorization } from './local-source-authorization.js';
import { resolveCurrentTaskSourceFileRoot } from './task-source-binding.js';
import {
  validateObservedResearchRecordPlan,
  validateResearchResult,
  validateResearchSynthesis,
} from '../research-decision.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import { sha256Hex as digest } from '../contracts/check-primitives.js';

export interface LocalWorkAdmissionInput {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly store: HostStateStore;
  readonly selection: WorkItemSelection;
  readonly context: SessionHandoffContext;
  readonly nativeSessionHandle: string;
  readonly workItem: {
    readonly schema: 'WorkItem/v1';
    readonly id: string;
    readonly canonical_kind: string;
    readonly intent: string;
    readonly project_id: string;
    readonly title: string;
    readonly description: string;
    readonly risk_flags: readonly string[];
    readonly labels: readonly string[];
    readonly provider: string;
    readonly provider_type: string;
  };
  readonly scopePath: string;
  readonly acceptancePath: string;
  readonly intakePath?: string;
  readonly sourceAuthorizationPath?: string;
  readonly runtimeCodePaths: readonly string[];
  readonly route: 'R1' | 'R2' | 'R3' | 'R4';
  readonly risk: 'low' | 'medium' | 'high';
  readonly changeKind: 'feature' | 'fix' | 'refactor' | 'migration' | 'documentation' | 'incident';
}

function requireAdmission(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

interface ImplementationScopeArtifact {
  scope_id: string;
  work_id: string;
  source_revision: string;
  ac_ids: string[];
  allowed_paths: string[];
  implementation_paths: string[];
  documentation_paths?: string[];
  attribution: { thread_id: string; pointer: string };
}

interface AcceptanceArtifact extends AcceptanceContractsArtifact {
  id: string;
  ac_ids: string[];
  source_revision: string;
  scope: string;
}

interface AcceptanceContractEntry {
  id: string;
  definition: string;
  sr: string;
}

interface AcceptanceContractsArtifact {
  contracts: AcceptanceContractEntry[];
}

function isImplementationScopeArtifact(value: unknown): value is ImplementationScopeArtifact {
  return isPlainRecord(value) && validScope(value);
}

function isAcceptanceArtifact(value: unknown): value is AcceptanceArtifact {
  return isPlainRecord(value) && validAcceptance(value);
}

function hasAcceptanceContracts(value: unknown): value is AcceptanceContractsArtifact {
  if (!isPlainRecord(value)) return false;
  const contracts: unknown = value.contracts;

  return (
    Array.isArray(contracts) &&
    contracts.every(
      (contract: unknown): contract is AcceptanceContractEntry =>
        isPlainRecord(contract) &&
        isStringValue(contract.id) &&
        isStringValue(contract.definition) &&
        isStringValue(contract.sr),
    )
  );
}

function includesAll(available: readonly string[], requested: readonly string[]): boolean {
  const keys = new Set(available);

  return requested.every((item) => keys.has(item));
}

function assertSelectedWorkItem({
  workItem,
  context,
  selection,
}: Pick<LocalWorkAdmissionInput, 'workItem' | 'context' | 'selection'>): void {
  requireAdmission(
    workItem.schema === 'WorkItem/v1' &&
      workItem.id === context.work_id &&
      workItem.canonical_kind === selection.kind &&
      workItem.intent === selection.intent &&
      workItem.project_id === selection.project &&
      workItem.title.length > 0 &&
      Array.isArray(workItem.risk_flags) &&
      Array.isArray(workItem.labels),
    'accepted work item differs from selected task',
  );
}

function assertScopeBinding(
  scope: ImplementationScopeArtifact,
  acceptance: AcceptanceArtifact,
  {
    context,
    nativeSessionHandle,
    config,
    selection,
  }: Pick<LocalWorkAdmissionInput, 'context' | 'nativeSessionHandle' | 'config' | 'selection'>,
): void {
  requireAdmission(
    scope.work_id === context.work_id &&
      scope.attribution.thread_id === nativeSessionHandle &&
      acceptance.scope === scope.scope_id &&
      canonicalJsonDigest(scope.ac_ids) === canonicalJsonDigest(acceptance.ac_ids) &&
      scope.implementation_paths.length > 0 &&
      includesAll(scope.allowed_paths, scope.implementation_paths),
    'accepted task scope, AC or session binding differs',
  );
  requireAdmission(
    [...scope.allowed_paths, ...scope.implementation_paths].every((item) =>
      projectMayScopeRepositoryPath(config.projects, item, selection.project),
    ),
    'accepted scope path is outside selected project membership',
  );
}

function admissionIntake(input: LocalWorkAdmissionInput, access: ReturnType<typeof requireSafeRepositoryAccess>) {
  if (input.intakePath === undefined) return null;
  const intakeBytes = access.readBytes(input.intakePath, 'local session intake');
  requireAdmission(intakeBytes.length <= 32768, 'local session intake exceeds the bounded artifact size');
  const intakeValue: unknown = JSON.parse(intakeBytes.toString('utf8'));
  requireAdmission(isPlainRecord(intakeValue), 'local admission intake must be a JSON record');
  requireAdmission(
    canonicalJsonDigest(intakeValue.work_item) === canonicalJsonDigest(input.workItem),
    'local session intake work item differs from admitted task',
  );

  return intakeValue;
}

function admissionRuntime(config: AgentRuntimeConfig) {
  const packageAccess = runtimePackageAccess();

  const runtimeCode = snapshotRuntimePackageSources(
    packageAccess,
    config.runtime.bundle,
    runtimePackageCodePaths(config.runtime.bundle, packageAccess),
  );

  requireAdmission(
    runtimeCode.entries.every((entry) => entry.exists),
    'runtime code binding has a missing file',
  );

  const schemaEntry = runtimeCode.entries.find(
    (entry) => entry.path === config.runtime.bundle + '/schemas/agent-runtime-config.v1.schema.json',
  );

  requireAdmission(schemaEntry?.exists === true, 'runtime schema binding is absent from the captured package snapshot');
  const schemaDigest = schemaEntry.sha256;
  const codeDigest = runtimeCode.digest;

  return { schemaDigest, codeDigest, runtimeCode };
}

function admissionAuthorization(
  input: LocalWorkAdmissionInput,
  scope: ImplementationScopeArtifact,
  source: IssuedScopedSourceSnapshot,
  configDigest: string,
  selected: ReturnType<typeof selectWorkflow>,
) {
  const { repositoryRoot, config, context, nativeSessionHandle } = input;

  const sourceAuthorization =
    input.sourceAuthorizationPath === undefined
      ? null
      : readLocalSourceWriteAuthorization(repositoryRoot, input.sourceAuthorizationPath);

  if (sourceAuthorization !== null) {
    const authorized = sourceAuthorization.authorization;
    requireAdmission(
      authorized.work_id === context.work_id &&
        authorized.attempt === context.attempt &&
        authorized.scope_digest === source.digest &&
        authorized.config_digest === configDigest &&
        authorized.workflow_id === selected.workflow_id &&
        authorized.native_session_handle === nativeSessionHandle &&
        canonicalJsonDigest([...authorized.implementation_paths].sort()) ===
          canonicalJsonDigest([...scope.implementation_paths].sort()) &&
        authorized.stage_ids.every((stageId) => {
          const stage = config.workflows[selected.workflow_id]?.stages.find((entry) => entry.id === stageId);

          return stage?.assignments.some(
            (assignment) => config.agents.profiles[assignment.profile]?.mutation_scope === 'repository_source',
          );
        }),
      'local source authorization differs from admitted scope or configured writer',
    );
  }

  return sourceAuthorization;
}

function prepareAdmission(input: LocalWorkAdmissionInput) {
  const { repositoryRoot, config, store, selection, context, nativeSessionHandle, workItem } = input;
  requireAdmission(
    nativeSessionHandle.length > 0 && nativeSessionHandle.length <= 256 && !/\p{Cc}/u.test(nativeSessionHandle),
    'native session handle is invalid',
  );
  requireAdmission(store.workspaceId.length === 64, 'local work workspace is invalid');
  const selected = selectWorkflow(config, selection);
  assertSelectedWorkItem({ workItem, context, selection });
  loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, [selection.project]);
  store.recordAdmissionAttempt(context.work_id, context.attempt, {
    workItem,
    nativeSessionHandle,
    context,
    scopePath: input.scopePath,
    acceptancePath: input.acceptancePath,
  });
  const access = requireSafeRepositoryAccess(repositoryRoot);
  const scopeBytes = access.readBytes(input.scopePath, 'accepted implementation scope');
  const acceptanceBytes = access.readBytes(input.acceptancePath, 'accepted acceptance manifest');
  const raw = admissionIntake(input, access);
  const scopeValue: unknown = JSON.parse(scopeBytes.toString('utf8'));
  const acceptanceValue: unknown = JSON.parse(acceptanceBytes.toString('utf8'));

  if (!isImplementationScopeArtifact(scopeValue) || !isAcceptanceArtifact(acceptanceValue))
    throw new Error('accepted work scope or acceptance schema is invalid');
  const scope = scopeValue;
  const acceptance = acceptanceValue;
  assertScopeBinding(scope, acceptance, { context, nativeSessionHandle, config, selection });
  const source: IssuedScopedSourceSnapshot = snapshotDeclaredSources(access, scope.allowed_paths);
  requireAdmission(
    context.scope_digest === source.digest &&
      scope.source_revision === source.digest &&
      acceptance.source_revision === source.digest,
    'accepted scope or AC source revision is stale',
  );
  const { schemaDigest, codeDigest, runtimeCode } = admissionRuntime(config);

  const canonicalIntakePath =
    input.intakePath === undefined ? null : `.agent/work/${context.work_id}/local-session-intake.v1.json`;

  let intakeBytes: Buffer | null = null;

  if (raw !== null) {
    intakeBytes = Buffer.from(
      canonicalJson({ ...raw, runtime_code_paths: runtimeCode.entries.map((entry) => entry.path) }),
    );
    requireAdmission(intakeBytes.length <= 32768, 'canonical local session intake exceeds the bounded artifact size');
  }

  const configDigest = runtimeConfigDigest(config);
  const sourceAuthorization = admissionAuthorization(input, scope, source, configDigest, selected);
  const projectIds = [selection.project];
  const project = loadProjectSetContext(repositoryRoot, config, config.repository.repository_id, projectIds);
  const integration = config.integrations.providers.find((entry) => entry.project_id === selection.project);
  requireAdmission(integration, 'accepted project has no configured integration');

  const identity = {
    repository_id: config.repository.repository_id,
    project_ids: projectIds,
    integrations_digest: project.integrations_digest,
    work_id: context.work_id,
  };

  const runId = sessionBridgeRunId(store.workspaceId, context, selected.workflow_id);
  const sourceDirectory = `${config.control.work_root}/${context.work_id}`;
  const sourcePath = `${sourceDirectory}/scoped-source-attempt-${context.attempt}.v1.json`;
  const sourceBytes = Buffer.from(canonicalJson(source));

  const sourceReference = {
    artifact_id: 'admission-source-snapshot',
    schema: 'ScopedSourceSnapshot/v1',
    path: sourcePath,
    sha256: digest(sourceBytes),
    stage_id: 'intake',
    source_revision: source.digest,
    scope_id: scope.scope_id,
    ac_ids: scope.ac_ids,
  };

  return {
    input,
    access,
    scopeBytes,
    acceptanceBytes,
    scope,
    acceptance,
    source,
    selected,
    codeDigest,
    schemaDigest,
    canonicalIntakePath,
    intakeBytes,
    configDigest,
    sourceAuthorization,
    projectIds,
    integration,
    identity,
    runId,
    sourceDirectory,
    sourcePath,
    sourceBytes,
    sourceReference,
  };
}

type PreparedAdmission = ReturnType<typeof prepareAdmission>;

function verifyRetainedSource(prepared: PreparedAdmission, work: NonNullable<HostStateSnapshot['work']>) {
  const { runId, sourceReference, access, sourceBytes } = prepared;
  requireAdmission(work.execution.run_id === runId, 'local work retry differs from the original attempt');
  const reference = work.artifacts.find((artifact) => artifact.artifact_id === sourceReference.artifact_id);
  // Historical Work is not backfilled from a current postimage.

  if (reference === undefined) return;
  requireAdmission(
    canonicalJsonDigest(reference) === canonicalJsonDigest(sourceReference) &&
      access.readBytes(reference.path, 'retained original admission source').equals(sourceBytes),
    'retained admission source snapshot differs',
  );
}

function verifyRetryIntake(prepared: PreparedAdmission, work: NonNullable<HostStateSnapshot['work']>) {
  const { access, intakeBytes, canonicalIntakePath } = prepared;
  const admittedIntake = work.artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');
  requireAdmission(
    intakeBytes === null
      ? !admittedIntake
      : admittedIntake?.path === canonicalIntakePath &&
          admittedIntake.sha256 === digest(intakeBytes) &&
          digest(access.readBytes(admittedIntake.path, 'canonical admitted intake')) === admittedIntake.sha256,
    'canonical local work intake retry differs',
  );
}

function verifyRetry(prepared: PreparedAdmission, work: NonNullable<HostStateSnapshot['work']>) {
  const {
    scope,
    source,
    configDigest,
    codeDigest,
    selected,
    scopeBytes,
    acceptanceBytes,
    input: { nativeSessionHandle, workItem },
  } = prepared;

  verifyRetainedSource(prepared, work);
  verifyRetryIntake(prepared, work);
  requireAdmission(
    work.request_transition?.request_pointer === scope.attribution.pointer &&
      work.request_transition.native_session_handle === nativeSessionHandle &&
      work.request_transition.successor_work_id === null,
    'local work retry differs from the admitted successor',
  );
  requireAdmission(
    work.binding.work_item_digest === canonicalJsonDigest(workItem) &&
      work.binding.scope_contract_digest === digest(scopeBytes) &&
      work.binding.acceptance_manifest_digest === digest(acceptanceBytes) &&
      work.binding.work_source_revision === source.digest &&
      work.binding.config_digest === configDigest &&
      work.binding.runtime_code_digest === codeDigest &&
      work.binding.workflow_id === selected.workflow_id,
    'local work retry differs from the admitted successor',
  );
}

function retainAdmission(prepared: PreparedAdmission) {
  const {
    access,
    sourceDirectory,
    sourcePath,
    sourceBytes,
    canonicalIntakePath,
    intakeBytes,
    input: { context },
  } = prepared;

  access.ensureDirectory(sourceDirectory, 'canonical admission source directory');

  if (access.fileExists(sourcePath, 'retained admission preparation exists'))
    requireAdmission(
      access.readBytes(sourcePath, 'existing same-attempt admission preparation').equals(sourceBytes),
      'admission source preparation differs',
    );
  else access.writeExclusive(sourcePath, sourceBytes.toString('utf8'), 'retain complete original admission source');

  if (canonicalIntakePath !== null && intakeBytes !== null) {
    access.ensureDirectory(`.agent/work/${context.work_id}`, 'canonical intake directory');

    if (access.fileExists(canonicalIntakePath, 'canonical intake existence'))
      requireAdmission(
        access.readBytes(canonicalIntakePath, 'canonical intake existing bytes').equals(intakeBytes),
        'canonical intake publication differs',
      );
    else access.writeExclusive(canonicalIntakePath, intakeBytes.toString('utf8'), 'canonical local session intake');
  }
}

function initialWorkAndLedger(prepared: PreparedAdmission, before: HostStateSnapshot) {
  const {
    input,
    scopeBytes,
    acceptanceBytes,
    scope,
    acceptance,
    source,
    selected,
    codeDigest,
    schemaDigest,
    canonicalIntakePath,
    intakeBytes,
    configDigest,
    sourceAuthorization,
    projectIds,
    integration,
    identity,
    runId,
    sourceReference,
  } = prepared;

  const { store, selection, context, nativeSessionHandle, workItem } = input;
  const ticketId = 'ticket-' + canonicalJsonDigest({ identity, nativeSessionHandle }).slice(0, 40);
  const resources = ['execution:' + context.work_id];
  const allowedResources = [...scope.allowed_paths.map((item) => 'file:' + item), ...resources].sort();
  const now = new Date().toISOString();
  const expiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const claimId = 'claim-' + canonicalJsonDigest({ ticketId, source: source.digest }).slice(0, 40);
  const generation = before.ledger?.open_generation ?? 1;
  const sequence = before.ledger?.next_sequence ?? 1;
  const sourceRevision = source.digest;

  const binding = {
    repository_id: identity.repository_id,
    project_ids: projectIds,
    integrations_digest: identity.integrations_digest,
    team_id: selection.team,
    workflow_id: selected.workflow_id,
    provider_work_item_id: workItem.id,
    lifecycle_work_id: context.work_id,
    work_item_digest: canonicalJsonDigest(workItem),
    work_source_revision: sourceRevision,
    scope_id: scope.scope_id,
    scope_contract_digest: digest(scopeBytes),
    acceptance_manifest_digest: digest(acceptanceBytes),
    ac_ids: scope.ac_ids,
    implementation_paths: scope.implementation_paths,
    allowed_resources: allowedResources,
    config_digest: configDigest,
    runtime_source_revision: codeDigest,
    schema_digest: schemaDigest,
    runtime_code_digest: codeDigest,
  };

  const ticket = {
    schema: 'CoordinationTicket/v1' as const,
    ticket_id: ticketId,
    repository_id: identity.repository_id,
    project_ids: projectIds,
    integrations_digest: identity.integrations_digest,
    work_id: context.work_id,
    thread_id: nativeSessionHandle,
    source_revision: sourceRevision,
    generation,
    sequence,
    contour_keys: [
      `tenant:${integration.tenant_id}`,
      `project:${integration.tenant_id}/${selection.project}`,
      ...resources,
    ],
    exclusive_resources: resources,
    status: 'active' as const,
    claim_ids: [claimId],
    expires_at: expiry,
    active_resources: resources,
    blocked_resources: [],
    created_at: now,
  };

  const claim = {
    schema: 'WorkstreamClaim/v1' as const,
    claim_id: claimId,
    ticket_id: ticketId,
    work_id: context.work_id,
    thread_id: nativeSessionHandle,
    generation,
    resources,
    lease_expires_at: expiry,
    status: 'active' as const,
    created_at: now,
    renewed_at: now,
  };

  const nextWork = {
    schema: 'WorkState/v1' as const,
    workspace_id: store.workspaceId,
    revision: 1,
    binding,
    contracts: {
      scope: {
        schema: 'ImplementationScope/v1' as const,
        path: input.scopePath,
        sha256: binding.scope_contract_digest,
      },
      acceptance: {
        schema: 'AcceptanceManifest/v1' as const,
        path: input.acceptancePath,
        sha256: binding.acceptance_manifest_digest,
      },
      decisions: [],
    },
    lease: { ticket_id: ticketId, thread_id: nativeSessionHandle, generation },
    execution: {
      run_id: runId,
      input_digest: canonicalJsonDigest({
        workItem,
        scope: binding.scope_contract_digest,
        acceptance: binding.acceptance_manifest_digest,
        source: source.digest,
      }),
      phase: 'implementation',
      status: 'active' as const,
      assignment_attempts: [],
    },
    lifecycle: {
      schema: 'LifecycleState/v1' as const,
      revision: 1,
      phase: 'INTAKE' as const,
      source_revision: sourceRevision,
      next_action: 'Execute the accepted configured workflow.',
      route: input.route,
      risk: input.risk,
      change_kind: input.changeKind,
      config_binding: { config_digest: configDigest, schema_digest: schemaDigest, runtime_code_digest: codeDigest },
      scope: {
        scope_id: scope.scope_id,
        allowed_paths: scope.allowed_paths,
        fingerprint_paths: scope.allowed_paths,
        implementation_paths: scope.implementation_paths,
        documentation_paths: scope.documentation_paths ?? [],
      },
      seal: null,
      assurance: {
        epoch: 'epoch-' + context.attempt,
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [
        ...[
          {
            kind: 'implementation_scope' as const,
            artifact_schema: 'ImplementationScope/v1',
            record_id: scope.scope_id,
            path: input.scopePath,
            sha256: binding.scope_contract_digest,
          },
          {
            kind: 'acceptance_manifest' as const,
            artifact_schema: 'AcceptanceManifest/v1',
            record_id: acceptance.id,
            path: input.acceptancePath,
            sha256: binding.acceptance_manifest_digest,
          },
        ].map((reference) => ({
          schema: 'LifecycleArtifactReference/v1' as const,
          ...reference,
          source_revision: sourceRevision,
          scope_id: scope.scope_id,
          ac_ids: scope.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: null,
          disposition: 'current' as const,
        })),
        ...(sourceAuthorization === null
          ? []
          : [
              {
                schema: 'LifecycleArtifactReference/v1' as const,
                kind: 'execution_approval' as const,
                artifact_schema: 'LocalSourceWriteAuthorization/v1',
                record_id: sourceAuthorization.authorization.user_instruction_ref,
                path: input.sourceAuthorizationPath!,
                sha256: sourceAuthorization.sha256,
                source_revision: sourceRevision,
                scope_id: scope.scope_id,
                ac_ids: scope.ac_ids,
                generation: null,
                implementation_fingerprint: null,
                delivery_cycle_id: null,
                principal: 'local-session:' + canonicalJsonDigest(nativeSessionHandle),
                decision: 'approved' as const,
                disposition: 'current' as const,
              },
            ]),
      ],
    },
    artifacts: [
      sourceReference,
      ...(intakeBytes === null
        ? []
        : [
            {
              artifact_id: 'local-session-intake',
              schema: 'VidaLocalSessionIntake/v1',
              path: canonicalIntakePath!,
              sha256: digest(intakeBytes),
              stage_id: 'intake',
              source_revision: sourceRevision,
              scope_id: scope.scope_id,
              ac_ids: scope.ac_ids,
            },
          ]),
    ],
  };

  const oldLedger = before.ledger;

  const nextLedger = oldLedger
    ? {
        ...oldLedger,
        revision: oldLedger.revision + 1,
        next_sequence: oldLedger.next_sequence + 1,
        tickets: [...oldLedger.tickets, ticket],
        claims: [...oldLedger.claims, claim],
      }
    : {
        schema: 'CoordinationLedger/v1' as const,
        workspace_id: store.workspaceId,
        revision: 1,
        open_generation: generation,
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

  return { nextWork, nextLedger, binding };
}

function verifyResearchBinding(
  work: NonNullable<HostStateSnapshot['work']>,
  item: MastraSessionLedgerState['items'][number],
  plan: ReturnType<typeof validateObservedResearchRecordPlan>,
) {
  requireAdmission(
    item.observation?.status === 'reported_complete' &&
      plan.observation_digest === canonicalJsonDigest(item.observation) &&
      plan.binding.work_id === work.binding.lifecycle_work_id &&
      plan.binding.run_id === work.execution.run_id &&
      plan.binding.scope_id === work.binding.scope_id &&
      plan.binding.scope_digest === work.binding.work_source_revision &&
      plan.binding.config_digest === work.binding.config_digest &&
      plan.binding.issue_id === item.issue_id &&
      plan.binding.action_id === item.observation.action_id,
    'predecessor research normalization is pending or mismatched',
  );
}

function verifyPredecessorResearch(
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  work: NonNullable<HostStateSnapshot['work']>,
  item: MastraSessionLedgerState['items'][number],
) {
  if (!item.research_normalization) return;
  const plan = validateObservedResearchRecordPlan(item.research_normalization);

  const artifact = work.artifacts.find(
    (entry) =>
      entry.path === plan.record_path &&
      entry.sha256 === plan.record_sha256 &&
      entry.stage_id === item.request.stage_id,
  );

  requireAdmission(artifact, 'predecessor research normalization is pending or mismatched');
  verifyResearchBinding(work, item, plan);
  const bytes = access.readBytes(artifact.path, 'predecessor accepted research provenance');
  requireAdmission(digest(bytes) === artifact.sha256, 'predecessor canonical research artifact changed');
  // SAFETY: artifact bytes are JSON text by construction (sha256 rechecked above); the validators recheck shape and canonical membership.
  const candidate = JSON.parse(bytes.toString('utf8')) as CanonicalJsonValue;

  const record =
    artifact.schema === 'ResearchResult/v1'
      ? validateResearchResult(candidate)
      : artifact.schema === 'ResearchSynthesis/v1'
        ? validateResearchSynthesis(candidate)
        : null;

  requireAdmission(record !== null, 'predecessor normalized artifact has an unexpected contract');
  requireAdmission(
    record.digest === plan.result_digest &&
      record.work_item_id === work.binding.lifecycle_work_id &&
      record.source_revision === work.binding.work_source_revision &&
      record.scope_id === work.binding.scope_id,
    'predecessor normalized artifact authority differs',
  );
}

function verifyCorrection(prepared: PreparedAdmission, work: NonNullable<HostStateSnapshot['work']>) {
  const { access, scope, acceptance: newAcceptanceValue } = prepared;
  const oldAcceptanceBytes = access.readBytes(work.contracts.acceptance.path, 'unfinished predecessor acceptance');
  requireAdmission(
    digest(oldAcceptanceBytes) === work.contracts.acceptance.sha256,
    'predecessor acceptance artifact changed',
  );

  const oldAcceptanceValue: unknown = JSON.parse(oldAcceptanceBytes.toString('utf8'));
  requireAdmission(
    work.binding.ac_ids.every((id) => scope.ac_ids.includes(id)),
    'debug correction must carry unfinished predecessor acceptance',
  );
  requireAdmission(
    hasAcceptanceContracts(oldAcceptanceValue) &&
      oldAcceptanceValue.contracts.every((old) =>
        newAcceptanceValue.contracts.some(
          (current) => current.id === old.id && current.definition === old.definition && current.sr === old.sr,
        ),
      ) &&
      work.binding.implementation_paths.every((item) => scope.implementation_paths.includes(item)),
    'debug correction must preserve unfinished predecessor intent and scope',
  );
}

function predecessorScope(
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  work: NonNullable<HostStateSnapshot['work']>,
  nativeSessionHandle: string,
) {
  const priorScopeBytes = access.readBytes(work.contracts.scope.path, 'predecessor bound implementation scope');
  requireAdmission(digest(priorScopeBytes) === work.contracts.scope.sha256, 'predecessor scope artifact changed');
  const priorScopeValue: unknown = JSON.parse(priorScopeBytes.toString('utf8'));
  requireAdmission(
    isImplementationScopeArtifact(priorScopeValue) &&
      priorScopeValue.work_id === work.binding.lifecycle_work_id &&
      priorScopeValue.attribution.thread_id === nativeSessionHandle &&
      priorScopeValue.attribution.pointer.length > 0 &&
      !/\p{Cc}/u.test(priorScopeValue.attribution.pointer),
    'predecessor request attribution invalid',
  );

  return priorScopeValue;
}

function verifyPredecessor(
  prepared: PreparedAdmission,
  work: NonNullable<HostStateSnapshot['work']>,
  journal: MastraSessionLedgerState,
  requestPointer: string,
) {
  const {
    access,
    configDigest,
    input: { nativeSessionHandle, config, changeKind },
  } = prepared;

  requireAdmission(work.binding.config_digest === configDigest, 'predecessor configured rights are stale');
  const priorScope = predecessorScope(access, work, nativeSessionHandle);
  requireAdmission(priorScope.attribution.pointer === requestPointer, 'predecessor request attribution invalid');

  type PredecessorItem = MastraSessionLedgerState['items'][number];

  const items: PredecessorItem[] = [...journal.items, ...journal.completed.flatMap((wave) => wave.items)];
  requireAdmission(
    items.every((item) => {
      const assignment = config.workflows[work.binding.workflow_id]?.stages.find(
        (stage) => stage.id === item.request.stage_id,
      )?.assignments[item.request.assignment_index];

      const profile = assignment && config.agents.profiles[assignment.profile];

      verifyPredecessorResearch(access, work, item);

      return (
        assignment?.role === item.request.role &&
        profile &&
        (item.host_reservation
          ? completedSourceJournalObservationMatches(work, item)
          : eligibleReadonlyRelinquishment(config, item))
      );
    }),
    'predecessor active or reserved source effect prevents absorption',
  );

  if (changeKind === 'fix') verifyCorrection(prepared, work);
}

function eligiblePredecessor(prepared: PreparedAdmission, work: NonNullable<HostStateSnapshot['work']>) {
  const {
    input: { context },
    identity,
  } = prepared;

  return !(
    work.binding.lifecycle_work_id === context.work_id ||
    work.binding.repository_id !== identity.repository_id ||
    canonicalJsonDigest(work.binding.project_ids) !== canonicalJsonDigest(identity.project_ids) ||
    work.binding.integrations_digest !== identity.integrations_digest ||
    work.execution.status === 'complete' ||
    work.lifecycle.phase === 'COMPLETE' ||
    work.request_transition?.successor_work_id != null
  );
}

function ownedPredecessor(
  prepared: PreparedAdmission,
  work: NonNullable<HostStateSnapshot['work']>,
  ledger: HostStateSnapshot['ledger'],
) {
  const {
    identity,
    input: { nativeSessionHandle },
  } = prepared;

  const owners =
    ledger?.tickets.filter(
      (ticket) =>
        ticket.work_id === work.binding.lifecycle_work_id &&
        ticket.repository_id === identity.repository_id &&
        sameCoordinationStrings(ticket.project_ids, identity.project_ids) &&
        ticket.integrations_digest === identity.integrations_digest &&
        ['active', 'queued', 'blocked'].includes(ticket.status),
    ) ?? [];

  return owners.length > 0 && owners.every((ticket) => ticket.thread_id === nativeSessionHandle);
}

function discoverPredecessors(prepared: PreparedAdmission, before: HostStateSnapshot) {
  const {
    input: { store, nativeSessionHandle },
    access,
    identity,
    scope,
  } = prepared;

  const predecessors: Parameters<HostStateStore['admitSuccessorWork']>[0]['predecessors'][number][] = [];
  const workspace = store.readWorkspaceSnapshot();
  requireAdmission(
    canonicalJsonDigest(workspace.ledger_version) === canonicalJsonDigest(before.ledgerVersion),
    'coordination changed during successor discovery',
  );

  for (const prior of workspace.work) {
    const work = prior.work!;

    if (!eligiblePredecessor(prepared, work) || !ownedPredecessor(prepared, work, workspace.ledger)) continue;
    const priorScope = predecessorScope(access, work, nativeSessionHandle);

    if (priorScope.attribution.pointer === scope.attribution.pointer) continue;
    const priorIdentity = { ...identity, work_id: work.binding.lifecycle_work_id };
    const journal = store.readWorkSessionJournal(priorIdentity);
    requireAdmission(journal && prior.workVersion, 'predecessor bound journal unavailable');
    verifyPredecessor(prepared, work, journal.state, priorScope.attribution.pointer);
    predecessors.push({
      identity: priorIdentity,
      expectedWork: prior.workVersion,
      attempt: journal.attempt,
      expectedJournal: journal.version,
      requestPointer: priorScope.attribution.pointer,
    });
  }

  return predecessors;
}

function verifySuccessor(prepared: PreparedAdmission, initial: ReturnType<typeof initialWorkAndLedger>) {
  const { input, access, scope, source, sourceAuthorization, canonicalIntakePath, intakeBytes } = prepared;
  const { repositoryRoot } = input;
  const { nextWork, binding } = initial;
  verifyRetainedSource(prepared, nextWork);
  requireAdmission(
    digest(access.readBytes(input.scopePath, 'successor current scope')) === binding.scope_contract_digest &&
      digest(access.readBytes(input.acceptancePath, 'successor current acceptance')) ===
        binding.acceptance_manifest_digest &&
      snapshotDeclaredSources(access, scope.allowed_paths).digest === source.digest,
    'successor contracts or source changed before atomic admission',
  );

  if (sourceAuthorization !== null)
    requireAdmission(
      readLocalSourceWriteAuthorization(repositoryRoot, input.sourceAuthorizationPath!).sha256 ===
        sourceAuthorization.sha256,
      'successor source authorization changed before admission',
    );

  if (intakeBytes !== null && canonicalIntakePath !== null)
    requireAdmission(
      access.readBytes(canonicalIntakePath, 'canonical intake before admission').equals(intakeBytes),
      'canonical intake changed before admission',
    );
}

/** Admit a fresh task with same-work execution fencing, without reserving future files. */
export function admitLocalSessionWork(input: LocalWorkAdmissionInput) {
  const prepared = prepareAdmission(input);
  const { identity, source, scope } = prepared;
  const { store, nativeSessionHandle } = input;
  const before = store.readHostStateSnapshot(identity);

  if (before.work) {
    verifyRetry(prepared, before.work);

    return { host: before, source };
  }

  retainAdmission(prepared);
  const initial = initialWorkAndLedger(prepared, before);
  const { nextWork, nextLedger } = initial;
  const predecessors = discoverPredecessors(prepared, before);

  const host = store.admitSuccessorWork({
    expectedLedger: before.ledgerVersion,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    nextWork,
    nextLedger,
    nativeSessionHandle,
    requestPointer: scope.attribution.pointer,
    predecessors,
    verifySuccessor: () => verifySuccessor(prepared, initial),
    verifyCurrent: (work, journal, pointer) => verifyPredecessor(prepared, work, journal, pointer),
  });

  verifyRetainedSource(prepared, host.work!);

  return { host, source };
}

type WriterAdmission = {
  readonly repositoryRoot: string;
  readonly config: AgentRuntimeConfig;
  readonly store: HostStateStore;
  readonly identity: WorkIdentity;
  readonly nativeSessionHandle: string;
  readonly stageId: string;
  readonly assignmentIndex: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedSessionJournal?: { readonly attempt: number; readonly version: StateVersion };
};

function assertWriterAssignment(input: WriterAdmission, workflowId: string): void {
  const assignment = input.config.workflows[workflowId]?.stages.find((stage) => stage.id === input.stageId)
    ?.assignments[input.assignmentIndex];

  const profile = assignment && input.config.agents.profiles[assignment.profile];
  requireAdmission(
    profile?.mutation_scope === 'repository_source' &&
      input.config.agents.tool_policies[profile.tools_policy]?.source_write,
    'configured assignment is not a source writer',
  );
}

function writerQueuePosition(
  ledger: CoordinationLedger,
  prior: CoordinationTicket,
  resources: readonly string[],
  input: WriterAdmission,
) {
  const queued = ledger.tickets.find(
    (ticket) =>
      ticket.work_id === input.identity.work_id &&
      ticket.status === 'queued' &&
      ticket.thread_id === input.nativeSessionHandle &&
      sameCoordinationStrings(ticket.exclusive_resources, resources),
  );

  const ticketId =
    queued?.ticket_id ??
    'writer-ticket-' + canonicalJsonDigest({ prior: prior.ticket_id, sequence: ledger.next_sequence }).slice(0, 40);

  const sequence = queued?.sequence ?? ledger.next_sequence;

  const requested = new Set(resources.map((item) => item.toLowerCase()));

  const conflicts = ledger.tickets.some(
    (ticket) =>
      ticket.ticket_id !== ticketId &&
      ticket.ticket_id !== prior.ticket_id &&
      ticket.sequence < sequence &&
      ['queued', 'active', 'ready_for_handoff', 'blocked'].includes(ticket.status) &&
      ticket.exclusive_resources.some((resource) => requested.has(resource.toLowerCase())),
  );

  return { queued, ticketId, sequence, conflicts };
}

function writerSnapshot(input: WriterAdmission) {
  const before = input.store.readHostStateSnapshot(input.identity);
  const work = before.work;
  const ledger = before.ledger;
  requireAdmission(
    work && ledger && work.lease && work.execution.status === 'active',
    'source writer admission is unavailable',
  );
  requireAdmission(
    canonicalJsonDigest(before.workVersion) === canonicalJsonDigest(input.expectedWork) &&
      canonicalJsonDigest(before.ledgerVersion) === canonicalJsonDigest(input.expectedLedger),
    'source writer admission CAS changed',
  );

  assertWriterAssignment(input, work.binding.workflow_id);
  requireAdmission(
    work.binding.config_digest === runtimeConfigDigest(input.config) &&
      work.lease.thread_id === input.nativeSessionHandle,
    'source writer configuration or owner changed',
  );

  return { before, work, ledger, lease: work.lease };
}

type WriterSnapshot = ReturnType<typeof writerSnapshot>;

function writerSources(input: WriterAdmission, { before, work }: WriterSnapshot) {
  const sourceAttempt = input.expectedSessionJournal?.attempt;

  const sourceRootInput: Parameters<typeof resolveCurrentTaskSourceFileRoot>[0] = {
    store: input.store,
    host: before,
    canonicalHostRoot: input.repositoryRoot,
  };

  if (sourceAttempt !== undefined) Object.assign(sourceRootInput, { attempt: sourceAttempt });

  const sourceRoot = resolveCurrentTaskSourceFileRoot(sourceRootInput),
    sourceAccess = requireSafeRepositoryAccess(sourceRoot),
    source = snapshotDeclaredSources(sourceAccess, work.lifecycle.scope.allowed_paths);

  return { sourceAccess, source };
}

function writerAuthority(input: WriterAdmission, work: WriterSnapshot['work'], sourceDigest: string) {
  const correctiveJournal =
    work.lifecycle.assurance.correction_count > 0 ? input.store.readWorkSessionJournal(input.identity) : null;

  const correctiveState = correctiveJournal?.state;

  const authority = correctiveState
    ? validateWorkSessionBindingAndReturnCorrectiveAuthority(work, correctiveState, input.repositoryRoot)
    : null;

  requireAdmission(
    work.lifecycle.assurance.correction_count === 0 || authority?.stage_ids.includes(input.stageId),
    'source writer stage is outside the current correction',
  );
  requireAdmission(
    correctiveState
      ? correctiveState.corrective_execution?.correction_generation === work.lifecycle.assurance.correction_count &&
          correctiveState.source_scope?.digest === sourceDigest &&
          Boolean(
            input.expectedSessionJournal &&
            canonicalJsonDigest(correctiveJournal!.version) ===
              canonicalJsonDigest(input.expectedSessionJournal.version),
          )
      : sourceDigest === work.binding.work_source_revision,
    'declared source changed before source writer acquisition',
  );

  return authority;
}

function writerPredecessor(input: WriterAdmission, { work, ledger, lease }: WriterSnapshot) {
  const prior = ledger.tickets.find((ticket) => ticket.ticket_id === lease.ticket_id);
  requireAdmission(
    prior?.status === 'active' &&
      prior.work_id === input.identity.work_id &&
      prior.repository_id === input.identity.repository_id &&
      prior.integrations_digest === input.identity.integrations_digest &&
      sameCoordinationStrings(prior.project_ids, input.identity.project_ids) &&
      prior.thread_id === input.nativeSessionHandle &&
      prior.generation === lease.generation &&
      prior.source_revision === work.binding.work_source_revision,
    'source writer lease ticket changed',
  );

  return prior;
}

function prepareWriterTicket(
  input: WriterAdmission,
  ledger: CoordinationLedger,
  prior: CoordinationTicket,
  resources: string[],
  sourceDigest: string,
) {
  const { queued, ticketId, sequence, conflicts } = writerQueuePosition(ledger, prior, resources, input);

  if (conflicts && queued) throw new Error('source writer ownership is queued behind an earlier exclusive resource');
  const now = new Date().toISOString();
  const expiry = new Date(Date.now() + 60 * 60 * 1000).toISOString();
  const claimId = 'writer-claim-' + canonicalJsonDigest({ ticketId, source: sourceDigest }).slice(0, 40);

  const ticket = {
    ...prior,
    ticket_id: ticketId,
    sequence,
    generation: queued?.generation ?? ledger.open_generation,
    contour_keys: [...new Set([...prior.contour_keys, ...resources])],
    exclusive_resources: resources,
    status: conflicts ? ('queued' as const) : ('active' as const),
    claim_ids: conflicts ? [] : [claimId],
    expires_at: conflicts ? null : expiry,
    active_resources: conflicts ? [] : resources,
    blocked_resources: conflicts ? resources : [],
    created_at: queued?.created_at ?? now,
  };

  return { queued, ticketId, conflicts, ticket, now, claimId, expiry };
}

type WriterTicket = ReturnType<typeof prepareWriterTicket>;

function writerLedger(
  input: WriterAdmission,
  { ledger, work }: WriterSnapshot,
  prior: CoordinationTicket,
  promotion: WriterTicket,
) {
  const { queued, ticketId, conflicts, ticket, now, claimId, expiry } = promotion;
  const resources = ticket.exclusive_resources;

  const releasedPrior = {
    ...prior,
    status: 'released' as const,
    active_resources: [],
    blocked_resources: [],
    expires_at: null,
  };

  return {
    ...ledger,
    revision: ledger.revision + 1,
    next_sequence: ledger.next_sequence + (queued ? 0 : 1),
    tickets: [
      ...ledger.tickets.map((item) =>
        item.ticket_id === ticketId ? ticket : !conflicts && item.ticket_id === prior.ticket_id ? releasedPrior : item,
      ),
      ...(queued ? [] : [ticket]),
    ],
    claims: [
      ...ledger.claims.map((claim) =>
        !conflicts && claim.ticket_id === prior.ticket_id && claim.status === 'active'
          ? { ...claim, status: 'released' as const, renewed_at: now }
          : claim,
      ),
      ...(conflicts
        ? []
        : [
            {
              schema: 'WorkstreamClaim/v1' as const,
              claim_id: claimId,
              ticket_id: ticketId,
              work_id: ticket.work_id,
              thread_id: ticket.thread_id,
              generation: ticket.generation,
              resources,
              lease_expires_at: expiry,
              status: 'active' as const,
              created_at: now,
              renewed_at: now,
            },
          ]),
    ],
    operations: [
      ...ledger.operations,
      ...(conflicts
        ? []
        : [
            {
              schema: 'CoordinationOperation/v1' as const,
              operation_id: 'writer-admission-release-' + ticketId,
              kind: 'release' as const,
              ticket_id: prior.ticket_id,
              work_id: prior.work_id,
              thread_id: prior.thread_id,
              source_revision: prior.source_revision,
              resources: [...prior.exclusive_resources],
              from_ledger_revision: ledger.revision,
              to_ledger_revision: ledger.revision + 1,
              decided_by: input.nativeSessionHandle,
              decision_pointer: work.contracts.scope.path,
              created_at: now,
            },
          ]),
    ],
  };
}

function commitWriterLease(
  input: WriterAdmission,
  state: WriterSnapshot,
  prior: CoordinationTicket,
  promotion: WriterTicket,
) {
  const { before, work } = state;
  const { ticketId, ticket, conflicts } = promotion;
  const nextLedger = writerLedger(input, state, prior, promotion);

  const hostStateInput = {
    expectedWork: input.expectedWork,
    expectedLedger: input.expectedLedger,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
  };

  if (input.expectedSessionJournal)
    Object.assign(hostStateInput, { expectedSessionJournal: input.expectedSessionJournal });

  const completedHostStateInput: Parameters<HostStateStore['compareAndSwapHostState']>[0] = Object.assign(
    hostStateInput,
    {
      nextWork: {
        ...work,
        revision: work.revision + 1,
        lifecycle: { ...work.lifecycle, revision: work.revision + 1 },
        lease: conflicts
          ? work.lease
          : { ticket_id: ticketId, thread_id: ticket.thread_id, generation: ticket.generation },
      },
      nextLedger,
    },
  );

  const host = input.store.compareAndSwapHostState(completedHostStateInput);

  if (conflicts) throw new Error('source writer ownership is queued behind an earlier exclusive resource');

  return host;
}

/** Queue or acquire exact ownership immediately before the configured source writer is issued. */
export function acquireLocalSourceWriterLease(input: WriterAdmission): HostStateSnapshot {
  const state = writerSnapshot(input);
  const { before, work, ledger } = state;
  const { sourceAccess, source } = writerSources(input, state);
  const authority = writerAuthority(input, work, source.digest);

  const reconciled = input.store.reconcileCompletedSourceOwnership({
    identity: input.identity,
    nativeSessionHandle: input.nativeSessionHandle,
    verifyCurrent: () =>
      requireAdmission(
        runtimeConfigDigest(input.config) === work.binding.config_digest &&
          snapshotDeclaredSources(sourceAccess, work.lifecycle.scope.allowed_paths).digest === source.digest,
        'completed source ownership changed before reconciliation',
      ),
  });

  if (reconciled.workVersion?.digest !== before.workVersion?.digest)
    return acquireLocalSourceWriterLease({
      ...input,
      expectedWork: reconciled.workVersion!,
      expectedLedger: reconciled.ledgerVersion!,
    });
  const prior = writerPredecessor(input, state);

  const paths = authority
    ? correctiveImplementationPaths(work, authority.allowed_paths)
    : work.binding.implementation_paths;

  const resources = [
    ...paths.map((item) => 'file:' + item),
    ...prior.exclusive_resources.filter((resource) => !resource.startsWith('file:')),
  ].sort();

  if (prior.exclusive_resources.some((resource) => resource.startsWith('file:'))) {
    requireAdmission(
      prior.blocked_resources.length === 0 &&
        includesAll(prior.active_resources, resources) &&
        Date.parse(prior.expires_at ?? '') > Date.now(),
      'source writer exact ownership is stale',
    );

    return before;
  }

  return commitWriterLease(input, state, prior, prepareWriterTicket(input, ledger, prior, resources, source.digest));
}
