import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from '@babel/parser';
import { typescriptSyntaxPlugins } from './babel-syntax.js';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll } from 'bun:test';
import { isRecord, isRecord as record } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.js';

function adapterSource(origin: URL) {
  const file = fileURLToPath(origin);
  const source = readFileSync(file, 'utf8');
  const tree = parse(source, { sourceType: 'module', plugins: typescriptSyntaxPlugins(file) });
  let output = source;

  for (const statement of tree.program.body.reverse()) {
    if (statement.type !== 'ImportDeclaration' || statement.importKind === 'type') continue;
    const { value, start, end } = statement.source;

    if (!value.startsWith('../src/')) continue;

    if (start == null || end == null) throw new Error('Missing adapter import range.');
    const url = new URL(value.replace(/\.js$/u, '.ts'), origin);
    output = output.slice(0, start) + JSON.stringify(url.href) + output.slice(end);
  }

  return output;
}

const adapterTemplate = adapterSource(new URL('./mutation-test-adapter.ts', import.meta.url));
const bodyReceiptFile = process.env.AGENT_MUTATION_BODY_RECEIPTS;
const adapterDirectorySetting = process.env.AGENT_MUTATION_ADAPTER_DIRECTORY;
const perTestCapture = process.env.AGENT_MUTATION_PER_TEST_CAPTURE;
const nativeCliAssertion = process.env.AGENT_MUTATION_NATIVE_CLI_ASSERTION;

delete process.env.AGENT_MUTATION_BODY_RECEIPTS;

delete process.env.AGENT_MUTATION_ADAPTER_DIRECTORY;

delete process.env.AGENT_MUTATION_PER_TEST_CAPTURE;

delete process.env.AGENT_MUTATION_NATIVE_CLI_ASSERTION;

if (nativeCliAssertion !== undefined && nativeCliAssertion !== '1')
  throw new Error('Mutation CLI assertion setting is invalid.');

if (perTestCapture !== undefined && perTestCapture !== '1')
  throw new Error('Mutation per-test capture setting is invalid.');

function isMutationAssertionContext(value: unknown): value is typeof import('./mutation-assertion-context.ts') {
  return (
    isRecord(value) &&
    typeof value.installMutationActivationTracking === 'function' &&
    (value.mutationCoverage === undefined ||
      (isRecord(value.mutationCoverage) && typeof value.mutationCoverage.finish === 'function'))
  );
}

const strykerState: unknown = Object.getOwnPropertyDescriptor(globalThis, '__stryker__')?.value;

if (strykerState !== undefined && !isRecord(strykerState)) throw new Error('Stryker activation state is invalid.');

const activationState: Record<string, unknown> = strykerState ?? {};

if (
  activationState.hitCount !== undefined &&
  (!Number.isSafeInteger(activationState.hitCount) || Number(activationState.hitCount) < 0)
)
  throw new Error('Stryker activation count is invalid.');

activationState.hitCount = 0;

Reflect.set(globalThis, '__stryker__', activationState);

function requiredAdapterDirectory(): string {
  const value = adapterDirectorySetting;

  if (!value) throw new Error('Mutation adapter directory is not configured.');

  return value;
}

const adapterDirectory = requiredAdapterDirectory();

if (!bodyReceiptFile) throw new Error('Mutation body receipt channel is not configured.');

mkdirSync(adapterDirectory, { recursive: true, mode: 0o700 });

const contextPath = path.join(adapterDirectory, 'mutation-assertion-context.ts');

writeBoundAdapterModule(
  contextPath,
  adapterSource(new URL('./mutation-assertion-context.ts', import.meta.url)).replace(
    'const captureFile: string | undefined = undefined;',
    `const captureFile: string | undefined = ${perTestCapture === '1' ? JSON.stringify(path.join(adapterDirectory, 'per-test-coverage.json')) : 'undefined'};`,
  ),
);

const contextUrl = pathToFileURL(contextPath).href;
const loadedContext: unknown = await import(contextUrl);

if (!isMutationAssertionContext(loadedContext))
  throw new Error('Mutation assertion context did not load its expected exports.');

const context = loadedContext;

context.installMutationActivationTracking();

if (perTestCapture === '1') {
  // Like the existing coverage preload, this runs after all file-local hooks.
  // Bun test does not run process exit listeners.
  afterAll(() => context.mutationCoverage!.finish());
}

