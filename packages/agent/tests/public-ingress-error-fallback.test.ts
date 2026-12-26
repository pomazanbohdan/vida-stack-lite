import { captureMethod } from './helpers/capture-method.js';
import assert from 'node:assert/strict';
import { spyOn, test } from 'bun:test';
import { Ajv2020 } from 'ajv/dist/2020.js';
import { randomUUID } from 'node:crypto';
import {
  isBooleanValue,
  isFunctionValue,
  isObjectValue,
  isStringValue,
} from '../src/contracts/predicate-primitives.ts';

function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return isFunctionValue(value);
}

type PublicIngressModule = typeof import('../src/contracts/public-ingress.ts');

function isPublicIngressModule(value: unknown): value is PublicIngressModule {
  return (
    isObjectValue(value) &&
    value !== null &&
    'validateAuthorizationRequest' in value &&
    isFunctionValue(value.validateAuthorizationRequest) &&
    'validateGovernedWriteIntent' in value &&
    isFunctionValue(value.validateGovernedWriteIntent) &&
    'validateGovernedWriteRequest' in value &&
    isFunctionValue(value.validateGovernedWriteRequest)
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
  const originalCompile = captureMethod(Ajv2020.prototype, 'compile');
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

        if (!isUnknownFunction(compiled)) throw new Error('Ajv did not return a validator');
        const validator = compiled;

        function validate(this: unknown, ...values: unknown[]) {
          const valid = validator.call(this, ...values);

          if (!isBooleanValue(valid)) throw new Error('Expected synchronous schema validation');

          if (!valid) {
            const errors = 'errors' in validator ? validator.errors : undefined;

            if (!Array.isArray(errors) || errors.length === 0)
              throw new Error('Real schema rejection had no diagnostics');
            rejectedSchemaIds.add(schemaId);
          }

          // Omit diagnostic fields only on the wrapper. Real Ajv errors stay intact.
          Object.assign(validate, { errors: valid ? null : [{ keyword: 'fault', schemaPath: '#', params: {} }] });

          return valid;
        }

        return validate;
      },
    }),
  );

  try {
    const ingress = await loadPublicIngress(`../src/contracts/public-ingress.ts?diagnostic-fault=${randomUUID()}`);
    assert.deepEqual(compiledSchemaIds, new Set());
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

  const restoredCompile = captureMethod(Ajv2020.prototype, 'compile');
  assert.equal(restoredCompile, originalCompile);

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
  assert.ok(isStringValue(ordinaryValidator.errors?.[0]?.instancePath));
  assert.ok(isStringValue(ordinaryValidator.errors?.[0]?.message));
});
