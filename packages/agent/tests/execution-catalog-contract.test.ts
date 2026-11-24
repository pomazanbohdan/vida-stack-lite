import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import { parseRuntimeConfigDocument } from '../src/config/runtime-config.ts';
import { parseExecutionCatalog, type CatalogKind, type CatalogOrigin } from '../src/config/execution-catalog.ts';
import { resolveExecutionRoute, type ValidatedRoutingInput } from '../src/config/execution-routing.ts';
import { deriveWorkflowObligations } from '../src/orchestration/workflow-obligations.ts';
import { sdkCompatibilityManifest } from '../tooling/pack-sdk.ts';
import { standaloneBuildInputInventory } from '../tooling/maintained-source-inventory.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const repositoryRoot = path.resolve(packageRoot, '../..');
const componentKinds = ['roles', 'profiles', 'tasks', 'teams', 'workflows'] as const;
const levels = ['compact', 'standard', 'extended'] as const;
interface DocumentMeta {
  file_id: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

interface ComponentMeta extends DocumentMeta {
  source?: { package_id: string; package_version: string; source_id: string };
}

interface ComponentDocument {
  schema: string;
  kind: CatalogKind;
  origin: CatalogOrigin;
  meta: ComponentMeta;
  entries: Record<string, Record<string, unknown>>;
}

interface FilePin {
  path: string;
  file_id: string;
  sha256: string;
}

interface EntryProof {
  file_id: string;
  body_digest: string;
  derived_from?: { ref: string; base_body_digest: string };
}

type Provenance = Record<CatalogOrigin, Record<CatalogKind, Record<string, EntryProof>>>;

interface CatalogPins {
  package: Record<CatalogKind, FilePin>;
  custom: Record<CatalogKind, FilePin>;
  enablement: FilePin;
  routing: FilePin;
}

interface RouteDefinition {
  enabled: boolean;
  workflow_ref: string;
  teams_by_level: Record<string, string>;
  default_level: string;
  completion_profile: string;
}

interface ProductRouteRules {
  default_route?: string;
  by_kind?: Record<string, string>;
}

interface GlobalRouteRules {
  default_route: string;
  by_kind?: Record<string, string>;
}

interface RoutingDocument {
  schema: string;
  meta: DocumentMeta;
  routes: Record<string, RouteDefinition>;
  global: GlobalRouteRules;
  products?: Record<string, ProductRouteRules>;
  [key: string]: unknown;
}

interface EnablementDocument {
  schema: string;
  meta: DocumentMeta;
  enabled: Record<string, boolean>;
}

interface ProjectBase {
  schema: string;
  revision: unknown;
  projects: Record<string, unknown>[];
  work_items: Record<string, unknown>;
  [key: string]: unknown;
}

interface ProjectFixture extends ProjectBase {
  catalog_source: Record<string, unknown>;
  catalog_components: CatalogPins;
  catalog_provenance: Provenance;
}

interface CatalogInput {
  project: ProjectFixture;
  routing: RoutingDocument;
  enabled: EnablementDocument;
  components: Record<CatalogOrigin, Record<CatalogKind, ComponentDocument>>;
  file_digests: Record<string, string>;
}

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainRecord(value)) throw new Error(label + ' must be a plain object.');
  return value;
}

function recordArray(value: unknown, label: string): Record<string, unknown>[] {
  if (!Array.isArray(value)) throw new Error(label + ' must be an array.');
  return value.map((item: unknown, index: number) => requireRecord(item, label + ' entry ' + index));
}

function emptyPin(): FilePin {
  return { path: '', file_id: '', sha256: '' };
}

function emptyKindPins(): Record<CatalogKind, FilePin> {
  return { roles: emptyPin(), profiles: emptyPin(), tasks: emptyPin(), teams: emptyPin(), workflows: emptyPin() };
}

function emptyProofs(): Record<CatalogKind, Record<string, EntryProof>> {
  return { roles: {}, profiles: {}, tasks: {}, teams: {}, workflows: {} };
}

function baseProject(): ProjectBase {
  const raw = readFileSync(path.join(repositoryRoot, 'agent-runtime.config.v1.yaml'), 'utf8');
  const config = requireRecord(parseRuntimeConfigDocument(raw), 'runtime config');
  const {
    schema: _schema,
    version: _version,
    config_revision,
    agents: _agents,
    teams: _teams,
    workflows: _workflows,
    workflow_bindings: _bindings,
    ...retained
  } = config;
  const workItems = requireRecord(retained.work_items, 'project work items');
  workItems.types = { ...requireRecord(workItems.types, 'project work item types'), task: true };
  return {
    ...retained,
    schema: 'VidaProjectConfig',
    revision: config_revision,
    projects: recordArray(retained.projects, 'project products'),
    work_items: workItems,
  };
}

function component(
  origin: CatalogOrigin,
  kind: CatalogKind,
  entries: Record<string, Record<string, unknown>>,
): ComponentDocument {
  const id = origin + '-' + kind;
  const meta: ComponentMeta = {
    file_id: id,
    revision: 1,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  };
  if (origin === 'package') meta.source = { package_id: 'vida-agent', package_version: '0.1.9', source_id: 'source-1' };
  return { schema: 'ExecutionCatalogComponent', kind, origin, meta, entries };
}

function scoped(body: Record<string, unknown>): Record<string, unknown> {
  return { scope: { repository: true }, ...body };
}

function role(
  actor_class = 'source_writer',
  allowed_effects = ['read', 'source_write', 'test_execute', 'delivery_prepare'],
): Record<string, unknown> {
  return scoped({ actor_class, capabilities: ['execute-work'], allowed_effects });
}

function profile(): Record<string, unknown> {
  return scoped({
    model: 'test-model',
    reasoning: 'high',
    execution_mode: 'standard',
    mutation_scope: 'repository_source',
    tools_policy: 'developer',
    egress_policy: 'none',
  });
}

function task(): Record<string, unknown> {
  return scoped({
    version: 1,
    purpose: 'Implement admitted work',
    inputs: [],
    outputs: [],
    instructions: 'Implement only the approved work.',
    acceptance: ['all contracts pass'],
    required_effects: ['source_write'],
    terminal_outcomes: ['complete'],
  });
}

function team(level: string): Record<string, unknown> {
  return scoped({
    level,
    members: ['package:role/developer'],
    task_assignments: {
      'package:task/implementation-task': {
        role: 'package:role/developer',
        profile: 'package:profile/standard-profile',
      },
    },
    assurance_roles: {},
    independent_of: [],
    allowed_work_kinds: ['task'],
    allowed_projects: ['*'],
  });
}

function stage(id: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id,
    label: 'Stage ' + id,
    kind: 'develop',
    mode: 'single',
    assignments: [
      {
        task: 'package:task/implementation-task',
        role: 'package:role/developer',
        profile: 'package:profile/standard-profile',
      },
    ],
    consumes: [],
    produces: [],
    context_source_ids: [],
    context_skill_refs: [],
    risk_flags: [],
    ...overrides,
  };
}

function branch(to: string, when?: Record<string, unknown>): Record<string, unknown> {
  return when === undefined ? { to } : { to, when };
}

function group(
  from: string,
  outcome: string,
  branches: Record<string, unknown>[],
  mode = 'single_choice',
): Record<string, unknown> {
  return { from, outcome, mode, branches };
}

function workflow(): Record<string, unknown> {
  return scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'implement',
    terminal_stages: ['implement'],
    stages: [stage('implement', { produces: ['ImplementationResult/v1'] })],
    transitions: [],
  });
}

function setWorkflow(input: CatalogInput, body: Record<string, unknown>): void {
  input.components.package.workflows.entries['generic-flow'] = body;
}

