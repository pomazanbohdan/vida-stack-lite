import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageToolInputs, sha256 } from '../../tooling/bun-coverage-evidence.ts';
import { createCliCoverageObserver } from '../../tooling/coverage-cli-child.ts';
import { isPlainRecord } from '../../src/contracts/canonical-json-core.js';
import { z } from 'zod';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

const packageRoot = fileURLToPath(new URL('../../', import.meta.url));
const capturedTools = new Map(coverageToolInputs.map((file) => [file, readFileSync(path.join(packageRoot, file))]));
const executableHash = sha256(readFileSync(process.execPath));
const sourceFile = 'bin/development-controller.ts';
const testFile = 'tests/development-controller.test.ts';
const jsonValueSchema = z.json();
const jsonObjectSchema = z.record(z.string(), jsonValueSchema);
const jsonObjectArraySchema = z.array(jsonObjectSchema);
const jsonValueArraySchema = z.array(jsonValueSchema);
const stringArraySchema = z.array(z.string());

type JsonValue = string | number | boolean | null | JsonValue[] | JsonObject;

interface JsonObject {
  [key: string]: JsonValue | undefined;
}

type ObserverSpawn = Parameters<typeof createCliCoverageObserver>[1]['spawnSync'];

const stringValue = <T>(value: T) => z.string().parse(value);
const numberValue = <T>(value: T) => z.number().parse(value);

function isJsonObject<T>(value: T): value is T & JsonObject {
  return jsonObjectSchema.safeParse(value).success;
}

function isJsonObjectArray<T>(value: T): value is T & JsonObject[] {
  return jsonObjectArraySchema.safeParse(value).success;
}

function isJsonValueArray<T>(value: T): value is T & JsonValue[] {
  return jsonValueArraySchema.safeParse(value).success;
}

function record<T>(value: T): JsonObject {
  assert.ok(isJsonObject(value));

  return value;
}

function records<T>(value: T): JsonObject[] {
  assert.ok(isJsonObjectArray(value));

  return value;
}

function jsonValues<T>(value: T): JsonValue[] {
  assert.ok(isJsonValueArray(value));

  return value;
}

function parseJsonValue(text: string): JsonValue {
  const value: unknown = JSON.parse(text);

  return jsonValueSchema.parse(value);
}

function parseJsonObject(text: string): JsonObject {
  return record(parseJsonValue(text));
}

function observerLaunchPath<T>(options: T): string | undefined {
  if (!isPlainRecord(options) || !isPlainRecord(options.env)) return;
  const launch = options.env.VIDA_BUN_COVERAGE_CLI_LAUNCH;

  return isStringValue(launch) && launch.length > 0 ? launch : undefined;
}

// The documentation fixture allows 30 seconds for each of three sequential CLI probes.
const documentationFixtureTimeout = 100_000;

export {
  documentationFixtureTimeout,
  packageRoot,
  executableHash,
  capturedTools,
  type JsonObject,
  parseJsonObject,
  observerLaunchPath,
  stringArraySchema,
  type ObserverSpawn,
  sourceFile,
  testFile,
  record,
  records,
  stringValue,
  type JsonValue,
  numberValue,
  jsonValues,
  isJsonObject,
  jsonValueSchema,
};
