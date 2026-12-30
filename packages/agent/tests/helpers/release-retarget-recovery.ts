import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { spyOn } from 'bun:test';
import * as safeFilesystem from '@openclaw/fs-safe/root';
import JSZip from 'jszip';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as retargetOwner from '../../bin/repair-release-retarget.ts';
import {
  releaseSourceBinding,
  releaseState,
  operationMutex,
  admissionMutex,
  assertReleaseRetargetSettled,
} from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import {
  planReleaseRetarget,
  applyReleaseRetarget,
  inspectReleaseRetarget,
  runReleaseRetarget,
} from '../../bin/repair-release-retarget.ts';
import {
  reserveReleaseWorker,
  claimReleaseWorker,
  withReleaseAdmission,
} from '../../../../tooling/agent/release-local.ts';
import {
  testInputBinding,
  verifyLocalReleaseTests,
  verifyLocalReleaseAssurance,
} from '../../../../tooling/agent/release-assurance.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import {
  recordCIDeliveryRequest,
  validateCIDeliveryObservation,
  verifyCIDeliveryEvidence,
  downloadGitHubCIDelivery,
  observeGitHubCIDelivery,
} from '../../../../tooling/agent/release-ci-evidence.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type RetargetCase,
  pending,
  folder,
  archive,
  type RetargetFixture,
  operation,
  version,
  type CIObservationInput,
  successful,
  testFile,
  mockedFetch,
  fetchURL,
} from './release-retarget-core.ts';
import { fixture, plan } from './release-retarget-fixture.ts';
import { ciContext } from './release-retarget-ci.ts';
import { read, obj, typedFixtureIO, fixtureRecord } from './release-retarget-data.ts';
import {
  write,
  requestForCI,
  readCandidateWithoutSourceDist,
  readCandidate,
  malformedObservation,
  retargetPlan,
  ciCandidateForRequest,
} from './release-retarget-candidate.ts';
import { commitFixture } from './release-retarget-git.ts';
import { ciRecord } from './release-retarget-zip.ts';
import { githubTransportFixture } from './release-retarget-transport.ts';

const recoveryCases: RetargetCase[] = [];

async function plannedRecoveryFixture(options?: Parameters<typeof fixture>[0]) {
  const value = await fixture(options);
  await value.stage();
  await plan(value);

  return value;
}

recoveryCases.push([
  'CI request retry preserves custody and Source changes keep the original operation',
  async () => {
    const value = await fixture(),
      args = { ...value.input, context: ciContext, target: 'bun-linux-x64' };

    const before = read(value.root, pending),
      request = recordCIDeliveryRequest(args);

    assert.deepEqual(recordCIDeliveryRequest(args), request);

    const relative = folder + '/ci/' + request.request_id + '/request.json',
      saved = read(value.root, relative);

    write(value.root, 'tooling/agent/release-ci-evidence.ts', 'changed in-scope repository consumer');
    const amended = recordCIDeliveryRequest(args);
    assert.notEqual(amended.request_id, request.request_id);
    assert.equal(amended.operation_id, request.operation_id);
    assert.deepEqual(read(value.root, relative), saved);
    assert.deepEqual(read(value.root, pending), before);
  },
]);

recoveryCases.push([
  'CI request partial first write is UNKNOWN and never overwritten',
  async () => {
    const value = await fixture(),
      args = { ...value.input, context: ciContext, target: 'bun-linux-x64' };

    const request = recordCIDeliveryRequest(args),
      relative = folder + '/ci/' + request.request_id + '/request.json';

    write(value.root, relative, '{partial');
    assert.throws(() => recordCIDeliveryRequest(args), /partial or changed/);
    assert.equal(read(value.root, relative).toString(), '{partial');
    assert.throws(
      () => requestForCI({ ...args, context: { ...ciContext, project_ids: ['agent', 'agent'] } }),
      /project/,
    );
  },
]);

recoveryCases.push([
  'candidate view reads sealed archive bytes without Source dist and requires exact publication',
  async () => {
    const value = await fixture();
    await value.stage();
    const candidate = readCandidateWithoutSourceDist(value.input);
    assert.equal(existsSync(path.join(value.root, 'packages/agent/dist')), true);
    assert.equal(sha(readFileSync(candidate.asset.path)), candidate.manifest.asset.sha256);
    assert.throws(() => readCandidate({ ...value.input, published: true }), /published candidate/);
    await plan(value);
    await applyReleaseRetarget(value.input);
    assert.equal(readCandidateWithoutSourceDist({ ...value.input, published: true }).archive_sha256, sha(value.bytes));
  },
]);

recoveryCases.push([
  'completed retarget handoff checks the canonical archive once and refuses changed bytes',
  async () => {
    const value = await fixture();
    const { root } = value;
    await value.stage();
    await plan(value);
    await applyReleaseRetarget(value.input);
    const sourceBinding = releaseSourceBinding(root).source_binding;
    const commit = commitFixture(root);

    const committedSource = releaseArtifacts.readCommittedReleaseEvidence(root, commit, {
      expectedSourceBinding: sourceBinding,
    });

    const canonical = path.join(root, archive);
    const originalOpen = nodeFs.openSync;
    let archiveReads = 0;

    const opened = spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
      if (args[0] === canonical) archiveReads++;

      return originalOpen(...args);
    });

    try {
      const result = await retargetOwner.verifyCompletedReleaseRetargetHandoff(value.input);
      assert.equal(result?.current_archive_sha256, sha(value.bytes));
      assert.equal(archiveReads, 1);
      write(root, 'packages/agent/lib.js', 'working-tree drift');
      assert.deepEqual(
        await retargetOwner.verifyCompletedReleaseRetargetHandoff({ ...value.input, committedSource }),
        result,
      );
      assert.equal(archiveReads, 2);
      await assert.rejects(
        retargetOwner.verifyCompletedReleaseRetargetHandoff({
          ...value.input,
          sourceRoot: root,
          committedSource,
        }),
        /committed retarget Source belongs to another repository/,
      );
    } finally {
      opened.mockRestore();
    }

    const journal = read(root, folder + '/release.json');
    const changed = Buffer.from(value.bytes);
    changed.writeUInt8(changed.readUInt8(0) ^ 1, 0);
    writeFileSync(canonical, changed);
    await assert.rejects(
      retargetOwner.verifyCompletedReleaseRetargetHandoff({ ...value.input, committedSource }),
      /completed retarget archive afterimage differs/,
    );
    assert.deepEqual(read(root, folder + '/release.json'), journal);
    assert.deepEqual(readFileSync(canonical), changed);
  },
]);

