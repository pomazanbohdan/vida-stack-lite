import { describe, expect, test } from 'bun:test';
import { capturedImport } from './helpers/captured-import.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { capturedJsonModule } from '../tooling/captured-json-module.js';

const cases = [
  ['object', '{"value":2,"kebab-key":"k","1":4,"default":"nested","__proto__":{"unsafe":true},"__esModule":"owned"}'],
  ['object-marker', '{"__esModule":true,"value":3}'],
  ['array', '[1,2]'],
  ['number', '7'],
  ['boolean', 'false'],
  ['string', '"text"'],
  ['null', 'null'],
] as const;

const load = capturedImport(
  cases.map(([name, source]) => [name + '.json', source, 'json'] as const),
  capturedJsonModule,
);

const importJson = (surface: 'native' | 'captured', name: string) => load(surface, name + '.json');

describe('captured JSON runtime-object parity', () => {
  test.each(cases.map(([name]) => name))('%s namespace matches native JSON import', async (name) => {
    const [nativeNamespace, capturedNamespace] = await Promise.all([
      importJson('native', name),
      importJson('captured', name),
    ]);

    expect({ ...capturedNamespace }).toStrictEqual({ ...nativeNamespace });
  });

  test('object default collision and __proto__ remain data without unsafe evaluation', async () => {
    const captured = await importJson('captured', 'object');
    expect(captured.default).toEqual(JSON.parse(cases[0][1]));
    expect(captured.default).toHaveProperty('default', 'nested');
    const capturedDefault: unknown = captured.default;

    expect(isRecord(capturedDefault) && Object.hasOwn(capturedDefault, '__proto__')).toBe(true);
    expect(captured['__proto__']).toEqual({ unsafe: true });
    expect(captured.__esModule).toBe('owned');
  });

  test('invalid JSON and invalid UTF-8 fail closed', () => {
    expect(() => capturedJsonModule(new TextEncoder().encode('{"broken":}'))).toThrow(SyntaxError);
    expect(() => capturedJsonModule(Uint8Array.of(0xff, 0xfe))).toThrow(TypeError);
  });
});
