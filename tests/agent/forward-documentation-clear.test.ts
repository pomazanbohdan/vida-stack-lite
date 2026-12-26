import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { scanForwardResources } from '../../tooling/agent/controllers/forward-payload-runtime.ts';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const parserValue: unknown = createRequire(path.join(repo, 'packages/agent/package.json'))('@babel/parser');
function isParser(value: unknown): value is Parameters<typeof scanForwardResources>[1] {
  return typeof value === 'object' && value !== null && 'parse' in value && typeof value.parse === 'function';
}

void test('forward resource scan collects literal module URLs and rejects computed ones', () => {
  assert.ok(isParser(parserValue), 'package-owned Babel parser is unavailable');
  const source = [
    'new URL(destination)',
    "new URL('../../schemas/example.json', import.meta.url)",
    'new URL(resource, base)',
  ].join(';');
  assert.deepEqual(scanForwardResources(source, parserValue), ['../../schemas/example.json']);
  for (const computed of [
    'new URL(resource, import.meta.url)',
    "new URL('./a', import.meta['url'])",
    "new URL('./a', new URL('./dir/', import.meta.url))",
  ])
    assert.throws(() => scanForwardResources(computed, parserValue), /computed module resource/u);
});