const escapedTestRoot = path
  .resolve(process.cwd(), 'tests')
  .replaceAll('\\', '/')
  .split('/')
  .map((segment) => segment.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  .join('[\\\\/]');

const testPath = new RegExp(`^${escapedTestRoot}[\\\\/].*$`, process.platform === 'win32' ? 'iu' : 'u');

function writeBoundAdapterModule(modulePath: string, contents: string): void {
  try {
    writeFileSync(modulePath, contents, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (!error || !isObjectValue(error) || !('code' in error) || error.code !== 'EEXIST') throw error;

    if (readFileSync(modulePath, 'utf8') !== contents)
      throw new Error('Mutation adapter wrapper changed during module load.', { cause: error });
  }
}

function adapterFor(testFile: string): string {
  const adapterPath = path.join(adapterDirectory, `${createHash('sha256').update(testFile).digest('hex')}.ts`);

  const contents = adapterTemplate
    .replace("'./mutation-assertion-context.ts'", JSON.stringify(contextUrl))
    .replace("'./mutation-cli-child.ts'", JSON.stringify(new URL('./mutation-cli-child.ts', import.meta.url).href))
    .replace(
      'const nativeCliDirectory: string | undefined = undefined;',
      `const nativeCliDirectory = ${nativeCliAssertion === '1' ? JSON.stringify(adapterDirectory) : 'undefined'};`,
    )
    .replace(
      "const file = new URL(import.meta.url).searchParams.get('file');",
      `const file = ${JSON.stringify(testFile)};`,
    )
    .replace(
      'const receiptFile = process.env.AGENT_MUTATION_BODY_RECEIPTS;',
      `const receiptFile = ${JSON.stringify(bodyReceiptFile)};`,
    );

  writeBoundAdapterModule(adapterPath, contents);

  return pathToFileURL(adapterPath).href;
}

function rewriteTestImports(source: string, testFile: string, adapterUrl: string): string {
  const tree: unknown = parse(source, { sourceType: 'unambiguous', plugins: typescriptSyntaxPlugins(testFile) });

  if (!record(tree) || !record(tree.program) || !Array.isArray(tree.program.body))
    throw new Error(`Mutation preflight could not parse ${testFile}.`);
  const replacements: { start: number; end: number }[] = [];

  for (const entry of tree.program.body) {
    if (!record(entry)) continue;
    const isImport = entry.type === 'ImportDeclaration';
    const isExport = entry.type === 'ExportNamedDeclaration' || entry.type === 'ExportAllDeclaration';

    if (!isImport && !isExport) continue;
    const sourceNode = entry.source;

    if (!record(sourceNode) || !isStringValue(sourceNode.value)) continue;
    const specifier = sourceNode.value;

    if (specifier === 'vitest' || specifier === 'node:assert')
      throw new Error(`Mutation body adapter has no causal wrapper for ${specifier} in ${testFile}.`);
    const cliAssertion = specifier === '../tooling/mutation-cli-child.ts';

    if (specifier !== 'bun:test' && specifier !== 'node:assert/strict' && !cliAssertion) continue;

    if (isExport) throw new Error(`Mutation body adapter cannot bind re-exported assertions in ${testFile}.`);
    const imports = entry.specifiers;

    if (!Array.isArray(imports)) throw new Error(`Mutation preflight found an invalid import in ${testFile}.`);

    for (const imported of imports) {
      if (!record(imported)) throw new Error(`Mutation preflight found an invalid import in ${testFile}.`);

      if (
        cliAssertion &&
        (imported.type !== 'ImportSpecifier' ||
          !record(imported.imported) ||
          imported.imported.name !== 'assertCliSubprocess')
      )
        throw new Error(`Mutation body adapter must import the named CLI assertion helper in ${testFile}.`);

      if (specifier === 'bun:test' && imported.type === 'ImportDefaultSpecifier')
        throw new Error(`Mutation body adapter cannot wrap a default bun:test import in ${testFile}.`);

      if (specifier === 'node:assert/strict' && imported.type !== 'ImportDefaultSpecifier')
        throw new Error(`Mutation body adapter requires a default node:assert/strict import in ${testFile}.`);
    }

    if (!isNumberValue(sourceNode.start) || !isNumberValue(sourceNode.end))
      throw new Error(`Mutation preflight found an unbound import in ${testFile}.`);
    replacements.push({ start: sourceNode.start, end: sourceNode.end });
  }

  if (/\b(?:import\s*\(|require\s*\()\s*(['"])(?:bun:test|vitest|node:assert(?:\/strict)?)\1/u.test(source))
    throw new Error(`Mutation body adapter cannot wrap dynamic test imports in ${testFile}.`);

  if (/\b[A-Za-z_$][\w$]*\.(?:extend|soft)\s*\(/u.test(source))
    throw new Error(`Mutation body adapter does not support custom or soft matchers in ${testFile}.`);
  let rewritten = source;

  for (const replacement of replacements.sort((left, right) => right.start - left.start))
    rewritten = `${rewritten.slice(0, replacement.start)}${JSON.stringify(adapterUrl)}${rewritten.slice(replacement.end)}`;

  return rewritten;
}

Bun.plugin({
  name: 'agent-mutation-body-attribution',
  setup(build) {
    build.onLoad({ filter: testPath }, ({ path: sourcePath }) => {
      const testFile = path.resolve(sourcePath);
      const testKey = path.relative(process.cwd(), testFile).replaceAll('\\', '/');

      if (!testKey.startsWith('tests/')) throw new Error('Mutation loader escaped its owned test root.');

      return Bun.file(testFile)
        .text()
        .then((source) => {
          const rewritten = rewriteTestImports(source, testKey, adapterFor(testKey));
          const extension = path.extname(testFile);
          const loader = extension === '.ts' || extension === '.mts' ? 'ts' : extension === '.tsx' ? 'tsx' : 'js';

          return { contents: rewritten, loader };
        });
    });
  },
});
