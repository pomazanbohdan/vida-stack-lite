import { expect, spyOn, test } from 'bun:test';
import { expectRejection } from './helpers/expect-rejection.ts';
import { isScalar, parseDocument } from 'yaml';
import {
  config,
  inputs,
  fixture,
  initializedFixture,
  parseReceipt,
  sharedInputs,
} from './helpers/consumer-configuration-fixture.ts';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { derivePendingConfigurationReceipt } from '../bin/init-core.ts';
import * as initializationCore from '../bin/init-core.ts';
import { captureConsumerConfiguration, planConsumerConfiguration } from '../bin/init-configuration.ts';
import { withExclusiveInitConfigAdmission } from '../src/config/storage-read-admission.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import {
  applyConsumerConfiguration,
  inspectConsumerConfigurationOperation,
  resumeConsumerConfiguration,
} from '../bin/consumer-configuration-operation.ts';
import { validateConsumerConfigurationOperation } from '../bin/consumer-configuration-validation.ts';
import { configure } from '../bin/configure.ts';

const encoded = (text: string | Buffer) => ({
  base64: (Buffer.isBuffer(text) ? text : Buffer.from(text)).toString('base64'),
  sha256: createHash('sha256').update(text).digest('hex'),
});

const completed = (operationId: string) => ({ operation_id: operationId, status: 'completed' as const });

const archivePath = (root: string, id: string) =>
  path.join(root, '.agent/consumer-configuration-operation.' + id + '.v2.json');

async function completedArchive(root: string, id: string) {
  const text = await readFile(archivePath(root, id), 'utf8');
  const value: unknown = JSON.parse(text);
  const archive = validateConsumerConfigurationOperation(value);
  expect(archive.progress).toBe('complete');

  return archive;
}

const slot = '.agent/runtime-initialization.pending.v1.json';

async function intent(root: string, desired: Awaited<ReturnType<typeof fixture>>['desired'], executorModel?: string) {
  const workspace = deriveWorkspaceId(desired.repository, root);

  const { captured, derived } = await withExclusiveInitConfigAdmission(root, workspace, async ({ assertActive }) => {
    const captured = captureConsumerConfiguration(desired, executorModel);

    const derived = captured.receipt
      ? await derivePendingConfigurationReceipt(desired, captured, assertActive, undefined, executorModel)
      : null;

    return { captured, derived };
  });

  const identity = requireSafeRepositoryAccess(root).directoryIdentity('.', 'configuration root');

  const journal = {
    schema: 'ConsumerConfigurationOperation/v2',
    version: 2,
    operation_id: captured.plan.operation_id,
    root,
    root_identity: identity,
    workspace_id: workspace,
    request: desired,
    binding: captured.plan.binding,
    before: captured.before.map(encoded),
    target: encoded(captured.targetConfig),
    receipt: derived
      ? {
          before: encoded(derived.beforeReceipt.toString('utf8')),
          target: encoded(derived.targetReceipt),
        }
      : null,
    progress: 'intent',
  };

  await writeFile(path.join(root, slot), JSON.stringify(journal) + '\n');

  return { journal, captured };
}

test('old pending and stale binding deny before config effects', async () => {
  const { root, desired, receipt } = await fixture();
  const before = await readFile(path.join(root, config));
  const plan = captureConsumerConfiguration(desired).plan;
  await writeFile(path.join(root, slot), receipt);
  expect(inspectConsumerConfigurationOperation(root).status).toBe('legacy_initialization_pending');
  await expectRejection(applyConsumerConfiguration(desired, plan.binding, plan.operation_id));
  expect(await readFile(path.join(root, slot))).toEqual(receipt);
  await rm(path.join(root, slot));
  await expectRejection(applyConsumerConfiguration(desired, '0'.repeat(64), plan.operation_id), /binding/i);
  await expectRejection(applyConsumerConfiguration(desired, plan.binding, 'foreign'), /identity/i);
  expect(await readFile(path.join(root, config))).toEqual(before);
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(false);
}, 30000);