function linearWorkflow(): Record<string, unknown> {
  return scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'plan',
    terminal_stages: ['ship'],
    stages: [
      stage('plan', { kind: 'research', produces: ['WorkItem/v1'] }),
      stage('build', { produces: ['ImplementationResult/v1'] }),
      stage('ship', { kind: 'deliver' }),
    ],
    transitions: [
      group('plan', 'success', [branch('build')]),
      group('build', 'success', [branch('ship', { type: 'intent_is', intent: 'task_execution' })]),
    ],
  });
}

function diamondWorkflow(join = true): Record<string, unknown> {
  const joinStage = join ? { join: 'all_success' } : {};
  return scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'start',
    terminal_stages: ['end'],
    stages: [
      stage('start', { kind: 'research' }),
      stage('left', { kind: 'synthesize' }),
      stage('right', { kind: 'develop' }),
      stage('end', { kind: 'validate', ...joinStage }),
    ],
    transitions: [
      group('start', 'success', [branch('left'), branch('right')], 'fan_out'),
      group('left', 'success', [branch('end')]),
      group('right', 'success', [branch('end')]),
    ],
  });
}

function route(): RouteDefinition {
  return {
    enabled: true,
    workflow_ref: 'package:workflow/generic-flow',
    teams_by_level: {
      compact: 'package:team/compact-team',
      standard: 'package:team/standard-team',
      extended: 'package:team/extended-team',
    },
    default_level: 'standard',
    completion_profile: 'source_only',
  };
}

function projectIds(project: unknown): string[] {
  const rows = requireRecord(project, 'project manifest').projects;
  if (!Array.isArray(rows)) throw new Error('project manifest projects must be an array.');
  return rows.map((item: unknown, index: number) => {
    const row = requireRecord(item, 'project manifest product ' + index);
    const id = row.project_id ?? row.id;
    if (typeof id !== 'string') throw new Error('project manifest product ' + index + ' lacks a string id.');
    return id;
  });
}

