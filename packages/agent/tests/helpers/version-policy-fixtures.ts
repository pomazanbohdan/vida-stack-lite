import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type normalizeLegacyReleaseDispatchIntent } from '../../../../tooling/agent/release-local.ts';
import { readPin } from '../../bin/bun.ts';

type CIDeliveryRequest = Parameters<typeof normalizeLegacyReleaseDispatchIntent>[0]['request'];

type CIDeliveryRequestBody = Omit<CIDeliveryRequest, 'request_id'>;

export const selectedBunPin = readPin();
export const historicalBunPin = '1.4.2';

export const digest = (value: string | Uint8Array): string =>
  new Bun.CryptoHasher('sha256').update(value).digest('hex');

export const json = <T extends object>(value: T): string => JSON.stringify(value, null, 2) + '\n';

export function writeFixture<T extends object>(root: string, relative: string, value: T): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.isBuffer(value) ? value : json(value));
}

export function seedPackage(root: string, version = '0.1.4') {
  const packageManifest = {
    name: 'vida-agent',
    version,
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    engines: { bun: selectedBunPin },
    packageManager: `bun@${selectedBunPin}`,
  };

  writeFixture(root, 'packages/agent/package.json', packageManifest);
  writeFixture(root, 'packages/agent/.bun-version', Buffer.from(`${selectedBunPin}\n`));

  return packageManifest;
}

export function deliveryRequest(operation_id: string, version: string): CIDeliveryRequest {
  const body: CIDeliveryRequestBody = {
    schema: 'VidaCIDeliveryRequest/v1',
    operation_id,
    version,
    repository_id: 'vida-agent',
    project_ids: ['agent'],
    target: 'bun-windows-x64',
    source_binding: 'a'.repeat(64),
  };

  return { ...body, request_id: digest(json(body)) };
}
