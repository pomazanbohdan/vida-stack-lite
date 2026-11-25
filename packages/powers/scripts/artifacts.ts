import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateAgainstSchema, type Schema } from '../skills/vp-mode/scripts/schema.ts';
export type ArtifactRef = Readonly<{ path: string; sha256: string }>;
const artifactSchema: Schema = { type: 'object', properties: { path: { type: 'string', minLength: 1 }, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } }, required: ['path', 'sha256'], additionalProperties: false };
const sha = (bytes: Uint8Array | string): string => createHash('sha256').update(bytes).digest('hex');
function validate(value: unknown, schema: Schema): void { const errors = validateAgainstSchema(value, schema); if (errors.length) throw new Error(`SOURCE_PACKET_INVALID: ${errors.join('; ')}`); }
function check(condition: unknown, reason: string): asserts condition { if (!condition) throw new Error(`SOURCE_PACKET_INVALID: ${reason}`); }
function canonicalPath(path: string): string[] {
  const parts = path.split('/');
  check(parts.length > 0 && parts.every(part => part !== '' && part !== '.' && part !== '..' && !/[\\:\x00]/u.test(part)), 'noncanonical relative path');
  return parts;
}
async function safePath(root: string, path: string, createParents = false): Promise<string> {
  const parts = canonicalPath(path);
  const canonicalRoot = await realpath(root);
  let cursor = canonicalRoot;
  for (const [index, part] of parts.entries()) {
    cursor = join(cursor, part);
    let info;
    try { info = await lstat(cursor); } catch (error) {
      if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT')) throw error;
      if (index === parts.length - 1) return cursor;
      if (!createParents) return join(cursor, ...parts.slice(index + 1));
      await mkdir(cursor); info = await lstat(cursor);
    }
    check(!info.isSymbolicLink(), 'symlink traversal');
    check(index === parts.length - 1 ? info.isFile() : info.isDirectory(), 'nonregular artifact path');
  }
  return cursor;
}
export async function resolveArtifactPath(root: string, path: string, createParents = false): Promise<string> {
  return safePath(root, path, createParents);
}
export async function verifyArtifact(root: string, ref: ArtifactRef): Promise<Buffer> {
  validate(ref, artifactSchema);
  const path = await safePath(root, ref.path);
  const info = await lstat(path);
  check(info.isFile() && info.size <= 32 * 1024 * 1024, 'artifact size or type');
  const bytes = await readFile(path);
  check(bytes.length === info.size && sha(bytes) === ref.sha256, `stale artifact: ${ref.path}`);
  return bytes;
}
export async function sealArtifact(root: string, path: string, value: unknown): Promise<ArtifactRef> {
  const target = await safePath(root, path, true);
  const bytes = Buffer.from(JSON.stringify(value, null, 2) + '\n');
  check(bytes.length <= 32 * 1024 * 1024, 'artifact size');
  await writeFile(target, bytes, { flag: 'wx' });
  return Object.freeze({ path, sha256: sha(bytes) });
}
