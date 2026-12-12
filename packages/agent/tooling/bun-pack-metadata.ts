import { createHash } from 'node:crypto';
import { closeSync, fstatSync } from 'node:fs';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createZstdDecompress } from 'node:zlib';
import { openRootFileSync, readFileDescriptorBoundedSync } from '@openclaw/fs-safe/advanced';
import { entries } from 'tar';

type BunPackFile = { path: string; size: number };

export type BunPackEntry = {
  name: string;
  version: string;
  filename: string;
  integrity: string;
  files: BunPackFile[];
};

const maxArchiveBytes = 256 * 1024 * 1024;
const maxFiles = 20_000;
const maxFileBytes = 64 * 1024 * 1024;
const maxNativeAssetBytes = 240 * 1024 * 1024;
const maxExpandedBytes = 512 * 1024 * 1024;
const maxManifestBytes = 1024 * 1024;
const maxDecompressionRatio = 1000;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function canonicalPackagePath(value: string): string {
  if (
    value.includes('\\') ||
    value.startsWith('/') ||
    value.includes('\0') ||
    path.posix.normalize(value) !== value ||
    !value.startsWith('package/')
  )
    throw new Error(`Bun package archive path is not canonical: ${value}`);
  const relative = value.slice('package/'.length);

  if (!relative || relative.split('/').some((part) => part === '' || part === '.' || part === '..'))
    throw new Error(`Bun package archive path is not canonical: ${value}`);

  return relative;
}

/** Reads typed package metadata from the exact Bun-produced archive bytes. */
export async function readBunPackMetadata(input: {
  archive: string;
  name: string;
  version: string;
  filename: string;
  nativeTarget?: string;
}): Promise<BunPackEntry[]> {
  const { archive, filename } = input;

  if (!path.isAbsolute(archive)) throw new Error('Bun package archive path must be absolute');

  if (!filename || path.basename(filename) !== filename || filename !== path.basename(archive))
    throw new Error('Bun package archive filename differs');
  const bytes = readBunArchive(archive);

  return readBunPackBytes({ ...input, bytes });
}

/** Capture one bounded archive image without following links. */
export function readBunArchive(archive: string): Buffer {
  if (!path.isAbsolute(archive)) throw new Error('Bun package archive path must be absolute');

  const opened = openRootFileSync({
    absolutePath: archive,
    rootPath: path.dirname(archive),
    boundaryLabel: 'Bun package archive',
    maxBytes: maxArchiveBytes,
    rejectHardlinks: true,
    rejectSymlinks: true,
    allowedType: 'file',
  });

  if (!opened.ok) throw new Error(`Bun package archive rejected (${opened.reason})`, { cause: opened.error });
  let bytes: Buffer;

  try {
    const before = fstatSync(opened.fd, { bigint: true });

    if (!before.isFile() || before.nlink !== 1n || before.size <= 0n || before.size > BigInt(maxArchiveBytes))
      throw new Error('Bun package archive exceeds its size limit');
    bytes = readFileDescriptorBoundedSync(opened.fd, maxArchiveBytes);
    const after = fstatSync(opened.fd, { bigint: true });

    if (
      !after.isFile() ||
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.nlink !== before.nlink ||
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs ||
      bytes.length !== Number(before.size)
    )
      throw new Error('Bun package archive changed during bounded read');
  } finally {
    closeSync(opened.fd);
  }

  return bytes;
}

/** Verify compression completion on the same captured bytes used for archive inspection. */
export async function verifyArchiveCompression(bytes: Buffer): Promise<void> {
  const gzip = bytes[0] === 0x1f && bytes[1] === 0x8b;
  const zstd = bytes[0] === 0x28 && bytes[1] === 0xb5 && bytes[2] === 0x2f && bytes[3] === 0xfd;

  if (!gzip && !zstd) return;
  // tar 8 can stop at tar EOF before the compressed stream is complete.
  let expanded = 0;
  await pipeline(
    Readable.from([bytes]),
    gzip ? createGunzip() : createZstdDecompress(),
    new Writable({
      write(chunk: Buffer, _encoding, callback) {
        expanded += chunk.length;
        callback(
          expanded > bytes.length * maxDecompressionRatio
            ? new Error('Bun package archive decompression ratio exceeded')
            : null,
        );
      },
    }),
  );
}

