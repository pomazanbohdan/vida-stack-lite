import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { initializeProjectFromBundle } from '../../bin/init-core.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { validateRuntimeInitializationReceipt } from '../../src/config/runtime-initialization-receipt-validation.ts';

const packageRoot = path.resolve(import.meta.dirname, '../..');

async function parseReceipt(text: string) {
  const value: unknown = JSON.parse(text);
  const schema = await readFile(path.join(packageRoot, 'schemas/runtime-initialization.v1.schema.json'), 'utf8');

  return validateRuntimeInitializationReceipt(value, schema);
}

const config = 'agent-runtime.config.v1.yaml';

const inputs = ['AGENTS.md', 'AGENT.sidecar.md', config, 'docs/agent-instructions/documentation-policy.v1.json'];

async function workspaceFixture() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), 'vida-config-operation-')));
  console.info('Retained consumer fixture: ' + root);

  for (const name of ['one', 'two']) await mkdir(path.join(root, name));
  const request = { projectRoot: root, repository: 'example', projectMappings: ['one=one'] };

  return { root, request, desired: { ...request, projectMappings: ['one=one', 'two=two'] } };
}

async function initializedFixture() {
  const { root, request, desired } = await workspaceFixture();
  await initializeProjectFromBundle(request, packageRoot);
  const receiptPath = path.join(root, '.agent/runtime-initialization.v1.json');
  const receipt = await readFile(receiptPath);
  await rm(receiptPath);

  return { root, receipt, receiptPath, request, desired };
}

async function readIntegrationInputs() {
  const { root, receipt } = await initializedFixture();

  const files = await Promise.all(
    inputs.map(async (name) => ({ name, text: await readFile(path.join(root, name), 'utf8') })),
  );

  return { files, template: await parseReceipt(receipt.toString('utf8')) };
}

let integrationInputs: ReturnType<typeof readIntegrationInputs> | undefined;
const sharedInputs = () => (integrationInputs ??= readIntegrationInputs());

async function fixture() {
  const { files, template } = await sharedInputs();
  const workspace = await workspaceFixture();

  await mkdir(path.join(workspace.root, '.agent'));

  for (const { name, text } of files) {
    const file = path.join(workspace.root, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }

  const receiptPath = path.join(workspace.root, '.agent/runtime-initialization.v1.json');
  const workspace_id = deriveWorkspaceId(workspace.request.repository, workspace.root);
  const receipt = Buffer.from(JSON.stringify({ ...template, workspace_id }, null, 2) + '\n');

  return { ...workspace, receiptPath, receipt };
}

export { config, inputs, fixture, initializedFixture, parseReceipt, sharedInputs };