recoveryCases.push([
  'staging rejects current Source build inputs omitted from the frozen candidate and retains UNKNOWN reservation',
  async () => {
    const value = await fixture(),
      candidateBefore = obj(value.root, '.tmp/candidate.json');

    write(value.root, 'packages/agent/src/omitted-current.ts', 'export const omittedCurrent = true;\n');
    const currentSourceBinding = releaseSourceBinding(value.root).source_binding;
    write(value.root, '.tmp/candidate.json', {
      ...candidateBefore,
      source_binding: currentSourceBinding,
    });
    value.original.source_binding = currentSourceBinding;
    write(value.root, folder + '/release.json', value.original);
    assert.deepEqual(obj(value.root, '.tmp/candidate.json').pack_metadata, candidateBefore.pack_metadata);

    await assert.rejects(value.stage(), /complete build input inventory/);
    const reserved = path.join(value.root, folder + '/retarget/candidate');
    assert.equal(existsSync(reserved), true);
    assert.equal(existsSync(path.join(reserved, 'seal.json')), false);
    assert.equal(sha(readFileSync(path.join(reserved, 'archive.tgz'))), sha(value.bytes));
    assert.deepEqual(obj(value.root, folder + '/release.json'), value.original);
  },
]);

function writeRecoveryEvidence(
  value: RetargetFixture,
  prefix: string,
  command: string,
  inputs = ['packages/agent/lib.js'],
) {
  const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
    const file = prefix + lane + '.json';
    write(value.root, file, { exit_code: 0, command, started_at: 'a', completed_at: 'b' });

    return {
      lane,
      path: file,
      inputs,
      input_binding: testInputBinding(value.root, inputs),
      sha256: sha(read(value.root, file)),
    };
  });

  write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });

  return tests;
}

recoveryCases.push([
  'CI portable observation joins current synthetic state but never manufactures Runtime proof',
  async () => {
    const value = await plannedRecoveryFixture();
    await applyReleaseRetarget(value.input);
    const proof = ciRecord(value);
    let calls = 0;

    const result = await verifyCIDeliveryEvidence({
      ...value.input,
      version,
      ci: {
        request_id: proof.request.request_id,
        profile: proof.profile,
        observe: async ({ request, candidate }: CIObservationInput) => {
          calls++;
          assert.deepEqual(request, proof.request);
          assert.equal(candidate.archive_sha256, sha(value.bytes));

          return proof.observation;
        },
      },
    });

    assert.equal(calls, 1);
    assert.equal(result.operation_id, operation);
    assert.equal(result.source_binding, proof.request.source_binding);
    writeRecoveryEvidence(value, '.tmp/ci-local-', 'synthetic agent-state observation');
    assert.equal(
      (
        await verifyLocalReleaseTests({
          ...value.input,
          version,
          ci: { request_id: proof.request.request_id, profile: proof.profile, observe: async () => proof.observation },
        })
      ).source_binding,
      proof.request.source_binding,
    );

    for (const unavailable of [undefined, null]) {
      await Promise.resolve(
        assert.rejects(
          verifyCIDeliveryEvidence({ ...value.input, version, ci: unavailable }),
          /actual trusted controller/,
        ),
      );
    }

    for (const malformed of [null, undefined, { schema: 'VidaCIDeliveryObservation/v1' }, [], true]) {
      await Promise.resolve(
        assert.rejects(
          verifyCIDeliveryEvidence({
            ...value.input,
            version,
            ci: {
              request_id: proof.request.request_id,
              profile: proof.profile,
              observe: async () => malformedObservation(malformed),
            },
          }),
          /contract fields/,
        ),
      );
    }
  },
]);

recoveryCases.push([
  'CI wrong issuer checks payload Source target and run bindings deny without effects',
  async () => {
    const value = await fixture();
    await value.stage();

    const proof = ciRecord(value),
      validate = (changes: Partial<ReturnType<typeof ciRecord>>) =>
        validateCIDeliveryObservation({ ...proof, ...changes });

    assert.throws(() => validate({ observation: { ...proof.observation, issuer: 'foreign' } }), /observation/);
    assert.throws(() => validate({ observation: { ...proof.observation, conclusion: 'UNKNOWN' } }), /observation/);
    assert.throws(
      () => validate({ observation: { ...proof.observation, checks: [{ id: 'native-build', status: 'passed' }] } }),
      /checks/,
    );
    assert.throws(() => validate({ profile: { ...proof.profile, required_checks: ['native-build'] } }), /checks/);

    for (const field of ['run_id', 'source_binding', 'archive_sha256', 'manifest_sha256', 'payload_id', 'target']) {
      const result = typedFixtureIO(proof.observation.result_bytes.toString('utf8'), fixtureRecord);
      result[field] = 'foreign';
      assert.throws(
        () => validate({ observation: { ...proof.observation, result_bytes: Buffer.from(json(result)) } }),
        /differs/,
      );
    }

    const checks = proof.observation.checks.map((item) => ({ ...item, status: 'skipped' }));
    assert.throws(() => validate({ observation: { ...proof.observation, checks } }), /skipped/);
    assert.deepEqual(read(value.root, archive), value.oldBytes);
  },
]);

recoveryCases.push([
  'CI observation failure and candidate drift preserve the existing operation and evidence',
  async () => {
    const value = await plannedRecoveryFixture();
    await applyReleaseRetarget(value.input);

    const proof = ciRecord(value),
      before = read(value.root, folder + '/release.json');

    await Promise.resolve(
      assert.rejects(
        verifyCIDeliveryEvidence({
          ...value.input,
          version,
          ci: {
            request_id: proof.request.request_id,
            profile: proof.profile,
            observe: async () => {
              throw Error('UNKNOWN provider effect');
            },
          },
        }),
        /UNKNOWN/,
      ),
    );
    write(value.root, 'packages/agent/lib.js', 'changed Source');
    await Promise.resolve(
      assert.rejects(
        verifyCIDeliveryEvidence({
          ...value.input,
          version,
          ci: { request_id: proof.request.request_id, profile: proof.profile, observe: async () => proof.observation },
        }),
        /Source differs/,
      ),
    );
    assert.deepEqual(read(value.root, folder + '/release.json'), before);
  },
]);

