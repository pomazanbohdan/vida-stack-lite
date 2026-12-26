import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import { linkFixtureFile } from '../../tooling/admission-gate-fixture.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spyOn } from 'bun:test';
import { operationMutex } from '../../bin/local-release-artifacts.ts';
import type { CommittedReleaseRecipe, publishReleasePreparation } from '../../bin/release-preparation.ts';
import { releaseJSON } from '../../src/config/local-release-artifacts-boundary.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import {
  closeServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
  reserveServiceOperationLaunch,
} from '../../src/config/service-operation-custody.ts';
import { openCustodyFixture } from './service-custody-fixture.ts';
import { rmSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { structuredJsonValue, type CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';

function ownedRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'vida-release-preparation-v465-'));
}

function writeBytes(root: string, relative: string, bytes: Uint8Array): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

export function readJson(root: string, relative: string): CanonicalJsonValue {
  const value: unknown = JSON.parse(readFileSync(path.join(root, relative), 'utf8'));

  return structuredJsonValue(value);
}

export function makeManifest(version: string) {
  return {
    name: 'vida-agent',
    version,
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    engines: { bun: '1.4.2' },
    packageManager: 'bun@1.4.2',
    private: false,
  };
}

type PreparedRelease = Parameters<typeof publishReleasePreparation>[1];

type PreparationTarget = { path: string; before: string | null; after: string };

type PreparationIntent = {
  schema: 'VidaReleasePreparation/v1';
  prepared: PreparedRelease;
  targets: PreparationTarget[];
};

export const intentPath = '.agent/work/agent-local-release/preparation.json';
export const manifestPath = 'packages/agent/package.json';
export const pendingPath = '.agent/work/agent-local-release/pending.json';
export const byteLimit = 8 * 1024 * 1024;
export const bytes = (value: CanonicalJsonValue) => Buffer.from(releaseJSON(value));
export const previousManifest = () => bytes(makeManifest('0.1.2'));

export const receiptPath = (prepared: PreparedRelease) =>
  operationJournalPath(prepared).replace('release.json', 'preparation.json');

export function workspace() {
  const root = ownedRoot();

  return {
    root,
    read: (file: string) => readFileSync(path.join(root, file)),
    exists: (file: string) => existsSync(path.join(root, file)),
    write: (file: string, data: Uint8Array) => writeBytes(root, file, data),
    [Symbol.dispose]() {
      assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
      rmSync(root, { recursive: true, force: true });
    },
  };
}

export function denyRemote() {
  const throwingFetch = () => {
    throw new Error('Unexpected remote observation');
  };

  return spyOn(globalThis, 'fetch').mockImplementation(Object.assign(throwingFetch, { preconnect: throwingFetch }));
}

export function makePrepared(operationId: string, version: string): PreparedRelease {
  return {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operationId,
    version,
    status: 'awaiting_assurance',
  };
}

export function makeIntent(
  prepared: PreparedRelease,
  beforeManifest: Uint8Array,
  beforeVersion: string,
  disposition?: { decision: string; reason: string } | ReturnType<typeof makeWitness>,
): PreparationIntent {
  const operationRoot = `.agent/work/agent-local-release/${prepared.operation_id}`;
  const priorManifest: unknown = JSON.parse(Buffer.from(beforeManifest).toString('utf8'));
  assert.ok(isRecord(priorManifest));
  const nextManifest = { ...priorManifest, version: prepared.version };
  const stateImage = Buffer.from(releaseJSON(prepared)).toString('base64');

  const targets: PreparationTarget[] = [
    {
      path: manifestPath,
      before: Buffer.from(beforeManifest).toString('base64'),
      after:
        beforeVersion === prepared.version
          ? Buffer.from(beforeManifest).toString('base64')
          : bytes(nextManifest).toString('base64'),
    },
  ];

  if (disposition !== undefined)
    targets.push({
      path: operationRoot + '/disposition.json',
      before: null,
      after: bytes(disposition).toString('base64'),
    });
  targets.push(
    { path: operationJournalPath(prepared), before: null, after: stateImage },
    { path: pendingPath, before: null, after: stateImage },
  );

  return { schema: 'VidaReleasePreparation/v1', prepared, targets };
}

export function writeIntent(root: string, intent: PreparationIntent): Buffer {
  const bytes = Buffer.from(releaseJSON(intent));
  writeBytes(root, intentPath, bytes);

  return bytes;
}

export function targetAt(intent: PreparationIntent, index: number): PreparationTarget {
  const target = intent.targets[index];
  assert.ok(target);

  return target;
}

export function operationJournalPath(prepared: PreparedRelease): string {
  return `.agent/work/agent-local-release/${prepared.operation_id}/release.json`;
}

export function interrupted(root: string, name: string) {
  const prepared = makePrepared(name, '0.1.3');
  const intent = makeIntent(prepared, previousManifest(), '0.1.2');
  const intentBytes = writeIntent(root, intent);
  const manifestAfter = Buffer.from(targetAt(intent, 0).after, 'base64');
  const pendingAfter = Buffer.from(targetAt(intent, 2).after, 'base64');

  writeBytes(root, manifestPath, manifestAfter);
  writeBytes(root, pendingPath, pendingAfter);

  return { prepared, intentBytes, manifestAfter, pendingAfter };
}

