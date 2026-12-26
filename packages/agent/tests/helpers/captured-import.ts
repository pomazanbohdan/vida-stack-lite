import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { afterAll, beforeAll, expect } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

type Captured = Bun.OnLoadResultObject | { loader: 'js' | 'ts'; contents: string | Uint8Array };

export function capturedImport<Loader extends string>(
  cases: readonly (readonly [string, string, Loader])[],
  capture: (bytes: Uint8Array, loader: Loader) => Captured,
) {
  let directory = '';
  const loaded = new Set<string>();
  const file = (surface: 'native' | 'captured', name: string) => join(directory, surface, name);

  beforeAll(() => {
    directory = mkdtempSync(join(tmpdir(), 'vida-captured-'));
    const owned = new Map<string, Loader>();

    for (const surface of ['native', 'captured'] as const) {
      mkdirSync(join(directory, surface), { mode: 0o700 });

      for (const [name, source, loader] of cases) {
        const target = file(surface, name);
        writeFileSync(target, source, { flag: 'wx', mode: 0o600 });

        if (surface === 'captured') owned.set(target, loader);
      }
    }

    // Restrict this persistent plugin to the owned files. Global resets break unrelated plugins.
    const paths = [...owned.keys()].map((path) => path.replace(/[|\\{}()[\]^$+?.*]/gu, '\\$&'));
    const filter = new RegExp('^(?:' + paths.join('|') + ')$', 'u');
    Bun.plugin({
      name: 'captured-import-' + directory.slice(-12),
      setup(build) {
        build.onLoad({ filter }, ({ path }) => {
          const loader = owned.get(path);

          if (loader === undefined) throw new Error('Unowned import ' + path);
          const result = capture(readFileSync(path), loader);
          loaded.add(path);

          return result;
        });
      },
    });
  });
  afterAll(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });

  return async (surface: 'native' | 'captured', name: string) => {
    const path = file(surface, name);
    const url = pathToFileURL(path).href;
    const value: unknown = name.endsWith('.json') ? await import(url, { with: { type: 'json' } }) : await import(url);
    expect(loaded.has(path), name).toBe(surface === 'captured');

    if (!isRecord(value)) throw new Error('Expected module namespace for ' + name);

    return value;
  };
}
