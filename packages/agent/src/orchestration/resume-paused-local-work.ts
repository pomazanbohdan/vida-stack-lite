import { readHistoricalObservedActivationUse } from '../research-decision.js';
import { runtimeConfigDigest, type AgentRuntimeConfig } from '../config/runtime-config.js';
import { configuredReadonlyAssignment } from './final-assurance.js';
import { validateResearchJournalItem } from './mastra-session-ledger-codec.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import { terminalReleaseId, type terminalRolloverRequests } from '../contracts/terminal-owner-release-request.js';
import type { HostStateStore, StateVersion, WorkIdentity, WorkState } from '../host-state.js';
import type { MastraSessionLedger, MastraSessionLedgerState } from './persistent-session-handoff.js';
import { sameCoordinationStrings, ticketReleaseId, type CoordinationLedger } from '../contracts/envelopes.js';
import { isNumberValue, isStringValue, isStringArrayValue } from '../contracts/predicate-primitives.js';

function requireResume(condition: {} | null | undefined, message: string): asserts condition {
  if (!condition) throw new Error(`paused local work resume: ${message}`);
}

const same = (left: unknown, right: unknown): boolean => canonicalJsonDigest(left) === canonicalJsonDigest(right);

type ReleasedTicket = CoordinationLedger['tickets'][number];

type ReleasedClaim = CoordinationLedger['claims'][number];

type ReleaseOperation = CoordinationLedger['operations'][number];

function assertReleasedClaim(ticket: ReleasedTicket, claim: ReleasedClaim): void {
  requireResume(
    ticket.claim_ids.length === 1 &&
      ticket.claim_ids[0] === claim.claim_id &&
      claim.work_id === ticket.work_id &&
      claim.thread_id === ticket.thread_id &&
      claim.generation === ticket.generation &&
      sameCoordinationStrings(claim.resources, ticket.exclusive_resources),
    'released owner claim provenance differs',
  );
}

function assertOwnerRelease(ticket: ReleasedTicket, release: ReleaseOperation): void {
  requireResume(
    release.work_id === ticket.work_id &&
      release.thread_id === ticket.thread_id &&
      release.decided_by === ticket.thread_id &&
      release.source_revision === ticket.source_revision &&
      Array.isArray(release.resources) &&
      sameCoordinationStrings(release.resources, ticket.exclusive_resources),
    'released owner provenance differs',
  );
}

type ReleaseHistory = Pick<CoordinationLedger, 'revision' | 'tickets' | 'claims' | 'operations'>;

function assertReleaseHistory(ledger: ReleaseHistory, ticket: ReleasedTicket, release: ReleaseOperation): void {
  const from = release.from_ledger_revision,
    to = release.to_ledger_revision;

  requireResume(
    isNumberValue(from) &&
      Number.isSafeInteger(from) &&
      from >= 1 &&
      isNumberValue(to) &&
      Number.isSafeInteger(to) &&
      to === from + 1 &&
      to <= ledger.revision,
    'released owner revision interval differs',
  );
  requireResume(
    ledger.operations.filter((operation) => operation.ticket_id === ticket.ticket_id && operation.kind === 'release')
      .length === 1 &&
      ledger.claims.filter((claim) => claim.ticket_id === ticket.ticket_id).length === 1 &&
      !ledger.operations.some(
        (operation) =>
          operation.ticket_id === ticket.ticket_id &&
          (!isNumberValue(operation.to_ledger_revision) || operation.to_ledger_revision > to),
      ),
    'released owner retained history differs',
  );
}

function permitsReleasedResources(allowed: readonly string[], resources: readonly string[], workId: string): boolean {
  const permitted = resources.length > 1 ? new Set(allowed) : undefined;
  const execution = 'execution:' + workId;

  return resources.every(
    (resource) =>
      (permitted?.has(resource) ?? allowed.includes(resource)) &&
      (resource.startsWith('file:') || resource === execution),
  );
}

