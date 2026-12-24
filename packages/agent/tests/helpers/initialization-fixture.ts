import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import { cp, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { boundedSpawnSync, executionBudget, commandOutcomeUnknown, requireTerminalCommand } from '../../bin/bun.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { validateRuntimeInitializationReceipt } from '../../src/config/runtime-initialization-receipt-validation.ts';
import type { RuntimeInitializationReceipt } from '../../src/config/initialization-record.ts';
import { isRecord as isJsonRecord } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const outputPaths = [
  'AGENTS.md',
  'AGENT.sidecar.md',
  'agent-runtime.config.v1.yaml',
  'docs',
  '.agent',
  '.vida',
  '.tmp',
] as const;

const compareNames = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const firstPathSegment = (value: string): string => {
  const segment = value.split('/')[0];

  if (segment === undefined) throw new Error(`Expected a path segment in ${value}.`);

  return segment;
};

const v8CoverageMode = process.env.AGENT_RUNTIME_V8_COVERAGE === '1';
const baseTest = v8CoverageMode ? test.skip : test;

type ExecutionBudget = ReturnType<typeof executionBudget>;

type CommandResult = ReturnType<typeof boundedSpawnSync>;

type TerminalRunResult = CommandResult & {
  readonly stdout: string;
  readonly stderr: string;
  readonly exitCode: number;
};

let unknownOutcome = false;
const initializationOutcomeUnknown = (): boolean => unknownOutcome;

function v8CoverageTest(name: string, execute: (budget: ExecutionBudget) => Promise<void>, timeout = 20_000): void {
  baseTest(
    name,
    () => {
      if (unknownOutcome) throw Error('Prior initializer child outcome prevents fixture reuse.');

      return execute(executionBudget(timeout, 250));
    },
    timeout,
  );
}

const hash = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const fixture = { root: '', bundle: '', originalTemplate: '', externalConfig: '' };

/** Outputs the initializer owns; partial and resume cases compare them byte for byte. */
const integrationOutputs = [
  'AGENTS.md',
  'AGENT.sidecar.md',
  'agent-runtime.config.v1.yaml',
  'docs/agent-instructions/documentation-policy.v1.json',
] as const;

type JsonRecord = Record<string, unknown>;

function jsonRecord(value: unknown, label: string): JsonRecord {
  if (!isJsonRecord(value)) throw new Error(`${label} must be a JSON object.`);

  return value;
}

function parseJsonRecord(text: string, label: string): JsonRecord {
  const value: unknown = JSON.parse(text);

  return jsonRecord(value, label);
}

function stringField(record: JsonRecord, field: string, label: string): string {
  const value = record[field];

  if (!isStringValue(value)) throw new Error(`${label}.${field} must be a string.`);

  return value;
}

function arrayField(record: JsonRecord, field: string, label: string): unknown[] {
  const value = record[field];

  if (!Array.isArray(value)) throw new Error(`${label}.${field} must be an array.`);

  return value;
}

function outputStatus(text: string, label: string): string {
  return stringField(parseJsonRecord(text, label), 'status', label);
}

function assertStringArray(value: unknown, label: string): asserts value is string[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);

  for (const entry of value) if (!isStringValue(entry)) throw new Error(`${label} must contain only strings.`);
}

async function readInitializationReceipt(file: string): Promise<RuntimeInitializationReceipt> {
  const value: unknown = JSON.parse(await readFile(file, 'utf8'));
  const schema = await readFile(path.join(fixture.bundle, 'schemas/runtime-initialization.v1.schema.json'), 'utf8');

  return validateRuntimeInitializationReceipt(value, schema);
}

