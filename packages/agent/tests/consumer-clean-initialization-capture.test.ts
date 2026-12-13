import { expect, spyOn, test } from 'bun:test';
import {
  existsSync,
  linkSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import path from 'node:path';
import { parse, stringify } from 'yaml';
import { parseRuntimeConfigYaml, type AgentRuntimeConfig } from '../src/config/runtime-config.ts';
import * as safeRepositoryAccess from '../src/config/safe-repository-access.ts';
import {
  captureConsumerCleanInitializationV2,
  consumerCleanInitializationProtectedPaths,
} from '../bin/consumer-clean-initialization-capture.ts';
import * as initCore from '../bin/init-core.ts';
import { makeFreshRepository } from './helpers/project-upgrade-fixture.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';

type DeepMutable<T> = T extends readonly [unknown, ...unknown[]]
  ? { -readonly [Key in keyof T]: DeepMutable<T[Key]> }
  : T extends readonly (infer Item)[]
    ? DeepMutable<Item>[]
    : T extends object
      ? { -readonly [Key in keyof T]: DeepMutable<T[Key]> }
      : T;

const pendingPaths = [
  '.agent/consumer-clean-initialization.pending.v1.json',
  '.agent/runtime-initialization.pending.v1.json',
  '.agent/clean-initialization-history',
] as const;

function isMutableAgentRuntimeConfig(value: unknown): value is DeepMutable<AgentRuntimeConfig> {
  try {
    parseRuntimeConfigYaml(stringify(value));

    return true;
  } catch {
    return false;
  }
}

function mutableConfigAt(configPath: string): DeepMutable<AgentRuntimeConfig> {
  const parsed: unknown = parse(readFileSync(configPath, 'utf8'));

  if (!isMutableAgentRuntimeConfig(parsed)) throw new Error('fixture config is invalid');

  return parsed;
}

function expectNoInitializationEffects(root: string): void {
  for (const relative of pendingPaths) expect(existsSync(path.join(root, ...relative.split('/')))).toBe(false);
}

test('captures approved file observations and protected project paths without effects', async () => {
  const root = await makeFreshRepository('clean-init-capture-');
  let passed = false;

  try {
    mkdirSync(path.join(root, '.agent/work'), { recursive: true });
    mkdirSync(path.join(root, '.vida'), { recursive: true });
    writeFileSync(path.join(root, '.agent/work/evidence.txt'), 'work evidence\n');
    writeFileSync(path.join(root, '.vida/state.txt'), 'vida state\n');
    const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
    const config = mutableConfigAt(configPath);
    config.paths.defaults.project_root = '.';

    const products = [
      {
        id: 'agent',
        root: 'packages/agent',
        prefix: 'AGENT',
        selectors: ['packages/agent/src/**', 'packages/agent/bin/**', 'packages/agent/tests/**'],
      },
      {
        id: 'codex',
        root: 'packages/codex',
        prefix: 'CODEX',
        selectors: ['packages/codex/package.json'],
      },
      {
        id: 'powers',
        root: 'packages/powers',
        prefix: 'POWERS',
        selectors: ['packages/powers/skills/**', 'packages/powers/tests/**'],
      },
    ] as const;

    const templateProject = config.projects[0];

    if (templateProject === undefined) throw new Error('fixture project is missing');
    config.projects = products.map((product) => {
      const project = structuredClone(templateProject);
      project.project_id = product.id;
      project.title = product.id;
      project.prefix = product.prefix;
      project.project_root = product.root;
      project.code_selectors = [...product.selectors];
      project.documents.root = `${product.root}/docs`;
      project.documents.index = `${product.root}/AGENT.sidecar.md`;
      project.documents.requirements.root = `${product.root}/docs/requirements`;
      project.documents.requirements.areas = {};
      project.documents.research = `${product.root}/docs/research`;
      project.documents.decisions = `${product.root}/docs/decisions`;
      project.work_items.storage_root = `${product.root}/backlogs`;
      project.delivery_group = product.id;

      if (product.id === 'agent') project.path_overrides = { tests_root: 'packages/agent/custom-tests' };

      return project;
    });
    config.integrations.providers = products.map((product) => ({
      id: `local-${product.id}`,
      provider: 'local',
      project_id: product.id,
      tenant_id: 'local',
      namespace: product.id,
    }));
    config.teams['default-development']!.allowed_projects = products.map((product) => product.id);
    writeFileSync(configPath, stringify(config));

    const managed = [
      'agent-runtime.config.v1.yaml',
      'AGENT.sidecar.md',
      'AGENTS.md',
      'docs/agent-instructions/documentation-policy.v1.json',
      '.agent/work/evidence.txt',
      '.vida/state.txt',
    ];

    const before = new Map(
      managed.map((relative) => [relative, readFileSync(path.join(root, ...relative.split('/')))] as const),
    );

    const request = {
      projectRoot: root,
      repository: 'lifecycle-fixture',
      projectMappings: products.map((product) => `${product.id}=${product.root}`),
    };

    const plan = captureConsumerCleanInitializationV2(request);
    expect(plan.schema).toBe('ConsumerCleanInitializationOperation/v2');
    expect(plan.phase).toBe('intent');
    expect(plan.prepared).toBeNull();
    expect(plan.initialization).toBe('not-started');
    expect(plan.inventory.map((entry) => entry.path)).toEqual(['agent-runtime.config.v1.yaml']);
    expect(plan.moves.map((move) => move.source)).toEqual(['agent-runtime.config.v1.yaml']);
    expect(plan.moves[0]).toMatchObject({
      source: 'agent-runtime.config.v1.yaml',
      target: `${plan.archive_root}/agent-runtime.config.v1.yaml`,
      state: 'not-started',
    });
    expect(plan.containers.length).toBeGreaterThan(0);
    expect(plan.containers.every((container) => container.state === 'not-started' && container.identity === null)).toBe(
      true,
    );

    for (const product of products) {
      expect(plan.protected_paths).toContain(product.root);
      expect(plan.protected_paths).toContain(`${product.root}/docs`);
      expect(plan.protected_paths).toContain(`${product.root}/backlogs`);
    }

    expect(plan.protected_paths).toContain('packages/agent/custom-tests');
    expect(plan.protected_paths).toContain('packages/codex/package.json');
    expect(plan.protected_paths).toContain('packages/powers/skills');
    expect(plan.protected_paths).toContain('.agent/work');
    expect(plan.protected_paths).toContain('.vida');
    expect(plan.protected_paths).not.toContain('.');

    const protectedFile = path.join(root, 'AGENTS.md');
    const alias = path.join(root, '.agent/work/linked-agents.md');
    const protectedBytes = readFileSync(protectedFile);
    linkSync(protectedFile, alias);

    try {
      expect(() => captureConsumerCleanInitializationV2(request)).toThrow();
      expect(readFileSync(protectedFile)).toEqual(protectedBytes);
      expect(readFileSync(alias)).toEqual(protectedBytes);
    } finally {
      unlinkSync(alias);
    }

    for (const [relative, bytes] of before)
      expect(readFileSync(path.join(root, ...relative.split('/'))).equals(bytes)).toBe(true);
    expectNoInitializationEffects(root);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error('Retained failed clean-init capture fixture: ' + root);
  }
});

test('refuses mismatched clean-init bindings and occupied history without writing', async () => {
  const root = await makeFreshRepository('clean-init-capture-binding-');
  let passed = false;

  try {
    const request = { projectRoot: root, repository: 'lifecycle-fixture', projectMappings: ['fixture=.'] };
    const operationId = '00000000-0000-4000-8000-000000000014';
    const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
    const managed = path.join(root, 'AGENTS.md');
    const configBefore = readFileSync(configPath);
    const managedBefore = readFileSync(managed);
    expect(() =>
      captureConsumerCleanInitializationV2({ ...request, projectRoot: root + path.sep + '.' }, operationId),
    ).toThrow('project root must be canonical and physical');
    expect(() =>
      captureConsumerCleanInitializationV2({ ...request, repository: 'other-repository' }, operationId),
    ).toThrow('repository identity differs from validated config');
    expect(() =>
      captureConsumerCleanInitializationV2({ ...request, projectMappings: ['fixture=packages/fixture'] }, operationId),
    ).toThrow('requested project mapping differs from current binding');
    expect(() => captureConsumerCleanInitializationV2(request, 'xxxxxxxx-0000-4000-8000-000000000014')).toThrow(
      'operation identity is invalid',
    );

    const invalidOperationId: unknown = Object.create(null);

    const captureWithInvalidId = () => {
      callWithUntrustedArguments(captureConsumerCleanInitializationV2, [request, invalidOperationId]);
    };

    const pending = path.join(root, pendingPaths[0]);
    mkdirSync(path.dirname(pending), { recursive: true });
    writeFileSync(pending, 'retained initializer');

    try {
      expect(captureWithInvalidId).toThrow('an initialization operation is already pending');
      expect(readFileSync(pending, 'utf8')).toBe('retained initializer');
    } finally {
      unlinkSync(pending);
    }

    expect(captureWithInvalidId).toThrow('operation identity is invalid');

    const temporary = path.join(root, 'agents-fixture-temporary.md');
    const caseAlias = path.join(root, 'agents.md');
    renameSync(managed, temporary);
    renameSync(temporary, caseAlias);

    try {
      expect(() => captureConsumerCleanInitializationV2(request, operationId)).toThrow('path case or alias collision');
      expect(readFileSync(caseAlias)).toEqual(managedBefore);
    } finally {
      renameSync(caseAlias, temporary);
      renameSync(temporary, managed);
    }

    expectNoInitializationEffects(root);

    const occupied = path.join(root, '.agent/clean-initialization-history', operationId);
    mkdirSync(occupied, { recursive: true });
    const marker = path.join(occupied, 'retained.txt');
    writeFileSync(marker, 'retained operation');
    expect(() => captureConsumerCleanInitializationV2(request, operationId)).toThrow(
      'operation history path is occupied',
    );
    expect(readdirSync(occupied)).toEqual(['retained.txt']);
    expect(readFileSync(marker, 'utf8')).toBe('retained operation');
    expect(readFileSync(configPath)).toEqual(configBefore);
    expect(readFileSync(managed)).toEqual(managedBefore);

    for (const relative of pendingPaths.slice(0, 2)) expect(existsSync(path.join(root, relative))).toBe(false);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error('Retained failed clean-init binding fixture: ' + root);
  }
});

test(
  'refuses unavailable or changed native capture observations without effects',
  async () => {
    const root = await makeFreshRepository('clean-init-capture-freshness-');

    const packageBinding = spyOn(initCore, 'captureInitializationRuntimeBinding').mockReturnValue({
      version: '1.0.0',
      bundle_identity: 'fixture-runtime-package',
      resource_digest: 'a'.repeat(64),
    });

    let passed = false;

    try {
      const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
      const config = mutableConfigAt(configPath);
      const project = config.projects[0];

      if (!project) throw new Error('fixture project is missing');
      project.project_root = 'packages/fixture';
      mkdirSync(path.join(root, 'packages/fixture'), { recursive: true });
      writeFileSync(configPath, stringify(config));

      const request = {
        projectRoot: root,
        repository: 'lifecycle-fixture',
        projectMappings: ['fixture=packages/fixture'],
      };

      const configBefore = readFileSync(configPath);
      const managedPath = path.join(root, 'AGENTS.md');
      const managedBefore = readFileSync(managedPath);
      const requireAccess = safeRepositoryAccess.requireSafeRepositoryAccess;

      type Access = ReturnType<typeof requireAccess>;

      function expectRefusal(message: string, modify: (access: Access) => Access): void {
        const spy = spyOn(safeRepositoryAccess, 'requireSafeRepositoryAccess').mockImplementation((directory) => {
          const access = requireAccess(directory);

          return access.repository_root === root ? modify(access) : access;
        });

        try {
          expect(() => captureConsumerCleanInitializationV2(request)).toThrow(message);
          expectNoInitializationEffects(root);
        } finally {
          spy.mockRestore();
        }
      }

      expectRefusal('native verified single-file capture is unavailable', (owner) => {
        const { observeFileIdentity: _identity, ...withoutIdentity } = owner;

        return withoutIdentity;
      });

      let fileObservations = 0;
      expectRefusal('file identity or parent changed during capture', (owner) => ({
        ...owner,
        observeFileIdentity(target, label) {
          const observe = owner.observeFileIdentity;

          if (!observe) throw new Error('fixture file identity capability is missing');
          const identity = observe(target, label);

          if (target === 'AGENTS.md' && label === 'clean initialization file' && ++fileObservations === 2)
            return identity + ':fixture-changed';

          return identity;
        },
      }));
      expect(fileObservations).toBe(2);

      let rootObservations = 0;
      expectRefusal('project root changed during capture', (owner) => ({
        ...owner,
        directoryIdentity(target, label) {
          const identity = owner.directoryIdentity(target, label);

          if (target === '.' && label === 'clean initialization root' && ++rootObservations === 2)
            return identity + ':fixture-changed';

          return identity;
        },
      }));
      expect(rootObservations).toBe(2);

      const plan = captureConsumerCleanInitializationV2(request);
      expect(plan.preserved.some((entry) => entry.path === 'AGENTS.md')).toBe(true);
      expect(readFileSync(configPath)).toEqual(configBefore);
      expect(readFileSync(managedPath)).toEqual(managedBefore);
      expectNoInitializationEffects(root);

      const unsafe = structuredClone(config);
      unsafe.repository.policy = 'docs/./policy.json';
      expect(() => consumerCleanInitializationProtectedPaths(unsafe)).toThrow('configured protected path is invalid');

      project.code_selectors = ['**/*.ts'];
      writeFileSync(configPath, stringify(config));
      const broadConfig = readFileSync(configPath);
      expect(() => captureConsumerCleanInitializationV2(request)).toThrow('protected archive source or target');
      expect(readFileSync(configPath)).toEqual(broadConfig);
      expect(readFileSync(managedPath)).toEqual(managedBefore);
      expectNoInitializationEffects(root);
      passed = true;
    } finally {
      packageBinding.mockRestore();

      if (passed) rmSync(root, { recursive: true, force: true });
      else console.error('Retained failed clean-init freshness fixture: ' + root);
    }
  },
  process.platform === 'win32' ? 30_000 : 5_000,
);

test('refuses an explicit repository-root project without changing managed inputs', async () => {
  const root = await makeFreshRepository('clean-init-capture-root-');
  let passed = false;

  try {
    const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
    const config = readFileSync(configPath);
    const sidecar = readFileSync(path.join(root, 'AGENT.sidecar.md'));
    expect(() =>
      captureConsumerCleanInitializationV2({
        projectRoot: root,
        repository: 'lifecycle-fixture',
        projectMappings: ['fixture=.'],
      }),
    ).toThrow(/protected archive source or target/u);
    expect(readFileSync(configPath).equals(config)).toBe(true);
    expect(readFileSync(path.join(root, 'AGENT.sidecar.md')).equals(sidecar)).toBe(true);
    expectNoInitializationEffects(root);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error('Retained failed root-wide clean-init fixture: ' + root);
  }
});

test('refuses a non-dot protected default overlap without changing managed inputs', async () => {
  const root = await makeFreshRepository('clean-init-capture-default-overlap-');
  let passed = false;

  try {
    mkdirSync(path.join(root, 'packages/fixture'), { recursive: true });
    const configPath = path.join(root, 'agent-runtime.config.v1.yaml');
    const config = mutableConfigAt(configPath);
    const project = config.projects[0];

    if (project === undefined) throw new Error('fixture project is missing');
    project.project_root = 'packages/fixture';
    config.paths.defaults.project_root = '.agent';
    writeFileSync(configPath, stringify(config));
    const before = readFileSync(configPath);
    const sidecar = readFileSync(path.join(root, 'AGENT.sidecar.md'));
    expect(() =>
      captureConsumerCleanInitializationV2({
        projectRoot: root,
        repository: 'lifecycle-fixture',
        projectMappings: ['fixture=packages/fixture'],
      }),
    ).toThrow(/protected archive source or target/u);
    expect(readFileSync(configPath).equals(before)).toBe(true);
    expect(readFileSync(path.join(root, 'AGENT.sidecar.md')).equals(sidecar)).toBe(true);
    expectNoInitializationEffects(root);
    passed = true;
  } finally {
    if (passed) rmSync(root, { recursive: true, force: true });
    else console.error('Retained failed default-overlap clean-init fixture: ' + root);
  }
});
