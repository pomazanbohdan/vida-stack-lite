import { readFileSync } from 'node:fs';
import path from 'node:path';
import { configuredTestContextRoot } from '../configured-context.ts';
import { parseRuntimeConfigDocument } from '../../src/config/runtime-config.ts';
import type { ValidatedRoutingInput } from '../../src/config/execution-routing.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  canonicalJsonDigest,
  isPlainRecord,
  type CanonicalJsonValue,
} from '../../src/contracts/canonical-json-core.ts';
import type { CatalogKind, CatalogOrigin, ExecutionCatalog } from '../../src/config/execution-catalog.ts';

const catalogOrigins: readonly CatalogOrigin[] = ['package', 'custom'];
const componentKinds: readonly CatalogKind[] = ['roles', 'profiles', 'tasks', 'teams', 'workflows'];

const singularByKind: Readonly<Record<CatalogKind, string>> = {
  roles: 'role',
  profiles: 'profile',
  tasks: 'task',
  teams: 'team',
  workflows: 'workflow',
};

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
  // Producer: the scoped literal bodies of the role/profile/task/team/workflow builders below; every member is
  // a JSON.parse-representable value and the entries round-trip through JSON.parse in the clone tests.
  entries: Record<string, Record<string, CanonicalJsonValue>>;
}

export interface FilePin {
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
  delivery_target?: string;
}

interface ProductRouteRules {
  default_route?: string;
  by_kind?: Record<string, string>;
}

interface GlobalRouteRules extends ProductRouteRules {
  default_route: string;
}

interface RoutingDocument {
  schema: string;
  meta: DocumentMeta;
  routes: Record<string, RouteDefinition>;
  global: GlobalRouteRules;
  products?: Record<string, ProductRouteRules>;
}

interface EnablementDocument {
  schema: string;
  meta: DocumentMeta;
  enabled: Record<string, boolean>;
}

interface ProjectFixture extends ReturnType<typeof baseProject> {
  // Producer: the source literal in makeInput(); every member is a JSON.parse-representable string value.
  catalog_source: Record<string, CanonicalJsonValue>;
  catalog_components: CatalogPins;
  catalog_provenance: Provenance;
}

export interface CatalogInput {
  project: ProjectFixture;
  routing: RoutingDocument;
  enabled: EnablementDocument;
  components: Record<CatalogOrigin, Record<CatalogKind, ComponentDocument>>;
  file_digests: Record<string, string>;
}

// Producer: callers feed parseRuntimeConfigDocument output (the owner declares CanonicalJsonValue), fixture
// project records and parsed-catalog rows that round-trip through JSON.parse; parsed members are structural
// canonical values (canonical-json-core domain).
function requireRecord(value: CanonicalJsonValue | undefined, label: string): Record<string, CanonicalJsonValue> {
  if (!isPlainRecord(value)) throw new Error(label + ' must be a plain object.');

  // SAFETY: the isPlainRecord gate cannot narrow to canonical, so assert at this single producer gate for the
  // config, work-item, manifest and array readers below.
  return value as Record<string, CanonicalJsonValue>;
}

