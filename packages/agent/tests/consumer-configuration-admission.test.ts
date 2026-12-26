import { expect, spyOn, test } from 'bun:test';
import { createHash, randomUUID } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { configuredTestContext } from './configured-context.js';
import { fixtureInitializationTemplates } from './helpers/runtime-initialization-fixture.js';
import { completeProjectUpgradeFixture, makeFreshRepository } from './helpers/project-upgrade-fixture.js';
import {
  assertLoadedRuntimeConfig,
  capturedRuntimeConfigurationBinding,
  loadRuntimeConfig,
  readRuntimeConfigurationForObservation,
  runtimeConfigDigest,
} from '../src/config/runtime-config.js';
import {
  PROJECT_CONFIGURATION_PATHS,
  RUNTIME_INITIALIZATION_PATH,
  RUNTIME_INITIALIZATION_PENDING_PATH,
} from '../src/config/project-paths.js';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.js';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.js';
import { deriveWorkspaceId } from '../src/workspace-identity.js';
import { openHostStateDatabase } from '../src/host-state.js';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.js';
import {
  configuredHostPreOpenValidator,
  openConfiguredMastraSessionLedger,
  openConfiguredSessionHandoffStore,
} from '../src/orchestration/persistent-session-handoff.js';

function checkConfigLockRecovery(root: string, slot: string, expected: ReturnType<typeof loadRuntimeConfig>): void {
  const lock = path.join(root, path.dirname(slot), '.' + path.basename(slot) + '.cas.lock');

  const payload = (pid: number) =>
    JSON.stringify({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: pid, label: 'fixture' });

  const live = payload(process.pid);
  writeFileSync(lock, live, { flag: 'wx' });
  expect(() => loadRuntimeConfig(root)).toThrow();
  expect(readFileSync(lock, 'utf8')).toBe(live);
  writeFileSync(lock, payload(2147483647));
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  expect(loadRuntimeConfig(root)).toBe(expected);
  expect(existsSync(lock)).toBe(false);
}

function checkWarmLoad(root: string, config: ReturnType<typeof loadRuntimeConfig>, ...directories: string[]) {
  const times = () => directories.map((directory) => lstatSync(directory, { bigint: true }).mtimeNs);
  const before = times();
  expect(loadRuntimeConfig(root)).toBe(config);
  expect(times()).toEqual(before);
}

function loadObservedConfig(root: string, bytes: Buffer) {
  const digest = 'agent-runtime.config.v1.yaml:' + createHash('sha256').update(bytes).digest('hex');
  expect(readRuntimeConfigurationForObservation(root).source_digest).toBe(digest);
  const config = loadRuntimeConfig(root);
  expect(capturedRuntimeConfigurationBinding(config).source_digest).toBe(digest);

  return config;
}

function prepareAdmission(root: string) {
  const source = configuredTestContext().repositoryRoot;
  const bundle = path.resolve(import.meta.dirname, '..');
  mkdirSync(path.join(root, '.agent'));
  mkdirSync(path.join(root, 'docs/agent-instructions'), { recursive: true });

  for (const file of ['AGENTS.md', 'AGENT.sidecar.md', 'docs/agent-instructions/documentation-policy.v1.json'])
    copyFileSync(path.join(source, file), path.join(root, file));
  const filename = 'agent-runtime.config.v1.yaml';
  const configPath = path.join(root, filename);
  const original = readFileSync(path.join(source, filename));
  const comment = Buffer.concat([original, Buffer.from('\n# '), Buffer.from([0xfe, 0x0a])]);

  writeFileSync(configPath, comment);
  const config = loadObservedConfig(root, comment);
  checkWarmLoad(root, config, root, path.join(root, '.agent'));

  if (process.platform === 'linux') {
    checkConfigLockRecovery(root, RUNTIME_INITIALIZATION_PENDING_PATH, config);
    checkConfigLockRecovery(root, filename, config);
  }

  const workspace = deriveWorkspaceId(config.repository.repository_id, root);

  const receipt = {
    schema: 'RuntimeInitialization/v1',
    version: 1,
    provenance: 'generated',
    repository_id: config.repository.repository_id,
    project_ids: config.projects.map((project) => project.project_id).sort(),
    integrations_digest: canonicalJsonDigest(config.integrations),
    workspace_id: workspace,
    workspace_binding_status: 'pending',
    bundle: config.runtime.bundle,
    config_digest: runtimeConfigDigest(config),
    schema_sha256: createHash('sha256')
      .update(readFileSync(path.join(bundle, 'schemas/runtime-initialization.v1.schema.json')))
      .digest('hex'),
    templates: fixtureInitializationTemplates(source, bundle),
    created_at: new Date().toISOString(),
  };

  const pending = path.join(root, RUNTIME_INITIALIZATION_PENDING_PATH);
  const receiptPath = path.join(root, RUNTIME_INITIALIZATION_PATH);
  const serialized = JSON.stringify(receipt);
  writeFileSync(receiptPath, serialized);
  writeFileSync(pending, serialized);

  return { config, configPath, comment, pending, receiptPath, serialized, workspace };
}

