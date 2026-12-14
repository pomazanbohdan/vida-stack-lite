import { createHash } from 'node:crypto';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { isPlainRecord } from '../contracts/public-ingress.js';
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
