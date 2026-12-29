import { z } from 'zod';
import { parse, parseExpression } from '@babel/parser';
import { getBindingIdentifiers, isReferenced, isTSType, traverse, type Node } from '@babel/types';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { typescriptSyntaxPlugins } from './babel-syntax.js';
import { staticMemberName, testRegistrationSites } from './test-function-audit.js';
import { architecture } from './task-architecture.js';
import { requireTaskPair } from './task-pair.pure.js';
import type { StagedGitSnapshotContext } from './staged-git-snapshot.js';
import { validateReleaseSourceJUnit } from './windows-push-profile.js';
import { hostSuite, taskShardReports, taskShardJobs, validateTaskShards } from './task-shards.js';
import { junitOutcome, observeJUnitCases } from './mutation-evidence.js';
import { junitTitle } from './coverage-test-cases.js';
import { isRunnableMutationPartition, mutationPartitions, mutationPartitionSources } from './mutation-partitions.js';
import { isBigIntValue } from '../src/contracts/predicate-primitives.js';
import { sha256Hex } from '../src/contracts/check-primitives.js';

const ignored = new Set([
  'start',
  'end',
  'loc',
  'extra',
  'comments',
  'leadingComments',
  'innerComments',
  'trailingComments',
  'errors',
]);

function fingerprint(value: Node | readonly (Node | undefined)[]) {
  return JSON.stringify(value, <T>(key: string, item: T): T | string | undefined =>
    isBigIntValue(item) ? item.toString() : ignored.has(key) ? undefined : item,
  );
}

/** node:test disables a case through its options object instead of a modifier. */
function disabledOptions(args: readonly Node[]) {
  return args.some(
    (argument) =>
      argument.type === 'ObjectExpression' &&
      argument.properties.some(
        (property) =>
          property.type === 'ObjectProperty' &&
          property.key.type === 'Identifier' &&
          ['skip', 'todo', 'only'].includes(property.key.name) &&
          !(property.value.type === 'BooleanLiteral' && !property.value.value),
      ),
  );
}

function disabledCall(call: Node): boolean {
  if (call.type !== 'CallExpression') return false;

  if (disabledOptions(call.arguments)) return true;
  const target = call.callee;

  if (target.type === 'CallExpression') return disabledCall(target);

  if (target.type !== 'MemberExpression') return false;

  const modifier =
    target.property.type === 'Identifier'
      ? target.property.name
      : target.property.type === 'StringLiteral'
        ? target.property.value
        : '';

  if (['skip', 'todo', 'failing', 'only'].includes(modifier)) return true;
  const condition = call.arguments[0];

  if (['if', 'skipIf', 'todoIf'].includes(modifier))
    return condition?.type !== 'BooleanLiteral' || condition.value !== (modifier === 'if');

  return (
    disabledCall(target.object) ||
    (target.object.type === 'MemberExpression' &&
      target.object.property.type === 'Identifier' &&
      ['skip', 'todo', 'only', 'failing'].includes(target.object.property.name))
  );
}

const testLimits = { lines: 500, bytes: 32768, caseLines: 100, registrations: 20 };

function testSize(file: string, text: string) {
  const sites = testRegistrationSites(text, file);
  const lines = (source: string) => source.trimEnd().split(/\r?\n/u).length;
  const caseLines = sites.reduce((max, site) => Math.max(max, lines(text.slice(site.start, site.end))), 0);
  const size = { lines: lines(text), bytes: Buffer.byteLength(text), caseLines, registrations: sites.length };

  const values = new Map(Object.entries(size));

  const over = Object.entries(testLimits).flatMap(([key, limit]) => {
    const actual = values.get(key) ?? 0;

    return actual > limit ? [key + ' ' + actual + '/' + limit] : [];
  });

  return { sites, size: { ...size, over } };
}

/** Touching a suite that is over a limit must shrink it: no exceeded measure grows and one decreases. */
function requireSize(file: string, text: string, previous: string) {
  const { size: result, sites } = testSize(file, text);
  const baseline = previous ? testSize(file, previous) : undefined;
  const prior = new Map(baseline ? Object.entries(baseline.size) : []);
  const current = new Map(Object.entries(result));

  const changes = Object.entries(testLimits).map(
    ([key, limit]) => Math.max(limit, Number(current.get(key))) - Math.max(limit, Number(prior.get(key) ?? 0)),
  );

  const shrunk = changes.every((change) => change <= 0) && changes.some((change) => change < 0);

  if (result.over.length && !shrunk)
    throw new Error('Split or shrink the test suite: ' + file + ' (' + result.over.join(', ') + ')');

  return { size: result, sites, priorSites: baseline?.sites ?? [] };
}

function registrationModifier(node: Node) {
  if (node.type !== 'CallExpression' || node.callee.type !== 'CallExpression') return;
  const factory = node.callee.callee;

  return staticMemberName(factory);
}

function permitsConditionalSkip(modifier: string | null | undefined) {
  return modifier === 'skipIf' || modifier === 'if';
}

function conditionalRegistration(node: Node) {
  return permitsConditionalSkip(registrationModifier(node)) && disabledCall(node);
}

type Registration = {
  line: number;
  column: number;
  title: string;
  literal?: string;
  platform?: string | undefined;
  matrix: string[] | undefined;
  conditional: boolean;
  activeHostGuard?: boolean;
  identity: string;
  fingerprint: string;
};

function registrationInput(input: Node | undefined, ancestors: readonly Node[]) {
  if (input?.type !== 'Identifier') return input;

  for (const scope of ancestors) {
    if (scope.type !== 'BlockStatement' && scope.type !== 'Program') continue;

    for (const statement of scope.body) {
      if (statement.type !== 'VariableDeclaration' || statement.kind !== 'const') continue;

      const binding = statement.declarations.find(
        (entry) => entry.id.type === 'Identifier' && entry.id.name === input.name,
      );

      if (binding) return binding.init ?? input;
    }
  }

  return input;
}