function makeInput(): CatalogInput {
  const components: CatalogInput['components'] = {
    package: {
      roles: component('package', 'roles', { developer: role() }),
      profiles: component('package', 'profiles', { 'standard-profile': profile() }),
      tasks: component('package', 'tasks', { 'implementation-task': task() }),
      teams: component('package', 'teams', {
        'compact-team': team('compact'),
        'standard-team': team('standard'),
        'extended-team': team('extended'),
      }),
      workflows: component('package', 'workflows', { 'generic-flow': workflow() }),
    },
    custom: {
      roles: component('custom', 'roles', {}),
      profiles: component('custom', 'profiles', {}),
      tasks: component('custom', 'tasks', {}),
      teams: component('custom', 'teams', {}),
      workflows: component('custom', 'workflows', {}),
    },
  };
  const source = {
    source_id: 'source-1',
    package_id: 'vida-agent',
    package_version: '0.1.9',
    artifact_ref: 'vida-agent/0.1.9',
    artifact_sha256: 'a'.repeat(64),
  };
  const provenance: Provenance = { package: emptyProofs(), custom: emptyProofs() };
  const enabled: Record<string, boolean> = {};
  const pins: CatalogPins = {
    package: emptyKindPins(),
    custom: emptyKindPins(),
    enablement: emptyPin(),
    routing: emptyPin(),
  };
  const digests: Record<string, string> = {};
  const routing: RoutingDocument = {
    schema: 'ExecutionRouting',
    meta: {
      file_id: 'routing-file',
      revision: 1,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    routes: { standard: route() },
    global: { default_route: 'standard' },
  };
  const enablement: EnablementDocument = {
    schema: 'ExecutionCatalogEnablement',
    meta: {
      file_id: 'enablement-file',
      revision: 1,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    },
    enabled,
  };
  for (const origin of ['package', 'custom'] as const) {
    for (const kind of componentKinds) {
      const document = components[origin][kind];
      const filePath = `.vida/catalog/${origin}/${kind}.yaml`;
      const fileId = document.meta.file_id;
      const entries = document.entries;
      const kindProof: Record<string, EntryProof> = {};
      for (const [id, body] of Object.entries(entries)) {
        const refKind = (
          { roles: 'role', profiles: 'profile', tasks: 'task', teams: 'team', workflows: 'workflow' } as const
        )[kind];
        enabled[`${origin}:${refKind}/${id}`] = true;
        kindProof[id] = { file_id: fileId, body_digest: canonicalJsonDigest(body) };
      }
      provenance[origin][kind] = kindProof;
      const pin = { path: filePath, file_id: fileId, sha256: canonicalJsonDigest(document) };
      pins[origin][kind] = pin;
      digests[filePath] = pin.sha256;
    }
  }
  pins.enablement = {
    path: '.vida/catalog/enabled.yaml',
    file_id: enablement.meta.file_id,
    sha256: canonicalJsonDigest(enablement),
  };
  pins.routing = { path: '.vida/routing.yaml', file_id: routing.meta.file_id, sha256: canonicalJsonDigest(routing) };
  const project: ProjectFixture = {
    ...baseProject(),
    catalog_source: source,
    catalog_components: pins,
    catalog_provenance: provenance,
  };
  digests['.vida/project.yaml'] = canonicalJsonDigest(project);
  digests['.vida/catalog/enabled.yaml'] = canonicalJsonDigest(enablement);
  digests['.vida/routing.yaml'] = canonicalJsonDigest(routing);
  return { project, routing, enabled: enablement, components, file_digests: digests };
}

function refreshDigests(input: CatalogInput): void {
  for (const origin of ['package', 'custom'] as const) {
    const provenance = input.project.catalog_provenance[origin];
    for (const kind of componentKinds) {
      const document = input.components[origin][kind];
      const filePath = `.vida/catalog/${origin}/${kind}.yaml`;
      const entries = document.entries;
      for (const [id, body] of Object.entries(entries))
        provenance[kind][id] = { file_id: document.meta.file_id, body_digest: canonicalJsonDigest(body) };
      for (const id of Object.keys(provenance[kind])) if (!Object.hasOwn(entries, id)) delete provenance[kind][id];
      const pin = input.project.catalog_components[origin][kind];
      pin.sha256 = canonicalJsonDigest(document);
      pin.file_id = document.meta.file_id;
      input.file_digests[filePath] = pin.sha256;
    }
  }
  for (const origin of ['package', 'custom'] as const)
    for (const kind of componentKinds)
      for (const id of Object.keys(input.components[origin][kind].entries)) {
        const singular = (
          { roles: 'role', profiles: 'profile', tasks: 'task', teams: 'team', workflows: 'workflow' } as const
        )[kind];
        input.enabled.enabled[`${origin}:${singular}/${id}`] = true;
      }
  input.project.catalog_components.enablement = {
    path: '.vida/catalog/enabled.yaml',
    file_id: input.enabled.meta.file_id,
    sha256: canonicalJsonDigest(input.enabled),
  };
  input.project.catalog_components.routing = {
    path: '.vida/routing.yaml',
    file_id: input.routing.meta.file_id,
    sha256: canonicalJsonDigest(input.routing),
  };
  input.file_digests['.vida/project.yaml'] = canonicalJsonDigest(input.project);
  input.file_digests['.vida/catalog/enabled.yaml'] = canonicalJsonDigest(input.enabled);
  input.file_digests['.vida/routing.yaml'] = canonicalJsonDigest(input.routing);
}

function parsed(input = makeInput()) {
  refreshDigests(input);
  return parseExecutionCatalog(input);
}

function routeInput(
  catalog: ReturnType<typeof parseExecutionCatalog>,
  projectId = projectIds(catalog.project)[0]!,
): ValidatedRoutingInput {
  return { work_id: 'work-1', attempt: 1, canonical_kind: 'task', project_ids: [projectId], catalog };
}

function assignRoute(input: CatalogInput, id: string, definition: RouteDefinition = route()): void {
  input.routing.routes[id] = structuredClone(definition);
}

function setProjectRoute(input: CatalogInput, projectId: string, rule: ProductRouteRules): void {
  input.routing.products ??= {};
  input.routing.products[projectId] = rule;
}

test('catalog-t01-parse-all-three-levels', () => {
  for (const level of levels) {
    const input = makeInput();
    input.routing.routes.standard!.default_level = level;
    expect((parsed(input).routing.routes as { standard: { default_level: string } }).standard.default_level).toBe(
      level,
    );
  }
  const incomplete = makeInput();
  delete incomplete.routing.routes.standard!.teams_by_level.standard;
  refreshDigests(incomplete);
  expect(() => parseExecutionCatalog(incomplete)).toThrow(/default level/);
});

test('catalog-t01-reject-unknown-class-contract-field-when-disabled', () => {
  const input = makeInput();
  input.components.package.roles.entries.developer!.actor_class = 'untrusted';
  input.enabled.enabled['package:role/developer'] = false;
  refreshDigests(input);
  expect(() => parseExecutionCatalog(input)).toThrow();
  const extra = makeInput();
  extra.components.package.tasks.entries['implementation-task']!.unregistered_contract = true;
  extra.enabled.enabled['package:task/implementation-task'] = false;
  refreshDigests(extra);
  expect(() => parseExecutionCatalog(extra)).toThrow();
});

test('catalog-t01-preserve-product-paths-metadata-across-json-clone', () => {
  const input = makeInput();
  const cloned = JSON.parse(JSON.stringify(input)) as CatalogInput;
  const catalog = parsed(cloned);
  expect(catalog.project.projects).toEqual(input.project.projects);
  expect(catalog.components.package.roles.meta).toEqual(input.components.package.roles.meta);
  expect(Object.isFrozen(catalog.project)).toBe(true);
  expect(Object.isFrozen((catalog.components.package.roles.entries as { developer: object }).developer)).toBe(true);
});

test('catalog-t01-refuse-malformed-model-foreign-identity', () => {
  const malformed = makeInput();
  malformed.project.schema = 'VidaProjectConfig/v1';
  refreshDigests(malformed);
  expect(() => parseExecutionCatalog(malformed)).toThrow();
  const foreign = makeInput();
  refreshDigests(foreign);
  foreign.project.catalog_provenance.package.roles.foreign = { file_id: 'package-roles', body_digest: 'f'.repeat(64) };
  foreign.file_digests['.vida/project.yaml'] = canonicalJsonDigest(foreign.project);
  expect(() => parseExecutionCatalog(foreign)).toThrow(/foreign identity/);
  const derived = makeInput();
  derived.components.custom.roles.entries.forked = role();
  refreshDigests(derived);
  const baseBody = derived.components.package.roles.entries.developer!;
  derived.project.catalog_provenance.custom.roles.forked!.derived_from = {
    ref: 'package:role/developer',
    base_body_digest: canonicalJsonDigest({ ...baseBody, falsified: true }),
  };
  derived.file_digests['.vida/project.yaml'] = canonicalJsonDigest(derived.project);
  expect(() => parseExecutionCatalog(derived)).toThrow(/does not bind its base body/);

  const selfDerived = makeInput();
  selfDerived.components.custom.roles.entries.forked = role();
  refreshDigests(selfDerived);
  selfDerived.project.catalog_provenance.custom.roles.forked!.derived_from = {
    ref: 'custom:role/forked',
    base_body_digest: canonicalJsonDigest(selfDerived.components.custom.roles.entries.forked),
  };
  selfDerived.file_digests['.vida/project.yaml'] = canonicalJsonDigest(selfDerived.project);
  expect(() => parseExecutionCatalog(selfDerived)).toThrow(/cannot derive from itself/);

  const cyclic = makeInput();
  cyclic.components.custom.roles.entries.first = role();
  cyclic.components.custom.roles.entries.second = role();
  refreshDigests(cyclic);
  cyclic.project.catalog_provenance.custom.roles.first!.derived_from = {
    ref: 'custom:role/second',
    base_body_digest: canonicalJsonDigest(cyclic.components.custom.roles.entries.second),
  };
  cyclic.project.catalog_provenance.custom.roles.second!.derived_from = {
    ref: 'custom:role/first',
    base_body_digest: canonicalJsonDigest(cyclic.components.custom.roles.entries.first),
  };
  cyclic.file_digests['.vida/project.yaml'] = canonicalJsonDigest(cyclic.project);
  expect(() => parseExecutionCatalog(cyclic)).toThrow(/derivation cycle/);
});

test('catalog-t01-pin-all-12-refs-without-aliases', () => {
  const input = makeInput();
  expect(
    Object.keys(input.project.catalog_components.package).length +
      Object.keys(input.project.catalog_components.custom).length +
      2,
  ).toBe(12);
  expect(parsed(input).components.custom.roles.entries).toEqual({});
  const alias = makeInput();
  alias.project.catalog_components.custom.roles.path = alias.project.catalog_components.package.roles.path;
  refreshDigests(alias);
  expect(() => parseExecutionCatalog(alias)).toThrow();
});

test('catalog-t01-reject-qualified-namespace-duplicates-shadowing', () => {
  const input = makeInput();
  input.components.custom.roles.entries.developer = role();
  refreshDigests(input);
  expect(() => parseExecutionCatalog(input)).toThrow(/Duplicate or shadowing/);
});

test('catalog-t01-bind-file-identity-revision-timestamps-to-digest', () => {
  const input = makeInput();
  input.components.package.roles.meta.revision += 1;
  expect(() => parseExecutionCatalog(input)).toThrow(/digest|pin/);
  const invalidDate = makeInput();
  invalidDate.components.package.roles.meta.created_at = '2026-99-90T00:00:00Z';
  refreshDigests(invalidDate);
  expect(() => parseExecutionCatalog(invalidDate)).toThrow(/timestamps/);
  const invalidRoutingDate = makeInput();
  invalidRoutingDate.routing.meta.updated_at = '2026-99-90T00:00:00Z';
  refreshDigests(invalidRoutingDate);
  expect(() => parseExecutionCatalog(invalidRoutingDate)).toThrow();
  expect((parsed(makeInput()).components.package.roles.meta as { revision: number }).revision).toBe(1);
});

test('catalog-t01-strict-manifest-rejects-missing-extra-duplicate-refs', () => {
  const missing = makeInput();
  const missingPins: Partial<Record<CatalogKind, FilePin>> = missing.project.catalog_components.custom;
  delete missingPins.roles;
  expect(() => parseExecutionCatalog(missing)).toThrow();
  const extra = makeInput();
  extra.file_digests['.vida/extra.yaml'] = 'b'.repeat(64);
  expect(() => parseExecutionCatalog(extra)).toThrow();
  const duplicate = makeInput();
  duplicate.project.catalog_components.custom.roles.path = duplicate.project.catalog_components.package.roles.path;
  refreshDigests(duplicate);
  expect(() => parseExecutionCatalog(duplicate)).toThrow();
  const unknownField = makeInput();
  unknownField.routing.unregistered = true;
  refreshDigests(unknownField);
  expect(() => parseExecutionCatalog(unknownField)).toThrow(/strict schema/);
  const missingRoute = makeInput();
  missingRoute.routing.global.default_route = 'absent';
  refreshDigests(missingRoute);
  expect(() => parseExecutionCatalog(missingRoute)).toThrow(/route target/);
  const foreignComponent = makeInput();
  foreignComponent.routing.routes.standard!.workflow_ref = 'package:workflow/absent';
  refreshDigests(foreignComponent);
  expect(() => parseExecutionCatalog(foreignComponent)).toThrow(/qualified reference/);
});

test('catalog-t01-resolve-all-five-route-tiers', () => {
  const expected = [
    ['explicit', 'explicit'],
    ['product_kind', 'product-kind'],
    ['product_default', 'product-default'],
    ['global_kind', 'global-kind'],
    ['global_default', 'global-default'],
  ] as const;
  const productId = projectIds(baseProject())[0]!;
  for (const [tier, routeId] of expected) {
    const input = makeInput();
    for (const [, id] of expected) assignRoute(input, id);
    input.routing.global = { default_route: 'global-default', by_kind: { task: 'global-kind' } };
    setProjectRoute(input, productId, { default_route: 'product-default', by_kind: { task: 'product-kind' } });
    if (tier === 'product_default') delete input.routing.products![productId]!.by_kind;
    if (tier === 'global_kind') delete input.routing.products![productId];
    if (tier === 'global_default') {
      delete input.routing.products![productId];
      delete input.routing.global.by_kind;
    }
    const catalog = parsed(input);
    const result = resolveExecutionRoute({
      ...routeInput(catalog, productId),
      ...(tier === 'explicit' ? { requested_route_id: routeId } : {}),
    });
    expect([result.tier, result.route_id]).toEqual([tier, routeId]);
  }
});

test('catalog-t01-product-default-beats-global-kind', () => {
  const input = makeInput();
  assignRoute(input, 'product-default');
  assignRoute(input, 'global-kind');
  const productId = projectIds(input.project)[0]!;
  input.routing.global = { default_route: 'standard', by_kind: { task: 'global-kind' } };
  setProjectRoute(input, productId, { default_route: 'product-default' });
  expect(resolveExecutionRoute(routeInput(parsed(input), productId)).route_id).toBe('product-default');
});

test('catalog-t01-refuse-disabled-or-missing-route-target', () => {
  const disabled = makeInput();
  disabled.routing.routes.standard!.enabled = false;
  expect(() => resolveExecutionRoute(routeInput(parsed(disabled)))).toThrow(/disabled/);
  const missing = makeInput();
  missing.routing.global.default_route = 'absent';
  expect(() => resolveExecutionRoute(routeInput(parsed(missing)))).toThrow(/does not exist/);
});

test('catalog-t01-resolve-route-as-whole-without-field-merge', () => {
  const input = makeInput();
  assignRoute(input, 'product-route', { ...route(), completion_profile: 'artifact' });
  input.routing.global = { default_route: 'standard', by_kind: { task: 'standard' } };
  const productId = projectIds(input.project)[0]!;
  setProjectRoute(input, productId, { by_kind: { task: 'product-route' } });
  const result = resolveExecutionRoute(routeInput(parsed(input), productId));
  expect(result.route_id).toBe('product-route');
  expect(result.completion_profile).toBe('artifact');
  expect(result.delivery_target).toBeUndefined();
});

test('catalog-t01-refuse-unknown-kind-or-product', () => {
  const catalog = parsed();
  expect(() => resolveExecutionRoute({ ...routeInput(catalog), canonical_kind: 'alien-kind' })).toThrow(
    /Unknown canonical/,
  );
  expect(() => resolveExecutionRoute({ ...routeInput(catalog), project_ids: ['foreign-product'] })).toThrow(
    /Unknown admitted/,
  );
});

test('catalog-t01-refuse-multi-product-route-conflict', () => {
  const input = makeInput();
  const ids = projectIds(input.project);
  if (ids.length < 2) {
    const extra = structuredClone(input.project.projects[0]!);
    if ('project_id' in extra) extra.project_id = 'catalog-extra';
    else extra.id = 'catalog-extra';
    input.project.projects.push(extra);
  }
  const ids2 = projectIds(input.project);
  assignRoute(input, 'alternate');
  setProjectRoute(input, ids2[1]!, { default_route: 'alternate' });
  const catalog = parsed(input);
  expect(() => resolveExecutionRoute({ ...routeInput(catalog, ids2[0]!), project_ids: ids2.slice(0, 2) })).toThrow(
    /conflicting/,
  );
});

test('catalog-t01-enforce-scope-and-class-checks', () => {
  const outOfScope = makeInput();
  const ids = projectIds(outOfScope.project);
  if (ids.length < 2) {
    const extra = structuredClone(outOfScope.project.projects[0]!);
    if ('project_id' in extra) extra.project_id = 'catalog-extra';
    else extra.id = 'catalog-extra';
    outOfScope.project.projects.push(extra);
  }
  outOfScope.components.package.teams.entries['standard-team']!.scope = {
    product_ids: [projectIds(outOfScope.project)[1]],
  };
  refreshDigests(outOfScope);
  expect(() => resolveExecutionRoute(routeInput(parsed(outOfScope), projectIds(outOfScope.project)[0]!))).toThrow(
    /scope/,
  );
  const badClass = makeInput();
  badClass.components.package.roles.entries.developer!.actor_class = 'analyst';
  refreshDigests(badClass);
  expect(() => resolveExecutionRoute(routeInput(parsed(badClass)))).toThrow(/class/);
});

test('catalog-t01-keep-resolved-route-level-team-digest-stable-on-restart', () => {
  const first = parsed();
  const second = parsed(JSON.parse(JSON.stringify(makeInput())) as CatalogInput);
  const a = resolveExecutionRoute(routeInput(first));
  const b = resolveExecutionRoute(routeInput(second));
  expect([a.route_id, a.level, a.team_ref, a.route_digest]).toEqual([b.route_id, b.level, b.team_ref, b.route_digest]);
});

test('catalog-t01-preserve-obligations-across-intent-labels-flags', () => {
  const catalog = parsed();
  const first = resolveExecutionRoute({
    ...routeInput(catalog),
    intent: 'implementation_new',
    labels: ['a'],
    risk_flags: [],
  });
  const second = resolveExecutionRoute({
    ...routeInput(catalog),
    intent: 'implementation_change',
    labels: ['b'],
    risk_flags: ['security'],
  });
  expect([first.route_id, first.workflow_ref, first.route_digest]).toEqual([
    second.route_id,
    second.workflow_ref,
    second.route_digest,
  ]);
  expect(
    deriveWorkflowObligations({ risk: 'high', effects: ['source_write'], completion: 'source_only' }),
  ).toMatchObject({
    security_prewrite: true,
    focused_security: true,
    independent_tester: true,
    independent_review: true,
    source_plan_required: true,
  });
});

test('catalog-t01-refuse-unknown-intent-and-legacy-team-fields', () => {
  const catalog = parsed();
  expect(() => resolveExecutionRoute({ ...routeInput(catalog), intent: 'mystery' } as never)).toThrow(/intent/);
  expect(() => resolveExecutionRoute({ ...routeInput(catalog), team: 'caller-team' } as never)).toThrow(
    /unknown or legacy/,
  );
  expect(() => resolveExecutionRoute({ ...routeInput(catalog), team_id: 'caller-team' } as never)).toThrow(
    /unknown or legacy/,
  );
});

test('catalog-t01-bind-five-schemas-in-sdk-standalone-and-package', () => {
  const names = [
    'execution-catalog-component.schema.json',
    'execution-catalog-enablement.schema.json',
    'execution-routing.schema.json',
    'project-configuration.schema.json',
    'test-plan.v1.schema.json',
  ];
  const sourcePackage = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8')) as { files: string[] };
  const sdk = sdkCompatibilityManifest({ root: packageRoot }).value;
  const standalone = standaloneBuildInputInventory(packageRoot);
  for (const name of names) {
    expect(sourcePackage.files.filter((entry) => entry === `schemas/${name}`)).toHaveLength(1);
    expect(sourcePackage.files.filter((entry) => entry === `dist/schemas/${name}`)).toHaveLength(1);
    expect(sdk.files.filter((entry) => entry === `schemas/${name}`)).toHaveLength(1);
    expect(sdk.files.filter((entry) => entry === `dist/schemas/${name}`)).toHaveLength(1);
    expect(standalone.filter((entry) => entry === `schemas/${name}`)).toHaveLength(1);
    expect(readFileSync(path.join(packageRoot, 'schemas', name), 'utf8')).toContain('"$schema"');
  }
});

function flowInput(body: Record<string, unknown> = linearWorkflow()): CatalogInput {
  const input = makeInput();
  setWorkflow(input, body);
  return input;
}

test('catalog-t01-yaml-accept-linear-transitions', () => {
  const catalog = parsed(flowInput());
  const entries = catalog.components.package.workflows.entries as Record<string, { stages: unknown[] }>;
  expect(entries['generic-flow']!.stages).toHaveLength(3);
});

test('catalog-t01-yaml-refuse-terminal-with-forward-transition', () => {
  const body = linearWorkflow();
  body.terminal_stages = ['build', 'ship'];
  expect(() => parsed(flowInput(body))).toThrow(/terminal stage has a forward transition/);
});

test('catalog-t01-yaml-preserve-renamed-ids-and-stage-modes', () => {
  const body = linearWorkflow();
  const stages = body.stages as Record<string, unknown>[];
  stages[0]!.id = 'alpha-intake';
  stages[0]!.label = 'Alpha intake';
  stages[1]!.id = 'beta-build';
  stages[1]!.mode = 'parallel';
  stages[2]!.id = 'gamma-ship';
  body.entry_stage = 'alpha-intake';
  body.terminal_stages = ['gamma-ship'];
  body.transitions = [
    group('alpha-intake', 'success', [branch('beta-build')]),
    group('beta-build', 'success', [branch('gamma-ship', { type: 'intent_is', intent: 'task_execution' })]),
  ];
  const catalog = parsed(flowInput(body));
  const entries = catalog.components.package.workflows.entries as Record<
    string,
    { stages: { id: string; mode: string; label: string }[] }
  >;
  const parsedStages = entries['generic-flow']!.stages;
  expect(parsedStages.map((item) => item.id)).toEqual(['alpha-intake', 'beta-build', 'gamma-ship']);
  expect(parsedStages.map((item) => item.mode)).toEqual(['single', 'parallel', 'single']);
  expect(parsedStages[0]!.label).toBe('Alpha intake');
});

test('catalog-t01-yaml-refuse-legacy-graph-field', () => {
  const edges = flowInput();
  (edges.components.package.workflows.entries['generic-flow'] as Record<string, unknown>).edges = [];
  expect(() => parsed(edges)).toThrow(/strict schema/);
  const requiredAfter = flowInput();
  const stages = (requiredAfter.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
    .stages as Record<string, unknown>[];
  stages[0]!.required_after = [];
  expect(() => parsed(requiredAfter)).toThrow(/strict schema/);
});

test('catalog-t01-yaml-refuse-invalid-stage-label', () => {
  for (const label of [undefined, '', '   ']) {
    const body = linearWorkflow();
    const stages = body.stages as Record<string, unknown>[];
    if (label === undefined) delete stages[0]!.label;
    else stages[0]!.label = label;
    expect(() => parsed(flowInput(body))).toThrow(/strict schema/);
  }
});

test('catalog-t01-yaml-refuse-invalid-transition-shape', () => {
  const badMode = flowInput();
  const groups = (badMode.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
    .transitions as Record<string, unknown>[];
  groups[0]!.mode = 'bogus';
  expect(() => parsed(badMode)).toThrow(/strict schema/);
  const badOutcome = flowInput();
  const groups2 = (badOutcome.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
    .transitions as Record<string, unknown>[];
  groups2[0]!.outcome = 'maybe';
  expect(() => parsed(badOutcome)).toThrow(/strict schema/);
  const extraBranch = flowInput();
  const groups3 = (extraBranch.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
    .transitions as Record<string, unknown>[];
  (groups3[0]!.branches as Record<string, unknown>[])[0]!.branch_id = 'x';
  expect(() => parsed(extraBranch)).toThrow(/strict schema/);
});

function disabledFlowInput(body?: Record<string, unknown>): CatalogInput {
  const input = flowInput(body);
  refreshDigests(input);
  input.enabled.enabled['package:workflow/generic-flow'] = false;
  input.project.catalog_components.enablement.sha256 = canonicalJsonDigest(input.enabled);
  input.file_digests['.vida/catalog/enabled.yaml'] = canonicalJsonDigest(input.enabled);
  input.file_digests['.vida/project.yaml'] = canonicalJsonDigest(input.project);
  return input;
}

test('catalog-t01-yaml-validate-disabled-workflow', () => {
  const catalog = parseExecutionCatalog(disabledFlowInput());
  expect(catalog.enabled['package:workflow/generic-flow']).toBe(false);
  const malformed = disabledFlowInput();
  const stages = (malformed.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
    .stages as Record<string, unknown>[];
  stages.push(structuredClone(stages[0]!));
  refreshDigests(malformed);
  malformed.enabled.enabled['package:workflow/generic-flow'] = false;
  malformed.project.catalog_components.enablement.sha256 = canonicalJsonDigest(malformed.enabled);
  malformed.file_digests['.vida/catalog/enabled.yaml'] = canonicalJsonDigest(malformed.enabled);
  malformed.file_digests['.vida/project.yaml'] = canonicalJsonDigest(malformed.project);
  expect(() => parseExecutionCatalog(malformed)).toThrow(/duplicate stage/);
});

test('catalog-t01-yaml-refuse-duplicate-stage', () => {
  const input = flowInput();
  const stages = (input.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
    .stages as Record<string, unknown>[];
  stages.push(structuredClone(stages[0]!));
  expect(() => parsed(input)).toThrow(/duplicate stage/);
});

test('catalog-t01-yaml-refuse-duplicate-transition-group', () => {
  const body = linearWorkflow();
  (body.transitions as Record<string, unknown>[]).push(group('plan', 'success', [branch('ship')]));
  expect(() => parsed(flowInput(body))).toThrow(/duplicate transition group/);
});

test('catalog-t01-yaml-refuse-duplicate-branch-destination', () => {
  const body = linearWorkflow();
  (body.transitions as Record<string, unknown>[])[0] = group('plan', 'success', [branch('build'), branch('build')]);
  expect(() => parsed(flowInput(body))).toThrow(/duplicate branch destination/);
});

test('catalog-t01-yaml-refuse-unknown-stage-reference', () => {
  const cases: [string, (body: Record<string, unknown>) => void][] = [
    ['entry', (body) => (body.entry_stage = 'ghost')],
    ['terminal', (body) => (body.terminal_stages = ['ghost'])],
    ['origin', (body) => ((body.transitions as Record<string, unknown>[])[0]!.from = 'ghost')],
    [
      'destination',
      (body) =>
        (((body.transitions as Record<string, unknown>[])[0]!.branches as Record<string, unknown>[])[0]!.to = 'ghost'),
    ],
  ];
  for (const [name, mutate] of cases) {
    const body = linearWorkflow();
    mutate(body);
    expect(() => parsed(flowInput(body)), name).toThrow();
  }
});

test('catalog-t01-yaml-bind-typed-assignment-refs', () => {
  const catalog = parsed(flowInput());
  const entries = catalog.components.package.workflows.entries as Record<
    string,
    { stages: { assignments: { task: string; role: string; profile: string }[] }[] }
  >;
  expect(entries['generic-flow']!.stages[0]!.assignments[0]).toEqual({
    task: 'package:task/implementation-task',
    role: 'package:role/developer',
    profile: 'package:profile/standard-profile',
  });
});

test('catalog-t01-yaml-refuse-invalid-assignment-ref', () => {
  const cases: [string, string, string, RegExp][] = [
    ['task-unknown', 'task', 'package:task/absent', /^Workflow assignment references an unknown task\.$/],
    ['task-wrong-kind', 'task', 'package:role/developer', /^Workflow assignment must bind a catalog task reference\.$/],
    ['role-unknown', 'role', 'package:role/absent', /^Workflow assignment references an unknown role\.$/],
    [
      'role-wrong-kind',
      'role',
      'package:task/implementation-task',
      /^Workflow assignment must bind a catalog role reference\.$/,
    ],
    ['profile-unknown', 'profile', 'package:profile/absent', /^Workflow assignment references an unknown profile\.$/],
    [
      'profile-wrong-kind',
      'profile',
      'package:task/implementation-task',
      /^Workflow assignment must bind a catalog profile reference\.$/,
    ],
  ];
  for (const [name, field, ref, message] of cases) {
    const input = flowInput();
    const stages = (input.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
      .stages as Record<string, unknown>[];
    (stages[0]!.assignments as Record<string, unknown>[])[0]![field] = ref;
    expect(() => parsed(input), name).toThrow(message);
  }
  const nonstring = flowInput();
  const nonstringStages = (nonstring.components.package.workflows.entries['generic-flow'] as Record<string, unknown>)
    .stages as Record<string, unknown>[];
  (nonstringStages[0]!.assignments as Record<string, unknown>[])[0]!.task = 42;
  expect(() => parsed(nonstring)).toThrow(/strict schema/);
});

test('catalog-t01-yaml-refuse-invalid-forward-topology', () => {
  const cases: [string, (body: Record<string, unknown>) => void][] = [
    [
      'self-loop',
      (body) => {
        body.transitions = [group('plan', 'success', [branch('plan')])];
        body.stages = [(body.stages as Record<string, unknown>[])[0]!];
        body.entry_stage = 'plan';
        body.terminal_stages = ['plan'];
      },
    ],
    [
      'cycle',
      (body) => {
        body.transitions = [
          group('plan', 'success', [branch('build')]),
          group('build', 'success', [branch('plan')]),
          group('ship', 'failed', [branch('plan')]),
        ];
        body.terminal_stages = ['ship'];
      },
    ],
    [
      'disconnected',
      (body) => {
        (body.stages as Record<string, unknown>[]).push(stage('island'));
      },
    ],
    [
      'unreachable-terminal',
      (body) => {
        (body.stages as Record<string, unknown>[]).push(stage('lost', { kind: 'validate' }));
        body.terminal_stages = ['ship', 'lost'];
      },
    ],
    [
      'dead-end',
      (body) => {
        (body.stages as Record<string, unknown>[]).push(stage('stuck', { kind: 'validate' }));
        (body.transitions as Record<string, unknown>[])[1] = group('build', 'success', [
          branch('ship'),
          branch('stuck'),
        ]);
      },
    ],
  ];
  for (const [name, mutate] of cases) {
    const body = linearWorkflow();
    mutate(body);
    expect(() => parsed(flowInput(body)), name).toThrow();
  }
});

test('catalog-t01-yaml-accept-conditional-fan-out-and-forward-join', () => {
  const catalog = parsed(flowInput(diamondWorkflow()));
  const entries = catalog.components.package.workflows.entries as Record<
    string,
    { stages: { id: string; join?: string }[] }
  >;
  expect(entries['generic-flow']!.stages.find((item) => item.id === 'end')!.join).toBe('all_success');
});

test('catalog-t01-yaml-refuse-missing-forward-join', () => {
  expect(() => parsed(flowInput(diamondWorkflow(false)))).toThrow(/join all_success/);
});

test('catalog-t01-yaml-allow-single-forward-parent-with-correction', () => {
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'a',
    terminal_stages: ['c'],
    stages: [stage('a', { kind: 'research' }), stage('b'), stage('c', { kind: 'validate' })],
    transitions: [
      group('a', 'success', [branch('b')]),
      group('b', 'success', [branch('c')]),
      group('c', 'failed', [branch('b')]),
    ],
  });
  parsed(flowInput(body));
});

test('catalog-t01-yaml-accept-correction-to-forward-predecessor', () => {
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'a',
    terminal_stages: ['c'],
    stages: [stage('a', { kind: 'research' }), stage('b'), stage('c', { kind: 'validate' })],
    transitions: [
      group('a', 'success', [branch('b')]),
      group('b', 'success', [branch('c', { type: 'risk_at_least', risk: 'high' })]),
      group('c', 'failed', [branch('b', { type: 'flag_present', flag: 'security' })]),
    ],
  });
  parsed(flowInput(body));
});

test('catalog-t01-yaml-refuse-fan-out-correction', () => {
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'a',
    terminal_stages: ['b'],
    stages: [stage('a', { kind: 'research' }), stage('b', { kind: 'validate' })],
    transitions: [group('a', 'success', [branch('b')]), group('b', 'failed', [branch('a'), branch('a')], 'fan_out')],
  });
  expect(() => parsed(flowInput(body))).toThrow(/strict schema/);
});

test('catalog-t01-yaml-refuse-correction-only-reachability', () => {
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'a',
    terminal_stages: ['b'],
    stages: [stage('a', { kind: 'research' }), stage('b', { kind: 'validate' }), stage('fix', { kind: 'develop' })],
    transitions: [group('a', 'success', [branch('b')]), group('b', 'failed', [branch('fix')])],
  });
  expect(() => parsed(flowInput(body))).toThrow(/reachable/);
});

