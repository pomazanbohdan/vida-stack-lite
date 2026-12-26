import { describe, expect, spyOn, test } from 'bun:test';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import * as nodeFs from 'node:fs';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.ts';
import path from 'node:path';
import {
  INITIALIZED_PROJECT_PATHS,
  PROJECT_ACTIVATION_PATH,
  PROJECT_INITIALIZATION_PATH,
  PROJECT_CONFIGURATION_PATHS,
  PROJECT_UPGRADE_OPERATION_PATH,
  STORAGE_ADMISSION_GATE_FILE,
} from '../src/config/project-paths.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { validateProjectInitializationReceipt } from '../src/config/project-initialization-record.ts';
import { expectRejection, expectReturned } from './helpers/expect-rejection.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import {
  activeRuntimeConfigurationSource,
  assertLoadedRuntimeConfig,
  capturedRuntimeConfigurationBinding,
  loadRuntimeConfig,
  parseRuntimeConfigYaml,
  readRuntimeConfigIdentityForObservation,
  runtimeConfigDigest,
  validateRuntimeConfigRepairTargetBytes,
} from '../src/config/runtime-config.ts';

import { captureCoverageConsumerBinding, assertCoverageConsumerBinding } from '../tooling/coverage-consumer-binding.ts';

import {
  repositoryRoot,
  sourceBytes,
  yaml,
  originalConfig,
  createLegacyConfigFixture,
  withConsumerRoots,
  withLegacy,
  publishGate,
  observeGate,
  observeLiveLayoutCasLock,
  withActivatedConfig,
} from './helpers/runtime-config-repair-fixture.ts';

const missingActivation =
  'Project activation is missing while current .vida outputs remain; recover the existing upgrade before configuration access.';

function sourceDigest(bytes: Buffer) {
  return 'agent-runtime.config.v1.yaml:' + new Bun.CryptoHasher('sha256').update(bytes).digest('hex');
}

function assertLockCustody(kind: 'orphan-lock' | 'quarantine') {
  const { root } = createLegacyConfigFixture();
  const { vida } = publishGate(root);
  const lock = observeLiveLayoutCasLock(root);
  const orphan = kind === 'orphan-lock';
  const name = orphan ? lock.name : '.' + lock.name + '.' + randomUUID() + '.reclaimed';
  const bytes = orphan ? lock.bytes : Buffer.from('retained lock quarantine custody\n');
  const file = path.join(vida, name);
  writeFileSync(file, bytes, { flag: 'wx' });
  const { dev, ino } = lstatSync(file, { bigint: true });

  try {
    const read = () => loadRuntimeConfig(root);

    if (orphan) expect(read).toThrow(safeRepositoryAccess.SafeRepositoryLockContentionError);
    else expect(read).toThrow(/quarantine .* pending|lock/i);
    expect(readFileSync(file)).toEqual(bytes);
    const after = lstatSync(file, { bigint: true });
    expect(after.dev).toBe(dev);
    expect(after.ino).toBe(ino);
  } finally {
    process.stderr.write(`Retained ${kind} configuration reader fixture: ${root}\n`);
  }
}

test('configuration identity observation stays read-only and refreshes a warmed legacy cache', () => {
  withLegacy((fixture) => {
    using writes = spyOn(nodeFs, 'writeSync');
    using syncs = spyOn(nodeFs, 'fsyncSync');
    const identity = readRuntimeConfigIdentityForObservation(fixture.root);
    expect(identity).toEqual({
      repository_id: originalConfig.repository.repository_id,
      project_ids: originalConfig.projects.map((project) => project.project_id),
      bundle: originalConfig.runtime.bundle,
    });
    expect(Object.isFrozen(identity)).toBe(true);
    expect(writes).not.toHaveBeenCalled();
    expect(syncs).not.toHaveBeenCalled();
    const loaded = loadRuntimeConfig(fixture.root);
    const repositoryId = originalConfig.repository.repository_id + '-observed';
    const changed = yaml.replace(/^(\s*repository_id:\s*).*$/mu, '$1' + repositoryId);
    expect(expectReturned(() => parseRuntimeConfigYaml(changed)).repository.repository_id).toBe(repositoryId);
    writeFileSync(fixture.configFile, changed);
    writes.mockClear();
    syncs.mockClear();
    expect(readRuntimeConfigIdentityForObservation(fixture.root)).toEqual({ ...identity, repository_id: repositoryId });
    expect(loaded.repository.repository_id).toBe(originalConfig.repository.repository_id);
    expect(writes).not.toHaveBeenCalled();
    expect(syncs).not.toHaveBeenCalled();
    expect(() => readRuntimeConfigIdentityForObservation('.')).toThrow('repository root must be absolute');
    expect(readFileSync(fixture.configFile, 'utf8')).toBe(changed);
    expect(performance.now()).toBeLessThan(fixture.deadlineAt);
  });
});