function guardInputs(node: Node, ancestors: readonly Node[]) {
  // Set iteration visits newly discovered const initializers once, including cyclic references.
  const inputs = new Set([node]);

  for (const input of inputs) {
    traverse(input, (ref, parents) => {
      if (ref.type !== 'Identifier' || parents.some(({ node }) => isTSType(node))) return;
      const parent = parents.at(-1)?.node;

      if (parent && !isReferenced(ref, parent, parents.at(-2)?.node)) return;

      const binding = registrationInput(ref, ancestors);

      if (binding && binding !== ref) inputs.add(binding);
    });
  }

  return [...inputs];
}

function registrationFactories(call: Node, ancestors: readonly Node[]) {
  if (call.type !== 'CallExpression') return [];
  const name = staticMemberName(call.callee);

  if (!name || !['each', 'if', 'skipIf', 'todoIf'].includes(name)) return [];

  return name === 'each'
    ? call.arguments.map((argument) => registrationInput(argument, ancestors))
    : call.arguments.flatMap((argument) => guardInputs(argument, ancestors));
}

// A leading capability guard silently passes on unsupported hosts. Bind its
// registration to the same predicate and matrix as an explicit Bun skipIf.
function leadingGuard(node: Extract<Node, { type: 'CallExpression' }>) {
  const body = node.arguments[1];

  if (
    (body?.type !== 'ArrowFunctionExpression' && body?.type !== 'FunctionExpression') ||
    body.body.type !== 'BlockStatement'
  )
    return;
  const first = body.body.body[0];

  if (
    first?.type !== 'IfStatement' ||
    first.alternate ||
    first.consequent.type !== 'ReturnStatement' ||
    first.consequent.argument
  )
    return;
  const condition = first.test;

  if (condition.type !== 'UnaryExpression' || condition.operator !== '!') return;
  const predicate = condition.argument;

  if (predicate.type !== 'CallExpression' || predicate.arguments.length || predicate.callee.type !== 'Identifier')
    return;

  return predicate.callee.name;
}

function guardedCallee(node: Extract<Node, { type: 'CallExpression' }>) {
  const predicate = leadingGuard(node);

  if (!predicate) return;
  const factory = node.callee;

  const each =
    factory.type === 'CallExpression' &&
    factory.callee.type === 'MemberExpression' &&
    staticMemberName(factory.callee) === 'each'
      ? factory.callee
      : undefined;

  const target = each?.object ?? factory;

  if (target.type !== 'Identifier' || !['test', 'it'].includes(target.name)) return;
  const guarded = parseExpression(target.name + '.skipIf(!' + predicate + '())');

  if (each && factory.type === 'CallExpression') return { ...factory, callee: { ...each, object: guarded } };

  return guarded;
}

// Only a directly guarded, statically enumerable table can prove a skipped registration.
function conditionalRows(factory: Node, title: Node | undefined) {
  if (
    factory.type !== 'CallExpression' ||
    factory.callee.type !== 'MemberExpression' ||
    staticMemberName(factory.callee) !== 'each'
  )
    return;
  const guard = factory.callee.object;

  if (
    guard.type !== 'CallExpression' ||
    !permitsConditionalSkip(staticMemberName(guard.callee)) ||
    !disabledCall(guard)
  )
    return;
  const input = factory.arguments[0];
  const rows = input?.type === 'TSAsExpression' ? input.expression : input;

  if (
    rows?.type !== 'ArrayExpression' ||
    !rows.elements.length ||
    factory.arguments.length !== 1 ||
    title?.type !== 'StringLiteral' ||
    !/^[^%]*%s[^%]*$/u.test(title.value)
  )
    return;
  const names: string[] = [];

  for (const row of rows.elements) {
    if (row?.type !== 'StringLiteral' && row?.type !== 'NumericLiteral') return;
    names.push(title.value.replace('%s', () => String(row.value)));
  }

  return names;
}

// Only a top-level Bun test with an explicit process.platform comparison can be regrouped.
function platformGuard(factory: Node | undefined) {
  if (factory?.type !== 'CallExpression' || factory.arguments.length !== 1) return;

  const {
    callee,
    arguments: [condition],
  } = factory;

  if (
    callee.type !== 'MemberExpression' ||
    callee.computed ||
    staticMemberName(callee) !== 'skipIf' ||
    callee.object.type !== 'Identifier' ||
    callee.object.name !== 'test' ||
    condition?.type !== 'BinaryExpression' ||
    !['===', '!=='].includes(condition.operator) ||
    condition.right.type !== 'StringLiteral'
  )
    return;
  const target = condition.left;

  if (
    target.type === 'MemberExpression' &&
    !target.computed &&
    staticMemberName(target) === 'platform' &&
    target.object.type === 'Identifier' &&
    target.object.name === 'process'
  )
    return fingerprint(factory);
}

// Recognize only explicit environment and platform switches. Unknown conditions still require proof.
function runtimeValue(node: Node, env: NodeJS.ProcessEnv) {
  if (node.type !== 'MemberExpression') return;
  const key = staticMemberName(node);

  if (!key) return;
  const owner = node.object;

  if (owner.type === 'Identifier' && owner.name === 'process' && key === 'platform') return { value: process.platform };

  if (
    owner.type === 'MemberExpression' &&
    staticMemberName(owner) === 'env' &&
    owner.object.type === 'Identifier' &&
    owner.object.name === 'process'
  )
    return { value: env[key] };
}

