import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/canonical-json-core.ts';
import {
  assignRoute,
  invalidRoutingFields,
  restoredRoutingFailures,
  makeInput,
  productPair,
  projectIds,
  routeInput,
  setProjectRoute,
  refreshDigests,
  role,
  route,
  type CatalogInput,
  type FilePin,
} from './helpers/execution-catalog-fixture.ts';
import { parseExecutionCatalog, type CatalogKind } from '../src/config/execution-catalog.ts';
import { resolveExecutionRoute } from '../src/config/execution-routing.ts';
import { deriveWorkflowObligations } from '../src/orchestration/workflow-obligations.ts';
import { sdkCompatibilityManifest } from '../tooling/pack-sdk.ts';
import { standaloneBuildInputInventory } from '../tooling/maintained-source-inventory.ts';

const packageRoot = path.resolve(import.meta.dirname, '..');

function parsed(input?: CatalogInput) {
  if (input) refreshDigests(input);

  return parseExecutionCatalog(input ?? makeInput());
}

test('catalog-t01-parse-all-three-levels', () => {
  const base = routeInput(parsed());

  for (const level of ['compact', 'standard', 'extended'] as const) {
    const input = makeInput();
    input.routing.routes.standard!.default_level = level;
    expect(parsed(input).routing.routes.standard?.default_level).toBe(level);
    let selected: string | undefined;
    expect(() => {
      selected = resolveExecutionRoute({ ...base, requested_level: level }).level;
    }).not.toThrow();
    expect(selected).toBe(level);
  }

  const incomplete = makeInput();
  delete incomplete.routing.routes.standard!.teams_by_level.extended;
  const request = routeInput(parsed(incomplete));
  expect(() => resolveExecutionRoute({ ...request, requested_level: 'extended' })).toThrow(/no team for/u);
  delete incomplete.routing.routes.standard!.teams_by_level.standard;
  expect(() => parsed(incomplete)).toThrow(/default level/);
});

test('catalog-t01-reject-unknown-class-contract-field-when-disabled', () => {
  const input = makeInput();
  input.components.package.roles.entries.developer!.actor_class = 'untrusted';
  input.enabled.enabled['package:role/developer'] = false;
  refreshDigests(input);
  expect(input.enabled.enabled['package:role/developer']).toBe(false);
  expect(() => parseExecutionCatalog(input)).toThrow(/entries\/developer\/actor_class/u);
  const extra = makeInput();
  extra.components.package.tasks.entries['implementation-task']!.unregistered_contract = true;
  extra.enabled.enabled['package:task/implementation-task'] = false;
  refreshDigests(extra);
  expect(extra.enabled.enabled['package:task/implementation-task']).toBe(false);
  expect(() => parseExecutionCatalog(extra)).toThrow(
    /entries\/implementation-task must NOT have additional properties/u,
  );
});

test('catalog-t01-preserve-product-paths-metadata-across-json-clone', () => {
  const input = makeInput();
  const cloned: unknown = JSON.parse(JSON.stringify(input));
  const catalog = parseExecutionCatalog(cloned);
  expect(catalog.project.projects).toEqual(input.project.projects);
  expect(catalog.components.package.roles.meta).toEqual(input.components.package.roles.meta);
  expect(Object.isFrozen(catalog.project)).toBe(true);
  const developer = catalog.components.package.roles.entries.developer;
  expect(isPlainRecord(developer)).toBe(true);
  expect(Object.isFrozen(developer)).toBe(true);
});

