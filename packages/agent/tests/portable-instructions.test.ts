import { afterAll, beforeAll, expect, test } from 'bun:test';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { boundedSpawnSync, executionBudget } from '../bin/bun.ts';
import { standaloneDiscoveryFiles } from '../bin/cli-metadata.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

const bundleRoot = path.resolve(import.meta.dirname, '..');

test('section discovery, isolation and invalid selectors after relocation', () => {
  const { consumer, bundle } = fixtures.get('npm-package')!;

  const run = (...args: string[]) =>
    boundedSpawnSync(
      spawnSync,
      process.execPath,
      [path.join(bundle, 'bin/vida-agent.ts'), 'instructions', '--path', 'agent-allocation', '--section', ...args],
      {
        cwd: consumer,
        encoding: 'utf8',
        windowsHide: true,
        timeout: 5000,
        budget: phaseBudget.child(5000, 250),
        diagnostics: true,
      },
      'instruction section',
    );

  const list = run('list');
  expect(list.status).toBe(0);
  expect(JSON.parse(String(list.stdout))).toEqual({
    schema: 'VidaAgentInstructionSection/v1',
    instruction: 'agent-allocation',
    sections: ['overview', 'configuration'],
  });
  const source = readFileSync(path.join(bundle, 'instructions/agent-allocation.md'), 'utf8');

  for (const [index, slug] of ['overview', 'configuration'].entries()) {
    const result = run(slug);
    expect(result.status).toBe(0);
    expect(JSON.parse(String(result.stdout))).toMatchObject({
      section: slug,
      content: source.split(/(?=^## Configuration)/m)[index]!.trim(),
    });
  }

  for (const args of [[], ['missing'], ['../overview'], ['overview', '--section', 'configuration']]) {
    const result = run(...args);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe('');
  }
});

const required = [
  'development-lifecycle',
  'agent-allocation',
  'request-clarification',
  'adaptive-reporting',
  'requirement-routing',
  'knowledge-graph',
];

const roots: string[] = [];
const fixtures = new Map<string, { consumer: string; bundle: string; agents: string }>();
const phaseBudget = executionBudget(undefined, 30_000);

afterAll(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

beforeAll(() => {
  const started = performance.now();
  const template = readFileSync(path.join(bundleRoot, 'templates/AGENTS.template.md'), 'utf8');

  for (const bundleName of ['npm-package', 'vida agent-\u0454']) {
    const root = mkdtempSync(path.join(os.tmpdir(), 'vida agent-\u0454-'));
    roots.push(root);
    const consumer = path.join(root, 'consumer');
    const bundle = path.join(root, bundleName);
    mkdirSync(consumer);
    mkdirSync(path.join(bundle, 'bin'), { recursive: true });
    cpSync(path.join(bundleRoot, 'instructions'), path.join(bundle, 'instructions'), { recursive: true });

    for (const relative of standaloneDiscoveryFiles) {
      const destination = path.join(bundle, relative);
      mkdirSync(path.dirname(destination), { recursive: true });
      cpSync(path.join(bundleRoot, relative), destination);
    }

    const agents = template.replaceAll('{{BUNDLE}}', bundleName);
    writeFileSync(path.join(consumer, 'AGENTS.md'), agents);
    fixtures.set(bundleName, { consumer, bundle, agents });
  }

  phaseBudget.remaining();
  process.stderr.write(
    JSON.stringify({ stage: 'relocation fixture preparation', elapsed_ms: performance.now() - started }) + '\n',
  );
}, 5_000);

for (const bundleName of ['npm-package', 'vida agent-\u0454']) {
  test(`portable AGENTS template remains portable after relocation: ${bundleName}`, () => {
    const { consumer, bundle, agents } = fixtures.get(bundleName)!;
    expect(readFileSync(path.join(consumer, 'AGENTS.md'), 'utf8')).toBe(agents);
    expect(agents).not.toContain('{{BUNDLE}}');
    expect(agents).toContain(`runtime-package: ${bundleName}`);
    expect(agents).toContain('vida-agent instructions --path NAME');
    expect(agents).toContain('./AGENT.sidecar.md');

    const routes = [...agents.matchAll(/^- .+ → `([a-z-]+)`$/gm)].map((match) => match[1]);

    expect(routes).toHaveLength(required.length);
    expect(new Set(routes)).toEqual(new Set(required));
    expect(existsSync(path.join(consumer, 'vida-agent'))).toBe(false);
    expect(agents).not.toContain(bundle);
    expect(agents).not.toMatch(/C:[/\\]|creatio-sample|agent-runtime\/instructions/);
    expect(agents).not.toContain('New tenant/project work uses protocol v4');
    expect(agents).not.toContain('add tenant/project\ncontour keys');
  });

  for (const name of required)
    test(`portable AGENTS discovers package instruction after relocation: ${bundleName}/${name}`, () => {
      const { consumer, bundle } = fixtures.get(bundleName)!;

      const result = boundedSpawnSync(
        spawnSync,
        process.execPath,
        [path.join(bundle, 'bin/vida-agent.ts'), 'instructions', '--path', name],
        {
          cwd: consumer,
          encoding: 'utf8',
          windowsHide: true,
          timeout: 5_000,
          budget: phaseBudget.child(5_000, 250),
          diagnostics: true,
        },
        `relocated instruction ${bundleName}/${name}`,
      );

      if (!isStringValue(result.stdout) || !isStringValue(result.stderr))
        throw new Error('Relocated instruction child did not return complete text output');
      expect(result.error).toBeUndefined();
      expect(result.signal).toBeNull();
      expect(result.status, result.stderr).toBe(0);
      const instruction: unknown = JSON.parse(result.stdout);

      if (
        !isObjectValue(instruction) ||
        instruction === null ||
        !('schema' in instruction) ||
        !('package' in instruction) ||
        !('path' in instruction) ||
        !isStringValue(instruction.path)
      )
        throw new Error('Relocated instruction child returned an invalid instruction receipt');
      expect(instruction.schema).toBe('VidaAgentInstruction/v1');
      expect(instruction.package).toBe('vida-agent');
      expect(instruction.path).toBe(path.join(bundle, 'instructions', `${name}.md`));
      const content = readFileSync(instruction.path, 'utf8');
      expect(content).toBe(readFileSync(path.join(bundleRoot, 'instructions', name + '.md'), 'utf8'));
      expect(content.trim().length).toBeGreaterThan(0);

      if (name === 'requirement-routing') {
        expect(content).toContain('`repository_id`');
        expect(content).toContain('`project_ids`');
      }

      expect(content).not.toMatch(
        /\b(?:crmbx|3mob|creatio-sample|agentsustem)\b|C:[/\\]|\/(?:Users|home)\/|agent-runtime\//i,
      );
    });
}

test('relocated sidecar keeps project context outside a Unicode bundle', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'vida project-\u0454-'));
  roots.push(root);
  const bundleName = 'vida agent-\u0454';
  const repository = 'portable-repository';
  const projects = 'project-one, project-two';
  mkdirSync(path.join(root, bundleName));
  const template = readFileSync(path.join(bundleRoot, 'templates', 'AGENT.sidecar.template.md'), 'utf8');

  const rendered = template
    .replaceAll('{{REPOSITORY}}', repository)
    .replaceAll('{{PROJECTS}}', projects)
    .replaceAll('{{BUNDLE}}', bundleName);

  const sidecar = path.join(root, 'AGENT.sidecar.md');
  writeFileSync(sidecar, rendered);
  expect(readFileSync(sidecar, 'utf8')).toBe(rendered);
  expect(rendered).toContain(`Repository: ${repository}`);
  expect(rendered).toContain(`Selected projects: ${projects}`);
  expect(rendered).toContain(`Runtime bundle: ${bundleName}`);
  expect(rendered).toContain('This project-owned sidecar is the source map');
  expect(rendered).toContain('Framework documentation and agent instructions stay inside the runtime bundle.');
  expect(rendered).toContain('Project documents and operational state stay outside it.');
  expect(rendered).not.toMatch(/\{\{(?:REPOSITORY|PROJECTS|BUNDLE)\}\}|creatio-sample|agent-runtime-new/);
});