test('recovers after config CAS and retains intent on archive collision', async () => {
  const { root, desired } = await fixture();
  const { captured } = await intent(root, desired);
  await writeFile(path.join(root, config), captured.targetConfig);
  const archive = archivePath(root, captured.plan.operation_id);
  await writeFile(archive, 'foreign');
  await expectRejection(resumeConsumerConfiguration(desired, captured.plan.operation_id), /archive/i);
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(true);
  expect(await readFile(archive, 'utf8')).toBe('foreign');
  await rm(archive);
  expect(await resumeConsumerConfiguration(desired, captured.plan.operation_id)).toEqual(
    completed(captured.plan.operation_id),
  );
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(false);
  expect(await readFile(path.join(root, config), 'utf8')).toBe(captured.targetConfig);
  await completedArchive(root, captured.plan.operation_id);
}, 30000);

test('target mutation, foreign identity and mixed outputs fence recovery', async () => {
  const { root, desired } = await fixture();
  const { journal } = await intent(root, desired);
  await expectRejection(resumeConsumerConfiguration(desired, 'foreign'), /identity/i);
  await writeFile(path.join(root, slot), JSON.stringify({ ...journal, target: encoded('forged') }));
  await expectRejection(resumeConsumerConfiguration(desired, journal.operation_id));
  await writeFile(path.join(root, slot), JSON.stringify(journal));
  await writeFile(path.join(root, 'AGENTS.md'), 'foreign');
  await expectRejection(resumeConsumerConfiguration(desired, journal.operation_id), /outputs/i);
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(true);
}, 30000);

test('applies a bound plan and archives the completed intent', async () => {
  const { root, desired } = await fixture();
  const captured = captureConsumerConfiguration(desired);
  expect(await applyConsumerConfiguration(desired, captured.plan.binding, captured.plan.operation_id)).toEqual(
    completed(captured.plan.operation_id),
  );
  expect(await readFile(path.join(root, config), 'utf8')).toBe(captured.targetConfig);
  expect(inspectConsumerConfigurationOperation(root).status).toBe('no_pending');
  await completedArchive(root, captured.plan.operation_id);
  const originalContext = initializationCore.initializationObservationContext;
  let packageBindings = 0;

  const observer = spyOn(initializationCore, 'initializationObservationContext').mockImplementation((input) => {
    const context = originalContext(input);

    return {
      ...context,
      readPackageBinding(paths) {
        packageBindings++;

        return context.readPackageBinding(paths);
      },
    };
  });

  try {
    expect(await resumeConsumerConfiguration(desired, captured.plan.operation_id)).toEqual(
      completed(captured.plan.operation_id),
    );
    expect(packageBindings).toBe(1);
  } finally {
    observer.mockRestore();
  }
}, 30000);

test('configures existing inputs when the coordination namespace is absent', async () => {
  const { root, desired } = await fixture();
  await rm(path.join(root, '.agent'), { recursive: true });
  const stale = planConsumerConfiguration(desired);
  await writeFile(path.join(root, config), (await readFile(path.join(root, config), 'utf8')) + '\n');
  const before = await Promise.all(inputs.map((name) => readFile(path.join(root, name))));
  const captured = captureConsumerConfiguration(desired);
  expect(captured.plan.binding).not.toBe(stale.binding);
  expect(planConsumerConfiguration(desired)).toEqual(captured.plan);
  expect(existsSync(path.join(root, '.agent'))).toBe(false);
  await expectRejection(applyConsumerConfiguration(desired, stale.binding, stale.operation_id), /binding/i);
  await expectRejection(applyConsumerConfiguration(desired, captured.plan.binding, 'foreign'), /identity/i);
  await expectRejection(applyConsumerConfiguration(desired, captured.plan.binding, '../invalid'), /identity/i);
  expect(existsSync(path.join(root, '.agent'))).toBe(false);
  expect(await applyConsumerConfiguration(desired, captured.plan.binding, captured.plan.operation_id)).toEqual(
    completed(captured.plan.operation_id),
  );

  const archive = await completedArchive(root, captured.plan.operation_id);
  expect(archive.before.map((entry) => Buffer.from(entry.base64, 'base64'))).toEqual(before);
  expect(archive.receipt).toBeNull();

  for (const [index, name] of inputs.entries())
    expect(await readFile(path.join(root, name))).toEqual(
      index === 2 ? Buffer.from(captured.targetConfig) : before[index]!,
    );
  expect(existsSync(path.join(root, slot))).toBe(false);
}, 30000);