test('catalog-t01-refuse-malformed-model-foreign-identity', () => {
  const malformed = makeInput();
  malformed.project.schema = 'VidaProjectConfig/v1';
  expect(() => parsed(malformed)).toThrow(/Project manifest.*\/schema/u);
  const valid = makeInput();
  const project = { ...valid.project, projects: [null] };
  expect(() => parseExecutionCatalog({ ...valid, project })).toThrow(/Project manifest.*\/projects\/0 must be object/u);
  expect(() => parseExecutionCatalog({ ...valid, enabled: null })).toThrow(/auxiliary document/u);
  expect(() => parseExecutionCatalog({ ...valid, enabled: { ...valid.enabled, meta: null } })).toThrow(
    /auxiliary metadata/u,
  );
  expect(() => parseExecutionCatalog({ ...valid, routing: null })).toThrow(/Execution routing.*schema/u);
  const foreign = makeInput();
  foreign.project.catalog_provenance.package.roles.foreign = { file_id: 'package-roles', body_digest: 'f'.repeat(64) };
  foreign.file_digests['.vida/project.yaml'] = canonicalJsonDigest(foreign.project);
  expect(() => parseExecutionCatalog(foreign)).toThrow(/foreign identity/);
  const missingProof = makeInput();
  delete missingProof.project.catalog_provenance.package.roles.developer;
  expect(() => parseExecutionCatalog(missingProof)).toThrow(/entry provenance must/u);
  const stale = makeInput();
  stale.project.catalog_provenance.package.roles.developer!.body_digest = 'b'.repeat(64);
  expect(() => parseExecutionCatalog(stale)).toThrow(/does not bind its component and body/u);
  const unknownBase = makeInput();
  unknownBase.project.catalog_provenance.package.roles.developer!.derived_from = {
    ref: 'custom:role/absent',
    base_body_digest: 'a'.repeat(64),
  };
  expect(() => parseExecutionCatalog(unknownBase)).toThrow(/foreign identity/u);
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
  cyclic.file_digests['.vida/project.yaml'] = canonicalJsonDigest(cyclic.project);
  expect(() => parseExecutionCatalog(cyclic)).not.toThrow();
  cyclic.project.catalog_provenance.custom.roles.second!.derived_from = {
    ref: 'custom:role/first',
    base_body_digest: canonicalJsonDigest(cyclic.components.custom.roles.entries.first),
  };
  cyclic.file_digests['.vida/project.yaml'] = canonicalJsonDigest(cyclic.project);
  expect(() => parseExecutionCatalog(cyclic)).toThrow(/derivation cycle/);
});

test('catalog-t01-pin-all-12-refs-without-aliases', () => {
  const input = makeInput();
  const { package: pkg, custom, enablement, routing } = input.project.catalog_components;
  const pins = [...Object.values(pkg), ...Object.values(custom), enablement, routing];
  expect(pins).toHaveLength(12);
  expect(new Set(pins.map((pin) => pin.path)).size).toBe(12);
  expect(new Set(pins.map((pin) => pin.file_id)).size).toBe(12);

  for (const pin of pins) expect(input.file_digests[pin.path]).toBe(pin.sha256);
  expect(parseExecutionCatalog(input).components.custom.roles.entries).toEqual({});
  const alias = makeInput();
  alias.components.custom.roles.meta.file_id = alias.components.package.roles.meta.file_id;
  expect(() => parsed(alias)).toThrow(/file aliases/u);
  const swapped = makeInput();
  swapped.components.custom.roles.kind = 'tasks';
  expect(() => parsed(swapped)).toThrow(/manifest slot/u);
  const mismatched = makeInput();
  mismatched.project.catalog_components.routing.file_id = 'wrong-file';
  expect(() => parseExecutionCatalog(mismatched)).toThrow(/auxiliary file pin/u);
});

test('catalog-t01-reject-qualified-namespace-duplicates-shadowing', () => {
  const input = makeInput();
  input.components.custom.roles.entries.developer = role();
  expect(() => parsed(input)).toThrow(/Duplicate or shadowing/);
});

test('catalog-t01-bind-file-identity-revision-timestamps-to-digest', () => {
  const input = makeInput();
  const yaml = parseExecutionCatalog({ ...input, routing: JSON.stringify(input.routing) });
  expect(yaml.input_digest).toBe(parseExecutionCatalog(input).input_digest);
  const source = makeInput();
  source.components.package.roles.meta.source!.source_id = 'other-source';
  expect(() => parsed(source)).toThrow(/provenance source/u);
  delete source.components.package.roles.meta.source;
  expect(() => parsed(source)).toThrow(/package roles component.*\/meta.*required property 'source'/u);
  const custom = makeInput();
  custom.components.custom.roles.meta.source = input.components.package.roles.meta.source!;
  expect(() => parsed(custom)).toThrow(/custom roles component.*\/meta/u);
  const drift = makeInput();
  drift.file_digests['.vida/project.yaml'] = 'broken';
  expect(() => parseExecutionCatalog(drift)).toThrow(/digest is malformed/u);
  drift.file_digests['.vida/project.yaml'] = 'b'.repeat(64);
  expect(() => parseExecutionCatalog(drift)).toThrow(/digest does not bind exact document/u);
  input.components.package.roles.meta.revision += 1;
  expect(() => parseExecutionCatalog(input)).toThrow(/digest|pin/);
  const invalidDate = makeInput();
  invalidDate.components.package.roles.meta.created_at = '2026-99-90T00:00:00Z';
  expect(() => parsed(invalidDate)).toThrow(/timestamps/);
  const invalidRoutingDate = makeInput();
  invalidRoutingDate.routing.meta.updated_at = '2026-99-90T00:00:00Z';
  expect(() => parsed(invalidRoutingDate)).toThrow(/Routing metadata timestamps/u);
  expect(parsed().components.package.roles.meta.revision).toBe(1);
});

