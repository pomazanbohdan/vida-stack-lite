import assert from 'node:assert/strict';
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, test } from 'bun:test';
import {
  admissionMutex,
  createRepairSourcePass,
  operationMutex,
  releaseSourceBinding,
  parseReleaseSourceObservation,
  withReleaseRepairLocks,
} from '../bin/local-release-artifacts.ts';
import { releaseJSON as json } from '../src/config/local-release-artifacts-boundary.ts';
import { runReconcileArtifacts } from '../bin/reconcile-artifacts.ts';
import { verifyForwardReviewSet } from '../bin/forward-review-proof.ts';
import {
  recordLocalAssurance,
  recordLocalTestEvidence,
  writeLocalSourceSeal,
} from '../../../tooling/agent/release-assurance.ts';
import { withCloseFailures, flattenErrors, outcomeOf } from './helpers/native-delivery-repair-locks.ts';
import * as repair from './helpers/native-delivery-repair-fixture.ts';

const { fixture, base, op, sha, write, read, save, input, plan, apply, present, load } = repair;
const { inspectRepair, blocked, denied, freeze, repairRoot } = repair;

const { addStandaloneManifest, addOperationInputReference, sourceBytes, reset, snapshot, parseRecord, stringField } =
  repair;

const awaiting = 'awaiting_new_qualification';

afterEach(repair.cleanup);

function joins(root: string, expected: boolean) {
  for (const name of ['tests.json', 'source-seal.json', 'assurance.json'])
    assert.equal(present(root, base + '/' + name), expected);
}

test('package review proof keeps cutover default and explicitly allows release-assurance only', () => {
  const cutover = fixture({ assurance: false, receiptRoot: '.agent/cutover' });
  assert.doesNotThrow(() => verifyForwardReviewSet(cutover.root, op, cutover.fingerprint, cutover.reviews));
  assert.throws(
    () => verifyForwardReviewSet(cutover.root, op, cutover.fingerprint, cutover.reviews, '.agent/release-assurance'),
    /path invalid/,
  );

  const assurance = fixture({ assurance: false });
  assert.throws(
    () => verifyForwardReviewSet(assurance.root, op, assurance.fingerprint, assurance.reviews),
    /path invalid/,
  );
  assert.doesNotThrow(() =>
    verifyForwardReviewSet(assurance.root, op, assurance.fingerprint, assurance.reviews, '.agent/release-assurance'),
  );
  assert.throws(
    () => verifyForwardReviewSet(assurance.root, op, assurance.fingerprint, assurance.reviews, '.agent/other'),
    /receipt root invalid/,
  );
});

for (const [name, check] of [
  [
    'VidaStandaloneBuild input records preserve their package-relative source paths',
    async () => {
      const f = fixture();

      const source = addStandaloneManifest(f, {
        path: 'tooling/native-input.mjs',
        bytes: sourceBytes.length,
        sha256: sha(sourceBytes),
      });

      const files = (await freeze(f.root)).files.filter((entry) => entry.path === source);
      assert.equal(files.length, 1);
      assert.equal(files[0]?.exists, true);
    },
  ],
  [
    'valid missing relative dependency remains an observed absence',
    async () => {
      for (const file of ['missing/relative-proof.json', 'missing/café-proof.json']) {
        const f = fixture();
        addOperationInputReference(f, file);
        const frozen = await freeze(f.root);
        assert.deepEqual(
          frozen.files.find((entry) => entry.path === file),
          { path: file, kind: 'file', exists: false, identity: null, sha256: null },
        );
      }
    },
  ],
  [
    'an external operation dependency is captured and drift denies apply',
    async () => {
      const f = fixture();
      const external = '.agent/work/native-repair-fixture/external-dependency.json';
      const original = json({ schema: 'SyntheticOperationDependency/v1', status: 'frozen' });
      write(f.root, external, original);
      addOperationInputReference(f, external);
      const frozen = await freeze(f.root);
      const observed = frozen.files.find((entry) => entry.path === external);
      assert.ok(observed);
      assert.equal(observed.exists, true);
      assert.equal(observed.sha256, sha(original));
      const parentDirectory = frozen.directories.find((entry) => entry.path === '.agent/work/native-repair-fixture');
      assert.ok(parentDirectory);
      assert.ok(parentDirectory.members.includes('external-dependency.json'));

      write(f.root, external, json({ schema: 'SyntheticOperationDependency/v1', status: 'changed' }));
      await Promise.resolve(assert.rejects(() => apply(f.root), /protected dependency changed/));
      assert.equal(present(f.root, base + '/tests.json'), true);
    },
  ],
  [
    'repeated operation references and cyclic JSON dependencies do not exhaust the unique-node bound',
    async () => {
      const f = fixture(),
        first = base + '/cycle-first.json',
        second = base + '/cycle-second.json';

      save(f.root, first, { schema: 'SyntheticOperationDependency/v1', inputs: [first, first, second] });
      save(f.root, second, { schema: 'SyntheticOperationDependency/v1', inputs: [first, second, first] });

      const frozen = await freeze(f.root);

      for (const relative of [first, second])
        assert.equal(frozen.files.filter((entry) => entry.path === relative).length, 1);
    },
  ],
] as const)
  test(name, check);

