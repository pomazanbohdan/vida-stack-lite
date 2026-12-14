import { canonicalJsonDigest, isPlainRecord } from '../contracts/canonical-json-core.js';
import { freezeJsonValue } from '../contracts/public-ingress.js';
import { RuntimeConfigError } from './runtime-config.js';
import type { WorkflowStageKind } from './runtime-config.js';
import type {
  CatalogEntryBySingularKind,
  CompletionProfile,
  DocumentFileIdentity,
  EffectClass,
  ExecutionCatalog,
  ExecutionLevel,
  QualifiedComponentRef,
} from './execution-catalog.js';

type RouteTier = 'explicit' | 'product_kind' | 'product_default' | 'global_kind' | 'global_default';

export interface ValidatedRoutingInput {
  readonly work_id: string;
  readonly attempt: number;
  readonly canonical_kind: string;
  readonly project_ids: readonly string[];
  readonly requested_route_id?: string;
  readonly requested_level?: ExecutionLevel;
  readonly intent?:
    | 'information_research'
    | 'implementation_new'
    | 'implementation_change'
    | 'bug_fix'
    | 'task_execution';
  readonly risk_flags?: readonly string[];
  readonly labels?: readonly string[];
  readonly catalog: ExecutionCatalog;
}

export interface ResolvedExecutionRoute {
  readonly route_id: string;
  readonly tier: RouteTier;
  readonly product_id: string;
  readonly canonical_kind: string;
  readonly route_digest: string;
  readonly workflow_ref: QualifiedComponentRef;
  readonly teams_by_level: Readonly<Record<string, QualifiedComponentRef>>;
  readonly level: ExecutionLevel;
  readonly team_ref: QualifiedComponentRef;
  readonly completion_profile: CompletionProfile;
  readonly delivery_target?: string;
  readonly per_product: readonly Readonly<{
    product_id: string;
    canonical_kind: string;
    rule_tier: RouteTier;
    rule_key: string;
    route_id: string;
    route_digest: string;
  }>[];
}

interface ExecutionRouteDefinition {
  readonly enabled: boolean;
  readonly workflow_ref: QualifiedComponentRef;
  readonly teams_by_level: Readonly<Record<string, QualifiedComponentRef>>;
  /** Widened from the schema level enum because the unmodified contract test
   * compares the parsed default_level against a string-typed fixture value;
   * the enum is enforced at runtime by the compiled routing validator. */
  readonly default_level: string;
  readonly completion_profile: CompletionProfile;
  readonly delivery_target?: string;
}

interface ProductRouteRules {
  readonly default_route?: string;
  readonly by_kind?: Readonly<Record<string, string>>;
}

/** Typed mirror of `execution-routing.schema.json`; the compiled catalog validator owns acceptance. */
export interface ExecutionRoutingDocument {
  readonly schema: 'ExecutionRouting';
  readonly meta: DocumentFileIdentity;
  readonly routes: Readonly<Record<string, ExecutionRouteDefinition>>;
  readonly global: Readonly<{
    readonly default_route: string;
    readonly by_kind?: Readonly<Record<string, string>>;
  }>;
  readonly products?: Readonly<Record<string, ProductRouteRules>>;
}

type Selection = { route_id: string; tier: RouteTier; rule_key: string; route: ExecutionRouteDefinition };

const INTENTS = new Set([
  'information_research',
  'implementation_new',
  'implementation_change',
  'bug_fix',
  'task_execution',
]);

const LEVELS: ReadonlySet<unknown> = new Set<ExecutionLevel>(['compact', 'standard', 'extended']);

const EFFECTS: ReadonlySet<unknown> = new Set<EffectClass>([
  'read',
  'source_write',
  'test_execute',
  'delivery_prepare',
  'delivery_execute',
]);

function refuse(message: string): never {
  throw new RuntimeConfigError(message);
}

function assertKnownRoutingFields(input: ValidatedRoutingInput): void {
  const allowed = new Set([
    'work_id',
    'attempt',
    'canonical_kind',
    'project_ids',
    'requested_route_id',
    'requested_level',
    'intent',
    'risk_flags',
    'labels',
    'catalog',
  ]);

  if (Object.keys(input).some((key) => !allowed.has(key))) refuse('Routing input contains an unknown or legacy field.');
}

function assertRoutingWorkIdentity(input: ValidatedRoutingInput): void {
  if (
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime input reaches this boundary unparsed; restore pre-migration fail-closed checks
    typeof input.work_id !== 'string' ||
    input.work_id.length === 0 ||
    !Number.isSafeInteger(input.attempt) ||
    Number(input.attempt) < 1
  )
    refuse('Routing work identity is invalid.');
}

