import { expect, spyOn } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import * as nodeFs from 'node:fs';
import * as safeRepositoryAccess from '../../src/config/safe-repository-access.ts';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { STORAGE_ADMISSION_GATE_FILE } from '../../src/config/project-paths.ts';
import { parseRuntimeConfigYaml } from '../../src/config/runtime-config.ts';
import { configuredTestRepositoryRoot } from '../configured-context.ts';
import { expectReturned } from './expect-rejection.ts';
import { completeProjectUpgradeFixture, makeFreshRepository } from './project-upgrade-fixture.js';

export const repositoryRoot = process.env.AGENT_RUNTIME_TEST_CONTEXT_ROOT ?? configuredTestRepositoryRoot();
export const sourceBytes = readFileSync(path.join(repositoryRoot, 'agent-runtime.config.v1.yaml'));

export const yaml = sourceBytes.toString('utf8');
export const originalConfig = expectReturned(() => parseRuntimeConfigYaml(yaml));

export function createLegacyConfigFixture() {
  const deadlineAt = performance.now() + 5000;
  const root = mkdtempSync(path.join(tmpdir(), 'config-repair-cache-'));

  const write = (relative: string, contents: string) => {
    const file = path.join(root, relative);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, contents);
  };

  for (const marker of originalConfig.repository.root_markers) {
    if (marker === '.git') mkdirSync(path.join(root, marker));
    else write(marker, 'fixture marker\n');
  }

  for (const source of originalConfig.knowledge.sources)
    if (source.kind === 'local') write(source.location, 'fixture source\n');

  const configFile = path.join(root, 'agent-runtime.config.v1.yaml');
  writeFileSync(configFile, sourceBytes);

  return { root, configFile, deadlineAt };
}

function closeLegacyConfigFixture(passed: boolean, ...fixtures: ReturnType<typeof createLegacyConfigFixture>[]): void {
  const errors: unknown[] = [];

  for (const owned of fixtures) {
    try {
      if (passed && performance.now() < owned.deadlineAt) rmSync(owned.root, { recursive: true, force: true });
      else console.error('Retained failed or expired configuration fixture: ' + owned.root);
    } catch (error) {
      console.error('Retained configuration fixture after cleanup failure: ' + owned.root);
      errors.push(error);
    }
  }

  if (errors.length) throw new AggregateError(errors, 'Configuration fixture cleanup failed.');
}

export function withLegacy(check: (fixture: ReturnType<typeof createLegacyConfigFixture>) => void) {
  const fixture = createLegacyConfigFixture();
  let passed = false;

  try {
    check(fixture);
    passed = true;
  } finally {
    closeLegacyConfigFixture(passed, fixture);
  }
}

type ConfigFixture = ReturnType<typeof createLegacyConfigFixture>;

export async function withConsumerRoots(
  check: (pair: {
    first: ConfigFixture;
    second: ConfigFixture;
    packageRoot: string;
    env: { AGENT_RUNTIME_TEST_REPOSITORY_ROOT: string };
    replaceRoot: () => void;
  }) => Promise<void>,
) {
  const first = createLegacyConfigFixture();
  const second = createLegacyConfigFixture();
  const owned: [ConfigFixture, ConfigFixture] = [{ ...first }, { ...second }];
  let passed = false;

  const replaceRoot = () => {
    const moved = first.root + '.retained-original';

    if (nodeFs.existsSync(moved)) throw new Error('Owned configuration move destination already exists.');
    nodeFs.renameSync(first.root, moved);
    owned[0].root = moved;
    nodeFs.renameSync(second.root, first.root);
    owned[1].root = first.root;
  };

  try {
    await check({
      first,
      second,
      packageRoot: path.join(first.root, 'packages/agent'),
      env: { AGENT_RUNTIME_TEST_REPOSITORY_ROOT: first.root },
      replaceRoot,
    });
    passed = true;
  } finally {
    closeLegacyConfigFixture(passed, ...owned);
  }
}

export function publishGate(root: string, bytes = Buffer.from('unvalidated gate fixture bytes\n')) {
  const vida = path.join(root, '.vida');
  const gate = path.join(vida, STORAGE_ADMISSION_GATE_FILE);
  mkdirSync(vida, { recursive: true });
  writeFileSync(gate, bytes);

  return { vida, gate };
}

