import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import originalContextActionBindingSchema from '../../schemas/original-context-action-binding.v1.schema.json' with { type: 'json' };
import activeRuntimeSelectorSchema from '../../schemas/active-runtime-selector.v1.schema.json' with { type: 'json' };
import sourceWorkspaceIdentitySchema from '../../schemas/source-workspace-identity.v1.schema.json' with { type: 'json' };
import sourcePackageIdentitySchema from '../../schemas/source-package-identity.v1.schema.json' with { type: 'json' };
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../contracts/public-ingress.js';
import type { StateVersion, WorkIdentity } from '../host-state.js';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
} from '../orchestration/mastra-session-bridge-contract.js';
// oxlint-disable-next-line import/no-cycle -- HostStateError is defined in mastra-session-ledger; the cycle mirrors the pre-existing host-state <-> mastra-session-ledger pair already present at baseline.
import { HostStateError } from '../orchestration/mastra-session-ledger.js';
import type { ConfiguredContext } from '../orchestration/configured-context.js';
import type { RuntimeInitializationReceipt } from './initialization-record.js';
import {
  readRuntimePackageResourceBytes,
  runtimeConfigDigest,
  runtimePackageAccess,
  type AgentRuntimeConfig,
} from './runtime-config.js';

/**
 * Typed boundary for the initialization-receipt intake consumed by
 * bin/runtime-config-rebind.ts (anti-slop campaign B-E4).
 *
 * The owning JSON Schema (`schemas/runtime-initialization.v1.schema.json`)
 * and the owner type `RuntimeInitializationReceipt` keep single ownership of
 * acceptance. This module loads the installed bundle's schema resource,
 * compiles it with the same Ajv configuration as the legacy boundary, and
 * validates parsed receipts against it, so callers work with the typed owner
 * receipt instead of an unknown dictionary.
 *
 * Guard-semantics extraction (B-E4): the legacy intake path applied no
 * field-level guard beyond owner-schema validation, so the owner type is the
 * exact mirror of the schema; no additional mirror schema is authored and no
 * ambiguity was found to flag.
 *
 * The legacy guard semantics are reproduced exactly, including the dynamic
 * resource capture (the schema byte digest binds receipt `schema_sha256` to
 * the installed bundle), the strict fatal UTF-8 decode of the schema
 * resource, and the fixed rejection messages. Rejection messages carry the
 * same `vida runtime-config rebind:` prefix the legacy `requireRebind`
 * helper added, so accept/reject behavior is byte-identical.
 */

/** A captured initialization schema: the installed resource digest plus its compiled validator. */
export interface RuntimeRebindReceiptSchemaCapture {
  readonly digest: string;
  readonly validate: ValidateFunction<RuntimeInitializationReceipt>;
}

const INITIALIZATION_SCHEMA_RESOURCE = 'schemas/runtime-initialization.v1.schema.json';

/**
 * Capture the installed bundle's initialization schema exactly as the legacy
 * boundary did: strict fatal decode, plain-record guard, strict Ajv compile,
 * and the SHA-256 digest of the captured resource bytes.
 */
function captureRuntimeRebindReceiptSchema(): RuntimeRebindReceiptSchemaCapture {
  const bytes = readRuntimePackageResourceBytes(
    runtimePackageAccess(),
    INITIALIZATION_SCHEMA_RESOURCE,
    'initialization schema',
  );

  const schemaValue: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes));

  if (!isPlainRecord(schemaValue))
    throw new Error('vida runtime-config rebind: initialization schema must be a JSON object');

  const validate = new Ajv2020({ strict: true, allErrors: true }).compile<RuntimeInitializationReceipt>(
    /** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (schemaValue),
  );

  return { digest: createHash('sha256').update(bytes).digest('hex'), validate };
}

/** One parsed initialization receipt paired with the schema capture that accepted it. */
export interface RuntimeRebindReceiptParse {
  readonly value: RuntimeInitializationReceipt;
  readonly schema: RuntimeRebindReceiptSchemaCapture;
}

/**
 * Parse and validate one initialization receipt against the captured schema.
 * JSON parse failures propagate unchanged, matching the legacy boundary. When
 * no captured schema is supplied, the installed schema resource is captured
 * per call, matching the legacy per-call capture semantics.
 */
export function parseRuntimeRebindReceipt(
  text: string,
  capturedSchema?: RuntimeRebindReceiptSchemaCapture,
): RuntimeRebindReceiptParse {
  const value: unknown = JSON.parse(text);
  const schema = capturedSchema ?? captureRuntimeRebindReceiptSchema();

  if (!schema.validate(value)) throw new Error('vida runtime-config rebind: initialization receipt schema invalid');

  return { value, schema };
}

/**
 * Typed boundary for the original-context action intake consumed by
 * bin/runtime-config-rebind.ts (anti-slop campaign B-E4b, the deferred
 * remainder of B-E4).
 *
 * Guard-semantics extraction (B-E4b): the adjacent owner schema
 * `config-rebind-operation.v1` owns rebind operation shapes and does not
 * cover this entry shape (its typed validator is not exported for bin use
 * and its shape does not match), so the mirror schema
 * `original-context-action-binding.v1` is authored from the legacy guards
 * field for field. The legacy chain rejected anything outside the exact
 * own-key set `action_id`, `wave_index`, `stage_id`, `work_id`, `attempt`,
 * `context` with `Object.keys` semantics, then checked each field shape in
 * order, always throwing the single message `original context action
 * binding invalid`; the schema mirrors the field shapes exactly, the exact
 * own-key set stays in code below so prototype enumeration cannot diverge
 * from the legacy `Object.keys` gate, and the single message is preserved
 * byte-exactly (the collapsed per-field check order is unobservable because
 * every branch threw the same message).
 *
 * Mirror divergences deliberately avoided: Ajv's `integer` type alone
 * accepts unsafe integers, so the mirror schema caps both integer fields at
 * `MAX_SAFE_INTEGER` to reproduce the legacy `Number.isSafeInteger` gate;
 * Ajv's `additionalProperties` enumerates with `for...in` (inherited
 * included), so it is not declared and the exact-key check below reproduces
 * the legacy gate exactly. `context` remains unconstrained, as in the legacy
 * guards.
 */

/** Field-shape mirror of `schemas/original-context-action-binding.v1.schema.json`. */
export interface OriginalContextActionBinding {
  readonly action_id: string;
  readonly wave_index: number;
  readonly stage_id: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly context: unknown;
}

const ORIGINAL_CONTEXT_ACTION_KEYS = ['action_id', 'wave_index', 'stage_id', 'work_id', 'attempt', 'context'] as const;

const ORIGINAL_CONTEXT_ACTION_KEY_SET = [...ORIGINAL_CONTEXT_ACTION_KEYS].sort().join('|');

const ORIGINAL_CONTEXT_ACTION_BINDING_INVALID = 'vida runtime-config rebind: original context action binding invalid';

let validateOriginalContextActionBinding: ValidateFunction<OriginalContextActionBinding> | undefined;

function compileOriginalContextActionBindingValidator(): ValidateFunction<OriginalContextActionBinding> {
  validateOriginalContextActionBinding ??= new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  }).compile<OriginalContextActionBinding>(
    /** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (originalContextActionBindingSchema),
  );

  return validateOriginalContextActionBinding;
}

/**
 * Parse and validate one original-context action entry exactly as the legacy
 * guard chain did: plain record with the exact own-key set, then the mirrored
 * field shapes, throwing the single legacy message on any rejection and
 * reconstructing the typed entry on acceptance. The compiled mirror schema is
 * memoized after first use. The legacy record checks (non-null, object, non-
 * array) ran inside hasExactKeys and are redundant after isPlainRecord, which
 * proves all three before the own-key gate compares the sorted key set.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the action entry arrives from callers as unvalidated collection data; the exact-key gate and mirror schema validate inside this helper before typed use.
export function parseOriginalContextActionBinding(entry: unknown): OriginalContextActionBinding {
  if (!isPlainRecord(entry) || Object.keys(entry).sort().join('|') !== ORIGINAL_CONTEXT_ACTION_KEY_SET)
    throw new Error(ORIGINAL_CONTEXT_ACTION_BINDING_INVALID);

  if (!compileOriginalContextActionBindingValidator()(entry)) throw new Error(ORIGINAL_CONTEXT_ACTION_BINDING_INVALID);

  // Legacy cap was JS string.length (UTF-16 code units); JSON Schema maxLength counts code points, so the schema omits it and the boundary enforces it here.
  if (entry.stage_id.length > 128) throw new Error(ORIGINAL_CONTEXT_ACTION_BINDING_INVALID);

  return {
    action_id: entry.action_id,
    wave_index: entry.wave_index,
    stage_id: entry.stage_id,
    work_id: entry.work_id,
    attempt: entry.attempt,
    context: entry.context,
  };
}

/**
 * Typed boundary for the two module-level rebind schema captures and the
 * stored base64 custody payload consumed by bin/runtime-config-rebind.ts
 * (anti-slop campaign B-E4c).
 *
 * Guard-semantics extraction (B-E4c): the schema pair parses the two existing
 * owner schemas (`config-rebind-operation.v1` and `runtime-config-source-
 * correction-repair.v1`) themselves, so no new schema is authored and the
 * legacy combined plain-record guard stays unsplit with its single byte-exact
 * message; the resource reads and JSON parse interleaving are preserved in
 * order. The stored base64 reader parses a shape that has no owner schema at
 * this site: its two downstream evidence predicates narrow the parsed value
 * only after both parses, so their guard order and messages stay in the
 * caller, and the base64 length bound, exact round-trip, byte cap, canonical
 * UTF-8 decode and JSON-parse guards are not JSON-Schema-expressible, so the
 * mirror stays in code exactly as the legacy chain wrote it.
 */

/**
 * A parsed owner schema document: the arbitrary JSON object Ajv consumes as a
 * schema. Generic record view without a narrower owner value type; each
 * consumer casts to `AnySchemaObject` at compile time.
 */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- generic record view of the parsed owner schema document; Ajv consumes it as a schema at compile time.
type RebindSchemaDocument = Record<string, unknown>;

/** The two module-level rebind owner schemas, captured as typed records. */
export interface RebindSchemaPair {
  readonly operationSchema: RebindSchemaDocument;
  readonly sourceCorrectionSchema: RebindSchemaDocument;
}

const REBIND_SCHEMAS_MUST_BE_JSON_OBJECTS = 'vida runtime-config rebind: rebind schemas must be JSON objects';

/**
 * Capture the two module-level rebind owner schemas exactly as the legacy
 * boundary did: same resource reads, same JSON parse interleaving, and the
 * combined plain-record guard as one unsplit byte-exact rejection.
 */
export function parseRebindSchemaPair(): RebindSchemaPair {
  const operationSchemaValue: unknown = JSON.parse(
    readFileSync(new URL('../../schemas/config-rebind-operation.v1.schema.json', import.meta.url), 'utf8'),
  );

  const sourceCorrectionSchemaValue: unknown = JSON.parse(
    readFileSync(
      new URL('../../schemas/runtime-config-source-correction-repair.v1.schema.json', import.meta.url),
      'utf8',
    ),
  );

  if (!(isPlainRecord(operationSchemaValue) && isPlainRecord(sourceCorrectionSchemaValue)))
    throw new Error(REBIND_SCHEMAS_MUST_BE_JSON_OBJECTS);

  return { operationSchema: operationSchemaValue, sourceCorrectionSchema: sourceCorrectionSchemaValue };
}

/** One stored base64 custody payload: the decoded bytes plus their parsed JSON value. */
export interface StoredBase64Parse {
  readonly bytes: Buffer;
  readonly value: unknown;
}

/**
 * Parse one stored base64 custody payload exactly as the legacy chain did:
 * non-empty string within the base64 length bound, exact base64 round-trip
 * within the byte cap, fatal canonical UTF-8 decode, and JSON parse, throwing
 * the same label-parameterised message on each rejection. The parsed value
 * stays unknown because no owner schema owns the shape at this site; the
 * caller's evidence predicates narrow it after both parses.
 */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the stored payload arrives from custody receipts as unvalidated data; the guard chain below validates it before the parsed value leaves this parser.
export function parseStoredBase64(value: unknown, label: string, maximumBytes: number): StoredBase64Parse {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the string form check is part of the legacy guard chain for the unparsed stored payload.
  if (!(typeof value === 'string' && value.length > 0 && value.length <= Math.ceil((maximumBytes * 4) / 3) + 4))
    throw new Error(`vida runtime-config rebind: ${label} base64 invalid`);

  const bytes = Buffer.from(value, 'base64');

  if (!(bytes.length <= maximumBytes && bytes.toString('base64') === value))
    throw new Error(`vida runtime-config rebind: ${label} base64 invalid`);

  let text: string;

  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`vida runtime-config rebind: ${label} is not valid UTF-8`);
  }

  if (!Buffer.from(text, 'utf8').equals(bytes))
    throw new Error(`vida runtime-config rebind: ${label} UTF-8 bytes are not canonical`);

  try {
    const parsed: unknown = JSON.parse(text);

    return { bytes, value: parsed };
  } catch {
    throw new Error(`vida runtime-config rebind: ${label} is not JSON`);
  }
}