test('catalog-t01-yaml-accept-strict-predicate-declarations', () => {
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'a',
    terminal_stages: ['z'],
    stages: [
      stage('a', { kind: 'research', produces: ['WorkItem/v1'] }),
      stage('p1', { produces: ['ImplementationResult/v1'] }),
      stage('p2'),
      stage('p3'),
      stage('p4'),
      stage('p5'),
      stage('z', { kind: 'validate', join: 'all_success' }),
    ],
    transitions: [
      group(
        'a',
        'success',
        [
          branch('p1', { type: 'intent_is', intent: 'implementation_new' }),
          branch('p2', { type: 'risk_at_least', risk: 'medium' }),
          branch('p3', { type: 'flag_present', flag: 'public_contract' }),
          branch('p4'),
          branch('p5'),
        ],
        'fan_out',
      ),
      group('p1', 'success', [
        branch('z', {
          type: 'decision_equals',
          stage_id: 'a',
          artifact_schema: 'WorkItem/v1',
          decision: 'accepted',
        }),
      ]),
      group('p2', 'success', [
        branch('z', { type: 'verified_artifact_available', stage_id: 'a', artifact_schema: 'WorkItem/v1' }),
      ]),
      group('p3', 'success', [branch('z', { type: 'risk_at_least', risk: 'low' })]),
      group('p4', 'success', [branch('z', { type: 'flag_present', flag: 'security' })]),
      group('p5', 'success', [branch('z', { type: 'intent_is', intent: 'bug_fix' })]),
      group('z', 'failed', [
        branch('a', {
          type: 'verified_artifact_available',
          stage_id: 'p1',
          artifact_schema: 'ImplementationResult/v1',
        }),
      ]),
    ],
  });
  parsed(flowInput(body));
});

