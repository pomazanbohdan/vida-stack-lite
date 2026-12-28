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

export function checkpointSuffix(file: string, workId: string, phase: 'baseline' | 'closeout'): string {
  const match =
    /^\.agent\/work\/([A-Za-z0-9][A-Za-z0-9._-]{0,127})\/documentation-(baseline|closeout)-(\d{4})\.v1\.json$/u.exec(
      file,
    );

  if (!match || match[1] !== workId || match[2] !== phase || match[3] === '0000')
    throw new Error(
      phase === 'baseline' ? 'documentation baseline cycle invalid' : 'documentation CLEAR reference path invalid',
    );

  return match[3]!;
}
