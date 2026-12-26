import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Database } from 'bun:sqlite';
import { prepareRelease, prepareIndependentSuccessor } from '../../../../tooling/agent/release-local.ts';
import { recordCIDeliveryRequest } from '../../../../tooling/agent/release-ci-evidence.ts';
import { resumeReleasePreparation } from '../../bin/release-preparation.ts';
import { withReleaseAdmission } from '../../bin/local-release-artifacts.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';

import { seedPackage, writeFixture, json } from './version-policy-fixtures.ts';

async function firstRelease(root: string) {
  const old = await prepareRelease(root);
  assert.ok(old);

  return old;
}

function retain(root: string, operation: string) {
  const dir = path.join(root, '.agent/work/agent-local-release', operation);
  const read = () => ['release.json', 'preparation.json'].map((file) => readFileSync(path.join(dir, file)));
  const bytes = read();

  return () => assert.deepEqual(read(), bytes);
}

export async function checkRetention(root: string) {
  const old = await firstRelease(root);
  const checkOld = retain(root, old.operation_id);
  const next = await prepareIndependentSuccessor(root, old.operation_id);
  assert.ok(next);
  assert.notEqual(next.operation_id, old.operation_id);
  assert.equal(next.version, '0.1.5');
  checkOld();
  assert.deepEqual(await prepareRelease(root), next);
  const manifest: unknown = JSON.parse(readFileSync(path.join(root, 'packages/agent/package.json'), 'utf8'));
  assert.ok(isRecord(manifest));
  assert.equal(manifest.version, '0.1.5');
  await assert.rejects(prepareIndependentSuccessor(root, old.operation_id));
  const checkNext = retain(root, next.operation_id);
  const third = await prepareIndependentSuccessor(root, next.operation_id);
  assert.ok(third);
  assert.notEqual(third.operation_id, next.operation_id);
  assert.notEqual(third.operation_id, old.operation_id);
  assert.equal(third.version, '0.1.5');

  checkOld();
  checkNext();
}

export async function checkRequests(root: string) {
  for (const file of [
    'package.json',
    'agent-runtime.config.v1.yaml',
    'AGENT.sidecar.md',
    'packages/codex/fixture.ts',
    'tests/agent/fixture.ts',
    'tooling/agent/fixture.ts',
    '.githooks/fixture.ts',
    '.github/workflows/agent-native-delivery.yml',
  ])
    writeFixture(root, file, Buffer.from('original\n'));
  const context = { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] };
  const requests: Array<{ request_id: string; operation_id: string; source_binding: string }> = [];
  const captured: Array<{ file: string; bytes: Buffer }> = [];
  let operation = await prepareRelease(root);
  assert.ok(operation);

  for (let i = 0; i < 3; i++) {
    for (const target of ['bun-linux-x64', 'bun-windows-x64']) {
      const request = recordCIDeliveryRequest({ root, operation: operation.operation_id, context, target });
      requests.push(request);

      const file = path.join(
        root,
        `.agent/work/agent-local-release/${operation.operation_id}/ci/${request.request_id}/request.json`,
      );

      captured.push({ file, bytes: readFileSync(file) });
    }

    if (i < 2) {
      writeFixture(root, 'packages/codex/fixture.ts', Buffer.from(`revision ${i}\n`));
      const next = await prepareIndependentSuccessor(root, operation.operation_id);
      assert.ok(next);
      operation = next;
    }
  }

  assert.equal(new Set(requests.map((request) => request.request_id)).size, 6);
  assert.equal(new Set(requests.map((request) => request.operation_id)).size, 3);
  assert.equal(new Set(requests.map((request) => request.source_binding)).size, 3);

  for (const { file, bytes } of captured) assert.deepEqual(readFileSync(file), bytes);
}

