import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import schema from '../../schemas/documentation-clear-checkpoint.v1.schema.json' with { type: 'json' };
import type { DocumentationClearCheckpoint } from './clear.js';

const capturedSchema = structuredClone(schema);
let compiled: ValidateFunction<DocumentationClearCheckpoint> | undefined;

/** Callers separately require the expected digest, phase, status and ownership. */
export function validateDocumentationClearCheckpointSchema(value: unknown): value is DocumentationClearCheckpoint {
  return (compiled ??= new Ajv2020({ strict: true, allErrors: true }).compile<DocumentationClearCheckpoint>(
    capturedSchema,
  ))(value);
}