test('VidaStandaloneBuild inputs reject malformed records and unsafe paths before reserving repair state', async () => {
  const malformed = [
    { path: 'tooling/native-input.mjs', bytes: 24 },
    { path: 'tooling/native-input.mjs', bytes: 24, sha256: 'a'.repeat(64), extra: true },
    { path: 'tooling/native-input.mjs', bytes: -1, sha256: 'a'.repeat(64) },
    { path: 'tooling/native-input.mjs', bytes: 1.5, sha256: 'a'.repeat(64) },
    { path: 'tooling/native-input.mjs', bytes: Number.MAX_SAFE_INTEGER + 1, sha256: 'a'.repeat(64) },
    { path: 'tooling/native-input.mjs', bytes: 24, sha256: 'A'.repeat(64) },
    { path: '../outside.mjs', bytes: 24, sha256: 'a'.repeat(64) },
  ];

  for (const record of malformed) {
    const f = fixture();

    addStandaloneManifest(f, record);
    await denied(f.root, /standalone input|repair fields differ|relative path/i);
  }

  const missing = fixture();
  addStandaloneManifest(missing);
  assert.match(await blocked(missing.root), /standalone inputs invalid/i);
  assert.equal(present(missing.root), false);
});

test('malformed, out-of-root and linked declared dependency references block without reserving repair state', async () => {
  for (const reference of [
    'bad\\path.json',
    '../outside.json',
    'bad\u0000path.json',
    'bad\u001fpath.json',
    'bad:path.json',
  ]) {
    const f = fixture();
    addOperationInputReference(f, reference);

    const first = await denied(f.root, /dependency reference invalid|invalid relative path/i);

    if (['\u0000', '\u001f', ':'].some((char) => reference.includes(char)))
      assert.match(first, /native evidence dependency reference invalid/i);
  }

  const invalid = fixture();
  addOperationInputReference(invalid, { path: 'AGENT.sidecar.md', bytes: 0, sha256: 'a'.repeat(64) });
  assert.match(await blocked(invalid.root), /current local test input set invalid/i);
  assert.equal(present(invalid.root), false);
  const linked = fixture();
  repair.linkOutside(linked.root, '.agent/linked-dependencies');
  addOperationInputReference(linked, '.agent/linked-dependencies/proof.json');
  await denied(linked.root, /linked|invalid/i);
});

test('repair Source enumeration preserves default binding and observations while reusing one pass', () => {
  const f = fixture(),
    expected = releaseSourceBinding(f.root, true),
    pass = createRepairSourcePass();

  assert.deepEqual(releaseSourceBinding(f.root, true, pass), expected);
  assert.deepEqual(releaseSourceBinding(f.root, true, pass), expected);
  assert.ok(expected.observations);
  assert.equal(json(expected.observations.map(parseReleaseSourceObservation)), json(expected.observations));
});

