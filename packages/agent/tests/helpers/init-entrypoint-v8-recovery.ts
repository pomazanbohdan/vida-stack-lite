import { expect, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { initializeProjectFromBundle } from '../../bin/init-core.ts';
import { withExclusiveInitConfigAdmission } from '../../src/config/storage-read-admission.ts';
import { canonicalRepositoryRoot, deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { createInitializationBundle } from './init-bundle.js';
import * as safeRepositoryAccess from '../../src/config/safe-repository-access.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { expectRejection, rejectionReason } from './expect-rejection.ts';

type InitializationRequest = Parameters<typeof initializeProjectFromBundle>[0];

export const packageRoot = path.resolve(import.meta.dirname, '..', '..');

export const integrationNames = [
  'AGENTS.md',
  'AGENT.sidecar.md',
  'agent-runtime.config.v1.yaml',
  'docs',
  '.agent',
] as const;

export async function inProject(label: string, check: (projectRoot: string) => Promise<void> | void) {
  const projectRoot = mkdtempSync(path.join(tmpdir(), 'vida-init-' + label + '-'));

  try {
    await check(projectRoot);
  } catch (error) {
    process.stderr.write(`Retained failed init fixture: ${projectRoot}\n`);

    throw error;
  }

  rmSync(projectRoot, { recursive: true, force: true });
}

export const validRequest = (projectRoot: string, projectMappings = ['alpha=.']): InitializationRequest => ({
  projectRoot,
  repository: 'safe-repository',
  projectMappings,
});

const pendingFile = '.agent/runtime-initialization.pending.v1.json';

export const initFiles = [
  'AGENTS.md',
  'AGENT.sidecar.md',
  'agent-runtime.config.v1.yaml',
  'docs/agent-instructions/documentation-policy.v1.json',
  pendingFile,
  '.agent/runtime-initialization.v1.json',
] as const;

type InitGapFixture = { projectRoot: string; bundle: string; request: InitializationRequest };

export function initState(projectRoot: string) {
  const archive = path.join(projectRoot, '.agent/initialization-provenance');

  return {
    root_entries: readdirSync(projectRoot).sort(),
    directories: ['docs', 'docs/agent-instructions', '.agent', '.agent/initialization-provenance'].map((directory) => ({
      directory,
      entries: existsSync(path.join(projectRoot, directory))
        ? readdirSync(path.join(projectRoot, directory)).sort()
        : null,
    })),
    files: initFiles.map((file) => ({
      file,
      bytes: existsSync(path.join(projectRoot, file)) ? readFileSync(path.join(projectRoot, file)) : null,
    })),
    archive: existsSync(archive)
      ? readdirSync(archive)
          .sort()
          .map((file) => ({ file, bytes: readFileSync(path.join(archive, file)) }))
      : null,
  };
}

export function fixtureRecord<T>(value: T) {
  if (!isRecord(value)) throw new Error('Expected fixture object');

  return value;
}

export function initGapFixture(run: (fixture: InitGapFixture) => Promise<void>) {
  return inProject('gap', (projectRoot) =>
    run({
      projectRoot,
      bundle: createInitializationBundle(packageRoot, projectRoot),
      request: validRequest(projectRoot),
    }),
  );
}

export const publicationTimeout = process.platform === 'win32' ? 20_000 : 5_000;

// The workspace ID binds the path. Recreate the directory and bundle, never reuse a case's mutable files.
type InitializationSeed = { root: string; state: ReturnType<typeof initState> };

let initialized: InitializationSeed | undefined;

export async function prepareInitializedGap() {
  if (initialized) return;
  const deadline = performance.now() + publicationTimeout;
  let seed: InitializationSeed | undefined;

  await initGapFixture(async ({ projectRoot, request, bundle }) => {
    console.info('Initialization seed root', projectRoot);
    assert.equal((await initializeProjectFromBundle(request, bundle)).status, 'initialized');
    const state = initState(projectRoot);
    const receipt = state.files.find(({ file }) => file === '.agent/runtime-initialization.v1.json')?.bytes;
    assert.ok(receipt);
    assert.equal(state.archive?.length, 1);
    assert.deepEqual(state.archive[0]?.bytes, receipt);
    assert.equal(existsSync(path.join(projectRoot, pendingFile)), false);
    const value = fixtureRecord<unknown>(JSON.parse(receipt.toString('utf8')));
    assert.equal(value.provenance, 'generated');
    assert.equal(value.workspace_binding_status, 'pending');
    assert.ok(performance.now() < deadline);
    seed = { root: projectRoot, state };
  });

  initialized = seed;
}

export async function initializedGapFixture(run: (fixture: InitGapFixture) => Promise<void>) {
  const deadline = performance.now() + publicationTimeout;

  if (!initialized) await prepareInitializedGap();
  const seed = initialized;
  assert.ok(seed);
  initialized = undefined;
  const projectRoot = seed.root;

  mkdirSync(projectRoot);
  console.info('Initialized fixture root', projectRoot);

  try {
    const bundle = createInitializationBundle(packageRoot, projectRoot);
    const request = validRequest(projectRoot);

    const root = canonicalRepositoryRoot(projectRoot);
    await withExclusiveInitConfigAdmission(root, deriveWorkspaceId(request.repository, root), async (proof) => {
      proof.assertActive();
    });

    for (const { directory } of seed.state.directories) mkdirSync(path.join(projectRoot, directory));

    for (const { file, bytes } of seed.state.files) {
      if (bytes) writeFileSync(path.join(projectRoot, file), bytes, { flag: 'wx' });
    }

    for (const { file, bytes } of seed.state.archive ?? [])
      writeFileSync(path.join(projectRoot, '.agent/initialization-provenance', file), bytes, { flag: 'wx' });
    assert.deepEqual(initState(projectRoot), seed.state);

    await run({ projectRoot, bundle, request });
    assert.ok(performance.now() < deadline);
    console.info('Removing initialized fixture', projectRoot);
    rmSync(projectRoot, { recursive: true });
    console.info('Removed initialized fixture', projectRoot);
    initialized = seed;
  } catch (error) {
    console.warn('Retained failed initialization fixture', projectRoot);

    throw error;
  }
}

export function restoreNativePending(projectRoot: string, keepReceipt = false): void {
  const directory = path.join(projectRoot, '.agent/initialization-provenance');
  const names = readdirSync(directory);
  expect(names).toHaveLength(1);
  const archived = path.join(directory, names[0]!);
  const bytes = readFileSync(archived);
  writeFileSync(path.join(projectRoot, 'captured-pending.original.json'), bytes, { flag: 'wx' });
  writeFileSync(path.join(projectRoot, pendingFile), bytes, { flag: 'wx' });
  rmSync(archived);

  if (!keepReceipt) rmSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'));
}

function changeProjectTitle(projectRoot: string): void {
  const file = path.join(projectRoot, 'agent-runtime.config.v1.yaml');
  const raw: unknown = parseYaml(readFileSync(file, 'utf8'));
  const config = fixtureRecord(raw);
  const projects = config.projects;

  if (!Array.isArray(projects)) throw new Error('Fixture projects are absent');
  fixtureRecord<unknown>(projects[0]).title = 'changed-after-preflight';
  writeFileSync(file, stringifyYaml(config));
}

export const recoveryFailures = [
  'empty-output',
  'receipt-evidence',
  'intent-provenance',
  'intent-template',
  'receipt-time',
  'empty-pending-output',
  'managed-agents',
  'partial-set',
] as const;

export function corruptRecovery({ projectRoot, bundle }: InitGapFixture, variant: (typeof recoveryFailures)[number]) {
  const receipt = path.join(projectRoot, '.agent/runtime-initialization.v1.json');
  const pending = path.join(projectRoot, pendingFile);
  writeFileSync(path.join(projectRoot, 'captured-receipt.original.json'), readFileSync(receipt), { flag: 'wx' });
  let message: string;

  if (variant === 'empty-output') {
    writeFileSync(path.join(projectRoot, 'AGENT.sidecar.md'), '');
    message = 'Existing project integration file is empty';
  } else if (variant === 'receipt-evidence') {
    const value = fixtureRecord<unknown>(JSON.parse(readFileSync(receipt, 'utf8')));

    if (!Array.isArray(value.templates)) throw new Error('Fixture template evidence missing');
    fixtureRecord<unknown>(value.templates[0]).output_sha256 = '0'.repeat(64);
    writeFileSync(receipt, JSON.stringify(value));
    message = 'Existing initialization receipt differs';
  } else if (variant === 'partial-set') {
    rmSync(receipt);
    rmSync(path.join(projectRoot, 'AGENTS.md'));
    message = 'Reconciliation requires all existing project integration files';
  } else {
    restoreNativePending(projectRoot, variant === 'receipt-time');

    if (variant === 'intent-provenance') {
      const value = fixtureRecord<unknown>(JSON.parse(readFileSync(pending, 'utf8')));
      value.provenance = 'adopted_existing';
      writeFileSync(pending, JSON.stringify(value));
      message = 'Pending initialization intent is not a generated recovery intent';
    } else if (variant === 'intent-template') {
      const template = path.join(bundle, 'templates/AGENT.sidecar.template.md');
      writeFileSync(template, readFileSync(template, 'utf8') + '\nChanged current template.\n');
      message = 'Pending initialization intent differs from the requested identity or current templates';
    } else if (variant === 'receipt-time') {
      const value = fixtureRecord<unknown>(JSON.parse(readFileSync(receipt, 'utf8')));

      if (!isStringValue(value.created_at)) throw new Error('Fixture creation time absent');
      value.created_at = new Date(Date.parse(value.created_at) + 1).toISOString();
      writeFileSync(receipt, JSON.stringify(value));
      message = 'Canonical receipt belongs to a different initialization operation';
    } else {
      writeFileSync(
        path.join(projectRoot, variant === 'managed-agents' ? 'AGENTS.md' : 'AGENT.sidecar.md'),
        variant === 'managed-agents' ? 'Changed managed policy.\n' : '',
      );
      message = 'Managed AGENTS or empty owner output requires explicit diff resolution';
    }
  }

  return message;
}

type Repository = ReturnType<typeof safeRepositoryAccess.requireSafeRepositoryAccess>;

export function observeRepository(projectRoot: string, wrap: (access: Repository) => Repository) {
  const original = safeRepositoryAccess.requireSafeRepositoryAccess;

  return spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((root) => {
    const access = original(root);

    return path.resolve(root) === projectRoot ? wrap(access) : access;
  });
}

export async function checkRecovery({ projectRoot, bundle, request }: InitGapFixture) {
  restoreNativePending(projectRoot, true);
  const before = initState(projectRoot);
  let pendingProbes = 0;

  const accessSpy = observeRepository(projectRoot, (access) => {
    const observeFileExists = access.observeFileExists;

    if (observeFileExists === undefined) return access;

    return {
      ...access,
      observeFileExists: (relative, label) => {
        if (relative === pendingFile) pendingProbes++;

        return observeFileExists(relative, label);
      },
    };
  });

  let failure: unknown;

  try {
    failure = await rejectionReason(initializeProjectFromBundle(request, bundle));
  } finally {
    accessSpy.mockRestore();
  }

  if (!(failure instanceof Error)) throw new Error('Expected pending initialization refusal');
  const blocked: unknown = JSON.parse(failure.message);
  expect(blocked).toEqual({
    status: 'partial_not_ready',
    ready: false,
    existing: initFiles.filter((file) => file !== pendingFile),
    missing: [],
    next_action: 'Use explicit reconciliation to resume the matching recorded initialization intent.',
  });
  expect(initState(projectRoot)).toEqual(before);
  expect(pendingProbes).toBe(4);
  const result = await initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle);
  expect(result.status).toBe('resumed_initialization');
  expect(existsSync(path.join(projectRoot, pendingFile))).toBe(false);
  expect(initState(projectRoot).files.filter((file) => file.file !== pendingFile)).toEqual(
    before.files.filter((file) => file.file !== pendingFile),
  );
}

export async function interruptFirstWrite({ projectRoot, bundle, request }: InitGapFixture) {
  let intercepted = false;

  const accessSpy = observeRepository(projectRoot, (access) => {
    return {
      ...access,
      prepareExclusiveCreation: async () => {
        const creator = await access.prepareExclusiveCreation();

        return {
          ...creator,
          writeExclusive: async (...args: Parameters<typeof creator.writeExclusive>) => {
            if (args[0] === 'AGENTS.md') {
              intercepted = true;
              throw new Error('fixture first-output interruption');
            }

            return creator.writeExclusive(...args);
          },
        };
      },
    };
  });

  try {
    await expectRejection(initializeProjectFromBundle(request, bundle), 'fixture first-output interruption');
  } finally {
    accessSpy.mockRestore();
  }

  expect(intercepted).toBe(true);
  expect(existsSync(path.join(projectRoot, pendingFile))).toBe(true);

  for (const file of initFiles.slice(0, 4)) expect(existsSync(path.join(projectRoot, file))).toBe(false);
  const result = await initializeProjectFromBundle({ ...request, reconcileExisting: true }, bundle);
  expect(result.status).toBe('resumed_initialization');
  expect(existsSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'))).toBe(true);
  expect(existsSync(path.join(projectRoot, pendingFile))).toBe(false);
}

type Race = 'reconcile-output' | 'reconcile-config' | 'resume-output' | 'initial-config';

export function interfere(projectRoot: string, variant: Race) {
  const initial = variant === 'initial-config';
  let armed = false;
  let raced = false;
  let afterRace: ReturnType<typeof initState> | undefined;

  const mutate = () => {
    if (raced) return;
    raced = true;

    if (variant === 'reconcile-config' || initial) changeProjectTitle(projectRoot);
    else {
      const file = path.join(projectRoot, 'AGENT.sidecar.md');
      writeFileSync(file, readFileSync(file, 'utf8') + '\nConcurrent owner note.\n');
    }

    afterRace = initState(projectRoot);
  };

  const accessSpy = observeRepository(projectRoot, (access) => {
    return {
      ...access,
      readBytes(target: string, label: string): Buffer {
        const bytes = access.readBytes(target, label);

        if (
          armed &&
          variant === 'reconcile-config' &&
          target === 'docs/agent-instructions/documentation-policy.v1.json' &&
          label === 'existing project integration file'
        )
          mutate();

        return bytes;
      },
      prepareExclusiveCreation: async () => {
        const creator = await access.prepareExclusiveCreation();
        armed = true;

        if (variant === 'reconcile-output' || variant === 'resume-output') mutate();

        if (!initial) return creator;

        return {
          ...creator,
          writeExclusive: async (...args: Parameters<typeof creator.writeExclusive>) => {
            const result = await creator.writeExclusive(...args);

            if (args[0] === 'docs/agent-instructions/documentation-policy.v1.json') mutate();

            return result;
          },
        };
      },
    };
  });

  return {
    restore: () => accessSpy.mockRestore(),
    verify() {
      expect(raced).toBe(true);
      expect(afterRace).toBeDefined();

      if (afterRace === undefined) throw new Error('Expected native race checkpoint was not observed');
      expect(initState(projectRoot)).toEqual(afterRace);
      expect(existsSync(path.join(projectRoot, '.agent/runtime-initialization.v1.json'))).toBe(false);
    },
  };
}