function runtimeCondition(
  node: Node,
  ancestors: readonly Node[],
  env: NodeJS.ProcessEnv,
  depth = 0,
): boolean | undefined {
  if (depth > 12) return;
  const resolve = (child: Node) => runtimeCondition(child, ancestors, env, depth + 1);
  const bound = registrationInput(node, ancestors);

  if (bound && bound !== node) return resolve(bound);

  if (node.type === 'LogicalExpression') {
    const left = resolve(node.left);
    const right = resolve(node.right);

    if (left === undefined || right === undefined || node.operator === '??') return;

    return node.operator === '&&' ? left && right : left || right;
  }

  if (node.type === 'UnaryExpression' && node.operator === '!') {
    const value = resolve(node.argument);

    return value === undefined ? undefined : !value;
  }

  if (node.type !== 'BinaryExpression') {
    const runtime = runtimeValue(node, env);

    return runtime && Boolean(runtime.value);
  }

  return runtimeComparison(node, env);
}

function runtimeComparison(node: Extract<Node, { type: 'BinaryExpression' }>, env: NodeJS.ProcessEnv) {
  const runtime = runtimeValue(node.left, env);

  if (!runtime || !['===', '!=='].includes(node.operator)) return;
  const right = node.right;
  let expected;

  if (right.type === 'StringLiteral') expected = right.value;
  else if (
    right.type === 'MemberExpression' &&
    right.object.type === 'MetaProperty' &&
    staticMemberName(right) === 'path'
  )
    expected = env.VIDA_ISOLATED_TEST_FILE;
  else if (right.type !== 'Identifier' || right.name !== 'undefined') return;

  return (runtime.value === expected) === (node.operator === '===');
}

function inactiveRegistration(ancestors: readonly Node[], env: NodeJS.ProcessEnv) {
  const index = ancestors.findIndex((entry) => entry.type === 'IfStatement');
  const branch = ancestors[index];

  if (branch?.type !== 'IfStatement') return false;
  const active = runtimeCondition(branch.test, ancestors, env);

  return active !== undefined && active !== (branch.consequent === ancestors[index - 1]);
}

function platformParameters(fn: Node | undefined) {
  if (fn?.type !== 'ArrowFunctionExpression' || fn.async || ![3, 4].includes(fn.params.length)) return;
  const names = fn.params.flatMap((param) => (param.type === 'Identifier' ? [param.name] : []));

  if (new Set(names).size !== fn.params.length || names.includes('test') || names.includes('process')) return;

  if (fn.body.type === 'CallExpression' && fn.body.arguments.length === 3) return { names, body: fn.body };
}

function matrixFactory(body: Extract<Node, { type: 'CallExpression' }>, names: string[]) {
  const [title, callback, timeout] = body.arguments;
  const factory = body.callee;

  if (
    factory.type !== 'CallExpression' ||
    factory.callee.type !== 'MemberExpression' ||
    factory.callee.computed ||
    !platformGuard(factory.callee.object) ||
    factory.arguments.length !== 1
  )
    return;
  const args = [title, callback, factory.arguments[0], timeout];

  if (args.every((arg, i) => arg?.type === 'Identifier' && arg.name === names[i])) return factory;
}

// Accept only a top-level, unmodified forwarding of Bun's platform guard and arguments.
function forwardedPlatform(
  call: Extract<Node, { type: 'CallExpression' }>,
  program: Extract<Node, { type: 'Program' }>,
) {
  if (call.callee.type !== 'Identifier' || ![2, 3].includes(call.arguments.length)) return;
  const params = platformParameters(registrationInput(call.callee, [program]));

  if (!params || call.arguments.some((arg) => arg.type === 'SpreadElement')) return;

  if (params.names.length === 3) {
    const { callee, arguments: args } = params.body;

    if (platformGuard(callee) && args.every((arg, i) => arg.type === 'Identifier' && arg.name === params.names[i]))
      return callee;

    return;
  }

  const factory = matrixFactory(params.body, params.names);
  const rows = call.arguments[2];

  if (!factory || !rows) return;
  const bound = { ...factory, arguments: [rows] };

  if (conditionalRows(bound, call.arguments[0])) return bound;
}

function activeHostGuard(file: string, factory: Node) {
  if (file !== hostSuite || process.platform !== 'linux' || factory.type !== 'CallExpression') return false;
  const [condition] = factory.arguments;

  return (
    !!platformGuard(factory) &&
    condition?.type === 'BinaryExpression' &&
    condition.operator === '===' &&
    condition.right.type === 'StringLiteral' &&
    condition.right.value === 'win32'
  );
}

