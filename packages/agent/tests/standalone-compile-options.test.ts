import { test } from 'bun:test';
import assert from 'node:assert/strict';
import manifest from '../package.json' with { type: 'json' };
import { standaloneCompileOptions } from '../tooling/build-standalone.ts';

test('standalone retains the Bun interpreter for child commands with every autoload disabled', () => {
  assert.deepEqual(standaloneCompileOptions('output/vida-agent.exe'), {
    outfile: 'output/vida-agent.exe',
    autoloadDotenv: false,
    autoloadBunfig: false,
    autoloadPackageJson: false,
    autoloadTsconfig: false,
  });
});

test('packaged CLI modules include their sibling imports', async () => {
  const files = new Set(manifest.files);
  const parser = new Bun.Transpiler({ loader: 'ts' });

  for (const file of files) {
    if (!file.startsWith('bin/') || !file.endsWith('.ts')) continue;
    const source = await Bun.file(new URL('../' + file, import.meta.url)).text();

    for (const { path } of parser.scan(source.replace(/^#!.*/, '')).imports) {
      if (!path.startsWith('./')) continue;
      const sibling = 'bin/' + path.slice(2);
      assert.ok(files.has(sibling) || files.has(sibling.replace(/\.js$/, '.ts')), file + ' requires ' + sibling);
    }
  }
});
