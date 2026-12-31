import { isFunctionValue } from '../contracts/predicate-primitives.js';
import { sha256Hex } from '../contracts/check-primitives.js';
import { assertLedgerRevisions } from '../contracts/envelopes.js';
import {
  validStoppedDriftEvidence,
  type StoppedSourceCandidatePresenceEntry,
  type StoppedSourceDriftCandidate,
} from './stopped-source-inventory.js';
import z from 'zod';
import { randomUUID } from 'node:crypto';
import type { AgentRuntimeConfig } from '../config/runtime-config.js';
import { loadRuntimeConfig, runtimeConfigDigest } from '../config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../config/safe-repository-access.js';
import { canonicalJson, canonicalJsonDigest, freezeJsonValue, isPlainRecord } from '../contracts/public-ingress.js';
import type { HostStateStore } from '../host-state.js';
import type { HostStateSnapshot, StateVersion, WorkIdentity, WorkState } from '../host-state-types.js';
import {
  correctiveAssignmentAuthorizationSchema,
  type CorrectiveAuthorization,
  correctiveImplementationPaths,
  readCorrectiveAuthorizationArtifact,
  verifyCorrectiveScope,
} from './corrective-authority.js';
import {
  validateWorkSessionBinding,
  validateWorkSessionBindingAndReturnCorrectiveAuthority,
  validateWorkSessionRunBinding,
} from './work-session-binding.js';
import { completedSourceJournalObservationMatches } from './completed-source-journal.js';
import { validateWorkState } from '../contracts/work-state-schema.js';
import { type LifecycleArtifactReference } from '../lifecycle/lifecycle-state.js';
import { snapshotAdmittedTaskSources, type ScopedSourceEntry } from './scoped-source-snapshot.js';
import type { MastraSessionLedgerSnapshot, MastraSessionLedgerState } from './persistent-session-handoff.js';
import { parseMastraSessionLedgerState } from './mastra-session-ledger-codec.js';
import { parseSessionBridgeObservation, type SessionBridgeObservation } from './mastra-session-bridge-contract.js';
import { parseObservedTesterVerdict, parseObservedValidatorVerdict } from './observed-verdicts.js';
import { verifyDocumentationClearReference } from '../documentation/clear.js';
import { validateObservedEvidenceReferences } from './observed-evidence-references.js';
import { runtimeCodeContinuationProtectedWorkDigest } from './qualified-runtime-code-continuation.js';
import type { CorrectiveAuthorityLineage } from './historical-corrective-rebind.js';

export type { CorrectiveAuthorityLineage };

const text = z.string().min(1).max(512);
const digest = z.string().regex(SHA256_HEX);
const perspectives = ['correctness', 'security', 'assurance'] as const;

const prerequisiteKinds = [
  'source_plan',
  'platform_knowledge',
  'implementation_policy',
  'change_impact_pre',
  'documentation_validation',
] as const;

export const lifecyclePreparationObservationSchema = z
  .object({
    schema: z.literal('LifecyclePreparationObservation/v1'),
    record_id: text,
    kind: z.enum(prerequisiteKinds),
    work_id: text,
    attempt: z.number().int().positive(),
    source_revision: text,
    scope_id: text,
    config_digest: digest,
    ac_ids: z.array(text).min(1),
    observed_at: z.string().datetime(),
    observer_id: text,
    status: z.enum(['pass', 'gap']),
    evidence_refs: z.array(text).min(1),
    observations: z.array(z.object({ mechanic: text, actual: text, evidence_ref: text }).strict()).min(1),
    gaps: z.array(text),
  })
  .strict();

function assertCorrectiveWriterBinding(work: WorkState, authority: CorrectiveAuthorization, generation: number) {
  requireAssurance(
    authority.correction_generation === generation &&
      authority.work_id === work.binding.lifecycle_work_id &&
      authority.run_id === work.execution.run_id &&
      authority.base_run_id === work.execution.run_id &&
      authority.scope_id === work.binding.scope_id &&
      authority.source_revision === work.binding.work_source_revision &&
      authority.config_digest === work.binding.config_digest &&
      canonicalJson(authority.ac_ids) === canonicalJson(work.binding.ac_ids),
    'corrective writer authority binding differs',
  );
}

/** Resolve only the active correction's checked authority, including consumed references. */
export function readCurrentCorrectiveWritePaths(work: WorkState, root?: string): readonly string[] {
  const generation = work.lifecycle.assurance.correction_count;

  if (generation === 0) return work.binding.implementation_paths;

  const ref = work.lifecycle.references.findLast(
    (entry) =>
      entry.kind === 'correction_authorization' &&
      entry.artifact_schema === 'CorrectiveAssignmentAuthorization/v1' &&
      entry.record_id === 'correction_authorization-' + generation &&
      entry.decision === 'approved',
  );

  requireAssurance(root && ref, 'current corrective writer authority missing');
  const authority = readCorrectiveAuthorizationArtifact(root, ref);
  assertCorrectiveWriterBinding(work, authority, generation);
  const config = loadRuntimeConfig(root);
  requireAssurance(
    runtimeConfigDigest(config) === authority.config_digest &&
      config.workflows[work.binding.workflow_id]?.stages.some(
        (stage) => stage.kind === 'develop' && authority.stage_ids.includes(stage.id),
      ),
    'corrective file ownership requires an authorized writer stage',
  );

  return verifyCorrectiveScope(work, root, authority.allowed_paths);
}

export { correctiveExecutionSchema, type CorrectiveExecution } from './corrective-execution-contract.js';

export {
  correctiveAssignmentAuthorizationSchema,
  selectCorrectiveImplementationPaths,
  correctiveImplementationPaths,
  readCorrectiveAuthorizationArtifact,
} from './corrective-authority.js';

export {
  validateWorkSessionRunBinding,
  validateWorkSessionBindingAndReturnCorrectiveAuthority,
  validateWorkSessionBinding,
} from './work-session-binding.js';

import type { CorrectiveExecution } from './corrective-execution-contract.js';
import { isNumberValue, isObjectValue, isStringValue } from '../contracts/predicate-primitives.js';
import { sha256Hex as sha256, SHA256_HEX } from '../contracts/check-primitives.js';

type SessionItem = MastraSessionLedgerState['items'][number];

const terminalSessionItem = (item: SessionItem) =>
  Boolean(
    item.issue_id &&
    item.observation &&
    item.observation.action_id === item.request.action_id &&
    item.observation.issue_id === item.issue_id &&
    ['reported_complete', 'reported_failed'].includes(item.observation.status),
  );

const inertSessionItem = (item: SessionItem) =>
  item.issue_id === null &&
  item.observation === null &&
  !item.host_reservation &&
  !item.research_activation &&
  !item.research_normalization;

/** Completed waves retain terminal failures; a downstream wave may remain wholly unissued. */

export function settledSessionItems(journal: MastraSessionLedgerState) {
  const completed = journal.completed.flatMap((wave) => wave.items);
  requireAssurance(
    completed.every(terminalSessionItem) &&
      (journal.items.every(terminalSessionItem) || journal.items.every(inertSessionItem)),
    'session journal has unfinished issued effects',
  );

  return {
    observed: [...completed, ...journal.items.filter(terminalSessionItem)],
    inert: journal.items.filter(inertSessionItem),
  };
}

function readonlyAssignmentContext(config: AgentRuntimeConfig, request: SessionItem['request']) {
  const stages = config.workflows[request.workflow_id]?.stages.filter((stage) => stage.id === request.stage_id);
  const stage = stages?.length === 1 ? stages[0] : undefined;

  const assignment =
    Number.isSafeInteger(request.assignment_index) && request.assignment_index >= 0
      ? stage?.assignments[request.assignment_index]
      : undefined;

  const profile = assignment && config.agents.profiles[assignment.profile];
  const tools = profile && config.agents.tool_policies[profile.tools_policy];
  const egress = profile && config.agents.egress_policies[profile.egress_policy];

  return { stage, assignment, profile, tools, egress };
}

/** Read-only capability is configured, not inferred from an egress-policy name. */
export function configuredReadonlyAssignment(
  config: AgentRuntimeConfig,
  request: MastraSessionLedgerState['items'][number]['request'],
  purpose:
    | 'readonly'
    | 'settled-validation'
    | 'settled-test'
    | 'completed-readonly'
    | 'unobserved-readonly' = 'readonly',
): boolean {
  const { stage, assignment, profile, tools, egress } = readonlyAssignmentContext(config, request);

  const allowsTestTool = (tool: string) =>
    ((tool === 'test.read' || tool === 'test.execute') && stage?.kind === 'test' && purpose === 'settled-test') ||
    (tool === 'test.read' &&
      stage?.kind === 'validate' &&
      (purpose === 'settled-validation' ||
        (purpose === 'completed-readonly' &&
          stage.id === 'review_source_prewrite' &&
          request.role === 'security-prewriter')));

  return Boolean(
    assignment?.role === request.role &&
    profile?.mutation_scope === 'none' &&
    tools?.source_write === false &&
    Boolean(Array.isArray(tools.allowed_tools)) &&
    tools.allowed_tools.every(
      (tool) => ['runtime.read', 'source.read', 'docs.read', 'web.search'].includes(tool) || allowsTestTool(tool),
    ) &&
    egress &&
    Boolean(Array.isArray(egress.allowed_hosts)) &&
    (purpose !== 'unobserved-readonly' || egress.allowed_hosts.length === 0) &&
    egress.allowed_hosts.every((host) => /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/i.test(host)),
  );
}

/** Relinquishment preserves an unknown no-egress readonly reply; it never fabricates completion. */
export function eligibleReadonlyRelinquishment(
  config: AgentRuntimeConfig,
  item: MastraSessionLedgerState['items'][number],
): boolean {
  if (item.issue_id === null) return inertSessionItem(item);

  if (!item.issue_id || item.host_reservation) return false;

  if (item.observation !== null)
    return terminalSessionItem(item) && configuredReadonlyAssignment(config, item.request, 'completed-readonly');

  return (
    !item.research_activation &&
    !item.research_normalization &&
    configuredReadonlyAssignment(config, item.request, 'unobserved-readonly')
  );
}

