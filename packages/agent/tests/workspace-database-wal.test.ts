import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { acquireStorageReadAdmission } from '../src/config/storage-read-admission.js';
import { inspectWorkspaceDatabaseSnapshot } from '../src/config/workspace-database.js';
import { closeCase } from './helpers/storage-admission-fresh-gate-fixture.ts';

test('workspace inspection reads 64 KiB WAL pages and refuses a checksummed invalid page size before projection', () =>
  closeCase('wal-index-shape-', ({ root, workspaceId }) => {
    const relative = '.vida/observed.sqlite';
    const snapshot = path.join(root, relative);
    const source = path.join(root, '.vida/writer.sqlite');
    const writer = new Database(source, { create: true, strict: true });

    try {
      writer.exec(
        'PRAGMA page_size=65536; PRAGMA journal_mode=WAL; CREATE TABLE proof(value INTEGER); INSERT INTO proof VALUES(42)',
      );

      for (const suffix of ['', '-wal', '-shm']) copyFileSync(source + suffix, snapshot + suffix);
    } finally {
      writer.close(true);
    }

    acquireStorageReadAdmission(root, workspaceId, relative).close();
    const project = (db: Database) => db.query('SELECT value FROM proof').get();

    expect(inspectWorkspaceDatabaseSnapshot(root, relative, workspaceId, project)).toEqual({ value: 42 });

    const index = readFileSync(snapshot + '-shm');
    const words = new Uint32Array(index.buffer, index.byteOffset, 12);
    const size = new Uint16Array(index.buffer, index.byteOffset + 14, 1);

    expect(size[0]).toBe(1);
    size[0] = 513;
    words[10] = words[11] = 0;

    for (let i = 0; i < 10; i += 2) {
      words[10] = words[10]! + words[i]! + words[11]!;
      words[11] = words[11]! + words[i + 1]! + words[10]!;
    }

    index.copyWithin(48, 0, 48);
    writeFileSync(snapshot + '-shm', index);
    let projected = false;

    expect(() =>
      inspectWorkspaceDatabaseSnapshot(root, relative, workspaceId, () => {
        projected = true;
      }),
    ).toThrow('WAL index commit shape differs');
    expect(projected).toBe(false);
    expect(readFileSync(snapshot + '-shm')).toEqual(index);
  }));
