import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';
import { test } from 'bun:test';
import {
  prepareCommittedSourceSuccessor,
  publishCommittedReleasePreparation,
  publishReleasePreparation,
  readCommittedReleaseRecipe,
  readReleasePreparation,
  resumeReleasePreparation,
  runReleasePreparation,
} from '../bin/release-preparation.ts';
import { withReleaseAdmission, isSqliteBusy } from '../bin/local-release-artifacts.ts';
import {
  prepareReleaseAfterPublication,
  runAfterReleaseWorkerAdmission,
} from '../../../tooling/agent/release-local.ts';
import * as fixture from './helpers/release-preparation-fixture.ts';

const { intentPath, manifestPath, pendingPath, operationJournalPath, receiptPath } = fixture;
const { makePrepared, makeManifest, writeIntent, makeIntent, bytes, targetAt, committedSourcePathFor } = fixture;

test('release admission recognizes only structured SQLite busy codes', () => {
  for (const error of [{ errcode: 5 }, { code: 'SQLITE_BUSY' }]) assert.ok(isSqliteBusy(error));

  for (const error of [null, 'SQLITE_BUSY', new Error('SQLITE_BUSY'), { errcode: '5' }, { code: 'SQLITE_LOCKED' }])
    assert.equal(isSqliteBusy(error), false);
});

test('a busy release mutex admits one worker after unlock and never retries a worker failure', async () => {
  const reservation = fixture.busyReservation();
  {
    using handle = reservation;
    const { admit, reserve, readReservation } = handle;
    reserve();
    const before = readReservation();
    handle.hold();
    assert.equal(before?.phase, 'launching');
    let starts = 0;
    const failure = Object.assign(new Error('worker outcome unknown'), { code: 'SQLITE_BUSY' });
    await assert.rejects(
      runAfterReleaseWorkerAdmission(admit, () => {
        starts += 1;

        return Promise.reject(failure);
      }),
      (error) => error === failure,
    );
    assert.equal(reservation.attempts(), 2);
    assert.equal(starts, 1);
    assert.throws(reserve, /no exact prepared image/);
    assert.deepEqual(readReservation(), before);
  }

  rmSync(reservation.root, { recursive: true });
});

test('release admission stops at eight busy attempts and propagates unrelated errors immediately', async () => {
  for (const busy of [true, false]) {
    const failure = Object.assign(new Error('SQLITE_BUSY'), { code: busy ? 'SQLITE_BUSY' : 'SQLITE_IOERR' });
    const probe = fixture.failingAdmission(failure);
    await assert.rejects(runAfterReleaseWorkerAdmission(probe.admit, probe.start), (error) =>
      busy
        ? error instanceof Error &&
          error.cause === failure &&
          error.message.includes('preserve its one-shot reservation')
        : error === failure,
    );
    assert.equal(probe.attempts, busy ? 8 : 1);
    assert.equal(probe.starts, 0);
  }
});

test.each([
  ['version-only publication records ordered intent images and the exact pending pointer', false],
  ['same-version preparation preserves the exact manifest bytes in both images', true],
] as const)('%s', async (_title, same) => {
  using work = fixture.workspace();
  const { root, read } = work;
  const { prepared, priorBytes, next, prior } = fixture.publication(same);
  work.write(manifestPath, priorBytes);
  assert.deepEqual(
    await withReleaseAdmission(root, () => publishReleasePreparation(root, prepared, next, null)),
    prepared,
  );
  const manifest = read(manifestPath);
  assert.deepEqual(manifest, same ? priorBytes : bytes(next));
  assert.deepEqual(fixture.readJson(root, manifestPath), { ...prior, version: prepared.version });
  assert.deepEqual(read(pendingPath), bytes(prepared));
  assert.deepEqual(read(operationJournalPath(prepared)), bytes(prepared));
  assert.deepEqual(fixture.readJson(root, receiptPath(prepared)), makeIntent(prepared, priorBytes, prior.version));
});