function inspectSuite(
  file: string,
  text: string,
  registrationsInSource = testRegistrationSites(text, file),
  env?: NodeJS.ProcessEnv,
) {
  const ast = parse(text, { sourceType: 'unambiguous', plugins: typescriptSyntaxPlugins(file) });

  const directBun =
    ast.program.body.some(
      (statement) =>
        statement.type === 'ImportDeclaration' &&
        statement.source.value === 'bun:test' &&
        statement.importKind !== 'type' &&
        statement.specifiers.some(
          (spec) =>
            spec.type === 'ImportSpecifier' &&
            spec.importKind !== 'type' &&
            spec.local.name === 'test' &&
            spec.imported.type === 'Identifier' &&
            spec.imported.name === 'test',
        ),
    ) && !ast.program.body.some((statement) => Object.hasOwn(getBindingIdentifiers(statement), 'process'));

  const sites = new Map(registrationsInSource.map((site) => [site.start, site]));
  const registrations: Registration[] = [];
  const bodies = new Map<string, number>();
  const disabled = new Map<string, number>();
  const hidden = new Set<string>();
  let empty = 0;
  let inactive = 0;
  traverse(ast, (node, parents) => {
    if (node.type !== 'CallExpression' || node.start == null) return;
    const site = sites.get(node.start);

    if (!site || node.end !== site.end) return;
    const guarded = guardedCallee(node);

    const forwarded =
      directBun && parents.at(-2)?.node.type === 'Program' && parents.at(-1)?.node.type === 'ExpressionStatement'
        ? forwardedPlatform(node, ast.program)
        : undefined;

    const callee = guarded ?? forwarded ?? node.callee;
    const ancestors = parents.map((parent) => parent.node).reverse();

    if (env && inactiveRegistration(ancestors, env)) {
      inactive++;

      return;
    }

    const scopes = ancestors.flatMap((parent) => (parent.type === 'CallExpression' ? [parent.arguments[0]] : []));

    const expansion = ancestors.flatMap((parent) => {
      if (parent.type === 'ForOfStatement' || parent.type === 'ForInStatement')
        return [registrationInput(parent.right, ancestors)];

      return parent.type === 'CallExpression' ? registrationFactories(parent.callee, ancestors) : [];
    });

    const title = node.arguments[0];
    const alias = site.conditionalAlias ? registrationInput(callee, [ast.program]) : undefined;
    const disabledAlias = alias?.type === 'CallExpression' ? disabledCall(alias) : site.conditionalAlias;

    const identity = fingerprint([
      ...scopes.filter((scope) => scope?.type === 'StringLiteral' || scope?.type === 'TemplateLiteral'),
      ...expansion,
      callee.type === 'Identifier' ? alias : callee,
      ...(alias?.type === 'ConditionalExpression' ? guardInputs(alias.test, [ast.program]) : []),
      ...(alias?.type === 'CallExpression' ? registrationFactories(alias, [ast.program]) : []),
      ...registrationFactories(callee, ancestors),
      registrationInput(title, ancestors),
    ]);

    const matrix = conditionalRows(forwarded ?? node.callee, title);

    const direct =
      directBun &&
      !leadingGuard(node) &&
      ancestors[0]?.type === 'ExpressionStatement' &&
      ancestors[1]?.type === 'Program' &&
      node.arguments.length === 2 &&
      (node.arguments[1]?.type === 'ArrowFunctionExpression' || node.arguments[1]?.type === 'FunctionExpression');

    const factory =
      matrix && callee.type === 'CallExpression' && callee.callee.type === 'MemberExpression'
        ? callee.callee.object
        : (alias ?? callee);

    registrations.push({
      matrix,
      platform: direct ? platformGuard(factory) : undefined,
      activeHostGuard:
        directBun &&
        ancestors[1]?.type === 'Program' &&
        ancestors[0]?.type === 'ExpressionStatement' &&
        activeHostGuard(file, node.callee),
      line: site.line,
      column: site.column,
      title: text.slice(site.title_start, site.title_end),
      ...(title?.type === 'StringLiteral' &&
        !matrix &&
        registrationModifier(node) !== 'each' && { literal: title.value }),
      conditional:
        (disabledAlias &&
          (alias?.type !== 'CallExpression' || permitsConditionalSkip(staticMemberName(alias.callee)))) ||
        !!forwarded ||
        conditionalRegistration(node) ||
        ancestors.some(conditionalRegistration),
      identity,
      fingerprint: fingerprint(node),
    });

    if (guarded) hidden.add(identity);

    if (
      guarded ||
      forwarded ||
      disabledAlias ||
      disabledCall(node) ||
      parents.some((parent) => disabledCall(parent.node))
    )
      disabled.set(identity, (disabled.get(identity) ?? 0) + 1);

    const callback = node.arguments
      .slice(1)
      .find((argument) => argument.type === 'ArrowFunctionExpression' || argument.type === 'FunctionExpression');

    if (callback) {
      if (callback.body.type === 'BlockStatement' && !callback.body.body.length) empty++;

      const key = fingerprint([...scopes, callee, callback]);
      bodies.set(key, (bodies.get(key) ?? 0) + 1);
    }

    node.arguments.shift();
  });

  return {
    signature: fingerprint(ast.program),
    bodies,
    disabled,
    hidden,
    empty,
    inactive,
    count: sites.size,
    registrations,
  };
}

function registrationCounts(keys: Iterable<string>) {
  const counts = new Map<string, number>();

  for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);

  return counts;
}

function removedRegistrations(prior: Registration[], current: Registration[]): Registration[] {
  const before = registrationCounts(prior.map(({ identity }) => identity));
  const after = registrationCounts(current.map(({ identity }) => identity));

  const key = (item: Registration) =>
    (before.get(item.identity) ?? 0) > 1 || (after.get(item.identity) ?? 0) > 1
      ? JSON.stringify([item.identity, item.fingerprint])
      : item.identity;

  const retained = registrationCounts(current.map(key));

  return prior.filter((item) => {
    const identity = key(item);
    const count = retained.get(identity) ?? 0;

    if (!count) return true;

    retained.set(identity, count - 1);

    return false;
  });
}

function equivalentPlatformRows(
  file: string,
  prior: ReturnType<typeof inspectSuite>,
  current: ReturnType<typeof inspectSuite>,
  declarations: z.infer<typeof proofDeclaration>,
) {
  const before = prior.registrations;
  const after = current.registrations;
  const removed = removedRegistrations(before, after);
  const added = removedRegistrations(after, before);

  if (!added.length || added.length >= removed.length) return false;
  const grouped = registrationCounts(added.map((entry) => entry.identity));

  for (const [identity, count] of current.disabled)
    if (count > (prior.disabled.get(identity) ?? 0) + (grouped.get(identity) ?? 0)) return false;

  const names = new Map<string, string>();

  for (const entry of removed) {
    const { literal, platform } = entry;

    if (!literal || !platform || names.has(literal)) return false;
    const key = registrationLocation(file, entry);

    if (
      !declarations.some(
        (d) =>
          'replaces' in d &&
          d.test === file &&
          d.case === literal &&
          registrationLocation(d.replaces.test, d.replaces) === key,
      )
    )
      return false;
    names.set(literal, platform);
  }

  for (const { matrix, platform } of added) {
    if (!platform || !matrix || matrix.length < 2) return false;

    for (const name of matrix) {
      if (names.get(name) !== platform) return false;
      names.delete(name);
    }
  }

  return names.size === 0;
}

