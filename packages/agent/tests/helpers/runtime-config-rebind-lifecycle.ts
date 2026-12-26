import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { actualFixturePrelude } from './runtime-config-rebind-fixture-child.ts';

const url = (relative: string) => pathToFileURL(path.resolve(import.meta.dirname, relative)).href;

const helperUrl = url('runtime-config-rebind-fixture.ts');
const storeUrl = url('../../src/host-state.ts');

export function lazyImport() {
  const helperUrl = url('delivered-work-continuation-fixture.ts');
  const configUrl = url('../../src/config/runtime-config.ts');
  const historicalUrl = url('historical-research-fixture.ts');
  const frontierUrl = url('configured-frontier-fixture.ts');
  const contextUrl = url('../configured-context.ts');

  return `
      import { expect, spyOn, test } from 'bun:test';
      import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
      import path from 'node:path';
      const config = await import(${JSON.stringify(configUrl)});
      const sentinel = Error('repository configuration must be explicitly requested');
      let loads = 0;
      let lastRoot;
      const loader = spyOn(config, 'loadRuntimeConfig').mockImplementation((root) => {
        loads++;
        lastRoot = root;
        throw sentinel;
      });
      const helper = await import(${JSON.stringify(helperUrl)});
      const historical = await import(${JSON.stringify(historicalUrl)});
      const frontier = await import(${JSON.stringify(frontierUrl)});
      const context = await import(${JSON.stringify(contextUrl)});
      test('import has no repository configuration effect', () => {
        let fixtureRoot;
        try {
          expect(loads).toBe(0);
          expect(() => helper.continuationFixtureConfig()).toThrow(sentinel);
          expect(loads).toBe(1);
          const continuationRoot = lastRoot;
          const sourceRoot = context.configuredTestRepositoryRoot();
          expect(loads).toBe(1);
          expect(() => historical.createHistoricalResearchFixture()).toThrow(sentinel);
          expect(loads).toBe(2);
          expect(continuationRoot).not.toBe(sourceRoot);
          expect(existsSync(path.join(continuationRoot, 'AGENTS.md'))).toBe(true);
          expect(readFileSync(path.join(continuationRoot, 'agent-runtime.config.v1.yaml'))).toEqual(
            readFileSync(path.join(sourceRoot, 'agent-runtime.config.v1.yaml')),
          );
          fixtureRoot = continuationRoot;
          loader.mockRestore();
          expect(helper.continuationFixtureConfig().repository.repository_id).toBe('vida-agent');
          expect(frontier.configuredFrontierRepairFixture(true).prewriterBinding.repositoryRoot).toBe(fixtureRoot);
          writeFileSync(path.join(fixtureRoot, '.writable-fixture-probe'), 'writable');
          rmSync(path.join(fixtureRoot, '.writable-fixture-probe'));
        } finally {
          loader.mockRestore();
          if (fixtureRoot) rmSync(fixtureRoot, { recursive: true });
        }
      });
    `;
}