test('catalog-t01-strict-manifest-rejects-missing-extra-duplicate-refs', () => {
  const repeated = makeInput();
  repeated.project.projects.push(structuredClone(repeated.project.projects[0]!));
  expect(() => parsed(repeated)).toThrow(/product identities must be unique/u);
  const extraSwitch = makeInput();
  extraSwitch.enabled.enabled['custom:role/absent'] = false;
  expect(() => parsed(extraSwitch)).toThrow(/exactly one switch/u);
  delete extraSwitch.enabled.enabled['package:role/developer'];
  const pin = extraSwitch.project.catalog_components.enablement;
  pin.sha256 = canonicalJsonDigest(extraSwitch.enabled);
  extraSwitch.file_digests[pin.path] = pin.sha256;
  extraSwitch.file_digests['.vida/project.yaml'] = canonicalJsonDigest(extraSwitch.project);
  expect(() => parseExecutionCatalog(extraSwitch)).toThrow(/exactly one switch/u);
  const foreignKind = makeInput();
  foreignKind.routing.global.by_kind = { unknown: 'standard' };
  expect(() => parsed(foreignKind)).toThrow(/unknown work kind/u);
  const foreignProduct = makeInput();
  setProjectRoute(foreignProduct, 'absent', { default_route: 'standard' });
  expect(() => parsed(foreignProduct)).toThrow(/unknown product/u);
  const missing = makeInput();
  const missingPins: Partial<Record<CatalogKind, FilePin>> = missing.project.catalog_components.custom;
  delete missingPins.roles;
  expect(() => parseExecutionCatalog(missing)).toThrow(
    "/catalog_components/custom must have required property 'roles'",
  );
  const extra = makeInput();
  extra.file_digests['.vida/extra.yaml'] = 'b'.repeat(64);
  expect(() => parseExecutionCatalog(extra)).toThrow('Catalog file digests must contain exactly its declared keys.');
  const duplicate = makeInput();
  duplicate.project.catalog_components.custom.roles.path = duplicate.project.catalog_components.package.roles.path;
  expect(() => parsed(duplicate)).toThrow('Catalog component pin does not bind its canonical file identity and bytes.');
  const unknownField = makeInput();

  // The unregistered field is not a modelled member; Reflect.set injects it the way the intent/team cases below
  // inject their unmodelled fields.
  if (!Reflect.set(unknownField.routing, 'unregistered', true))
    throw new TypeError('Could not set unregistered routing field.');

  expect(() => parsed(unknownField)).toThrow(/strict schema/);
  const missingRoute = makeInput();
  missingRoute.routing.global.default_route = 'absent';
  expect(() => parsed(missingRoute)).toThrow(/route target/);
  const foreignComponent = makeInput();
  foreignComponent.routing.routes.standard!.workflow_ref = 'package:workflow/absent';
  expect(() => parsed(foreignComponent)).toThrow(/qualified reference/);
});