/**
 * Typed boundary for the known-terminal-synthesis session-bridge readers
 * consumed by bin/runtime-config-rebind.ts (anti-slop campaign B-E4d).
 *
 * Guard-semantics extraction (B-E4d): the body custody reader chained a
 * fatal UTF-8 decode, a JSON parse and the owned session-bridge observation
 * parser, collapsing every failure into the single rejection
 * `known terminal synthesis body custody is not valid JSON`; the observation
 * shape is owned by the session-bridge contract schema, so the owner parser
 * is reused and no new schema is authored. The summary reader JSON-parsed
 * the observation summary when it had string form and otherwise applied the
 * legacy null default, leaving parse failures uncaught for the pending/
 * unknown caller to format; no owner schema owns the summary shape at this
 * site - the caller's evidence predicate and combined guard narrow it after
 * the parse - so the guards stay in code exactly as the legacy chain wrote
 * them. Both readers keep their acceptance sets and rejection messages
 * byte-exact, including the evaluation order body -> stored input -> stored
 * report -> summary at the migrated call site.
 */

/** The fixed rejection for any known-terminal-synthesis body custody failure. */
const TERMINAL_SYNTHESIS_BODY_CUSTODY_INVALID =
  'vida runtime-config rebind: known terminal synthesis body custody is not valid JSON';

/**
 * Parse one known-terminal-synthesis body custody payload exactly as the
 * legacy chain did: fatal UTF-8 decode, JSON parse and the owned session-
 * bridge observation parser, mapping every failure to the single fixed
 * rejection. The typed owner observation mirrors the owner schema; the
 * session-bridge contract keeps single ownership of the shape.
 */
export function parseTerminalSynthesisBodyCustody(bodyBytes: Buffer): SessionBridgeObservation {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bodyBytes);
    const value: unknown = JSON.parse(text);

    return parseSessionBridgeObservation(value);
  } catch {
    throw new Error(TERMINAL_SYNTHESIS_BODY_CUSTODY_INVALID);
  }
}

/** One parsed terminal synthesis summary payload: the observation summary JSON value. */
export interface TerminalSynthesisSummaryParse {
  readonly value: unknown;
}

/**
 * Parse the known-terminal-synthesis observation summary exactly as the
 * legacy chain did: the summary is JSON-parsed when it has string form and
 * the legacy null default applies otherwise. Parse failures propagate
 * unchanged - the legacy site had no local catch and the pending/unknown
 * caller formats them. The parsed value stays unknown because no owner
 * schema owns the summary shape at this site; the caller's evidence
 * predicate and combined guard narrow it after the parse.
 */
export function parseTerminalSynthesisSummary(observation: SessionBridgeObservation): TerminalSynthesisSummaryParse {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the string form check is part of the legacy guard chain for the observation summary.
  if (typeof observation.summary !== 'string') return { value: null };

  const value: unknown = JSON.parse(observation.summary);

  return { value };
}