for (const [name, directory, reason] of [
  [
    'a declared Source-tree overflow blocks inspection and planning before repair reservation',
    'packages/agent/source-enumerator-overflow',
    /Source enumeration exceeds bounded inventory/u,
  ],
  [
    'operation-tree inventory stops at the shared node limit before reserving repair state',
    base + '/oversized-tree',
    /bounded inventory/,
  ],
  ['operation JSON dependencies stop at the shared node limit for unique references', null, /bounded inventory/],
] as const)
  test(name, async () => {
    const f = fixture();

    if (directory) repair.overflow(f.root, directory);
    else
      save(f.root, base + '/queue-overflow.json', {
        schema: 'SyntheticOperationDependency/v1',
        inputs: Array.from(
          { length: 8192 },
          (_, index) => `.agent/work/native-repair-fixture/dependency-${String(index).padStart(5, '0')}.json`,
        ),
      });

    await denied(f.root, reason);
  });

test('completed-reset current test input overflow blocks without changing namespace, custody or release state', async () => {
  const f = fixture();

  await reset(f);
  repair.overflow(f.root, '.tmp/current-test-inputs/overflow');
  const currentInputs = ['.tmp/current-test-inputs/overflow'];

  const tests = {
    schema: 'VidaLocalReleaseTests/v1',
    operation_id: op,
    version: '0.1.2',
    tests: f.laneLogs.map((entry) => ({ ...entry, inputs: currentInputs, input_binding: 'c'.repeat(64) })),
  };

  save(f.root, base + '/tests.json', tests);

  const before = snapshot(f.root);
  assert.match(await blocked(f.root), /Source enumeration exceeds bounded inventory/u);
  await Promise.resolve(assert.rejects(() => apply(f.root), /Source enumeration.*bounded inventory/i));
  assert.deepEqual(snapshot(f.root), before);
});

test.each([
  [null, 'current local test lane invalid'],
  [{ lane: 42 }, 'current local test lane invalid'],
  [{ lane: '' }, 'current local test lanes differ'],
] as const)('completed reset denies malformed lane %j before changing repair custody', async (entry, message) => {
  const f = fixture({ tests: false, assurance: false });

  await reset(f);
  save(f.root, base + '/tests.json', {
    schema: 'VidaLocalReleaseTests/v1',
    operation_id: op,
    version: '0.1.2',
    tests: [entry, ...f.laneLogs.slice(1)],
  });
  const before = snapshot(f.root);
  assert.equal(await blocked(f.root), 'Local release: ' + message);
  assert.deepEqual(snapshot(f.root), before);
});

test('fixed repair removes only three stale qualification joins and preserves sealed custody and protected bytes', async () => {
  const f = fixture();
  assert.equal((await inspectRepair(f.root)).status, 'stale_qualification_repairable');

  await reset(f);
  joins(f.root, false);
  repair.checkProtected(f);
  assert.equal((await apply(f.root)).status, awaiting);
  assert.equal((await inspectRepair(f.root)).status, awaiting);
});

test('resume accepts only an exact absent postimage after interruption at each removal', async () => {
  for (const stoppedAt of ['tests_effect', 'source_seal_effect', 'assurance_effect']) {
    const f = fixture();

    await repair.interrupt(f.root, stoppedAt);
    assert.equal((await apply(f.root)).status, awaiting);
    joins(f.root, false);
  }
});

for (const stoppedAt of [
  'tests_pending',
  'tests_removed',
  'source_seal_pending',
  'source_seal_removed',
  'assurance_pending',
  'assurance_removed',
]) {
  test(`fresh process resumes persisted ${stoppedAt} phase`, async () => {
    const f = fixture();

    await repair.interrupt(f.root, stoppedAt);
    assert.equal(load(f.root, repairRoot + '/state.json').phase, stoppedAt);
    const result = repair.resumeInFreshProcess(f.root);
    assert.equal(result.error, undefined);
    assert.equal(result.signal, null);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(parseRecord(result.stdout).status, awaiting);
    joins(f.root, false);
  });
}