export async function checkResume(root: string) {
  const old = await firstRelease(root);
  const oldBase = `.agent/work/agent-local-release/${old.operation_id}`;
  const requestPath = `${oldBase}/ci/retained/request.json`;
  writeFixture(root, requestPath, { prior: 'unknown' });
  const pendingPath = '.agent/work/agent-local-release/pending.json';
  const oldJournal = readFileSync(path.join(root, oldBase, 'release.json'));
  const oldRequest = readFileSync(path.join(root, requestPath));
  const next = await prepareIndependentSuccessor(root, old.operation_id);
  assert.ok(next);
  const nextBase = `.agent/work/agent-local-release/${next.operation_id}`;
  renameSync(
    path.join(root, nextBase, 'preparation.json'),
    path.join(root, '.agent/work/agent-local-release/preparation.json'),
  );
  writeFixture(root, pendingPath, oldJournal);
  rmSync(path.join(root, nextBase, 'release.json'));
  assert.deepEqual(await withReleaseAdmission(root, () => resumeReleasePreparation(root), true), next);
  assert.deepEqual(readFileSync(path.join(root, oldBase, 'release.json')), oldJournal);
  assert.deepEqual(readFileSync(path.join(root, requestPath)), oldRequest);
  assert.deepEqual(JSON.parse(readFileSync(path.join(root, pendingPath), 'utf8')), next);
}

export async function checkRefusals() {
  for (const scenario of ['missing-receipt', 'changed-journal', 'foreign', 'active', 'successful', 'initialized']) {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-independent-successor-deny-'));
    let lock: Database | undefined;

    try {
      seedPackage(root);
      const old = await firstRelease(root);
      const base = `.agent/work/agent-local-release/${old.operation_id}`;

      if (scenario === 'missing-receipt') rmSync(path.join(root, base, 'preparation.json'));

      if (scenario === 'changed-journal')
        writeFixture(root, `${base}/release.json`, {
          ...old,
          status: 'running',
          pid: 123,
        });

      if (scenario === 'initialized') writeFixture(root, '.vida/project.yaml', Buffer.from('initialized\n'));

      if (scenario === 'successful') writeFixture(root, '.agent/work/agent-local-release/successful.json', old);

      if (scenario === 'active') {
        lock = new Database(path.join(root, base, 'worker.sqlite'));
        lock.exec('BEGIN IMMEDIATE');
      }

      const pendingPath = path.join(root, '.agent/work/agent-local-release/pending.json');
      const journalPath = path.join(root, base, 'release.json');
      const pendingBytes = readFileSync(pendingPath);
      const journalBytes = readFileSync(journalPath);
      await assert.rejects(
        prepareIndependentSuccessor(root, scenario === 'foreign' ? 'foreign-operation' : old.operation_id),
      );
      assert.deepEqual(readFileSync(pendingPath), pendingBytes);
      assert.deepEqual(readFileSync(journalPath), journalBytes);
    } finally {
      lock?.close();
      rmSync(root, { recursive: true, force: true });
    }
  }
}

export async function checkChain(scenario: string, reason: RegExp) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-independent-chain-deny-'));

  try {
    seedPackage(root);
    const old = await firstRelease(root);
    const next = await prepareIndependentSuccessor(root, old.operation_id);
    assert.ok(next);
    const base = '.agent/work/agent-local-release';
    const receiptPath = path.join(root, base, next.operation_id, 'preparation.json');
    const receipt: unknown = JSON.parse(readFileSync(receiptPath, 'utf8'));

    const previous =
      scenario === 'cycle'
        ? next
        : scenario === 'foreign'
          ? { ...old, operation_id: 'foreign-operation' }
          : scenario === 'version'
            ? { ...old, version: '0.1.6' }
            : old;

    if (['cycle', 'foreign', 'version'].includes(scenario)) {
      assert.ok(isRecord(receipt));
      assert.ok(Array.isArray(receipt.targets));
      const target: unknown = receipt.targets.at(-1);
      assert.ok(isRecord(target));
      target.before = Buffer.from(json(previous)).toString('base64');
      writeFileSync(receiptPath, json(receipt));
    }

    if (scenario === 'missing') rmSync(path.join(root, base, old.operation_id, 'preparation.json'));

    if (scenario === 'journal')
      writeFixture(root, `${base}/${old.operation_id}/release.json`, { ...old, status: 'running' });
    const pendingPath = path.join(root, base, 'pending.json');
    const beforePending = readFileSync(pendingPath);
    const beforeReceipt = readFileSync(receiptPath);
    const beforeNames = readdirSync(path.join(root, base)).sort();
    await assert.rejects(prepareIndependentSuccessor(root, next.operation_id), reason);
    assert.deepEqual(readFileSync(pendingPath), beforePending);
    assert.deepEqual(readFileSync(receiptPath), beforeReceipt);
    assert.deepEqual(readdirSync(path.join(root, base)).sort(), beforeNames);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