/**
 * Typed boundaries for the remaining bin/runtime-config-rebind.ts reader
 * cluster (anti-slop campaign B-E4e): the known-terminal-synthesis denial
 * payload, the active runtime selector, the source workspace/package
 * identity pair and the frozen operation binding.
 *
 * Guard-semantics extraction (B-E4e): the denial reader chained a JSON
 * parse mapped to one fixed rejection, a plain-record gate and the
 * provenance field comparison, each keeping its own byte-exact legacy
 * message; the VidaAgentRunResult/v1 shape has no owner schema at this
 * site and the comparison values are caller data, so the guards stay in
 * code exactly as the legacy chain wrote them (B-E4c precedent). The
 * selector reader gated the exact own-key set with the legacy Object.keys
 * semantics, then the field shapes, then the caller-supplied configured
 * path; the shape has no owner schema, so the mirror schema
 * active-runtime-selector.v1 is authored from the legacy guards and the
 * exact-key gate plus the parameterised config_path comparison stay in
 * code. The source identity pair JSON-parsed both documents with failures
 * propagating unchanged, then gated both plain records, the workspace
 * private/workspaces fields and the package name field, then the
 * caller-supplied bundle membership; neither package.json identity shape
 * has an owner schema, so the two mirror schemas are authored from the
 * legacy guards and the membership check stays in code. The frozen
 * operation reader JSON-parsed the bytes, validated the delivery-or-normal
 * owner shape through the caller's compiled validators, checked the schema
 * literal and the operation identity, repository root and plan digest
 * binding, and mapped every failure to the single legacy message; the
 * owner schemas are reused through the injected validators and the digest
 * stays the caller's, so the binding chain is orchestrated here with the
 * injected dependencies and the caller-supplied binding values.
 *
 * Rejection messages reproduce the legacy guard messages exactly, with the
 * same `vida runtime-config rebind:` prefix the legacy `requireRebind`
 * helper added, so accept/reject behavior is byte-identical.
 */

/** The provenance fields the known-terminal-synthesis denial is compared against. */
export interface TerminalSynthesisDenialProvenance {
  readonly denial_status: unknown;
  readonly denial_code: unknown;
  readonly denial_message: unknown;
}

/** One parsed known-terminal-synthesis denial payload. */
export interface TerminalSynthesisDenial {
  readonly schema: 'VidaAgentRunResult/v1';
  readonly status: unknown;
  readonly code: unknown;
  readonly message: unknown;
}

/**
 * Parse one known-terminal-synthesis denial payload exactly as the legacy
 * chain did: the JSON parse failure mapped to the fixed not-JSON rejection,
 * the plain-record gate and the provenance field comparison, each keeping
 * its byte-exact legacy message and order. The accepted payload is
 * reconstructed with the typed schema literal the comparison established.
 */
export function parseTerminalSynthesisDenial(
  stderr: string,
  provenance: TerminalSynthesisDenialProvenance,
): TerminalSynthesisDenial {
  let denial: unknown;

  try {
    denial = JSON.parse(stderr);
  } catch {
    throw new Error('vida runtime-config rebind: known terminal synthesis denial is not JSON');
  }

  if (!isPlainRecord(denial))
    throw new Error('vida runtime-config rebind: known terminal synthesis denial shape is invalid');

  if (
    !(
      denial.schema === 'VidaAgentRunResult/v1' &&
      denial.status === provenance.denial_status &&
      denial.code === provenance.denial_code &&
      denial.message === provenance.denial_message
    )
  )
    throw new Error('vida runtime-config rebind: known terminal synthesis denial provenance differs');

  return { schema: 'VidaAgentRunResult/v1', status: denial.status, code: denial.code, message: denial.message };
}

/** Field-shape mirror of `schemas/active-runtime-selector.v1.schema.json`. */
export interface ActiveRuntimeSelectorBinding {
  readonly schema: 'ActiveRuntimeSelector/v1';
  readonly generation: string;
  readonly bundle_root: 'vida-agent';
  readonly runtime: 'vida-agent';
  readonly config_path: string;
  readonly payload_manifest_sha256: string;
}

const SELECTED_BUNDLE_IDENTITY_INVALID = 'vida runtime-config rebind: selected bundle identity invalid';

const ACTIVE_RUNTIME_SELECTOR_KEYS = [
  'schema',
  'generation',
  'bundle_root',
  'runtime',
  'config_path',
  'payload_manifest_sha256',
] as const;

const ACTIVE_RUNTIME_SELECTOR_KEY_SET = [...ACTIVE_RUNTIME_SELECTOR_KEYS].sort().join('|');

let validateActiveRuntimeSelector: ValidateFunction<ActiveRuntimeSelectorBinding> | undefined;

function compileActiveRuntimeSelectorValidator(): ValidateFunction<ActiveRuntimeSelectorBinding> {
  validateActiveRuntimeSelector ??= new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  }).compile<ActiveRuntimeSelectorBinding>(
    /** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (activeRuntimeSelectorSchema),
  );

  return validateActiveRuntimeSelector;
}

/**
 * Parse and validate one active runtime selector exactly as the legacy
 * guard chain did: the exact own-key set with the legacy Object.keys
 * semantics, then the mirrored field shapes, then the caller-supplied
 * configured path comparison, throwing the single legacy message on any
 * rejection. The compiled mirror schema is memoized after first use. The
 * config_path comparison stays in code because the expected path is
 * caller-supplied.
 */
export function parseActiveRuntimeSelector(text: string, expectedConfigPath: string): ActiveRuntimeSelectorBinding {
  const value: unknown = JSON.parse(text);

  if (!isPlainRecord(value) || Object.keys(value).sort().join('|') !== ACTIVE_RUNTIME_SELECTOR_KEY_SET)
    throw new Error(SELECTED_BUNDLE_IDENTITY_INVALID);

  if (!compileActiveRuntimeSelectorValidator()(value)) throw new Error(SELECTED_BUNDLE_IDENTITY_INVALID);

  if (value.config_path !== expectedConfigPath) throw new Error(SELECTED_BUNDLE_IDENTITY_INVALID);

  return {
    schema: value.schema,
    generation: value.generation,
    bundle_root: value.bundle_root,
    runtime: value.runtime,
    config_path: value.config_path,
    payload_manifest_sha256: value.payload_manifest_sha256,
  };
}

const SOURCE_PACKAGE_IDENTITY_DIFFERS = 'vida runtime-config rebind: Source workspace or package identity differs';

/** Field-shape mirror of `schemas/source-workspace-identity.v1.schema.json`. */
interface SourceWorkspaceIdentity {
  readonly private: true;
  readonly workspaces: readonly unknown[];
}

/** Field-shape mirror of `schemas/source-package-identity.v1.schema.json`. */
interface SourcePackageIdentity {
  readonly name: 'vida-agent';
}

let validateSourceWorkspaceIdentity: ValidateFunction<SourceWorkspaceIdentity> | undefined;
let validateSourcePackageIdentity: ValidateFunction<SourcePackageIdentity> | undefined;

function compileSourceWorkspaceIdentityValidator(): ValidateFunction<SourceWorkspaceIdentity> {
  validateSourceWorkspaceIdentity ??= new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  }).compile<SourceWorkspaceIdentity>(
    /** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (sourceWorkspaceIdentitySchema),
  );

  return validateSourceWorkspaceIdentity;
}

function compileSourcePackageIdentityValidator(): ValidateFunction<SourcePackageIdentity> {
  validateSourcePackageIdentity ??= new Ajv2020({
    strict: true,
    allErrors: true,
    ownProperties: true,
  }).compile<SourcePackageIdentity>(
    /** @type {import('ajv/dist/2020.js').AnySchemaObject} */ (sourcePackageIdentitySchema),
  );

  return validateSourcePackageIdentity;
}

/**
 * Parse and validate the source workspace/package identity pair exactly as
 * the legacy chain did: both documents JSON-parse with failures propagating
 * unchanged (the legacy site had no local catch), then both plain-record
 * gates, then the mirrored workspace and package field shapes, then the
 * caller-supplied bundle membership check, throwing the single legacy
 * message on any rejection. The membership check stays in code because the
 * bundle is caller-supplied.
 */
export function parseSourcePackageIdentity(workspaceText: string, manifestText: string, bundle: string): void {
  const workspaceValue: unknown = JSON.parse(workspaceText);
  const manifestValue: unknown = JSON.parse(manifestText);

  if (!isPlainRecord(workspaceValue) || !isPlainRecord(manifestValue)) throw new Error(SOURCE_PACKAGE_IDENTITY_DIFFERS);

  if (!compileSourceWorkspaceIdentityValidator()(workspaceValue)) throw new Error(SOURCE_PACKAGE_IDENTITY_DIFFERS);

  if (!compileSourcePackageIdentityValidator()(manifestValue)) throw new Error(SOURCE_PACKAGE_IDENTITY_DIFFERS);

  if (!workspaceValue.workspaces.includes(bundle)) throw new Error(SOURCE_PACKAGE_IDENTITY_DIFFERS);
}

