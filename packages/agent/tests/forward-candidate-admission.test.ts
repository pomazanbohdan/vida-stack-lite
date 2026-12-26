import { test, expect } from 'bun:test';
import * as parser from '@babel/parser';
import { scanAdmittedRuntimeImports } from '../bin/forward-candidate-admission.ts';
import { moduleDirectoryAnchorCalls } from '../bin/module-directory-anchors.ts';
import { isImportMetaProperty, isNamedIdentifier, matchModuleRelativeUrl } from '../bin/module-url-resource-shape.ts';
import {
  hasExactValueImportBinding,
  moduleDeclarationFacts,
  moduleHasValueBinding,
  runtimeBindingNames,
} from '../bin/runtime-import-bindings.ts';
import * as nativeFixture from './helpers/forward-native-admission.ts';

const { nativeSource, nativeFile, nativeImports, nativeDenials, abiSelectors, nativeAdditions } = nativeFixture;

const scan = (source: string, file?: string) => scanAdmittedRuntimeImports(source, parser, file);
const scanNative = (source: string) => scan(source, nativeFile);
const unsealed = 'computed require is unsealed';
const parseModule = (source: string) => parser.parse(source, { sourceType: 'module', plugins: ['typescript'] });

test('module URL shape preserves parsed node identity and exact literal spelling', () => {
  const node = parser.parseExpression("new URL('../file%20name.json?raw#fragment', import.meta.url)", {
    sourceType: 'module',
  });

  if (node.type !== 'NewExpression' || node.arguments[1]?.type !== 'MemberExpression')
    throw new Error('Expected parsed URL member fixture.');
  const resource = matchModuleRelativeUrl(node);
  expect(resource?.node).toBe(node);
  expect(resource?.specifier).toBe('../file%20name.json?raw#fragment');
  // Existing callers admit absent computed flags in internally supplied ASTs.
  expect(Reflect.deleteProperty(node.arguments[1], 'computed')).toBe(true);
  expect(matchModuleRelativeUrl(node)?.node).toBe(node);
});

test('module URL shape refuses nonliteral, computed, wrapped and incomplete forms', () => {
  expect(matchModuleRelativeUrl(undefined)).toBeNull();
  expect(matchModuleRelativeUrl(null)).toBeNull();

  for (const source of [
    'URL',
    "URL('../file.json', import.meta.url)",
    "new Other('../file.json', import.meta.url)",
    "new api.URL('../file.json', import.meta.url)",
    'new URL()',
    "new URL('../file.json')",
    "new URL('../file.json', import.meta.url, 0)",
    'new URL(dynamic, import.meta.url)',
    'new URL(1, import.meta.url)',
    'new URL(`../file.json`, import.meta.url)',
    'new URL(...paths, import.meta.url)',
    "new URL('../file.json', import.meta['url'])",
    "new URL('../file.json', import.meta.other)",
    "new URL('../file.json', base.url)",
    "new URL('../file.json', import.meta)",
    "new URL(('../file.json' as string), import.meta.url)",
  ])
    expect(
      matchModuleRelativeUrl(parser.parseExpression(source, { sourceType: 'module', plugins: ['typescript'] })),
    ).toBeNull();
});

test('shared identifier and import-meta guards require exact node kinds and names', () => {
  const identifier = parser.parseExpression('URL');
  expect(isNamedIdentifier(identifier, 'URL')).toBe(true);
  expect(isNamedIdentifier(identifier, 'url')).toBe(false);
  expect(isNamedIdentifier(parser.parseExpression("'URL'"), 'URL')).toBe(false);
  expect(isNamedIdentifier(undefined, 'URL')).toBe(false);
  expect(isNamedIdentifier(null, 'URL')).toBe(false);
  const meta = parser.parseExpression('import.meta', { sourceType: 'module' });
  expect(isImportMetaProperty(meta)).toBe(true);
  expect(isImportMetaProperty(identifier)).toBe(false);
  expect(isImportMetaProperty(undefined)).toBe(false);
  expect(isImportMetaProperty(null)).toBe(false);

  if (meta.type !== 'MetaProperty') throw new Error('Expected parsed import-meta fixture.');
  expect(isImportMetaProperty({ ...meta, meta: { ...meta.meta, name: 'new' } })).toBe(false);
  expect(isImportMetaProperty({ ...meta, property: { ...meta.property, name: 'other' } })).toBe(false);
});

const anchorFile = 'vida-agent/bin/bun.ts';

const anchorSource =
  "import { fileURLToPath } from 'node:url'; const bundleRoot=fileURLToPath(new URL('../',import.meta.url));";