/** Host-stored stopped-source capture receipt record (digest-verified by the store read). */
export interface StoppedSourceCaptureReceiptRecord {
  readonly schema: string;
  readonly request_digest: string;
  readonly request: {
    readonly observation: NonNullable<MastraSessionLedgerState['items'][number]['observation']>;
    readonly [key: string]: unknown;
  };
  readonly original_work: WorkState;
  readonly original_journal: { readonly version: unknown; readonly state: unknown };
  readonly candidate_snapshot: unknown;
  readonly terminal_receipt: { readonly attempt: { readonly result_digest: string } };
  readonly captured_journal_version: { readonly revision: number; readonly digest: string };
  readonly [key: string]: unknown;
}

/** Verified writer-capture binding derived from one drift receipt; no artifact field carries it. */
export interface VerifiedWriterCorrectionCapture {
  readonly actionId: string;
  /**
   * Admitted correction shapes only: a failure already recorded in the
   * original journal with both change sets empty, or a capture-created
   * failure with a nonempty owned affected set. Any other receipt shape
   * verifies to null and never reaches a grant.
   */
  readonly correctionKind: 'recorded_zero_change' | 'capture_created_partial';
  readonly observation: NonNullable<MastraSessionLedgerState['items'][number]['observation']>;
  readonly affectedPaths: readonly string[];
  readonly beforeimageDigest: string;
  readonly beforeimageEntries: readonly ScopedSourceEntry[];
  readonly originalScopeDigest: string;
  readonly capturedJournalVersion: { readonly revision: number; readonly digest: string };
}

export type WriterCaptureReceiptResolver = (
  identity: WorkIdentity,
  attempt: number,
  actionId: string,
) => StoppedSourceCaptureReceiptRecord | null;

function parseClearIdReference(bytes: Buffer): string {
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));
  const clearId: unknown = isPlainRecord(parsed) ? parsed.clear_id : undefined;

  if (!isStringValue(clearId)) throw new Error('GAP-FINAL-ASSURANCE-001: documentation clear reference is invalid');

  return clearId;
}

function scopedEntry(entry: PresenceEntryLike): ScopedSourceEntry {
  return entry.presence === 'present'
    ? { path: entry.path, exists: true, bytes: entry.size, sha256: entry.sha256 }
    : { path: entry.path, exists: false, bytes: null, sha256: null };
}

type PresenceEntryLike = StoppedSourceCandidatePresenceEntry;

type WriterObservation = SessionBridgeObservation & { changed_paths: string[] };

type WriterEnvelope = {
  request: { observation?: unknown };
  terminal_receipt: { attempt: { result_digest?: unknown } };
  original_journal: { state?: unknown };
  captured_journal_version: VerifiedWriterCorrectionCapture['capturedJournalVersion'];
};

function validWriterVersion(version: unknown): version is WriterEnvelope['captured_journal_version'] {
  return (
    isPlainRecord(version) &&
    isNumberValue(version.revision) &&
    Number.isSafeInteger(version.revision) &&
    isStringValue(version.digest) &&
    SHA256_HEX.test(version.digest)
  );
}

function hasWriterEnvelope(value: unknown): value is WriterEnvelope {
  return (
    isPlainRecord(value) &&
    isPlainRecord(value.request) &&
    isPlainRecord(value.terminal_receipt) &&
    isPlainRecord(value.terminal_receipt.attempt) &&
    isPlainRecord(value.original_journal) &&
    validWriterVersion(value.captured_journal_version)
  );
}

function readWriterBinding(record: WriterEnvelope) {
  try {
    const parsed = parseSessionBridgeObservation(record.request.observation);

    if (
      parsed.status !== 'reported_failed' ||
      !parsed.changed_paths ||
      record.terminal_receipt.attempt.result_digest !== canonicalJsonDigest(parsed)
    )
      return null;
    const observation = { ...parsed, changed_paths: parsed.changed_paths };
    const state = parseMastraSessionLedgerState(record.original_journal.state);
    const { revision, digest } = record.captured_journal_version;

    return { captured: Object.freeze({ revision, digest }), observation, state };
  } catch {
    return null;
  }
}

function writerCorrectionKind(state: MastraSessionLedgerState, observation: WriterObservation, externalCount: number) {
  const matches = [...state.items, ...state.completed.flatMap((wave) => wave.items)].filter(
    (item) => item.request.action_id === observation.action_id,
  );

  const item = matches[0];

  if (
    !item ||
    matches.length !== 1 ||
    item.issue_id !== observation.issue_id ||
    item.host_reservation?.receipt.attempt.attempt_id !== observation.host_attempt_id
  )
    return null;

  if (item.observation === null) return observation.changed_paths.length ? 'capture_created_partial' : null;

  if (
    observation.changed_paths.length ||
    externalCount ||
    canonicalJsonDigest(item.observation) !== canonicalJsonDigest(observation)
  )
    return null;

  return 'recorded_zero_change';
}

function samePresence(left: PresenceEntryLike, right: PresenceEntryLike): boolean {
  return (
    left.path === right.path &&
    left.presence === right.presence &&
    left.size === right.size &&
    left.sha256 === right.sha256
  );
}

function matchesOriginal(entry: PresenceEntryLike, original: ScopedSourceEntry): boolean {
  return (
    entry.path === original.path &&
    (entry.presence === 'present') === original.exists &&
    entry.size === original.bytes &&
    entry.sha256 === original.sha256
  );
}

function exactPaths(paths: readonly string[], expected: ReadonlySet<string>): boolean {
  return (
    paths.length === expected.size && new Set(paths).size === paths.length && paths.every((path) => expected.has(path))
  );
}

function writerActors(
  candidate: StoppedSourceDriftCandidate,
  observation: WriterObservation,
  owned: ReadonlySet<string>,
) {
  const ids = new Set<string>();
  const changed = new Set<string>();

  for (const actor of candidate.terminal_inventory.actors) {
    if (!exactPaths(actor.in_scope_paths, owned) || new Set(actor.changed_paths).size !== actor.changed_paths.length)
      return null;
    ids.add(actor.actor_id);

    for (const path of actor.changed_paths) changed.add(path);
  }

  if (!ids.has(observation.agent_id) || !exactPaths(observation.changed_paths, changed)) return null;

  if (!observation.changed_paths.every((path) => owned.has(path))) return null;

  return { ids, changed };
}

function externalChangeMatches(
  change: StoppedSourceDriftCandidate['external_changes'][number],
  original: ScopedSourceEntry,
  current: PresenceEntryLike,
  actors: ReadonlySet<string>,
  endedAt: number,
): boolean {
  return (
    !actors.has(change.actor_id) &&
    Date.parse(change.observed_at) > endedAt &&
    matchesOriginal(change.before, original) &&
    matchesOriginal(change.terminal, original) &&
    samePresence(change.current, current)
  );
}

function writerInventory(candidate: StoppedSourceDriftCandidate, count: number, owned: ReadonlySet<string>) {
  if (candidate.entries.length !== count || candidate.terminal_inventory.entries.length !== count) return null;
  const terminal = new Map(candidate.terminal_inventory.entries.map((entry) => [entry.path, entry]));
  const current = new Map(candidate.entries.map((entry) => [entry.path, entry]));
  const events = new Map(candidate.external_changes.map((event) => [event.path, event]));

  if (terminal.size !== count || current.size !== count || events.size !== candidate.external_changes.length)
    return null;

  for (const path of owned) if (!terminal.has(path)) return null;

  return { terminal, current, events };
}

function validReadonlyEntry(
  original: ScopedSourceEntry,
  end: PresenceEntryLike,
  now: PresenceEntryLike,
  events: Map<string, StoppedSourceDriftCandidate['external_changes'][number]>,
  actors: ReadonlySet<string>,
  endedAt: number,
): boolean {
  if (!matchesOriginal(end, original)) return false;

  if (matchesOriginal(now, original)) return true;
  const event = events.get(original.path);

  return !!event && externalChangeMatches(event, original, now, actors, endedAt) && events.delete(original.path);
}

function writerBeforeimage(
  candidate: StoppedSourceDriftCandidate,
  originals: readonly ScopedSourceEntry[],
  owned: ReadonlySet<string>,
  actors: { ids: ReadonlySet<string>; changed: ReadonlySet<string> },
) {
  const inventory = writerInventory(candidate, originals.length, owned);

  if (!inventory) return null;

  const { terminal, current, events } = inventory;
  const endedAt = Date.parse(candidate.source_io_ended_at);
  const beforeimage: ScopedSourceEntry[] = [];

  for (const original of originals) {
    const path = original.path;
    const end = terminal.get(path);
    const now = current.get(path);

    if (!end || !now) return null;

    if (owned.has(path)) {
      const reported = actors.changed.has(path);
      const modified = !matchesOriginal(end, original);

      if (!samePresence(end, now) || reported !== modified) return null;
    } else if (!validReadonlyEntry(original, end, now, events, actors.ids, endedAt)) return null;

    beforeimage.push(scopedEntry(now));
  }

  if (events.size) return null;

  return beforeimage;
}