test('consumer pending and stale configuration fence Host creation and release admission', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'consumer-config-admission-'));

  try {
    const { config, configPath, comment, pending, receiptPath, serialized, workspace } = prepareAdmission(root);
    expect(() => loadRuntimeConfig(root)).not.toThrow();
    const validate = configuredHostPreOpenValidator(root, config);
    const relative = '.agent/consumer-admission-test.sqlite';
    const target = path.join(root, relative);

    const openAndClose = (check: typeof validate) =>
      closeWorkspaceDatabaseWithAdmission(openHostStateDatabase(root, relative, workspace, check));

    const expectHostBlocked = () => {
      expect(() => openAndClose(validate)).toThrow();
      expect(existsSync(target)).toBe(false);
    };

    writeFileSync(pending, JSON.stringify({ schema: 'ConsumerConfigurationOperation/v1' }));
    expect(() => openConfiguredSessionHandoffStore(root)).toThrow();
    expect(() => openConfiguredMastraSessionLedger(root)).toThrow();
    expect(existsSync(path.join(root, config.control.work_root))).toBe(false);
    expectHostBlocked();
    writeFileSync(pending, '{');
    expect(() => loadRuntimeConfig(root)).toThrow();
    rmSync(pending);
    writeFileSync(receiptPath, serialized + '\n');
    expectHostBlocked();
    writeFileSync(receiptPath, serialized);
    comment[comment.length - 2] = 0xff;
    writeFileSync(configPath, comment);
    expectHostBlocked();
    const current = loadObservedConfig(root, comment);
    const getAccess = safeRepositoryAccess.requireSafeRepositoryAccess;
    let receiptReads = 0;

    const observeReceipt = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation(
      (targetRoot) => {
        const access = getAccess(targetRoot);

        if (targetRoot !== root) return access;

        return {
          ...access,
          readBytes(slot, label) {
            const bytes = access.readBytes(slot, label);

            if (slot === RUNTIME_INITIALIZATION_PATH && ++receiptReads === 1)
              writeFileSync(receiptPath, Buffer.concat([bytes, Buffer.from('\n')]));

            return bytes;
          },
        };
      },
    );

    try {
      const validateCaptured = configuredHostPreOpenValidator(root, current);
      expect(() => openAndClose(validateCaptured)).toThrow('runtime initialization receipt changed before Host open');
      expect(receiptReads).toBe(2);
      expect(existsSync(target)).toBe(false);
    } finally {
      observeReceipt.mockRestore();
      writeFileSync(receiptPath, serialized);
    }

    openAndClose(configuredHostPreOpenValidator(root, current));
    expect(existsSync(target)).toBe(true);
    const store = openConfiguredSessionHandoffStore(root);
    store.close();
  } finally {
    console.info('Retained consumer fixture: ' + root);
  }
});

const readonlyObservationCaseBudgetMs = 120_000;

test(
  'readonly observation captures the activated three-input source without authority or filesystem writes',
  async () => {
    const started = performance.now();

    const assertWithinBudget = () => {
      if (performance.now() - started > readonlyObservationCaseBudgetMs)
        throw new Error('Readonly observation case budget expired');
    };

    const root = await makeFreshRepository('consumer-config-observation-', { includeLocalInstructions: false });
    let passed = false;

    const files = (directory: string, prefix = ''): string[] =>
      readdirSync(directory, { withFileTypes: true })
        .flatMap((entry) => {
          const relative = prefix ? prefix + '/' + entry.name : entry.name;

          return entry.isDirectory() ? [relative, ...files(path.join(directory, entry.name), relative)] : [relative];
        })
        .sort();

    try {
      assertWithinBudget();
      await completeProjectUpgradeFixture(root, {
        operationId: 'consumer-observation-001',
        actor: 'test-owner: configuration observation',
        instructionRef: 'tests/consumer-configuration-admission.test.ts',
      });
      assertWithinBudget();
      const authorized = loadRuntimeConfig(root);
      const projectFile = path.join(root, PROJECT_CONFIGURATION_PATHS.project);
      const projectDirectory = path.dirname(projectFile);
      checkWarmLoad(root, authorized, projectDirectory);

      if (process.platform === 'linux') {
        checkConfigLockRecovery(root, PROJECT_CONFIGURATION_PATHS.project, authorized);

        const quarantine = path.join(
          projectDirectory,
          '..' + path.basename(projectFile) + '.cas.lock.' + randomUUID() + '.reclaimed',
        );

        writeFileSync(quarantine, 'pending custody', { flag: 'wx' });
        expect(() => loadRuntimeConfig(root)).toThrow();
        expect(readFileSync(quarantine, 'utf8')).toBe('pending custody');
        rmSync(quarantine);
      }

      const before = files(root);
      const snapshot = readRuntimeConfigurationForObservation(root);
      expect(files(root)).toEqual(before);
      expect(snapshot.source).toBe(PROJECT_CONFIGURATION_PATHS.project);
      expect(snapshot.source_digest).toBe(capturedRuntimeConfigurationBinding(authorized).source_digest);
      expect(snapshot.config).toEqual(authorized);
      expect(snapshot.config).not.toBe(authorized);
      expect(Object.isFrozen(snapshot)).toBe(true);
      expect(Object.isFrozen(snapshot.config)).toBe(true);
      expect(Object.isFrozen(snapshot.config.projects)).toBe(true);
      expect(Object.isFrozen(snapshot.config.projects[0])).toBe(true);
      expect(() => assertLoadedRuntimeConfig(snapshot.config, root)).toThrow();

      for (const relative of Object.values(PROJECT_CONFIGURATION_PATHS)) {
        const file = path.join(root, relative);
        const original = readFileSync(file);

        try {
          writeFileSync(file, Buffer.concat([original, Buffer.from('\n# drift\n')]));
          expect(() => readRuntimeConfigurationForObservation(root)).toThrow();
          expect(() => loadRuntimeConfig(root)).toThrow();
        } finally {
          writeFileSync(file, original);
        }
      }

      expect(readRuntimeConfigurationForObservation(root).source_digest).toBe(snapshot.source_digest);
      expect(files(root)).toEqual(before);
      assertWithinBudget();
      passed = true;
    } finally {
      console.error('Retained readonly configuration observation fixture: ' + root);

      if (passed) assertWithinBudget();
    }
  },
  readonlyObservationCaseBudgetMs,
);