recoveryCases.push([
  'CI asynchronous observation rechecks bytes and isolates candidate mutation',
  async () => {
    const value = await plannedRecoveryFixture();
    await applyReleaseRetarget(value.input);
    const proof = ciRecord(value);

    const ci = {
      request_id: proof.request.request_id,
      profile: proof.profile,
      observe: async ({ request, candidate }: CIObservationInput) => {
        request.version = '0.1.999';
        candidate.archive_sha256 = 'forged';

        return proof.observation;
      },
    };

    assert.equal(
      (await verifyCIDeliveryEvidence({ ...value.input, version, ci })).source_binding,
      proof.request.source_binding,
    );
    ci.observe = async () => {
      write(value.root, 'packages/agent/lib.js', 'changed while awaiting CI');

      return proof.observation;
    };

    await Promise.resolve(assert.rejects(verifyCIDeliveryEvidence({ ...value.input, version, ci }), /input changed/));
  },
]);

for (const changed of ['log', 'proof', 'input'])
  recoveryCases.push([
    'CI await rejects changed local ' + changed + ' evidence',
    async () => {
      const value = await plannedRecoveryFixture();
      await applyReleaseRetarget(value.input);

      const proof = ciRecord(value),
        input = '.tmp/operational-input.json';

      write(value.root, input, { state: 'known' });

      const tests = writeRecoveryEvidence(value, '.tmp/await-', 'synthetic state', [input]);
      const before = read(value.root, folder + '/release.json');
      await Promise.resolve(
        assert.rejects(
          verifyLocalReleaseTests({
            ...value.input,
            version,
            ci: {
              request_id: proof.request.request_id,
              profile: proof.profile,
              observe: async () => {
                if (changed === 'log') {
                  const firstTest = tests[0];

                  if (!firstTest) throw new Error('Expected a first test receipt.');
                  write(value.root, firstTest.path, { exit_code: 1 });
                }

                if (changed === 'proof') write(value.root, folder + '/tests.json', '{}');

                if (changed === 'input') write(value.root, input, { state: 'changed' });

                return proof.observation;
              },
            },
          }),
          /Local test (evidence|input) changed/,
        ),
      );
      assert.deepEqual(read(value.root, folder + '/release.json'), before);
    },
  ]);

recoveryCases.push([
  'same operation preserves pointers, fields, old receipts and lost-ack identity',
  async () => {
    for (const success of [false, true]) {
      const value = await fixture({ success }),
        { root } = value;

      const pointer = read(root, pending),
        prior = success ? read(root, successful) : null;

      assert.equal((await inspectReleaseRetarget(value.input)).status, 'requires_staged_candidate');
      await value.stage();
      await value.stage();
      await plan(value);
      assert.throws(() => assertReleaseRetargetSettled(root, operation), /active/);
      assert.equal((await applyReleaseRetarget(value.input)).qualified, false);
      assert.equal((await applyReleaseRetarget(value.input)).status, 'complete');
      assert.deepEqual(read(root, pending), pointer);

      if (success) assert.deepEqual(read(root, successful), prior);
      else assert.equal(existsSync(path.join(root, successful)), false);
      const after = obj(root, folder + '/release.json');

      for (const [key, val] of Object.entries(value.original))
        if (!['pack_metadata', 'source_binding', 'tarball_sha256'].includes(key)) assert.deepEqual(after[key], val);
      assert.deepEqual(read(root, archive), value.bytes);
      const frozen = retargetPlan(root);

      for (const entry of frozen.custody) assert.equal(sha(read(root, entry.copy)), entry.sha256);
      assert.ok(frozen.custody.some((entry) => entry.path === '.tmp/old-input.json'));
      assertReleaseRetargetSettled(root, operation);
      const terminalJournal = read(root, folder + '/release.json');
      let launches = 0;
      // This uninitialized legacy fixture has no durable .vida custody row; the direct adapter must deny.
      await assert.rejects(
        reserveReleaseWorker(root, operation, () => {
          launches++;

          return 778899;
        }),
        /Legacy release worker launch lacks durable service custody; preserve the operation\./,
      );
      await assert.rejects(
        claimReleaseWorker(root, operation, 778899),
        /Legacy release worker claim lacks durable service custody; preserve the operation\./,
      );
      assert.equal(launches, 0);
      assert.deepEqual(read(root, folder + '/release.json'), terminalJournal);
      assertReleaseRetargetSettled(root, operation);
      assert.equal((await applyReleaseRetarget(value.input)).status, 'complete');
    }
  },
]);

for (const boundary of ['archive_effect', 'archive', 'release_effect', 'release'])
  recoveryCases.push([
    'resume recognizes only retained known phase after ' + boundary,
    async () => {
      const value = await plannedRecoveryFixture();
      await Promise.resolve(
        assert.rejects(
          applyReleaseRetarget(value.input, {
            onPhase: (phase) => {
              if (phase === boundary) throw Error('fault');
            },
          }),
          /fault/,
        ),
      );
      assert.throws(() => assertReleaseRetargetSettled(value.root, operation), /active/);
      assert.equal((await applyReleaseRetarget(value.input)).status, 'complete');
      assert.deepEqual(read(value.root, archive), value.bytes);
    },
  ]);

async function resumeRecovery(value: RetargetFixture) {
  const phases: string[] = [];

  const result = await applyReleaseRetarget(value.input, {
    onPhase: (phase) => {
      phases.push(phase);
    },
  });

  return { status: result.status, phases };
}

recoveryCases.push([
  'retarget refuses release Journal drift after archive acknowledgement',
  async () => {
    const value = await plannedRecoveryFixture({ success: true });
    const release = folder + '/release.json';
    const state = folder + '/retarget/state.json';
    const before = read(value.root, release);
    const pendingBefore = read(value.root, pending);
    const successfulBefore = read(value.root, successful);
    const changed = Buffer.concat([before, Buffer.from(' ')]);
    await assert.rejects(
      applyReleaseRetarget(value.input, {
        onPhase: (phase) => {
          if (phase === 'archive') write(value.root, release, changed);
        },
      }),
      /repair input changed: .*release\.json/,
    );
    assert.deepEqual(read(value.root, archive), value.bytes);
    assert.deepEqual(read(value.root, release), changed);
    assert.equal(obj(value.root, state).phase, 'archive');
    assert.deepEqual(read(value.root, pending), pendingBefore);
    assert.deepEqual(read(value.root, successful), successfulBefore);
    await assert.rejects(applyReleaseRetarget(value.input), /release UNKNOWN/);
    write(value.root, release, before);
    const { status, phases } = await resumeRecovery(value);
    assert.equal(status, 'complete');
    assert.deepEqual(phases, ['release_effect', 'release']);
  },
]);