export const custody = (resultPath: string) => `
    import { afterAll, expect, spyOn, test } from 'bun:test';
    import { Database } from 'bun:sqlite';
    import { existsSync, writeFileSync } from 'node:fs';
    import { fixture, withDatabase, cleanupRuntimeConfigFixtureRoots, withRuntimeConfigFixtureCase } from ${JSON.stringify(helperUrl)};
    import { HostStateStore } from ${JSON.stringify(storeUrl)};
    const captures = [];
    afterAll(() => writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify(captures)));
    test.each(['timely', 'deadline', 'failure', 'cleanup-expiry'])('owned %s body', async (mode) => {
      const clock = spyOn(performance, 'now').mockReturnValue(1000);
      const originalClose = Database.prototype.close;
      let cleanupPhase = false;
      const close = spyOn(Database.prototype, 'close').mockImplementation(function (force) {
        const result = originalClose.call(this, force);
        if (cleanupPhase && mode === 'cleanup-expiry') clock.mockReturnValue(1005);
        return result;
      });
      let f;
      let threw = false;
      let result;
      try {
        try {
          result = await withRuntimeConfigFixtureCase(async () => {
            f = fixture();
            withDatabase(f, (db) => {
              new HostStateStore(db, f.workspace);
              expect(db.query("SELECT COUNT(*) AS count FROM agent_host_governance WHERE kind='operation'").get().count).toBe(0);
            });
            clock.mockReturnValue(mode === 'deadline' ? 1005 : 1004);
            if (mode === 'failure') throw undefined;
            return mode;
          }, 5);
        } catch (error) {
          expect(mode).toBe('failure');
          expect(error).toBeUndefined();
          threw = true;
        }
      cleanupPhase = true;
      cleanupRuntimeConfigFixtureRoots();
      expect(existsSync(f.root)).toBe(mode !== 'timely');
      expect(threw).toBe(mode === 'failure');
      if (!threw) expect(result).toBe(mode);
      captures.push({ mode, root: f.root, retained: existsSync(f.root) });
      } finally {
        close.mockRestore();
        clock.mockRestore();
      }
    });
    test('pending body custody precedes fixture-call and governance checks', async () => {
      let release;
      const paused = new Promise((resolve) => { release = resolve; });
      let f;
      const running = withRuntimeConfigFixtureCase(async () => {
        f = fixture();
        withDatabase(f, (db) => { new HostStateStore(db, f.workspace); });
        await paused;
        return 'settled';
      });
      await expect(withRuntimeConfigFixtureCase(() => undefined)).rejects.toThrow('overlap');
      cleanupRuntimeConfigFixtureRoots();
      expect(existsSync(f.root)).toBe(true);
      release();
      expect(await running).toBe('settled');
      cleanupRuntimeConfigFixtureRoots();
      expect(existsSync(f.root)).toBe(true);
      captures.push({ mode: 'pending', root: f.root, retained: true });
    });
    test('invalid case allowance never invokes the body', async () => {
      let called = false;
      await expect(withRuntimeConfigFixtureCase(() => { called = true; }, 0)).rejects.toThrow('timeout must be positive');
      expect(called).toBe(false);
    });
  `;

export const timeout = (resultPath: string) => `
    import { afterAll, expect, test } from 'bun:test';
    import { existsSync, writeFileSync } from 'node:fs';
    import { fixture, withDatabase, registerRuntimeConfigFixtureCleanup, withRuntimeConfigFixtureCase } from ${JSON.stringify(helperUrl)};
    import { HostStateStore } from ${JSON.stringify(storeUrl)};
    registerRuntimeConfigFixtureCleanup();
    let root;
    let bodySettled = false;
    afterAll(() => writeFileSync(${JSON.stringify(resultPath)}, JSON.stringify({ root, rootExists: existsSync(root), bodySettled })));
    test('expected native timeout with pending case custody', () => withRuntimeConfigFixtureCase(async () => {
      const f = fixture();
      root = f.root;
      withDatabase(f, (db) => {
        new HostStateStore(db, f.workspace);
        expect(db.query("SELECT COUNT(*) AS count FROM agent_host_governance WHERE kind='operation'").get().count).toBe(0);
      });
      await Bun.sleep(1500);
      bodySettled = true;
    }, 300), 300);
  `;

export const pending = (resultPath: string) => `${actualFixturePrelude(resultPath)}
    let blockedCaseRan = false;
    test('leave one owned fixture call pending', () => {
      sourceCorrectionNativeRuntime.value = { root: 'controlled-root', executable: 'controlled-executable' };
      sourceCorrectionNativeRuntime.previousPath = 'prior-path-value';
      process.env.PATH = 'controlled-path-value';
      void fixtureCall(() => new Promise(() => {}), ['--project-root', f.root]).catch(() => {});
    });
    test('do not begin another fixture case while it is unresolved', () => { blockedCaseRan = true; });
    afterAll(() => writeFileSync(resultPath, JSON.stringify({
      root: f.root,
      rootExists: existsSync(f.root),
      runtimeValue: sourceCorrectionNativeRuntime.value,
      previousPath: sourceCorrectionNativeRuntime.previousPath,
      path: process.env.PATH,
      baselinePath,
      blockedCaseRan,
    })));
  `;

