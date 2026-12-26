import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import fc from 'fast-check';
import { install, installerProtectedFiles } from '../bin/install.ts';
import { assertProperty } from './helpers/assert-property.ts';
import { parameters } from './helpers/fuzz-boundary.ts';

const integer = fc.integer();
const nonString = fc.oneof(fc.constant(null), fc.boolean(), integer, fc.array(integer));
const invalidVersion = fc.oneof(nonString, fc.record({ version: fc.string() }));

const manifest = {
  name: 'vida-install-fuzz',
  packageManager: 'bun@' + Bun.version,
  engines: { bun: Bun.version },
};

test.each([
  [
    'non-object JSON roots',
    fc.oneof(nonString, fc.string()).map((value) => JSON.stringify(value)),
    /package\.json must contain an object/u,
  ],
  [
    'invalid engines containers',
    nonString.map((engines) => JSON.stringify({ ...manifest, engines })),
    /package\.json engines must contain an object/u,
  ],
  [
    'non-string Node or npm engines',
    fc
      .tuple(fc.constantFrom('node', 'npm'), invalidVersion)
      .map(([key, value]) => JSON.stringify({ ...manifest, engines: { ...manifest.engines, [key]: value } })),
    /package\.json engines\.node and engines\.npm must be strings/u,
  ],
  [
    'non-string dependency versions',
    invalidVersion.map((value) =>
      JSON.stringify({ ...manifest, dependencies: { valid: '1.0.0', 'test-dependency': value } }),
    ),
    /package\.json dependencies must map package names to version strings/u,
  ],
  ['incomplete JSON objects', fc.string({ maxLength: 60 }).map((key) => '{' + JSON.stringify(key) + ':'), SyntaxError],
] as const)('installer fuzz rejects %s before dispatch', (_name, malformed, expected) => {
  const root = mkdtempSync(path.join(realpathSync.native(os.tmpdir()), 'vida-installer-fuzz-'));

  try {
    for (const relative of installerProtectedFiles) {
      if (relative === 'package.json') continue;
      const file = path.join(root, relative);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, relative === '.bun-version' ? Bun.version + '\n' : '');
    }

    const manifestPath = path.join(root, 'package.json');
    const rejectDispatch = () => assert.fail('Malformed install manifest reached process dispatch');
    const options = { root, spawn: rejectDispatch, runBun: rejectDispatch };

    assertProperty(
      fc.property(malformed, (wire) => {
        writeFileSync(manifestPath, wire);
        assert.throws(() => install([], options), expected);
      }),
      parameters,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
