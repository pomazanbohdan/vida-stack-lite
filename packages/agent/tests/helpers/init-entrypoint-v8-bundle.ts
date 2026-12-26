import { expect } from 'bun:test';
import * as fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { withOwnedRequirements } from '../../tooling/admission-gate-fixture.js';
import { initializeProject } from '../../bin/init.ts';
import { initializeProjectFromBundle } from '../../bin/init-core.ts';
import { createInitializationBundle } from './init-bundle.js';
import { expectRejection, rejectionReason } from './expect-rejection.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { packageRoot, validRequest, integrationNames, initFiles } from './init-entrypoint-v8-recovery.ts';

function amend(bundleRoot: string, expected: string, addition: string) {
  const templateFile = path.join(bundleRoot, 'templates/agent-runtime.config.template.v1.yaml');
  const template = fs.readFileSync(templateFile, 'utf8');
  expect(template.split(expected)).toHaveLength(2);

  fs.writeFileSync(templateFile, template.replace(expected, expected + addition));
}

const noIntegration = (root: string) =>
  expect(integrationNames.some((entry) => fs.existsSync(path.join(root, entry)))).toBe(false);

export async function missingMarker(projectRoot: string) {
  const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
  const expected = '    - agent-runtime.config.v1.yaml';
  amend(bundleRoot, expected, '\n    - OWNER.marker');
  await expectRejection(
    initializeProjectFromBundle(validRequest(projectRoot), bundleRoot),
    'Missing configured root marker',
  );
  expect(fs.readdirSync(projectRoot)).toEqual(['vida-agent']);
  noIntegration(projectRoot);
  expect(fs.existsSync(path.join(projectRoot, 'OWNER.marker'))).toBe(false);
}

export async function knowledge(projectRoot: string) {
  const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
  const projectSource = path.join(projectRoot, 'docs', 'project-knowledge.md');
  fs.mkdirSync(path.dirname(projectSource), { recursive: true });
  fs.writeFileSync(projectSource, 'Project-owned knowledge source.\n');
  const expected = 'knowledge:\n  sources:\n';
  amend(
    bundleRoot,
    expected,
    `    - id: project-knowledge\n      kind: local\n      location: docs/project-knowledge.md\n      title: Project knowledge\n    - id: bundled-knowledge\n      kind: local\n      location: vida-agent/instructions/knowledge-graph.md\n      title: Bundled knowledge\n`,
  );
  const result = await initializeProjectFromBundle(validRequest(projectRoot), bundleRoot);
  expect(result.status).toBe('initialized');
  const initializedConfig = loadRuntimeConfig(projectRoot);
  expect(initializedConfig.knowledge.sources).toContainEqual({
    id: 'project-knowledge',
    kind: 'local',
    location: 'docs/project-knowledge.md',
    title: 'Project knowledge',
  });
  expect(initializedConfig.knowledge.sources).toContainEqual({
    id: 'bundled-knowledge',
    kind: 'local',
    location: 'vida-agent/instructions/knowledge-graph.md',
    title: 'Bundled knowledge',
  });
  expect(integrationNames.filter((entry) => fs.existsSync(path.join(projectRoot, entry)))).toEqual([
    'AGENTS.md',
    'AGENT.sidecar.md',
    'agent-runtime.config.v1.yaml',
    'docs',
    '.agent',
  ]);
  expect(fs.existsSync(path.join(projectRoot, '.agent', 'runtime-initialization.v1.json'))).toBe(true);
}

export async function missingKnowledge(projectRoot: string) {
  const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
  const existingSource = path.join(projectRoot, 'docs', 'project-owned.md');
  const existingSourceBytes = Buffer.from('Project-owned source must remain unchanged.\n');
  fs.mkdirSync(path.dirname(existingSource), { recursive: true });
  fs.writeFileSync(existingSource, existingSourceBytes);
  const missingSource = path.join(projectRoot, 'docs', 'missing-knowledge.md');
  const expected = 'knowledge:\n  sources:\n';
  amend(
    bundleRoot,
    expected,
    `    - id: missing-project-knowledge\n      kind: local\n      location: docs/missing-knowledge.md\n      title: Missing project knowledge\n`,
  );
  const initialization = initializeProjectFromBundle(validRequest(projectRoot), bundleRoot);
  await expectRejection(initialization, path.basename(missingSource));
  const failure = await rejectionReason(initialization);
  expect(failure).toMatchObject({ code: 'ENOENT' });
  expect(String(failure)).toContain(path.basename(missingSource));
  expect(fs.readFileSync(existingSource)).toEqual(existingSourceBytes);
  expect(fs.readdirSync(projectRoot).sort()).toEqual(['docs', 'vida-agent']);
  expect(fs.readdirSync(path.join(projectRoot, 'docs'))).toEqual(['project-owned.md']);
  expect(
    ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml', '.agent'].some((entry) =>
      fs.existsSync(path.join(projectRoot, entry)),
    ),
  ).toBe(false);
  expect(fs.existsSync(path.join(projectRoot, '.agent', 'runtime-initialization.v1.json'))).toBe(false);
}

export async function nested(projectRoot: string) {
  fs.mkdirSync(path.join(projectRoot, 'child'));
  expect(fs.readdirSync(projectRoot)).toEqual(['child']);

  const receipt = await initializeProjectFromBundle(
    validRequest(projectRoot, ['alpha=.', 'beta=child']),
    createInitializationBundle(packageRoot, projectRoot),
  );

  expect(receipt.status).toBe('initialized');
  expect(
    loadRuntimeConfig(projectRoot).projects.map(({ project_id, project_root }) => ({ project_id, project_root })),
  ).toEqual([
    { project_id: 'alpha', project_root: '.' },
    { project_id: 'beta', project_root: 'child' },
  ]);
}