export const settled = (resultPath: string) => `${actualFixturePrelude(resultPath)}
    import { HostStateStore } from ${JSON.stringify(storeUrl)};
    test('settle one owned fixture call', async () => {
      sourceCorrectionNativeRuntime.value = { root: 'controlled-root', executable: 'controlled-executable' };
      sourceCorrectionNativeRuntime.previousPath = baselinePath;
      process.env.PATH = 'controlled-path-value';
      const args = ['--project-root', f.root, '--mode', 'sentinel'];
      const result = await fixtureCall((observed) => {
        expect(observed).toEqual(args);
        withDatabase(f, (db) => {
          const store = new HostStateStore(db, f.workspace);
          const operation = store.reserveOperation('vida-lifecycle-terminal-control', '4'.repeat(64), '5'.repeat(64));
          if (!operation) throw Error('Terminal control reservation was not created');
          store.transitionOperation(operation, 'commit_unknown');
          store.transitionOperation(operation, 'applied', '6'.repeat(64));
          expect(store.inspectOperation(operation.store_id, operation.operation_key)?.status).toBe('applied');
        });
        return { status: 'settled' };
      }, args);
      expect(result).toEqual({ status: 'settled' });
    });
    afterAll(() => writeFileSync(resultPath, JSON.stringify({
      rootExists: existsSync(f.root),
      runtimeValue: sourceCorrectionNativeRuntime.value,
      previousPath: sourceCorrectionNativeRuntime.previousPath,
      path: process.env.PATH,
      baselinePath,
    })));
  `;

export const absentPath = (resultPath: string) => `${actualFixturePrelude(resultPath)}
    import path from 'node:path';
    const originalPath = process.env.PATH;
    let captured;
    afterAll(() => {
      writeFileSync(resultPath, JSON.stringify({
        ...captured,
        pathPresentAfterCleanup: Object.hasOwn(process.env, 'PATH'),
        pathAfterCleanup: process.env.PATH ?? null,
      }));
      if (originalPath === undefined) delete process.env.PATH;
      else process.env.PATH = originalPath;
    });
    test('capture and restore the absent PATH state', async () => {
      delete process.env.PATH;
      const native = sourceCorrectionNativeFixture(f, '0.1.3');
      await sourceCorrectionRebindWithNative(native.runtime);
      captured = {
        tempPath: process.env.PATH,
        expectedTempPath: path.dirname(native.runtime.executable),
        capturedPreviousPath: sourceCorrectionNativeRuntime.previousPath,
      };
    });
  `;

export const close = (resultPath: string) => `${actualFixturePrelude(resultPath)}
    test('retain failed database fixture custody with both errors', () => {
      const callbackError = new Error('fixture callback failed');
      const closeError = new Error('fixture close interrupted');
      let owned: Database | undefined;
      let closeFaultInjected = false;
      const originalClose = Reflect.get(Database.prototype, 'close');
      const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (force) {
        if (this === owned && !closeFaultInjected) {
          closeFaultInjected = true;
          throw closeError;
        }
        return originalClose.call(this, force);
      });
      let caught: unknown;
      try {
        withDatabase(f, (database) => {
          owned = database;
          throw callbackError;
        });
      } catch (error) {
        caught = error;
      } finally {
        closeSpy.mockRestore();
      }
      expect(caught).toBeInstanceOf(AggregateError);
      if (!(caught instanceof AggregateError)) throw new Error('Expected callback and close failures');
      expect(caught.errors).toEqual([callbackError, closeError]);
      expect(closeFaultInjected).toBe(true);
      retryPendingWorkspaceDatabaseCloses();
      if (!owned) throw new Error('Fixture database was not captured');
      expect(() => owned.query('SELECT 1').get()).toThrow();
    });
    afterAll(() => writeFileSync(resultPath, JSON.stringify({ root: f.root, rootExists: existsSync(f.root) })));
  `;