test('four-target publication binds disposition bytes and rejects changed readback', async () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const prior = makeManifest('0.1.2');
  work.write(manifestPath, bytes(prior));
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
  const receiptBytes = read(operationReceipt);
  assert.deepEqual(
    fixture.readJson(root, operationReceipt),
    makeIntent(prepared, bytes(prior), prior.version, disposition),
  );
  assert.deepEqual(read(dispositionPath), bytes(disposition));
  assert.deepEqual(readReleasePreparation(root, prepared), { priorVersion: '0.1.2', disposition });
  const changedBytes = bytes({ ...disposition, reason: 'changed externally' });
  work.write(dispositionPath, changedBytes);
  assert.throws(() => readReleasePreparation(root, prepared), /preparation disposition receipt changed/);
  assert.deepEqual(read(dispositionPath), changedBytes);
  assert.deepEqual(read(operationReceipt), receiptBytes);
  assert.deepEqual(read(pendingPath), bytes(prepared));
  assert.equal(work.exists(intentPath), false);
});

test('resume completes a mixed exact before/after image set and binds the retained receipt identity', () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const { prepared, intentBytes, manifestAfter, pendingAfter } = fixture.interrupted(root, 'preparation-interrupted');
  assert.deepEqual(resumeReleasePreparation(root), prepared);
  assert.deepEqual(read(manifestPath), manifestAfter);
  assert.deepEqual(read(operationJournalPath(prepared)), pendingAfter);
  assert.deepEqual(read(pendingPath), pendingAfter);
  assert.equal(work.exists(intentPath), false);
  assert.deepEqual(read(receiptPath(prepared)), intentBytes);
  assert.deepEqual(readReleasePreparation(root, prepared), { priorVersion: '0.1.2', disposition: null });
  assert.throws(
    () => readReleasePreparation(root, { operation_id: prepared.operation_id, version: '0.1.4' }),
    /preparation receipt differs from pending release/,
  );
});

test('third-state drift is rejected before writes and the original intent remains byte-identical', () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const priorBytes = fixture.previousManifest();
  const prepared = makePrepared('preparation-drift', '0.1.3');
  const intent = makeIntent(prepared, priorBytes, '0.1.2');
  work.write(manifestPath, priorBytes);
  const intentBytes = writeIntent(root, intent);
  const driftBytes = bytes({ operation_id: 'outside-edit', version: '0.1.3' });
  work.write(pendingPath, driftBytes);

  assert.throws(() => resumeReleasePreparation(root), /preparation target changed/);

  assert.deepEqual(read(intentPath), intentBytes);
  assert.deepEqual(read(manifestPath), priorBytes);
  assert.deepEqual(read(pendingPath), driftBytes);
  assert.equal(work.exists(operationJournalPath(prepared)), false);
  assert.equal(work.exists(`.tmp/releases/${prepared.operation_id}`), false);
});

test('malformed paths and noncanonical base64 are rejected without changing fixture bytes', () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const prepared = makePrepared('preparation-malformed', '0.1.3');
  const intent = makeIntent(prepared, fixture.previousManifest(), '0.1.2');

  for (const [change, reason] of [
    [{ path: '../../outside/package.json' }, /target path or shape differs/],
    [{ after: 'YQ' }, /preparation image encoding differs/],
  ] as const) {
    const targets = [{ ...targetAt(intent, 0), ...change }, ...intent.targets.slice(1)];
    const original = writeIntent(root, { ...intent, targets });
    assert.throws(() => resumeReleasePreparation(root), reason);
    assert.deepEqual(read(intentPath), original);
    assert.equal(work.exists(operationJournalPath(prepared)), false);
    assert.equal(work.exists(pendingPath), false);
  }
});

