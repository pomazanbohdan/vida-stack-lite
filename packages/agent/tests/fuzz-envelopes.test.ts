import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { assertProperty } from './helpers/assert-property.js';
import { outcome, parameters, unknownValue } from './helpers/fuzz-boundary.ts';
import type { RuntimeEnvelopeRevisionBinding } from '../src/contracts/envelopes.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isFunctionValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

const requireEnvelopes = createRequire(import.meta.url);

function isEnvelopesModule(value: unknown): value is typeof import('../src/contracts/envelopes.js') {
  return (
    isObjectValue(value) &&
    value !== null &&
    'validateRuntimeEnvelope' in value &&
    isFunctionValue(value.validateRuntimeEnvelope) &&
    'consumeRuntimeEnvelope' in value &&
    isFunctionValue(value.consumeRuntimeEnvelope)
  );
}

function loadFreshEnvelopes(): typeof import('../src/contracts/envelopes.js') {
  const file = requireEnvelopes.resolve('../src/contracts/envelopes.ts');
  delete requireEnvelopes.cache[file];
  const loaded: unknown = requireEnvelopes(file);

  if (!isEnvelopesModule(loaded)) throw new Error('fresh envelopes module shape is invalid');

  return loaded;
}

function isRevisionBinding(value: unknown): value is RuntimeEnvelopeRevisionBinding {
  return (
    isObjectValue(value) &&
    value !== null &&
    'sourceRevision' in value &&
    isStringValue(value.sourceRevision) &&
    'currentRevision' in value &&
    isNumberValue(value.currentRevision)
  );
}

const invalidRevisionBinding: RuntimeEnvelopeRevisionBinding = { sourceRevision: '', currentRevision: 0 };

function envelope() {
  return {
    schema: 'RuntimeEnvelope/v1',
    kind: 'quality-check',
    operation: 'read',
    sourceRevision: 'source-1',
    expectedRevision: 1,
    payload: { status: 'ready' },
  };
}

describe('deterministic envelope fuzz boundaries', () => {
  test('runtime-envelope unknown-value validator returns its canonical image or fails closed', () => {
    const { validateRuntimeEnvelope } = loadFreshEnvelopes();
    const input = envelope();
    const image = validateRuntimeEnvelope(input);
    expect(Object.getPrototypeOf(image)).toBeNull();
    assert.deepEqual(structuredClone(image), input);
    expect(Object.is(input, image)).toBe(false);
    input.payload.status = 'changed';
    expect(image.payload).toEqual({ status: 'ready' });
    assertProperty(
      fc.property(unknownValue, (value) => {
        const result = outcome(() => validateRuntimeEnvelope(value));

        if (result.returned) {
          assert.ok(isRecord(result.value));
          const returned = result.value;
          assert.equal(returned.schema, 'RuntimeEnvelope/v1');
          assert.ok(isStringValue(returned.kind));
          assert.ok(isStringValue(returned.operation));
          assert.ok(isStringValue(returned.sourceRevision));
          assert.ok(isNumberValue(returned.expectedRevision));
          assert.ok(Object.hasOwn(returned, 'payload'));
          const wireValue: unknown = result.value;
          expect(wireValue).toEqual(value);

          if (value !== null && isObjectValue(value)) expect(result.value).not.toBe(value);
        }
      }),
      parameters,
    );
  });

  test('runtime envelope revision binding rejects arbitrary payload and binding mutations', () => {
    const { consumeRuntimeEnvelope } = loadFreshEnvelopes();
    const input = envelope();
    const binding = { sourceRevision: input.sourceRevision, currentRevision: input.expectedRevision };
    assert.deepEqual(structuredClone(consumeRuntimeEnvelope(input, binding)), input);
    expect(() => consumeRuntimeEnvelope(input, { ...binding, currentRevision: 2 })).toThrow(
      /expected revision is stale/,
    );
    expect(() => consumeRuntimeEnvelope(input, { ...binding, sourceRevision: 'foreign' })).toThrow(
      /source revision is stale/,
    );
    expect(() => consumeRuntimeEnvelope(input, invalidRevisionBinding)).toThrow(/source revision binding is required/);
    assertProperty(
      fc.property(unknownValue, unknownValue, (value, binding) => {
        const effectiveBinding = isRevisionBinding(binding) ? binding : invalidRevisionBinding;
        const result = outcome(() => consumeRuntimeEnvelope(value, effectiveBinding));

        if (result.returned) {
          assert.ok(isRecord(result.value));
          assert.ok(isRevisionBinding(binding));
          const returned = result.value;
          assert.equal(returned.schema, 'RuntimeEnvelope/v1');
          assert.ok(isStringValue(returned.sourceRevision));
          assert.ok(isNumberValue(returned.expectedRevision));
          assert.equal(returned.sourceRevision, effectiveBinding.sourceRevision);
          assert.equal(returned.expectedRevision, effectiveBinding.currentRevision);
        }
      }),
      parameters,
    );
  });
});