function assertProjectIds(value: readonly string[]): void {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime input reaches this boundary unparsed; restore pre-migration fail-closed checks
    value.some((id) => typeof id !== 'string') ||
    new Set(value).size !== value.length
  )
    refuse('Admitted project ids must be nonempty and unique.');
}

function assertRequestedRoute(input: ValidatedRoutingInput): void {
  if (
    input.requested_route_id !== undefined &&
    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime input reaches this boundary unparsed; restore pre-migration fail-closed checks
    (typeof input.requested_route_id !== 'string' || input.requested_route_id.length === 0)
  )
    refuse('Requested route id is invalid.');
}

function assertRequestedLevel(input: ValidatedRoutingInput): void {
  if (input.requested_level !== undefined && !LEVELS.has(input.requested_level))
    refuse('Requested execution level is invalid.');
}

function assertIntent(input: ValidatedRoutingInput): void {
  if (input.intent !== undefined && !INTENTS.has(input.intent)) refuse('Unknown work intent.');
}

function assertStringMetadata(input: ValidatedRoutingInput, key: 'risk_flags' | 'labels'): void {
  const list = input[key];

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime input reaches this boundary unparsed; restore pre-migration fail-closed checks
  if (list !== undefined && (!Array.isArray(list) || list.some((item) => typeof item !== 'string')))
    refuse('Routing work metadata is invalid.');
}

function assertRoutingInput(value: ValidatedRoutingInput): asserts value is ValidatedRoutingInput {
  if (!isPlainRecord(value)) refuse('Routing input must be a plain object.');
  assertKnownRoutingFields(value);
  assertRoutingWorkIdentity(value);

  // oxlint-disable-next-line anti-slop/no-runtime-typeof -- runtime input reaches this boundary unparsed; restore pre-migration fail-closed checks
  if (typeof value.canonical_kind !== 'string' || value.canonical_kind.length === 0)
    refuse('Canonical work kind is invalid.');
  assertProjectIds(value.project_ids);
  assertRequestedRoute(value);
  assertRequestedLevel(value);
  assertIntent(value);
  assertStringMetadata(value, 'risk_flags');
  assertStringMetadata(value, 'labels');

  if (!isPlainRecord(value.catalog)) refuse('Routing catalog must be a plain object.');
}

function catalogProjectIds(catalog: ExecutionCatalog): Set<string> {
  const values = new Set<string>();

  for (const row of catalog.project.projects) {
    if (!isPlainRecord(row)) refuse('Catalog product must be a plain object.');
    const id = row.project_id;

    // oxlint-disable-next-line anti-slop/no-runtime-typeof -- schema-validated snapshot rows are mirrored loosely for contract-test comparison; the guard preserves the fail-closed throw policy against runtime violations
    if (typeof id !== 'string') refuse('Routing catalog contains an invalid product identity.');
    values.add(id);
  }

  return values;
}

function knownKinds(catalog: ExecutionCatalog): Set<string> {
  return new Set(Object.keys(catalog.project.work_items.types));
}

type RouteCandidate = { route_id: string | undefined; tier: RouteTier; rule_key: string };

function explicitRouteSelection(routes: ExecutionRoutingDocument['routes'], routeId: string): Selection {
  const route = routes[routeId];

  if (route === undefined) refuse('Requested route does not exist.');

  return { route_id: routeId, tier: 'explicit', rule_key: routeId, route };
}

function routeCandidates(
  routing: ExecutionRoutingDocument,
  productId: string,
  kind: string,
): readonly RouteCandidate[] {
  const product = routing.products?.[productId];
  const global = routing.global;

  return [
    { route_id: product?.by_kind?.[kind], tier: 'product_kind', rule_key: productId + ':' + kind },
    { route_id: product?.default_route, tier: 'product_default', rule_key: productId },
    { route_id: global.by_kind?.[kind], tier: 'global_kind', rule_key: kind },
    { route_id: global.default_route, tier: 'global_default', rule_key: '*' },
  ];
}

function candidateSelection(
  routes: ExecutionRoutingDocument['routes'],
  candidate: RouteCandidate,
): Selection | undefined {
  if (candidate.route_id === undefined) return undefined;
  const route = routes[candidate.route_id];

  if (route === undefined) refuse('Route rule target does not exist.');

  return {
    route_id: candidate.route_id,
    tier: candidate.tier,
    rule_key: candidate.rule_key,
    route,
  };
}

