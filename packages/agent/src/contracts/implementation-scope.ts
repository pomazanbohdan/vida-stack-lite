import { sharedValidator } from './schema-registry.js';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { Schema, ValidateFunction } from 'ajv';
import scopeSchema from '../../schemas/implementation-scope.v1.schema.json' with { type: 'json' };

type ImplementationScope = {
  schema: 'ImplementationScope/v1';
  scope_id: string;
  work_id: string;
  source_revision: string;
  ac_ids: string[];
  allowed_paths: string[];
  implementation_paths: string[];
  documentation_paths?: string[];
  attribution: { thread_id: string; pointer: string };
};

/** Compile caller-selected schema bytes without replacing them with the bundled definition. */
export function compileImplementationScopeValidator(schema: Schema): ValidateFunction {
  return new Ajv2020({ strict: true, allErrors: true }).compile(schema);
}

/** One shared validator for the immutable bundled implementation-scope contract. */
export const validateImplementationScope = sharedValidator<ImplementationScope>(scopeSchema, {
  strict: true,
  allErrors: true,
});
