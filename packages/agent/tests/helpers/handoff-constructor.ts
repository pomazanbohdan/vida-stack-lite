import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { openHostStateDatabase } from '../../src/host-state.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { sessionHandoffDatabasePath } from '../../src/orchestration/persistent-session-handoff.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { sessionResources } from './handoff-fixture.ts';

type NativeCloseFailure = Error | undefined;

interface SessionAuthorizationChildError {
  readonly name: string;
  readonly message: string;
  readonly code?: string;
  readonly errno?: number;
  readonly syscall?: string;
}

interface SessionAuthorizationChildDiagnostic {
  command: string;
  cwd: string;
  args: readonly string[];
  status: number | null;
  signal: NodeJS.Signals | null;
  error: SessionAuthorizationChildError | { readonly thrown: string } | null;
  stdout: string;
  stderr: string;
  elapsedMs: number | null;
  childElapsedMs: number | null;
  timedOut: boolean | null;
  timeoutMs: number | null;
  cleanupTimeoutMs: number | null;
  cleanupAttempted: boolean | null;
  cleanupOutcome: string | null | undefined;
  cleanupStatus: number | null | undefined;
  cleanupErrorCode: string | null | undefined;
  cleanupElapsedMs: number | null;
}

function combinedConstructorAndCloseFailure(
  repositoryRoot: string,
  factory: (repositoryRoot: string) => void,
  closeFailure: NativeCloseFailure,
): void {
  const fixtureConfig = loadRuntimeConfig(repositoryRoot);
  const fixtureWorkspaceId = deriveWorkspaceId(fixtureConfig.repository.repository_id, repositoryRoot);
  const admittedDatabases: Database[] = [];
  let constructorError: Error | undefined;
  let synchronousFullCount = 0;
  const order: string[] = [];
  const nativeCloseReceivers: Database[] = [];
  const execSpy = spyOn(Database.prototype, 'exec');
  const closeSpy = spyOn(Database.prototype, 'close');
  const originalExec = execSpy.getMockImplementation();
  const originalClose = closeSpy.getMockImplementation();

  if (originalExec === undefined || originalClose === undefined) {
    execSpy.mockRestore();
    closeSpy.mockRestore();
    throw new Error('Native SQLite exec and close methods are required for the handoff fixture');
  }

  execSpy.mockImplementation(function (this: Database, sql, ...bindings) {
    if (sql === 'PRAGMA journal_mode=WAL' && admittedDatabases.length === 0) {
      const main = this.query<{ name: string; file: string }, []>('PRAGMA database_list')
        .all()
        .find((entry) => entry.name === 'main');

      if (main?.file === sessionHandoffDatabasePath(repositoryRoot, fixtureConfig)) admittedDatabases.push(this);
    }

    if (this === admittedDatabases[0] && sql === 'PRAGMA synchronous=FULL') {
      synchronousFullCount += 1;

      if (synchronousFullCount === 2) {
        constructorError ??= new Error('injected Host constructor SQL failure');
        order.push('constructor');
        throw constructorError;
      }
    }

    return originalExec.call(this, sql, ...bindings);
  });

  closeSpy.mockImplementation(function (this: Database, throwOnError?: boolean) {
    if (this === admittedDatabases[0]) {
      nativeCloseReceivers.push(this);

      if (nativeCloseReceivers.length <= 2) {
        if (nativeCloseReceivers.length === 1) order.push('close');
        throw closeFailure;
      }
    }

    return originalClose.call(this, throwOnError);
  });

  let caught: unknown;

  try {
    factory(repositoryRoot);
  } catch (error) {
    caught = error;
  } finally {
    execSpy.mockRestore();
  }

  let assertionError: unknown;
  let hasAssertionError = false;
  let retrySucceeded = false;

  try {
    const admittedDatabase = admittedDatabases[0];
    expect(admittedDatabase).toBeDefined();

    if (admittedDatabase === undefined) throw new Error('configured factory did not open its admitted source');
    expect(constructorError).toBeDefined();
    expect(caught).toBeInstanceOf(AggregateError);

    if (!(caught instanceof AggregateError))
      throw new Error('configured factory did not preserve its aggregate failure');

    const aggregate = caught;

    const originalCauses = <T>(error: T): unknown[] =>
      error instanceof AggregateError ? error.errors.flatMap(originalCauses) : [error];

    const causes = originalCauses(aggregate);
    expect(causes).toHaveLength(2);
    expect(causes[0]).toBe(constructorError);
    expect(causes[1]).toBe(closeFailure);
    expect(order).toEqual(['constructor', 'close']);
    expect(nativeCloseReceivers).toEqual([admittedDatabase]);

    let contenderFailed = false;
    let contenderError: unknown;

    try {
      openHostStateDatabase(repositoryRoot, sessionHandoffDatabaseRelativePath(fixtureConfig), fixtureWorkspaceId);
    } catch (error) {
      contenderFailed = true;
      contenderError = error;
    }

    expect(contenderFailed).toBe(true);
    expect(contenderError).toBeInstanceOf(AggregateError);
    expect(originalCauses(contenderError)).toEqual([closeFailure]);
    expect(nativeCloseReceivers).toEqual([admittedDatabase, admittedDatabase]);
  } catch (error) {
    assertionError = error;
    hasAssertionError = true;
  } finally {
    closeSpy.mockRestore();

    try {
      retryPendingWorkspaceDatabaseCloses();
      retrySucceeded = true;
    } catch (error) {
      sessionResources.retainScratch = true;

      if (!hasAssertionError) {
        assertionError = error;
        hasAssertionError = true;
      }
    }
  }

  if (hasAssertionError) throw assertionError;
  expect(retrySucceeded).toBe(true);
  const admittedDatabase = admittedDatabases[0];

  if (admittedDatabase === undefined) throw new Error('configured factory did not retain its admitted source');
  expect(() => admittedDatabase.query('SELECT 1').get()).toThrow();
}

export { type NativeCloseFailure, combinedConstructorAndCloseFailure, type SessionAuthorizationChildDiagnostic };