recoveryCases.push([
  'retarget refuses archive drift after release acknowledgement',
  async () => {
    const value = await plannedRecoveryFixture();
    const state = folder + '/retarget/state.json';
    const changed = Buffer.from('foreign archive fixture bytes');
    await assert.rejects(
      applyReleaseRetarget(value.input, {
        onPhase: (phase) => {
          if (phase === 'release') write(value.root, archive, changed);
        },
      }),
      /repair input changed: .*tgz/,
    );
    assert.equal(obj(value.root, state).phase, 'release');
    assert.deepEqual(read(value.root, archive), changed);
    assert.deepEqual(obj(value.root, folder + '/release.json'), retargetPlan(value.root).release_after);
    await assert.rejects(applyReleaseRetarget(value.input), /archive UNKNOWN/);
    write(value.root, archive, value.bytes);
    const { status, phases } = await resumeRecovery(value);
    assert.equal(status, 'complete');
    assert.deepEqual(phases, []);
  },
]);

recoveryCases.push([
  'retarget receipts cannot consume their own repair staging as an input',
  async () => {
    const value = await fixture();
    await value.stage();
    const staging = folder + '/retarget';
    write(value.root, folder + '/input-receipt.json', { inputs: [staging + '/plan.json'] });
    await assert.rejects(plan(value), /receipt cannot reference repair staging/);
    assert.equal(existsSync(path.join(value.root, staging, 'plan.json')), false);
    assert.deepEqual(read(value.root, archive), value.oldBytes);
    assert.deepEqual(obj(value.root, folder + '/release.json'), value.original);
  },
]);

recoveryCases.push([
  'retarget rejects wrong publication bytes before custody acknowledgement',
  async () => {
    const value = await fixture();
    await value.stage();
    const publication = folder + '/retarget/custody/publication.tgz';
    const changed = Buffer.from('foreign custody fixture bytes');
    const open = safeFilesystem.root;
    let injected = false;

    const opened = spyOn(safeFilesystem, 'root').mockImplementation(async (...args) => {
      const handle = await open(...args);

      if (args[0] !== value.root) return handle;
      const copy = handle.copyIn.bind(handle);

      return Object.assign(handle, {
        async copyIn(...copyArgs: Parameters<typeof copy>) {
          await copy(...copyArgs);

          if (copyArgs[0] === publication) {
            write(value.root, publication, changed);
            injected = true;
          }
        },
      });
    });

    try {
      await assert.rejects(plan(value), /custody publication differs/);
    } finally {
      opened.mockRestore();
    }

    assert.ok(injected);
    assert.deepEqual(read(value.root, publication), changed);
    assert.deepEqual(read(value.root, archive), value.oldBytes);
    assert.deepEqual(obj(value.root, folder + '/release.json'), value.original);
    assert.equal(obj(value.root, folder + '/retarget/state.json').phase, 'planning');
    await assert.rejects(applyReleaseRetarget(value.input), /publication stage missing or changed/);
  },
]);

recoveryCases.push([
  'busy worker and admission deny before custody or effects',
  async () => {
    const value = await fixture();
    await value.stage();
    const worker = operationMutex(value.root, operation);

    if (!worker) throw new Error('Retarget operation lock was not acquired.');

    try {
      await Promise.resolve(assert.rejects(plan(value), /busy/));
      const module = new URL('../bin/local-release-artifacts.ts', pathToFileURL(testFile)).href;

      const child = spawnSync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          'const {operationMutex}=await import(process.env.VIDA_RETARGET_MODULE_URL); const db=operationMutex(process.env.VIDA_RETARGET_ROOT,process.env.VIDA_RETARGET_OPERATION); console.log(db ? "open" : "busy"); db?.close();',
        ],
        {
          encoding: 'utf8',
          windowsHide: true,
          env: {
            ...process.env,
            VIDA_RETARGET_MODULE_URL: module,
            VIDA_RETARGET_ROOT: value.root,
            VIDA_RETARGET_OPERATION: operation,
          },
        },
      );

      assert.equal(child.error, undefined);
      assert.equal(child.status, 0, child.stderr);
      assert.equal(child.stdout.trim(), 'busy');
    } finally {
      worker.close();
    }

    assert.equal(existsSync(path.join(value.root, folder + '/retarget/custody')), false);
    await plan(value);
    const admission = admissionMutex(value.root);

    try {
      await Promise.resolve(assert.rejects(applyReleaseRetarget(value.input), /locked|busy/i));
    } finally {
      admission.close();
    }

    assert.deepEqual(read(value.root, archive), value.oldBytes);
  },
]);

recoveryCases.push([
  'active, failed, UNKNOWN and installation-started original states deny',
  async () => {
    for (const status of ['running', 'failed', 'successful', 'UNKNOWN']) {
      const value = await fixture();
      write(value.root, folder + '/release.json', { ...value.original, status });
      await Promise.resolve(assert.rejects(value.stage(), /eligible|invalid/));
    }

    const value = await fixture();
    write(value.root, folder + '/release.json', { ...value.original, install_started: true });
    await Promise.resolve(assert.rejects(value.stage(), /eligible/));
  },
]);

recoveryCases.push([
  'existing partial candidate staging is preserved without overwrite',
  async () => {
    const partial = await fixture();
    mkdirSync(path.join(partial.root, folder + '/retarget/candidate'), { recursive: true });
    await Promise.resolve(assert.rejects(partial.stage(), /EEXIST/));
  },
]);

for (const target of ['candidate', 'custody', 'Source', 'pointer', 'archive', 'missing'])
  recoveryCases.push([
    target + ' drift remains UNKNOWN without overwrite',
    async () => {
      const value = await plannedRecoveryFixture();
      const frozen = retargetPlan(value.root);

      if (target === 'candidate') write(value.root, folder + '/retarget/candidate/archive.tgz', 'tamper');

      if (target === 'custody') {
        const firstCustody = frozen.custody[0];

        if (!firstCustody) throw new Error('Expected a first frozen custody entry.');
        write(value.root, firstCustody.copy, 'tamper');
      }

      if (target === 'Source') write(value.root, 'packages/agent/lib.js', 'changed Source');

      if (target === 'pointer') write(value.root, successful, { foreign: true });

      if (target === 'archive') write(value.root, archive, 'foreign archive');

      if (target === 'missing') rmSync(path.join(value.root, folder + '/retarget/custody/publication.tgz'));
      await Promise.resolve(assert.rejects(applyReleaseRetarget(value.input), /changed|differs|missing|UNKNOWN/));
      assert.deepEqual(obj(value.root, folder + '/release.json'), value.original);
    },
  ]);