/** One frozen operation binding: the owner operation shape the binding chain validated. */
export interface FrozenRebindOperationBinding {
  readonly schema: 'ConfigRebindOperation/v1' | 'SourceDeliveryConfigRebindOperation/v1';
  readonly revision: number;
  readonly phase: 'planned' | 'fenced' | 'applied' | 'abandoned_no_effect';
  readonly maintenance_released: boolean;
  readonly plan_digest: string;
  readonly plan: FrozenRebindOperationPlanFields;
}

/** The plan fields of the frozen operation binding mirror. */
interface FrozenRebindOperationPlanFields {
  readonly operation_id: string;
  readonly actor: string;
  readonly instruction_ref: string;
  readonly created_at: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly workspace_id: string;
  readonly baseline_yaml: string;
  readonly target_yaml: string;
  readonly baseline_receipt: string;
  readonly old_config_digest: string;
  readonly target_config_digest: string;
  readonly initialization_schema_digest: string;
  readonly selector_digest: string;
  readonly bundle_digest: string;
  readonly state_digest: string;
  readonly repository_root: string;
  readonly token: string;
}

const FROZEN_OPERATION_INVALID_OR_FOREIGN = 'vida runtime-config rebind: frozen operation invalid or foreign';

/**
 * Parse and validate one frozen operation binding exactly as the legacy
 * chain did: the JSON parse failure propagating unchanged (the legacy site
 * had no local catch), then the delivery-or-normal owner shape validation
 * through the caller's compiled validators, then the schema literal and the
 * operation identity, repository root and plan digest binding, throwing the
 * single legacy message on any rejection. The owner schemas are reused
 * through the injected validators and the digest stays the caller's; the
 * binding values are caller data and stay parameters. The mirror type is
 * pinned by the caller's return-site assignment to its own operation views.
 */
export function parseFrozenOperationBinding(
  text: string,
  id: string,
  root: string,
  delivery: boolean,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary injection: the predicate receives the boundary-parsed value; the injected validator validates the owner operation shape before any field read.
  isDeliveryOperation: (value: unknown) => boolean,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary injection: the predicate receives the boundary-parsed value; the injected validator validates the owner operation shape before any field read.
  validateNormalOperation: (value: unknown) => boolean,
  digestOf: (operation: { readonly schema: string; readonly plan: unknown }) => string,
): FrozenRebindOperationBinding {
  const value: unknown = JSON.parse(text);
  const ownerOperationValid = delivery ? isDeliveryOperation(value) : validateNormalOperation(value);

  if (!ownerOperationValid) throw new Error(FROZEN_OPERATION_INVALID_OR_FOREIGN);

  // SAFETY: the injected validator established the owner operation shape; the binding fields below read from the validated value.
  const operation = value as FrozenRebindOperationBinding;

  if (!delivery && operation.schema !== 'ConfigRebindOperation/v1')
    throw new Error(FROZEN_OPERATION_INVALID_OR_FOREIGN);

  if (operation.plan.operation_id !== id) throw new Error(FROZEN_OPERATION_INVALID_OR_FOREIGN);

  if (operation.plan.repository_root !== root) throw new Error(FROZEN_OPERATION_INVALID_OR_FOREIGN);

  if (operation.plan_digest !== digestOf(operation)) throw new Error(FROZEN_OPERATION_INVALID_OR_FOREIGN);

  return operation;
}

/**
 * Typed boundaries for the historical engine snapshot and issued-native
 * outcome engine snapshot readers consumed by bin/runtime-config-rebind.ts
 * (anti-slop campaign B-E4f).
 *
 * Guard-semantics extraction (B-E4f): both readers queried the
 * mastra_workflow_snapshot table for one run and gated the single row with a
 * compound guard - row count, plain record, and the reader's field shapes -
 * before extracting the snapshot text, re-checking its string form with the
 * legacy second message, and JSON-parsing it. Neither the row shape nor the
 * snapshot shape has an owner schema at these sites: the row is query-
 * dependent SQLite data whose extra columns the legacy guards never gated,
 * and the snapshot shape is narrowed by the downstream run-snapshot
 * assertions, which keep their own messages - so the guards stay in code
 * exactly as the legacy chains wrote them (B-E4c/B-E4e precedent) and the
 * parsed value stays unknown for those assertions. The compound guards keep
 * their single fixed rejection messages and their conjunct order, the
 * redundant-after-guard malformed text checks stay verbatim with their
 * distinct messages (B-E4b precedent for documented redundancy), and the
 * JSON parse failures propagate unchanged because the legacy parseJsonUnknown
 * had no local catch. The row stays a generic record view because the
 * downstream assertion functions consume it as Record<string, unknown>.
 */

/** One historical engine snapshot parse: the validated engine row plus its parsed snapshot value. */
export interface HistoricalEngineSnapshotParse {
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- row record view: the compound guard validated the record form and field shapes; the downstream run-input assertions narrow the field semantics.
  readonly row: Record<string, unknown>;
  readonly snapshot: unknown;
}

/**
 * Parse the historical original engine snapshot exactly as the legacy chain
 * did: the row-count guard, plain-record gate and field-shape checks as one
 * compound rejection in the legacy conjunct order, then the legacy malformed
 * text check, then the JSON parse with failures propagating unchanged.
 */
export function parseHistoricalEngineSnapshot(rows: readonly unknown[]): HistoricalEngineSnapshotParse {
  const rowValue = rows[0];

  if (
    !(
      rows.length === 1 &&
      isPlainRecord(rowValue) &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the snapshot text form check is part of the legacy compound guard for the unparsed engine row.
      typeof rowValue.snapshot === 'string' &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the workflow name form check is part of the legacy compound guard for the unparsed engine row.
      typeof rowValue.workflow_name === 'string'
    )
  )
    throw new Error('vida runtime-config rebind: historical original engine missing or ambiguous');

  const snapshotText = rowValue.snapshot;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the legacy guard chain's second malformed text message, preserved verbatim although the compound guard above already proved the string form.
  if (typeof snapshotText !== 'string')
    throw new Error('vida runtime-config rebind: historical engine snapshot text is malformed');

  const snapshot: unknown = JSON.parse(snapshotText);

  return { row: rowValue, snapshot };
}

/** One issued-native outcome engine snapshot parse: the validated engine row plus its parsed snapshot value. */
export interface IssuedNativeOutcomeSnapshotParse {
  // oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- row record view: the compound guard validated the record form and field shapes; the downstream run-authority assertions narrow the field semantics.
  readonly row: Record<string, unknown>;
  readonly snapshot: unknown;
}

/**
 * Parse the issued-native outcome engine snapshot exactly as the legacy
 * chain did: the row-count guard, plain-record gate and field-shape checks
 * (this reader additionally gates the run id) as one compound rejection in
 * the legacy conjunct order, then the legacy malformed text check, then the
 * JSON parse with failures propagating unchanged.
 */
export function parseIssuedNativeOutcomeSnapshot(rows: readonly unknown[]): IssuedNativeOutcomeSnapshotParse {
  const rowValue = rows[0];

  if (
    !(
      rows.length === 1 &&
      isPlainRecord(rowValue) &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the workflow name form check is part of the legacy compound guard for the unparsed engine row.
      typeof rowValue.workflow_name === 'string' &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the run id form check is part of the legacy compound guard for the unparsed engine row.
      typeof rowValue.run_id === 'string' &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the snapshot text form check is part of the legacy compound guard for the unparsed engine row.
      typeof rowValue.snapshot === 'string'
    )
  )
    throw new Error(
      'vida runtime-config rebind: issued native outcome is pending/unknown: original snapshot missing or ambiguous',
    );

  const snapshotText = rowValue.snapshot;

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the legacy guard chain's second malformed text message, preserved verbatim although the compound guard above already proved the string form.
  if (typeof snapshotText !== 'string')
    throw new Error('vida runtime-config rebind: issued engine snapshot text is malformed');

  const snapshot: unknown = JSON.parse(snapshotText);

  return { row: rowValue, snapshot };
}

