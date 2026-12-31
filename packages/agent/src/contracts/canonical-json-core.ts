import { Buffer } from 'node:buffer';
import canonicalize from 'canonicalize';
import { isBooleanValue, isNumberValue, isObjectValue, isStringValue } from './predicate-primitives.js';
import { sha256Hex } from './check-primitives.js';

export const MAX_CANONICAL_DEPTH = 64;
export const MAX_CANONICAL_NODES = 10_000;
export const MAX_CANONICAL_BYTES = 8_388_608;

/** Structural JSON object produced by `JSON.parse`; canonical budget validation is separate. */
export interface CanonicalJsonObject {
  readonly [key: string]: CanonicalJsonValue;
}

/** Structural JSON value produced by `JSON.parse`; canonical budget validation is separate. */
export type CanonicalJsonValue = string | number | boolean | null | CanonicalJsonValue[] | CanonicalJsonObject;

/** Rebuild a `JSON.parse` result field-wise as a structural JSON value without imposing canonical budgets. */
export function structuredJsonValue(value: unknown): CanonicalJsonValue {
  if (value === null || isBooleanValue(value) || isNumberValue(value) || isStringValue(value)) return value;

  if (Array.isArray(value)) return value.map((item: unknown) => structuredJsonValue(item));

  if (isPlainRecord(value)) {
    const entries: [string, CanonicalJsonValue][] = [];

    for (const [key, child] of Object.entries(value)) entries.push([key, structuredJsonValue(child)]);

    return Object.fromEntries(entries);
  }

  throw new Error('non-JSON value cannot be structured as a JSON value');
}

type CapturedCanonicalArray = CanonicalJsonValue[] & { toJSON?: undefined };

/** Mutable member map used while canonicalizing; becomes `CanonicalJsonObject` on return. */
interface CanonicalJsonObjectDraft {
  [key: string]: CanonicalJsonValue;
}

type CanonicalContainer = Record<string, unknown> | readonly unknown[];

interface CanonicalBudget {
  nodes: number;
  bytes: number;
  capturedArrays?: CapturedCanonicalArray[];
}

function reject(condition: boolean, message: string): void {
  if (condition) throw new Error(message);
}

function denseArrayIndex(key: string, length: number): boolean {
  const numeric = Number(key);

  return [String(numeric) === key, Number.isSafeInteger(numeric), numeric >= 0, numeric < length].every(Boolean);
}

function arrayPropertyInvalid(key: PropertyKey, length: number): boolean {
  const text = isStringValue(key);
  const valid = [key === 'length', denseArrayIndex(String(key), length)].some(Boolean);

  return [true, !valid][Number(text)]!;
}

function arrayElementKey(key: PropertyKey): key is string {
  return [isStringValue(key), key !== 'length'].every(Boolean);
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!isObjectValue(value) || value === null || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}

function hasUnsafeSerializationHook(value: CanonicalContainer): boolean {
  let prototype: object | null = value;

  while (prototype !== null) {
    const descriptor = Object.getOwnPropertyDescriptor(prototype, 'toJSON');

    if (descriptor !== undefined) {
      return descriptor.get !== undefined || descriptor.set !== undefined || typeof descriptor.value === 'function';
    }

    prototype = Reflect.getPrototypeOf(prototype);
  }

  return false;
}

function serializeCanonicalJson(value: unknown): string {
  const serialized = canonicalize(value);

  if (serialized === undefined) throw new Error('canonical JSON serializer returned no output');

  return serialized;
}

export function canonicalJson(value: unknown): string {
  return canonicalJsonAtDepth(value, 0);
}
/** Preserve the ordinary component budget while validating its actual envelope depth. */

export function canonicalJsonAtDepth(value: unknown, depth: number): string {
  return canonicalJsonWithNodeLimit(value, depth, MAX_CANONICAL_NODES);
}
/** Internal typed-component seam. Public ingress always uses the fixed ordinary budget. */

export function canonicalJsonWithNodeLimit(value: unknown, depth: number, maxNodes: number): string {
  return canonicalJsonImageWithNodeLimit(value, depth, maxNodes).json;
}
/** Capture one descriptor-derived image for serialization and downstream validation. */