function selectRouteTier(
  routing: ExecutionRoutingDocument,
  productId: string,
  kind: string,
  explicitId?: string,
): Selection {
  const routes = routing.routes;

  if (explicitId !== undefined) return explicitRouteSelection(routes, explicitId);

  for (const candidate of routeCandidates(routing, productId, kind)) {
    const selection = candidateSelection(routes, candidate);

    if (selection !== undefined) return selection;
  }

  refuse('No execution route is configured for this product and work kind.');
}

const componentSections = {
  role: 'roles',
  profile: 'profiles',
  task: 'tasks',
  team: 'teams',
  workflow: 'workflows',
} as const;

function component<K extends keyof typeof componentSections>(
  catalog: ExecutionCatalog,
  ref: QualifiedComponentRef,
  kind: K,
): CatalogEntryBySingularKind[K] {
  if (!ref.startsWith('package:') && !ref.startsWith('custom:'))
    refuse('Route contains a malformed component reference.');
  const match = /^(package|custom):(role|profile|task|team|workflow)\/([a-z0-9][a-z0-9._-]{0,79})$/.exec(ref);

  const componentId = match?.[3];

  if (componentId === undefined || match?.[2] !== kind || catalog.enabled[ref] !== true)
    refuse('Route target is missing, disabled, or has the wrong class.');

  const origin = ref.startsWith('package:') ? 'package' : 'custom';
  const doc = catalog.components[origin][componentSections[kind]];
  const entries = doc.entries;
  const entry = entries[componentId];

  if (entry === undefined) refuse('Selected catalog entry must be a plain object.');

  // SAFETY: the kind segment and enabled switch above pin the entry to its singular kind's mirror.
  return entry as CatalogEntryBySingularKind[K];
}

function assertScoped(entry: CatalogEntryBySingularKind[keyof CatalogEntryBySingularKind], productId: string): void {
  const scope = entry.scope;
  const allowed = 'repository' in scope ? scope.repository === true : scope.product_ids.includes(productId);

  if (!allowed) refuse('Route target is outside the admitted product scope.');
}

function routeTeamSelection(
  route: ExecutionRouteDefinition,
  catalog: ExecutionCatalog,
  productId: string,
  requestedLevel?: ExecutionLevel,
) {
  const teamsByLevel = route.teams_by_level;
  const defaultLevel = route.default_level;

  if (!Object.hasOwn(teamsByLevel, defaultLevel)) refuse('Route default level has no team mapping.');
  const level = requestedLevel ?? defaultLevel;

  if (!Object.hasOwn(teamsByLevel, level)) refuse('Selected route has no team for the requested level.');
  const teamRef = teamsByLevel[level];

  if (teamRef === undefined) refuse('Route contains a malformed component reference.');
  const team = component(catalog, teamRef, 'team');
  assertScoped(team, productId);

  if (team.level !== level) refuse('Selected team class does not match the route level.');

  // After the equality check team.level equals level; team.level carries the
  // narrow ExecutionLevel the resolved route contract requires.
  return { level: team.level, teamRef, team };
}

function assertTeamAllowed(team: CatalogEntryBySingularKind['team'], productId: string, kind: string): void {
  const allowedProjects = team.allowed_projects;
  const allowedKinds = team.allowed_work_kinds;

  if (!Array.isArray(allowedProjects) || (!allowedProjects.includes('*') && !allowedProjects.includes(productId)))
    refuse('Selected team is not allowed for this product.');

  if (!Array.isArray(allowedKinds) || !allowedKinds.includes(kind))
    refuse('Selected team is not allowed for this work kind.');
}

function assertRouteTarget(
  route: ExecutionRouteDefinition,
  routeId: string,
  catalog: ExecutionCatalog,
  productId: string,
  kind: string,
  requestedLevel?: ExecutionLevel,
) {
  if (route.enabled !== true) refuse('Selected execution route is disabled.');
  const workflowRef = route.workflow_ref;
  const workflow = component(catalog, workflowRef, 'workflow');
  assertScoped(workflow, productId);
  const selection = routeTeamSelection(route, catalog, productId, requestedLevel);
  assertTeamAllowed(selection.team, productId, kind);
  assertTeamAssignments(selection.team, workflow, catalog, productId);
  const digest = canonicalJsonDigest({ route_id: routeId, route, level: selection.level, team_ref: selection.teamRef });

  return { level: selection.level, teamRef: selection.teamRef, workflowRef, digest };
}