/** Rebuild the correction from the original journal, terminal inventory and capture-time readonly changes. */
export function verifyWriterCaptureReceipt(
  record: unknown,
  implementationPaths: readonly string[],
): VerifiedWriterCorrectionCapture | null {
  if (!isPlainRecord(record) || record.schema !== 'StoppedSourceCaptureReceipt/v3') return null;
  const candidate = record.candidate_snapshot;

  if (!validStoppedDriftEvidence(candidate)) return null;
  const binding = hasWriterEnvelope(record) ? readWriterBinding(record) : null;

  if (!binding?.state.source_scope) return null;
  const scope = binding.state.source_scope;
  const { observation, state, captured } = binding;
  const owned = new Set(implementationPaths);
  const actors = writerActors(candidate, observation, owned);

  if (!actors || owned.size !== implementationPaths.length) return null;
  const correctionKind = writerCorrectionKind(state, observation, candidate.external_changes.length);

  if (!correctionKind) return null;
  const entries = writerBeforeimage(candidate, scope.entries, owned, actors);

  if (!entries) return null;

  return Object.freeze({
    actionId: observation.action_id,
    correctionKind,
    observation,
    affectedPaths: Object.freeze([...observation.changed_paths].sort()),
    beforeimageDigest: canonicalJsonDigest({ schema: 'ScopedSourceSnapshot/v1', entries }),
    beforeimageEntries: Object.freeze(entries),
    originalScopeDigest: scope.digest,
    capturedJournalVersion: captured,
  });
}

function matchesWriterObservation(
  capture: VerifiedWriterCorrectionCapture | null | undefined,
  item: MastraSessionLedgerState['items'][number],
): capture is VerifiedWriterCorrectionCapture {
  return (
    !!capture &&
    capture.actionId === item.request.action_id &&
    canonicalJsonDigest(capture.observation) === canonicalJsonDigest(item.observation!)
  );
}

export function selectCorrectiveEvidence(
  journal: MastraSessionLedgerState,
  workflow: AgentRuntimeConfig['workflows'][string],
  writerCapture?: VerifiedWriterCorrectionCapture | null,
) {
  const { observed } = settledSessionItems(journal);
  const failed = observed.filter((item) => item.observation!.status === 'reported_failed');
  requireAssurance(failed.length > 0, 'corrective operation requires accepted focused negative findings');

  for (const item of failed) {
    const stage = workflow.stages.find((stage) => stage.id === item.request.stage_id);
    const kind = stage?.kind;

    if (kind === 'develop') {
      requireAssurance(
        matchesWriterObservation(writerCapture, item) &&
          canonicalJson(writerCapture.affectedPaths) ===
            canonicalJson([...(item.observation!.changed_paths ?? [])].sort()),
        'corrective writer failure requires the verified capture receipt for the exact action',
      );
      continue;
    }

    requireAssurance(
      kind === 'test' || (kind === 'validate' && stage?.produces.includes('ValidationReceipt/v1')),
      'corrective failure is not a focused verdict',
    );

    if (kind === 'validate')
      requireAssurance(
        parseObservedValidatorVerdict(item.observation!).verdict === 'fail',
        'corrective validator verdict differs',
      );
    else
      requireAssurance(
        parseObservedTesterVerdict(item.observation!).status === 'fail',
        'corrective tester verdict differs',
      );
  }

  return { observed, failed };
}

export const correctiveExecutionPlanSchema = z
  .object({
    schema: z.literal('CorrectiveExecutionPlan/v1'),
    work_id: text,
    attempt: z.number().int().positive(),
    stage_ids: z.array(text).min(1),
    implementation_paths: z.array(text).min(1).optional(),
    user_instruction_ref: text,
    preparation_path: text,
    historical_successor: z
      .object({
        native_session_handle: text,
        target_runtime_code_digest: digest,
        target_schema_digest: digest,
        source_transition: z.unknown(),
      })
      .strict()
      .optional(),
  })
  .strict();

/**
 * Constructed lazily at call time: during the mastra-session-ledger ->
 * source-preflight-operations -> final-assurance import cycle the ledger
 * schema binding is still in TDZ when this module evaluates (B-E18an).
 * The call-time shape is identical, so parse semantics are unchanged.
 */
const correctiveRecoverySchema = () =>
  z
    .object({
      schema: z.literal('CorrectiveExecutionRecovery/v1'),
      work_id: text,
      attempt: z.number().int().positive(),
      generation: z.number().int().positive(),
      original_work: z.unknown(),
      original_journal: z
        .object({ version: correctiveAssignmentAuthorizationSchema.shape.journal_version, state: z.unknown() })
        .strict(),
    })
    .strict();

export interface RetainedCorrectiveObservation {
  readonly journal: Pick<MastraSessionLedgerSnapshot, 'state' | 'version'>;
  readonly item: MastraSessionLedgerState['items'][number];
}

interface RetainedFocusedEvidence {
  readonly writer: RetainedCorrectiveObservation;
  readonly validations: readonly RetainedCorrectiveObservation[];
}

function readOnlyCorrective(
  workflow: AgentRuntimeConfig['workflows'][string],
  execution: CorrectiveExecution | null | undefined,
): boolean {
  return (
    execution?.stage_ids.every((id) => {
      const stage = workflow.stages.find((entry) => entry.id === id);

      return stage?.kind === 'test' || (stage?.kind === 'validate' && stage.produces.includes('ValidationReceipt/v1'));
    }) === true
  );
}

function readFailedWriterCapture(
  work: WorkState,
  prior: MastraSessionLedgerState,
  authority: CorrectiveAuthorization,
  failed: MastraSessionLedgerState['items'],
  workflow?: AgentRuntimeConfig['workflows'][string],
  captureResolver?: WriterCaptureReceiptResolver,
): VerifiedWriterCorrectionCapture | null {
  if (!workflow) return null;

  const writerFailedItems = failed.filter((item) => {
    const stage = workflow.stages.find((candidate) => candidate.id === item.request.stage_id);

    return stage?.kind === 'develop' && authority.stage_ids.includes(stage.id);
  });

  if (writerFailedItems.length === 0) return null;

  // A failed writer requires a Host receipt. A matching fingerprint alone cannot authorize it.
  requireAssurance(
    writerFailedItems.length === 1,
    'corrective writer packet requires exactly one failed writer action',
  );
  requireAssurance(captureResolver, 'corrective writer packet requires the Host capture receipt');
  const item = writerFailedItems[0]!;

  const record = captureResolver(
    {
      repository_id: work.binding.repository_id,
      project_ids: work.binding.project_ids,
      integrations_digest: work.binding.integrations_digest,
      work_id: work.binding.lifecycle_work_id,
    },
    prior.attempt,
    item.request.action_id,
  );

  const verified = verifyWriterCaptureReceipt(record, work.binding.implementation_paths);
  requireAssurance(
    verified &&
      verified.actionId === item.request.action_id &&
      verified.originalScopeDigest === prior.source_scope?.digest &&
      canonicalJsonDigest(verified.observation) === canonicalJsonDigest(item.observation!),
    'corrective writer capture receipt binding differs',
  );
  requireAssurance(
    authority.implementation_fingerprint === verified.beforeimageDigest,
    'corrective writer fingerprint differs from the capture-reproduced beforeimage',
  );

  return verified;
}

