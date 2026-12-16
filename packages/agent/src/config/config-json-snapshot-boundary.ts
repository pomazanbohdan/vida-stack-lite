/**
 * Runtime config JSON snapshot leaf: snapshotRuntimeConfig, the recursive
 * snapshotJson walker, and the three local snapshot helpers (isString,
 * isNonNegativeSafeInteger, denseIndex) plus the JsonSnapshot type, moved
 * verbatim from runtime-config.ts (lane B-E20bz70, SCC config A2 snapshot
 * machinery leaf). The formerly module-private surface gained only the
 * export prefix where the former owner imports it back. The leaf imports
 * only the A1 error leaf and contracts, never a config-cluster owner, so
 * it cannot take part in a config-cluster cycle.
 */

import { isCanonicalJsonNumber } from '../contracts/canonical-json-core.js';
import { freezeJsonValue, isPlainRecord } from '../contracts/public-ingress.js';
import { isNumberValue, isObjectValue, isStringValue } from '../contracts/predicate-primitives.js';
import {
  assertCondition,
  assertSnapshotDataDescriptor,
  MAX_CONFIG_DEPTH,
  MAX_SNAPSHOT_NODES,
} from './runtime-config-error-boundary.js';

export type JsonSnapshot = null | string | boolean | number | JsonSnapshot[] | { [key: string]: JsonSnapshot };

export function isString<Value>(value: Value): value is Value & string {
  return isStringValue(value);
}

function isNonNegativeSafeInteger(value: unknown): value is number {
  return isNumberValue(value) && Number.isSafeInteger(value) && value >= 0;
}

function denseIndex(key: PropertyKey, length: number): boolean {
  const text = String(key);
  const canonical = Object.is(key, text) && /^(0|[1-9][0-9]*)$/.test(text);

  return canonical && Number(text) < length;
}

export function snapshotJson(
  value: unknown,
  label: string,
  seen: WeakSet<object>,
  state: { nodes: number },
  depth = 0,
): JsonSnapshot {
  assertCondition(depth <= MAX_CONFIG_DEPTH, 'runtime config exceeds the depth budget');

  if (value === null) return null;

  if (isString(value)) return value;

  if (value === true || value === false) return value;

  if (isNumberValue(value)) {
    assertCondition(isCanonicalJsonNumber(value), label + ' must contain canonical JSON numbers');

    return value;
  }

  assertCondition(isObjectValue(value), label + ' must contain only JSON values');

  const objectValue = value;
  assertCondition(!seen.has(objectValue), label + ' contains a cycle or shared object');
  seen.add(objectValue);
  state.nodes += 1;
  assertCondition(state.nodes <= MAX_SNAPSHOT_NODES, 'runtime config exceeds the node budget');

  let result: JsonSnapshot;

  if (Array.isArray(objectValue)) {
    const lengthDescriptor = Object.getOwnPropertyDescriptor(objectValue, 'length');
    assertSnapshotDataDescriptor(lengthDescriptor, label + '.length', false);
    const lengthValue: unknown = lengthDescriptor.value;
    assertCondition(isNonNegativeSafeInteger(lengthValue), label + ' has an invalid length');
    const length = lengthValue;
    const keys = Reflect.ownKeys(objectValue);
    const validIndexes = keys.filter((key) => key !== 'length').every((key) => denseIndex(key, length));

    assertCondition(keys.length === length + 1, label + ' must be a dense array without extra properties');
    assertCondition(keys.includes('length'), label + ' must be a dense array without extra properties');
    assertCondition(validIndexes, label + ' must be a dense array without extra properties');

    result = Array.from({ length }, (_, index) => {
      const itemLabel = label + '[' + index + ']';
      const descriptor = Object.getOwnPropertyDescriptor(objectValue, String(index));
      assertSnapshotDataDescriptor(descriptor, itemLabel);
      const itemValue: unknown = descriptor.value;

      return snapshotJson(itemValue, itemLabel, seen, state, depth + 1);
    });
  } else {
    assertCondition(isPlainRecord(objectValue), label + ' must be a plain object');
    const entries: [string, JsonSnapshot][] = [];

    Reflect.ownKeys(objectValue).forEach((key) => {
      assertCondition(Object.is(key, String(key)), label + ' contains a symbol key');
      const textKey = String(key);
      const itemLabel = label + '.' + textKey;
      const descriptor = Object.getOwnPropertyDescriptor(objectValue, textKey);
      assertSnapshotDataDescriptor(descriptor, itemLabel);
      const itemValue: unknown = descriptor.value;
      entries.push([textKey, snapshotJson(itemValue, itemLabel, seen, state, depth + 1)]);
    });

    const resultObject = Object.fromEntries(entries);
    Object.setPrototypeOf(resultObject, null);
    result = resultObject;
  }

  seen.delete(objectValue);

  return result;
}

export function snapshotRuntimeConfig(value: unknown): JsonSnapshot {
  return freezeJsonValue(snapshotJson(value, 'runtime config', new WeakSet<object>(), { nodes: 0 }));
}