function resolvePausedLocalRelease(
  allowedResources: readonly string[],
  ledger: ReleaseHistory,
  identity: WorkIdentity,
  nativeSessionHandle: string,
  sourceDigest: string,
  ticketId?: string,
  terminal = false,
) {
  const prior = ledger.tickets.findLast(
    (ticket) =>
      (ticketId === undefined || ticket.ticket_id === ticketId) &&
      ticket.work_id === identity.work_id &&
      ticket.repository_id === identity.repository_id &&
      same(ticket.project_ids, identity.project_ids) &&
      ticket.integrations_digest === identity.integrations_digest &&
      ticket.thread_id === nativeSessionHandle &&
      ticket.status === 'released',
  );

  const release = ledger.operations.find(
    (operation) =>
      operation.ticket_id === prior?.ticket_id &&
      operation.kind === 'release' &&
      operation.thread_id === nativeSessionHandle,
  );

  const oldClaim = ledger.claims.find((claim) => claim.ticket_id === prior?.ticket_id && claim.status === 'released');
  requireResume(
    prior &&
      release &&
      oldClaim &&
      prior.source_revision === sourceDigest &&
      permitsReleasedResources(allowedResources, prior.exclusive_resources, identity.work_id),
    'no exact owner-attributed released ticket is available',
  );
  assertReleasedClaim(prior, oldClaim);
  requireResume(
    isStringValue(release.operation_id) &&
      !release.operation_id.startsWith('stopped-source-release-') &&
      terminal === release.operation_id.startsWith('terminal-owner-release-') &&
      !release.operation_id.startsWith('writer-admission-release-'),
    'stopped release requires writer correction',
  );
  assertOwnerRelease(prior, release);
  assertReleaseHistory(ledger, prior, release);

  return { prior, oldClaim };
}

export function validatePausedLocalReleaseProvenance(
  allowedResources: readonly string[],
  ledger: ReleaseHistory,
  identity: WorkIdentity,
  nativeSessionHandle: string,
  sourceDigest: string,
  ticketId: string,
) {
  requireResume(ticketId, 'exact released ticket is required');

  return resolvePausedLocalRelease(allowedResources, ledger, identity, nativeSessionHandle, sourceDigest, ticketId);
}

export function assertNoPausedLocalContenders(activeLedger: CoordinationLedger, prior: ReleasedTicket): void {
  const resources = new Set(prior.exclusive_resources);

  const overlaps = activeLedger.tickets.some(
    (ticket) =>
      ['active', 'queued', 'ready_for_handoff', 'blocked'].includes(ticket.status) &&
      ticket.exclusive_resources.some((resource) => resources.has(resource)),
  );

  requireResume(!overlaps, 'overlapping earlier owner must be queued or reconciled');
}

/** Select the same proven released owner before intent publication and lease reacquisition. */
function selectPausedLocalOwner(
  work: WorkState,
  ledger: CoordinationLedger,
  identity: WorkIdentity,
  nativeSessionHandle: string,
  sourceDigest: string,
) {
  const owner = resolvePausedLocalRelease(
    work.binding.allowed_resources,
    ledger,
    identity,
    nativeSessionHandle,
    sourceDigest,
  );

  assertNoPausedLocalContenders(ledger, owner.prior);

  return owner;
}

type PauseProof =
  | { journalDigest: string; writer: { action_id: string; writer_ticket_id: string }; work: WorkState }
  | { journalDigest: string }
  | { retainedReleaseId: string }
  | { terminal: ReturnType<typeof terminalRolloverRequests>[number]['proof']; attempt: number; journalDigest: string };

export function drainedWriterReleaseId(ticket: string, action: string, journal: string, decision: string) {
  return 'settled-writer-release-' + canonicalJsonDigest({ ticket, action, journal, decision }).slice(0, 40);
}

function matchesPauseRelease(op: ReleaseOperation, proof: Exclude<PauseProof, { terminal: unknown }>) {
  const id = op.operation_id;

  if (
    !isStringValue(op.decision_pointer) ||
    !isStringValue(id) ||
    !/^(?:session|completed-readonly|settled-writer|settled-research|unissued-owner|readonly-bookkeeping)-release-[a-f0-9]{40}$/.test(
      id,
    )
  )
    return false;

  if ('retainedReleaseId' in proof) return id === proof.retainedReleaseId;

  if ('writer' in proof && proof.writer.writer_ticket_id === op.ticket_id)
    return (
      id ===
      drainedWriterReleaseId(
        proof.writer.writer_ticket_id,
        proof.writer.action_id,
        proof.journalDigest,
        op.decision_pointer,
      )
    );

  if ('writer' in proof && !/^(?:session|settled-writer)-release-/.test(id)) return false;

  return ['next_work', 'linked_correction'].some((requestIntent) =>
    id.endsWith(
      canonicalJsonDigest({
        work_id: op.work_id,
        nativeSessionHandle: op.thread_id,
        userRequestPointer: op.decision_pointer,
        requestIntent,
        journal: proof.journalDigest,
      }).slice(0, 40),
    ),
  );
}