test('catalog-t01-yaml-refuse-invalid-predicate', () => {
  const cases: [string, Record<string, unknown>][] = [
    ['type', { type: 'unknown_kind' }],
    ['missing-operand', { type: 'intent_is' }],
    ['extra-field', { type: 'intent_is', intent: 'bug_fix', extra: 1 }],
    ['intent', { type: 'intent_is', intent: 'not_an_intent' }],
    ['risk', { type: 'risk_at_least', risk: 'severe' }],
    ['flag-star', { type: 'flag_present', flag: '*' }],
    ['flag-unknown', { type: 'flag_present', flag: 'not_a_flag' }],
    ['decision', { type: 'decision_equals', stage_id: 'a', artifact_schema: 'WorkItem/v1', decision: 'maybe' }],
  ];
  for (const [name, when] of cases) {
    const body = linearWorkflow();
    (body.transitions as Record<string, unknown>[])[0]!.branches = [branch('build', when)];
    expect(() => parsed(flowInput(body)), name).toThrow(/strict schema/);
  }
});

test('catalog-t01-yaml-bind-origin-and-ancestor-artifact-producers', () => {
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'a',
    terminal_stages: ['d'],
    stages: [
      stage('a', { kind: 'research', produces: ['WorkItem/v1'] }),
      stage('b', { produces: ['ImplementationResult/v1'] }),
      stage('c', { produces: ['ValidationReceipt/v1'] }),
      stage('d', { kind: 'validate' }),
    ],
    transitions: [
      group('a', 'success', [branch('b')]),
      group('b', 'success', [
        branch('c', {
          type: 'verified_artifact_available',
          stage_id: 'a',
          artifact_schema: 'WorkItem/v1',
        }),
      ]),
      group('c', 'success', [
        branch('d', {
          type: 'decision_equals',
          stage_id: 'b',
          artifact_schema: 'ImplementationResult/v1',
          decision: 'pass',
        }),
      ]),
      group('d', 'failed', [
        branch('b', {
          type: 'verified_artifact_available',
          stage_id: 'c',
          artifact_schema: 'ValidationReceipt/v1',
        }),
      ]),
    ],
  });
  parsed(flowInput(body));
});