test('catalog-t01-resolve-all-five-route-tiers', () => {
  const expected: readonly (readonly [string, string])[] = [
    ['explicit', 'explicit'],
    ['product_kind', 'product-kind'],
    ['product_default', 'product-default'],
    ['global_kind', 'global-kind'],
    ['global_default', 'global-default'],
  ];

  const productId = projectIds(makeInput().project)[0]!;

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

    const routingInput = routeInput(catalog, productId);

    if (tier === 'explicit') Object.assign(routingInput, { requested_route_id: routeId });

    const result = resolveExecutionRoute(routingInput);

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
  const explicit = routeInput(structuredClone(parsed()));

  for (const requested_route_id of ['absent', 'constructor'])
    expect(() => resolveExecutionRoute({ ...explicit, requested_route_id })).toThrow(/Requested route does not exist/u);
  const named = makeInput();
  assignRoute(named, 'constructor');
  const request = { ...routeInput(parsed(named)), requested_route_id: 'constructor' };
  expect(resolveExecutionRoute(request).route_id).toBe('constructor');
  const disabled = makeInput();
  disabled.enabled.enabled['package:team/standard-team'] = false;
  expect(() => resolveExecutionRoute(routeInput(parsed(disabled)))).toThrow(/Route target is missing, disabled/u);
  disabled.enabled.enabled['package:team/standard-team'] = true;
  disabled.routing.routes.standard!.enabled = false;
  expect(() => resolveExecutionRoute(routeInput(parsed(disabled)))).toThrow(/execution route is disabled/u);
  const missing = makeInput();
  missing.routing.global.default_route = 'absent';
  expect(() => resolveExecutionRoute(routeInput(parsed(missing)))).toThrow(/does not exist/);
});

test('catalog-t01-resolve-route-as-whole-without-field-merge', () => {
  const input = makeInput();
  assignRoute(input, 'standard', { ...route(), completion_profile: 'deployment', delivery_target: 'staging' });
  expect(resolveExecutionRoute(routeInput(parsed(input))).delivery_target).toBe('staging');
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
  const [first, second] = productPair(input);
  setProjectRoute(input, second, { default_route: 'standard' });
  const resolve = () => resolveExecutionRoute({ ...routeInput(parsed(input), first), project_ids: [first, second] });
  const shared = resolve();
  expect(shared.per_product.map((row) => row.rule_tier)).toEqual(['global_default', 'product_default']);
  expect(shared.per_product.map((row) => row.route_digest)).toEqual([shared.route_digest, shared.route_digest]);
  const team = input.components.package.teams.entries['standard-team']!;
  team.allowed_projects = [first];
  expect(resolve).toThrow(/not allowed for this product/u);
  const ids = [first, second];
  Object.defineProperty(ids, 'map', { value: <T>(fn: (id: string) => T) => [fn(first), fn(first)] });
  expect(() => resolveExecutionRoute({ ...routeInput(parsed(input)), project_ids: ids })).toThrow(/not allowed/u);
  team.allowed_projects = ['*'];
  assignRoute(input, 'alternate');
  setProjectRoute(input, second, { default_route: 'alternate' });
  expect(resolve).toThrow(/conflicting/u);
  const custom = makeInput();
  custom.components.custom.teams.entries.local = structuredClone(team);
  custom.routing.routes.standard!.teams_by_level.standard = 'custom:team/local';
  expect(resolveExecutionRoute(routeInput(parsed(custom))).team_ref).toBe('custom:team/local');
});

