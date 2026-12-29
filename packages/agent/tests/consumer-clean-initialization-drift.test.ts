import path from 'node:path';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.ts';
import * as workspaceIdentity from '../src/workspace-identity.ts';
import { expect, spyOn, test } from 'bun:test';
import { existsSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJsonImageWithNodeLimit, MAX_CANONICAL_NODES } from '../src/contracts/canonical-json-core.ts';
import {
  pendingPath,
  HISTORY_ROOT,
  CLEAN_INIT_CASE_TIMEOUT_MS,
  loadOperationOwner,
  makeFixture,
  readFence,
  finishFixture,
  assertInitialIntentDriftDenial,
  observeAdmittedPendingReads,
  deriveWorkspaceId,
} from './helpers/consumer-clean-initialization-support.ts';

test('clean-init stops before directory creation when the second journal replacement loses its exact image', () =>
  assertJournalRefusal('bytes'));

test('clean-init refuses a different journal root before the first replacement', () => assertJournalRefusal('root'));

async function assertJournalRefusal(change: 'root' | 'bytes') {
  const owner = await loadOperationOwner();
  const fixture = await makeFixture('clean-init-journal-drift-');
  let passed = false;

  try {
    const { operation } = owner.planConsumerCleanInitialization(fixture.request);
    const operationId = operation.operation_id;
    const file = path.join(fixture.root, pendingPath);
    const pending = Buffer.from(canonicalJsonImageWithNodeLimit(operation, 0, MAX_CANONICAL_NODES).json);
    writeFileSync(file, pending, { flag: 'wx' });
    const expectedState = { pending_sha256: createHash('sha256').update(pending).digest('hex') };
    const config = readFileSync(fixture.configPath);
    const original = safeRepositoryAccess.requireSafeRepositoryAccess;
    let writes = 0;
    let drift = pending;

    const spy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
      const access = original(root);

      if (root !== fixture.root) return access;

      return {
        ...access,
        directoryIdentity(target, label) {
          const identity = access.directoryIdentity(target, label);

          return change === 'root' && label === 'clean initialization journal root' ? identity + ':replaced' : identity;
        },
        async replaceAtomicAsync(target, hash, bytes, label, expectedRoot) {
          if (target === pendingPath) expect(expectedRoot).toBe(operation.root_identity);
          await access.replaceAtomicAsync(target, hash, bytes, label, expectedRoot);

          if (target === pendingPath && ++writes === 2) {
            drift = Buffer.from(bytes + '\n');
            writeFileSync(file, drift);
          }
        },
      };
    });

    try {
      await Promise.resolve(
        expect(
          owner.resumeConsumerCleanInitialization({
            repositoryRoot: fixture.root,
            operationId,
            planBinding: operation.binding,
            expectedState,
            authorization: { action: 'resume', operation_id: operationId, plan_binding: operation.binding },
          }),
        ).rejects.toThrow(
          change === 'root' ? 'journal root identity differs' : 'journal CAS result is not the exact owned image',
        ),
      );
    } finally {
      spy.mockRestore();
    }

    expect(writes).toBe(change === 'root' ? 0 : 2);
    expect(readFileSync(file)).toEqual(drift);
    expect(readFileSync(fixture.configPath)).toEqual(config);
    expect(existsSync(path.join(fixture.root, HISTORY_ROOT))).toBe(false);
    passed = true;
  } finally {
    await finishFixture(fixture.root, passed);
  }
}

test(
  'initial intent refuses inventory drift and missing config before callback or fence creation',
  async () =>
    assertInitialIntentDriftDenial(
      'inventory',
      (fixture, entry) => {
        expect(entry.path).toBe('agent-runtime.config.v1.yaml');
        const file = path.join(fixture.root, entry.path);
        const bytes = readFileSync(file);
        expect(bytes.byteLength).toBeGreaterThan(0);
        writeFileSync(file, Buffer.concat([bytes, Buffer.from('\n')]));
      },
      false,
    ),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'initial intent refuses preserved byte drift before callback or fence creation',
  async () =>
    assertInitialIntentDriftDenial(
      'preserved',
      (fixture, entry) => {
        const file = path.join(fixture.root, entry.path);
        const bytes = readFileSync(file);
        expect(bytes.byteLength).toBeGreaterThan(0);
        bytes[0] = bytes[0]! ^ 1;
        writeFileSync(file, bytes);
      },
      false,
    ),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'initial intent refuses same-byte preserved identity drift on held-fence reattach',
  async () =>
    assertInitialIntentDriftDenial(
      'preserved',
      (fixture, entry) => {
        const file = path.join(fixture.root, entry.path);
        const temporary = file + '.replacement-' + randomUUID();
        const bytes = readFileSync(file);
        const before = lstatSync(file, { bigint: true });
        writeFileSync(temporary, bytes, { flag: 'wx' });
        rmSync(file);
        renameSync(temporary, file);
        const after = lstatSync(file, { bigint: true });
        expect(readFileSync(file)).toEqual(bytes);
        expect(after.dev === before.dev && after.ino === before.ino).toBe(false);
      },
      true,
    ),
  CLEAN_INIT_CASE_TIMEOUT_MS,
);

test(
  'clean-init rejects pending byte drift inside live Host admission',
  async () => {
    const owner = await loadOperationOwner();

    const fixture = await makeFixture('clean-init-admitted-pending-drift-');
    let passed = false;

    try {
      const operationId = await owner.publishConsumerCleanInitializationIntent(fixture.request);
      const operation = owner.inspectConsumerCleanInitialization(fixture.root).operation;

      if (!operation) throw new Error('Expected the published pending operation');
      const pendingFile = path.join(fixture.root, pendingPath);
      const pendingBefore = readFileSync(pendingFile);
      const configBefore = readFileSync(fixture.configPath);
      const drift = Buffer.concat([pendingBefore, Buffer.from('\n')]);
      const observation = observeAdmittedPendingReads(fixture.root);
      let readsBeforeDrift: number | undefined;
      let callbackEntered = false;

      const workspaceSpy = spyOn(workspaceIdentity, 'deriveWorkspaceId').mockImplementation((repository, root) => {
        const id = deriveWorkspaceId(repository, root);

        if (observation.admitted && root === fixture.root && readsBeforeDrift === undefined) {
          readsBeforeDrift = observation.reads;
          writeFileSync(pendingFile, drift);
        }

        return id;
      });

      try {
        await Promise.resolve(
          expect(
            owner.withAcquiredConsumerCleanInitialization({ repositoryRoot: fixture.root, operationId }, async () => {
              callbackEntered = true;
            }),
          ).rejects.toThrow('exact pending bytes changed'),
        );

        if (readsBeforeDrift === undefined) throw new Error('Expected drift after Host admission');
        expect(observation.reads).toBe(readsBeforeDrift + 1);
      } finally {
        workspaceSpy.mockRestore();
        observation.restore();
      }

      expect(callbackEntered).toBe(false);
      expect(readFileSync(pendingFile)).toEqual(drift);
      expect(readFileSync(fixture.configPath)).toEqual(configBefore);
      expect(existsSync(path.join(fixture.root, operation.archive_root))).toBe(false);
      writeFileSync(pendingFile, pendingBefore);
      expect(
        await readFence(fixture.root, fixture.hostRelative, fixture.workspaceId, operationId, pendingBefore),
      ).toMatchObject({ status: 'held', generation: 1, revision: 1 });
      passed = true;
    } finally {
      await finishFixture(fixture.root, passed);
    }
  },
  CLEAN_INIT_CASE_TIMEOUT_MS,
);