test('catalog-t01-yaml-refuse-invalid-artifact-producer', () => {
  const base = (): Record<string, unknown> =>
    scoped({
      assurance_profile: 'task_focused',
      max_attempts: 2,
      entry_stage: 'a',
      terminal_stages: ['d'],
      stages: [
        stage('a', { kind: 'research' }),
        stage('b', { produces: ['ImplementationResult/v1'] }),
        stage('c', { kind: 'synthesize' }),
        stage('d', { kind: 'validate', join: 'all_success' }),
      ],
      transitions: [
        group('a', 'success', [branch('b'), branch('c')], 'fan_out'),
        group('b', 'success', [
          branch('d', {
            type: 'verified_artifact_available',
            stage_id: 'b',
            artifact_schema: 'ImplementationResult/v1',
          }),
        ]),
        group('c', 'success', [branch('d')]),
      ],
    });
  const withPredicate = (mutate: (when: Record<string, unknown>) => void): Record<string, unknown> => {
    const body = base();
    const when: Record<string, unknown> = {
      type: 'verified_artifact_available',
      stage_id: 'b',
      artifact_schema: 'ImplementationResult/v1',
    };
    mutate(when);
    (body.transitions as Record<string, unknown>[])[1]!.branches = [branch('d', when)];
    return body;
  };
  const cases: [string, Record<string, unknown>][] = [
    ['unknown-schema', withPredicate((when) => (when.artifact_schema = 'NotAContract/v9'))],
    ['undeclared-output', withPredicate((when) => (when.artifact_schema = 'WorkItem/v1'))],
    ['unknown-stage', withPredicate((when) => (when.stage_id = 'ghost'))],
    ['sibling-producer', withPredicate((when) => (when.stage_id = 'c'))],
  ];
  for (const [name, body] of cases) expect(() => parsed(flowInput(body)), name).toThrow();
  const correctionOnly = base();
  (correctionOnly.transitions as Record<string, unknown>[]).push(group('c', 'failed', [branch('b')]));
  (correctionOnly.transitions as Record<string, unknown>[])[1]!.branches = [
    branch('d', {
      type: 'verified_artifact_available',
      stage_id: 'c',
      artifact_schema: 'ImplementationResult/v1',
    }),
  ];
  expect(() => parsed(flowInput(correctionOnly))).toThrow(/forward ancestor/);
});

