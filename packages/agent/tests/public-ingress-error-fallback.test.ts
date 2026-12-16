import assert from 'node:assert/strict';
import { spyOn, test } from 'bun:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { randomUUID } from 'node:crypto';
import { isBooleanValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

function isAjvCompile(value: unknown): value is Ajv2020['compile'] {
  return typeof value === 'function';
}

function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return typeof value === 'function';
}

function readPropertyValue(target: unknown, key: string | symbol, receiver: unknown): unknown {
  let current: unknown = target;

  while (current !== null && (isObjectValue(current) || typeof current === 'function')) {
    const descriptor = Object.getOwnPropertyDescriptor(current, key);

    if (descriptor !== undefined) {
      if ('value' in descriptor) return descriptor.value;

      return descriptor.get?.call(receiver);
    }

    current = Object.getPrototypeOf(current);
  }

  return undefined;
}

type PublicIngressModule = typeof import('../src/contracts/public-ingress.ts');

function isPublicIngressModule(value: unknown): value is PublicIngressModule {
  return (
    isObjectValue(value) &&
    value !== null &&
    'validateAuthorizationRequest' in value &&
    typeof value.validateAuthorizationRequest === 'function' &&
    'validateGovernedWriteIntent' in value &&
    typeof value.validateGovernedWriteIntent === 'function' &&
    'validateGovernedWriteRequest' in value &&
    typeof value.validateGovernedWriteRequest === 'function'
  );
}

async function loadPublicIngress(specifier: string): Promise<PublicIngressModule> {
  const loaded: unknown = await import(String(specifier));

  if (!isPublicIngressModule(loaded)) throw new Error('Public ingress module did not load with its validators');

  return loaded;
}

const formatterSchemaIds = new Set([
  'https://vida-agent.invalid/schemas/authorization-request.v1.schema.json',
  'https://vida-agent.invalid/schemas/governed-write-intent.v1.schema.json',
  'https://vida-agent.invalid/schemas/governed-write.v1.schema.json',
]);

test('public ingress retains diagnostic fallbacks after a real Ajv rejection', async () => {
  // KEEP unbound reference: the real compile is captured before spyOn below replaces it and wrapped
  // as the Proxy target; the apply trap calls it with the caller's receiver.
  const original: unknown = Ajv2020.prototype.compile;

  if (!isAjvCompile(original)) throw new Error('Ajv compile method is unavailable');
  const originalCompile = original;
  const compiledSchemaIds = new Set<string>();
  const rejectedSchemaIds = new Set<string>();
  const compileSpy = spyOn(Ajv2020.prototype, 'compile');
  compileSpy.mockImplementation(
    new Proxy(originalCompile, {
      apply(target, receiver, args: unknown[]) {
        const schema: unknown = args[0];
        const rawTarget: unknown = target;

        if (!isUnknownFunction(rawTarget)) throw new Error('Ajv compile target is unavailable');
        const compiled: unknown = rawTarget.call(receiver, ...args);

        if (
          !isObjectValue(schema) ||
          schema === null ||
          !('$id' in schema) ||
          !isStringValue(schema.$id) ||
          !formatterSchemaIds.has(schema.$id)
        )
          return compiled;
        const schemaId = schema.$id;
        compiledSchemaIds.add(schemaId);

        if (typeof compiled !== 'function') throw new Error('Ajv did not return a validator');
        let rejected = false;

        return new Proxy(compiled, {
          apply(validator, validatorReceiver, validatorArgs: unknown[]) {
            const rawValidator: unknown = validator;

            if (!isUnknownFunction(rawValidator)) throw new Error('Ajv validator target is unavailable');
            const valid: unknown = rawValidator.call(validatorReceiver, ...validatorArgs);

            if (!isBooleanValue(valid)) throw new Error('Expected synchronous schema validation');
            rejected = valid === false;

            if (rejected) {
              const errors: unknown = readPropertyValue(validator, 'errors', validator);

              if (!Array.isArray(errors) || errors.length === 0)
                throw new Error('Real schema rejection had no diagnostics');
              rejectedSchemaIds.add(schemaId);
            }

            return valid;
          },
          get(validator, key, validatorReceiver) {
            // Dependency-fault data, not a claimed valid ErrorObject: instancePath
            // is required by Ajv; message is optional. Keep real errors untouched.
            if (key === 'errors' && rejected) return [{ keyword: 'fault', schemaPath: '#', params: {} }];
            const value: unknown = readPropertyValue(validator, key, validatorReceiver);

            return value;
          },
        });
      },
    }),
  );
  let faultIngress: typeof import('../src/contracts/public-ingress.ts') | undefined;

  try {
    faultIngress = await loadPublicIngress(`../src/contracts/public-ingress.ts?diagnostic-fault=${randomUUID()}`);
    assert.deepEqual(compiledSchemaIds, new Set());
    assert.ok(faultIngress);
    const ingress = faultIngress;
    assert.throws(() => ingress.validateAuthorizationRequest({}), {
      message: 'authorization request rejected: / invalid',
    });
    assert.throws(() => ingress.validateGovernedWriteIntent({}), {
      message: 'governed write intent rejected: / invalid',
    });
    assert.throws(() => ingress.validateGovernedWriteRequest({}), {
      message: 'governed write request rejected: / invalid',
    });
    assert.deepEqual(compiledSchemaIds, formatterSchemaIds);
    assert.deepEqual(rejectedSchemaIds, formatterSchemaIds);
  } finally {
    compileSpy.mockRestore();
  }

  // KEEP unbound reference: identity comparison against the captured original requires reading the
  // restored prototype method directly; no call is made through it.
  const restoredCompile: unknown = Ajv2020.prototype.compile;
  assert.equal(restoredCompile, originalCompile);
  assert.ok(faultIngress);

  const normalIngress = await loadPublicIngress(`../src/contracts/public-ingress.ts?normal-diagnostic=${randomUUID()}`);

  assert.throws(
    () => normalIngress.validateAuthorizationRequest({}),
    (error: unknown) =>
      error instanceof Error &&
      error.message.startsWith('authorization request rejected:') &&
      error.message.includes("must have required property 'principal'"),
  );
  const ordinaryValidator = new Ajv2020({ allErrors: true }).compile({ type: 'object', required: ['probe'] });
  assert.equal(ordinaryValidator({}), false);
  assert.equal(typeof ordinaryValidator.errors?.[0]?.instancePath, 'string');
  assert.equal(typeof ordinaryValidator.errors?.[0]?.message, 'string');
});
