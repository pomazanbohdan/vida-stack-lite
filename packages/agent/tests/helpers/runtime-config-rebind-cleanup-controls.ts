import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { actualFixturePrelude } from './runtime-config-rebind-fixture-child.ts';

const url = (relative: string) => pathToFileURL(path.resolve(import.meta.dirname, relative)).href;

const continuation = url('delivered-work-continuation-fixture.ts');
const tracked = url('tracked-fixture-root-cleanup.ts');

export const rootClose = (failedIndex: number) => (resultPath: string) => `${actualFixturePrelude(resultPath)}
    import path from 'node:path';
    let captured;
    afterAll(() => writeFileSync(resultPath, JSON.stringify(captured ?? { incomplete: true })));
    test('continue cleanup after one owned inspection close fails', () => {
      const fixtures = [fixture(), fixture(), fixture()];
      withDatabase(f, () => {});
      for (const owned of fixtures) withDatabase(owned, () => {});
      const failedRoot = fixtures[${failedIndex}]?.root;
      if (!failedRoot) throw new Error('Failed fixture root is missing');
      const failedDatabasePath = path.join(failedRoot, '.agent/work/session-handoff.v1.sqlite');
      const originalClose = Reflect.get(Database.prototype, 'close');
      let closeFaultInjected = false;
      const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (force) {
        if (!closeFaultInjected && path.resolve(String(this.filename)) === failedDatabasePath) {
          closeFaultInjected = true;
          throw new Error('fixture inspection close interrupted');
        }
        return originalClose.call(this, force);
      });
      let caught;
      try { cleanupRuntimeConfigFixtureRoots(); } catch (error) { caught = error; }
      closeSpy.mockRestore();
      retryPendingWorkspaceDatabaseCloses();
      cleanupRuntimeConfigFixtureRoots();
      captured = {
        roots: fixtures.map((owned) => ({ root: owned.root, exists: existsSync(owned.root) })),
        closeFaultInjected,
        aggregate: caught instanceof AggregateError,
      };
    });
  `;

export const remove = (failedIndex: number) => (resultPath: string) => `${actualFixturePrelude(resultPath)}
    import path from 'node:path';
    let captured;
    afterAll(() => writeFileSync(resultPath, JSON.stringify(captured ?? { incomplete: true })));
    test('retain failed root bytes and continue owned cleanup', () => {
      const fixtures = [fixture(), fixture(), fixture()];
      withDatabase(f, () => {});
      for (const owned of fixtures) withDatabase(owned, () => {});
      const failedRoot = fixtures[${failedIndex}]?.root;
      if (!failedRoot) throw new Error('Failed fixture root is missing');
      const retainedBytes = Buffer.from('retain these bytes after cleanup failure');
      writeFileSync(path.join(failedRoot, 'retained-evidence.bin'), retainedBytes);
      sourceCorrectionNativeRuntime.value = { root: 'controlled-root', executable: 'controlled-executable' };
      sourceCorrectionNativeRuntime.previousPath = baselinePath;
      process.env.PATH = 'controlled-path-value';
      let caught;
      try {
        cleanupRuntimeConfigFixtureRoots((root, options) => {
          if (root === failedRoot) throw new Error('fixture rmSync interrupted');
          return rmSync(root, options);
        });
      } catch (error) { caught = error; }
      cleanupRuntimeConfigFixtureRoots();
      captured = {
        roots: fixtures.map((owned) => ({
          root: owned.root,
          exists: existsSync(owned.root),
          evidence: existsSync(path.join(owned.root, 'retained-evidence.bin'))
            ? readFileSync(path.join(owned.root, 'retained-evidence.bin')).toString('base64')
            : null,
        })),
        aggregate: caught instanceof AggregateError,
        runtimeValue: sourceCorrectionNativeRuntime.value,
        previousPath: sourceCorrectionNativeRuntime.previousPath,
        path: process.env.PATH,
        baselinePath,
      };
    });
  `;

export const native = (failedIndex: number) => (resultPath: string) => `
      import { afterAll, expect, test } from 'bun:test';
      import { existsSync, mkdtempSync, rmdirSync, writeFileSync } from 'node:fs';
      import { rm } from 'node:fs/promises';
      import path from 'node:path';
      const tmpdir = () => import.meta.dirname;
      const { cleanupTrackedFixtureRoots } = await import(${JSON.stringify(tracked)});
      const roots = Array.from({ length: 3 }, () => mkdtempSync(path.join(tmpdir(), 'vida-tracked-root-')));
      const tracked = new Set(roots);
      const retained = new Set();
      const failedRoot = roots[${failedIndex}];
      if (!failedRoot) throw new Error('Native-fault fixture root is missing');
      writeFileSync(path.join(failedRoot, 'retained-evidence.bin'), 'retain native fault evidence');
      const attempts = [];
      let nativeError;
      let caught;
      const removeRoot = async (root, options) => {
        attempts.push(root);
        if (root === failedRoot) {
          try { rmdirSync(root); } catch (error) { nativeError = error; throw error; }
        }
        await rm(root, options);
      };
      test('all native cleanup attempts settle and a retained root is never retried', async () => {
        try { await cleanupTrackedFixtureRoots(tracked, retained, removeRoot); } catch (error) { caught = error; }
        expect(caught).toBeInstanceOf(AggregateError);
        expect(caught.errors).toHaveLength(1);
        expect(caught.errors[0]).toBe(nativeError);
        expect(nativeError?.code).toBeTypeOf('string');
        expect(new Set(attempts)).toEqual(new Set(roots));
        expect(attempts).toHaveLength(roots.length);
        expect(tracked.size).toBe(0);
        expect(retained.has(failedRoot)).toBe(true);
        await cleanupTrackedFixtureRoots(tracked, retained, removeRoot);
        expect(attempts).toHaveLength(roots.length);
        expect(roots.map((root) => existsSync(root))).toEqual(roots.map((root) => root === failedRoot));
        expect(existsSync(path.join(failedRoot, 'retained-evidence.bin'))).toBe(true);
      });
      afterAll(() => writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ roots, failedRoot })));
    `;

