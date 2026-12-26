import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { runtimePackageAccess, runtimePackageCodePaths } from '../../src/config/runtime-config.ts';
import { snapshotRuntimePackageSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { createHistoricalCorrectiveSuccessorVerifier } from '../../src/orchestration/historical-corrective-rebind.ts';
import { validateWorkState } from '../../src/contracts/work-state-schema.ts';
import { getWorkItemType } from '../../src/work-items/catalog.ts';
import { buildAdmittedDevelopmentPacket } from '../../src/orchestration/admitted-development-packet.ts';
import { HostStateStore, type WorkIdentity, type WorkState } from '../../src/host-state.ts';
import { type MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  checkedStringArray,
  parseSessionJournalPayload,
  type MutableFixture,
} from './runtime-config-rebind-fixture.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

export const json = <T>(value: T) => JSON.stringify(value, null, 2) + '\n';
export const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
export const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

export function record<T>(input: T) {
  const value: unknown = input;

  if (!isRecord(value)) throw new Error('Expected a fixture result object');

  return value;
}

function isMutableFixtureCopy<T>(value: unknown): value is MutableFixture<T> {
  // structuredClone returns a detached, unfrozen deep copy carrying the source shape.
  return isObjectValue(value) && value !== null;
}

export function mutableFixtureCopy<T>(value: T): MutableFixture<T> {
  const copy: unknown = structuredClone(value);

  if (!isMutableFixtureCopy<T>(copy)) throw new Error('Fixture copy is not an object');

  return copy;
}

export function mutableWorkState(payload: string): MutableFixture<WorkState> {
  const parsed: unknown = JSON.parse(payload);

  if (!validateWorkState(parsed)) throw new Error('Fixture WorkState payload is invalid');

  return mutableFixtureCopy(parsed);
}

export function mutableSessionJournal(payload: string): MutableFixture<MastraSessionLedgerState> {
  return mutableFixtureCopy(parseSessionJournalPayload(payload));
}

type PacketWorkItem = Parameters<typeof buildAdmittedDevelopmentPacket>[0]['workItem'];

function isPacketWorkItem<T>(value: T): value is T & PacketWorkItem {
  return (
    isRecord(value) &&
    value.schema === 'WorkItem/v1' &&
    isStringValue(value.id) &&
    isStringValue(value.canonical_kind) &&
    isStringValue(value.intent) &&
    isStringValue(value.project_id) &&
    isStringValue(value.title) &&
    isStringValue(value.description) &&
    isStringValue(value.provider) &&
    isStringValue(value.provider_type) &&
    Array.isArray(value.risk_flags) &&
    value.risk_flags.every((entry) => isStringValue(entry)) &&
    Array.isArray(value.labels) &&
    value.labels.every((entry) => isStringValue(entry))
  );
}

export function requiredPacketWorkItem<T>(value: T): PacketWorkItem {
  if (!isPacketWorkItem(value)) throw new Error('Admitted work item fixture is invalid');

  return value;
}

export function requiredSelectionKind(
  value: string,
): Parameters<typeof buildAdmittedDevelopmentPacket>[0]['selection']['kind'] {
  const workItemType = getWorkItemType(value);

  if (!workItemType) throw new Error('Admitted work item kind is invalid');

  return workItemType.kind;
}

export function requiredSelectionIntent(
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

export function withProfileModel(config: AgentRuntimeConfig, model: string): AgentRuntimeConfig {
  const clone = mutableFixtureCopy(config);
  const profiles = Object.values(clone.agents.profiles);
  const profile = profiles[0];

  if (!profile) throw new Error('Fixture config has no agent profile');
  profile.model = model;

  return clone;
}

export function livePlanes(config: AgentRuntimeConfig) {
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
export function mutateIntakeToStaleInventory(input: {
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
export function insertDerivedImplementationPolicyRef(input: {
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
export function setHostFence<T>(database: Database, workspaceId: string, fence: T) {
  const fenceRecord = record(fence);

  database.exec(
    'CREATE TABLE IF NOT EXISTS agent_host_maintenance (workspace_id TEXT PRIMARY KEY, revision INTEGER NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL)',
  );
  database
    .query('INSERT OR REPLACE INTO agent_host_maintenance VALUES(?,?,?,?)')
    .run(workspaceId, Number(fenceRecord.revision), canonicalJson(fenceRecord), canonicalJsonDigest(fenceRecord));
}

export function successorStore(database: Database, workspaceId: string, root: string): HostStateStore {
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

export type TransitionEdits = {
  operation_sha256?: string;
  receipt_sha256?: string;
  operation_plan_digest?: unknown;
  fence?: unknown;
};
