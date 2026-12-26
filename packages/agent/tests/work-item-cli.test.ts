import { expect, test } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';
import { isPlainRecord } from '../src/contracts/public-ingress.ts';
import { productModelSchema } from '../src/config/product-model.ts';
import { CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH } from '../src/config/project-paths.ts';
import type {
  LocalWorkItemReference,
  LocalWorkItemRequest,
  ReclassifyLocalWorkItemRequest,
  ReparentLocalWorkItemRequest,
} from '../src/work-items/store.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

const entrypoint = path.join(import.meta.dirname, '../bin/vida-agent.ts');
const bunConfig = path.join(import.meta.dirname, '../bunfig.toml');
const proposedModel = new URL('../docs/decisions/configuration/project-config.proposed.yaml', import.meta.url);

function cli(root: string, args: string[]) {
  const child = spawnSync(
    process.execPath,
    ['--no-env-file', '--no-install', '--config=' + bunConfig, entrypoint, ...args],
    {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      timeout: 25_000,
    },
  );

  if (child.error) throw child.error;
  const { stdout, stderr, status } = child;

  if (!(stdout || stderr)) throw new Error(`${args[0]} returned no CLI result (exit ${status}).`);
  const result: unknown = JSON.parse(stdout || stderr);

  if (!isPlainRecord(result)) throw new Error('Expected a JSON CLI result.');

  if (args[0] === 'work-item') {
    expect(result.status === 'blocked' ? stdout : stderr).toBe('');
  }

  return { exit: status, result };
}

function created(response: ReturnType<typeof cli>) {
  expect(response).toMatchObject({ exit: 0, result: { status: 'applied' } });
  const { result } = response;
  const item = result.item;

  if (!isPlainRecord(item) || !isStringValue(item.internal_id) || !isStringValue(item.key))
    throw new Error('Expected a work item in the CLI result.');

  return { ...item, key: item.key, internal_id: item.internal_id };
}

function initialize(root: string) {
  const values: unknown = parse(readFileSync(proposedModel, 'utf8'));

  if (!isPlainRecord(values)) throw new Error('Missing approved product model.');
  const model = productModelSchema.parse({ schema: 'ProductModel/v1', version: 1, ...values });

  for (const project of model.projects) mkdirSync(path.join(root, project.project_root), { recursive: true });
  const input = path.join(root, 'setup.json');
  writeFileSync(input, JSON.stringify({ projectRoot: root, model, reconcile: false }));
  expect(cli(root, ['init', '--product-model', input])).toMatchObject({ exit: 0 });
}

function workItemRequests(root: string, selection: string[]) {
  return (
    mode: string,
    input: LocalWorkItemRequest | LocalWorkItemReference | { operation_id: string },
    selectionArgs = selection,
  ) => {
    writeFileSync(path.join(root, 'request.json'), JSON.stringify(input));

    return cli(root, ['work-item', mode, ...selectionArgs, '--request', 'request.json']);
  };
}

function verifyHierarchyAndRetry(request: ReturnType<typeof workItemRequests>) {
  const parent = created(request('create', { operation_id: 'parent', type_code: 'PBI', title: 'Delivery' }));

  const child = created(
    request('create', {
      operation_id: 'child',
      type_code: 'TASK',
      title: 'Check release',
      description: 'Verify fixtures',
      provider_refs: { local: 'CHECK-2' },
    }),
  );

  expect(child).toMatchObject({ key: 'VIDA-AGENT-TASK-2', number: 2, revision: 1, parent_id: null });

  const reparent = {
    operation_id: 'link',
    internal_id: child.internal_id,
    expected_revision: 1,
    parent_id: parent.internal_id,
  } satisfies ReparentLocalWorkItemRequest;

  expect(request('reparent', reparent)).toMatchObject({
    exit: 0,
    result: { status: 'applied', item: { parent_id: parent.internal_id, revision: 2, key: child.key } },
  });

  const reclassify = {
    operation_id: 'classify',
    internal_id: child.internal_id,
    expected_revision: 2,
    type_code: 'BUG',
  } satisfies ReclassifyLocalWorkItemRequest;

  const expectedItem = {
    internal_id: child.internal_id,
    key: 'VIDA-AGENT-BUG-2',
    aliases: [child.key],
    number: 2,
    revision: 3,
    parent_id: parent.internal_id,
    description: 'Verify fixtures',
    provider_refs: { local: 'CHECK-2' },
  };

  const expectItem = (response: ReturnType<typeof cli>, status: 'applied' | 'found' | 'already_applied') => {
    expect(response).toMatchObject({ exit: 0, result: { status, item: expectedItem } });
  };

  expectItem(request('reclassify', reclassify), 'applied');
  expectItem(request('resolve', { alias: child.key }), 'found');
  expectItem(request('resume', { operation_id: 'classify' }), 'already_applied');
  expect(request('reclassify', { ...reclassify, operation_id: 'stale', type_code: 'TASK' })).toMatchObject({
    exit: 1,
    result: { status: 'rejected', reason: 'stale work item revision' },
  });

  return expectedItem;
}