function locator(tree: ReturnType<typeof parseModule>, index: number) {
  const declaration = tree.program.body[index];

  if (declaration?.type !== 'VariableDeclaration') throw new Error('Expected locator declaration fixture.');

  const binding = declaration.declarations[0];
  const call = binding?.init;

  if (!binding || call?.type !== 'CallExpression' || call.arguments[0]?.type !== 'NewExpression')
    throw new Error('Expected decoded URL fixture.');

  return { binding, url: call.arguments[0] };
}

test('directory anchor set owns only the original parsed URL locator node', () => {
  const tree = parseModule(anchorSource);

  const { url } = locator(tree, 1);
  const anchors = moduleDirectoryAnchorCalls(tree, anchorFile);
  expect(anchors.size).toBe(1);
  expect(anchors.has(url)).toBe(true);
  expect(anchors.has({ ...url })).toBe(false);
});

test('directory anchor facts retain every same-name const candidate in source order', () => {
  const tree = parseModule(anchorSource + " const otherRoot=fileURLToPath(new URL('../',import.meta.url));");
  const first = locator(tree, 1);
  const second = locator(tree, 2);
  second.binding.id = first.binding.id;

  const facts = moduleDeclarationFacts(tree);
  expect(facts.constIdentifierInitializers.get('bundleRoot')).toHaveLength(2);
  const anchors = moduleDirectoryAnchorCalls(tree, anchorFile, facts);
  expect(anchors.size).toBe(2);
  expect([...anchors][0]).toBe(first.url);
  expect([...anchors][1]).toBe(second.url);
});

test('directory anchor facts deny a foreign Program and reuse the same Program facts', () => {
  const tree = parseModule(anchorSource);
  const foreignTree = parseModule(anchorSource);
  const facts = moduleDeclarationFacts(tree);

  expect(moduleDeclarationFacts(tree, facts)).toBe(facts);
  expect(moduleDeclarationFacts(tree.program, facts)).toBe(facts);
  expect(moduleDirectoryAnchorCalls(tree, anchorFile, facts).size).toBe(1);
  expect(moduleDirectoryAnchorCalls(foreignTree, anchorFile, facts).size).toBe(0);
  expect(moduleDeclarationFacts(parser.parseExpression('bundleRoot'), facts).program).toBeNull();
});

test('admitted import scan reads direct module declarations once per parsed invocation', () => {
  let directModuleBodyScans = 0;

  const countingParser: typeof parser = {
    ...parser,
    parse: (...args: Parameters<typeof parser.parse>): ReturnType<typeof parser.parse> => {
      const tree = parser.parse(...args);

      const body = tree.program.body;

      for (const property of [Symbol.iterator, 'some'] as const) {
        const method = body[property];

        Object.defineProperty(body, property, {
          configurable: true,
          get() {
            directModuleBodyScans += 1;

            return method;
          },
        });
      }

      return tree;
    },
  };

  const scanned = scanAdmittedRuntimeImports(anchorSource + " require('node:fs');", countingParser, anchorFile);
  expect(scanned).toEqual(['node:url', 'node:fs']);
  expect(directModuleBodyScans).toBe(1);
});

