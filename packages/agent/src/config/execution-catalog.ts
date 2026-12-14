import type { ValidateFunction } from 'ajv';
import { Ajv2020 } from 'ajv/dist/2020.js';
import componentSchema from '../../schemas/execution-catalog-component.schema.json' with { type: 'json' };
import enablementSchema from '../../schemas/execution-catalog-enablement.schema.json' with { type: 'json' };
import projectSchema from '../../schemas/project-configuration.schema.json' with { type: 'json' };
import routingSchema from '../../schemas/execution-routing.schema.json' with { type: 'json' };
import runtimeSchema from '../../schemas/agent-runtime-config.v1.schema.json' with { type: 'json' };
import type { CanonicalJsonObject, CanonicalJsonValue } from '../contracts/canonical-json-core.js';
import { canonicalJsonDigest, isPlainRecord } from '../contracts/canonical-json-core.js';
import { freezeJsonValue } from '../contracts/public-ingress.js';
import type { AgentRuntimeConfig, WorkflowStageKind } from './runtime-config.js';
import { RuntimeConfigError, parseRuntimeConfigDocument, snapshotRuntimeConfig } from './runtime-config.js';
import type { ExecutionRoutingDocument } from './execution-routing.js';

const CATALOG_KINDS = ['roles', 'profiles', 'tasks', 'teams', 'workflows'] as const;

export type CatalogKind = (typeof CATALOG_KINDS)[number];

export type CatalogOrigin = 'package' | 'custom';

export type ExecutionLevel = 'compact' | 'standard' | 'extended';

export type EffectClass = 'read' | 'source_write' | 'test_execute' | 'delivery_prepare' | 'delivery_execute';

export type CompletionProfile = 'source_only' | 'artifact' | 'deployment';

export type QualifiedComponentRef = `${CatalogOrigin}:${'role' | 'profile' | 'task' | 'team' | 'workflow'}/${string}`;

/**
 * Typed mirrors of the owning JSON Schemas. The schemas remain the single
 * owner of acceptance: every document is validated at the parse boundary by
 * the compiled validators below; these mirrors exist so internal code works
 * with domain types instead of dictionaries. They intentionally mirror the
 * schema shapes only — ajv's static inference collapses the schema's
 * kind-discriminated unions, so the mirrors are maintained by hand and pinned
 * by the compile-time contract at the bottom of this file.
 */

