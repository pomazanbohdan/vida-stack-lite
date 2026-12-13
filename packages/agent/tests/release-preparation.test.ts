import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spyOn, test } from 'bun:test';
import * as releaseArtifacts from '../bin/local-release-artifacts.ts';
import {
  type CommittedReleaseRecipe,
  prepareCommittedSourceSuccessor,
  publishCommittedReleasePreparation,
  publishReleasePreparation,
  readCommittedReleaseRecipe,
  readReleasePreparation,
  resumeReleasePreparation,
  runReleasePreparation,
} from '../bin/release-preparation.ts';
import { releaseJSON, withReleaseAdmission } from '../bin/local-release-artifacts.ts';
import {
  prepareReleaseAfterPublication,
  runAfterReleaseWorkerAdmission,
} from '../../../tooling/agent/release-local.ts';
import {
  closeServiceOperationDatabase,
  readServiceOperationCustodyForOperation,
  reserveServiceOperationLaunch,
} from '../src/config/service-operation-custody.ts';
import { openCustodyFixture } from './helpers/service-custody-fixture.ts';
import { structuredJsonValue, type CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';

type PreparedRelease = Parameters<typeof publishReleasePreparation>[1];

type PreparationTarget = { path: string; before: string | null; after: string };

type PreparationIntent = {
  schema: 'VidaReleasePreparation/v1';
  prepared: PreparedRelease;
  targets: PreparationTarget[];
};

const intentPath = '.agent/work/agent-local-release/preparation.json';
const manifestPath = 'packages/agent/package.json';
const pendingPath = '.agent/work/agent-local-release/pending.json';
const byteLimit = 8 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ownedRoot(): string {
  return mkdtempSync(path.join(tmpdir(), 'vida-release-preparation-v465-'));
}

function writeBytes(root: string, relative: string, bytes: Uint8Array): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

function readJson(root: string, relative: string): CanonicalJsonValue {
  const value: unknown = JSON.parse(readFileSync(path.join(root, relative), 'utf8'));

  return structuredJsonValue(value);
}

function makePrepared(operationId: string, version: string): PreparedRelease {
  return {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operationId,
    version,
    status: 'awaiting_assurance',
  };
}

function makeManifest(version: string): Record<string, unknown> {
  return {
    name: 'vida-agent',
    version,
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    engines: { bun: '1.4.2' },
    packageManager: 'bun@1.4.2',
    private: false,
  };
}

function makeIntent(prepared: PreparedRelease, beforeManifest: Uint8Array, beforeVersion: string): PreparationIntent {
  const operationRoot = `.agent/work/agent-local-release/${prepared.operation_id}`;
  const priorManifest: unknown = JSON.parse(Buffer.from(beforeManifest).toString('utf8'));
  assert.ok(isRecord(priorManifest));
  const nextManifest = { ...priorManifest, version: prepared.version };
  const stateImage = Buffer.from(releaseJSON(prepared)).toString('base64');

  return {
    schema: 'VidaReleasePreparation/v1',
    prepared,
    targets: [
      {
        path: manifestPath,
        before: Buffer.from(beforeManifest).toString('base64'),
        after:
          beforeVersion === prepared.version
            ? Buffer.from(beforeManifest).toString('base64')
            : Buffer.from(releaseJSON(nextManifest)).toString('base64'),
      },
      { path: `${operationRoot}/release.json`, before: null, after: stateImage },
      { path: pendingPath, before: null, after: stateImage },
    ],
  };
}

function writeIntent(root: string, intent: PreparationIntent): Buffer {
  const bytes = Buffer.from(releaseJSON(intent));
  writeBytes(root, intentPath, bytes);

  return bytes;
}

function targetAt(intent: PreparationIntent, index: number): PreparationTarget {
  const target = intent.targets[index];
  assert.ok(target);

  return target;
}

function operationJournalPath(prepared: PreparedRelease): string {
  return `.agent/work/agent-local-release/${prepared.operation_id}/release.json`;
}

test('release admission recognizes only structured SQLite busy codes', () => {
  for (const error of [{ errcode: 5 }, { code: 'SQLITE_BUSY' }]) assert.ok(releaseArtifacts.isSqliteBusy(error));

  for (const error of [null, 'SQLITE_BUSY', new Error('SQLITE_BUSY'), { errcode: '5' }, { code: 'SQLITE_LOCKED' }])
    assert.equal(releaseArtifacts.isSqliteBusy(error), false);
});

test('a busy release mutex admits one worker after unlock and never retries a worker failure', async () => {
  const { root, database, workspaceId } = openCustodyFixture('release-worker-reservation-');
  const operation = 'busy-worker';

  const reserve = () =>
    reserveServiceOperationLaunch(database, workspaceId, 'release-worker', operation, 'b'.repeat(64), 'e'.repeat(64));

  const readReservation = () => readServiceOperationCustodyForOperation(database, workspaceId, operation);

  try {
    reserve();
    const before = readReservation();
    assert.equal(before?.phase, 'launching');
    const held = releaseArtifacts.operationMutex(root, operation);
    assert.ok(held);
    let attempts = 0;
    let starts = 0;
    const failure = Object.assign(new Error('worker outcome unknown'), { code: 'SQLITE_BUSY' });

    const admit = () => {
      attempts += 1;
      const lock = releaseArtifacts.operationMutex(root, operation);

      if (!lock) {
        held.close();

        return Promise.reject(Object.assign(new Error('busy'), { errcode: 5 }));
      }

      lock.close();

      return Promise.resolve();
    };

    await assert.rejects(
      runAfterReleaseWorkerAdmission(admit, () => {
        starts += 1;

        return Promise.reject(failure);
      }),
      (error: unknown) => error === failure,
    );
    assert.equal(attempts, 2);
    assert.equal(starts, 1);
    assert.throws(reserve, /no exact prepared image/);
    assert.deepEqual(readReservation(), before);
  } finally {
    closeServiceOperationDatabase(database);
  }

  rmSync(root, { recursive: true });
});

test('release admission stops at eight busy attempts and propagates unrelated errors immediately', async () => {
  for (const busy of [true, false]) {
    let attempts = 0;
    let starts = 0;
    const failure = Object.assign(new Error('SQLITE_BUSY'), { code: busy ? 'SQLITE_BUSY' : 'SQLITE_IOERR' });
    await assert.rejects(
      runAfterReleaseWorkerAdmission(
        () => {
          attempts += 1;

          return Promise.reject(failure);
        },
        () => {
          starts += 1;

          return Promise.resolve();
        },
      ),
      (error: unknown) =>
        busy
          ? error instanceof Error &&
            error.cause === failure &&
            error.message.includes('preserve its one-shot reservation')
          : error === failure,
    );
    assert.equal(attempts, busy ? 8 : 1);
    assert.equal(starts, 0);
  }
});

test('version-only publication records ordered intent images and the exact pending pointer', async () => {
  const root = ownedRoot();

  try {
    const prior = makeManifest('0.1.2');
    const next = { ...prior, version: '0.1.3' };

    const priorBytes = Buffer.from(`{
  "name": "vida-agent",
  "version": "0.1.2",
  "bin": { "vida-agent": "./bin/vida-agent.ts" },
  "engines": { "bun": "1.4.2" },
  "packageManager": "bun@1.4.2",
  "private": false
}\n`);

    writeBytes(root, manifestPath, priorBytes);
    const prepared = makePrepared('preparation-publish', '0.1.3');

    assert.deepEqual(
      await withReleaseAdmission(root, () => publishReleasePreparation(root, prepared, next, null)),
      prepared,
    );

    const publishedManifest = readFileSync(path.join(root, manifestPath));
    assert.deepEqual(publishedManifest, Buffer.from(releaseJSON(next)));
    const publishedValue: unknown = JSON.parse(publishedManifest.toString('utf8'));
    assert.ok(isRecord(publishedValue));
    assert.deepEqual(publishedValue, { ...prior, version: prepared.version });
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), Buffer.from(releaseJSON(prepared)));

    const receipt = readJson(root, `.agent/work/agent-local-release/${prepared.operation_id}/preparation.json`);
    assert.ok(isRecord(receipt));
    assert.ok(Array.isArray(receipt.targets));
    const targets = receipt.targets;
    assert.equal(targets.length, 3);
    const manifestTarget: unknown = targets[0];
    const releaseTarget: unknown = targets[1];
    const pendingTarget: unknown = targets[2];
    assert.ok(isRecord(manifestTarget));
    assert.ok(isRecord(releaseTarget));
    assert.ok(isRecord(pendingTarget));
    assert.equal(manifestTarget.path, manifestPath);
    assert.equal(releaseTarget.path, operationJournalPath(prepared));
    assert.equal(pendingTarget.path, pendingPath);
    assert.equal(manifestTarget.before, priorBytes.toString('base64'));
    assert.equal(manifestTarget.after, publishedManifest.toString('base64'));
    assert.equal(releaseTarget.after, pendingTarget.after);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('four-target publication binds disposition bytes and rejects changed readback', async () => {
  const root = ownedRoot();

  try {
    const prior = makeManifest('0.1.2');
    writeBytes(root, manifestPath, Buffer.from(releaseJSON(prior)));
    const prepared = makePrepared('preparation-publish-disposition', '0.1.3');
    const disposition = { decision: 'defer', reason: 'published disposition' };
    const dispositionPath = `.agent/work/agent-local-release/${prepared.operation_id}/disposition.json`;
    const operationReceipt = `.agent/work/agent-local-release/${prepared.operation_id}/preparation.json`;

    assert.deepEqual(
      await withReleaseAdmission(root, () =>
        publishReleasePreparation(root, prepared, { ...prior, version: prepared.version }, disposition),
      ),
      prepared,
    );
    const receiptBytes = readFileSync(path.join(root, operationReceipt));
    const receipt = readJson(root, operationReceipt);
    assert.ok(isRecord(receipt));
    assert.ok(Array.isArray(receipt.targets));
    assert.deepEqual(
      receipt.targets.map((target: unknown) => {
        assert.ok(isRecord(target));

        return target.path;
      }),
      [manifestPath, dispositionPath, operationJournalPath(prepared), pendingPath],
    );
    assert.deepEqual(readFileSync(path.join(root, dispositionPath)), Buffer.from(releaseJSON(disposition)));
    assert.deepEqual(readReleasePreparation(root, prepared), { priorVersion: '0.1.2', disposition });

    const changedBytes = Buffer.from(releaseJSON({ ...disposition, reason: 'changed externally' }));
    writeBytes(root, dispositionPath, changedBytes);
    assert.throws(() => readReleasePreparation(root, prepared), /preparation disposition receipt changed/);
    assert.deepEqual(readFileSync(path.join(root, dispositionPath)), changedBytes);
    assert.deepEqual(readFileSync(path.join(root, operationReceipt)), receiptBytes);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), Buffer.from(releaseJSON(prepared)));
    assert.equal(existsSync(path.join(root, intentPath)), false);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('same-version preparation preserves the exact manifest bytes in both images', async () => {
  const root = ownedRoot();

  try {
    const manifestValue = makeManifest('0.1.3');
    const manifestBytes = Buffer.from(JSON.stringify(manifestValue));
    writeBytes(root, manifestPath, manifestBytes);
    const prepared = makePrepared('preparation-same-version', '0.1.3');

    assert.deepEqual(
      await withReleaseAdmission(root, () => publishReleasePreparation(root, prepared, manifestValue, null)),
      prepared,
    );
    assert.deepEqual(readFileSync(path.join(root, manifestPath)), manifestBytes);

    const receipt = readJson(root, `.agent/work/agent-local-release/${prepared.operation_id}/preparation.json`);
    assert.ok(isRecord(receipt));
    assert.ok(Array.isArray(receipt.targets));
    const manifestTarget: unknown = receipt.targets[0];
    assert.ok(isRecord(manifestTarget));
    assert.equal(manifestTarget.before, manifestBytes.toString('base64'));
    assert.equal(manifestTarget.after, manifestBytes.toString('base64'));
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('resume completes a mixed exact before/after image set and binds the retained receipt identity', () => {
  const root = ownedRoot();

  try {
    const prior = makeManifest('0.1.2');
    const priorBytes = Buffer.from(releaseJSON(prior));
    const prepared = makePrepared('preparation-interrupted', '0.1.3');
    const intent = makeIntent(prepared, priorBytes, '0.1.2');
    const intentBytes = writeIntent(root, intent);
    const manifestAfter = Buffer.from(targetAt(intent, 0).after, 'base64');
    const pendingAfter = Buffer.from(targetAt(intent, 2).after, 'base64');

    writeBytes(root, manifestPath, manifestAfter);
    writeBytes(root, pendingPath, pendingAfter);

    assert.deepEqual(resumeReleasePreparation(root), prepared);
    assert.deepEqual(readFileSync(path.join(root, manifestPath)), manifestAfter);
    assert.deepEqual(readFileSync(path.join(root, operationJournalPath(prepared))), pendingAfter);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), pendingAfter);
    assert.equal(existsSync(path.join(root, intentPath)), false);
    assert.deepEqual(
      readFileSync(path.join(root, `.agent/work/agent-local-release/${prepared.operation_id}/preparation.json`)),
      intentBytes,
    );
    assert.deepEqual(readReleasePreparation(root, prepared), { priorVersion: '0.1.2', disposition: null });
    assert.throws(
      () => readReleasePreparation(root, { operation_id: prepared.operation_id, version: '0.1.4' }),
      /preparation receipt differs from pending release/,
    );
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('third-state drift is rejected before writes and the original intent remains byte-identical', () => {
  const root = ownedRoot();

  try {
    const priorBytes = Buffer.from(releaseJSON(makeManifest('0.1.2')));
    const prepared = makePrepared('preparation-drift', '0.1.3');
    const intent = makeIntent(prepared, priorBytes, '0.1.2');
    writeBytes(root, manifestPath, priorBytes);
    const intentBytes = writeIntent(root, intent);
    const driftBytes = Buffer.from(releaseJSON({ operation_id: 'outside-edit', version: '0.1.3' }));
    writeBytes(root, pendingPath, driftBytes);

    assert.throws(() => resumeReleasePreparation(root), /preparation target changed/);

    assert.deepEqual(readFileSync(path.join(root, intentPath)), intentBytes);
    assert.deepEqual(readFileSync(path.join(root, manifestPath)), priorBytes);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), driftBytes);
    assert.equal(existsSync(path.join(root, operationJournalPath(prepared))), false);
    assert.equal(existsSync(path.join(root, `.tmp/releases/${prepared.operation_id}`)), false);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('malformed paths and noncanonical base64 are rejected without changing fixture bytes', () => {
  const root = ownedRoot();

  try {
    const priorBytes = Buffer.from(releaseJSON(makeManifest('0.1.2')));
    const prepared = makePrepared('preparation-malformed', '0.1.3');
    const intent = makeIntent(prepared, priorBytes, '0.1.2');

    const malformedPath = {
      ...intent,
      targets: [{ ...targetAt(intent, 0), path: '../../outside/package.json' }, ...intent.targets.slice(1)],
    };

    const malformedPathBytes = writeIntent(root, malformedPath);

    assert.throws(() => resumeReleasePreparation(root), /target path or shape differs/);
    assert.deepEqual(readFileSync(path.join(root, intentPath)), malformedPathBytes);
    assert.equal(existsSync(path.join(root, operationJournalPath(prepared))), false);

    const malformedImage = {
      ...intent,
      targets: [{ ...targetAt(intent, 0), after: 'YQ' }, ...intent.targets.slice(1)],
    };

    const malformedImageBytes = writeIntent(root, malformedImage);
    assert.throws(() => resumeReleasePreparation(root), /preparation image encoding differs/);
    assert.deepEqual(readFileSync(path.join(root, intentPath)), malformedImageBytes);
    assert.equal(existsSync(path.join(root, operationJournalPath(prepared))), false);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('oversized persisted intent is refused before any prepared target is published', () => {
  const root = ownedRoot();

  try {
    const priorBytes = Buffer.from(releaseJSON(makeManifest('0.1.2')));
    const prepared = makePrepared('preparation-oversized', '0.1.3');
    writeBytes(root, manifestPath, priorBytes);
    const oversized = Buffer.alloc(byteLimit + 1, 0x20);
    writeBytes(root, intentPath, oversized);

    assert.throws(() => resumeReleasePreparation(root), /release file unsafe or oversized/);

    assert.deepEqual(readFileSync(path.join(root, intentPath)), oversized);
    assert.deepEqual(readFileSync(path.join(root, manifestPath)), priorBytes);
    assert.equal(existsSync(path.join(root, operationJournalPath(prepared))), false);
    assert.equal(existsSync(path.join(root, pendingPath)), false);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('oversized manifest beforeimages fail before the intent is published', () => {
  const root = ownedRoot();

  try {
    const oversizedManifest = Buffer.alloc(byteLimit + 1, 0x20);
    writeBytes(root, manifestPath, oversizedManifest);
    const prepared = makePrepared('preparation-oversized-manifest', '0.1.3');

    assert.throws(
      () => publishReleasePreparation(root, prepared, makeManifest('0.1.3'), null),
      /release file unsafe or oversized/,
    );

    assert.deepEqual(readFileSync(path.join(root, manifestPath)), oversizedManifest);
    assert.equal(existsSync(path.join(root, intentPath)), false);
    assert.equal(existsSync(path.join(root, pendingPath)), false);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('linked manifest paths fail closed before publishing an intent', () => {
  const root = ownedRoot();

  try {
    const target = path.join(root, 'manifest-target.json');
    writeFileSync(target, releaseJSON(makeManifest('0.1.2')));
    mkdirSync(path.dirname(path.join(root, manifestPath)), { recursive: true });
    symlinkSync(target, path.join(root, manifestPath));
    const prepared = makePrepared('preparation-linked-manifest', '0.1.3');

    assert.throws(
      () => publishReleasePreparation(root, prepared, makeManifest('0.1.3'), null),
      /linked or non-regular path/,
    );

    assert.equal(existsSync(path.join(root, intentPath)), false);
    assert.equal(existsSync(path.join(root, pendingPath)), false);
    assert.deepEqual(readFileSync(target), Buffer.from(releaseJSON(makeManifest('0.1.2'))));
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('public CLI resumes exact pending state, retains intent on route errors, and rejects non-resume modes', async () => {
  const root = ownedRoot();

  try {
    const priorBytes = Buffer.from(releaseJSON(makeManifest('0.1.2')));
    const prepared = makePrepared('preparation-cli', '0.1.3');
    const intent = makeIntent(prepared, priorBytes, '0.1.2');
    const intentBytes = writeIntent(root, intent);
    writeBytes(root, manifestPath, Buffer.from(targetAt(intent, 0).after, 'base64'));
    writeBytes(root, pendingPath, Buffer.from(targetAt(intent, 2).after, 'base64'));
    const args = ['--kind', 'release-preparation', '--mode', 'resume', '--project-root', root];

    assert.throws(
      () => runReleasePreparation(['--kind', 'release-preparation', '--mode', 'apply', '--project-root', root]),
      /release preparation options differ from declaration/,
    );
    assert.deepEqual(readFileSync(path.join(root, intentPath)), intentBytes);
    assert.deepEqual(await runReleasePreparation(args), prepared);
    assert.deepEqual(
      readFileSync(path.join(root, operationJournalPath(prepared))),
      Buffer.from(targetAt(intent, 2).after, 'base64'),
    );
    assert.deepEqual(await runReleasePreparation(args), { status: 'settled' });
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

// These isolated Source fixtures cover the release-preparation image protocol and public CLI route.
// They do not qualify power-loss durability, native platform locking, worker effects, or installed Runtime behavior.

function makeDispositionIntent(
  prepared: PreparedRelease,
  beforeManifest: Uint8Array,
  beforeVersion: string,
  disposition: unknown,
): PreparationIntent {
  const base = makeIntent(prepared, beforeManifest, beforeVersion);
  const operationRoot = `.agent/work/agent-local-release/${prepared.operation_id}`;

  const dispositionTarget: PreparationTarget = {
    path: `${operationRoot}/disposition.json`,
    before: null,
    after: Buffer.from(releaseJSON(disposition)).toString('base64'),
  };

  const journal = targetAt(base, 1);
  const pending = targetAt(base, 2);

  return {
    schema: 'VidaReleasePreparation/v1',
    prepared,
    targets: [targetAt(base, 0), dispositionTarget, journal, pending],
  };
}

function assertTargetImage(root: string, target: PreparationTarget, expected: string | null): void {
  const file = path.join(root, target.path);

  if (expected === null) {
    assert.equal(existsSync(file), false, `${target.path} should remain absent`);

    return;
  }

  assert.deepEqual(readFileSync(file), Buffer.from(expected, 'base64'), target.path);
}

test('legacy published preparation remains resumable by its owner and cannot bind a new commit', async () => {
  const root = ownedRoot();

  const throwingFetch = () => {
    throw new Error('Unexpected remote observation');
  };

  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(throwingFetch, { preconnect: throwingFetch }),
  );

  try {
    const predecessor = makePrepared('published-predecessor', '0.1.2');
    const successor = makePrepared('published-successor', '0.1.3');
    const oldBytes = Buffer.from(releaseJSON(predecessor));
    const prior = Buffer.from(releaseJSON(makeManifest(predecessor.version)));
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

    const witness = {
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
      pending_digest: digest(oldBytes),
      journal_digest: digest(oldBytes),
      requests: [
        { request_id: 'one', digest: 'f'.repeat(64) },
        { request_id: 'two', digest: '0'.repeat(64) },
      ],
    };

    const intent = makeDispositionIntent(successor, prior, predecessor.version, witness);
    targetAt(intent, 3).before = oldBytes.toString('base64');
    writeBytes(root, manifestPath, prior);
    writeBytes(root, 'packages/agent/.bun-version', Buffer.from('1.4.2\n'));
    writeBytes(root, pendingPath, oldBytes);
    writeBytes(root, operationJournalPath(predecessor), oldBytes);
    writeIntent(root, intent);

    const retainedIntent = readFileSync(path.join(root, intentPath));
    await assert.rejects(
      prepareReleaseAfterPublication(root, predecessor.operation_id, 'a'.repeat(40)),
      /preserve UNKNOWN/,
    );
    assert.deepEqual(readFileSync(path.join(root, intentPath)), retainedIntent);
    assert.deepEqual(readFileSync(path.join(root, manifestPath)), prior);
    assert.deepEqual(await withReleaseAdmission(root, () => resumeReleasePreparation(root), true), successor);
    await assert.rejects(
      prepareReleaseAfterPublication(root, predecessor.operation_id, 'a'.repeat(40)),
      /preserve UNKNOWN/,
    );
    assert.equal(fetchSpy.mock.calls.length, 0);
    assert.deepEqual(readFileSync(path.join(root, operationJournalPath(predecessor))), oldBytes);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), Buffer.from(releaseJSON(successor)));
  } finally {
    fetchSpy.mockRestore();
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

async function assertStartedPredecessorDenied(started: 'pending' | 'journal'): Promise<void> {
  const root = ownedRoot();

  const throwingFetch = () => {
    throw new Error('Unexpected remote observation');
  };

  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(throwingFetch, { preconnect: throwingFetch }),
  );

  try {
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
    assert.deepEqual(readReleasePreparation(root, predecessor), {
      priorVersion: predecessor.version,
      disposition: null,
    });

    await assert.rejects(
      prepareReleaseAfterPublication(root, predecessor.operation_id, 'a'.repeat(40)),
      /Published predecessor is not the current uninstalled pending candidate/,
    );
    assert.equal(fetchSpy.mock.calls.length, 0);

    for (const [relative, bytes] of files) assert.deepEqual(readFileSync(path.join(root, relative)), bytes, relative);
    assert.equal(existsSync(path.join(root, intentPath)), false);
    assert.equal(existsSync(path.join(root, '.agent/work/agent-local-release/successful.json')), false);
    assert.equal(existsSync(path.join(root, '.agent/work/agent-local-release/formed.json')), false);
  } finally {
    fetchSpy.mockRestore();
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
}

test('published baseline rejects pending install start with journal unstarted without writes', async () => {
  await assertStartedPredecessorDenied('pending');
});

test('published baseline rejects journal install start with pending unstarted without writes', async () => {
  await assertStartedPredecessorDenied('journal');
});

test('release preparation resumes each exact 3/4-target prefix and retains its complete receipt', async () => {
  const disposition: unknown = { decision: 'defer', reason: 'prepared disposition image' };

  const cases: Array<{ count: 3 | 4; withDisposition: boolean }> = [
    { count: 3, withDisposition: false },
    { count: 4, withDisposition: true },
  ];

  for (const scenario of cases) {
    for (let prefix = 0; prefix <= scenario.count; prefix += 1) {
      const root = ownedRoot();

      try {
        const priorBytes = Buffer.from(releaseJSON(makeManifest('0.1.2')));
        const prepared = makePrepared(`preparation-v473-${scenario.count}-${prefix}`, '0.1.3');

        const intent = scenario.withDisposition
          ? makeDispositionIntent(prepared, priorBytes, '0.1.2', disposition)
          : makeIntent(prepared, priorBytes, '0.1.2');

        assert.equal(intent.targets.length, scenario.count);

        const expectedPaths = scenario.withDisposition
          ? [
              manifestPath,
              `.agent/work/agent-local-release/${prepared.operation_id}/disposition.json`,
              operationJournalPath(prepared),
              pendingPath,
            ]
          : [manifestPath, operationJournalPath(prepared), pendingPath];

        assert.deepEqual(
          intent.targets.map((target) => target.path),
          expectedPaths,
        );

        writeBytes(root, manifestPath, priorBytes);
        const unrelatedPath = 'unrelated/keep.bin';
        const unrelatedBytes = Buffer.from([0, 17, 128, 255]);
        writeBytes(root, unrelatedPath, unrelatedBytes);
        const intentBytes = writeIntent(root, intent);

        for (let index = 0; index < prefix; index += 1) {
          const target = targetAt(intent, index);
          writeBytes(root, target.path, Buffer.from(target.after, 'base64'));
        }

        assert.deepEqual(
          await runReleasePreparation(['--kind', 'release-preparation', '--mode', 'resume', '--project-root', root]),
          prepared,
        );

        for (const target of intent.targets) assertTargetImage(root, target, target.after);
        const operationReceipt = `.agent/work/agent-local-release/${prepared.operation_id}/preparation.json`;
        assert.equal(existsSync(path.join(root, intentPath)), false);
        assert.deepEqual(readFileSync(path.join(root, operationReceipt)), intentBytes);
        assert.deepEqual(readFileSync(path.join(root, unrelatedPath)), unrelatedBytes);
        assert.deepEqual(readReleasePreparation(root, prepared), {
          priorVersion: '0.1.2',
          disposition: scenario.withDisposition ? disposition : null,
        });
        assert.deepEqual(
          await runReleasePreparation(['--kind', 'release-preparation', '--mode', 'resume', '--project-root', root]),
          { status: 'settled' },
        );
        assert.deepEqual(readFileSync(path.join(root, operationReceipt)), intentBytes);
        assert.deepEqual(readFileSync(path.join(root, unrelatedPath)), unrelatedBytes);
      } finally {
        assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

test('release preparation rejects third-state drift at every target without disturbing any image', () => {
  const disposition: unknown = { decision: 'defer', reason: 'prepared disposition image' };

  const scenarios: Array<{ count: 3 | 4; withDisposition: boolean }> = [
    { count: 3, withDisposition: false },
    { count: 4, withDisposition: true },
  ];

  for (const scenario of scenarios) {
    for (let driftIndex = 0; driftIndex < scenario.count; driftIndex += 1) {
      const root = ownedRoot();

      try {
        const priorBytes = Buffer.from(releaseJSON(makeManifest('0.1.2')));
        const prepared = makePrepared(`preparation-v473-drift-${scenario.count}-${driftIndex}`, '0.1.3');

        const intent = scenario.withDisposition
          ? makeDispositionIntent(prepared, priorBytes, '0.1.2', disposition)
          : makeIntent(prepared, priorBytes, '0.1.2');

        assert.equal(intent.targets.length, scenario.count);
        writeBytes(root, manifestPath, priorBytes);
        const unrelatedPath = 'unrelated/keep.bin';
        const unrelatedBytes = Buffer.from([32, 0, 91, 255]);
        writeBytes(root, unrelatedPath, unrelatedBytes);
        const intentBytes = writeIntent(root, intent);
        const driftTarget = targetAt(intent, driftIndex);
        const driftBytes = Buffer.from(`third-state-${driftIndex}`, 'utf8');
        writeBytes(root, driftTarget.path, driftBytes);

        assert.throws(() => resumeReleasePreparation(root), /preparation target changed/);

        assert.deepEqual(readFileSync(path.join(root, intentPath)), intentBytes);

        for (let index = 0; index < intent.targets.length; index += 1) {
          const target = targetAt(intent, index);

          if (index === driftIndex) {
            assert.deepEqual(readFileSync(path.join(root, target.path)), driftBytes, target.path);
          } else {
            assertTargetImage(root, target, target.before);
          }
        }

        assert.deepEqual(readFileSync(path.join(root, unrelatedPath)), unrelatedBytes);
        assert.equal(
          existsSync(path.join(root, `.agent/work/agent-local-release/${prepared.operation_id}/preparation.json`)),
          false,
        );
        assert.equal(
          existsSync(path.join(root, operationJournalPath(prepared))),
          driftTarget.path === operationJournalPath(prepared),
        );
        assert.equal(existsSync(path.join(root, pendingPath)), driftTarget.path === pendingPath);
        assert.equal(existsSync(path.join(root, `.tmp/releases/${prepared.operation_id}`)), false);
      } finally {
        assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
        rmSync(root, { recursive: true, force: true });
      }
    }
  }
});

function committedSourcePathFor(operationId: string): string {
  return `.agent/work/agent-local-release/${operationId}/committed-source.json`;
}

function makeCommittedRecipe(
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

function makeWitness(
  predecessor: PreparedRelease,
  pendingBytes: Buffer,
  journalBytes: Buffer,
): Record<string, unknown> {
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

function makeCommittedIntent(
  prepared: PreparedRelease,
  predecessorBytes: Buffer,
  witness: unknown,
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

test('committed publication binds the recipe without touching the canonical manifest', async () => {
  const root = ownedRoot();

  try {
    const predecessor = makePrepared('published-predecessor', '0.1.2');
    const successor = makePrepared('committed-successor', '0.1.3');
    const priorBytes = Buffer.from(releaseJSON(makeManifest('0.1.2')));
    const predecessorBytes = Buffer.from(releaseJSON(predecessor));
    const commit = 'b'.repeat(40);
    writeBytes(root, manifestPath, priorBytes);
    writeBytes(root, pendingPath, predecessorBytes);
    writeBytes(root, operationJournalPath(predecessor), predecessorBytes);
    writeBytes(root, 'tooling/agent/wip.ts', Buffer.from('export const wip = 1;\n'));
    const recipe = makeCommittedRecipe(successor, predecessor, commit);
    const witness = makeWitness(predecessor, predecessorBytes, predecessorBytes);

    assert.deepEqual(
      await withReleaseAdmission(root, () => publishCommittedReleasePreparation(root, successor, recipe, witness)),
      successor,
    );

    assert.deepEqual(readFileSync(path.join(root, manifestPath)), priorBytes);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), Buffer.from(releaseJSON(successor)));
    assert.deepEqual(
      readFileSync(path.join(root, committedSourcePathFor(successor.operation_id))),
      Buffer.from(releaseJSON(recipe)),
    );
    assert.deepEqual(
      readFileSync(path.join(root, `.agent/work/agent-local-release/${successor.operation_id}/disposition.json`)),
      Buffer.from(releaseJSON(witness)),
    );
    assert.deepEqual(readReleasePreparation(root, successor), { priorVersion: '0.1.2', disposition: witness });
    assert.deepEqual(readCommittedReleaseRecipe(root, successor), recipe);
    assert.equal(readFileSync(path.join(root, 'tooling/agent/wip.ts')).toString(), 'export const wip = 1;\n');
    assert.deepEqual(readFileSync(path.join(root, operationJournalPath(predecessor))), predecessorBytes);
    assert.equal(existsSync(path.join(root, intentPath)), false);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('unissued committed successor resumes only while the intent and superseded receipt are exact', async () => {
  const root = ownedRoot();

  try {
    const published = makePrepared('published-predecessor', '0.1.2');
    const original = makePrepared('committed-successor', '0.1.3');
    const revised = makePrepared('corrected-successor', original.version);
    const publishedBytes = Buffer.from(releaseJSON(published));
    writeBytes(root, pendingPath, publishedBytes);
    writeBytes(root, operationJournalPath(published), publishedBytes);
    const recipe = makeCommittedRecipe(original, published, 'b'.repeat(40));
    const witness = makeWitness(published, publishedBytes, publishedBytes);
    await withReleaseAdmission(root, () => publishCommittedReleasePreparation(root, original, recipe, witness));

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
    writeBytes(root, receiptPath, Buffer.concat([receipt, Buffer.from('\n')]));

    assert.throws(() => resumeReleasePreparation(root), /superseded preparation changed/);
    assert.deepEqual(readFileSync(path.join(root, intentPath)), intentBytes);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), originalPointer);
    assert.deepEqual(readFileSync(path.join(root, revisedRecipePath)), alreadyWritten);
    assert.equal(existsSync(path.join(root, operationJournalPath(revised))), false);

    writeBytes(root, receiptPath, receipt);
    const changedIntent = Buffer.concat([intentBytes, Buffer.from(' ')]);
    const originalRead = releaseArtifacts.readReleaseBytes;
    let changed = false;

    const intentRead = spyOn(releaseArtifacts, 'readReleaseBytes').mockImplementation((...args) => {
      const bytes = originalRead(...args);

      if (!changed && args[0] === root && args[1] === intentPath) {
        changed = true;
        writeBytes(root, intentPath, changedIntent);
      }

      return bytes;
    });

    try {
      await assert.rejects(
        () => prepareCommittedSourceSuccessor(root, original.operation_id, newRecipe.commit),
        /preparation successor intent changed before replay/,
      );
    } finally {
      intentRead.mockRestore();
    }

    assert.ok(changed);
    assert.deepEqual(readFileSync(path.join(root, intentPath)), changedIntent);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), originalPointer);
    assert.deepEqual(readFileSync(path.join(root, revisedRecipePath)), alreadyWritten);
    assert.equal(existsSync(path.join(root, operationJournalPath(revised))), false);
    assert.equal(existsSync(path.join(root, `.tmp/releases/${revised.operation_id}`)), false);

    writeBytes(root, intentPath, intentBytes);
    assert.deepEqual(await prepareCommittedSourceSuccessor(root, original.operation_id, newRecipe.commit), revised);
    assert.deepEqual(await prepareCommittedSourceSuccessor(root, original.operation_id, newRecipe.commit), revised);
    assert.deepEqual(readCommittedReleaseRecipe(root, revised), newRecipe);
    assert.deepEqual(readFileSync(path.join(root, receiptPath)), receipt);
    assert.deepEqual(readFileSync(path.join(root, operationJournalPath(original))), originalPointer);
    assert.equal(existsSync(path.join(root, intentPath)), false);
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('committed preparation rejects a recipe that is not the exact version-only afterimage', () => {
  const root = ownedRoot();

  try {
    const predecessor = makePrepared('committed-rejected-predecessor', '0.1.2');
    const successor = makePrepared(`committed-rejected-${Math.random().toString(36).slice(2, 10)}`, '0.1.3');
    const predecessorBytes = Buffer.from(releaseJSON(predecessor));
    const witness = makeWitness(predecessor, predecessorBytes, predecessorBytes);
    writeBytes(root, pendingPath, predecessorBytes);
    writeBytes(root, operationJournalPath(predecessor), predecessorBytes);

    const beforeValue = makeManifest('0.1.2');
    const widened = { ...beforeValue, version: '0.1.3', extra: true };

    const badRecipes: CommittedReleaseRecipe[] = [
      {
        ...makeCommittedRecipe(successor, predecessor, 'c'.repeat(40)),
        manifest_after: Buffer.from(releaseJSON(widened)).toString('base64'),
      },
      { ...makeCommittedRecipe(successor, predecessor, 'c'.repeat(40)), commit: 'not-a-sha' },
      {
        ...makeCommittedRecipe(successor, predecessor, 'c'.repeat(40)),
        manifest_before: Buffer.from(releaseJSON({ ...beforeValue, version: '0.1.3' })).toString('base64'),
      },
    ];

    for (const [index, recipe] of badRecipes.entries()) {
      const intent = makeCommittedIntent(successor, predecessorBytes, witness, recipe);
      writeIntent(root, intent);
      assert.throws(
        () => resumeReleasePreparation(root),
        /committed release recipe|preparation image|target path/,
        `case ${index}`,
      );
      assert.equal(existsSync(path.join(root, committedSourcePathFor(successor.operation_id))), false, `case ${index}`);
      rmSync(path.join(root, intentPath));
    }
  } finally {
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});

test('committed baseline recovery returns the same successor only for the same base commit', async () => {
  const root = ownedRoot();

  const throwingFetch = () => {
    throw new Error('Unexpected remote observation');
  };

  const fetchSpy = spyOn(globalThis, 'fetch').mockImplementation(
    Object.assign(throwingFetch, { preconnect: throwingFetch }),
  );

  try {
    const predecessor = makePrepared('published-predecessor-committed', '0.1.2');
    const successor = makePrepared('committed-successor', '0.1.3');
    const oldBytes = Buffer.from(releaseJSON(predecessor));
    const prior = Buffer.from(releaseJSON(makeManifest('0.1.2')));
    const commit = 'c'.repeat(40);
    const otherCommit = 'd'.repeat(40);
    const witness = makeWitness(predecessor, oldBytes, oldBytes);
    const recipe = makeCommittedRecipe(successor, predecessor, commit);
    const intent = makeCommittedIntent(successor, oldBytes, witness, recipe);
    writeBytes(root, manifestPath, prior);
    writeBytes(root, 'packages/agent/.bun-version', Buffer.from('1.4.2\n'));
    writeBytes(root, pendingPath, oldBytes);
    writeBytes(root, operationJournalPath(predecessor), oldBytes);
    writeIntent(root, intent);

    assert.deepEqual(await prepareReleaseAfterPublication(root, predecessor.operation_id, commit), successor);
    assert.equal(fetchSpy.mock.calls.length, 0);

    const receipt = readFileSync(
      path.join(root, `.agent/work/agent-local-release/${successor.operation_id}/preparation.json`),
    );

    assert.deepEqual(readFileSync(path.join(root, manifestPath)), prior);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), Buffer.from(releaseJSON(successor)));
    assert.deepEqual(await prepareReleaseAfterPublication(root, predecessor.operation_id, commit), successor);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), Buffer.from(releaseJSON(successor)));
    assert.deepEqual(
      readFileSync(path.join(root, `.agent/work/agent-local-release/${successor.operation_id}/preparation.json`)),
      receipt,
    );
    assert.deepEqual(readFileSync(path.join(root, operationJournalPath(predecessor))), oldBytes);

    await assert.rejects(
      prepareReleaseAfterPublication(root, predecessor.operation_id, otherCommit),
      /preserve UNKNOWN/,
    );
    writeBytes(root, committedSourcePathFor(successor.operation_id), Buffer.from('{"tampered":true}\n'));
    await assert.rejects(prepareReleaseAfterPublication(root, predecessor.operation_id, commit), /preserve UNKNOWN/);
    assert.deepEqual(readFileSync(path.join(root, pendingPath)), Buffer.from(releaseJSON(successor)));
  } finally {
    fetchSpy.mockRestore();
    assert.ok(path.basename(root).startsWith('vida-release-preparation-v465-'));
    rmSync(root, { recursive: true, force: true });
  }
});
