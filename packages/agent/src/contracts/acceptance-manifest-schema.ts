import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import schema from '../../schemas/acceptance-manifest.v1.schema.json' with { type: 'json' };

type AcceptanceManifest = {
  schema: 'AcceptanceManifest/v1';
  id: string;
  scope: string;
  source_revision: string;
  ac_ids: string[];
  contracts: { id: string; definition: string; sr: string; evidence: string[] }[];
};

const capturedSchema = structuredClone(schema);
let compiled: ValidateFunction<AcceptanceManifest> | undefined;

/** Structural predicate only; consumers retain identity, ownership and authority checks. */
export function validateAcceptanceManifestSchema(value: unknown): value is AcceptanceManifest {
  return (compiled ??= new Ajv2020({ strict: true, allErrors: true }).compile<AcceptanceManifest>(capturedSchema))(
    value,
  );
}
