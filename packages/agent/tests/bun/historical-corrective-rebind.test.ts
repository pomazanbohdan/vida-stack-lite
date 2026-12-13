import { Database } from 'bun:sqlite';
import { expect, setSystemTime, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { run } from '../../bin/run.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  runtimePackageAccess,
  runtimePackageCodePaths,
} from '../../src/config/runtime-config.ts';
import {
  snapshotRuntimeManifestSources,
  snapshotRuntimePackageSources,
} from '../../src/orchestration/scoped-source-snapshot.ts';
import {
  createHistoricalCorrectiveSuccessorVerifier,
  hasFreshCorrectiveGeneration,
  historicalCorrectiveAuthorizationConfigMatches,
  historicalCorrectivePreparationConfigMatches,
  historicalCorrectiveSuccessorBinding,
  validateHistoricalCorrectiveSuccessorRequest,
  type HistoricalCorrectiveSuccessorReceipt,
  type HistoricalCorrectiveSuccessorRequest,
} from '../../src/orchestration/historical-corrective-rebind.ts';
import { validateWorkState } from '../../src/contracts/work-state-schema.ts';
import { getWorkItemType } from '../../src/work-items/catalog.ts';
import type { WorkflowSessionReservation } from '../../src/runtime-kernel.ts';
import { readLocalSourceWriteAuthorization } from '../../src/orchestration/local-source-authorization.ts';
import { sourcePreparationJournalEvidence } from '../../src/orchestration/observed-receipt-evidence.ts';
import { buildAdmittedDevelopmentPacket } from '../../src/orchestration/admitted-development-packet.ts';
import { HostStateStore, type HostStateSnapshot, type WorkIdentity, type WorkState } from '../../src/host-state.ts';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRunState,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  MastraSessionLedger,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  prepareFinalAssurance,
  prepareLifecycleForCorrection,
  readCorrectivePacketJournals,
} from '../../src/orchestration/final-assurance.ts';
import { createSessionActionProjector } from '../../src/orchestration/session-handoff.ts';
import { readSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import {
  suspendTerminalOwnerWork,
  type TerminalOwnerSuspensionInput,
} from '../../src/orchestration/suspend-local-work.ts';
import type { DeliveredContinuationProof } from '../../src/orchestration/delivered-work-continuation.ts';
import type { MastraLedgerItem } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  createFailedFinalCorrectionFixture,
  writeFailedFinalPreparationInputs,
} from '../helpers/failed-final-correction-fixture.ts';
import { assertAdmittedRuntimeCodeCurrent } from '../../src/orchestration/admitted-session-execution.ts';
import {
  checkedString,
  checkedStringArray,
  historicalFixture,
  parseSessionJournalPayload,
  querySqliteRow,
  registerRuntimeConfigFixtureCleanup,
  retainedSourceCorrectionFixture,
  withDatabase,
  type MutableFixture,
} from '../helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();

const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function record(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) throw new Error('Expected a fixture result object');

  return value;
}

function isMutableFixtureCopy<T>(value: unknown): value is MutableFixture<T> {
  // structuredClone returns a detached, unfrozen deep copy carrying the source shape.
  return typeof value === 'object' && value !== null;
}

function mutableFixtureCopy<T>(value: T): MutableFixture<T> {
  const copy: unknown = structuredClone(value);

  if (!isMutableFixtureCopy<T>(copy)) throw new Error('Fixture copy is not an object');

  return copy;
}

function mutableWorkState(payload: string): MutableFixture<WorkState> {
  const parsed: unknown = JSON.parse(payload);

  if (!validateWorkState(parsed)) throw new Error('Fixture WorkState payload is invalid');

  return mutableFixtureCopy(parsed);
}

function mutableSessionJournal(payload: string): MutableFixture<MastraSessionLedgerState> {
  return mutableFixtureCopy(parseSessionJournalPayload(payload));
}

type PacketWorkItem = Parameters<typeof buildAdmittedDevelopmentPacket>[0]['workItem'];

function isPacketWorkItem(value: unknown): value is PacketWorkItem {
  return (
    isRecord(value) &&
    value.schema === 'WorkItem/v1' &&
    typeof value.id === 'string' &&
    typeof value.canonical_kind === 'string' &&
    typeof value.intent === 'string' &&
    typeof value.project_id === 'string' &&
    typeof value.title === 'string' &&
    typeof value.description === 'string' &&
    typeof value.provider === 'string' &&
    typeof value.provider_type === 'string' &&
    Array.isArray(value.risk_flags) &&
    value.risk_flags.every((entry: unknown) => typeof entry === 'string') &&
    Array.isArray(value.labels) &&
    value.labels.every((entry: unknown) => typeof entry === 'string')
  );
}

function requiredPacketWorkItem(value: unknown): PacketWorkItem {
  if (!isPacketWorkItem(value)) throw new Error('Admitted work item fixture is invalid');

  return value;
}

function requiredSelectionKind(
  value: string,
): Parameters<typeof buildAdmittedDevelopmentPacket>[0]['selection']['kind'] {
  const workItemType = getWorkItemType(value);

  if (!workItemType) throw new Error('Admitted work item kind is invalid');

  return workItemType.kind;
}

function requiredSelectionIntent(
  value: string,
): Parameters<typeof buildAdmittedDevelopmentPacket>[0]['selection']['intent'] {
  if (
    value === 'information_research' ||
    value === 'implementation_new' ||
    value === 'implementation_change' ||
    value === 'bug_fix' ||
    value === 'task_execution'
  )
    return value;

  throw new Error('Admitted work item intent is invalid');
}

function withProfileModel(config: AgentRuntimeConfig, model: string): AgentRuntimeConfig {
  const clone = mutableFixtureCopy(config);
  const profiles = Object.values(clone.agents.profiles);
  const profile = profiles[0];

  if (!profile) throw new Error('Fixture config has no agent profile');
  profile.model = model;

  return clone;
}

function livePlanes(config: AgentRuntimeConfig) {
  const access = runtimePackageAccess(),
    codePaths = runtimePackageCodePaths(config.runtime.bundle, access),
    snapshot = snapshotRuntimePackageSources(access, config.runtime.bundle, codePaths),
    schemaEntry = snapshot.entries.find(
      (entry) => entry.path === config.runtime.bundle + '/schemas/agent-runtime-config.v1.schema.json',
    );

  if (!schemaEntry?.exists) throw new Error('Live schema entry missing');

  return { codeDigest: snapshot.digest, schemaDigest: schemaEntry.sha256, codePaths, entries: snapshot.entries };
}

const workRowById = (database: Database, workId: string) =>
  database
    .query<{ revision: number; payload: string; digest: string }, [string]>(
      "SELECT revision,payload,digest FROM agent_host_state WHERE kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
    )
    .get(workId);

/**
 * Rewrite the protected intake with the prior bundle inventory (live minus
 * the A2 successor module), refreshing only the artifact ref SHA — the
 * 0.1.34-intake vs 0.1.35-live shape the equal-inventory fixtures masked.
 */
function mutateIntakeToStaleInventory(input: {
  readonly root: string;
  readonly database: Database;
  readonly identity: WorkIdentity;
}): number {
  const row = workRowById(input.database, input.identity.work_id);

  if (!row) throw new Error('Stale-intake fixture work row missing');

  const work = mutableWorkState(row.payload),
    ref = work.artifacts.find((artifact) => artifact.artifact_id === 'local-session-intake');

  if (!ref) throw new Error('Stale-intake fixture intake ref missing');

  const intake = record(JSON.parse(readFileSync(path.join(input.root, ref.path), 'utf8')));
  const intakePaths = checkedStringArray(intake.runtime_code_paths, 'stale-intake runtime_code_paths');

  const stale = intakePaths.filter((entry) => entry !== 'vida-agent/src/orchestration/historical-corrective-rebind.ts');

  if (stale.length === intakePaths.length) throw new Error('Stale-intake fixture inventory unchanged');
  const bytes = Buffer.from(JSON.stringify({ ...intake, runtime_code_paths: stale }));
  writeFileSync(path.join(input.root, ref.path), bytes);
  ref.sha256 = sha(bytes);
  input.database
    .query(
      "UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
    )
    .run(canonicalJson(work), canonicalJsonDigest(work), input.identity.work_id);

  return stale.length;
}

/**
 * Attach an A-derived current `implementation_policy` reference (record_id
 * `prewriter-<uuid>`, A config digest) at PLAN — the sd-task shape whose
 * fresh B prerequisite previously appended beside it.
 */
function insertDerivedImplementationPolicyRef(input: {
  readonly root: string;
  readonly database: Database;
  readonly identity: WorkIdentity;
}): string {
  const row = workRowById(input.database, input.identity.work_id);

  if (!row) throw new Error('Derived-ref fixture work row missing');

  const work = mutableWorkState(row.payload),
    recordId = 'prewriter-' + randomUUID(),
    recordPath = `.agent/work/${input.identity.work_id}/preparations/implementation-policy-${recordId}.v1.json`,
    bytes = Buffer.from(
      json({
        schema: 'LifecyclePreparationObservation/v1',
        record_id: recordId,
        kind: 'implementation_policy',
        work_id: input.identity.work_id,
        attempt: 1,
        source_revision: work.binding.work_source_revision,
        scope_id: work.binding.scope_id,
        config_digest: work.binding.config_digest,
        ac_ids: work.binding.ac_ids,
        observed_at: new Date().toISOString(),
        observer_id: 'fixture:a2-derived-prewriter',
        status: 'pass',
        evidence_refs: ['local://fixture/derived-prewriter'],
        observations: ['root_cause_owner', 'affected_callers', 'existing_primitives'].map((mechanic) => ({
          mechanic,
          actual: 'Derived under configuration A by the admitted prewriter.',
          evidence_ref: 'local://fixture/derived-prewriter',
        })),
        gaps: [],
      }),
    );

  mkdirSync(path.join(input.root, path.dirname(recordPath)), { recursive: true });
  writeFileSync(path.join(input.root, recordPath), bytes);
  work.revision += 1;
  work.lifecycle = {
    ...work.lifecycle,
    revision: work.lifecycle.revision + 1,
    references: [
      ...work.lifecycle.references,
      {
        schema: 'LifecycleArtifactReference/v1',
        kind: 'implementation_policy',
        artifact_schema: 'LifecyclePreparationObservation/v1',
        record_id: recordId,
        path: recordPath,
        sha256: sha(bytes),
        source_revision: work.binding.work_source_revision,
        scope_id: work.binding.scope_id,
        ac_ids: [...work.binding.ac_ids],
        generation: null,
        implementation_fingerprint: null,
        delivery_cycle_id: null,
        principal: null,
        decision: null,
        disposition: 'current',
      },
    ],
  };
  input.database
    .query(
      "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
    )
    .run(work.revision, canonicalJson(work), canonicalJsonDigest(work), input.identity.work_id);

  return recordId;
}

/** Install the proof fence as the Host retained maintenance fence record. */
function setHostFence(database: Database, workspaceId: string, fence: unknown) {
  const fenceRecord = record(fence);

  database.exec(
    'CREATE TABLE IF NOT EXISTS agent_host_maintenance (workspace_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL)',
  );
  database
    .query('INSERT OR REPLACE INTO agent_host_maintenance VALUES(?,?,?,?)')
    .run(workspaceId, Number(fenceRecord.revision), canonicalJson(fenceRecord), canonicalJsonDigest(fenceRecord));
}

function successorStore(database: Database, workspaceId: string, root: string): HostStateStore {
  const verifier = createHistoricalCorrectiveSuccessorVerifier(root);

  const store = new HostStateStore(
    database,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
    undefined,
    undefined,
    undefined,
    false,
    verifier,
  );

  return store;
}

/**
 * Owner fence binding (runtime-config-rebind.ts fenceBinding): the released
 * Host fence for a transition must carry exactly this binding, derived from
 * the retained plan and its plan digest alone.
 */
function ownerFenceBinding(plan: Record<string, unknown>, planDigest: string) {
  return {
    schema: 'MaintenanceFenceBinding/v1' as const,
    project_ids: checkedStringArray(plan.project_ids, 'operation plan project_ids'),
    operation_id: checkedString(plan.operation_id, 'operation plan operation_id'),
    manifest_digest: planDigest,
    request_digest: planDigest,
    bindings_digest: canonicalJsonDigest({ selector: plan.selector_digest, state: plan.state_digest }),
    closure_digest: canonicalJsonDigest({ old_receipt: plan.baseline_receipt, target: plan.target_config_digest }),
    bundle_digest: checkedString(plan.bundle_digest, 'operation plan bundle_digest'),
  };
}

/**
 * Fabricate a closed-config transition proof backed by retained records with
 * real content shapes (applied operation plan + initialization receipt), so
 * the trusted D-3 verifier rebuilds it from the retained bytes themselves.
 * `forgeContent` writes a self-consistent but content-free operation record,
 * which the verifier must now deny.
 */
function historicalTransitionProof(input: {
  readonly root: string;
  readonly workId: string;
  readonly workspaceId: string;
  readonly projectIds: readonly string[];
  readonly repositoryId?: string;
  readonly bundle?: string;
  readonly integrationsDigest?: string;
  readonly baselineConfigDigest: string;
  readonly targetConfigDigest: string;
  readonly baselineYaml?: string;
  readonly operationId?: string;
  readonly forgeContent?: boolean;
}): DeliveredContinuationProof {
  const operationId = input.operationId ?? 'historical-transition-' + randomUUID(),
    directory = `.agent/work/${operationId}`,
    operationPath = `${directory}/runtime-config-delivery-operation.v1.json`,
    receiptPath = `${directory}/historical-transition-receipt.json`,
    bundleDigest = digestOf('bundle:' + operationId),
    initializationSchemaDigest = digestOf('initialization-schema:' + operationId),
    plan = {
      operation_id: operationId,
      actor: 'fixture:a2',
      instruction_ref: 'fixture:a2-transition',
      created_at: new Date().toISOString(),
      repository_root: input.root,
      repository_id: input.repositoryId ?? 'fixture-repository',
      project_ids: [...input.projectIds],
      workspace_id: input.workspaceId,
      baseline_yaml:
        input.baselineYaml ??
        (() => {
          try {
            return readFileSync(path.join(input.root, 'agent-runtime.config.v1.yaml'), 'utf8');
          } catch {
            return '';
          }
        })(),
      target_yaml: '# fixture target configuration\n',
      baseline_receipt: '{}',
      old_config_digest: input.baselineConfigDigest,
      target_config_digest: input.targetConfigDigest,
      initialization_schema_digest: initializationSchemaDigest,
      selector_digest: digestOf('selector:' + operationId),
      bundle_digest: bundleDigest,
      state_digest: digestOf('state:' + operationId),
      token: randomUUID(),
    },
    // Owner-shaped delivery digest (runtime-config-rebind-fixture.ts:1848):
    // SourceDelivery operations digest {schema, plan}, never the plan alone.
    planDigest = canonicalJsonDigest({ schema: 'SourceDeliveryConfigRebindOperation/v1', plan }),
    operationBytes = input.forgeContent
      ? Buffer.from(json({ schema: 'FixtureTransitionOperation/v1', operation_id: operationId }))
      : Buffer.from(
          json({
            schema: 'SourceDeliveryConfigRebindOperation/v1',
            revision: 4,
            phase: 'applied',
            maintenance_released: true,
            plan,
            plan_digest: planDigest,
          }),
        ),
    receiptBytes = Buffer.from(
      json({
        schema: 'RuntimeInitialization/v1',
        version: 1,
        repository_id: input.repositoryId ?? 'fixture-repository',
        project_ids: [...input.projectIds],
        integrations_digest: input.integrationsDigest ?? digestOf('integrations:' + operationId),
        workspace_id: input.workspaceId,
        workspace_binding_status: 'pending',
        bundle: input.bundle ?? 'tools/agents',
        config_digest: input.targetConfigDigest,
        schema_sha256: initializationSchemaDigest,
      }),
    );

  mkdirSync(path.join(input.root, directory), { recursive: true });
  writeFileSync(path.join(input.root, operationPath), operationBytes);
  writeFileSync(path.join(input.root, receiptPath), receiptBytes);

  const transition = {
    schema: 'RuntimeConfigDeliveryTransition/v1' as const,
    operation_path: operationPath,
    operation_sha256: sha(operationBytes),
    operation_plan_digest: planDigest,
    request_id: operationId,
    request_digest: digestOf('request:' + operationId),
    report_digest: digestOf('report:' + operationId),
    source_snapshot_digest: digestOf('source:' + operationId),
    target_config_digest: input.targetConfigDigest,
    target_yaml_sha256: digestOf('yaml:' + operationId),
    receipt_path: receiptPath,
    receipt_sha256: sha(receiptBytes),
    fence: {
      schema: 'MaintenanceFence/v1' as const,
      workspace_id: input.workspaceId,
      revision: 1,
      generation: 1,
      status: 'released' as const,
      binding: ownerFenceBinding(plan, planDigest),
      token_digest: digestOf('token:' + operationId),
    },
    native_self_attestation_digest: digestOf('attestation:' + operationId),
    runtime_accepted: false as const,
  };

  return {
    status: 'closed_config_transition_proven',
    operation_id: operationId,
    baseline_config_digest: input.baselineConfigDigest,
    transition,
    transition_digest: canonicalJsonDigest(transition),
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  };
}