export async function untrusted(projectRoot: string) {
  const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
  fs.writeFileSync(path.join(bundleRoot, 'templates', 'AGENTS.template.md'), '{{UNTRUSTED}}');
  await Promise.resolve(
    expect(initializeProjectFromBundle(validRequest(projectRoot), bundleRoot)).rejects.toThrow(
      'Unknown template parameter: UNTRUSTED',
    ),
  );
  expect(fs.readdirSync(projectRoot)).toEqual(['vida-agent']);
  noIntegration(projectRoot);
}

function hasInitializeProject<T>(value: T): value is T & { initializeProject: typeof initializeProject } {
  return isRecord(value) && isFunctionValue(value.initializeProject);
}

async function repeated(projectRoot: string, run: () => ReturnType<typeof initializeProject>, marker?: string) {
  await Promise.resolve(expect(run()).resolves.toMatchObject({ status: 'initialized' }));
  const policy = path.join(projectRoot, 'AGENTS.md');
  const sidecar = path.join(projectRoot, 'AGENT.sidecar.md');
  const yaml = path.join(projectRoot, 'agent-runtime.config.v1.yaml');
  const receipt = path.join(projectRoot, '.agent', 'runtime-initialization.v1.json');

  if (marker) {
    expect(fs.readFileSync(sidecar, 'utf8')).toContain('Repository: safe-repository');
    expect(fs.readFileSync(sidecar, 'utf8')).toContain('Selected projects: outside-project');
    expect(fs.readFileSync(sidecar, 'utf8')).toContain(marker);
    expect(fs.readFileSync(yaml, 'utf8')).toContain('repository_id: safe-repository');
    expect(fs.readFileSync(yaml, 'utf8')).toContain('project_id: outside-project');
    expect(JSON.parse(fs.readFileSync(receipt, 'utf8'))).toMatchObject({ repository_id: 'safe-repository' });
  } else {
    expect([policy, sidecar, yaml, receipt].every(fs.existsSync)).toBe(true);
    expect(JSON.parse(fs.readFileSync(receipt, 'utf8'))).toMatchObject({
      repository_id: 'safe-repository',
      project_ids: ['original-project'],
      bundle: 'vida-agent',
    });
  }

  const ownedSidecar = withOwnedRequirements(sidecar);

  if (!marker) expect(ownedSidecar).toContain('Business requirements: docs/requirements.md.');
  fs.writeFileSync(sidecar, ownedSidecar);
  const yamlBytes = fs.readFileSync(yaml);

  const ownedYaml = yamlBytes
    .toString('utf8')
    .replace('namespace: outside-project', 'namespace: project-owned-namespace');

  if (marker) fs.writeFileSync(yaml, ownedYaml);
  const policyBytes = fs.readFileSync(policy);
  const receiptBytes = fs.readFileSync(receipt);

  await Promise.resolve(
    expect(run()).resolves.toMatchObject({
      status: 'existing',
      existing: initFiles.filter((file) => file !== '.agent/runtime-initialization.pending.v1.json'),
    }),
  );
  expect(fs.readFileSync(sidecar, 'utf8')).toBe(ownedSidecar);

  if (marker) expect(fs.readFileSync(yaml, 'utf8')).toBe(ownedYaml);
  else expect(fs.readFileSync(yaml)).toEqual(yamlBytes);
  expect(fs.readFileSync(policy)).toEqual(policyBytes);
  expect(fs.readFileSync(receipt)).toEqual(receiptBytes);
}

export async function repeat(projectRoot: string) {
  const bundleRoot = createInitializationBundle(packageRoot, projectRoot);
  const options = validRequest(projectRoot, ['original-project=.']);

  await repeated(projectRoot, () => initializeProjectFromBundle(options, bundleRoot));
}

export async function copy(projectRoot: string) {
  const bundle = createInitializationBundle(packageRoot, projectRoot, [
    'src',
    'schemas',
    'instructions',
    'templates',
    'tooling',
    'package.json',
    'README.md',
    'TESTING.md',
    'bun.lock',
    '.bun-version',
  ]);

  const dependencies = path.join(bundle, 'node_modules');
  const template = path.join(bundle, 'templates/AGENT.sidecar.template.md');
  const marker = '<!-- copied-init-resource-origin -->';
  expect(fs.readFileSync(path.join(packageRoot, 'templates/AGENT.sidecar.template.md'), 'utf8')).not.toContain(marker);
  fs.writeFileSync(template, fs.readFileSync(template, 'utf8') + '\n' + marker + '\n');
  fs.cpSync(path.join(packageRoot, 'bin'), path.join(bundle, 'bin'), { recursive: true, dereference: false });
  fs.symlinkSync(
    path.join(packageRoot, 'node_modules'),
    dependencies,
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const copiedModule: unknown = await import(pathToFileURL(path.join(bundle, 'bin', 'init.ts')).href);

  if (!hasInitializeProject(copiedModule)) throw new Error('Copied public initializer export is missing');
  const initializeCopy = copiedModule.initializeProject;
  const options = validRequest(projectRoot, ['outside-project=.']);

  await repeated(projectRoot, () => initializeCopy(options), marker);

  if (fs.existsSync(dependencies)) fs.unlinkSync(dependencies);
}
