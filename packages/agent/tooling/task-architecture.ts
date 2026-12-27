import { parse } from '@babel/parser';
import { functionInventory } from './function-inventory.js';
import { isReferenced, traverse, type Node } from '@babel/types';
import { testRegistrationSites } from './test-function-audit.js';
import path from 'node:path';
import { typescriptSyntaxPlugins } from './babel-syntax.js';
import type { StagedGitSnapshotContext } from './staged-git-snapshot.js';

function tree(file: string, text: string) {
  return parse(text, { sourceType: 'unambiguous', plugins: typescriptSyntaxPlugins(file) });
}

function erased(node: Node): boolean {
  if (node.type === 'ExportNamedDeclaration')
    return node.exportKind === 'type' || Boolean(node.declaration && erased(node.declaration));

  return (
    node.type === 'TSInterfaceDeclaration' ||
    node.type === 'TSTypeAliasDeclaration' ||
    (node.type === 'ImportDeclaration' && node.importKind === 'type')
  );
}

function member(node: Node) {
  if (node.type !== 'MemberExpression') return undefined;

  if (!node.computed && node.property.type === 'Identifier') return node.property.name;

  if (node.property.type === 'StringLiteral') return node.property.value;

  return undefined;
}

const ambient = new Set([
  'process',
  'Bun',
  'Deno',
  'fetch',
  'WebSocket',
  'XMLHttpRequest',
  'Date',
  'performance',
  'crypto',
  'console',
  'require',
  'globalThis',
  'window',
  'document',
  'setTimeout',
  'setInterval',
  'eval',
  'Function',
]);