/** Planning provenance stays original. Feedback follows the immediate Host-authorized predecessor. */
export function readCorrectivePacketJournals(
  root: string,
  work: WorkState,
  journal: MastraSessionLedgerSnapshot,
  workflow?: AgentRuntimeConfig['workflows'][string],
  capturedScope?: Buffer,
  lineage?: CorrectiveAuthorityLineage,
  captureResolver?: WriterCaptureReceiptResolver,
): {
  readonly planning: MastraSessionLedgerState;
  readonly predecessor: MastraSessionLedgerState;
  readonly implementationPaths?: readonly string[];
  readonly retained: RetainedFocusedEvidence | null;
  readonly writerCapture: VerifiedWriterCorrectionCapture | null;
} {
  const authority = validateWorkSessionBindingAndReturnCorrectiveAuthority(
    work,
    journal.state,
    root,
    capturedScope,
    lineage,
  );

  requireAssurance(authority, 'corrective planning requested for base execution');
  const access = requireSafeRepositoryAccess(root);
  const protectedWorkDigest = runtimeCodeContinuationProtectedWorkDigest(work);
  const bindingDigest = canonicalJsonDigest(work.binding);

  function matchesArchivedWork(archivedWork: WorkState, generation: number) {
    return (
      archivedWork.workspace_id === work.workspace_id &&
      archivedWork.binding.lifecycle_work_id === journal.state.work_id &&
      archivedWork.execution.run_id === work.execution.run_id &&
      archivedWork.lifecycle.assurance.correction_count === generation - 1 &&
      (canonicalJsonDigest(archivedWork.binding) === bindingDigest ||
        runtimeCodeContinuationProtectedWorkDigest(archivedWork) === protectedWorkDigest ||
        // A retained successor can link the original binding to the current one.
        (lineage !== undefined && canonicalJson(archivedWork.binding) === canonicalJson(lineage.priorBinding)))
    );
  }

  const read = (generation: number) => {
    const missing =
      generation === 1 ? 'immutable original planning recovery missing' : 'immediate corrective recovery missing';

    const references = work.lifecycle.references.filter(
      (ref) =>
        ref.kind === 'recovery' &&
        ref.artifact_schema === 'CorrectiveExecutionRecovery/v1' &&
        ref.record_id === 'recovery-' + generation,
    );

    const ref = references[0];
    requireAssurance(references.length === 1 && ref, missing);
    const bytes = access.readBytes(ref.path, 'immutable corrective packet provenance');
    requireAssurance(sha256(bytes) === ref.sha256, 'corrective recovery bytes differ');
    const archive = correctiveRecoverySchema().parse(JSON.parse(bytes.toString('utf8')));
    requireAssurance(archive.generation === generation, missing);
    const archivedWork = archive.original_work;
    requireAssurance(validateWorkState(archivedWork), 'corrective recovery archived work is invalid');
    const state = parseMastraSessionLedgerState(archive.original_journal.state);
    validateWorkSessionRunBinding(archivedWork, state);
    requireAssurance(
      archive.work_id === journal.state.work_id &&
        archive.attempt === journal.state.attempt &&
        matchesArchivedWork(archivedWork, generation) &&
        state.workspace_id === work.workspace_id &&
        state.work_id === journal.state.work_id &&
        state.attempt === journal.state.attempt &&
        canonicalJsonDigest(state) === archive.original_journal.version.digest,
      'corrective recovery work or Journal binding differs',
    );

    return { archivedWork, state, version: archive.original_journal.version };
  };

  const planning = read(1);
  const prior = authority.correction_generation === 1 ? planning : read(authority.correction_generation);

  const verifyPredecessor = () => {
    const failed = settledSessionItems(prior.state).observed.filter(
      (item) => item.observation?.status === 'reported_failed',
    );

    const failedActionIds = failed.map(({ request }) => request.action_id);
    const writerCapture = readFailedWriterCapture(work, prior.state, authority, failed, workflow, captureResolver);

    requireAssurance(
      canonicalJson(prior.version) === canonicalJson(authority.journal_version) &&
        prior.archivedWork.revision === authority.work_version.revision &&
        canonicalJsonDigest(prior.archivedWork) === authority.work_version.digest &&
        canonicalJson(failedActionIds) === canonicalJson(authority.failed_action_ids),
      'immediate corrective recovery does not match the authorized failure',
    );

    if (!writerCapture)
      requireAssurance(
        prior.state.source_scope?.digest === authority.implementation_fingerprint,
        'immediate corrective recovery does not match the authorized failure',
      );

    return writerCapture;
  };

  const writerCapture = verifyPredecessor();
  const implementationPaths = correctiveImplementationPaths(work, authority.allowed_paths);

  if (!workflow || !readOnlyCorrective(workflow, journal.state.corrective_execution))
    return Object.freeze({
      planning: planning.state,
      predecessor: prior.state,
      implementationPaths,
      retained: null,
      writerCapture,
    });

  const developerStages = new Set(workflow.stages.filter(({ kind }) => kind === 'develop').map(({ id }) => id));

  const latestWriter = work.execution.assignment_attempts.findLast(
    (attempt) => attempt.status === 'completed' && developerStages.has(attempt.stage_id),
  );

  requireAssurance(
    latestWriter && latestWriter.correction_generation < authority.correction_generation,
    'read-only correction has no retained Source writer',
  );

  const validationStages = new Set(
    workflow.stages
      .filter(
        (stage) =>
          stage.kind === 'validate' &&
          stage.produces.includes('ValidationReceipt/v1') &&
          !authority.stage_ids.includes(stage.id),
      )
      .map(({ id }) => id),
  );

  let writer: RetainedCorrectiveObservation | undefined;
  const validations = new Map<string, RetainedCorrectiveObservation>();

  const retain = (archive: ReturnType<typeof read>) => {
    const { state, version, archivedWork } = archive;
    requireAssurance(
      state.source_scope?.digest === authority.implementation_fingerprint,
      'read-only correction retained evidence belongs to a different Source snapshot',
    );
    const evidenceJournal = Object.freeze({ state, version });

    for (const item of settledSessionItems(state).observed) {
      const evidence = Object.freeze({ journal: evidenceJournal, item });

      if (item.host_reservation?.receipt.attempt.attempt_id === latestWriter.attempt_id) {
        requireAssurance(
          !writer &&
            completedSourceJournalObservationMatches(archivedWork, item) &&
            completedSourceJournalObservationMatches(work, item),
          'read-only correction retained writer differs from accepted Source',
        );
        writer = evidence;
      }

      if (validationStages.has(item.request.stage_id)) {
        requireAssurance(
          !item.host_reservation && !item.research_activation && !item.research_normalization,
          'retained validation has an incompatible effect',
        );
        validations.set(JSON.stringify([item.request.stage_id, item.request.assignment_index]), evidence);
      }
    }
  };

  for (
    let generation = latestWriter.correction_generation + 1;
    generation <= authority.correction_generation;
    generation++
  ) {
    retain(generation === 1 ? planning : generation === authority.correction_generation ? prior : read(generation));
  }

  requireAssurance(writer, 'read-only correction retained writer observation is missing');

  return Object.freeze({
    planning: planning.state,
    predecessor: prior.state,
    retained: Object.freeze({ writer, validations: Object.freeze([...validations.values()]) }),
    writerCapture,
  });
}

export const finalAssurancePreparationSchema = z
  .object({
    schema: z.literal('FinalAssurancePreparation/v1'),
    work_id: text,
    attempt: z.number().int().positive(),
    prerequisites: z.array(z.object({ kind: z.enum(prerequisiteKinds), path: text }).strict()).length(5),
    delivery_manifest_path: text,
    clear_path: text,
    documentation_precheck_path: text,
  })
  .strict();

export const finalAssurancePacketSchema = z
  .object({
    schema: z.literal('FinalAssurancePacket/v1'),
    packet_id: text,
    work_id: text,
    attempt: z.number().int().positive(),
    source_revision: text,
    scope_id: text,
    config_digest: digest,
    implementation_fingerprint: digest,
    generation: z.number().int().positive(),
    ac_ids: z.array(text).min(1),
    excluded_actor_ids: z.array(text),
    preparation_path: text,
    role: text,
    model: text,
    reasoning: text,
  })
  .strict();

const reportBinding = {
  work_id: text,
  attempt: z.number().int().positive(),
  packet_id: text,
  action_id: digest,
  issue_id: z.string().uuid(),
  generation: z.number().int().positive(),
  implementation_fingerprint: digest,
  scope_id: text,
  agent_id: text,
  history_id: text,
  tool_call_ref: text,
  verdict: z.enum(['pass', 'fail']),
  evidence_refs: z.array(text).min(1).max(64),
};

export const finalAssuranceReviewSchema = z
  .object({
    schema: z.literal('FinalAssuranceReview/v1'),
    ...reportBinding,
    perspective: z.enum(perspectives),
    findings: z.array(text).max(64),
    checks: z
      .object({
        scope_and_trace: z.enum(['pass', 'fail']),
        tests_security_rollback: z.enum(['pass', 'fail']),
        evidence_invalidation_binding: z.enum(['pass', 'fail']),
      })
      .strict(),
  })
  .strict();

export const finalAssuranceReverseSchema = z
  .object({
    schema: z.literal('FinalAssuranceReverse/v1'),
    ...reportBinding,
    review_action_id: digest,
    review_issue_id: z.string().uuid(),
    checks: z
      .object({
        scope_and_trace: z.enum(['pass', 'fail']),
        tests_security_rollback: z.enum(['pass', 'fail']),
        evidence_invalidation_binding: z.enum(['pass', 'fail']),
      })
      .strict(),
  })
  .strict();

const actionSchema = z
  .object({
    action_id: digest,
    kind: z.enum(['review', 'reverse']),
    perspective: z.enum(perspectives),
    issue_id: z.string().uuid().nullable(),
    target_agent_id: text.nullable(),
    observation: z.union([finalAssuranceReviewSchema, finalAssuranceReverseSchema]).nullable(),
  })
  .strict();

export const finalAssuranceStateSchema = z
  .object({
    schema: z.literal('FinalAssuranceState/v1'),
    packet: finalAssurancePacketSchema,
    actions: z.array(actionSchema).length(6),
  })
  .strict();

export type FinalAssuranceState = z.infer<typeof finalAssuranceStateSchema>;

export type FinalAssurancePacket = z.infer<typeof finalAssurancePacketSchema>;

export type FinalAssuranceReport =
  | z.infer<typeof finalAssuranceReviewSchema>
  | z.infer<typeof finalAssuranceReverseSchema>;

export interface FinalAssuranceSnapshot {
  readonly version: StateVersion;
  readonly state: FinalAssuranceState;
}

function requireAssurance(value: {} | null | undefined, message: string): asserts value {
  if (!value) throw new Error('GAP-FINAL-ASSURANCE-001: ' + message);
}

export function finalAssuranceStatus(
  state: FinalAssuranceState,
): 'ready' | 'issued_outcome_uncertain' | 'blocked' | 'reviewed' {
  if (state.actions.some((action) => action.observation?.verdict === 'fail')) return 'blocked';

  if (state.actions.some((action) => action.issue_id && !action.observation)) return 'issued_outcome_uncertain';

  return state.actions.every((action) => action.observation?.verdict === 'pass') ? 'reviewed' : 'ready';
}

export function createFinalAssuranceState(packet: FinalAssurancePacket): FinalAssuranceState {
  finalAssurancePacketSchema.parse(packet);

  return freezeJsonValue({
    schema: 'FinalAssuranceState/v1',
    packet,
    actions: (['review', 'reverse'] as const).flatMap((kind) =>
      perspectives.map((perspective) => ({
        action_id: canonicalJsonDigest({ packet, kind, perspective }),
        kind,
        perspective,
        issue_id: null,
        target_agent_id: null,
        observation: null,
      })),
    ),
  });
}

type AssuranceAction = FinalAssuranceState['actions'][number];

function reviewFor(reviews: readonly AssuranceAction[], action: AssuranceAction): AssuranceAction {
  return reviews.find((review) => review.perspective === action.perspective)!;
}

export function issueFinalAssuranceWave(state: FinalAssuranceState): FinalAssuranceState {
  validateFinalAssuranceState(state);
  requireAssurance(finalAssuranceStatus(state) === 'ready', 'an issued, failed or completed wave cannot be reissued');
  const reviews = state.actions.filter((action) => action.kind === 'review');
  const kind = reviews.every((action) => action.observation?.verdict === 'pass') ? 'reverse' : 'review';

  return freezeJsonValue({
    ...state,
    actions: state.actions.map((action) =>
      action.kind !== kind || action.issue_id
        ? action
        : {
            ...action,
            issue_id: randomUUID(),
            target_agent_id: kind === 'reverse' ? reviewFor(reviews, action).observation!.agent_id : null,
          },
    ),
  });
}

function matchesAssurancePacket(report: FinalAssuranceReport, packet: FinalAssurancePacket): boolean {
  return (
    report.work_id === packet.work_id &&
    report.attempt === packet.attempt &&
    report.packet_id === packet.packet_id &&
    report.scope_id === packet.scope_id &&
    report.generation === packet.generation &&
    report.implementation_fingerprint === packet.implementation_fingerprint
  );
}