function parentManifestDigestFor(config: AgentRuntimeConfig): string {
  const live = livePlanes(config),
    bundle = config.runtime.bundle,
    inputs = live.entries.map((entry) => ({
      path: entry.path.slice(bundle.length + 1),
      bytes: entry.bytes ?? 1,
      sha256: digestOf('parent:' + entry.path),
    }));

  return snapshotRuntimeManifestSources({ schema: 'VidaStandaloneBuild/v1', inputs }, bundle, [...live.codePaths])
    .digest;
}

/** Fabricate a closed-config rebind proof (bundle-delivering branch) with retained manifests. */
function historicalRebindProof(input: {
  readonly root: string;
  readonly workspaceId: string;
  readonly identity: {
    readonly repository_id: string;
    readonly project_ids: readonly string[];
    readonly work_id: string;
  };
  readonly config: AgentRuntimeConfig;
  readonly baselineConfigDigest: string;
  readonly targetConfigDigest: string;
  readonly baselineYaml: string;
  readonly integrationsDigest: string;
  readonly live: ReturnType<typeof livePlanes>;
  readonly intakePaths: readonly string[];
  readonly intakeRef: { readonly path: string; readonly sha256: string };
}): DeliveredContinuationProof {
  const operationId = 'historical-rebind-' + randomUUID(),
    systemUpdateId = 'historical-system-update-' + randomUUID(),
    directory = `.agent/work/${operationId}`,
    bundle = input.config.runtime.bundle,
    initializationSchemaDigest = digestOf('initialization-schema:' + operationId),
    plan = {
      operation_id: operationId,
      actor: 'fixture:a2',
      instruction_ref: 'fixture:a2-rebind',
      created_at: new Date().toISOString(),
      repository_root: input.root,
      repository_id: input.identity.repository_id,
      project_ids: [...input.identity.project_ids],
      workspace_id: input.workspaceId,
      baseline_yaml: input.baselineYaml,
      target_yaml: '# fixture target configuration\n',
      baseline_receipt: '{}',
      old_config_digest: input.baselineConfigDigest,
      target_config_digest: input.targetConfigDigest,
      initialization_schema_digest: initializationSchemaDigest,
      selector_digest: digestOf('selector:' + operationId),
      bundle_digest: digestOf('rebind-bundle:' + operationId),
      state_digest: digestOf('state:' + operationId),
      token: randomUUID(),
    },
    planDigest = canonicalJsonDigest(plan),
    operationPath = `${directory}/runtime-config-rebind-operation.v1.json`,
    receiptPath = `${directory}/historical-rebind-receipt.json`,
    operationBytes = Buffer.from(
      json({
        schema: 'ConfigRebindOperation/v1',
        revision: 2,
        phase: 'applied',
        maintenance_released: true,
        plan,
        plan_digest: planDigest,
      }),
    ),
    receiptBytes = Buffer.from(
      json({
        schema: 'RuntimeInitialization/v1',
        version: 1,
        repository_id: input.identity.repository_id,
        project_ids: [...input.identity.project_ids],
        integrations_digest: input.integrationsDigest,
        workspace_id: input.workspaceId,
        workspace_binding_status: 'pending',
        bundle,
        config_digest: input.targetConfigDigest,
        schema_sha256: initializationSchemaDigest,
      }),
    ),
    parentInputs = input.live.entries.map((entry) => ({
      path: entry.path.slice(bundle.length + 1),
      bytes: entry.bytes ?? 1,
      sha256: digestOf('parent:' + entry.path),
    })),
    parentManifest = { schema: 'VidaStandaloneBuild/v1', inputs: parentInputs },
    parentDigest = snapshotRuntimeManifestSources(parentManifest, bundle, [...input.intakePaths]).digest,
    successorInputs = input.live.entries.map((entry) => ({
      path: entry.path.slice(bundle.length + 1),
      bytes: entry.bytes ?? 1,
      sha256: entry.sha256 ?? digestOf('missing:' + entry.path),
    })),
    successorManifest = { schema: 'VidaStandaloneBuild/v1', inputs: successorInputs },
    parentManifestRef = `${directory}/parent-manifest.json`,
    successorManifestRef = `${directory}/successor-manifest.json`,
    systemUpdateRef = `${directory}/system-update.json`,
    sourceCorrectionRef = `${directory}/source-correction.json`,
    parentBytes = Buffer.from(json(parentManifest)),
    successorBytes = Buffer.from(json(successorManifest)),
    systemUpdateBytes = Buffer.from(
      json({
        schema: 'FixtureSystemUpdate/v1',
        operation_id: systemUpdateId,
        status: 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED',
        runtime_accepted: false,
        developer_unblocked: false,
        version: '0.1.34',
      }),
    ),
    correctionEntries = [{ path: 'AGENT.sidecar.md', sha256: digestOf('correction-entry') }],
    sourceCorrectionBytes = Buffer.from(
      json({
        schema: 'FixtureSourceCorrection/v1',
        operation_id: operationId,
        commit: 'a'.repeat(40),
        project: { repository_id: input.identity.repository_id, config_digest: input.targetConfigDigest },
        source_inventory: {
          entries: correctionEntries,
          source_binding: sha(Buffer.from(JSON.stringify(correctionEntries))),
        },
      }),
    );

  mkdirSync(path.join(input.root, directory), { recursive: true });
  writeFileSync(path.join(input.root, operationPath), operationBytes);
  writeFileSync(path.join(input.root, receiptPath), receiptBytes);
  writeFileSync(path.join(input.root, parentManifestRef), parentBytes);
  writeFileSync(path.join(input.root, successorManifestRef), successorBytes);
  writeFileSync(path.join(input.root, systemUpdateRef), systemUpdateBytes);
  writeFileSync(path.join(input.root, sourceCorrectionRef), sourceCorrectionBytes);

  const transition = {
    schema: 'ConfiguredRuntimeEndpointTransition/v1' as const,
    workspace_id: input.workspaceId,
    repository_id: input.identity.repository_id,
    project_ids: [...input.identity.project_ids],
    operation_path: operationPath,
    operation_sha256: sha(operationBytes),
    operation_plan_digest: planDigest,
    operation_release_digest: digestOf('release:' + operationId),
    target_config_digest: input.targetConfigDigest,
    target_schema_digest: input.live.schemaDigest,
    target_yaml_sha256: digestOf('yaml:' + operationId),
    receipt_path: receiptPath,
    receipt_sha256: sha(receiptBytes),
    prior_runtime_code_digest: parentDigest,
    target_runtime_code_digest: input.live.codeDigest,
    parent_manifest_digest: sha(parentBytes),
    successor_manifest_digest: sha(successorBytes),
    parent_manifest_ref: parentManifestRef,
    successor_manifest_ref: successorManifestRef,
    system_update_operation_id: systemUpdateId,
    system_update_ref: systemUpdateRef,
    system_update_sha256: sha(systemUpdateBytes),
    source_correction_ref: sourceCorrectionRef,
    source_correction_sha256: sha(sourceCorrectionBytes),
    native_self_attestation_digest: digestOf('attestation:' + operationId),
    original_intake_ref: input.intakeRef.path,
    original_intake_sha256: input.intakeRef.sha256,
    runtime_accepted: false as const,
  };

  return {
    status: 'closed_config_rebind_proven',
    operation_id: operationId,
    baseline_config_digest: input.baselineConfigDigest,
    transition,
    transition_digest: canonicalJsonDigest(transition),
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  };
}

function rawRows(database: Database) {
  const successorTable = database
    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_historical_corrective_successor'")
    .get();

  return {
    host: database.query('SELECT * FROM agent_host_state ORDER BY kind,id').all(),
    journal: database.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY work_id,attempt').all(),
    successor: successorTable
      ? database
          .query('SELECT * FROM agent_host_historical_corrective_successor ORDER BY work_id,attempt,prior_revision')
          .all()
      : [],
  };
}

