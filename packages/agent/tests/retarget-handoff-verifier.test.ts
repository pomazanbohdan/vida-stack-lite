import { fixtureSha256 as digest } from './helpers/fixture-sha256.ts';
import { isPlainRecord } from '../src/contracts/public-ingress.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'bun:test';
import { releaseSourceBinding } from '../bin/local-release-artifacts.ts';
import { releaseJSON } from '../src/config/local-release-artifacts-boundary.ts';
import {
  expectedJavascriptFiles,
  standaloneBuildInputInventory,
  standaloneDiscoveryFiles,
} from '../tooling/maintained-source-inventory.ts';
import {
  applyReleaseRetarget,
  inspectReleaseRetarget,
  planReleaseRetarget,
  stageNativeRetargetCandidate,
  verifyCompletedReleaseRetargetHandoff,
} from '../bin/repair-release-retarget.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';

const operation = 'handoff-verifier',
  version = '0.1.2',
  folder = `.agent/work/agent-local-release/${operation}`,
  pending = '.agent/work/agent-local-release/pending.json',
  archive = `.tmp/releases/${operation}/vida-agent-0.1.2.tgz`;

type ReleaseInput = { root: string; operation: string };

function write(root: string, relative: string, bytes: string | Buffer): void {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
}

function writeJSON(root: string, relative: string, value: unknown): void {
  write(root, relative, JSON.stringify(value) + '\n');
}

function metadata(bytes: Buffer, files: Array<{ path: string; size: number }>) {
  return [
    {
      name: 'vida-agent',
      version,
      filename: 'vida-agent-0.1.2.tgz',
      integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
      files,
    },
  ];
}

async function fixture(
  options: { payloadPin?: string; identicalArchive?: boolean } = {},
): Promise<{ root: string; input: ReleaseInput; oldBytes: Buffer; bytes: Buffer }> {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-verifier-'));

  const manifest = {
    name: 'vida-agent',
    version,
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    engines: { bun: '1.4.2' },
    packageManager: 'bun@1.4.2',
    files: ['bin/*.ts'],
  };

  writeJSON(root, 'packages/agent/package.json', manifest);
  write(root, 'packages/agent/lib.js', 'export const inert = 1;\n');

  for (const file of [
    'package.json',
    'agent-runtime.config.v1.yaml',
    'AGENT.sidecar.md',
    'tooling/agent/release-local.ts',
    'tooling/agent/release-assurance.ts',
    'tooling/agent/release-ci-evidence.ts',
    'tooling/agent/native-ci-delivery.ts',
    'tooling/agent/controllers/forward-review-proof.ts',
    '.github/workflows/agent-native-delivery.yml',
  ])
    write(root, file, '{}\n');

  for (const file of ['packages/codex/fixture.ts', 'tests/agent/fixture.ts', '.githooks/fixture.ts'])
    write(root, file, 'export const fixture = true;\n');
  const oldBytes = Buffer.from('retained inert SDK provenance');

  const original = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operation,
    version,
    status: 'awaiting_assurance',
    pid: 12345,
    elapsed_ms: 7,
    source_binding: digest('old Source'),
    pack_metadata: metadata(oldBytes, [{ path: 'lib.js', size: 1 }]),
    tarball_sha256: digest(oldBytes),
  };

  writeJSON(root, folder + '/release.json', original);
  writeJSON(root, pending, {
    schema: original.schema,
    operation_id: operation,
    version,
    status: 'awaiting_assurance',
  });
  write(root, archive, oldBytes);
  writeJSON(root, '.tmp/old-log.json', { command: 'inert', exit_code: 1 });
  writeJSON(root, '.tmp/old-input.json', { observed: 'UNKNOWN' });
  writeJSON(root, folder + '/tests.json', { tests: [{ path: '.tmp/old-log.json', inputs: ['.tmp/old-input.json'] }] });
  writeJSON(root, folder + '/source-seal.json', {
    entries: [{ path: 'packages/agent/lib.js', sha256: digest('old') }],
  });

  const buildFiles = new Set([
    ...standaloneDiscoveryFiles,
    'tooling/maintained-source-inventory.ts',
    'TESTING.md',
    '.bun-version',
    'bun.lock',
    'bunfig.toml',
    'tooling/build-standalone.ts',
    'tooling/standalone-dependency-capture.ts',
    'tooling/pack-sdk.ts',
    'tooling/owned-staging.ts',
    ...expectedJavascriptFiles.map((file) => 'dist/src/' + file),
  ]);

  buildFiles.delete('package.json');
  buildFiles.delete('.bun-version');

  for (const file of buildFiles) write(root, 'packages/agent/' + file, 'inert fixture bytes\n');
  write(root, 'packages/agent/.bun-version', '1.4.2\n');

  for (const directory of ['instructions', 'templates', 'schemas'])
    write(root, 'packages/agent/' + directory + '/fixture-resource.txt', 'inert fixture resource bytes\n');

  const packageRoot = path.join(root, 'packages/agent');

  const captured = standaloneBuildInputInventory(packageRoot).map((file) => ({
    path: file,
    bytes: readFileSync(path.join(packageRoot, file)),
  }));

  const inputs = captured.map(({ path, bytes }) => ({ path, bytes: bytes.length, sha256: digest(bytes) }));

  const asset = Buffer.from('inert bytes; never execute'),
    assetName = 'vida-agent-bun-linux-x64';

  const native = {
    schema: 'VidaStandaloneBuild/v1',
    version,
    pin: options.payloadPin ?? '1.4.2',
    target: 'bun-linux-x64',
    payloadId: digest('inert embedded payload'),
    inputs,
    asset: { file: assetName, bytes: asset.length, sha256: digest(asset) },
  };

  const contents = {
    ...Object.fromEntries(captured.map(({ path, bytes }) => ['package/' + path, bytes])),
    'package/lib.js': readFileSync(path.join(root, 'packages/agent/lib.js')),
    'package/dist/standalone/manifest.json': JSON.stringify(native),
    ['package/dist/standalone/' + assetName]: asset,
  };

  const bytes = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

  if (options.identicalArchive) {
    write(root, archive, bytes);
    writeJSON(root, folder + '/release.json', {
      ...original,
      pack_metadata: metadata(bytes, original.pack_metadata[0]!.files),
      tarball_sha256: digest(bytes),
    });
  }

  const files = Object.entries(contents).map(([file, value]) => ({
    path: file.slice('package/'.length),
    size: Buffer.byteLength(value),
  }));

  write(root, '.tmp/candidate/vida-agent-0.1.2.tgz', bytes);
  writeJSON(root, '.tmp/candidate.json', {
    schema: 'VidaNativeRetargetCandidate/v1',
    operation_id: operation,
    version,
    archive: '.tmp/candidate/vida-agent-0.1.2.tgz',
    pack_metadata: metadata(bytes, files),
    source_binding: releaseSourceBinding(root).source_binding,
  });

  return { root, input: { root, operation }, oldBytes, bytes };
}

