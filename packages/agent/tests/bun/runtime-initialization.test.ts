import { withTempRoot } from '../helpers/temp-root.ts';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import type { Database } from 'bun:sqlite';
import { runInNewContext } from 'node:vm';
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { __setFsSafeTestHooksForTest } from '@openclaw/fs-safe/test-hooks';
import {
  bindRuntimeInitialization,
  readRuntimeInitializationAuthority,
  RuntimeInitializationBindingError,
} from '../../src/runtime-initialization.ts';
import { HostStateStore, openHostStateDatabase } from '../../src/host-state.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { deriveWorkspaceId, WorkspaceIdentityError } from '../../src/workspace-identity.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { makeFreshRepository } from '../helpers/project-upgrade-fixture.js';
import { expectAsyncReturned, expectReturned } from '../helpers/expect-rejection.ts';
import { isObjectValue, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { concurrent, setup, upgrade, type Binding } from '../helpers/runtime-initialization-binding-fixture.ts';
import { guard, quarantine, unsafe, expectNoRetryDelay } from '../helpers/runtime-initialization-binding-locks.ts';
import * as effects from '../helpers/runtime-initialization-binding-effects.ts';
import { drain, launch, race, type Racer } from '../helpers/runtime-initialization-binding-racers.ts';

let root = '';
let fixture: Binding;
let database: Database | undefined;
let racers: Racer[] = [];
let caseCompleted = false;
let projectAuthorityFixtureRoot: string | undefined;

function invokeWorkspaceIdentityAtJavaScriptBoundary(
  repositoryId: string | number | { toString: () => string },
  repositoryRoot: string | null,
): never {
  runInNewContext('deriveWorkspaceId(repositoryId, repositoryRoot)', {
    deriveWorkspaceId,
    repositoryId,
    repositoryRoot,
  });
  throw new Error('Workspace identity accepted an invalid runtime argument.');
}

beforeEach(() => {
  caseCompleted = false;
  root = '';
  database = undefined;
  racers = [];
  root = mkdtempSync(path.join(tmpdir(), 'vida-init-binding-'));

  const prepared = setup(root);
  database = openHostStateDatabase(root, '.agent/host.sqlite', prepared.workspaceId);
  fixture = { ...prepared, database, store: new HostStateStore(database, prepared.workspaceId) };
});

afterEach(async () => {
  __setFsSafeTestHooksForTest(undefined);

  await drain(racers);
  racers = [];

  if (projectAuthorityFixtureRoot !== undefined) {
    if (!caseCompleted) {
      console.error('INIT_V2_AUTHORITY_FIXTURE_RETAINED', { root: projectAuthorityFixtureRoot, caseCompleted });
    } else {
      rmSync(projectAuthorityFixtureRoot, { recursive: true, force: true });
    }

    projectAuthorityFixtureRoot = undefined;
  }

  let closeFailure: { readonly error: unknown } | undefined;

  if (database) {
    try {
      closeWorkspaceDatabaseWithAdmission(database);
    } catch (error) {
      closeFailure = { error };
    }

    if (closeFailure === undefined) database = undefined;
  }

  if (root.length === 0) {
    console.error('INIT_FIXTURE_ROOT_NOT_CREATED', { caseCompleted, closeFailure });

    if (closeFailure !== undefined) throw closeFailure.error;

    return;
  }

  if (!caseCompleted || closeFailure !== undefined) {
    console.error('INIT_FIXTURE_ROOT_RETAINED', { root, caseCompleted, closeFailure });

    if (closeFailure !== undefined) throw closeFailure.error;

    return;
  }

  console.error('INIT_FIXTURE_ROOT_REMOVE_START', { root });

  try {
    rmSync(root, { recursive: true, force: true });
  } catch (error) {
    console.error('INIT_FIXTURE_ROOT_REMOVE_FAILED', { root, error });
    throw error;
  }

  console.error('INIT_FIXTURE_ROOT_REMOVED', { root });
});

function invalidIdentity(action: () => void, message = 'repository identity is invalid') {
  let error: unknown;

  try {
    action();
  } catch (failure) {
    error = failure;
  }

  expect(error).toBeInstanceOf(WorkspaceIdentityError);
  expect(error).toMatchObject({ name: 'WorkspaceIdentityError', code: 'GAP-WORKSPACE-IDENTITY-001', message });
}

test('derives one stable workspace ID for normalized spelling and different IDs for another checkout', () => {
  const { receipt, receiptPath } = fixture;
  expect(expectReturned(() => deriveWorkspaceId(receipt.repository_id, path.join(root, '.')))).toBe(
    receipt.workspace_id,
  );
  const loadedConfig = loadRuntimeConfig(root);
  withTempRoot('vida-other-workspace-', (other) => {
    expect(expectReturned(() => deriveWorkspaceId(receipt.repository_id, other))).not.toBe(receipt.workspace_id);
    expect(() => readRuntimeInitializationAuthority(other, loadedConfig)).toThrow(
      'runtime config is not bound to the repository root',
    );
  });

  invalidIdentity(() => deriveWorkspaceId('Invalid Repository ID', root));
  invalidIdentity(() => invokeWorkspaceIdentityAtJavaScriptBoundary(123, root));
  let identityCoercions = 0;

  const observableIdentity = {
    toString: () => {
      identityCoercions++;

      return 'valid-repository';
    },
  };

  invalidIdentity(() => invokeWorkspaceIdentityAtJavaScriptBoundary(observableIdentity, root));
  expect(identityCoercions).toBe(0);

  for (const validIdentity of ['a', '0'])
    expect(expectReturned(() => deriveWorkspaceId(validIdentity, root))).toMatch(/^[a-f0-9]{64}$/u);

  for (const invalidId of ['A', '', '-a', 'a_'])
    expect(() => deriveWorkspaceId(invalidId, root)).toThrow('repository identity is invalid');
  expect(expectReturned(() => deriveWorkspaceId('another-repository', root))).not.toBe(receipt.workspace_id);
  expect(expectReturned(() => deriveWorkspaceId('a'.repeat(64), root))).toMatch(/^[a-f0-9]{64}$/u);
  expect(() => deriveWorkspaceId('a'.repeat(65), root)).toThrow('repository identity is invalid');

  invalidIdentity(() => deriveWorkspaceId(receipt.repository_id, 'relative/root'), 'repository root must be absolute');
  expect(() => invokeWorkspaceIdentityAtJavaScriptBoundary(receipt.repository_id, null)).toThrow(
    WorkspaceIdentityError,
  );
  const missingRoot = path.join(root, 'missing-repository-root');
  expect(existsSync(missingRoot)).toBe(false);
  expect(() => deriveWorkspaceId(receipt.repository_id, missingRoot)).toThrow('repository root is unavailable');
  expect(() => deriveWorkspaceId(receipt.repository_id, receiptPath)).toThrow(
    'repository root must be a non-link directory',
  );

  if (process.platform === 'linux') {
    const linkedRoot = path.join(root, 'linked-checkout');
    symlinkSync(root, linkedRoot, 'dir');
    expect(() => deriveWorkspaceId(receipt.repository_id, linkedRoot)).toThrow(
      'repository root must be a non-link directory',
    );
    unlinkSync(linkedRoot);
  }

  const authority = expectReturned(() => readRuntimeInitializationAuthority(root, loadedConfig));
  expect(authority).toEqual({
    format: 'RuntimeInitialization/v1',
    receipt,
    binding: {
      repository_id: receipt.repository_id,
      project_ids: receipt.project_ids,
      workspace_id: receipt.workspace_id,
      config_digest: receipt.config_digest,
      integrations_digest: receipt.integrations_digest,
    },
  });
  caseCompleted = true;
});

test('reads v2 initialization authority from a completed real project upgrade', async () => {
  const projectRoot = await makeFreshRepository('vida-init-authority-v2-');
  projectAuthorityFixtureRoot = projectRoot;

  await upgrade(projectRoot);
  caseCompleted = true;
}, 90_000);

test('same workspace binding is idempotent under concurrent callers', async () => {
  await concurrent(fixture);
  caseCompleted = true;
});

for (const [title, check, timeout] of [
  [
    'workspace binding retries a read-only activation preflight while its owned reclaim guard remains',
    () => guard(fixture, 'wait'),
    5000,
  ],
  [
    'workspace binding retains receipt and exact reclaim guard after read-only preflight contention expires',
    () => guard(fixture, 'activation'),
    5000,
  ],
  [
    'workspace binding retains receipt and lock reclaim guard when contention expires at the deadline',
    () => guard(fixture, 'receipt'),
    5000,
  ],
  [
    'workspace binding does not retry typed contention from the receipt replacement effect',
    () => effects.contention(fixture),
    5000,
  ],
  ['workspace binding denies an unsafe activation reclaim guard without retrying', () => unsafe(fixture), 5000],
  [
    'workspace binding waits for an owned activation lock quarantine to clear before binding once',
    () => quarantine(fixture, false),
    6000,
  ],
  [
    'workspace binding retains an orphan activation lock quarantine after read admission expires',
    () => quarantine(fixture, true),
    5000,
  ],
] as const)
  test(
    title,
    async () => {
      if (process.platform === 'linux') await check();
      caseCompleted = true;
    },
    timeout,
  );

test.skipIf(process.platform !== 'win32')(
  'workspace binding retries a disappeared Windows lock before the receipt transition',
  async () => {
    const { receipt, receiptPath, store } = fixture;
    const lockPath = receiptPath + '.lock';
    writeFileSync(lockPath, '{}');
    let injected = false;
    __setFsSafeTestHooksForTest({
      afterOpen: (file: string) => {
        if (injected || path.resolve(file) !== lockPath) return;
        injected = true;
        unlinkSync(lockPath);
        const persistedReceipt: unknown = JSON.parse(readFileSync(receiptPath, 'utf8'));

        if (
          !isObjectValue(persistedReceipt) ||
          persistedReceipt === null ||
          !('workspace_binding_status' in persistedReceipt) ||
          !isStringValue(persistedReceipt.workspace_binding_status)
        )
          throw new Error('Persisted initialization receipt has no string binding status.');
        expect(persistedReceipt.workspace_binding_status).toBe('pending');
        throw Object.assign(new Error('deleted opened lock'), {
          code: 'EPERM',
          syscall: 'stat',
          path: path.join(path.parse(root).root, '$Extend', '$Deleted', 'fixture'),
        });
      },
    });
    const bound = await expectAsyncReturned(() => bindRuntimeInitialization(root, store));
    expect(injected).toBe(true);
    expect(bound).toEqual({ ...receipt, workspace_binding_status: 'bound' });
    const boundBytes = readFileSync(receiptPath);
    expect(await expectAsyncReturned(() => bindRuntimeInitialization(root, store))).toEqual(bound);
    expect(readFileSync(receiptPath)).toEqual(boundBytes);
    caseCompleted = true;
  },
  20_000,
);

test('foreign or stale receipt is rejected without replacing the pending bytes', async () => {
  const { receipt, receiptPath, store } = fixture;

  for (const [field, value, expectedError] of [
    ['workspace_id', 'f'.repeat(64), 'initialization workspace identity differs'],
    ['repository_id', 'foreign', 'initialization repository identity differs'],
    ['project_ids', ['foreign'], 'initialization project set differs'],
    ['integrations_digest', 'f'.repeat(64), 'initialization integrations are stale'],
    ['config_digest', 'f'.repeat(64), 'initialization config digest is stale'],
    ['schema_sha256', 'f'.repeat(64), 'Initialization receipt schema digest is stale.'],
    ['workspace_binding_status', 'foreign', 'Initialization receipt does not satisfy current v1 schema.'],
  ] as const) {
    const bytes = JSON.stringify({ ...receipt, [field]: value }) + '\n';
    writeFileSync(receiptPath, bytes);
    await expectNoRetryDelay(() =>
      Promise.resolve(expect(bindRuntimeInitialization(root, store)).rejects.toThrow(expectedError)),
    );
    expect(readFileSync(receiptPath, 'utf8')).toBe(bytes);
  }

  caseCompleted = true;
});

test('binding errors retain typed cause evidence', async () => {
  const { receiptPath, store } = fixture;
  const bytes = '{ invalid receipt json\n';
  writeFileSync(receiptPath, bytes);
  let caught: unknown;

  try {
    await expectNoRetryDelay(() => bindRuntimeInitialization(root, store));
  } catch (error) {
    caught = error;
  }

  expect(caught).toBeInstanceOf(RuntimeInitializationBindingError);
  expect(caught).toMatchObject({ name: 'RuntimeInitializationBindingError', code: 'GAP-RUNTIME-INIT-BIND-001' });

  if (caught instanceof RuntimeInitializationBindingError) expect(caught.cause).toBeInstanceOf(Error);
  expect(readFileSync(receiptPath, 'utf8')).toBe(bytes);
  caseCompleted = true;
});

test('binding preserves a non-Error replacement failure and retries only after restoring the owner', async () => {
  await effects.undefinedFailure(fixture);
  caseCompleted = true;
});

test.each(['EEXIST', 'file_lock_timeout'] as const)(
  'binding retries repeated pre-entry %s collisions and performs exactly one real receipt replacement',
  async (code) => {
    const collisions = [
      Object.assign(new Error('pre-entry lock collision'), { code }),
      Object.assign(() => undefined, { code }),
    ];

    expect(await expectAsyncReturned(() => effects.preEntry(fixture, collisions))).toEqual({
      ...fixture.receipt,
      workspace_binding_status: 'bound',
    });
    caseCompleted = true;
  },
);

test('binding denies a disagreeing configuration-source observation before replacing the real receipt', async () => {
  await effects.disagree(fixture);
  caseCompleted = true;
});

test('binding propagates a generic pre-entry lock error without retrying or changing receipt bytes', async () => {
  await effects.generic(fixture);
  caseCompleted = true;
});

test('fails closed when the host store or persisted receipt does not match deterministic workspace identity', async () => {
  const { receiptPath, store } = fixture;
  const bytes = readFileSync(receiptPath);
  await Promise.resolve(
    expect(bindRuntimeInitialization(root, new Proxy(store, {}))).rejects.toThrow('trusted HostStateStore'),
  );
  await expectNoRetryDelay(() =>
    Promise.resolve(
      expect(bindRuntimeInitialization(root, new HostStateStore(database!, 'f'.repeat(64)))).rejects.toThrow(
        'trusted host workspace differs',
      ),
    ),
  );
  expect(readFileSync(receiptPath)).toEqual(bytes);
  rmSync(receiptPath);
  let missingReceiptFailure: unknown;

  try {
    await expectNoRetryDelay(() => bindRuntimeInitialization(root, store));
  } catch (error) {
    missingReceiptFailure = error;
  }

  expect(missingReceiptFailure).toBeInstanceOf(RuntimeInitializationBindingError);
  expect(missingReceiptFailure).toMatchObject({
    name: 'RuntimeInitializationBindingError',
    code: 'GAP-RUNTIME-INIT-BIND-001',
    message: 'runtime initialization receipt is unavailable',
  });
  expect(existsSync(receiptPath)).toBe(false);
  caseCompleted = true;
});

test('competing workspace is denied after the first bind', async () => {
  const { receiptPath, store } = fixture;
  await expectAsyncReturned(() => bindRuntimeInitialization(root, store));
  const bytes = readFileSync(receiptPath);
  await expectNoRetryDelay(() =>
    Promise.resolve(
      expect(bindRuntimeInitialization(root, new HostStateStore(database!, 'f'.repeat(64)))).rejects.toThrow(
        'trusted host workspace differs from repository identity',
      ),
    ),
  );
  expect(readFileSync(receiptPath)).toEqual(bytes);
  caseCompleted = true;
});

describe('separate process initialization', () => {
  beforeEach(() => launch(fixture, racers), 10000);
  test('separate processes bind one pending receipt without changing its identity', async () => {
    await race(fixture, racers);
    caseCompleted = true;
  }, 20000);
});