describe('current-v1 exact-byte config repair boundary', () => {
  test.each([
    ['prepared upgrade intent staging', '.vida/.upgrade-intent-reader-barrier.json'],
    ['activation staging', '.vida/.activation-reader-barrier.json'],
    ['workspace database staging', INITIALIZED_PROJECT_PATHS.work + '/.upgrade-reader-barrier.sqlite'],
    ['fixed sidecar output', INITIALIZED_PROJECT_PATHS.sidecar],
    ['published instruction output', INITIALIZED_PROJECT_PATHS.instructions + '/reader-barrier.md'],
  ])('keeps legacy configuration blocked while %s remains without activation', (_label, relativePath) => {
    const fixture = createLegacyConfigFixture();
    const { root, configFile } = fixture;

    try {
      if (performance.now() >= fixture.deadlineAt) throw new Error('Configuration reader fixture deadline expired.');
      const legacy = loadRuntimeConfig(root);
      const access = requireSafeRepositoryAccess(root);
      expect(capturedRuntimeConfigurationBinding(legacy).source).toBe('agent-runtime.config.v1.yaml');
      expect(activeRuntimeConfigurationSource(access)).toBe('agent-runtime.config.v1.yaml');
      expect(readFileSync(configFile)).toEqual(sourceBytes);

      const outputPath = path.join(root, relativePath);
      const outputBytes = Buffer.from('retained reader barrier evidence\n');
      mkdirSync(path.dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, outputBytes);
      publishGate(root);
      expect(existsSync(path.join(root, PROJECT_ACTIVATION_PATH))).toBe(false);

      if (performance.now() >= fixture.deadlineAt) throw new Error('Configuration reader fixture deadline expired.');

      expect(() => loadRuntimeConfig(root)).toThrow(missingActivation);
      expect(() => activeRuntimeConfigurationSource(access)).toThrow(missingActivation);
      expect(readFileSync(outputPath)).toEqual(outputBytes);
      expect(readFileSync(configFile)).toEqual(sourceBytes);
      expect(existsSync(path.join(root, PROJECT_ACTIVATION_PATH))).toBe(false);
    } finally {
      // The missing-activation barrier remains unresolved even when denial assertions pass.
      // No other cleanup owner tracks this independently created root.
      process.stderr.write(`Retained blocked configuration reader fixture: ${root}\n`);
    }
  });

  test('uses legacy config with only the gate and keeps the root and both fresh barriers', () => {
    withLegacy(({ root, configFile }) => {
      const gateBytes = Buffer.from('intentionally unvalidated gate bytes\n');
      const { vida, gate } = publishGate(root, gateBytes);
      using probe = observeGate(root);
      const loaded = loadRuntimeConfig(root);
      expect(capturedRuntimeConfigurationBinding(loaded).source).toBe('agent-runtime.config.v1.yaml');
      expect(readFileSync(configFile)).toEqual(sourceBytes);
      expect(readFileSync(gate)).toEqual(gateBytes);
      expect(readdirSync(vida)).toEqual([STORAGE_ADMISSION_GATE_FILE]);
      expect(probe.seen.checks).toBeGreaterThanOrEqual(2);
      expect(probe.seen.listings).toBeGreaterThanOrEqual(2);
    });
  });

  test('uses old guarded probes when the gate has any additional unknown entry', () => {
    withLegacy(({ root, configFile }) => {
      const { vida } = publishGate(root);
      const extra = path.join(vida, 'owner-data.bin');
      const extraBytes = Buffer.from('preserve unknown owner data\n');
      writeFileSync(extra, extraBytes);
      using probe = observeGate(root);
      expect(capturedRuntimeConfigurationBinding(loadRuntimeConfig(root)).source).toBe('agent-runtime.config.v1.yaml');
      expect(probe.seen.guarded).toBe(true);
      expect(probe.seen.checks).toBeGreaterThanOrEqual(2);
      expect(readFileSync(configFile)).toEqual(sourceBytes);
      expect(readFileSync(extra)).toEqual(extraBytes);
    });
  });

  test.each([
    ['recognized output', '.vida/layout.v1.json'],
    ['upgrade staging', '.vida/.upgrade-intent-fastpath-race.json'],
    ['activation', PROJECT_ACTIVATION_PATH],
    ['upgrade intent', PROJECT_UPGRADE_OPERATION_PATH],
  ])('final barrier catches %s published after initial listing', (_label, relativePath) => {
    const { root } = createLegacyConfigFixture();
    publishGate(root);
    const injected = path.join(root, relativePath);
    const injectedBytes = Buffer.from('reader barrier published between listings\n');

    try {
      using probe = observeGate(root, () => {
        mkdirSync(path.dirname(injected), { recursive: true });
        writeFileSync(injected, injectedBytes);
      });

      expect(() => loadRuntimeConfig(root)).toThrow('runtime configuration source changed during its read.');

      if (relativePath === PROJECT_ACTIVATION_PATH) expect(probe.seen.listings).toBe(1);
      else expect(probe.seen.listings).toBeGreaterThanOrEqual(2);
      expect(readFileSync(injected)).toEqual(injectedBytes);
      expect(readFileSync(path.join(root, 'agent-runtime.config.v1.yaml'))).toEqual(sourceBytes);
    } finally {
      process.stderr.write(`Retained raced configuration reader fixture: ${root}\n`);
    }
  });

  test('blocks and preserves a persistent upgrade intent', () => {
    const { root } = createLegacyConfigFixture();
    publishGate(root);
    const intent = path.join(root, PROJECT_UPGRADE_OPERATION_PATH);
    const intentBytes = Buffer.from('retained unresolved upgrade intent\n');
    writeFileSync(intent, intentBytes);

    try {
      expect(() => loadRuntimeConfig(root)).toThrow(missingActivation);
      expect(readFileSync(intent)).toEqual(intentBytes);
    } finally {
      process.stderr.write(`Retained unresolved upgrade-intent fixture: ${root}\n`);
    }
  });

  test.skipIf(process.platform !== 'linux')(
    'rejects and preserves an orphan own-PID layout CAS lock observed in .vida',
    () => assertLockCustody('orphan-lock'),
  );
  test.skipIf(process.platform !== 'linux')(
    'rejects a UUID retained layout-lock quarantine without changing its custody',
    () => assertLockCustody('quarantine'),
  );

  test('rejects the previous physical identity after replacing a consumer directory at the same path', async () => {
    await withConsumerRoots(async ({ first, packageRoot, env, replaceRoot }) => {
      const before = await captureCoverageConsumerBinding(packageRoot, env);

      replaceRoot();
      const after = await captureCoverageConsumerBinding(packageRoot, env);
      expect(after.repository_root).toBe(before.repository_root);
      expect(after.source_digest).toBe(before.source_digest);
      expect(after.root_identity_sha256).not.toBe(before.root_identity_sha256);
      await expectRejection(
        assertCoverageConsumerBinding(before, packageRoot, env),
        /changed since collection: root_identity_sha256/,
      );
      expect(readFileSync(first.configFile)).toEqual(sourceBytes);
    });
  });

  test('coverage consumer binding distinguishes physical roots and rejects source-byte drift', async () => {
    await withConsumerRoots(async ({ first, second, packageRoot, env }) => {
      const binding = await captureCoverageConsumerBinding(packageRoot, env);

      const another = await captureCoverageConsumerBinding(packageRoot, {
        AGENT_RUNTIME_TEST_REPOSITORY_ROOT: second.root,
      });

      expect(binding).toMatchObject({ repository_root: first.root, source: 'agent-runtime.config.v1.yaml' });
      expect(another).toMatchObject({ repository_root: second.root, source: 'agent-runtime.config.v1.yaml' });
      expect(Object.isFrozen(binding)).toBe(true);
      expect(binding.root_identity_sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(binding.root_identity_sha256).not.toBe(another.root_identity_sha256);
      expect(binding).not.toEqual(another);
      await assertCoverageConsumerBinding(binding, packageRoot, env);
      await expectRejection(
        assertCoverageConsumerBinding(
          { ...binding, root_identity_sha256: another.root_identity_sha256 },
          packageRoot,
          env,
        ),
        /changed since collection: root_identity_sha256/,
      );
      const missingRoot = { AGENT_RUNTIME_TEST_REPOSITORY_ROOT: path.join(first.root, 'missing-consumer') };

      for (const malformed of [null, [], { ...binding, extra: true }, { ...binding, source_digest: null }])
        await expectRejection(assertCoverageConsumerBinding(malformed, packageRoot, missingRoot), /malformed/);
      const changed = Buffer.concat([sourceBytes, Buffer.from('# changed coverage consumer input\n')]);
      writeFileSync(first.configFile, changed);
      await expectRejection(
        assertCoverageConsumerBinding(binding, packageRoot, env),
        /changed since collection: source_digest/,
      );
      expect(readFileSync(first.configFile)).toEqual(changed);
      await expectRejection(
        assertCoverageConsumerBinding(binding, packageRoot, { AGENT_RUNTIME_TEST_REPOSITORY_ROOT: second.root }),
        /changed since collection: repository_root/,
      );
    });
  });

  test('accepts current YAML and BOM bytes without granting runtime authority', () => {
    const loaded = loadRuntimeConfig(repositoryRoot);
    const target = validateRuntimeConfigRepairTargetBytes(sourceBytes, repositoryRoot);

    const bomTarget = validateRuntimeConfigRepairTargetBytes(
      Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), sourceBytes]),
      repositoryRoot,
    );

    for (const candidate of [target, bomTarget]) {
      expect(runtimeConfigDigest(candidate)).toBe(runtimeConfigDigest(loaded));
      expect(candidate).not.toBe(loaded);
      expect(() => assertLoadedRuntimeConfig(candidate, repositoryRoot)).toThrow(/must come from loadRuntimeConfig/);
    }
  });

  test('binds repair target instructions to the declared configuration source without granting authority', () => {
    const loaded = loadRuntimeConfig(repositoryRoot);
    const source = PROJECT_CONFIGURATION_PATHS.project;
    const { digest: _digest, ...registry } = loaded.research_decision.registry;

    const projectRegistry = {
      ...registry,
      instructions: registry.instructions.map((instruction, index) => ({
        ...instruction,
        source_path: source + '#research_decision.registry.instructions.' + index,
      })),
    };

    const projectTarget = {
      ...loaded,
      research_decision: {
        ...loaded.research_decision,
        registry: {
          ...projectRegistry,
          digest: canonicalJsonDigest(projectRegistry),
        },
      },
    };

    const bytes = Buffer.from(JSON.stringify(projectTarget));
    const target = validateRuntimeConfigRepairTargetBytes(bytes, repositoryRoot, source);
    expect(runtimeConfigDigest(target)).toBe(runtimeConfigDigest(projectTarget));
    expect(() => assertLoadedRuntimeConfig(target, repositoryRoot)).toThrow(/must come from loadRuntimeConfig/);
    expect(() => validateRuntimeConfigRepairTargetBytes(bytes, repositoryRoot)).toThrow(/source binding is invalid/);
    expect(() => validateRuntimeConfigRepairTargetBytes(sourceBytes, repositoryRoot, source)).toThrow(
      /source binding is invalid/,
    );
  });

  test('rejects malformed bytes, oversized input, a relative root and another schema', () => {
    const malformedComment = Buffer.concat([sourceBytes, Buffer.from([0x23, 0x20, 0xc3, 0x28, 0x0a])]);
    expect(() => validateRuntimeConfigRepairTargetBytes(malformedComment, repositoryRoot)).toThrow();
    expect(() => validateRuntimeConfigRepairTargetBytes(Buffer.alloc(4 * 1024 * 1024 + 1), repositoryRoot)).toThrow(
      /too large/,
    );
    const oversizedMalformed = Buffer.alloc(4 * 1024 * 1024 + 1, 0x20);
    oversizedMalformed[0] = 0xc3;
    oversizedMalformed[1] = 0x28;
    expect(() => validateRuntimeConfigRepairTargetBytes(oversizedMalformed, repositoryRoot)).toThrow(/too large/);
    expect(() => validateRuntimeConfigRepairTargetBytes(sourceBytes, '.')).toThrow(/absolute/);
    expect(() =>
      validateRuntimeConfigRepairTargetBytes(
        Buffer.from(yaml.replace('AgentRuntimeConfig/v1', 'AgentRuntimeConfig/v2')),
        repositoryRoot,
      ),
    ).toThrow();
  });

  test('accepts the exact four-megabyte byte boundary', () => {
    const padded = Buffer.concat([sourceBytes, Buffer.alloc(4 * 1024 * 1024 - sourceBytes.byteLength, 0x20)]);
    expect(padded.byteLength).toBe(4 * 1024 * 1024);
    expect(validateRuntimeConfigRepairTargetBytes(padded, repositoryRoot).schema).toBe('AgentRuntimeConfig/v1');
  }, 20_000);

  test('reloads changed root bytes and binds the new authorized object to that repository', () => {
    withLegacy(({ root, configFile }) => {
      const first = loadRuntimeConfig(root);

      const changed = yaml.replace(
        /^config_revision: (\d+)$/m,
        (_match: string, revision: string): string => `config_revision: ${Number(revision) + 1}`,
      );

      expect(changed).not.toBe(yaml);
      writeFileSync(configFile, changed);
      const next = loadRuntimeConfig(root);
      expect(next).not.toBe(first);
      expect(next.config_revision).toBe(first.config_revision + 1);
      expect(runtimeConfigDigest(next)).not.toBe(runtimeConfigDigest(first));
      expect(loadRuntimeConfig(root)).toBe(next);
      expect(Object.isFrozen(next)).toBe(true);
      expect(() => assertLoadedRuntimeConfig(next, root)).not.toThrow();
    });
  });

  test('captures an immutable origin binding from successful legacy loads', () => {
    withLegacy(({ root }) => {
      const loaded = loadRuntimeConfig(root);
      const binding = capturedRuntimeConfigurationBinding(loaded);
      expect(binding).toEqual({
        repository_root: root,
        source: 'agent-runtime.config.v1.yaml',
        source_digest: sourceDigest(sourceBytes),
      });
      expect(Object.isFrozen(binding)).toBe(true);
    });
  });

  test('does not bind repair targets or forged config objects as loaded origins', () => {
    withLegacy(({ root }) => {
      const loaded = loadRuntimeConfig(root);
      expect(capturedRuntimeConfigurationBinding(loaded).repository_root).toBe(root);
      const repairTarget = validateRuntimeConfigRepairTargetBytes(sourceBytes, root);
      const forged = { ...loaded };
      expect(() => capturedRuntimeConfigurationBinding(repairTarget)).toThrow(/successful loadRuntimeConfig/);
      expect(() => capturedRuntimeConfigurationBinding(forged)).toThrow(/successful loadRuntimeConfig/);
    });
  });

  test('captures comment-only source byte drift and keeps the previous binding immutable', () => {
    withLegacy(({ root, configFile }) => {
      const first = loadRuntimeConfig(root);
      const firstBinding = capturedRuntimeConfigurationBinding(first);
      const changedBytes = Buffer.concat([sourceBytes, Buffer.from('# origin-only comment drift\n')]);
      writeFileSync(configFile, changedBytes);
      const next = loadRuntimeConfig(root);
      const nextBinding = capturedRuntimeConfigurationBinding(next);

      expect(next).not.toBe(first);
      expect(runtimeConfigDigest(next)).toBe(runtimeConfigDigest(first));
      expect(nextBinding).not.toBe(firstBinding);
      expect(firstBinding.source_digest).toBe(sourceDigest(sourceBytes));
      expect(nextBinding.source_digest).toBe(sourceDigest(changedBytes));
      expect(Object.isFrozen(firstBinding)).toBe(true);
      expect(Object.isFrozen(nextBinding)).toBe(true);
      expect(capturedRuntimeConfigurationBinding(first)).toBe(firstBinding);
    });
  });
});

