import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { structuredJsonValue, type CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';

export function ownedRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'vida-release-preparation-v465-'));
}

export function writeBytes(root: string, relative: string, bytes: Uint8Array): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

export function readJson(root: string, relative: string): CanonicalJsonValue {
  const value: unknown = JSON.parse(readFileSync(path.join(root, relative), 'utf8'));

  return structuredJsonValue(value);
}

export function makeManifest(version: string) {
  return {
    name: 'vida-agent',
    version,
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    engines: { bun: '1.4.2' },
    packageManager: 'bun@1.4.2',
    private: false,
  };
}
