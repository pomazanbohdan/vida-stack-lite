import assert from 'node:assert/strict';
import { expect } from 'bun:test';
import { pinnedEnvironment } from '../../bin/bun.ts';
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { ownedMutationFixture, packageRoot } from './run-entrypoint-shared.ts';

const checkBundleCache = () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-run-cache-owner-'));
  const bundleRoot = path.join(root, 'vida-agent');
  const entrypoint = path.join(bundleRoot, 'bin', 'run.ts');
  const fixture = ownedMutationFixture(root, 5_000, bundleRoot);
  const inherited = process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
  let completed = false;

  try {
    mkdirSync(path.dirname(entrypoint), { recursive: true });
    cpSync(path.join(packageRoot, '.bun-version'), path.join(bundleRoot, '.bun-version'));
    cpSync(path.join(packageRoot, 'package.json'), path.join(bundleRoot, 'package.json'));
    writeFileSync(
      entrypoint,
      'console.log(JSON.stringify({cache: process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH, entry: import.meta.url}));\n',
    );

    const derived = pinnedEnvironment(
      process.execPath,
      { BUN_RUNTIME_TRANSPILER_CACHE_PATH: undefined },
      packageRoot,
    ).BUN_RUNTIME_TRANSPILER_CACHE_PATH;

    assert.ok(derived);

    for (const cache of [derived, '0', path.join(root, 'explicit-cache')]) {
      process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = cache;
      const observed = fixture.invokeInspection([]);
      const expected = pinnedEnvironment(process.execPath, process.env, bundleRoot).BUN_RUNTIME_TRANSPILER_CACHE_PATH;
      expect(observed).toEqual({ cache: expected, entry: pathToFileURL(entrypoint).href });

      if (cache === derived) expect(observed.cache).not.toBe(derived);
      else expect(observed.cache).toBe(cache);
    }

    completed = true;
  } finally {
    if (inherited === undefined) delete process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH;
    else process.env.BUN_RUNTIME_TRANSPILER_CACHE_PATH = inherited;

    if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
    else process.stderr.write(`Retained failed or uncertain run cache fixture: ${root}\n`);
  }
};

export { checkBundleCache };
