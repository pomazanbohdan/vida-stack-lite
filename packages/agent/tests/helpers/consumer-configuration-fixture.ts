import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initializeProjectFromBundle } from '../../bin/init-core.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { withExclusiveInitConfigAdmission } from '../../src/config/storage-read-admission.ts';
import { validateRuntimeInitializationReceipt } from '../../src/config/runtime-initialization-receipt-validation.ts';

const packageRoot = path.resolve(import.meta.dirname, '../..');

async function parseReceipt(text: string) {
  const value: unknown = JSON.parse(text);
  const schema = await readFile(path.join(packageRoot, 'schemas/runtime-initialization.v1.schema.json'), 'utf8');

  return validateRuntimeInitializationReceipt(value, schema);
}

const config = 'agent-runtime.config.v1.yaml';

const inputs = ['AGENTS.md', 'AGENT.sidecar.md', config, 'docs/agent-instructions/documentation-policy.v1.json'];

type Scenario = 'plan' | 'operation';

async function workspaceFixture(scenario: Scenario) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-config-' + scenario + '-')));
  console.info('Retained consumer fixture: ' + root);

  const projects = scenario === 'plan' ? ['one', 'two', 'three'] : ['one', 'two'];

  for (const name of projects) await mkdir(path.join(root, name));
  const projectMappings = projects.map((name) => name + '=' + name);
  const request = { projectRoot: root, repository: 'example', projectMappings: projectMappings.slice(0, -1) };

  return { root, request, desired: { ...request, projectMappings } };
}

async function initializeWorkspace(scenario: Scenario) {
  const { root, request, desired } = await workspaceFixture(scenario);
  await initializeProjectFromBundle(request, packageRoot);
  const receiptPath = path.join(root, '.agent/runtime-initialization.v1.json');
  const receipt = await readFile(receiptPath);

  return { root, receipt, receiptPath, request, desired };
}

async function initializedFixture() {
  const initialized = await initializeWorkspace('operation');
  await rm(initialized.receiptPath);

  return initialized;
}

async function readIntegrationInputs(scenario: Scenario) {
  const { root, receipt } = await initializeWorkspace(scenario);

  const files = await Promise.all(
    inputs.map(async (name) => Object.freeze({ name, text: await readFile(path.join(root, name), 'utf8') })),
  );

  return Object.freeze({ files: Object.freeze(files), template: await parseReceipt(receipt.toString('utf8')) });
}

const templates: Partial<Record<Scenario, ReturnType<typeof readIntegrationInputs>>> = {};

function sharedInputs(scenario: Scenario = 'operation') {
  return (templates[scenario] ??= readIntegrationInputs(scenario));
}

async function fixture(scenario: Scenario = 'operation') {
  const { files, template } = await sharedInputs(scenario);
  const workspace = await workspaceFixture(scenario);

  await mkdir(path.join(workspace.root, '.agent'));

  for (const { name, text } of files) {
    const file = path.join(workspace.root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }

  const receiptPath = path.join(workspace.root, '.agent/runtime-initialization.v1.json');
  const workspace_id = deriveWorkspaceId(workspace.request.repository, workspace.root);
  const receipt = Buffer.from(JSON.stringify({ ...template, workspace_id }, null, 2) + '\n');

  if (scenario === 'plan') {
    const archive = path.join(workspace.root, '.agent/initialization-provenance');
    await withExclusiveInitConfigAdmission(workspace.root, workspace_id, async ({ assertActive }) => {
      assertActive();
      await mkdir(archive);
      await writeFile(path.join(archive, template.created_at.replace(/[^0-9]/g, '') + '.v1.json'), receipt);
      await writeFile(receiptPath, receipt);
      assertActive();
    });
  }

  return { ...workspace, receiptPath, receipt };
}

export const planningFixture = () => fixture('plan');
export const initializedPlanningFixture = () => initializeWorkspace('plan');

export { config, inputs, fixture, initializedFixture, parseReceipt, sharedInputs };