function sourceLinks(sources: Set<string>, links: (file: string) => string[]) {
  const missing = new Set(sources);

  function check(test: string, only?: string) {
    if (!sources.size) return;
    let related = false;
    const queue = new Set([test]);

    for (const file of queue) {
      if (sources.has(file) && (!only || only === file)) {
        related = true;
        missing.delete(file);

        if (!missing.size) return;
      }

      for (const next of links(file)) queue.add(next);
    }

    if (!related) throw new Error('Changed test is unrelated to staged implementation: ' + test);
  }

  return { missing, check };
}

const correctionSuite = 'packages/agent/tests/stopped-source-capture.test.ts';
const correctionHost = 'packages/agent/src/host-state.ts';
const correctionCases = ['A2b late conflicting', 'A2b owned artifacts: same-bytes', 'A2b F1 chain:'];

function outsideCorrection(text: string) {
  const ast = parse(text, { sourceType: 'module', plugins: typescriptSyntaxPlugins(correctionHost) });
  const methods: string[] = [];

  traverse(ast, (node) => {
    if (
      node.type === 'ClassMethod' &&
      node.key.type === 'Identifier' &&
      node.key.name === 'authorizeCorrectiveExecution' &&
      node.body.start != null &&
      node.body.end != null
    )
      methods.push(text.slice(0, node.body.start) + text.slice(node.body.end));
  });

  return methods.length === 1 ? methods[0] : undefined;
}

const namedProof = z.strictObject({
  test: z.string().trim().min(1),
  case: z.string().refine((title) => title.trim().length > 0),
  criterion: z.string().trim().min(1),
});

const removedLocation = z.strictObject({
  test: z.string().trim().min(1),
  line: z.number().int().positive(),
  column: z.number().int().positive(),
});

const newDefect = z.strictObject({
  test: z.string().trim().min(1),
  defect: z.string().trim().min(1),
});

// Retires behaviour that no longer exists. `script` names a deleted suite without any registration.
const retirement = z.strictObject({
  test: z.string().trim().min(1),
  retired: z.union([removedLocation.omit({ test: true }), z.literal('script')]),
  reason: z.string().trim().min(1),
});

const proofDeclaration = z
  .array(
    z.union([
      namedProof.extend({ source: z.string().trim().min(1) }),
      namedProof.extend({ replaces: removedLocation }),
      newDefect,
      retirement,
    ]),
  )
  .min(1);

function registrationLocation(test: string, { line, column }: { line: number; column: number }) {
  return `${test}:${line}:${column}`;
}