test('A2 S-D tester generation-0: successor, reacquisition, prepare and authorize under B', async () => {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;
  let clockHeld = false;

  try {
    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work;

    if (
      !work0?.lease ||
      !initial.host.ledger ||
      !initial.journal ||
      !initial.host.workVersion ||
      !initial.host.ledgerVersion
    )
      throw new Error('Fixture owner missing');
    expect(work0.lifecycle.assurance.correction_count).toBe(0);
    expect(initial.journal.state.corrective_execution ?? null).toBeNull();

    let configB = withProfileModel(f.config, 'fixture-model-b'),
      targetConfigDigest = runtimeConfigDigest(configB),
      proof = historicalTransitionProof({
        root: f.root,
        workId: f.identity.work_id,
        workspaceId: f.store.workspaceId,
        projectIds: f.identity.project_ids,
        repositoryId: work0.binding.repository_id,
        bundle: f.config.runtime.bundle,
        integrationsDigest: canonicalJsonDigest(f.config.integrations),
        baselineConfigDigest: work0.binding.config_digest,
        targetConfigDigest,
        baselineYaml: readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
      }),
      successorRequest = (
        overrides: Partial<HistoricalCorrectiveSuccessorRequest> = {},
      ): HistoricalCorrectiveSuccessorRequest => {
        const snap = f.store.readHostStateSnapshot(f.identity),
          journal = f.store.readWorkSessionJournal(f.identity);

        if (!snap.workVersion || !snap.ledgerVersion || !journal || snap.maintenanceGeneration === undefined)
          throw new Error('Successor fixture versions missing');

        return {
          identity: f.identity,
          attempt: 1,
          expectedWork: snap.workVersion,
          expectedLedger: snap.ledgerVersion,
          expectedJournal: journal.version,
          expectedMaintenanceGeneration: snap.maintenanceGeneration,
          nativeSessionHandle: 'session',
          config: configB,
          targetRuntimeCodeDigest: work0.binding.runtime_code_digest,
          targetSchemaDigest: work0.binding.schema_digest,
          sourceTransition: proof,
          ...overrides,
        };
      };
    // Live lease: no released entry yet → denied at successor, no CAS write.

    const beforeLive = rawRows(f.database);
    expect(() => f.store.commitHistoricalCorrectiveSuccessor(successorRequest())).toThrow(/still holds a live lease/);
    expect(rawRows(f.database)).toEqual(beforeLive);

    // Supported A-side entry release (existing owner): ordinary failed-tester disposal.
    const ticket = initial.host.ledger.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const requestPath = path.join(f.root, 'terminal-release.json');
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: 'fixture:a2-ordinary-terminal-release',
        requestIntent: 'next_work',
      }),
    );

    const releaseArgs = (mode: string) => [
      '--release-terminal-owner',
      'true',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--native-session-handle',
      'session',
      '--baseline-config',
      'baseline.yaml',
      '--request',
      'terminal-release.json',
    ];

    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    clockHeld = true;
    const inspected = record(await run(releaseArgs('inspect')));
    expect(inspected.status).toBe('terminal_owner_release_inspected');
    writeFileSync(requestPath, json(inspected.request));
    expect(record(await run(releaseArgs('apply'))).status).toBe('terminal_owner_released');
    const released = f.store.readWorkSessionSnapshot(f.identity, 1);
    expect(released.host.work?.lease).toBeNull();
    expect(released.host.work?.execution.status).toBe('suspended');
    const releasedWork = released.host.work!;
    // Deliver B into the fixture root (the proven transition already moved
    // the installed configuration); Host task-source resolution loads it.
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    // CLI surface: --correct under B without a historical successor plan is
    // denied at apply time naming the successor transaction (no planner
    // inspect result claimed), with no CAS write.
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));
    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');
    writeFileSync(
      planPath,
      json({
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: f.identity.work_id,
        attempt: 1,
        stage_ids: ['develop_task', 'validate_focused', 'test_task'],
        user_instruction_ref: 'fixture:a2-cli-successor',
        preparation_path: `.agent/work/${f.identity.work_id}/preparation.json`,
      }),
    );
    const rowsBeforeCliDeny = rawRows(f.database);
    await assert.rejects(
      run([
        '--project-root',
        f.root,
        '--repository',
        f.identity.repository_id,
        '--project',
        f.identity.project_ids[0]!,
        '--work-path',
        'AGENT.sidecar.md',
        '--work-id',
        f.identity.work_id,
        '--attempt',
        '1',
        '--scope-digest',
        releasedWork.binding.work_source_revision,
        '--team',
        'default-development',
        '--kind',
        'task',
        '--intent',
        'task_execution',
        '--workflow',
        'task_execution',
        '--correct',
        planPath,
        '--expected-revision',
        String(released.journal!.version.revision),
        '--expected-digest',
        released.journal!.version.digest,
      ]),
      /Historical corrective successor requires/,
    );
    expect(rawRows(f.database)).toEqual(rowsBeforeCliDeny);

    // The proven transition's released fence is the Host retained fence record.
    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const deniedSuccessor = (request: HistoricalCorrectiveSuccessorRequest, pattern: RegExp) => {
      const before = rawRows(f.database);
      expect(() => f.store.commitHistoricalCorrectiveSuccessor(request)).toThrow(pattern);
      expect(rawRows(f.database)).toEqual(before);
    };
    // Unproven baseline.

    deniedSuccessor(
      successorRequest({
        sourceTransition: { ...proof, baseline_config_digest: digestOf('foreign-baseline') },
      }),
      /baseline differs/,
    );
    // Foreign retained operation record (bytes tampered after proof issuance).
    const operationPath = path.join(f.root, proof.transition.operation_path);
    const operationBytes = readFileSync(operationPath);
    writeFileSync(operationPath, Buffer.concat([operationBytes, Buffer.from(' ')]));
    deniedSuccessor(successorRequest(), /operation record differs/);
    writeFileSync(operationPath, operationBytes);
    // Changed repository identity plane in B.
    const configForeignRepo = mutableFixtureCopy(configB);
    configForeignRepo.repository.repository_id += '-foreign';
    deniedSuccessor(successorRequest({ config: configForeignRepo }), /changed repository identity/);
    // Failed stage absent in B.
    const configNoTester = mutableFixtureCopy(configB);
    const workflowNT = configNoTester.workflows[releasedWork.binding.workflow_id]!;
    workflowNT.stages = workflowNT.stages.filter((stage) => stage.id !== 'test_task');
    deniedSuccessor(successorRequest({ config: configNoTester }), /focused verdict/);
    // Completed original writer missing for a new B-closure develop writer.
    const configExtraWriter = mutableFixtureCopy(configB);
    const workflowEW = configExtraWriter.workflows[releasedWork.binding.workflow_id]!;

    const developClone = mutableFixtureCopy(workflowEW.stages.find((stage) => stage.id === 'develop_task')!);

    developClone.id = 'develop_extra';
    workflowEW.stages = [...workflowEW.stages, developClone];
    const validateStage = workflowEW.stages.find((stage) => stage.id === 'validate_focused')!;
    validateStage.required_after = [...new Set([...validateStage.required_after, 'develop_extra'])];
    deniedSuccessor(successorRequest({ config: configExtraWriter }), /completed original writer/);
    // Assignment-index role instability in B.
    const configRoleSwap = mutableFixtureCopy(configB);

    const validateSwap = configRoleSwap.workflows[releasedWork.binding.workflow_id]!.stages.find(
      (stage) => stage.id === 'validate_focused',
    )!;

    validateSwap.assignments = validateSwap.assignments.map((assignment, index) =>
      index === 0 ? { ...assignment, role: 'foreign-role' } : assignment,
    );
    deniedSuccessor(successorRequest({ config: configRoleSwap }), /assignment-index role differs/);
    // Source drift vs journal fingerprint.
    const scopePath = path.join(f.root, 'AGENT.sidecar.md');
    const scopeBytes = readFileSync(scopePath);
    writeFileSync(scopePath, Buffer.concat([scopeBytes, Buffer.from('\nA2 drift.\n')]));
    deniedSuccessor(successorRequest(), /Source differs/);
    writeFileSync(scopePath, scopeBytes);
    // UNKNOWN journal item (issued, unobserved) → unsettled deny.

    const journalRow = querySqliteRow<{ payload: string; digest: string; revision: number }>(
      f.database,
      'SELECT payload,digest,revision FROM agent_host_mastra_session_ledger WHERE work_id=? AND attempt=1',
      'session ledger journal row',
      f.identity.work_id,
    );

    const tamperedJournal = mutableSessionJournal(journalRow.payload);
    tamperedJournal.items = tamperedJournal.items.map((item) => ({ ...item, observation: null }));
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(canonicalJson(tamperedJournal), canonicalJsonDigest(tamperedJournal), f.identity.work_id);
    deniedSuccessor(successorRequest(), /unfinished issued effects/);
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(journalRow.payload, journalRow.digest, f.identity.work_id);

    // Forged self-consistent proof: hash-valid but content-free operation
    // record (no plan, hence no baseline_yaml). Denied at the assignment-
    // index baseline audit, before the verifier runs; the verifier-specific
    // negatives below carry a parseable baseline so they reach the verifier.
    deniedSuccessor(
      successorRequest({
        sourceTransition: historicalTransitionProof({
          root: f.root,
          workId: f.identity.work_id,
          workspaceId: f.store.workspaceId,
          projectIds: f.identity.project_ids,
          repositoryId: work0.binding.repository_id,
          bundle: f.config.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(f.config.integrations),
          baselineConfigDigest: work0.binding.config_digest,
          targetConfigDigest,
          baselineYaml: readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8'),
          forgeContent: true,
        }),
      }),
      /assignment-index baseline is unavailable/,
    );
    // Verifier-reaching negatives (V-a2fix-sonnet M-1): each retained record
    // below keeps a parseable baseline_yaml so the baseline audit passes and
    // the trusted D-3 verifier itself denies; deniedSuccessor asserts rows
    // unchanged, successor table included.
    const goodOperationBytes = readFileSync(operationPath);
    const receiptAbsPath = path.join(f.root, proof.transition.receipt_path);
    const goodReceiptBytes = readFileSync(receiptAbsPath);

    const retargetedProof = (mutate: (transition: Record<string, unknown>) => void): DeliveredContinuationProof => {
      const copy = mutableFixtureCopy(proof);
      const transition = record(copy.transition);
      mutate(transition);
      copy.transition_digest = canonicalJsonDigest(transition);

      return copy;
    };
    // B-1 pinpoint: delivery record carrying the wrong-formula (plan-only)
    // digest denies in the verifier's owner-formula digest check.

    const wrongFormula = record(JSON.parse(goodOperationBytes.toString('utf8')));
    wrongFormula.plan_digest = canonicalJsonDigest(wrongFormula.plan);
    const wrongFormulaBytes = Buffer.from(json(wrongFormula));
    writeFileSync(operationPath, wrongFormulaBytes);
    deniedSuccessor(
      successorRequest({
        sourceTransition: retargetedProof((transition) => {
          transition.operation_sha256 = sha(wrongFormulaBytes);
          transition.operation_plan_digest = wrongFormula.plan_digest;
        }),
      }),
      /trusted transition proof does not rebuild \(transition operation record content differs/,
    );
    writeFileSync(operationPath, goodOperationBytes);
    // Plan content mismatch with a correctly recomputed owner digest: the
    // digest check passes, the plan-to-proof content join denies.
    const planTampered = record(JSON.parse(goodOperationBytes.toString('utf8')));
    record(planTampered.plan).target_config_digest = digestOf('foreign-plan-target');
    planTampered.plan_digest = canonicalJsonDigest({
      schema: 'SourceDeliveryConfigRebindOperation/v1',
      plan: planTampered.plan,
    });
    const planTamperedBytes = Buffer.from(json(planTampered));
    writeFileSync(operationPath, planTamperedBytes);
    deniedSuccessor(
      successorRequest({
        sourceTransition: retargetedProof((transition) => {
          transition.operation_sha256 = sha(planTamperedBytes);
          transition.operation_plan_digest = planTampered.plan_digest;
        }),
      }),
      /trusted transition proof does not rebuild \(transition operation record content differs/,
    );
    writeFileSync(operationPath, goodOperationBytes);
    // Receipt content mismatch (receipt config digest joined to proof target).
    const receiptTampered = record(JSON.parse(goodReceiptBytes.toString('utf8')));
    receiptTampered.config_digest = digestOf('foreign-receipt-config');
    const receiptTamperedBytes = Buffer.from(json(receiptTampered));
    writeFileSync(receiptAbsPath, receiptTamperedBytes);
    deniedSuccessor(
      successorRequest({
        sourceTransition: retargetedProof((transition) => {
          transition.receipt_sha256 = sha(receiptTamperedBytes);
        }),
      }),
      /trusted transition proof does not rebuild \(transition receipt record content differs/,
    );
    writeFileSync(receiptAbsPath, goodReceiptBytes);
    // Host retained fence differs from the proof fence (released, token swapped).
    setHostFence(f.database, f.store.workspaceId, {
      ...proof.transition.fence,
      token_digest: digestOf('foreign-fence-token'),
    });
    deniedSuccessor(
      successorRequest(),
      /trusted transition proof does not rebuild \(transition released fence differs from the Host retained fence\)/,
    );
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);
    // Host fence equals the proof fence, but its binding is not
    // fenceBinding(plan, plan_digest): the full A1 fence join denies.

    const fenceBindingTamperedProof = retargetedProof((transition) => {
      record(record(transition.fence).binding).closure_digest = digestOf('foreign-closure');
    });

    setHostFence(f.database, f.store.workspaceId, record(record(fenceBindingTamperedProof.transition).fence));
    deniedSuccessor(
      successorRequest({ sourceTransition: fenceBindingTamperedProof }),
      /trusted transition proof does not rebuild \(transition released fence differs from the retained operation plan\)/,
    );
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);
    // Plane ties: request targets must equal the executing-bundle planes.
    deniedSuccessor(
      successorRequest({ targetRuntimeCodeDigest: digestOf('foreign-runtime-code') }),
      /trusted transition proof does not rebuild \(transition runtime-code or schema plane differs/,
    );
    deniedSuccessor(
      successorRequest({ targetSchemaDigest: digestOf('foreign-schema') }),
      /trusted transition proof does not rebuild \(transition runtime-code or schema plane differs/,
    );
    // Delivered-config tie: proof and request agree on a foreign target
    // that is not the configuration delivered on disk.
    const configForeignModel = withProfileModel(configB, 'fixture-model-foreign');
    deniedSuccessor(
      successorRequest({
        config: configForeignModel,
        sourceTransition: historicalTransitionProof({
          root: f.root,
          workId: f.identity.work_id,
          workspaceId: f.store.workspaceId,
          projectIds: f.identity.project_ids,
          repositoryId: work0.binding.repository_id,
          bundle: f.config.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(f.config.integrations),
          baselineConfigDigest: work0.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(configForeignModel),
          baselineYaml: readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8'),
        }),
      }),
      /trusted transition proof does not rebuild \(transition target differs from the delivered configuration on disk\)/,
    );
    // A verifier returning a foreign authorization is denied by the Host
    // comparison before any CAS write.
    const rowsBeforeStub = rawRows(f.database);

    const stubStore = new HostStateStore(
      f.database,
      f.store.workspaceId,
      undefined,
      undefined,
      undefined,
      undefined,
      f.root,
      undefined,
      undefined,
      undefined,
      false,
      {
        principal: 'vida-agent-historical-corrective-successor',
        verify: () => ({
          schema: 'HistoricalCorrectiveSuccessorAuthorization/v1' as const,
          request_digest: digestOf('stub-request'),
          principal: 'vida-agent-historical-corrective-successor',
          transition_digest: proof.transition_digest,
        }),
      },
    );

    expect(() => stubStore.commitHistoricalCorrectiveSuccessor(successorRequest())).toThrow(
      /trusted transition authorization differs/,
    );
    expect(rawRows(f.database)).toEqual(rowsBeforeStub);
    // Held maintenance fence in the Host retained fence record blocks the transaction.
    const heldRequest = successorRequest();
    setHostFence(f.database, f.store.workspaceId, {
      ...proof.transition.fence,
      status: 'held',
    });
    deniedSuccessor(heldRequest, /working access blocked by maintenance fence/);
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);
    // Retained assignment-index profile instability in B.
    const configProfileSwap = mutableFixtureCopy(configB);

    const validateProfile = configProfileSwap.workflows[releasedWork.binding.workflow_id]!.stages.find(
      (stage) => stage.id === 'validate_focused',
    )!;

    validateProfile.assignments = validateProfile.assignments.map((assignment, index) =>
      index === 0 ? { ...assignment, profile: 'foreign-profile' } : assignment,
    );
    deniedSuccessor(successorRequest({ config: configProfileSwap }), /assignment-index profile differs/);
    // UNKNOWN Host assignment attempt blocks (any UNKNOWN).

    const workRow = querySqliteRow<{ payload: string; digest: string }>(
      f.database,
      "SELECT payload,digest FROM agent_host_state WHERE kind='work'",
      'work state row',
    );

    const tamperedWork = mutableWorkState(workRow.payload);
    tamperedWork.execution.assignment_attempts = tamperedWork.execution.assignment_attempts.map((attempt, index) =>
      index === 0 ? { ...attempt, status: 'started' as const, result: null, result_digest: null } : attempt,
    );
    f.database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(canonicalJson(tamperedWork), canonicalJsonDigest(tamperedWork));
    deniedSuccessor(successorRequest(), /unknown or unsettled Host/);
    f.database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(workRow.payload, workRow.digest);
    // Frozen bookkeeping UNKNOWN: a completed-wave item with a host
    // reservation but no observation remains an unverified issued effect.

    const journalRow2 = querySqliteRow<{ payload: string; digest: string }>(
      f.database,
      'SELECT payload,digest FROM agent_host_mastra_session_ledger WHERE work_id=? AND attempt=1',
      'session ledger journal row',
      f.identity.work_id,
    );

    const tamperedJournal2 = mutableSessionJournal(journalRow2.payload);

    const bookkeepingItem = tamperedJournal2.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.host_reservation !== undefined);

    if (!bookkeepingItem) throw new Error('Fixture bookkeeping item missing');
    bookkeepingItem.observation = null;
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(canonicalJson(tamperedJournal2), canonicalJsonDigest(tamperedJournal2), f.identity.work_id);
    deniedSuccessor(successorRequest(), /unfinished issued effects/);
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(journalRow2.payload, journalRow2.digest, f.identity.work_id);

    // Admitted: successor binding + lease reacquisition in one transaction.
    const request = successorRequest();
    const committed = f.store.commitHistoricalCorrectiveSuccessor(request);
    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(releasedWork.binding.runtime_code_digest);
    expect(successorWork.binding.schema_digest).toBe(releasedWork.binding.schema_digest);
    expect(successorWork.binding.work_source_revision).toBe(releasedWork.binding.work_source_revision);
    expect(successorWork.binding.scope_id).toBe(releasedWork.binding.scope_id);
    expect(successorWork.binding.ac_ids).toEqual(releasedWork.binding.ac_ids);
    expect(successorWork.lifecycle.config_binding).toEqual({
      config_digest: targetConfigDigest,
      schema_digest: releasedWork.binding.schema_digest,
      runtime_code_digest: releasedWork.binding.runtime_code_digest,
    });
    expect(successorWork.lease?.thread_id).toBe('session');
    expect(successorWork.execution.status).toBe('active');
    expect(successorWork.lifecycle.assurance.correction_count).toBe(0);
    expect(successorWork.execution.assignment_attempts).toEqual(releasedWork.execution.assignment_attempts);
    const ledgerB = new MastraSessionLedger(f.database, f.store.workspaceId, configB, f.root, f.store);
    const successorJournal = ledgerB.resume(f.identity.work_id, 1);
    expect(successorJournal?.state).toEqual(released.journal!.state);
    expect(successorJournal?.version.revision).toBe(released.journal!.version.revision + 1);
    const receipt = f.store.readHistoricalCorrectiveSuccessor(f.identity, 1);
    expect(receipt?.prior_work.binding.config_digest).toBe(releasedWork.binding.config_digest);
    // Exact retry returns the retained result without another CAS write.
    const retried = f.store.commitHistoricalCorrectiveSuccessor(request);
    expect(retried.status).toBe('already_committed');
    expect(retried.snapshot.workVersion).toEqual(committed.snapshot.workVersion);

    // Prepare under B with B-bound prerequisite records, then authorize gen 1.
    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: successorWork,
      attempt: 1,
    });

    const prepared = prepareLifecycleForCorrection({
      root: f.root,
      config: configB,
      store: f.store,
      identity: f.identity,
      journal: successorJournal!,
      preparationPath,
    });

    expect(prepared.work?.binding.config_digest).toBe(targetConfigDigest);
    expect(prepared.work?.lifecycle.phase).toBe('VERIFY');
    const newTicket = prepared.ledger?.tickets.find((entry) => entry.ticket_id === successorWork.lease!.ticket_id);

    if (!newTicket?.expires_at) throw new Error('Reacquired ticket expiry missing');

    const issued = () =>
      f.store.authorizeCorrectiveExecution({
        identity: f.identity,
        attempt: 1,
        expectedWork: prepared.workVersion!,
        expectedLedger: prepared.ledgerVersion!,
        expectedJournal: successorJournal!.version,
        stageIds: ['develop_task', 'validate_focused', 'test_task'],
        userInstructionRef: 'fixture:a2-historical-correction',
        config: configB,
      });
    // Post-commit race: lease expiry between successor and authorize leaves the
    // successor-bound Work fenced, with no generation consumed.

    setSystemTime(new Date(Date.parse(newTicket.expires_at) + 1000));
    expect(issued).toThrow(/corrective lease is not live/);
    expect(f.store.readHostStateSnapshot(f.identity).work?.binding.config_digest).toBe(targetConfigDigest);
    expect(f.store.readHostStateSnapshot(f.identity).work?.lifecycle.assurance.correction_count).toBe(0);
    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    const execution = issued();
    expect(execution.correction_generation).toBe(1);

    const authority = record(
      JSON.parse(
        readFileSync(path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json'), 'utf8'),
      ),
    );

    expect(authority.config_digest).toBe(targetConfigDigest);
    expect(ledgerB.resume(f.identity.work_id, 1)?.state.corrective_execution).toEqual(execution);
    completed = true;
  } finally {
    if (clockHeld) setSystemTime();
    f.close(completed);
  }
}, 180_000);