/** File identity block shared by component, enablement, and routing metadata. */
export interface DocumentFileIdentity {
  readonly file_id: string;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface CatalogComponentSource {
  readonly package_id: string;
  readonly package_version: string;
  readonly source_id: string;
}

/** Component document metadata; `source` is schema-required for package origin and forbidden for custom. */
interface ComponentDocumentMeta extends DocumentFileIdentity {
  readonly source?: CatalogComponentSource;
}

type ComponentScope = Readonly<{ readonly repository: true }> | Readonly<{ readonly product_ids: readonly string[] }>;

interface RoleComponentEntry {
  readonly scope: ComponentScope;
  readonly actor_class:
    | 'analyst'
    | 'source_writer'
    | 'independent_validator'
    | 'test_executor'
    | 'delivery_planner'
    | 'delivery_operator';
  readonly capabilities: readonly string[];
  readonly allowed_effects: readonly EffectClass[];
  readonly responsibility?: string;
  readonly instructions?: string;
  readonly prohibited_capabilities?: readonly string[];
  readonly prohibited_effects?: readonly EffectClass[];
}

interface ProfileComponentEntry {
  readonly scope: ComponentScope;
  readonly model: string;
  readonly reasoning: string;
  readonly execution_mode: 'fast' | 'standard';
  readonly mutation_scope: 'none' | 'repository_source';
  readonly tools_policy: string;
  readonly egress_policy: string;
  readonly description?: string;
}

interface TaskComponentEntry {
  readonly scope: ComponentScope;
  readonly version: number;
  readonly purpose: string;
  readonly inputs: readonly string[];
  readonly outputs: readonly string[];
  readonly instructions: string;
  readonly acceptance: readonly string[];
  readonly required_effects: readonly EffectClass[];
  readonly terminal_outcomes: readonly string[];
  readonly failure?: string;
  readonly recovery?: string;
  readonly source_refs?: readonly string[];
  readonly checks?: readonly string[];
}

interface TeamAssignmentEntry {
  readonly role: QualifiedComponentRef;
  readonly profile: QualifiedComponentRef;
}

interface TeamComponentEntry {
  readonly scope: ComponentScope;
  readonly level: ExecutionLevel;
  readonly members: readonly QualifiedComponentRef[];
  readonly task_assignments: Readonly<Record<string, TeamAssignmentEntry>>;
  readonly assurance_roles: Readonly<Record<string, TeamAssignmentEntry>>;
  readonly independent_of: readonly Readonly<{ readonly members: readonly QualifiedComponentRef[] }>[];
  readonly allowed_work_kinds: readonly string[];
  readonly allowed_projects: readonly string[];
  readonly description?: string;
}

interface WorkflowStageAssignment {
  readonly task: QualifiedComponentRef;
  readonly role: QualifiedComponentRef;
  readonly profile: QualifiedComponentRef;
  readonly contour?: string;
  readonly risk_flags?: readonly string[];
}

interface WorkflowStage {
  readonly id: string;
  readonly kind: WorkflowStageKind;
  readonly mode: 'single' | 'parallel';
  readonly assignments: readonly WorkflowStageAssignment[];
  readonly consumes: readonly string[];
  readonly produces: readonly string[];
  readonly required_after: readonly string[];
  readonly context_source_ids: readonly string[];
  readonly context_skill_refs: readonly string[];
  readonly risk_flags: readonly string[];
}

interface WorkflowComponentEntry {
  readonly scope: ComponentScope;
  readonly assurance_profile: 'research_light' | 'code_full' | 'bug_focused' | 'task_focused';
  readonly max_attempts: number;
  readonly entry_stage: string;
  readonly terminal_stages: readonly string[];
  readonly stages: readonly WorkflowStage[];
  readonly edges: readonly (readonly [string, string])[];
}

/** Kind-discriminated component document mirror of `execution-catalog-component.schema.json`. */
type ExecutionCatalogComponent =
  | Readonly<{
      readonly schema: 'ExecutionCatalogComponent';
      readonly kind: 'roles';
      readonly origin: CatalogOrigin;
      readonly meta: ComponentDocumentMeta;
      readonly entries: Readonly<Record<string, RoleComponentEntry>>;
    }>
  | Readonly<{
      readonly schema: 'ExecutionCatalogComponent';
      readonly kind: 'profiles';
      readonly origin: CatalogOrigin;
      readonly meta: ComponentDocumentMeta;
      readonly entries: Readonly<Record<string, ProfileComponentEntry>>;
    }>
  | Readonly<{
      readonly schema: 'ExecutionCatalogComponent';
      readonly kind: 'tasks';
      readonly origin: CatalogOrigin;
      readonly meta: ComponentDocumentMeta;
      readonly entries: Readonly<Record<string, TaskComponentEntry>>;
    }>
  | Readonly<{
      readonly schema: 'ExecutionCatalogComponent';
      readonly kind: 'teams';
      readonly origin: CatalogOrigin;
      readonly meta: ComponentDocumentMeta;
      readonly entries: Readonly<Record<string, TeamComponentEntry>>;
    }>
  | Readonly<{
      readonly schema: 'ExecutionCatalogComponent';
      readonly kind: 'workflows';
      readonly origin: CatalogOrigin;
      readonly meta: ComponentDocumentMeta;
      readonly entries: Readonly<Record<string, WorkflowComponentEntry>>;
    }>;

/** Entry mirror selected by singular kind, for typed component lookup. */
export type CatalogEntryBySingularKind = Readonly<{
  role: RoleComponentEntry;
  profile: ProfileComponentEntry;
  task: TaskComponentEntry;
  team: TeamComponentEntry;
  workflow: WorkflowComponentEntry;
}>;

/** Union of all component entry mirrors, for typed iteration over document entries. */
type CatalogEntry = CatalogEntryBySingularKind[keyof CatalogEntryBySingularKind];

type CatalogDocuments = Readonly<Record<CatalogOrigin, Readonly<Record<CatalogKind, ExecutionCatalogComponent>>>>;

/** The five declared keys of the catalog parse envelope; presence is proved by `assertExactKeys`. */
interface CatalogEnvelope {
  readonly project: CanonicalJsonValue;
  readonly routing: CanonicalJsonValue;
  readonly enabled: CanonicalJsonValue;
  readonly components: CanonicalJsonValue;
  readonly file_digests: CanonicalJsonValue;
}

interface CatalogComponentPin {
  readonly path: string;
  readonly file_id: string;
  readonly sha256: string;
}

interface CatalogPackageSource {
  readonly source_id: string;
  readonly package_id: string;
  readonly package_version: string;
  readonly artifact_ref: string;
  readonly artifact_sha256: string;
}

type CatalogComponentPinSet = Readonly<Record<CatalogKind, CatalogComponentPin>>;

interface CatalogComponentPins {
  readonly package: CatalogComponentPinSet;
  readonly custom: CatalogComponentPinSet;
  readonly enablement: CatalogComponentPin;
  readonly routing: CatalogComponentPin;
}

interface CatalogProvenanceDerivation {
  readonly ref: string;
  readonly base_body_digest: string;
}

interface CatalogProvenanceRecord {
  readonly file_id: string;
  readonly body_digest: string;
  readonly derived_from?: CatalogProvenanceDerivation;
}

type CatalogProvenanceKind = Readonly<Record<string, CatalogProvenanceRecord>>;

interface CatalogProvenanceOrigin {
  readonly roles: CatalogProvenanceKind;
  readonly profiles: CatalogProvenanceKind;
  readonly tasks: CatalogProvenanceKind;
  readonly teams: CatalogProvenanceKind;
  readonly workflows: CatalogProvenanceKind;
}

interface CatalogProvenance {
  readonly package: CatalogProvenanceOrigin;
  readonly custom: CatalogProvenanceOrigin;
}

/**
 * Typed mirror of the manifest fields the boundary consumes, from
 * `project-configuration.schema.json` (catalog_* fields) and the referenced
 * `agent-runtime-config.v1.schema.json` definitions (config_id). The remaining
 * manifest fields stay schema-owned: the compiled project validator enforces
 * them and internal code does not access them. `projects` rows stay loose
 * because the unmodified contract test compares them against loosely typed
 * fixture rows; the product shape is enforced by the runtime validator and
 * consumers guard at access.
 */
type VidaProjectManifest = Readonly<{
  readonly schema: 'VidaProjectConfig';
  readonly revision: number;
  readonly config_id: AgentRuntimeConfig['config_id'];
  readonly catalog_components: CatalogComponentPins;
  readonly catalog_source: CatalogPackageSource;
  readonly catalog_provenance: CatalogProvenance;
  readonly projects: readonly unknown[];
  readonly work_items: AgentRuntimeConfig['work_items'];
}>;

/** Mirror of `execution-catalog-enablement.schema.json`. */
interface CatalogEnablement {
  readonly schema: 'ExecutionCatalogEnablement';
  readonly meta: DocumentFileIdentity;
  readonly enabled: Readonly<Record<string, boolean>>;
}

export type ExecutionCatalog = Readonly<{
  input_digest: string;
  project: VidaProjectManifest;
  routing: ExecutionRoutingDocument;
  enabled: Readonly<Record<string, boolean>>;
  components: CatalogDocuments;
  file_digests: Readonly<Record<string, string>>;
}>;

type CatalogValidators = Readonly<{
  project: ValidateFunction<VidaProjectManifest>;
  component: ValidateFunction<ExecutionCatalogComponent>;
  enablement: ValidateFunction<CatalogEnablement>;
  routing: ValidateFunction<ExecutionRoutingDocument>;
}>;

const KINDS_BY_ORIGIN: readonly CatalogKind[] = CATALOG_KINDS;

const KIND_SINGULAR: Readonly<Record<CatalogKind, string>> = Object.freeze({
  roles: 'role',
  profiles: 'profile',
  tasks: 'task',
  teams: 'team',
  workflows: 'workflow',
});

const CATALOG_PATHS: Readonly<Record<CatalogOrigin, Readonly<Record<CatalogKind, string>>>> = Object.freeze({
  package: Object.freeze({
    roles: '.vida/catalog/package/roles.yaml',
    profiles: '.vida/catalog/package/profiles.yaml',
    tasks: '.vida/catalog/package/tasks.yaml',
    teams: '.vida/catalog/package/teams.yaml',
    workflows: '.vida/catalog/package/workflows.yaml',
  }),
  custom: Object.freeze({
    roles: '.vida/catalog/custom/roles.yaml',
    profiles: '.vida/catalog/custom/profiles.yaml',
    tasks: '.vida/catalog/custom/tasks.yaml',
    teams: '.vida/catalog/custom/teams.yaml',
    workflows: '.vida/catalog/custom/workflows.yaml',
  }),
});

const MANIFEST_PATH = '.vida/project.yaml';
const ENABLEMENT_PATH = '.vida/catalog/enabled.yaml';
const ROUTING_PATH = '.vida/routing.yaml';
const HEX_DIGEST = /^[a-f0-9]{64}$/;
const REF_PATTERN = /^(package|custom):(role|profile|task|team|workflow)\/([a-z0-9][a-z0-9._-]{0,79})$/;
let validators: CatalogValidators | undefined;

function fail(message: string): never {
  throw new RuntimeConfigError(message);
}

function compileValidators(): CatalogValidators {
  if (validators !== undefined) return validators;
  const ajv = new Ajv2020({ strict: true, allErrors: true, ownProperties: true });
  ajv.addSchema(runtimeSchema);
  validators = Object.freeze({
    project: ajv.compile<VidaProjectManifest>(projectSchema),
    component: ajv.compile<ExecutionCatalogComponent>(componentSchema),
    enablement: ajv.compile<CatalogEnablement>(enablementSchema),
    routing: ajv.compile<ExecutionRoutingDocument>(routingSchema),
  });

  return validators;
}

function assertSchema<Input, Validated>(
  value: Input,
  validate: ValidateFunction<Validated>,
  label: string,
): asserts value is Input & Validated {
  if (!validate(value))
    fail(
      label +
        ' does not match its strict schema: ' +
        (validate.errors ?? []).map((error) => error.instancePath + ' ' + error.message).join('; '),
    );
}

/** Boundary predicate on unvalidated snapshot values; typed documents skip this check. */
function asRecord<T>(value: T, label: string): asserts value is T & CanonicalJsonObject {
  if (!isPlainRecord(value)) fail(label + ' must be a plain object.');
}

function assertExactKeys(value: CanonicalJsonObject, keys: readonly string[], label: string): void {
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();

  if (actual.length !== expected.length || actual.some((key, index) => key !== expected[index]))
    fail(label + ' must contain exactly its declared keys.');
}

function componentRef(origin: CatalogOrigin, kind: CatalogKind, id: string): string {
  return origin + ':' + KIND_SINGULAR[kind] + '/' + id;
}

function componentPath(origin: CatalogOrigin, kind: CatalogKind): string {
  return CATALOG_PATHS[origin][kind];
}

function fileSet(): string[] {
  const files = [MANIFEST_PATH, ENABLEMENT_PATH, ROUTING_PATH];

  for (const origin of ['package', 'custom'] as const)
    for (const kind of KINDS_BY_ORIGIN) files.push(componentPath(origin, kind));

  return files.sort();
}

function validFileDigest(digest: unknown): digest is string {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- string form check on unvalidated digest envelope values.
  return typeof digest === 'string' && HEX_DIGEST.test(digest);
}

function assertFileDigest(
  digests: CanonicalJsonObject,
  path: string,
  value: VidaProjectManifest | ExecutionCatalogComponent | CanonicalJsonValue,
): void {
  if (digests[path] !== canonicalJsonDigest(value)) fail('Catalog file digest does not bind exact document: ' + path);
}

function productIds(project: VidaProjectManifest): Set<string> {
  const ids = new Set<string>();

  for (const row of project.projects) {
    if (!isPlainRecord(row)) fail('Project manifest contains an invalid product.');
    const id = row.project_id;

    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- schema-validated snapshot rows are mirrored loosely for contract-test comparison; the guard preserves the fail-closed throw policy against runtime violations
    if (typeof id !== 'string' || ids.has(id)) fail('Project manifest product identities must be unique.');
    ids.add(id);
  }

  return ids;
}

function assertScope(scope: ComponentScope, knownProducts: Set<string>): void {
  if ('repository' in scope) {
    if (scope.repository === true && Object.keys(scope).length === 1) return;
    fail('Component scope must be repository-wide or contain unique product ids.');
  }

  const selected = scope.product_ids;

  if (selected.length === 0 || new Set(selected).size !== selected.length)
    fail('Component scope must be repository-wide or contain unique product ids.');

  for (const id of selected) if (!knownProducts.has(id)) fail('Component scope names an unknown product.');
}

function assertTimestamps(meta: DocumentFileIdentity, label: string): void {
  const created = meta.created_at;
  const updated = meta.updated_at;
  const createdTime = Date.parse(created);
  const updatedTime = Date.parse(updated);

  if (!Number.isFinite(createdTime) || !Number.isFinite(updatedTime) || createdTime > updatedTime)
    fail(label + ' timestamps are invalid or out of order.');
}

function assertComponentMeta(
  component: ExecutionCatalogComponent,
  project: VidaProjectManifest,
  origin: CatalogOrigin,
): void {
  const meta = component.meta;
  assertTimestamps(meta, 'Component metadata');

  if (origin !== 'package') return;
  const source = meta.source;

  if (source === undefined) fail('Package source metadata must be a plain object.');
  const expected = project.catalog_source;

  for (const field of ['package_id', 'package_version', 'source_id'] as const)
    if (source[field] !== expected[field]) fail('Package component provenance source is inconsistent.');
}

function componentDocuments(componentsValue: CanonicalJsonValue): CatalogDocuments {
  asRecord(componentsValue, 'Catalog components');
  const groups = componentsValue;
  assertExactKeys(groups, ['package', 'custom'], 'Catalog components');

  function readOrigin(origin: CatalogOrigin): Record<CatalogKind, ExecutionCatalogComponent> {
    const groupValue = groups[origin];
    asRecord(groupValue, origin + ' components');
    assertExactKeys(groupValue, CATALOG_KINDS, origin + ' components');

    function readDocument(group: CanonicalJsonObject, kind: CatalogKind): ExecutionCatalogComponent {
      const label = origin + ' ' + kind + ' component';
      const documentValue = group[kind];
      asRecord(documentValue, label);
      assertSchema(documentValue, compileValidators().component, label);

      if (documentValue.kind !== kind || documentValue.origin !== origin)
        fail('Component document identity does not match its manifest slot.');

      return documentValue;
    }

    return {
      roles: readDocument(groupValue, 'roles'),
      profiles: readDocument(groupValue, 'profiles'),
      tasks: readDocument(groupValue, 'tasks'),
      teams: readDocument(groupValue, 'teams'),
      workflows: readDocument(groupValue, 'workflows'),
    };
  }

  return { package: readOrigin('package'), custom: readOrigin('custom') };
}

function registerPinnedIdentity(
  path: string,
  pin: CatalogComponentPin,
  seenPaths: Set<string>,
  seenFileIds: Set<string>,
): void {
  if (seenPaths.has(path) || seenFileIds.has(pin.file_id)) fail('Catalog file aliases are forbidden.');
  seenPaths.add(path);
  seenFileIds.add(pin.file_id);
}

function assertComponentPin(
  origin: CatalogOrigin,
  kind: CatalogKind,
  pin: CatalogComponentPin,
  document: ExecutionCatalogComponent,
  digests: CanonicalJsonObject,
  seenPaths: Set<string>,
  seenFileIds: Set<string>,
): void {
  const path = componentPath(origin, kind);
  const meta = document.meta;

  if (pin.path !== path || pin.file_id !== meta.file_id || pin.sha256 !== digests[path])
    fail('Catalog component pin does not bind its canonical file identity and bytes.');
  registerPinnedIdentity(path, pin, seenPaths, seenFileIds);

  if (pin.sha256 !== canonicalJsonDigest(document)) fail('Component file digest does not bind metadata and body.');
}

function assertOriginPins(
  origin: CatalogOrigin,
  pins: CatalogComponentPinSet,
  documents: Record<CatalogKind, ExecutionCatalogComponent>,
  digests: CanonicalJsonObject,
  seenPaths: Set<string>,
  seenFileIds: Set<string>,
): void {
  for (const kind of KINDS_BY_ORIGIN)
    assertComponentPin(origin, kind, pins[kind], documents[kind], digests, seenPaths, seenFileIds);
}

function assertAuxiliaryPin(
  pin: CatalogComponentPin,
  path: string,
  documentValue: CanonicalJsonValue,
  digests: CanonicalJsonObject,
  seenPaths: Set<string>,
  seenFileIds: Set<string>,
): void {
  asRecord(documentValue, 'Catalog auxiliary document');
  asRecord(documentValue.meta, 'Catalog auxiliary metadata');

  if (
    pin.path !== path ||
    pin.file_id !== documentValue.meta.file_id ||
    pin.sha256 !== digests[path] ||
    pin.sha256 !== canonicalJsonDigest(documentValue)
  )
    fail('Catalog auxiliary file pin does not bind its canonical identity and bytes.');
  registerPinnedIdentity(path, pin, seenPaths, seenFileIds);
}

function assertManifestPins(
  project: VidaProjectManifest,
  documents: CatalogDocuments,
  digests: CanonicalJsonObject,
  enablement: CanonicalJsonValue,
  routing: CanonicalJsonValue,
): void {
  const pins = project.catalog_components;
  const seenPaths = new Set<string>();
  const seenFileIds = new Set<string>();

  for (const origin of ['package', 'custom'] as const)
    assertOriginPins(origin, pins[origin], documents[origin], digests, seenPaths, seenFileIds);
  assertAuxiliaryPin(pins.enablement, ENABLEMENT_PATH, enablement, digests, seenPaths, seenFileIds);
  assertAuxiliaryPin(pins.routing, ROUTING_PATH, routing, digests, seenPaths, seenFileIds);
}

function assertQualifiedEntries(documents: CatalogDocuments, knownProducts: Set<string>): Set<string> {
  const refs = new Set<string>();
  const names = new Set<string>();

  for (const origin of ['package', 'custom'] as const) {
    for (const kind of KINDS_BY_ORIGIN) {
      const document = documents[origin][kind];
      const entries: Readonly<Record<string, CatalogEntry>> = document.entries;

      for (const [id, entry] of Object.entries(entries)) {
        const ref = componentRef(origin, kind, id);
        const namespace = KIND_SINGULAR[kind] + ':' + id;

        if (refs.has(ref) || names.has(namespace)) fail('Duplicate or shadowing qualified catalog identity.');
        refs.add(ref);
        names.add(namespace);
        assertScope(entry.scope, knownProducts);
      }
    }
  }

  return refs;
}

function assertEnablement(enabledValue: CanonicalJsonValue, refs: Set<string>): Readonly<Record<string, boolean>> {
  assertSchema(enabledValue, compileValidators().enablement, 'Catalog enablement');
  assertTimestamps(enabledValue.meta, 'Enablement metadata');
  const enabled = enabledValue.enabled;
  const actual = Object.keys(enabled).sort();
  const expected = [...refs].sort();

  if (actual.length !== expected.length || actual.some((ref, index) => ref !== expected[index]))
    fail('Catalog enabled map must contain exactly one switch for every component entry.');

  return enabled;
}

function assertDerivedProvenance(
  source: CatalogProvenanceDerivation,
  currentRef: string,
  refs: Set<string>,
  documents: CatalogDocuments,
): string {
  const ref = source.ref;
  const match = REF_PATTERN.exec(ref);

  if (!match || !refs.has(ref)) fail('Derived catalog provenance references a foreign identity.');

  if (ref === currentRef) fail('Catalog entry provenance cannot derive from itself.');
  const [, origin, singularKind, id] = match;

  if ((origin !== 'package' && origin !== 'custom') || id === undefined)
    fail('Derived catalog provenance references a foreign identity.');
  const kind = CATALOG_KINDS.find((candidate) => KIND_SINGULAR[candidate] === singularKind);

  if (kind === undefined) fail('Derived catalog provenance references a foreign identity.');
  const catalog = documents[origin][kind].entries;
  const base = catalog[id];

  if (base === undefined || source.base_body_digest !== canonicalJsonDigest(base))
    fail('Derived catalog provenance does not bind its base body.');

  return ref;
}

function assertProvenanceRecord(
  id: string,
  currentRef: string,
  body: CatalogEntry,
  entries: CatalogProvenanceKind,
  fileId: string,
  refs: Set<string>,
  documents: CatalogDocuments,
  derivations: Map<string, string>,
): void {
  const proof = entries[id];

  if (proof === undefined) fail('Catalog entry provenance must be a plain object.');

  if (proof.file_id !== fileId || proof.body_digest !== canonicalJsonDigest(body))
    fail('Catalog entry provenance does not bind its component and body.');
  const source = proof.derived_from;

  if (source !== undefined) derivations.set(currentRef, assertDerivedProvenance(source, currentRef, refs, documents));
}

function assertProvenanceComponent(
  origin: CatalogOrigin,
  kind: CatalogKind,
  component: ExecutionCatalogComponent,
  entries: CatalogProvenanceKind,
  refs: Set<string>,
  documents: CatalogDocuments,
  derivations: Map<string, string>,
): number {
  const meta = component.meta;
  const bodies: Readonly<Record<string, CatalogEntry>> = component.entries;

  for (const [id, body] of Object.entries(bodies))
    assertProvenanceRecord(
      id,
      componentRef(origin, kind, id),
      body,
      entries,
      meta.file_id,
      refs,
      documents,
      derivations,
    );

  for (const id of Object.keys(entries))
    if (!Object.hasOwn(bodies, id)) fail('Catalog provenance contains a foreign identity.');

  return Object.keys(bodies).length;
}

function assertNoProvenanceCycles(derivations: Map<string, string>): void {
  const resolved = new Set<string>();

  for (const start of derivations.keys()) {
    const path = new Set<string>();
    let current: string | undefined = start;

    while (current !== undefined && !resolved.has(current)) {
      if (path.has(current)) fail('Catalog provenance contains a derivation cycle.');
      path.add(current);
      current = derivations.get(current);
    }

    for (const ref of path) resolved.add(ref);
  }
}

function assertProvenance(project: VidaProjectManifest, documents: CatalogDocuments, refs: Set<string>): void {
  const root = project.catalog_provenance;
  const derivations = new Map<string, string>();
  let count = 0;

  for (const origin of ['package', 'custom'] as const) {
    const originMap = root[origin];

    for (const kind of KINDS_BY_ORIGIN) {
      const entries = originMap[kind];
      count += assertProvenanceComponent(origin, kind, documents[origin][kind], entries, refs, documents, derivations);
    }
  }

  if (count !== refs.size) fail('Catalog provenance closure is incomplete.');
  assertNoProvenanceCycles(derivations);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- structural walk over validated documents; the walk itself has no owner schema.
function assertReferences(value: unknown, refs: Set<string>): void {
  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- structural string discrimination inside the generic reference walk.
  if (typeof value === 'string') {
    if (value.startsWith('package:') || value.startsWith('custom:')) {
      if (!REF_PATTERN.test(value) || !refs.has(value))
        fail('Catalog contains a malformed or foreign qualified reference.');
    }

    return;
  }

  if (Array.isArray(value)) {
    for (const item of value) assertReferences(item, refs);

    return;
  }

  if (isPlainRecord(value)) for (const child of Object.values(value)) assertReferences(child, refs);
}

function assertRouteTargetExists(target: string, routes: ExecutionRoutingDocument['routes']): void {
  if (!Object.hasOwn(routes, target)) fail('Execution routing references a route target that does not exist.');
}

function assertRouteRules(
  rules: NonNullable<ExecutionRoutingDocument['global']['by_kind']>,
  routes: ExecutionRoutingDocument['routes'],
  knownKinds: Set<string>,
): void {
  for (const [kind, target] of Object.entries(rules)) {
    if (!knownKinds.has(kind)) fail('Execution routing references an unknown work kind.');
    assertRouteTargetExists(target, routes);
  }
}

function assertRoutingClosure(
  routing: ExecutionRoutingDocument,
  refs: Set<string>,
  knownProducts: Set<string>,
  knownKinds: Set<string>,
): void {
  assertTimestamps(routing.meta, 'Routing metadata');
  const routes = routing.routes;

  for (const route of Object.values(routes)) {
    const teams = route.teams_by_level;

    if (!Object.hasOwn(teams, route.default_level)) fail('Execution route default level has no team mapping.');
    assertReferences(route, refs);
  }

  const global = routing.global;
  assertRouteTargetExists(global.default_route, routes);

  if (global.by_kind !== undefined) assertRouteRules(global.by_kind, routes, knownKinds);
  const products = routing.products ?? {};

  for (const [productId, product] of Object.entries(products)) {
    if (!knownProducts.has(productId)) fail('Execution routing references an unknown product.');

    if (product.default_route !== undefined) assertRouteTargetExists(product.default_route, routes);

    if (product.by_kind !== undefined) assertRouteRules(product.by_kind, routes, knownKinds);
  }
}

function assertValidFileDigests(digests: CanonicalJsonObject): asserts digests is Record<string, string> {
  for (const [path, digest] of Object.entries(digests))
    if (!validFileDigest(digest)) fail('Catalog file digest is malformed: ' + path);
}

function assertCatalogFileClosure(
  digestsValue: CanonicalJsonObject,
  project: VidaProjectManifest,
  components: CatalogDocuments,
  enablement: CanonicalJsonValue,
  routing: CanonicalJsonValue,
): Record<string, string> {
  const digests = digestsValue;
  assertExactKeys(digests, fileSet(), 'Catalog file digests');

  assertValidFileDigests(digests);
  assertFileDigest(digests, MANIFEST_PATH, project);
  assertFileDigest(digests, ENABLEMENT_PATH, enablement);
  assertFileDigest(digests, ROUTING_PATH, routing);

  for (const origin of ['package', 'custom'] as const)
    for (const kind of KINDS_BY_ORIGIN)
      assertFileDigest(digests, componentPath(origin, kind), components[origin][kind]);

  return digests;
}

/** Strictly validate the complete final-value catalog. This function performs no I/O. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- boundary entry: the catalog envelope arrives from callers as unvalidated JSON.
export function parseExecutionCatalog(input: unknown): ExecutionCatalog {
  const captured: CanonicalJsonValue = snapshotRuntimeConfig(input);
  asRecord(captured, 'Execution catalog input');
  assertExactKeys(captured, ['project', 'routing', 'enabled', 'components', 'file_digests'], 'Execution catalog input');
  // SAFETY: assertExactKeys proved the five declared envelope keys are present with JSON values.
  const envelope = captured as CanonicalJsonObject & CatalogEnvelope;
  const projectValue: CanonicalJsonValue = snapshotRuntimeConfig(envelope.project);
  assertSchema(projectValue, compileValidators().project, 'Project manifest');

  const routingValue: CanonicalJsonValue =
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- string form selects the YAML document path for the routing envelope.
    typeof envelope.routing === 'string'
      ? parseRuntimeConfigDocument(envelope.routing)
      : snapshotRuntimeConfig(envelope.routing);

  assertSchema(routingValue, compileValidators().routing, 'Execution routing');
  const enabledValue: CanonicalJsonValue = snapshotRuntimeConfig(envelope.enabled);
  const documents = componentDocuments(envelope.components);
  const digestsValue: CanonicalJsonValue = envelope.file_digests;

  asRecord(digestsValue, 'Catalog file digests');
  assertManifestPins(projectValue, documents, digestsValue, enabledValue, routingValue);

  for (const origin of ['package', 'custom'] as const)
    for (const kind of KINDS_BY_ORIGIN) assertComponentMeta(documents[origin][kind], projectValue, origin);
  const knownProducts = productIds(projectValue);
  const refs = assertQualifiedEntries(documents, knownProducts);
  const enabled = assertEnablement(enabledValue, refs);
  const knownKinds = new Set(Object.keys(projectValue.work_items.types));
  assertRoutingClosure(routingValue, refs, knownProducts, knownKinds);
  assertProvenance(projectValue, documents, refs);
  assertReferences(documents, refs);
  const digests = assertCatalogFileClosure(digestsValue, projectValue, documents, enabledValue, routingValue);

  return freezeJsonValue({
    input_digest: canonicalJsonDigest(Object.entries(digests).sort(([left], [right]) => left.localeCompare(right))),
    project: projectValue,
    routing: routingValue,
    enabled,
    components: documents,
    file_digests: digests,
  });
}

/**
 * Compile-time mirror contract. Each fixture is a representative shape the
 * owning schema accepts, written independently of the mirrors above; it must
 * satisfy the corresponding mirror. A mirror that diverges from its schema
 * fails to compile here. Runtime acceptance stays with the compiled
 * validators above.
 */
type MirrorContract<Accepted extends Mirror, Mirror> = Accepted;

interface SchemaAcceptedMetaSource {
  readonly package_id: string;
  readonly package_version: string;
  readonly source_id: string;
}

interface SchemaAcceptedMeta {
  readonly file_id: string;
  readonly revision: number;
  readonly created_at: string;
  readonly updated_at: string;
}

interface SchemaAcceptedPackageMeta extends SchemaAcceptedMeta {
  readonly source: SchemaAcceptedMetaSource;
}

type SchemaRolesEntry = Readonly<{
  readonly scope: Readonly<{ readonly repository: true }> | Readonly<{ readonly product_ids: readonly string[] }>;
  readonly actor_class:
    | 'analyst'
    | 'source_writer'
    | 'independent_validator'
    | 'test_executor'
    | 'delivery_planner'
    | 'delivery_operator';
  readonly capabilities: readonly string[];
  readonly allowed_effects: readonly EffectClass[];
}>;

type SchemaAcceptedPackageRoles = Readonly<{
  readonly schema: 'ExecutionCatalogComponent';
  readonly kind: 'roles';
  readonly origin: 'package';
  readonly meta: SchemaAcceptedPackageMeta;
  readonly entries: Readonly<Record<string, SchemaRolesEntry>>;
}>;

type SchemaAcceptedCustomTasks = Readonly<{
  readonly schema: 'ExecutionCatalogComponent';
  readonly kind: 'tasks';
  readonly origin: 'custom';
  readonly meta: SchemaAcceptedMeta;
  readonly entries: Readonly<
    Record<
      string,
      Readonly<{
        readonly scope: Readonly<{ readonly product_ids: readonly string[] }>;
        readonly version: number;
        readonly purpose: string;
        readonly inputs: readonly string[];
        readonly outputs: readonly string[];
        readonly instructions: string;
        readonly acceptance: readonly string[];
        readonly required_effects: readonly EffectClass[];
        readonly terminal_outcomes: readonly string[];
      }>
    >
  >;
}>;

type SchemaAcceptedCustomTeams = Readonly<{
  readonly schema: 'ExecutionCatalogComponent';
  readonly kind: 'teams';
  readonly origin: 'custom';
  readonly meta: SchemaAcceptedMeta;
  readonly entries: Readonly<
    Record<
      string,
      Readonly<{
        readonly scope: Readonly<{ readonly repository: true }>;
        readonly level: 'compact' | 'standard' | 'extended';
        readonly members: readonly QualifiedComponentRef[];
        readonly task_assignments: Readonly<Record<string, Readonly<TeamAssignmentEntry>>>;
        readonly assurance_roles: Readonly<Record<string, Readonly<TeamAssignmentEntry>>>;
        readonly independent_of: readonly Readonly<{ readonly members: readonly QualifiedComponentRef[] }>[];
        readonly allowed_work_kinds: readonly string[];
        readonly allowed_projects: readonly string[];
      }>
    >
  >;
}>;

type SchemaAcceptedPackageWorkflows = Readonly<{
  readonly schema: 'ExecutionCatalogComponent';
  readonly kind: 'workflows';
  readonly origin: 'package';
  readonly meta: SchemaAcceptedPackageMeta;
  readonly entries: Readonly<
    Record<
      string,
      Readonly<{
        readonly scope: Readonly<{ readonly repository: true }>;
        readonly assurance_profile: 'research_light' | 'code_full' | 'bug_focused' | 'task_focused';
        readonly max_attempts: number;
        readonly entry_stage: string;
        readonly terminal_stages: readonly string[];
        readonly stages: readonly Readonly<{
          readonly id: string;
          readonly kind: 'research' | 'synthesize' | 'develop' | 'validate' | 'test' | 'deliver';
          readonly mode: 'single' | 'parallel';
          readonly assignments: readonly Readonly<{
            readonly task: QualifiedComponentRef;
            readonly role: QualifiedComponentRef;
            readonly profile: QualifiedComponentRef;
          }>[];
          readonly consumes: readonly string[];
          readonly produces: readonly string[];
          readonly required_after: readonly string[];
          readonly context_source_ids: readonly string[];
          readonly context_skill_refs: readonly string[];
          readonly risk_flags: readonly string[];
        }>[];
        readonly edges: readonly (readonly [string, string])[];
      }>
    >
  >;
}>;

type SchemaAcceptedCustomProfiles = Readonly<{
  readonly schema: 'ExecutionCatalogComponent';
  readonly kind: 'profiles';
  readonly origin: 'custom';
  readonly meta: SchemaAcceptedMeta;
  readonly entries: Readonly<
    Record<
      string,
      Readonly<{
        readonly scope: Readonly<{ readonly repository: true }>;
        readonly model: string;
        readonly reasoning: string;
        readonly execution_mode: 'fast' | 'standard';
        readonly mutation_scope: 'none' | 'repository_source';
        readonly tools_policy: string;
        readonly egress_policy: string;
      }>
    >
  >;
}>;

// Negative probe: the schema rejects unknown actor classes, so this otherwise
// valid roles shape must NOT satisfy the mirror; the unused-directive error
// fires if a mirror divergence ever makes it acceptable.
type SchemaRejectedUnknownActorClass = Readonly<{
  readonly schema: 'ExecutionCatalogComponent';
  readonly kind: 'roles';
  readonly origin: 'package';
  readonly meta: SchemaAcceptedPackageMeta;
  readonly entries: Readonly<
    Record<string, Readonly<Omit<SchemaRolesEntry, 'actor_class'> & { readonly actor_class: 'wizard' }>>
  >;
}>;

// @ts-expect-error -- schema-rejected roles shape must not satisfy the mirror union
// oxlint-disable-next-line eslint/no-unused-vars -- schema-rejected roles contract root; consumed by the type system only.
type SchemaRejectedRolesContract = MirrorContract<SchemaRejectedUnknownActorClass, ExecutionCatalogComponent>;

// oxlint-disable-next-line eslint/no-unused-vars -- mirror contract root; consumed by the type system only.
type ExecutionCatalogMirrorContract = MirrorContract<SchemaAcceptedPackageRoles, ExecutionCatalogComponent> &
  MirrorContract<SchemaAcceptedCustomTasks, ExecutionCatalogComponent> &
  MirrorContract<SchemaAcceptedCustomTeams, ExecutionCatalogComponent> &
  MirrorContract<SchemaAcceptedPackageWorkflows, ExecutionCatalogComponent> &
  MirrorContract<SchemaAcceptedCustomProfiles, ExecutionCatalogComponent>;