test('pending receipt is refreshed with preserved provenance and creation time', async () => {
  const { root, desired, receipt, receiptPath } = await initializedFixture();
  await writeFile(receiptPath, receipt);
  const old = await parseReceipt(receipt.toString('utf8'));
  const { files, template } = await sharedInputs();

  for (const { name, text } of files) {
    const expected = text.replace(template.created_at, old.created_at);
    expect(await readFile(path.join(root, name), 'utf8')).toBe(expected);
  }

  const templates = template.templates.map((entry) => {
    const file = files.find((input) => input.name === entry.output);

    if (!file) throw new Error('Missing template output ' + entry.output);

    expect(encoded(file.text).sha256).toBe(entry.output_sha256);

    return { ...entry, output_sha256: encoded(file.text.replace(template.created_at, old.created_at)).sha256 };
  });

  const workspace_id = deriveWorkspaceId(desired.repository, root);
  expect(old).toEqual({ ...template, templates, workspace_id, created_at: old.created_at });
  const capture = captureConsumerConfiguration(desired);
  await applyConsumerConfiguration(desired, capture.plan.binding, capture.plan.operation_id);
  const updated = await parseReceipt(await readFile(receiptPath, 'utf8'));
  expect(updated.created_at).toBe(old.created_at);
  expect(updated.provenance).toBe(old.provenance);
  expect(updated.workspace_binding_status).toBe('pending');
  expect(updated.project_ids).toEqual(['one', 'two']);
  expect(updated.config_digest).not.toBe(old.config_digest);
  expect(await readFile(path.join(root, config), 'utf8')).toBe(capture.targetConfig);
}, 30000);

test('adopted provenance remains adopted across receipt refresh', async () => {
  const { desired, receipt, receiptPath } = await fixture();
  const adopted = { ...(await parseReceipt(receipt.toString('utf8'))), provenance: 'adopted_existing' };
  await writeFile(receiptPath, JSON.stringify(adopted) + '\n');
  const capture = captureConsumerConfiguration(desired);
  await applyConsumerConfiguration(desired, capture.plan.binding, capture.plan.operation_id);
  const updated = await parseReceipt(await readFile(receiptPath, 'utf8'));
  expect(updated.provenance).toBe('adopted_existing');
  expect(updated.created_at).toBe(adopted.created_at);
}, 30000);

test('receipt CAS recovery accepts only config then receipt prefix', async () => {
  const { root, desired, receipt, receiptPath } = await fixture();
  await writeFile(receiptPath, receipt);
  const { journal, captured } = await intent(root, desired);

  if (!journal.receipt) throw new Error('Expected receipt intent');
  await writeFile(receiptPath, Buffer.from(journal.receipt.target.base64, 'base64'));
  await expectRejection(resumeConsumerConfiguration(desired, journal.operation_id));
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(true);
  await writeFile(receiptPath, receipt);
  await writeFile(path.join(root, config), captured.targetConfig);
  await writeFile(path.join(root, slot), JSON.stringify({ ...journal, progress: 'config_applied' }) + '\n');
  await writeFile(receiptPath, Buffer.from(journal.receipt.target.base64, 'base64'));
  expect(await resumeConsumerConfiguration(desired, journal.operation_id)).toEqual(completed(journal.operation_id));
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(false);
}, 30000);

test('recovery completes the receipt after a config-only effect', async () => {
  const { root, desired, receipt, receiptPath } = await fixture();
  await writeFile(receiptPath, receipt);
  const { journal, captured } = await intent(root, desired);

  if (!journal.receipt) throw new Error('Expected receipt intent');
  await writeFile(path.join(root, config), captured.targetConfig);
  await writeFile(path.join(root, slot), JSON.stringify({ ...journal, progress: 'config_applied' }) + '\n');
  await resumeConsumerConfiguration(desired, journal.operation_id);
  expect(await readFile(receiptPath)).toEqual(Buffer.from(journal.receipt.target.base64, 'base64'));
}, 30000);

