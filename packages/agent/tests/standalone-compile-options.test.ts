import { test } from 'bun:test';
import assert from 'node:assert/strict';
import manifest from '../package.json' with { type: 'json' };
import { standaloneCompileOptions } from '../tooling/build-standalone.ts';
import { assertStandalonePackageInputs } from '../tooling/maintained-source-inventory.ts';

test('standalone packaging rejects excluded build inputs before compilation', () => {
  const bytes = Buffer.from(JSON.stringify({ files: ['bin/**', '!bin/omitted.ts'] }));
  const inputs = [{ path: 'package.json' }, { path: 'bin/main.ts' }];
  assertStandalonePackageInputs(bytes, inputs);
  assert.throws(
    () => assertStandalonePackageInputs(bytes, [...inputs, { path: 'bin/omitted.ts' }]),
    /bin\/omitted\.ts/,
  );
});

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

  const commands = [...files].filter((file) => file.startsWith('bin/') && file.endsWith('.ts'));
  assert.ok(commands.includes('bin/vida-agent.ts'));
  let siblings = 0;

  for (const file of commands) {
    const source = await Bun.file(new URL('../' + file, import.meta.url)).text();

    for (const { path } of parser.scan(source.replace(/^#!.*/, '')).imports) {
      if (!path.startsWith('./')) continue;
      siblings++;
      const sibling = 'bin/' + path.slice(2);
      assert.ok(files.has(sibling) || files.has(sibling.replace(/\.js$/, '.ts')), file + ' requires ' + sibling);
    }
  }

  assert.ok(siblings > 0, 'No CLI sibling imports were scanned');
});