recoveryCases.push([
  'admission rollback, source-input binding and CLI attribution stay narrow',
  async () => {
    const value = await fixture();
    await Promise.resolve(
      assert.rejects(
        withReleaseAdmission(value.root, () => {
          throw Error('rollback');
        }),
        /rollback/,
      ),
    );
    await withReleaseAdmission(value.root, () => 1);
    assert.throws(() => releaseState(path.join(value.root, folder + '/release.json') + '/escape'));
    await Promise.resolve(
      assert.rejects(
        runReleaseRetarget(
          [
            '--kind',
            'release-retarget',
            '--mode',
            'apply',
            '--project-root',
            value.root,
            '--operation',
            operation,
            '--actor',
            'unfrozen',
          ],
          {},
        ),
        /retarget arguments differ from declaration/,
      ),
    );
    await value.stage();
    await plan(value);
    const before = testInputBinding(value.root, ['packages/agent/lib.js']);
    write(value.root, 'packages/agent/lib.js', 'changed');
    assert.notEqual(testInputBinding(value.root, ['packages/agent/lib.js']), before);
    await Promise.resolve(
      assert.rejects(
        runReleaseRetarget(
          ['--kind', 'release-retarget', '--mode', 'apply', '--project-root', value.root, '--operation', operation],
          {},
        ),
        /frozen/,
      ),
    );
    await Promise.resolve(
      assert.rejects(
        runReleaseRetarget(
          ['--kind', 'release-retarget', '--mode', 'inspect', '--project-root', value.root, '--operation', '../escape'],
          {},
        ),
        /invalid/,
      ),
    );
  },
]);

recoveryCases.push([
  'successful local logs never replace trusted CI/CD delivery evidence',
  async () => {
    const value = await fixture();
    writeRecoveryEvidence(value, '.tmp/log-', 'inert observation');
    await Promise.resolve(
      assert.rejects(verifyLocalReleaseTests({ ...value.input, version, ci: undefined }), /GAP-VIDA-CI-DELIVERY-001/),
    );
  },
]);

recoveryCases.push([
  'public fixed kind is read-only and missing initial ACK resumes only unchanged preimages',
  async () => {
    const value = await fixture();
    const { runReconcileArtifacts } = await import('../../bin/reconcile-artifacts.ts');

    const result = await runReconcileArtifacts([
      '--kind',
      'release-retarget',
      '--mode',
      'inspect',
      '--project-root',
      value.root,
      '--operation',
      operation,
    ]);

    if (!isObjectValue(result) || result === null || !('status' in result))
      throw new Error('Fixed reconcile inspect result has no status.');
    assert.equal(result.status, 'requires_staged_candidate');
    assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
    await value.stage();
    await plan(value);
    rmSync(path.join(value.root, folder + '/retarget/state.json'));
    assert.throws(() => assertReleaseRetargetSettled(value.root, operation), /missing phase/);
    assert.equal((await applyReleaseRetarget(value.input)).status, 'complete');
  },
]);

async function expectUnchangedRepair(value: RetargetFixture, reason: RegExp) {
  const files = [
    archive,
    folder + '/release.json',
    folder + '/retarget/state.json',
    folder + '/retarget/plan.json',
    folder + '/retarget/custody/publication.tgz',
  ];

  const snapshot = () => files.map((file) => (existsSync(path.join(value.root, file)) ? read(value.root, file) : null));
  const before = snapshot();
  await assert.rejects(applyReleaseRetarget(value.input), reason);
  assert.deepEqual(snapshot(), before);
}

recoveryCases.push([
  'mixed release effect before archive ACK and self-consistent forged field changes deny',
  async () => {
    const copied = await plannedRecoveryFixture();
    write(copied.root, archive, copied.bytes);
    write(copied.root, folder + '/release.json', retargetPlan(copied.root).release_after);
    await expectUnchangedRepair(copied, /publication stage missing or changed/);

    const moved = await plannedRecoveryFixture();
    await assert.rejects(
      applyReleaseRetarget(moved.input, {
        onPhase: (phase) => {
          if (phase === 'archive_effect') throw Error('interrupt before ACK');
        },
      }),
      /interrupt before ACK/,
    );
    assert.equal(existsSync(path.join(moved.root, folder + '/retarget/custody/publication.tgz')), false);
    const phasePath = folder + '/retarget/state.json';
    const custody = obj(moved.root, phasePath);
    const { digest: _custodyDigest, ...reservation } = custody;
    rmSync(path.join(moved.root, phasePath));
    await expectUnchangedRepair(moved, /missing phase after effects/);

    for (const [phase, reason] of [
      ['planning', /planning phase effects UNKNOWN/],
      ['release', /mixed repair phase UNKNOWN/],
      ['complete', /complete postcondition changed/],
    ] as const) {
      const body = { ...reservation, phase };
      write(moved.root, phasePath, { ...body, digest: sha(json(body)) });
      await expectUnchangedRepair(moved, reason);
    }

    write(moved.root, phasePath, custody);
    write(moved.root, folder + '/release.json', retargetPlan(moved.root).release_after);
    await expectUnchangedRepair(moved, /mixed repair phase UNKNOWN/);

    const forged = await plannedRecoveryFixture();
    const { digest: _digest, ...body } = retargetPlan(forged.root);
    body.release_after.elapsed_ms = 99;
    const digest = sha(json(body));
    write(forged.root, folder + '/retarget/plan.json', { ...body, digest });
    await expectUnchangedRepair(forged, /planning reservation differs/);

    const statePath = folder + '/retarget/state.json';
    const { digest: _stateDigest, ...state } = obj(forged.root, statePath);
    state.plan_digest = digest;
    state.release_after_sha256 = sha(json(body.release_after));
    write(forged.root, statePath, { ...state, digest: sha(json(state)) });
    await expectUnchangedRepair(forged, /frozen three-field continuity differs/);
  },
]);

for (const boundary of ['planning', 'custody_reserved', 'custody_ready'])
  recoveryCases.push([
    'planning reservation excludes workers and incomplete custody is never reconstructed (' + boundary + ')',
    async () => {
      const value = await fixture();
      await value.stage();
      let launches = 0;
      await assert.rejects(
        planReleaseRetarget(
          { ...value.input, actor: 'isolated human controller' },
          {
            onPhase: async (phase) => {
              if (phase !== boundary) return;
              // The legacy adapter remains fail-closed; the local assurance check still verifies the retarget gate.
              await Promise.resolve(
                assert.rejects(
                  reserveReleaseWorker(value.root, operation, () => {
                    launches++;

                    return 11;
                  }),
                  /Legacy release worker launch lacks durable service custody; preserve the operation\./,
                ),
              );
              await Promise.resolve(
                assert.rejects(verifyLocalReleaseTests({ ...value.input, version, ci: undefined }), /active/),
              );
              throw Error('planning fault');
            },
          },
        ),
        /planning fault/,
      );
      assert.equal(launches, 0);
      assert.deepEqual(read(value.root, archive), value.oldBytes);

      if (boundary === 'planning') {
        assert.equal(existsSync(path.join(value.root, folder + '/retarget/custody')), false);
        await plan(value);
        assert.equal((await applyReleaseRetarget(value.input)).status, 'complete');
      } else if (boundary === 'custody_reserved') {
        await Promise.resolve(assert.rejects(plan(value), /partial custody/));
        await Promise.resolve(assert.rejects(applyReleaseRetarget(value.input), /missing/));
        assert.equal(existsSync(path.join(value.root, folder + '/retarget/custody/seal.json')), false);
      } else assert.equal((await applyReleaseRetarget(value.input)).status, 'complete');
    },
  ]);