async function run(
  budget: ExecutionBudget,
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
  cwd: string = fixture.root,
  executable = process.execPath,
): Promise<TerminalRunResult> {
  if (unknownOutcome) throw Error('Prior initializer child outcome prevents fixture reuse.');
  const entrypoint = args[0];

  if (entrypoint === undefined) throw new Error('Initializer child requires an entrypoint.');
  const label = `initializer ${path.basename(entrypoint)}/${executable}`;

  const result = boundedSpawnSync(
    spawnSync,
    executable,
    args,
    {
      cwd,
      env: { ...process.env, ...env },
      windowsHide: true,
      encoding: 'utf8',
      timeout: 300_000,
      budget,
      diagnostics: true,
    },
    label,
  );

  if (commandOutcomeUnknown(result)) unknownOutcome = true;
  requireTerminalCommand(result, label);

  if (!isNumberValue(result.status)) throw new Error(`${label}: terminal status is unavailable.`);

  if (!isStringValue(result.stdout) || !isStringValue(result.stderr))
    throw new Error(`${label}: UTF-8 child output is unavailable.`);

  return { ...result, stdout: result.stdout, stderr: result.stderr, exitCode: result.status };
}

async function init(
  budget: ExecutionBudget,
  extra: readonly string[] = [],
  env: NodeJS.ProcessEnv = {},
): Promise<TerminalRunResult> {
  return run(
    budget,
    [
      path.join(fixture.bundle, 'bin/init.ts'),
      '--project-root',
      fixture.root,
      '--repository',
      'different-repository',
      '--project',
      'different-project',
      ...extra,
    ],
    env,
  );
}

/** Register the copied-bundle lifecycle in the calling suite. */
function useInitializationBundle(): void {
  beforeAll(async () => {
    if (v8CoverageMode || initializationOutcomeUnknown()) return;
    fixture.root = await mkdtemp(path.join(tmpdir(), 'portable-runtime-init-'));
    fixture.bundle = path.join(fixture.root, 'tools', 'agents');
    await mkdir(fixture.bundle, { recursive: true });

    for (const entry of [
      'src',
      'dist',
      'bin',
      'schemas',
      'instructions',
      'templates',
      'tooling',
      'package.json',
      'TESTING.md',
      'bun.lock',
      '.bun-version',
    ]) {
      await cp(path.join(source, entry), path.join(fixture.bundle, entry), {
        recursive: true,
        dereference: false,
      });
    }

    for (const entry of ['package.json', 'bun.lock', '.bun-version']) {
      expect(await readFile(path.join(fixture.bundle, entry))).toEqual(await readFile(path.join(source, entry)));
    }

    await symlink(path.join(source, 'node_modules'), path.join(fixture.bundle, 'node_modules'), 'junction');
    expect(await realpath(path.join(fixture.bundle, 'node_modules'))).toBe(
      await realpath(path.join(source, 'node_modules')),
    );
    fixture.originalTemplate = await readFile(
      path.join(fixture.bundle, 'templates/agent-runtime.config.template.v1.yaml'),
      'utf8',
    );
    fixture.externalConfig = path.join(fixture.bundle, 'external-agent-runtime.config.v1.yaml');
    await writeFile(
      fixture.externalConfig,
      fixture.originalTemplate
        .replaceAll('{{REPOSITORY}}', 'ignored-repository')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'IGNOREDREPOSITORY')
        .replaceAll('{{PROJECT}}', 'ignored-project')
        .replaceAll('{{PRODUCT_PREFIX}}', 'IGNOREDPROJECT')
        .replaceAll('{{BUNDLE}}', 'ignored-runtime'),
    );
  }, 180_000);

  afterEach(async () => {
    if (v8CoverageMode || initializationOutcomeUnknown()) return;

    for (const entry of outputPaths) await rm(path.join(fixture.root, entry), { recursive: true, force: true });
    await rm(path.join(fixture.root, 'packages'), { recursive: true, force: true });
    await writeFile(
      path.join(fixture.bundle, 'templates/agent-runtime.config.template.v1.yaml'),
      fixture.originalTemplate,
    );
  });

  afterAll(async () => {
    if (v8CoverageMode || initializationOutcomeUnknown()) return;

    if (fixture.root) await rm(fixture.root, { recursive: true, force: true });
  }, 180_000);
}

export {
  source,
  fixture,
  integrationOutputs,
  compareNames,
  firstPathSegment,
  v8CoverageTest,
  hash,
  jsonRecord,
  parseJsonRecord,
  stringField,
  arrayField,
  outputStatus,
  assertStringArray,
  readInitializationReceipt,
  run,
  init,
  initializationOutcomeUnknown,
  useInitializationBundle,
};