export function canonicalJsonImageWithNodeLimit(value: unknown, depth: number, maxNodes: number) {
  reject(
    [!Number.isSafeInteger(depth), depth < 0, depth > MAX_CANONICAL_DEPTH].some(Boolean),
    'canonical JSON root depth invalid',
  );
  reject([!Number.isSafeInteger(maxNodes), maxNodes < 1].some(Boolean), 'canonical JSON node limit invalid');
  const capturedArrays: CapturedCanonicalArray[] = [];
  const budget: CanonicalBudget = { nodes: 0, bytes: 0, capturedArrays };
  const image = assertValue(value, '$', new WeakSet<object>(), depth, budget, maxNodes);
  const json = serializeCanonicalJson(image);

  for (const array of capturedArrays) delete array.toJSON;

  return { image, json };
}

export function canonicalJsonWithDigest(value: Parameters<typeof canonicalJson>[0]) {
  const json = canonicalJson(value);

  return { json, digest: sha256Hex(json) };
}

export function canonicalJsonDigest(value: unknown): string {
  return sha256Hex(canonicalJson(value));
}

export function optionalCanonicalJsonDigest(value: unknown): string | null {
  return value ? canonicalJsonDigest(value) : null;
}

/** JSON-only payloads keep the canonical digest one-to-one with the wire value. */
export function assertCanonicalJsonValue(
  value: unknown,
  pointer = '$',
  seen = new WeakSet<object>(),
  depth = 0,
  budget: CanonicalBudget = { nodes: 0, bytes: 0 },
): void {
  assertValue(value, pointer, seen, depth, budget, MAX_CANONICAL_NODES);
}

function assertValue(
  value: unknown,
  pointer: string,
  seen: WeakSet<object>,
  depth: number,
  budget: CanonicalBudget,
  maxNodes: number,
): CanonicalJsonValue {
  budget.nodes += 1;
  reject(budget.nodes > maxNodes, `canonical JSON node budget exceeded at ${pointer}`);
  reject(depth > MAX_CANONICAL_DEPTH, `canonical JSON depth budget exceeded at ${pointer}`);

  if (value === null || isBooleanValue(value)) return value;

  if (Array.isArray(value)) return canonicalArray(value, pointer, seen, depth, budget, maxNodes);

  if (isNumberValue(value)) return canonicalNumber(value, pointer);

  if (isStringValue(value)) return canonicalString(value, pointer, budget);

  if (isObjectValue(value)) return canonicalObject(value, pointer, seen, depth, budget, maxNodes);

  throw new Error(`non-canonical JSON value at ${pointer}`);
}

export function isCanonicalJsonNumber(value: unknown): value is number {
  return Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)) && !Object.is(value, -0);
}

function canonicalNumber(value: number, pointer: string): number {
  reject(!isCanonicalJsonNumber(value), `non-canonical JSON number at ${pointer}`);

  return value;
}

export class CanonicalByteLimitError extends Error {}

function chargeStringBytes(value: string, pointer: string, budget: CanonicalBudget) {
  budget.bytes += Buffer.byteLength(value, 'utf8');

  if (budget.bytes > MAX_CANONICAL_BYTES)
    throw new CanonicalByteLimitError(`canonical JSON byte budget exceeded at ${pointer}`);
}

function canonicalString(value: string, pointer: string, budget: CanonicalBudget): string {
  chargeStringBytes(value, pointer, budget);

  return value;
}

function canonicalArray(
  target: unknown[],
  pointer: string,
  seen: WeakSet<object>,
  depth: number,
  budget: CanonicalBudget,
  maxNodes: number,
): CanonicalJsonValue {
  reject(seen.has(target), `cyclic JSON value at ${pointer}`);
  const descriptors = canonicalArrayEntries(target, pointer);
  seen.add(target);
  const image = new Array<CanonicalJsonValue>(descriptors.length);
  let index = 0;

  for (const descriptor of descriptors) {
    image[index] = assertValue(descriptor.value, `${pointer}[${index}]`, seen, depth + 1, budget, maxNodes);
    index += 1;
  }

  seen.delete(target);

  return ownedArrayImage(image, budget);
}