function assertTeamAssignments(
  team: CatalogEntryBySingularKind['team'],
  workflow: CatalogEntryBySingularKind['workflow'],
  catalog: ExecutionCatalog,
  productId: string,
): void {
  const assignments = team.task_assignments;
  const stages = workflow.stages;

  for (const stage of stages) {
    for (const assignment of stage.assignments) {
      const { task: taskRef, role: roleRef, profile: profileRef } = assignment;
      const binding = assignments[taskRef];

      if (binding === undefined) refuse('Team task binding must be a plain object.');

      if (binding.role !== roleRef || binding.profile !== profileRef)
        refuse('Workflow assignment is outside the selected team contract.');
      assertClassEffect(taskRef, roleRef, profileRef, stage.kind, catalog, productId);
    }
  }
}

type WorkflowStageKindMap = Readonly<Record<WorkflowStageKind, readonly string[]>>;

function assertClassEffect(
  taskRef: QualifiedComponentRef,
  roleRef: QualifiedComponentRef,
  profileRef: QualifiedComponentRef,
  stageKind: WorkflowStageKind,
  catalog: ExecutionCatalog,
  productId: string,
): void {
  const task = component(catalog, taskRef, 'task');
  const role = component(catalog, roleRef, 'role');
  const profile = component(catalog, profileRef, 'profile');
  assertScoped(task, productId);
  assertScoped(role, productId);
  assertScoped(profile, productId);
  const roleClass = role.actor_class;

  const classForStage: WorkflowStageKindMap = {
    research: ['analyst'],
    synthesize: ['analyst'],
    develop: ['source_writer'],
    validate: ['independent_validator'],
    test: ['test_executor'],
    deliver: ['delivery_planner', 'delivery_operator'],
  };

  const allowedClasses = classForStage[stageKind];

  if (!Array.isArray(allowedClasses) || !allowedClasses.includes(String(roleClass)))
    refuse('Workflow role class is incompatible with its stage.');
  const required = task.required_effects;
  const allowed = role.allowed_effects;

  for (const effect of required)
    if (!EFFECTS.has(effect) || !allowed.includes(effect))
      refuse('Workflow role does not allow a required task effect.');
}

function assertMultiProductScope(selections: readonly Selection[], productIds: readonly string[]): void {
  if (selections.length !== productIds.length || selections.length === 0)
    refuse('Routing did not resolve every admitted product.');
  const first = selections[0]!;
  const digest = canonicalJsonDigest(first.route);

  for (const selected of selections)
    if (selected.route_id !== first.route_id || canonicalJsonDigest(selected.route) !== digest)
      refuse('Admitted products resolve to conflicting execution routes.');
}

function resolvedProduct(input: ValidatedRoutingInput, routing: ExecutionRoutingDocument, productId: string) {
  const selection = selectRouteTier(routing, productId, input.canonical_kind, input.requested_route_id);

  const target = assertRouteTarget(
    selection.route,
    selection.route_id,
    input.catalog,
    productId,
    input.canonical_kind,
    input.requested_level,
  );

  return { selection, target };
}

/** Resolve one immutable whole-route target without consulting live configuration or selectors. */
export function resolveExecutionRoute(inputValue: ValidatedRoutingInput): ResolvedExecutionRoute {
  assertRoutingInput(inputValue);
  const knownProducts = catalogProjectIds(inputValue.catalog);
  const validKinds = knownKinds(inputValue.catalog);

  if (!validKinds.has(inputValue.canonical_kind)) refuse('Unknown canonical work kind.');

  for (const productId of inputValue.project_ids)
    if (!knownProducts.has(productId)) refuse('Unknown admitted product.');
  const routing = inputValue.catalog.routing;
  const selected = inputValue.project_ids.map((productId) => resolvedProduct(inputValue, routing, productId));
  assertMultiProductScope(
    selected.map((item) => item.selection),
    inputValue.project_ids,
  );
  const primary = selected[0]!;
  const route = primary.selection.route;

  const result = {
    route_id: primary.selection.route_id,
    tier: primary.selection.tier,
    product_id: inputValue.project_ids[0]!,
    canonical_kind: inputValue.canonical_kind,
    route_digest: primary.target.digest,
    workflow_ref: primary.target.workflowRef,
    teams_by_level: route.teams_by_level,
    level: primary.target.level,
    team_ref: primary.target.teamRef,
    completion_profile: route.completion_profile,
  };

  if (route.delivery_target !== undefined) Object.assign(result, { delivery_target: route.delivery_target });

  const completed: ResolvedExecutionRoute = Object.assign(result, {
    per_product: selected.map(({ selection, target }, index) => ({
      product_id: inputValue.project_ids[index]!,
      canonical_kind: inputValue.canonical_kind,
      rule_tier: selection.tier,
      rule_key: selection.rule_key,
      route_id: selection.route_id,
      route_digest: target.digest,
    })),
  });

  return freezeJsonValue(completed);
}