export function stagedTaskProof(snapshot: StagedGitSnapshotContext, mandatory = false, reuse?: string) {
  const declarations = reuse === undefined ? [] : proofDeclaration.parse(JSON.parse(reuse));
  const pair = requireTaskPair(snapshot.stagedDelta);

  if (!pair) {
    if (declarations.length) throw new Error('Declared test proof requires a staged change.');

    if (mandatory) throw new Error('Stage one Agent implementation task before closeout.');

    return undefined;
  }

  const suites = pair.tests.map(({ file, before }) => {
    const previous = /^0+$/u.test(before) ? '' : snapshot.previousBlob(before);
    const text = snapshot.stagedText(file) ?? '';

    return { file, before, text, previous, ...requireSize(file, text, previous) };
  });

  const replacementSuites = new Set(declarations.flatMap((entry) => ('replaces' in entry ? [entry.test] : [])));
  const defects = declarations.filter((entry) => 'defect' in entry);
  const analysis = architecture(snapshot, pair.sources, pair.previous, replacementSuites);
  const links = sourceLinks(analysis.runtime, analysis.links);
  const selected = new Set(pair.tests.map((test) => test.file));
  const oldHost = pair.previous.get(correctionHost);
  const focused = new Map<string, string[]>();

  if (
    oldHost &&
    !selected.has(correctionSuite) &&
    !analysis.automatic.has(correctionSuite) &&
    snapshot.trackedFiles.includes(correctionSuite)
  ) {
    const before = outsideCorrection(snapshot.previousBlob(oldHost));

    if (before !== undefined && before === outsideCorrection(snapshot.stagedText(correctionHost) ?? '')) {
      analysis.automatic.add(correctionSuite);
      focused.set(correctionSuite, correctionCases);
    }
  }

  for (const file of analysis.automatic) {
    if (!selected.has(file)) links.check(file, focused.has(file) ? correctionHost : undefined);
    selected.add(file);
  }

  const reused = new Map<string, Set<string>>();
  const identities = new Set<string>();
  const evidence = [];
  const replacements = [];
  const changedPaths = new Set(snapshot.stagedDelta.split('\0').filter((_, index) => index % 2 === 1));
  const removed = new Map<string, { title: string; blob: string }>();

  function rememberRemoved(test: string, blob: string, prior: Registration[], current: Registration[]) {
    for (const item of removedRegistrations(prior, current))
      removed.set(registrationLocation(test, item), { title: item.title, blob });
  }

  const scripts = new Map<string, string>();
  const registrations = [];
  const added = new Map<string, number>();

  const changes = [...pair.removed].map(([file, id]) => {
    const previous = snapshot.previousBlob(id);
    const prior = inspectSuite(file, previous);

    if (!prior.count) scripts.set(file, id);

    rememberRemoved(file, id, prior.registrations, []);

    return { file, beforeBytes: Buffer.byteLength(previous), afterBytes: 0, lines: 0, longestCase: 0 };
  });

  for (const { file, before, text, previous, size, sites, priorSites } of suites) {
    const current = inspectSuite(file, text, sites);

    if (!current.count) throw new Error('Missing Bun test registration: ' + file);
    const prior = inspectSuite(file, previous, priorSites);
    changes.push({
      file,
      beforeBytes: Buffer.byteLength(previous),
      afterBytes: size.bytes,
      lines: size.lines,
      longestCase: size.caseLines,
    });

    if (current.signature === prior.signature) throw new Error('Only cosmetic test changes: ' + file);

    if (current.empty > prior.empty) throw new Error('New empty test: ' + file);

    if ([...current.hidden].some((key) => !prior.hidden.has(key))) throw new Error('New silent test guards: ' + file);

    if (
      [...current.disabled].some(([identity, count]) => count > (prior.disabled.get(identity) ?? 0)) &&
      !equivalentPlatformRows(file, prior, current, declarations)
    )
      throw new Error('New disabled tests: ' + file);

    for (const [body, count] of current.bodies) {
      if (count > Math.max(1, prior.bodies.get(body) ?? 0)) throw new Error('New duplicate test body: ' + file);
    }

    rememberRemoved(file, before, prior.registrations, current.registrations);
    const fresh = removedRegistrations(current.registrations, prior.registrations).length;

    if (fresh) added.set(file, fresh);

    links.check(file);
    const matrix = current.registrations.some((entry) => entry.matrix);
    registrations.push({ file, before: prior.count, after: current.count, ...(matrix && { matrix }) });
  }

  const retirements = [];

  for (const declaration of declarations) {
    if (!('retired' in declaration)) continue;
    const { test, retired } = declaration;

    if (retired === 'script') {
      const removedBlob = scripts.get(test);

      if (!removedBlob)
        throw new Error('Script retirement must name one staged deleted suite without registrations: ' + test);

      scripts.delete(test);
      retirements.push({ ...declaration, removedBlob });
      continue;
    }

    const location = registrationLocation(test, retired);
    const original = removed.get(location);

    if (!original) throw new Error('Retirement must name one staged removed registration: ' + location);

    removed.delete(location);
    retirements.push({ ...declaration, removedBlob: original.blob, removedTitle: original.title });
  }

  if (scripts.size) throw new Error('Cannot inventory the removed test suite: ' + [...scripts.keys()].join(', '));

  for (const declaration of declarations) {
    if ('defect' in declaration || 'retired' in declaration) continue;
    const { test, case: scenario } = declaration;
    const replacement = 'replaces' in declaration;
    const text = snapshot.stagedText(test);

    if (
      !/^(?:packages\/agent\/tests|tests\/agent)\/.+\.(?:test|spec)\.[cm]?tsx?$/u.test(test) ||
      (!replacement && changedPaths.has(test)) ||
      !snapshot.trackedFiles.includes(test) ||
      text === undefined
    )
      throw new Error(
        replacement
          ? 'Replacement proof must name a tracked surviving suite: ' + test
          : 'Reused proof must name an unchanged tracked suite: ' + test,
      );

    if (focused.has(test))
      throw new Error('Declared proof requires a suite that runs without a separate case filter: ' + test);

    const testSha256 = sha256Hex(text);

    if (replacement) {
      const location = registrationLocation(declaration.replaces.test, declaration.replaces);
      const original = removed.get(location);

      if (!original) throw new Error('Replacement must name one staged removed registration: ' + location);

      removed.delete(location);
      added.set(test, (added.get(test) ?? 0) - 1);
      replacements.push({
        ...declaration,
        testSha256,
        removedBlob: original.blob,
        removedTitle: original.title,
      });
      links.check(test);
    } else {
      const { source } = declaration;
      const identity = JSON.stringify([source, test, scenario]);

      if (identities.has(identity)) throw new Error('Duplicate reused proof declaration: ' + identity);

      identities.add(identity);

      if (!analysis.runtime.has(source)) throw new Error('Reused proof must name a changed runtime source: ' + source);

      links.check(test, source);
      evidence.push({ ...declaration, testSha256 });
    }

    selected.add(test);
    const cases = reused.get(test) ?? new Set<string>();
    cases.add(scenario);
    reused.set(test, cases);
  }

  if (removed.size)
    throw new Error(
      'Removed test registrations need equivalent replacement proof or a retirement declaration:\n' +
        [...removed].map(([location, item]) => `${location} ${item.title}`).join('\n'),
    );

  const unexplained = new Set([...added].flatMap(([file, count]) => (count > 0 ? [file] : [])));

  for (const { test } of defects) {
    if (!unexplained.delete(test))
      throw new Error('Defect declaration needs one suite with new registrations: ' + test);
  }

  if (unexplained.size)
    throw new Error(
      'New test registrations need the defect they catch, as {"test","defect"} in VIDA_TASK_REUSE:\n' +
        [...unexplained].join('\n'),
    );

  if (!selected.size && analysis.runtime.size)
    throw new Error(
      'Stage the matching test architecture change for this Agent task: ' + [...analysis.runtime].join(', '),
    );

  const reductions = replacements.length + retirements.length + pair.retired.length;

  if (!pair.sources.length && !reductions && !defects.length) {
    if (mandatory) throw new Error('Stage one Agent implementation task before closeout.');

    return undefined;
  }

  if (links.missing.size) throw new Error('Uncovered staged sources: ' + [...links.missing].join(', '));

  return {
    changes,
    types: analysis.types,
    complexity: analysis.complexity,
    schemas: [...analysis.schemas],
    automatic: [...analysis.automatic],
    generated: [...analysis.generated],
    declarations: evidence,
    replacements,
    retirements,
    defects,
    reused,
    retired: pair.retired,
    tests: [...selected],
    focused,
    sources: pair.sources,
    reduced: reductions > 0,
    registrations,
    delta: snapshot.stagedDelta,
  };
}

const propertyRun = z.object({
  seed: z.number().int(),
  requested: z.number().int().positive().nullable(),
  runs: z.number().int().positive(),
  failed: z.literal(false),
  interrupted: z.literal(false),
  shrinks: z.number().int().nonnegative(),
});

