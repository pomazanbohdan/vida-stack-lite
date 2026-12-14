import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import type { WorkState } from '../host-state-types.js';
import workSchema from '../../schemas/work-state.v1.schema.json' with { type: 'json' };

const capturedSchema = structuredClone(workSchema);
let compiled: ValidateFunction<WorkState> | undefined;

/** Shared schema predicate; callers retain their binding, CAS and authority checks. */
export function validateWorkState(value: unknown): value is WorkState {
  return (compiled ??= new Ajv2020({ allErrors: true }).compile<WorkState>(capturedSchema))(value);
}