test('module value binding facts keep roots, runtime declarations, patterns and erased declarations distinct', () => {
  const has = (source: string) => moduleHasValueBinding(parseModule(source), 'URL');

  const pattern = parseModule('const { nested: { URL }, values: [first, ...rest], defaulted = fallback } = input;')
    .program.body[0];

  if (pattern?.type !== 'VariableDeclaration') throw new Error('Expected binding pattern fixture.');
  expect(runtimeBindingNames(pattern.declarations[0]!.id)).toEqual(['URL', 'first', 'rest', 'defaulted']);

  for (const source of [
    "import { Other as URL } from 'source';",
    'const { nested: { URL } } = input;',
    'function URL() {}',
    'class URL {}',
    'enum URL { Value }',
    'namespace URL {}',
    "import URL = require('source');",
  ])
    expect(has(source), source).toBe(true);

  for (const source of [
    "import { URL as Renamed } from 'source';",
    "import type { URL } from 'source';",
    "import { type URL } from 'source';",
    'declare const URL: unknown;',

    'declare function URL(): void;',
    'declare class URL {}',
    'declare enum URL { Value }',
    'declare namespace URL {}',
    "import type URL = require('source');",
    'function outer() { const URL = foreignURL; }',
  ])
    expect(has(source), source).toBe(false);

  const importFacts = moduleDeclarationFacts(
    parseModule(
      "import defaultThing, { fileURLToPath, fileURLToPath as decode, type URL } from 'node:url'; import * as namespace from 'other'; import type { URL as TypesURL } from 'types';",
    ),
  );

  expect([...importFacts.valueBindings]).toEqual(['defaultThing', 'fileURLToPath', 'decode', 'namespace']);
  expect(importFacts.namedImports).toEqual([
    { source: 'node:url', importedName: 'fileURLToPath', localName: 'fileURLToPath' },
    { source: 'node:url', importedName: 'fileURLToPath', localName: 'decode' },
  ]);
  expect(hasExactValueImportBinding(importFacts, 'node:url', 'fileURLToPath', 'fileURLToPath')).toBe(true);
  expect(hasExactValueImportBinding(importFacts, 'other', 'fileURLToPath', 'fileURLToPath')).toBe(false);

  const aliasedImportFacts = moduleDeclarationFacts(
    parser.parse("import { fileURLToPath as decode } from 'node:url';", { sourceType: 'module' }),
  );

  expect(hasExactValueImportBinding(aliasedImportFacts, 'node:url', 'fileURLToPath', 'decode')).toBe(true);
  expect(hasExactValueImportBinding(aliasedImportFacts, 'node:url', 'fileURLToPath', 'fileURLToPath')).toBe(false);

  const parsed = parser.parse('const URL = 1;', { sourceType: 'module' });
  expect(moduleHasValueBinding(parsed.program, 'URL')).toBe(true);
  expect(moduleHasValueBinding(parser.parseExpression('URL'), 'URL')).toBe(false);
});

const directoryFile = 'vida-agent/bin/bun.mjs';
const directoryImport = "import { fileURLToPath } from 'node:url';\n";
const directoryDeclaration = "const bundleRoot = fileURLToPath(new URL('../', import.meta.url));";

test('type-only and aliased URL imports do not suppress owned module directory anchors', () => {
  for (const [declaration, imports] of [
    ["import type { URL } from 'source';", ['node:url']],
    ["import { type URL } from 'source';", ['node:url']],
    ["import { URL as Renamed } from 'source';", ['node:url', 'source']],
    ['declare const URL: unknown;', ['node:url']],

    ["import { Other as URL } from 'source';", ['node:url', 'source', '../']],
  ] as const) {
    const source =
      "import { fileURLToPath } from 'node:url'; " +
      declaration +
      " const bundleRoot=fileURLToPath(new URL('../',import.meta.url));";

    expect(scan(source, anchorFile), declaration).toEqual([...imports]);
  }
});

const requireBindings = [
  'class require {}; require(destination);',

  'const { require } = source; require(destination);',
  'export default function require() {}; require(destination);',
];

for (const [title, source, imports] of [
  [
    'sealed admission ignores type-only imports and comments while retaining literal runtime imports',
    `import type {Foo} from './unexecuted.ts'; type Bar=import('./query-only.ts').Bar;
 // import(unsealedVariable)
 import './side-effect.mjs'; export { value } from './export.mjs'; export {} from './empty-export.mjs';

 export type {Type} from './type-export.ts';
 const next=()=>import('./lazy.mjs');`,
    ['./side-effect.mjs', './export.mjs', './empty-export.mjs', './lazy.mjs'],
  ],
  [
    'sealed admission allows ordinary URL validation and seals literal import-meta resources',
    `#!/usr/bin/env bun\nconst validator=new URL(destination); const resource=new URL('../schemas/example.json',import.meta.url);`,
    ['../schemas/example.json'],
  ],
  [
    'sealed admission follows literal require, createRequire aliases and runtime import-equals',
    `import {createRequire as makeRequire} from 'node:module';
 const load=makeRequire(import.meta.url); const alias=load; const a=alias('./local.cjs');
 const b=require('node:fs'); const c=makeRequire(import.meta.url)('yaml'); import d=require('./equals.cjs');`,
    ['node:module', './local.cjs', 'node:fs', 'yaml', './equals.cjs'],
  ],
  [
    'sealed admission treats imported assertion require as a sealed ordinary function',
    "import { requireRelease as require } from './assert.mjs'; require(condition, 'message');",
    ['./assert.mjs'],
  ],
  [
    'sealed admission retains literal optional and computed-property resolver edges',
    "require?.('node:fs'); require['resolve']('yaml'); require.resolve?.('./local.cjs');",
    ['node:fs', 'yaml', './local.cjs'],
  ],
  ...requireBindings.map((source) => ['new review accepts module value binding: ' + source, source, []] as const),
] as const)
  test(title, () => {
    expect(scan(source)).toEqual([...imports]);
  });