test('missing assurance stays absent and foreign current seals are reported as GAPs without reservation', async () => {
  const f = fixture({ assurance: false });
  assert.equal((await inspectRepair(f.root)).status, 'stale_qualification_repairable');
  await plan(f.root);
  const result = await apply(f.root);
  assert.equal(result.status, 'awaiting_new_qualification');
  assert.equal(present(f.root, base + '/assurance.json'), false);
  const reserved = fixture();
  const seal = load(reserved.root, base + '/source-seal.json');
  seal.source_binding = sha(JSON.stringify(releaseSourceBinding(reserved.root).entries));
  seal.sealed_fingerprint = sha(
    JSON.stringify([stringField(seal, 'source_binding'), stringField(seal, 'tarball_sha256')]),
  );
  save(reserved.root, base + '/source-seal.json', seal);
  assert.equal((await inspectRepair(reserved.root)).status, 'blocked');
  assert.equal(present(reserved.root), false);
});

for (const [name, paired] of [
  ['public planning preserves UNKNOWN and both paired-lock close failures without reserving', true],
  ['paired repair locks attempt both closes after undefined work failure and preserve a lone close error', false],
] as const)
  test(name, () =>
    withCloseFailures(paired, async ({ f, marker, original, attempts, workerCloseError, admissionCloseError }) => {
      const outcome = await outcomeOf(() =>
        paired
          ? plan(f.root)
          : withReleaseRepairLocks(f.root, op, () => {
              throw undefined;
            }),
      );

      assert.equal(outcome.threw, true);
      assert.ok(outcome.error instanceof AggregateError);
      const failures = flattenErrors(outcome.error);
      assert.deepEqual(attempts, ['worker', 'admission']);

      if (paired) {
        assert.equal(failures.length, 3);
        assert.match(String(failures[0]), /partial or foreign repair namespace is UNKNOWN/);
        assert.equal(failures[1], workerCloseError);
        assert.equal(failures[2], admissionCloseError);

        for (const file of ['plan.json', 'state.json']) assert.equal(present(f.root, repairRoot + '/' + file), false);
        assert.deepEqual(read(f.root, marker), original);
        repair.checkProtected(f);
      } else {
        assert.deepEqual(failures, [undefined, workerCloseError]);
        attempts.length = 0;
        const success = await outcomeOf(() => withReleaseRepairLocks(f.root, op, () => ({ completed: true })));
        assert.equal(success.threw, true);
        assert.equal(success.error, workerCloseError);
        assert.deepEqual(attempts, ['worker', 'admission']);
      }
    }),
  );

for (const lockName of ['admission', 'operation']) {
  for (const contender of ['repair', 'test-evidence', 'source-seal', 'assurance'] as const) {
    test(`${contender} rejects an occupied ${lockName} lock without changing owned bytes`, async () => {
      const f = fixture();
      await plan(f.root);

      const before = snapshot(f.root);
      const held = lockName === 'admission' ? admissionMutex(f.root) : operationMutex(f.root, op);

      try {
        assert.ok(held);

        if (contender === 'repair') await Promise.resolve(assert.rejects(() => apply(f.root), /busy|locked/i));
        else assert.throws(repair.writers(f.root)[contender], /busy|locked/i);
      } finally {
        held?.close();
      }

      assert.deepEqual(snapshot(f.root), before);
      assert.equal((await inspectRepair(f.root)).status, 'custody');
    });
  }
}

test('proof writers deny active and incomplete UNKNOWN resets before writing', async () => {
  for (const incomplete of [false, true]) {
    const f = fixture();
    await plan(f.root);

    if (incomplete) rmSync(path.join(f.root, base + '/native-delivery-evidence/custody/seal.json'));

    for (const action of Object.values(repair.writers(f.root)))
      assert.throws(action, /active|UNKNOWN|custody|missing/i);
    joins(f.root, true);
  }
});

