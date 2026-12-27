import { withTempRoot } from './helpers/temp-root.ts';
import { expect, test } from 'bun:test';
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import { createInitializationBundle } from './helpers/init-bundle.ts';
import {
  maintainedSourceInventory,
  runtimeManifestExecutableInventory,
  runtimeExecutableInventory,
  standaloneBuildInputInventory,
  selectMaintainedSourcePaths,
} from '../tooling/maintained-source-inventory.ts';

test.serial('package selection compiles patterns once per call and observes changed inputs', () => {
  const files = Object.freeze(['src/nested/b.ts', 'src/a.ts', 'src/a.ts', 'src/private/no.ts', 'bin/main.ts']);
  const patterns = ['src/**', 'bin/*.ts', '!src/private/**', 'src/a.ts', '!bin/unlisted.ts'];
  const originalRegExp = globalThis.RegExp;
  const observations: { selected: string[]; constructions: number }[] = [];
  let constructions = 0;
  globalThis.RegExp = new Proxy(originalRegExp, {
    construct(target, args, newTarget): RegExp {
      constructions += 1;
      const result: unknown = Reflect.construct(target, args, newTarget);

      if (!(result instanceof originalRegExp)) throw new Error('RegExp constructor returned a foreign value');

      return result;
    },
  });

  try {
    observations.push({ selected: selectMaintainedSourcePaths(files, patterns), constructions });
    patterns[0] = 'src/*.ts';
    patterns[1] = '!bin/**';
    const previous = constructions;
    observations.push({
      selected: selectMaintainedSourcePaths(files, patterns),
      constructions: constructions - previous,
    });
  } finally {
    globalThis.RegExp = originalRegExp;
  }

  expect(observations.map(({ selected }) => selected)).toEqual([
    ['bin/main.ts', 'src/a.ts', 'src/a.ts', 'src/nested/b.ts'],
    ['src/a.ts', 'src/a.ts'],
  ]);

  for (const observation of observations) expect(observation.constructions).toBe(3);
  expect(files).toEqual(['src/nested/b.ts', 'src/a.ts', 'src/a.ts', 'src/private/no.ts', 'bin/main.ts']);
});

test('package selection retains literal metacharacters, exclusions and repeated stateless matching', () => {
  const files = ['src/a+b.ts', 'src/ab.ts', 'src/a+bXts', 'src/deep/a+b.ts', 'src/a+b.ts'];
  expect(selectMaintainedSourcePaths(files, ['src/a+b.ts'])).toEqual(['src/a+b.ts', 'src/a+b.ts']);
  expect(selectMaintainedSourcePaths(files, ['src/*.ts', '!src/a+b.ts'])).toEqual(['src/ab.ts']);
  expect(selectMaintainedSourcePaths(files, ['!src/**'])).toEqual([]);
  expect(selectMaintainedSourcePaths(files, [])).toEqual([]);
  expect(selectMaintainedSourcePaths([], ['src/**'])).toEqual([]);
});

test('initialization resource copying preserves sources and excludes exact custody sidecars', () => {
  withTempRoot('vida-resource-copy-custody-', (root) => {
    const source = path.join(root, 'source'),
      destination = path.join(root, 'consumer'),
      uuid = '01234567-89ab-cdef-0123-456789abcdef',
      retained = ['schemas/public.json', 'schemas/.hidden.json', 'schemas/.public.json.cas.lock.extra/real.json'],
      excluded = [
        'schemas/.public.json.cas.lock',
        'schemas/.public.json.cas.lock.reclaim/owner.json',
        `schemas/..public.json.cas.lock.reclaim.${uuid}.released/owner.json`,
        'schemas/public.json.lock.reclaim/owner.json',
        `schemas/.vida-resource-lock-${'a'.repeat(64)}.lock.reclaim/owner.json`,
      ];

    const write = fixtureWriter(source);
    const inputs = [...retained, ...excluded];

    for (const file of inputs) write(file, `${file}\n`);

    const bundle = createInitializationBundle(source, destination, ['schemas']);

    for (const file of inputs) expect(readFileSync(path.join(source, file), 'utf8')).toBe(`${file}\n`);

    for (const file of retained) expect(readFileSync(path.join(bundle, file), 'utf8')).toBe(`${file}\n`);

    for (const file of excluded) expect(() => lstatSync(path.join(bundle, file))).toThrow(/ENOENT/);
  });
});

function fixtureWriter(root: string) {
  return (relative: string, contents: string): void => {
    const target = path.join(root, relative);
    mkdirSync(path.dirname(target), { recursive: true });
    writeFileSync(target, contents);
  };
}