const planPath = folder + '/retarget/plan.json';
const statePath = folder + '/retarget/state.json';

const tracked = [
  planPath,
  statePath,
  folder + '/retarget/custody/seal.json',
  folder + '/release.json',
  pending,
  archive,
  folder + '/retarget/custody/publication.tgz',
];

function snapshot(root: string, files = tracked) {
  return files.map((file) => {
    const absolute = path.join(root, file);

    return { file, bytes: existsSync(absolute) ? readFileSync(absolute) : null };
  });
}

async function stageAndPlan(input: ReleaseInput) {
  await stageNativeRetargetCandidate({ ...input, candidateFile: '.tmp/candidate.json' });
  await planReleaseRetarget({ ...input, actor: 'isolated human controller' });
}

test('retarget staging rejects a stable payload pin that differs from captured Source', async () => {
  const value = await fixture({ payloadPin: '1.4.3' });

  try {
    const before = snapshot(value.root);
    await assert.rejects(
      stageNativeRetargetCandidate({ root: value.root, operation, candidateFile: '.tmp/candidate.json' }),
      /candidate native manifest differs/,
    );
    assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidate.json')), false);
    assert.deepEqual(snapshot(value.root), before);
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

test('absent plan returns null for an inflight operation without changing its journal', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-verifier-inflight-'));

  try {
    const journal = { operation_id: operation, version, status: 'running', pid: 778899 };
    writeJSON(root, folder + '/release.json', journal);
    mkdirSync(path.join(root, folder, 'retarget'), { recursive: true });
    const before = readFileSync(path.join(root, folder + '/release.json'), 'utf8');
    assert.equal(await verifyCompletedReleaseRetargetHandoff({ root, operation }), null);
    assert.equal(readFileSync(path.join(root, folder + '/release.json'), 'utf8'), before);
    assert.equal(existsSync(path.join(root, folder, 'retarget/plan.json')), false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('retarget refuses indistinguishable archive images before reserving a plan', async () => {
  const value = await fixture({ identicalArchive: true });

  try {
    const before = snapshot(value.root);
    await assert.rejects(stageAndPlan(value.input), /archive images must differ/);
    assert.deepEqual(snapshot(value.root), before);
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

test.each(['apply input', 'handoff input', 'apply publication', 'handoff publication'])(
  'retarget refuses inconsistent archive custody without effects at %s',
  async (scenario) => {
    const value = await fixture();
    const input = '.tmp/retained-input.tgz';
    const publication = folder + '/retarget/custody/publication.tgz';
    const handoff = scenario.startsWith('handoff');

    try {
      write(value.root, input, value.oldBytes);
      writeJSON(value.root, folder + '/tests.json', { tests: [{ path: '.tmp/old-log.json', inputs: [input] }] });
      await stageAndPlan(value.input);

      if (handoff) await applyReleaseRetarget(value.input);

      if (scenario.endsWith('input')) write(value.root, input, value.bytes);
      else write(value.root, handoff ? publication : archive, value.bytes);

      const capture = () => snapshot(value.root, [...tracked, input]);
      const before = capture();
      const check = handoff ? verifyCompletedReleaseRetargetHandoff : applyReleaseRetarget;

      const diagnostic = handoff
        ? /completed retarget (retained receipt differs|archive afterimage differs)/
        : /retained receipt changed|publication stage missing or changed/;

      await assert.rejects(check(value.input), diagnostic);
      assert.deepEqual(capture(), before);
    } finally {
      rmSync(value.root, { recursive: true, force: true });
    }
  },
);

test('completed handoff yields a frozen receipt and changed archive is held read-only', async () => {
  const value = await fixture();

  try {
    await stageAndPlan(value.input);
    const incomplete = snapshot(value.root);
    await assert.rejects(verifyCompletedReleaseRetargetHandoff(value.input));
    assert.deepEqual(snapshot(value.root), incomplete);
    await applyReleaseRetarget(value.input);
    const before = snapshot(value.root);
    const proof = await verifyCompletedReleaseRetargetHandoff(value.input);
    assert.ok(proof);
    assert.equal(proof?.operation_id, operation);
    assert.equal(proof?.version, version);
    assert.equal(proof?.previous_archive_sha256, digest(value.oldBytes));
    assert.equal(proof?.current_archive_sha256, digest(value.bytes));
    assert.equal(proof?.current.tarball_sha256, digest(value.bytes));
    assert.equal(Object.isFrozen(proof), true);
    assert.equal(Object.isFrozen(proof?.previous.pack_metadata), true);
    assert.equal(Object.isFrozen(proof?.current.pack_metadata[0]?.files), true);

    assert.deepEqual(snapshot(value.root), before);

    const planBytes = readFileSync(path.join(value.root, planPath));
    const stateBytes = readFileSync(path.join(value.root, statePath));

    const planValue: unknown = JSON.parse(planBytes.toString('utf8'));

    if (!isPlainRecord(planValue)) throw new Error('Retarget plan fixture is not an object');
    // SAFETY: the plan fixture is JSON.parse output, so its members are structural canonical values; the
    // isPlainRecord gate cannot narrow to canonical, so assert at this single producer gate for reseal below.
    const plan = planValue as Record<string, CanonicalJsonValue>;
    const beforeEntries: unknown = plan.before;

    if (!Array.isArray(beforeEntries)) throw new Error('Retarget plan fixture has no before entries');
    const thirdBefore: unknown = beforeEntries[2];

    if (!isPlainRecord(thirdBefore)) throw new Error('Retarget plan fixture has no third before entry');
    const originalPointer = thirdBefore.sha256;
    thirdBefore.sha256 = digest('false original release pointer');
    const resealedPlan = reseal(plan);
    const stateValue: unknown = JSON.parse(stateBytes.toString('utf8'));

    if (!isPlainRecord(stateValue)) throw new Error('Retarget state fixture is not an object');
    // SAFETY: the state fixture is JSON.parse output, so its members are structural canonical values; the
    // isPlainRecord gate cannot narrow to canonical, so assert at this single producer gate for reseal below.
    const state = stateValue as Record<string, CanonicalJsonValue>;
    state.plan_digest = resealedPlan.digest;
    write(value.root, planPath, releaseJSON(resealedPlan));
    write(value.root, statePath, releaseJSON(reseal(state)));
    const tampered = snapshot(value.root);
    await assert.rejects(verifyCompletedReleaseRetargetHandoff(value.input), /previous release custody differs/);
    await assert.rejects(applyReleaseRetarget(value.input), /previous release custody differs/);
    assert.deepEqual(snapshot(value.root), tampered);
    thirdBefore.sha256 = originalPointer;
    const entries = plan.custody;

    if (!Array.isArray(entries)) throw new Error('Retarget custody missing');

    const receipt: unknown = entries.find(
      (entry: CanonicalJsonValue) => isPlainRecord(entry) && entry.path === archive,
    );

    if (!isPlainRecord(receipt)) throw new Error('Original archive receipt missing');
    const decoy = '.tmp/other-archive.tgz';
    write(value.root, decoy, value.oldBytes);
    receipt.path = decoy;
    const sealPath = folder + '/retarget/custody/seal.json';
    const sealBytes = readFileSync(path.join(value.root, sealPath));
    const redirected = reseal(plan);
    state.plan_digest = redirected.digest;
    write(value.root, planPath, releaseJSON(redirected));
    write(value.root, statePath, releaseJSON(reseal(state)));
    write(
      value.root,
      sealPath,
      releaseJSON(reseal({ schema: 'VidaReleaseRetargetCustody/v1', operation_id: operation, entries })),
    );
    const redirectedBefore = snapshot(value.root, [...tracked, sealPath, decoy]);
    await assert.rejects(verifyCompletedReleaseRetargetHandoff(value.input), /previous archive receipt differs/);
    await assert.rejects(applyReleaseRetarget(value.input), /previous archive receipt differs/);
    assert.deepEqual(snapshot(value.root, [...tracked, sealPath, decoy]), redirectedBefore);
    write(value.root, sealPath, sealBytes);
    write(value.root, planPath, planBytes);
    write(value.root, statePath, stateBytes);

    const changedArchive = readFileSync(path.join(value.root, archive));
    assert.deepEqual(changedArchive, value.bytes);
    changedArchive[0] = changedArchive[0]! ^ 1;
    write(value.root, archive, changedArchive);
    await assert.rejects(verifyCompletedReleaseRetargetHandoff(value.input));
    assert.deepEqual(readFileSync(path.join(value.root, archive)), changedArchive);
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

// Producer: the resealed plan/state records are JSON.parse output behind their producer gates above; parsed JSON
// members are structural canonical values (canonical-json-core domain).
function reseal(value: Record<string, CanonicalJsonValue>): Record<string, CanonicalJsonValue> & { digest: string } {
  const body = { ...value };
  delete body.digest;

  return { ...body, digest: digest(releaseJSON(body)) };
}

test('inspect preserves a sealed unknown phase read-only and apply keeps the exact phase guard', async () => {
  const value = await fixture();

  try {
    await stageAndPlan(value.input);
    const rawJSON: unknown = JSON.parse(readFileSync(path.join(value.root, statePath), 'utf8'));

    if (
      !isPlainRecord(rawJSON) ||
      Object.keys(rawJSON).sort().join() !==
        ['schema', 'operation_id', 'plan_digest', 'phase', 'release_after_sha256', 'digest'].sort().join() ||
      rawJSON.schema !== 'VidaReleaseRetargetState/v1' ||
      !isStringValue(rawJSON.operation_id) ||
      !isStringValue(rawJSON.plan_digest) ||
      !isStringValue(rawJSON.phase) ||
      !isStringValue(rawJSON.release_after_sha256) ||
      !isStringValue(rawJSON.digest)
    )
      throw new Error('Fixture retarget state does not satisfy its contract.');
    // SAFETY: the state fixture is JSON.parse output, so its members are structural canonical values; the exact-key
    // and string gates above cannot narrow to canonical, so assert at this single producer gate for reseal below.
    const stateRecord = rawJSON as Record<string, CanonicalJsonValue>;
    write(value.root, statePath, releaseJSON(reseal({ ...stateRecord, phase: 'sealed-unknown-phase' })));

    const source = releaseSourceBinding(value.root, true);

    if (!source.observations) throw new Error('Fixture Source observation set is missing.');

    const protectedFiles = [
      ...new Set([
        ...source.observations.filter((entry) => entry.kind !== 'directory').map((entry) => entry.path),
        ...tracked,
        ...retargetCustodyCopies(value.root, folder + '/retarget/custody'),
      ]),
    ];

    const before = snapshot(value.root, protectedFiles);

    assert.deepEqual(await inspectReleaseRetarget(value.input), {
      status: 'sealed-unknown-phase',
      operation_id: operation,
      version,
      qualified: false,
    });

    assert.deepEqual(snapshot(value.root, protectedFiles), before);

    await assert.rejects(applyReleaseRetarget(value.input), /repair phase UNKNOWN/);

    assert.deepEqual(snapshot(value.root, protectedFiles), before);
  } finally {
    rmSync(value.root, { recursive: true, force: true });
  }
});

function retargetCustodyCopies(root: string, directory: string): string[] {
  const absolute = path.join(root, directory);

  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const child = directory + '/' + entry.name;

    return entry.isDirectory() ? retargetCustodyCopies(root, child) : [child];
  });
}