test.each([
  ['oversized persisted intent is refused before any prepared target is published', true],
  ['oversized manifest beforeimages fail before the intent is published', false],
] as const)('%s', (_title, resume) => {
  using work = fixture.workspace();
  const { root, read } = work;
  const prepared = makePrepared(resume ? 'preparation-oversized' : 'preparation-oversized-manifest', '0.1.3');
  const oversized = Buffer.alloc(fixture.byteLimit + 1, 0x20);
  const manifest = resume ? fixture.previousManifest() : oversized;
  work.write(manifestPath, manifest);

  if (resume) work.write(intentPath, oversized);
  assert.throws(
    () =>
      resume ? resumeReleasePreparation(root) : publishReleasePreparation(root, prepared, makeManifest('0.1.3'), null),
    /release file unsafe or oversized/,
  );
  assert.deepEqual(read(manifestPath), manifest);

  if (resume) assert.deepEqual(read(intentPath), oversized);
  else assert.equal(work.exists(intentPath), false);
  assert.equal(work.exists(operationJournalPath(prepared)), false);
  assert.equal(work.exists(pendingPath), false);
});

test('linked manifest paths fail closed before publishing an intent', () => {
  using work = fixture.workspace();
  const { root } = work;
  const target = fixture.linkedManifest(root);
  const prepared = makePrepared('preparation-linked-manifest', '0.1.3');

  assert.throws(
    () => publishReleasePreparation(root, prepared, makeManifest('0.1.3'), null),
    /linked or non-regular path/,
  );

  assert.equal(work.exists(intentPath), false);
  assert.equal(work.exists(pendingPath), false);
  assert.deepEqual(readFileSync(target), fixture.previousManifest());
});

const cli = (root: string, mode = 'resume') =>
  runReleasePreparation(['--kind', 'release-preparation', '--mode', mode, '--project-root', root]);

test('public CLI resumes exact pending state, retains intent on route errors, and rejects non-resume modes', async () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const { prepared, intentBytes, pendingAfter } = fixture.interrupted(root, 'preparation-cli');
  assert.throws(() => cli(root, 'apply'), /release preparation options differ from declaration/);
  assert.deepEqual(read(intentPath), intentBytes);
  assert.deepEqual(await cli(root), prepared);
  assert.deepEqual(read(operationJournalPath(prepared)), pendingAfter);
  assert.deepEqual(await cli(root), { status: 'settled' });
});

// These isolated Source fixtures cover the release-preparation image protocol and public CLI route.
// They do not qualify power-loss durability, native platform locking, worker effects, or installed Runtime behavior.
test('legacy published preparation remains resumable by its owner and cannot bind a new commit', async () => {
  using work = fixture.workspace();
  using fetchSpy = fixture.denyRemote();
  const { root, read } = work;
  const { predecessor, oldBytes, witness } = fixture.baseline(root);
  const prior = fixture.pinManifest(root);
  const successor = makePrepared('published-successor', '0.1.3');
  const intent = makeIntent(successor, prior, predecessor.version, witness);
  targetAt(intent, 3).before = oldBytes.toString('base64');
  const retainedIntent = writeIntent(root, intent);
  const publish = () => prepareReleaseAfterPublication(root, predecessor.operation_id, 'a'.repeat(40));
  await assert.rejects(publish(), /preserve UNKNOWN/);
  assert.deepEqual(read(intentPath), retainedIntent);
  assert.deepEqual(read(manifestPath), prior);
  assert.deepEqual(await withReleaseAdmission(root, () => resumeReleasePreparation(root), true), successor);
  await assert.rejects(publish(), /preserve UNKNOWN/);
  assert.equal(fetchSpy.mock.calls.length, 0);
  assert.deepEqual(read(operationJournalPath(predecessor)), oldBytes);
  assert.deepEqual(read(pendingPath), bytes(successor));
});