export function requireExecutedProof(registered: number, passed: number, observations: readonly string[]) {
  if (passed < registered) throw new Error('Missing executed test registrations in staged JUnit.');

  return observations.map((line) => {
    const run = propertyRun.parse(JSON.parse(line));

    if (run.requested !== null && run.requested !== run.runs)
      throw new Error('Incomplete generated proof: executed runs differ from requested runs.');

    return run;
  });
}

export const taskProofControls = [
  'tests/task-architecture.test.ts',
  'tests/task-complexity.test.ts',
  'tests/campaign-evidence.test.ts',
  'tests/contour-measurements.test.ts',
  'tests/final-crap-evidence.test.ts',
];

export function requireFocusedCases(xml: string, files: string[], cases: string[]) {
  const remaining = new Set(cases);
  junitOutcome(xml, files, [], [], (row) => {
    const title = cases.find((prefix) => row.name.startsWith(prefix));

    if (!title && row.outcome === 'skipped') return;

    if (!title || row.outcome !== 'passed' || !remaining.delete(title))
      throw new Error('Unexpected focused task outcome: ' + row.name);
  });

  if (remaining.size) throw new Error('Incomplete focused task cases: ' + [...remaining].join(', '));
}

/** Count each conditional skip once. Expanded rows cannot stand in for a missing literal case. */
function matchRegistrations(reports: readonly string[], files: string[], registrations: Registration[]) {
  const names = registrations.flatMap(({ literal, matrix }) => matrix ?? (literal === undefined ? [] : [literal]));
  const remaining = registrationCounts(names);

  const eligible = new Map<string, Registration>();
  const matrices = new Set<string>();

  for (const registration of registrations) {
    const { literal, conditional, matrix } = registration;

    for (const name of matrix ?? []) {
      matrices.add(name);

      if (remaining.get(name) !== 1) throw new Error('Ambiguous matrix row in staged JUnit: ' + name);
      eligible.set(name, registration);
    }

    if (conditional && literal !== undefined && remaining.get(literal) === 1) eligible.set(literal, registration);
  }

  const skipped = new Map<Registration, number>();

  observeJUnitCases(
    reports[0]!,
    files,
    (row) => {
      const name = junitTitle(row.name);

      if (matrices.has(name) && !remaining.has(name)) throw new Error('Duplicate matrix row in staged JUnit: ' + name);

      // Validated shards share the complete inventory, including cases filtered out of this worker.
      if (reports.length === 1 && row.outcome === 'skipped') {
        const owner = eligible.get(name);

        if (!owner) throw new Error('Unexpected skipped test in staged JUnit: ' + name);
        eligible.delete(name);
        skipped.set(owner, (skipped.get(owner) ?? 0) + 1);
      }

      const count = remaining.get(name);

      if (count === 1) remaining.delete(name);
      else if (count) remaining.set(name, count - 1);
    },
    true,
  );

  if (remaining.size)
    throw new Error('Missing executed test registrations in staged JUnit: ' + [...remaining.keys()].join(', '));

  for (const [owner, count] of skipped)
    if (owner.matrix && owner.matrix.length !== count)
      throw new Error('Partial matrix skip in staged JUnit: ' + owner.title);

  const extraRows = registrations.reduce(
    (total, entry) => total + (entry.matrix && !skipped.has(entry) ? entry.matrix.length - 1 : 0),
    0,
  );

  return { skipped: skipped.size, extraRows };
}

export function requireReusedCases(reports: readonly string[], files: string[], cases: ReadonlySet<string>) {
  const remaining = new Set(cases);

  for (const xml of reports)
    observeJUnitCases(
      xml,
      files,
      (row) => {
        if (reports.length > 1 && row.outcome === 'skipped') return;
        const title = junitTitle(row.name);

        if (cases.has(title) && (row.outcome !== 'passed' || !remaining.delete(title)))
          throw new Error('Reused test case did not pass exactly once: ' + title);
      },
      true,
    );

  if (remaining.size) throw new Error('Reused test case is missing: ' + [...remaining].join(', '));
}

export function stagedSuitePlan(file: string, text: string, env: NodeJS.ProcessEnv, capacity: number) {
  const inventory = inspectSuite(file, text, undefined, env);
  const serial = inventory.registrations.some((entry) => (entry.conditional && !entry.activeHostGuard) || entry.matrix);

  return { inventory, jobs: serial ? 1 : capacity };
}

