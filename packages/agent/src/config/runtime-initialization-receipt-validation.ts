/**
 * Runtime initialization receipt validation leaf: validateRuntimeInitializationReceipt,
 * the Ajv construction chain (Constructor, rawConstructor, isAjvConstructor and the
 * AjvConstructor type), assertRuntimeInitializationSchema, the memoized receiptValidator
 * and checkedSchemaText, and the RuntimeInitializationReceipt receipt type the chain
 * validates against, moved verbatim from initialization-record.ts (lane B-E20bz78, SCC
 * config C initialization receipt validation leaf). The chain stays module-private
 * behind the two exported names; the leaf imports only ajv, the initialization schema
 * JSON, contracts and the A2 snapshot leaf, never a config-cluster owner, so it cannot
 * take part in a config-cluster cycle.
 */

import Ajv2020 from 'ajv/dist/2020.js';
import type { Schema, ValidateFunction } from 'ajv';
import initializationSchema from '../../schemas/runtime-initialization.v1.schema.json' with { type: 'json' };
import { freezeJsonValue } from '../contracts/public-ingress.js';
import { snapshotRuntimeConfig } from './config-json-snapshot-boundary.js';

export interface RuntimeInitializationReceipt {
  readonly schema: 'RuntimeInitialization/v1';
  readonly version: 1;
  readonly provenance?: 'generated' | 'adopted_existing';
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly integrations_digest: string;
  readonly workspace_id: string;
  readonly workspace_binding_status: 'pending' | 'bound';
  readonly bundle: string;
  readonly config_digest: string;
  readonly schema_sha256: string;
  readonly templates: readonly {
    readonly template: string;
    readonly template_sha256: string;
    readonly output: string;
    readonly output_sha256: string;
  }[];
  readonly created_at: string;
}

type AjvConstructor = new (options: Record<string, unknown>) => {
  compile<T>(schema: Schema): ValidateFunction<T>;
};

function isAjvConstructor(value: unknown): value is AjvConstructor {
  return typeof value === 'function';
}

const rawConstructor: unknown = Ajv2020;

if (!isAjvConstructor(rawConstructor)) throw new Error('Ajv2020 constructor is unavailable');

const Constructor = rawConstructor;
let receiptValidator: ValidateFunction<RuntimeInitializationReceipt> | undefined;
let checkedSchemaText: string | undefined;

/** A selected bundle cannot bind a different contract to the current-format validator. */
function assertRuntimeInitializationSchema(rawSchema: string): void {
  if (rawSchema === checkedSchemaText) return;
  const schema: unknown = JSON.parse(rawSchema);

  if (!Bun.deepEquals(schema, initializationSchema, true))
    throw new Error('Initialization schema is not supported by this runtime; use the matching bundle upgrade.');
  checkedSchemaText = rawSchema;
}

/** Current-format data validation only; it does not bind or authorize a workspace. */
export function validateRuntimeInitializationReceipt(value: unknown, rawSchema: string): RuntimeInitializationReceipt {
  assertRuntimeInitializationSchema(rawSchema);
  const receipt = snapshotRuntimeConfig(value);
  receiptValidator ??= new Constructor({ strict: true, allErrors: false, ownProperties: true }).compile(
    initializationSchema,
  );

  if (!receiptValidator(receipt)) throw new Error('Initialization receipt does not satisfy current v1 schema.');

  if (receipt.schema_sha256 !== new Bun.CryptoHasher('sha256').update(rawSchema).digest('hex'))
    throw new Error('Initialization receipt schema digest is stale.');

  return freezeJsonValue(receipt);
}