test('catalog-t01-yaml-accept-64-stage-chain', () => {
  const stages: Record<string, unknown>[] = [];
  const transitions: Record<string, unknown>[] = [];
  for (let index = 0; index < 64; index += 1) {
    stages.push(stage('s' + String(index).padStart(2, '0'), index === 63 ? { kind: 'deliver' } : {}));
    if (index < 63)
      transitions.push(
        group('s' + String(index).padStart(2, '0'), 'success', [branch('s' + String(index + 1).padStart(2, '0'))]),
      );
  }
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 's00',
    terminal_stages: ['s63'],
    stages,
    transitions,
  });
  parsed(flowInput(body));
});

test('catalog-t01-yaml-refuse-oversized-graph', () => {
  const stages65: Record<string, unknown>[] = [];
  for (let index = 0; index < 65; index += 1) stages65.push(stage('s' + index));
  const body65 = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 's0',
    terminal_stages: ['s0'],
    stages: stages65,
    transitions: [],
  });
  expect(() => parsed(flowInput(body65))).toThrow(/strict schema/);
  const groups129 = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 's0',
    terminal_stages: ['s0'],
    stages: [stage('s0')],
    transitions: Array.from({ length: 129 }, () => group('s0', 'success', [branch('s0')])),
  });
  expect(() => parsed(flowInput(groups129))).toThrow(/strict schema/);
  const branches65 = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 's0',
    terminal_stages: ['s0'],
    stages: [stage('s0')],
    transitions: [
      group(
        's0',
        'success',
        Array.from({ length: 65 }, () => branch('s0')),
      ),
    ],
  });
  expect(() => parsed(flowInput(branches65))).toThrow(/strict schema/);
  const failedBranches65 = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 's0',
    terminal_stages: ['s0'],
    stages: [stage('s0'), stage('s1')],
    transitions: [
      group('s0', 'success', [branch('s1')]),
      group(
        's1',
        'failed',
        Array.from({ length: 65 }, () => branch('s0')),
      ),
    ],
  });
  expect(() => parsed(flowInput(failedBranches65))).toThrow(/strict schema/);
  const disabled65 = disabledFlowInput(body65);
  expect(disabled65.enabled.enabled['package:workflow/generic-flow']).toBe(false);
  expect(() => parseExecutionCatalog(disabled65)).toThrow(
    /\/entries\/generic-flow\/stages must NOT have more than 64 items/,
  );
});

test('catalog-t01-yaml-admit-multiple-groups-over-64-aggregate-branches', () => {
  const ids = Array.from({ length: 12 }, (_, index) => 's' + index);
  const stages = ids.map((id, index) => stage(id, index < 2 ? {} : { join: 'all_success' }));
  const transitions = ids.slice(0, -1).map((id, index) =>
    group(
      id,
      'success',
      ids.slice(index + 1).map((to) => branch(to)),
      'fan_out',
    ),
  );
  const workflow = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: ids[0],
    terminal_stages: [ids.at(-1)],
    stages,
    transitions,
  });
  const check = parseExecutionCatalog(disabledFlowInput(workflow));
  expect(check.enabled['package:workflow/generic-flow']).toBe(false);
  const entries = check.components.package.workflows.entries as Record<
    string,
    { transitions: { branches: unknown[] }[] }
  >;
  expect(entries['generic-flow']!.transitions.reduce((count, item) => count + item.branches.length, 0)).toBe(66);
});

test('catalog-t01-yaml-refuse-non-object-root-and-file-digest-binding', () => {
  expect(() => parseExecutionCatalog([])).toThrow(/plain object/);
  const wrongDigest = makeInput();
  const actual = wrongDigest.file_digests['.vida/project.yaml']!;
  wrongDigest.file_digests['.vida/project.yaml'] = actual.slice(0, 63) + (actual.endsWith('0') ? '1' : '0');
  expect(() => parseExecutionCatalog(wrongDigest)).toThrow(/does not bind exact document/);
  const malformed = makeInput();
  malformed.file_digests['.vida/project.yaml'] = 'not-a-digest';
  expect(() => parseExecutionCatalog(malformed)).toThrow(/digest is malformed/);
});

test('catalog-t01-yaml-refuse-duplicate-product-and-unknown-scope-product', () => {
  const duplicate = makeInput();
  duplicate.project.projects.push(structuredClone(duplicate.project.projects[0]!));
  refreshDigests(duplicate);
  expect(() => parseExecutionCatalog(duplicate)).toThrow(/identities must be unique/);
  const unknownScope = makeInput();
  unknownScope.components.package.roles.entries.developer!.scope = { product_ids: ['foreign-product'] };
  refreshDigests(unknownScope);
  expect(() => parseExecutionCatalog(unknownScope)).toThrow(/unknown product/);
});

