import { expect, spyOn } from 'bun:test';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { rejectionReason } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deriveWorkspaceId } from '../../src/workspace-identity.js';
import { loadRuntimeConfig } from '../../src/config/runtime-config.js';
import { acquireStorageReadAdmission } from '../../src/config/storage-read-admission.js';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.js';

export interface RepositoryFixture {
  readonly root: string;
  readonly workspaceId: string;
}

function spyOnNativeDatabaseMethod<Method extends 'close' | 'exec'>(method: Method) {
  const spy = spyOn(Database.prototype, method);
  const original = spy.getMockImplementation();

  if (original === undefined) {
    spy.mockRestore();
    throw new Error('Native SQLite method unavailable for the test: ' + method);
  }

  return { spy, original };
}

export async function rejectedError(operation: Promise<unknown>): Promise<Error> {
  const reason = await rejectionReason(operation);

  if (!(reason instanceof Error)) throw new Error('Expected the operation to reject with an Error.');

  return reason;
}

export function includesError(error: Error, target: Error): boolean {
  return countError(error, target) > 0;
}

export function countError(error: Error, target: Error): number {
  if (error === target) return 1;

  if (!(error instanceof AggregateError)) return 0;
  const nestedErrors: unknown = Object.getOwnPropertyDescriptor(error, 'errors')?.value;

  if (!Array.isArray(nestedErrors)) return 0;
  const causes: readonly unknown[] = nestedErrors;
  let count = 0;

  for (const nested of causes) if (nested instanceof Error) count += countError(nested, target);

  return count;
}

export function includesExpiredMessage(error: Error): boolean {
  if (/expired/u.test(error.message)) return true;

  if (!(error instanceof AggregateError)) return false;
  const nestedErrors: unknown = error.errors;

  if (!Array.isArray(nestedErrors)) return false;

  return nestedErrors.some((nested) => nested instanceof Error && includesExpiredMessage(nested));
}

export function openRepositoryFixture(prefix: string): RepositoryFixture {
  const root = mkdtempSync(path.join(tmpdir(), prefix));

  try {
    const repositoryRoot =
      process.env.AGENT_RUNTIME_TEST_REPOSITORY_ROOT ??
      path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');

    for (const file of ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml'])
      copyFileSync(path.join(repositoryRoot, file), path.join(root, file));
    mkdirSync(path.join(root, '.vida'));
    const config = loadRuntimeConfig(root);

    return { root, workspaceId: deriveWorkspaceId(config.repository.repository_id, root) };
  } catch (error) {
    rmSync(root, { recursive: true, force: true });
    throw error;
  }
}

function closeObservers() {
  const restore: Array<() => void> = [];
  const cleanup: Array<() => void> = [];
  const disarm: Array<() => void> = [];

  return {
    onCleanup: (reset: () => void) => cleanup.push(reset),
    onDisarm: (reset: () => void) => disarm.push(reset),
    observeClose(this: void, before: (db: Database) => void, after: (db: Database) => void) {
      const { spy, original } = spyOnNativeDatabaseMethod('close');
      restore.push(() => spy.mockRestore());
      spy.mockImplementation(function (this: Database, force?: boolean) {
        before(this);
        const result = original.call(this, force);
        after(this);

        return result;
      });
    },
    observeExec(this: void, observe: (db: Database, sql: string) => void) {
      const { spy, original } = spyOnNativeDatabaseMethod('exec');
      restore.push(() => spy.mockRestore());
      spy.mockImplementation(function (this: Database, sql, ...bindings) {
        observe(this, sql.trim().toUpperCase());

        return original.call(this, sql, ...bindings);
      });
    },
    finish() {
      completeOwnedCleanup(
        [...disarm, ...restore, ...cleanup].map((reset) => () => {
          reset();

          return undefined;
        }),
      );
    },
  };
}

export type Observers = ReturnType<typeof closeObservers>;

export async function closeCase(
  prefix: string,
  check: (fixture: RepositoryFixture, observers: Observers) => void | Promise<void>,
  sources: readonly string[] = [],
) {
  const started = process.hrtime.bigint();
  const fixture = openRepositoryFixture(prefix);
  const observers = closeObservers();
  let failure: { error: unknown } | undefined;
  let passed = false;

  try {
    for (const relative of sources) {
      const initialized = new Database(path.join(fixture.root, relative), { create: true, strict: true });

      try {
        initialized.exec('CREATE TABLE fixture(value INTEGER); INSERT INTO fixture VALUES (1);');
      } finally {
        initialized.close();
      }
    }

    if (sources[0]) {
      acquireStorageReadAdmission(fixture.root, fixture.workspaceId, sources[0]).close();
      observers.onCleanup(retryPendingWorkspaceDatabaseCloses);
    }

    await check(fixture, observers);
    passed = true;
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    let settled = false;

    try {
      completeOwnedCleanup(
        [
          () => {
            observers.finish();

            if (passed && process.hrtime.bigint() - started < 5_000_000_000n) {
              rmSync(fixture.root, { recursive: true, force: true });
              settled = true;
            }

            return undefined;
          },
        ],
        failure,
      );
    } finally {
      if (!settled) console.error('Retained failed, expired or unclosed fixture: ' + fixture.root);
    }
  }

  expect(passed).toBe(true);
}