/** Cooperative settled corrective image (gen-1) on the seeded historical fixture. */
function correctiveSettledFixture(
  mode: 'write' | 'readonly' | 'inert',
  priorPlanesFor?: (config: AgentRuntimeConfig) => { readonly codeDigest: string; readonly schemaDigest: string },
) {
  const subject = historicalFixture('settled_writer_failed_validators'),
    { f, state, request: oldRequest } = subject;

  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  // Seeded contract digests are canonicalJsonDigest('fixture-binding'); the
  // exact canonical bytes satisfy prepare's scope/acceptance contract reads.
  f.put('.agent/scope.json', canonicalJson('fixture-binding'));
  f.put('.agent/acceptance.json', canonicalJson('fixture-binding'));

  const config = loadRuntimeConfig(f.root),
    identity = oldRequest.identity;

  const current = withDatabase(f, (database) =>
    new HostStateStore(database, f.workspace).readWorkSessionSnapshot(identity, 1),
  );

  const work = current.host.work;
  const originalSource = state.completed.flatMap((wave) => wave.items).find((item) => item.host_reservation);

  if (!work?.execution.run_id || !current.journal || !originalSource?.host_reservation || !originalSource.observation)
    throw new Error('Fixture completed Source result is missing');
  // Seeded binding planes are fixture constants; rebind the cooperative work
  // (binding, attempt identities, reservations) to the executing bundle so
  // the trusted verifier's live-plane tie holds end to end.

  const liveCooperative = livePlanes(config),
    priorPlanes = priorPlanesFor?.(config) ?? {
      codeDigest: liveCooperative.codeDigest,
      schemaDigest: liveCooperative.schemaDigest,
    },
    reboundBinding = {
      ...work.binding,
      runtime_code_digest: priorPlanes.codeDigest,
      runtime_source_revision: priorPlanes.codeDigest,
      schema_digest: priorPlanes.schemaDigest,
    },
    latestBySlot = new Map<string, string>(),
    reboundAttempts = work.execution.assignment_attempts.map((attempt) => {
      const base = canonicalJsonDigest({
        binding: reboundBinding,
        run_id: work!.execution.run_id,
        input_digest: work!.execution.input_digest,
        stage_id: attempt.stage_id,
        assignment_index: attempt.assignment_index,
      });

      const assignment_id =
        attempt.correction_generation === 0
          ? base
          : canonicalJsonDigest({
              base_assignment_id: base,
              correction_generation: attempt.correction_generation,
              correction_authorization: attempt.correction_authorization,
            });

      const slot = canonicalJson({ stage_id: attempt.stage_id, assignment_index: attempt.assignment_index }),
        previous_attempt_id = latestBySlot.get(slot) ?? null,
        attempt_id = canonicalJsonDigest({
          assignment_id,
          request_digest: attempt.request_digest,
          lease: attempt.lease,
          previous_attempt_id,
        });

      latestBySlot.set(slot, attempt_id);

      return { ...attempt, assignment_id, attempt_id, previous_attempt_id };
    }),
    sourceIndex = work.execution.assignment_attempts.findIndex(
      (attempt) => attempt.attempt_id === originalSource.observation!.host_attempt_id,
    ),
    reboundSourceAttemptId =
      sourceIndex >= 0
        ? reboundAttempts[sourceIndex]!.attempt_id
        : checkedString(originalSource.observation!.host_attempt_id, 'original source host attempt id');

  const rebindReservation = (
      reservation: WorkflowSessionReservation,
      attemptId: string,
    ): WorkflowSessionReservation => {
      const cloned = structuredClone(reservation);

      return {
        ...cloned,
        invocation: cloned.invocation.attempt
          ? { ...cloned.invocation, attempt: { ...cloned.invocation.attempt, attempt_id: attemptId } }
          : cloned.invocation,
        receipt: { ...cloned.receipt, attempt: { ...cloned.receipt.attempt, attempt_id: attemptId } },
      };
    },
    reservationAttemptId = (reservation: WorkflowSessionReservation): string | undefined => {
      return reservation.invocation.attempt?.attempt_id ?? reservation.receipt.attempt.attempt_id;
    };

  state.completed = state.completed.map((wave) => ({
    ...wave,
    items: wave.items.map((item) => {
      const reservation = item.host_reservation;

      if (!reservation || reservationAttemptId(reservation) !== originalSource.observation!.host_attempt_id)
        return item;

      return {
        ...item,
        host_reservation: rebindReservation(reservation, reboundSourceAttemptId),
        observation:
          item.observation && 'host_attempt_id' in item.observation
            ? { ...item.observation, host_attempt_id: reboundSourceAttemptId }
            : item.observation,
      };
    }),
  }));

  const seededReboundWork: WorkState = {
    ...work,
    binding: reboundBinding,
    execution: { ...work.execution, assignment_attempts: reboundAttempts },
  };

  const stageIds =
    mode === 'readonly' ? ['validate_focused', 'test_task'] : ['develop_task', 'validate_focused', 'test_task'];

  const engineId = randomUUID(),
    authorizationPath = '.agent/work/' + identity.work_id + '/correction-1-authorization.json';

  const authority = {
    schema: 'CorrectiveAssignmentAuthorization/v1',
    work_id: identity.work_id,
    attempt: 1,
    run_id: work.execution.run_id,
    base_run_id: work.execution.run_id,
    engine_run_id: engineId,
    correction_generation: 1,
    source_revision: work.binding.work_source_revision,
    scope_id: work.binding.scope_id,
    config_digest: runtimeConfigDigest(config),
    implementation_fingerprint: state.source_scope?.digest,
    ac_ids: work.binding.ac_ids,
    allowed_paths: work.lifecycle.scope.allowed_paths,
    stage_ids: stageIds,
    predecessor_attempt_ids: reboundAttempts.map((attempt) => attempt.attempt_id),
    failed_action_ids: state.items.map((item) => item.request.action_id),
    user_instruction_ref: 'fixture:cooperative-authority',
    issued_at: new Date().toISOString(),
    work_version: { revision: seededReboundWork.revision, digest: canonicalJsonDigest(seededReboundWork) },
    ledger_version: current.host.ledgerVersion,
    journal_version: current.journal.version,
  };

  const authorityBytes = Buffer.from(json(authority));
  f.put(authorizationPath, authorityBytes);

  const execution = {
    schema: 'CorrectiveExecution/v1' as const,
    base_run_id: work.execution.run_id,
    engine_run_id: engineId,
    correction_generation: 1,
    stage_ids: stageIds,
    authorization: {
      schema: 'CorrectiveAssignmentAuthorization/v1' as const,
      path: authorizationPath,
      sha256: sha(authorityBytes),
    },
  };

  const context = { work_id: identity.work_id, attempt: 1, scope_digest: work.binding.work_source_revision };

  const selection = {
    team: work.binding.team_id,
    kind: 'task' as const,
    intent: 'task_execution' as const,
    project: identity.project_ids[0]!,
    risk_flags: [],
    labels: [],
  };

  let prior = parseSessionBridgeRunState({
    ...context,
    workflow_id: work.binding.workflow_id,
    config_digest: runtimeConfigDigest(config),
    selection,
    observations: [],
  });

  const engineContext: Record<string, unknown> = { input: prior },
    completed: Array<MastraSessionLedgerState['completed'][number]> = [];

  const projector = createSessionActionProjector(config, selection, work.binding.workflow_id, work.lifecycle.risk);
  const waves = projector.executableWaveIndices(stageIds);

  let failedItems: MastraLedgerItem[] = [],
    sourceObservation = originalSource.observation;

  if (mode !== 'inert') {
    for (const wave of waves) {
      const items = projector.actionsForWave(context, wave, [], execution).map((action) => {
        const request = buildSessionBridgeRequest({
          runId: engineId,
          workflowId: work.binding.workflow_id,
          configDigest: runtimeConfigDigest(config),
          context,
          waveIndex: wave,
          action,
          configuredContext: null,
          priorResults: prior.observations,
          correctiveExecution: execution,
        });

        const issue_id = randomUUID(),
          failed = action.stage_kind === 'test';

        const body =
          action.stage_kind === 'validate'
            ? {
                schema: 'VidaValidatorVerdict/v1',
                verdict: 'pass',
                findings: [],
                evidence_refs: ['local://fixture/code'],
              }
            : { schema: 'VidaTesterVerdict/v1', status: 'fail', evidence_refs: ['local://fixture/test'] };

        const summary = action.stage_kind === 'develop' ? originalSource.observation!.summary : json(body);

        const {
          host_attempt_id: _staleHostAttemptId,
          changed_paths,
          ...readonlyObservation
        } = originalSource.observation!;

        const observation = {
          ...readonlyObservation,
          action_id: request.action_id,
          issue_id,
          status: failed ? ('reported_failed' as const) : ('reported_complete' as const),
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs:
            action.stage_kind === 'develop' ? originalSource.observation!.evidence_refs : body.evidence_refs,
        };

        if (action.stage_kind === 'develop') {
          Object.assign(observation, { host_attempt_id: reboundSourceAttemptId, changed_paths });
          sourceObservation = observation;
        }

        const ledgerItem = {
          request,
          issue_id,
          observation,
        };

        if (action.stage_kind === 'develop')
          Object.assign(ledgerItem, {
            host_reservation: rebindReservation(originalSource.host_reservation!, reboundSourceAttemptId),
          });

        return ledgerItem;
      });

      const id = 'wave-' + wave;

      if (wave === waves.at(-1)) {
        failedItems = items;
        engineContext[id] = {
          status: 'suspended',
          payload: prior,
          suspendPayload: { requests: items.map((item) => item.request) },
        };
      } else {
        const output = {
          ...prior,
          observations: [
            ...prior.observations,
            ...items.flatMap((item) => (item.observation ? [item.observation] : [])),
          ],
        };

        engineContext[id] = {
          status: 'success',
          payload: prior,
          resumePayload: { observations: items.map((item) => item.observation) },
          output,
        };
        completed.push({ step_id: id, items });
        prior = output;
      }
    }
  }

  const executionApprovalPath = `.agent/work/${identity.work_id}/execution-approval.json`,
    executionApprovalBytes = Buffer.from(
      json({ schema: 'FixtureExecutionApproval/v1', work_id: identity.work_id, decision: 'approved' }),
    );

  f.put(executionApprovalPath, executionApprovalBytes);

  const recoveryPath = `.agent/work/${identity.work_id}/correction-1-recovery.json`,
    recovery = {
      schema: 'CorrectiveExecutionRecovery/v1',
      work_id: identity.work_id,
      attempt: 1,
      generation: 1,
      original_work: seededReboundWork,
      original_journal: { version: current.journal.version, state: current.journal!.state },
    },
    recoveryBytes = Buffer.from(json(recovery));

  f.put(recoveryPath, recoveryBytes);

  const nextWork: WorkState = {
    ...work,
    revision: work.revision + 1,
    binding: reboundBinding,
    execution: {
      ...work.execution,
      assignment_attempts: reboundAttempts.map((attempt) =>
        attempt.attempt_id === sourceObservation.host_attempt_id
          ? { ...attempt, result: sourceObservation, result_digest: canonicalJsonDigest(sourceObservation) }
          : attempt,
      ),
    },
    lifecycle: {
      ...work.lifecycle,
      revision: work.lifecycle.revision + 1,
      config_binding: {
        config_digest: work.binding.config_digest,
        schema_digest: reboundBinding.schema_digest,
        runtime_code_digest: reboundBinding.runtime_code_digest,
      },
      assurance: { ...work.lifecycle.assurance, correction_count: 1 },
      references: [
        ...work.lifecycle.references,
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'execution_approval',
          artifact_schema: 'FixtureExecutionApproval/v1',
          record_id: 'execution-approval-1',
          path: executionApprovalPath,
          sha256: sha(executionApprovalBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'approved',
          disposition: 'current',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'correction_authorization',
          artifact_schema: authority.schema,
          record_id: 'cooperative-correction-1',
          path: authorizationPath,
          sha256: sha(authorityBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'approved',
          // Mirrors the real gen-1 authorize transition, which retires its
          // own correction_authorization reference on VERIFY→EXECUTE.
          disposition: 'retired',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'recovery',
          artifact_schema: 'CorrectiveExecutionRecovery/v1',
          record_id: 'recovery-1',
          path: recoveryPath,
          sha256: sha(recoveryBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'fail',
          disposition: 'current',
        },
      ],
    },
  };

  const step = mode === 'inert' ? null : 'wave-' + waves.at(-1);

  const journal: MastraSessionLedgerState = {
    ...state,
    run_id: engineId,
    corrective_execution: execution,
    step_id: step,
    items: failedItems,
    completed,
  };

  withDatabase(f, (database) => {
    database
      .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE kind='work'")
      .run(nextWork.revision, json(nextWork), canonicalJsonDigest(nextWork));
    database
      .query('UPDATE agent_host_mastra_session_ledger SET revision=revision+1,payload=?,digest=?')
      .run(json(journal), canonicalJsonDigest(journal));
  });

  if (mode !== 'inert') {
    const native = new Database(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'), { strict: true });

    try {
      native.query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))').run(
        work.binding.workflow_id,
        engineId,
        json({
          runId: engineId,
          status: 'suspended',
          context: engineContext,
          suspendedPaths: step ? { [step]: [waves.length - 1] } : {},
        }),
      );
    } finally {
      native.close();
    }
  }

  return { f, identity, config, selection, context, execution, recoveryPath };
}