function moduleFacts(file: string, text: string, measure = false) {
  const ast = tree(file, text);
  const imports = new Set<string>();
  const suite = /\.(?:test|spec)\.[cm]?tsx?$/u.test(file);
  const importsByName = new Map<string, string>();
  const preloadPaths = new Map<string, string>();
  const preloads = new Set<string>();

  for (const statement of ast.program.body) {
    if (suite && statement.type === 'VariableDeclaration' && statement.kind === 'const') {
      for (const { id, init } of statement.declarations) {
        if (
          id.type !== 'Identifier' ||
          init?.type !== 'CallExpression' ||
          init.callee.type !== 'Identifier' ||
          init.callee.name !== 'fileURLToPath'
        )
          continue;
        const url = init.arguments[0];

        if (url?.type !== 'NewExpression' || url.callee.type !== 'Identifier' || url.callee.name !== 'URL') continue;
        const [spec, base] = url.arguments;

        if (
          spec?.type === 'StringLiteral' &&
          base?.type === 'MemberExpression' &&
          base.object.type === 'MetaProperty' &&
          base.property.type === 'Identifier' &&
          base.property.name === 'url'
        )
          preloadPaths.set(id.name, spec.value);
      }
    }

    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue;

    for (const part of statement.specifiers) {
      importsByName.set(part.local.name, statement.source.value);
    }
  }

  const sites = new Set(suite ? testRegistrationSites(text, file).map((site) => site.start) : []);
  const tested = new Set<string>();
  const rejected = new Set<string>();
  let effect: string | undefined;
  let raw = 0;
  let schema = false;
  let model = false;
  let property = false;

  let transition = false;
  traverse(ast, (node, parents) => {
    if (
      suite &&
      node.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' &&
      node.callee.object.type === 'Identifier' &&
      node.callee.object.name === 'Bun' &&
      node.callee.property.type === 'Identifier' &&
      node.callee.property.name === 'spawn' &&
      node.arguments[0]?.type === 'ArrayExpression'
    ) {
      const args = node.arguments[0].elements;

      for (const [index, arg] of args.entries()) {
        const next = args[index + 1];

        if (arg?.type !== 'StringLiteral' || arg.value !== '--preload' || next?.type !== 'Identifier') continue;
        const spec = preloadPaths.get(next.name);

        if (spec) {
          imports.add(spec);
          preloads.add(spec);
        }
      }
    }

    if (
      node.type === 'ImportDeclaration' &&
      node.importKind !== 'type' &&
      (!node.specifiers.length || node.specifiers.some((s) => s.type !== 'ImportSpecifier' || s.importKind !== 'type'))
    )
      imports.add(node.source.value);

    if (
      (node.type === 'ExportNamedDeclaration' || node.type === 'ExportAllDeclaration') &&
      node.source &&
      node.exportKind !== 'type'
    )
      imports.add(node.source.value);

    if (node.type === 'ImportExpression') {
      if (node.source.type === 'StringLiteral') imports.add(node.source.value);
      else effect = 'dynamic import';
    }

    const parent = parents.at(-1)?.node;

    if (node.type === 'Identifier' && parent && ambient.has(node.name) && isReferenced(node, parent))
      effect = node.name;

    if (node.type === 'FunctionDeclaration' && node.id && /^transition[A-Z]/u.test(node.id.name)) transition = true;

    const inCase =
      suite &&
      parents.some(
        ({ node: ancestor }) =>
          ancestor.type === 'CallExpression' && ancestor.start != null && sites.has(ancestor.start),
      );

    if (inCase && node.type === 'Identifier' && parent && isReferenced(node, parent)) {
      const spec = importsByName.get(node.name);

      if (spec?.startsWith('.')) tested.add(spec);
    }

    if (node.type !== 'CallExpression') return;
    const name = member(node.callee);

    if (name === 'random') effect = 'random';

    if (node.callee.type !== 'MemberExpression') return;
    const receiver = node.callee.object;

    if (receiver.type === 'Identifier') {
      const owner = importsByName.get(receiver.name);

      if (
        owner === 'zod' &&
        name &&
        [
          'object',
          'strictObject',
          'string',
          'number',
          'enum',
          'union',
          'discriminatedUnion',
          'array',
          'literal',
          'record',
          'boolean',
          'tuple',
        ].includes(name)
      )
        schema = true;

      if (inCase && owner === 'fast-check') {
        const asserted = parents.some(
          ({ node: ancestor }) =>
            ancestor.type === 'CallExpression' &&
            ancestor.callee.type === 'Identifier' &&
            ancestor.callee.name === 'assertProperty' &&
            importsByName.get(ancestor.callee.name)?.endsWith('/helpers/assert-property.js'),
        );

        if (asserted && name === 'property') property = true;

        if (asserted && name === 'modelRun') model = true;
      }

      if (
        inCase &&
        owner?.startsWith('.') &&
        name === 'parse' &&
        parents.some(
          ({ node: ancestor }) =>
            ancestor.type === 'CallExpression' && ['toThrow', 'throws'].includes(member(ancestor.callee) ?? ''),
        )
      )
        rejected.add(owner);
    }

    const json = name === 'parse' && receiver.type === 'Identifier' && receiver.name === 'JSON';

    if (json || (name === 'json' && node.arguments.length === 0)) {
      const wrapper = parent?.type === 'AwaitExpression' ? parents.at(-2)?.node : parent;

      if (
        wrapper?.type !== 'CallExpression' ||
        !['parse', 'safeParse', 'parseAsync', 'safeParseAsync'].includes(member(wrapper.callee) ?? '')
      )
        raw++;
    }
  });
  const generated = imports.has('fast-check') && property;

  return {
    functions: measure
      ? functionInventory(text, file, ast).map(({ identity, line, complexity, start, end }) => ({
          identity,
          line,
          complexity,
          source: text.slice(start, end),
        }))
      : [],
    imports,
    preloads,
    effect,
    raw,
    rejected,
    tested,
    types: ast.program.body.length > 0 && !ast.program.directives.length && ast.program.body.every(erased),
    schema: schema && imports.has('zod'),
    model: generated && model,
    property: generated,
    transition,
  };
}

function resolve(file: string, spec: string, tracked: Set<string>) {
  if (!spec.startsWith('.')) return undefined;
  const dep = path.posix.join(path.posix.dirname(file), spec);
  const base = dep.replace(/\.jsx?$/u, '');

  return [
    dep.replace(/\.([cm])js$/u, '.$1ts'),
    base + '.ts',
    base + '.tsx',
    base + '/index.ts',
    base + '/index.tsx',
  ].find((candidate) => tracked.has(candidate) && /\.[cm]?tsx?$/u.test(candidate));
}

type Functions = ReturnType<typeof moduleFacts>['functions'];

function repeatedScopes(rows: Functions) {
  const repeated = new Set<string>();

  for (const row of rows) {
    if (!row.identity.endsWith('#0')) repeated.add(row.identity.slice(0, row.identity.lastIndexOf('#')));
  }

  return repeated;
}

