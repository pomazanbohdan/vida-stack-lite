const optionalLoaders = [
  ['computed resolver property', "require['resolve'](destination);"],
  ['optional loader', 'require?.(destination);'],
  ['optional resolver', 'require.resolve?.(destination);'],
  ['dynamic resolver member', 'require[method](destination);'],
] as const;

const factory = "import {createRequire as make} from 'node:module';";

const computed = [
  'const lookup = require.resolve;lookup(destination);',
  "const lookup = require?.['resolve'];const next = lookup;next?.(destination);",
  'const lookup = make(import.meta.url).resolve;lookup(destination);',
  'const load = make?.(import.meta.url);load(destination);',
  'make?.(import.meta.url)?.(destination);',
];

export const resolverCases = [
  ...optionalLoaders.map(
    ([label, source]) => ['sealed admission rejects unverified ' + label, [[source, 'computed require']], []] as const,
  ),
  [
    'resolver aliases retain literal dependencies in order without classifying ordinary functions',
    [],
    [
      [
        factory +
          `
        const direct = require.resolve;
        const alias = direct;
        const resolveLocal = make?.(import.meta.url)?.['resolve'];
        const load = make?.(import.meta.url);
        alias('./a.cjs'); resolveLocal?.('yaml'); load('node:fs');
        make?.(import.meta.url)?.('./b.cjs');
      `,
        ['node:module', './a.cjs', 'yaml', 'node:fs', './b.cjs'],
      ],
      ['const lookup = ordinary.resolve; lookup(destination);', []],
      ["const cache = require['cache']; const item = cache[key];", []],
      ["import type {createRequire as make} from 'node:module';const fn=make(url);fn(destination);", []],
      ["import { require } from './ordinary.ts'; const lookup=require.resolve;lookup(destination);", ['./ordinary.ts']],
    ],
  ],
  [
    'optional loader factories and resolver aliases use the same computed argument checks',
    [
      ['const indirect=alias; const alias=require[key]; indirect(1);', 'computed require member is unsealed'],
      ...computed.map((call) => [factory + call, 'computed require is unsealed'] as const),
    ],
    [],
  ],
] as const;
