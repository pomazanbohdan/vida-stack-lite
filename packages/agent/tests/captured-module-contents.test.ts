import { expect, test } from 'bun:test';
import { capturedImport } from './helpers/captured-import.ts';
import { capturedModuleContents } from '../tooling/captured-module-contents.js';
import { capturedModuleRequestPath } from '../tooling/bun-coverage-evidence.ts';

const value = 'unicode-é東京 🧪';

const load = capturedImport(
  (['js', 'ts'] as const).map(
    (loader) => ['value.' + loader, 'export default ' + JSON.stringify(value) + ';\n', loader] as const,
  ),
  (bytes, loader) => ({ loader, contents: capturedModuleContents(bytes, loader) }),
);

for (const loader of ['js', 'ts'] as const) {
  test(loader + ' captured module preserves native UTF-8 exports', async () => {
    const name = 'value.' + loader;
    const native = await load('native', name);
    const captured = await load('captured', name);
    expect(captured).toEqual(native);
    expect(captured).toHaveProperty('default', value);
  });
}

test('malformed UTF-8 is rejected before parsing captured text', () => {
  for (const loader of ['js', 'ts'] as const)
    expect(() => capturedModuleContents(Uint8Array.of(0xff), loader)).toThrow(TypeError);
});

test('binary modules retain their exact byte buffer', () => {
  const bytes = Uint8Array.of(0xff, 0x00, 0xfe);

  for (const loader of ['file', 'napi', 'wasm'] as const) expect(capturedModuleContents(bytes, loader)).toBe(bytes);
});

const captured = new Set([
  '/src/file.ts',
  '/src/file.ts?literal',
  '/src/file.ts#literal',
  '/src/file%3Fname.ts',
  'C:\\src\\file.ts',
]);

test.each([
  ['/src/file.ts', '/src/file.ts'],
  ['/src/file.ts?fresh=1', '/src/file.ts'],
  ['/src/file.ts?fresh=1?extra', '/src/file.ts'],
  ['/src/file.ts?fresh=1/../other.ts', '/src/file.ts'],
  ['/src/file.ts?literal', '/src/file.ts?literal'],
  ['/src/file.ts?literal?fresh=1', '/src/file.ts?literal'],
  ['/src/file.ts#literal', '/src/file.ts#literal'],
  ['/src/file.ts#fresh', '/src/file.ts#fresh'],
  ['/src/file%3Fname.ts?fresh=1', '/src/file%3Fname.ts'],
  ['/src/file?name.ts?fresh=1', '/src/file?name.ts?fresh=1'],
  ['/src/unbound.ts?fresh=1', '/src/unbound.ts?fresh=1'],
  ['?unbound', '?unbound'],
  ['C:\\src\\file.ts?fresh=1', 'C:\\src\\file.ts'],
  ['C:\\src\\file.ts?fresh=1\\..\\other.ts', 'C:\\src\\file.ts'],
] as const)('captured request preserves custody for %s', (request, expected) => {
  expect(capturedModuleRequestPath(request, captured)).toBe(expected);
});