const ambiguousPause = 'rollover needs exactly one released ticket for this pause';

function checkedPauseRow(ticket: ReleasedTicket, history: ReleaseHistory) {
  const op = history.operations.find((entry) => entry.kind === 'release')!;
  const claim = history.claims[0];

  requireResume(op.decided_by === ticket.thread_id, ambiguousPause);
  assertOwnerRelease(ticket, op);

  if (claim) {
    requireResume(claim.status === 'released', ambiguousPause);
    assertReleasedClaim(ticket, claim);
    assertReleaseHistory(history, ticket, op);
  } else requireResume(!ticket.claim_ids.length && history.operations.length === 1, ambiguousPause);

  return { ticket, op, claim };
}

type PauseRow = ReturnType<typeof checkedPauseRow>;

function handoffCancellationPrefix({ ticket, op }: PauseRow, next: PauseRow) {
  const target = next.ticket.ticket_id;
  const terminalPrefix = 'source-terminal-release-' + target + '-';

  const terminal =
    target.startsWith('execution-ticket-') && op.operation_id === ticketReleaseId(terminalPrefix, ticket.ticket_id);

  requireResume(
    ticket.sequence < next.ticket.sequence &&
      isNumberValue(op.to_ledger_revision) &&
      isNumberValue(next.op.from_ledger_revision) &&
      op.to_ledger_revision <= next.op.from_ledger_revision &&
      ((target.startsWith('writer-ticket-') && op.operation_id === 'writer-admission-release-' + target) || terminal),
    ambiguousPause,
  );

  return terminal ? terminalPrefix : undefined;
}

function assertPausePeer(ticket: ReleasedTicket, pause: ReleasedTicket) {
  requireResume(
    ticket.repository_id === pause.repository_id &&
      same(ticket.project_ids, pause.project_ids) &&
      ticket.integrations_digest === pause.integrations_digest &&
      ticket.thread_id === pause.thread_id &&
      ticket.source_revision === pause.source_revision &&
      ticket.generation === pause.generation,
    ambiguousPause,
  );
}

/** A claimless queue cancellation is not an owner. Every earlier owner must hand off to the next one. */
function linkedPauseOwner(
  candidates: ReleasedTicket[],
  operations: ReadonlyMap<unknown, ReleaseOperation[]>,
  claims: Map<string, ReleasedClaim[]>,
  revision: number,
) {
  const rows = candidates.map((ticket) =>
    checkedPauseRow(ticket, {
      revision,
      tickets: [ticket],
      operations: operations.get(ticket.ticket_id)!,
      claims: claims.get(ticket.ticket_id) ?? [],
    }),
  );

  const owners = rows.filter((row) => row.claim).sort((a, b) => a.ticket.sequence - b.ticket.sequence);
  const pause = owners.at(-1);
  requireResume(pause, ambiguousPause);
  const cancellations = new Map<unknown, { op: ReleaseOperation; prefix: string }>();
  cancellations.set(pause.op.from_ledger_revision, { op: pause.op, prefix: pause.op.operation_id + '-' });

  for (const [index, row] of owners.entries()) {
    const next = owners[index + 1];

    if (!next) break;
    const prefix = handoffCancellationPrefix(row, next);

    if (prefix) cancellations.set(row.op.from_ledger_revision, { op: row.op, prefix });
  }

  for (const { ticket, op, claim } of rows) {
    assertPausePeer(ticket, pause.ticket);

    if (claim) continue;
    const parent = cancellations.get(op.from_ledger_revision);
    requireResume(
      parent &&
        op.operation_id === ticketReleaseId(parent.prefix, ticket.ticket_id) &&
        op.decision_pointer === parent.op.decision_pointer &&
        op.to_ledger_revision === parent.op.to_ledger_revision,
      ambiguousPause,
    );
  }

  return pause.ticket;
}