test('completed reset allows the actual current proof writers under the same locks', async () => {
  const f = fixture({ tests: false, assurance: false });
  await reset(f);
  assert.ok(read(f.root, 'AGENT.sidecar.md').length);
  recordLocalTestEvidence({
    ...input(f.root),
    tests: f.laneLogs,
  });
  const sealed = writeLocalSourceSeal(input(f.root));
  assert.equal(sealed.status, 'sealed_awaiting_assurance');

  const reviews = repair.currentReviews(f);
  assert.equal(
    recordLocalAssurance({
      ...input(f.root),
      scope_path: '.agent/work/native-repair-fixture/scope.json',
      clear_work_id: 'native-repair-fixture',
      repository_id: 'vida-agent',
      project_id: 'agent',
      reviews,
    }).status,
    'joined',
  );
  assert.equal((await inspectRepair(f.root)).status, 'awaiting_new_qualification');
});

test('source or dependency drift, installing state, malformed seals and partial custody remain blocked', async () => {
  const drift = fixture();
  await plan(drift.root);
  write(drift.root, 'AGENT.sidecar.md', '# changed after frozen plan\n');
  await Promise.resolve(assert.rejects(() => apply(drift.root), /changed/));
  assert.equal(present(drift.root, base + '/tests.json'), true);

  const linkedSource = fixture();
  repair.linkOutside(linkedSource.root, 'packages/agent/linked-source');
  assert.match(await blocked(linkedSource.root), /linked source/i);
  assert.equal(present(linkedSource.root), false);
  const installing = fixture();
  const release = load(installing.root, base + '/release.json');
  release.install_started = '2026-10-06T01:00:00Z';
  save(installing.root, base + '/release.json', release);
  save(installing.root, '.agent/work/agent-local-release/pending.json', release);
  assert.equal((await inspectRepair(installing.root)).status, 'blocked');

  const partial = fixture();
  await plan(partial.root);
  rmSync(path.join(partial.root, base + '/native-delivery-evidence/custody/seal.json'));
  await Promise.resolve(assert.rejects(() => apply(partial.root), /custody|missing|path/));
  assert.equal(present(partial.root, base + '/tests.json'), true);

  const unsafe = fixture();
  await plan(unsafe.root);
  rmSync(path.join(unsafe.root, base + '/assurance.json'));
  mkdirSync(path.join(unsafe.root, base + '/assurance.json'));
  await Promise.resolve(assert.rejects(() => apply(unsafe.root), /unsafe|regular|directory/));
  assert.equal(present(unsafe.root, base + '/assurance.json'), true);
});

test('evidence added after custody is never deleted or absorbed by a frozen repair', async () => {
  const f = fixture();
  await plan(f.root);
  const lateEvidence = base + '/late-result.json';
  write(f.root, lateEvidence, json({ schema: 'SyntheticLateResult/v1', status: 'observed' }));
  await Promise.resolve(assert.rejects(() => apply(f.root), /dependency.*changed|membership/i));
  assert.equal(present(f.root, lateEvidence), true);

  for (const name of ['tests.json', 'source-seal.json', 'assurance.json'])
    assert.equal(present(f.root, base + '/' + name), true);
});

test('strict fixed-kind routing rejects extra fields and unknown kinds before acquiring locks', async () => {
  const { root } = fixture();
  const args = ['--mode', 'inspect', '--project-root', root, '--operation', op];

  for (const [kind, extra] of [
    ['native-delivery-evidence', ['--unexpected', 'value']],
    ['native-delivery-evidence-unknown', []],
  ] as const) {
    const run = () => runReconcileArtifacts(['--kind', kind, ...args, ...extra]);

    if (extra.length) await Promise.resolve(assert.rejects(run, /arguments invalid/));
    else await Promise.resolve(assert.rejects(run));
    const held = operationMutex(root, op);
    assert.ok(held);
    held.close();
  }
});

test('a source seal that is still current is not eligible for stale reset', async () => {
  const f = fixture();
  repair.installCurrentSeal(f);
  assert.equal((await inspectRepair(f.root)).status, 'blocked');
  assert.equal(present(f.root), false);
});