test('catalog-t01-enforce-scope-and-class-checks', () => {
  const foreign = makeInput();
  foreign.components.package.roles.entries.developer!.scope = { product_ids: ['absent'] };
  expect(() => parsed(foreign)).toThrow(/scope names an unknown product/u);
  const outOfScope = makeInput();
  const [first, second] = productPair(outOfScope);
  const team = outOfScope.components.package.teams.entries['standard-team']!;

  for (const scope of [
    { product_ids: [] },
    { product_ids: [first, first] },
    { repository: true, product_ids: [first] },
  ]) {
    team.scope = scope;
    expect(() => parsed(outOfScope)).toThrow(/strict schema/u);
  }

  team.scope = { repository: true };
  const select = () => resolveExecutionRoute(routeInput(parsed(outOfScope), first));
  team.allowed_projects = [second];
  expect(select).toThrow(/not allowed for this product/u);
  team.allowed_projects = [first];
  team.allowed_work_kinds = ['other'];
  expect(select).toThrow(/not allowed for this work kind/u);
  team.allowed_work_kinds = ['task'];
  team.level = 'compact';
  expect(select).toThrow(/does not match the route level/u);
  team.level = 'standard';
  team.scope = { product_ids: [second] };
  expect(select).toThrow(/scope/);
  const badClass = makeInput();
  badClass.components.package.roles.entries.developer!.actor_class = 'analyst';
  expect(() => resolveExecutionRoute(routeInput(parsed(badClass)))).toThrow(/class/);

  const restricted = makeInput();
  const { profiles, roles, tasks } = restricted.components.package;
  const developer = roles.entries.developer!;
  const task = tasks.entries['implementation-task']!;
  const resolve = () => resolveExecutionRoute(routeInput(parsed(restricted)));

  developer.prohibited_effects = ['delivery_execute'];
  expect(resolve().route_id).toBe('standard');
  developer.prohibited_effects = ['source_write'];
  expect(resolve).toThrow(/required task effect/);
  developer.prohibited_effects = ['test_execute'];
  task.required_effects = ['source_write', 'test_execute'];
  expect(resolve).toThrow(/required task effect/);

  profiles.entries['standard-profile']!.mutation_scope = 'none';
  task.required_effects = ['read', 'source_write'];
  expect(resolve).toThrow(/mutation scope/);
  task.required_effects = ['read'];
  expect(resolve().route_id).toBe('standard');
});

test('catalog-t01-keep-resolved-route-level-team-digest-stable-on-restart', () => {
  const first = parsed();

  for (const [input, reason] of restoredRoutingFailures(first))
    expect(() => resolveExecutionRoute(input)).toThrow(reason);

  const secondInput: unknown = JSON.parse(JSON.stringify(makeInput()));
  const second = parseExecutionCatalog(secondInput);
  const a = resolveExecutionRoute(routeInput(first));
  const b = resolveExecutionRoute(routeInput(second));
  expect([a.route_id, a.level, a.team_ref]).toEqual(['standard', 'standard', 'package:team/standard-team']);
  expect(a.route_digest).toMatch(/^[a-f0-9]{64}$/u);
  expect([a.route_id, a.level, a.team_ref, a.route_digest]).toEqual([b.route_id, b.level, b.team_ref, b.route_digest]);
});

test('catalog-t01-preserve-obligations-across-intent-labels-flags', () => {
  const input = routeInput(parsed());
  const first = resolveExecutionRoute({ ...input, intent: 'implementation_new', labels: ['a'], risk_flags: [] });

  const second = resolveExecutionRoute({
    ...input,
    intent: 'implementation_change',
    labels: ['b'],
    risk_flags: ['security'],
  });

  expect(first).toEqual(second);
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

  for (const [field, value, reason] of invalidRoutingFields) {
    const input = routeInput(catalog);
    expect(Reflect.set(input, field, value)).toBe(true);
    expect(() => resolveExecutionRoute(input)).toThrow(reason);
  }
});

test('catalog-t01-bind-five-schemas-in-sdk-standalone-and-package', () => {
  const names = [
    'execution-catalog-component.schema.json',
    'execution-catalog-enablement.schema.json',
    'execution-routing.schema.json',
    'project-configuration.schema.json',
    'test-plan.v1.schema.json',
  ];

  const sourcePackageValue: unknown = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

  if (!isPlainRecord(sourcePackageValue) || !Array.isArray(sourcePackageValue.files))
    throw new TypeError('Agent package manifest must contain a file list.');

  const sourcePackageFiles = sourcePackageValue.files;
  const sdk = sdkCompatibilityManifest({ root: packageRoot }).value;
  const standalone = standaloneBuildInputInventory(packageRoot);

  for (const name of names) {
    expect(sourcePackageFiles.filter((entry) => entry === `schemas/${name}`)).toHaveLength(1);
    expect(sourcePackageFiles.filter((entry) => entry === `dist/schemas/${name}`)).toHaveLength(1);
    expect(sdk.files.filter((entry) => entry === `schemas/${name}`)).toHaveLength(1);
    expect(sdk.files.filter((entry) => entry === `dist/schemas/${name}`)).toHaveLength(1);
    expect(standalone.filter((entry) => entry === `schemas/${name}`)).toHaveLength(1);
    expect(readFileSync(path.join(packageRoot, 'schemas', name), 'utf8')).toContain('"$schema"');
  }
});