export const tracker = (resultPath: string) => `${actualFixturePrelude(resultPath)}
    test('mark a root retained when its fixture-call tracker disappears', async () => {
      const rootKey = f.root;
      const originalGet = Map.prototype.get;
      const originalSet = Map.prototype.set;
      const originalDelete = Map.prototype.delete;
      let pendingMap: Map<unknown, unknown> | undefined;
      Map.prototype.set = function <K, V>(this: Map<K, V>, key: K, value: V) {
        if (key === rootKey && value === (1 as V)) pendingMap = this as Map<unknown, unknown>;
        return originalSet.call(this, key, value);
      };
      Map.prototype.get = function <K, V>(this: Map<K, V>, key: K): V | undefined {
        const value = originalGet.call(this, key);
        if (this === pendingMap && key === rootKey && value === (1 as V)) {
          originalDelete.call(this, key);
          return undefined;
        }
        return value;
      };
      try {
        await expect(fixtureCall(() => ({ status: 'settled' }), ['--project-root', rootKey]))
          .rejects.toThrow('Fixture call tracking was lost; custody must be retained');
      } finally {
        Map.prototype.get = originalGet;
        Map.prototype.set = originalSet;
      }
    });
    afterAll(() => writeFileSync(resultPath, JSON.stringify({ root: f.root, rootExists: existsSync(f.root) })));
  `;

export const governance =
  (status: 'reserved' | 'commit_unknown') => (resultPath: string) => `${actualFixturePrelude(resultPath)}
    import { HostStateStore } from ${JSON.stringify(storeUrl)};
    import path from 'node:path';
    const storeId = 'vida-lifecycle-unknown-control';
    const operationKey = '2'.repeat(64);
    const databasePath = path.join(f.root, '.agent/work/session-handoff.v1.sqlite');
    let expectedOperationBytes;
    const readOperationBytes = () => {
      if (!existsSync(databasePath)) return null;
      const db = new Database(databasePath, { readonly: true, strict: true });
      try {
        const row = db.query('SELECT payload FROM agent_host_governance WHERE workspace_id=? AND store_id=? AND kind=? AND record_key=?')
          .get(f.workspace, storeId, 'operation', operationKey);
        return row && typeof row.payload === 'string' ? row.payload : null;
      } finally { db.close(); }
    };
    test('settle fixture transport with an unresolved governance operation', async () => {
      const args = ['--project-root', f.root, '--mode', 'sentinel'];
      const result = await fixtureCall((observed) => {
        expect(observed).toEqual(args);
        return withDatabase(f, (db) => {
          const store = new HostStateStore(db, f.workspace);
          const operation = store.reserveOperation(storeId, operationKey, '1'.repeat(64));
          if (!operation) throw Error('UNKNOWN control reservation was not created');
          if (${JSON.stringify(status)} === 'commit_unknown') store.transitionOperation(operation, 'commit_unknown');
          const retained = store.inspectOperation(storeId, operationKey);
          if (!retained) throw Error('UNKNOWN control operation is missing');
          return { status: retained.status, bytes: readOperationBytes() };
        });
      }, args);
      expect(result.status).toBe(${JSON.stringify(status)});
      expectedOperationBytes = result.bytes;
      expect(expectedOperationBytes).toBeTypeOf('string');
    });
    afterAll(() => writeFileSync(resultPath, JSON.stringify({
      root: f.root,
      rootExists: existsSync(f.root),
      expectedOperationBytes,
      actualOperationBytes: readOperationBytes(),
    })));
  `;