/** Reads metadata and verifies the manifest in already captured archive bytes. */
export async function readBunPackBytes(input: {
  bytes: Buffer;
  name: string;
  version: string;
  filename: string;
  nativeTarget?: string;
  manifest?: Buffer;
}): Promise<BunPackEntry[]> {
  const { bytes, name, version, filename, nativeTarget } = input;

  if (!Buffer.isBuffer(bytes) || bytes.length === 0 || bytes.length > maxArchiveBytes)
    throw new Error('Bun package archive exceeds its size limit');

  if (!filename || path.basename(filename) !== filename) throw new Error('Bun package archive filename differs');

  const nativeAsset =
    nativeTarget === undefined
      ? undefined
      : nativeTarget === 'bun-linux-x64'
        ? 'dist/standalone/vida-agent-bun-linux-x64'
        : nativeTarget === 'bun-windows-x64'
          ? 'dist/standalone/vida-agent-bun-windows-x64.exe'
          : null;

  if (nativeAsset === null) throw new Error('Bun package archive native target is unsupported');

  const paths = new Set<string>();
  let expandedBytes = 0;
  let manifestBytes: Buffer | undefined;
  const files: BunPackFile[] = [];

  for await (const entry of entries(bytes, { strict: true, maxMetaEntrySize: maxManifestBytes })) {
    if (entry.type !== 'File') throw new Error('Bun package archive must contain regular files only');

    if (entry.header.path !== entry.path)
      throw new Error(`Bun package archive path is not canonical: ${entry.header.path}`);
    const relative = canonicalPackagePath(entry.path);

    if (paths.has(relative)) throw new Error(`Bun package archive contains a duplicate path: ${relative}`);

    if (paths.size >= maxFiles) throw new Error('Bun package archive contains too many files');
    const fileLimit = relative === nativeAsset ? maxNativeAssetBytes : maxFileBytes;

    if (!Number.isSafeInteger(entry.size) || entry.size < 0 || entry.size > fileLimit)
      throw new Error(`Bun package archive file exceeds its size limit: ${relative}`);
    paths.add(relative);
    const collect = relative === 'package.json';
    const chunks: Buffer[] = [];
    let actualSize = 0;
    const reader = entry.body.getReader();

    try {
      for (;;) {
        const chunk = await reader.read();

        if (chunk.done) break;
        actualSize += chunk.value.byteLength;

        if (actualSize > entry.size || (collect && actualSize > maxManifestBytes))
          throw new Error(`Bun package archive file exceeds its size limit: ${relative}`);

        if (collect) chunks.push(Buffer.from(chunk.value));
      }
    } finally {
      reader.releaseLock();
    }

    if (actualSize !== entry.size) throw new Error(`Bun package archive file size differs: ${relative}`);
    expandedBytes += actualSize;

    if (expandedBytes > maxExpandedBytes) throw new Error('Bun package archive exceeds its expanded size limit');
    files.push({ path: relative, size: actualSize });

    if (collect) manifestBytes = Buffer.concat(chunks);
  }

  await verifyArchiveCompression(bytes);

  if (manifestBytes === undefined) throw new Error('Bun package archive has no package.json');

  if (input.manifest !== undefined && !manifestBytes.equals(input.manifest))
    throw new Error('Bun package archive manifest differs from Source');
  let manifest: unknown;

  try {
    manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes));
  } catch {
    throw new Error('Bun package archive package.json is invalid');
  }

  if (!isRecord(manifest) || manifest.name !== name || manifest.version !== version)
    throw new Error('Bun package archive identity differs');

  return [
    {
      name,
      version,
      filename,
      integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
      files: files.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0)),
    },
  ];
}