recoveryCases.push([
  'clean planning lost initial ACK resumes once with unchanged frozen inputs only',
  async () => {
    for (const drift of [false, true]) {
      const value = await fixture();
      await value.stage();
      await Promise.resolve(
        assert.rejects(
          planReleaseRetarget(
            { ...value.input, actor: 'isolated human controller' },
            {
              onPhase: (phase) => {
                if (phase === 'planning') throw Error('fault before custody');
              },
            },
          ),
          /fault/,
        ),
      );
      rmSync(path.join(value.root, folder + '/retarget/state.json'));

      if (drift) {
        write(value.root, '.tmp/old-log.json', { foreign: true });
        await Promise.resolve(assert.rejects(applyReleaseRetarget(value.input), /preimage/));
        assert.equal(existsSync(path.join(value.root, folder + '/retarget/custody')), false);
      } else {
        await Promise.resolve(
          assert.rejects(
            applyReleaseRetarget(value.input, {
              onPhase: (phase) => {
                if (phase === 'planning_recovered') throw Error('recovered phase ACK lost');
              },
            }),
            /ACK lost/,
          ),
        );
        assert.equal(existsSync(path.join(value.root, folder + '/retarget/custody')), false);
        assert.equal((await applyReleaseRetarget(value.input)).status, 'complete');
      }
    }
  },
]);

recoveryCases.push([
  'formation profile validates build identity without installation tests and preserves extended requirements',
  async () => {
    const value = await plannedRecoveryFixture();
    await applyReleaseRetarget(value.input);
    const proof = ciRecord(value, ['native-build']);
    assert.equal(validateCIDeliveryObservation(proof).source_binding, proof.request.source_binding);
    assert.equal(
      (
        await verifyLocalReleaseAssurance({
          ...value.input,
          version,
          ci: { request_id: proof.request.request_id, profile: proof.profile, observe: async () => proof.observation },
        })
      ).source_binding,
      proof.request.source_binding,
    );
    await Promise.resolve(
      assert.rejects(
        verifyLocalReleaseAssurance({
          ...value.input,
          version,
          ci: {
            request_id: proof.request.request_id,
            profile: proof.profile,
            observe: async () => malformedObservation(true),
          },
        }),
        /contract fields/,
      ),
    );

    for (const checks of [[], ['public-routes'], ['native-build', 'native-install'], ['native-build', 'unsupported']]) {
      assert.throws(
        () => validateCIDeliveryObservation({ ...proof, profile: { ...proof.profile, required_checks: checks } }),
        /profile/,
      );
    }

    const extended = ciRecord(value);
    assert.throws(() => validateCIDeliveryObservation({ ...proof, profile: extended.profile }), /checks/);
    const result = typedFixtureIO(proof.observation.result_bytes.toString('utf8'), fixtureRecord);

    if (!isFixtureRecord(result.asset)) throw new Error('CI result fixture asset must be an object.');
    // SAFETY: the CI result fixture is JSON.parse output, so its members are structural canonical values; the
    // record gate cannot narrow to canonical, so assert at this single producer gate for the tamper writes below.
    const asset = result.asset as Record<string, CanonicalJsonValue>;
    asset.sha256 = '0'.repeat(64);
    result.asset = asset;
    assert.throws(
      () =>
        validateCIDeliveryObservation({
          ...proof,
          observation: { ...proof.observation, result_bytes: Buffer.from(json(result)) },
        }),
      /differs/,
    );
  },
]);

function recoveryWorkflowResponse() {
  return Response.json({ encoding: 'base64', content: Buffer.from('inert workflow definition').toString('base64') });
}

async function recoveryProvider(transport = 'inert transport', archiveBytes = 'inert archive') {
  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const data = githubTransportFixture(request, Buffer.from(transport));
  const candidate = ciCandidateForRequest(request, Buffer.from(archiveBytes));
  const common = () => ({ root: value.root, request, profile: data.profile, run_attempt: 2 });

  return {
    value,
    data,
    download: () => downloadGitHubCIDelivery({ ...common(), run_id: '17', artifact_id: '19' }),
    observe: () =>
      observeGitHubCIDelivery({
        ...common(),
        candidate,
        run_id: 17,
        artifact_id: 19,
        transport_path: '.tmp/inert-unread.zip',
      }),
  };
}

recoveryCases.push([
  'CI selected job shape and cardinality fail before artifact reads in both consumers',
  async () => {
    const { value, data, download, observe } = await recoveryProvider(
      'inert job-selection transport',
      'inert candidate archive; no executable',
    );

    const pages: { name: string; jobs: unknown[]; total: number; observerOnly?: boolean }[] = [
      { name: 'missing', jobs: [{ name: 'unrelated' }], total: 1 },
      { name: 'duplicate', jobs: [data.job, data.job], total: 2 },
      { name: 'selected shape', jobs: [{ ...data.job, steps: null }], total: 1 },
      {
        name: 'selected step shape',
        jobs: [{ ...data.job, steps: [{ name: 'invalid', status: 'completed' }] }],
        total: 1,
      },
      { name: 'foreign attempt', jobs: [{ ...data.job, run_attempt: 3 }], total: 1 },
      { name: 'failed selected job', jobs: [{ ...data.job, conclusion: 'failure' }], total: 1 },
      { name: 'incomplete page', jobs: [data.job], total: 2 },
      ...['failure', 'skipped'].map((conclusion) => ({
        name: 'required step ' + conclusion,
        jobs: [
          { ...data.job, steps: data.job.steps.map((step, index) => (index === 0 ? { ...step, conclusion } : step)) },
        ],
        total: 1,
        observerOnly: true,
      })),
    ];

    const before = read(value.root, pending);
    const priorFetch = globalThis.fetch;

    try {
      for (const page of pages) {
        const calls: string[] = [];
        globalThis.fetch = mockedFetch(priorFetch, async (input) => {
          const url = fetchURL(input);
          calls.push(url);

          if (url.includes('/attempts/2/jobs?')) return Response.json({ total_count: page.total, jobs: page.jobs });

          if (url.endsWith('/runs/17/attempts/2')) return Response.json(data.run);

          if (url.includes('/contents/')) return recoveryWorkflowResponse();
          throw new Error('Fixture rejects unexpected later provider request: ' + url);
        });
        const failure = /(?:provider job|native job|download job|bounded.*job|native step failed)/;

        if (!page.observerOnly) {
          await assert.rejects(download(), failure, page.name + ' download');
        }

        await assert.rejects(observe(), failure, page.name + ' observer');
        assert.equal(
          calls.some((url) => url.includes('/artifacts/')),
          false,
          page.name + ' stops before artifact',
        );
        assert.deepEqual(read(value.root, pending), before, page.name + ' retains release');
      }
    } finally {
      globalThis.fetch = priorFetch;
    }
  },
]);

