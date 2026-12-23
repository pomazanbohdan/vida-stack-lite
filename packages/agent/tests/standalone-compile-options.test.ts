import { test } from 'bun:test';
import assert from 'node:assert/strict';
import { standaloneCompileOptions } from '../tooling/build-standalone.ts';

test('standalone compiles with Bun 1.5 AOT and every autoload disabled', () => {
  assert.deepEqual(standaloneCompileOptions('output/vida-agent.exe'), {
    aot: true,
    aotAllowCodeFromDisk: true,
    outfile: 'output/vida-agent.exe',
    autoloadDotenv: false,
    autoloadBunfig: false,
    autoloadPackageJson: false,
    autoloadTsconfig: false,
  });
});
