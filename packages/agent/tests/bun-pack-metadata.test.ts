import { createHash, randomFillSync } from 'node:crypto';
import { mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gzipSync, zstdCompressSync } from 'node:zlib';
import { expect, test } from 'bun:test';
import { readBunPackBytes, readBunPackMetadata } from '../tooling/bun-pack-metadata.ts';
import { expectRejection } from './helpers/expect-rejection.ts';

type TarFixtureEntry = { path: string; body?: Buffer | string; type?: string; link?: string; declaredSize?: number };

function tarEntry(input: TarFixtureEntry): Buffer {
  const body = Buffer.from(input.body ?? '');
  const header = Buffer.alloc(512);
  header.write(input.path, 0, 100, 'utf8');
  header.write('0000644\0', 100, 8, 'ascii');
  header.write('0000000\0', 108, 8, 'ascii');
  header.write('0000000\0', 116, 8, 'ascii');
  header.write((input.declaredSize ?? body.length).toString(8).padStart(11, '0') + '\0', 124, 12, 'ascii');
  header.write('00000000000\0', 136, 12, 'ascii');
  header.fill(0x20, 148, 156);
  header.write(input.type ?? '0', 156, 1, 'ascii');

  if (input.link) header.write(input.link, 157, 100, 'utf8');
  header.write('ustar\0', 257, 6, 'ascii');
  header.write('00', 263, 2, 'ascii');
  const checksum = header.reduce((sum, byte) => sum + byte, 0);
  header.write(checksum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii');
  const padding = Buffer.alloc((512 - (body.length % 512)) % 512);

  return Buffer.concat([header, body, padding]);
}

function archive(entries: TarFixtureEntry[]): Buffer {
  return Buffer.concat([...entries.map(tarEntry), Buffer.alloc(1024)]);
}

function fixture(bytes: Buffer): { archive: string; dispose: () => void } {
  const directory = mkdtempSync(path.join(tmpdir(), 'vida-bun-pack-metadata-'));
  const file = path.join(directory, 'vida-agent-2.4.6.tgz');
  writeFileSync(file, bytes);

  return { archive: file, dispose: () => rmSync(directory, { recursive: true, force: true }) };
}

const packageJson = JSON.stringify({ name: 'vida-agent', version: '2.4.6' });
const expected = { name: 'vida-agent', version: '2.4.6', filename: 'vida-agent-2.4.6.tgz' };

test('reads sorted regular file inventory and full integrity from the produced archive bytes', async () => {
  const bytes = archive([
    { path: 'package/z.js', body: 'export const z = 1;' },
    { path: 'package/package.json', body: packageJson },
    { path: 'package/a.d.ts', body: 'export declare const a: 1;' },
  ]);

  const owned = fixture(bytes);

  try {
    expect(await readBunPackMetadata({ archive: owned.archive, ...expected })).toEqual([
      {
        ...expected,
        integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
        files: [
          { path: 'a.d.ts', size: Buffer.byteLength('export declare const a: 1;') },
          { path: 'package.json', size: Buffer.byteLength(packageJson) },
          { path: 'z.js', size: Buffer.byteLength('export const z = 1;') },
        ],
      },
    ]);
  } finally {
    owned.dispose();
  }
});

test('rejects duplicate and non-canonical archive paths', async () => {
  for (const entries of [
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'package/a.js', body: 'one' },
      { path: 'package/a.js', body: 'two' },
    ],
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'package/../escape.js', body: 'unsafe' },
    ],
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'package//empty.js', body: 'unsafe' },
    ],
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'package\\escape.js', body: 'unsafe' },
    ],
  ]) {
    const owned = fixture(archive(entries));

    try {
      await expectRejection(
        readBunPackMetadata({ archive: owned.archive, ...expected }),
        /duplicate path|not canonical/u,
      );
    } finally {
      owned.dispose();
    }
  }
});

test('rejects links, directories, foreign roots and archive identity mismatches', async () => {
  for (const entries of [
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'package/link', type: '2', link: 'outside' },
    ],
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'package/hardlink', type: '1', link: 'package/file' },
    ],
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'package/folder', type: '5' },
    ],
    [
      { path: 'package/package.json', body: packageJson },
      { path: 'other/file.js', body: 'foreign' },
    ],
  ]) {
    const owned = fixture(archive(entries));

    try {
      await expectRejection(
        readBunPackMetadata({ archive: owned.archive, ...expected }),
        /regular files only|not canonical/u,
      );
    } finally {
      owned.dispose();
    }
  }

  const owned = fixture(archive([{ path: 'package/package.json', body: packageJson }]));

  try {
    await expectRejection(
      readBunPackMetadata({ archive: owned.archive, ...expected, version: '2.4.7' }),
      /identity differs/,
    );
    await expectRejection(
      readBunPackMetadata({ archive: owned.archive, ...expected, filename: 'renamed.tgz' }),
      /filename differs/,
    );
  } finally {
    owned.dispose();
  }
});

test('rejects archive and expanded-file sizes before materializing unbounded input', async () => {
  const archiveBound = fixture(Buffer.from('small placeholder'));

  try {
    truncateSync(archiveBound.archive, 256 * 1024 * 1024 + 1);
    await expectRejection(readBunPackMetadata({ archive: archiveBound.archive, ...expected }), /rejected|size limit/u);
  } finally {
    archiveBound.dispose();
  }

  const oversizedEntry = fixture(
    archive([
      { path: 'package/package.json', body: packageJson },
      { path: 'package/large.bin', declaredSize: 64 * 1024 * 1024 + 1 },
    ]),
  );

  try {
    await expectRejection(readBunPackMetadata({ archive: oversizedEntry.archive, ...expected }), /size limit/u);
  } finally {
    oversizedEntry.dispose();
  }
});