function checkTerminalOwnerRelease(
  proof: Extract<PauseProof, { terminal: object }>,
  identity: WorkIdentity,
  ticket: ReleasedTicket,
  oldClaim: ReleasedClaim,
  release: ReleaseOperation,
) {
  requireResume(
    isStringValue(release.decision_pointer) &&
      release.from_ledger_revision === proof.terminal.fromRevision &&
      release.operation_id ===
        terminalReleaseId({
          requestDigest: proof.terminal.requestDigest,
          kind: proof.terminal.kind,
          requestIntent: proof.terminal.requestIntent,
          work_id: identity.work_id,
          attempt: proof.attempt,
          nativeSessionHandle: ticket.thread_id,
          userRequestPointer: release.decision_pointer,
          journal: proof.journalDigest,
          ownerTicketId: ticket.ticket_id,
          ownerClaimId: oldClaim.claim_id,
          ownerGeneration: ticket.generation,
        }),
    'terminal owner release proof differs',
  );
}

type WriterPauseProof = Extract<PauseProof, { writer: object }>;

function writerResourcesMatch(writer: ReleasedTicket, proof: WriterPauseProof): boolean {
  const allowed = new Set(proof.work.binding.allowed_resources);
  const resources = new Set(writer.exclusive_resources);
  const result = proof.work.execution.assignment_attempts[0]?.result;

  return (
    writer.exclusive_resources.every((resource) => allowed.has(resource)) &&
    isPlainRecord(result) &&
    isStringArrayValue(result.changed_paths) &&
    result.changed_paths.every((path) => resources.has('file:' + path))
  );
}

function checkWriterHandoff(
  proof: WriterPauseProof,
  identity: WorkIdentity,
  ticket: ReleasedTicket,
  candidates: ReleasedTicket[],
  operations: ReadonlyMap<unknown, ReleaseOperation[]>,
) {
  const prior = proof.writer.writer_ticket_id;
  const writer = candidates.find((entry) => entry.ticket_id === prior);
  const attempt = proof.work.execution.assignment_attempts[0];
  const target = 'execution-ticket-' + canonicalJsonDigest({ prior, action: proof.writer.action_id }).slice(0, 40);

  requireResume(
    writer &&
      attempt &&
      writer.claim_ids.length === 1 &&
      attempt.lease.ticket_id === prior &&
      writer.generation === attempt.lease.generation &&
      writer.thread_id === attempt.lease.thread_id &&
      writerResourcesMatch(writer, proof),
    'writer postimage handoff differs',
  );

  // A drain closes the original ticket directly. matchesPauseRelease binds its exact report.
  if (ticket.ticket_id === prior) return;

  requireResume(
    ticket.ticket_id === target &&
      sameCoordinationStrings(ticket.exclusive_resources, ['execution:' + identity.work_id]) &&
      operations
        .get(prior)
        ?.some(
          (op) =>
            op.kind === 'release' &&
            op.operation_id === ticketReleaseId('source-terminal-release-' + target + '-', prior),
        ),
    'writer postimage handoff differs',
  );
}

