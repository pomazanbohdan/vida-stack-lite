import { expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';
import { parseRuntimeConfigYaml } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { initializeProjectFromBundle } from '../bin/init-core.ts';
import { expectAsyncReturned, rejectionReason } from './helpers/expect-rejection.ts';
import {
  fixture,
  v8CoverageTest,
  jsonRecord,
  parseJsonRecord,
  stringField,
  arrayField,
  outputStatus,
  assertStringArray,
  run,
  init,
  useInitializationBundle,
} from './helpers/initialization-fixture.ts';

useInitializationBundle();

test('repeated initialization accepts the complete configured multi-project set', async () => {
  const projectRoot = await mkdtemp(path.join(tmpdir(), 'portable-runtime-init-multi-existing-'));

  const request = {
    projectRoot,
    repository: 'different-repository',
    projectMappings: ['beta=nested', 'alpha=.'],
  } as const;

  let completed = false;

  try {
    await mkdir(path.join(projectRoot, 'nested'));
    const templatePath = path.join(fixture.bundle, 'templates/agent-runtime.config.template.v1.yaml');

    const templateWithArea = fixture.originalTemplate.replace(
      '        areas: {}',
      [
        '        areas:',
        '          runtime:',
        '            business: docs/internal/business.md',
        '            system: docs/internal/system.md',
        '            acceptance: docs/internal/acceptance.md',
        '            test_cases: docs/internal/test-cases.md',
      ].join('\n'),
    );

    await writeFile(templatePath, templateWithArea);
    const initialized = await expectAsyncReturned(() => initializeProjectFromBundle(request, fixture.bundle));
    expect(initialized.status).toBe('initialized');
    const configBytes = await readFile(path.join(projectRoot, 'agent-runtime.config.v1.yaml'));
    const existing = await expectAsyncReturned(() => initializeProjectFromBundle(request, fixture.bundle));
    expect(existing).toMatchObject({
      status: 'existing',
      existing: [
        'AGENTS.md',
        'AGENT.sidecar.md',
        'agent-runtime.config.v1.yaml',
        'docs/agent-instructions/documentation-policy.v1.json',
        '.agent/runtime-initialization.v1.json',
      ],
      next_action: 'Use explicit reconciliation for any partial or existing initialization.',
    });
    expect(await readFile(path.join(projectRoot, 'agent-runtime.config.v1.yaml'))).toEqual(configBytes);
    const config = parseRuntimeConfigYaml(configBytes.toString());
    expect(config.projects.map(({ project_id, project_root }) => ({ project_id, project_root }))).toEqual([
      { project_id: 'alpha', project_root: '.' },
      { project_id: 'beta', project_root: 'nested' },
    ]);
    expect(config.projects.map(({ documents }) => documents.requirements.areas)).toEqual([
      {
        runtime: {
          business: 'docs/internal/business.md',
          system: 'docs/internal/system.md',
          acceptance: 'docs/internal/acceptance.md',
          test_cases: 'docs/internal/test-cases.md',
        },
      },
      {
        runtime: {
          business: 'nested/docs/internal/business.md',
          system: 'nested/docs/internal/system.md',
          acceptance: 'nested/docs/internal/acceptance.md',
          test_cases: 'nested/docs/internal/test-cases.md',
        },
      },
    ]);

    const protectedPaths = [
      'AGENT.sidecar.md',
      'agent-runtime.config.v1.yaml',
      'docs/agent-instructions/documentation-policy.v1.json',
      '.agent/runtime-initialization.v1.json',
    ];

    const protectedBytes = await Promise.all(protectedPaths.map((file) => readFile(path.join(projectRoot, file))));
    await rm(path.join(projectRoot, 'AGENTS.md'));
    const failure = await rejectionReason(initializeProjectFromBundle(request, fixture.bundle));

    if (!(failure instanceof Error)) throw new Error('Partial initialization must return a structured failure.');
    expect(parseJsonRecord(failure.message, 'partial initialization')).toEqual({
      status: 'partial_not_ready',
      ready: false,
      existing: protectedPaths,
      missing: ['AGENTS.md'],
      next_action: 'Complete the project-owned integration files, then use explicit reconciliation.',
    });
    expect(requireSafeRepositoryAccess(projectRoot).fileExists('AGENTS.md', 'denied initialization')).toBe(false);

    for (const [index, file] of protectedPaths.entries()) {
      expect(await readFile(path.join(projectRoot, file))).toEqual(protectedBytes[index]!);
    }

    completed = true;
  } finally {
    if (completed) await rm(projectRoot, { recursive: true, force: true });
    else console.error(`Retained failed init-core fixture: ${projectRoot}`);
  }
}, 20_000);

v8CoverageTest('maximum-length repository and project identities remain valid', async (budget) => {
  const result = await run(budget, [
    path.join(fixture.bundle, 'bin/init.ts'),
    '--project-root',
    fixture.root,
    '--repository',
    'r'.repeat(64),
    '--project',
    'p'.repeat(50),
  ]);

  expect(result.exitCode, result.stderr).toBe(0);
  expect(outputStatus(result.stdout, 'initialization output')).toBe('initialized');
});

v8CoverageTest(
  'explicit multi-project initialization uses unique non-overlapping roots and records the selected set',
  async (budget) => {
    await mkdir(path.join(fixture.root, 'packages', 'alpha'), { recursive: true });
    await mkdir(path.join(fixture.root, 'packages', 'beta'), { recursive: true });

    const result = await run(budget, [
      path.join(fixture.bundle, 'bin/init.ts'),
      '--project-root',
      fixture.root,
      '--repository',
      'multi-repository',
      '--project',
      'alpha=packages/alpha',
      '--project',
      'beta=packages/beta',
    ]);

    expect(result.exitCode, result.stderr).toBe(0);

    const config = parseRuntimeConfigYaml(
      await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
    );

    expect(config.repository.repository_id).toBe('multi-repository');
    expect(config.projects.map((project) => project.project_id)).toEqual(['alpha', 'beta']);
    expect(config.projects.map((project) => project.project_root)).toEqual(['packages/alpha', 'packages/beta']);
    expect(config.integrations.providers.map((provider) => provider.project_id)).toEqual(['alpha', 'beta']);
    const sidecar = await readFile(path.join(fixture.root, 'AGENT.sidecar.md'), 'utf8');
    expect(sidecar).toContain('Repository: multi-repository');
    expect(sidecar).toContain('Selected projects: alpha, beta');
  },
  30_000,
);

v8CoverageTest(
  'multi-project initialization still requires explicit roots and unique project ids',
  async (budget) => {
    const cases = [
      ['--project', 'alpha', '--project', 'beta=packages/beta'],
      ['--project', 'alpha=packages/alpha', '--project', 'alpha=packages/beta'],
    ];

    for (const args of cases) {
      const result = await run(budget, [
        path.join(fixture.bundle, 'bin/init.ts'),
        '--project-root',
        fixture.root,
        '--repository',
        'multi-repository',
        ...args,
      ]);

      expect(result.exitCode).toBe(1);
      expect(await readdir(fixture.root)).toEqual(['tools']);
    }
  },
  30_000,
);

v8CoverageTest(
  'multi-project initialization allows equal roots with distinct project identities',
  async (budget) => {
    await mkdir(path.join(fixture.root, 'packages', 'shared'), { recursive: true });

    const result = await run(budget, [
      path.join(fixture.bundle, 'bin/init.ts'),
      '--project-root',
      fixture.root,
      '--repository',
      'equal-roots-repository',
      '--project',
      'alpha=packages/shared',
      '--project',
      'beta=packages/shared',
    ]);

    expect(result.exitCode, result.stderr).toBe(0);

    const config = parseRuntimeConfigYaml(
      await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
    );

    expect(config.projects.map((project) => project.project_id)).toEqual(['alpha', 'beta']);
    expect(config.projects.map((project) => project.project_root)).toEqual(['packages/shared', 'packages/shared']);
  },
  30_000,
);

v8CoverageTest(
  'multi-project initialization allows a nested project root',
  async (budget) => {
    await mkdir(path.join(fixture.root, 'packages', 'child'), { recursive: true });

    const result = await run(budget, [
      path.join(fixture.bundle, 'bin/init.ts'),
      '--project-root',
      fixture.root,
      '--repository',
      'nested-roots-repository',
      '--project',
      'parent=packages',
      '--project',
      'child=packages/child',
    ]);

    expect(result.exitCode, result.stderr).toBe(0);

    const config = parseRuntimeConfigYaml(
      await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
    );

    expect(config.projects.map((project) => project.project_id)).toEqual(['child', 'parent']);
    const parent = config.projects.find((project) => project.project_id === 'parent');
    const child = config.projects.find((project) => project.project_id === 'child');

    if (!parent || !child) throw new Error('Expected both nested project identities.');
    expect(parent.project_root).toBe('packages');
    expect(child.project_root).toBe('packages/child');
  },
  30_000,
);

v8CoverageTest(
  'multi-project initialization emits no YAML references and gives each generated value independent nested data',
  async (budget) => {
    await mkdir(path.join(fixture.root, 'packages', 'alpha'), { recursive: true });
    await mkdir(path.join(fixture.root, 'packages', 'beta'), { recursive: true });

    const result = await run(budget, [
      path.join(fixture.bundle, 'bin/init.ts'),
      '--project-root',
      fixture.root,
      '--repository',
      'independent-repository',
      '--project',
      'alpha=packages/alpha',
      '--project',
      'beta=packages/beta',
    ]);

    expect(result.exitCode, result.stderr).toBe(0);
    const bytes = await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8');
    expect(bytes).not.toMatch(/(^|\n)\s*(?:[^#\n]*:\s*)?[&*][A-Za-z0-9_-]+(?:\s|$)/m);
    expect(() => parseRuntimeConfigYaml(bytes)).not.toThrow();
    const rawConfig: unknown = parseYaml(bytes);
    const config = jsonRecord(rawConfig, 'generated configuration');
    const projects = arrayField(config, 'projects', 'generated configuration');
    const alphaValue = projects[0];
    const betaValue = projects[1];

    if (alphaValue === undefined || betaValue === undefined)
      throw new Error('Expected two generated projects and providers');
    const alpha = jsonRecord(alphaValue, 'generated configuration.projects[0]');
    const beta = jsonRecord(betaValue, 'generated configuration.projects[1]');
    const integrations = jsonRecord(config.integrations, 'generated configuration.integrations');
    const providers = arrayField(integrations, 'providers', 'generated configuration.integrations');
    const alphaProviderValue = providers[0];
    const betaProviderValue = providers[1];

    if (alphaProviderValue === undefined || betaProviderValue === undefined)
      throw new Error('Expected two generated projects and providers');
    const alphaProvider = jsonRecord(alphaProviderValue, 'generated configuration.integrations.providers[0]');
    const betaProvider = jsonRecord(betaProviderValue, 'generated configuration.integrations.providers[1]');
    const alphaCodeSelectors = alpha.code_selectors;
    const betaCodeSelectors = beta.code_selectors;
    assertStringArray(alphaCodeSelectors, 'generated configuration.projects[0].code_selectors');
    assertStringArray(betaCodeSelectors, 'generated configuration.projects[1].code_selectors');
    alphaCodeSelectors.push('alpha-only/**');
    alphaProvider.namespace = 'alpha-only';
    expect(betaCodeSelectors).not.toContain('alpha-only/**');
    expect(stringField(betaProvider, 'namespace', 'generated configuration.integrations.providers[1]')).toBe('beta');
    const teams = jsonRecord(config.teams, 'generated configuration.teams');
    const firstTeamValue = Object.values(teams)[0];

    if (firstTeamValue === undefined) throw new Error('Expected a generated team');
    const firstTeam = jsonRecord(firstTeamValue, 'generated configuration.teams entry');
    const allowedProjects = firstTeam.allowed_projects;
    assertStringArray(allowedProjects, 'generated configuration.teams entry.allowed_projects');
    allowedProjects.push('team-only');
    const firstProject = projects[0];

    if (firstProject === undefined) throw new Error('Expected the first generated project.');
    const firstProjectRecord = jsonRecord(firstProject, 'generated configuration.projects[0]');
    const firstProjectSelectors = firstProjectRecord.code_selectors;
    assertStringArray(firstProjectSelectors, 'generated configuration.projects[0].code_selectors');
    expect(firstProjectSelectors).not.toContain('team-only');
    const repeated = await init(budget);
    expect(outputStatus(repeated.stdout, 'repeat initialization output')).toBe('existing');
    expect(await readFile(path.join(fixture.root, 'agent-runtime.config.v1.yaml'), 'utf8')).toBe(bytes);
  },
  30_000,
);
