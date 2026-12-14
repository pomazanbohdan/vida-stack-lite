import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import originalContextActionBindingSchema from '../../schemas/original-context-action-binding.v1.schema.json' with { type: 'json' };
import { isPlainRecord } from '../contracts/public-ingress.js';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
} from '../orchestration/mastra-session-bridge-contract.js';
import type { RuntimeInitializationReceipt } from './initialization-record.js';
import { readRuntimePackageResourceBytes, runtimePackageAccess } from './runtime-config.js';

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