function hasAssuranceChecks(report: FinalAssuranceReport): boolean {
  return report.verdict === 'fail' || Object.values(report.checks).every((check) => check === 'pass');
}

function matchesReverseReview(
  report: Extract<FinalAssuranceReport, { schema: 'FinalAssuranceReverse/v1' }>,
  action: AssuranceAction,
  review: AssuranceAction,
): boolean {
  return (
    review.observation?.verdict === 'pass' &&
    report.review_action_id === review.action_id &&
    report.review_issue_id === review.issue_id &&
    report.agent_id === review.observation.agent_id &&
    report.history_id === review.observation.history_id &&
    report.agent_id === action.target_agent_id
  );
}

export function reportFinalAssurance(state: FinalAssuranceState, value: unknown): FinalAssuranceState {
  validateFinalAssuranceState(state);

  const valueSchema: unknown = isObjectValue(value) && value !== null && 'schema' in value ? value.schema : undefined;

  const report =
    valueSchema === 'FinalAssuranceReview/v1'
      ? finalAssuranceReviewSchema.parse(value)
      : finalAssuranceReverseSchema.parse(value);

  validateObservedEvidenceReferences(report.evidence_refs);
  const action = state.actions.find((candidate) => candidate.action_id === report.action_id);
  requireAssurance(action?.issue_id === report.issue_id, 'report has no matching issued action');

  if (action.observation) {
    requireAssurance(canonicalJson(action.observation) === canonicalJson(report), 'changed report retry conflicts');

    return state;
  }

  const packet = state.packet;
  requireAssurance(matchesAssurancePacket(report, packet), 'foreign or stale report binding');
  requireAssurance(
    (action.kind === 'review') === (report.schema === 'FinalAssuranceReview/v1'),
    'report kind differs from issued action',
  );
  requireAssurance(
    !state.actions.some((candidate) => candidate.observation?.tool_call_ref === report.tool_call_ref),
    'tool-call reference was replayed',
  );
  requireAssurance(hasAssuranceChecks(report), 'pass requires three explicit passing checks');
  const reviews = state.actions.filter((candidate) => candidate.kind === 'review');

  if (report.schema === 'FinalAssuranceReview/v1') {
    requireAssurance(report.perspective === action.perspective, 'review perspective differs');
    requireAssurance(!packet.excluded_actor_ids.includes(report.agent_id), 'reviewer was a focused or writing actor');
    requireAssurance(
      !reviews.some(
        (candidate) =>
          candidate.observation?.agent_id === report.agent_id ||
          candidate.observation?.history_id === report.history_id,
      ),
      'review actors and histories must be distinct',
    );
  } else {
    const review = reviewFor(reviews, action);
    requireAssurance(
      matchesReverseReview(report, action, review),
      'reverse does not match its fresh reviewer and review',
    );
  }

  const next = freezeJsonValue({
    ...state,
    actions: state.actions.map((candidate) =>
      candidate.action_id === action.action_id ? { ...candidate, observation: report } : candidate,
    ),
  });

  validateFinalAssuranceState(next);

  return next;
}

function validatePersistedAssuranceAction(
  action: AssuranceAction,
  packet: FinalAssurancePacket,
  reviews: readonly AssuranceAction[],
): void {
  const report = action.observation;

  if (action.kind === 'review')
    requireAssurance(action.target_agent_id === null, 'blind review cannot target a selected actor');
  else if (action.issue_id)
    requireAssurance(
      reviews.every((item) => item.observation?.verdict === 'pass'),
      'reverse requires all three accepted reviews',
    );

  if (!report) return;
  validateObservedEvidenceReferences(report.evidence_refs);
  requireAssurance(
    report.action_id === action.action_id &&
      report.issue_id === action.issue_id &&
      matchesAssurancePacket(report, packet),
    'persisted report binding differs',
  );
  requireAssurance(hasAssuranceChecks(report), 'persisted passing report lacks explicit checks');

  if (action.kind === 'review')
    requireAssurance(
      report.schema === 'FinalAssuranceReview/v1' &&
        report.perspective === action.perspective &&
        !packet.excluded_actor_ids.includes(report.agent_id),
      'persisted review is foreign or not independent',
    );
  else {
    const review = reviewFor(reviews, action);
    requireAssurance(
      report.schema === 'FinalAssuranceReverse/v1' && matchesReverseReview(report, action, review),
      'persisted reverse binding differs',
    );
  }
}

function validateIssuedWaves(reviews: readonly AssuranceAction[], reverses: readonly AssuranceAction[]): void {
  for (const wave of [reviews, reverses]) {
    const issued = wave.filter((action) => action.issue_id !== null).length;
    requireAssurance(issued === 0 || issued === wave.length, 'issue must bind the complete ready wave');
  }

  for (const action of reverses) {
    const target = action.issue_id ? reviewFor(reviews, action).observation?.agent_id : null;

    requireAssurance(action.target_agent_id === target, 'persisted reverse binding differs');
  }
}

export function validateFinalAssuranceState(value: unknown): FinalAssuranceState {
  const state = finalAssuranceStateSchema.parse(value),
    expected = createFinalAssuranceState(state.packet);

  requireAssurance(
    state.actions.every(
      (action, index) =>
        action.action_id === expected.actions[index]!.action_id &&
        action.kind === expected.actions[index]!.kind &&
        action.perspective === expected.actions[index]!.perspective &&
        (!action.observation || action.issue_id === action.observation.issue_id),
    ),
    'assurance action identity changed',
  );
  const observed = state.actions.flatMap((action) => (action.observation ? [action.observation] : []));
  requireAssurance(
    new Set(observed.map((report) => report.tool_call_ref)).size === observed.length,
    'duplicate tool references',
  );
  const reviews = observed.filter((report) => report.schema === 'FinalAssuranceReview/v1');
  requireAssurance(
    new Set(reviews.map((report) => report.agent_id)).size === reviews.length &&
      new Set(reviews.map((report) => report.history_id)).size === reviews.length,
    'duplicate reviewers or histories',
  );
  const issued = state.actions.filter((action) => action.issue_id !== null);
  requireAssurance(
    new Set(issued.map((action) => action.issue_id)).size === issued.length,
    'duplicate issued identities',
  );

  const reviewActions = state.actions.filter((action) => action.kind === 'review');

  for (const action of state.actions) validatePersistedAssuranceAction(action, state.packet, reviewActions);

  validateIssuedWaves(
    reviewActions,
    state.actions.filter((action) => action.kind === 'reverse'),
  );

  return state;
}

export function validateFinalAssuranceProgress(before: FinalAssuranceState | null, after: FinalAssuranceState): void {
  validateFinalAssuranceState(after);

  if (!before) {
    requireAssurance(
      canonicalJson(after) === canonicalJson(createFinalAssuranceState(after.packet)),
      'initial assurance cannot contain issues or reports',
    );

    return;
  }

  validateFinalAssuranceState(before);
  requireAssurance(canonicalJson(before.packet) === canonicalJson(after.packet), 'sealed packet cannot be replaced');

  const changed = after.actions.filter(
    (action, index) => canonicalJson(action) !== canonicalJson(before.actions[index]),
  );

  requireAssurance(changed.length > 0, 'assurance CAS must make progress');

  if (changed.every((action) => action.observation === null)) {
    const generated = issueFinalAssuranceWave(before);
    requireAssurance(
      after.actions.every((action, index) => {
        const previous = before.actions[index]!,
          expected = generated.actions[index]!;

        return previous.issue_id
          ? canonicalJson(action) === canonicalJson(previous)
          : action.kind === expected.kind &&
              action.target_agent_id === expected.target_agent_id &&
              Boolean(action.issue_id) === Boolean(expected.issue_id);
      }),
      'issue must bind the complete ready wave',
    );
  } else {
    requireAssurance(changed.length === 1 && changed[0]!.observation, 'one report is committed at a time');
    requireAssurance(
      canonicalJson(reportFinalAssurance(before, changed[0]!.observation)) === canonicalJson(after),
      'report transition differs from issued observation',
    );
  }
}

function reference(
  work: WorkState,
  kind: LifecycleArtifactReference['kind'],
  path: string,
  bytes: Uint8Array,
  schema: string,
  id: string,
  decision: LifecycleArtifactReference['decision'] = null,
  principal: string | null = null,
): LifecycleArtifactReference {
  return {
    schema: 'LifecycleArtifactReference/v1',
    kind,
    artifact_schema: schema,
    record_id: id,
    path,
    sha256: sha256(bytes),
    source_revision: work.binding.work_source_revision,
    scope_id: work.binding.scope_id,
    ac_ids: [...work.binding.ac_ids],
    generation: ['review_packet', 'review_receipt', 'reverse_validation', 'documentation_clear'].includes(kind)
      ? work.lifecycle.assurance.review_generation
      : null,
    implementation_fingerprint: [
      'implementation_result',
      'validation_receipt',
      'test_receipt',
      'review_packet',
      'review_receipt',
      'reverse_validation',
      'documentation_clear',
      'delivery_manifest',
    ].includes(kind)
      ? (work.lifecycle.seal?.implementation_fingerprint ?? null)
      : null,
    delivery_cycle_id: kind === 'delivery_manifest' ? work.lifecycle.assurance.delivery_cycle_id : null,
    principal,
    decision,
    disposition: 'current',
  };
}

type AssuranceArtifact = { readonly file: string; readonly bytes: Buffer };

