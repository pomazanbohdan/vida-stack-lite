import { randomUUID } from 'node:crypto';
import { expect, test } from 'bun:test';
import { sharedValidator } from '../src/contracts/schema-registry.ts';
import { observeAjvCompiles } from './helpers/ajv-compile-observer.ts';

test('importing the run entrypoint compiles no schema', async () => {
  const compilation = observeAjvCompiles(() => true);

  try {
    await import(`../bin/run.ts?schema-registry=${randomUUID()}`);
    expect(compilation.schemas).toHaveLength(0);
  } finally {
    compilation.restore();
  }
});

test('one schema id and option set compiles once, on first use, and reports its own errors', () => {
  const schema = { $id: `https://vida-agent.invalid/schemas/test-${randomUUID()}`, type: 'string' } as const;
  const compilation = observeAjvCompiles(() => true);

  try {
    const first = sharedValidator<string>(schema, { strict: true, allErrors: true });
    const second = sharedValidator<string>(schema, { allErrors: true, strict: true });
    expect(compilation.schemas).toHaveLength(0);
    expect(first.errors).toBeUndefined();
    expect(first('value')).toBe(true);
    expect(first.errors).toBeNull();
    expect(second(1)).toBe(false);
    expect(second.errors?.map((error) => error.keyword)).toEqual(['type']);
    const lastErrors = second.errors;

    expect(second('valid-again')).toBe(true);
    expect(second.errors).toBeNull();
    expect(lastErrors?.map((error) => error.keyword)).toEqual(['type']);
    expect(compilation.schemas).toHaveLength(1);
    expect(sharedValidator<string>(schema, { strict: true })('value')).toBe(true);
    expect(compilation.schemas).toHaveLength(2);
  } finally {
    compilation.restore();
  }
});