describe('activated project config reader closure', () => {
  test('loads completed project config and rejects changed receipt identity after warming its cache', async () => {
    await withActivatedConfig((root, markPhase) => {
      markPhase('activated config reader success');
      const loaded = expectReturned(() => loadRuntimeConfig(root));
      markPhase('active config capability probe');
      expect(activeRuntimeConfigurationSource(requireSafeRepositoryAccess(root))).toBe(
        PROJECT_CONFIGURATION_PATHS.project,
      );
      markPhase('captured config binding probe');
      const binding = expectReturned(() => capturedRuntimeConfigurationBinding(loaded));
      expect(binding.repository_root).toBe(root);
      expect(binding.source).toBe(PROJECT_CONFIGURATION_PATHS.project);
      expect(binding.source_digest).toMatch(/^[0-9a-f]{64}$/u);
      expect(Object.isFrozen(binding)).toBe(true);

      markPhase('output drift preparation');
      const outputPath = path.join(root, INITIALIZED_PROJECT_PATHS.sidecar);
      const originalOutputBytes = readFileSync(outputPath);

      const changedOutputBytes = Buffer.concat([
        originalOutputBytes,
        Buffer.from('\n# output drift after activation\n'),
      ]);

      writeFileSync(outputPath, changedOutputBytes);
      expect(readFileSync(outputPath)).toEqual(changedOutputBytes);
      markPhase('output drift reader denial');
      expect(() => loadRuntimeConfig(root)).toThrow(
        `activated project output changed: ${INITIALIZED_PROJECT_PATHS.sidecar}`,
      );
      expect(readFileSync(outputPath)).toEqual(changedOutputBytes);
      markPhase('output restoration');
      writeFileSync(outputPath, originalOutputBytes);
      expect(readFileSync(outputPath)).toEqual(originalOutputBytes);
      markPhase('cached config reader probe');
      expect(expectReturned(() => loadRuntimeConfig(root))).toBe(loaded);

      const receiptPath = path.join(root, PROJECT_INITIALIZATION_PATH);
      markPhase('initialization receipt validation');
      const receiptValue: unknown = JSON.parse(readFileSync(receiptPath, 'utf8'));
      const receipt = validateProjectInitializationReceipt(receiptValue);
      expect(receipt.current_input_digest).toMatch(/^[0-9a-f]{64}$/u);
      expect(receipt.current_input_digest).not.toBe('0'.repeat(64));
      markPhase('initialization receipt mutation');
      writeFileSync(receiptPath, JSON.stringify({ ...receipt, current_input_digest: '0'.repeat(64) }) + '\n');
      const changedReceiptBytes = readFileSync(receiptPath);
      markPhase('receipt identity reader denial');
      expect(() => loadRuntimeConfig(root)).toThrow(
        'activated project configuration differs from its exact initialization closure',
      );
      expect(readFileSync(receiptPath)).toEqual(changedReceiptBytes);
    });
  }, 90_000);
});
