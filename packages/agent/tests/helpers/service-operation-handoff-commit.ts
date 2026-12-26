import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { rmSync } from 'node:fs';
import path from 'node:path';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { expectRejection, expectReturned, expectAsyncReturned } from './expect-rejection.js';
import {
  openServiceOperationDatabase,
  closeServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
} from '../../src/config/service-operation-custody.js';
import { openCustodyFixture } from './service-custody-fixture.js';
import {
  type Route,
  operationId,
  sourceFor,
  prepare,
  persisted,
  finishOperation,
  reopen,
  cleanup,
  handoff,
} from './service-operation-handoff-fixture.ts';

function spyOnDatabaseExec(afterExecution: (database: Database, sql: string) => void): () => void {
  let restoreExec: (() => void) | undefined;
  let installExec = () => undefined;

  const implementation = function (this: Database, sql: string): ReturnType<typeof Database.prototype.exec> {
    const restore = restoreExec;

    if (!restore) throw new Error('Native database exec spy is not active.');
    restore();
    restoreExec = undefined;

    try {
      const result = Database.prototype.exec.call(this, sql);
      afterExecution(this, sql);

      return result;
    } finally {
      installExec();
    }
  };

  installExec = () => {
    const exec = spyOn(Database.prototype, 'exec').mockImplementation(implementation);
    restoreExec = () => exec.mockRestore();
  };

  installExec();

  return () => {
    const restore = restoreExec;
    restoreExec = undefined;
    restore?.();
  };
}

export async function afterCommit(operation: Route) {
  const fixture = openCustodyFixture('service-missing-committed-afterimage-');
  const file = path.join(fixture.root, fixture.relative);
  let restoreExec: (() => void) | undefined;
  let removals = 0;

  const removeAfterCommit = () => {
    restoreExec = spyOnDatabaseExec((database, sql) => {
      if (path.resolve(database.filename) === file && sql === 'COMMIT') {
        // A real commit followed by an external deletion, not a forged CAS result.
        Database.prototype.exec.call(database, 'DELETE FROM agent_host_service_operation_custody');
        removals++;
      }
    });
  };

  try {
    const source = sourceFor(fixture, operation);
    await expectRejection(
      prepare(fixture, operation, source, removeAfterCommit),
      operation === 'handoff' ? 'handed-off owner row disappeared' : 'reconciled owner row disappeared',
    );
    expect(removals).toBe(1);
    restoreExec?.();
    restoreExec = undefined;
    expect(persisted(fixture)).toBeNull();
  } finally {
    restoreExec?.();
    console.error('SERVICE_CUSTODY_AFTERIMAGE_FAULT_FIXTURE_RETAINED', fixture.root);
  }
}

export async function corrupt(label: string, column: string, value: string | number | null) {
  const fixture = openCustodyFixture('handoff-invalid-lineage-');
  let database: ReturnType<typeof openServiceOperationDatabase> | undefined;
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    finishOperation(fixture, 'release-pack-worker');

    const source = reopen(fixture);
    await expectAsyncReturned(() => handoff(fixture, source));
    database = reopen(fixture);
    database
      .query(`UPDATE agent_host_service_operation_custody SET ${column}=? WHERE workspace_id=? AND operation_id=?`)
      .run(value, fixture.workspaceId, operationId);
    expect(() => readServiceOperationCustodyForOperation(database!, fixture.workspaceId, operationId)).toThrow(
      'Service operation custody: stored operation handoff is invalid',
    );
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    cleanup(
      primaryFailure,
      () => {
        if (database) closeServiceOperationDatabase(database);
      },
      () => {
        if (completed) rmSync(fixture.root, { recursive: true, force: true });
        else console.error('SERVICE_CUSTODY_INVALID_HANDOFF_FIXTURE_RETAINED', { root: fixture.root, label });

        return undefined;
      },
    );
  }
}

export async function deletion() {
  const fixture = openCustodyFixture('handoff-missing-afterimage-');
  let completed = false;

  try {
    const prior = finishOperation(fixture, 'release-pack-worker');

    const setup = reopen(fixture);

    setup.exec(
      'CREATE TRIGGER remove_handoff_custody AFTER UPDATE OF owner_kind ON agent_host_service_operation_custody ' +
        "WHEN NEW.owner_kind='release-worker' BEGIN DELETE FROM agent_host_service_operation_custody " +
        'WHERE workspace_id=NEW.workspace_id AND operation_id=NEW.operation_id; END',
    );
    expectReturned(() => closeServiceOperationDatabase(setup));

    const source = reopen(fixture);
    await expectRejection(handoff(fixture, source), 'handed-off owner row disappeared');
    expect(persisted(fixture)).toEqual(prior);
    completed = true;
  } finally {
    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('SERVICE_CUSTODY_MISSING_HANDOFF_AFTERIMAGE_FIXTURE_RETAINED', fixture.root);
  }
}

export async function change(column: string, value: string | number) {
  const fixture = openCustodyFixture('handoff-changed-afterimage-');
  let completed = false;

  try {
    const prior = finishOperation(fixture, 'release-pack-worker');
    const setup = openServiceOperationDatabase(fixture.root, fixture.relative, fixture.workspaceId);

    try {
      const literal = isStringValue(value) ? "'" + value + "'" : String(value);
      setup.exec(
        'CREATE TRIGGER change_handoff_custody AFTER UPDATE OF owner_kind ON agent_host_service_operation_custody ' +
          "WHEN NEW.owner_kind='release-worker' BEGIN UPDATE agent_host_service_operation_custody SET " +
          column +
          '=' +
          literal +
          ' WHERE workspace_id=NEW.workspace_id AND operation_id=NEW.operation_id; END',
      );
    } finally {
      closeServiceOperationDatabase(setup);
    }

    const source = openServiceOperationDatabase(fixture.root, fixture.relative, fixture.workspaceId);
    await expectRejection(handoff(fixture, source), 'handed-off owner row differs from receipt');
    const reopened = openServiceOperationDatabase(fixture.root, fixture.relative, fixture.workspaceId);

    try {
      expect(readServiceOperationCustodyForOperation(reopened, fixture.workspaceId, operationId)).toEqual(prior);
    } finally {
      closeServiceOperationDatabase(reopened);
    }

    completed = true;
  } finally {
    if (completed) rmSync(fixture.root, { recursive: true, force: true });
    else console.error('SERVICE_CUSTODY_CHANGED_HANDOFF_AFTERIMAGE_FIXTURE_RETAINED', fixture.root);
  }
}