function writeRuntimeInventoryFixture(write: ReturnType<typeof fixtureWriter>): void {
  write('package.json', JSON.stringify({ files: ['src/**'], bin: {} }));
  write('src/host.ts', 'export const host = true;\n');
  write('tooling/maintained-source-inventory.ts', 'export {};\n');
  write('schemas/.x.schema.json', '{"title":"real hidden schema"}\n');
  write('schemas/.ordinary-hidden/kept.schema.json', '{"title":"ordinary hidden source"}\n');
  write('schemas/.x.schema.json.cas.lock.reclaim.extra/owner.json', '{"title":"ordinary lookalike"}\n');
  write('schemas/foo.schema.json', '{"title":"ordinary schema"}\n');
  write('schemas/foo.schema.json.lock.reclaim.extra/owner.json', '{"title":"ordinary lock lookalike"}\n');
  write('TESTING.md', 'testing input\n');
  write('.bun-version', '1.4.2\n');
  write('bun.lock', '{}\n');
  write('bunfig.toml', '[install]\n');
  write('tooling/build-standalone.ts', 'export {};\n');
  write('tooling/standalone-dependency-capture.ts', 'export {};\n');
  write('tooling/pack-sdk.ts', 'export {};\n');
  write('tooling/owned-staging.ts', 'export {};\n');
  write('tooling/owned-cleanup-completion.ts', 'export {};\n');
  write('instructions/runtime.md', 'runtime instruction\n');
  write('templates/agent.md', 'agent template\n');

  for (const file of ['documentation/transition-proof.js', 'index.js', 'runtime.js', 'trusted-host.js'])
    write(`dist/src/${file}`, 'export {};\n');
  write('dist/schemas/runtime.schema.json', '{"title":"dist schema"}\n');
}

test('runtime inventory rejects a lost source and reports only relative failure context', () => {
  withTempRoot('inventory-loss-', (root) => {
    const write = fixtureWriter(root);
    write('package.json', JSON.stringify({ files: ['src/**'] }));
    write('src/host.ts', 'export {};');
    const access = requireSafeRepositoryAccess(root);
    const missing = 'tooling/maintained-source-inventory.ts';
    expect(() => runtimeExecutableInventory(root)).toThrow(
      expect.objectContaining({ cause: { file: missing, probe: 'ENOENT' } }),
    );
    write(missing, 'export {};');
    expect(() =>
      runtimeExecutableInventory(root, 'source', {
        ...access,
        fileExists(file, label) {
          if (file === 'src/host.ts' && label === 'runtime inventory presence') return false;

          return access.fileExists(file, label);
        },
      }),
    ).toThrow(expect.objectContaining({ cause: { file: 'src/host.ts', probe: 'access-denied-or-absent' } }));
  });
});

test('runtime executable inventory excludes lock reclaim metadata while retaining hidden schema sources', () => {
  withTempRoot('vida-runtime-inventory-cas-', (root) => {
    const write = fixtureWriter(root);
    writeRuntimeInventoryFixture(write);
    const uuid = '01234567-89ab-cdef-0123-456789abcdef';

    const metadata = [
      `schemas/.x.schema.json.cas.lock.reclaim/owner.json`,
      `schemas/..x.schema.json.cas.lock.reclaim.${uuid}.released/owner.json`,
      `schemas/..x.schema.json.cas.lock.reclaim.${uuid}.reclaimed/owner.json`,
      'schemas/foo.schema.json.lock.reclaim/owner.json',
      `schemas/.foo.schema.json.lock.reclaim.${uuid}.released/owner.json`,
      `schemas/.foo.schema.json.lock.reclaim.${uuid}.reclaimed/owner.json`,
      `schemas/.vida-resource-lock-${'a'.repeat(64)}.lock.reclaim/owner.json`,
    ];

    const ownerBytes = Buffer.from(
      `{"schema":"SafeRepositoryAccessReclaimGuard/v1","owner_pid":${process.pid},"owner_token":"${uuid}"}\n`,
    );

    for (const file of metadata) write(file, ownerBytes.toString());

    const snapshot = (file: string) => {
      const target = path.join(root, file);
      const { dev, ino, size, mtimeNs } = lstatSync(target, { bigint: true });

      return { file, bytes: readFileSync(target), dev, ino, size, mtimeNs };
    };

    const retainedSources = [
      'schemas/.x.schema.json',
      'schemas/.ordinary-hidden/kept.schema.json',
      'schemas/.x.schema.json.cas.lock.reclaim.extra/owner.json',
      'schemas/foo.schema.json',
      'schemas/foo.schema.json.lock.reclaim.extra/owner.json',
    ];

    const inputs = [...metadata, ...retainedSources];
    const before = inputs.map(snapshot);
    const inventory = runtimeExecutableInventory(root, 'source');
    const standaloneInputs = standaloneBuildInputInventory(root);
    const expectedSchemas = [...retainedSources].sort();

    for (const files of [inventory, standaloneInputs]) {
      expect(files).toContain('src/host.ts');
      expect(files.filter((file) => file.startsWith('schemas/'))).toEqual(expectedSchemas);
    }

    // bin/bun.ts imports this leaf directly; it must reach the native payload.
    expect(standaloneInputs).toContain('tooling/owned-cleanup-completion.ts');
    expect(standaloneInputs).toContain('instructions/runtime.md');
    expect(standaloneInputs).toContain('templates/agent.md');
    expect(standaloneInputs).toContain('dist/src/index.js');
    expect(standaloneInputs).toContain('dist/schemas/runtime.schema.json');

    expect(inputs.map(snapshot)).toEqual(before);
  });
});