test('bound or altered receipt and Host state are refused before intent', async () => {
  const { root, desired, receipt, receiptPath } = await fixture();
  const bound = { ...(await parseReceipt(receipt.toString('utf8'))), workspace_binding_status: 'bound' };
  await writeFile(receiptPath, JSON.stringify(bound));
  await expectRejection(applyConsumerConfiguration(desired, '0'.repeat(64), 'op1'));
  const stale = { ...(await parseReceipt(receipt.toString('utf8'))), config_digest: '0'.repeat(64) };
  await writeFile(receiptPath, JSON.stringify(stale));
  await expectRejection(applyConsumerConfiguration(desired, '0'.repeat(64), 'op1'));
  await writeFile(receiptPath, receipt);
  const plan = captureConsumerConfiguration(desired).plan;
  await mkdir(path.join(root, '.agent/work'), { recursive: true });
  await writeFile(path.join(root, '.agent/work/session-handoff.v1.sqlite'), 'host');
  await expectRejection(applyConsumerConfiguration(desired, plan.binding, plan.operation_id));
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(false);
  expect(await readFile(receiptPath)).toEqual(receipt);
}, 30000);

const EXECUTOR_MODEL = 'swe-2-flash-medium';
const OTHER_MODEL = 'gpt-6-sol';
const modelPath = ['agents', 'profiles', 'executor', 'model'];

function onlyExecutorModelDiffers(before: string, after: string, model: string): void {
  const original = parseDocument(before).getIn(modelPath, true);
  const updated = parseDocument(after).getIn(modelPath, true);

  if (!isScalar(original) || !original.range || !isScalar(updated)) throw new Error('Expected executor model scalars');
  expect(updated.value).toBe(model);
  expect(original.range).toEqual([expect.any(Number), expect.any(Number), expect.any(Number)]);
  const [start, end] = original.range;
  expect(after).toBe(before.slice(0, start) + JSON.stringify(model) + before.slice(end));
}

test('executor model plan applies only the executor scalar through CLI apply and replay', async () => {
  const { root, receipt, receiptPath, request } = await fixture();
  await writeFile(receiptPath, receipt);
  const before = await readFile(path.join(root, config), 'utf8');
  const plan = planConsumerConfiguration(request, EXECUTOR_MODEL);
  expect(plan.schema).toBe('ConsumerConfigurationPlan/v1');
  const from = String(parseDocument(before).getIn(modelPath));

  expect(plan.changes.executor_model).toEqual({ from, to: EXECUTOR_MODEL });
  expect(await readFile(path.join(root, config), 'utf8')).toBe(before);
  expect(await configure(['plan', '--project-root', root, '--executor-model', EXECUTOR_MODEL])).toEqual(plan);
  const captured = captureConsumerConfiguration(request, EXECUTOR_MODEL);
  onlyExecutorModelDiffers(before, captured.targetConfig, EXECUTOR_MODEL);
  const planFile = path.join(root, 'plan.json');
  const altered = { ...plan, changes: { ...plan.changes, executor_model: { from, to: OTHER_MODEL } } };
  await writeFile(planFile, JSON.stringify(altered));
  await expectRejection(
    configure(['apply', '--project-root', root, '--plan', planFile, '--executor-model', EXECUTOR_MODEL]),
    /plan changed/i,
  );
  expect(await readFile(path.join(root, config), 'utf8')).toBe(before);
  await writeFile(planFile, JSON.stringify(plan));
  await expectRejection(
    configure(['apply', '--project-root', root, '--plan', planFile, '--executor-model', OTHER_MODEL]),
    /plan changed/i,
  );
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(false);
  expect(
    await configure(['apply', '--project-root', root, '--plan', planFile, '--executor-model', EXECUTOR_MODEL]),
  ).toEqual(completed(plan.operation_id));
  expect(await readFile(path.join(root, config), 'utf8')).toBe(captured.targetConfig);
  expect(inspectConsumerConfigurationOperation(root).status).toBe('no_pending');
  const updated = await readFile(receiptPath);
  expect(updated.equals(receipt)).toBe(false);
  expect(
    await configure([
      'resume',
      '--project-root',
      root,
      '--executor-model',
      EXECUTOR_MODEL,
      '--operation',
      plan.operation_id,
    ]),
  ).toEqual(completed(plan.operation_id));
  await expectRejection(
    configure(['resume', '--project-root', root, '--executor-model', OTHER_MODEL, '--operation', plan.operation_id]),
  );
}, 60000);