export function runTaskProof(
  proof: NonNullable<ReturnType<typeof stagedTaskProof>>,
  root: string,
  bun: string,
  env: NodeJS.ProcessEnv,
  execute: (exe: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv) => void,
  mutate = false,
) {
  const partitions = mutationPartitions().filter(
    (partition) =>
      isRunnableMutationPartition(partition) &&
      mutationPartitionSources(partition).some((file) => proof.sources.includes('packages/agent/' + file)),
  );

  const pending = taskProofControls.filter((file) => !proof.tests.includes('packages/agent/' + file));
  const mutationRequested = mutate && proof.sources.some((file) => !proof.types.includes(file));
  const gateControls = [];
  const runs = [];

  const batches = proof.tests.map((file) => {
    const prefix = file.startsWith('packages/agent/') ? 'packages/agent/' : '';

    return { file, prefix, files: [file.slice(prefix.length)] };
  });

  if (pending.length) batches.unshift({ file: '', prefix: 'packages/agent/', files: pending });

  // The snapshot has no dist. Any selected suite may reach the public exports, so form them from staged bytes.
  if (batches.some(({ file, files }) => file && !taskProofControls.includes(files[0]!)))
    execute(bun, ['tooling/build-package.ts'], path.join(root, 'packages/agent'), env);

  for (const [index, { file, prefix, files }] of batches.entries()) {
    const cwd = path.join(root, prefix);
    const report = path.join(path.dirname(root), 'suite-' + index + '.xml');
    const observation = path.join(path.dirname(root), 'property-' + index + '.jsonl');
    const generated = proof.generated.includes(file);
    const cases = proof.focused.get(file);
    const filter = cases ? ['-t', '^(' + cases.join('|') + ')'] : [];
    const start = performance.now();

    const capacity =
      cases || generated || mutationRequested
        ? 1
        : taskShardJobs(file, env.VIDA_TEST_JOBS, env.VIDA_RETAINED_PAIR_FIXTURE, env);

    const environment = {
      ...env,
      VIDA_ISOLATED_TEST_FILE: file ? path.resolve(root, file) : undefined,
      ...(generated && { VIDA_BUN_FUZZ_RESULT_FILE: observation }),
    };

    const inspect = () =>
      stagedSuitePlan(file.slice(prefix.length), readFileSync(path.join(root, file), 'utf8'), environment, capacity);

    const planForShards = capacity > 1 ? inspect() : undefined;
    const jobs = planForShards?.jobs ?? 1;
    const directory = report + '.shards';

    if (jobs > 1) mkdirSync(directory);

    const args =
      jobs > 1
        ? ['tooling/task-shards.ts', directory, String(jobs)]
        : ['test', '--reporter=junit', '--reporter-outfile=' + report, ...files.map((file) => './' + file), ...filter];

    execute(bun, args, cwd, environment);
    const reports = jobs > 1 ? taskShardReports(cwd, directory, files[0]!, jobs) : [readFileSync(report, 'utf8')];
    const xml = reports[0]!;
    const result = jobs > 1 ? validateTaskShards(files[0]!, reports) : validateReleaseSourceJUnit(xml, files);

    if (cases) requireFocusedCases(xml, files, cases);
    const reusedCases = proof.reused.get(file);

    if (reusedCases) requireReusedCases(reports, files, reusedCases);

    for (const row of result.files) {
      if (prefix !== 'packages/agent/' || !taskProofControls.includes(row.file)) continue;
      const registered = inspectSuite(row.file, readFileSync(path.join(cwd, row.file), 'utf8')).count;

      if (!registered || row.counts.skipped || row.counts.passed !== registered)
        throw new Error('Incomplete gate control: ' + row.file);
      gateControls.push({ file: row.file, registered, passed: row.counts.passed });
    }

    const plan = proof.registrations.find((entry) => entry.file === file);
    const plannedCount = cases?.length ?? plan?.after;

    const suite = file && (!cases || reusedCases) ? (planForShards ?? inspect()).inventory : undefined;

    const registered = (plannedCount ?? suite?.count ?? 1) - (cases ? 0 : (suite?.inactive ?? 0));

    if (!registered) throw new Error('Missing Bun test registration: ' + file);

    if (reusedCases && suite?.empty) throw new Error('Empty test in reused suite: ' + file);

    const { skipped, extraRows } =
      !cases && suite ? matchRegistrations(reports, files, suite.registrations) : { skipped: 0, extraRows: 0 };

    const properties = requireExecutedProof(
      registered - skipped + extraRows,
      result.totals.passed,
      generated ? readFileSync(observation, 'utf8').trim().split(/\r?\n/u) : [],
    );

    runs.push({ prefix, cases, properties, elapsedMs: Math.round(performance.now() - start), ...result });
  }

  if (mutationRequested) {
    const covered = new Set(
      partitions.flatMap((partition) => mutationPartitionSources(partition).map((name) => 'packages/agent/' + name)),
    );

    const missing = proof.sources.filter((file) => !proof.types.includes(file) && !covered.has(file));

    if (missing.length || !partitions.length) throw new Error('No runnable mutation coverage: ' + missing.join(', '));

    for (const partition of partitions)
      execute(
        bun,
        ['tooling/mutation-gate.ts', '--pilot-partition', partition.name],
        path.join(root, 'packages/agent'),
        env,
      );
  }

  return {
    scope: 'staged-task',
    gateControls,
    fullQualification: false,
    mutationExecuted: mutationRequested,
    typeOnly: proof.types,
    complexity: proof.complexity,
    schemas: proof.schemas,
    automatic: proof.automatic,
    reused: proof.declarations,
    replacements: proof.replacements,
    retirements: proof.retirements,
    defects: proof.defects,
    testBytes: proof.changes,
    testByteDelta: proof.changes.reduce((total, item) => total + item.afterBytes - item.beforeBytes, 0),
    deltaSha256: sha256Hex(proof.delta),
    registrations: proof.registrations,
    retired: proof.retired,
    runs,
    reviewRequired: proof.reduced ? 'replacement equivalence' : 'distinct defect',
    mutationCandidates: partitions.map((partition) => partition.name),
  };
}

if (import.meta.main) {
  const root = path.resolve(import.meta.dirname, '..', '..', '..');

  const files = ['packages/agent/tests', 'tests/agent']
    .flatMap((dir) => {
      const cwd = path.join(root, dir);

      if (!existsSync(cwd)) return [];

      return [
        ...new Bun.Glob('**/*.{test,spec}.{ts,tsx,cts,mts}').scanSync({ cwd, onlyFiles: true, followSymlinks: false }),
      ].map((name) => dir + '/' + name.replaceAll('\\', '/'));
    })
    .sort();

  if (!files.length) throw new Error('No test suites found.');
  const results = files.map((file) => ({ file, ...testSize(file, readFileSync(path.join(root, file), 'utf8')).size }));
  const oversized = results.filter((result) => result.over.length).sort((a, b) => b.lines - a.lines);
  console.log(
    JSON.stringify(
      {
        limits: testLimits,
        total: files.length,
        bytes: results.reduce((sum, item) => sum + item.bytes, 0),
        oversized: oversized.length,
        files: oversized,
      },
      null,
      2,
    ),
  );
}