test('A2 S-D2-write settled gen-1: lineage join at journal read, prepare and archive comparator', async () => {
  const subject = correctiveSettledFixture('write');
  const { f } = subject;
  const database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    const store = successorStore(database, f.workspace, f.root);
    const before = store.readWorkSessionSnapshot(subject.identity, 1);

    const workBefore = before.host.work!,
      lease = workBefore.lease!,
      claim = before.host.ledger!.claims.find((item) => item.ticket_id === lease.ticket_id)!;

    const engineSnapshot = readSessionEngineSnapshot({
      repositoryRoot: f.root,
      config: subject.config,
      selection: subject.selection,
      context: subject.context,
      workflowId: workBefore.binding.workflow_id,
      runId: subject.execution.engine_run_id,
      correctiveExecution: subject.execution,
      lifecycleRisk: workBefore.lifecycle.risk,
    });

    if (!engineSnapshot) throw new Error('Corrective engine is missing');

    const input: TerminalOwnerSuspensionInput = {
      store,
      identity: subject.identity,
      config: subject.config,
      kind: 'corrective_source_frontier',
      engineSnapshot,
      journal: { state: before.journal!.state, version: before.journal!.version, resume_status: 'ready_to_resume' },
      expectedWork: before.host.workVersion!,
      expectedLedger: before.host.ledgerVersion!,
      expectedMaintenanceGeneration: before.host.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      userRequestPointer: 'fixture:a2-corrective-release',
      requestIntent: 'next_work',
      ownerTicketId: lease.ticket_id,
      ownerClaimId: claim.claim_id,
      ownerGeneration: lease.generation,
      documentationContext: {
        repository_root: f.root,
        repository_id: subject.identity.repository_id,
        project_id: subject.identity.project_ids[0]!,
        work_id: subject.identity.work_id,
      },
    };

    suspendTerminalOwnerWork(
      input,
      canonicalJsonDigest({ fixture: 'a2-corrective-disposal', work: subject.identity.work_id }),
    );
    const released = store.readWorkSessionSnapshot(subject.identity, 1);
    expect(released.host.work?.lease).toBeNull();
    expect(released.host.work?.lifecycle.assurance.correction_count).toBe(1);

    // Deliver B into the fixture root (as the proven transition did), then
    // load it: the session ledger's fresh-config guard binds reads to B.
    f.put('agent-runtime.config.v1.yaml', f.target);

    const configB = loadRuntimeConfig(f.root),
      targetConfigDigest = runtimeConfigDigest(configB),
      proof = historicalTransitionProof({
        root: f.root,
        workId: subject.identity.work_id,
        workspaceId: store.workspaceId,
        projectIds: subject.identity.project_ids,
        repositoryId: subject.identity.repository_id,
        bundle: configB.runtime.bundle,
        integrationsDigest: canonicalJsonDigest(configB.integrations),
        baselineConfigDigest: released.host.work!.binding.config_digest,
        targetConfigDigest,
        baselineYaml: f.oldYaml,
      });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(database, store.workspaceId, proof.transition.fence);
    // Archived-journal negative (M-3): tamper one archived (recovery-1)
    // item's retained role while live items stay clean, so only the archived
    // audit entry can deny. The stored work's recovery reference SHA is
    // updated to the tampered archive so the audit parses it.

    const archiveDenyPath = path.join(f.root, subject.recoveryPath),
      archiveDenyBytes = readFileSync(archiveDenyPath),
      archiveRecord = record(JSON.parse(archiveDenyBytes.toString('utf8'))),
      archiveJournal = record(archiveRecord.original_journal),
      tamperedState = mutableSessionJournal(JSON.stringify(archiveJournal.state)),
      archivedItem = [...tamperedState.completed.flatMap((wave) => wave.items), ...tamperedState.items][0];

    if (!archivedItem) throw new Error('Archived fixture item missing');
    archivedItem.request.role = 'foreign-archived-role';

    const tamperedArchiveBytes = Buffer.from(
      json({ ...archiveRecord, original_journal: { ...archiveJournal, state: tamperedState } }),
    );

    writeFileSync(archiveDenyPath, tamperedArchiveBytes);

    const workRowBeforeDeny = querySqliteRow<{ payload: string; digest: string }>(
        database,
        "SELECT payload,digest FROM agent_host_state WHERE kind='work'",
        'work state row',
      ),
      tamperedWorkRow = mutableWorkState(workRowBeforeDeny.payload);

    tamperedWorkRow.lifecycle.references = tamperedWorkRow.lifecycle.references.map((ref) =>
      ref.kind === 'recovery' && ref.record_id === 'recovery-1' ? { ...ref, sha256: sha(tamperedArchiveBytes) } : ref,
    );
    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(canonicalJson(tamperedWorkRow), canonicalJsonDigest(tamperedWorkRow));

    const rowsBeforeArchivedDeny = rawRows(database),
      denySnap = store.readHostStateSnapshot(subject.identity),
      denyJournal = store.readWorkSessionJournal(subject.identity)!;

    expect(() =>
      store.commitHistoricalCorrectiveSuccessor({
        identity: subject.identity,
        attempt: 1,
        expectedWork: denySnap.workVersion!,
        expectedLedger: denySnap.ledgerVersion!,
        expectedJournal: denyJournal.version,
        expectedMaintenanceGeneration: denySnap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: configB,
        targetRuntimeCodeDigest: released.host.work!.binding.runtime_code_digest,
        targetSchemaDigest: released.host.work!.binding.schema_digest,
        sourceTransition: proof,
      }),
    ).toThrow(/assignment-index role differs/);
    expect(rawRows(database)).toEqual(rowsBeforeArchivedDeny);
    writeFileSync(archiveDenyPath, archiveDenyBytes);
    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(workRowBeforeDeny.payload, workRowBeforeDeny.digest);

    const snap = store.readHostStateSnapshot(subject.identity),
      journalSnap = store.readWorkSessionJournal(subject.identity)!;

    const committed = store.commitHistoricalCorrectiveSuccessor({
      identity: subject.identity,
      attempt: 1,
      expectedWork: snap.workVersion!,
      expectedLedger: snap.ledgerVersion!,
      expectedJournal: journalSnap.version,
      expectedMaintenanceGeneration: snap.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      config: configB,
      targetRuntimeCodeDigest: released.host.work!.binding.runtime_code_digest,
      targetSchemaDigest: released.host.work!.binding.schema_digest,
      sourceTransition: proof,
    });

    expect(committed.status).toBe('committed');
    expect(committed.snapshot.work?.binding.config_digest).toBe(targetConfigDigest);
    expect(committed.snapshot.work?.lifecycle.assurance.correction_count).toBe(1);

    // Site 1: the journal-read assert (the exact call MastraSessionLedger.#read
    // makes for every corrective journal read) passes only via the
    // authority-lineage join. The cooperative gen-1 journal items are not
    // ledger-#read-clean, so the Host assert is exercised directly here;
    // ledger resume is asserted below on the real gen-2 journal.
    const ledgerB = new MastraSessionLedger(database, f.workspace, configB, f.root, store);
    expect(() => store.assertCorrectiveExecutionForWork(subject.identity.work_id, 1, subject.execution)).not.toThrow();
    expect(() =>
      store.assertCorrectiveExecutionForWork(subject.identity.work_id, 1, {
        ...subject.execution,
        correction_generation: 99,
      }),
    ).toThrow();

    const resumed = {
      version: journalSnap.version,
      state: journalSnap.state,
      resume_status: 'blocked' as const,
    };

    expect(resumed.state.corrective_execution?.correction_generation).toBe(1);
    expect(resumed.state).toEqual(journalSnap.state);

    const receipt = store.readHistoricalCorrectiveSuccessor(subject.identity, 1)!;
    const lineage = { priorBinding: receipt.prior_work.binding, successorBinding: receipt.successor_binding };
    const successorWork = store.readHostStateSnapshot(subject.identity).work!;
    // Site 2 + archive comparator (site 3): packet journals verify through lineage…
    const packets = readCorrectivePacketJournals(f.root, successorWork, resumed!, undefined, undefined, lineage);
    expect(packets.predecessor.run_id).toBe(subject.execution.base_run_id);
    // …and deny with a foreign lineage or a foreign archived binding.
    expect(() =>
      readCorrectivePacketJournals(f.root, successorWork, resumed!, undefined, undefined, {
        priorBinding: { ...lineage.priorBinding, config_digest: digestOf('foreign-a') },
        successorBinding: lineage.successorBinding,
      }),
    ).toThrow(/corrective authority contract differs/);

    const recoveryAbs = path.join(f.root, subject.recoveryPath),
      recoveryBytes = readFileSync(recoveryAbs);

    const recoveryRecord = record(JSON.parse(recoveryBytes.toString('utf8')));
    const recoveryWork = record(recoveryRecord.original_work);

    const tamperedBytes = Buffer.from(
      json({
        ...recoveryRecord,
        original_work: {
          ...recoveryWork,
          binding: { ...record(recoveryWork.binding), config_digest: digestOf('foreign-archive') },
        },
      }),
    );

    writeFileSync(recoveryAbs, tamperedBytes);

    const tamperedWork: WorkState = {
      ...successorWork,
      lifecycle: {
        ...successorWork.lifecycle,
        references: successorWork.lifecycle.references.map((ref) =>
          ref.kind === 'recovery' && ref.record_id === 'recovery-1' ? { ...ref, sha256: sha(tamperedBytes) } : ref,
        ),
      },
    };

    expect(() => readCorrectivePacketJournals(f.root, tamperedWork, resumed!, undefined, undefined, lineage)).toThrow(
      /corrective recovery work or Journal binding differs/,
    );
    writeFileSync(recoveryAbs, recoveryBytes);

    // Prepare under B (lineage at prepare), then authorize generation 2.
    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: successorWork,
      attempt: 1,
    });

    const journalB = { ...resumed, version: store.readWorkSessionJournal(subject.identity)!.version };

    const prepared = prepareLifecycleForCorrection({
      root: f.root,
      config: configB,
      store,
      identity: subject.identity,
      journal: journalB,
      preparationPath,
    });

    expect(prepared.work?.lifecycle.phase).toBe('VERIFY');
    const recovery1Before = readFileSync(recoveryAbs);

    const second = store.authorizeCorrectiveExecution({
      identity: subject.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: journalB.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-second-correction',
      config: configB,
    });

    expect(second.correction_generation).toBe(2);

    const authority2 = record(
      JSON.parse(
        readFileSync(
          path.join(f.root, '.agent/work', subject.identity.work_id, 'correction-2-authorization.json'),
          'utf8',
        ),
      ),
    );

    expect(authority2.config_digest).toBe(targetConfigDigest);
    expect(readFileSync(recoveryAbs)).toEqual(recovery1Before);
    expect(ledgerB.resume(subject.identity.work_id, 1)?.state.corrective_execution).toEqual(second);
  } finally {
    database.close();
  }
}, 180_000);

test('A2 probe: entry-denied shapes deny at the successor transaction without CAS write', () => {
  const cases = [
    {
      name: 'S-E-empty (nothing issued)',
      build: () => correctiveSettledFixture('inert'),
      pattern: /generation authorized under A/,
      handle: 'fixture-thread',
    },
    {
      name: 'S-D2-readonly settled gen-1',
      build: () => correctiveSettledFixture('readonly'),
      pattern: /no supported release route/,
      handle: 'fixture-thread',
    },
  ] as const;

  for (const entry of cases) {
    const subject = entry.build(),
      { f } = subject,
      database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

    try {
      const store = successorStore(database, f.workspace, f.root),
        snap = store.readHostStateSnapshot(subject.identity),
        journal = store.readWorkSessionJournal(subject.identity)!,
        configB = withProfileModel(subject.config, 'fixture-model-b');

      const before = rawRows(database);
      expect(() =>
        store.commitHistoricalCorrectiveSuccessor({
          identity: subject.identity,
          attempt: 1,
          expectedWork: snap.workVersion!,
          expectedLedger: snap.ledgerVersion!,
          expectedJournal: journal.version,
          expectedMaintenanceGeneration: snap.maintenanceGeneration!,
          nativeSessionHandle: entry.handle,
          config: configB,
          targetRuntimeCodeDigest: snap.work!.binding.runtime_code_digest,
          targetSchemaDigest: snap.work!.binding.schema_digest,
          sourceTransition: historicalTransitionProof({
            root: f.root,
            workId: subject.identity.work_id,
            workspaceId: store.workspaceId,
            projectIds: subject.identity.project_ids,
            repositoryId: subject.identity.repository_id,
            bundle: configB.runtime.bundle,
            integrationsDigest: canonicalJsonDigest(configB.integrations),
            baselineConfigDigest: snap.work!.binding.config_digest,
            targetConfigDigest: runtimeConfigDigest(configB),
            baselineYaml: f.oldYaml,
          }),
        }),
      ).toThrow(entry.pattern);
      expect(rawRows(database)).toEqual(before);
    } finally {
      database.close();
    }
  }
  // Validator-FAIL generation-0 (seeded base journal, no failed tester frontier).

  const subject = historicalFixture('settled_writer_failed_validators');
  subject.f.put('agent-runtime.config.v1.yaml', subject.f.oldYaml);

  const configA = loadRuntimeConfig(subject.f.root),
    database = new Database(path.join(subject.f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    const store = successorStore(database, subject.f.workspace, subject.f.root),
      snap = store.readHostStateSnapshot(subject.request.identity),
      journal = store.readWorkSessionJournal(subject.request.identity)!,
      configB = withProfileModel(configA, 'fixture-model-b');

    const before = rawRows(database);
    expect(() =>
      store.commitHistoricalCorrectiveSuccessor({
        identity: subject.request.identity,
        attempt: 1,
        expectedWork: snap.workVersion!,
        expectedLedger: snap.ledgerVersion!,
        expectedJournal: journal.version,
        expectedMaintenanceGeneration: snap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: configB,
        targetRuntimeCodeDigest: snap.work!.binding.runtime_code_digest,
        targetSchemaDigest: snap.work!.binding.schema_digest,
        sourceTransition: historicalTransitionProof({
          root: subject.f.root,
          workId: subject.request.identity.work_id,
          workspaceId: store.workspaceId,
          projectIds: subject.request.identity.project_ids,
          repositoryId: subject.request.identity.repository_id,
          bundle: configB.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(configB.integrations),
          baselineConfigDigest: snap.work!.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(configB),
          baselineYaml: subject.f.oldYaml,
        }),
      }),
    ).toThrow(/no supported release route/);
    expect(rawRows(database)).toEqual(before);
  } finally {
    database.close();
  }
  // S-F partly issued: a settled write generation whose current journal item
  // was issued but never observed remains fenced at the successor transaction.

  const partly = correctiveSettledFixture('write'),
    partlyDb = new Database(path.join(partly.f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    const partlyJournalRow = querySqliteRow<{ payload: string; digest: string }>(
      partlyDb,
      'SELECT payload,digest FROM agent_host_mastra_session_ledger WHERE work_id=? AND attempt=1',
      'session ledger journal row',
      partly.identity.work_id,
    );

    const partlyJournal = mutableSessionJournal(partlyJournalRow.payload);
    partlyJournal.items = partlyJournal.items.map((item, index) =>
      index === 0 ? { ...item, observation: null } : item,
    );
    partlyDb
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(canonicalJson(partlyJournal), canonicalJsonDigest(partlyJournal), partly.identity.work_id);

    const partlyStore = successorStore(partlyDb, partly.f.workspace, partly.f.root),
      partlySnap = partlyStore.readHostStateSnapshot(partly.identity),
      partlyJournalSnap = partlyStore.readWorkSessionJournal(partly.identity)!,
      partlyConfigB = withProfileModel(partly.config, 'fixture-model-b');

    const partlyBefore = rawRows(partlyDb);
    expect(() =>
      partlyStore.commitHistoricalCorrectiveSuccessor({
        identity: partly.identity,
        attempt: 1,
        expectedWork: partlySnap.workVersion!,
        expectedLedger: partlySnap.ledgerVersion!,
        expectedJournal: partlyJournalSnap.version,
        expectedMaintenanceGeneration: partlySnap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: partlyConfigB,
        targetRuntimeCodeDigest: partlySnap.work!.binding.runtime_code_digest,
        targetSchemaDigest: partlySnap.work!.binding.schema_digest,
        sourceTransition: historicalTransitionProof({
          root: partly.f.root,
          workId: partly.identity.work_id,
          workspaceId: partlyStore.workspaceId,
          projectIds: partly.identity.project_ids,
          repositoryId: partly.identity.repository_id,
          bundle: partlyConfigB.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(partlyConfigB.integrations),
          baselineConfigDigest: partlySnap.work!.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(partlyConfigB),
          baselineYaml: partly.f.oldYaml,
        }),
      }),
    ).toThrow(/unfinished issued effects/);
    expect(rawRows(partlyDb)).toEqual(partlyBefore);
    // A store constructed without the trusted verifier cannot commit at all.

    const bareStore = new HostStateStore(
      partlyDb,
      partly.f.workspace,
      undefined,
      undefined,
      undefined,
      undefined,
      partly.f.root,
    );

    expect(() =>
      bareStore.commitHistoricalCorrectiveSuccessor({
        identity: partly.identity,
        attempt: 1,
        expectedWork: partlySnap.workVersion!,
        expectedLedger: partlySnap.ledgerVersion!,
        expectedJournal: partlyJournalSnap.version,
        expectedMaintenanceGeneration: partlySnap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: partlyConfigB,
        targetRuntimeCodeDigest: partlySnap.work!.binding.runtime_code_digest,
        targetSchemaDigest: partlySnap.work!.binding.schema_digest,
        sourceTransition: historicalTransitionProof({
          root: partly.f.root,
          workId: partly.identity.work_id,
          workspaceId: partlyStore.workspaceId,
          projectIds: partly.identity.project_ids,
          repositoryId: partly.identity.repository_id,
          bundle: partlyConfigB.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(partlyConfigB.integrations),
          baselineConfigDigest: partlySnap.work!.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(partlyConfigB),
          baselineYaml: partly.f.oldYaml,
        }),
      }),
    ).toThrow(/trusted historical corrective successor verifier required/);
    expect(rawRows(partlyDb)).toEqual(partlyBefore);
  } finally {
    partlyDb.close();
  }
}, 180_000);

/** Release a cooperative write fixture through its supported A-side route. */
function releaseCooperativeWrite(subject: ReturnType<typeof correctiveSettledFixture>) {
  const { f } = subject;
  const database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });
  const store = successorStore(database, f.workspace, f.root);
  const before = store.readWorkSessionSnapshot(subject.identity, 1);

  const workBefore = before.host.work!,
    lease = workBefore.lease!,
    claim = before.host.ledger!.claims.find((item) => item.ticket_id === lease.ticket_id)!;

  const engineSnapshot = readSessionEngineSnapshot({
    repositoryRoot: f.root,
    config: subject.config,
    selection: subject.selection,
    context: subject.context,
    workflowId: workBefore.binding.workflow_id,
    runId: subject.execution.engine_run_id,
    correctiveExecution: subject.execution,
    lifecycleRisk: workBefore.lifecycle.risk,
  });

  if (!engineSnapshot) throw new Error('Corrective engine is missing');

  const input: TerminalOwnerSuspensionInput = {
    store,
    identity: subject.identity,
    config: subject.config,
    kind: 'corrective_source_frontier',
    engineSnapshot,
    journal: { state: before.journal!.state, version: before.journal!.version, resume_status: 'ready_to_resume' },
    expectedWork: before.host.workVersion!,
    expectedLedger: before.host.ledgerVersion!,
    expectedMaintenanceGeneration: before.host.maintenanceGeneration!,
    nativeSessionHandle: 'fixture-thread',
    userRequestPointer: 'fixture:a2-cooperative-release',
    requestIntent: 'next_work',
    ownerTicketId: lease.ticket_id,
    ownerClaimId: claim.claim_id,
    ownerGeneration: lease.generation,
    documentationContext: {
      repository_root: f.root,
      repository_id: subject.identity.repository_id,
      project_id: subject.identity.project_ids[0]!,
      work_id: subject.identity.work_id,
    },
  };

  suspendTerminalOwnerWork(
    input,
    canonicalJsonDigest({ fixture: 'a2-cooperative-release', work: subject.identity.work_id }),
  );

  return { database, store };
}