/**
 * Typed boundaries for the final parseJsonUnknown consumers in
 * bin/runtime-config-rebind.ts: the native self-attestation package manifest
 * and the three source-correction artifact readers (anti-slop campaign
 * B-E4g).
 *
 * Guard-semantics extraction (B-E4g): the native manifest reader JSON-parsed
 * the installed runtime's package.json with failures propagating unchanged
 * (the legacy site had no local catch), then gated the plain-record form and
 * the name/version string fields as one compound rejection; the shape has no
 * owner schema at this site - the installed package manifest is not
 * schema-owned and the adjacent source-package identity schema owns a
 * different shape and message - so the guards stay in code exactly as the
 * legacy chain wrote them (B-E4c/B-E4f precedent) and the binding narrows to
 * the two string fields the caller reads. The source-correction repair
 * reader JSON-parsed the repair bytes with every failure mapped to the single
 * fixed rejection; the owner schema validation stays in the caller's artifact
 * chain (schema, digest, identity, snapshot and manifest identity), which
 * keeps its own byte-exact messages and is not part of the parseJsonUnknown
 * consumption, so the boundary parser owns only the parse and the mapped
 * rejection and the parsed value stays unknown for that chain (B-E4d/B-E4f
 * precedent). The retained source custody beforeimage reader chained a fatal
 * UTF-8 decode and a JSON parse into the single rejection `retained source
 * custody is not bounded UTF-8 JSON`, then gated the exact own-key set with
 * the legacy Object.keys semantics plus the base64 string field as the
 * single rejection `retained source custody omitted original delivery
 * bytes`; the custody record shape has no owner schema at this site - the
 * writer lives outside the schema inventory and the downstream
 * source-beforeimage snapshot assertions re-gate the record with their own
 * messages - so the guards stay in code and the binding narrows to the
 * base64 field the caller reads. The retained original delivery operation
 * reader JSON-parsed the operation bytes with failures mapped to `retained
 * original delivery operation is not JSON`, then validated the delivery
 * shape through the caller's injected predicate (its compiled delivery
 * validator plus the plain-record and schema-literal checks) as `delivery
 * operation schema invalid`; the owner schema is reused through the injected
 * validator (B-E4e precedent) and the close-operation binding comparison
 * stays in the caller because it binds caller data (request identity,
 * digests and phases) with its own byte-exact message.
 *
 * Rejection messages reproduce the legacy guard messages exactly, with the
 * same `vida runtime-config rebind:` prefix the legacy `requireRebind`
 * helper added, so accept/reject behavior is byte-identical. After these
 * migrations no parseJsonUnknown consumer remains in bin/runtime-config-
 * rebind.ts and the local parseJsonUnknown, isPackageManifest and
 * assertDeliveryRebindOperation guards are contract-deleted.
 */

/** The fixed rejection for the native package manifest guard. */
const NATIVE_PACKAGE_MANIFEST_MALFORMED = 'vida runtime-config rebind: native package manifest is malformed';

/** The native package manifest binding: the two string fields the caller reads. */
export interface NativePackageManifestBinding {
  readonly name: string;
  readonly version: string;
}

/**
 * Parse the installed runtime's package manifest exactly as the legacy chain
 * did: the JSON parse failure propagating unchanged (the legacy site had no
 * local catch), then the plain-record gate and the name/version string field
 * checks as one compound rejection through the shape predicate. The caller
 * reads only the two string fields, so the binding narrows to them; the
 * record-form check is redundant after isPlainRecord for parsed JSON, which
 * proves all three (B-E4b precedent).
 */
function isNativePackageManifest(value: unknown): value is NativePackageManifestBinding {
  return (
    isPlainRecord(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the name form check is part of the legacy guard for the unparsed package manifest.
    typeof value.name === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the version form check is part of the legacy guard for the unparsed package manifest.
    typeof value.version === 'string'
  );
}

export function parseNativePackageManifest(text: string): NativePackageManifestBinding {
  const value: unknown = JSON.parse(text);

  if (!isNativePackageManifest(value)) throw new Error(NATIVE_PACKAGE_MANIFEST_MALFORMED);

  return value;
}

/** One parsed source correction repair JSON value. */
export interface SourceCorrectionRepairJsonParse {
  readonly value: unknown;
}

/**
 * Parse one source correction repair payload exactly as the legacy chain
 * did: the JSON parse mapped to the single fixed rejection. The owner schema
 * validation stays in the caller's artifact chain (schema, digest, identity,
 * snapshot and manifest identity), which keeps its own byte-exact messages
 * and is not part of the parseJsonUnknown consumption, so the parsed value
 * stays unknown for that chain.
 */
export function parseSourceCorrectionRepairJson(bytes: Buffer): SourceCorrectionRepairJsonParse {
  let value: unknown;

  try {
    value = JSON.parse(bytes.toString('utf8'));
  } catch {
    throw new Error('vida runtime-config rebind: source correction repair is not valid JSON');
  }

  return { value };
}

/** The fixed rejections for the retained source custody beforeimage guards. */
const RETAINED_SOURCE_CUSTODY_NOT_BOUNDED_UTF8_JSON =
  'vida runtime-config rebind: retained source custody is not bounded UTF-8 JSON';

const RETAINED_SOURCE_CUSTODY_OMITTED_ORIGINAL_DELIVERY_BYTES =
  'vida runtime-config rebind: retained source custody omitted original delivery bytes';

const RETAINED_SOURCE_CUSTODY_BEFOREIMAGE_KEYS = [
  'purpose',
  'operation_id',
  'operation_ref',
  'operation_bytes_base64',
  'source',
  'beforeimages',
  'recorded_at',
  'effects_issued',
] as const;

const RETAINED_SOURCE_CUSTODY_BEFOREIMAGE_KEY_SET = [...RETAINED_SOURCE_CUSTODY_BEFOREIMAGE_KEYS].sort().join('|');

/**
 * The retained source custody beforeimage binding: the base64 operation
 * bytes field the caller reads. The record keeps the remaining own keys of
 * the guarded exact-key set; the downstream source-beforeimage snapshot
 * assertions re-gate the full record in the caller.
 */
export interface RetainedSourceCustodyBeforeimageBinding {
  readonly operation_bytes_base64: string;
}

/**
 * Parse one retained source custody beforeimage exactly as the legacy chain
 * did: the fatal UTF-8 decode and the JSON parse mapped to the single fixed
 * rejection, then the exact own-key gate with the legacy Object.keys
 * semantics and the base64 string field as the single fixed rejection through
 * the shape predicate. The exact-key gate stays in code because the legacy
 * gate compared the sorted own-key set, and the custody record shape has no
 * owner schema at this site; the record-form checks are redundant after
 * isPlainRecord for parsed JSON, which proves all three (B-E4b precedent).
 */
function isRetainedCustodyBeforeimage(value: unknown): value is RetainedSourceCustodyBeforeimageBinding {
  return (
    isPlainRecord(value) &&
    Object.keys(value).sort().join('|') === RETAINED_SOURCE_CUSTODY_BEFOREIMAGE_KEY_SET &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the base64 field form check is part of the legacy guard for the unparsed custody record.
    typeof value.operation_bytes_base64 === 'string'
  );
}

export function parseRetainedSourceCustodyBeforeimage(
  beforeimageBytes: Buffer,
): RetainedSourceCustodyBeforeimageBinding {
  let value: unknown;

  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(beforeimageBytes));
  } catch {
    throw new Error(RETAINED_SOURCE_CUSTODY_NOT_BOUNDED_UTF8_JSON);
  }

  if (!isRetainedCustodyBeforeimage(value)) throw new Error(RETAINED_SOURCE_CUSTODY_OMITTED_ORIGINAL_DELIVERY_BYTES);

  return value;
}

/** The retained original delivery operation binding: the owner delivery operation shape the caller compares. */
export interface RetainedOriginalDeliveryOperationBinding {
  readonly schema: 'SourceDeliveryConfigRebindOperation/v1';
  readonly revision: number;
  readonly phase: 'planned' | 'fenced' | 'applied' | 'abandoned_no_effect';
  readonly maintenance_released: boolean;
  readonly plan_digest: string;
  readonly plan: RetainedOriginalDeliveryOperationPlanBinding;
}

/** The plan fields of the retained original delivery operation binding mirror. */
interface RetainedOriginalDeliveryOperationPlanBinding {
  readonly operation_id: string;
  readonly actor: string;
  readonly instruction_ref: string;
  readonly created_at: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly workspace_id: string;
  readonly baseline_yaml: string;
  readonly target_yaml: string;
  readonly baseline_receipt: string;
  readonly old_config_digest: string;
  readonly target_config_digest: string;
  readonly initialization_schema_digest: string;
  readonly selector_digest: string;
  readonly bundle_digest: string;
  readonly state_digest: string;
  readonly repository_root: string;
  readonly token: string;
}

/**
 * Parse one retained original delivery operation exactly as the legacy chain
 * did: the JSON parse failure mapped to the fixed not-JSON rejection, then
 * the delivery-shape validation through the caller's injected predicate and
 * the schema literal as the fixed schema-invalid rejection. The owner schema
 * is reused through the injected validator - the caller's compiled delivery
 * validator plus its plain-record and schema-literal checks - and the close-
 * operation binding comparison stays in the caller because it binds caller
 * data with its own byte-exact message. The mirror type is pinned by the
 * caller's return-site assignment to its own operation view.
 */