test('configure apply preserves omitted initialization provenance and refuses receipt drift', async () => {
  const { root, receipt, receiptPath, request } = await fixture();
  const configPath = path.join(root, config);
  const oldReceipt = { ...(await parseReceipt(receipt.toString('utf8'))) };
  delete oldReceipt.provenance;
  const legacyBytes = JSON.stringify(oldReceipt) + '\n';
  await writeFile(receiptPath, legacyBytes);
  const beforeConfig = await readFile(configPath, 'utf8');
  const plan = planConsumerConfiguration(request, EXECUTOR_MODEL);
  const planFile = path.join(root, 'plan.json');
  await writeFile(planFile, JSON.stringify(plan));
  const args = ['apply', '--project-root', root, '--plan', planFile, '--executor-model', EXECUTOR_MODEL];

  const driftedBytes = legacyBytes + ' ';
  await writeFile(receiptPath, driftedBytes);
  await expectRejection(configure(args), /plan changed/i);
  expect(await readFile(configPath, 'utf8')).toBe(beforeConfig);
  expect(await readFile(receiptPath, 'utf8')).toBe(driftedBytes);
  expect(inspectConsumerConfigurationOperation(root).status).toBe('no_pending');
  expect(existsSync(archivePath(root, plan.operation_id))).toBe(false);

  await writeFile(receiptPath, legacyBytes);
  expect(await configure(args)).toEqual(completed(plan.operation_id));
  const updated = await parseReceipt(await readFile(receiptPath, 'utf8'));
  expect(Object.hasOwn(updated, 'provenance')).toBe(false);
  expect(updated.created_at).toBe(oldReceipt.created_at);
  expect(updated.workspace_id).toBe(oldReceipt.workspace_id);
  expect(updated.workspace_binding_status).toBe('pending');
  expect(updated.config_digest).not.toBe(oldReceipt.config_digest);
  onlyExecutorModelDiffers(beforeConfig, await readFile(configPath, 'utf8'), EXECUTOR_MODEL);
}, 60000);

test('interrupted executor model operation resumes only with the exact model', async () => {
  const { root, receipt, receiptPath, request } = await fixture();
  await writeFile(receiptPath, receipt);
  const { journal, captured } = await intent(root, request, EXECUTOR_MODEL);

  if (!journal.receipt) throw new Error('Expected receipt intent');
  const resume = (model?: string) => resumeConsumerConfiguration(request, journal.operation_id, model);
  const files = [path.join(root, slot), path.join(root, config), receiptPath];

  const rejectSubstitution = async () => {
    const before = await Promise.all(files.map((file) => readFile(file)));

    for (const model of [undefined, OTHER_MODEL]) {
      await expectRejection(resume(model), /binding|differs/i);

      for (const [index, file] of files.entries()) expect(await readFile(file)).toEqual(before[index]!);
    }
  };

  await rejectSubstitution();
  const applied = JSON.stringify({ ...journal, progress: 'config_applied' }) + '\n';
  await writeFile(path.join(root, config), captured.targetConfig);
  await writeFile(path.join(root, slot), applied);
  await rejectSubstitution();
  await writeFile(path.join(root, slot), JSON.stringify({ ...journal, target: encoded('forged') }) + '\n');
  await expectRejection(resume(EXECUTOR_MODEL));
  await writeFile(path.join(root, slot), applied);
  expect(await resume(EXECUTOR_MODEL)).toEqual(completed(journal.operation_id));
  expect(await readFile(path.join(root, config), 'utf8')).toBe(captured.targetConfig);
  expect(await readFile(receiptPath)).toEqual(Buffer.from(journal.receipt.target.base64, 'base64'));
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(false);

  const archive = await completedArchive(root, journal.operation_id);
  expect(archive.request).toEqual(request);
}, 60000);