function checkComplexity(before: Functions, after: Functions) {
  const prior = new Map(before.map((row) => [row.identity, row]));
  const repeated = [...new Set([...repeatedScopes(before), ...repeatedScopes(after)])];
  let aboveTarget = 0;
  let reduced = 0;

  for (const row of after) {
    const old = prior.get(row.identity);

    const ambiguous =
      old &&
      old.complexity > 10 &&
      (row.identity.includes('closure:') || repeated.some((scope) => row.identity.startsWith(scope + '#')));

    const baseline = old && (!ambiguous || old.source === row.source) ? old.complexity : 0;
    const limit = Math.max(10, baseline);

    if (row.complexity > limit)
      throw new Error(
        `Cyclomatic complexity exceeds ${limit}: ${row.identity} at line ${row.line} (base ${baseline || 'new or ambiguous'}, staged ${row.complexity}).`,
      );

    if (row.complexity > 10) aboveTarget++;

    if (baseline > 10 && row.complexity < baseline) reduced++;
  }

  return { checked: after.length, aboveTarget, reduced };
}

export function architecture(
  snapshot: StagedGitSnapshotContext,
  sources: string[],
  previous: Map<string, string>,
  replacementSuites: ReadonlySet<string>,
) {
  const tracked = new Set(snapshot.trackedFiles);
  const cache = new Map<string, ReturnType<typeof moduleFacts>>();

  const facts = (file: string, measure = false) => {
    const cached = cache.get(file);

    if (cached) return cached;
    const text = snapshot.stagedText(file);

    if (text === undefined) throw new Error('Missing staged module: ' + file);
    const result = moduleFacts(file, text, measure);
    cache.set(file, result);

    return result;
  };

  const links = (file: string) => [...facts(file).imports].flatMap((spec) => resolve(file, spec, tracked) ?? []);
  const types: string[] = [];
  const runtime = new Set<string>();
  const schemas = new Set<string>();
  const transitions = new Set<string>();
  const complexity = [];

  for (const file of sources) {
    const measure = /^packages\/agent\/(?:src|bin)\//u.test(file);
    const current = facts(file, measure);
    const id = previous.get(file);
    const prior = id ? moduleFacts(file, snapshot.previousBlob(id), measure) : undefined;

    if (measure) complexity.push({ file, ...checkComplexity(prior?.functions ?? [], current.functions) });

    if (current.types && (!prior || prior.types)) {
      types.push(file);
      continue;
    }

    runtime.add(file);

    if (current.raw > (prior?.raw ?? 0)) throw new Error('External JSON needs a schema decoder: ' + file);

    if (current.schema) schemas.add(file);

    if (current.transition) transitions.add(file);
  }

  for (const entry of tracked) {
    if (!/^(?:packages\/agent\/|tooling\/agent\/).+\.pure\.ts$/u.test(entry)) continue;
    const queue = new Set([entry]);

    for (const file of queue) {
      const current = facts(file);

      if (current.effect) throw new Error('Impure dependency: ' + entry + ' -> ' + file + ' -> ' + current.effect);

      for (const spec of current.imports) {
        const target = resolve(file, spec, tracked);

        if (!target) throw new Error('Unverified pure dependency: ' + file + ' -> ' + spec);
        queue.add(target);
      }
    }
  }

  const automatic = new Set<string>();
  const generated = new Set<string>();

  for (const file of tracked) {
    if (!/^(packages\/agent\/tests|tests\/agent)\/.+\.(test|spec)\.[cm]?tsx?$/u.test(file)) continue;
    const text = snapshot.stagedText(file);

    if (!text) continue;

    if (!text.includes('fast-check') && !schemas.size && !file.endsWith('.unit.test.ts') && !text.includes('--preload'))
      continue;
    const test = facts(file);

    if (file.endsWith('.unit.test.ts') && test.effect) throw new Error('Keep I/O in an adapter suite: ' + file);

    if (test.property && replacementSuites.has(file)) generated.add(file);

    for (const spec of test.preloads) {
      const target = resolve(file, spec, tracked);

      if (target && runtime.has(target)) automatic.add(file);
    }

    if (!test.property && !schemas.size) continue;

    const rejected = new Set([...test.rejected].map((spec) => resolve(file, spec, tracked)));

    for (const spec of test.tested) {
      const dep = resolve(file, spec, tracked);

      if (!dep) continue;

      if (!runtime.has(dep)) continue;

      if (test.property || (schemas.has(dep) && rejected.has(dep))) automatic.add(file);

      if (test.property) generated.add(file);

      if (test.model) transitions.delete(dep);
    }
  }

  if (transitions.size) throw new Error('Missing fast-check transition model: ' + [...transitions].join(', '));

  return { links, types, runtime, schemas, automatic, generated, complexity };
}