function recoveryJobStep(name: string, number: number, started_at: string, completed_at: string) {
  return { name, number, status: 'completed', conclusion: 'success', started_at, completed_at };
}

async function checkRecoveryProducerPair(
  request: ReturnType<typeof requestForCI>,
  data: ReturnType<typeof githubTransportFixture>,
) {
  const pairRoot = await fixture();
  const pair = ciEvidence.createClosedGitHubProducerPairObserver();
  const provider = globalThis.fetch;
  let workflows = 0;
  let artifactRequests = 0;
  globalThis.fetch = mockedFetch(provider, async (input, init) => {
    const url = fetchURL(input);

    if (url.includes('/contents/')) workflows++;

    if (/\/actions\/artifacts\/\d+$/.test(url)) artifactRequests++;

    return provider(input, init);
  });

  try {
    const identity = { root: pairRoot.root, request, run_id: 17, run_attempt: 2, token: 'fixture-token' };
    await pair.download({ ...identity, profile: data.profile, artifact_id: 19 });
    assert.equal(workflows, 1);
    assert.equal(artifactRequests, 1);
    const foreignProfile = structuredClone(data.profile);
    foreignProfile.github.workflow_sha256 = 'e'.repeat(64);
    await assert.rejects(
      pair.download({ ...identity, profile: foreignProfile, artifact_id: 20 }),
      /paired producer workflow identity differs/,
    );
    assert.equal(workflows, 1);
    assert.equal(artifactRequests, 1);
    assert.equal(existsSync(path.join(pairRoot.root, '.tmp/ci-delivery', request.request_id, '17-2-20.zip')), false);
  } finally {
    globalThis.fetch = provider;
  }
}

async function verifyRecoveryProducerJobs() {
  const priorFetch = globalThis.fetch;

  try {
    for (const variant of ['valid', 'running', 'wrong-attempt', 'missing-assurance'] as const) {
      const value = await fixture();
      const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-linux-x64' });
      const bytes = Buffer.from('inert exact producer transport');
      const data = githubTransportFixture(request, bytes);
      data.profile.required_checks = ['native-build'];
      data.profile.github.steps = [{ id: 'native-build', name: 'native-build' }];
      data.profile.github.job = 'native-linux-x64';

      if (data.profile.github) Reflect.deleteProperty(data.profile.github, 'artifact_hosts');

      const job = {
        ...data.job,
        id: 21,
        name: 'native-linux-x64',
        run_attempt: variant === 'wrong-attempt' ? 3 : 2,
        steps: [recoveryJobStep('native-build', 1, '2026-10-04T09:00:05Z', '2026-10-04T09:00:20Z')],
      };

      const quality = {
        ...job,
        id: 20,
        name: 'release-assurance',
        run_attempt: 2,
        started_at: '2026-10-04T08:58:00Z',
        completed_at: '2026-10-04T08:59:00Z',
        steps: [recoveryJobStep('release-assurance', 1, '2026-10-04T08:58:10Z', '2026-10-04T08:58:50Z')],
      };

      const jobs = variant === 'missing-assurance' ? [job] : [quality, job];
      const artifact = { ...data.artifact, name: ciEvidence.nativeBuildArtifactName(request.request_id, '17', 2) };
      let storage = false;
      globalThis.fetch = mockedFetch(priorFetch, async (input, init) => {
        const url = fetchURL(input);

        if (url === 'https://productionresults.blob.core.windows.net/native') {
          storage = true;
          assert.equal(new Headers(init?.headers).has('Authorization'), false);

          return new Response(bytes);
        }

        if (url.endsWith('/runs/17/attempts/2'))
          return Response.json({
            ...data.run,
            status: variant === 'running' ? 'in_progress' : 'completed',
            conclusion: 'failure',
          });

        if (url.includes('/contents/')) return recoveryWorkflowResponse();

        if (url.includes('/jobs?')) return Response.json({ total_count: jobs.length, jobs });

        if (url.endsWith('/artifacts/19')) return Response.json(artifact);

        if (url.endsWith('/artifacts/19/zip'))
          return new Response(null, {
            status: 302,
            headers: { location: 'https://productionresults.blob.core.windows.net/native' },
          });
        throw Error('unexpected provider request: ' + url);
      });

      const run = () =>
        ciEvidence.downloadClosedGitHubCIProducerArtifact({
          root: value.root,
          request,
          profile: data.profile,
          run_id: 17,
          run_attempt: 2,
          artifact_id: 19,
          token: 'fixture-token',
        });

      if (variant === 'valid') {
        const actual = await run();
        assert.equal(actual.proof.run.conclusion, 'failure');
        assert.equal(actual.proof.job.id, 21);
        assert.equal(actual.proof.quality_job?.id, 20);
        assert.deepEqual(read(value.root, actual.transport_path), bytes);
        assert.equal(storage, true);
        await checkRecoveryProducerPair(request, data);
      } else {
        await assert.rejects(run());
        assert.equal(storage, false);
      }
    }
  } finally {
    globalThis.fetch = priorFetch;
  }
}

recoveryCases.push([
  'closed producer observation accepts failed overall run only with successful exact jobs',
  verifyRecoveryProducerJobs,
]);