/** Index one closed segment. Keep every operation and claim for the selected ticket in Ledger order. */
export function rolloverReleaseSelector(ledger: CoordinationLedger) {
  const tickets = Map.groupBy(ledger.tickets, (ticket) => ticket.work_id);
  const operations = Map.groupBy(ledger.operations, (operation) => operation.ticket_id);
  const claims = Map.groupBy(ledger.claims, (claim) => claim.ticket_id);

  return (allowedResources: readonly string[], identity: WorkIdentity, sourceDigest: string, proof: PauseProof) => {
    const candidates = (tickets.get(identity.work_id) ?? []).filter((ticket) => ticket.status === 'released');
    requireResume(
      candidates.length &&
        candidates.every((ticket) => operations.get(ticket.ticket_id)?.some((op) => op.kind === 'release')),
      ambiguousPause,
    );

    const ticket =
      candidates.length === 1 ? candidates[0]! : linkedPauseOwner(candidates, operations, claims, ledger.revision);

    const release = operations.get(ticket.ticket_id)!.find((op) => op.kind === 'release')!;

    requireResume(
      release.decided_by === ticket.thread_id && ('terminal' in proof || matchesPauseRelease(release, proof)),
      'retainedReleaseId' in proof ? 'paused release locator differs from its archived release' : ambiguousPause,
    );

    const history = {
      revision: ledger.revision,
      tickets: candidates,
      claims: claims.get(ticket.ticket_id) ?? [],
      operations: operations.get(ticket.ticket_id)!,
    };

    const { oldClaim } = resolvePausedLocalRelease(
      allowedResources,
      history,
      identity,
      ticket.thread_id,
      sourceDigest,
      ticket.ticket_id,
      'terminal' in proof,
    );

    if ('terminal' in proof) checkTerminalOwnerRelease(proof, identity, ticket, oldClaim, release);

    if ('writer' in proof) checkWriterHandoff(proof, identity, ticket, candidates, operations);

    const releaseOperationId = release.operation_id;
    requireResume(isStringValue(releaseOperationId), 'released owner operation identity is missing');

    return { ticket_id: ticket.ticket_id, claim_id: oldClaim.claim_id, release_operation_id: releaseOperationId };
  };
}

type ArchivedPausedRelease = NonNullable<ReturnType<HostStateStore['readPausedReleaseArchive']>>;

export type PausedReleaseArchiveReader = (
  point: Parameters<HostStateStore['readPausedReleaseArchive']>[0],
) => ArchivedPausedRelease | undefined;

/** The archive proves an exactly linked pause; without a link the release must be in the active Ledger. */
export function selectLinkedPausedLocalOwner(
  work: WorkState,
  activeLedger: CoordinationLedger,
  input: { readonly identity: WorkIdentity; readonly nativeSessionHandle: string; readonly sourceDigest: string },
  archived: ArchivedPausedRelease | undefined,
  state: MastraSessionLedgerState,
) {
  requireResume(
    !archived ||
      !state.items.some((item) => item.issue_id !== null && item.observation === null && item.research_activation),
    'archived pending research cannot resume',
  );

  return archived
    ? selectArchivedPausedLocalOwner(work, activeLedger, input, archived)
    : selectPausedLocalOwner(work, activeLedger, input.identity, input.nativeSessionHandle, input.sourceDigest);
}

export function hasPreparedActivations(state: MastraSessionLedgerState) {
  return state.research_wave_exposure === 'preparing' && state.items.some((item) => item.research_activation);
}

type OwnerLease = NonNullable<WorkState['lease']>;

function preparedItem(
  work: WorkState,
  state: MastraSessionLedgerState,
  config: AgentRuntimeConfig,
  item: MastraSessionLedgerState['items'][number],
) {
  const { request } = item;
  const stage = config.workflows[work.binding.workflow_id]?.stages.find((entry) => entry.id === request.stage_id);
  requireResume(
    request.workflow_id === work.binding.workflow_id &&
      request.run_id === state.run_id &&
      request.config_digest === work.binding.config_digest &&
      request.scope_digest === work.binding.work_source_revision &&
      stage?.produces.includes('ResearchResult/v1') &&
      configuredReadonlyAssignment(config, request),
    'prepared research assignment differs',
  );

  return (
    item.issue_id &&
    !item.observation &&
    !item.host_reservation &&
    !item.research_normalization &&
    validateResearchJournalItem(item, state)
  );
}

function assertPreparedOwner(
  work: WorkState,
  lease: OwnerLease,
  binding: NonNullable<MastraSessionLedgerState['items'][number]['research_activation']>['plan']['binding'],
) {
  requireResume(
    binding.lease_ticket_id === lease.ticket_id &&
      binding.lease_generation === lease.generation &&
      binding.lease_thread_id === lease.thread_id &&
      binding.scope_id === work.binding.scope_id &&
      binding.source_revision === work.binding.work_source_revision &&
      binding.source_scope_digest === work.binding.work_source_revision,
    'prepared activation owner differs',
  );
}