test('A2 CLI --correct: single invocation completes successor+authorize; stale pre-successor version denies before commit', async () => {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;
  let clockHeld = false;

  try {
    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const baselineYaml = readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8');
    const requestPath = path.join(f.root, 'terminal-release.json');
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: 'fixture:a2-cli-successor-release',
        requestIntent: 'next_work',
      }),
    );

    const releaseArgs = (mode: string) => [
      '--release-terminal-owner',
      'true',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--native-session-handle',
      'session',
      '--baseline-config',
      'baseline.yaml',
      '--request',
      'terminal-release.json',
    ];

    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    clockHeld = true;
    const inspected = record(await run(releaseArgs('inspect')));
    writeFileSync(requestPath, json(inspected.request));
    expect(record(await run(releaseArgs('apply'))).status).toBe('terminal_owner_released');
    const released = f.store.readWorkSessionSnapshot(f.identity, 1);
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));

    const live = livePlanes(configB),
      proof = historicalTransitionProof({
        root: f.root,
        workId: f.identity.work_id,
        workspaceId: f.store.workspaceId,
        projectIds: f.identity.project_ids,
        repositoryId: work0.binding.repository_id,
        bundle: configB.runtime.bundle,
        integrationsDigest: canonicalJsonDigest(configB.integrations),
        baselineConfigDigest: releasedWork.binding.config_digest,
        targetConfigDigest,
        baselineYaml,
      });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const predictedWork: WorkState = {
      ...releasedWork,
      binding: historicalCorrectiveSuccessorBinding(releasedWork.binding, {
        targetConfigDigest,
        targetRuntimeCodeDigest: live.codeDigest,
        targetSchemaDigest: live.schemaDigest,
      }),
      lifecycle: {
        ...releasedWork.lifecycle,
        config_binding: {
          config_digest: targetConfigDigest,
          schema_digest: live.schemaDigest,
          runtime_code_digest: live.codeDigest,
        },
      },
    };

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: predictedWork,
      attempt: 1,
    });

    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');
    writeFileSync(
      planPath,
      json({
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: f.identity.work_id,
        attempt: 1,
        stage_ids: ['develop_task', 'validate_focused', 'test_task'],
        user_instruction_ref: 'fixture:a2-cli-happy',
        preparation_path: preparationPath,
        historical_successor: {
          native_session_handle: 'session',
          target_runtime_code_digest: live.codeDigest,
          target_schema_digest: live.schemaDigest,
          source_transition: proof,
        },
      }),
    );

    const correctArgs = (revision: string, digest: string) => [
      '--project-root',
      f.root,
      '--repository',
      f.identity.repository_id,
      '--project',
      f.identity.project_ids[0]!,
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      f.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      releasedWork.binding.work_source_revision,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      'task_execution',
      '--correct',
      planPath,
      '--expected-revision',
      revision,
      '--expected-digest',
      digest,
    ];
    // Caller expected-version mismatch against PRE-successor state denies
    // before the successor commits (no blind retry hiding real conflicts).

    const rowsBeforeStale = rawRows(f.database);
    await assert.rejects(
      run(correctArgs(String(released.journal!.version.revision), digestOf('stale-digest'))),
      /Correction journal version is stale/,
    );
    expect(rawRows(f.database)).toEqual(rowsBeforeStale);
    // Happy path: one --correct invocation commits the successor (journal
    // revision +1) and completes prepare+authorize under B.

    const result = record(
      await run(correctArgs(String(released.journal!.version.revision), released.journal!.version.digest)),
    );

    expect(result.status).toBe('correction_authorized');
    const successorWork = f.store.readHostStateSnapshot(f.identity).work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(live.codeDigest);
    expect(successorWork.binding.schema_digest).toBe(live.schemaDigest);
    expect(successorWork.lifecycle.assurance.correction_count).toBe(1);
    const journalAfter = f.store.readWorkSessionJournal(f.identity)!;
    // Successor bumps revision +1 (content unchanged); authorize adds its own +1.
    expect(journalAfter.version.revision).toBe(released.journal!.version.revision + 2);
    expect(journalAfter.state.corrective_execution?.correction_generation).toBe(1);

    const authority = record(
      JSON.parse(
        readFileSync(path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json'), 'utf8'),
      ),
    );

    expect(authority.config_digest).toBe(targetConfigDigest);
    completed = true;
  } finally {
    if (clockHeld) setSystemTime();
    f.close(completed);
  }
}, 180_000);

test('A2 stale-inventory CLI: guard joins via successor receipt; re-entry with pre-successor journal version authorizes', async () => {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;
  let clockHeld = false;

  try {
    const live = livePlanes(f.config);
    // Masked-case regression: protected intake carries the prior bundle
    // inventory (266 = live − successor module), not the live inventory.
    const staleCount = mutateIntakeToStaleInventory({ root: f.root, database: f.database, identity: f.identity });
    expect(staleCount).toBe(live.codePaths.length - 1);
    // Unjoined mismatch still denies fail-closed before any successor.
    expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, f.identity)).toThrow(
      /admitted runtime inventory differs/,
    );
    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const baselineYaml = readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8');
    const requestPath = path.join(f.root, 'terminal-release.json');
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: 'fixture:a2-stale-cli-release',
        requestIntent: 'next_work',
      }),
    );

    const releaseArgs = (mode: string) => [
      '--release-terminal-owner',
      'true',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--native-session-handle',
      'session',
      '--baseline-config',
      'baseline.yaml',
      '--request',
      'terminal-release.json',
    ];

    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    clockHeld = true;
    const inspected = record(await run(releaseArgs('inspect')));
    writeFileSync(requestPath, json(inspected.request));
    expect(record(await run(releaseArgs('apply'))).status).toBe('terminal_owner_released');
    const released = f.store.readWorkSessionSnapshot(f.identity, 1);
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));

    const proof = historicalTransitionProof({
      root: f.root,
      workId: f.identity.work_id,
      workspaceId: f.store.workspaceId,
      projectIds: f.identity.project_ids,
      repositoryId: work0.binding.repository_id,
      bundle: configB.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const predictedWork: WorkState = {
      ...releasedWork,
      binding: historicalCorrectiveSuccessorBinding(releasedWork.binding, {
        targetConfigDigest,
        targetRuntimeCodeDigest: live.codeDigest,
        targetSchemaDigest: live.schemaDigest,
      }),
      lifecycle: {
        ...releasedWork.lifecycle,
        config_binding: {
          config_digest: targetConfigDigest,
          schema_digest: live.schemaDigest,
          runtime_code_digest: live.codeDigest,
        },
      },
    };

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: predictedWork,
      attempt: 1,
    });

    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');

    const writePlan = (stageIds: string[]) =>
      writeFileSync(
        planPath,
        json({
          schema: 'CorrectiveExecutionPlan/v1',
          work_id: f.identity.work_id,
          attempt: 1,
          stage_ids: stageIds,
          user_instruction_ref: 'fixture:a2-stale-cli',
          preparation_path: preparationPath,
          historical_successor: {
            native_session_handle: 'session',
            target_runtime_code_digest: live.codeDigest,
            target_schema_digest: live.schemaDigest,
            source_transition: proof,
          },
        }),
      );

    const correctArgs = (revision: string, digest: string) => [
      '--project-root',
      f.root,
      '--repository',
      f.identity.repository_id,
      '--project',
      f.identity.project_ids[0]!,
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      f.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      releasedWork.binding.work_source_revision,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      'task_execution',
      '--correct',
      planPath,
      '--expected-revision',
      revision,
      '--expected-digest',
      digest,
    ];
    // First invocation commits the successor (journal +1) and reaches
    // authorize under B — denied there on stage selection, proving the
    // stale-inventory guard joined via the successor receipt.

    writePlan(['develop_task']);
    await assert.rejects(
      run(correctArgs(String(released.journal!.version.revision), released.journal!.version.digest)),
      /corrective stage selection differs/,
    );
    expect(f.store.readHistoricalCorrectiveSuccessor(f.identity, 1)?.successor_binding.config_digest).toBe(
      targetConfigDigest,
    );
    expect(f.store.readWorkSessionJournal(f.identity)?.version.revision).toBe(released.journal!.version.revision + 1);
    // Re-entry in one --correct invocation with the stale pre-successor
    // journal version: no double successor, refreshed lineage, authorize.
    writePlan(['develop_task', 'validate_focused', 'test_task']);

    const result = record(
      await run(correctArgs(String(released.journal!.version.revision), released.journal!.version.digest)),
    );

    expect(result.status).toBe('correction_authorized');
    expect(f.store.readHostStateSnapshot(f.identity).work?.binding.config_digest).toBe(targetConfigDigest);
    expect(f.store.readHostStateSnapshot(f.identity).work?.lifecycle.assurance.correction_count).toBe(1);
    expect(f.store.readWorkSessionJournal(f.identity)?.version.revision).toBe(released.journal!.version.revision + 2);

    const authority = record(
      JSON.parse(
        readFileSync(path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json'), 'utf8'),
      ),
    );

    expect(authority.config_digest).toBe(targetConfigDigest);
    completed = true;
  } finally {
    if (clockHeld) setSystemTime();
    f.close(completed);
  }
}, 180_000);

/**
 * Packet-guard + approval-artifact successor joins (Phase E2 blockers):
 * after a genuine `--correct` successor+authorize under B, the A-configured
 * planning items of the verified recovery-1 prefix must pass the admitted
 * development packet predicate — through the CLI `--issue-wave` path — with
 * a stale (differing) intake inventory as well as an equal one, and the
 * retained A-bound scoped Source authorization must join through the same
 * Host successor receipt so the writer item issues. Absent, foreign
 * (attempt/base-run/endpoint) and ambiguous successor receipts deny the
 * same items at packet level, and absent/foreign receipts do not join the
 * authorization artifact.
 */