export function publishOwnedArtifacts(
  access: ReturnType<typeof requireSafeRepositoryAccess>,
  artifacts: readonly AssuranceArtifact[],
  label: 'corrective artifact' | 'assurance artifact',
  check: (condition: boolean, message: string) => void,
  validate?: () => void,
) {
  const writeExclusiveOwned = access.writeExclusiveOwned,
    removeOwnedFile = access.removeOwnedFile;

  check(
    isFunctionValue(writeExclusiveOwned) && isFunctionValue(removeOwnedFile),
    'owned ' + label + ' storage unavailable',
  );

  const writtenByInvocation: Array<{
    readonly file: string;
    readonly bytes: Buffer;
    readonly identity: string;
    complete: boolean;
  }> = [];

  const persist = (artifact: AssuranceArtifact) => {
    // Bytes may have appeared after the describe check; an existing path
    // must still be byte-identical to the projected artifact, otherwise
    // deny before any DB record references the projected bytes.
    if (access.fileExists(artifact.file, label))
      check(access.readBytes(artifact.file, label).equals(artifact.bytes), label + ' retry differs');
    else {
      // Capture ownership before the first write, including partial files on sync failure.
      const created = { file: artifact.file, bytes: artifact.bytes, identity: '', complete: false };
      writeExclusiveOwned!(artifact.file, artifact.bytes.toString('utf8'), label, (identity) => {
        created.identity = identity;
        writtenByInvocation.push(created);
      });
      created.complete = true;
    }
  };

  // Identity includes the creation parent. Preserve replacements even when their bytes match.
  // A completed write must also match its digest before removal.
  const restoreWrittenArtifacts = (failure: ErrorOptions) => {
    const unresolved: string[] = [],
      failures: string[] = [];

    for (const artifact of writtenByInvocation.reverse()) {
      try {
        const outcome = removeOwnedFile!(
          artifact.file,
          artifact.identity,
          artifact.complete ? sha256Hex(artifact.bytes) : null,
          label,
        );

        if (outcome === 'foreign') unresolved.push(artifact.file);
      } catch (error) {
        unresolved.push(artifact.file);
        failures.push(error instanceof Error ? error.message : String(error));
      }
    }

    if (unresolved.length > 0)
      throw new Error(
        label +
          ' cleanup incomplete; unresolved storage effect remains at: ' +
          unresolved.join(', ') +
          '; reconcile those invocation-created paths before retry' +
          (failures.length > 0 ? `; cleanup failures: ${failures.join('; ')}` : ''),
        failure,
      );
  };

  try {
    for (const artifact of artifacts) persist(artifact);

    validate?.();
  } catch (error) {
    restoreWrittenArtifacts({ cause: error });
    throw error;
  }
}

function publish(root: string, file: string, value: unknown): Buffer {
  const access = requireSafeRepositoryAccess(root),
    bytes = Buffer.from(canonicalJson(value) + '\n');

  if (access.fileExists(file, 'assurance artifact retry'))
    requireAssurance(access.readBytes(file, 'assurance artifact').equals(bytes), 'artifact retry differs');
  else access.writeExclusive(file, bytes.toString('utf8'), 'assurance artifact');

  return bytes;
}
/** Explicit current revalidation is not a claim that missing prerequisites passed before an earlier writer. */

type AssurancePreparationInput = {
  root: string;
  config: AgentRuntimeConfig;
  store: HostStateStore;
  identity: WorkIdentity;
  journal: MastraSessionLedgerSnapshot;
  preparationPath: string;
};

type AssurancePreparationStore = Pick<
  HostStateStore,
  | 'readHostStateSnapshot'
  | 'projectLifecycleTransition'
  | 'compareAndSwapHostState'
  | 'readFinalAssurance'
  | 'compareAndSwapFinalAssurance'
  | 'snapshotCurrentTaskSourceSources'
> & {
  readonly readHistoricalCorrectiveSuccessor?: HostStateStore['readHistoricalCorrectiveSuccessor'];
  readonly readStoppedSourceCaptureReceipt?: HostStateStore['readStoppedSourceCaptureReceipt'];
};

type BoundAssurancePreparationInput = Omit<AssurancePreparationInput, 'store'> & {
  store: AssurancePreparationStore;
  capturedInputs?: ReadonlyMap<string, Buffer>;
};

function requireReusableFinalAssurance(
  existing: FinalAssuranceSnapshot,
  sourceDigest: string,
  preparationPath: string,
): FinalAssuranceSnapshot {
  requireAssurance(
    existing.state.packet.implementation_fingerprint === sourceDigest &&
      existing.state.packet.preparation_path === preparationPath,
    'existing assurance requires normal correction/revalidation',
  );

  return existing;
}

export function prepareFinalAssurance(input: AssurancePreparationInput): FinalAssuranceSnapshot {
  return prepareLifecycleAssurance(input, 'final', (work) => {
    if (!input.journal.state.corrective_execution)
      input.store.verifyOrdinaryAssuranceEngine(input.identity, work, input.journal);
  });
}
/** Called by the Host with a preparation-only view bound to its producer transaction. */

export function prepareBoundFinalAssurance(input: BoundAssurancePreparationInput): FinalAssuranceSnapshot {
  return prepareLifecycleAssurance(input, 'final');
}

export function prepareLifecycleForCorrection(input: AssurancePreparationInput): HostStateSnapshot {
  return prepareLifecycleAssurance(input, 'correction');
}

function resolveWriterCorrectionCapture(
  store: AssurancePreparationStore,
  identity: WorkIdentity,
  journalState: MastraSessionLedgerState,
  workflow: AgentRuntimeConfig['workflows'][string],
  work: WorkState,
): VerifiedWriterCorrectionCapture | null {
  if (!store.readStoppedSourceCaptureReceipt) return null;

  if (
    (work.lifecycle.phase !== 'EXECUTE' && work.lifecycle.phase !== 'PLAN') ||
    work.lifecycle.seal !== null ||
    work.lifecycle.assurance.correction_count !== 0
  )
    return null;
  let observed: ReturnType<typeof settledSessionItems>['observed'];

  try {
    observed = settledSessionItems(journalState).observed;
  } catch {
    return null;
  }

  const failed = observed.filter((item) => item.observation?.status === 'reported_failed');

  if (failed.length !== 1) return null;
  const item = failed[0]!;

  if (workflow.stages.find((stage) => stage.id === item.request.stage_id)?.kind !== 'develop') return null;

  const verified = verifyWriterCaptureReceipt(
    store.readStoppedSourceCaptureReceipt(identity, journalState.attempt, item.request.action_id),
    work.binding.implementation_paths,
  );

  return matchesWriterObservation(verified, item) ? verified : null;
}

function checkFocusedVerdicts(
  completed: readonly MastraSessionLedgerState['items'][number][],
  stages: readonly (AgentRuntimeConfig['workflows'][string]['stages'][number] | undefined)[],
  goal: 'final' | 'correction',
) {
  for (const [index, item] of completed.entries()) {
    const stage = stages[index];
    const kind = stage?.kind;

    if (kind === 'validate' && stage?.produces.includes('ValidationReceipt/v1')) {
      const verdict = parseObservedValidatorVerdict(item.observation!);
      requireAssurance(goal === 'correction' || verdict.verdict === 'pass', 'focused validator failed');
    }

    if (kind === 'test') {
      const verdict = parseObservedTesterVerdict(item.observation!);
      requireAssurance(goal === 'correction' || verdict.status === 'pass', 'focused tester failed');
    }
  }
}

function focusedAssuranceEvidence(
  journal: MastraSessionLedgerSnapshot,
  workflow: AgentRuntimeConfig['workflows'][string],
  retained: RetainedFocusedEvidence | null,
  goal: 'final' | 'correction',
) {
  const current =
    goal === 'correction'
      ? selectCorrectiveEvidence(journal.state, workflow).observed
      : journal.state.completed.flatMap((wave) => wave.items);

  const completed = retained
    ? [retained.writer.item, ...retained.validations.map(({ item }) => item), ...current]
    : current;

  requireAssurance(
    completed.length > 0 &&
      completed.every(
        (item) =>
          item.issue_id &&
          item.observation &&
          (goal === 'correction' || item.observation.status === 'reported_complete'),
      ),
    'focused workflow has failed or unknown outcomes',
  );
  const stages = completed.map((item) => workflow.stages.find((stage) => stage.id === item.request.stage_id));
  const kinds = stages.map((stage) => stage?.kind);
  requireAssurance(
    kinds.includes('develop') &&
      stages.some((stage) => stage?.kind === 'validate' && stage.produces.includes('ValidationReceipt/v1')) &&
      (goal === 'correction' || kinds.includes('test')),
    'accepted writer and required focused stages are missing',
  );

  checkFocusedVerdicts(completed, stages, goal);

  return { completed, stages, kinds };
}

function readAssurancePreparation(input: BoundAssurancePreparationInput, goal: 'final' | 'correction') {
  const { root, config, store, identity, journal, preparationPath } = input,
    access = requireSafeRepositoryAccess(root);

  const readPreparationInput = (path: string, label: string) => {
    if (!input.capturedInputs) return access.readBytes(path, label);
    const bytes = input.capturedInputs.get(path);
    requireAssurance(bytes, 'authorized preparation input is missing: ' + path);

    return bytes;
  };

  const host = store.readHostStateSnapshot(identity),
    work = host.work;

  const workflow = work ? config.workflows[work.binding.workflow_id] : undefined;
  // A2b writer preparation (branched by design): a capture-settled writer
  // failure at the pre-writer frontier (PLAN, or EXECUTE when already there)
  // skips the final-assurance prerequisite stack entirely
  // (no ValidationReceipt stages, five records, documentation precheck or
  // VERIFY requirement). The caller must already have reacquired the lease;
  // authorization re-verifies the receipt binding before any write.

  if (
    goal === 'correction' &&
    work &&
    host.ledger &&
    workflow &&
    resolveWriterCorrectionCapture(store, identity, journal.state, workflow, work)
  )
    return { kind: 'writer' as const, host };
  const raw = readPreparationInput(preparationPath, 'final assurance preparation');
  requireAssurance(raw.length <= 64 * 1024, 'preparation is unbounded');
  const preparation = finalAssurancePreparationSchema.parse(JSON.parse(raw.toString('utf8')));
  requireAssurance(
    work && host.ledger && preparation.work_id === identity.work_id && preparation.attempt === journal.state.attempt,
    'preparation work/attempt differs',
  );

  return { kind: 'configured' as const, host, work, workflow, readPreparationInput, access, preparation };
}