for (const [target, otherTarget, asset] of [
  ['bun-linux-x64', 'bun-windows-x64', 'vida-agent-bun-linux-x64'],
  ['bun-windows-x64', 'bun-linux-x64', 'vida-agent-bun-windows-x64.exe'],
] as const)
  test(`accepts only the selected ${target} native asset above the generic file bound`, async () => {
    const body = Buffer.alloc(64 * 1024 * 1024 + 1);
    const pattern = randomFillSync(Buffer.alloc(8 * 1024));

    for (let offset = 0; offset < body.length; offset += pattern.length) pattern.copy(body, offset);

    const owned = fixture(
      gzipSync(
        archive([
          { path: 'package/package.json', body: packageJson },
          { path: `package/dist/standalone/${asset}`, body },
        ]),
      ),
    );

    try {
      const result = await readBunPackMetadata({ archive: owned.archive, ...expected, nativeTarget: target });
      expect(result[0]?.files).toContainEqual({ path: `dist/standalone/${asset}`, size: body.length });
      await expectRejection(readBunPackMetadata({ archive: owned.archive, ...expected }), /size limit/u);
      await expectRejection(
        readBunPackMetadata({ archive: owned.archive, ...expected, nativeTarget: otherTarget }),
        /size limit/u,
      );
    } finally {
      owned.dispose();
    }

    const wrongName = fixture(
      gzipSync(
        archive([
          { path: 'package/package.json', body: packageJson },
          { path: `package/dist/standalone/${asset}.bak`, body },
        ]),
      ),
    );

    try {
      await expectRejection(
        readBunPackMetadata({ archive: wrongName.archive, ...expected, nativeTarget: target }),
        /size limit/u,
      );
    } finally {
      wrongName.dispose();
    }
  });

test('preserves the native and manifest bounds and rejects unsupported targets', async () => {
  for (const [target, asset] of [
    ['bun-linux-x64', 'vida-agent-bun-linux-x64'],
    ['bun-windows-x64', 'vida-agent-bun-windows-x64.exe'],
  ] as const) {
    const oversized = fixture(
      archive([
        { path: 'package/package.json', body: packageJson },
        { path: `package/dist/standalone/${asset}`, declaredSize: 240 * 1024 * 1024 + 1 },
      ]),
    );

    try {
      await expectRejection(
        readBunPackMetadata({ archive: oversized.archive, ...expected, nativeTarget: target }),
        /size limit/u,
      );
    } finally {
      oversized.dispose();
    }
  }

  const manifest = fixture(
    gzipSync(archive([{ path: 'package/package.json', body: Buffer.alloc(1024 * 1024 + 1, 0x20) }])),
  );

  try {
    await expectRejection(
      readBunPackMetadata({ archive: manifest.archive, ...expected, nativeTarget: 'bun-linux-x64' }),
      /size limit/u,
    );
    await expectRejection(
      readBunPackMetadata({ archive: manifest.archive, ...expected, nativeTarget: '../other' }),
      /unsupported/u,
    );
  } finally {
    manifest.dispose();
  }
});

test('rejects corrupt checksums and truncated archive bodies', async () => {
  const checksum = archive([{ path: 'package/package.json', body: packageJson }]);
  checksum[0] = checksum[0]! ^ 1;
  const manifest = tarEntry({ path: 'package/package.json', body: packageJson });
  const payload = tarEntry({ path: 'package/data.bin', body: Buffer.alloc(100), declaredSize: 1024 });
  const truncated = Buffer.concat([manifest, payload.subarray(0, 512 + 100)]);
  const validGzip = gzipSync(archive([{ path: 'package/package.json', body: packageJson }]));
  const corruptGzip = validGzip.subarray(0, validGzip.length - 6);
  const validZstd = zstdCompressSync(archive([{ path: 'package/package.json', body: packageJson }]));
  expect(await readBunPackBytes({ bytes: validZstd, ...expected })).toHaveLength(1);
  const corruptZstd = validZstd.subarray(0, validZstd.length - 6);

  for (const [label, bytes] of [
    ['checksum', checksum],
    ['truncated', truncated],
    ['gzip', corruptGzip],
    ['zstd', corruptZstd],
  ] as const) {
    try {
      await expectRejection(readBunPackBytes({ bytes, ...expected }));
    } catch (error) {
      throw new Error(label, { cause: error });
    }
  }
});

test('requires exact captured manifest bytes when supplied', async () => {
  const bytes = archive([{ path: 'package/package.json', body: packageJson }]);
  expect(await readBunPackBytes({ bytes, ...expected, manifest: Buffer.from(packageJson) })).toHaveLength(1);
  await expectRejection(
    readBunPackBytes({ bytes, ...expected, manifest: Buffer.from(packageJson + ' ') }),
    /manifest differs from Source/u,
  );
});

test('rejects gzip content above the existing decompression ratio', async () => {
  const bytes = gzipSync(
    archive([
      { path: 'package/package.json', body: packageJson },
      { path: 'package/zeros.bin', body: Buffer.alloc(8 * 1024 * 1024) },
    ]),
  );

  await expectRejection(readBunPackBytes({ bytes, ...expected }), /ratio/u);
});

test('rejects an archive that exceeds the entry count limit', async () => {
  const files = Array.from({ length: 20_000 }, (_, index) => ({ path: `package/${index}.js` }));
  const bytes = archive([{ path: 'package/package.json', body: packageJson }, ...files]);
  await expectRejection(readBunPackBytes({ bytes, ...expected }), /too many files/u);
});