export function verifyPreparedActivations(
  work: WorkState,
  state: MastraSessionLedgerState,
  lease: OwnerLease,
  root: string,
  config: AgentRuntimeConfig,
) {
  requireResume(
    state.research_wave_exposure === 'preparing' &&
      state.work_id === work.binding.lifecycle_work_id &&
      state.run_id === work.execution.run_id &&
      runtimeConfigDigest(config) === work.binding.config_digest &&
      work.lifecycle.source_revision === work.binding.work_source_revision &&
      !work.execution.assignment_attempts.length &&
      state.source_scope?.digest === work.binding.work_source_revision,
    'prepared research authority differs',
  );

  for (const item of state.items) {
    requireResume(preparedItem(work, state, config, item), 'prepared research item differs');
    const activation = item.research_activation;

    if (!activation) continue;
    const { binding } = activation.plan;
    assertPreparedOwner(work, lease, binding);
    readHistoricalObservedActivationUse({
      root,
      feature: config.research_decision,
      plan: activation.plan,
      use: activation.use,
    });
  }
}

export function rebindPreparedActivations(state: MastraSessionLedgerState, lease: OwnerLease, generation: number) {
  const items = state.items.map((item) => {
    const activation = item.research_activation;

    if (!activation) return item;
    const { digest: _previous, ...prior } = activation.plan;

    const body = {
      ...prior,
      binding: {
        ...prior.binding,
        lease_ticket_id: lease.ticket_id,
        lease_thread_id: lease.thread_id,
        lease_generation: lease.generation,
        maintenance_generation: generation,
      },
    };

    return {
      ...item,
      research_activation: { use: activation.use, plan: { ...body, digest: canonicalJsonDigest(body) } },
    };
  });

  return { ...state, items };
}

/** Archived rows prove only the release; rights and contenders stay with the active Ledger. */
export function selectArchivedPausedLocalOwner(
  work: WorkState,
  activeLedger: CoordinationLedger,
  input: { readonly identity: WorkIdentity; readonly nativeSessionHandle: string; readonly sourceDigest: string },
  archived: ArchivedPausedRelease,
) {
  const owner = validatePausedLocalReleaseProvenance(
    work.binding.allowed_resources,
    archived.ledger,
    input.identity,
    input.nativeSessionHandle,
    input.sourceDigest,
    archived.locator.ticket_id,
  );

  requireResume(
    owner.oldClaim.claim_id === archived.locator.claim_id &&
      archived.ledger.operations.some(
        (operation) =>
          operation.operation_id === archived.locator.release_operation_id &&
          operation.kind === 'release' &&
          operation.ticket_id === owner.prior.ticket_id,
      ),
    'paused release locator differs from its archived release',
  );
  assertNoPausedLocalContenders(activeLedger, owner.prior);

  return owner;
}

interface ResumeInput {
  readonly store: HostStateStore;
  readonly ledger: MastraSessionLedger;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly expectedWork: StateVersion;
  readonly expectedLedger: StateVersion;
  readonly expectedJournal: StateVersion;
  readonly nativeSessionHandle: string;
  readonly configDigest: string;
  readonly sourceDigest: string;
  readonly now?: string;
}

function readPausedOwner(input: ResumeInput) {
  const host = input.store.readHostStateSnapshot(input.identity);
  const journal = input.ledger.resume(input.identity.work_id, input.attempt);
  requireResume(
    host.work &&
      host.ledger &&
      host.workVersion &&
      host.ledgerVersion &&
      journal &&
      same(host.workVersion, input.expectedWork) &&
      same(host.ledgerVersion, input.expectedLedger) &&
      same(journal.version, input.expectedJournal),
    'exact paused owner CAS tuple changed',
  );

  return {
    work: host.work,
    ledger: host.ledger,
    workVersion: host.workVersion,
    maintenanceGeneration: host.maintenanceGeneration,
    journal,
  };
}

function validatePausedAuthority(input: ResumeInput, work: WorkState, journal: MastraSessionLedgerState) {
  requireResume(
    work.request_transition?.successor_work_id == null,
    'superseded predecessor must continue through its admitted successor',
  );
  requireResume(
    work.lease === null &&
      work.execution.status === 'suspended' &&
      work.lifecycle.phase !== 'COMPLETE' &&
      work.binding.config_digest === input.configDigest &&
      work.binding.work_source_revision === input.sourceDigest &&
      same(work.binding.project_ids, input.identity.project_ids) &&
      work.binding.integrations_digest === input.identity.integrations_digest &&
      work.execution.run_id === journal.run_id &&
      journal.source_scope?.digest === input.sourceDigest &&
      !work.execution.assignment_attempts.some(
        (attempt) => attempt.status === 'started' || attempt.status === 'uncertain',
      ),
    'paused work authority or scoped source changed',
  );
}