test('public help declares the WorkItem command without project state', () => {
  expect(cli(import.meta.dirname, ['work-item', '--help'])).toMatchObject({
    exit: 0,
    result: { status: 'help', command: 'work-item' },
  });
});

test('public WorkItem commands use the initialized product, hierarchy, stable identity and owner retry', () => {
  const runId = process.env.VIDA_BUN_COVERAGE_RUN_ID;

  if (runId && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u.test(runId))
    throw new Error('Coverage run ID is invalid.');
  const prefix = path.join(tmpdir(), 'vida-work-item-cli-');
  const root = runId ? prefix + runId : realpathSync(mkdtempSync(prefix));

  if (runId) mkdirSync(root, { mode: 0o700 });
  let complete = false;

  try {
    initialize(root);
    const storeRoot = path.join(root, 'packages/agent/backlogs');
    const configFile = path.join(root, 'agent-runtime.config.v1.yaml');
    const beforeConfig = readFileSync(configFile);
    const selection = ['--project-root', root, '--repository', 'vida-agent', '--project', 'agent'];

    const request = workItemRequests(root, selection);

    expect(cli(root, ['work-item', 'inspect', ...selection])).toEqual({ exit: 0, result: { status: 'absent' } });
    expect(request('create', { operation_id: 'disabled', type_code: 'FEATURE', title: 'Disabled' })).toMatchObject({
      exit: 1,
      result: { status: 'rejected' },
    });
    expect(existsSync(storeRoot)).toBe(false);
    const expectedItem = verifyHierarchyAndRetry(request);
    const codex = [...selection.slice(0, -1), 'codex'];
    expect(request('resolve', { uuid: expectedItem.internal_id }, codex)).toEqual({
      exit: 1,
      result: { status: 'not_found' },
    });
    expect(cli(root, ['work-item', 'inspect', ...selection, '--project', 'codex'])).toMatchObject({
      exit: 1,
      result: { status: 'blocked', message: 'Duplicate work item option.' },
    });
    expect(cli(root, ['work-item', 'resolve', ...selection, '--request', '../request.json'])).toMatchObject({
      exit: 1,
      result: { status: 'blocked' },
    });
    const finalInspection = cli(root, ['work-item', 'inspect', ...selection]);
    expect(finalInspection).toMatchObject({
      exit: 0,
      result: { status: 'ready', pending_operations: [] },
    });
    const items = finalInspection.result.items;

    if (!Array.isArray(items)) throw new Error('Expected an inspected item inventory.');
    const records: unknown[] = items;
    expect(records.find((item) => isPlainRecord(item) && item.internal_id === expectedItem.internal_id)).toMatchObject(
      expectedItem,
    );
    expect(readFileSync(configFile)).toEqual(beforeConfig);
    expect(existsSync(path.join(root, 'packages/codex/backlogs'))).toBe(false);
    const cleanInit = path.join(root, CONSUMER_CLEAN_INITIALIZATION_PENDING_PATH);
    writeFileSync(cleanInit, 'pending clean initialization witness');
    expect(
      request('create', { operation_id: 'blocked-create', type_code: 'TASK', title: 'Must not publish' }),
    ).toMatchObject({
      exit: 1,
      result: { status: 'blocked', message: 'Clean initialization is pending' },
    });
    expect(readFileSync(cleanInit, 'utf8')).toBe('pending clean initialization witness');
    expect(existsSync(path.join(storeRoot, '.local-work-item-operations/blocked-create.json'))).toBe(false);
    complete = true;
  } finally {
    if (complete) rmSync(root, { recursive: true, force: true });
    else console.error(`Retained WorkItem CLI fixture: ${root}`);
  }
}, 120_000);
