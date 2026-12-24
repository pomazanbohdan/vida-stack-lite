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
  assert.deepEqual(scanForwardResources('new URL(destination)', parserValue), []);
  assert.deepEqual(scanForwardResources("new URL('../../schemas/example.json', import.meta.url)", parserValue), [
    '../../schemas/example.json',
  ]);
  assert.throws(
    () => scanForwardResources('new URL(resource, import.meta.url)', parserValue),
    /computed module resource/u,
  );
  assert.deepEqual(scanForwardResources('new URL(resource, base)', parserValue), []);
});
