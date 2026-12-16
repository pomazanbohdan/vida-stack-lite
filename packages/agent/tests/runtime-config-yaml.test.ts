import { afterAll, describe, expect, mock, spyOn, test } from 'bun:test';
import { AsyncLocalStorage } from 'node:async_hooks';
import { configuredTestContext } from './configured-context.ts';
import { rejectionReason } from './helpers/expect-rejection.ts';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import * as fsPromises from 'node:fs/promises';
import { LibSQLStore } from '@mastra/libsql';
import * as libsql from '@mastra/libsql';
import { Workflow } from '@mastra/core/workflows';

import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Composer, parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { expectAsyncReturned, expectReturned } from './helpers/expect-rejection.ts';
import {
  buildDevelopmentTaskPacket,
  canonicalJsonDigest,
  buildFailureArtifact,
  compileDevelopmentWorkflow,
  createConfiguredMastra,
  retryDevelopmentTaskPacket,
  sanitizeDiagnostic,
  loadRuntimeConfig,
  RuntimeConfigError,
  resolveAgentRoleProfile,
  resolveProviderWorkItemKind,
  runtimeConfigDigest,
  selectWorkflow,
  validateDevelopmentStagePacket,
  validateRuntimeConfig,
} from '../src/index.ts';
import type {
  AgentRuntimeConfig,
  FlowIntent,
  WorkItemKind,
  WorkItemSelection,
  WorkflowBinding,
} from '../src/config/runtime-config.ts';
import {
  buildDeliveryReceipt as buildDeliveryReceiptSource,
  buildDevelopmentTaskPacket as buildDevelopmentTaskPacketSource,
  buildImplementationResult as buildImplementationResultSource,
  buildTesterInstruction as buildTesterInstructionSource,
  createDeliveryEvidenceAuthority,
  runLibSqlSmoke,
  prepareDeliveryInstruction as prepareDeliveryInstructionSource,
  validateDeliveryReceipt as validateDeliveryReceiptSource,
  validateImplementationResult as validateImplementationResultSource,
} from '../src/orchestration/mastra-boundary.ts';
import type { DevelopmentTaskPacketInput } from '../src/orchestration/mastra-boundary.ts';
import type {
  TestReceipt,
  TestReceiptInput,
  ValidationReceipt,
  ValidationReceiptInput,
} from '../src/orchestration/mastra-boundary.ts';
import {
  assertLoadedRuntimeConfig,
  loadRuntimeConfig as loadRuntimeConfigSource,
  validateRuntimeConfig as validateRuntimeConfigSource,
  validateRuntimeConfigRepairTargetBytes,
  parseRuntimeConfigYaml,
  parseRuntimeConfigDocument,
  resolveConfigPath,
  requireConfiguredOperation,
  selectWorkflow as selectWorkflowSource,
  validateWorkflowConfiguration,
} from '../src/config/runtime-config.ts';
import { snapshotRuntimeConfig } from '../src/config/config-json-snapshot-boundary.ts';
import { createRuntimeKernelHost } from '../src/runtime-kernel.ts';
import { prepareSessionWorkflowHandoffFromConfig } from '../src/orchestration/session-handoff.ts';
import type { TrustedHostServices, WorkExecutionContextRequest } from '../src/runtime-kernel.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import {
  createControlledWorkExecutionContext,
  createControlledWorkflowAttemptFixture,
  createWorkflowUnitComposition,
} from './helpers/configured-workflow-unit-host.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isBooleanValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const temporaryRoots: string[] = [];

const configuredRoot =
  process.env.AGENT_RUNTIME_TEST_CONTEXT_ROOT || process.env.AGENT_RUNTIME_TEST_REPOSITORY_ROOT || undefined;

const templateText = (await readFile(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8'))
  .replaceAll('{{REPOSITORY}}', 'creatio-sample')
  .replaceAll('{{REPOSITORY_PREFIX}}', 'CREATIOSAMPLE')
  .replaceAll('{{PRODUCT_PREFIX}}', 'P3MOB')
  .replaceAll('{{PROJECT}}', '3mob')
  .replaceAll('{{BUNDLE}}', 'vida-agent');

const configuredAuthorityBytes = configuredRoot
  ? await readFile(path.join(configuredRoot, 'agent-runtime.config.v1.yaml'))
  : undefined;

const fixtureBundle = configuredAuthorityBytes
  ? configuredBundleFromYaml(configuredAuthorityBytes.toString('utf8'))
  : 'vida-agent';

const authorityText = configuredAuthorityBytes
  ? configuredAuthorityBytes.toString('utf8')
  : portableRuntimeConfigText(templateText);
// TEST SETUP: the template is fixture data, never a runtime configuration fallback.

const repositoryRoot = configuredRoot ?? (await fixtureRoot(authorityText));

if (!configuredRoot) {
  for (const file of [
    'docs/agent-instructions/documentation-policy.v1.json',
    'docs/tenants/crmbx/internal/projects/3mob/documentation-policy.v1.json',
    'docs/tenants/crmbx/wiki/Projects/3Mob/Operations.md',
    'docs/tenants/crmbx/wiki/Projects/3Mob/Requirements/Topics.md',
  ]) {
    await mkdir(path.dirname(path.join(repositoryRoot, file)), { recursive: true });
    await writeFile(path.join(repositoryRoot, file), file.endsWith('.json') ? '{}\n' : 'TEST SETUP fixture\n');
  }
}

function configuredBundleFromYaml(yaml: string): string {
  const document: unknown = parseYaml(yaml);

  if (!isRecord(document)) throw new Error('Configured YAML fixture must be a mapping');
  const runtime: unknown = document['runtime'];

  if (!isRecord(runtime)) throw new Error('Configured YAML fixture requires a runtime mapping');
  const bundle: unknown = runtime['bundle'];

  if (!isStringValue(bundle) || bundle.length === 0)
    throw new Error('Configured YAML fixture requires a runtime bundle');

  return bundle;
}

test('loaded config digest rejects new inherited hooks after caching without invoking accessors', async () => {
  const root = await fixtureRoot();

  const loaded = loadRuntimeConfig(root),
    original = runtimeConfigDigest(loaded);

  expect(Object.isFrozen(loaded)).toBe(true);
  expect(runtimeConfigDigest(loaded)).toBe(original);

  for (const prototype of [Array.prototype, Object.prototype]) {
    for (const accessor of [false, true]) {
      const previous = Object.getOwnPropertyDescriptor(prototype, 'toJSON');

      let reads = 0,
        rejected;

      try {
        Object.defineProperty(
          prototype,
          'toJSON',
          accessor
            ? {
                configurable: true,
                get() {
                  reads += 1;

                  return () => null;
                },
              }
            : {
                configurable: true,
                value() {
                  reads += 1;

                  return null;
                },
              },
        );

        try {
          runtimeConfigDigest(loaded);
        } catch (error) {
          rejected = error instanceof Error ? error : new Error(String(error));
        }
      } finally {
        if (previous) Object.defineProperty(prototype, 'toJSON', previous);
        else Reflect.deleteProperty(prototype, 'toJSON');
      }

      expect(rejected?.message).toContain('serialization hook');
      expect(reads).toBe(0);
      expect(runtimeConfigDigest(loaded)).toBe(original);
    }
  }
});

test('config digest keeps mutable callers and fresh YAML revisions current', async () => {
  const root = await fixtureRoot();

  const first = loadRuntimeConfig(root),
    firstDigest = runtimeConfigDigest(first);

  const mutable = mutableJsonConfigClone(first);
  expect(runtimeConfigDigest(mutable)).toBe(firstDigest);
  setFixtureField(mutable, 'config_revision', mutable.config_revision + 1);
  expect(runtimeConfigDigest(mutable)).not.toBe(firstDigest);
  const yaml = await readFile(path.join(root, 'agent-runtime.config.v1.yaml'), 'utf8');
  await writeFile(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    yaml.replace(/config_revision: \d+/, `config_revision: ${first.config_revision + 1}`),
  );
  const current = loadRuntimeConfig(root);
  expect(current).not.toBe(first);
  expect(current.config_revision).toBe(first.config_revision + 1);
  expect(runtimeConfigDigest(current)).not.toBe(firstDigest);
  expect(runtimeConfigDigest(first)).toBe(firstDigest);
});

type FixtureJsonValue =
  | string
  | number
  | boolean
  | null
  | undefined
  | readonly FixtureJsonValue[]
  | { readonly [key: string]: FixtureJsonValue };

function fixtureJsonValue(value: unknown): FixtureJsonValue {
  if (Array.isArray(value)) return value.map((item) => fixtureJsonValue(item));

  if (value === null || value === undefined || isStringValue(value) || isNumberValue(value) || isBooleanValue(value))
    return value;

  if (isObjectValue(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, item]): [string, FixtureJsonValue] => [key, fixtureJsonValue(item)]),
    );

  throw new Error('fixture value is not a JSON value');
}

function replaceRuntimeDirectory(value: unknown, from: string, to: string): FixtureJsonValue {
  if (isStringValue(value)) return value.replaceAll(from, to);

  if (Array.isArray(value)) return value.map((item) => replaceRuntimeDirectory(item, from, to));

  if (value && isObjectValue(value)) {
    const entries: [string, unknown][] = Object.entries(value);

    return Object.fromEntries(
      entries.map(([key, item]): [string, FixtureJsonValue] => [key, replaceRuntimeDirectory(item, from, to)]),
    );
  }

  if (value === null || value === undefined || isNumberValue(value) || isBooleanValue(value)) return value;

  throw new Error('fixture value is not a JSON value');
}

