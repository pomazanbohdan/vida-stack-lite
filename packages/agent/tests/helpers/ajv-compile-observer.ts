import { spyOn } from 'bun:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';

function isAjvCompileFunction(value: unknown): value is (...args: unknown[]) => ValidateFunction {
  return typeof value === 'function';
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** Observes real compiles without changing their receiver, arguments or result. */
export function observeAjvCompiles(select: (schema: unknown) => boolean) {
  const schemas: unknown[] = [];
  // KEEP unbound reference: the real compile is captured before spyOn below replaces it and wrapped
  // as the Proxy target; the apply trap calls it with the caller's receiver.
  const originalCompile = Ajv2020.prototype.compile;
  const spy = spyOn(Ajv2020.prototype, 'compile');
  spy.mockImplementation(
    new Proxy(originalCompile, {
      apply(target, receiver, args) {
        const schema: unknown = args[0];

        if (select(schema)) schemas.push(schema);

        if (!isAjvCompileFunction(target)) throw Error('Ajv compile method is unavailable');

        if (!isUnknownArray(args)) throw Error('Ajv compile arguments are unavailable');
        const compiled: unknown = target.call(receiver, ...args);

        if (typeof compiled !== 'function') throw Error('Ajv did not return a validator');

        return compiled;
      },
    }),
  );

  return { schemas, restore: () => spy.mockRestore() };
}

export function observeWorkStateSchemaCompiles() {
  return observeAjvCompiles((schema) => {
    if (!isObjectValue(schema) || schema === null || !('properties' in schema)) return false;
    const properties = schema.properties;

    if (!isObjectValue(properties) || properties === null || !('schema' in properties)) return false;
    const tag = properties.schema;

    return isObjectValue(tag) && tag !== null && 'const' in tag && tag.const === 'WorkState/v1';
  });
}