export function parseRetainedOriginalDeliveryOperation(
  operationBytes: Buffer,
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary injection: the predicate receives the boundary-parsed value; the injected validator validates the owner operation shape before any field read.
  isDeliveryOperation: (value: unknown) => boolean,
): RetainedOriginalDeliveryOperationBinding {
  let value: unknown;

  try {
    value = JSON.parse(operationBytes.toString('utf8'));
  } catch {
    throw new Error('vida runtime-config rebind: retained original delivery operation is not JSON');
  }

  if (!isDeliveryOperation(value)) throw new Error('vida runtime-config rebind: delivery operation schema invalid');

  // SAFETY: the injected validator established the owner delivery operation shape; the binding fields below read from the validated value.
  return value as RetainedOriginalDeliveryOperationBinding;
}

// The legacy host-state requireState and this module's requireRebindBoundaryState
// are the same check (throw the HostStateError under the given message); the
// byte-exact migration keeps the legacy error class and message.
function requireRebindBoundaryState(condition: boolean, message: string): asserts condition {
  if (!condition) throw new HostStateError(message);
}

// Verbatim local copy of the host-state sameJson comparison helper (B-E18m):
// the identical canonical-encoding comparison with the same default encoder
// the host-state binding gate relied on. host-state keeps its helper for its
// remaining callers.
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- verbatim mirror of the host-state sameJson comparison helper: the canonical encoders and operands are unknown by design at this boundary (B-E18ah byte-exact scope).
function sameJson(left: unknown, right: unknown, encode = canonicalJson): boolean {
  return encode(left) === encode(right);
}

/**
 * B-E18ah verbatim migration of the configured-frontier repair current
 * configuration/project gate of host-state #configuredFrontierRepairBinding:
 * the requireState conjunction runtimeConfigDigest(config) ===
 * receipt.request.targetConfigDigest && project.integrations_digest ===
 * identity.integrations_digest && sameJson(project.project_ids,
 * identity.project_ids) moved verbatim in legacy operand order under the
 * legacy message 'configured-frontier repair current configuration or
 * project differs', thrown as the same HostStateError. The runtime config
 * digest comparison, the project integrations digest comparison and the
 * project ids canonical comparison stay inside the gate condition so the
 * evaluation order and short-circuit behavior are unchanged; the loaded
 * runtime config, the request target config digest, the loaded project
 * context's integrations digest and project ids and the request identity's
 * integrations digest and project ids are passed in as explicit parameters.
 * The caller keeps the loadProjectSetContext derivation and the returned
 * binding assembly at their original positions. This gate is the
 * runtime-config/project-binding residual of the B-E18af inventory: it is
 * not part of the intake family, reads no intake bytes and performs no
 * parse. Consumer count: one call site.
 */
export function assertConfiguredFrontierRepairCurrentConfigurationOrProject(
  config: AgentRuntimeConfig,
  targetConfigDigest: string,
  projectIntegrationsDigest: string,
  projectIds: readonly string[],
  identityIntegrationsDigest: string,
  identityProjectIds: readonly string[],
): void {
  requireRebindBoundaryState(
    runtimeConfigDigest(config) === targetConfigDigest &&
      projectIntegrationsDigest === identityIntegrationsDigest &&
      sameJson(projectIds, identityProjectIds),
    'configured-frontier repair current configuration or project differs',
  );
}

/**
 * Legacy bin inline historical terminal capture identity guards verbatim,
 * extracted from the bin/runtime-config-rebind.ts guard cluster in the
 * anti-slop campaign B-E20bl (runtime-config-rebind family 1): the
 * work-identity gate, the state-version gate, the historical capture
 * identity and versions conjunctions, the terminal capture request guard
 * and the canonical historical provenance reference guard, in legacy
 * declaration order. The guards are pure validation and throw no messages
 * (no requireRebind throw sits in the cluster), so no message text is
 * carried. The guards reuse the module single owner isPlainRecord
 * (public-ingress) and the host-state owner types WorkIdentity and
 * StateVersion; RebindWorkIdentity and RebindStateVersion are the legacy
 * bin aliases of those owner types, kept under their legacy names so the
 * migrated signatures stay byte-exact. The bin consumers (the custody
 * receipt guard and the synthesis provenance validation) import the two
 * exported guards single-owner; the four helpers stay private to this
 * module. bin/runtime-config-rebind.ts keeps its own RebindWorkIdentity
 * alias for its remaining consumers.
 *
 * Schema decision: schemas/ carries no HistoricalTerminalSynthesisCapture
 * schema and the guards stamp the schema label in code only, so the guards
 * stay code-only per the B-E9/B-E4g precedent and no mirror schema is
 * authored.
 */

type RebindWorkIdentity = WorkIdentity;

type RebindStateVersion = StateVersion;

/** The legacy bin terminal capture request contract verbatim: the capture schema label, the identity and version bindings and the provenance body. */
export type RebindHistoricalTerminalCaptureRequest = {
  schema: 'HistoricalTerminalSynthesisCapture/v1';
  identity: RebindWorkIdentity;
  attempt: number;
  action_id: string;
  issue_id: string;
  native_session_handle: string;
  user_request_pointer: string;
  request_intent: 'next_work' | 'linked_correction';
  expected_work: RebindStateVersion;
  expected_ledger: RebindStateVersion;
  expected_journal: RebindStateVersion;
  expected_maintenance_generation: number;
  body_base64: string;
  provenance: unknown;
};

/** The legacy bin work-identity gate verbatim: the plain record gate, then the repository string, the project id array and the integrations digest string in legacy order. */
function isWorkIdentity(value: unknown): value is RebindWorkIdentity {
  return (
    isPlainRecord(value) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the repository id form check is part of the legacy work-identity guard chain for the unparsed capture record.
    typeof value.repository_id === 'string' &&
    Array.isArray(value.project_ids) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the project id form check is part of the legacy work-identity guard chain for the unparsed capture record.
    value.project_ids.every((projectId) => typeof projectId === 'string') &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the integrations digest form check is part of the legacy work-identity guard chain for the unparsed capture record.
    typeof value.integrations_digest === 'string'
  );
}

/** The legacy bin state-version gate verbatim: the exact two-key record, then the revision number and the digest string in legacy order. */
function isStateVersion(value: unknown): value is RebindStateVersion {
  return (
    isPlainRecord(value) &&
    Object.keys(value).length === 2 &&
    Number.isSafeInteger(value.revision) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the digest form check is part of the legacy state-version guard chain for the unparsed capture record.
    typeof value.digest === 'string' &&
    /^[a-f0-9]{64}$/.test(value.digest)
  );
}

/** The legacy bin historical capture identity conjunction verbatim: the work-identity gate, the attempt number, the five reference strings and the request intent in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry: the legacy conjunction receives the capture record as an unvalidated dictionary; the identity gate validates the record before typed field use.
function hasHistoricalCaptureIdentity(value: Record<string, unknown>) {
  return (
    isWorkIdentity(value.identity) &&
    Number.isSafeInteger(value.attempt) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the action id form check is part of the legacy historical capture identity guard chain for the unparsed capture record.
    typeof value.action_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the issue id form check is part of the legacy historical capture identity guard chain for the unparsed capture record.
    typeof value.issue_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the native session handle form check is part of the legacy historical capture identity guard chain for the unparsed capture record.
    typeof value.native_session_handle === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the user request pointer form check is part of the legacy historical capture identity guard chain for the unparsed capture record.
    typeof value.user_request_pointer === 'string' &&
    (value.request_intent === 'next_work' || value.request_intent === 'linked_correction')
  );
}

/** The legacy bin historical capture versions conjunction verbatim: the three state-version gates, the maintenance generation number, the body base64 string and the provenance key presence in legacy order. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary entry: the legacy conjunction receives the capture record as an unvalidated dictionary; the versions gate validates the record before typed field use.
function hasHistoricalCaptureVersions(value: Record<string, unknown>) {
  return (
    isStateVersion(value.expected_work) &&
    isStateVersion(value.expected_ledger) &&
    isStateVersion(value.expected_journal) &&
    Number.isSafeInteger(value.expected_maintenance_generation) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the body base64 form check is part of the legacy historical capture versions guard chain for the unparsed capture record.
    typeof value.body_base64 === 'string' &&
    Object.hasOwn(value, 'provenance')
  );
}

/** The legacy bin terminal capture request guard verbatim: the plain record gate, the schema label, then the identity and versions conjunctions in legacy order. */
export function isHistoricalTerminalCaptureRequest(value: unknown): value is RebindHistoricalTerminalCaptureRequest {
  return (
    isPlainRecord(value) &&
    value.schema === 'HistoricalTerminalSynthesisCapture/v1' &&
    hasHistoricalCaptureIdentity(value) &&
    hasHistoricalCaptureVersions(value)
  );
}