async function packetJoinScenario(staleInventory: boolean): Promise<void> {
  const label = staleInventory ? 'differing-inventory' : 'equal-inventory';
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;
  let clockHeld = false;

  try {
    const live = livePlanes(f.config);

    if (staleInventory) {
      const staleCount = mutateIntakeToStaleInventory({ root: f.root, database: f.database, identity: f.identity });
      expect(staleCount).toBe(live.codePaths.length - 1);
      expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, f.identity)).toThrow(
        /admitted runtime inventory differs/,
      );
    }

    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Packet-join fixture ticket expiry missing');
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const baselineYaml = readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8');
    const requestPath = path.join(f.root, 'terminal-release.json');
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: `fixture:a2-packet-join-${label}`,
        requestIntent: 'next_work',
      }),
    );

    const releaseArgs = (mode: string) => [
      '--release-terminal-owner',
      'true',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--native-session-handle',
      'session',
      '--baseline-config',
      'baseline.yaml',
      '--request',
      'terminal-release.json',
    ];

    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    clockHeld = true;
    const inspected = record(await run(releaseArgs('inspect')));
    writeFileSync(requestPath, json(inspected.request));
    expect(record(await run(releaseArgs('apply'))).status).toBe('terminal_owner_released');
    const released = f.store.readWorkSessionSnapshot(f.identity, 1);
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));

    const proof = historicalTransitionProof({
      root: f.root,
      workId: f.identity.work_id,
      workspaceId: f.store.workspaceId,
      projectIds: f.identity.project_ids,
      repositoryId: work0.binding.repository_id,
      bundle: configB.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const predictedWork: WorkState = {
      ...releasedWork,
      binding: historicalCorrectiveSuccessorBinding(releasedWork.binding, {
        targetConfigDigest,
        targetRuntimeCodeDigest: live.codeDigest,
        targetSchemaDigest: live.schemaDigest,
      }),
      lifecycle: {
        ...releasedWork.lifecycle,
        config_binding: {
          config_digest: targetConfigDigest,
          schema_digest: live.schemaDigest,
          runtime_code_digest: live.codeDigest,
        },
      },
    };

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: predictedWork,
      attempt: 1,
    });

    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');
    writeFileSync(
      planPath,
      json({
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: f.identity.work_id,
        attempt: 1,
        stage_ids: ['develop_task', 'validate_focused', 'test_task'],
        user_instruction_ref: `fixture:a2-packet-join-${label}`,
        preparation_path: preparationPath,
        historical_successor: {
          native_session_handle: 'session',
          target_runtime_code_digest: live.codeDigest,
          target_schema_digest: live.schemaDigest,
          source_transition: proof,
        },
      }),
    );

    const baseArgs = [
      '--project-root',
      f.root,
      '--repository',
      f.identity.repository_id,
      '--project',
      f.identity.project_ids[0]!,
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      f.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      releasedWork.binding.work_source_revision,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      'task_execution',
    ];

    const correctResult = record(
      await run([
        ...baseArgs,
        '--correct',
        planPath,
        '--expected-revision',
        String(released.journal!.version.revision),
        '--expected-digest',
        released.journal!.version.digest,
      ]),
    );

    expect(correctResult.status).toBe('correction_authorized');
    const successorWork = f.store.readHostStateSnapshot(f.identity).work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    const receipt = f.store.readHistoricalCorrectiveSuccessor(f.identity, 1);

    if (!receipt) throw new Error('Packet-join successor receipt missing after authorize');
    // The recovery-1 planning prerequisite carries configuration A.
    const planningJournal = f.store.readWorkSessionJournal(f.identity)!;
    expect(planningJournal.state.corrective_execution?.correction_generation).toBe(1);

    // Packet-level predicate: the genuine Host receipt joins the A items.
    const workItem = requiredPacketWorkItem(assertAdmittedRuntimeCodeCurrent(f.root, f.store, f.identity).work_item);

    const selection: Parameters<typeof buildAdmittedDevelopmentPacket>[0]['selection'] = {
      team: successorWork.binding.team_id,
      kind: requiredSelectionKind(workItem.canonical_kind),
      intent: requiredSelectionIntent(workItem.intent),
      project: workItem.project_id,
      risk_flags: workItem.risk_flags,
      labels: workItem.labels,
    };

    const packetStore = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      configured: ReturnType<HostStateStore['readDeliveredWorkContinuationReceipt']> = null,
    ): NonNullable<Parameters<typeof buildAdmittedDevelopmentPacket>[0]['sourceStore']> => ({
      snapshotCurrentTaskSourceSources: (identity, threadId, paths, attempt) =>
        f.store.snapshotCurrentTaskSourceSources(identity, threadId, paths, attempt),
      readHistoricalCorrectiveSuccessor: () => successor,
      readDeliveredWorkContinuationReceipt: () => configured,
      readFailedPrewriterRecoveryReceipt: () => null,
      readInitialSourceContinuationLineageView: () => null,
      readInitialSourceContinuationReceipt: () => null,
      readInitialSourceFrontierCodeRebindReceipt: () => null,
      readCompletedSourceReportRecoveryReceipt: () => null,
      readQualifiedRuntimeCodeContinuations: () => [],
    });

    const packetLedger = new MastraSessionLedger(
      f.database,
      f.store.workspaceId,
      loadRuntimeConfig(f.root),
      f.root,
      f.store,
    );

    const packetInput = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      configured?: ReturnType<HostStateStore['readDeliveredWorkContinuationReceipt']>,
    ): Parameters<typeof buildAdmittedDevelopmentPacket>[0] => ({
      repositoryRoot: f.root,
      config: loadRuntimeConfig(f.root),
      host: f.store.readHostStateSnapshot(f.identity),
      sourceStore: packetStore(successor, configured),
      ledger: packetLedger.currentSnapshot(f.identity.work_id)!,
      workItem,
      selection,
      configuredContext: null,
    });

    const packet = buildAdmittedDevelopmentPacket(packetInput(receipt));
    expect(packet.implementation_constraints.some((entry) => entry.startsWith('Observed task synthesis '))).toBe(true);

    const cloneReceipt = (): MutableFixture<HistoricalCorrectiveSuccessorReceipt> => mutableFixtureCopy(receipt);
    // Absent receipt: no join, the same A items are denied by the predicate.

    expect(() => buildAdmittedDevelopmentPacket(packetInput(null))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Foreign attempt: same A items denied by the packet predicate.
    const foreignAttempt = cloneReceipt();
    foreignAttempt.attempt = 99;
    expect(() => buildAdmittedDevelopmentPacket(packetInput(foreignAttempt))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Foreign base run.
    const foreignRun = cloneReceipt();
    foreignRun.prior_work.execution = { ...foreignRun.prior_work.execution, run_id: 'foreign-base-run' };
    expect(() => buildAdmittedDevelopmentPacket(packetInput(foreignRun))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Foreign B endpoint (successor binding no longer equals current binding).
    const foreignEndpoint = cloneReceipt();
    foreignEndpoint.target_config_digest = 'f'.repeat(64);
    foreignEndpoint.successor_binding = { ...foreignEndpoint.successor_binding, config_digest: 'f'.repeat(64) };
    expect(() => buildAdmittedDevelopmentPacket(packetInput(foreignEndpoint))).toThrow(
      /prior research or synthesis has an unobserved, failed or mismatched action/,
    );
    // Ambiguous: a configured-frontier receipt coexists with the successor.
    expect(() =>
      // @ts-expect-error Deliberately malformed configured-frontier receipt for the ambiguity denial.
      buildAdmittedDevelopmentPacket(packetInput(receipt, { request: { action: { kind: 'configured_frontier' } } })),
    ).toThrow(/multiple Host Source continuation records are ambiguous/);

    // Approval-artifact join (matcher level): the retained A-bound scoped
    // authorization joins the B request only through the genuine Host
    // successor receipt with a fresh corrective generation; absent or
    // foreign receipts, and no fresh generation, do not join it.
    const authorizationRef = successorWork.lifecycle.references.find(
      (ref) => ref.kind === 'execution_approval' && ref.disposition === 'current',
    );

    if (!authorizationRef) throw new Error('Packet-join execution_approval reference missing');
    const authorization = readLocalSourceWriteAuthorization(f.root, authorizationRef.path).authorization;
    expect(authorization.config_digest).toBe(receipt.prior_config_digest);
    expect(authorization.config_digest).not.toBe(successorWork.binding.config_digest);
    const correctionAuthorized = hasFreshCorrectiveGeneration(successorWork, planningJournal.state, receipt);
    expect(correctionAuthorized).toBe(true);

    const authorizationMatches = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      authorized: boolean = correctionAuthorized,
      artifact = authorization,
    ): boolean =>
      historicalCorrectiveAuthorizationConfigMatches({
        receipt: successor,
        identity: f.identity,
        attempt: 1,
        work: successorWork,
        authorization: artifact,
        currentConfigDigest: successorWork.binding.config_digest,
        correctionAuthorized: authorized,
      });

    expect(authorizationMatches(receipt)).toBe(true);
    expect(authorizationMatches(null)).toBe(false);
    expect(authorizationMatches(receipt, false)).toBe(false);
    const foreignAuthAttempt = cloneReceipt();
    foreignAuthAttempt.attempt = 99;
    expect(authorizationMatches(foreignAuthAttempt)).toBe(false);
    const foreignAuthRun = cloneReceipt();
    foreignAuthRun.prior_work.execution = { ...foreignAuthRun.prior_work.execution, run_id: 'foreign-base-run' };
    expect(authorizationMatches(foreignAuthRun)).toBe(false);
    const foreignAuthEndpoint = cloneReceipt();
    foreignAuthEndpoint.target_config_digest = 'f'.repeat(64);
    foreignAuthEndpoint.successor_binding = { ...foreignAuthEndpoint.successor_binding, config_digest: 'f'.repeat(64) };
    expect(authorizationMatches(foreignAuthEndpoint)).toBe(false);
    // Ordinary current-config artifact: no receipt needed (unchanged path).
    expect(
      authorizationMatches(null, false, { ...authorization, config_digest: successorWork.binding.config_digest }),
    ).toBe(true);

    // Preparation matcher A-branch (direct): the joined prior configuration
    // matches only through the genuine fresh receipt.
    const preparationMatches = (
      successor: HistoricalCorrectiveSuccessorReceipt | null,
      authorized: boolean = correctionAuthorized,
    ): boolean =>
      historicalCorrectivePreparationConfigMatches({
        receipt: successor,
        identity: f.identity,
        attempt: 1,
        work: successorWork,
        configDigest: receipt.prior_config_digest,
        correctionAuthorized: authorized,
      });

    expect(preparationMatches(receipt)).toBe(true);
    expect(preparationMatches(null)).toBe(false);
    expect(preparationMatches(receipt, false)).toBe(false);

    // Settled prior-configuration generation replica (the Codex sd237
    // probe shape): the retained prior Work already carries correction
    // count 1 and the archived gen-1 journal names generation 1 with its
    // own gen-1 authorization record — the successor transaction
    // preserves the count, so equality alone reads "fresh". Against the
    // B-bound successor Work both the freshness predicate (with the
    // receipt) and the approval/preparation matchers must deny, even
    // when a caller passes a literal true, and the planning-evidence
    // index must not index the A planning items.
    const settledReceipt = cloneReceipt();
    settledReceipt.prior_work.lifecycle.assurance.correction_count = 1;
    // The unguarded equality shape really is the settled trap:
    expect(hasFreshCorrectiveGeneration(successorWork, planningJournal.state)).toBe(true);
    expect(hasFreshCorrectiveGeneration(successorWork, planningJournal.state, settledReceipt)).toBe(false);
    expect(authorizationMatches(settledReceipt, true)).toBe(false);
    expect(preparationMatches(settledReceipt, true)).toBe(false);
    const ledgerSnapshot = packetLedger.currentSnapshot(f.identity.work_id)!;

    const planningState = readCorrectivePacketJournals(
      f.root,
      successorWork,
      ledgerSnapshot,
      loadRuntimeConfig(f.root).workflows[successorWork.binding.workflow_id],
    ).planning;

    const genuineEvidence = sourcePreparationJournalEvidence(ledgerSnapshot, successorWork, planningState, receipt);
    expect([...genuineEvidence.keys()].some((key) => key.includes(`/${planningState.run_id}/`))).toBe(true);

    const settledEvidence = sourcePreparationJournalEvidence(
      ledgerSnapshot,
      successorWork,
      planningState,
      settledReceipt,
    );

    expect([...settledEvidence.keys()].some((key) => key.includes(`/${planningState.run_id}/`))).toBe(false);

    // EXECUTE-phase recovery fence (the sd237 gen-2 shape): the
    // post-authorize Work is in EXECUTE with an unissued corrective
    // journal. Final-assurance prepare — the owner that attaches
    // prerequisite references, and then only in TRACE/PLAN — denies
    // before any write because the journal has unfinished actions, so
    // a byte-mismatched retained preparation set at EXECUTE has no
    // owner-supported replacement-ref path (see a2-release Fixup-2).
    expect(successorWork.lifecycle.phase).toBe('EXECUTE');
    expect(() =>
      prepareFinalAssurance({
        root: f.root,
        config: loadRuntimeConfig(f.root),
        store: f.store,
        identity: f.identity,
        journal: ledgerSnapshot,
        preparationPath,
      }),
    ).toThrow('focused workflow has failed or unknown outcomes');
    expect(f.store.readHostStateSnapshot(f.identity).work?.lifecycle.phase).toBe('EXECUTE');

    // CLI path: resume, then --issue-wave. The packet check passes inside
    // the CLI (the A-configured planning items join via the successor
    // receipt, in both inventory shapes), the source-write approval
    // verifier joins the retained A-bound authorization through the same
    // receipt, and the writer item is issued.
    const resumed = record(await run(baseArgs));
    const resumedVersion = record(resumed.state_version);

    const issued = record(
      await run([
        ...baseArgs,
        '--issue-wave',
        'true',
        '--expected-revision',
        String(resumedVersion.revision),
        '--expected-digest',
        String(resumedVersion.digest),
      ]),
    );

    expect(typeof issued.status).toBe('string');
    const issuedJournal = f.store.readWorkSessionJournal(f.identity)!;
    const writerItem = issuedJournal.state.items.find((item) => item.request.stage_id === 'develop_task');
    expect(writerItem).toBeDefined();
    expect(writerItem!.issue_id).not.toBeNull();
    expect(writerItem!.observation).toBeNull();
    completed = true;
  } finally {
    if (clockHeld) setSystemTime();
    f.close(completed);
  }
}

test('A2 packet join: A planning items pass CLI packet check (differing stale inventory); writer issues', async () => {
  await packetJoinScenario(true);
}, 240_000);

test('A2 packet join: A planning items pass CLI packet check (equal inventory); writer issues', async () => {
  await packetJoinScenario(false);
}, 240_000);

test('A2 PLAN supersede: successor-joined prepare retires A-derived implementation_policy ref', async () => {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;
  let clockHeld = false;

  try {
    const derivedRecordId = insertDerivedImplementationPolicyRef({
      root: f.root,
      database: f.database,
      identity: f.identity,
    });

    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    expect(work0.lifecycle.phase).toBe('PLAN');
    expect(
      work0.lifecycle.references
        .filter((ref) => ref.kind === 'implementation_policy' && ref.disposition === 'current')
        .map((ref) => ref.record_id),
    ).toEqual([derivedRecordId]);
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const baselineYaml = readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8');
    const requestPath = path.join(f.root, 'terminal-release.json');
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: 'fixture:a2-plan-supersede-release',
        requestIntent: 'next_work',
      }),
    );

    const releaseArgs = (mode: string) => [
      '--release-terminal-owner',
      'true',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--native-session-handle',
      'session',
      '--baseline-config',
      'baseline.yaml',
      '--request',
      'terminal-release.json',
    ];

    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    clockHeld = true;
    const inspected = record(await run(releaseArgs('inspect')));
    writeFileSync(requestPath, json(inspected.request));
    expect(record(await run(releaseArgs('apply'))).status).toBe('terminal_owner_released');
    const released = f.store.readWorkSessionSnapshot(f.identity, 1);
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);

    const proof = historicalTransitionProof({
      root: f.root,
      workId: f.identity.work_id,
      workspaceId: f.store.workspaceId,
      projectIds: f.identity.project_ids,
      repositoryId: work0.binding.repository_id,
      bundle: configB.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const successorRequest = (): HistoricalCorrectiveSuccessorRequest => {
      const snap = f.store.readHostStateSnapshot(f.identity),
        journal = f.store.readWorkSessionJournal(f.identity);

      if (!snap.workVersion || !snap.ledgerVersion || !journal || snap.maintenanceGeneration === undefined)
        throw new Error('Successor fixture versions missing');

      return {
        identity: f.identity,
        attempt: 1,
        expectedWork: snap.workVersion,
        expectedLedger: snap.ledgerVersion,
        expectedJournal: journal.version,
        expectedMaintenanceGeneration: snap.maintenanceGeneration,
        nativeSessionHandle: 'session',
        config: configB,
        targetRuntimeCodeDigest: work0.binding.runtime_code_digest,
        targetSchemaDigest: work0.binding.schema_digest,
        sourceTransition: proof,
      };
    };

    const committed = f.store.commitHistoricalCorrectiveSuccessor(successorRequest());
    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(
      successorWork.lifecycle.references
        .filter((ref) => ref.kind === 'implementation_policy' && ref.disposition === 'current')
        .map((ref) => ref.record_id),
    ).toEqual([derivedRecordId]);
    // Already-successor-bound re-entry returns the retained receipt.
    const reentered = f.store.commitHistoricalCorrectiveSuccessor(successorRequest());
    expect(reentered.status).toBe('already_committed');
    expect(reentered.snapshot.workVersion).toEqual(committed.snapshot.workVersion);
    const ledgerB = new MastraSessionLedger(f.database, f.store.workspaceId, configB, f.root, f.store);
    const successorJournal = ledgerB.resume(f.identity.work_id, 1)!;

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: successorWork,
      attempt: 1,
    });

    const prepared = prepareLifecycleForCorrection({
      root: f.root,
      config: configB,
      store: f.store,
      identity: f.identity,
      journal: successorJournal,
      preparationPath,
    });

    expect(prepared.work?.lifecycle.phase).toBe('VERIFY');
    const policyRefs = prepared.work!.lifecycle.references.filter((ref) => ref.kind === 'implementation_policy');
    expect(policyRefs.filter((ref) => ref.disposition === 'current').map((ref) => ref.record_id)).toEqual([
      'implementation_policy',
    ]);
    expect(policyRefs.find((ref) => ref.record_id === derivedRecordId)?.disposition).toBe('retired');

    const execution = f.store.authorizeCorrectiveExecution({
      identity: f.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: successorJournal.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-plan-supersede',
      config: configB,
    });

    expect(execution.correction_generation).toBe(1);
    completed = true;
  } finally {
    if (clockHeld) setSystemTime();
    f.close(completed);
  }
}, 180_000);

test('A2 S-K schema/code-only: successor moves code+schema planes under unchanged configuration', async () => {
  const subject = correctiveSettledFixture('write', () => ({
    codeDigest: digestOf('sk-prior-code'),
    schemaDigest: digestOf('sk-prior-schema'),
  }));

  const { database, store } = releaseCooperativeWrite(subject);

  try {
    const released = store.readWorkSessionSnapshot(subject.identity, 1);
    expect(released.host.work?.lifecycle.assurance.correction_count).toBe(1);

    const config = loadRuntimeConfig(subject.f.root),
      live = livePlanes(config),
      targetConfigDigest = runtimeConfigDigest(config);

    const proof = historicalTransitionProof({
      root: subject.f.root,
      workId: subject.identity.work_id,
      workspaceId: store.workspaceId,
      projectIds: subject.identity.project_ids,
      repositoryId: subject.identity.repository_id,
      bundle: config.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(config.integrations),
      baselineConfigDigest: targetConfigDigest,
      targetConfigDigest,
      baselineYaml: subject.f.oldYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(database, store.workspaceId, proof.transition.fence);

    const snap = store.readHostStateSnapshot(subject.identity),
      journalSnap = store.readWorkSessionJournal(subject.identity)!;

    expect(snap.work!.binding.config_digest).toBe(targetConfigDigest);
    expect(snap.work!.binding.schema_digest).toBe(digestOf('sk-prior-schema'));

    const committed = store.commitHistoricalCorrectiveSuccessor({
      identity: subject.identity,
      attempt: 1,
      expectedWork: snap.workVersion!,
      expectedLedger: snap.ledgerVersion!,
      expectedJournal: journalSnap.version,
      expectedMaintenanceGeneration: snap.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      config,
      targetRuntimeCodeDigest: live.codeDigest,
      targetSchemaDigest: live.schemaDigest,
      sourceTransition: proof,
    });

    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(live.codeDigest);
    expect(successorWork.binding.schema_digest).toBe(live.schemaDigest);
    expect(successorWork.lifecycle.config_binding).toEqual({
      config_digest: targetConfigDigest,
      schema_digest: live.schemaDigest,
      runtime_code_digest: live.codeDigest,
    });
    expect(successorWork.lifecycle.assurance.correction_count).toBe(1);

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: subject.f.root,
      work: successorWork,
      attempt: 1,
    });

    const journalB = {
      version: store.readWorkSessionJournal(subject.identity)!.version,
      state: journalSnap.state,
      resume_status: 'blocked' as const,
    };

    const prepared = prepareLifecycleForCorrection({
      root: subject.f.root,
      config,
      store,
      identity: subject.identity,
      journal: journalB,
      preparationPath,
    });

    const second = store.authorizeCorrectiveExecution({
      identity: subject.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: journalB.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-sk-correction',
      config,
    });

    expect(second.correction_generation).toBe(2);
  } finally {
    database.close();
  }
}, 180_000);