async function verifyRecoveryPublisherReceipt() {
  const root = path.resolve(path.dirname(testFile), '../../..');
  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });

  const receipt = Buffer.from('{"receipt":"fixture"}\n');
  const zip = await new JSZip().file('receipt.json', receipt).generateAsync({ type: 'nodebuffer' });
  const data = githubTransportFixture(request, zip);

  const job = {
    ...data.job,
    id: 21,
    name: 'publish-public-release',
    steps: [
      recoveryJobStep('publish-release', 4, '2026-10-04T09:00:05Z', '2026-10-04T09:00:15Z'),
      recoveryJobStep('upload-publication-receipt', 6, '2026-10-04T09:00:20Z', '2026-10-04T09:00:40Z'),
    ],
  };

  const artifact = { ...data.artifact, name: 'vida-publication-17-2' };
  const original = globalThis.fetch;

  try {
    for (const variant of ['valid', 'wrong-job', 'wrong-artifact', 'wrong-digest'] as const) {
      let storage = false;
      globalThis.fetch = mockedFetch(original, async (input, init) => {
        const url = fetchURL(input);

        if (url === 'https://productionresults.blob.core.windows.net/receipt') {
          storage = true;
          assert.equal(new Headers(init?.headers).has('Authorization'), false);

          return new Response(zip);
        }

        assert.ok(url.startsWith('https://api.github.com/repos/' + data.profile.github.repository));
        assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture-token');

        if (url.endsWith('/runs/17/attempts/2')) return Response.json(data.run);

        if (url.includes('/contents/')) return recoveryWorkflowResponse();

        if (url.includes('/jobs?'))
          return Response.json({ total_count: 1, jobs: [{ ...job, run_attempt: variant === 'wrong-job' ? 3 : 2 }] });

        if (url.endsWith('/runs/17/artifacts?per_page=100'))
          return Response.json({
            total_count: 1,
            artifacts: [
              {
                ...artifact,
                name: variant === 'wrong-artifact' ? 'other' : artifact.name,
                digest: variant === 'wrong-digest' ? 'sha256:' + 'f'.repeat(64) : artifact.digest,
              },
            ],
          });

        if (url.endsWith('/artifacts/19'))
          return Response.json({
            ...artifact,
            digest: variant === 'wrong-digest' ? 'sha256:' + 'f'.repeat(64) : artifact.digest,
          });

        if (url.endsWith('/artifacts/19/zip'))
          return new Response(null, {
            status: 302,
            headers: { location: 'https://productionresults.blob.core.windows.net/receipt' },
          });
        throw Error('unexpected provider request: ' + url);
      });

      const result = () =>
        ciEvidence.observeGitHubPublisherAttempt({
          root,
          policy: data.profile.github,
          run_id: 17,
          run_attempt: 2,
          token: 'fixture-token',
        });

      if (variant === 'valid') {
        const observed = await result();
        assert.deepEqual(observed.receipt_bytes, receipt);
        assert.equal(observed.job_id, 21);
        assert.equal(observed.artifact_id, 19);
        assert.equal(observed.transport_sha256, sha(zip));
        assert.equal(storage, true);
      } else {
        await assert.rejects(result());
        assert.equal(storage, variant === 'wrong-digest');
      }
    }
  } finally {
    globalThis.fetch = original;
  }
}

recoveryCases.push([
  'publisher observation binds exact attempt job and receipt artifact',
  verifyRecoveryPublisherReceipt,
]);

recoveryCases.push([
  'publication receipt bytes bind the observed release and reject drift',
  () => {
    const observed = { claim: { version: '0.1.27' }, releaseId: 42, claimDigest: 'a'.repeat(64) };

    const receipt = {
      schema: 'VidaGitHubPublicationReceipt/v1',
      tag: 'v0.1.27',
      release_id: 42,
      url: 'https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.27',
      claim_sha256: observed.claimDigest,
      status: 'published',
    };

    const bytes = (value: typeof receipt) => Buffer.from(JSON.stringify(value) + '\n');
    ciEvidence.validateGitHubPublicationReceiptBytes({ bytes: bytes(receipt), observed });
    ciEvidence.validateGitHubPublicationReceiptBytes({
      bytes: bytes({ ...receipt, status: 'already-published' }),
      observed,
    });

    for (const changed of [
      { ...receipt, tag: 'v0.1.28' },
      { ...receipt, release_id: 43 },
      { ...receipt, claim_sha256: 'b'.repeat(64) },
      { ...receipt, status: 'failed' },
      { ...receipt, url: 'https://example.org/' },
      { ...receipt, extra: true },
    ]) {
      assert.throws(() => ciEvidence.validateGitHubPublicationReceiptBytes({ bytes: bytes(changed), observed }));
    }

    assert.throws(() => ciEvidence.validateGitHubPublicationReceiptBytes({ bytes: Buffer.from(''), observed }));
    assert.throws(() =>
      ciEvidence.validateGitHubPublicationReceiptBytes({ bytes: Buffer.from(JSON.stringify(receipt)), observed }),
    );
  },
]);

recoveryCases.push([
  'CI public observer rejects failed runs and identity drift before artifact reads',
  async () => {
    const { value, data, observe } = await recoveryProvider();
    const before = read(value.root, pending);
    const priorFetch = globalThis.fetch;

    try {
      for (const run of [
        { ...data.run, conclusion: 'failure' },
        { ...data.run, head_sha: 'e'.repeat(40) },
      ]) {
        const calls: string[] = [];
        globalThis.fetch = mockedFetch(priorFetch, async (input) => {
          calls.push(fetchURL(input));

          return Response.json(run);
        });
        await assert.rejects(observe(), /run\/attempt\/workflow differs/);
        assert.equal(calls.length, 1);
        assert.ok(calls[0]?.endsWith('/runs/17/attempts/2'));
        assert.deepEqual(read(value.root, pending), before);
      }
    } finally {
      globalThis.fetch = priorFetch;
    }
  },
]);

recoveryCases.push([
  'CI provider byte reader rejects oversized and non-byte streams before later requests',
  async () => {
    const { value, data, observe, download } = await recoveryProvider();
    const before = read(value.root, pending);
    const priorFetch = globalThis.fetch;

    try {
      for (const kind of ['oversized', 'non-byte']) {
        let calls = 0;
        globalThis.fetch = mockedFetch(priorFetch, async () => {
          calls++;

          if (kind === 'oversized') return new Response(Buffer.alloc(8 * 1024 * 1024 + 1, 32));

          return new Response(
            new ReadableStream({
              start(controller) {
                controller.enqueue(JSON.stringify(data.run));
                controller.close();
              },
            }),
          );
        });

        const failure =
          kind === 'oversized' ? /provider response oversized/ : /provider response contains a non-byte chunk/;

        await assert.rejects(download(), failure);
        await assert.rejects(observe(), failure);
        assert.equal(calls, 2, kind + ' rejects each first provider response');
        assert.deepEqual(read(value.root, pending), before);
      }
    } finally {
      globalThis.fetch = priorFetch;
    }
  },
]);

export { recoveryCases };
