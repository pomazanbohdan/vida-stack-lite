import {
  structuredJsonValue,
  type CanonicalJsonObject,
  type CanonicalJsonValue,
} from '../../src/contracts/canonical-json-core.ts';
import { expect } from 'bun:test';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { canonicalJsonDigest, loadRuntimeConfig, validateRuntimeConfig } from '../../src/index.ts';
import type { AgentRuntimeConfig, WorkflowBinding } from '../../src/config/runtime-config.ts';
import {
  loadRuntimeConfig as loadRuntimeConfigSource,
  parseRuntimeConfigYaml,
} from '../../src/config/runtime-config.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';

export const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const temporaryRoots: string[] = [];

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

export const authorityText = configuredAuthorityBytes
  ? configuredAuthorityBytes.toString('utf8')
  : portableRuntimeConfigText(templateText);

export const repositoryRoot = configuredRoot ?? (await fixtureRoot(authorityText));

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

export function required<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing fixture value: ${label}`);

  return value;
}

export function malformedJson(value: AgentRuntimeConfig): CanonicalJsonValue {
  const serialized = JSON.stringify(value);

  if (serialized === undefined) throw new Error('fixture cannot be serialized as JSON');
  const parsed: unknown = JSON.parse(serialized);

  return structuredJsonValue(parsed);
}

export function record(value: CanonicalJsonValue, label: string): CanonicalJsonObject {
  if (!isRecord(value)) throw new Error(`fixture is not a record: ${label}`);

  return value;
}

export function setMalformedPath(
  root: CanonicalJsonValue,
  pathParts: readonly (string | number)[],
  value: CanonicalJsonValue,
): void {
  let parent = root;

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
    if (!Reflect.set(record(parent, key), key, value)) throw new Error('fixture path is not writable');
  }
}

export function malformedPath(root: CanonicalJsonValue, pathParts: readonly string[]): CanonicalJsonValue {
  let value = root;

  for (const key of pathParts) value = required(record(value, key)[key], key);

  return value;
}

export function requiredStringArray(value: CanonicalJsonValue, label: string): string[] {
  if (!Array.isArray(value)) throw new Error(`fixture field is not a string array: ${label}`);
  const items: unknown[] = value;
  const strings: string[] = [];

  for (const item of items) {
    if (!isStringValue(item)) throw new Error(`fixture field is not a string array: ${label}`);
    strings.push(item);
  }

  return strings;
}

export function unknownArray(value: CanonicalJsonValue, label: string): CanonicalJsonValue[] {
  if (!Array.isArray(value)) throw new Error(`fixture field is not an array: ${label}`);

  return value;
}

export function schemaRequiredFields(jsonText: string): string[] {
  const schema: unknown = JSON.parse(jsonText);

  return requiredStringArray(
    required(record(structuredJsonValue(schema), 'schema')['required'], 'required'),
    'schema.required',
  );
}

export function fixtureProject(config: AgentRuntimeConfig, excluded?: string): string {
  const team = required(config.teams['default-development'], 'default team');

  return required(
    config.projects.find(
      (project) => project.project_id !== excluded && team.allowed_projects.includes(project.project_id),
    ),
    'registered, allowed fixture project',
  ).project_id;
}

export function setFixtureField<T extends object, Key extends keyof T>(target: T, key: Key, value: T[Key]): void {
  if (!Reflect.set(target, key, value)) throw new Error(`fixture field is not writable: ${String(key)}`);
}

export function applyBindingMismatch(
  binding: WorkflowBinding,
  field: string,
  value: string | readonly string[] | undefined,
  config: AgentRuntimeConfig,
): void {
  if (field === 'team' && isStringValue(value)) setFixtureField(binding, 'team', value);
  else if (field === 'work_item_kinds' && Array.isArray(value) && value.every((item) => item === 'feature'))
    setFixtureField(binding, 'work_item_kinds', ['feature']);
  else if (field === 'intents' && Array.isArray(value) && value.every((item) => item === 'implementation_change'))
    setFixtureField(binding, 'intents', ['implementation_change']);
  else if (field === 'projects') setFixtureField(binding, 'projects', [fixtureProject(config, fixtureProject(config))]);
  else if (field === 'risks' && Array.isArray(value) && value.every((item) => item === 'security'))
    setFixtureField(binding, 'risks', ['security']);
  else if (field === 'labels' && Array.isArray(value) && value.every((item) => item === 'urgent'))
    setFixtureField(binding, 'labels', ['urgent']);
  else throw new Error(`unsupported binding mismatch fixture: ${field}`);
}

export function mutableClone<T>(value: T): T {
  return structuredClone(value);
}

export function mutableJsonConfigClone(value: AgentRuntimeConfig): AgentRuntimeConfig {
  return mutableClone(validateRuntimeConfig(malformedJson(value)));
}

function portableRuntimeConfigText(yaml: string): string {
  const sourceConfig = parseRuntimeConfigYaml(yaml);

  const config = mutableClone(
    validateRuntimeConfig(
      JSON.parse(
        JSON.stringify(sourceConfig, (_key, value: CanonicalJsonValue) =>
          isStringValue(value) ? value.replaceAll(fixtureBundle, 'vida-agent') : value,
        ),
      ),
    ),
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

export async function fixtureRoot(yaml: string = authorityText): Promise<string> {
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

export async function configuredOperationVariant(
  id: string,
  field: string,
  value: string | null,
): Promise<AgentRuntimeConfig> {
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

export async function expectYamlFailure(transform: (yaml: string) => string, pattern: RegExp): Promise<void> {
  const transformed = transform(authorityText);
  expect(transformed).not.toBe(authorityText);
  const root = await fixtureRoot(transformed);
  expect(() => loadRuntimeConfig(root)).toThrow(pattern);
}