/** The legacy bin canonical historical provenance reference guard verbatim: the bounded relative reference form with no drive, root, control or dot segments. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the provenance reference arrives as unvalidated text from the custody provenance record; the canonical-form guard validates it before callers gate on the boolean result.
export function isCanonicalHistoricalProvenanceReference(value: unknown): boolean {
  return (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the string form check is part of the legacy canonical provenance guard chain for the unparsed reference text.
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 2048 &&
    !value.includes('\\') &&
    !value.startsWith('/') &&
    !/^[A-Za-z]:/.test(value) &&
    !/\p{Cc}/u.test(value) &&
    value.split('/').every((part) => part && part !== '.' && part !== '..')
  );
}

/**
 * Legacy bin configured-context family foundations verbatim (anti-slop
 * campaign B-E20bs, runtime-config-rebind family 2 residual subset): the
 * requireRebind error channel, the sha256 digest helper with its direct
 * parameter type, the four family-2 bound constants and the
 * isConfiguredContextByteCount safe-integer byte-count guard, in legacy
 * declaration order. The requireRebind message prefix
 * 'vida runtime-config rebind: ' is preserved exactly; the guard throws the
 * legacy plain Error under that prefix with an unknown operand and is
 * distinct from this module's requireRebindBoundaryState (HostStateError,
 * boolean condition). The bin consumers (the remaining family-2
 * configured-context validators and the other bin families sharing these
 * primitives) import the moved symbols single-owner; RebindHashInput stays
 * private to this module because the moved sha helper is its only
 * consumer. The remaining family-2 validators stay bin-side in this lane:
 * their value dependencies hasExactKeys, isUnknownArray and isStringArray
 * were shared with bin families that did not move here, and moving the
 * validators would exceed the lane's symbol cap. B-E20bv subsequently
 * moved hasExactKeys and isStringArray into this module (see the block
 * below); B-E20bx subsequently moved isUnknownArray and the configured-context
 * validators into this module (see the block below); historicalConfiguredContext
 * remains bin-side.
 */

type RebindHashInput = string | NodeJS.ArrayBufferView;

/** The legacy bin error-channel helper verbatim: the truthiness gate throwing the prefixed 'vida runtime-config rebind: ' message under the legacy plain Error class. */
export const requireRebind: (valid: unknown, message: string) => asserts valid = (valid, message) => {
  if (!valid) throw new Error(`vida runtime-config rebind: ${message}`);
};

/** The legacy bin sha256 digest helper verbatim: the hex digest of the string or buffer-view bytes over the module single-owner createHash import. */
export const sha = (bytes: RebindHashInput): string => createHash('sha256').update(bytes).digest('hex');

/** The legacy bin configured-context bound constants verbatim: the entry reference cap, the per-entry file byte bound, the aggregate byte bound and the excerpt character bound, in legacy declaration order. */
export const MAX_CONFIGURED_CONTEXT_REFERENCES = 16;
export const MAX_CONFIGURED_CONTEXT_FILE_BYTES = 65536;
export const MAX_CONFIGURED_CONTEXT_TOTAL_BYTES = 262144;
export const MAX_CONFIGURED_CONTEXT_EXCERPT_CHARS = 8192;

/** The legacy bin safe-integer byte-count guard verbatim: the number form check plus the safe-integer check for the unparsed entry byte count. */
export function isConfiguredContextByteCount(value: unknown): value is number {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry byte count arrives as an unvalidated unknown from the configured-context entry chain; the number form check plus the safe-integer check establish the domain contract the bound constants above compare against.
  return typeof value === 'number' && Number.isSafeInteger(value);
}

/**
 * Legacy bin shared generic helpers verbatim (anti-slop campaign B-E20bv,
 * runtime-config-rebind shared-helper rebind): the hasExactKeys
 * exact-key-shape guard and the isStringArray string-array guard, in
 * legacy declaration order. Both were bin-local non-exported definitions
 * in bin/runtime-config-rebind.ts serving its intake validators; the bin
 * consumers import the moved symbols single-owner and keep working
 * unchanged. The remaining shared value dependencies (sortedTextValues and
 * the control-character guards) stay bin-side; B-E20bx subsequently moved
 * isUnknownArray with the configured-context validators (see the block below).
 */

/** The legacy bin exact-key-shape guard verbatim: the non-null object form check, the array exclusion and the sorted key-set equality against the caller-supplied key list, preserved byte-exact for the intake validators. */
// oxlint-disable-next-line anti-slop/no-unsafe-dictionary-type -- boundary gate for records without an owning schema: the guard narrows unknown intake values to a keyed record; each call site supplies its own expected key set.
export function hasExactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return (
    value !== null &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the object form check is part of the legacy compound guard for the unparsed intake value.
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join('|') === [...keys].sort().join('|')
  );
}