/** Reacquire exact source rights after a cooperative pause; never infer release from expiry. */
export function resumePausedLocalWork(input: ResumeInput) {
  const host = readPausedOwner(input);
  const { work, journal } = host;
  validatePausedAuthority(input, work, journal.state);

  const archived = input.store.readPausedReleaseArchive({
    identity: { ...input.identity, project_ids: [...input.identity.project_ids] },
    attempt: input.attempt,
    run_id: journal.state.run_id,
    work_version: host.workVersion,
    journal_version: journal.version,
  });

  const prepared = hasPreparedActivations(journal.state);
  requireResume(!prepared || archived, 'prepared activation requires an archived release');

  const { prior, oldClaim } =
    prepared && archived
      ? selectArchivedPausedLocalOwner(work, host.ledger, input, archived)
      : selectLinkedPausedLocalOwner(work, host.ledger, input, archived, journal.state);

  const now = input.now ?? new Date().toISOString();
  requireResume(Number.isFinite(Date.parse(now)), 'resume timestamp invalid');
  const sequence = host.ledger.next_sequence;
  const generation = host.ledger.open_generation;

  const ticketId =
    'ticket-' +
    canonicalJsonDigest({
      identity: input.identity,
      nativeSessionHandle: input.nativeSessionHandle,
      sequence,
      generation,
    }).slice(0, 40);

  const claimId = 'claim-' + canonicalJsonDigest({ ticketId, source: input.sourceDigest }).slice(0, 40);
  const expiry = new Date(Date.parse(now) + 60 * 60 * 1000).toISOString();
  const resources = [...prior.exclusive_resources];

  const ticket = {
    ...prior,
    ticket_id: ticketId,
    generation,
    sequence,
    status: 'active' as const,
    claim_ids: [claimId],
    expires_at: expiry,
    active_resources: resources,
    blocked_resources: [],
    created_at: now,
  };

  const claim = {
    ...oldClaim,
    claim_id: claimId,
    ticket_id: ticketId,
    generation,
    status: 'active' as const,
    lease_expires_at: expiry,
    created_at: now,
    renewed_at: now,
  };

  const nextWork = {
    ...work,
    revision: work.revision + 1,
    lease: { ticket_id: ticketId, thread_id: input.nativeSessionHandle, generation },
    execution: { ...work.execution, status: 'active' as const, phase: 'implementation' },
    lifecycle: {
      ...work.lifecycle,
      revision: work.lifecycle.revision + 1,
      next_action: 'Resume exact scoped work under the new source lease.',
    },
  };

  const nextLedger = {
    ...host.ledger,
    revision: host.ledger.revision + 1,
    next_sequence: sequence + 1,
    tickets: [...host.ledger.tickets, ticket],
    claims: [...host.ledger.claims, claim],
  };

  requireResume(
    same(input.ledger.resume(input.identity.work_id, input.attempt)?.version, input.expectedJournal),
    'native journal changed before exact lease resume',
  );

  const change = {
    expectedWork: input.expectedWork,
    expectedLedger: input.expectedLedger,
    expectedMaintenanceGeneration: host.maintenanceGeneration,
    expectedSessionJournal: { attempt: input.attempt, version: input.expectedJournal },
    nextWork,
    nextLedger,
  };

  const { saved, version } = prepared
    ? input.store.resumePreparedResearch(change)
    : { saved: input.store.compareAndSwapHostState(change), version: input.expectedJournal };

  const after = input.ledger.resume(input.identity.work_id, input.attempt)?.version;

  return {
    status: same(after, version) ? 'resumed' : 'inspect_required',
    ticket_id: ticketId,
    work_version: saved.workVersion!,
    ledger_version: saved.ledgerVersion!,
    journal_version: after ?? version,
  };
}