type ConfiguredPreparation = Extract<ReturnType<typeof readAssurancePreparation>, { kind: 'configured' }>;

function resolvePreparationEvidence(
  input: BoundAssurancePreparationInput,
  ctx: ConfiguredPreparation,
  goal: 'final' | 'correction',
) {
  const { root, store, identity, journal } = input;
  const { host, work, workflow } = ctx;
  // Resolved from the Host's retained successor record when present; bound
  // preparation stores without the reader simply carry no lineage.
  const successorReceipt = store.readHistoricalCorrectiveSuccessor?.(identity, journal.state.attempt) ?? null;

  const lineage: CorrectiveAuthorityLineage | undefined = successorReceipt
    ? { priorBinding: successorReceipt.prior_work.binding, successorBinding: successorReceipt.successor_binding }
    : undefined;

  const retained =
    workflow && readOnlyCorrective(workflow, journal.state.corrective_execution)
      ? readCorrectivePacketJournals(root, work, journal, workflow, undefined, lineage).retained
      : null;

  if (!retained) validateWorkSessionBinding(work, journal.state, root, lineage);
  requireAssurance(
    journal.state.work_id === identity.work_id &&
      (goal === 'correction' || (journal.state.step_id === null && journal.state.items.length === 0)),
    'configured workflow has unfinished actions',
  );
  requireAssurance(workflow, 'configured workflow missing');

  const { completed, stages, kinds } = focusedAssuranceEvidence(journal, workflow, retained, goal);

  const source = snapshotAdmittedTaskSources({
    store,
    host,
    canonicalHostRoot: root,
    paths: work.lifecycle.scope.allowed_paths,
    attempt: journal.state.attempt,
  });

  requireAssurance(
    source.digest === journal.state.source_scope?.digest,
    'current source differs from accepted focused evidence',
  );

  return { source, completed, stages, kinds, workflow, successorReceipt };
}

function preparationPrerequisites(input: BoundAssurancePreparationInput, ctx: ConfiguredPreparation) {
  const { root, identity } = input;
  const { readPreparationInput, work, preparation } = ctx;

  const precheckBytes = readPreparationInput(
      preparation.documentation_precheck_path,
      'actual current documentation precheck',
    ),
    precheckClearId = parseClearIdReference(precheckBytes);

  const precheckCycle = /\/documentation-closeout-(\d{4})\.v1\.json$/u.exec(preparation.documentation_precheck_path);
  requireAssurance(precheckCycle, 'current documentation precheck cycle missing');
  verifyDocumentationClearReference({
    repository_root: root,
    repository_id: work.binding.repository_id,
    project_id: work.binding.project_ids[0]!,
    work_id: identity.work_id,
    source_revision: work.binding.work_source_revision,
    scope_paths: [...work.lifecycle.scope.allowed_paths],
    reference_path: preparation.documentation_precheck_path,
    reference_sha256: sha256(precheckBytes),
    reference_id: precheckClearId,
    expected_cycle: Number(precheckCycle[1]),
  });
  requireAssurance(
    new Set(preparation.prerequisites.map((item) => item.kind)).size === 5,
    'all five genuine prerequisites required',
  );

  return preparation.prerequisites.map((item) => {
    const bytes = readPreparationInput(item.path, 'current prerequisite');
    requireAssurance(bytes.length <= 64 * 1024, 'current prerequisite is unbounded');
    const record = lifecyclePreparationObservationSchema.parse(JSON.parse(bytes.toString('utf8')));
    requireAssurance(
      record.kind === item.kind &&
        record.work_id === identity.work_id &&
        record.attempt === preparation.attempt &&
        record.source_revision === work.binding.work_source_revision &&
        record.scope_id === work.binding.scope_id &&
        record.config_digest === work.binding.config_digest &&
        canonicalJson(record.ac_ids) === canonicalJson(work.binding.ac_ids) &&
        record.status === 'pass' &&
        record.gaps.length === 0,
      'genuine current prerequisite has a GAP or foreign binding: ' + item.kind,
    );
    validateObservedEvidenceReferences(record.evidence_refs);
    requireAssurance(
      record.observations.every((observation) => record.evidence_refs.includes(observation.evidence_ref)),
      'prerequisite observation has no evidence reference',
    );

    const required = {
      source_plan: ['scope_acceptance_trace', 'verification_rollback'],
      platform_knowledge: ['platform_contracts', 'official_reference_lookup'],
      implementation_policy: ['root_cause_owner', 'affected_callers', 'existing_primitives'],
      change_impact_pre: ['affected_paths', 'invalidation', 'rollback'],
      documentation_validation: ['current_inventory', 'current_clear'],
    }[item.kind];

    requireAssurance(
      required.every((mechanic) => record.observations.some((observation) => observation.mechanic === mechanic)),
      'required preparation observations missing: ' + item.kind,
    );

    return reference(
      work,
      item.kind,
      item.path,
      bytes,
      record.schema,
      record.record_id,
      item.kind === 'documentation_validation' ? 'pass' : null,
    );
  });
}

type PreparationEvidence = ReturnType<typeof resolvePreparationEvidence>;

function advanceToVerification(
  input: BoundAssurancePreparationInput,
  ctx: ConfiguredPreparation,
  evidence: PreparationEvidence,
  goal: 'final' | 'correction',
) {
  const { identity, store, journal, root } = input;
  const { access, preparation } = ctx;
  const { successorReceipt, completed, kinds, source } = evidence;
  const prerequisites = preparationPrerequisites(input, ctx);
  let { host, work } = ctx;

  const commit = (next: WorkState) => {
    host = store.compareAndSwapHostState({
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      expectedSessionJournal: { attempt: preparation.attempt, version: journal.version },
      nextWork: next,
      nextLedger: { ...host.ledger!, revision: host.ledger!.revision + 1 },
    });
    requireAssurance(host.work, 'committed assurance work missing');
    work = host.work;
  };
  // Successor-joined preparation supersedes A-derived current references:
  // a fresh B-bound prerequisite of a singleton kind retires the prior
  // current ref of that kind (recorded 'retired', never deleted) instead of
  // appending beside it. Without a successor receipt the prior behavior
  // (multiple-current denial at CAS validation) is preserved fail-closed.

  const successorJoined =
    successorReceipt !== null &&
    canonicalJsonDigest(successorReceipt.successor_binding) === canonicalJsonDigest(work.binding);

  const append = (refs: LifecycleArtifactReference[], extra: Partial<WorkState['lifecycle']> = {}) => {
    const fresh = refs.filter((ref) => {
      const old = work.lifecycle.references.find(
        (old) => old.disposition === 'current' && old.kind === ref.kind && old.record_id === ref.record_id,
      );

      if (!old) return true;
      requireAssurance(canonicalJson(old) === canonicalJson(ref), 'preparation reference retry differs');

      return false;
    });

    if (!fresh.length && !Object.keys(extra).length) return host;
    const retiringKinds = new Set(successorJoined ? fresh.map((ref) => ref.kind) : []);

    commit({
      ...work,
      revision: work.revision + 1,
      lifecycle: {
        ...work.lifecycle,
        ...extra,
        revision: work.revision + 1,
        references: [
          ...work.lifecycle.references.map((old) =>
            old.disposition === 'current' && retiringKinds.has(old.kind)
              ? { ...old, disposition: 'retired' as const }
              : old,
          ),
          ...fresh,
        ],
      },
    });

    return host;
  };

  const transition = (phase: 'TRACE' | 'PLAN' | 'EXECUTE' | 'VERIFY') =>
    commit(
      store.projectLifecycleTransition(
        work,
        phase,
        'Current explicit assurance preparation; preserve original execution observations.',
      ),
    );

  const prepareExecution = () => {
    if (work.lifecycle.phase === 'INTAKE') transition('TRACE');

    if (work.lifecycle.phase === 'TRACE') {
      append([
        prerequisites[preparation.prerequisites.findIndex((item) => item.kind === 'source_plan')]!,
        reference(
          work,
          'implementation_scope',
          work.contracts.scope.path,
          access.readBytes(work.contracts.scope.path, 'scope'),
          work.contracts.scope.schema,
          work.binding.scope_id,
        ),
        reference(
          work,
          'acceptance_manifest',
          work.contracts.acceptance.path,
          access.readBytes(work.contracts.acceptance.path, 'acceptance'),
          work.contracts.acceptance.schema,
          'acceptance-' + identity.work_id,
        ),
      ]);
      transition('PLAN');
    }

    if (work.lifecycle.phase === 'PLAN') {
      append(prerequisites.filter((ref) => ref.kind !== 'source_plan'));
      transition('EXECUTE');
    }
  };

  prepareExecution();
  const base = `.agent/work/${identity.work_id}/final-assurance-${work.lifecycle.assurance.correction_count + 1}`;

  const sealImplementation = () => {
    // Seal and VERIFY each commit once. Final preparation also attaches the review packet.
    assertLedgerRevisions(host.ledger!, goal === 'final' ? 3 : 2);

    const implementation = {
      schema: 'FinalAssuranceImplementation/v1',
      work_id: identity.work_id,
      attempt: preparation.attempt,
      source_revision: work.binding.work_source_revision,
      implementation_fingerprint: source.digest,
      observations: completed.filter((_, index) => kinds[index] === 'develop').map((item) => item.observation),
    };

    const file = base + '-implementation.json',
      bytes = publish(root, file, implementation),
      revision = work.revision + 1;

    const sealed = {
      ...work,
      revision,
      lifecycle: {
        ...work.lifecycle,
        revision,
        seal: {
          sealed_revision: revision,
          sealed_at: new Date().toISOString(),
          implementation_fingerprint: source.digest,
        },
      },
    };

    commit({
      ...sealed,
      lifecycle: {
        ...sealed.lifecycle,
        references: [
          ...sealed.lifecycle.references,
          reference(
            sealed,
            'implementation_result',
            file,
            bytes,
            implementation.schema,
            'implementation-' + identity.work_id + '-' + work.lifecycle.assurance.correction_count,
          ),
        ],
      },
    });
  };

  const verifyExecution = () => {
    if (work.lifecycle.phase === 'EXECUTE') {
      if (work.lifecycle.seal) {
        requireAssurance(
          work.lifecycle.seal.implementation_fingerprint === source.digest &&
            work.lifecycle.references.some(
              (ref) =>
                ref.kind === 'implementation_result' &&
                ref.disposition === 'current' &&
                ref.implementation_fingerprint === source.digest,
            ),
          'execution seal has no matching current implementation evidence',
        );
      } else sealImplementation();
      transition('VERIFY');
    }
  };

  verifyExecution();
  requireAssurance(work.lifecycle.phase === 'VERIFY', 'work is not in verification');

  return { host, work, base, append };
}