const optionalLoaders = [
  ['computed resolver property', "require['resolve'](destination);"],
  ['optional loader', 'require?.(destination);'],
  ['optional resolver', 'require.resolve?.(destination);'],
  ['dynamic resolver member', 'require[method](destination);'],
] as const;

const malformedUrls = [
  'new URL(String(import.meta.url), ordinaryBase)',
  "new URL('../file.json', wrap(import.meta.url))",
  "new URL('../file.json', import.meta.url, 0)",
  "new URL('../file.json', import.meta)",
];

for (const [title, denials, controls] of [
  [
    'shared URL shape retains recursive malformed resource denial',
    malformedUrls.map(
      (source) => [source, 'forward candidate admission: computed module resource is unsealed'] as const,
    ),

    [["new Other('../file.json', import.meta.url)", []]],
  ],
  [
    'sealed admission rejects actual computed runtime imports and computed module resources',
    [
      ['const next=()=>import(destination);', 'computed runtime import is unsealed'],
      ['const resource=new URL(destination,import.meta.url);', 'computed module resource is unsealed'],
    ],
    [],
  ],
  [
    'sealed admission rejects computed require and createRequire-alias module arguments',
    [
      ['const a=require(destination);', unsealed],
      [
        "import {createRequire} from 'node:module';const load=createRequire(import.meta.url);load(destination);",
        unsealed,
      ],
    ],
    [],
  ],
  [
    'type-only and ambient require declarations preserve global loader checks',
    [['declare const require: unknown; require(destination);', unsealed]],
    [["import type { require } from './types.ts'; require('node:fs');", ['node:fs']]],
  ],
  ...optionalLoaders.map(
    ([label, source]) => ['sealed admission rejects unverified ' + label, [[source, 'computed require']], []] as const,
  ),
] as const)
  test(title, () => {
    for (const [source, error] of denials) expect(() => scan(source), source).toThrow(error);

    for (const [source, imports] of controls) expect(scan(source), source).toEqual([...imports]);
  });

test.each([0, 1, 32])('loader closure preserves source order across %i reverse-declared aliases', (length) => {
  const aliases = Array.from({ length }, (_, index) => `const alias${index}=alias${index + 1};`).join('\n');

  const source = `alias0('./before.cjs');
${aliases}
const alias${length}=makeRequire(import.meta.url);
import {createRequire as makeRequire} from 'node:module';
alias${length}('./after.cjs');`;

  expect(scan(source)).toEqual(['./before.cjs', 'node:module', './after.cjs']);
  expect(() => scan(source + '\nalias0(destination);')).toThrow(unsealed);
});

test.each([
  [
    "var left=right;var right=left;var right=makeRequire(import.meta.url);left('./left.cjs');right('./right.cjs');",
    ['node:module', './left.cjs', './right.cjs'],
  ],
  ["var left=right;var right=left;left('./unseeded.cjs');", ['node:module']],
  [
    "const load=makeRequire(import.meta.url);var alias=load;var alias=load;alias('./once.cjs');",
    ['node:module', './once.cjs'],
  ],
  ["let empty;const {load}=other;empty('./empty.cjs');load('./destructured.cjs');", ['node:module']],
] as const)('loader closure handles cycles, duplicate edges and non-loader declarations: %s', (body, imports) => {
  expect(scan("import {createRequire as makeRequire} from 'node:module';" + body)).toEqual([...imports]);
});

const formatted = nativeSource.replace(
  'function loadWindowsNativeBinding()',
  '// Cache identity\n\nfunction loadWindowsNativeBinding()',
);

for (const [title, baseline, variants] of [
  ['sealed admission supports the maintained attested fs-safe root and native identity flow', true, [nativeSource]],
  ['sealed native admission ignores formatting at the Windows qualification boundary', false, [formatted]],
  [
    'unprotected assignment patterns and member mutations preserve native imports',
    false,

    [
      '({ value: unrelated } = foreignBindings);',
      '[unrelated] = foreignBindings;',
      'unrelated.loader.value = foreignBinding; unrelated.loader.value++;',
    ].map((suffix) => nativeSource + '\n' + suffix),
  ],
] as const)
  test(title, () => {
    for (const source of variants) {
      if (baseline) expect(() => scan(source, 'foreign.ts')).toThrow(unsealed);
      else expect(source).not.toBe(nativeSource);
      expect(scanNative(source)).toEqual(nativeImports);
    }
  });