export function publication(same: boolean) {
  const prior = makeManifest(same ? '0.1.3' : '0.1.2');
  const prepared = makePrepared(same ? 'preparation-same-version' : 'preparation-publish', '0.1.3');

  const priorBytes = same
    ? Buffer.from(JSON.stringify(prior))
    : Buffer.from(`{
  "name": "vida-agent",
  "version": "0.1.2",
  "bin": { "vida-agent": "./bin/vida-agent.ts" },
  "engines": { "bun": "1.4.2" },
  "packageManager": "bun@1.4.2",
  "private": false
}\n`);

  const next = { ...prior, version: prepared.version };

  return { priorBytes, prepared, next, prior };
}

export function scenario(root: string, count: 3 | 4, index: number, drift: boolean) {
  const disposition = count === 4 ? { decision: 'defer', reason: 'prepared disposition image' } : null;
  const prepared = makePrepared('preparation-v473-' + (drift ? 'drift-' : '') + count + '-' + index, '0.1.3');
  const priorBytes = previousManifest();
  const intent = makeIntent(prepared, priorBytes, '0.1.2', disposition ?? undefined);
  const unrelatedPath = 'unrelated/keep.bin';
  const unrelatedBytes = Buffer.from(drift ? [32, 0, 91, 255] : [0, 17, 128, 255]);
  writeBytes(root, manifestPath, priorBytes);
  writeBytes(root, unrelatedPath, unrelatedBytes);
  const intentBytes = writeIntent(root, intent);

  return { intent, prepared, disposition, unrelatedPath, unrelatedBytes, intentBytes };
}

export function startedBaseline(root: string, started: 'pending' | 'journal') {
  const predecessor = makePrepared(`published-started-${started}`, '0.1.2');
  const manifest = Buffer.from(releaseJSON(makeManifest(predecessor.version)));
  const pending = Buffer.from(releaseJSON({ ...predecessor, install_started: started === 'pending' }));
  const journal = Buffer.from(releaseJSON({ ...predecessor, install_started: started === 'journal' }));
  const receiptPath = `.agent/work/agent-local-release/${predecessor.operation_id}/preparation.json`;
  const receipt = Buffer.from(releaseJSON(makeIntent(predecessor, manifest, predecessor.version)));
  const pin = Buffer.from('1.4.2\n');

  const files = new Map([
    [manifestPath, manifest],
    ['packages/agent/.bun-version', pin],
    [pendingPath, pending],
    [operationJournalPath(predecessor), journal],
    [receiptPath, receipt],
  ]);

  for (const [relative, bytes] of files) writeBytes(root, relative, bytes);

  return { predecessor, files };
}

export function committedSourcePathFor(operationId: string): string {
  return `.agent/work/agent-local-release/${operationId}/committed-source.json`;
}

export function makeCommittedRecipe(
  prepared: PreparedRelease,
  predecessor: PreparedRelease,
  commit: string,
): CommittedReleaseRecipe {
  const beforeValue = makeManifest(predecessor.version);

  return {
    schema: 'VidaCommittedReleaseSource/v1',
    operation_id: prepared.operation_id,
    predecessor_operation_id: predecessor.operation_id,
    commit,
    version: prepared.version,
    manifest_path: manifestPath,
    manifest_before: Buffer.from(releaseJSON(beforeValue)).toString('base64'),
    manifest_after: Buffer.from(releaseJSON({ ...beforeValue, version: prepared.version })).toString('base64'),
    expected_source_binding: 'a'.repeat(64),
  };
}

function makeWitness(predecessor: PreparedRelease, pendingBytes: Buffer, journalBytes: Buffer) {
  const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

  return {
    schema: 'VidaPublishedVersionBaseline/v1',
    role: 'baseline-only',
    operation_id: predecessor.operation_id,
    version: predecessor.version,
    tag_sha: 'a'.repeat(40),
    release_id: 1,
    claim_digest: 'b'.repeat(64),
    assets_digest: 'c'.repeat(64),
    historical_source_binding: 'd'.repeat(64),
    current_source_binding: 'e'.repeat(64),
    pending_digest: digest(pendingBytes),
    journal_digest: digest(journalBytes),
    requests: [
      { request_id: 'one', digest: 'f'.repeat(64) },
      { request_id: 'two', digest: '0'.repeat(64) },
    ],
  };
}

export function makeCommittedIntent(
  prepared: PreparedRelease,
  predecessorBytes: Buffer,
  witness: ReturnType<typeof makeWitness>,
  recipe: CommittedReleaseRecipe,
): PreparationIntent {
  const operationRoot = `.agent/work/agent-local-release/${prepared.operation_id}`;
  const stateImage = Buffer.from(releaseJSON(prepared)).toString('base64');

  return {
    schema: 'VidaReleasePreparation/v1',
    prepared,
    targets: [
      {
        path: committedSourcePathFor(prepared.operation_id),
        before: null,
        after: Buffer.from(releaseJSON(recipe)).toString('base64'),
      },
      {
        path: `${operationRoot}/disposition.json`,
        before: null,
        after: Buffer.from(releaseJSON(witness)).toString('base64'),
      },
      { path: `${operationRoot}/release.json`, before: null, after: stateImage },
      { path: pendingPath, before: Buffer.from(predecessorBytes).toString('base64'), after: stateImage },
    ],
  };
}