test.each([
  ['published baseline rejects pending install start with journal unstarted without writes', 'pending'],
  ['published baseline rejects journal install start with pending unstarted without writes', 'journal'],
] as const)('%s', async (_title, started) => {
  using work = fixture.workspace();
  using fetchSpy = fixture.denyRemote();
  const { root, read } = work;
  const { predecessor, files } = fixture.startedBaseline(root, started);
  assert.deepEqual(readReleasePreparation(root, predecessor), {
    priorVersion: predecessor.version,
    disposition: null,
  });

  await assert.rejects(
    prepareReleaseAfterPublication(root, predecessor.operation_id, 'a'.repeat(40)),
    /Published predecessor is not the current uninstalled pending candidate/,
  );
  assert.equal(fetchSpy.mock.calls.length, 0);

  for (const [relative, bytes] of files) assert.deepEqual(read(relative), bytes, relative);
  assert.equal(work.exists(intentPath), false);
  assert.equal(work.exists('.agent/work/agent-local-release/successful.json'), false);
  assert.equal(work.exists('.agent/work/agent-local-release/formed.json'), false);
});

test('release preparation resumes each exact 3/4-target prefix and retains its complete receipt', async () => {
  for (const count of [3, 4] as const) {
    for (let prefix = 0; prefix <= count; prefix++) {
      using work = fixture.workspace();
      const { root, read } = work;

      const { intent, prepared, disposition, unrelatedPath, unrelatedBytes, intentBytes } = fixture.scenario(
        root,
        count,
        prefix,
        false,
      );

      const expectedPaths = [manifestPath, operationJournalPath(prepared), pendingPath];

      if (count === 4)
        expectedPaths.splice(1, 0, '.agent/work/agent-local-release/' + prepared.operation_id + '/disposition.json');
      assert.deepEqual(
        intent.targets.map((target) => target.path),
        expectedPaths,
      );

      for (const target of intent.targets.slice(0, prefix))
        work.write(target.path, Buffer.from(target.after, 'base64'));
      assert.deepEqual(await cli(root), prepared);

      for (const target of intent.targets)
        assert.deepEqual(read(target.path), Buffer.from(target.after, 'base64'), target.path);
      assert.equal(work.exists(intentPath), false);
      assert.deepEqual(read(receiptPath(prepared)), intentBytes);
      assert.deepEqual(read(unrelatedPath), unrelatedBytes);
      assert.deepEqual(readReleasePreparation(root, prepared), { priorVersion: '0.1.2', disposition });
      assert.deepEqual(await cli(root), { status: 'settled' });
      assert.deepEqual(read(receiptPath(prepared)), intentBytes);
      assert.deepEqual(read(unrelatedPath), unrelatedBytes);
    }
  }
});

test('release preparation rejects third-state drift at every target without disturbing any image', () => {
  for (const count of [3, 4] as const) {
    for (let index = 0; index < count; index++) {
      using work = fixture.workspace();
      const { root, read } = work;

      const { intent, prepared, unrelatedPath, unrelatedBytes, intentBytes } = fixture.scenario(
        root,
        count,
        index,
        true,
      );

      assert.equal(intent.targets.length, count);
      const drift = targetAt(intent, index);
      const changed = Buffer.from('third-state-' + index);
      work.write(drift.path, changed);
      assert.throws(() => resumeReleasePreparation(root), /preparation target changed/);
      assert.deepEqual(read(intentPath), intentBytes);

      for (const target of intent.targets) {
        if (target === drift) assert.deepEqual(read(target.path), changed);
        else if (target.before === null) assert.equal(work.exists(target.path), false, target.path);
        else assert.deepEqual(read(target.path), Buffer.from(target.before, 'base64'), target.path);
      }

      assert.deepEqual(read(unrelatedPath), unrelatedBytes);
      assert.equal(work.exists(receiptPath(prepared)), false);
      assert.equal(work.exists(operationJournalPath(prepared)), drift.path === operationJournalPath(prepared));
      assert.equal(work.exists(pendingPath), drift.path === pendingPath);
      assert.equal(work.exists('.tmp/releases/' + prepared.operation_id), false);
    }
  }
});

