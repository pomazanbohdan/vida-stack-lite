import { describe, test, expect } from 'bun:test';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { openRepositoryFixture, closeCase } from './helpers/storage-admission-fresh-gate-fixture.ts';
import { sidecarObservation, rejectTables, largeIdentity } from './helpers/storage-admission-fresh-gate-sidecars.ts';
import { leaseRetry, pairedRetry, inspection } from './helpers/storage-admission-fresh-gate-readers.ts';
import {
  capturedSource,
  exclusiveGate,
  twoSources,
  relatives,
} from './helpers/storage-admission-fresh-gate-exclusive.ts';
import { callbackFailure, expiredCapture, nestedErrors } from './helpers/storage-admission-fresh-gate-failures.ts';
import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import path from 'node:path';
import {
  acquireStorageReadAdmission,
  assertOnlyStorageAdmissionGate,
  closeWorkspaceDatabaseWithAdmission,
  openAdmittedWorkspaceDatabase,
  openDatabaseWithStorageAdmission,
  withExclusiveInitConfigAdmission,
} from '../src/config/storage-read-admission.js';
import { inspectWorkspaceDatabaseSnapshot } from '../src/config/workspace-database.js';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';

test.each([
  ['missing', null, 'existing storage gate is unavailable'],
  ['empty', Buffer.alloc(0), 'existing storage gate is empty'],
] as const)('workspace inspection preserves a %s storage gate', (_kind, gateBefore, message) => {
  const fixture = openRepositoryFixture('read-only-existing-gate-');
  let passed = false;

  try {
    const directory = path.join(fixture.root, '.vida');
    const gate = path.join(directory, 'storage-admission.v1.sqlite');

    if (gateBefore) writeFileSync(gate, gateBefore, { flag: 'wx' });
    const relative = '.vida/source.sqlite';
    const source = path.join(fixture.root, relative);
    const database = new Database(source, { create: true });

    try {
      database.exec('CREATE TABLE proof (value INTEGER); INSERT INTO proof VALUES (1)');
    } finally {
      database.close(true);
    }

    const filesBefore = fs.readdirSync(directory);
    const sourceBefore = readFileSync(source);
    let observed = false;
    expect(() =>
      inspectWorkspaceDatabaseSnapshot(fixture.root, relative, fixture.workspaceId, () => {
        observed = true;
      }),
    ).toThrow(message);
    expect(observed).toBe(false);
    expect(readFileSync(source)).toEqual(sourceBefore);
    expect(fs.readdirSync(directory)).toEqual(filesBefore);
    expect(fs.existsSync(gate) ? readFileSync(gate) : null).toEqual(gateBefore);
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed read-only gate fixture: ' + fixture.root);
  }
});

test('init config exclusive admission holds across await and releases after throw', async () => {
  const fixture = openRepositoryFixture('init-config-exclusive-');
  let passed = false;
  let expired: (() => void) | undefined;

  try {
    const source = new Database(path.join(fixture.root, '.vida', 'source.sqlite'), { create: true });
    source.close(true);
    const failure = new Error('init operation failed');
    await Promise.resolve(
      expect(
        withExclusiveInitConfigAdmission(fixture.root, fixture.workspaceId, async ({ assertActive }) => {
          expired = assertActive;
          await Promise.resolve();
          assertActive();
          expect(() =>
            openAdmittedWorkspaceDatabase(fixture.root, '.vida/source.sqlite', fixture.workspaceId, true),
          ).toThrow();
          throw failure;
        }),
      ).rejects.toBe(failure),
    );
    expect(expired).toBeDefined();
    expect(() => expired?.()).toThrow('exclusive admission capability expired');
    const reader = openAdmittedWorkspaceDatabase(fixture.root, '.vida/source.sqlite', fixture.workspaceId, true);
    closeWorkspaceDatabaseWithAdmission(reader);
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed init config exclusive fixture: ' + fixture.root);
  }
});

test.each([
  ['pre-open validation rereads state under admission before database construction', 'init-config-preopen-', 'stale'],
  [
    'pre-open validation rejects thenables before constructing the source database',
    'init-config-async-validation-',
    'thenable',
  ],
] as const)('%s', (_title, prefix, validation) => {
  const fixture = openRepositoryFixture(prefix);
  let passed = false;

  try {
    const target = path.join(fixture.root, '.vida', 'not-created.sqlite');
    let opened = false;

    const open = (capture: (database: Database) => void) => {
      opened = true;
      const database = new Database(target, { create: true });
      capture(database);

      return database;
    };

    if (validation === 'stale') {
      const marker = path.join(fixture.root, '.vida', 'pending');
      writeFileSync(marker, 'old');
      const expected = readFileSync(marker, 'utf8');
      writeFileSync(marker, 'new');

      expect(() =>
        openDatabaseWithStorageAdmission(fixture.root, fixture.workspaceId, '.vida/not-created.sqlite', open, () => {
          if (readFileSync(marker, 'utf8') !== expected) throw new Error('stale configuration');
        }),
      ).toThrow('stale configuration');
    } else {
      expect(() =>
        callWithUntrustedArguments(openDatabaseWithStorageAdmission, [
          fixture.root,
          fixture.workspaceId,
          '.vida/not-created.sqlite',
          open,
          () => Promise.resolve(),
        ]),
      ).toThrow('pre-open validation must be synchronous');
    }

    expect(opened).toBe(false);
    expect(fs.existsSync(target)).toBe(false);
    const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/not-created.sqlite');
    lease.close();
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed pre-open fixture: ' + fixture.root);
  }
});