export function baseline(root: string, operation = 'published-predecessor') {
  const predecessor = makePrepared(operation, '0.1.2');
  const oldBytes = bytes(predecessor);
  writeBytes(root, pendingPath, oldBytes);
  writeBytes(root, operationJournalPath(predecessor), oldBytes);
  const witness = makeWitness(predecessor, oldBytes, oldBytes);

  return { predecessor, oldBytes, witness };
}

export function pinManifest(root: string) {
  const prior = previousManifest();
  writeBytes(root, manifestPath, prior);
  writeBytes(root, 'packages/agent/.bun-version', Buffer.from('1.4.2\n'));

  return prior;
}

export function revision(
  root: string,
  original: PreparedRelease,
  recipe: CommittedReleaseRecipe,
  witness: ReturnType<typeof makeWitness>,
) {
  const revised = makePrepared('corrected-successor', original.version);
  const originalPointer = readFileSync(path.join(root, pendingPath));
  const receiptPath = `.agent/work/agent-local-release/${original.operation_id}/preparation.json`;
  const receipt = readFileSync(path.join(root, receiptPath));

  const newRecipe = {
    ...recipe,
    operation_id: revised.operation_id,
    commit: 'c'.repeat(40),
    manifest_before: recipe.manifest_after,
    expected_source_binding: '2'.repeat(64),
  };

  const superseding = {
    ...witness,
    current_source_binding: newRecipe.expected_source_binding,
    superseded_preparation_digest: createHash('sha256').update(receipt).digest('hex'),
  };

  const intent = makeCommittedIntent(revised, originalPointer, superseding, newRecipe);
  const intentBytes = Buffer.from(releaseJSON(intent));
  writeBytes(root, intentPath, intentBytes);
  const alreadyWritten = Buffer.from(releaseJSON(newRecipe));
  const revisedRecipePath = committedSourcePathFor(revised.operation_id);
  writeBytes(root, revisedRecipePath, alreadyWritten);

  return { receiptPath, receipt, originalPointer, revised, newRecipe, intentBytes, alreadyWritten, revisedRecipePath };
}

export function invalidRecipes(successor: PreparedRelease, predecessor: PreparedRelease) {
  const base = makeCommittedRecipe(successor, predecessor, 'c'.repeat(40));
  const beforeValue = makeManifest('0.1.2');

  return [
    { ...base, manifest_after: bytes({ ...beforeValue, version: '0.1.3', extra: true }).toString('base64') },
    { ...base, commit: 'not-a-sha' },
    { ...base, manifest_before: bytes({ ...beforeValue, version: '0.1.3' }).toString('base64') },
  ];
}

export function busyReservation() {
  const { root, database, workspaceId } = openCustodyFixture('release-worker-reservation-');
  const operation = 'busy-worker';

  const reserve = () =>
    reserveServiceOperationLaunch(database, workspaceId, 'release-worker', operation, 'b'.repeat(64), 'e'.repeat(64));

  const readReservation = () => readServiceOperationCustodyForOperation(database, workspaceId, operation);

  let held: ReturnType<typeof operationMutex>;

  const hold = () => {
    held = operationMutex(root, operation);
    assert.ok(held);
  };

  let attempts = 0;

  const admit = () => {
    attempts += 1;
    const lock = operationMutex(root, operation);

    if (!lock) {
      held?.close();

      return Promise.reject(Object.assign(new Error('busy'), { errcode: 5 }));
    }

    lock.close();

    return Promise.resolve();
  };

  return {
    reserve,
    readReservation,
    root,
    hold,
    admit,
    attempts: () => attempts,
    [Symbol.dispose]() {
      closeServiceOperationDatabase(database);
    },
  };
}

export function replaceDuringRead(root: string, changedIntent: Buffer) {
  const originalRead = releaseBoundary.readReleaseBytes;
  let changed = false;

  const intentRead = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
    const bytes = originalRead(...args);

    if (!changed && args[0] === root && args[1] === intentPath) {
      changed = true;
      writeBytes(root, intentPath, changedIntent);
    }

    return bytes;
  });

  return {
    changed: () => changed,
    [Symbol.dispose]() {
      intentRead.mockRestore();
    },
  };
}

export function linkedManifest(root: string) {
  const target = path.join(root, 'manifest-target.json');
  writeFileSync(target, previousManifest());
  mkdirSync(path.dirname(path.join(root, manifestPath)), { recursive: true });
  linkFixtureFile(path.join(root, manifestPath), target);

  return target;
}

export function failingAdmission(failure: Error) {
  const probe = {
    attempts: 0,
    starts: 0,
    admit: () => {
      probe.attempts++;

      return Promise.reject(failure);
    },
    start: () => {
      probe.starts++;

      return Promise.resolve();
    },
  };

  return probe;
}