function ownedArrayImage(image: CanonicalJsonValue[], budget: CanonicalBudget): CanonicalJsonValue[] {
  if (budget.capturedArrays === undefined) return image;
  Object.defineProperty(image, 'toJSON', {
    value: undefined,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  budget.capturedArrays.push(image);

  return image;
}

function canonicalArrayKeys(target: unknown[], pointer: string, length: number): string[] {
  const ownKeys = Reflect.ownKeys(target);
  reject(
    ownKeys.some((key) => arrayPropertyInvalid(key, length)),
    `non-canonical array property at ${pointer}`,
  );
  const elements = ownKeys.filter(arrayElementKey);
  reject(elements.length !== length, `sparse array at ${pointer}`);

  return elements;
}

function canonicalArrayEntries(target: unknown[], pointer: string, byteLimit = Infinity) {
  reject(Object.getPrototypeOf(target) !== Array.prototype, `non-canonical array prototype at ${pointer}`);
  reject(hasUnsafeSerializationHook(target), `serialization hook at ${pointer}`);
  const length: unknown = Object.getOwnPropertyDescriptor(target, 'length')?.value;

  if (!isNumberValue(length) || !Number.isSafeInteger(length))
    throw new Error(`non-canonical array length at ${pointer}`);

  reject(length > byteLimit, 'component array exceeds its byte bound');
  const elements = canonicalArrayKeys(target, pointer, length);
  // Validate every descriptor before any child is inspected; accessors never execute.
  const descriptors = new Array<PropertyDescriptor>(elements.length);

  for (const key of elements) descriptors[Number(key)] = canonicalDescriptor(target, key, `${pointer}[${key}]`);

  return descriptors;
}

function canonicalDescriptor(target: CanonicalContainer, key: PropertyKey, pointer: string): PropertyDescriptor {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  reject(
    [!descriptor?.enumerable, descriptor?.get !== undefined, descriptor?.set !== undefined].some(Boolean),
    `non-canonical property descriptor at ${pointer}`,
  );

  return descriptor!;
}

function canonicalObject(
  value: unknown,
  pointer: string,
  seen: WeakSet<object>,
  depth: number,
  budget: CanonicalBudget,
  maxNodes: number,
) {
  if (!isPlainRecord(value)) throw new Error(`non-canonical JSON object at ${pointer}`);
  reject(hasUnsafeSerializationHook(value), `serialization hook at ${pointer}`);
  reject(seen.has(value), `cyclic JSON value at ${pointer}`);
  seen.add(value);
  const image: CanonicalJsonObjectDraft = { __proto__: null };

  for (const key of Reflect.ownKeys(value)) {
    if (!isStringValue(key)) throw new Error(`symbol property at ${pointer}`);
    const childPointer = `${pointer}.${key}`;
    const descriptor = canonicalDescriptor(value, key, childPointer);
    chargeStringBytes(key, childPointer, budget);
    image[key] = assertValue(descriptor.value, childPointer, seen, depth + 1, budget, maxNodes);
  }

  seen.delete(value);

  return image;
}

function componentEntries(value: CanonicalContainer, byteLimit: number) {
  if (Array.isArray(value)) return { keys: null, descriptors: canonicalArrayEntries(value, '$', byteLimit) };

  const keys = Reflect.ownKeys(value);

  if (!keys.every(isStringValue)) throw new Error('symbol property at component envelope');
  keys.sort();

  return { keys, descriptors: keys.map((key) => canonicalDescriptor(value, key, '$.' + key)) };
}

/** Compose known immutable components without pooling their ingress node budgets. */
export function canonicalJsonComponents(
  value: unknown,
  depth: number,
  encode: (child: unknown, depth: number, key: string) => string,
  byteLimit = 64 * 1024 * 1024,
): string {
  canonicalJsonAtDepth(null, depth);
  const array = Array.isArray(value);

  if (!array && !isPlainRecord(value)) throw new Error('canonical component envelope must be an object or array');
  reject(hasUnsafeSerializationHook(value), 'serialization hook at component envelope');
  // Capture every own data descriptor before an encoder can change a later child.
  const { keys, descriptors } = componentEntries(value, byteLimit);
  let bytes = 2;
  const parts: string[] = [];

  for (const descriptor of descriptors) {
    const key = keys?.[parts.length] ?? String(parts.length);
    const child: unknown = descriptor.value;
    const part = (array ? '' : JSON.stringify(key) + ':') + encode(child, depth + 1, key);
    bytes += Buffer.byteLength(part, 'utf8') + (parts.length ? 1 : 0);
    reject(bytes > byteLimit, 'canonical component envelope exceeds its byte bound');
    parts.push(part);
  }

  const body = parts.join(',');

  return array ? '[' + body + ']' : '{' + body + '}';
}