test('maintained bin inventory lists each directory once for MJS and TS sources', () => {
  withTempRoot('maintained-source-inventory-', (root) => {
    const write = fixtureWriter(root);

    write('package.json', JSON.stringify({ files: ['bin/**', '!bin/excluded/**'], bin: { vida: './bin/z.ts' } }));

    for (const file of ['bin/a.mjs', 'bin/z.ts', 'bin/nested/c.ts', 'bin/excluded/x.ts']) write(file, 'export {};\n');
    write('bin/readme.md', 'ignored\n');
    const safeAccess = requireSafeRepositoryAccess(root);
    const counts = new Map<string, number>();

    const access = {
      ...safeAccess,
      listFiles(target: string, label: string): readonly string[] {
        if (target === 'bin' || target.startsWith('bin/')) counts.set(target, (counts.get(target) ?? 0) + 1);

        return safeAccess.listFiles(target, label);
      },
    };

    const inventory = maintainedSourceInventory(root, access);
    expect(inventory.binSources).toEqual(['bin/a.mjs', 'bin/nested/c.ts', 'bin/z.ts']);
    expect(inventory.publicBinSources).toEqual(['bin/z.ts']);
    expect([...counts.entries()].sort(([left], [right]) => left.localeCompare(right))).toEqual([
      ['bin', 1],
      ['bin/excluded', 1],
      ['bin/nested', 1],
    ]);
    expect(inventory.repositoryOnlySources).toEqual(['bin/excluded/x.ts']);

    const manifest = Buffer.from(
      JSON.stringify({
        files: ['bin/**', '!bin/z.ts'],
        bin: { vida: './bin/z.ts' },
      }),
    );

    const excluded = maintainedSourceInventory(root, access, manifest);
    expect(excluded.binSources).not.toContain('bin/z.ts');
    expect(excluded.missingPackageSources).toContain('bin/z.ts');
    expect(
      runtimeManifestExecutableInventory([{ path: 'bin/z.ts' }, { path: 'bin/a.mjs' }, { path: 'bin/readme.md' }]),
    ).toEqual(['bin/a.mjs', 'bin/z.ts']);
  });
});

test('historical executable inventory preserves only tooling paths present in its selected manifest', () => {
  const nativeTool = 'tooling/maintained-source-inventory.ts';
  const historicalTool = 'tooling/maintained-source-inventory.mjs';
  expect(runtimeManifestExecutableInventory([{ path: nativeTool }, { path: 'tooling/unrelated.ts' }])).toEqual([
    nativeTool,
  ]);
  expect(runtimeManifestExecutableInventory([{ path: historicalTool }])).toEqual([historicalTool]);
  expect(runtimeManifestExecutableInventory([{ path: nativeTool }, { path: historicalTool }])).toEqual([
    historicalTool,
    nativeTool,
  ]);
  expect(runtimeManifestExecutableInventory([{ path: 'src/config/runtime-config.ts' }])).toEqual([
    'src/config/runtime-config.ts',
  ]);
});

test('captured inventory manifest selects Source without reopening a changed package file', () => {
  withTempRoot('vida-captured-inventory-', (root) => {
    mkdirSync(path.join(root, 'src'));
    mkdirSync(path.join(root, 'bin'));
    writeFileSync(path.join(root, 'src/first.ts'), 'export function first() {}');
    writeFileSync(path.join(root, 'src/second.ts'), 'export function second() {}');
    const captured = Buffer.from(JSON.stringify({ files: ['src/first.ts'], bin: {} }));
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ files: ['src/second.ts'], bin: {} }));
    expect(maintainedSourceInventory(root, undefined, captured).mutationSources).toEqual(['src/first.ts']);
    expect(maintainedSourceInventory(root).mutationSources).toEqual(['src/second.ts']);
  });
});