function publishAssurance(
  input: BoundAssurancePreparationInput,
  ctx: ConfiguredPreparation,
  evidence: PreparationEvidence,
  verified: ReturnType<typeof advanceToVerification>,
) {
  const { identity, store, config, root, preparationPath } = input;
  const { access, preparation } = ctx;
  const { source, workflow, completed, kinds, stages } = evidence;
  const { host, work, append, base } = verified;

  const save = (packet: FinalAssurancePacket, current: HostStateSnapshot) => {
    return store.compareAndSwapFinalAssurance({
      identity,
      attempt: preparation.attempt,
      expected: null,
      expectedWork: current.workVersion!,
      expectedLedger: current.ledgerVersion!,
      next: createFinalAssuranceState(packet),
    });
  };

  const currentAssurance = store.readFinalAssurance(identity, preparation.attempt);

  if (currentAssurance) return requireReusableFinalAssurance(currentAssurance, source.digest, preparationPath);

  const pendingPacket = work.lifecycle.references.find(
    (ref) => ref.kind === 'review_packet' && ref.disposition === 'current',
  );

  if (pendingPacket) {
    const bytes = access.readBytes(pendingPacket.path, 'pending atomic assurance publication');
    const mismatch = 'pending assurance publication differs';
    requireAssurance(sha256(bytes) === pendingPacket.sha256, mismatch);
    const packet = finalAssurancePacketSchema.parse(JSON.parse(bytes.toString('utf8')));
    requireAssurance(
      packet.packet_id === pendingPacket.record_id &&
        packet.work_id === identity.work_id &&
        packet.attempt === preparation.attempt &&
        packet.generation === work.lifecycle.assurance.review_generation &&
        packet.preparation_path === preparationPath &&
        packet.implementation_fingerprint === source.digest,
      mismatch,
    );

    return save(packet, host);
  }

  const generation = work.lifecycle.assurance.review_generation + 1;

  const assignment = workflow.stages
    .filter((stage) => stage.kind === 'validate' && stage.produces.includes('ValidationReceipt/v1'))
    .flatMap((stage) => stage.assignments)
    .find((entry) => config.agents.profiles[entry.profile]?.mutation_scope === 'none');

  requireAssurance(assignment, 'configured readonly validator profile missing');
  const profile = config.agents.profiles[assignment.profile]!;

  const packet: FinalAssurancePacket = {
    schema: 'FinalAssurancePacket/v1',
    packet_id: 'final-' + identity.work_id + '-' + generation,
    work_id: identity.work_id,
    attempt: preparation.attempt,
    source_revision: work.binding.work_source_revision,
    scope_id: work.binding.scope_id,
    config_digest: runtimeConfigDigest(config),
    implementation_fingerprint: source.digest,
    generation,
    ac_ids: [...work.binding.ac_ids],
    excluded_actor_ids: [...new Set(completed.map((item) => item.observation!.agent_id))],
    preparation_path: preparationPath,
    role: assignment.role,
    model: profile.model,
    reasoning: profile.reasoning,
  };

  assertLedgerRevisions(host.ledger!, 1);

  const packetPath = base + '-packet.json',
    packetBytes = publish(root, packetPath, packet);

  const packetWork = {
    ...work,
    lifecycle: {
      ...work.lifecycle,
      assurance: {
        ...work.lifecycle.assurance,
        review_generation: generation,
        delivery_cycle_id: 'delivery-' + packet.packet_id,
      },
    },
  };

  const receipts = completed.flatMap((item, index) => {
    const kind = kinds[index];

    if (kind !== 'test' && !(kind === 'validate' && stages[index]?.produces.includes('ValidationReceipt/v1')))
      return [];

    const file = base + '-focused-' + item.request.action_id + '.json',
      bytes = publish(root, file, item.observation);

    return [
      reference(
        packetWork,
        kind === 'test' ? 'test_receipt' : 'validation_receipt',
        file,
        bytes,
        'VidaSessionObservation/v1',
        item.request.action_id,
        'pass',
        item.observation!.agent_id,
      ),
    ];
  });

  const published = append(
    [reference(packetWork, 'review_packet', packetPath, packetBytes, packet.schema, packet.packet_id), ...receipts],
    { assurance: packetWork.lifecycle.assurance },
  );

  return save(packet, published);
}

function prepareLifecycleAssurance(
  input: BoundAssurancePreparationInput,
  goal: 'final',
  verifyEngine?: (work: WorkState) => void,
): FinalAssuranceSnapshot;
function prepareLifecycleAssurance(input: BoundAssurancePreparationInput, goal: 'correction'): HostStateSnapshot;
function prepareLifecycleAssurance(
  input: BoundAssurancePreparationInput,
  goal: 'final' | 'correction',
  verifyEngine?: (work: WorkState) => void,
): FinalAssuranceSnapshot | HostStateSnapshot {
  const ctx = readAssurancePreparation(input, goal);

  if (ctx.kind === 'writer') return ctx.host;
  const evidence = resolvePreparationEvidence(input, ctx, goal);
  const { store, identity, preparationPath } = input;
  const { source } = evidence;
  const { work, preparation } = ctx;
  const existing = goal === 'final' ? store.readFinalAssurance(identity, preparation.attempt) : null;

  if (existing) return requireReusableFinalAssurance(existing, source.digest, preparationPath);

  verifyEngine?.(work);
  const verified = advanceToVerification(input, ctx, evidence, goal);

  if (goal === 'correction') return verified.host;

  return publishAssurance(input, ctx, evidence, verified);
}

export function finalAssuranceReceiptReferences(
  root: string,
  work: WorkState,
  state: FinalAssuranceState,
): LifecycleArtifactReference[] {
  requireAssurance(finalAssuranceStatus(state) === 'reviewed', 'exactly three passing review/reverse pairs required');

  const preparation = finalAssurancePreparationSchema.parse(
    JSON.parse(requireSafeRepositoryAccess(root).readText(state.packet.preparation_path, 'assurance preparation')),
  );

  const access = requireSafeRepositoryAccess(root),
    clearBytes = access.readBytes(preparation.clear_path, 'current CLEAR'),
    clearId = parseClearIdReference(clearBytes);

  verifyDocumentationClearReference({
    repository_root: root,
    repository_id: work.binding.repository_id,
    project_id: work.binding.project_ids[0]!,
    work_id: work.binding.lifecycle_work_id,
    source_revision: work.binding.work_source_revision,
    scope_paths: [...work.lifecycle.scope.allowed_paths],
    reference_path: preparation.clear_path,
    reference_sha256: sha256(clearBytes),
    reference_id: clearId,
    expected_cycle: state.packet.generation,
  });
  const manifestBytes = access.readBytes(preparation.delivery_manifest_path, 'delivery manifest');
  const manifestSchema = validateDeliveryManifest(manifestBytes, state.packet);

  const artifacts = state.actions.map((action) => {
    const file = `.agent/work/${work.binding.lifecycle_work_id}/final-${action.action_id}.json`,
      bytes = Buffer.from(canonicalJson(action.observation!) + '\n');

    if (access.fileExists(file, 'assurance artifact retry'))
      requireAssurance(access.readBytes(file, 'assurance artifact').equals(bytes), 'artifact retry differs');

    return { file, bytes, action };
  });

  publishOwnedArtifacts(access, artifacts, 'assurance artifact', requireAssurance);

  const refs = artifacts.map(({ action, file, bytes }) => {
    const report = action.observation!;

    return reference(
      work,
      action.kind === 'review' ? 'review_receipt' : 'reverse_validation',
      file,
      bytes,
      report.schema,
      action.action_id,
      'pass',
      report.agent_id,
    );
  });

  refs.push(
    reference(
      work,
      'documentation_clear',
      preparation.clear_path,
      clearBytes,
      'DocumentationClearCheckpoint/v1',
      clearId,
      'pass',
    ),
  );

  refs.push(
    reference(
      work,
      'delivery_manifest',
      preparation.delivery_manifest_path,
      manifestBytes,
      manifestSchema,
      'delivery-' + state.packet.packet_id,
    ),
  );

  return refs;
}

export function validateDeliveryManifest(manifestBytes: Buffer, packet: FinalAssurancePacket) {
  const parsedManifest: unknown = JSON.parse(manifestBytes.toString('utf8'));
  const manifest = isPlainRecord(parsedManifest) ? parsedManifest : undefined;
  const manifestSchema: unknown = manifest?.schema;
  const manifestDestination: unknown = manifest?.destination;
  const manifestOrder: unknown = manifest?.order;
  const manifestPostDeploymentChecks: unknown = manifest?.post_deployment_checks;

  if (
    manifestSchema !== 'FinalAssuranceDelivery/v1' ||
    manifest?.work_id !== packet.work_id ||
    manifest?.implementation_fingerprint !== packet.implementation_fingerprint ||
    !isStringValue(manifestDestination) ||
    manifestDestination.length === 0 ||
    !Array.isArray(manifestOrder) ||
    !Array.isArray(manifestPostDeploymentChecks) ||
    manifestPostDeploymentChecks.length === 0
  )
    throw new Error('GAP-FINAL-ASSURANCE-001: current explicit delivery manifest missing');

  return manifestSchema;
}