for (const [title, before, after, expectedOccurrences] of [
  ...nativeDenials.map(([label, ...change]) => ['sealed native admission rejects ' + label, ...change] as const),
  ...abiSelectors.map(
    ([before, after]) => ['new review rejects altered ABI selector: ' + after, before, after, 1] as const,
  ),
])
  test(title, () => {
    expect(nativeSource.split(before).length - 1).toBe(expectedOccurrences);
    const changed = nativeSource.replaceAll(before, after);
    expect(changed).not.toBe(nativeSource);
    expect(() => scanNative(changed)).toThrow(unsealed);
  });

for (const [title, suffix] of nativeAdditions)
  test(title, () => {
    expect(() => scanNative(nativeSource + '\n' + suffix)).toThrow(unsealed);
  });

for (const [name, next, replacement] of [
  [
    'fsSafePackageTreeHash',
    '\nfunction matchesAttestedNativeBinding(',

    'function fsSafePackageTreeHash(root: string, nativeTarget: string): string { return fsSafePackageTreeSha256ByNativeTarget[nativeTarget]!; }\n',
  ],
  [
    'readFsSafePackageFile',
    '\nfunction resolveFsSafePackageRoot(',
    'function readFsSafePackageFile(root: string, relative: string): Buffer { return Buffer.from("unverified"); }\n',
  ],
] as const)
  test('sealed native admission rejects unverified ' + name, () => {
    const marker = 'function ' + name + '(';
    expect(nativeSource.split(marker).length - 1).toBe(1);
    const start = nativeSource.indexOf(marker);
    const end = nativeSource.indexOf(next, start);
    expect(end).toBeGreaterThan(start);
    const original = nativeSource.slice(start, end);
    const changed = nativeSource.replace(original, replacement);
    expect(changed).not.toBe(nativeSource);
    expect(() => scanNative(changed)).toThrow(unsealed);
  });

for (const [file, declaration, relative] of [
  ['vida-agent/bin/bun.mjs', 'const bundleRoot', '../'],
  ['vida-agent/bin/bun.ts', 'const bundleRoot', '../'],
  ['vida-agent/bin/install.mjs', 'const bundleRoot', '../'],
  ['vida-agent/bin/install.ts', 'const bundleRoot', '../'],
  ['vida-agent/src/config/local-release-artifacts-boundary.ts', 'export const releaseRootDefault', '../../../../'],
] as const)
  test('owned module directory anchor is a locator rather than a file: ' + file, () => {
    const source = directoryImport + declaration + " = fileURLToPath(new URL('" + relative + "', import.meta.url));";
    expect(scan(source, file)).toEqual(['node:url']);
    expect(scan(source, 'foreign.mjs')).toEqual(['node:url', relative]);
    const changed = source.replace(relative, '../foreign.json');
    expect(scan(changed, file)).toEqual(['node:url', '../foreign.json']);
  });

for (const [label, source, imports] of [
  ['wrong binding', directoryImport + directoryDeclaration.replace('bundleRoot', 'otherRoot'), ['node:url']],
  ['missing decoder import', directoryDeclaration, []],
  ['wrong decoder import', directoryImport.replace('node:url', 'node:fs') + directoryDeclaration, ['node:fs']],
  [
    'aliased decoder',
    directoryImport.replace('fileURLToPath }', 'fileURLToPath as decode }') +
      directoryDeclaration.replace('fileURLToPath(', 'decode('),
    ['node:url'],
  ],
  ['shadowed URL', directoryImport + 'const URL = foreignURL;\n' + directoryDeclaration, ['node:url']],
  ['nested declaration', directoryImport + 'function nested() { ' + directoryDeclaration + ' }', ['node:url']],
  ['mutable binding', directoryImport + directoryDeclaration.replace('const ', 'let '), ['node:url']],
  [
    'multiple bindings',
    directoryImport + directoryDeclaration.replace('const bundleRoot =', 'const extra = 0, bundleRoot ='),
    ['node:url'],
  ],
] as const)
  test('directory anchor boundary preserves resource for ' + label, () => {
    expect(scan(source, directoryFile)).toEqual([...imports, '../']);
  });

test('directory anchor exemption preserves adjacent and nested file resources', () => {
  const source =
    directoryImport +
    directoryDeclaration +
    "\nfunction nested() { return new URL('../nested.json', import.meta.url); } const other = new URL('../other.json', import.meta.url);";

  expect(scan(source, directoryFile)).toEqual(['node:url', '../nested.json', '../other.json']);
  expect(() =>
    scan(directoryImport + directoryDeclaration.replace('import.meta.url', 'import.meta.other'), directoryFile),
  ).toThrow('computed module resource is unsealed');
});