test('init admission creates only the gate on a fresh root', async () => {
  const fixture = openRepositoryFixture('init-config-fresh-root-');
  let passed = false;

  try {
    fs.rmdirSync(path.join(fixture.root, '.vida'));
    expect(fs.existsSync(path.join(fixture.root, '.vida'))).toBe(false);
    await withExclusiveInitConfigAdmission(fixture.root, fixture.workspaceId, async ({ assertActive }) => {
      await Promise.resolve();
      assertActive();
    });
    expect(fs.readdirSync(path.join(fixture.root, '.vida'))).toEqual(['storage-admission.v1.sqlite']);
    assertOnlyStorageAdmissionGate(fixture.root, fixture.workspaceId);
    passed = true;
  } finally {
    if (passed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('Retained failed fresh init admission fixture: ' + fixture.root);
  }
});

test('storage sidecar observations avoid CAS writes and preserve retained contention evidence', sidecarObservation);

describe('fresh storage admission gate', () => {
  test('initializes the exact fresh zero-byte gate and retains a valid gate on reopen', () => {
    const fixture = openRepositoryFixture('fresh-storage-gate-');

    try {
      const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');
      const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      lease.close();
      const initialBytes = readFileSync(file);
      expect(initialBytes.length).toBeGreaterThan(0);
      const again = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      again.close();
      expect(readFileSync(file)).toEqual(initialBytes);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test(
    'rejects a non-reserved sqliteX user table from the closed gate schema without changing its state',
    rejectTables,
  );
  test('matches exact large stat identities while initializing the real zero-byte gate', largeIdentity);
  test('completes an existing exact zero-byte gate without recreating source storage', () => {
    const fixture = openRepositoryFixture('interrupted-storage-gate-');
    const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');

    try {
      writeFileSync(file, '', { flag: 'wx' });
      const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      lease.close();
      expect(readFileSync(file).length).toBeGreaterThan(0);
      expect(() => readFileSync(path.join(fixture.root, '.vida/unused.sqlite'))).toThrow();
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('denies a persisted one-page empty database without changing its bytes', () => {
    const fixture = openRepositoryFixture('malformed-storage-gate-');
    const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');

    try {
      const malformed = new Database(file);
      malformed.exec('CREATE TABLE transient_gate_probe(value TEXT); DROP TABLE transient_gate_probe;');
      malformed.close();
      const before = readFileSync(file);
      expect(() => acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite')).toThrow(
        /zero-byte gate preimage/u,
      );
      expect(readFileSync(file)).toEqual(before);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('denies a different workspace identity and gate sidecars', () => {
    const fixture = openRepositoryFixture('storage-gate-identity-');
    const file = path.join(fixture.root, '.vida/storage-admission.v1.sqlite');

    try {
      const lease = acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite');
      lease.close();
      const before = readFileSync(file);
      expect(() => acquireStorageReadAdmission(fixture.root, 'd'.repeat(64), '.vida/unused.sqlite')).toThrow(
        /gate identity differs/u,
      );
      expect(readFileSync(file)).toEqual(before);
      writeFileSync(file + '-wal', 'unexpected sidecar', { flag: 'wx' });
      expect(() => acquireStorageReadAdmission(fixture.root, fixture.workspaceId, '.vida/unused.sqlite')).toThrow(
        /gate sidecar is present/u,
      );
      expect(readFileSync(file)).toEqual(before);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test('expires a closing read lease and retries its exact gate before a new read owner', () =>
    closeCase('storage-reader-close-retry-', leaseRetry));
  test('retries a paired source and gate close once per cleanup pass before admitting a new reader', () =>
    closeCase('storage-paired-close-retry-', pairedRetry));
  test('retains an exclusive gate handle after close faults and retries it before another owner', () =>
    closeCase('storage-gate-close-retry-', exclusiveGate));
  test('retains a captured source and its exact exclusive gate until source close retry succeeds', () =>
    closeCase('storage-captured-source-close-retry-', capturedSource, ['.vida/aux.sqlite']));
  test('retries captured sources once per pass and releases the gate after the last source closes', () =>
    closeCase('storage-exclusive-two-source-retry-', twoSources, relatives));
  test('preserves nested body and captured-source close errors exactly once', () =>
    closeCase('storage-exclusive-nested-close-error-', nestedErrors, ['.vida/aux.sqlite']));

  test.each(['verifier', 'body'] as const)('closes a captured source when the %s throws', (failurePoint) =>
    closeCase(
      'storage-captured-source-' + failurePoint + '-failure-',
      (fixture, observers) => callbackFailure(fixture, observers, failurePoint),
      ['.vida/aux.sqlite'],
    ),
  );
  test('expires a captured source callback and retains only its exact failed source close', () =>
    closeCase('storage-expired-source-capture-', expiredCapture, ['.vida/aux.sqlite']));
  test('preserves gate identity and close failures from read-only inspection', () =>
    closeCase('storage-gate-inspection-close-', inspection));
});