test('committed publication binds the recipe without touching the canonical manifest', async () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const { predecessor, oldBytes: predecessorBytes, witness } = fixture.baseline(root);
  const successor = makePrepared('committed-successor', '0.1.3');
  const recipe = fixture.makeCommittedRecipe(successor, predecessor, 'b'.repeat(40));
  const priorBytes = fixture.previousManifest();
  work.write(manifestPath, priorBytes);
  work.write('tooling/agent/wip.ts', Buffer.from('export const wip = 1;\n'));
  assert.deepEqual(
    await withReleaseAdmission(root, () => publishCommittedReleasePreparation(root, successor, recipe, witness)),
    successor,
  );

  assert.deepEqual(read(manifestPath), priorBytes);
  assert.deepEqual(read(pendingPath), bytes(successor));
  assert.deepEqual(read(committedSourcePathFor(successor.operation_id)), bytes(recipe));
  const dispositionPath = `.agent/work/agent-local-release/${successor.operation_id}/disposition.json`;
  assert.deepEqual(read(dispositionPath), bytes(witness));
  const details = { priorVersion: '0.1.2', disposition: witness };
  assert.deepEqual(readReleasePreparation(root, successor), details);
  assert.deepEqual(readCommittedReleaseRecipe(root, successor), recipe);
  assert.equal(read('tooling/agent/wip.ts').toString(), 'export const wip = 1;\n');
  assert.deepEqual(read(operationJournalPath(predecessor)), predecessorBytes);
  assert.equal(work.exists(intentPath), false);
  const captured = read(receiptPath(successor));
  const expected = { ...details, previousPending: predecessorBytes };
  assert.deepEqual(readReleasePreparation(root, successor, true, captured), expected);
  work.write(committedSourcePathFor(successor.operation_id), bytes({ ...recipe, commit: 'c'.repeat(40) }));
  assert.throws(() => readReleasePreparation(root, successor, true, captured), /committed release recipe differs/);
});

test('unissued committed successor resumes only while the intent and superseded receipt are exact', async () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const { predecessor: published, witness } = fixture.baseline(root);
  const original = makePrepared('committed-successor', '0.1.3');
  const recipe = fixture.makeCommittedRecipe(original, published, 'b'.repeat(40));
  await withReleaseAdmission(root, () => publishCommittedReleasePreparation(root, original, recipe, witness));

  const { receiptPath, receipt, originalPointer, revised, newRecipe, intentBytes, alreadyWritten, revisedRecipePath } =
    fixture.revision(root, original, recipe, witness);

  work.write(receiptPath, Buffer.concat([receipt, Buffer.from('\n')]));

  assert.throws(() => resumeReleasePreparation(root), /superseded preparation changed/);
  assert.deepEqual(read(intentPath), intentBytes);
  assert.deepEqual(read(pendingPath), originalPointer);
  assert.deepEqual(read(revisedRecipePath), alreadyWritten);
  assert.equal(work.exists(operationJournalPath(revised)), false);

  work.write(receiptPath, receipt);
  const changedIntent = Buffer.concat([intentBytes, Buffer.from(' ')]);
  const replay = () => prepareCommittedSourceSuccessor(root, original.operation_id, newRecipe.commit);
  {
    using replacement = fixture.replaceDuringRead(root, changedIntent);
    await assert.rejects(replay, /preparation successor intent changed before replay/);
    assert.ok(replacement.changed());
  }

  assert.deepEqual(read(intentPath), changedIntent);
  assert.deepEqual(read(pendingPath), originalPointer);
  assert.deepEqual(read(revisedRecipePath), alreadyWritten);
  assert.equal(work.exists(operationJournalPath(revised)), false);
  assert.equal(work.exists(`.tmp/releases/${revised.operation_id}`), false);

  work.write(intentPath, intentBytes);
  assert.deepEqual(await replay(), revised);
  assert.deepEqual(await replay(), revised);
  assert.deepEqual(readCommittedReleaseRecipe(root, revised), newRecipe);
  assert.deepEqual(read(receiptPath), receipt);
  assert.deepEqual(read(operationJournalPath(original)), originalPointer);
  assert.equal(work.exists(intentPath), false);
});