function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing fixture value: ${label}`);

  return value;
}

function malformedJson(value: unknown): FixtureJsonValue {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) throw new Error('fixture cannot be serialized as JSON');
  const parsed: unknown = JSON.parse(serialized);

  return fixtureJsonValue(parsed);
}

function record(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`fixture is not a record: ${label}`);

  return value;
}

function setMalformedPath(root: unknown, pathParts: readonly (string | number)[], value: unknown): void {
  let parent: unknown = root;

  for (const part of pathParts.slice(0, -1)) {
    if (isNumberValue(part)) {
      if (!Array.isArray(parent)) throw new Error('fixture path is not an array');
      parent = required(parent[part], `array index ${part}`);
    } else {
      parent = required(record(parent, part)[part], `record key ${part}`);
    }
  }

  const key = required(pathParts.at(-1), 'final path segment');

  if (isNumberValue(key)) {
    if (!Array.isArray(parent)) throw new Error('fixture path is not an array');
    parent[key] = value;
  } else {
    record(parent, key)[key] = value;
  }
}

function malformedPath(root: unknown, pathParts: readonly string[]): unknown {
  let value = root;

  for (const key of pathParts) value = record(value, key)[key];

  return value;
}

function requiredStringArray(value: unknown, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`fixture field is not a string array: ${label}`);
  const items: unknown[] = value;
  const strings: string[] = [];

  for (const item of items) {
    if (!isStringValue(item)) throw new Error(`fixture field is not a string array: ${label}`);
    strings.push(item);
  }

  return strings;
}

function unknownArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`fixture field is not an array: ${label}`);
  const items: unknown[] = value;

  return items;
}

function schemaRequiredFields(jsonText: string): string[] {
  const schema: unknown = JSON.parse(jsonText);

  return requiredStringArray(record(schema, 'schema')['required'], 'schema.required');
}

function fixtureProject(config: AgentRuntimeConfig, excluded?: string): string {
  const team = required(config.teams['default-development'], 'default team');

  return required(
    config.projects.find(
      (project) => project.project_id !== excluded && team.allowed_projects.includes(project.project_id),
    ),
    'registered, allowed fixture project',
  ).project_id;
}

function setFixtureField<T extends object, Key extends keyof T>(target: T, key: Key, value: T[Key]): void {
  if (!Reflect.set(target, key, value)) throw new Error(`fixture field is not writable: ${String(key)}`);
}

function applyBindingMismatch(
  binding: WorkflowBinding,
  field: string,
  value: unknown,
  config: AgentRuntimeConfig,
): void {
  if (field === 'team' && isStringValue(value)) setFixtureField(binding, 'team', value);
  else if (field === 'work_item_kinds' && unknownArray(value, field).every((item) => item === 'feature'))
    setFixtureField(binding, 'work_item_kinds', ['feature']);
  else if (field === 'intents' && unknownArray(value, field).every((item) => item === 'implementation_change'))
    setFixtureField(binding, 'intents', ['implementation_change']);
  else if (field === 'projects') setFixtureField(binding, 'projects', [fixtureProject(config, fixtureProject(config))]);
  else if (field === 'risks' && unknownArray(value, field).every((item) => item === 'security'))
    setFixtureField(binding, 'risks', ['security']);
  else if (field === 'labels' && unknownArray(value, field).every((item) => item === 'urgent'))
    setFixtureField(binding, 'labels', ['urgent']);
  else throw new Error(`unsupported binding mismatch fixture: ${field}`);
}

function mutableClone<T>(value: T): T {
  return structuredClone(value);
}

function mutableJsonConfigClone(value: unknown): AgentRuntimeConfig {
  return mutableClone(validateRuntimeConfig(malformedJson(value)));
}

function portableRuntimeConfigText(yaml: string): string {
  const sourceConfig = parseRuntimeConfigYaml(yaml);

  const config = mutableClone(
    validateRuntimeConfig(replaceRuntimeDirectory(sourceConfig, fixtureBundle, 'vida-agent')),
  );

  if (config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Portable YAML fixture requires v1 config');
  setFixtureField(config, 'config_id', 'creatio-sample');
  setFixtureField(config.repository, 'repository_id', 'creatio-sample');
  setFixtureField(config.repository, 'title', 'creatio-sample repository');
  setFixtureField(config.paths, 'processing_scope', 'whole_repository');

  if (!configuredRoot) setFixtureField(required(config.projects[0], 'first project'), 'project_root', 'project/3mob');

  if (!config.projects.some((project) => project.project_id === 'refactoring')) {
    const project = mutableClone(required(config.projects[0], 'first project'));
    setFixtureField(project, 'project_id', 'refactoring');
    setFixtureField(project, 'title', 'Refactoring fixture');
    setFixtureField(project, 'prefix', 'REFACTORING');
    setFixtureField(project, 'project_root', 'project/refactoring');
    setFixtureField(project, 'code_selectors', ['project/refactoring/**']);
    setFixtureField(project, 'delivery_group', 'refactoring');

    if (project.path_overrides) setFixtureField(project.path_overrides, 'project_root', project.project_root);
    setFixtureField(config, 'projects', [...config.projects, project]);
  }

  if (!config.integrations.providers.some((provider) => provider.project_id === 'refactoring')) {
    setFixtureField(config.integrations, 'providers', [
      ...config.integrations.providers,
      {
        id: 'internal-refactoring',
        provider: 'internal',
        project_id: 'refactoring',
        tenant_id: 'fixture',
        namespace: 'refactoring',
      },
    ]);
  }

  for (const team of Object.values(config.teams)) {
    const allowedProjects = team.allowed_projects.map((project) =>
      project === sourceConfig.repository.repository_id ? config.repository.repository_id : project,
    );

    if (!allowedProjects.includes('refactoring')) allowedProjects.push('refactoring');
    setFixtureField(team, 'allowed_projects', allowedProjects);
  }

  const registry = config.research_decision.registry;
  const registryWithoutDigest = Object.fromEntries(Object.entries(registry).filter(([key]) => key !== 'digest'));
  setFixtureField(registry, 'digest', canonicalJsonDigest(registryWithoutDigest));

  return stringifyYaml(config, { lineWidth: 0 });
}

async function fixtureRoot(yaml: string = authorityText): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'runtime-yaml-v1-'));
  temporaryRoots.push(root);
  await Promise.all([
    mkdir(path.join(root, '.git'), { recursive: true }),
    mkdir(path.join(root, fixtureBundle), { recursive: true }),
  ]);
  await mkdir(path.join(root, 'docs/creatio'), { recursive: true });
  await Promise.all([
    writeFile(path.join(root, 'AGENTS.md'), 'fixture policy\n'),
    writeFile(path.join(root, 'AGENT.sidecar.md'), 'fixture sidecar\n'),
    writeFile(path.join(root, 'docs/creatio/map.md'), 'fixture map\n'),
    mkdir(path.join(root, fixtureBundle, 'instructions'), { recursive: true }),
    writeFile(path.join(root, fixtureBundle, 'TESTING.md'), 'fixture testing\n'),
    writeFile(path.join(root, 'agent-runtime.config.v1.yaml'), yaml),
  ]);

  return root;
}

async function configuredOperationVariant(id: string, field: string, value: unknown): Promise<AgentRuntimeConfig> {
  const document = mutableClone(parseRuntimeConfigYaml(authorityText));

  if (field === 'missing')
    setFixtureField(
      document.operations,
      'registry',
      document.operations.registry.filter((entry) => entry.id !== id),
    );
  else {
    const entry = document.operations.registry.find((candidate) => candidate.id === id);

    if (!entry) throw new Error(`configured operation fixture is missing: ${id}`);

    if (!Reflect.set(entry, field, value)) throw new Error(`configured operation fixture cannot set: ${field}`);
  }

  return loadRuntimeConfigSource(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));
}

function hasWorkflowThenMethod(
  descriptor: PropertyDescriptor | undefined,
): descriptor is Omit<PropertyDescriptor, 'value'> & { value: typeof Workflow.prototype.then } {
  return (
    descriptor !== undefined && descriptor.value instanceof Function && descriptor.value === Workflow.prototype.then
  );
}

async function expectYamlFailure(transform: (yaml: string) => string, pattern: RegExp): Promise<void> {
  const transformed = transform(authorityText);
  expect(transformed).not.toBe(authorityText);
  const root = await fixtureRoot(transformed);
  expect(() => loadRuntimeConfig(root)).toThrow(pattern);
}

afterAll(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { recursive: true, force: true })));
}, 300_000);

describe('one strict YAML authority', () => {
  test('validates exact repair target bytes without granting runtime config authority', () => {
    const source = loadRuntimeConfigSource(repositoryRoot);
    const target = validateRuntimeConfigRepairTargetBytes(Buffer.from(authorityText, 'utf8'), repositoryRoot);
    expect(runtimeConfigDigest(target)).toBe(runtimeConfigDigest(source));
    expect(target).not.toBe(source);
    expect(() => assertLoadedRuntimeConfig(target, repositoryRoot)).toThrow(/must come from loadRuntimeConfig/);
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(authorityText, 'utf8')]);
    expect(runtimeConfigDigest(validateRuntimeConfigRepairTargetBytes(withBom, repositoryRoot))).toBe(
      runtimeConfigDigest(source),
    );
    expect(() => validateRuntimeConfigRepairTargetBytes(Uint8Array.of(0xc3, 0x28), repositoryRoot)).toThrow();
    expect(() => validateRuntimeConfigRepairTargetBytes(Buffer.alloc(4 * 1024 * 1024 + 1), repositoryRoot)).toThrow(
      /too large/,
    );
    expect(() => validateRuntimeConfigRepairTargetBytes(Buffer.from(authorityText), '.')).toThrow(/absolute/);
    expect(() =>
      validateRuntimeConfigRepairTargetBytes(
        Buffer.from(authorityText.replace('AgentRuntimeConfig/v1', 'AgentRuntimeConfig/v2'), 'utf8'),
        repositoryRoot,
      ),
    ).toThrow();
  });

  test('current v1 permits a relocated bundle with coherent contained roots', () => {
    const config = mutableClone(loadRuntimeConfigSource(repositoryRoot));
    setFixtureField(config, 'runtime', {
      bundle: 'tools/agents',
      schema_root: 'tools/agents/schemas',
      instruction_root: 'tools/agents/instructions',
      tooling_root: 'tools/agents/tooling',
    });
    setFixtureField(config.verification.differential.oracle, 'module', 'verification/reference.cjs');
    expect(validateRuntimeConfigSource(config).runtime.bundle).toBe('tools/agents');

    for (const invalid of ['tools/agents-other/instructions', '../instructions', 'tools/agents/../outside']) {
      expect(() =>
        validateRuntimeConfigSource({
          ...config,
          runtime: { ...config.runtime, instruction_root: invalid },
        }),
      ).toThrow();
    }

    expect(() =>
      validateRuntimeConfigSource({
        ...config,
        runtime: { ...config.runtime, schema_root: 'elsewhere/schemas' },
      }),
    ).toThrow(/GAP-RTNEW-ISOLATION/);
    setFixtureField(config.verification.differential.oracle, 'module', '../outside.cjs');
    expect(() => validateRuntimeConfigSource(config)).toThrow();
  });

  test('loads, freezes, caches, and digests the fixed authority', () => {
    const config = loadRuntimeConfig(repositoryRoot);
    expect(config.schema).toBe('AgentRuntimeConfig/v1');
    expect(config.version).toBe(1);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(required(config.workflows.bug_fix, 'bug-fix workflow').stages)).toBe(true);
    expect(loadRuntimeConfig(repositoryRoot)).toBe(config);
    expect(runtimeConfigDigest(config)).toMatch(/^[a-f0-9]{64}$/);
    expect(resolveAgentRoleProfile(repositoryRoot, 'researcher')).toBe(
      required(config.agents.profiles['researcher'], 'researcher profile'),
    );
  });

  test('reloads changed root YAML bytes before returning an authorized config', async () => {
    const root = await fixtureRoot();
    const first = loadRuntimeConfigSource(root);

    const changed = authorityText.replace(
      /^config_revision: (\d+)$/m,
      (_, revision) => `config_revision: ${Number(revision) + 1}`,
    );

    expect(changed).not.toBe(authorityText);
    await writeFile(path.join(root, 'agent-runtime.config.v1.yaml'), changed);
    const next = loadRuntimeConfigSource(root);
    expect(next).not.toBe(first);
    expect(next.config_revision).toBe(first.config_revision + 1);
    expect(runtimeConfigDigest(next)).not.toBe(runtimeConfigDigest(first));
    expect(loadRuntimeConfigSource(root)).toBe(next);
    expect(() => assertLoadedRuntimeConfig(next, root)).not.toThrow();
  });

  test('ignores environment, caller CWD, and alternate-file selectors', async () => {
    const expectedConfigId = parseRuntimeConfigYaml(authorityText).config_id;
    const originalCwd = process.cwd.bind(process);
    const prior = process.env.AGENT_RUNTIME_CONFIG;
    const outside = await mkdtemp(path.join(tmpdir(), 'runtime-cwd-'));
    temporaryRoots.push(outside);
    process.env.AGENT_RUNTIME_CONFIG = path.join(outside, 'malicious.yaml');
    process.cwd = () => outside;

    try {
      expect(loadRuntimeConfig(repositoryRoot).config_id).toBe(expectedConfigId);
      expect(() => loadRuntimeConfig('.')).toThrow(/absolute/);
    } finally {
      process.cwd = originalCwd;

      if (prior === undefined) delete process.env.AGENT_RUNTIME_CONFIG;
      else process.env.AGENT_RUNTIME_CONFIG = prior;
    }
  });

  test('rejects duplicate keys, aliases, anchors, merge keys, and custom tags', async () => {
    await expectYamlFailure((yaml) => yaml + '\nschema: AgentRuntimeConfig/v1\n', /duplicate|Map keys/i);
    await expectYamlFailure(
      (yaml) => yaml.replace('schema: AgentRuntimeConfig/v1', 'schema: &identity AgentRuntimeConfig/v1'),
      /anchors/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('schema: AgentRuntimeConfig/v1', 'schema: *identity'),
      /aliases are forbidden/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('schema: AgentRuntimeConfig/v1', 'schema: !runtime AgentRuntimeConfig/v1'),
      /tags|tag/i,
    );
    await expectYamlFailure((yaml) => yaml + '\n<<: { forbidden: true }\n', /merge keys are forbidden/i);

    expect(() => parseRuntimeConfigDocument('items: [&item value]')).toThrow(/anchors are forbidden/i);
    expect(() => parseRuntimeConfigDocument('items: [!!str value]')).toThrow(/explicit\/custom tags are forbidden/i);
  });

  test('reports noncanonical numbers as numeric errors when capturing a config', () => {
    expect(() => snapshotRuntimeConfig({ value: Number.MAX_SAFE_INTEGER + 1 })).toThrow(
      /runtime config\.value must contain canonical JSON numbers/u,
    );
  });

  test('parses explicit empty documents and preserves the default path label', () => {
    for (const raw of ['', '---\n']) expect(parseRuntimeConfigDocument(raw)).toBeNull();
    expect(resolveConfigPath(repositoryRoot, 'AGENTS.md')).toBe(path.join(repositoryRoot, 'AGENTS.md'));
  });

  test('rejects a composer contract failure before consuming a missing document', () => {
    const compose = spyOn(Composer.prototype, 'compose').mockImplementation(function* () {
      yield* [];
    });

    try {
      let failure: unknown;

      try {
        parseRuntimeConfigDocument('schema: AgentRuntimeConfig/v1\n');
      } catch (error) {
        failure = error;
      }

      expect(failure instanceof RuntimeConfigError && failure.message === 'runtime YAML document is unavailable').toBe(
        true,
      );
    } finally {
      compose.mockRestore();
    }
  });

  test('denies caller-owned workflow outputs that drift between producer and availability admission', async () => {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflowId = 'implementation_new';
    const workflow = required(candidate.workflows[workflowId], 'implementation workflow');

    const producer = required(
      workflow.stages.find((stage) => stage.id === 'synthesize_task'),
      'task synthesizer',
    );

    expect(producer.assignments).toHaveLength(1);
    const original = producer.produces;
    let reads = 0;
    Object.defineProperty(producer, 'produces', {
      enumerable: true,
      get() {
        // Assignment, declared-artifact, producer-map, and availability reads see valid arrays.
        return ++reads === 3 ? [] : original;
      },
    });
    const failure = await rejectionReason(Promise.resolve().then(() => validateWorkflowConfiguration(candidate)));
    expect(failure).toBeInstanceOf(RuntimeConfigError);
    expect(failure).toHaveProperty(
      'message',
      `workflow ${workflowId} consumes DevelopmentTaskPacket/v1 without a causal producer`,
    );
    expect(reads).toBe(4);
  });

  test('rejects a schema-shaped context skill ref containing traversal dots', () => {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(candidate.workflows.information_research_light, 'research workflow');
    const stage = required(workflow.stages[0], 'research stage');
    setFixtureField(stage, 'context_skill_refs', ['.codex/skills/a..b/SKILL.md']);
    expect(() => validateRuntimeConfigSource(candidate)).toThrow(
      `workflow information_research_light stage ${stage.id} has an unsafe context skill ref`,
    );
  });

  test('rejects a literal credential in a schema-permitted dynamic role key', () => {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const team = required(candidate.teams['default-development'], 'development team');
    setFixtureField(team.roles, 'token', 'not-an-opaque-secret');
    expect(() => validateRuntimeConfigSource(candidate)).toThrow(
      '$.teams.default-development.roles.token must be an opaque secret reference',
    );
  });

  test('loads and compiles legacy workflow configuration without the new prewrite stage for read-only inspection', async () => {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflowIds = ['implementation_new', 'implementation_change', 'bug_fix', 'task_execution'];

    for (const workflowId of workflowIds) {
      const workflow = required(candidate.workflows[workflowId], workflowId);

      const developer = required(
        workflow.stages.find((stage) => stage.kind === 'develop'),
        'developer',
      );

      setFixtureField(
        workflow,
        'stages',
        workflow.stages.filter((stage) => stage.id !== 'review_source_prewrite'),
      );
      setFixtureField(
        workflow,
        'edges',
        workflow.edges.filter(([from, to]) => from !== 'review_source_prewrite' && to !== 'review_source_prewrite'),
      );
      setFixtureField(developer, 'required_after', ['synthesize_task']);
      setFixtureField(workflow, 'edges', [...workflow.edges, ['synthesize_task', developer.id]]);
    }

    const legacyConfig = loadRuntimeConfig(await fixtureRoot(stringifyYaml(candidate)));

    for (const workflowId of workflowIds) {
      for (const risks of [[], ['high']]) {
        const compiled = compileDevelopmentWorkflow(legacyConfig, 'default-development', workflowId, risks);
        expect(compiled.waves.flat().some((stage) => stage.id === 'review_source_prewrite')).toBe(false);
      }
    }
  });

  test('rejects a read-only bypass shape when security filter moved to the whole stage', async () => {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));

    const stage = required(
      required(candidate.workflows.implementation_new, 'implementation workflow').stages.find(
        (value) => value.id === 'review_source_prewrite',
      ),
      'prewrite stage',
    );

    setFixtureField(stage, 'risk_flags', ['security', 'data_loss', 'migration', 'high']);
    Reflect.deleteProperty(
      required(
        stage.assignments.find((assignment) => assignment.role === 'security-prewriter'),
        'security prewriter',
      ),
      'risk_flags',
    );
    const root = await fixtureRoot(stringifyYaml(candidate));
    expect(() => loadRuntimeConfig(root)).toThrow(
      /permits only the exact configured read-only source planner|cannot produce its stage artifacts/,
    );
  });

  test('rejects unknown fields, malformed scalars, unsafe paths, and literal credentials', async () => {
    await expectYamlFailure((yaml) => yaml + '\nunknown_setting: true\n', /additional properties|validation failed/i);

    for (const [needle, inserted] of [
      ['  checkpoint_name: resume.json', '  derived_root: .planning/agent-flow'],
      [/^  processing_scope: .+$/m, '  shared_path_keys: []'],
      [/^    delivery_group: .+$/m, '    dashboard_port: 6422'],
      ['      mutation_scope: repository_source', '      ponytail: full'],
      ['observability:\n', '  schema: AgentTracePolicy/v1\n  capture_payloads: false\n  trace_fields: []'],
    ] as const) {
      await expectYamlFailure((yaml) => {
        expect(yaml).not.toContain(inserted);
        const transformed = yaml.replace(needle, (matched) => matched.trimEnd() + '\n' + inserted + '\n');
        expect(transformed).toContain(inserted);

        return transformed;
      }, /additional properties|validation failed/i);
    }

    await expectYamlFailure((yaml) => {
      const config: unknown = malformedJson(parseRuntimeConfigYaml(yaml));
      setMalformedPath(config, ['work_items', 'types', 'epic'], { level: 0, child_kinds: [] });

      return stringifyYaml(config, { lineWidth: 0 });
    }, /additional properties|validation failed/i);
    await expectYamlFailure(
      (yaml) => yaml.replace(/config_revision: \d+/, 'config_revision: wrong'),
      /integer|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('sidecar: AGENT.sidecar.md', 'sidecar: ../AGENT.sidecar.md'),
      /repository-relative|unsafe path/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace(/(\r?\n)    schema_text:/, '$1    actions: []$1    schema_text:'),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace(/(\r?\n)    sandbox:/, '$1      require_result: true$1    sandbox:'),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) =>
        yaml.replace(
          /(\r?\n)    hitl:/,
          '$1    memory:$1      store_id: candidate-storage$1      provider: libsql$1    hitl:',
        ),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace(/(\r?\n)governance:/, '$1secrets:$1  references: []$1governance:'),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('description: Configured develop role.', 'description: token=PLAINTEXT'),
      /opaque secret|literal|credential/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('description: Configured develop role.', 'description: Bearer AbCdEfGh'),
      /opaque secret|literal|credential/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('https://', 'https://user:password@'),
      /opaque secret|literal|credential/i,
    );
  });

  test('removed component settings are absent and not needed by any consumer', async () => {
    const removed = [
      'config/agent-profiles.v1.json',
      'config/authorization/cedar-policy.v1.cedar',
      'config/authorization/cedar-schema.v1.json',
      'config/governance/edictum-policy.v1.json',
      'config/integrations/edictum-workflow.v1.yml',
      'config/orchestration/mastra-policy.v1.json',
      'config/platform-knowledge.sources.json',
      'config/runtime-operations.v1.json',
    ];

    for (const removedPath of removed) {
      await Promise.resolve(
        expect(readFile(path.join(packageRoot, removedPath))).rejects.toMatchObject({ code: 'ENOENT' }),
      );
    }

    expect(loadRuntimeConfig(repositoryRoot).authorization.cedar.policy).toContain('permit');
  });
});

describe('profiles, work items, teams, and workflow graphs', () => {
  test('opt-in Luna max survives config loading and session assignment formation', async () => {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));

    const lunaIds = Object.entries(candidate.agents.profiles)
      .filter(([, profile]) => profile.model === 'gpt-6-luna')
      .map(([id, profile]) => {
        setFixtureField(profile, 'reasoning', 'max');

        return id;
      });

    expect(lunaIds).toContain('researcher');
    const root = await fixtureRoot(stringifyYaml(candidate, { lineWidth: 0 }));
    const config = loadRuntimeConfig(root);

    for (const id of lunaIds) expect(resolveAgentRoleProfile(root, id).reasoning).toBe('max');

    const selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'research',
      intent: 'information_research',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    const handoff = prepareSessionWorkflowHandoffFromConfig(config, selection, {
      work_id: 'work-luna',
      attempt: 1,
      scope_digest: 'a'.repeat(64),
    });

    const actions = handoff.actions.filter((action) => action.model === 'gpt-6-luna');
    expect(actions.length).toBeGreaterThan(0);

    for (const action of actions) {
      expect(action.reasoning).toBe('max');
      expect(action.resolved_profile.reasoning).toBe('max');
      expect(action.resolved_profile.mutation_scope).toBe('none');
    }

    for (const [field, value, message] of [
      ['model', 'other', /gpt-6-luna/],
      ['reasoning', 'high', /xhigh|max/],
      ['execution_mode', 'standard', /fast/],
      ['mutation_scope', 'repository_source', /mutation scope|read-only/],
      ['tools_policy', 'missing', /tool policy/],
      ['egress_policy', 'missing', /egress policy/],
    ] as const) {
      const invalid = mutableClone(candidate);
      Reflect.set(required(invalid.agents.profiles.researcher, 'researcher'), field, value);
      const invalidRoot = await fixtureRoot(stringifyYaml(invalid, { lineWidth: 0 }));
      expect(() => loadRuntimeConfig(invalidRoot)).toThrow(message);
    }
  });

  test('uses Luna xhigh fast for every research profile', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const id of ['researcher', 'web-researcher', 'codebase-mapper']) {
      expect(config.agents.profiles[id]).toMatchObject({
        model: 'gpt-6-luna',
        reasoning: 'xhigh',
        execution_mode: 'fast',
        mutation_scope: 'none',
      });
    }
  });
  test('uses Luna max default for the stage-4 blind architect', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(config.agents.profiles.architect).toMatchObject({
      model: 'gpt-6-luna',
      reasoning: 'max',
      execution_mode: 'standard',
      mutation_scope: 'none',
      tools_policy: 'read_only',
      egress_policy: 'official_docs',
    });
  });

  test('normalizes universal Azure, Jira, and internal work item kinds', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(resolveProviderWorkItemKind(config, 'azure', 'Product Backlog Item')).toBe('pbi');
    expect(resolveProviderWorkItemKind(config, 'azure', 'Bug')).toBe('bug');
    expect(resolveProviderWorkItemKind(config, 'jira', 'Story')).toBe('story');
    expect(resolveProviderWorkItemKind(config, 'jira', 'Epic')).toBe('epic');
    expect(resolveProviderWorkItemKind(config, 'internal', 'Research')).toBe('research');
    expect(() => resolveProviderWorkItemKind(config, 'jira', 'Unknown')).toThrow(/not registered/);
  });

  test('blocks duplicate post-write validator roles only when both assignments are effective', async () => {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(candidate.workflows.task_execution, 'task workflow');

    const validation = required(
      workflow.stages.find(({ id }) => id === 'validate_focused'),
      'focused validation stage',
    );

    const repeated = required(
      validation.assignments.find(({ role }) => role === 'correctness-validator'),
      'focused correctness validator',
    );

    const tester = required(
      workflow.stages.find(({ id }) => id === 'test_task'),
      'tester stage',
    );

    setFixtureField(repeated, 'risk_flags', ['security']);

    const followup: typeof validation = {
      ...structuredClone(validation),
      id: 'validate_followup',
      mode: 'single',
      assignments: [{ role: repeated.role, profile: repeated.profile }],
      required_after: [validation.id],
    };

    setFixtureField(workflow, 'stages', [...workflow.stages, followup]);
    setFixtureField(tester, 'required_after', [...tester.required_after, followup.id]);
    setFixtureField(workflow, 'edges', [...workflow.edges, [validation.id, followup.id], [followup.id, tester.id]]);
    const root = await fixtureRoot(stringifyYaml(candidate, { lineWidth: 0 }));
    const config = loadRuntimeConfig(root);
    const ordinary = compileDevelopmentWorkflow(config, 'default-development', 'task_execution');
    expect(
      ordinary.waves
        .flat()
        .filter((stage) => stage.produces.includes('ValidationReceipt/v1'))
        .flatMap((stage) => stage.assignments.map(({ role }) => role)),
    ).toEqual(['requirements-validator', 'correctness-validator']);
    expect(() => compileDevelopmentWorkflow(config, 'default-development', 'task_execution', ['security'])).toThrow(
      'workflow task_execution requires distinct effective validation receipt roles',
    );
  });

  test('selects each intent deterministically', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const cases: readonly [WorkItemKind, FlowIntent, string][] = [
      ['research', 'information_research', 'information_research_light'],
      ['bug', 'bug_fix', 'bug_fix'],
      ['feature', 'implementation_new', 'implementation_new'],
      ['story', 'implementation_change', 'implementation_change'],
      ['task', 'task_execution', 'task_execution'],
    ];

    for (const [kind, intent, expected] of cases) {
      const selection = selectWorkflow(config, {
        team: 'default-development',
        kind,
        intent,
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      });

      expect(selection.workflow_id).toBe(expected);
    }
  });
  test.each([
    ['missing', null],
    ['tool', 'runtime.write'],
    ['governance_stage', 'source-write'],
    ['evidence_class', 'Runtime'],
    ['profile', 'researcher'],
  ])('direct workflow selection rejects incompatible %s operation declaration', async (field, value) => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const current = await configuredOperationVariant('selectWorkflow', field, value);
    expect(() =>
      selectWorkflowSource(current, {
        team: 'default-development',
        kind: 'bug',
        intent: 'bug_fix',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      }),
    ).toThrow(/configured operation.*unavailable: selectWorkflow/);
  });
  test('operation lookup rejects forged configuration and selects the requested registry entry', () => {
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));
    const forged = parseRuntimeConfigYaml(authorityText);
    expect(() =>
      requireConfiguredOperation(forged, 'selectWorkflow', 'runtime.read', 'read-evidence', 'Decision'),
    ).toThrow(/must come from loadRuntimeConfig/);
    expect(
      requireConfiguredOperation(sourceConfig, 'selectWorkflow', 'runtime.read', 'read-evidence', 'Decision').id,
    ).toBe('selectWorkflow');
  });
  test('direct packet construction rejects a forged configuration before reading packet fields', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const forged = parseRuntimeConfigYaml(authorityText);

    const unreadPacket = {
      packet_id: 'unread-packet',
      work_item_id: 'unread-work',
      team_id: 'default-development',
      workflow_id: 'bug_fix',
      work_item: { kind: 'bug', intent: 'bug_fix', project: fixtureProject(config), risk_flags: [], labels: [] },
      attempt: 1,
      risk_flags: [],
      objective: 'unread objective',
      acceptance: [],
      in_scope: [],
      out_of_scope: [],
      owned_paths: [],
      affected_symbols: [],
      skill_refs: [],
      documentation_refs: [],
      code_evidence_refs: [],
      research_artifact_refs: [],
      diagnostics: [],
      failed_approaches: [],
      prohibited_patterns: [],
      implementation_constraints: [],
      security_constraints: [],
      expected_tests: [],
      delivery_conditions: [],
      source_revision: 'fixture',
      lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
    } satisfies DevelopmentTaskPacketInput;

    Object.defineProperty(unreadPacket, 'packet_id', {
      configurable: true,
      get() {
        throw new Error('packet fields must not be read');
      },
    });
    expect(() => buildDevelopmentTaskPacketSource(forged, unreadPacket)).toThrow(/must come from loadRuntimeConfig/);
  });
  test('configuration rejects operation IDs without an executable consumer', () => {
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    setFixtureField(document.operations, 'registry', [
      ...document.operations.registry,
      {
        ...required(document.operations.registry[0], 'first operation'),
        id: 'unimplementedOperation',
      },
    ]);
    expect(() => validateRuntimeConfigSource(document)).toThrow(
      'operation unimplementedOperation has no runtime consumer',
    );
  });
  test('keeps approval admission in Mastra HITL and rejects a second Edictum required-for list', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(config.governance.edictum.approval).toEqual({ clock_skew_ms: 60000, max_age_ms: 300000 });
    expect(config.orchestration.mastra.hitl.approval_required_for).toEqual(['source.write', 'delivery.execute']);
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    const malformed = malformedJson(document);
    setMalformedPath(malformed, ['governance', 'edictum', 'approval', 'required_for'], ['runtime.write']);
    expect(() => validateRuntimeConfigSource(malformed)).toThrow(/additional properties|validation failed/i);
  });
  test.each([
    ['missing', 'unregistered', 'runtime.read', 'read-evidence', 'Decision'],
    ['tool', 'selectWorkflow', 'runtime.write', 'read-evidence', 'Decision'],
    ['stage', 'selectWorkflow', 'runtime.read', 'source-write', 'Decision'],
    ['evidence', 'selectWorkflow', 'runtime.read', 'read-evidence', 'Runtime'],
  ] as const)('operation lookup rejects %s mismatch', (_kind, id, tool, stage, evidence) => {
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));
    expect(() => requireConfiguredOperation(sourceConfig, id, tool, stage, evidence)).toThrow(
      'configured operation is unavailable: ' + id,
    );
  });
  test('enforces project and work item kind allowlists before workflow selection', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const base: WorkItemSelection = {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    expect(() => selectWorkflow(config, { ...base, project: 'unregistered-project' })).toThrow(
      /project is not allowed/,
    );
    const forged = mutableJsonConfigClone(config);
    setFixtureField(forged, 'workflow_bindings', [
      {
        id: 'forged-binding',
        priority: 0,
        team: 'default-development',
        work_item_kinds: ['bug'],
        intents: ['bug_fix'],
        projects: ['*'],
        risks: ['*'],
        labels: [],
        workflow: 'bug_fix',
      },
      ...forged.workflow_bindings,
    ]);
    expect(() => selectWorkflow(forged, { ...base })).toThrow(/loadRuntimeConfig/);
  });

  test.each([
    ['team', 'shadow-development'],
    ['work_item_kinds', ['feature']],
    ['intents', ['implementation_change']],
    ['projects', undefined],
    ['risks', ['security']],
    ['labels', ['urgent']],
  ] as const)('workflow selection skips a higher-priority binding with mismatched %s', async (field, value) => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    setFixtureField(
      document.teams,
      'shadow-development',
      mutableClone(required(document.teams['default-development'], 'default team')),
    );

    const shadowBinding = mutableClone(
      required(
        document.workflow_bindings.find((binding) => binding.id === 'bug-default'),
        'bug binding',
      ),
    );

    setFixtureField(shadowBinding, 'id', 'shadow-bug');
    setFixtureField(shadowBinding, 'priority', 5);
    applyBindingMismatch(shadowBinding, field, value, document);
    setFixtureField(document, 'workflow_bindings', [...document.workflow_bindings, shadowBinding]);
    const current = loadRuntimeConfigSource(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));
    expect(
      selectWorkflowSource(current, {
        team: 'default-development',
        kind: 'bug',
        intent: 'bug_fix',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      }).binding_id,
    ).toBe('bug-default');
  });

  test('workflow selection sorts matching bindings by configured priority', async () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    setFixtureField(document, 'workflow_bindings', [
      ...document.workflow_bindings,
      {
        ...mutableClone(
          required(
            document.workflow_bindings.find((binding) => binding.id === 'bug-default'),
            'bug binding',
          ),
        ),
        id: 'priority-bug',
        priority: 5,
      },
    ]);
    const current = loadRuntimeConfigSource(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));
    expect(
      selectWorkflowSource(current, {
        team: 'default-development',
        kind: 'bug',
        intent: 'bug_fix',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      }).binding_id,
    ).toBe('priority-bug');
  });
  test('workflow selection rejects malformed input and an unavailable team', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));

    const selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    const invalidSelection = { ...selection };
    Reflect.set(invalidSelection, 'kind', 'unknown');
    expect(() => selectWorkflowSource(sourceConfig, invalidSelection)).toThrow(
      'workflow selection work item kind is invalid',
    );
    let missingTeamFailure: unknown;

    try {
      selectWorkflowSource(sourceConfig, { ...selection, team: 'missing-team' });
    } catch (error) {
      missingTeamFailure = error;
    }

    expect(
      missingTeamFailure instanceof RuntimeConfigError &&
        missingTeamFailure.message === 'workflow selection team is unavailable',
    ).toBe(true);
  });
  test('workflow selection distinguishes explicit risk and complete label matching', async () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));

    const bugBinding = required(
      document.workflow_bindings.find((binding) => binding.id === 'bug-default'),
      'bug binding',
    );

    setFixtureField(document, 'workflow_bindings', [
      ...document.workflow_bindings,
      {
        ...mutableClone(bugBinding),
        id: 'security-bug',
        priority: 5,
        risks: ['security'],
      },
      {
        ...mutableClone(bugBinding),
        id: 'labeled-bug',
        priority: 6,
        labels: ['urgent', 'high'],
      },
    ]);
    const current = loadRuntimeConfigSource(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));

    const selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    expect(selectWorkflowSource(current, selection).binding_id).toBe('bug-default');
    expect(selectWorkflowSource(current, { ...selection, risk_flags: ['security'] }).binding_id).toBe('security-bug');
    expect(selectWorkflowSource(current, { ...selection, labels: ['urgent'] }).binding_id).toBe('bug-default');
    expect(selectWorkflowSource(current, { ...selection, labels: ['urgent', 'high'] }).binding_id).toBe('labeled-bug');
  });

  test('configures role-specific instructions and conditional research contours', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(Object.keys(config.agents.role_instructions).sort()).toEqual(
      Object.keys(required(config.teams['default-development'], 'default team').roles).sort(),
    );
    expect(
      required(config.agents.role_instructions['developer-orchestrator'], 'developer instructions').rules.join(' '),
    ).toMatch(/immutable packet/i);
    expect(required(config.agents.role_instructions.tester, 'tester instructions').rules.join(' ')).toMatch(
      /verification commands/i,
    );
    expect(
      required(config.agents.role_instructions['delivery-agent'], 'delivery instructions').rules.join(' '),
    ).toMatch(/required receipts/i);
    const normal = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix');
    const elevated = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix', ['security']);
    expect(
      required(required(normal.waves[0], 'normal first wave')[0], 'normal first assignment group').assignments.map(
        (item) => item.role,
      ),
    ).not.toContain('security-data-researcher');
    expect(
      required(
        required(elevated.waves[0], 'elevated first wave')[0],
        'elevated first assignment group',
      ).assignments.map((item) => item.role),
    ).toContain('security-data-researcher');
  });

  test('keeps research light and source mutation developer-only', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const research = required(config.workflows.information_research_light, 'research workflow');
    expect(research.assurance_profile).toBe('research_light');
    expect(research.stages.every((stage) => ['research', 'synthesize'].includes(stage.kind))).toBe(true);

    for (const [workflowId, workflow] of Object.entries(config.workflows)) {
      const developers = workflow.stages.filter((stage) => stage.kind === 'develop');

      if (workflow.assurance_profile === 'research_light') expect(developers).toHaveLength(0);
      else {
        expect(developers).toHaveLength(1);
        expect(required(developers[0], 'developer stage').assignments).toEqual([
          { role: 'developer-orchestrator', profile: 'executor' },
        ]);
      }

      for (const stage of workflow.stages) {
        for (const assignment of stage.assignments) {
          const profile = required(config.agents.profiles[assignment.profile], `profile ${assignment.profile}`);

          if (stage.kind === 'develop' && assignment.role === 'developer-orchestrator')
            expect(profile.mutation_scope).toBe('repository_source');
          else expect(profile.mutation_scope).toBe('none');
        }
      }

      expect(workflow.max_attempts).toBeGreaterThan(0);
      expect(workflow.edges.every(([from, to]) => from !== to)).toBe(true);
      expect(compileDevelopmentWorkflow(config, 'default-development', workflowId).waves.length).toBeGreaterThan(0);
    }
  });

  test('orders validation, testing, and delivery after development', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const workflowId of ['implementation_new', 'implementation_change', 'bug_fix', 'task_execution']) {
      const compiled = compileDevelopmentWorkflow(config, 'default-development', workflowId);

      const positions = new Map(
        compiled.waves.flatMap((wave, waveIndex) => wave.map((stage) => [stage.kind, waveIndex] as const)),
      );

      expect(required(positions.get('test'), 'test stage position')).toBeGreaterThan(
        required(positions.get('develop'), 'develop stage position'),
      );
      expect(required(positions.get('validate'), 'validate stage position')).toBeGreaterThan(
        required(positions.get('develop'), 'develop stage position'),
      );
      expect(required(positions.get('deliver'), 'deliver stage position')).toBeGreaterThan(
        required(positions.get('test'), 'test stage position'),
      );
      expect(required(positions.get('deliver'), 'deliver stage position')).toBeGreaterThan(
        required(positions.get('validate'), 'validate stage position'),
      );
    }
  });

  test('rejects unsupported standalone barrier stages while preserving DAG join barriers', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const changed = malformedJson(config);
    setMalformedPath(changed, ['workflows', 'information_research_light', 'stages', 0, 'mode'], 'barrier');
    expect(() => validateRuntimeConfig(changed)).toThrow(
      /mode.*allowed values|must be equal to one of the allowed values/i,
    );
    const compiled = compileDevelopmentWorkflow(config, 'default-development', 'information_research_light');
    expect(compiled.waves.flat().some((stage) => stage.mode === 'parallel')).toBe(true);
  });

  test('rejects source-write capability on a validator', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const changed = malformedJson(config);
    setMalformedPath(changed, ['agents', 'profiles', 'reviewer-correctness', 'mutation_scope'], 'repository_source');
    expect(() => validateRuntimeConfig(changed)).toThrow(/mutation scope|outside developer/i);
  });
  test('rejects source-write tools on read-only policies', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const sourceWriteTool of ['runtime.write', 'source.write']) {
      const changed = malformedJson(config);

      const policyId = required(
        malformedPath(changed, ['agents', 'profiles', 'reviewer-correctness', 'tools_policy']),
        'reviewer tools policy',
      );

      const allowedToolsValue = malformedPath(changed, ['agents', 'tool_policies', String(policyId), 'allowed_tools']);

      if (!Array.isArray(allowedToolsValue)) throw new Error('allowed tools fixture is not an array');
      const allowedTools: unknown[] = allowedToolsValue;
      allowedTools.push(sourceWriteTool);
      expect(() => validateRuntimeConfig(changed)).toThrow(/source-write tools/i);
    }
  });
  test('requires repository references to be regular files', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const changed = malformedJson(config);
    setMalformedPath(changed, ['repository', 'sidecar'], '.git');
    expect(() => validateRuntimeConfig(changed, repositoryRoot)).toThrow(
      /required reference|regular file|directory|unsafe/i,
    );
  });

  test('rejects duplicate or incomplete current-v1 integration bindings', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const [field, message] of [
      ['id', /integration provider id is duplicated/],
      ['project_id', /integration provider project is duplicated/],
      ['namespace', /integration provider namespace is duplicated/],
    ] as const) {
      const changed = malformedJson(config);
      const providers = unknownArray(malformedPath(changed, ['integrations', 'providers']), 'integrations.providers');
      const first = record(required(providers[0], 'first provider'), 'first provider');
      setMalformedPath(changed, ['integrations', 'providers', 1, field], first[field]);
      expect(() => validateRuntimeConfigSource(changed)).toThrow(message);
    }

    const missing = malformedJson(config);
    const missingProviders = malformedPath(missing, ['integrations', 'providers']);
    const providerRows = unknownArray(missingProviders, 'integrations.providers');
    providerRows.pop();
    expect(() => validateRuntimeConfigSource(missing)).toThrow(
      /project integration binding is not configured|cover each configured project exactly once/,
    );
  });

  test('permits equal and nested project roots while retaining unique project identities', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const equal = mutableJsonConfigClone(config);
    setFixtureField(
      required(equal.projects[1], 'second project'),
      'project_root',
      required(equal.projects[0], 'first project').project_root,
    );
    expect(validateRuntimeConfigSource(equal).projects.map((project) => project.project_id)).toEqual(
      config.projects.map((project) => project.project_id),
    );

    const nested = mutableJsonConfigClone(config);
    setFixtureField(
      required(nested.projects[1], 'second project'),
      'project_root',
      required(nested.projects[0], 'first project').project_root + '/nested',
    );
    expect(required(validateRuntimeConfigSource(nested).projects[1], 'validated second project').project_root).toBe(
      required(nested.projects[0], 'first project').project_root + '/nested',
    );

    const duplicateIdentity = malformedJson(config);
    setMalformedPath(
      duplicateIdentity,
      ['projects', 1, 'project_id'],
      required(config.projects[0], 'first project').project_id,
    );
    expect(() => validateRuntimeConfigSource(duplicateIdentity)).toThrow(/duplicate project_id/);
  });

  test('compiles Mastra from the selected graph and enforces role tools', async () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const result = expectReturned(() =>
      createConfiguredMastra(repositoryRoot, {
        team_id: 'default-development',
        work_item: {
          kind: 'bug',
          intent: 'bug_fix',
          project: fixtureProject(config),
          risk_flags: [],
          labels: [],
        },
      }),
    );

    expect(result).not.toBeNull();
    expect(result).toBeTypeOf('object');
    expect(result.compiled).not.toBeNull();
    expect(result.compiled).toBeTypeOf('object');
    expect(Array.isArray(result.compiled.waves)).toBe(true);
    expect(result.hooks).not.toBeNull();
    expect(result.hooks).toBeTypeOf('object');
    expect(result.hooks.beforeToolCall).toBeTypeOf('function');
    expect(result.agentId).toBe('workflow-dispatcher');
    expect(result.workflowId).toBe('bug_fix');
    expect(result.profileId).toBe('codebase-mapper');
    expect(result.model).toBe('gpt-6-luna');
    expect(result.compiled.waves.flat().find((stage) => stage.id === 'validate_parallel')?.mode).toBe('parallel');
    const beforeToolCall = required(result.hooks.beforeToolCall, 'Mastra tool hook').bind(result.hooks);
    expect(await beforeToolCall({ toolName: 'source.write', input: undefined, context: {} })).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });
    expect(await beforeToolCall({ toolName: 'source.read', input: undefined, context: {} })).toBeUndefined();

    const research = expectReturned(() =>
      createConfiguredMastra(repositoryRoot, {
        work_item: {
          kind: 'research',
          intent: 'information_research',
          project: fixtureProject(config),
          risk_flags: [],
          labels: [],
        },
      }),
    );

    expect(research).not.toBeNull();
    expect(research).toBeTypeOf('object');
    expect(research.profileId).toBe('web-researcher');
    expect(research.hooks).not.toBeNull();
    expect(research.hooks).toBeTypeOf('object');
    expect(research.hooks.beforeToolCall).toBeTypeOf('function');
    const researchBeforeToolCall = required(research.hooks.beforeToolCall, 'research tool hook').bind(research.hooks);

    for (const url of [
      'https://alice@github.com/openai',
      'https://:secret@github.com/openai',
      'https://[malformed.example/openai',
    ]) {
      expect(await researchBeforeToolCall({ toolName: 'web.search', input: { url }, context: {} })).toEqual({
        proceed: false,
        output: 'Mastra tool denied by configured role policy',
      });
    }

    expect(
      await researchBeforeToolCall({
        toolName: 'web.search',
        input: { url: 'https://github.com/openai' },
        context: {},
      }),
    ).toBeUndefined();
    expect(
      await researchBeforeToolCall({
        toolName: 'web.search',
        input: { url: 'https://evil.example/exfiltrate' },
        context: {},
      }),
    ).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });
    expect(
      await researchBeforeToolCall({ toolName: 'web.search', input: { url: 'http://github.com/openai' }, context: {} }),
    ).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });
    expect(
      await researchBeforeToolCall({
        toolName: 'web.search',
        input: { request: { destination: 'https://evil.example/nested-exfiltrate' } },
        context: {},
      }),
    ).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });
    const cyclicDestinations: unknown[] = [];
    cyclicDestinations.push(cyclicDestinations, { url: 'https://evil.example/array-exfiltrate' });
    expect(
      await researchBeforeToolCall({
        toolName: 'web.search',
        input: cyclicDestinations,
        context: {},
      }),
    ).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });
    expect(await researchBeforeToolCall({ toolName: 'web.search', input: { query: 'openai' }, context: {} })).toEqual({
      proceed: false,
      output: 'Mastra tool denied by configured role policy',
    });

    const invalidRequest: NonNullable<Parameters<typeof createConfiguredMastra>[1]> = {
      team_id: 'default-development',
      work_item: {
        kind: 'bug',
        intent: 'bug_fix',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      },
    };

    Reflect.set(invalidRequest, 'profile_id', 'executor');
    expect(() => createConfiguredMastra(repositoryRoot, invalidRequest)).toThrow(/request field/);
  });
});

describe('final v1 artifact contracts', () => {
  function packetInput(overrides: Partial<DevelopmentTaskPacketInput> = {}): DevelopmentTaskPacketInput {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const workflowId = overrides.workflow_id ?? 'bug_fix';
    const riskFlags = overrides.risk_flags ?? [];

    interface WorkflowKindLookup {
      [workflowId: string]: WorkItemKind;
    }

    interface WorkflowIntentLookup {
      [workflowId: string]: FlowIntent;
    }

    const workflowKinds: WorkflowKindLookup = {
      bug_fix: 'bug',
      task_execution: 'task',
      implementation_change: 'story',
      implementation_new: 'feature',
    };

    const workflowIntents: WorkflowIntentLookup = {
      bug_fix: 'bug_fix',
      task_execution: 'task_execution',
      implementation_change: 'implementation_change',
      implementation_new: 'implementation_new',
    };

    const workItem = {
      kind: required(workflowKinds[workflowId], `work item kind for ${workflowId}`),
      intent: required(workflowIntents[workflowId], `workflow intent for ${workflowId}`),
      project: fixtureProject(config),
      risk_flags: [...riskFlags],
      labels: [],
    };

    return {
      packet_id: 'packet-default',
      work_item_id: 'work-default',
      team_id: 'default-development',
      workflow_id: workflowId,
      work_item: workItem,
      attempt: 1,
      risk_flags: riskFlags,
      objective: 'Complete the configured work.',
      acceptance: ['The focused acceptance passes.'],
      in_scope: ['agent-runtime.config.v1.yaml'],
      out_of_scope: [],
      owned_paths: [
        'agent-runtime.config.v1.yaml',
        'agent-runtime-new/src/orchestration/mastra-boundary.ts',
        'agent-runtime-new/TESTING.md',
      ],
      affected_symbols: [],
      skill_refs: ['skill://gsd-fast'],
      documentation_refs: ['agent-runtime-new/TESTING.md#Artifact contract tests'],
      code_evidence_refs: ['agent-runtime.config.v1.yaml'],
      research_artifact_refs: workflowId === 'task_execution' ? [] : ['artifact://research/research/' + 'a'.repeat(64)],
      diagnostics: [],
      failed_approaches: [],
      prohibited_patterns: [],
      implementation_constraints: ['Modify only owned paths.'],
      security_constraints: [],
      expected_tests: ['bun test tests/runtime-config-yaml.test.ts'],
      delivery_conditions: ['All configured gates pass.'],
      source_revision: 'git:test',
      lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
      ...overrides,
    };
  }

  test.each([
    ['missing', null],
    ['tool', 'runtime.write'],
    ['governance_stage', 'source-write'],
    ['evidence_class', 'Runtime'],
    ['profile', 'executor'],
  ])('packet builder rejects incompatible %s operation declaration', async (field, value) => {
    const current = await configuredOperationVariant('buildDevelopmentTaskPacket', field, value);
    expect(() => buildDevelopmentTaskPacketSource(current, packetInput())).toThrow(
      /configured operation.*unavailable: buildDevelopmentTaskPacket/,
    );
  });
  test('packet builder accepts another configured read-only profile', async () => {
    const current = await configuredOperationVariant('buildDevelopmentTaskPacket', 'profile', 'web-researcher');
    const packet = expectReturned(() => buildDevelopmentTaskPacketSource(current, packetInput()));
    expect(packet).not.toBeNull();
    expect(packet).toBeTypeOf('object');
    expect(packet.schema).toBe('DevelopmentTaskPacket/v1');
  });
  test('packet builder rejects a non-read-only tool policy even with no mutation scope', async () => {
    const current = await configuredOperationVariant('buildDevelopmentTaskPacket', 'profile', 'reviewer-correctness');
    expect(() => buildDevelopmentTaskPacketSource(current, packetInput())).toThrow(
      'configured operation profile is unavailable: buildDevelopmentTaskPacket',
    );
  });
  test('packet builder rejects an unavailable team and malformed lists after registry validation', () => {
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));
    expect(() => buildDevelopmentTaskPacketSource(sourceConfig, packetInput({ team_id: 'missing-team' }))).toThrow(
      /packet team is unavailable/,
    );
    expect(() => buildDevelopmentTaskPacketSource(sourceConfig, packetInput({ acceptance: [''] }))).toThrow(
      /packet acceptance/,
    );
  });
  test('binds packet workflow, work item selection, and risk flags', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(() =>
      buildDevelopmentTaskPacket(
        config,
        packetInput({
          work_item: {
            kind: 'feature',
            intent: 'implementation_new',
            project: fixtureProject(config),
            risk_flags: [],
            labels: [],
          },
        }),
      ),
    ).toThrow(/not bound/);
    expect(() =>
      buildDevelopmentTaskPacket(
        config,
        packetInput({
          work_item: {
            kind: 'bug',
            intent: 'bug_fix',
            project: fixtureProject(config),
            risk_flags: ['security'],
            labels: [],
          },
        }),
      ),
    ).toThrow(/risk flags are not bound/);
  });

  test('rejects sensitive packet text and unsafe owned paths', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(() => buildDevelopmentTaskPacket(config, packetInput({ out_of_scope: ['token:abc'] }))).toThrow(
      /sensitive material/,
    );
    expect(() => buildDevelopmentTaskPacket(config, packetInput({ out_of_scope: ['"password":"TOPSECRET"'] }))).toThrow(
      /sensitive material/,
    );
    expect(() =>
      buildDevelopmentTaskPacket(config, packetInput({ implementation_constraints: ['api_key=abc'] })),
    ).toThrow(/sensitive material/);

    for (const sensitive of [
      'x-amz-signature=abc123',
      'https://example.test/callback?access_token=abc123',
      'oauth_code=abc123',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123',
    ]) {
      expect(() => buildDevelopmentTaskPacket(config, packetInput({ out_of_scope: [sensitive] }))).toThrow(
        /sensitive material/,
      );
    }

    for (const ownedPath of [
      '../outside',
      'CON',
      'notes.',
      'drive:file',
      'wild*card',
      '.git/config',
      '.GIT/hooks/pre-commit',
      'CONIN$',
      'CONOUT$',
      'CLOCK$',
      'COM¹',
      'LPT³',
    ]) {
      expect(() => buildDevelopmentTaskPacket(config, packetInput({ owned_paths: [ownedPath] }))).toThrow(
        /repository-relative/,
      );
    }
  });

  test('requires digest-bound research artifact references', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(() =>
      buildDevelopmentTaskPacket(config, packetInput({ research_artifact_refs: ['ResearchResult/v1#research'] })),
    ).toThrow(/digest-bound/);
    expect(
      buildDevelopmentTaskPacket(
        config,
        packetInput({ research_artifact_refs: ['artifact://research/research/' + 'a'.repeat(64)] }),
      ).research_artifact_refs,
    ).toHaveLength(1);

    for (const id of ['Research', 'research~draft']) {
      expect(() =>
        buildDevelopmentTaskPacket(
          config,
          packetInput({ research_artifact_refs: ['artifact://research/' + id + '/' + 'a'.repeat(64)] }),
        ),
      ).toThrow(/digest-bound/);
    }
  });

  test('root and template bind research roles and stages to complete executable schemas', async () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const template = parseRuntimeConfigYaml(
      (await readFile(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8'))
        .replaceAll('{{BUNDLE}}', 'runtime')
        .replaceAll('{{REPOSITORY}}', 'example-repository')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'EXAMPLEREPOSITORY')
        .replaceAll('{{PROJECT}}', 'example-project')
        .replaceAll('{{PRODUCT_PREFIX}}', 'EXAMPLEPROJECT'),
    );

    for (const current of [config, template]) {
      for (const [id, name] of [
        ['ResearchResult/v1', 'research-result'],
        ['ResearchSynthesis/v1', 'research-synthesis'],
      ] as const) {
        const contract = required(current.artifact_contracts[id], `contract ${id}`);

        const schemaRequired = schemaRequiredFields(
          await readFile(path.join(packageRoot, 'schemas', name + '.v1.schema.json'), 'utf8'),
        );

        expect([...contract.required_fields].sort((a, b) => a.localeCompare(b))).toEqual(
          [...schemaRequired].sort((a, b) => a.localeCompare(b)),
        );
        const drifted = malformedJson(current);
        const driftedFieldsValue = malformedPath(drifted, ['artifact_contracts', id, 'required_fields']);
        requiredStringArray(driftedFieldsValue, `${id}.required_fields`);
        const driftedFields = unknownArray(driftedFieldsValue, `${id}.required_fields`);
        driftedFields.pop();
        expect(() => validateRuntimeConfig(drifted)).toThrow(/implemented boundary/);
      }

      expect(current.artifact_contracts['ResearchArtifact/v1']).toBeUndefined();
      expect(current.artifact_contracts['ResearchBundle/v1']).toBeUndefined();

      for (const workflow of Object.values(current.workflows)) {
        for (const stage of workflow.stages) {
          if (stage.kind === 'research') expect(stage.produces).toEqual(['ResearchResult/v1']);

          if (stage.consumes.includes('ResearchResult/v1')) expect(stage.produces).toContain('ResearchSynthesis/v1');
        }
      }

      for (const retired of ['ResearchArtifact/v1', 'ResearchBundle/v1']) {
        const invalid = malformedJson(current);
        setMalformedPath(invalid, ['artifact_contracts', retired], { schema: retired, required_fields: ['schema'] });
        expect(() => validateRuntimeConfig(invalid)).toThrow(/no executable boundary/);
      }
    }
  });
  test('contains only final v1 identities', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const contracts = config.artifact_contracts;
    expect(Object.keys(contracts).every((id) => id.endsWith('/v1'))).toBe(true);
    expect(Object.entries(contracts).every(([id, contract]) => id === contract.schema)).toBe(true);
  });

  test('developer packet carries research, failures, tests, ownership, and delivery conditions', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const contracts = config.artifact_contracts;
    const fields = new Set(required(contracts['DevelopmentTaskPacket/v1'], 'packet contract').required_fields);

    for (const field of [
      'acceptance',
      'risk_flags',
      'owned_paths',
      'skill_refs',
      'documentation_refs',
      'code_evidence_refs',
      'research_artifact_refs',
      'diagnostics',
      'failed_approaches',
      'prohibited_patterns',
      'expected_tests',
      'delivery_conditions',
      'source_revision',
      'lease_expires_at',
    ])
      expect(fields.has(field)).toBe(true);
  });

  test('defines validator, tester, failure, and delivery handoffs', () => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const contracts = config.artifact_contracts;

    for (const id of [
      'FailureArtifact/v1',
      'ValidationReceipt/v1',
      'TesterInstruction/v1',
      'TestReceipt/v1',
      'DeliveryInstruction/v1',
      'DeliveryReceipt/v1',
    ])
      expect(contracts[id]).toBeDefined();
  });

  test('issues immutable sanitized packets and prevents repeated failed approaches', () => {
    const config = loadRuntimeConfig(repositoryRoot);

    const packet = buildDevelopmentTaskPacket(
      config,
      packetInput({
        packet_id: 'packet-1',
        work_item_id: 'bug-42',
        objective: 'Fix the configured failure.',
        acceptance: ['The failure no longer occurs.'],
        in_scope: ['Shared root cause.'],
        out_of_scope: ['Unrelated refactors.'],
        owned_paths: ['agent-runtime-new/src/orchestration/mastra-boundary.ts'],
        affected_symbols: ['buildDevelopmentTaskPacket'],
        skill_refs: ['skill://gsd-debug'],
        code_evidence_refs: ['agent-runtime-new/src/orchestration/mastra-boundary.ts#buildDevelopmentTaskPacket'],
        diagnostics: [
          {
            error_class: 'AUTH_FAILURE',
            log_ref: 'artifact://sanitized-log',
            message:
              'token=supersecret password="top secret" Bearer hidden private_key=private-secret cookie=cookie-secret api_key=api-secret x-amz-signature=aws-packet-secret https://example.test/callback?access_token=query-packet-secret eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.packet-signature',
          },
        ],
        prohibited_patterns: ['Do not bypass authorization.'],
        security_constraints: ['Do not expose credentials.'],
        source_revision: 'git:abc123+dirty-test',
      }),
    );

    expect(Object.isFrozen(packet)).toBe(true);
    expect(Object.isFrozen(packet.diagnostics)).toBe(true);

    for (const secret of [
      'supersecret',
      'top secret',
      'hidden',
      'private-secret',
      'cookie-secret',
      'api-secret',
      'aws-packet-secret',
      'query-packet-secret',
      'packet-signature',
    ]) {
      expect(required(packet.diagnostics[0], 'first packet diagnostic').message).not.toContain(secret);
    }

    const sanitizedDiagnostic = sanitizeDiagnostic(
      config,
      [
        'x-amz-signature=aws-signature-secret https://example.test/callback?access_token=query-secret',
        'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature-secret',
        '-----BEGIN PRIVATE KEY-----\nprivate-key-secret\n-----END PRIVATE KEY-----',
      ].join('\n'),
    );

    for (const secret of ['aws-signature-secret', 'query-secret', 'signature-secret', 'private-key-secret']) {
      expect(sanitizedDiagnostic).not.toContain(secret);
    }

    const nestedDiagnostic = sanitizeDiagnostic(
      config,
      JSON.stringify({
        outer: { client_secret: 'nested-secret', deeper: { authorization: 'nested-token' } },
        entries: [{ api_key: 'array-secret', safe: 'array-visible' }],
        metadata: { count: 3, enabled: true, empty: null },
        safe: 'visible',
      }),
    );

    expect(JSON.parse(nestedDiagnostic)).toEqual({
      outer: { client_secret: '[REDACTED]', deeper: { authorization: '[REDACTED]' } },
      entries: [{ api_key: '[REDACTED]', safe: 'array-visible' }],
      metadata: { count: 3, enabled: true, empty: null },
      safe: 'visible',
    });
    expect(nestedDiagnostic).not.toContain('nested-secret');
    expect(nestedDiagnostic).not.toContain('nested-token');
    expect(nestedDiagnostic).not.toContain('array-secret');

    const encodedNestedDiagnostic = sanitizeDiagnostic(
      config,
      JSON.stringify({
        outer: JSON.stringify({ token: 'encoded-nested-token', password: 'encoded-password' }),
        safe: 'visible',
      }),
    );

    expect(JSON.parse(encodedNestedDiagnostic)).toEqual({
      outer: JSON.stringify({ token: '[REDACTED]', password: '[REDACTED]' }),
      safe: 'visible',
    });
    expect(encodedNestedDiagnostic).not.toContain('encoded-nested-token');
    expect(encodedNestedDiagnostic).not.toContain('encoded-password');
    const logInjected = sanitizeDiagnostic(config, 'first-line\r\n\u001b[31msecond-line');
    expect(logInjected).not.toMatch(/\p{Cc}/u);
    expect(sanitizeDiagnostic(config, logInjected)).toBe(logInjected);
    const unsanitizedPacket = mutableClone(packet);
    setFixtureField(
      required(unsanitizedPacket.diagnostics[0], 'first packet diagnostic'),
      'message',
      'private_key=raw-secret',
    );
    const { digest: _digest, ...unsignedPacket } = unsanitizedPacket;
    const forgedPacket = { ...unsignedPacket, digest: canonicalJsonDigest(unsignedPacket) };
    expect(() => validateDevelopmentStagePacket(config, forgedPacket, 'develop_fix')).toThrow(/not sanitized/);
    expect(() =>
      buildDevelopmentTaskPacket(
        config,
        packetInput({ diagnostics: [{ error_class: 'AUTH_FAILURE', log_ref: 'token=raw-secret', message: 'safe' }] }),
      ),
    ).toThrow(/artifact reference/);

    const failure = buildFailureArtifact(config, {
      failure_id: 'failure-1',
      packet_id: packet.packet_id,
      stage_id: 'develop_fix',
      agent_role: 'developer-orchestrator',
      attempt: packet.attempt,
      error_class: 'TEST_FAILURE',
      log_refs: ['artifact://sanitized-failure'],
      broken_acceptance: ['The failure no longer occurs.'],
      failed_approach_fingerprint: 'b'.repeat(64),
      retryable: true,
      next_route: 'synthesize_task',
      message: 'password=hunter2 secret: swordfish client_secret=oauth-value authorization=Bearer auth-value',
    });

    for (const secret of ['hunter2', 'swordfish', 'oauth-value', 'auth-value']) {
      expect(failure.sanitized_message).not.toContain(secret);
    }

    expect(() =>
      retryDevelopmentTaskPacket(
        config,
        packet,
        { ...failure, sanitized_message: 'private_key=raw-secret' },
        'packet-raw-failure',
        new Date(Date.now() + 120_000).toISOString(),
      ),
    ).toThrow(/not sanitized/);
    expect(() =>
      buildFailureArtifact(config, {
        ...failure,
        failure_id: 'bad-log',
        log_refs: ['local://password=raw'],
        message: 'safe',
      }),
    ).toThrow(/sensitive material|artifact reference/);

    const retry = retryDevelopmentTaskPacket(
      config,
      packet,
      failure,
      'packet-2',
      new Date(Date.now() + 120_000).toISOString(),
    );

    expect(retry.packet_id).toBe('packet-2');
    expect(retry.attempt).toBe(2);
    expect(retry.failed_approaches).toContain('b'.repeat(64));
    expect(() =>
      retryDevelopmentTaskPacket(
        config,
        packet,
        { ...failure, stage_id: 'not-a-stage' },
        'packet-stage-mismatch',
        new Date(Date.now() + 120_000).toISOString(),
      ),
    ).toThrow(/failure stage/);
    expect(() =>
      retryDevelopmentTaskPacket(
        config,
        packet,
        { ...failure, agent_role: 'tester' },
        'packet-role-mismatch',
        new Date(Date.now() + 120_000).toISOString(),
      ),
    ).toThrow(/failed stage/);

    const gatedFailure = buildFailureArtifact(config, {
      ...failure,
      failure_id: 'failure-gated-role',
      stage_id: 'validate_parallel',
      agent_role: 'security-data-validator',
      next_route: 'develop_change',
      message: 'safe gated-role failure',
    });

    expect(() =>
      retryDevelopmentTaskPacket(
        config,
        packet,
        gatedFailure,
        'packet-gated-role',
        new Date(Date.now() + 120_000).toISOString(),
      ),
    ).toThrow(/active failed stage/);
    expect(() =>
      retryDevelopmentTaskPacket(
        config,
        packet,
        { ...failure, next_route: 'not-a-stage' },
        'packet-route-mismatch',
        new Date(Date.now() + 120_000).toISOString(),
      ),
    ).toThrow(/previous workflow/);
    expect(() =>
      retryDevelopmentTaskPacket(
        config,
        packet,
        { ...failure, next_route: 'prepare_delivery' },
        'packet-route-bypass',
        new Date(Date.now() + 120_000).toISOString(),
      ),
    ).toThrow(/valid recovery route/);
    expect(() =>
      retryDevelopmentTaskPacket(
        config,
        { ...packet, acceptance: ['Tampered acceptance.'] },
        failure,
        'packet-tampered',
        new Date(Date.now() + 120_000).toISOString(),
      ),
    ).toThrow(/packet binding/);

    const repeated = buildFailureArtifact(config, {
      ...failure,
      failure_id: 'failure-2',
      packet_id: retry.packet_id,
      attempt: retry.attempt,
      message: failure.sanitized_message,
    });

    expect(() =>
      retryDevelopmentTaskPacket(config, retry, repeated, 'packet-3', new Date(Date.now() + 180_000).toISOString()),
    ).toThrow(/already attempted/);
  });

  test('retry packet validation traverses shared ancestors in a converging workflow', async () => {
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(document.workflows.information_research_light, 'research workflow');
    setFixtureField(workflow, 'max_attempts', 2);

    const researchStage = required(
      workflow.stages.find((stage) => stage.id === 'research_parallel'),
      'parallel research stage',
    );

    const synthesisStage = required(
      workflow.stages.find((stage) => stage.id === 'synthesize_research'),
      'research synthesis stage',
    );

    const alternateResearchId = 'research_parallel_alternate';
    setFixtureField(workflow, 'stages', [
      ...workflow.stages,
      {
        ...structuredClone(researchStage),
        id: alternateResearchId,
        required_after: ['research_parallel'],
      },
    ]);
    setFixtureField(workflow, 'edges', [
      ...workflow.edges,
      ['research_parallel', alternateResearchId],
      [alternateResearchId, synthesisStage.id],
    ]);
    setFixtureField(synthesisStage, 'required_after', [...synthesisStage.required_after, alternateResearchId]);
    const config = loadRuntimeConfig(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));
    const project = fixtureProject(config);

    const packetInputForResearch: DevelopmentTaskPacketInput = {
      ...packetInput(),
      workflow_id: 'information_research_light',
      work_item: {
        kind: 'research',
        intent: 'information_research',
        project,
        risk_flags: [],
        labels: [],
      },
    };

    const packet = buildDevelopmentTaskPacket(config, packetInputForResearch);

    const failure = buildFailureArtifact(config, {
      failure_id: 'failure-converging-route',
      packet_id: packet.packet_id,
      stage_id: synthesisStage.id,
      agent_role: 'research-synthesizer',
      attempt: packet.attempt,
      error_class: 'IMPLEMENTATION_FAILURE',
      log_refs: ['artifact://failure/converging-route'],
      broken_acceptance: ['The implementation succeeds.'],
      failed_approach_fingerprint: 'd'.repeat(64),
      retryable: true,
      next_route: researchStage.id,
      message: 'The synthesis failed.',
    });

    const retry = retryDevelopmentTaskPacket(
      config,
      packet,
      failure,
      'packet-converging-route-retry',
      new Date(Date.now() + 120_000).toISOString(),
    );

    expect(retry.attempt).toBe(2);
    expect(retry.packet_id).toBe('packet-converging-route-retry');
  });

  test('task execution packet does not invent a research artifact', () => {
    const config = loadRuntimeConfig(repositoryRoot);

    const packet = buildDevelopmentTaskPacket(
      config,
      packetInput({
        packet_id: 'packet-task-1',
        work_item_id: 'task-7',
        workflow_id: 'task_execution',
        objective: 'Execute the bounded task.',
        acceptance: ['The requested setting is enabled.'],
        in_scope: ['settings.json'],
        owned_paths: ['settings.json'],
        documentation_refs: ['agent-runtime-new/TESTING.md#Artifact contract tests'],
        code_evidence_refs: ['agent-runtime.config.v1.yaml#task_execution'],
        expected_tests: ['bun test settings.test.mjs'],
        source_revision: 'isolated:task-7',
      }),
    );

    expect(packet.research_artifact_refs).toEqual([]);
    expect(packet.workflow_id).toBe('task_execution');
  });

  test('binds every develop stage to its immutable task packet before dispatch', async () => {
    const config = loadRuntimeConfig(repositoryRoot);

    for (const [index, lease] of ['not-a-time', '2026-02-30T00:00:00Z', '2023-02-29T00:00:00Z'].entries()) {
      expect(() =>
        buildDevelopmentTaskPacket(
          config,
          packetInput({ packet_id: 'packet-malformed-lease-' + index, lease_expires_at: lease }),
        ),
      ).toThrow(/lease|timestamp/i);
    }

    for (const workflowId of ['implementation_new', 'implementation_change', 'bug_fix', 'task_execution']) {
      const packet = buildDevelopmentTaskPacket(
        config,
        packetInput({ packet_id: 'packet-' + workflowId, workflow_id: workflowId }),
      );

      const develop = required(config.workflows[workflowId], `${workflowId} workflow`).stages.find(
        (stage) => stage.kind === 'develop',
      );

      expect(develop).toBeDefined();
      const developerStage = required(develop, `${workflowId} developer stage`);
      expect(validateDevelopmentStagePacket(config, packet, developerStage.id)).toBe(packet);
      const unexpectedPacket = mutableClone(packet);
      Reflect.set(unexpectedPacket, 'unexpected', true);
      expect(() => validateDevelopmentStagePacket(config, unexpectedPacket, developerStage.id)).toThrow(
        /packet fields/,
      );
      const changedAttemptPacket = mutableClone(packet);
      setFixtureField(changedAttemptPacket, 'attempt', 2);
      expect(() => validateDevelopmentStagePacket(config, changedAttemptPacket, developerStage.id)).toThrow(
        /packet binding/,
      );
    }

    const expiringPacket = buildDevelopmentTaskPacket(
      config,
      packetInput({
        packet_id: 'packet-expiring-lease',
        workflow_id: 'implementation_new',
        lease_expires_at: new Date(Date.now() + 20).toISOString(),
      }),
    );

    const expiringDevelop = required(config.workflows.implementation_new, 'implementation-new workflow').stages.find(
      (stage) => stage.kind === 'develop',
    );

    const expiringDeveloperStage = required(expiringDevelop, 'implementation-new developer stage');
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(() => validateDevelopmentStagePacket(config, expiringPacket, expiringDeveloperStage.id)).toThrow(
      /ownership lease/,
    );
  });

  test('delivery fails closed until configured validators and tester artifacts pass', () => {
    const loadRuntimeConfig = loadRuntimeConfigSource;
    const config = loadRuntimeConfig(repositoryRoot);
    const buildDeliveryReceipt = buildDeliveryReceiptSource;
    const buildDevelopmentTaskPacket = buildDevelopmentTaskPacketSource;
    const buildImplementationResult = buildImplementationResultSource;
    const buildTesterInstruction = buildTesterInstructionSource;
    const prepareDeliveryInstruction = prepareDeliveryInstructionSource;
    const validateDeliveryReceipt = validateDeliveryReceiptSource;
    const validateImplementationResult = validateImplementationResultSource;
    const fingerprint = 'c'.repeat(64);

    const evidenceAuthority = createDeliveryEvidenceAuthority(
      createRuntimeKernelHost({
        repositoryRoot,
        repositoryId: config.repository.repository_id,
        projectIds: [required(config.projects[0], 'first project').project_id],
        integrationsDigest: canonicalJsonDigest(config.integrations),
        resolveIdentity: () => null,
        verifyApproval: () => null,
        runtimeRevision: () => ({ sourceRevision: 'test-source', currentRevision: 1 }),
        casWriter: () => undefined,
      }),
    );

    const packetId = 'packet-delivery';
    const packet = buildDevelopmentTaskPacket(config, packetInput({ packet_id: packetId, risk_flags: [] }));

    const implementationResult = buildImplementationResult(packet, {
      result_id: 'implementation-result-1',
      packet_id: packetId,
      source_revision: packet.source_revision,
      implementation_fingerprint: fingerprint,
      changed_paths: ['agent-runtime.config.v1.yaml', 'agent-runtime-new/src/orchestration/mastra-boundary.ts'],
      test_refs: ['bun test tests/runtime-config-yaml.test.ts'],
    });

    const malformedImplementationResult = {
      result_id: 'implementation-result-invalid-path',
      packet_id: packetId,
      source_revision: packet.source_revision,
      implementation_fingerprint: fingerprint,
      changed_paths: ['agent-runtime.config.v1.yaml'],
      test_refs: ['bun test tests/runtime-config-yaml.test.ts'],
    };

    Object.assign(malformedImplementationResult, { changed_paths: [42] });
    expect(() => buildImplementationResult(packet, malformedImplementationResult)).toThrow(
      /owned paths must contain non-empty values/i,
    );
    const testerInstruction = buildTesterInstruction(packet, 'test-instruction-1', fingerprint);

    const validators = ['correctness-validator', 'requirements-validator', 'security-data-validator'].map(
      (role, index) =>
        evidenceAuthority.issueValidationReceipt({
          receipt_id: 'validation-' + index,
          packet_id: packetId,
          packet_digest: packet.digest,
          implementation_fingerprint: fingerprint,
          validator_role: role,
          verdict: 'pass',
          findings: [],
          evidence_refs: ['artifact://validation-' + index],
        }),
    );

    const testReceipt = evidenceAuthority.issueTestReceipt({
      receipt_id: 'test-receipt-1',
      instruction_id: testerInstruction.instruction_id,
      packet_id: packetId,
      packet_digest: packet.digest,
      implementation_fingerprint: fingerprint,
      status: 'pass',
      evidence_refs: ['artifact://test-output'],
    });

    const input = {
      implementation_result: implementationResult,
      instruction_id: 'delivery-1',
      packet_id: packetId,
      packet_digest: packet.digest,
      implementation_fingerprint: fingerprint,
      created: ['agent-runtime.config.v1.yaml'],
      modified: ['agent-runtime-new/src/orchestration/mastra-boundary.ts'],
      deploy: ['agent-runtime.config.v1.yaml'],
      do_not_deploy: ['agent-runtime-new/TESTING.md'],
      destination: 'repository-root',
      order: ['agent-runtime.config.v1.yaml'],
      post_deployment_checks: ['Load AgentRuntimeConfig/v1.'],
    };

    const issueValidation = (receipt: ValidationReceipt, overrides: Partial<ValidationReceiptInput> = {}) => {
      const { schema: _schema, ...receiptInput } = receipt;

      return evidenceAuthority.issueValidationReceipt({ ...receiptInput, ...overrides });
    };

    const issueTest = (receipt: TestReceipt, overrides: Partial<TestReceiptInput> = {}) => {
      const { schema: _schema, ...receiptInput } = receipt;

      return evidenceAuthority.issueTestReceipt({ ...receiptInput, ...overrides });
    };

    expect(() =>
      issueValidation(required(validators[0], 'first validation receipt'), { packet_digest: 'z'.repeat(64) }),
    ).toThrow(/packet digest/);
    const baselineValidation = required(validators[0], 'first validation receipt');
    const failedValidation = issueValidation(baselineValidation, { verdict: 'fail' });
    expect(failedValidation.validator_role).toBe(baselineValidation.validator_role);
    expect(failedValidation.packet_id).toBe(packet.packet_id);
    expect(failedValidation.packet_digest).toBe(packet.digest);
    expect(failedValidation.implementation_fingerprint).toBe(fingerprint);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        input,
        validators.slice(0, 1),
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/validator gate/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        input,
        validators.slice(0, 2),
        testerInstruction,
        issueTest(testReceipt, { status: 'fail' }),
        evidenceAuthority,
      ),
    ).toThrow(/test gate/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        input,
        validators.slice(0, 2),
        testerInstruction,
        issueTest(testReceipt, { instruction_id: 'test-instruction-other' }),
        evidenceAuthority,
      ),
    ).toThrow(/test receipt instruction binding/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        input,
        validators.slice(0, 2).map((receipt) => issueValidation(receipt, { evidence_refs: [] })),
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/evidence/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        input,
        validators
          .slice(0, 2)
          .map((receipt) => (receipt.validator_role === failedValidation.validator_role ? failedValidation : receipt)),
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/validator gate is incomplete/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        input,
        validators.slice(0, 2),
        testerInstruction,
        issueTest(testReceipt, { evidence_refs: [] }),
        evidenceAuthority,
      ),
    ).toThrow(/evidence/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        input,
        validators.map((receipt) => ({ ...receipt })),
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/issuer/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        { ...input, do_not_deploy: ['agent-runtime.config.v1.yaml'] },
        validators,
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/contradictory/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        { ...input, created: ['agent-runtime.config.v1.yaml'], modified: ['agent-runtime.config.v1.yaml'] },
        validators,
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/created and modified/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        { ...input, destination: '../../outside' },
        validators,
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/destination/);
    expect(() =>
      prepareDeliveryInstruction(
        config,
        packet,
        {
          ...input,
          created: ['agent-runtime-new/TESTING.md'],
          modified: ['agent-runtime.config.v1.yaml', 'agent-runtime-new/src/orchestration/mastra-boundary.ts'],
          deploy: ['agent-runtime-new/TESTING.md'],
          do_not_deploy: [],
          order: ['agent-runtime-new/TESTING.md'],
        },
        validators,
        testerInstruction,
        testReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/not covered/);

    const instruction = prepareDeliveryInstruction(
      config,
      packet,
      input,
      validators.slice(0, 2),
      testerInstruction,
      testReceipt,
      evidenceAuthority,
    );

    expect(instruction.schema).toBe('DeliveryInstruction/v1');
    expect(Object.isFrozen(instruction)).toBe(true);
    expect(instruction.digest).toMatch(/^[a-f0-9]{64}$/);
    expect(() => validateImplementationResult(packet, { ...implementationResult, digest: '0'.repeat(64) })).toThrow(
      /digest/,
    );

    const deliveryReceipt = buildDeliveryReceipt(config, instruction, {
      receipt_id: 'delivery-receipt-1',
      status: 'approved',
      evidence_refs: ['artifact://delivery-result'],
    });

    expect(deliveryReceipt.instruction_digest).toBe(instruction.digest);
    expect(deliveryReceipt.implementation_fingerprint).toBe(fingerprint);
    expect(Object.isFrozen(deliveryReceipt)).toBe(true);
    expect(() =>
      validateDeliveryReceipt(config, { ...deliveryReceipt, instruction_digest: '0'.repeat(64) }, instruction),
    ).toThrow(/instruction binding/);
    const securePacketId = 'packet-delivery-security';

    const securePacket = buildDevelopmentTaskPacket(
      config,
      packetInput({ packet_id: securePacketId, risk_flags: ['security'] }),
    );

    const secureImplementationResult = buildImplementationResult(securePacket, {
      result_id: 'implementation-result-security',
      packet_id: securePacketId,
      source_revision: securePacket.source_revision,
      implementation_fingerprint: fingerprint,
      changed_paths: ['agent-runtime.config.v1.yaml', 'agent-runtime-new/src/orchestration/mastra-boundary.ts'],
      test_refs: ['bun test tests/runtime-config-yaml.test.ts'],
    });

    const secureInput = {
      ...input,
      packet_id: securePacketId,
      packet_digest: securePacket.digest,
      implementation_result: secureImplementationResult,
    };

    const secureTesterInstruction = buildTesterInstruction(securePacket, 'test-instruction-security', fingerprint);

    const secureReceipts = validators.map((receipt) =>
      issueValidation(receipt, { packet_id: securePacketId, packet_digest: securePacket.digest }),
    );

    const secureTestReceipt = issueTest(testReceipt, {
      instruction_id: secureTesterInstruction.instruction_id,
      packet_id: securePacketId,
      packet_digest: securePacket.digest,
    });

    expect(() =>
      prepareDeliveryInstruction(
        config,
        securePacket,
        secureInput,
        secureReceipts.slice(0, 2),
        secureTesterInstruction,
        secureTestReceipt,
        evidenceAuthority,
      ),
    ).toThrow(/security-data-validator/);
    expect(
      prepareDeliveryInstruction(
        config,
        securePacket,
        secureInput,
        secureReceipts,
        secureTesterInstruction,
        secureTestReceipt,
        evidenceAuthority,
      ).schema,
    ).toBe('DeliveryInstruction/v1');
  });
});

async function configuredMastraUnitExecutionFixture(
  failAssignments: boolean | string | { readonly role: string; readonly message: string },
  includeOptionalRiskStage = false,
  sequentialAssignments = false,
) {
  let yaml = authorityText;

  if (includeOptionalRiskStage || sequentialAssignments) {
    const config = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(config.workflows.information_research_light, 'research workflow');

    const researchStage = required(
      workflow.stages.find((stage) => stage.id === 'research_parallel'),
      'parallel research stage',
    );

    if (sequentialAssignments) setFixtureField(researchStage, 'mode', 'single');

    if (includeOptionalRiskStage) {
      const optionalStageId = 'optional_security_research';
      setFixtureField(workflow, 'stages', [
        ...workflow.stages,
        {
          ...structuredClone(researchStage),
          id: optionalStageId,
          required_after: ['research_parallel'],
          risk_flags: ['security'],
        },
      ]);
      setFixtureField(workflow, 'edges', [...workflow.edges, ['research_parallel', optionalStageId]]);
    }

    yaml = stringifyYaml(config, { lineWidth: 0 });
  }

  const root = await fixtureRoot(yaml);
  const config = loadRuntimeConfig(root);
  const projectIds = config.projects.map((project) => project.project_id).sort();
  const projectId = projectIds[0];

  if (!projectId) throw new Error('Mastra unit fixture requires a configured project.');
  const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';
  await mkdir(path.join(root, 'docs/agent-instructions'), { recursive: true });
  await writeFile(
    path.join(root, policyPath),
    `${JSON.stringify(
      {
        schema: 'DocumentationPolicy/v1',
        policy_id: 'configured-mastra-unit-fixture',
        project_id: projectId,
        source_path: policyPath,
        owner: 'runtime-yaml-test',
        required: false,
        canonical_roots: ['docs'],
        map_paths: ['AGENT.sidecar.md'],
        excluded_roots: [],
        changelog_required: false,
        changelog_path: null,
        relations: ['documents'],
        updated_at: '2026-09-28T00:00:00.000Z',
      },
      null,
      2,
    )}\n`,
  );

  const integrationsDigest = loadProjectSetContext(
    root,
    config,
    config.repository.repository_id,
    projectIds,
  ).integrations_digest;

  const workItem: WorkExecutionContextRequest['workItem'] = {
    schema: 'WorkItem/v1',
    id: 'mastra-unit-work',
    provider: 'local',
    provider_type: 'Research',
    canonical_kind: 'research',
    intent: 'information_research',
    project_id: projectId,
    title: 'Configured research workflow fixture',
    description: '',
    labels: [],
    risk_flags: [],
  };

  const contextState = {
    checkpointRevision: 1,
    checkpointDigest: 'c'.repeat(64),
    runtimeRevision: 1,
    ledgerRevision: 1,
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
  };

  const attempts = createControlledWorkflowAttemptFixture();
  const dispatchedRoles: string[] = [];

  const services: TrustedHostServices = {
    governanceCapability: attempts.governanceCapability,
    workflowAttempts: attempts,
    resolveWorkflowWorkItem: (workItemId) => (workItemId === workItem.id ? workItem : null),
    resolveWorkExecutionContext: (invocation) =>
      createControlledWorkExecutionContext({ config, integrationsDigest, contextState, invocation }),
    validateWorkflowAssignmentResult: () => {},
    dispatchWorkflowAssignment: async (invocation) => {
      dispatchedRoles.push(invocation.assignment.role);

      const targetedFailure = isObjectValue(failAssignments) && failAssignments.role === invocation.assignment.role;

      if (isBooleanValue(failAssignments) ? failAssignments : isStringValue(failAssignments) || targetedFailure) {
        throw isStringValue(failAssignments)
          ? failAssignments
          : new Error(
              isObjectValue(failAssignments) ? failAssignments.message : 'controlled research assignment failure',
            );
      }

      return { observed: invocation.assignment.role };
    },
    resolveIdentity: () => null,
    verifyApproval: () => null,
    runtimeRevision: () => ({ sourceRevision: 'fixture-source', currentRevision: contextState.runtimeRevision }),
    casWriter: () => {
      throw new Error('Configured research workflow must not issue a source write.');
    },
  };

  const composition = await createWorkflowUnitComposition({
    authentication: {
      schema: 'TrustedHostAuthentication/v1',
      repositoryRoot: root,
      repositoryId: config.repository.repository_id,
      projectIds,
      integrationsDigest,
      principal: 'fixture:mastra-unit',
      configRevision: config.config_revision,
      permittedOperations: ['workflow', 'runtime.write'],
    },
    services,
  });

  const capability = composition.workflowExecutionCapability;

  if (capability === null) throw new Error('Mastra unit fixture did not issue its workflow capability.');

  const graph = createConfiguredMastra(
    root,
    {
      team_id: 'default-development',
      work_item: {
        kind: 'research',
        intent: 'information_research',
        project: projectId,
        risk_flags: [],
        labels: [],
      },
    },
    { workflowExecutionCapability: capability },
  );

  return { graph, workItem, dispatchedRoles };
}

test('public Mastra dispatch executes configured research branches through the typed unit adapter', async () => {
  const fixture = await configuredMastraUnitExecutionFixture(false, true);
  const result = await expectAsyncReturned(() => fixture.graph.dispatch(fixture.workItem.id));
  expect(result.workflowId).toBe('information_research_light');
  expect(result.failedAssignments).toEqual([]);
  expect(result.stageOutputs.research_parallel?.map((output) => output.role)).toEqual([
    'documentation-researcher',
    'code-researcher',
    'platform-researcher',
  ]);
  expect(result.stageOutputs.synthesize_research?.map((output) => output.role)).toEqual(['research-synthesizer']);
  expect(result.stageOutputs.optional_security_research).toEqual([]);

  for (const output of [
    ...(result.stageOutputs.research_parallel ?? []),
    ...(result.stageOutputs.synthesize_research ?? []),
  ]) {
    expect(output.output).toEqual({ observed: output.role });
    expect(output.outputDigest).toBe(canonicalJsonDigest(output.output));
    expect(Object.isFrozen(output.output)).toBe(true);
  }

  expect(fixture.dispatchedRoles.slice().sort()).toEqual([
    'code-researcher',
    'documentation-researcher',
    'platform-researcher',
    'research-synthesizer',
  ]);
});

test('public Mastra dispatch reports failed research assignments and skips later stages', async () => {
  const fixture = await configuredMastraUnitExecutionFixture(true);
  const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
  expect(() => {
    throw failure;
  }).toThrow(/Mastra configured workflow execution failed: configured workflow assignment failed/i);
  expect(fixture.dispatchedRoles.slice().sort()).toEqual([
    'code-researcher',
    'documentation-researcher',
    'platform-researcher',
  ]);
});

test('public Mastra dispatch reports a non-Error assignment rejection', async () => {
  const fixture = await configuredMastraUnitExecutionFixture('controlled non-Error assignment failure');
  const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
  expect(failure).toBeInstanceOf(Error);

  if (!(failure instanceof Error)) throw new Error('Expected the public dispatch to reject with an Error.');
  expect(failure.message).toContain('controlled non-Error assignment failure');
  expect(() => {
    throw failure;
  }).toThrow(/Mastra configured workflow execution failed: configured workflow assignment failed/i);
  expect(fixture.dispatchedRoles.slice().sort()).toEqual([
    'code-researcher',
    'documentation-researcher',
    'platform-researcher',
  ]);
});

test.each([
  [
    'tripwire',
    { status: 'tripwire', tripwire: { reason: 'dependency tripwire fixture' } },
    'workflow tripwire: dependency tripwire fixture',
  ],
  ['suspended', { status: 'suspended' }, 'workflow stopped with status suspended'],
] as const)('public Mastra dispatch preserves dependency %s status', async (_label, result, message) => {
  const createRun = spyOn(Workflow.prototype, 'createRun').mockImplementation(async function (
    this: Workflow,
    ...args: Parameters<Workflow['createRun']>
  ) {
    createRun.mockRestore();
    const run = await this.createRun(...args);
    const start = run.start.bind(run);

    const substitutedStart = spyOn(run, 'start').mockImplementation(async (...startArgs) => {
      try {
        const observed = await start(...startArgs);
        expect(observed.status).toBe('success');

        const substituted = { ...observed };
        Object.assign(substituted, result);

        return substituted;
      } finally {
        substitutedStart.mockRestore();
      }
    });

    return run;
  });

  try {
    const fixture = await configuredMastraUnitExecutionFixture(false);
    const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('Expected public dispatch to reject with an Error.');
    expect(failure.message).toContain(message);
    expect(fixture.dispatchedRoles.slice().sort()).toEqual([
      'code-researcher',
      'documentation-researcher',
      'platform-researcher',
      'research-synthesizer',
    ]);
  } finally {
    createRun.mockRestore();
  }
});

test('public Mastra dispatch skips the remaining assignments after a sequential failure', async () => {
  const fixture = await configuredMastraUnitExecutionFixture(
    { role: 'documentation-researcher', message: 'first sequential assignment failed' },
    false,
    true,
  );

  const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
  expect(() => {
    throw failure;
  }).toThrow(/Mastra configured workflow execution failed: configured workflow assignment failed/i);
  expect(fixture.dispatchedRoles).toEqual(['documentation-researcher']);
});

test('a late dependency assignment callback is denied after its workflow finishes', async () => {
  const thenDescriptor = Object.getOwnPropertyDescriptor(Workflow.prototype, 'then');

  if (!hasWorkflowThenMethod(thenDescriptor)) throw new Error('Workflow then method is unavailable');
  const thenMethod = thenDescriptor.value;
  let late: (() => ReturnType<Parameters<typeof Workflow.prototype.then>[0]['execute']>) | undefined;
  let restoreExecution: (() => void) | undefined;

  const then = spyOn(Workflow.prototype, 'then').mockImplementation(
    new Proxy(thenMethod, {
      apply(target, receiver, argumentsList: Parameters<typeof Workflow.prototype.then>) {
        if (!(receiver instanceof Workflow)) throw new Error('Workflow then receiver is unavailable');
        const [step] = argumentsList;

        if (step.id === 'research_parallel-assignment-0') {
          const execute = step.execute.bind(step);

          const execution = spyOn(step, 'execute').mockImplementation(async (parameters) => {
            late = async () => execute(parameters);

            return execute(parameters);
          });

          restoreExecution = () => execution.mockRestore();
        }

        const appended = target.apply(receiver, argumentsList);

        if (!(appended instanceof Workflow)) throw new Error('Workflow then did not return a workflow');

        return appended;
      },
    }),
  );

  try {
    const fixture = await configuredMastraUnitExecutionFixture(false, false, true);
    const normal = await expectAsyncReturned(() => fixture.graph.dispatch(fixture.workItem.id));
    expect(normal.failedAssignments).toEqual([]);
    const dispatched = [...fixture.dispatchedRoles];
    then.mockRestore();
    restoreExecution?.();

    if (!late) throw new Error('Expected the real assignment callback to execute');
    const result = await expectAsyncReturned(late);

    if (
      !result ||
      !isObjectValue(result) ||
      !('failedAssignments' in result) ||
      !Array.isArray(result.failedAssignments)
    )
      throw new Error('Late assignment did not return a failure result');
    expect(result.failedAssignments).toHaveLength(1);
    expect(result.failedAssignments[0]).toContain('configured workflow execution has stopped');
    expect(fixture.dispatchedRoles).toEqual(dispatched);
  } finally {
    then.mockRestore();
    restoreExecution?.();
  }
});

test('Mastra defaults, hooks, and diagnostic boundaries execute', async () => {
  const { repositoryRoot, config } = configuredTestContext();
  expect(() => invokeUntrusted(sanitizeDiagnostic, [config, null])).toThrow(/diagnostic|string|non-empty/i);
  expect(Buffer.byteLength(sanitizeDiagnostic(config, 'x'.repeat(10_000)), 'utf8')).toBeLessThanOrEqual(10_000);
  expect(
    Buffer.byteLength(
      sanitizeDiagnostic({ ...config, observability: { ...config.observability, max_error_log_bytes: 5 } }, 'abcdefgh'),
      'utf8',
    ),
  ).toBeLessThanOrEqual(5);
  expect(sanitizeDiagnostic(config, 'url=https://alice:supersecret@example.com')).toContain(
    'https://alice:[REDACTED]@example.com',
  );
  expect(sanitizeDiagnostic(config, '42')).toBe('42');
  expect(() => sanitizeDiagnostic(config, 'x'.repeat(4 * 1024 * 1024 + 1))).toThrow(/bounded input/);
  const configured = createConfiguredMastra(repositoryRoot);
  expect(configured.workflowId).toBeTypeOf('string');
  {
    const failure = await rejectionReason(configured.dispatch(''));
    expect(() => {
      throw failure;
    }).toThrow(/work item id/i);
  }

  {
    const failure = await rejectionReason(configured.dispatch('work-coverage'));
    expect(() => {
      throw failure;
    }).toThrow(/opaque host capability/);
  }

  const afterToolCall = configured.hooks.afterToolCall;

  if (!afterToolCall) throw new Error('Expected the configured afterToolCall hook.');
  expect(await afterToolCall({ toolName: 'source.read', input: {}, context: {} })).toBeUndefined();
});

function isUnknownFunction(value: unknown): value is (this: unknown, ...args: unknown[]) => unknown {
  return typeof value === 'function';
}

function isLibSQLInit(value: unknown): value is LibSQLStore['init'] {
  return typeof value === 'function';
}

function isLibSQLClose(value: unknown): value is LibSQLStore['close'] {
  return typeof value === 'function';
}

test('LibSQL constructor failure preserves its cause and removes the temporary root', async () => {
  const deadline = performance.now() + 5_000;
  const failure = new Error('injected LibSQL constructor failure');
  const originalConstructor = libsql.LibSQLStore;
  const rootObservation = await observeLibSqlSmokeRoot();
  let observedRoot: string | undefined;

  try {
    const constructor = spyOn(libsql, 'LibSQLStore');

    try {
      // Bun's spy types cover callable exports, while this dependency is constructed.
      const mockImplementation: unknown = constructor.mockImplementation.bind(constructor);

      if (!isUnknownFunction(mockImplementation)) throw new Error('LibSQLStore spy mockImplementation is unavailable');
      mockImplementation.call(undefined, function failConstruction() {
        throw failure;
      });
      const rejected = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
      rootObservation.assertOneRoot();
      observedRoot = rootObservation.root();
      expect(rejected).toBe(failure);
      expect(constructor).toHaveBeenCalledTimes(1);
      expect(await libSqlSmokeRootExists(observedRoot)).toBe(false);
    } finally {
      constructor.mockRestore();
    }
  } catch (error) {
    if (observedRoot !== undefined) console.error(`Failed LibSQL constructor fixture root: ${observedRoot}`);
    throw error;
  } finally {
    await rootObservation.restore();
  }

  expect(libsql.LibSQLStore).toBe(originalConstructor);
  expect(await runLibSqlSmoke()).toEqual({ reopened: true, persisted: true, cleanupDeferred: false });
  assertLibSqlSmokeDeadline(deadline, 'constructor failure and restored store');
}, 5_000);

test('LibSQL cleanup retries the first store after its initial close fails', async () => {
  const deadline = performance.now() + 5_000;
  const originalClose: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'close')?.value;

  if (!isLibSQLClose(originalClose)) throw new Error('LibSQL close method is unavailable');
  const rootObservation = await observeLibSqlSmokeRoot();
  let closeCalls = 0;

  const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
    closeCalls += 1;

    if (closeCalls === 1) throw new Error('injected initial LibSQL close failure');
    await originalClose.call(this);
  });

  try {
    const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
    rootObservation.assertOneRoot();
    assertLibSqlSmokeDeadline(deadline, 'initial-close retry');
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('Expected LibSQL smoke to reject with an Error.');
    expect(failure.message).toBe('injected initial LibSQL close failure');
    expect(closeCalls).toBe(2);
  } finally {
    close.mockRestore();
    await rootObservation.restore();
  }

  expect(await libSqlSmokeRootExists(rootObservation.root())).toBe(false);
  assertLibSqlSmokeDeadline(deadline, 'initial-close retry cleanup');
}, 5_000);

test('LibSQL smoke preserves body and close failures and retains the root', async () => {
  const deadline = performance.now() + 5_000;
  const originalInit: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'init')?.value;
  const originalClose: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'close')?.value;

  if (!isLibSQLInit(originalInit) || !isLibSQLClose(originalClose))
    throw new Error('LibSQL init and close methods are unavailable');
  const rootObservation = await observeLibSqlSmokeRoot();
  const bodyFailure = new Error('injected LibSQL smoke body failure');
  const closeFailure = new Error('injected LibSQL cleanup close failure');
  let closeCalls = 0;

  const init = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (this: LibSQLStore) {
    await originalInit.call(this);
    throw bodyFailure;
  });

  const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
    closeCalls += 1;
    await originalClose.call(this);
    throw closeFailure;
  });

  try {
    const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
    rootObservation.assertOneRoot();
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('Expected LibSQL smoke to reject with AggregateError.');
    const errors: unknown[] = failure.errors;
    expect(errors[0]).toBe(bodyFailure);
    expect(errors[1]).toBeInstanceOf(AggregateError);
    const cleanupFailure = errors[1];

    if (!(cleanupFailure instanceof AggregateError))
      throw new Error('Expected LibSQL cleanup failure to be AggregateError.');
    expect(cleanupFailure.errors).toEqual([closeFailure]);
    const retainedRoot = retainedLibSqlSmokeRoot(failure);
    expect(retainedRoot).toBe(rootObservation.root());
    expect(await libSqlSmokeRootExists(retainedRoot)).toBe(true);
    expect(closeCalls).toBe(1);
    assertLibSqlSmokeDeadline(deadline, 'body and close failure assertions');
  } finally {
    close.mockRestore();
    init.mockRestore();
    await rootObservation.restore();
  }

  await removeRetainedLibSqlSmokeRoot(rootObservation.root(), deadline);
}, 5_000);

test('LibSQL smoke reports cleanup-only failure and retains the root', async () => {
  const deadline = performance.now() + 5_000;
  const originalClose: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'close')?.value;

  if (!isLibSQLClose(originalClose)) throw new Error('LibSQL close method is unavailable');
  const rootObservation = await observeLibSqlSmokeRoot();
  const closeFailure = new Error('injected final LibSQL close failure');
  let closeCalls = 0;

  const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
    closeCalls += 1;
    await originalClose.call(this);

    if (closeCalls === 2) throw closeFailure;
  });

  try {
    const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
    rootObservation.assertOneRoot();
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('Expected LibSQL smoke to reject with AggregateError.');
    expect(failure.errors).toEqual([closeFailure]);
    const retainedRoot = retainedLibSqlSmokeRoot(failure);
    expect(retainedRoot).toBe(rootObservation.root());
    expect(await libSqlSmokeRootExists(retainedRoot)).toBe(true);
    expect(closeCalls).toBe(2);
    assertLibSqlSmokeDeadline(deadline, 'cleanup-only failure assertions');
  } finally {
    close.mockRestore();
    await rootObservation.restore();
  }

  await removeRetainedLibSqlSmokeRoot(rootObservation.root(), deadline);
}, 5_000);

test('LibSQL smoke preserves a thrown undefined body failure after successful cleanup', async () => {
  const deadline = performance.now() + 5_000;
  const originalInit: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'init')?.value;
  const originalClose: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'close')?.value;

  if (!isLibSQLInit(originalInit) || !isLibSQLClose(originalClose))
    throw new Error('LibSQL init and close methods are unavailable');
  const rootObservation = await observeLibSqlSmokeRoot();
  let closeCalls = 0;

  const init = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (this: LibSQLStore) {
    await originalInit.call(this);
    throw undefined;
  });

  const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
    closeCalls += 1;
    await originalClose.call(this);
  });

  try {
    expect(await rejectionReason(rootObservation.run(() => runLibSqlSmoke()))).toBeUndefined();
    rootObservation.assertOneRoot();
    expect(closeCalls).toBe(1);
    expect(await libSqlSmokeRootExists(rootObservation.root())).toBe(false);
    assertLibSqlSmokeDeadline(deadline, 'thrown-undefined cleanup assertions');
  } finally {
    close.mockRestore();
    init.mockRestore();
    await rootObservation.restore();
  }
}, 5_000);

test('LibSQL smoke preserves a thrown undefined body failure and cleanup cause', async () => {
  const deadline = performance.now() + 5_000;
  const originalInit: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'init')?.value;
  const originalClose: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'close')?.value;

  if (!isLibSQLInit(originalInit) || !isLibSQLClose(originalClose))
    throw new Error('LibSQL init and close methods are unavailable');
  const rootObservation = await observeLibSqlSmokeRoot();
  const closeFailure = new Error('injected LibSQL close failure after undefined body failure');

  const init = spyOn(LibSQLStore.prototype, 'init').mockImplementation(async function (this: LibSQLStore) {
    await originalInit.call(this);
    throw undefined;
  });

  const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
    await originalClose.call(this);
    throw closeFailure;
  });

  try {
    const failure = await rejectionReason(rootObservation.run(() => runLibSqlSmoke()));
    rootObservation.assertOneRoot();
    expect(failure).toBeInstanceOf(AggregateError);

    if (!(failure instanceof AggregateError)) throw new Error('Expected LibSQL smoke to reject with AggregateError.');
    const errors: unknown[] = failure.errors;
    expect(errors).toHaveLength(2);
    expect(errors[0]).toBeUndefined();
    expect(errors[1]).toBeInstanceOf(AggregateError);
    const cleanupFailure = errors[1];

    if (!(cleanupFailure instanceof AggregateError))
      throw new Error('Expected LibSQL cleanup failure to be AggregateError.');
    expect(cleanupFailure.errors).toEqual([closeFailure]);
    const retainedRoot = retainedLibSqlSmokeRoot(failure);
    expect(retainedRoot).toBe(rootObservation.root());
    expect(await libSqlSmokeRootExists(retainedRoot)).toBe(true);
    assertLibSqlSmokeDeadline(deadline, 'undefined body and cleanup failure assertions');
  } finally {
    close.mockRestore();
    init.mockRestore();
    await rootObservation.restore();
  }

  await removeRetainedLibSqlSmokeRoot(rootObservation.root(), deadline);
}, 5_000);

test('LibSQL smoke returns the public success shape after closing and removing its root', async () => {
  const deadline = performance.now() + 5_000;
  const originalClose: unknown = Object.getOwnPropertyDescriptor(LibSQLStore.prototype, 'close')?.value;

  if (!isLibSQLClose(originalClose)) throw new Error('LibSQL close method is unavailable');
  const rootObservation = await observeLibSqlSmokeRoot();
  let closeCalls = 0;

  const close = spyOn(LibSQLStore.prototype, 'close').mockImplementation(async function (this: LibSQLStore) {
    closeCalls += 1;
    await originalClose.call(this);
  });

  try {
    expect(await rootObservation.run(() => runLibSqlSmoke())).toEqual({
      reopened: true,
      persisted: true,
      cleanupDeferred: false,
    });
    rootObservation.assertOneRoot();
    expect(closeCalls).toBe(2);
    expect(await libSqlSmokeRootExists(rootObservation.root())).toBe(false);
    assertLibSqlSmokeDeadline(deadline, 'successful smoke cleanup assertions');
  } finally {
    close.mockRestore();
    await rootObservation.restore();
  }
}, 5_000);

async function observeLibSqlSmokeRoot(): Promise<{
  assertOneRoot(): void;
  restore(): Promise<void>;
  root(): string;
  run<T>(operation: () => Promise<T>): Promise<T>;
}> {
  const observedRoots: string[] = [];
  const scopeToken = Symbol('LibSQL smoke root observation');
  const scope = new AsyncLocalStorage<symbol>();
  const originalFsPromises = { ...fsPromises };
  const smokePrefix = path.join(tmpdir(), 'agent-runtime-new-libsql-');
  await mock.module('node:fs/promises', () => ({
    ...originalFsPromises,
    mkdtemp: async (...args: Parameters<typeof mkdtemp>): Promise<string> => {
      const root = await originalFsPromises.mkdtemp(...args);

      if (scope.getStore() === scopeToken && args[0] === smokePrefix) observedRoots.push(root);

      return root;
    },
  }));

  return {
    assertOneRoot(): void {
      expect(observedRoots).toHaveLength(1);
    },
    async restore(): Promise<void> {
      await mock.module('node:fs/promises', () => ({ ...originalFsPromises }));
    },
    root(): string {
      const [root] = observedRoots;

      if (root === undefined || observedRoots.length !== 1)
        throw new Error('Expected exactly one root from this LibSQL smoke invocation');

      return root;
    },
    run<T>(operation: () => Promise<T>): Promise<T> {
      return scope.run(scopeToken, operation);
    },
  };
}

async function libSqlSmokeRootExists(root: string): Promise<boolean> {
  try {
    await stat(root);

    return true;
  } catch (error) {
    if (isObjectValue(error) && error !== null && 'code' in error && error.code === 'ENOENT') return false;
    throw error;
  }
}

function assertLibSqlSmokeDeadline(deadline: number, stage: string): void {
  if (!Number.isFinite(deadline) || performance.now() >= deadline)
    throw new Error(`LibSQL smoke case deadline elapsed ${stage}`);
}

async function removeRetainedLibSqlSmokeRoot(root: string, deadline: number): Promise<void> {
  assertLibSqlSmokeDeadline(deadline, 'before retained-root cleanup');
  await rm(root, { recursive: true, force: true });
  assertLibSqlSmokeDeadline(deadline, 'after retained-root cleanup');

  if (await libSqlSmokeRootExists(root)) throw new Error(`LibSQL smoke root remained after cleanup: ${root}`);
  assertLibSqlSmokeDeadline(deadline, 'after retained-root cleanup verification');
}

function retainedLibSqlSmokeRoot(failure: unknown): string {
  const prefix = 'LibSQL smoke cleanup failed; retained temporary root: ';

  if (failure instanceof AggregateError) {
    if (failure.message.startsWith(prefix)) return failure.message.slice(prefix.length);

    for (const error of failure.errors) {
      try {
        return retainedLibSqlSmokeRoot(error);
      } catch {
        continue;
      }
    }
  }

  throw new Error('LibSQL smoke error did not report retained root custody');
}

function invokeUntrusted(
  target: (...args: never[]) => unknown,
  ...invocation: [readonly unknown[]] | [unknown, readonly unknown[]]
): unknown {
  const [receiver, args] = invocation.length === 1 ? [undefined, invocation[0]] : invocation;

  if (!isUnknownFunction(target)) throw new TypeError('untrusted call target is not a function');

  return target.call(receiver, ...args);
}