/** The legacy bin string-array guard verbatim: the array form check plus the every-element string check, preserved byte-exact for the intake validators. */
export function isStringArray(value: unknown): value is string[] {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the element string form check is the whole guard for the unparsed array value.
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/**
 * Legacy bin configured-context validators verbatim (anti-slop campaign
 * B-E20bx, runtime-config-rebind family-2 validator lane): the
 * unknown-array form guard, the expected-entry projection type and the six
 * configured-context validators, in legacy declaration order. The remaining
 * family-2 member historicalConfiguredContext stays bin-side: with the moved
 * validators included its stage-slot wrapper exceeds the lane's symbol cap,
 * and its value dependency configuredContextForStage is already bin-imported
 * from src/orchestration/configured-context.ts. The bin consumers (the
 * historicalConfiguredContext wrapper and the remaining bin families sharing
 * isUnknownArray) import the moved symbols single-owner; OriginalContextEntry
 * stays private to this module because the moved validators are its only
 * consumers. The moved signatures reference the owner types
 * AgentRuntimeConfig and ConfiguredContext directly instead of the bin-side
 * Rebind* aliases; both aliases are definitional re-exports of these same
 * owner types, so the guard semantics and rejection messages stay byte-exact.
 */

/** The legacy bin unknown-array form guard verbatim: the Array.isArray form check for the unparsed intake value, preserved byte-exact for the configured-context validators and the remaining bin families. */
export function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** The legacy bin expected-entry projection type verbatim: the stage-selected source/skill projection fields the configured-context validators compare retained entries against. */
type OriginalContextEntry = {
  readonly id: string;
  readonly kind: 'official' | 'local' | 'skill';
  readonly location: string;
  readonly title: string;
};

/** The legacy bin expected-entry projection validator verbatim: the stage lookup, the bounded source/skill selection conjunction, the unique-source projection and the sorted projection order, in legacy declaration order. */
export function expectedOriginalContextEntries(
  config: AgentRuntimeConfig,
  workflowId: string,
  stageId: string,
): OriginalContextEntry[] {
  const stage = config.workflows[workflowId]?.stages.find((candidate) => candidate.id === stageId);
  requireRebind(stage, 'original context stage is missing');

  const sourceIds = stage.context_source_ids ?? [],
    skillRefs = stage.context_skill_refs ?? [];

  requireRebind(
    isStringArray(sourceIds) &&
      isStringArray(skillRefs) &&
      sourceIds.length + skillRefs.length > 0 &&
      sourceIds.length + skillRefs.length <= MAX_CONFIGURED_CONTEXT_REFERENCES,
    'original context selection is invalid',
  );

  const expected: OriginalContextEntry[] = [];

  for (const id of sourceIds) {
    const matches = config.knowledge.sources.filter((candidate) => candidate.id === id);
    const source = uniqueOriginalContextSource(matches);
    expected.push({
      id,
      kind: source.kind,
      location: source.location,
      title: source.title,
    });
  }

  for (const location of skillRefs) {
    requireRebind(
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the skill selection location arrives as an unvalidated unknown from the stage context selection; the string form check plus the fixed skill path pattern establish the location contract before the basename projection.
      typeof location === 'string' && /^\.codex\/skills\/[A-Za-z0-9._-]+\/SKILL\.md$/.test(location),
      'original context skill selection is invalid',
    );
    expected.push({ id: location, kind: 'skill', location, title: path.basename(path.dirname(location)) });
  }

  return expected.sort((left, right) =>
    left.kind < right.kind ? -1 : left.kind > right.kind ? 1 : left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
  );
}

/** The legacy bin unique-source selection guard verbatim: the single-match length gate and the non-undefined selection check for the source projection. */
export function uniqueOriginalContextSource(
  matches: AgentRuntimeConfig['knowledge']['sources'],
): AgentRuntimeConfig['knowledge']['sources'][number] {
  requireRebind(matches.length === 1, 'original context source selection is not unique');
  const source = matches[0];
  requireRebind(source !== undefined, 'original context source selection is not unique');

  return source;
}

/** The legacy bin configured-context entry guard verbatim: the exact key shape plus the field form conjunctions for the unparsed retained entry. */
export function isRebindConfiguredContextEntry(value: unknown): value is ConfiguredContext['entries'][number] {
  return (
    hasExactKeys(value, ['id', 'kind', 'location', 'title', 'status', 'sha256', 'bytes', 'content', 'truncated']) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry id arrives as an unvalidated unknown from the retained configured-context entries; the string form check is part of the legacy entry-shape guard chain.
    typeof value.id === 'string' &&
    (value.kind === 'official' || value.kind === 'local' || value.kind === 'skill') &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry location arrives as an unvalidated unknown from the retained configured-context entries; the string form check is part of the legacy entry-shape guard chain.
    typeof value.location === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry title arrives as an unvalidated unknown from the retained configured-context entries; the string form check is part of the legacy entry-shape guard chain.
    typeof value.title === 'string' &&
    (value.status === 'unfetched_reference' || value.status === 'local_excerpt') &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry digest arrives as an unvalidated unknown from the retained configured-context entries; the string-or-null form check is part of the legacy entry-shape guard chain.
    (typeof value.sha256 === 'string' || value.sha256 === null) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry byte count arrives as an unvalidated unknown from the retained configured-context entries; the number-or-null form check is part of the legacy entry-shape guard chain.
    (typeof value.bytes === 'number' || value.bytes === null) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry excerpt arrives as an unvalidated unknown from the retained configured-context entries; the string-or-null form check is part of the legacy entry-shape guard chain.
    (typeof value.content === 'string' || value.content === null) &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the entry truncation flag arrives as an unvalidated unknown from the retained configured-context entries; the boolean form check is part of the legacy entry-shape guard chain.
    typeof value.truncated === 'boolean'
  );
}

/** The legacy bin configured-context body guard verbatim: the exact key shape, the schema label, the field form conjunctions and the every-entry gate for the unparsed retained body. */
export function isRebindConfiguredContext(value: unknown): value is ConfiguredContext {
  return (
    hasExactKeys(value, ['schema', 'work_id', 'attempt', 'entries', 'digest']) &&
    value.schema === 'ConfiguredContext/v1' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the context work id arrives as an unvalidated unknown from the retained configured-context body; the string form check is part of the legacy context-shape guard chain.
    typeof value.work_id === 'string' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the context attempt arrives as an unvalidated unknown from the retained configured-context body; the number form check is part of the legacy context-shape guard chain.
    typeof value.attempt === 'number' &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the context digest arrives as an unvalidated unknown from the retained configured-context body; the string form check is part of the legacy context-shape guard chain.
    typeof value.digest === 'string' &&
    Array.isArray(value.entries) &&
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: each configured-context entry arrives as an unvalidated unknown element of the retained body entries array; the every-entry predicate validates the exact entry shape before callers gate on the boolean result.
    value.entries.every((entry: unknown) => isRebindConfiguredContextEntry(entry))
  );
}

/** The legacy bin configured-context validator verbatim: the body-shape and identity gate, the selection projection comparison, the per-entry official-reference and local-excerpt gates, the aggregate byte bound, the UTF-8 round trip, the complete-source digest binding, the self-binding digest check and the validated clone return, in legacy declaration order. */
export function validateOriginalConfiguredContext(
  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the retained configured-context body arrives as an unvalidated unknown from the retained action slot; the body-shape gate, the selection projection comparison and the digest binding validate it before typed field use.
  value: unknown,
  config: AgentRuntimeConfig,
  workflowId: string,
  stageId: string,
  workId: string,
  attempt: number,
): ConfiguredContext {
  requireRebind(
    hasExactKeys(value, ['schema', 'work_id', 'attempt', 'entries', 'digest']) &&
      value.schema === 'ConfiguredContext/v1' &&
      value.work_id === workId &&
      value.attempt === attempt &&
      isUnknownArray(value.entries) &&
      // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the body digest arrives as an unvalidated unknown from the retained configured-context body; the string form check plus the fixed 64-hex pattern establish the digest contract before the self-binding comparison.
      typeof value.digest === 'string' &&
      /^[a-f0-9]{64}$/.test(value.digest),
    'original configured context body shape or identity invalid',
  );
  const entries = value.entries;
  const expected = expectedOriginalContextEntries(config, workflowId, stageId);
  requireRebind(entries.length === expected.length, 'original configured context selection differs');
  let totalBytes = 0;

  for (let index = 0; index < expected.length; index++) {
    const { entry, selected } = originalContextEntryPair(entries, expected, index);
    requireRebind(
      hasExactKeys(entry, ['id', 'kind', 'location', 'title', 'status', 'sha256', 'bytes', 'content', 'truncated']) &&
        entry.id === selected.id &&
        entry.kind === selected.kind &&
        entry.location === selected.location &&
        entry.title === selected.title,
      'original configured context entry selection differs',
    );

    if (selected.kind === 'official') {
      requireRebind(
        entry.status === 'unfetched_reference' &&
          entry.sha256 === null &&
          entry.bytes === null &&
          entry.content === null &&
          entry.truncated === false,
        'original configured context official reference differs',
      );
      continue;
    }

    requireRebind(
      entry.status === 'local_excerpt' &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the local entry digest arrives as an unvalidated unknown from the entry pair; the string form check plus the fixed 64-hex pattern establish the digest contract before the byte-count and excerpt bounds.
        typeof entry.sha256 === 'string' &&
        /^[a-f0-9]{64}$/.test(entry.sha256) &&
        isConfiguredContextByteCount(entry.bytes) &&
        entry.bytes >= 0 &&
        entry.bytes <= MAX_CONFIGURED_CONTEXT_FILE_BYTES &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the local entry excerpt arrives as an unvalidated unknown from the entry pair; the string form check is part of the legacy local-entry guard chain before the excerpt character bound.
        typeof entry.content === 'string' &&
        entry.content.length <= MAX_CONFIGURED_CONTEXT_EXCERPT_CHARS &&
        // oxlint-disable-next-line anti-slop/no-runtime-typeof -- boundary entry: the local entry truncation flag arrives as an unvalidated unknown from the entry pair; the boolean form check is part of the legacy local-entry guard chain before the aggregate byte bound.
        typeof entry.truncated === 'boolean',
      'original configured context local entry is invalid',
    );
    totalBytes += entry.bytes;
    requireRebind(
      totalBytes <= MAX_CONFIGURED_CONTEXT_TOTAL_BYTES,
      'original configured context exceeds aggregate limit',
    );
    const encoded = Buffer.from(entry.content, 'utf8');
    requireRebind(encoded.toString('utf8') === entry.content, 'original configured context text is invalid UTF-8');

    if (!entry.truncated) {
      requireRebind(
        encoded.length === entry.bytes && sha(encoded) === entry.sha256,
        'original configured context complete source binding differs',
      );
    }
  }

  const { digest, ...body } = value;
  requireRebind(digest === canonicalJsonDigest(body), 'original configured context self binding differs');
  // The guards above validate the entire context; preserve the retained body.

  const cloned: unknown = structuredClone<unknown>(value);

  if (!isRebindConfiguredContext(cloned)) throw new Error('original configured context clone is invalid');

  return cloned;
}

/** The legacy bin entry-pair selector verbatim: the missing-entry gate and the paired retained/expected entry selection for the configured-context validator loop. */
export function originalContextEntryPair(
  entries: readonly unknown[],
  expected: readonly OriginalContextEntry[],
  index: number,
) {
  const entry = entries[index],
    selected = expected[index];

  requireRebind(entry !== undefined && selected !== undefined, 'original configured context entry is missing');

  return { entry, selected };
}
