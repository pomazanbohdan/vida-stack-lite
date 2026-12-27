import { createHash } from 'node:crypto';

export function fixtureSha256(value: string | Uint8Array): string {
  return createHash('sha256').update(value).digest('hex');
}