test('A2 rebind branch: successor moves config+code+schema under closed_config_rebind_proven', async () => {
  const subject = correctiveSettledFixture('write', (config) => ({
    codeDigest: parentManifestDigestFor(config),
    schemaDigest: digestOf('rebind-prior-schema'),
  }));

  const { database, store } = releaseCooperativeWrite(subject);

  try {
    const released = store.readWorkSessionSnapshot(subject.identity, 1);
    const releasedWork = released.host.work!;
    subject.f.put('agent-runtime.config.v1.yaml', stringifyYaml(withProfileModel(subject.config, 'fixture-model-b')));

    const configB = loadRuntimeConfig(subject.f.root),
      live = livePlanes(configB),
      targetConfigDigest = runtimeConfigDigest(configB);
    // Recreate the intake record with the executing bundle's exact paths:
    // the seeded intake predates the current bundle inventory naming.

    const intakePath = `.agent/work/${subject.identity.work_id}/local-session-intake.v1.json`,
      intakeBytes = Buffer.from(
        json({
          schema: 'VidaLocalSessionIntake/v1',
          work_item: {},
          native_session_handle: 'fixture-thread',
          runtime_code_paths: [...live.codePaths],
        }),
      );

    subject.f.put(intakePath, intakeBytes);

    const intakeRow = querySqliteRow<{ payload: string }>(
      database,
      "SELECT payload FROM agent_host_state WHERE kind='work'",
      'work state row',
    );

    const workRow = mutableWorkState(intakeRow.payload);

    const intakeArtifact = {
      artifact_id: 'local-session-intake',
      schema: 'VidaLocalSessionIntake/v1',
      path: intakePath,
      sha256: sha(intakeBytes),
      stage_id: 'intake',
      source_revision: workRow.binding.work_source_revision,
      scope_id: workRow.binding.scope_id,
      ac_ids: workRow.binding.ac_ids,
    };

    workRow.artifacts = [
      ...workRow.artifacts.filter((artifact) => artifact.artifact_id !== 'local-session-intake'),
      intakeArtifact,
    ];
    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(canonicalJson(workRow), canonicalJsonDigest(workRow));

    const intakeRef = { path: intakePath, sha256: sha(intakeBytes) },
      intakePaths: readonly string[] = live.codePaths;

    const proof = historicalRebindProof({
      root: subject.f.root,
      workspaceId: store.workspaceId,
      identity: subject.identity,
      config: configB,
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml: subject.f.oldYaml,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      live,
      intakePaths,
      intakeRef,
    });

    if (proof.status !== 'closed_config_rebind_proven') throw new Error('Fixture proof shape missing');
    // Host retained released fence (A1 reader join): binding is exactly
    // fenceBinding(retained plan, plan_digest) for the rebind operation.

    const rebindOperation = record(
        JSON.parse(readFileSync(path.join(subject.f.root, proof.transition.operation_path), 'utf8')),
      ),
      rebindFence = {
        schema: 'MaintenanceFence/v1' as const,
        workspace_id: store.workspaceId,
        revision: 1,
        generation: 1,
        status: 'released' as const,
        binding: ownerFenceBinding(
          record(rebindOperation.plan),
          checkedString(rebindOperation.plan_digest, 'rebind operation plan digest'),
        ),
        token_digest: digestOf('rebind-fence-token'),
      };

    setHostFence(database, store.workspaceId, rebindFence);

    const rebindRequest = (): HistoricalCorrectiveSuccessorRequest => {
        const freshSnap = store.readHostStateSnapshot(subject.identity),
          freshJournal = store.readWorkSessionJournal(subject.identity)!;

        return {
          identity: subject.identity,
          attempt: 1,
          expectedWork: freshSnap.workVersion!,
          expectedLedger: freshSnap.ledgerVersion!,
          expectedJournal: freshJournal.version,
          expectedMaintenanceGeneration: freshSnap.maintenanceGeneration!,
          nativeSessionHandle: 'fixture-thread',
          config: configB,
          targetRuntimeCodeDigest: live.codeDigest,
          targetSchemaDigest: live.schemaDigest,
          sourceTransition: proof,
        };
      },
      deniedRebind = (request: HistoricalCorrectiveSuccessorRequest, pattern: RegExp) => {
        const before = rawRows(database);
        expect(() => store.commitHistoricalCorrectiveSuccessor(request)).toThrow(pattern);
        expect(rawRows(database)).toEqual(before);
      };
    // Rebind-branch fence negative: Host fence binding closure differs from
    // fenceBinding(plan, plan_digest) — the verifier denies in-branch.

    setHostFence(database, store.workspaceId, {
      ...rebindFence,
      binding: { ...rebindFence.binding, closure_digest: digestOf('foreign-rebind-closure') },
    });
    deniedRebind(
      rebindRequest(),
      /trusted transition proof does not rebuild \(transition released fence differs from the retained operation plan\)/,
    );
    setHostFence(database, store.workspaceId, rebindFence);
    // Rebind-branch manifest negative: successor manifest bytes tampered
    // after proof issuance no longer match the retained digest.

    const successorAbsPath = path.join(subject.f.root, proof.transition.successor_manifest_ref),
      successorGoodBytes = readFileSync(successorAbsPath);

    writeFileSync(successorAbsPath, Buffer.concat([successorGoodBytes, Buffer.from(' ')]));
    deniedRebind(
      rebindRequest(),
      /trusted transition proof does not rebuild \(transition successor manifest record differs/,
    );
    writeFileSync(successorAbsPath, successorGoodBytes);

    const snap = store.readHostStateSnapshot(subject.identity),
      journalSnap = store.readWorkSessionJournal(subject.identity)!;

    const committed = store.commitHistoricalCorrectiveSuccessor({
      identity: subject.identity,
      attempt: 1,
      expectedWork: snap.workVersion!,
      expectedLedger: snap.ledgerVersion!,
      expectedJournal: journalSnap.version,
      expectedMaintenanceGeneration: snap.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      config: configB,
      targetRuntimeCodeDigest: live.codeDigest,
      targetSchemaDigest: live.schemaDigest,
      sourceTransition: proof,
    });

    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(live.codeDigest);
    expect(successorWork.binding.schema_digest).toBe(live.schemaDigest);
    expect(successorWork.lifecycle.config_binding).toEqual({
      config_digest: targetConfigDigest,
      schema_digest: live.schemaDigest,
      runtime_code_digest: live.codeDigest,
    });
    expect(successorWork.lifecycle.assurance.correction_count).toBe(1);

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: subject.f.root,
      work: successorWork,
      attempt: 1,
    });

    const journalB = {
      version: store.readWorkSessionJournal(subject.identity)!.version,
      state: journalSnap.state,
      resume_status: 'blocked' as const,
    };

    const prepared = prepareLifecycleForCorrection({
      root: subject.f.root,
      config: configB,
      store,
      identity: subject.identity,
      journal: journalB,
      preparationPath,
    });

    const second = store.authorizeCorrectiveExecution({
      identity: subject.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: journalB.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-rebind-correction',
      config: configB,
    });

    expect(second.correction_generation).toBe(2);
  } finally {
    database.close();
  }
}, 180_000);

/**
 * B-1 positive control (V-a2fix-sonnet): a genuine
 * `closed_config_transition_proven` proof over the repo's owner-shaped
 * retained fixture (assembled exactly as the A1 owner reader returns it
 * from the fixture's owner-built completion — see the Windows note below)
 * (`retainedSourceCorrectionFixture`, runtime-config-rebind-fixture.ts —
 * revision-4 applied Source-delivery record whose plan_digest is
 * `canonicalJsonDigest({schema, plan})`) is ACCEPTED by the trusted A2
 * verifier, while the same record under the old plan-only digest formula
 * and a content-tampered plan (digest recomputed) are denied.
 */
test('A2 B-1 owner-shaped: genuine retained Source-delivery proof accepted by trusted verifier; wrong-formula and tampered plans denied', async () => {
  const retained = await retainedSourceCorrectionFixture();
  const { f } = retained;
  // The genuine proof exactly as the A1 owner reader returns it
  // (readClosedSourceConfigTransition, runtime-config-rebind.ts:4024-4033)
  // over the fixture's owner-built completion. The reader call itself is
  // not used here: its retained-custody synchronous lock is unavailable on
  // Windows (the same pre-existing failure hits the retained tests in
  // runtime-config-rebind.test.ts on this platform).

  const proof = {
    status: 'closed_config_transition_proven' as const,
    operation_id: 'retained-source-transition',
    baseline_config_digest: f.receipt.config_digest,
    transition: {
      schema: 'RuntimeConfigDeliveryTransition/v1' as const,
      operation_path: retained.completion.operation_path,
      operation_sha256: retained.completion.operation_sha256,
      operation_plan_digest: retained.completion.operation_plan_digest,
      request_id: retained.completion.request_id,
      request_digest: retained.completion.request_digest,
      report_digest: retained.completion.report_digest,
      source_snapshot_digest: retained.completion.source_snapshot_digest,
      target_config_digest: retained.completion.target_config_digest,
      target_yaml_sha256: retained.completion.target_yaml_sha256,
      receipt_path: retained.completion.receipt_path,
      receipt_sha256: retained.completion.receipt_sha256,
      fence: retained.completion.fence,
      native_self_attestation_digest: retained.completion.native_self_attestation_digest,
      runtime_accepted: false as const,
    },
    transition_digest: canonicalJsonDigest(retained.completion),
    caller_owner_cas_required: true as const,
    runtime_accepted: false as const,
    writes_host_state: false as const,
  };

  const config = loadRuntimeConfig(f.root),
    live = livePlanes(config),
    verifier = createHistoricalCorrectiveSuccessorVerifier(f.root),
    genuineProof: DeliveredContinuationProof = proof,
    hostFence = proof.transition.fence;

  // Genuine fixture work adapted to the prior binding planes the verifier reads.
  const genuineSubject = historicalFixture('settled_writer_failed_validators'),
    genuineSnapshot = withDatabase(genuineSubject.f, (database) =>
      new HostStateStore(database, genuineSubject.f.workspace).readWorkSessionSnapshot(
        genuineSubject.request.identity,
        1,
      ),
    ),
    genuineWork = genuineSnapshot.host.work;

  if (!genuineWork) throw new Error('B-1 genuine WorkState fixture is missing');

  const snapshot: HostStateSnapshot = {
    work: {
      ...genuineWork,
      workspace_id: f.workspace,
      artifacts: [],
      binding: {
        ...genuineWork.binding,
        config_digest: proof.baseline_config_digest,
        runtime_code_digest: digestOf('owner-shaped-prior-code'),
        schema_digest: digestOf('owner-shaped-prior-schema'),
      },
    },
    ledger: null,
    workVersion: null,
    ledgerVersion: null,
    maintenanceGeneration: proof.transition.fence.generation,
  };

  const buildRequest = (sourceTransition: DeliveredContinuationProof) =>
    validateHistoricalCorrectiveSuccessorRequest({
      identity: {
        repository_id: f.receipt.repository_id,
        project_ids: [...f.receipt.project_ids],
        integrations_digest: f.receipt.integrations_digest,
        work_id: 'owner-shaped-work',
      },
      attempt: 1,
      expectedWork: { revision: 1, digest: digestOf('owner-shaped-work-version') },
      expectedLedger: { revision: 1, digest: digestOf('owner-shaped-ledger-version') },
      expectedJournal: { revision: 1, digest: digestOf('owner-shaped-journal-version') },
      expectedMaintenanceGeneration: proof.transition.fence.generation,
      nativeSessionHandle: 'session',
      config,
      targetRuntimeCodeDigest: live.codeDigest,
      targetSchemaDigest: live.schemaDigest,
      sourceTransition,
    });
  // Positive control: the genuine owner-produced proof verifies.

  const authorization = verifier.verify(buildRequest(genuineProof), snapshot, hostFence);
  expect(authorization).not.toBeNull();
  expect(authorization?.schema).toBe('HistoricalCorrectiveSuccessorAuthorization/v1');
  expect(authorization?.principal).toBe('vida-agent-historical-corrective-successor');
  expect(authorization?.transition_digest).toBe(proof.transition_digest);

  const operationAbsPath = path.join(f.root, retained.operationPath),
    genuineOperationBytes = readFileSync(operationAbsPath),
    retargetedGenuineProof = (mutate: (transition: Record<string, unknown>) => void): DeliveredContinuationProof => {
      const copy = mutableFixtureCopy(proof);
      const transition = record(copy.transition);
      mutate(transition);
      copy.transition_digest = canonicalJsonDigest(transition);

      return copy;
    };
  // Wrong-formula negative: same genuine plan, plan-only digest.

  const wrongFormula = record(JSON.parse(genuineOperationBytes.toString('utf8')));
  expect(wrongFormula.schema).toBe('SourceDeliveryConfigRebindOperation/v1');
  wrongFormula.plan_digest = canonicalJsonDigest(wrongFormula.plan);
  const wrongFormulaBytes = Buffer.from(json(wrongFormula));
  writeFileSync(operationAbsPath, wrongFormulaBytes);
  expect(() =>
    verifier.verify(
      buildRequest(
        retargetedGenuineProof((transition) => {
          transition.operation_sha256 = sha(wrongFormulaBytes);
          transition.operation_plan_digest = wrongFormula.plan_digest;
        }),
      ),
      snapshot,
      hostFence,
    ),
  ).toThrow(/transition operation record content differs/);
  writeFileSync(operationAbsPath, genuineOperationBytes);
  // Content-tampered plan with correctly recomputed owner digest: the
  // plan-to-proof content join denies.
  const tampered = record(JSON.parse(genuineOperationBytes.toString('utf8')));
  record(tampered.plan).target_config_digest = digestOf('owner-shaped-foreign-target');
  tampered.plan_digest = canonicalJsonDigest({ schema: tampered.schema, plan: tampered.plan });
  const tamperedBytes = Buffer.from(json(tampered));
  writeFileSync(operationAbsPath, tamperedBytes);
  expect(() =>
    verifier.verify(
      buildRequest(
        retargetedGenuineProof((transition) => {
          transition.operation_sha256 = sha(tamperedBytes);
          transition.operation_plan_digest = tampered.plan_digest;
        }),
      ),
      snapshot,
      hostFence,
    ),
  ).toThrow(/transition operation record content differs/);
  writeFileSync(operationAbsPath, genuineOperationBytes);
  // Restored genuine bytes verify again.
  expect(verifier.verify(buildRequest(genuineProof), snapshot, hostFence)?.transition_digest).toBe(
    proof.transition_digest,
  );
}, 180_000);
