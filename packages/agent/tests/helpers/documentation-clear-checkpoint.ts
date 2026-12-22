import { readFileSync } from 'node:fs';
import { Ajv2020 } from 'ajv/dist/2020.js';
import documentationClearCheckpointSchema from '../../schemas/documentation-clear-checkpoint.v1.schema.json' with { type: 'json' };
import type { DocumentationClearCheckpoint } from '../../src/documentation/clear.ts';
import { validateDocumentationPolicy, type DocumentationPolicy } from '../../src/documentation/policy.ts';

const validateDocumentationClearCheckpointFixture = new Ajv2020({
  strict: true,
  allErrors: true,
}).compile<DocumentationClearCheckpoint>(documentationClearCheckpointSchema);

export function readCheckpoint(filename: string): DocumentationClearCheckpoint {
  const value: unknown = JSON.parse(readFileSync(filename, 'utf8'));

  if (!validateDocumentationClearCheckpointFixture(value))
    throw new Error('CLEAR checkpoint fixture has an invalid shape.');

  return value;
}

export function parseDocumentationPolicyFixture(serialized: string, expectedPath: string): DocumentationPolicy {
  const value: unknown = JSON.parse(serialized);

  return validateDocumentationPolicy(value, expectedPath);
}