test('duplicate request identity blocks committed preparation before any target changes', () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const { predecessor, oldBytes, witness } = fixture.baseline(root);
  const successor = makePrepared('duplicate-request', '0.1.3');
  const recipe = fixture.makeCommittedRecipe(successor, predecessor, 'b'.repeat(40));
  const requests = witness.requests.map((request) => ({ ...request, request_id: 'same' }));
  const intent = fixture.makeCommittedIntent(successor, oldBytes, { ...witness, requests }, recipe);
  const original = writeIntent(root, intent);

  assert.throws(() => resumeReleasePreparation(root), /published baseline witness invalid/);
  assert.deepEqual(read(intentPath), original);
  assert.deepEqual(read(pendingPath), oldBytes);

  for (const target of intent.targets.slice(0, -1)) assert.equal(work.exists(target.path), false);
});

test('committed preparation rejects a recipe that is not the exact version-only afterimage', () => {
  using work = fixture.workspace();
  const { root, read } = work;
  const { predecessor, oldBytes, witness } = fixture.baseline(root, 'committed-rejected-predecessor');
  const successor = makePrepared('committed-rejected-invalid', '0.1.3');

  for (const [index, recipe] of fixture.invalidRecipes(successor, predecessor).entries()) {
    const intent = fixture.makeCommittedIntent(successor, oldBytes, witness, recipe);
    const original = writeIntent(root, intent);
    assert.throws(
      () => resumeReleasePreparation(root),
      /committed release recipe|preparation image|target path/,
      `case ${index}`,
    );
    assert.equal(work.exists(committedSourcePathFor(successor.operation_id)), false, `case ${index}`);
    assert.deepEqual(read(intentPath), original);
    assert.deepEqual(read(pendingPath), oldBytes);
    assert.equal(work.exists(operationJournalPath(successor)), false);
    rmSync(path.join(root, intentPath));
  }
});

test('committed baseline recovery returns the same successor only for the same base commit', async () => {
  using work = fixture.workspace();
  using fetchSpy = fixture.denyRemote();
  const { root, read } = work;
  const { predecessor, oldBytes, witness } = fixture.baseline(root, 'published-predecessor-committed');
  const successor = makePrepared('committed-successor', '0.1.3');
  const prior = fixture.pinManifest(root);
  const commit = 'c'.repeat(40);
  const recipe = fixture.makeCommittedRecipe(successor, predecessor, commit);
  writeIntent(root, fixture.makeCommittedIntent(successor, oldBytes, witness, recipe));
  const recover = (base = commit) => prepareReleaseAfterPublication(root, predecessor.operation_id, base);
  assert.deepEqual(await recover(), successor);
  assert.equal(fetchSpy.mock.calls.length, 0);
  const receipt = read(receiptPath(successor));
  assert.deepEqual(read(manifestPath), prior);
  assert.deepEqual(read(pendingPath), bytes(successor));
  assert.deepEqual(await recover(), successor);
  assert.deepEqual(read(pendingPath), bytes(successor));
  assert.deepEqual(read(receiptPath(successor)), receipt);
  assert.deepEqual(read(operationJournalPath(predecessor)), oldBytes);
  await assert.rejects(recover('d'.repeat(40)), /preserve UNKNOWN/);
  work.write(committedSourcePathFor(successor.operation_id), Buffer.from('{"tampered":true}\n'));
  await assert.rejects(recover(), /preserve UNKNOWN/);
  assert.deepEqual(read(pendingPath), bytes(successor));
  assert.equal(fetchSpy.mock.calls.length, 0);
});