test('catalog-t01-yaml-refuse-package-source-drift-and-slot-identity', () => {
  const drifted = makeInput();
  (drifted.components.package.roles.meta.source as Record<string, unknown>).source_id = 'other-source';
  refreshDigests(drifted);
  expect(() => parseExecutionCatalog(drifted)).toThrow(/provenance source is inconsistent/);
  const wrongSlot = makeInput();
  wrongSlot.components.custom.roles = wrongSlot.components.package.roles;
  refreshDigests(wrongSlot);
  expect(() => parseExecutionCatalog(wrongSlot)).toThrow(/manifest slot/);
});

test('catalog-t01-yaml-refuse-pinned-identity-alias-and-auxiliary-drift', () => {
  const aliasId = makeInput();
  aliasId.components.custom.roles.meta.file_id = 'package-roles';
  refreshDigests(aliasId);
  expect(() => parseExecutionCatalog(aliasId)).toThrow(/aliases are forbidden/);
  const auxDrift = makeInput();
  const pin = auxDrift.project.catalog_components.enablement;
  pin.sha256 = pin.sha256.slice(0, 63) + (pin.sha256.endsWith('0') ? '1' : '0');
  expect(() => parseExecutionCatalog(auxDrift)).toThrow(/auxiliary file pin/);
  const enablementMismatch = makeInput();
  delete enablementMismatch.enabled.enabled['package:role/developer'];
  enablementMismatch.project.catalog_components.enablement.sha256 = canonicalJsonDigest(enablementMismatch.enabled);
  enablementMismatch.file_digests['.vida/catalog/enabled.yaml'] = canonicalJsonDigest(enablementMismatch.enabled);
  enablementMismatch.file_digests['.vida/project.yaml'] = canonicalJsonDigest(enablementMismatch.project);
  expect(() => parseExecutionCatalog(enablementMismatch)).toThrow(/exactly one switch/);
});

test('catalog-t01-yaml-refuse-provenance-ref-and-body-drift', () => {
  const foreignDerived = makeInput();
  foreignDerived.components.custom.roles.entries.forked = role();
  refreshDigests(foreignDerived);
  foreignDerived.project.catalog_provenance.custom.roles.forked!.derived_from = {
    ref: 'package:role/absent',
    base_body_digest: 'f'.repeat(64),
  };
  foreignDerived.file_digests['.vida/project.yaml'] = canonicalJsonDigest(foreignDerived.project);
  expect(() => parseExecutionCatalog(foreignDerived)).toThrow(/foreign identity/);
  const staleBody = makeInput();
  const proof = staleBody.project.catalog_provenance.package.roles.developer!;
  proof.body_digest = proof.body_digest.slice(0, 63) + (proof.body_digest.endsWith('0') ? '1' : '0');
  staleBody.file_digests['.vida/project.yaml'] = canonicalJsonDigest(staleBody.project);
  expect(() => parseExecutionCatalog(staleBody)).toThrow(/does not bind its component and body/);
});

test('catalog-t01-yaml-refuse-unknown-route-kind-and-product', () => {
  const foreignKind = makeInput();
  foreignKind.routing.global.by_kind = { 'not-a-kind': 'standard' };
  refreshDigests(foreignKind);
  expect(() => parseExecutionCatalog(foreignKind)).toThrow(/unknown work kind/);
  const foreignProduct = makeInput();
  foreignProduct.routing.products = { 'foreign-product': { default_route: 'standard' } };
  refreshDigests(foreignProduct);
  expect(() => parseExecutionCatalog(foreignProduct)).toThrow(/unknown product/);
});

test('catalog-t01-yaml-refuse-join-without-multiple-forward-inputs', () => {
  const body = linearWorkflow();
  (body.stages as Record<string, unknown>[])[1]!.join = 'all_success';
  expect(() => parsed(flowInput(body))).toThrow(/join without multiple forward inputs/);
});

test('catalog-t01-yaml-bind-shared-artifact-predicate-origin', () => {
  const body = scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'a',
    terminal_stages: ['z'],
    stages: [
      stage('a', { kind: 'research', produces: ['WorkItem/v1'] }),
      stage('b'),
      stage('c'),
      stage('z', { kind: 'validate', join: 'all_success' }),
    ],
    transitions: [
      group(
        'a',
        'success',
        [
          branch('b', { type: 'verified_artifact_available', stage_id: 'a', artifact_schema: 'WorkItem/v1' }),
          branch('c', { type: 'verified_artifact_available', stage_id: 'a', artifact_schema: 'WorkItem/v1' }),
        ],
        'fan_out',
      ),
      group('b', 'success', [branch('z')]),
      group('c', 'success', [branch('z')]),
    ],
  });
  parsed(flowInput(body));
  const ineligible = structuredClone(body);
  for (const item of (ineligible.transitions as Record<string, unknown>[])[0]!.branches as Record<string, unknown>[])
    (item.when as Record<string, unknown>).stage_id = 'b';
  expect(() => parsed(flowInput(ineligible))).toThrow(/forward ancestor/);
});

test('catalog-t01-yaml-accept-routing-as-serialized-text', () => {
  const objectInput = makeInput();
  const textInput = makeInput();
  (textInput as { routing: unknown }).routing = JSON.stringify(objectInput.routing);
  const fromText = parseExecutionCatalog(textInput);
  const fromObject = parseExecutionCatalog(objectInput);
  expect(fromText.input_digest).toBe(fromObject.input_digest);
  expect(fromText.routing).toEqual(fromObject.routing);
});

test('catalog-t01-yaml-admit-acyclic-derived-provenance', () => {
  const input = flowInput();
  const roles = input.components.custom.roles.entries;
  roles.forked = role();
  roles.successor = role();
  refreshDigests(input);
  const proofs = input.project.catalog_provenance.custom.roles;
  proofs.forked!.derived_from = {
    ref: 'package:role/developer',
    base_body_digest: canonicalJsonDigest(input.components.package.roles.entries.developer),
  };
  proofs.successor!.derived_from = {
    ref: 'custom:role/forked',
    base_body_digest: canonicalJsonDigest(roles.forked),
  };
  input.file_digests['.vida/project.yaml'] = canonicalJsonDigest(input.project);

  expect(parseExecutionCatalog(input).project.catalog_provenance).toEqual(input.project.catalog_provenance);
});

test('catalog-t01-yaml-preserve-terminal-join-refusal-order', () => {
  const earlierJoin = linearWorkflow();
  (earlierJoin.stages as Record<string, unknown>[])[0]!.join = 'all_success';
  earlierJoin.terminal_stages = ['build', 'ship'];
  expect(() => parsed(flowInput(earlierJoin))).toThrow(/declares join without multiple forward inputs/);

  const sameStage = linearWorkflow();
  (sameStage.stages as Record<string, unknown>[])[0]!.join = 'all_success';
  sameStage.terminal_stages = ['plan', 'ship'];
  expect(() => parsed(flowInput(sameStage))).toThrow(/terminal stage has a forward transition/);
});

test('catalog-t01-yaml-preserve-artifact-producer-refusal-order', () => {
  const cases: [string, string, RegExp][] = [
    ['unknown-stage', 'Unregistered/v1', /artifact predicate names an unknown stage/],
    ['ship', 'Unregistered/v1', /artifact producer must be the transition origin or a forward ancestor/],
    ['plan', 'Unregistered/v1', /artifact predicate names an unregistered artifact schema/],
    ['plan', 'ImplementationResult/v1', /artifact producer does not declare the artifact schema/],
  ];
  for (const [producer, schema, error] of cases) {
    const body = linearWorkflow();
    body.transitions = [
      group('plan', 'success', [branch('build')]),
      group('build', 'success', [
        branch('ship', {
          type: 'verified_artifact_available',
          stage_id: producer,
          artifact_schema: schema,
        }),
      ]),
    ];
    expect(() => parsed(flowInput(body)), producer + ' / ' + schema).toThrow(error);
  }
});