export function observeGate(root: string, afterListing?: () => void) {
  const seen = { checks: 0, listings: 0, guarded: false };
  const originalRequire = safeRepositoryAccess.requireSafeRepositoryAccess;

  const spy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((requestedRoot) => {
    const access = originalRequire(requestedRoot);

    if (path.resolve(requestedRoot) !== path.resolve(root)) return access;

    return {
      ...access,
      observeFileExists(target: string, label: string) {
        if (target === '.vida') seen.checks++;

        if (target === '.vida/layout.v1.json' && label === 'project upgrade output evidence') seen.guarded = true;

        return (access.observeFileExists ?? access.fileExists)(target, label);
      },
      listFiles(target: string, label: string) {
        const entries = access.listFiles(target, label);

        if (target === '.vida' && ++seen.listings === 1) afterListing?.();

        return entries;
      },
    };
  });

  return { seen, [Symbol.dispose]: () => spy.mockRestore() };
}

type ObservedCasLock = { lock?: { name: string; bytes: Buffer<ArrayBuffer> } };

export function observeLiveLayoutCasLock(root: string): { name: string; bytes: Buffer<ArrayBuffer> } {
  const vida = path.join(root, '.vida');
  const access = safeRepositoryAccess.requireSafeRepositoryAccess(root);
  const originalFsync = nodeFs.fsyncSync;
  const observation: ObservedCasLock = {};

  const fsync = spyOn(nodeFs, 'fsyncSync').mockImplementation((fd) => {
    originalFsync(fd);

    if (observation.lock) return;
    const names = readdirSync(vida).filter((entry) => entry.endsWith('.cas.lock'));

    if (names.length !== 1) return;
    const name = names[0]!;
    const bytes = readFileSync(path.join(vida, name));
    const owner: unknown = JSON.parse(bytes.toString('utf8'));
    expect(owner).toMatchObject({ schema: 'SafeRepositoryAccessLock/v1', owner_pid: process.pid });
    observation.lock = { name, bytes };
  });

  try {
    expect(access.fileExists('.vida/layout.v1.json', 'observe actual layout CAS lock')).toBe(false);
  } finally {
    fsync.mockRestore();
  }

  if (!observation.lock) throw new Error('Real layout read did not expose its live CAS lock.');

  return observation.lock;
}

function activatedDiagnostics() {
  const diagnosticEnabled = process.env.VIDA_ACTIVATED_CONFIG_PHASE_DIAGNOSTIC === '1';
  const diagnosticStartedAt = performance.now();
  const phases: { phase: string; elapsed_ms: number }[] = [];
  let currentPhase = 'fixture construction';
  let phaseStartedAt = diagnosticStartedAt;
  const diagnostic = 'activated-config-phase-v1';

  function markPhase(nextPhase?: string) {
    if (!diagnosticEnabled) return;
    const entry = { phase: currentPhase, elapsed_ms: performance.now() - phaseStartedAt };
    phases.push(entry);
    process.stderr.write(JSON.stringify({ diagnostic, ...entry }) + '\n');
    currentPhase = nextPhase ?? '';
    phaseStartedAt = performance.now();
  }

  function report(passed: boolean) {
    markPhase();

    if (diagnosticEnabled)
      process.stderr.write(
        JSON.stringify({
          diagnostic,
          passed,
          case_deadline_ms: 90_000,
          elapsed_ms: performance.now() - diagnosticStartedAt,
          phases,
        }) + '\n',
      );
  }

  return { markPhase, report };
}

export async function withActivatedConfig(
  check: (root: string, markPhase: (phase: string) => void) => void | Promise<void>,
) {
  const deadlineAt = performance.now() + 90_000;
  const { markPhase, report } = activatedDiagnostics();
  let cleanupRoot: string | undefined;
  let passed = false;

  try {
    const root = await makeFreshRepository('config-repair-activated-shared-', { includeLocalInstructions: false });
    cleanupRoot = root;
    markPhase('completed upgrade fixture');
    await completeProjectUpgradeFixture(root, {
      operationId: 'config-reader-activated-shared-001',
      actor: 'test-owner: activated runtime config reader',
      instructionRef: 'tests/runtime-config-repair-boundary.test.ts',
    });
    await check(root, markPhase);

    if (performance.now() >= deadlineAt) throw new Error('Activated config fixture deadline expired.');
    passed = true;
  } finally {
    try {
      markPhase('cleanup');

      if (cleanupRoot !== undefined) {
        if (passed && performance.now() < deadlineAt) rmSync(cleanupRoot, { recursive: true, force: true });
        else console.error('Retained failed, expired, or pending activated config fixture: ' + cleanupRoot);
      }
    } finally {
      report(passed);
    }
  }
}
