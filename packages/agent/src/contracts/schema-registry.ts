import { Ajv2020, type Options } from 'ajv/dist/2020.js';
import type { ErrorObject, ValidateFunction } from 'ajv';

/** A schema predicate that compiles on first use and reports the errors of its last call. */
export interface LazyValidator<T> {
  (value: unknown): value is T;
  readonly errors: ErrorObject[] | null | undefined;
}

const compiled = new Map<string, ValidateFunction>();

export function lazyValidator<T>(compile: () => ValidateFunction<T>): LazyValidator<T> {
  let validator: ValidateFunction<T> | undefined;
  const validate = (value: unknown): value is T => (validator ??= compile())(value);

  // SAFETY: the defined `errors` getter supplies the only LazyValidator member the function lacks.
  return Object.defineProperty(validate, 'errors', { get: () => validator?.errors }) as LazyValidator<T>;
}

/**
 * One validator per schema `$id` and option set for the whole process.
 * The schema is captured when the caller declares it, not when it first validates.
 */
export function sharedValidator<T>(schema: { readonly $id: string }, options: Options): LazyValidator<T> {
  const owned = structuredClone(schema);

  const key = JSON.stringify([
    schema.$id,
    Object.entries(options).sort(([left], [right]) => left.localeCompare(right)),
  ]);

  return lazyValidator<T>(() => {
    let validator = compiled.get(key);

    if (validator === undefined) {
      validator = new Ajv2020(options).compile(owned);
      compiled.set(key, validator);
    }

    // SAFETY: the key binds `$id` and options, and every caller of one `$id` declares the same value type.
    return validator as ValidateFunction<T>;
  });
}