// Producer: the project manifest rows behind requireRecord above; members are structural canonical values.
function recordArray(value: CanonicalJsonValue | undefined, label: string): Record<string, CanonicalJsonValue>[] {
  if (!Array.isArray(value)) throw new Error(label + ' must be an array.');

  return value.map((item, index: number) => requireRecord(item, label + ' entry ' + index));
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

function baseProject(runtime: CanonicalJsonValue) {
  const config = requireRecord(runtime, 'runtime config');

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

function metadata(file_id: string): ComponentMeta {
  const timestamp = '2026-01-01T00:00:00Z';

  return { file_id, revision: 1, created_at: timestamp, updated_at: timestamp };
}

function component(
  origin: CatalogOrigin,
  kind: CatalogKind,
  entries: Record<string, Record<string, CanonicalJsonValue>>,
): ComponentDocument {
  const meta = metadata(origin + '-' + kind);

  if (origin === 'package') meta.source = { package_id: 'vida-agent', package_version: '0.1.9', source_id: 'source-1' };

  return { schema: 'ExecutionCatalogComponent', kind, origin, meta, entries };
}

// Producer: the scoped literal bodies of the builders below; every member is a JSON.parse-representable value.
function scoped(body: Record<string, CanonicalJsonValue>) {
  return { scope: { repository: true }, ...body };
}

export function role() {
  return scoped({
    actor_class: 'source_writer',
    capabilities: ['execute-work'],
    allowed_effects: ['read', 'source_write', 'test_execute', 'delivery_prepare'],
  });
}

function profile(): Record<string, CanonicalJsonValue> {
  return scoped({
    model: 'test-model',
    reasoning: 'high',
    execution_mode: 'standard',
    mutation_scope: 'repository_source',
    tools_policy: 'developer',
    egress_policy: 'none',
  });
}

function task(): Record<string, CanonicalJsonValue> {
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

function developerAssignment() {
  return { role: 'package:role/developer', profile: 'package:profile/standard-profile' };
}

function team(level: string): Record<string, CanonicalJsonValue> {
  return scoped({
    level,
    members: ['package:role/developer'],
    task_assignments: {
      'package:task/implementation-task': developerAssignment(),
    },
    assurance_roles: {},
    independent_of: [],
    allowed_work_kinds: ['task'],
    allowed_projects: ['*'],
  });
}

function workflow(): Record<string, CanonicalJsonValue> {
  return scoped({
    assurance_profile: 'task_focused',
    max_attempts: 2,
    entry_stage: 'implement',
    terminal_stages: ['implement'],
    stages: [
      {
        id: 'implement',
        kind: 'develop',
        mode: 'single',
        assignments: [{ task: 'package:task/implementation-task', ...developerAssignment() }],
        consumes: ['WorkItem/v1'],
        produces: ['ImplementationResult/v1'],
        required_after: [],
        context_source_ids: [],
        context_skill_refs: [],
        risk_flags: [],
      },
    ],
    edges: [],
  });
}

export function route(): RouteDefinition {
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

function buildCatalog(runtime: CanonicalJsonValue): CatalogInput {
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

  const input: CatalogInput = {
    components,
    project: {
      ...baseProject(runtime),
      catalog_source: source,
      catalog_components: {
        package: emptyKindPins(),
        custom: emptyKindPins(),
        enablement: emptyPin(),
        routing: emptyPin(),
      },
      catalog_provenance: { package: emptyProofs(), custom: emptyProofs() },
    },
    routing: {
      schema: 'ExecutionRouting',
      meta: metadata('routing-file'),
      routes: { standard: route() },
      global: { default_route: 'standard' },
    },
    enabled: { schema: 'ExecutionCatalogEnablement', meta: metadata('enablement-file'), enabled: {} },
    file_digests: {},
  };

  refreshDigests(input);

  return input;
}

export function refreshDigests(input: CatalogInput): void {
  const pins = input.project.catalog_components;

  function pinDocument(pin: FilePin, path: string, document: { meta: DocumentMeta }): void {
    // Keep deliberate path aliases in malformed-manifest cases.
    pin.path ||= path;
    pin.file_id = document.meta.file_id;
    pin.sha256 = canonicalJsonDigest(document);
    input.file_digests[path] = pin.sha256;
  }

  for (const origin of catalogOrigins) {
    for (const kind of componentKinds) {
      const document = input.components[origin][kind];
      const proofs: Record<string, EntryProof> = {};

      for (const [id, body] of Object.entries(document.entries)) {
        input.enabled.enabled[origin + ':' + singularByKind[kind] + '/' + id] ??= true;
        proofs[id] = { file_id: document.meta.file_id, body_digest: canonicalJsonDigest(body) };
      }

      input.project.catalog_provenance[origin][kind] = proofs;
      pinDocument(pins[origin][kind], '.vida/catalog/' + origin + '/' + kind + '.yaml', document);
    }
  }

  pinDocument(pins.enablement, '.vida/catalog/enabled.yaml', input.enabled);
  pinDocument(pins.routing, '.vida/routing.yaml', input.routing);
  input.file_digests['.vida/project.yaml'] = canonicalJsonDigest(input.project);
}

// Parse the repository config once and isolate each case, including nested pins and proofs.
let seed: CatalogInput | undefined;

export function makeInput(): CatalogInput {
  if (!seed) {
    const raw = readFileSync(path.join(configuredTestContextRoot(), 'agent-runtime.config.v1.yaml'), 'utf8');
    seed = buildCatalog(parseRuntimeConfigDocument(raw));
  }

  return structuredClone(seed);
}

export function projectIds(project: CatalogInput['project'] | ExecutionCatalog['project']): string[] {
  if (!isPlainRecord(project)) throw new Error('Expected project manifest.');
  const rows = project.projects;

  if (!Array.isArray(rows)) throw new Error('project manifest projects must be an array.');

  return rows.map((item, index: number) => {
    if (!isPlainRecord(item)) throw new Error('Expected project manifest product ' + index);
    const id = item.project_id ?? item.id;

    if (!isStringValue(id)) throw new Error('project manifest product ' + index + ' lacks a string id.');

    return id;
  });
}

export function routeInput(
  catalog: ExecutionCatalog,
  projectId = projectIds(catalog.project)[0]!,
): ValidatedRoutingInput {
  return { work_id: 'work-1', attempt: 1, canonical_kind: 'task', project_ids: [projectId], catalog };
}

export function assignRoute(input: CatalogInput, id: string, definition = route()): void {
  input.routing.routes[id] = definition;
}

export function setProjectRoute(input: CatalogInput, projectId: string, rule: ProductRouteRules): void {
  input.routing.products ??= {};
  input.routing.products[projectId] = rule;
}

export function productPair(input: CatalogInput) {
  if (input.project.projects.length < 2) {
    const extra = structuredClone(input.project.projects[0]!);

    if ('project_id' in extra) extra.project_id = 'catalog-extra';
    else extra.id = 'catalog-extra';
    input.project.projects.push(extra);
  }

  const [first, second] = projectIds(input.project);

  if (!first || !second) throw new Error('Expected two catalog products.');

  return [first, second] as const;
}

export const invalidRoutingFields = [
  ['work_id', '', /work identity/u],
  ['attempt', 0, /work identity/u],
  ['canonical_kind', '', /work kind/u],
  ['project_ids', ['a', 'a'], /unique/u],
  ['project_ids', Array<string>(1), /project ids/u],
  ['requested_route_id', '', /route id/u],
  ['requested_level', 'unknown', /execution level/u],
  ['catalog', null, /catalog must/u],
  ['labels', [false], /metadata/u],
  ['labels', 'urgent', /metadata/u],
  ['risk_flags', Array<string>(1), /metadata/u],
  ['intent', 'mystery', /intent/u],
  ['team', 'caller-team', /unknown or legacy/u],
  ['team_id', 'caller-team', /unknown or legacy/u],
] as const;

export function restoredRoutingFailures(catalog: ExecutionCatalog) {
  const restore = () => structuredClone(routeInput(catalog));
  const cases: [ValidatedRoutingInput, RegExp][] = [];

  function edit(reason: RegExp, change: (value: ExecutionCatalog) => boolean) {
    const input = restore();

    if (!change(input.catalog)) throw new Error('Failed to change restored catalog.');
    cases.push([input, reason]);
  }

  const malformed = restore();
  Object.setPrototypeOf(malformed, {});
  cases.push([malformed, /Routing input must/u]);
  edit(/Catalog product must/u, (c) => Reflect.set(c.project.projects, 0, null));
  edit(/invalid product identity/u, (c) => Reflect.set(c.project.projects, 0, {}));
  edit(/rule target does not exist/u, (c) => Reflect.deleteProperty(c.routing.routes, 'standard'));
  edit(/No execution route/u, (c) => Reflect.deleteProperty(c.routing.global, 'default_route'));
  const standard = (c: ExecutionCatalog) => c.routing.routes.standard!;
  edit(/default level has no team/u, (c) => Reflect.set(standard(c), 'teams_by_level', null));
  edit(/default level has no team/u, (c) => Reflect.deleteProperty(standard(c).teams_by_level, 'standard'));

  for (const ref of ['bad', null, undefined])
    edit(/malformed component reference/u, (c) => Reflect.set(standard(c).teams_by_level, 'standard', ref));

  const teams = (c: ExecutionCatalog) => c.components.package.teams;
  const team = (c: ExecutionCatalog) => teams(c).entries['standard-team']!;
  edit(/catalog entry must/u, (c) => Reflect.set(teams(c).entries, 'standard-team', null));
  edit(/catalog entry must/u, (c) => Reflect.set(teams(c), 'entries', null));
  edit(/task binding must/u, (c) => Reflect.set(team(c), 'task_assignments', null));
  edit(/outside the selected team contract/u, (c) =>
    Reflect.set(team(c), 'task_assignments', { 'package:task/implementation-task': {} }),
  );
  edit(/task binding must/u, (c) =>
    Reflect.set(team(c), 'task_assignments', { 'package:task/implementation-task': null }),
  );

  return cases;
}