export const thrown = (resultPath: string) => `
    import { afterAll, expect, test } from 'bun:test';
    import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
    import { rm } from 'node:fs/promises';
    import path from 'node:path';
    const tmpdir = () => import.meta.dirname;
    const { cleanupTrackedFixtureRoots } = await import(${JSON.stringify(tracked)});
    const roots = [mkdtempSync(path.join(tmpdir(), 'vida-tracked-undefined-')), mkdtempSync(path.join(tmpdir(), 'vida-tracked-undefined-'))];
    const failedRoot = roots[0];
    const initiallyRetainedRoot = roots[1];
    if (!failedRoot || !initiallyRetainedRoot) throw new Error('Thrown-undefined fixture root is missing');
    writeFileSync(path.join(failedRoot, 'retained-evidence.bin'), 'retain thrown undefined evidence');
    writeFileSync(path.join(initiallyRetainedRoot, 'initially-retained.bin'), 'already retained');
    const tracked = new Set(roots);
    const retained = new Set([initiallyRetainedRoot]);
    const attempts = [];
    const aliasAttempts = [];
    let caught;
    const removeRoot = async (root, options) => {
      attempts.push(root);
      if (root === failedRoot) throw undefined;
      await rm(root, options);
    };
    test('aggregate preserves undefined and leaves the original root retained', async () => {
      const aliased = new Set([failedRoot]);
      let aliasError;
      try { await cleanupTrackedFixtureRoots(aliased, aliased, async (root) => aliasAttempts.push(root)); }
      catch (error) { aliasError = error; }
      expect(aliasError).toBeInstanceOf(Error);
      expect(aliasAttempts).toHaveLength(0);
      expect(aliased.has(failedRoot)).toBe(true);
      try { await cleanupTrackedFixtureRoots(tracked, retained, removeRoot); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(AggregateError);
      expect(caught.errors).toHaveLength(1);
      expect(caught.errors[0]).toBeUndefined();
      expect(attempts).toEqual([failedRoot]);
      expect(tracked.size).toBe(0);
      expect(retained.has(failedRoot)).toBe(true);
      expect(retained.has(initiallyRetainedRoot)).toBe(true);
      await cleanupTrackedFixtureRoots(tracked, retained, removeRoot);
      expect(attempts).toHaveLength(1);
      expect(roots.map((root) => existsSync(root))).toEqual([true, true]);
      expect(existsSync(path.join(failedRoot, 'retained-evidence.bin'))).toBe(true);
      expect(existsSync(path.join(initiallyRetainedRoot, 'initially-retained.bin'))).toBe(true);
    });
    afterAll(() => writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ roots })));
  `;

export const unsafe = (failedIndex: number) => (resultPath: string) => `
    import { afterAll, expect, test } from 'bun:test';
    import { existsSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
    import path from 'node:path';
    import { tmpdir } from 'node:os';
    const { cleanupContinuationFixtures, trackContinuationFixtureRoot } = await import(${JSON.stringify(continuation)});
    const dest = mkdtempSync(path.join(tmpdir(), 'vida-continuation-root-destination-'));
    const roots = [mkdtempSync(path.join(tmpdir(), 'vida-continuation-root-')), mkdtempSync(path.join(tmpdir(), 'vida-continuation-root-'))];
    const unsafeRoot = path.join(import.meta.dirname, 'unsafe-root');
    symlinkSync(dest, unsafeRoot, 'junction');
    roots.splice(${failedIndex}, 0, unsafeRoot);
    roots.forEach((root) => trackContinuationFixtureRoot(root));
    let captured;
    afterAll(() => {
      writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(captured));
      rmSync(unsafeRoot, { recursive: true, force: true });
      rmSync(dest, { recursive: true, force: true });
    });
    test('retain the unsafe root while cleaning every safe root', () => {
      let caught;
      try { cleanupContinuationFixtures(); } catch (error) { caught = error; }
      expect(caught).toBeInstanceOf(AggregateError);
      captured = {
        roots: roots.map((root) => ({ root, exists: existsSync(root) })),
        destinationExists: existsSync(dest),
      };
    });
  `;

export const retry = (resultPath: string) => `
    import { afterAll, expect, spyOn, test } from 'bun:test';
    import { existsSync, writeFileSync } from 'node:fs';
    import path from 'node:path';
    import { continuationFixture, cleanupContinuationFixtures } from ${JSON.stringify(continuation)};
    let captured;
    afterAll(() => writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(captured)));
    test('retry a fixture handle after its first native close fails', async () => {
      const fixture = await continuationFixture();
      const closeError = new Error('continuation native close interrupted');
      const originalClose = Reflect.get(fixture.db.constructor.prototype, 'close');
      let closeFaultInjected = false;
      const closeSpy = spyOn(fixture.db.constructor.prototype, 'close').mockImplementation(function (force) {
        if (this === fixture.db && !closeFaultInjected) {
          closeFaultInjected = true;
          throw closeError;
        }
        return originalClose.call(this, force);
      });
      expect(() => fixture.closeDatabase()).toThrow(closeError);
      closeSpy.mockRestore();
      expect(fixture.db.query('SELECT 1').get()).toBeDefined();
      fixture.closeDatabase();
      expect(() => fixture.db.query('SELECT 1').get()).toThrow();
      cleanupContinuationFixtures();
      captured = { closeFaultInjected, rootExists: existsSync(fixture.root) };
    });
  `;