test('executor change excludes a valid grant even when no project is added', async () => {
  const { root, desired } = await fixture();
  const expanded = captureConsumerConfiguration(desired);
  await writeFile(path.join(root, config), expanded.targetConfig);
  const grant = { ...desired, teamProjectGrants: ['default-development=two'] };
  const { changes } = planConsumerConfiguration(grant);
  expect(changes.added_projects).toEqual([]);
  expect(changes.team_project_grants).toEqual(grant.teamProjectGrants);
  expect(() => planConsumerConfiguration(grant, EXECUTOR_MODEL)).toThrow(
    'Executor model change excludes product, grant and relocation inputs',
  );
}, 60000);

test('executor model plan refuses substitution, unchanged values, anchors and conflicting inputs', async () => {
  const { root, request, desired } = await fixture();
  const before = await readFile(path.join(root, config), 'utf8');
  const currentModel = /executor:\s*\r?\n\s+model: ([^\s#]+)/.exec(before)![1]!;
  const planA = planConsumerConfiguration(request, EXECUTOR_MODEL);
  const planB = planConsumerConfiguration(request, OTHER_MODEL);
  expect(planA.schema).toBe('ConsumerConfigurationPlan/v1');
  expect(planA.binding).not.toBe(planB.binding);
  expect(() => planConsumerConfiguration(request, currentModel)).toThrow(/unchanged/);
  expect(() => planConsumerConfiguration(request, 'not a model')).toThrow(/scalar/);
  expect(() => planConsumerConfiguration(request, '')).toThrow(/scalar/);
  expect(() => planConsumerConfiguration(desired, EXECUTOR_MODEL)).toThrow(
    'Executor model change excludes product, grant and relocation inputs',
  );
  await expectRejection(
    applyConsumerConfiguration(request, planA.binding, planA.operation_id, OTHER_MODEL),
    /binding/i,
  );
  expect(await Bun.file(path.join(root, slot)).exists()).toBe(false);
  const anchored = before.replace(/(executor:\s*\r?\n\s+model: )\S+/, `$1&executor-model ${currentModel}`);
  expect(anchored).not.toBe(before);
  await writeFile(path.join(root, config), anchored);
  expect(() => planConsumerConfiguration(request, OTHER_MODEL)).toThrow(/invalid|scalar/i);
}, 60000);

test('executor model capture preserves a custom runtime path byte-exactly', async () => {
  const { root, request } = await fixture();
  const configPath = path.join(root, config);
  const before = await readFile(configPath, 'utf8');
  const custom = before.replace(/instruction_root: ([^\s#]+)/, 'instruction_root: $1-custom');
  expect(custom).not.toBe(before);
  await writeFile(configPath, custom);
  const captured = captureConsumerConfiguration(request, EXECUTOR_MODEL);
  expect(planConsumerConfiguration(request, EXECUTOR_MODEL)).toEqual(captured.plan);

  onlyExecutorModelDiffers(custom, captured.targetConfig, EXECUTOR_MODEL);
  const customRoot = /instruction_root: ([^\s#]+)/.exec(custom)![1]!;
  expect(customRoot).not.toBe(/instruction_root: ([^\s#]+)/.exec(before)![1]);
  expect(captured.targetConfig).toContain(`instruction_root: ${customRoot}`);
  expect(
    await applyConsumerConfiguration(request, captured.plan.binding, captured.plan.operation_id, EXECUTOR_MODEL),
  ).toEqual(completed(captured.plan.operation_id));
  expect(await readFile(configPath, 'utf8')).toBe(captured.targetConfig);
  expect(inspectConsumerConfigurationOperation(root).status).toBe('no_pending');
}, 60000);
