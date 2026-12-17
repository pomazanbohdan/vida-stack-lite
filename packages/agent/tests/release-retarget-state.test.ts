import type { executeMutationCommand } from '../tooling/mutation-evidence.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import {
  existsSync,
  cpSync,
  closeSync,
  copyFileSync,
  openSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn as fixtureSpawn, spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { Readable } from 'node:stream';
import { Database } from 'bun:sqlite';
import { createDeflateRaw } from 'node:zlib';
import { afterEach, spyOn, test as baseTest } from 'bun:test';
import * as safeFilesystem from '@openclaw/fs-safe/root';
import JSZip from 'jszip';
import { pinnedEnvironment, readPin } from '../bin/bun.ts';
import { discoveryResourceIdentity } from '../bin/standalone-resources.ts';
import {
  readRuntimeConfigIdentityForObservation,
  loadRuntimeConfig,
  runtimePackageCodePaths,
} from '../src/config/runtime-config.js';
import { completeProjectUpgradeFixture, makeFreshRepository } from './helpers/project-upgrade-fixture.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import * as serviceCustody from '../src/config/service-operation-custody.ts';
import * as endpointOwner from '../bin/recover-completed-source-report.ts';
import * as installedRuntime from '../bin/runtime-config-rebind.ts';
import * as sourceSnapshots from '../src/orchestration/scoped-source-snapshot.ts';
import * as releaseArtifacts from '../bin/local-release-artifacts.ts';
import * as releaseBoundary from '../src/config/local-release-artifacts-boundary.ts';
import * as ownedStaging from '../tooling/owned-staging.ts';
import * as retargetOwner from '../bin/repair-release-retarget.ts';
import {
  parseReleaseState,
  saveReleaseState,
  releaseSourceBinding,
  releaseState,
  operationMutex,
  admissionMutex,
  assertReleaseRetargetSettled,
  getReleaseSourceRoots,
  withCommittedReleaseSource,
} from '../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../src/config/local-release-artifacts-boundary.ts';
import {
  stageNativeRetargetCandidate,
  planReleaseRetarget,
  applyReleaseRetarget,
  inspectReleaseRetarget,
  runReleaseRetarget,
  readNativeRetargetCandidate,
  recheckNativeRetargetCandidate,
} from '../bin/repair-release-retarget.ts';
import {
  executeRelease,
  prepareRelease,
  reserveReleaseWorker,
  claimReleaseWorker,
  withReleaseAdmission,
  runCommand,
} from '../../../tooling/agent/release-local.ts';
import * as releaseLocal from '../../../tooling/agent/release-local.ts';
import {
  testInputBinding,
  verifyLocalPackTests,
  verifyLocalReleaseTests,
  verifyLocalReleaseAssurance,
  verifyApprovedGitHubFormationPair,
} from '../../../tooling/agent/release-assurance.ts';
import * as releaseAssurance from '../../../tooling/agent/release-assurance.ts';
import { isRecord as isFixtureRecord } from '../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import {
  type verifyCIDeliveryFormationPair,
  readConfirmedCIDeliveryFormation,
  recordCIDeliveryRequest,
  encodeCIDeliveryResult,
  validateCIDeliveryObservation,
  validateCIDeliveryRequest,
  verifyCIDeliveryEvidence,
  nativeDeliveryChecks,
  downloadGitHubCIDelivery,
  validateCIArtifactAttempt,
  validateCIDownloadLocation,
  ciTransportLimit,
  ciArchiveLimit,
  readCIProducerFormationMembers,
  validateCIZIPReaderVersions,
  observeGitHubCIDelivery,
} from '../../../tooling/agent/release-ci-evidence.ts';
import * as ciEvidence from '../../../tooling/agent/release-ci-evidence.ts';
import * as releasePreparation from '../bin/release-preparation.ts';
import {
  validateNativeCIInvocation,
  validateCISourceQualityInvocation,
  validateNativeCIReceipts,
  validateNativeCIDenial,
  validateNativeCIUnadmittedRun,
  nativeCIDenialDiagnostics,
  createNativeCICommandRunner,
  smokeNativeInstruction,
  nativeCIUnadmittedWorkflowDenial,
  validateCIArtifactMemberSizes,
} from '../../../tooling/agent/native-ci-delivery.ts';
import { standaloneDiscoveryFiles } from '../bin/cli-metadata.ts';
import { isUnknownSynchronousChild } from './helpers/synchronous-child-outcome.ts';
import { withWorkspaceDatabaseClose } from '../src/config/workspace-database-raw.ts';
import { standaloneBuildInputInventory } from '../tooling/maintained-source-inventory.ts';
import { sdkCompatibilityManifest } from '../tooling/pack-sdk.ts';
import { readBunPackMetadata } from '../tooling/bun-pack-metadata.ts';
import { isBooleanValue, isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

const roots = new Set<string>(),
  operation = 'local-original',
  version = '0.1.2';

const folder = '.agent/work/agent-local-release/' + operation;
const pending = '.agent/work/agent-local-release/pending.json';
const successful = '.agent/work/agent-local-release/successful.json';
const archive = '.tmp/releases/' + operation + '/vida-agent-0.1.2.tgz';

let activeCases = 0,
  outcomeUnknown = false;

type RetargetFixture = {
  root: string;
  // Producer: the fixture() release.json literal below; every member is a JSON.parse-representable value and the
  // only mutation rewrites source_binding with a binding string.
  original: Record<string, CanonicalJsonValue>;
  oldBytes: Buffer;
  bytes: Buffer;
  input: { root: string; operation: string };
  stage: () => ReturnType<typeof stageNativeRetargetCandidate>;
};

type RetargetPlanFixture = {
  custody: Array<{ copy: string; path: string; sha256: string }>;
  // Producer: retargetPlan() reads the digest-bound plan.json behind isRetargetPlanFixture; parsed JSON members
  // are structural canonical values and the only mutation rewrites elapsed_ms with a number.
  release_after: Record<string, CanonicalJsonValue>;
  digest: string;
};

type NativeCandidateFixture = ReturnType<typeof readNativeRetargetCandidate>;

type NativeCIReceiptInput = Parameters<typeof validateNativeCIReceipts>[0];

type NativeCICandidate = NativeCIReceiptInput['candidate'];

type CIDeliveryObservationInput = Parameters<typeof validateCIDeliveryObservation>[0];

type CIDeliveryRequest = CIDeliveryObservationInput['request'];

type CIDeliveryCandidate = CIDeliveryObservationInput['candidate'];

type CIDeliveryObservation = CIDeliveryObservationInput['observation'];

type CIObservationInput = { request: CIDeliveryRequest; candidate: CIDeliveryCandidate };

type DenialExpectation = Parameters<typeof validateNativeCIDenial>[1];

type PackFile = { path: string; size: number };

type CommandReceipt = {
  command: string;
  args: string[];
  code: number | null;
  signal: string | null;
  elapsed_ms: number;
  stdout: string;
  stderr: string;
};

type RunCommandOptions = {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  log?: string;
  windowsVerbatimArguments?: boolean;
};

const runCommandWithReleaseOptions: (command: string, args: string[], options?: RunCommandOptions) => Promise<string> =
  runCommand;

// Producer: the receipts fixture literal (VidaCIPhaseResult/v2 receipts, structuredClone per mutation case
// below); each mutation perturbs exactly these fields and may add the skip marker the validator rejects on.
type CIPhaseMutation = (record: {
  status: string;
  run_attempt: number;
  archive_sha256: string;
  phase: string;
  skip?: boolean;
}) => void;

type DependencyCacheEvidence = {
  id: number;
  key: string;
  ref: string;
  version: string;
  size_in_bytes: number;
  restore: 'miss';
  matched_key: null;
  save: 'confirmed';
  save_action: 'success';
};

type FetchInput = Parameters<typeof fetch>[0];

type FetchOptions = Parameters<typeof fetch>[1];

type FetchObservation = { url: string; options: FetchOptions | undefined };

function fetchURL(input: FetchInput): string {
  if (isStringValue(input)) return input;

  if (input instanceof URL) return input.href;

  return input.url;
}

function mockedFetch(
  original: typeof fetch,
  implementation: (input: FetchInput, options?: FetchOptions) => Promise<Response>,
): typeof fetch {
  return Object.assign(implementation, { preconnect: original.preconnect });
}

function hasAuthorization(options: FetchOptions | undefined, expected: string): boolean {
  return options?.headers !== undefined && new Headers(options.headers).get('Authorization') === expected;
}

function dependencyCacheFixture(): DependencyCacheEvidence {
  return {
    id: 1,
    key: 'vida-bun-install-v1-lock-bun-1.4.2-' + 'a'.repeat(64),
    ref: 'refs/heads/main',
    version: 'inert fixture cache version',
    size_in_bytes: 1,
    restore: 'miss',
    matched_key: null,
    save: 'confirmed',
    save_action: 'success',
  };
}

function pinnedZIPReaderFixture() {
  return {
    declared: { dependencies: { '@openclaw/fs-safe': '0.25.0' } },
    lock: '{"jszip": ["jszip@3.10.2", "", {}]}',
    fsSafe: { name: '@openclaw/fs-safe', version: '0.25.0' },
    zip: { name: 'jszip', version: '3.10.2' },
  };
}

type GitHubArtifactMutation = (artifact: {
  created_at: string;
  name: string;
  workflow_run: { head_sha: string };
  expired: boolean;
}) => void;

type ZIPPinMutation = (value: {
  declared: { dependencies: Record<string, string> };
  lock: string;
  fsSafe: { name: string; version: string };
  zip: { name: string; version: string };
}) => void;

function test(name: string, execute: () => Promise<void> | void, timeout?: number): void {
  if (import.meta.url.endsWith('?paired-host-fixture')) return;

  return baseTest(
    name,
    async () => {
      assert.equal(outcomeUnknown, false, 'Prior fixture outcome is UNKNOWN; no reuse');
      activeCases++;

      try {
        await execute();
      } finally {
        activeCases--;
      }
    },
    timeout,
  );
}

afterEach(() => {
  if (activeCases > 0) {
    outcomeUnknown = true;
    console.error('UNKNOWN asynchronous fixture outcome; retain owned roots:', [...roots]);
  }

  if (outcomeUnknown) return;

  for (const root of roots) {
    assert.equal(path.dirname(root), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith('vida-retarget-state-'));
    rmSync(root, { recursive: true, force: true });
  }

  roots.clear();
});

const read = (root: string, file: string) => readFileSync(path.join(root, file));

// Producer: JSON.parse of a fixture file behind the isFixtureRecord gate; parsed JSON members are structural
// canonical values (canonical-json-core domain).
function fixtureJSONRecord(text: string, message: string): Record<string, CanonicalJsonValue> {
  const value: unknown = JSON.parse(text);

  if (!isFixtureRecord(value)) throw new Error(message);

  // SAFETY: the fixture text is JSON.parse output, so its members are structural canonical values; the record
  // gate cannot narrow to canonical, so assert at this single producer gate for the manifest readers below.
  return value as Record<string, CanonicalJsonValue>;
}

type FixtureCallable = (this: unknown, ...args: unknown[]) => unknown;

function isFixtureCallable(value: unknown): value is FixtureCallable {
  return typeof value === 'function';
}

function invokeFixtureFunction(target: unknown, receiver: unknown, args: unknown[]): unknown {
  if (!isFixtureCallable(target)) throw new Error('fixture call target is not callable');

  const result: unknown = target.call(receiver, ...args);

  return result;
}

type FixtureLstatResult = { ino: number | bigint; isSymbolicLink: () => boolean };

function isFixtureLstatResult(value: unknown): value is FixtureLstatResult {
  return (
    isFixtureRecord(value) &&
    (isNumberValue(value.ino) || typeof value.ino === 'bigint') &&
    typeof value.isSymbolicLink === 'function'
  );
}

function isArchiveReader(
  value: unknown,
): value is Pick<typeof import('@openclaw/fs-safe/archive'), 'readArchiveEntry'> {
  return isFixtureRecord(value) && typeof value.readArchiveEntry === 'function';
}

function typedFixtureIO<T>(text: string, validate: (value: unknown) => value is T): T {
  const value: unknown = JSON.parse(text);

  if (!validate(value)) throw new Error('Fixture JSON does not satisfy its expected shape.');

  return value;
}

// Producer: typedFixtureIO JSON.parses the fixture file behind this gate; parsed JSON members are structural
// canonical values (canonical-json-core domain).
function fixtureRecord(value: unknown): value is Record<string, CanonicalJsonValue> {
  return isFixtureRecord(value);
}

const obj = (root: string, file: string): Record<string, CanonicalJsonValue> =>
  typedFixtureIO(read(root, file).toString('utf8'), fixtureRecord);

function isStringRecord(value: unknown): value is Record<string, string> {
  return isFixtureRecord(value) && Object.values(value).every((entry) => isStringValue(entry));
}

// The key-set check is value-agnostic: the caller's record value domain flows through the type parameter.
function hasFixtureKeys<V>(value: Record<string, V>, required: readonly string[], optional: readonly string[] = []) {
  const keys = Object.keys(value);
  const allowed = new Set([...required, ...optional]);

  return required.every((key) => Object.hasOwn(value, key)) && keys.every((key) => allowed.has(key));
}

function isCIRequest(value: unknown): value is CIDeliveryRequest {
  try {
    validateCIDeliveryRequest(value);

    return true;
  } catch {
    return false;
  }
}

function isCandidateAsset(value: unknown): value is CIDeliveryCandidate['manifest']['asset'] {
  return (
    isFixtureRecord(value) &&
    hasFixtureKeys(value, ['file', 'bytes', 'sha256']) &&
    isStringValue(value.file) &&
    isNumberValue(value.bytes) &&
    isStringValue(value.sha256)
  );
}

function isCandidateManifest(value: unknown): value is CIDeliveryCandidate['manifest'] {
  if (
    !isFixtureRecord(value) ||
    !hasFixtureKeys(value, ['schema', 'version', 'pin', 'target', 'inputs', 'payloadId', 'asset'])
  )
    return false;

  return (
    isStringValue(value.schema) &&
    isStringValue(value.version) &&
    isStringValue(value.pin) &&
    isStringValue(value.target) &&
    isStringValue(value.payloadId) &&
    Array.isArray(value.inputs) &&
    value.inputs.every(
      (input) =>
        isFixtureRecord(input) &&
        hasFixtureKeys(input, ['path', 'bytes', 'sha256']) &&
        isStringValue(input.path) &&
        isNumberValue(input.bytes) &&
        isStringValue(input.sha256),
    ) &&
    isCandidateAsset(value.asset)
  );
}

function isPackMetadata(value: unknown): value is CIDeliveryCandidate['pack_metadata'] {
  return (
    Array.isArray(value) &&
    value.every(
      (entry) =>
        isFixtureRecord(entry) &&
        isStringValue(entry.filename) &&
        Array.isArray(entry.files) &&
        entry.files.every((file) => isFixtureRecord(file) && isStringValue(file.path) && isNumberValue(file.size)) &&
        (entry.name === undefined || isStringValue(entry.name)) &&
        (entry.version === undefined || isStringValue(entry.version)),
    )
  );
}

function isCandidate(value: unknown): value is CIDeliveryCandidate {
  return (
    isFixtureRecord(value) &&
    hasFixtureKeys(
      value,
      ['operation_id', 'version', 'source_binding', 'pack_metadata', 'archive_sha256', 'manifest_sha256', 'manifest'],
      ['candidate_digest', 'asset'],
    ) &&
    (!Object.hasOwn(value, 'candidate_digest') || isStringValue(value.candidate_digest)) &&
    (!Object.hasOwn(value, 'asset') || isCandidateAsset(value.asset)) &&
    isStringValue(value.operation_id) &&
    isStringValue(value.version) &&
    isStringValue(value.source_binding) &&
    isStringValue(value.archive_sha256) &&
    isStringValue(value.manifest_sha256) &&
    isCandidateManifest(value.manifest) &&
    isPackMetadata(value.pack_metadata)
  );
}

function requireCIRequest(value: unknown): CIDeliveryRequest {
  validateCIDeliveryRequest(value);

  return value;
}

function requireCandidate(value: unknown): CIDeliveryCandidate {
  if (!isCandidate(value)) throw new Error('fixture CI candidate is malformed');

  return value;
}

function candidateManifest(value: unknown): CIDeliveryCandidate['manifest'] {
  if (!isCandidateManifest(value)) throw new Error('fixture candidate manifest is malformed');

  return value;
}

function packMetadata(value: unknown): CIDeliveryCandidate['pack_metadata'] {
  if (!isPackMetadata(value)) throw new Error('fixture pack metadata is malformed');

  return value;
}

function isFormationResult(value: unknown): value is { schema: string; targets: unknown[] } {
  return isFixtureRecord(value) && isStringValue(value.schema) && Array.isArray(value.targets);
}

function requireFormationResult(value: unknown): { schema: string; targets: unknown[] } {
  if (!isFormationResult(value)) throw new Error('fixture formation result is malformed');

  return value;
}

type NativePairIssueResult = {
  linux: CIDeliveryRequest;
  windows: CIDeliveryRequest;
  publication_admission: string;
  publication_inputs: { source_commit: string; request: string; request_linux: string; publish: boolean };
};

function isNativePairIssueResult(value: unknown): value is NativePairIssueResult {
  return (
    isFixtureRecord(value) &&
    isCIRequest(value.linux) &&
    isCIRequest(value.windows) &&
    isStringValue(value.publication_admission) &&
    isFixtureRecord(value.publication_inputs) &&
    isStringValue(value.publication_inputs.source_commit) &&
    isStringValue(value.publication_inputs.request) &&
    isStringValue(value.publication_inputs.request_linux) &&
    isBooleanValue(value.publication_inputs.publish)
  );
}

function requireNativePairIssueResult(value: unknown): NativePairIssueResult {
  if (!isNativePairIssueResult(value)) throw new Error('fixture native pair issue result is malformed');

  return value;
}

test('release state accepts supported JSON data and preserves its persisted representation', () => {
  const state = { schema: 'VidaLocalReleaseState/v1', operation_id: operation, version, status: 'running' };
  assert.equal(parseReleaseState(state), state);

  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  const file = path.join(root, 'release.json');
  writeFileSync(file, json(state));
  assert.deepEqual(releaseState(file), state);
});

test('release state rejects unsupported JSON data with the stable diagnostic', () => {
  const valid = { schema: 'VidaLocalReleaseState/v1', operation_id: operation, version, status: 'running' };

  const invalidStates: Array<[string, Record<string, CanonicalJsonValue>]> = [
    ['numeric version', { ...valid, version: 1 }],
    ['null version', { ...valid, version: null }],
    ['missing version', { schema: valid.schema, operation_id: valid.operation_id, status: valid.status }],
    ['malformed version', { ...valid, version: '1.2' }],
    ['invalid schema', { ...valid, schema: 'VidaLocalReleaseState/v2' }],
    ['invalid operation', { ...valid, operation_id: '../escape' }],
    ['invalid status', { ...valid, status: 'unknown' }],
    ['unknown key', { ...valid, unexpected: true }],
  ];

  for (const [label, state] of invalidStates) {
    assert.throws(() => parseReleaseState(state), { message: 'Local release: current state invalid' }, label);
  }
});

test('release state retains the initialized running worker source phase only in running journals', () => {
  const state = { schema: 'VidaLocalReleaseState/v1', operation_id: operation, version, status: 'running', pid: 123 };

  for (const launch_source_status of ['awaiting_assurance', 'qualified', 'packing', 'installing']) {
    const running = { ...state, launch_source_status };
    assert.deepEqual(parseReleaseState(JSON.parse(json(running))), running);
    assert.throws(() => parseReleaseState({ ...running, status: 'successful' }), /current state invalid/);
  }

  assert.deepEqual(parseReleaseState(state), state);

  for (const launch_source_status of ['running', 'packed', 'successful', 'failed', null, 1])
    assert.throws(() => parseReleaseState({ ...state, launch_source_status }), /current state invalid/);
});

test('release install basis rejects foreign, malformed and changed bindings', () => {
  const state = { schema: 'VidaLocalReleaseState/v1', operation_id: operation, version, status: 'awaiting_assurance' };

  for (const body of [
    {
      schema: 'VidaReleaseInstallBasis/v1',
      mode: 'ordinary',
      operation_id: operation,
      admission_sha256: 'a'.repeat(64),
      candidate_sha256: 'b'.repeat(64),
    },
    {
      schema: 'VidaReleaseInstallBasis/v1',
      mode: 'publication',
      operation_id: operation,
      intent_sha256: 'c'.repeat(64),
      formation_digest: 'd'.repeat(64),
    },
  ]) {
    const install_basis = { ...body, digest: sha(json(body)) };
    assert.deepEqual(parseReleaseState({ ...state, install_basis }).install_basis, install_basis);
    assert.throws(() => parseReleaseState({ ...state, install_basis: { ...install_basis, operation_id: 'foreign' } }));
    assert.throws(() => parseReleaseState({ ...state, install_basis: { ...install_basis, digest: '0'.repeat(64) } }));
    assert.throws(() => parseReleaseState({ ...state, install_basis: { ...install_basis, extra: true } }));
  }
});

test('release journal captured bytes use the same strict UTF-8 decoder', () => {
  const state = { schema: 'VidaLocalReleaseState/v1', operation_id: operation, version, status: 'awaiting_assurance' };
  const bytes = Buffer.from(json(state));
  assert.deepEqual(releaseArtifacts.decodeReleaseStateBytes(bytes), parseReleaseState(state));
  assert.throws(() =>
    releaseArtifacts.decodeReleaseStateBytes(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), bytes])),
  );
  assert.throws(() => releaseArtifacts.decodeReleaseStateBytes(Buffer.from([0xff])));
});

test('operation journal cannot drop or replace an established install basis', async () => {
  const value = await fixture();
  const file = path.join(value.root, folder, 'release.json');
  const state = releaseState(file);

  const body = {
    schema: 'VidaReleaseInstallBasis/v1',
    mode: 'ordinary',
    operation_id: operation,
    admission_sha256: 'a'.repeat(64),
    candidate_sha256: 'b'.repeat(64),
  };

  const basis = { ...body, digest: sha(json(body)) };
  saveReleaseState(file, { ...state, install_basis: basis });
  const before = readFileSync(file);
  assert.throws(() => saveReleaseState(file, state), /install basis changed/);
  assert.throws(
    () => saveReleaseState(file, { ...state, install_basis: { ...basis, candidate_sha256: 'c'.repeat(64) } }),
    /install basis changed/,
  );
  assert.deepEqual(readFileSync(file), before);
});

const initializedFixtureOverlays = [
  'packages/agent/bin/repair-release-retarget.ts',
  'packages/agent/bin/local-release-artifacts.ts',
  'packages/agent/bin/recover-completed-source-report.ts',
  'packages/agent/docs/installation.md',
  'packages/agent/tests/bun/ordinary-terminal-code-adoption.test.ts',
  'packages/agent/tests/release-github-publication.test.ts',
  'packages/agent/tests/release-retarget-state.test.ts',
  'tooling/agent/release-assurance.ts',
  'tooling/agent/release-ci-evidence.ts',
  'tooling/agent/release-local.ts',
];

function assertFixtureLockMatches(fixtureLock: Buffer, maintainedLock: Buffer): void {
  assert.ok(fixtureLock.equals(maintainedLock), 'fixture lock differs from maintained lock');
}

test('initialized fixture refuses a dirty maintained lock', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  fixtureGit(root, ['init', '-q']);
  writeFileSync(path.join(root, 'bun.lock'), 'fixture lock');
  fixtureGit(root, ['add', '--', 'bun.lock']);
  fixtureGit(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);
  const captured = Buffer.from(fixtureGit(root, ['show', 'HEAD:bun.lock']));
  assertFixtureLockMatches(captured, readFileSync(path.join(root, 'bun.lock')));
  writeFileSync(path.join(root, 'bun.lock'), 'dirty fixture lock');
  assert.throws(
    () => assertFixtureLockMatches(captured, readFileSync(path.join(root, 'bun.lock'))),
    /fixture lock differs from maintained lock/,
  );
});

async function initializedParentWorkerFixture(withTestEvidence: boolean, approvedIdentity = false) {
  const scenarioStarted = performance.now();
  const sourceRoot = path.resolve(import.meta.dir, '../../..');
  const sourceCommit = fixtureGit(sourceRoot, ['rev-parse', '--verify', 'HEAD^{commit}']);
  const observationDeadline = scenarioStarted + 55_000;
  let previousPhase = scenarioStarted;

  const phase = (name: string) => {
    const now = performance.now();
    console.error(
      'FIXTURE_PHASE ' +
        JSON.stringify({
          name,
          elapsed_ms: Math.round(now - previousPhase),
          total_ms: Math.round(now - scenarioStarted),
        }),
    );
    previousPhase = now;
  };

  const root = await makeFreshRepository('vida-initialized-release-', { includeLocalInstructions: false });
  const snapshotRoot = mkdtempSync(path.join(tmpdir(), 'vida-initialized-source-'));
  console.error('Retained initialized release fixture: ' + root);
  console.error('Retained initialized source snapshot: ' + snapshotRoot);

  if (approvedIdentity) {
    const render = (value: string) =>
      value
        .replaceAll('{{REPOSITORY}}', 'vida-agent')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'VIDAAGENT')
        .replaceAll('{{PRODUCT_PREFIX}}', 'AGENT')
        .replaceAll('{{PROJECT}}', 'agent')
        .replaceAll('{{PROJECTS}}', 'agent')
        .replaceAll('{{BUNDLE}}', 'vida-agent')
        .replaceAll('{{CREATED_AT}}', '2026-10-10T00:00:00.000Z');

    for (const [source, target] of [
      ['AGENTS.template.md', 'AGENTS.md'],
      ['AGENT.sidecar.template.md', 'AGENT.sidecar.md'],
      ['agent-runtime.config.template.v1.yaml', 'agent-runtime.config.v1.yaml'],
      ['documentation-policy.template.v1.json', 'docs/agent-instructions/documentation-policy.v1.json'],
    ])
      writeFileSync(
        path.join(root, target!),
        render(readFileSync(path.join(sourceRoot, 'packages/agent/templates', source!), 'utf8')),
      );
    const identity = readRuntimeConfigIdentityForObservation(root);
    assert.equal(identity.repository_id, 'vida-agent');
    assert.equal(identity.bundle, 'vida-agent');
    assert.ok(identity.project_ids.includes('agent'));
  }

  phase('fixture_identity');
  const archive = path.join(snapshotRoot, 'source-snapshot.tar');

  const sourcePaths = getReleaseSourceRoots()
    .map((entry) => entry.path)
    .filter((entry) => entry !== 'agent-runtime.config.v1.yaml' && entry !== 'AGENT.sidecar.md');

  const captured = spawnSync(
    'git',
    ['archive', '--format=tar', '-o', archive, sourceCommit, '--', ...sourcePaths, 'install/install.sh'],
    { cwd: sourceRoot, encoding: 'utf8', timeout: 15000, windowsHide: true },
  );

  if (isUnknownSynchronousChild(captured)) outcomeUnknown = true;
  assert.equal(captured.status, 0, 'fixture archive: ' + captured.stderr);
  phase('capture');

  const unpacked = spawnSync('tar', ['-xf', archive, '-C', root], {
    encoding: 'utf8',
    timeout: 20000,
    windowsHide: true,
  });

  if (isUnknownSynchronousChild(unpacked)) outcomeUnknown = true;
  assert.equal(unpacked.status, 0, 'fixture extraction: ' + unpacked.stderr);
  phase('extract');
  rmSync(archive);

  for (const file of initializedFixtureOverlays) copyFileSync(path.join(sourceRoot, file), path.join(root, file));

  if (withTestEvidence)
    cpSync(path.join(sourceRoot, 'packages/agent/dist'), path.join(root, 'packages/agent/dist'), { recursive: true });
  phase('overlay_and_generated');
  {
    const fixturePackage = path.join(root, 'packages/agent');
    const maintainedPackage = path.join(sourceRoot, 'packages/agent');
    assertFixtureLockMatches(
      readFileSync(path.join(fixturePackage, 'bun.lock')),
      readFileSync(path.join(maintainedPackage, 'bun.lock')),
    );
    assert.equal(readPin(fixturePackage), Bun.version);
    assert.equal(readPin(maintainedPackage), Bun.version);
    const fixtureManifest: unknown = JSON.parse(readFileSync(path.join(fixturePackage, 'package.json'), 'utf8'));
    const maintainedManifest: unknown = JSON.parse(readFileSync(path.join(maintainedPackage, 'package.json'), 'utf8'));
    assert.ok(isFixtureRecord(fixtureManifest) && isFixtureRecord(maintainedManifest));

    for (const field of ['dependencies', 'devDependencies']) {
      const declared: unknown = fixtureManifest[field];
      assert.ok(isFixtureRecord(declared));
      assert.deepEqual(declared, maintainedManifest[field]);

      for (const [name, version] of Object.entries(declared)) {
        assert.equal(typeof version, 'string');
        const installed = path.join(maintainedPackage, 'node_modules', name);
        const metadata: unknown = JSON.parse(readFileSync(path.join(installed, 'package.json'), 'utf8'));
        assert.ok(isFixtureRecord(metadata));
        assert.equal(metadata.version, version, 'fixture dependency ' + name);
        const destination = path.join(fixturePackage, 'node_modules', name);
        mkdirSync(path.dirname(destination), { recursive: true });
        symlinkSync(installed, destination, process.platform === 'win32' ? 'junction' : 'dir');
      }
    }
  }

  phase('dependencies');
  const initialized = await completeProjectUpgradeFixture(root);

  if (approvedIdentity) {
    assert.equal(initialized.plan.repository_id, 'vida-agent');
    assert.ok(initialized.plan.project_ids.includes('agent'));
  }

  phase('initialize');
  const workspace = initialized.workspaceId;
  const databasePath = '.vida/work/workspace.v1.sqlite';
  const userHome = path.join(root, '.fixture-user');
  mkdirSync(userHome);

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    HOME: userHome,
    USERPROFILE: userHome,
    LOCALAPPDATA: userHome,
    XDG_DATA_HOME: userHome,
    BUN_RUNTIME_TRANSPILER_CACHE_PATH: '0',
    NODE_PATH: [path.join(sourceRoot, 'node_modules'), path.join(sourceRoot, 'packages/agent/node_modules')].join(
      path.delimiter,
    ),
  };

  delete env.GITHUB_TOKEN;
  delete env.GH_TOKEN;
  const prepared = await releaseLocal.prepareRelease(root);
  assert.ok(prepared);

  if (withTestEvidence) {
    const inputs = ['packages/agent/package.json'];
    const binding = testInputBinding(root, inputs);

    const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = `.tmp/initialized-${lane}.json`;

      const bytes = Buffer.from(
        JSON.stringify({ exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' }),
      );

      write(root, file, bytes);

      return { lane, path: file, inputs, input_binding: binding, sha256: sha(bytes) };
    });

    write(
      root,
      `.agent/work/agent-local-release/${prepared.operation_id}/tests.json`,
      JSON.stringify({ operation_id: prepared.operation_id, version: prepared.version, tests }),
    );
  }

  phase('prepare_and_evidence');
  const parentStarted = performance.now();

  const parent = Bun.spawn(
    [process.execPath, '--no-install', 'tooling/agent/release-local.ts', '--pack-npm', prepared.operation_id],
    { cwd: root, env, stdin: 'ignore', stdout: 'pipe', stderr: 'pipe', windowsHide: true },
  );

  const parentStdout = new Response(parent.stdout).text();
  const parentStderr = new Response(parent.stderr).text();
  let parentTimedOut = false;
  let parentStopError: unknown;

  const parentTimer = setTimeout(() => {
    parentTimedOut = true;

    try {
      parent.kill();
    } catch (error) {
      parentStopError = error;
    }
  }, 15_000);

  let parentStatus: number;

  try {
    parentStatus = await parent.exited;
  } finally {
    clearTimeout(parentTimer);
  }

  const [stdout, stderr] = await Promise.all([parentStdout, parentStderr]);
  const parentElapsed = performance.now() - parentStarted;
  phase('parent_reserve');

  if (parentTimedOut || parentElapsed >= 15_000) outcomeUnknown = true;
  assert.ok(
    !parentTimedOut && parentElapsed < 15_000 && parentStatus === 0,
    `initialized parent transition status=${parentStatus} timeout=${parentTimedOut} elapsed_ms=${Math.round(parentElapsed)} stop_error=${parentStopError instanceof Error ? parentStopError.message : typeof parentStopError}: ${stderr}\n${stdout}`,
  );

  if (stderr) console.error(stderr.trimEnd());
  assert.ok(stdout.trim(), 'initialized parent did not return a journal');
  const running: unknown = JSON.parse(stdout);
  assert.ok(isFixtureRecord(running));
  assert.equal(running.status, 'running');
  assert.equal(running.launch_source_status, 'awaiting_assurance');
  assert.ok(isNumberValue(running.pid) && running.pid > 0);
  const readback = parseReleaseState(running);
  assert.equal(readback.launch_source_status, 'awaiting_assurance');
  let exited = false;

  while (performance.now() < observationDeadline) {
    try {
      process.kill(running.pid, 0);
    } catch (error) {
      if (isFixtureRecord(error) && error.code === 'ESRCH') {
        exited = true;
        break;
      }

      throw error;
    }

    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  if (!exited) {
    outcomeUnknown = true;
    throw Error('Initialized fixture child has not reached observed process exit; retain ' + root);
  }

  phase('worker_exit');
  const observed = new Database(path.join(root, databasePath), { readonly: true });

  try {
    const row = observed
      .query<
        {
          phase: string;
          launch_pid: number | null;
          owner_kind: string;
          revision: number;
          evidence_digest: string | null;
        },
        [string, string]
      >(
        'SELECT phase,launch_pid,owner_kind,revision,evidence_digest FROM agent_host_service_operation_custody WHERE workspace_id=? AND operation_id=?',
      )
      .get(workspace, String(running.operation_id));

    assert.ok(row);
    assert.equal(row.owner_kind, 'release-pack-worker');
    const log = readFileSync(path.join(root, '.tmp/releases', String(running.operation_id), 'worker.log'), 'utf8');

    if (withTestEvidence) {
      assert.equal(row.phase, 'terminal', 'initialized worker: ' + log);
      const operationId = String(running.operation_id);
      const journal = releaseState(path.join(root, '.agent/work/agent-local-release', operationId, 'release.json'));

      const archiveBytes = readFileSync(
        path.join(root, '.tmp/releases', operationId, `vida-agent-${journal.version}.tgz`),
      );

      assert.equal(journal.status, 'awaiting_assurance');
      assert.equal(journal.tarball_sha256, sha(archiveBytes));
      assert.ok(archiveBytes.length > 0);
      const packLog: unknown = JSON.parse(read(root, `.tmp/releases/${operationId}/pack.json`).toString('utf8'));
      assert.ok(isFixtureRecord(packLog) && packLog.code === 0 && isNumberValue(packLog.elapsed_ms));
      console.error('FIXTURE_PACK ' + JSON.stringify({ elapsed_ms: packLog.elapsed_ms, code: packLog.code }));
      assert.equal(
        row.evidence_digest,
        sha(
          json({
            schema: 'VidaReleaseWorkerEvidence/v1',
            journal_digest: sha(json(journal)),
            archive_digest: sha(archiveBytes),
            installed_command_digest: null,
          }),
        ),
      );
      assert.equal(row.launch_pid, null);
      assert.ok(row.revision >= 4, 'child claim and terminal transition were not observed');
      phase('terminal_readback');
      assert.ok(performance.now() - scenarioStarted < 60_000, 'initialized scenario exceeded its existing 60s budget');

      return {
        root,
        workspace,
        operation: operationId,
        version: journal.version,
        journal,
        archive: archiveBytes,
        scenarioStarted,
        sourceCommit,
      };
    } else assert.equal(row.phase, 'unknown');
    assert.equal(row.launch_pid, null);
    assert.ok(row.revision >= 4, 'child claim and UNKNOWN transition were not observed');

    if (!withTestEvidence)
      assert.match(log, /current local retained-behavior\/static logs and CI\/CD build\/install evidence/);
    phase('unknown_readback');
    assert.ok(performance.now() - scenarioStarted < 60_000, 'initialized scenario exceeded its existing 60s budget');
  } finally {
    observed.close();
  }
}

test('initialized parent and child claim fence missing local proof as UNKNOWN', async () => {
  await initializedParentWorkerFixture(false);
}, 60000);

test('initialized parent and child complete a fixture-qualified package worker', async () => {
  await initializedParentWorkerFixture(true);
}, 60000);

test('initialized terminal pack issues sealed native producer pair', async () => {
  const packed = await initializedParentWorkerFixture(true, true);
  assert.ok(packed);
  const journalPath = `.agent/work/agent-local-release/${packed.operation}/release.json`;
  const before = read(packed.root, journalPath);
  const gitStarted = performance.now();
  assert.equal(readdirSync(path.join(packed.root, '.git')).length, 0);
  fixtureGit(packed.root, ['init', '-q', '-b', 'main']);
  writeFileSync(path.join(packed.root, '.git/info/exclude'), '**/node_modules/\n');
  const commit = commitInitializedFixture(packed.root, packed.sourceCommit);
  console.error(
    'FIXTURE_PHASE ' +
      JSON.stringify({
        name: 'fixture_commit',
        elapsed_ms: Math.round(performance.now() - gitStarted),
        total_ms: Math.round(performance.now() - packed.scenarioStarted),
      }),
  );
  const pairStarted = performance.now();
  const pair = await ciEvidence.issueApprovedNativePair({ root: packed.root, operation: packed.operation, commit });
  console.error(
    'FIXTURE_PHASE ' +
      JSON.stringify({
        name: 'pair_issuance',
        elapsed_ms: Math.round(performance.now() - pairStarted),
        total_ms: Math.round(performance.now() - packed.scenarioStarted),
      }),
  );
  assert.equal(pair.linux.operation_id, packed.operation);
  assert.equal(pair.windows.operation_id, packed.operation);
  assert.equal(pair.linux.version, packed.version);
  assert.equal(pair.windows.version, packed.version);
  assert.equal(pair.linux.source_binding, pair.windows.source_binding);
  assert.equal(pair.linux.source_binding, releaseSourceBinding(packed.root).source_binding);
  assert.equal(pair.linux.source_binding, committedFixtureBinding(packed.root, commit));
  const selection = ciEvidence.readNativePairSelection(packed.root, packed.operation);
  assert.ok(selection);
  assert.deepEqual(selection.linux, pair.linux);
  assert.deepEqual(selection.windows, pair.windows);
  assert.deepEqual(read(packed.root, journalPath), before);
  assert.ok(
    performance.now() - packed.scenarioStarted < 60_000,
    'initialized pair scenario exceeded its existing 60s budget',
  );
}, 60000);

async function verifyWithoutMaterializingSource<T>(verify: () => Promise<T>): Promise<T> {
  const opened = spyOn(ciEvidence, 'openNativePairCommittedSource');

  try {
    const proof = await verify();
    assert.equal(opened.mock.calls.length, 0, 'read-only custody proof does not materialize Source');

    return proof;
  } finally {
    opened.mockRestore();
  }
}

const initializedHandoffBudgetMs = process.platform === 'win32' ? 120_000 : 60_000;

test(
  'initialized terminal pack joins qualified publication and verifies handoff custody',
  async () => {
    const packed = await initializedParentWorkerFixture(true, true);
    assert.ok(packed);
    fixtureGit(packed.root, ['init', '-q', '-b', 'main']);
    writeFileSync(path.join(packed.root, '.git/info/exclude'), '**/node_modules/\n');
    const commit = commitInitializedFixture(packed.root, packed.sourceCommit);
    const pair = await ciEvidence.issueApprovedNativePair({ root: packed.root, operation: packed.operation, commit });
    console.error(
      'FIXTURE_PHASE ' +
        JSON.stringify({ name: 'pair_issuance', total_ms: Math.round(performance.now() - packed.scenarioStarted) }),
    );
    const folder = `.agent/work/agent-local-release/${packed.operation}`;
    await withPairProvider(
      { root: packed.root, commit, pair },
      packed.operation,
      packed.version,
      folder,
      '.agent/work/agent-local-release/pending.json',
      undefined,
      true,
    );
    console.error(
      'FIXTURE_PHASE ' +
        JSON.stringify({ name: 'qualification', total_ms: Math.round(performance.now() - packed.scenarioStarted) }),
    );

    const database = serviceCustody.openServiceOperationDatabase(
      packed.root,
      '.vida/work/workspace.v1.sqlite',
      packed.workspace,
    );

    try {
      const row = serviceCustody.readServiceOperationCustodyForOperation(database, packed.workspace, packed.operation);
      assert.ok(row && row.phase === 'terminal' && row.owner_kind === 'release-pack-worker');
      const journal = read(packed.root, folder + '/release.json');

      const proof = await verifyWithoutMaterializingSource(() =>
        releaseLocal.verifyRetargetHandoffProof(packed.root, packed.operation, row),
      );

      assert.ok(proof && proof.phase === 'prepared');
      assert.equal(proof.previous_evidence_digest, row.evidence_digest);

      const terminal = await verifyWithoutMaterializingSource(() =>
        releaseLocal.verifyRetargetedPackTerminalProof(packed.root, packed.operation, row),
      );

      assert.deepEqual(terminal, { phase: 'terminal', evidence_digest: row.evidence_digest });
      const staleHandoffSource = spyOn(ciEvidence, 'readNativePairCommittedEvidence');
      const staleQualification = spyOn(releaseArtifacts, 'readUniquePublicationQualification');

      try {
        await assert.rejects(
          releaseLocal.verifyRetargetHandoffProof(packed.root, packed.operation, {
            ...row,
            evidence_digest: '0'.repeat(64),
          }),
          /Terminal npm pack custody differs/,
        );
        assert.equal(staleHandoffSource.mock.calls.length, 0);
        assert.equal(staleQualification.mock.calls.length, 0);
      } finally {
        staleQualification.mockRestore();
        staleHandoffSource.mockRestore();
      }

      assert.deepEqual(
        serviceCustody.readServiceOperationCustodyForOperation(database, packed.workspace, packed.operation),
        row,
      );
      assert.deepEqual(read(packed.root, folder + '/release.json'), journal);
    } finally {
      serviceCustody.closeServiceOperationDatabase(database);
    }

    const elapsed = performance.now() - packed.scenarioStarted;
    console.error('FIXTURE_PHASE ' + JSON.stringify({ name: 'handoff_proof', total_ms: Math.round(elapsed) }));
    assert.ok(
      elapsed < initializedHandoffBudgetMs,
      `initialized release handoff exceeded ${initializedHandoffBudgetMs / 1_000}s`,
    );
  },
  initializedHandoffBudgetMs,
);

function isRetargetPlanFixture(value: unknown): value is RetargetPlanFixture {
  if (!isFixtureRecord(value) || !Array.isArray(value.custody) || !isFixtureRecord(value.release_after)) return false;

  return (
    value.custody.every(
      (entry) =>
        isFixtureRecord(entry) && isStringValue(entry.copy) && isStringValue(entry.path) && isStringValue(entry.sha256),
    ) && isStringValue(value.digest)
  );
}

const retargetPlan = (root: string): RetargetPlanFixture =>
  typedFixtureIO(read(root, folder + '/retarget/plan.json').toString('utf8'), isRetargetPlanFixture);

function readCandidate(input: { root: string; operation: string; published?: boolean }): NativeCandidateFixture {
  return readNativeRetargetCandidate(input);
}

function readCandidateWithoutSourceDist(input: {
  root: string;
  operation: string;
  published?: boolean;
}): NativeCandidateFixture {
  const sourceDist = path.join(input.root, 'packages/agent/dist'),
    heldDist = path.join(input.root, '.tmp/held-source-dist');

  renameSync(sourceDist, heldDist);

  try {
    assert.equal(existsSync(sourceDist), false);

    return readCandidate(input);
  } finally {
    renameSync(heldDist, sourceDist);
  }
}

function requestForCI(args: Parameters<typeof recordCIDeliveryRequest>[0]): CIDeliveryRequest {
  const request = recordCIDeliveryRequest(args);

  if (request.schema !== 'VidaCIDeliveryRequest/v1') throw new Error('CI request schema differs.');

  return { ...request, schema: 'VidaCIDeliveryRequest/v1' };
}

function nativeCandidateForRequest(request: CIDeliveryRequest, archive: Buffer): NativeCICandidate {
  const asset = Buffer.from('inert native asset fixture; never execute');

  return {
    operation_id: request.operation_id,
    version: request.version,
    source_binding: request.source_binding,
    archive_sha256: sha(archive),
    manifest_sha256: sha('inert native manifest'),
    pack_metadata: [
      {
        name: 'vida-agent',
        version: request.version,
        filename: 'vida-agent-' + request.version + '.tgz',
        files: [{ path: 'dist/standalone/manifest.json', size: 1 }],
      },
    ],
    manifest: {
      schema: 'VidaStandaloneBuild/v1',
      version: request.version,
      pin: '1.4.2',
      target: request.target,
      inputs: [{ path: 'src/index.ts', bytes: 1, sha256: sha('inert source') }],
      asset: { file: 'vida-agent-' + request.target, sha256: sha(asset), bytes: asset.length },
      payloadId: sha('inert payload'),
    },
  };
}

function malformedObservation(value: unknown): CIDeliveryObservation {
  // SAFETY: intentionally fabricates malformed observations, including non-objects, for validators that must reject them.
  return value as CIDeliveryObservation;
}

function ciCandidateForRequest(request: CIDeliveryRequest, archive: Buffer): CIDeliveryCandidate {
  const assetBytes = Buffer.from('inert fixture native asset; never execute');

  return {
    operation_id: request.operation_id,
    version: request.version,
    source_binding: request.source_binding,
    archive_sha256: sha(archive),
    manifest_sha256: sha('inert fixture manifest'),
    pack_metadata: [
      {
        name: 'vida-agent',
        version: request.version,
        filename: 'vida-agent-' + request.version + '.tgz',
        files: [{ path: 'dist/standalone/manifest.json', size: 1 }],
      },
    ],
    manifest: {
      schema: 'VidaStandaloneBuild/v1',
      version: request.version,
      pin: '1.4.2',
      target: request.target,
      inputs: [{ path: 'src/index.ts', bytes: 1, sha256: sha('inert fixture source') }],
      payloadId: sha('inert fixture payload'),
      asset: {
        file: 'vida-agent-' + request.target + (request.target.startsWith('bun-windows-') ? '.exe' : ''),
        bytes: assetBytes.length,
        sha256: sha(assetBytes),
      },
    },
  };
}

function write<Value extends object>(
  root: string,
  file: string,
  value: string | Buffer | NodeJS.ArrayBufferView | Value,
) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });

  if (isObjectValue(value) && !Buffer.isBuffer(value)) writeFileSync(path.join(root, file), json(value));
  else if (isStringValue(value) || Buffer.isBuffer(value) || ArrayBuffer.isView(value))
    writeFileSync(path.join(root, file), value);
  else writeFileSync(path.join(root, file), json(value));
}

function metadata(bytes: Buffer, files: PackFile[], selectedVersion = version) {
  return [
    {
      name: 'vida-agent',
      version: selectedVersion,
      filename: 'vida-agent-' + selectedVersion + '.tgz',
      integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64'),
      files,
    },
  ];
}

test('packed source verification rejects a missing or non-file manifest and changed payload', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  const packageRoot = path.join(root, 'source');
  mkdirSync(packageRoot);
  const manifest = Buffer.from('{"name":"fixture"}');
  const payload = Buffer.from('payload');
  const contents = { 'package/package.json': manifest, 'package/lib.js': payload };
  const bytes = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());
  const tarball = path.join(root, 'package.tgz');
  const manifestPath = path.join(packageRoot, 'package.json');
  const payloadPath = path.join(packageRoot, 'lib.js');
  writeFileSync(tarball, bytes);
  writeFileSync(manifestPath, manifest);
  writeFileSync(payloadPath, payload);

  const [entry] = metadata(bytes, [
    { path: 'package.json', size: manifest.length },
    { path: 'lib.js', size: payload.length },
  ]);

  assert.ok(entry);
  const pack: Parameters<typeof releaseLocal.verifyPackedSources>[1] = [entry];

  const verify = () =>
    releaseLocal.verifyPackedSources(root, pack, tarball, import.meta.filename, manifest, packageRoot);

  await verify();
  writeFileSync(payloadPath, 'changed');
  await assert.rejects(verify(), /Current packaged bytes differ: package\/lib.js/);
  writeFileSync(payloadPath, payload);
  rmSync(manifestPath);
  await assert.rejects(verify(), /Current packaged bytes differ: package\/package.json/);
  mkdirSync(manifestPath);
  await assert.rejects(verify(), /Current packaged bytes differ: package\/package.json/);
});

function isCommandReceipt(value: unknown): value is CommandReceipt {
  if (!isFixtureRecord(value)) return false;
  const command: unknown = value.command;
  const args: unknown = value.args;
  const elapsedMs: unknown = value.elapsed_ms;
  const stdout: unknown = value.stdout;
  const stderr: unknown = value.stderr;
  const code: unknown = value.code;
  const signal: unknown = value.signal;

  return (
    isStringValue(command) &&
    Array.isArray(args) &&
    Number.isFinite(elapsedMs) &&
    isStringValue(stdout) &&
    isStringValue(stderr) &&
    ((Number.isInteger(code) && signal === null) || (code === null && isStringValue(signal) && signal.length > 0))
  );
}

test('ordinary command failures retain bounded stdout and stderr diagnostics with full terminal receipts', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-command-'));
  roots.add(root);

  const successArgs = [
    '--no-env-file',
    '--no-install',
    '-e',
    'process.stdout.write("  result  \\n");process.stderr.write("ordinary warning")',
  ];

  const commands: Array<{ mode: string; args: string[] }> = [
    ...['stdout', 'stderr', 'both'].map((mode) => {
      const script = `const mode=${JSON.stringify(mode)};if(mode!=='stderr')process.stdout.write('x'.repeat(2050)+'stdout diagnostic');if(mode!=='stdout')process.stderr.write('y'.repeat(2050)+'stderr diagnostic');process.exit(2)`;

      return { mode, args: ['--no-env-file', '--no-install', '-e', script] };
    }),
    { mode: 'success', args: successArgs },
  ];

  const started = process.hrtime.bigint();
  let deadlineTimer: ReturnType<typeof setTimeout> | undefined;

  const deadline = new Promise<{ kind: 'deadline' }>((resolve) => {
    deadlineTimer = setTimeout(() => resolve({ kind: 'deadline' }), 4000);
  });

  const observations = Promise.allSettled(
    commands.map(async ({ mode, args }) => {
      let value,
        message = null;

      try {
        value = await runCommandWithReleaseOptions(process.execPath, args, {
          cwd: root,
          env: pinnedEnvironment(process.execPath),
          log: path.resolve(root, mode + '.json'),
        });
      } catch (error) {
        assert.ok(error instanceof Error);
        message = error.message;
      }

      writeFileSync(
        path.resolve(root, mode + '-observed.json'),
        json(mode === 'success' ? { value, message } : { message, args }),
      );
    }),
  );

  let joined: { kind: 'settled'; results: PromiseSettledResult<void>[] } | { kind: 'deadline' };

  try {
    joined = await Promise.race([observations.then((results) => ({ kind: 'settled' as const, results })), deadline]);
  } finally {
    if (deadlineTimer) clearTimeout(deadlineTimer);
  }

  const elapsedMs = Number(process.hrtime.bigint() - started) / 1e6;

  if (joined.kind !== 'settled' || elapsedMs > 4000) {
    outcomeUnknown = true;
    assert.fail(
      'UNKNOWN ordinary command observations exceeded the 4000ms deadline; retain root and partial streams: ' + root,
    );
  }

  const receipts: Record<string, CommandReceipt> = {};

  for (const { mode } of commands) {
    const log = path.resolve(root, mode + '.json');

    if (!existsSync(log)) {
      outcomeUnknown = true;
      assert.fail('UNKNOWN ordinary command close receipt missing; retain root and child state: ' + root);
    }

    let receipt;

    try {
      receipt = typedFixtureIO(readFileSync(log, 'utf8'), isCommandReceipt);
    } catch {
      outcomeUnknown = true;
      assert.fail('UNKNOWN ordinary command close receipt incomplete; retain root and child state: ' + root);
    }

    if (!isCommandReceipt(receipt)) {
      outcomeUnknown = true;
      assert.fail('UNKNOWN ordinary command close receipt partial; retain root and child state: ' + root);
    }

    receipts[mode] = receipt;
  }

  if (joined.results.some((result) => result.status !== 'fulfilled')) {
    assert.fail('Ordinary command observation record could not be saved after terminal receipts: ' + root);
  }

  for (const mode of ['stdout', 'stderr', 'both']) {
    const script = `const mode=${JSON.stringify(mode)};if(mode!=='stderr')process.stdout.write('x'.repeat(2050)+'stdout diagnostic');if(mode!=='stdout')process.stderr.write('y'.repeat(2050)+'stderr diagnostic');process.exit(2)`;
    const args = ['--no-env-file', '--no-install', '-e', script];
    const observed = typedFixtureIO(readFileSync(path.join(root, mode + '-observed.json'), 'utf8'), fixtureRecord);
    assert.equal(typeof observed.message, 'string', 'Nonzero command must reject');
    assert.deepEqual(observed.args, args);
    // SAFETY: the typeof assert above checks string at runtime; assert.equal cannot narrow the type system.
    const message = observed.message as string;
    const body = message.slice(message.indexOf('\n') + 1);
    assert.ok(body.includes('\nstdout:\n'), 'Output must be in the diagnostic body, not literal command arguments');
    assert.ok(body.includes('stderr:\n'));
    assert.ok(body.length <= 4096 + 32, 'Each diagnostic stream tail stays bounded');
    const receipt = receipts[mode];
    assert.ok(receipt);
    assert.equal(receipt.code, 2);
    assert.equal(receipt.signal, null);
    assert.equal(receipt.command, process.execPath);
    assert.deepEqual(receipt.args, args);
    const stdout = mode === 'stderr' ? '' : 'x'.repeat(2050) + 'stdout diagnostic';
    const stderr = mode === 'stdout' ? '' : 'y'.repeat(2050) + 'stderr diagnostic';
    assert.equal(receipt.stdout, stdout, 'Full saved stdout is not truncated');
    assert.equal(receipt.stderr, stderr, 'Full saved stderr is not truncated');
    assert.equal(body, 'stderr:\n' + stderr.slice(-2048) + '\nstdout:\n' + stdout.slice(-2048));
  }

  assert.equal(
    typedFixtureIO(readFileSync(path.join(root, 'success-observed.json'), 'utf8'), fixtureRecord).value,
    'result',
  );
  const success = receipts.success;
  assert.ok(success);
  assert.equal(success.command, process.execPath);
  assert.deepEqual(success.args, successArgs);
  assert.equal(success.code, 0);
  assert.equal(success.signal, null);
  assert.equal(success.stdout, '  result  \n');
  assert.equal(success.stderr, 'ordinary warning');
});
// Tiny inert archive members are state-machine fixtures; no build, package command or installation is executed.

async function fixture({ success = false }: { success?: boolean } = {}): Promise<RetargetFixture> {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);

  const manifest = {
    name: 'vida-agent',
    version,
    files: [
      'bin/**',
      'lib.js',
      'dist/src/**',
      'dist/standalone/**',
      'dist/schemas/**',
      'instructions/**',
      'schemas/**',
      'src/**',
      'templates/**',
      'tooling/**',
      'TESTING.md',
      '.bun-version',
      'bun.lock',
      'bunfig.toml',
    ],
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    type: 'module',
    main: './dist/src/index.js',
    types: './dist/src/index.d.ts',
    exports: {
      '.': {
        types: './dist/src/index.d.ts',
        import: './dist/src/index.js',
        default: './dist/src/index.js',
      },
      './trusted-host': {
        types: './dist/src/trusted-host.d.ts',
        'agent-runtime-host': './dist/src/trusted-host.js',
      },
    },
    engines: { bun: '1.4.2' },
    packageManager: 'bun@1.4.2',
  };

  write(root, 'packages/agent/package.json', manifest);
  write(root, 'packages/agent/lib.js', 'export const inert = 1;\n');

  const sourceFiles = {
    'bin/vida-agent.ts': '#!/usr/bin/env node\n// inert development fixture entrypoint\n',
    'tooling/maintained-source-inventory.ts': '// inert inventory fixture\n',
    'tooling/build-standalone.ts': '// inert build fixture; never executed\n',
    'tooling/standalone-dependency-capture.ts': '// inert dependency capture fixture\n',
    'tooling/pack-sdk.ts': '// inert pack fixture; never executed\n',
    'tooling/owned-staging.ts': '// inert staging fixture; never executed\n',
    'src/index.ts': 'export const inert = true;\n',
    'dist/src/index.js': 'export const inert = true;\n',
    'dist/src/index.d.ts': 'export declare const inert: boolean;\n',
    'dist/src/runtime.js': 'export const inertRuntime = true;\n',
    'dist/src/trusted-host.js': 'export const inertHost = true;\n',
    'dist/src/trusted-host.d.ts': 'export declare const inertHost: boolean;\n',
    'dist/src/documentation/transition-proof.js': 'export const inertProof = true;\n',
    'schemas/fixture.v1.schema.json': '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}\n',
    'dist/schemas/fixture.v1.schema.json':
      '{"$schema":"https://json-schema.org/draft/2020-12/schema","type":"object"}\n',
    'instructions/README.md': '# Inert instruction fixture\n',
    'templates/agent-runtime.config.template.v1.yaml': 'schema: inert-fixture\n',
    'TESTING.md': '# Inert development fixture\n',
    '.bun-version': '1.4.2\n',
    'bun.lock': '{"lockfileVersion":1,"workspaces":{}}\n',
    'bunfig.toml': '[install]\n',
  };

  for (const [file, contents] of Object.entries(sourceFiles)) write(root, 'packages/agent/' + file, contents);

  for (const file of standaloneDiscoveryFiles) {
    const relative = 'packages/agent/' + file;

    if (!existsSync(path.join(root, relative))) write(root, relative, '// inert discovery fixture\n');
  }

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
    source_binding: sha('old Source'),
    pack_metadata: metadata(oldBytes, [{ path: 'lib.js', size: 1 }]),
    tarball_sha256: sha(oldBytes),
  };

  write(root, folder + '/release.json', original);
  write(root, pending, { schema: original.schema, operation_id: operation, version, status: 'awaiting_assurance' });

  if (success)
    write(root, successful, {
      schema: original.schema,
      operation_id: 'local-prior',
      version: '0.1.1',
      status: 'successful',
    });
  write(root, archive, oldBytes);
  write(root, '.tmp/old-log.json', { command: 'inert', exit_code: 1 });
  write(root, '.tmp/old-input.json', { observed: 'UNKNOWN' });
  write(root, folder + '/tests.json', { tests: [{ path: '.tmp/old-log.json', inputs: ['.tmp/old-input.json'] }] });
  write(root, folder + '/source-seal.json', { entries: [{ path: 'packages/agent/lib.js', sha256: sha('old') }] });

  const asset = Buffer.from('inert bytes; never execute'),
    file = 'vida-agent-bun-linux-x64';

  const inputs = standaloneBuildInputInventory(path.join(root, 'packages/agent')).map((file) => {
    const bytes = read(root, 'packages/agent/' + file);

    return { path: file, bytes: bytes.length, sha256: sha(bytes) };
  });

  const native = {
    schema: 'VidaStandaloneBuild/v1',
    version,
    pin: '1.4.2',
    target: 'bun-linux-x64',
    payloadId: sha('inert embedded payload'),
    inputs,
    asset: { file, bytes: asset.length, sha256: sha(asset) },
  };

  const contents = {
    'package/package.json': json(manifest),
    'package/lib.js': read(root, 'packages/agent/lib.js'),
    'package/dist/src/index.d.ts': read(root, 'packages/agent/dist/src/index.d.ts'),
    'package/dist/src/trusted-host.d.ts': read(root, 'packages/agent/dist/src/trusted-host.d.ts'),
    ...Object.fromEntries(inputs.map(({ path: file }) => ['package/' + file, read(root, 'packages/agent/' + file)])),
    'package/dist/standalone/manifest.json': json(native),
    ['package/dist/standalone/' + file]: asset,
  };

  const bytes = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

  const files = Object.entries(contents).map(([file, value]) => ({
    path: file.slice(8),
    size: Buffer.byteLength(value),
  }));

  write(root, '.tmp/candidate/vida-agent-0.1.2.tgz', bytes);
  write(root, '.tmp/candidate.json', {
    schema: 'VidaNativeRetargetCandidate/v1',
    operation_id: operation,
    version,
    archive: '.tmp/candidate/vida-agent-0.1.2.tgz',
    pack_metadata: metadata(bytes, files),
    source_binding: releaseSourceBinding(root).source_binding,
  });

  return {
    root,
    original,
    oldBytes,
    bytes,
    input: { root, operation },
    stage: () => stageNativeRetargetCandidate({ root, operation, candidateFile: '.tmp/candidate.json' }),
  };
}

const plan = (value: RetargetFixture) => planReleaseRetarget({ ...value.input, actor: 'isolated human controller' });

const ciContext = { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] };

function nativeBuildEnvironment(request: CIDeliveryRequest, commit: string) {
  const { request_id: _requestId, ...body } = request;
  const windowsBody = { ...body, target: 'bun-windows-x64' };

  const primary =
    request.target === 'bun-windows-x64' ? request : { ...windowsBody, request_id: sha(json(windowsBody)) };

  const linux = request.target === 'bun-linux-x64' ? request : null;
  const primaryInput = json(primary);
  const linuxInput = linux ? json(linux) : '';

  return {
    CI: 'true',
    GITHUB_ACTIONS: 'true',
    VIDA_NATIVE_CI_ENABLED: 'false',
    VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission('build', commit, primaryInput, linuxInput),
    GITHUB_REPOSITORY: 'pomazanbohdan/vida-stack-lite',
    GITHUB_REPOSITORY_ID: '1340911900',
    GITHUB_REF: 'refs/heads/main',
    GITHUB_WORKFLOW_REF: 'pomazanbohdan/vida-stack-lite/.github/workflows/agent-native-delivery.yml@refs/heads/main',
    CI_SOURCE_COMMIT: commit,
    GITHUB_SHA: commit,
    CI_REQUEST: primaryInput,
    CI_REQUEST_LINUX: linuxInput,
    CI_PUBLICATION: 'false',
    CI_DIAGNOSE_RUNTIME: 'false',
  };
}

test('CI invocation binds exact dispatch admission, repository, job, commit and native target', async () => {
  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });

  const commit = sha('inert published commit').slice(0, 40),
    executingPin = readPin();

  const env = {
    ...nativeBuildEnvironment(request, commit),
    GITHUB_JOB: 'native-windows-x64',
    GITHUB_RUN_ID: '17',
    GITHUB_RUN_ATTEMPT: '2',
    VIDA_CI_CACHE_ID: '1',
    VIDA_CI_CACHE_KEY: 'vida-bun-install-v1-lock-bun-' + executingPin + '-' + 'a'.repeat(64),
    VIDA_CI_CACHE_REF: 'refs/heads/main',
    VIDA_CI_CACHE_VERSION: 'inert fixture cache version',
    VIDA_CI_CACHE_BYTES: '1',
    VIDA_CI_CACHE_RESTORE: 'miss',
    VIDA_CI_CACHE_MATCHED_KEY: '',
    VIDA_CI_CACHE_SAVE: 'confirmed',
    VIDA_CI_CACHE_SAVE_ACTION: 'success',
  };

  const input = { env, platform: 'win32', arch: 'x64', bun: executingPin };
  assert.deepEqual(validateNativeCIInvocation(input).request, request);
  const linuxRequest = requestForCI({ ...value.input, context: ciContext, target: 'bun-linux-x64' });

  const linux = {
    ...input,
    platform: 'linux',
    env: { ...env, ...nativeBuildEnvironment(linuxRequest, commit), GITHUB_JOB: 'native-linux-x64' },
  };

  assert.deepEqual(validateNativeCIInvocation(linux).request, linuxRequest);

  const quality = {
    ...linux,
    env: {
      ...linux.env,
      GITHUB_JOB: 'release-assurance',
      CI_PUBLICATION: 'true',
      VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission(
        'publish',
        commit,
        linux.env.CI_REQUEST,
        linux.env.CI_REQUEST_LINUX,
      ),
    },
  };

  assert.deepEqual(validateCISourceQualityInvocation(quality).request, linuxRequest);
  assert.throws(() => validateNativeCIInvocation(quality), /pinned producer/);
  assert.throws(() => validateCISourceQualityInvocation(linux), /publication intent/);
  assert.throws(
    () => validateCISourceQualityInvocation({ ...quality, env: { ...quality.env, GITHUB_JOB: 'native-linux-x64' } }),
    /pinned producer/,
  );
  assert.throws(() => validateCISourceQualityInvocation({ ...quality, platform: 'win32' }), /pinned producer/);
  assert.throws(() => validateNativeCIInvocation({ ...linux, platform: 'win32' }), /pinned producer/);
  assert.throws(
    () => validateNativeCIInvocation({ ...linux, env: { ...linux.env, CI_REQUEST_LINUX: JSON.stringify(request) } }),
    /dispatch approval differs/,
  );

  for (const [key, bad] of [
    ['VIDA_NATIVE_CI_ENABLED', 'true'],
    ['VIDA_NATIVE_CI_ENABLED', ''],
    ['VIDA_NATIVE_CI_ADMISSION', ''],
    ['VIDA_NATIVE_CI_ADMISSION', env.VIDA_NATIVE_CI_ADMISSION + ':extra'],
    ['VIDA_NATIVE_CI_ADMISSION', linux.env.VIDA_NATIVE_CI_ADMISSION],
    ['CI_REQUEST', JSON.stringify({ ...request, version: '9.1.0' })],
    ['GITHUB_SHA', sha('other commit').slice(0, 40)],
    ['GITHUB_REF', 'refs/tags/v0.1.30'],
    ['GITHUB_REPOSITORY_ID', '18'],
    ['GITHUB_JOB', 'other'],
    ['GITHUB_RUN_ATTEMPT', '0'],
  ] as const)
    assert.throws(
      () => validateNativeCIInvocation({ ...input, env: { ...env, [key]: bad } }),
      /GAP-VIDA-CI-DELIVERY-001/,
    );
  assert.throws(() => validateNativeCIInvocation({ ...input, platform: 'linux' }), /pinned producer/);
  assert.throws(
    () => validateNativeCIInvocation({ ...input, bun: executingPin === '1.4.2' ? '1.4.3' : '1.4.2' }),
    /pinned producer/,
  );
  assert.throws(
    () =>
      validateNativeCIInvocation({
        ...linux,
        env: { ...linux.env, CI_REQUEST: json(linuxRequest), CI_REQUEST_LINUX: json(request) },
      }),
    /dispatch approval differs/,
  );
  const { request_id: _linuxId, ...linuxBody } = linuxRequest;
  const foreignBody = { ...linuxBody, operation_id: 'foreign-operation' };
  const foreignLinux = { ...foreignBody, request_id: sha(json(foreignBody)) };
  assert.throws(
    () =>
      validateNativeCIInvocation({
        ...linux,
        env: {
          ...linux.env,
          CI_REQUEST_LINUX: json(foreignLinux),
          VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission(
            'build',
            commit,
            linux.env.CI_REQUEST,
            json(foreignLinux),
          ),
        },
      }),
    /dispatch request pair differs/,
  );
  assert.throws(
    () =>
      validateCISourceQualityInvocation({
        ...quality,
        env: { ...quality.env, VIDA_NATIVE_CI_ADMISSION: linux.env.VIDA_NATIVE_CI_ADMISSION },
      }),
    /dispatch approval differs/,
  );

  const diagnostic = {
    ...linux.env,
    CI_DIAGNOSE_RUNTIME: 'true',
    VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission(
      'diagnostic',
      commit,
      linux.env.CI_REQUEST,
      linux.env.CI_REQUEST_LINUX,
    ),
  };

  assert.equal(ciEvidence.readAuthorizedNativeCIDispatch(diagnostic).mode, 'diagnostic');
  assert.throws(() => validateNativeCIInvocation({ ...linux, env: diagnostic }), /requires native build admission/);
  assert.throws(
    () => ciEvidence.readAuthorizedNativeCIDispatch({ ...diagnostic, CI_PUBLICATION: 'true' }),
    /dispatch mode differs/,
  );
  assert.deepEqual(
    validateNativeCIInvocation({ ...linux, env: { ...linux.env, GITHUB_RUN_ATTEMPT: '3' } }).request,
    linuxRequest,
  );
  const linuxOnly = linux.env.CI_REQUEST_LINUX;
  assert.deepEqual(
    validateNativeCIInvocation({
      ...linux,
      env: {
        ...linux.env,
        CI_REQUEST: linuxOnly,
        VIDA_NATIVE_CI_ADMISSION: ciEvidence.nativeCIDispatchAdmission('build', commit, linuxOnly, linuxOnly),
      },
    }).request,
    linuxRequest,
  );
  assert.throws(
    () => validateNativeCIInvocation({ ...linux, env: { ...linux.env, CI_REQUEST_LINUX: linuxOnly + ' ' } }),
    /dispatch approval differs/,
  );
});

test('CI emission requires all seven exact ordered terminal receipts and known denials', async () => {
  const value = await fixture(),
    request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });

  const identity = { request, run_id: '17', run_attempt: 2, source_commit: sha('fixture commit').slice(0, 40) },
    candidate = nativeCandidateForRequest(request, Buffer.from('inert archive')),
    dependency_cache = dependencyCacheFixture();

  const receipts = nativeDeliveryChecks.map((phase) => ({
    schema: 'VidaCIPhaseResult/v2' as const,
    request_id: request.request_id,
    run_id: '17',
    run_attempt: 2,
    source_binding: request.source_binding,
    archive_sha256: candidate.archive_sha256,
    phase,
    status: 'passed' as const,
    dependency_cache,
  }));

  const receiptIdentity = { ...identity, dependency_cache };
  validateNativeCIReceipts({ identity: receiptIdentity, candidate, receipts });
  assert.throws(
    () => validateNativeCIReceipts({ identity: receiptIdentity, candidate, receipts: receipts.slice(1) }),
    /complete ordered/,
  );

  for (const change of [
    (record) => {
      record.status = 'unknown';
    },
    (record) => {
      record.run_attempt = 1;
    },
    (record) => {
      record.archive_sha256 = sha('other');
    },
    (record) => {
      record.phase = 'other';
    },
    (record) => {
      record.skip = true;
    },
  ] satisfies CIPhaseMutation[]) {
    const changed = structuredClone(receipts);
    const changedReceipt = changed[2];

    if (!changedReceipt) throw new Error('Expected a third CI phase receipt.');
    change(changedReceipt);
    assert.throws(
      () => validateNativeCIReceipts({ identity: receiptIdentity, candidate, receipts: changed }),
      /CI phase observation/,
    );
  }

  const expectedLine: DenialExpectation = { kind: 'line', message: { exact: 'invalid argument' } };
  validateNativeCIDenial({ code: 1, signal: null, stderr: 'invalid argument\n' }, expectedLine);

  const blocked = {
    schema: 'VidaAgentRunResult/v1',
    status: 'blocked',
    code: 'GAP-VIDA-RUN-WORKFLOW-001',
    message:
      'The requested workflow is not configured for this selection. Next action: inspect the exact work and check its issued contract before retrying.',
  };

  const denial = { code: 1, signal: null, stderr: JSON.stringify(blocked) };
  validateNativeCIUnadmittedRun(denial);

  const stdoutText = 'child stdout start:' + 'o'.repeat(3000) + ':stdout end',
    stderrText = 'child stderr start:' + 'e'.repeat(3000) + ':unexpected message',
    originalCommandError = new Error('original-command-error-with-already-expanded-diagnostic-tails');

  const outcomes = [
    {
      code: 1,
      signal: null,
      stdout: '',
      stderr: JSON.stringify(blocked),
      error: new Error('original unadmitted workflow denial'),
    },
    { code: 0, signal: null, stdout: 'unexpected success output', stderr: 'unexpected success stderr' },
    { code: 1, signal: null, stdout: stdoutText, stderr: stderrText, error: originalCommandError },
  ];

  const runDenied = createNativeCICommandRunner(
    {
      root: value.root,
      request,
      run_id: '17',
      run_attempt: 2,
      source_commit: identity.source_commit,
      dependency_cache,
      source: value.root,
      checkout: value.root,
      packageRoot: value.root,
      manifest: { version, engines: { bun: '1.4.2', node: '22' } },
    },
    'ci-denial-contract-runner',
    async (
      command: string,
      args: string[],
      options: {
        cwd?: string | undefined;
        log?: string | undefined;
        env?: NodeJS.ProcessEnv | undefined;
        windowsVerbatimArguments?: boolean | undefined;
      } = {},
    ) => {
      const outcome = outcomes.shift();

      if (!outcome) throw new Error('Unexpected synthetic command.');

      if (options.cwd !== value.root || !isStringValue(options.log))
        throw new Error('Synthetic native CI command options are incomplete.');

      const receipt = {
        command,
        args,
        code: outcome.code,
        signal: outcome.signal,
        elapsed_ms: 0,
        stdout: outcome.stdout,
        stderr: outcome.stderr,
      };

      writeFileSync(options.log, json(receipt), { flag: 'wx' });

      if (outcome.error) throw outcome.error;

      return receipt.stdout.trim();
    },
  );

  const deny = runDenied.denied;

  if (!deny) throw new Error('Native CI denial runner did not expose its denial adapter.');

  const exactWorkflowDenial = await deny(
    'inert-unadmitted-child',
    ['--workflow', 'ci-unadmitted'],
    {},
    nativeCIUnadmittedWorkflowDenial,
  );

  assert.equal(exactWorkflowDenial.code, 1);

  let unexpectedSuccessError: Error | undefined;

  try {
    await deny('inert-success-child', ['--success'], {}, expectedLine);
  } catch (error) {
    if (!(error instanceof Error))
      throw new Error('Unexpected-success denial did not reject with an Error.', { cause: error });
    unexpectedSuccessError = error;
  }

  if (!unexpectedSuccessError) throw new Error('Unexpected success must still be a denial failure.');
  assert.match(unexpectedSuccessError.message, /different integer exit; known FAIL/);
  assert.match(unexpectedSuccessError.message, /exit code: 0\nsignal: null/);
  assert.match(unexpectedSuccessError.message, /command: "inert-success-child"\nargs: \["--success"\]/);
  assert.match(
    unexpectedSuccessError.message,
    /stdout tail:\nunexpected success output\nstderr tail:\nunexpected success stderr/,
  );

  const successReceipt = typedFixtureIO(
    readFileSync(path.join(value.root, 'logs/ci-denial-contract-runner/1.json'), 'utf8'),
    isCommandReceipt,
  );

  assert.equal(successReceipt.command, 'inert-success-child');
  assert.deepEqual(successReceipt.args, ['--success']);
  assert.equal(successReceipt.code, 0, 'unexpected success must preserve its actual close receipt');

  let mismatchError: Error | undefined;

  try {
    await deny('inert-mismatch-child', ['--mismatch'], {}, expectedLine);
  } catch (error) {
    if (!(error instanceof Error)) throw new Error('Mismatch denial did not reject with an Error.', { cause: error });
    mismatchError = error;
  }

  if (!mismatchError) throw new Error('Unexpected message must fail its denial contract.');
  assert.equal(mismatchError.cause, originalCommandError, 'original command error remains the cause');
  assert.equal(
    mismatchError.message.includes(originalCommandError.message),
    false,
    'already-expanded cause tails are not printed twice',
  );
  assert.match(
    mismatchError.message,
    /command: "inert-mismatch-child"\nargs: \["--mismatch"\]\nexit code: 1\nsignal: null/,
  );
  const tailMatch = mismatchError.message.match(/stdout tail:\n([\s\S]*?)\nstderr tail:\n([\s\S]*)$/);

  const mismatchStdoutTail = tailMatch?.[1],
    mismatchStderrTail = tailMatch?.[2];

  assert.ok(mismatchStdoutTail);
  assert.ok(mismatchStderrTail);
  assert.equal(mismatchStdoutTail.length, 2048);
  assert.equal(mismatchStderrTail.length, 2048);
  assert.equal((mismatchError.message.match(/^stdout tail:/gm) ?? []).length, 1);
  assert.equal((mismatchError.message.match(/^stderr tail:/gm) ?? []).length, 1);

  const mismatchReceipt = typedFixtureIO(
    readFileSync(path.join(value.root, 'logs/ci-denial-contract-runner/2.json'), 'utf8'),
    isCommandReceipt,
  );

  assert.equal(mismatchReceipt.stdout, stdoutText, 'full stdout remains in the saved receipt');
  assert.equal(mismatchReceipt.stderr, stderrText, 'full stderr remains in the saved receipt');
  assert.equal(mismatchReceipt.signal, null);

  for (const change of [
    { code: 'GAP-VIDA-RUN-BUN-001' },
    { code: 'GAP-VIDA-RUN-EXECUTION-001' },
    { message: 'different workflow error' },
    { schema: 'Different/v1' },
    { status: 'passed' },
    { extra: true },
  ])
    assert.throws(() =>
      validateNativeCIUnadmittedRun({ ...denial, stderr: JSON.stringify({ ...blocked, ...change }) }),
    );
  assert.throws(() => validateNativeCIUnadmittedRun({ ...denial, stderr: 'other failure\n' + denial.stderr }));

  for (const record of [
    { code: null, signal: 'SIGTERM', stderr: 'invalid argument' },
    { code: null, signal: null, stderr: 'invalid argument' },
  ])
    assert.throws(() => validateNativeCIDenial(record, expectedLine), /FAIL\/UNKNOWN retained/);
  assert.throws(
    () => validateNativeCIDenial({ code: 0, signal: null, stderr: 'invalid argument' }, expectedLine),
    /different integer exit; known FAIL/,
  );
  assert.throws(
    () => validateNativeCIDenial({ code: 2, signal: null, stderr: 'invalid argument' }, expectedLine),
    /different integer exit; known FAIL/,
  );
  assert.throws(
    () => validateNativeCIDenial({ code: 1, signal: null, stderr: 'different message' }, expectedLine),
    /message or structured contract did not match/,
  );
  assert.throws(
    () =>
      validateNativeCIDenial(
        { code: 1, signal: null, stderr: "  3 | throw new Error('invalid argument')\n    |" },
        expectedLine,
      ),
    /message or structured contract did not match/,
  );

  const structuredExpected: DenialExpectation = {
    kind: 'json',
    keys: ['status', 'code', 'message'],
    fields: { status: 'blocked', code: 'GAP-TEST-001' },
    message: { exact: 'known denial' },
  };

  validateNativeCIDenial(
    {
      code: 1,
      signal: null,
      stderr: JSON.stringify({ status: 'blocked', code: 'GAP-TEST-001', message: 'known denial' }),
    },
    structuredExpected,
  );
  assert.throws(
    () =>
      validateNativeCIDenial(
        {
          code: 1,
          signal: null,
          stderr: JSON.stringify({ status: 'blocked', code: 'GAP-OTHER-001', message: 'known denial' }),
        },
        structuredExpected,
      ),
    /message or structured contract did not match/,
  );
  assert.throws(
    () =>
      validateNativeCIDenial(
        { code: 1, signal: null, stderr: 'invalid argument; Cannot find package native-runtime' },
        expectedLine,
      ),
    /prerequisite failure/,
  );

  const diagnostics = nativeCIDenialDiagnostics({
    command: 'inert-diagnostic-child',
    args: ['--diagnostic'],
    code: 1,
    signal: null,
    stdout: 'start' + 'o'.repeat(3000) + 'stdout-end',
    stderr: 'start' + 'e'.repeat(3000) + 'stderr-end',
  });

  assert.match(diagnostics, /^command: "inert-diagnostic-child"\nargs: \["--diagnostic"\]\nexit code: 1\nsignal: null/);
  const tails = diagnostics.match(/stdout tail:\n([\s\S]*?)\nstderr tail:\n([\s\S]*)$/);

  if (!tails || !isStringValue(tails[1]) || !isStringValue(tails[2]))
    throw new Error('Native CI diagnostic tails are missing.');
  const stdoutTail = tails[1];
  const stderrTail = tails[2];
  assert.equal(stdoutTail.length, 2048);
  assert.equal(stderrTail.length, 2048);
  assert.ok(stdoutTail.endsWith('stdout-end'));
  assert.ok(stderrTail.endsWith('stderr-end'));
});

function githubTransportFixture(request: ReturnType<typeof recordCIDeliveryRequest>, bytes: Buffer) {
  const commit = sha('inert selected published commit').slice(0, 40),
    started = '2026-10-04T09:00:00Z',
    completed = '2026-10-04T09:01:00Z';

  const profile = {
    issuer: 'github-actions',
    repository_id: request.repository_id,
    project_ids: request.project_ids,
    target: request.target,
    required_checks: [...nativeDeliveryChecks],
    github: {
      repository: 'pomazanbohdan/vida-stack-lite',
      repository_id: 1340911900,
      source_commit: commit,
      workflow_id: 7,
      workflow_path: '.github/workflows/agent-native-delivery.yml',
      job: 'native-windows-x64',
      artifact_hosts: ['artifacts.example.com'],
      workflow_sha256: sha('inert workflow definition'),
      steps: nativeDeliveryChecks.map((id) => ({ id, name: id })),
    },
  };

  const run = {
    id: 17,
    run_attempt: 2,
    head_sha: commit,
    workflow_id: 7,
    path: profile.github.workflow_path,
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    repository: { id: 1340911900, full_name: profile.github.repository },
    head_repository: { id: 1340911900 },
  };

  const job = {
    name: 'native-windows-x64',
    run_id: 17,
    run_attempt: 2,
    status: 'completed',
    conclusion: 'success',
    started_at: started,
    completed_at: completed,
    steps: nativeDeliveryChecks.map((name) => ({ name, status: 'completed', conclusion: 'success' })),
  };

  const artifact = {
    id: 19,
    name: request.request_id + '-2',
    expired: false,
    created_at: '2026-10-04T09:00:30Z',
    digest: 'sha256:' + sha(bytes),
    workflow_run: { id: 17, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
  };

  return { profile, run, job, artifact };
}

test('CI artifact provenance binds attempt job time and rejects redirect origin escapes', async () => {
  const value = await fixture(),
    request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });

  const data = githubTransportFixture(request, Buffer.from('inert transport'));

  const input = {
    artifact: data.artifact,
    request,
    run_id: '17',
    run_attempt: 2,
    repository_id: 1340911900,
    source_commit: data.profile.github.source_commit,
    job: data.job,
  };

  validateCIArtifactAttempt(input);

  for (const change of [
    (artifact) => {
      artifact.created_at = '2026-10-04T08:59:59Z';
    },
    (artifact) => {
      artifact.created_at = 'invalid';
    },
    (artifact) => {
      artifact.name = request.request_id + '-1';
    },
    (artifact) => {
      artifact.workflow_run.head_sha = sha('other').slice(0, 40);
    },
    (artifact) => {
      artifact.expired = true;
    },
  ] satisfies GitHubArtifactMutation[]) {
    const artifact = structuredClone(data.artifact);
    change(artifact);
    assert.throws(() => validateCIArtifactAttempt({ ...input, artifact }), /run attempt interval/);
  }

  assert.equal(
    validateCIDownloadLocation('https://artifacts.example.com/body?signed=opaque', ['artifacts.example.com']),
    'https://artifacts.example.com/body?signed=opaque',
  );

  for (const url of [
    'http://artifacts.example.com/body',
    'https://user:secret@artifacts.example.com/body',
    'https://artifacts.example.com:444/body',
    'https://artifacts.example.com.evil.test/body',
    'https://artifacts.example.com/body#secret',
  ])
    assert.throws(() => validateCIDownloadLocation(url, ['artifacts.example.com']), /origin differs/);
  assert.throws(
    () => validateCIDownloadLocation('https://artifacts.example.com/body', ['*.example.com']),
    /exact artifact hosts/,
  );
});

test('CI archive capability rejects installed or transitive lock drift before reading bytes', () => {
  const input = pinnedZIPReaderFixture();
  validateCIZIPReaderVersions(input);

  for (const change of [
    (value) => {
      value.zip.version = '3.10.3';
    },
    (value) => {
      value.fsSafe.version = '0.23.0';
    },
    (value) => {
      value.zip.name = 'foreign';
    },
    (value) => {
      value.lock = '{}';
    },
  ] satisfies ZIPPinMutation[]) {
    const value = structuredClone(input);
    change(value);
    assert.throws(() => validateCIZIPReaderVersions(value), /qualified Source dependency pins/);
  }
});

test('CI SDK proof binds the real Bun archive and replays one legacy beforeimage', async () => {
  const packageSource = path.resolve(import.meta.dir, '../../..');
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-ci-sdk-'));
  roots.add(root);
  const transportRoot = path.join(packageSource, '.tmp');
  mkdirSync(transportRoot, { recursive: true });
  const zipDirectory = mkdtempSync(path.join(transportRoot, 'vida-ci-sdk-'));

  try {
    const packageDir = path.join(root, 'sdk');
    const manifestValue: unknown = JSON.parse(read(packageSource, 'packages/agent/package.json').toString('utf8'));
    assert.ok(isFixtureRecord(manifestValue));
    write(root, 'packages/agent/package.json', { ...manifestValue, version });
    write(root, 'packages/agent/bun.lock', read(packageSource, 'packages/agent/bun.lock'));
    const installer = read(packageSource, 'install/install.sh');
    write(root, 'install/install.sh', installer);
    const expected = sdkCompatibilityManifest({ root: path.join(root, 'packages/agent') }).bytes;
    write(root, 'sdk/package.json', expected);
    write(root, 'sdk/dist/src/index.js', 'export const sdk = true;\n');
    write(root, 'sdk/dist/src/trusted-host.js', 'export const host = true;\n');

    const pack = spawnSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--filename', 'sdk-package.tgz'], {
      cwd: packageDir,
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });

    if (isUnknownSynchronousChild(pack)) outcomeUnknown = true;
    assert.equal(pack.status, 0, pack.stderr);
    const archiveBytes = read(root, 'sdk/sdk-package.tgz');

    const before = {
      schema: 'VidaLocalReleaseState/v1',
      operation_id: operation,
      version,
      status: 'awaiting_assurance',
    };

    write(root, folder + '/release.json', before);
    write(root, pending, before);
    const requestId = 'c'.repeat(64);
    const identity = { source_commit: 'a'.repeat(40), run_id: '123', run_attempt: 1 };
    const requestFixture = await fixture();
    const request = requestForCI({ ...requestFixture.input, context: ciContext, target: 'bun-linux-x64' });

    const sdkReceipt = {
      schema: 'VidaCISdkPack/v1',
      operation_id: operation,
      version,
      source_commit: identity.source_commit,
      source_binding: request.source_binding,
      request_id: request.request_id,
      run_id: identity.run_id,
      run_attempt: identity.run_attempt,
      archive_sha256: sha(archiveBytes),
      archive_size: archiveBytes.length,
      manifest_sha256: sha(expected),
    };

    const members = {
      'candidate.json': Buffer.from('{}'),
      [`vida-agent-${version}.tgz`]: Buffer.from('native archive'),
      'manifest.json': Buffer.from('{}'),
      'vida-agent-bun-linux-x64': Buffer.from('inert native executable'),
      'native-build.result.json': Buffer.from('{}'),
      'sdk-package.tgz': archiveBytes,
    };

    const verify = async (name: string, receipt: typeof sdkReceipt) => {
      const zip = new JSZip();

      for (const [file, bytes] of Object.entries(members)) zip.file(file, bytes);
      zip.file('sdk-package.receipt.json', json(receipt));
      const absolute = path.join(zipDirectory, name + '.zip');
      writeFileSync(absolute, await zip.generateAsync({ type: 'nodebuffer' }), { flag: 'wx' });

      return readCIProducerFormationMembers({
        root: packageSource,
        source_root: root,
        request,
        transport_path: path.relative(packageSource, absolute).split(path.sep).join('/'),
        installer_bytes: installer,
        sdk: identity,
      });
    };

    await assert.rejects(
      verify('wrong-operation', { ...sdkReceipt, operation_id: 'local-foreign' }),
      /SDK archive receipt differs/,
    );
    const observed = await verify('valid', sdkReceipt);
    assert.ok(observed.sdk);
    const pendingBefore = read(root, pending);

    const intake = (): Parameters<typeof releaseLocal.recordCISdkBeforeimage>[0] => ({
      root,
      operation,
      version,
      sourceBinding: request.source_binding,
      sdk: observed.sdk!,
      runId: identity.run_id,
      runAttempt: identity.run_attempt,
      pair: [
        { request_id: request.request_id, artifact_id: '1', transport_sha256: sha('linux') },
        { request_id: requestId, artifact_id: '2', transport_sha256: sha('windows') },
      ],
      expectedJournal: read(root, folder + '/release.json'),
      expectedPending: pendingBefore,
      recheck: () => {
        assert.equal(existsSync(path.join(root, '.vida/project.yaml')), false);
      },
    });

    const first = intake();
    await releaseLocal.recordCISdkBeforeimage(first);
    const committed = read(root, folder + '/release.json');
    const committedState = releaseArtifacts.decodeReleaseStateBytes(committed);
    const intakeReceipt = read(root, folder + '/ci-sdk-intake.json');
    assert.deepEqual(read(root, archive), archiveBytes);
    assert.equal(committedState.tarball_sha256, sha(archiveBytes));
    const archivePath = releaseBoundary.releasePath(root, archive);
    const openArchive = nodeFs.openSync;
    let archiveOpens = 0;

    const reader = spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
      if (args[0] === archivePath) archiveOpens++;

      return openArchive(...args);
    });

    try {
      await releaseLocal.recordCISdkBeforeimage(intake());
    } finally {
      reader.mockRestore();
    }

    assert.equal(archiveOpens, 1, 'the retry must validate integrity and bytes from one archive descriptor');
    assert.deepEqual(read(root, folder + '/release.json'), committed);
    assert.deepEqual(read(root, folder + '/ci-sdk-intake.json'), intakeReceipt);
    await assert.rejects(
      releaseLocal.recordCISdkBeforeimage({ ...intake(), pair: [first.pair[0]!] }),
      /receipt or beforeimage differs/,
    );
    const archiveFolder = path.dirname(archivePath);
    assert.throws(
      () =>
        releaseArtifacts.readSelectedTarball(committedState.pack_metadata, archiveFolder, version, {
          root,
          limit: archiveBytes.length - 1,
        }),
      /release file unsafe or oversized/,
    );
    const linkedAncestor = path.join(root, '.tmp', 'link-to-releases');
    symlinkSync(path.dirname(archiveFolder), linkedAncestor, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(
      () =>
        releaseArtifacts.readSelectedTarball(
          committedState.pack_metadata,
          path.join(linkedAncestor, operation),
          version,
          {
            root,
            limit: archiveBytes.length,
          },
        ),
      /linked or non-regular path/,
    );
    assert.deepEqual(read(root, pending), pendingBefore);
  } finally {
    if (!outcomeUnknown) {
      assert.equal(path.dirname(zipDirectory), transportRoot);
      rmSync(zipDirectory, { recursive: true, force: true });
    }
  }
});

test('CI producer ZIP extracts only the exact bounded member set', async () => {
  const root = path.resolve(process.env.VIDA_CI_READER_ROOT ?? path.resolve(import.meta.dir, '../../..'));

  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const installer = read(root, 'packages/agent/tooling/install-windows.ps1');

  interface CiProducerMembers {
    [name: string]: Buffer;
  }

  const files: CiProducerMembers = {
    'candidate.json': Buffer.from('{}'),
    [`vida-agent-${request.version}.tgz`]: Buffer.from('archive'),
    'manifest.json': Buffer.from('{}'),
    'vida-agent-bun-windows-x64.exe': Buffer.from('executable'),
    'native-build.result.json': Buffer.from('{}'),
    'install-windows.ps1': installer,
  };

  const parent = path.join(root, '.tmp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(path.join(parent, 'vida-ci-producer-members-'));

  try {
    for (const variant of ['valid', 'missing', 'extra', 'oversized', 'candidate', 'manifest', 'installer'] as const) {
      const members = { ...files };

      if (variant === 'missing') delete members['manifest.json'];

      if (variant === 'extra') members['unexpected'] = Buffer.from('extra');

      if (variant === 'oversized') members['native-build.result.json'] = Buffer.alloc(1024 * 1024 + 1);

      if (variant === 'candidate') members['candidate.json'] = Buffer.alloc(8 * 1024 * 1024 + 1);

      if (variant === 'manifest') members['manifest.json'] = Buffer.alloc(8 * 1024 * 1024 + 1);

      if (variant === 'installer') members['install-windows.ps1'] = Buffer.alloc(1024 * 1024 + 1);
      const zip = new JSZip();

      for (const [name, bytes] of Object.entries(members)) zip.file(name, bytes);
      const bytes = await zip.generateAsync({ type: 'nodebuffer' });
      const transport = path.join(directory, `${variant}.zip`);
      writeFileSync(transport, bytes, { flag: 'wx' });

      const readMembers = () =>
        readCIProducerFormationMembers({
          root,
          request,
          transport_path: path.relative(root, transport).split(path.sep).join('/'),
          installer_bytes: installer,
        });

      if (variant === 'valid') {
        const result = await readMembers();
        assert.deepEqual(result.asset_bytes, files['vida-agent-bun-windows-x64.exe']);
        assert.deepEqual(result.installer_bytes, installer);
        assert.equal(result.transport_sha256, sha(bytes));
        const originalRead = nodeFs.readFileSync;
        const originalWorkspace = ownedStaging.ownedTempWorkspace;
        let snapshotDirectory: string | undefined;

        const workspaceSpy = spyOn(ownedStaging, 'ownedTempWorkspace').mockImplementation((prefix) => {
          const workspace = originalWorkspace(prefix);

          if (prefix === 'vida-ci-producer-') snapshotDirectory = workspace.dir;

          return workspace;
        });

        let changed = false;

        // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
        const readSpy = spyOn(nodeFs, 'readFileSync').mockImplementation(((
          ...args: Parameters<typeof nodeFs.readFileSync>
        ) => {
          const value = originalRead(...args);

          if (!changed && String(args[0]) === transport) {
            changed = true;
            writeFileSync(transport, Buffer.concat([bytes, Buffer.from([0])]));
          }

          return value;
        }) as typeof nodeFs.readFileSync);

        try {
          await assert.rejects(readMembers(), /producer transport changed during reads/);
          assert.ok(changed);
          assert.ok(snapshotDirectory && !existsSync(snapshotDirectory));
        } finally {
          workspaceSpy.mockRestore();
          readSpy.mockRestore();
          writeFileSync(transport, bytes);
        }
      } else if (variant !== 'missing' && variant !== 'extra')
        await assert.rejects(readMembers(), /archive entry rejected by filter/);
      else await assert.rejects(readMembers());
      assert.deepEqual(readFileSync(transport), bytes);
    }
  } finally {
    if (!outcomeUnknown) rmSync(directory, { recursive: true, force: true });
  }
});

test('CI ZIP executable member bound rejects a compressed member above the archive limit', async () => {
  const root = path.resolve(process.env.VIDA_CI_READER_ROOT ?? path.resolve(import.meta.dir, '../../..'));

  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const name = 'vida-agent-bun-windows-x64.exe';
  const size = ciArchiveLimit + 1;
  const chunk = Buffer.alloc(1024 * 1024);
  let crc = 0;

  async function* payload() {
    for (let remaining = size; remaining > 0; remaining -= chunk.length) {
      const part = chunk.subarray(0, Math.min(remaining, chunk.length));
      crc = Bun.hash.crc32(part, crc);
      yield part;
    }
  }

  const compressedParts: Buffer[] = [];

  for await (const part of Readable.from(payload()).pipe(createDeflateRaw())) {
    const chunk: unknown = part;

    if (!(chunk instanceof Uint8Array)) throw new Error('deflate stream emitted non-byte chunk');
    compressedParts.push(Buffer.from(chunk));
  }

  const compressed = Buffer.concat(compressedParts);

  const original = await new JSZip()
    .file('candidate.json', '{}')
    .file(`vida-agent-${request.version}.tgz`, 'archive')
    .file('manifest.json', '{}')
    .file('native-build.result.json', '{}')
    .file('install-windows.ps1', read(root, 'packages/agent/tooling/install-windows.ps1'))
    .file(name, Buffer.alloc(0))
    .generateAsync({ type: 'nodebuffer', compression: 'STORE' });

  const nameBytes = Buffer.from(name);
  const centralName = original.lastIndexOf(nameBytes);
  const central = centralName - 46;
  const end = original.length - 22;
  assert.equal(original.readUInt32LE(end), 0x06054b50);
  assert.ok(central >= original.readUInt32LE(end + 16));
  assert.equal(original.readUInt32LE(central), 0x02014b50);
  assert.equal(original.readUInt16LE(central + 28), nameBytes.length);
  assert.equal(
    centralName + nameBytes.length + original.readUInt16LE(central + 30) + original.readUInt16LE(central + 32),
    end,
  );
  assert.deepEqual(original.subarray(centralName, centralName + nameBytes.length), nameBytes);
  const local = original.readUInt32LE(central + 42);
  assert.equal(original.readUInt32LE(local), 0x04034b50);
  assert.equal(original.readUInt16LE(local + 26), nameBytes.length);
  assert.equal(original.readUInt16LE(local + 28), 0);
  const localName = local + 30;
  assert.deepEqual(original.subarray(localName, localName + nameBytes.length), nameBytes);
  const dataOffset = localName + nameBytes.length;
  assert.equal(dataOffset, original.readUInt32LE(end + 16));
  const bytes = Buffer.concat([original.subarray(0, dataOffset), compressed, original.subarray(dataOffset)]);
  const shiftedCentral = central + compressed.length;
  const shiftedEnd = end + compressed.length;

  for (const [header, method, crcOffset, compressedOffset, sizeOffset] of [
    [local, 8, 14, 18, 22],
    [shiftedCentral, 10, 16, 20, 24],
  ]) {
    bytes.writeUInt16LE(8, header! + method!);
    bytes.writeUInt32LE(crc >>> 0, header! + crcOffset!);
    bytes.writeUInt32LE(compressed.length, header! + compressedOffset!);
    bytes.writeUInt32LE(size, header! + sizeOffset!);
  }

  bytes.writeUInt32LE(original.readUInt32LE(end + 16) + compressed.length, shiftedEnd + 16);
  assert.ok(bytes.length < ciTransportLimit);
  const parent = path.join(root, '.tmp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(path.join(parent, 'vida-ci-member-bound-'));
  const transport = path.join(directory, 'formation.zip');
  const originalMode = process.env.FS_SAFE_NATIVE_MODE;

  try {
    writeFileSync(transport, bytes, { flag: 'wx' });
    process.env.FS_SAFE_NATIVE_MODE = 'off';
    await assert.rejects(
      readCIProducerFormationMembers({
        root,
        request,
        transport_path: path.relative(root, transport).split(path.sep).join('/'),
        installer_bytes: read(root, 'packages/agent/tooling/install-windows.ps1'),
      }),
      {
        name: 'ArchiveSecurityError',
        code: 'entry-filtered',
        message: 'archive entry rejected by filter: vida-agent-bun-windows-x64.exe',
      },
    );
    assert.deepEqual(readFileSync(transport), bytes);
  } finally {
    if (originalMode === undefined) delete process.env.FS_SAFE_NATIVE_MODE;
    else process.env.FS_SAFE_NATIVE_MODE = originalMode;

    if (!outcomeUnknown) rmSync(directory, { recursive: true, force: true });
  }
}, 30000);

test('CI public observer rejects duplicate physical ZIP names before accepting result bytes', async () => {
  const repositoryRoot = path.resolve(import.meta.dir, '../../..');
  const readerRoot = path.resolve(process.env.VIDA_CI_READER_ROOT ?? repositoryRoot);

  for (const file of ['package.json', 'bun.lock'])
    assert.deepEqual(
      read(readerRoot, 'packages/agent/' + file),
      read(repositoryRoot, 'packages/agent/' + file),
      'GAP-VIDA-CI-DELIVERY-001: reader fixture must retain current Source metadata and exact lock',
    );

  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const workflow = Buffer.from('inert workflow definition');
  const nested = Buffer.from('inert candidate archive; no executable');
  const candidate = ciCandidateForRequest(request, nested);
  const parent = path.join(readerRoot, '.tmp');
  mkdirSync(parent, { recursive: true });
  const directory = mkdtempSync(path.join(parent, 'vida-ci-zip-'));
  const originalFetch = globalThis.fetch;

  try {
    for (const duplicate of [false, true]) {
      const zip = new JSZip().file('result.json', '{"inert":true}').file(candidate.pack_metadata[0]!.filename, nested);

      if (duplicate) zip.file('shadow.json', '{"inert":"duplicate"}');
      const bytes: Buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });

      if (duplicate) {
        const from = Buffer.from('shadow.json'),
          to = Buffer.from('result.json');

        assert.equal(from.length, to.length);
        let changed = 0;

        for (let at = bytes.indexOf(from); at >= 0; at = bytes.indexOf(from, at + from.length)) {
          to.copy(bytes, at);
          changed++;
        }

        assert.equal(changed, 2, 'Rename both physical ZIP headers');
      }

      const transport = path.join(directory, duplicate ? 'duplicate.zip' : 'valid.zip');
      writeFileSync(transport, bytes, { flag: 'wx' });
      const data = githubTransportFixture(request, bytes);
      data.profile.github.workflow_sha256 = sha(workflow);
      data.profile.github.steps = nativeDeliveryChecks.map((id) => ({ id, name: id }));
      data.job.steps = nativeDeliveryChecks.map((name) => ({ name, status: 'completed', conclusion: 'success' }));

      const replies = {
        '/actions/runs/17/attempts/2': data.run,
        ['/contents/' + data.profile.github.workflow_path + '?ref=' + data.profile.github.source_commit]: {
          encoding: 'base64',
          content: workflow.toString('base64'),
        },
        '/actions/runs/17/attempts/2/jobs?per_page=100': {
          total_count: 3,
          jobs: [null, { name: 'unrelated', steps: null }, data.job],
        },
        '/actions/artifacts/19': data.artifact,
      };

      let calls = 0;
      globalThis.fetch = mockedFetch(originalFetch, async (input) => {
        calls++;
        const url = fetchURL(input);
        const suffix = String(url).replace('https://api.github.com/repos/' + data.profile.github.repository, '');
        assert.ok(Object.hasOwn(replies, suffix), 'No unmocked provider request');

        return new Response(JSON.stringify(replies[suffix]));
      });

      const observe = () =>
        observeGitHubCIDelivery({
          root: readerRoot,
          request,
          candidate,
          profile: data.profile,
          run_id: 17,
          run_attempt: 2,
          artifact_id: 19,
          transport_path: path.relative(readerRoot, transport).split(path.sep).join('/'),
        });

      if (duplicate)
        await Promise.resolve(
          assert.rejects(observe(), /GAP-VIDA-CI-DELIVERY-001: qualified ZIP reader unavailable or artifact invalid/),
        );
      else {
        const observation = await observe();
        assert.equal(observation.conclusion, 'success');
        assert.deepEqual(observation.result_bytes, Buffer.from('{"inert":true}'));
      }

      assert.equal(calls, 4);
      assert.deepEqual(readFileSync(transport), bytes);
    }
  } finally {
    globalThis.fetch = originalFetch;

    if (!outcomeUnknown) {
      assert.equal(path.dirname(directory), parent);
      assert.ok(path.basename(directory).startsWith('vida-ci-zip-'));
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test('provider-bound formation ZIP returns candidate only after the actual run and matching result are checked', async () => {
  const value = await fixture();
  const repositoryRoot = path.resolve(import.meta.dir, '../../..');
  const maintained: unknown = JSON.parse(read(repositoryRoot, 'packages/agent/package.json').toString());
  const initial: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
  assert.ok(isFixtureRecord(maintained) && isFixtureRecord(maintained.dependencies) && isFixtureRecord(initial));
  write(value.root, 'packages/agent/package.json', {
    ...initial,
    dependencies: { '@openclaw/fs-safe': maintained.dependencies['@openclaw/fs-safe'] },
  });
  write(value.root, 'packages/agent/bun.lock', read(repositoryRoot, 'packages/agent/bun.lock'));
  mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
  symlinkSync(
    path.join(repositoryRoot, 'packages/agent/node_modules/@openclaw'),
    path.join(value.root, 'packages/agent/node_modules/@openclaw'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const nested = Buffer.from('inert archive for provider binding');
  const candidate = ciCandidateForRequest(request, nested);
  const workflow = Buffer.from('inert workflow definition');
  const data = githubTransportFixture(request, Buffer.from('placeholder'));
  data.profile.required_checks = ['native-build'];
  data.profile.github.steps = [{ id: 'native-build', name: 'native-build' }];
  data.job.steps = [{ name: 'native-build', status: 'completed', conclusion: 'success' }];
  const checks = [{ id: 'native-build', status: 'passed' }];

  const result = encodeCIDeliveryResult({
    request,
    candidate,
    profile: data.profile,
    observation: { issuer: 'github-actions', run_id: '17', run_attempt: 2, conclusion: 'success', checks },
    dependency_cache: dependencyCacheFixture(),
  });

  const observe = ciEvidence.observeGitHubCIDeliveryWithCandidate;

  assert.equal(typeof observe, 'function');
  const originalFetch = globalThis.fetch;
  const before = read(value.root, pending);

  try {
    for (const kind of ['valid', 'old', 'candidate', 'wrong-run', 'changed-zip'] as const) {
      const embedded = kind === 'candidate' ? { ...candidate, source_binding: 'f'.repeat(64) } : candidate;
      const zip = new JSZip().file('result.json', result).file(candidate.pack_metadata[0]!.filename, nested);

      if (kind !== 'old') zip.file('candidate.json', json(embedded));
      const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
      const transport = '.tmp/provider-bound-' + kind + '.zip';
      write(value.root, transport, bytes);
      data.artifact.digest = 'sha256:' + sha(bytes);
      data.run.head_sha = kind === 'wrong-run' ? 'e'.repeat(40) : data.profile.github.source_commit;
      globalThis.fetch = mockedFetch(originalFetch, async (input) => {
        const url = String(fetchURL(input));

        if (url.endsWith('/runs/17/attempts/2')) return Response.json(data.run);

        if (url.includes('/contents/'))
          return Response.json({ encoding: 'base64', content: workflow.toString('base64') });

        if (url.includes('/jobs?')) return Response.json({ total_count: 1, jobs: [data.job] });

        if (url.endsWith('/artifacts/19')) {
          if (kind === 'changed-zip') write(value.root, transport, Buffer.from('changed transport'));

          return Response.json(data.artifact);
        }

        throw Error('unexpected fixture provider request');
      });

      const options = {
        root: value.root,
        request,
        profile: data.profile,
        run_id: '17',
        run_attempt: 2,
        artifact_id: '19',
        transport_path: transport,
      };

      if (kind === 'valid') {
        const observed = await observe(options);
        assert.deepEqual(observed.candidate, candidate);
        assert.deepEqual(observed.observation.result_bytes, result);
        assert.deepEqual(observed.archive_bytes, nested);
      } else {
        await assert.rejects(observe(options));

        if (kind === 'old') {
          const legacy = await observeGitHubCIDelivery({ ...options, candidate });
          assert.deepEqual(legacy.result_bytes, result);
        }
      }

      assert.deepEqual(read(value.root, pending), before);
      assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
    }
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('CI build member sizes admit combined large artifacts and enforce each member bound', () => {
  const mib = 1024 * 1024;

  const members = [
    { name: 'package.tgz', size: 200 * mib, limit: 240 * mib },
    { name: 'executable', size: 200 * mib, limit: 240 * mib },
    { name: 'manifest', size: 8 * mib, limit: 8 * mib },
    { name: 'candidate', size: 8 * mib, limit: 8 * mib },
    { name: 'receipt', size: mib, limit: mib },
  ];

  assert.doesNotThrow(() => validateCIArtifactMemberSizes(members));
  assert.throws(() => validateCIArtifactMemberSizes([members[0]!, members[1]!, members[0]!]));
  assert.throws(() => validateCIArtifactMemberSizes([{ ...members[0]!, size: 240 * mib + 1 }]));
  assert.throws(() => validateCIArtifactMemberSizes([{ ...members[0]!, size: NaN }]));
});

for (const kind of [
  'complete',
  'large-declared',
  'unrelated-malformed',
  'partial',
  'oversized',
  'malformed-length',
  'wrong-digest',
  'wrong-commit',
])
  test('CI explicit mocked transport ' + kind + ' keeps bounded custody and never forwards credentials', async () => {
    const value = await fixture(),
      request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' }),
      bytes = Buffer.from('inert ZIP transport bytes; no delivery artifact');

    const pendingBefore = read(value.root, pending);

    const data = githubTransportFixture(request, bytes),
      calls: FetchObservation[] = [],
      priorFetch = globalThis.fetch;

    if (kind === 'wrong-digest') data.artifact.digest = 'sha256:' + sha('other');

    if (kind === 'wrong-commit') data.run.head_sha = sha('other commit').slice(0, 40);
    globalThis.fetch = mockedFetch(priorFetch, async (input, options) => {
      const url = fetchURL(input);

      if (!options) throw new Error('Mocked CI request options are missing.');
      calls.push({ url, options });

      if (url.includes('/attempts/2/jobs?')) {
        const jobs = kind === 'unrelated-malformed' ? [null, { name: 'unrelated', steps: null }, data.job] : [data.job];

        return Response.json({ total_count: jobs.length, jobs });
      }

      if (url.endsWith('/runs/17/attempts/2')) return Response.json(data.run);

      if (url.endsWith('/artifacts/19')) return Response.json(data.artifact);

      if (url.endsWith('/artifacts/19/zip'))
        return new Response(null, {
          status: 302,
          headers: { location: 'https://artifacts.example.com/body?signed=opaque' },
        });
      assert.equal(url, 'https://artifacts.example.com/body?signed=opaque');
      assert.equal(options.headers, undefined);
      assert.equal(options.redirect, 'error');

      if (kind === 'partial')
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.error(Error('inert interrupted response'));
            },
          }),
        );

      return new Response(bytes, {
        headers:
          kind === 'oversized'
            ? { 'content-length': String(ciTransportLimit + 1) }
            : kind === 'malformed-length'
              ? { 'content-length': 'invalid' }
              : kind === 'large-declared'
                ? { 'content-length': String(257 * 1024 * 1024) }
                : {},
      });
    });

    const options = {
      root: value.root,
      request,
      profile: data.profile,
      run_id: '17',
      run_attempt: 2,
      artifact_id: '19',
      token: 'explicit-inert-fixture-token',
    };

    const relative = '.tmp/ci-delivery/' + request.request_id + '/17-2-19.zip';

    try {
      if (kind === 'complete' || kind === 'large-declared' || kind === 'unrelated-malformed') {
        assert.equal((await downloadGitHubCIDelivery(options)).transport_path, relative);
        assert.deepEqual(read(value.root, relative), bytes);
        const count = calls.length;
        await Promise.resolve(assert.rejects(downloadGitHubCIDelivery(options), /retained download exists/));
        assert.equal(calls.length, count);
      } else {
        await Promise.resolve(assert.rejects(downloadGitHubCIDelivery(options)));
        assert.equal(existsSync(path.join(value.root, relative)), kind !== 'wrong-commit');

        if (kind !== 'wrong-commit') {
          const count = calls.length;
          await Promise.resolve(assert.rejects(downloadGitHubCIDelivery(options), /retained download exists/));
          assert.equal(calls.length, count);
        }
      }

      assert.ok(
        calls
          .filter((call) => call.url.startsWith('https://api.github.com/'))
          .every((call) => hasAuthorization(call.options, 'Bearer explicit-inert-fixture-token')),
      );

      if (kind === 'wrong-commit') assert.equal(calls.length, 1);
      assert.deepEqual(read(value.root, pending), pendingBefore);
    } finally {
      globalThis.fetch = priorFetch;
    }
  });

function ciRecord(value: RetargetFixture, checks = nativeDeliveryChecks) {
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-linux-x64' });
  const retargetCandidate = readCandidate(value.input);

  const candidate: CIDeliveryCandidate = {
    operation_id: retargetCandidate.operation_id,
    version: retargetCandidate.version,
    source_binding: retargetCandidate.source_binding,
    archive_sha256: retargetCandidate.archive_sha256,
    manifest_sha256: retargetCandidate.manifest_sha256,
    pack_metadata: [
      {
        name: 'vida-agent',
        version: retargetCandidate.version,
        filename: 'vida-agent-' + retargetCandidate.version + '.tgz',
        files: [{ path: 'dist/standalone/manifest.json', size: 1 }],
      },
    ],
    manifest: {
      schema: 'VidaStandaloneBuild/v1',
      version: retargetCandidate.manifest.version,
      pin: retargetCandidate.manifest.pin,
      target: request.target,
      inputs: retargetCandidate.manifest.inputs.map((input) => ({
        path: input.path,
        bytes: input.bytes,
        sha256: input.sha256,
      })),
      asset: {
        file: retargetCandidate.manifest.asset.file,
        bytes: retargetCandidate.manifest.asset.bytes,
        sha256: retargetCandidate.manifest.asset.sha256,
      },
      payloadId: retargetCandidate.manifest.payloadId,
    },
  };

  const profile = {
    issuer: 'isolated-ci-fixture',
    repository_id: ciContext.repository_id,
    project_ids: ciContext.project_ids,
    target: request.target,
    required_checks: [...checks],
  };

  const dependency_cache = dependencyCacheFixture();

  const observed: Omit<CIDeliveryObservation, 'result_bytes'> = {
    schema: 'VidaCIDeliveryObservation/v1',
    issuer: profile.issuer,
    run_id: 'fixture-run',
    run_attempt: 1,
    artifact_id: 'fixture-artifact',
    conclusion: 'success',
    checks: profile.required_checks.map((id) => ({ id, status: 'passed' as const })),
  };

  const { schema: _schema, artifact_id: _artifact, ...producer } = observed;

  const observation = {
    ...observed,
    result_bytes: encodeCIDeliveryResult({ request, candidate, profile, observation: producer, dependency_cache }),
  };

  return { request, candidate, profile, observation };
}

function fixtureGit(root: string, args: string[], input?: string): string {
  const result = spawnSync('git', ['-c', 'core.autocrlf=false', '-C', root, ...args], {
    encoding: 'utf8',
    input,
    windowsHide: true,
  });

  assert.equal(result.status, 0, 'fixture git ' + args[0] + ' failed: ' + result.stderr);

  return result.stdout.trim();
}

function commitInitializedFixture(root: string, sourceCommit: string): string {
  const base = path.resolve(import.meta.dir, '../../..');

  const objectDirectory = nodeFs.realpathSync(
    fixtureGit(base, ['rev-parse', '--path-format=absolute', '--git-path', 'objects']),
  );

  assert.ok(path.isAbsolute(objectDirectory) && !/[\r\n]/.test(objectDirectory));
  writeFileSync(path.join(root, '.git/objects/info/alternates'), objectDirectory.replaceAll('\\', '/') + '\n');
  const sourcePaths = [...getReleaseSourceRoots().map(({ path: source }) => source), 'install/install.sh'];
  const tree = fixtureGit(base, ['ls-tree', '-r', '-z', sourceCommit, '--', ...sourcePaths]);

  const entries = tree
    .split('\0')
    .filter(Boolean)
    .map((entry) => {
      const match = /^(100644|100755) blob ([0-9a-f]{40})\t([^\r\n]+)$/.exec(entry);
      assert.ok(match, 'fixture baseline must contain regular blobs');

      return `${match[1]} ${match[2]}\t${match[3]}\0`;
    });

  assert.ok(entries.length > 0);
  fixtureGit(root, ['update-index', '-z', '--index-info'], entries.join(''));
  fixtureGit(root, [
    'add',
    '--',
    ...initializedFixtureOverlays,
    'AGENT.sidecar.md',
    'agent-runtime.config.v1.yaml',
    'packages/agent/package.json',
  ]);
  const index = fixtureGit(root, ['ls-files', '--stage', '-z']);
  assert.ok(!index.includes('\tpackages/agent/dist/'));

  for (const executable of ['.githooks/pre-commit', '.githooks/pre-push', 'install/install.sh'])
    assert.match(index, new RegExp(`100755 [0-9a-f]{40} 0\\t${executable.replaceAll('.', '\\.')}\\0`));
  fixtureGit(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);

  return fixtureGit(root, ['rev-parse', 'HEAD']);
}

function commitFixture(root: string): string {
  if (!existsSync(path.join(root, '.git', 'HEAD'))) {
    if (existsSync(path.join(root, '.git'))) assert.equal(readdirSync(path.join(root, '.git')).length, 0);
    fixtureGit(root, ['init', '-q', '-b', 'main']);
  }

  const sources: string[] = getReleaseSourceRoots().map(({ path: source }) => source);

  if (existsSync(path.join(root, 'install/install.sh'))) sources.push('install/install.sh');
  fixtureGit(root, ['add', '--', ...sources]);
  fixtureGit(root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);

  return fixtureGit(root, ['rev-parse', 'HEAD']);
}

function committedFixtureBinding(root: string, commit: string): string {
  return withCommittedReleaseSource(root, commit, (sourceRoot) => releaseSourceBinding(sourceRoot).source_binding);
}

async function nativePairFixture(config?: string, manifestExtra: Record<string, CanonicalJsonValue> = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);

  for (const source of getReleaseSourceRoots()) {
    const file = source.kind === 'directory' ? source.path + '/fixture.txt' : source.path;
    write(root, file, '{}\n');
  }

  const manifest = {
    name: 'vida-agent',
    version,
    bin: { 'vida-agent': './bin/vida-agent.ts' },
    packageManager: 'bun@1.4.5',
    engines: { bun: '1.4.5' },
    ...manifestExtra,
  };

  write(root, 'packages/agent/package.json', manifest);
  write(root, 'packages/agent/.bun-version', '1.4.5\n');
  write(root, 'packages/agent/lib.js', 'export const inert = 1;\n');
  const sourceRoot = path.resolve(import.meta.dir, '../../..');
  write(root, 'agent-runtime.config.v1.yaml', config ?? read(sourceRoot, 'agent-runtime.config.v1.yaml'));
  write(root, 'AGENTS.md', 'fixture policy\n');

  const state = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operation,
    version,
    status: 'awaiting_assurance',
  } as const;

  await withReleaseAdmission(root, () => releasePreparation.publishReleasePreparation(root, state, manifest, null));

  return { root, input: { root, operation } };
}

test('retarget observation sweep refuses parent replacement before returning', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  write(root, 'payload/first.txt', 'first');
  write(root, 'payload/second.txt', 'second');
  const observations: releaseArtifacts.SourceObservation[] = [];
  releaseArtifacts.releaseSourceInputs(root, 'payload', observations);
  recheckNativeRetargetCandidate(root, { observations });

  const parent = path.join(root, 'payload');
  const original = nodeFs.lstatSync;
  let exactReads = 0;

  const reader = spyOn(nodeFs, 'lstatSync').mockImplementation(
    new Proxy(original, {
      apply(target, receiver, args: unknown[]) {
        const result = invokeFixtureFunction(target, receiver, args);

        if (result !== undefined && !isFixtureLstatResult(result))
          throw new Error('fixture lstat returned an invalid stat record');
        const stat = result;

        if (
          args[0] !== parent ||
          !isFixtureRecord(args[1]) ||
          args[1].bigint !== true ||
          !stat ||
          typeof stat.ino !== 'bigint' ||
          ++exactReads !== 2
        )
          return stat;

        return Object.assign(stat, { ino: stat.ino + 1n });
      },
    }),
  );

  try {
    assert.throws(() => recheckNativeRetargetCandidate(root, { observations }), /repair input changed: payload/);
    assert.equal(exactReads, 2);
  } finally {
    reader.mockRestore();
  }
});

test('retarget expected absence still checks every ancestor of the path', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  write(root, 'payload/observed.txt', 'observed');
  const observations: releaseArtifacts.SourceObservation[] = [];
  releaseArtifacts.releaseSourceInputs(root, 'payload', observations);
  const leaf = observations.find((entry) => entry.path === 'payload/observed.txt');
  assert.ok(leaf);
  const proof = { observations: [leaf, { path: 'payload/missing.txt', identity: null }] };
  recheckNativeRetargetCandidate(root, proof);

  const folder = path.join(root, 'payload');
  const present = path.join(folder, 'observed.txt');
  const absent = path.join(folder, 'missing.txt');
  let linked = false;
  const original = nodeFs.lstatSync;

  const reader = spyOn(nodeFs, 'lstatSync').mockImplementation(
    new Proxy(original, {
      apply(target, receiver, args: unknown[]) {
        if (args[0] === present) linked = true;

        if (args[0] === absent) linked = false;
        const result = invokeFixtureFunction(target, receiver, args);

        if (result !== undefined && !isFixtureLstatResult(result))
          throw new Error('fixture lstat returned an invalid stat record');
        const stat = result;

        if (stat && args[0] === folder && linked) stat.isSymbolicLink = () => true;

        return stat;
      },
    }),
  );

  try {
    assert.throws(() => recheckNativeRetargetCandidate(root, proof), /linked or non-regular path/);
  } finally {
    reader.mockRestore();
  }
});

test('retarget inventory refuses a replacement descriptor before reading its bytes', async () => {
  const value = await fixture();
  await value.stage();
  const relative = folder + '/retarget/candidate/payload/package.json';
  const member = releaseBoundary.releasePath(value.root, relative);
  const seal = folder + '/retarget/candidate/seal.json';
  const before = read(value.root, seal);
  const retained = path.join(value.root, 'retained-member.json');
  const replacement = path.join(value.root, 'replacement-member.json');
  writeFileSync(replacement, readFileSync(member));
  const originalOpen = nodeFs.openSync;
  const originalRead = nodeFs.readSync;
  let replacedDescriptor: number | undefined;
  let replacementReads = 0;

  const opener = spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
    if (args[0] !== member) return originalOpen(...args);
    renameSync(member, retained);
    renameSync(replacement, member);
    replacedDescriptor = originalOpen(...args);

    return replacedDescriptor;
  });

  const reader = spyOn(nodeFs, 'readSync').mockImplementation(
    new Proxy(originalRead, {
      apply(target, receiver, args: unknown[]) {
        if (args[0] === replacedDescriptor) replacementReads++;

        return invokeFixtureFunction(target, receiver, args);
      },
    }),
  );

  try {
    assert.throws(() => readNativeRetargetCandidate(value.input), /release file changed before read/);
    assert.notEqual(replacedDescriptor, undefined);
    assert.equal(replacementReads, 0);
    assert.deepEqual(read(value.root, seal), before);
  } finally {
    reader.mockRestore();
    opener.mockRestore();

    if (existsSync(retained)) {
      if (existsSync(member)) renameSync(member, replacement);
      renameSync(retained, member);
    }
  }

  assert.equal(readNativeRetargetCandidate(value.input).operation_id, operation);
});

test('observed release entry checks ancestors at open and after descriptor close', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  const relative = 'payload/member.txt';
  write(root, relative, 'member');
  const parent = path.join(root, 'payload');
  const retained = path.join(root, 'retained');

  const moveParent = () => {
    renameSync(parent, retained);
    symlinkSync(retained, parent, process.platform === 'win32' ? 'junction' : 'dir');
  };

  const originalOpen = nodeFs.openSync;
  const originalClose = nodeFs.closeSync;

  for (const boundary of ['open', 'close']) {
    const entry = releaseBoundary.captureReleaseEntry(root, relative);

    const witness =
      boundary === 'open'
        ? spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
            moveParent();

            return originalOpen(...args);
          })
        : spyOn(nodeFs, 'closeSync').mockImplementation((descriptor) => {
            originalClose(descriptor);
            moveParent();
          });

    try {
      assert.throws(() => entry.read(64), /linked or non-regular path/);
      assert.ok(lstatSync(parent).isSymbolicLink());
    } finally {
      witness.mockRestore();

      if (existsSync(retained)) {
        if (existsSync(parent)) nodeFs.unlinkSync(parent);
        renameSync(retained, parent);
      }
    }
  }

  const member = path.join(root, relative);
  const alias = path.join(root, 'alias.txt');
  const entry = releaseBoundary.captureReleaseEntry(root, relative);
  nodeFs.linkSync(member, alias);
  assert.throws(() => entry.read(64), /unsafe or oversized|linked or non-regular path/);
  nodeFs.unlinkSync(alias);
  const reopened = releaseBoundary.captureReleaseEntry(root, relative);
  renameSync(member, alias);
  assert.throws(() => reopened.read(64), /ENOENT|path missing/);
  renameSync(alias, member);

  const failure = new Error('fixture descriptor close failed');

  const close = spyOn(nodeFs, 'closeSync').mockImplementation((descriptor) => {
    originalClose(descriptor);
    throw failure;
  });

  try {
    assert.throws(
      () => releaseBoundary.captureReleaseEntry(root, relative).read(64),
      (error) => error === failure,
    );
  } finally {
    close.mockRestore();
  }

  assert.equal(releaseBoundary.captureReleaseEntry(root, relative).read(64).toString(), 'member');
});

test('retarget inventory binds the observed seal bytes to the parsed seal', async () => {
  const value = await fixture();
  await value.stage();
  const relative = folder + '/retarget/candidate/seal.json';
  const seal = releaseBoundary.releasePath(value.root, relative);
  const before = read(value.root, relative);
  const originalOpen = nodeFs.openSync;
  const originalClose = nodeFs.closeSync;
  let sealDescriptor: number | undefined;
  let changed = false;

  const opener = spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
    const descriptor = originalOpen(...args);

    if (!changed && args[0] === seal) sealDescriptor = descriptor;

    return descriptor;
  });

  const closer = spyOn(nodeFs, 'closeSync').mockImplementation((descriptor) => {
    originalClose(descriptor);

    if (!changed && descriptor === sealDescriptor) {
      changed = true;
      writeFileSync(seal, Buffer.concat([before, Buffer.from('\n')]));
    }
  });

  try {
    assert.throws(() => readNativeRetargetCandidate(value.input), /candidate seal changed during inventory/);
    assert.ok(changed);
  } finally {
    closer.mockRestore();
    opener.mockRestore();
    writeFileSync(seal, before);
  }

  assert.equal(readNativeRetargetCandidate(value.input).operation_id, operation);
});

test('release Source scan preserves ordered bytes and rejects linked paths', () => {
  const temp = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(temp);
  const root = path.join(temp, 'content', 'root');
  const relative = 'packages/agent';
  write(root, relative + '/z/nested.ts', 'nested');
  write(root, relative + '/a.ts', 'first');
  write(root, relative + '/coverage', 'regular file with an excluded directory name');
  write(root, relative + '/node_modules/ignored.ts', 'ignored dependency');
  write(root, relative + '/.tmp/ignored.ts', 'ignored scratch');
  const observations: releaseArtifacts.SourceObservation[] = [];
  const entries = releaseArtifacts.releaseSourceInputs(root, relative, observations);
  const expectedFiles = ['a.ts', 'coverage', 'z/nested.ts'].map((name) => relative + '/' + name);
  assert.deepEqual(
    entries,
    expectedFiles.map((file) => ({ path: file, sha256: sha(read(root, file)) })),
  );
  assert.deepEqual(
    observations.map(({ path: observed }) => observed),
    [...expectedFiles, relative + '/z', relative],
  );

  const aliasedParent = path.join(temp, 'aliased-parent');
  const type = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(path.dirname(root), aliasedParent, type);
  assert.deepEqual(releaseArtifacts.releaseSourceInputs(path.join(aliasedParent, 'root'), relative), entries);
  const linkedRoot = path.join(temp, 'linked-root');
  symlinkSync(root, linkedRoot, type);
  assert.throws(() => releaseArtifacts.releaseSourceInputs(linkedRoot, relative), /linked root/);

  const linkedDirectory = path.join(root, relative, 'dist');
  symlinkSync(path.join(root, relative, 'z'), linkedDirectory, type);
  assert.throws(() => releaseArtifacts.releaseSourceInputs(root, relative), /linked source/);
  nodeFs.unlinkSync(linkedDirectory);

  const foreignFile = path.join(temp, 'unowned.ts');
  writeFileSync(foreignFile, 'foreign');
  nodeFs.linkSync(foreignFile, path.join(root, relative, 'linked.ts'));
  assert.throws(() => releaseArtifacts.releaseSourceInputs(root, relative), /linked or non-regular path/);
});

test('release Source scan rejects a same-content replacement during file capture', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  const relative = 'packages/agent/input.ts';
  const file = path.join(root, relative);
  write(root, relative, 'source');
  let replaced = false;
  const originalRead = nodeFs.readFileSync;

  const witness = spyOn(nodeFs, 'readFileSync').mockImplementation(
    new Proxy(originalRead, {
      apply(target, receiver: unknown, args: unknown[]) {
        const bytes: unknown = invokeFixtureFunction(target, receiver, args);

        if (!replaced && isStringValue(args[0]) && path.resolve(args[0]) === file && Buffer.isBuffer(bytes)) {
          renameSync(file, path.join(root, 'old-input.ts'));
          writeFileSync(file, bytes);
          replaced = true;
        }

        return bytes;
      },
    }),
  );

  try {
    assert.throws(() => releaseArtifacts.releaseSourceInputs(root, 'packages/agent'), /Source changed during read/);
    assert.equal(replaced, true);
  } finally {
    witness.mockRestore();
  }
});

test('release Source scan skips excluded directories before validating their relative paths', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
  roots.add(root);
  const relative = ['a', 'b', 'c', 'd'].map((segment, index) => segment.repeat(index === 3 ? 255 : 254)).join('/');
  const excluded = path.join(root, relative, 'dist');
  assert.equal(relative.length, 1020);
  mkdirSync(excluded, { recursive: true });
  assert.deepEqual(releaseArtifacts.releaseSourceInputs(root, relative), []);
  rmdirSync(excluded);
  writeFileSync(excluded, 'included file with an over-limit relative path');
  assert.throws(() => releaseArtifacts.releaseSourceInputs(root, relative), /invalid relative path/);
  assert.throws(() => releaseArtifacts.releaseSourceInputs(root, 'missing'), /Local release: path missing/);
  assert.throws(() => releaseArtifacts.releaseSourceInputs(root, 'missing/child'), /Local release: path missing/);
});

const pairBundles = ['vida-agent', 'packages/agent'] as const;

test('approved native pair rechecks one shared journal snapshot before request writes', async () => {
  const value = await nativePairFixture();
  const commit = commitFixture(value.root);
  const pendingPath = path.join(value.root, '.agent/work/agent-local-release/pending.json');
  const journalPath = path.join(value.root, folder, 'release.json');
  const pendingBefore = readFileSync(pendingPath);
  const journalBefore = readFileSync(journalPath);
  const committed = releaseArtifacts.readCommittedReleaseEvidence;
  let injected = false;

  const drift = spyOn(releaseArtifacts, 'readCommittedReleaseEvidence').mockImplementation((...args) => {
    const result = committed(...args);

    if (!injected && args[0] === value.root) {
      injected = true;
      writeFileSync(pendingPath, Buffer.concat([pendingBefore, Buffer.from(' ')]));
    }

    return result;
  });

  try {
    await assert.rejects(
      ciEvidence.issueApprovedNativePair({ ...value.input, commit }),
      /request operation differs or installation started/,
    );
    assert.ok(injected);
    assert.deepEqual(JSON.parse(readFileSync(pendingPath, 'utf8')), JSON.parse(pendingBefore.toString()));
    assert.deepEqual(readFileSync(journalPath), journalBefore);
    assert.equal(existsSync(path.join(value.root, folder, 'native-pair.json')), false);
    assert.equal(existsSync(path.join(value.root, folder, 'ci')), false);
  } finally {
    drift.mockRestore();
    writeFileSync(pendingPath, pendingBefore);
  }

  const originalRead = releaseBoundary.readReleaseBytes;
  const reads: string[] = [];

  const witness = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
    if (args[0] === value.root && [folder + '/release.json', pending].includes(args[1])) reads.push(args[1]);

    return originalRead(...args);
  });

  const materialization = spyOn(releaseArtifacts, 'materializeCommittedReleaseSource');

  try {
    const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
    assert.equal(materialization.mock.calls.length, 0, 'pair issuance needs no executable Source tree');
    assert.equal(reads.filter((file) => file === folder + '/release.json').length, 2);
    assert.equal(reads.filter((file) => file === pending).length, 2);
    reads.length = 0;
    assert.deepEqual(await ciEvidence.issueApprovedNativePair({ ...value.input, commit }), pair);
    assert.equal(reads.filter((file) => file === folder + '/release.json').length, 2);
    assert.equal(reads.filter((file) => file === pending).length, 2);
    assert.equal(materialization.mock.calls.length, 0, 'exact retry needs no executable Source tree');
    console.error('PAIR_JOURNAL_READS initial=2 fresh=2 retry_initial=2 retry_fresh=2');
  } finally {
    materialization.mockRestore();
    witness.mockRestore();
  }
});

function fixtureConfigForBundle(bundle: (typeof pairBundles)[number]): string {
  const config = read(path.resolve(import.meta.dir, '../../..'), 'agent-runtime.config.v1.yaml').toString('utf8');

  return bundle === 'packages/agent'
    ? config.replaceAll('vida-agent/', 'packages/agent/').replace('bundle: vida-agent', 'bundle: packages/agent')
    : config;
}

for (const bundle of pairBundles) {
  test(
    'approved native pair issuance binds both dispatch requests to the operation and Source for ' + bundle,
    async () => {
      const { issueApprovedNativePair } = ciEvidence;
      const value = await nativePairFixture(fixtureConfigForBundle(bundle));
      assert.equal(readRuntimeConfigIdentityForObservation(value.root).bundle, bundle);
      const commit = commitFixture(value.root);
      const pair = await issueApprovedNativePair({ ...value.input, commit });
      assert.equal(pair.linux.schema, 'VidaCIDeliveryRequest/v1');
      assert.equal(pair.windows.schema, 'VidaCIDeliveryRequest/v1');
      assert.equal(pair.linux.target, 'bun-linux-x64');
      assert.equal(pair.windows.target, 'bun-windows-x64');
      assert.equal(pair.linux.operation_id, operation);
      assert.equal(pair.windows.operation_id, operation);
      assert.equal(pair.linux.version, version);
      assert.equal(pair.windows.version, version);
      assert.equal(pair.linux.source_binding, pair.windows.source_binding);
      assert.equal(pair.linux.source_binding, committedFixtureBinding(value.root, commit));
      assert.equal(pair.linux.source_binding, releaseSourceBinding(value.root).source_binding);
      assert.equal(pair.linux.repository_id, 'vida-agent');
      assert.deepEqual(pair.linux.project_ids, ['agent']);
      assert.deepEqual(pair.windows.project_ids, ['agent']);
      assert.notEqual(pair.linux.request_id, pair.windows.request_id);
      assert.deepEqual(await issueApprovedNativePair({ ...value.input, commit }), pair);

      for (const request of [pair.linux, pair.windows]) {
        assert.deepEqual(
          JSON.parse(read(value.root, folder + '/ci/' + request.request_id + '/request.json').toString()),
          request,
        );
      }
    },
  );
}

for (const bundle of pairBundles) {
  test('release CLI issues the native dispatch pair for ' + bundle, async () => {
    const value = await nativePairFixture(fixtureConfigForBundle(bundle));
    assert.equal(readRuntimeConfigIdentityForObservation(value.root).bundle, bundle);
    const commit = commitFixture(value.root);

    const pair = requireNativePairIssueResult(
      await releaseLocal.main(['--issue-native-pair', operation, commit], value.root),
    );

    assert.equal(pair.linux.schema, 'VidaCIDeliveryRequest/v1');
    assert.equal(pair.windows.schema, 'VidaCIDeliveryRequest/v1');
    assert.equal(pair.linux.target, 'bun-linux-x64');
    assert.equal(pair.windows.target, 'bun-windows-x64');
    assert.equal(pair.linux.operation_id, operation);
    assert.equal(pair.windows.operation_id, operation);
    assert.equal(pair.linux.version, version);
    assert.equal(pair.windows.version, version);
    assert.equal(pair.linux.source_binding, pair.windows.source_binding);
    assert.equal(pair.linux.repository_id, 'vida-agent');
    assert.deepEqual(pair.linux.project_ids, ['agent']);
    assert.deepEqual(pair.windows.project_ids, ['agent']);
    assert.notEqual(pair.linux.request_id, pair.windows.request_id);
    assert.deepEqual(pair.publication_inputs, {
      source_commit: commit,
      request: json(pair.windows),
      request_linux: json(pair.linux),
      publish: true,
    });
    assert.equal(
      pair.publication_admission,
      ['publish', commit, sha(pair.publication_inputs.request), sha(pair.publication_inputs.request_linux)].join(':'),
    );
  });
}

test('release CLI rejects foreign repository, bundle and missing project without request effects', async () => {
  const sourceRoot = path.resolve(import.meta.dir, '../../..');
  const config = read(sourceRoot, 'agent-runtime.config.v1.yaml').toString('utf8');

  const main = releaseLocal.main;

  const invalidConfigs = [
    config.replace('repository_id: vida-agent', 'repository_id: foreign'),
    config.replaceAll('vida-agent/', 'foreign-bundle/').replace('bundle: vida-agent', 'bundle: foreign-bundle'),
    config
      .replaceAll('project_id: agent', 'project_id: agent-foreign')
      .replace('      - agent\n      - codex', '      - agent-foreign\n      - codex'),
  ];

  for (const invalidConfig of invalidConfigs) {
    const value = await nativePairFixture(invalidConfig);

    const pendingBefore = read(value.root, pending),
      releaseBefore = read(value.root, folder + '/release.json');

    await assert.rejects(
      main(['--issue-native-pair', operation, 'f'.repeat(40)], value.root),
      /approved repository project identity differs/,
    );
    assert.equal(existsSync(path.join(value.root, folder, 'ci')), false);
    assert.deepEqual(read(value.root, pending), pendingBefore);
    assert.deepEqual(read(value.root, folder + '/release.json'), releaseBefore);
  }
});

test('approved native pair ignores dirty WIP and untracked files and resumes only matching requests', async () => {
  const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

  const value = await nativePairFixture();
  const commit = commitFixture(value.root);
  const pair = await issueApprovedNativePair({ ...value.input, commit });
  const liveBefore = releaseSourceBinding(value.root).source_binding;
  assert.equal(pair.linux.source_binding, committedFixtureBinding(value.root, commit));
  assert.equal(liveBefore, pair.linux.source_binding);
  const selectionBytes = read(value.root, folder + '/native-pair.json');
  const linuxBytes = read(value.root, folder + '/ci/' + pair.linux.request_id + '/request.json');
  const windowsRelative = folder + '/ci/' + pair.windows.request_id + '/request.json';
  const foreignRelative = '.agent/work/agent-local-release/foreign-op/ci/' + 'a'.repeat(64) + '/request.json';
  write(value.root, foreignRelative, '{"foreign":"preserved"}\n');
  const foreignBytes = read(value.root, foreignRelative);
  rmSync(path.join(value.root, windowsRelative));
  write(value.root, 'packages/agent/lib.js', 'export const inert = 1;\r\n');
  write(value.root, 'tooling/agent/release-ci-evidence.ts', 'changed in-scope consumer\n');
  write(value.root, 'tooling/agent/untracked-wip.ts', 'export const wip = true;\n');
  assert.notEqual(releaseSourceBinding(value.root).source_binding, pair.linux.source_binding);
  const resumed = await issueApprovedNativePair({ ...value.input, commit });
  assert.deepEqual(resumed, pair);
  assert.deepEqual(read(value.root, folder + '/native-pair.json'), selectionBytes);
  assert.deepEqual(read(value.root, folder + '/ci/' + pair.linux.request_id + '/request.json'), linuxBytes);
  assert.deepEqual(read(value.root, windowsRelative), Buffer.from(json(pair.windows)));
  assert.deepEqual(read(value.root, foreignRelative), foreignBytes);
  assert.deepEqual(JSON.parse(read(value.root, pending).toString()), {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operation,
    version,
    status: 'awaiting_assurance',
  });
});

test('sealed native pair reads each canonical request once per validation boundary', async () => {
  const value = await nativePairFixture();
  const commit = commitFixture(value.root);
  const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
  const linux = `${folder}/ci/${pair.linux.request_id}/request.json`;
  const windows = `${folder}/ci/${pair.windows.request_id}/request.json`;
  const reads: string[] = [];
  const originalRead = releaseBoundary.readReleaseBytes;

  const reader = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
    if (args[0] === value.root && (args[1] === linux || args[1] === windows)) reads.push(args[1]);

    return originalRead(...args);
  });

  try {
    const selection = ciEvidence.readNativePairSelection(value.root, value.input.operation);
    assert.ok(selection);
    assert.deepEqual(reads.splice(0), [linux, windows]);
    ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection);
    assert.deepEqual(reads.splice(0), [linux, windows]);

    const request = path.join(value.root, windows);
    const bytes = readFileSync(request);
    writeFileSync(request, Buffer.concat([bytes, Buffer.from(' ')]));
    assert.throws(
      () => ciEvidence.readNativePairSelection(value.root, value.input.operation),
      /changed native pair request/,
    );
    assert.throws(
      () => ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection),
      /native pair request bytes changed/,
    );
    writeFileSync(request, bytes);

    const foreign = path.join(value.root, folder, 'ci', 'foreign');
    mkdirSync(foreign);
    assert.throws(() => ciEvidence.readNativePairSelection(value.root, value.input.operation), /CI namespace differs/);
    assert.throws(
      () => ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection),
      /CI namespace differs/,
    );
    rmdirSync(foreign);

    rmSync(request);
    rmdirSync(path.dirname(request));
    assert.throws(() => ciEvidence.readNativePairSelection(value.root, value.input.operation), /request custody/);
    assert.throws(
      () => ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection),
      /request custody/,
    );
    assert.deepEqual(await ciEvidence.issueApprovedNativePair({ ...value.input, commit }), pair);
    ciEvidence.recheckNativePairSelection(value.root, value.input.operation, selection);
  } finally {
    reader.mockRestore();
  }
});

test('owned committed Source binds canonical inputs and reads every materialized blob by descriptor', async () => {
  const value = await nativePairFixture();
  write(value.root, 'packages/agent/shape/item.txt', 'directory before its same-prefix sibling');
  write(value.root, 'packages/agent/shape.txt', 'same-prefix sibling');
  write(value.root, 'packages/agent/coverage', 'a regular file with an excluded directory name');
  write(value.root, 'packages/agent/shape/dist/generated.txt', 'retained but excluded from the Source binding');
  write(value.root, 'install/install.sh', '#!/bin/sh\n');
  const commit = commitFixture(value.root);
  const binding = committedFixtureBinding(value.root, commit);
  const committedManifest = read(value.root, 'packages/agent/package.json');
  const installerDigest = sha(read(value.root, 'install/install.sh'));
  write(value.root, 'install/install.sh', '#!/bin/sh\n# working-tree drift\n');
  write(value.root, 'packages/agent/shape/item.txt', 'working-tree drift');

  const evidence = releaseArtifacts.readCommittedReleaseEvidence(value.root, commit, {
    expectedSourceBinding: binding,
  });

  assert.equal(evidence.source_binding, binding);
  assert.equal(evidence.linuxInstallerSha256, installerDigest);
  assert.deepEqual(evidence.readManifest(), committedManifest);
  assert.throws(
    () => releaseArtifacts.readCommittedReleaseEvidence(value.root, commit, { expectedSourceBinding: '0'.repeat(64) }),
    /committed Source differs/,
  );
  const directReads: string[] = [];
  const originalRead = nodeFs.readFileSync;

  const reader = spyOn(nodeFs, 'readFileSync').mockImplementation(
    new Proxy(originalRead, {
      apply(target, receiver, args: unknown[]) {
        const file = args[0];

        if (isStringValue(file) && file.includes('vida-committed-source-')) directReads.push(file);

        return invokeFixtureFunction(target, receiver, args);
      },
    }),
  );

  let owned: ReturnType<typeof releaseArtifacts.materializeCommittedReleaseSource> | undefined;

  try {
    owned = releaseArtifacts.materializeCommittedReleaseSource(value.root, commit, {
      linuxInstaller: true,
      expectedSourceBinding: binding,
    });
    assert.deepEqual(directReads, []);
    assert.equal(owned.matchesSource?.(), true);
    writeFileSync(path.join(owned.sourceRoot, 'packages/agent/shape/dist/generated.txt'), 'drift');
    assert.equal(owned.matchesSource?.(), false);
  } finally {
    reader.mockRestore();
    owned?.release();
  }
});

test('owned native pair Source rejects byte drift and preserves a substituted path on cleanup', async () => {
  const value = await nativePairFixture();
  write(value.root, 'install/install.sh', '#!/bin/sh\n');
  const commit = commitFixture(value.root);
  await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
  const selection = ciEvidence.readNativePairSelection(value.root, value.input.operation);
  assert.ok(selection);

  const originalWrite = nodeFs.writeFileSync;
  const installerPath = path.join('install', 'install.sh');
  let alteredInstaller = false;

  const installerWrite = spyOn(nodeFs, 'writeFileSync').mockImplementation(
    new Proxy(originalWrite, {
      apply(target, receiver, args: unknown[]) {
        if (
          isStringValue(args[0]) &&
          args[0].includes('vida-committed-source-') &&
          args[0].endsWith(installerPath) &&
          Buffer.isBuffer(args[1])
        ) {
          const bytes = Buffer.from(args[1]);
          bytes[0] = bytes[0]! ^ 1;
          args[1] = bytes;
          alteredInstaller = true;
        }

        return invokeFixtureFunction(target, receiver, args);
      },
    }),
  );

  let unexpected: ReturnType<typeof ciEvidence.openNativePairCommittedSource> | undefined;

  try {
    assert.throws(() => {
      unexpected = ciEvidence.openNativePairCommittedSource(value.root, selection);
    }, /native pair committed Source differs/);
    assert.equal(alteredInstaller, true);
  } finally {
    installerWrite.mockRestore();
    unexpected?.release();
  }

  const changed = ciEvidence.openNativePairCommittedSource(value.root, selection);

  try {
    assert.equal(changed.matchesSource(), true);
    const file = path.join(changed.sourceRoot, 'packages/agent/lib.js');
    const before = lstatSync(file, { bigint: true });
    const originalOpen = nodeFs.openSync;
    const originalRead = nodeFs.readSync;
    let selected: number | undefined;
    let alteredRead = false;

    const open = spyOn(nodeFs, 'openSync').mockImplementation(
      new Proxy(originalOpen, {
        apply(target, receiver, args: unknown[]) {
          const result = invokeFixtureFunction(target, receiver, args);

          if (!isNumberValue(result) || !Number.isInteger(result) || result < 0)
            throw new Error('fixture open returned an invalid descriptor');
          const descriptor = result;
          selected = args[0] === file ? descriptor : undefined;

          return descriptor;
        },
      }),
    );

    const read = spyOn(nodeFs, 'readSync').mockImplementation(
      new Proxy(originalRead, {
        apply(target, receiver, args: unknown[]) {
          const result = invokeFixtureFunction(target, receiver, args);

          if (!isNumberValue(result) || !Number.isInteger(result) || result < 0)
            throw new Error('fixture read returned an invalid byte count');
          const count = result;
          const [, buffer, offset] = args;

          if (args[0] === selected && count > 0 && Buffer.isBuffer(buffer) && isNumberValue(offset)) {
            buffer[offset] = buffer[offset]! ^ 1;
            alteredRead = true;
          }

          return count;
        },
      }),
    );

    try {
      assert.equal(changed.matchesSource(), false);
      assert.equal(alteredRead, true);
      const after = lstatSync(file, { bigint: true });
      assert.equal(after.mtimeNs, before.mtimeNs);
      assert.equal(after.ctimeNs, before.ctimeNs);
      assert.equal(after.ino, before.ino);
    } finally {
      read.mockRestore();
      open.mockRestore();
    }
  } finally {
    changed.release();
  }

  const owned = ciEvidence.openNativePairCommittedSource(value.root, selection);
  const original = owned.sourceRoot;
  const parked = original + '-fixture-parked';
  const identity = ownedStaging.ownedDirectoryIdentity(original);
  const marker = path.join(original, 'foreign.txt');

  try {
    assert.equal(owned.matchesSource(), true);
    renameSync(original, parked);
    mkdirSync(original);
    writeFileSync(marker, 'foreign replacement\n');
    assert.equal(owned.matchesSource(), false);
    assert.throws(() => owned.release(), /committed Source cleanup ownership UNKNOWN/);
    assert.equal(readFileSync(marker, 'utf8'), 'foreign replacement\n');
  } finally {
    if (existsSync(parked)) {
      if (existsSync(marker)) rmSync(marker);

      if (existsSync(original)) rmdirSync(original);
      assert.equal(ownedStaging.removeOwnedDirectoryOrThrow(parked, identity), 'removed');
    } else {
      owned.release();
    }
  }
});

test('approved native pair refuses earlier requests for the same operation before sealing', async () => {
  const value = await nativePairFixture();

  const earlier = recordCIDeliveryRequest({
    ...value.input,
    context: { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] },
    target: 'bun-linux-x64',
  });

  const earlierPath = `${folder}/ci/${earlier.request_id}/request.json`;
  const before = [pending, folder + '/release.json', earlierPath].map((file) => read(value.root, file));

  await assert.rejects(
    ciEvidence.issueApprovedNativePair({ ...value.input, commit: 'a'.repeat(40) }),
    /existing CI requests have no native pair selection/,
  );

  assert.equal(existsSync(path.join(value.root, folder, 'native-pair.json')), false);
  assert.deepEqual(readdirSync(path.join(value.root, folder, 'ci')), [earlier.request_id]);
  assert.deepEqual(
    [pending, folder + '/release.json', earlierPath].map((file) => read(value.root, file)),
    before,
  );
});

test('approved native pair rejects a different commit with the same Source digest and a tampered seal', async () => {
  const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

  const value = await nativePairFixture();
  const commit = commitFixture(value.root);
  const pair = await issueApprovedNativePair({ ...value.input, commit });
  fixtureGit(value.root, [
    '-c',
    'user.name=fixture',
    '-c',
    'user.email=fixture@invalid',
    'commit',
    '--allow-empty',
    '-qm',
    'same tree',
  ]);
  const sameTreeCommit = fixtureGit(value.root, ['rev-parse', 'HEAD']);
  assert.notEqual(sameTreeCommit, commit);
  assert.equal(releaseSourceBinding(value.root).source_binding, pair.linux.source_binding);
  await assert.rejects(issueApprovedNativePair({ ...value.input, commit: sameTreeCommit }), /selection differs/);
  write(value.root, folder + '/native-pair.json', '{"tampered":true}\n');
  await assert.rejects(issueApprovedNativePair({ ...value.input, commit }), /selection differs/);
  const fresh = await nativePairFixture();
  await assert.rejects(
    issueApprovedNativePair({ ...fresh.input, commit: 'a'.repeat(40) }),
    /committed Source Git reader failed|repository root differs/,
  );
  await assert.rejects(
    issueApprovedNativePair({ ...fresh.input, commit: commit.toUpperCase() }),
    /exact committed Source SHA/,
  );
});

test('approved native pair rejects a committed manifest version differing from the pending journal', async () => {
  const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

  const value = await nativePairFixture();

  const manifest = fixtureJSONRecord(
    read(value.root, 'packages/agent/package.json').toString('utf8'),
    'native pair fixture manifest is malformed',
  );

  manifest.version = '0.1.3';
  write(value.root, 'packages/agent/package.json', manifest);
  const commit = commitFixture(value.root);
  await assert.rejects(
    issueApprovedNativePair({ ...value.input, commit }),
    /committed manifest identity or version differs/,
  );
  assert.equal(existsSync(path.join(value.root, folder, 'native-pair.json')), false);
});

test('approved native pair rejects unsafe committed Source entries', async () => {
  const issueApprovedNativePair = ciEvidence.issueApprovedNativePair;

  const value = await nativePairFixture();
  fixtureGit(value.root, ['init', '-q', '-b', 'main']);
  fixtureGit(value.root, ['add', '-A']);
  const linkBlob = fixtureGit(value.root, ['hash-object', '-w', '--stdin'], 'target-path\n');
  fixtureGit(value.root, ['update-index', '--add', '--cacheinfo', '120000,' + linkBlob + ',packages/agent/evil-link']);
  fixtureGit(value.root, ['-c', 'user.name=fixture', '-c', 'user.email=fixture@invalid', 'commit', '-qm', 'fixture']);
  const commit = fixtureGit(value.root, ['rev-parse', 'HEAD']);
  await assert.rejects(issueApprovedNativePair({ ...value.input, commit }), /not a regular blob/);
});

test('committed release recipe binds the exact pre-version commit and expected final inventory', async () => {
  const { committedReleaseRecipe } = releasePreparation;
  const value = await nativePairFixture();
  const baseCommit = commitFixture(value.root);

  const prepared = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: 'local-committed-successor',
    version: '0.1.3',
    status: 'awaiting_assurance',
  } as const;

  const result = committedReleaseRecipe(value.root, baseCommit, prepared, 'published-predecessor', '0.1.2');
  assert.equal(result.recipe.schema, 'VidaCommittedReleaseSource/v1');
  assert.equal(result.recipe.operation_id, prepared.operation_id);
  assert.equal(result.recipe.predecessor_operation_id, 'published-predecessor');
  assert.equal(result.recipe.commit, baseCommit);
  assert.equal(result.recipe.version, '0.1.3');
  assert.equal(result.recipe.manifest_path, 'packages/agent/package.json');
  assert.equal(result.source_binding, releaseSourceBinding(value.root).source_binding);

  const manifest = fixtureJSONRecord(
    read(value.root, 'packages/agent/package.json').toString('utf8'),
    'native pair fixture manifest is malformed',
  );

  manifest.version = '0.1.3';
  write(value.root, 'packages/agent/package.json', manifest);
  const finalCommit = commitFixture(value.root);
  assert.notEqual(finalCommit, baseCommit);
  assert.equal(committedFixtureBinding(value.root, finalCommit), result.recipe.expected_source_binding);
  write(value.root, 'tooling/agent/untracked-wip.ts', 'export const wip = true;\n');
  assert.notEqual(releaseSourceBinding(value.root).source_binding, result.recipe.expected_source_binding);
});

async function preparedNativePairFixture(manifestExtra: Record<string, CanonicalJsonValue> = {}) {
  const { committedReleaseRecipe } = releasePreparation;
  const value = await nativePairFixture(undefined, manifestExtra);

  const successor = {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: 'committed-successor',
    version: '0.1.3',
    status: 'awaiting_assurance',
  } as const;

  const input = { root: value.root, operation: successor.operation_id };
  const successorFolder = `.agent/work/agent-local-release/${input.operation}`;
  const baseCommit = commitFixture(value.root);
  const { recipe, source_binding } = committedReleaseRecipe(value.root, baseCommit, successor, operation, version);
  const predecessorBytes = read(value.root, pending);

  const witness = {
    schema: 'VidaPublishedVersionBaseline/v1',
    role: 'baseline-only',
    operation_id: operation,
    version,
    tag_sha: 'a'.repeat(40),
    release_id: 1,
    claim_digest: 'b'.repeat(64),
    assets_digest: 'c'.repeat(64),
    historical_source_binding: 'd'.repeat(64),
    current_source_binding: source_binding,
    pending_digest: sha(predecessorBytes),
    journal_digest: sha(predecessorBytes),
    requests: [
      { request_id: 'one', digest: 'f'.repeat(64) },
      { request_id: 'two', digest: '0'.repeat(64) },
    ],
  };

  await withReleaseAdmission(value.root, () =>
    releasePreparation.publishCommittedReleasePreparation(value.root, successor, recipe, witness),
  );

  return { root: value.root, input, successorFolder, baseCommit, recipe };
}

test('approved native pair requires the intact committed preparation for the operation', async () => {
  const value = await preparedNativePairFixture();
  const { input, successorFolder, baseCommit, recipe } = value;
  const recipeFile = successorFolder + '/committed-source.json';
  const sealedRecipe = read(value.root, recipeFile);
  rmSync(path.join(value.root, recipeFile));
  await assert.rejects(
    ciEvidence.issueApprovedNativePair({ ...input, commit: baseCommit }),
    /committed release recipe differs/,
  );
  write(value.root, recipeFile, '{}\n');
  await assert.rejects(
    ciEvidence.issueApprovedNativePair({ ...input, commit: baseCommit }),
    /committed release recipe differs/,
  );
  assert.equal(existsSync(path.join(value.root, successorFolder, 'native-pair.json')), false);
  write(value.root, recipeFile, sealedRecipe);
  write(value.root, 'packages/agent/package.json', Buffer.from(recipe.manifest_after, 'base64'));
  const finalCommit = commitFixture(value.root);
  const pair = await ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit });
  assert.equal(pair.linux.source_binding, recipe.expected_source_binding);
  rmSync(path.join(value.root, successorFolder, 'preparation.json'));
  await assert.rejects(
    ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit }),
    /preparation receipt is missing/,
  );
});

test('approved native pair rejects a published successor with changed committed Source', async () => {
  const { root, input, successorFolder, recipe } = await preparedNativePairFixture();
  write(root, 'packages/agent/package.json', Buffer.from(recipe.manifest_after, 'base64'));
  write(root, 'packages/agent/lib.js', 'export const changed = true;\n');
  const drift = commitFixture(root);
  await assert.rejects(ciEvidence.issueApprovedNativePair({ ...input, commit: drift }), /prepared release afterimage/);
  assert.equal(existsSync(path.join(root, successorFolder, 'native-pair.json')), false);
});

/**
 * Full retarget fixture sealed by an ordinary preparation receipt, a committed
 * Source tree and an issued durable native-pair selection.
 */
async function sealedRetargetFixture(withSdkProducer = false) {
  const value = await fixture();
  const sourceRoot = path.resolve(import.meta.dir, '../../..');
  write(value.root, 'agent-runtime.config.v1.yaml', read(sourceRoot, 'agent-runtime.config.v1.yaml'));
  write(value.root, 'AGENTS.md', 'fixture policy\n');
  const maintained: unknown = JSON.parse(read(sourceRoot, 'packages/agent/package.json').toString());
  const declared: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
  assert.ok(isFixtureRecord(maintained) && isFixtureRecord(maintained.dependencies) && isFixtureRecord(declared));
  const declaredPackageJson = { ...declared };

  if (withSdkProducer)
    Object.assign(declaredPackageJson, { engines: { bun: '1.4.2', npm: '10.x', node: '22.0.0' }, scripts: {} });

  Object.assign(declaredPackageJson, {
    dependencies: { '@openclaw/fs-safe': maintained.dependencies['@openclaw/fs-safe'] },
  });
  write(value.root, 'packages/agent/package.json', declaredPackageJson);
  write(value.root, 'packages/agent/bun.lock', read(sourceRoot, 'packages/agent/bun.lock'));
  const journalBytes = read(value.root, folder + '/release.json');
  const testsBytes = read(value.root, folder + '/tests.json');
  const sealBytes = read(value.root, folder + '/source-seal.json');
  const archiveBytes = read(value.root, archive);
  rmSync(path.join(value.root, folder), { recursive: true, force: true });
  rmSync(path.join(value.root, '.tmp/releases', operation), { recursive: true, force: true });
  const manifest: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString('utf8'));
  await withReleaseAdmission(value.root, () =>
    releasePreparation.publishReleasePreparation(
      value.root,
      {
        schema: 'VidaLocalReleaseState/v1',
        operation_id: operation,
        version,
        status: 'awaiting_assurance',
      },
      manifest,
      null,
    ),
  );

  if (!withSdkProducer) write(value.root, folder + '/release.json', journalBytes);
  write(value.root, folder + '/tests.json', testsBytes);
  write(value.root, folder + '/source-seal.json', sealBytes);

  if (!withSdkProducer) write(value.root, archive, archiveBytes);
  else {
    for (const name of ['install/install.sh', 'packages/agent/tooling/install-windows.ps1']) {
      write(value.root, name, read(sourceRoot, name));
    }

    write(value.root, 'packages/agent/instructions/development-lifecycle.md', '# Fixture lifecycle\n');
  }

  const commit = commitFixture(value.root);
  const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });

  return { ...value, commit, pair };
}

test('sealed native pair refuses a missing selection for a committed operation before provider access', async () => {
  const { root, input, successorFolder, baseCommit } = await preparedNativePairFixture();
  const previousFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = mockedFetch(previousFetch, async () => {
    fetches++;
    throw Error('provider fetch must not run for a refused selection');
  });

  try {
    const selection = [
      input.operation,
      baseCommit,
      '123',
      '1',
      'a'.repeat(64),
      '1',
      '.tmp/linux.zip',
      'b'.repeat(64),
      '2',
      '.tmp/windows.zip',
    ];

    for (const step of ['--stage-observe-native-pair', '--observe-native-pair']) {
      const args = [step, ...selection, ...(step === '--stage-observe-native-pair' ? ['fixture controller'] : [])];
      await assert.rejects(releaseLocal.main(args, root), /native pair selection is missing/);
    }

    rmSync(path.join(root, successorFolder, 'committed-source.json'));
    assert.throws(
      () => ciEvidence.readNativePairSelection(root, input.operation, 'historical'),
      /native pair selection is missing/,
    );
    assert.equal(fetches, 0);
    assert.equal(existsSync(path.join(root, successorFolder, 'retarget')), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('sealed native pair historical read survives installation and a successor pending release', async () => {
  const value = await nativePairFixture();
  const commit = commitFixture(value.root);
  const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });
  write(value.root, folder + '/release.json', {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: operation,
    version,
    status: 'successful',
    install_started: true,
  });
  write(value.root, pending, {
    schema: 'VidaLocalReleaseState/v1',
    operation_id: 'later-operation',
    version: '0.1.3',
    status: 'awaiting_assurance',
  });
  assert.throws(() => ciEvidence.readNativePairSelection(value.root, operation), /current journals/);
  const retained = ciEvidence.readNativePairSelection(value.root, operation, 'historical');
  assert.deepEqual(retained?.linux, pair.linux);
  assert.deepEqual(retained?.windows, pair.windows);
});

test('sealed native pair stage and observe refuse drifted selection before any provider fetch', async () => {
  const value = await nativePairFixture();
  const commit = commitFixture(value.root);
  const pair = await ciEvidence.issueApprovedNativePair({ ...value.input, commit });

  const main = releaseLocal.main;

  const stageArgs = [
    '--stage-observe-native-pair',
    operation,
    commit,
    '123',
    '1',
    pair.linux.request_id,
    '1',
    '.tmp/linux.zip',
    pair.windows.request_id,
    '2',
    '.tmp/windows.zip',
    'isolated fixture controller',
  ];

  const observeArgs = [
    '--observe-native-pair',
    operation,
    commit,
    '123',
    '1',
    pair.linux.request_id,
    '1',
    '.tmp/linux.zip',
    pair.windows.request_id,
    '2',
    '.tmp/windows.zip',
  ];

  const previousFetch = globalThis.fetch;
  let fetches = 0;
  globalThis.fetch = mockedFetch(previousFetch, async () => {
    fetches++;
    throw Error('provider fetch must not run for a refused selection');
  });

  try {
    await assert.rejects(
      main(
        stageArgs.map((arg, index) => (index === 2 ? 'b'.repeat(40) : arg)),
        value.root,
      ),
      /commit differs/,
    );
    await assert.rejects(
      main(
        stageArgs.map((arg, index) => (index === 5 ? 'f'.repeat(64) : arg)),
        value.root,
      ),
      /request selection differs/,
    );
    write(value.root, folder + '/native-pair.json', '{"tampered":true}\n');
    await assert.rejects(main(stageArgs, value.root), /contract fields differ|selection is invalid/);
    await assert.rejects(main(observeArgs, value.root), /contract fields differ|selection is invalid/);
    assert.equal(fetches, 0);
    assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('sealed native pair receives a verified Linux SDK before retarget and replays', async () => {
  const value = await sealedRetargetFixture(true);
  const sourceRoot = path.resolve(import.meta.dir, '../../..');
  const inputs = ['packages/agent/lib.js'];

  const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
    const file = '.tmp/' + lane + '-sealed-fixture.json';
    write(value.root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

    return {
      lane,
      path: file,
      inputs,
      sha256: sha(read(value.root, file)),
      input_binding: testInputBinding(value.root, inputs),
    };
  });

  write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });

  const readerEntry = createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve(
    '@openclaw/fs-safe/archive',
  );

  const archiveReader: unknown = await import(readerEntry);
  assert.ok(isArchiveReader(archiveReader), 'qualified archive reader is unavailable');
  const { commit, pair } = value;
  const committedBinding = pair.linux.source_binding;
  const sdkManifest = sdkCompatibilityManifest({ root: path.join(value.root, 'packages/agent') }).bytes;
  write(value.root, '.tmp/sdk-input/package.json', sdkManifest);
  write(value.root, '.tmp/sdk-input/dist/src/index.js', 'export const sdk = true;\n');
  write(value.root, '.tmp/sdk-input/dist/src/trusted-host.js', 'export const host = true;\n');

  const packed = spawnSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--filename', 'package.tgz'], {
    cwd: path.join(value.root, '.tmp/sdk-input'),
    encoding: 'utf8',
    timeout: 3000,
    windowsHide: true,
  });

  if (isUnknownSynchronousChild(packed)) outcomeUnknown = true;
  assert.equal(packed.status, 0, packed.stderr);
  const sdkBytes = read(value.root, '.tmp/sdk-input/package.tgz');

  const run = {
    id: 123,
    run_attempt: 1,
    head_sha: commit,
    workflow_id: 374583166,
    path: '.github/workflows/agent-native-delivery.yml',
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
    head_repository: { id: 1340911900 },
  };

  const jobs = ['linux', 'windows'].map((platform) => ({
    name: 'native-' + platform + '-x64',
    run_id: 123,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-04T09:00:00Z',
    completed_at: '2026-10-04T09:01:00Z',
    steps: [{ name: 'native-build', status: 'completed', conclusion: 'success' }],
  }));

  // Producer: the GitHub artifact fixture literals below; every member is a JSON.parse-representable value.
  const artifacts: Record<string, CanonicalJsonValue> = {};
  const selected: Array<{ request_id: string; artifact_id: string; transport_path: string }> = [];
  const requests = { 'bun-linux-x64': pair.linux, 'bun-windows-x64': pair.windows };

  for (const [index, target] of (['bun-linux-x64', 'bun-windows-x64'] as const).entries()) {
    const item = await targetCandidateFixture(value.root, target);
    const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
    assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));
    write(value.root, item.candidatePath, { ...descriptor, source_binding: committedBinding });

    const manifestBytes = await archiveReader.readArchiveEntry(
      path.join(value.root, descriptor.archive),
      'package/dist/standalone/manifest.json',
      { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
    );

    const candidate: CIDeliveryCandidate = {
      operation_id: operation,
      version,
      source_binding: committedBinding,
      pack_metadata: packMetadata(descriptor.pack_metadata),
      archive_sha256: sha(item.bytes),
      manifest_sha256: sha(manifestBytes),
      manifest: candidateManifest(JSON.parse(manifestBytes.toString())),
    };

    const request = requests[target];

    const nativeAsset = await archiveReader.readArchiveEntry(
      path.join(value.root, descriptor.archive),
      'package/dist/standalone/' + candidate.manifest.asset.file,
      { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
    );

    const zip = new JSZip()
      .file('candidate.json', json(candidate))
      .file('manifest.json', manifestBytes)
      .file(candidate.manifest.asset.file, nativeAsset)
      .file(candidate.pack_metadata[0]!.filename, item.bytes)
      .file(
        'native-build.result.json',
        json({
          schema: 'VidaCIPhaseResult/v2',
          request_id: request.request_id,
          run_id: '123',
          run_attempt: 1,
          source_binding: committedBinding,
          archive_sha256: candidate.archive_sha256,
          phase: 'native-build',
          status: 'passed',
          dependency_cache: dependencyCacheFixture(),
        }),
      );

    if (target === 'bun-linux-x64') {
      zip.file('sdk-package.tgz', sdkBytes).file(
        'sdk-package.receipt.json',
        json({
          schema: 'VidaCISdkPack/v1',
          operation_id: operation,
          version,
          source_commit: commit,
          source_binding: committedBinding,
          request_id: request.request_id,
          run_id: '123',
          run_attempt: 1,
          archive_sha256: sha(sdkBytes),
          archive_size: sdkBytes.length,
          manifest_sha256: sha(sdkManifest),
        }),
      );
    } else {
      zip.file('install-windows.ps1', read(value.root, 'packages/agent/tooling/install-windows.ps1'));
    }

    const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
    const transport = '.tmp/sealed-formed-' + index + '.zip';
    write(value.root, transport, bytes);
    const artifactId = String(index + 1);
    artifacts[artifactId] = {
      id: index + 1,
      name: ciEvidence.nativeBuildArtifactName(request.request_id, '123', 1),
      expired: false,
      created_at: '2026-10-04T09:00:30Z',
      digest: 'sha256:' + sha(bytes),
      workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
    };
    selected.push({ request_id: request.request_id, artifact_id: artifactId, transport_path: transport });
  }

  mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
  symlinkSync(
    path.join(sourceRoot, 'packages/agent/node_modules/@openclaw'),
    path.join(value.root, 'packages/agent/node_modules/@openclaw'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  write(value.root, 'tooling/agent/release-ci-evidence.ts', 'changed in-scope consumer\n');
  write(value.root, 'tooling/agent/sealed-wip.ts', 'export const wip = true;\n');
  const workingManifest = Buffer.from('working manifest; not the committed package\r\n');
  write(value.root, 'packages/agent/package.json', workingManifest);
  assert.notEqual(releaseSourceBinding(value.root).source_binding, committedBinding);
  const workflow = read(value.root, '.github/workflows/agent-native-delivery.yml');
  const sealPath = folder + '/native-pair.json';
  const sealedBytes = read(value.root, sealPath);
  let driftOnObservation = true;
  const previousFetch = globalThis.fetch;
  globalThis.fetch = mockedFetch(previousFetch, async (input) => {
    const suffix = String(fetchURL(input)).replace('https://api.github.com/repos/pomazanbohdan/vida-stack-lite', '');

    if (suffix === '/actions/runs/123/attempts/1') {
      if (driftOnObservation) {
        driftOnObservation = false;
        write(value.root, sealPath, '{}\n');
      }

      return Response.json(run);
    }

    if (suffix.includes('/contents/'))
      return Response.json({ encoding: 'base64', content: workflow.toString('base64') });

    if (suffix.includes('/jobs?')) return Response.json({ total_count: jobs.length, jobs });

    if (suffix.startsWith('/actions/artifacts/'))
      return Response.json(artifacts[suffix.slice('/actions/artifacts/'.length)]);
    throw Error('Unexpected provider fixture request');
  });

  const main = releaseLocal.main;

  try {
    const stageArgs = [
      '--stage-observe-native-pair',
      operation,
      commit,
      '123',
      '1',
      ...selected.flatMap(({ request_id, artifact_id, transport_path }) => [request_id, artifact_id, transport_path]),
      'isolated fixture controller',
    ];

    await assert.rejects(main(stageArgs, value.root), /native pair selection changed/);
    assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
    assert.equal(existsSync(path.join(value.root, '.tmp/ci-retarget', operation)), false);
    write(value.root, sealPath, sealedBytes);
    const formed = requireFormationResult(await main(stageArgs, value.root));
    assert.equal(formed.schema, 'VidaLocalReleaseFormation/v2');
    assert.equal(formed.targets.length, 2);
    const sdkIntake = read(value.root, folder + '/ci-sdk-intake.json');
    const journal = read(value.root, folder + '/release.json');
    assert.deepEqual(await main(stageArgs, value.root), formed);
    const foreignPair = stageArgs.slice();
    foreignPair[3] = '124';
    await assert.rejects(main(foreignPair, value.root), /CI SDK pair readback differs/);
    assert.deepEqual(read(value.root, folder + '/ci-sdk-intake.json'), sdkIntake);
    assert.deepEqual(read(value.root, folder + '/release.json'), journal);
    assert.equal(existsSync(path.join(value.root, '.vida/project.yaml')), false);
    assert.notEqual(releaseSourceBinding(value.root).source_binding, committedBinding);

    const observed: unknown = await main(['--observe-native-pair', ...stageArgs.slice(1, -1)], value.root);

    assert.deepEqual(observed, formed);
    assert.deepEqual(read(value.root, 'packages/agent/package.json'), workingManifest);
    assert.equal(existsSync(path.join(value.root, successful)), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
}, 30000);

export type PairedQualifiedFixture = {
  root: string;
  operation: string;
  version: string;
  base: string;
  executable: string;
  installedRoot: string;
  manifestBytes: Buffer;
  target: string;
  runId: string;
  artifactId: string;
  archiveSha256: string;
};

test('fixture spawn adapter intercepts imported owner binding', async () => {
  const childProcess = await import('node:child_process');

  const adapter = spyOn(childProcess, 'spawn').mockImplementation(() => {
    throw Error('fixture spawn stopped');
  });

  try {
    assert.throws(() => fixtureSpawn(process.execPath, ['--version']), /fixture spawn stopped/);
  } finally {
    adapter.mockRestore();
  }
});

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'terminal-proof')
  test('retained terminal pack proof rejects custody drift', async () => {
    const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
    const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
    const workspace = process.env.VIDA_RETAINED_PAIR_WORKSPACE;
    assert.ok(fixtureRoot && operation && workspace);
    const root = path.resolve(fixtureRoot);
    const folder = `.agent/work/agent-local-release/${operation}`;
    const journal = read(root, `${folder}/release.json`);
    assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
    assert.equal(sha(read(root, `${folder}/ci-sdk-intake.json`)), process.env.VIDA_RETAINED_PAIR_INTAKE_SHA);
    assert.equal(sha(read(root, `${folder}/retarget/plan.json`)), process.env.VIDA_RETAINED_PAIR_PLAN_SHA);
    assert.equal(
      sha(read(root, `${folder}/publication-qualification/123-2/qualification.json`)),
      process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
    );
    const database = serviceCustody.openServiceOperationDatabase(root, '.vida/work/workspace.v1.sqlite', workspace);

    try {
      const row = serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation);
      assert.ok(row && row.phase === 'terminal' && row.owner_kind === 'release-pack-worker');
      assert.equal(row.evidence_digest, process.env.VIDA_RETAINED_PAIR_CUSTODY_SHA);
      assert.deepEqual(await releaseLocal.verifyRetargetedPackTerminalProof(root, operation, row), {
        phase: 'terminal',
        evidence_digest: row.evidence_digest,
      });
      await assert.rejects(
        releaseLocal.verifyRetargetedPackTerminalProof(root, operation, { ...row, evidence_digest: '0'.repeat(64) }),
        /Terminal npm pack custody differs/,
      );
      assert.deepEqual(serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation), row);
      assert.deepEqual(read(root, `${folder}/release.json`), journal);
    } finally {
      serviceCustody.closeServiceOperationDatabase(database);
    }
  }, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'qualified-retry')
  test('retained terminal qualification retries exactly', async () => {
    const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
    const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
    assert.ok(fixtureRoot && operation);
    const root = path.resolve(fixtureRoot);
    const folder = `.agent/work/agent-local-release/${operation}`;
    const marker = `${folder}/publication-qualification/123-2/qualification.json`;
    const paths = [`${folder}/release.json`, `${folder}/ci-sdk-intake.json`, `${folder}/retarget/plan.json`, marker];
    const before = paths.map((file) => read(root, file));
    assert.deepEqual(before.map(sha), [
      process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA,
      process.env.VIDA_RETAINED_PAIR_INTAKE_SHA,
      process.env.VIDA_RETAINED_PAIR_PLAN_SHA,
      process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
    ]);
    const context = ciEvidence.readNativePairSelection(root, operation, 'historical');
    assert.ok(context);
    await withPairProvider(
      { root, commit: context.selection.commit, pair: { linux: context.linux, windows: context.windows } },
      operation,
      context.selection.version,
      folder,
      '.agent/work/agent-local-release/pending.json',
      undefined,
      true,
    );
    assert.deepEqual(
      paths.map((file) => read(root, file)),
      before,
    );
  }, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'proof')
  test('retained terminal pack proof binds historical journal through retarget', async () => {
    const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
    const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
    const workspace = process.env.VIDA_RETAINED_PAIR_WORKSPACE;
    assert.ok(fixtureRoot && operation && workspace);
    const root = path.resolve(fixtureRoot);
    const folder = `.agent/work/agent-local-release/${operation}`;
    assert.equal(existsSync(path.join(root, 'packages/agent/dist/standalone/manifest.json')), false);
    const executableName = process.platform === 'win32' ? 'vida-agent-bun-windows-x64.exe' : 'vida-agent-bun-linux-x64';
    assert.equal(existsSync(path.join(root, 'packages/agent/dist/standalone', executableName)), false);
    const journal = read(root, `${folder}/release.json`);
    assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
    assert.equal(sha(read(root, `${folder}/ci-sdk-intake.json`)), process.env.VIDA_RETAINED_PAIR_INTAKE_SHA);
    assert.equal(sha(read(root, `${folder}/retarget/plan.json`)), process.env.VIDA_RETAINED_PAIR_PLAN_SHA);
    assert.equal(
      sha(read(root, `${folder}/publication-qualification/123-2/qualification.json`)),
      process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
    );
    const database = serviceCustody.openServiceOperationDatabase(root, '.vida/work/workspace.v1.sqlite', workspace);

    try {
      const row = serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation);
      assert.ok(row && row.phase === 'terminal' && row.owner_kind === 'release-pack-worker');
      assert.equal(row.evidence_digest, process.env.VIDA_RETAINED_PAIR_CUSTODY_SHA);

      const proof = await verifyWithoutMaterializingSource(() =>
        releaseLocal.verifyRetargetHandoffProof(root, operation, row),
      );

      assert.ok(proof);
      assert.equal(proof.phase, 'prepared');
      assert.equal(proof.previous_evidence_digest, row.evidence_digest);

      const terminal = await verifyWithoutMaterializingSource(() =>
        releaseLocal.verifyRetargetedPackTerminalProof(root, operation, row),
      );

      assert.deepEqual(terminal, { phase: 'terminal', evidence_digest: row.evidence_digest });
      await assert.rejects(
        releaseLocal.verifyRetargetHandoffProof(root, operation, { ...row, evidence_digest: '0'.repeat(64) }),
        /Terminal npm pack custody differs/,
      );
      assert.deepEqual(serviceCustody.readServiceOperationCustodyForOperation(database, workspace, operation), row);
      assert.deepEqual(read(root, `${folder}/release.json`), journal);
    } finally {
      serviceCustody.closeServiceOperationDatabase(database);
    }
  }, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'handoff')
  test('retained initialized pack handoff preserves historical custody', async () => {
    const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
    const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
    assert.ok(fixtureRoot && operation);
    const root = path.resolve(fixtureRoot);
    const folder = `.agent/work/agent-local-release/${operation}`;
    const journal = read(root, `${folder}/release.json`);
    assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
    assert.equal(sha(read(root, `${folder}/ci-sdk-intake.json`)), process.env.VIDA_RETAINED_PAIR_INTAKE_SHA);
    assert.equal(sha(read(root, `${folder}/retarget/plan.json`)), process.env.VIDA_RETAINED_PAIR_PLAN_SHA);
    assert.equal(
      sha(read(root, `${folder}/publication-qualification/123-2/qualification.json`)),
      process.env.VIDA_RETAINED_PAIR_MARKER_SHA,
    );
    assert.equal(existsSync(path.join(root, '.agent/work/agent-local-release/successful.json')), false);
    const custody = new Database(path.join(root, '.vida/work/workspace.v1.sqlite'), { readonly: true });
    let beforeCustody: unknown;

    try {
      beforeCustody = custody
        .query('SELECT * FROM agent_host_service_operation_custody WHERE operation_id=?')
        .get(operation);
    } finally {
      custody.close();
    }

    const fixtureSource = read(root, 'tooling/agent/release-local.ts').toString('utf8');

    const activeSource = read(path.resolve(import.meta.dir, '../../..'), 'tooling/agent/release-local.ts').toString(
      'utf8',
    );

    for (const name of [
      'releaseEvidenceDigest',
      'verifyRetargetHandoffProof',
      'assertRetargetHandoffIdentity',
      'assertRetargetHandoffLineage',
      'assertRetargetPackOwnerEvidence',
      'verifyRetargetedPackTerminalProof',
      'advancePackCustodyToRelease',
      'readPreparedInitializedReleaseImage',
      'reserveInitializedReleaseWorker',
    ]) {
      const extract = (source: string) => {
        const start = source.indexOf(`function ${name}(`);
        assert.ok(start >= 0, name);
        const end = source.indexOf('\n}', start);
        assert.ok(end > start, name);

        return source.slice(start, end + 2);
      };

      assert.equal(extract(fixtureSource), extract(activeSource), name + ' differs from the active owner');
    }

    const childProcess = await import('node:child_process');
    let spawns = 0;

    const adapter = spyOn(childProcess, 'spawn').mockImplementation(() => {
      spawns++;
      throw Error('fixture spawn stopped');
    });

    try {
      const ownerValue: unknown = await import(pathToFileURL(path.join(root, 'tooling/agent/release-local.ts')).href);

      if (!isFixtureRecord(ownerValue)) throw new Error('fixture release owner module is malformed');
      const ownerMain: unknown = ownerValue.main;

      if (typeof ownerMain !== 'function') throw new Error('fixture release owner has no main entrypoint');

      await assert.rejects(async () => {
        await invokeFixtureFunction(ownerMain, ownerValue, [['--operation', operation]]);
      }, /Terminal npm pack custody differs from the retargeted beforeimage/);
      assert.equal(spawns, 0);
      assert.deepEqual(read(root, `${folder}/release.json`), journal);
      const after = new Database(path.join(root, '.vida/work/workspace.v1.sqlite'), { readonly: true });

      try {
        assert.deepEqual(
          after.query('SELECT * FROM agent_host_service_operation_custody WHERE operation_id=?').get(operation),
          beforeCustody,
        );
      } finally {
        after.close();
      }
    } finally {
      adapter.mockRestore();
    }
  }, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'negative')
  test('retained terminal SDK rejects unbound producer before intake', async () => {
    const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
    const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
    assert.ok(fixtureRoot && operation);
    const root = path.resolve(fixtureRoot);
    const folder = `.agent/work/agent-local-release/${operation}`;
    const base = `${folder}/publication-qualification/123-2`;
    const journal = read(root, `${folder}/release.json`);
    const pendingBytes = read(root, '.agent/work/agent-local-release/pending.json');
    assert.equal(sha(journal), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
    assert.equal(sha(read(root, `${base}/intent.json`)), process.env.VIDA_RETAINED_PAIR_INTENT_SHA);
    assert.equal(sha(read(root, `${base}/before-journal.json`)), process.env.VIDA_RETAINED_PAIR_BEFORE_SHA);
    const context = ciEvidence.readNativePairSelection(root, operation);
    assert.ok(context);
    const archivePath = path.join(root, '.tmp/releases', operation, `vida-agent-${context.selection.version}.tgz`);
    const bytes = readFileSync(archivePath);
    assert.equal(sha(bytes), process.env.VIDA_RETAINED_PAIR_ARCHIVE_SHA);
    const intent: unknown = JSON.parse(read(root, `${base}/intent.json`).toString('utf8'));
    assert.ok(isFixtureRecord(intent) && isFixtureRecord(intent.binding) && Array.isArray(intent.binding.producers));

    const pair = intent.binding.producers.map((entry, index: number) => {
      assert.ok(isFixtureRecord(entry) && isStringValue(entry.request_id) && isStringValue(entry.transport_sha256));

      return {
        request_id: entry.request_id,
        artifact_id: String(index + 1),
        transport_sha256: index === 0 ? '0'.repeat(64) : entry.transport_sha256,
      };
    });

    const receipt = `${folder}/ci-sdk-intake.json`;
    assert.equal(existsSync(path.join(root, receipt)), false);
    await assert.rejects(
      releaseLocal.recordCISdkBeforeimage({
        root,
        operation,
        version: context.selection.version,
        sourceBinding: context.selection.source_binding,
        runId: '123',
        runAttempt: 1,
        pair,
        sdk: {
          archive_bytes: bytes,
          receipt_bytes: read(root, `${base}/sdk-receipt.json`),
          pack_metadata: await readBunPackMetadata({
            archive: archivePath,
            name: 'vida-agent',
            version: context.selection.version,
            filename: path.basename(archivePath),
          }),
        },
        expectedJournal: journal,
        expectedPending: pendingBytes,
        recheck: () => undefined,
      }),
      /Terminal SDK qualification beforeimage differs/,
    );
    assert.equal(existsSync(path.join(root, receipt)), false);
    assert.deepEqual(read(root, `${folder}/release.json`), journal);
    assert.deepEqual(read(root, '.agent/work/agent-local-release/pending.json'), pendingBytes);
  }, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === 'resume')
  test('retained terminal SDK resumes exact publication qualification', async () => {
    const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
    const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
    assert.ok(fixtureRoot && operation);
    const root = path.resolve(fixtureRoot);
    const folder = `.agent/work/agent-local-release/${operation}`;
    const base = `${folder}/publication-qualification/123-2`;
    const context = ciEvidence.readNativePairSelection(root, operation);
    assert.ok(context);
    assert.equal(sha(read(root, `${folder}/release.json`)), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
    assert.equal(sha(read(root, `${base}/intent.json`)), process.env.VIDA_RETAINED_PAIR_INTENT_SHA);
    assert.equal(sha(read(root, `${base}/before-journal.json`)), process.env.VIDA_RETAINED_PAIR_BEFORE_SHA);
    assert.equal(
      sha(read(root, `.tmp/releases/${operation}/vida-agent-${context.selection.version}.tgz`)),
      process.env.VIDA_RETAINED_PAIR_ARCHIVE_SHA,
    );
    assert.equal(existsSync(path.join(root, folder, 'ci-sdk-intake.json')), false);
    assert.equal(existsSync(path.join(root, folder, 'retarget')), false);
    assert.equal(existsSync(path.join(root, base, 'qualification.json')), false);
    await withPairProvider(
      { root, commit: context.selection.commit, pair: { linux: context.linux, windows: context.windows } },
      operation,
      context.selection.version,
      folder,
      '.agent/work/agent-local-release/pending.json',
      undefined,
      true,
    );
  }, 60000);

if (process.env.VIDA_RETAINED_PAIR_FIXTURE === '1')
  test('retained initialized terminal pack joins publication qualification', async () => {
    const fixtureRoot = process.env.VIDA_RETAINED_PAIR_ROOT;
    const operation = process.env.VIDA_RETAINED_PAIR_OPERATION;
    assert.ok(fixtureRoot && operation);
    const root = path.resolve(fixtureRoot);
    const folder = `.agent/work/agent-local-release/${operation}`;
    assert.equal(sha(read(root, `${folder}/release.json`)), process.env.VIDA_RETAINED_PAIR_JOURNAL_SHA);
    assert.equal(sha(read(root, `${folder}/native-pair.json`)), process.env.VIDA_RETAINED_PAIR_SELECTION_SHA);
    assert.equal(sha(read(root, `${folder}/tests.json`)), process.env.VIDA_RETAINED_PAIR_TESTS_SHA);
    assert.equal(
      sha(read(root, '.agent/work/agent-local-release/pending.json')),
      process.env.VIDA_RETAINED_PAIR_PENDING_SHA,
    );
    const state = releaseState(path.join(root, folder, 'release.json'));
    assert.equal(
      sha(read(root, `.tmp/releases/${operation}/vida-agent-${state.version}.tgz`)),
      process.env.VIDA_RETAINED_PAIR_ARCHIVE_SHA,
    );
    assert.equal(existsSync(path.join(root, folder, 'publication-qualification')), false);
    assert.equal(existsSync(path.join(root, folder, 'retarget')), false);
    const context = ciEvidence.readNativePairSelection(root, operation);
    assert.ok(context);
    const db = new Database(path.join(root, '.vida/work/workspace.v1.sqlite'), { readonly: true });

    try {
      const row = db
        .query<{ phase: string; owner_kind: string; revision: number; evidence_digest: string }, [string]>(
          'SELECT phase,owner_kind,revision,evidence_digest FROM agent_host_service_operation_custody WHERE operation_id=?',
        )
        .get(operation);

      assert.deepEqual(row, {
        phase: 'terminal',
        owner_kind: 'release-pack-worker',
        revision: 4,
        evidence_digest: process.env.VIDA_RETAINED_PAIR_CUSTODY_SHA,
      });
    } finally {
      db.close();
    }

    await withPairProvider(
      { root, commit: context.selection.commit, pair: { linux: context.linux, windows: context.windows } },
      operation,
      context.selection.version,
      folder,
      '.agent/work/agent-local-release/pending.json',
      undefined,
      true,
    );
  }, 60000);

export function readFixtureManifest(bytes: Buffer) {
  const manifest: unknown = JSON.parse(bytes.toString('utf8'));
  assert.ok(isFixtureRecord(manifest) && isStringValue(manifest.pin) && isStringValue(manifest.payloadId));
  const asset = manifest.asset;
  assert.ok(isFixtureRecord(asset) && isStringValue(asset.sha256) && isNumberValue(asset.bytes));

  return {
    ...manifest,
    pin: manifest.pin,
    payloadId: manifest.payloadId,
    asset: { ...asset, sha256: asset.sha256, bytes: asset.bytes },
  };
}

export async function withPairedQualifiedFixture(
  onReady?: (fixture: PairedQualifiedFixture) => Promise<void>,
): Promise<void> {
  const value = await sealedRetargetFixture(true);

  return withPairProvider(value, operation, version, folder, pending, onReady);
}

test('publication qualification refuses incompatible basis before Source and provider effects', async () => {
  const value = await sealedRetargetFixture(true);
  const journal = path.join(value.root, folder, 'release.json');
  const original = readFileSync(journal);
  const state = releaseState(journal);
  const protectedPaths = [pending, folder + '/native-pair.json'];
  const protectedBefore = protectedPaths.map((item) => read(value.root, item));
  let fetches = 0;
  const priorFetch = globalThis.fetch;
  globalThis.fetch = mockedFetch(priorFetch, async () => {
    fetches++;
    throw Error('unexpected provider');
  });
  const opened = spyOn(ciEvidence, 'openNativePairCommittedSource');

  try {
    for (const body of [
      {
        schema: 'VidaReleaseInstallBasis/v1',
        mode: 'ordinary',
        operation_id: operation,
        admission_sha256: 'a'.repeat(64),
        candidate_sha256: 'b'.repeat(64),
      },
      {
        schema: 'VidaReleaseInstallBasis/v1',
        mode: 'publication',
        operation_id: operation,
        intent_sha256: 'c'.repeat(64),
        formation_digest: 'd'.repeat(64),
      },
    ]) {
      const install_basis = { ...body, digest: sha(json(body)) };
      writeFileSync(journal, json({ ...state, install_basis }));
      const before = readFileSync(journal);
      await assert.rejects(
        releaseAssurance.qualifyApprovedGitHubPublication({
          root: value.root,
          operation,
          run_id: '123',
          run_attempt: 2,
          token: 'fixture',
        }),
        /Existing install basis cannot be rebound/,
      );
      assert.deepEqual(readFileSync(journal), before);
      assert.deepEqual(
        protectedPaths.map((item) => read(value.root, item)),
        protectedBefore,
      );
      assert.equal(existsSync(path.join(value.root, folder, 'publication-qualification')), false);
    }

    const body = {
      schema: 'VidaReleaseInstallBasis/v1',
      mode: 'publication',
      operation_id: operation,
      intent_sha256: 'c'.repeat(64),
      formation_digest: 'd'.repeat(64),
    };

    const intent = folder + '/publication-qualification/123-2/intent.json';
    write(value.root, intent, 'wrong retained intent');
    writeFileSync(journal, json({ ...state, install_basis: { ...body, digest: sha(json(body)) } }));
    const before = readFileSync(journal);
    await assert.rejects(
      releaseAssurance.qualifyApprovedGitHubPublication({
        root: value.root,
        operation,
        run_id: '123',
        run_attempt: 2,
        token: 'fixture',
      }),
      /Existing install basis cannot be rebound/,
    );
    assert.deepEqual(readFileSync(journal), before);
    assert.equal(read(value.root, intent).toString(), 'wrong retained intent');
    assert.deepEqual(
      protectedPaths.map((item) => read(value.root, item)),
      protectedBefore,
    );
    assert.equal(fetches, 0);
    assert.equal(opened.mock.calls.length, 0);
  } finally {
    opened.mockRestore();
    globalThis.fetch = priorFetch;
    writeFileSync(journal, original);
  }
});

async function withPairProvider(
  value: { root: string; commit: string; pair: { linux: CIDeliveryRequest; windows: CIDeliveryRequest } },
  operation: string,
  version: string,
  folder: string,
  pending: string,
  onReady?: (fixture: PairedQualifiedFixture) => Promise<void>,
  initialized = false,
  measureOpenings = false,
  transportProbe: 'swap' | 'candidate' | 'workflow-count' | 'workflow-drift' | 'run-drift' | null = null,
  formationGuardProbe: 'pending' | 'tests' | null = null,
): Promise<void> {
  const sourceRoot = path.resolve(import.meta.dir, '../../..');

  const readerEntry = createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve(
    '@openclaw/fs-safe/archive',
  );

  const reader: unknown = await import(readerEntry);
  assert.ok(isArchiveReader(reader));
  const { commit, pair } = value;
  const partialBase = `${folder}/publication-qualification/123-2`;

  const partialIntent: unknown =
    initialized && existsSync(path.join(value.root, partialBase, 'intent.json'))
      ? JSON.parse(read(value.root, `${partialBase}/intent.json`).toString('utf8'))
      : null;

  const boundProducers =
    isFixtureRecord(partialIntent) &&
    isFixtureRecord(partialIntent.binding) &&
    Array.isArray(partialIntent.binding.producers)
      ? partialIntent.binding.producers
      : null;

  async function retainedZip(zip: InstanceType<typeof JSZip>, digest: string, near: Date): Promise<Buffer> {
    const anchor = Math.floor(near.getTime() / 2000) * 2000;

    for (let offset = -20; offset <= 20; offset += 2) {
      for (const file of Object.values(zip.files)) file.date = new Date(anchor + offset * 1000);
      const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });

      if (sha(bytes) === digest) return bytes;
    }

    throw Error('Retained provider ZIP cannot be reconstructed from exact observed digest; preserve UNKNOWN.');
  }

  const sdkManifest = sdkCompatibilityManifest({ root: path.join(value.root, 'packages/agent') }).bytes;
  let sdk: Buffer;

  if (initialized)
    sdk = read(
      value.root,
      boundProducers ? `${partialBase}/sdk.tgz` : `.tmp/releases/${operation}/vida-agent-${version}.tgz`,
    );
  else {
    write(value.root, '.tmp/sdk-input/package.json', sdkManifest);
    write(value.root, '.tmp/sdk-input/dist/src/index.js', 'export const sdk = true;\n');
    write(value.root, '.tmp/sdk-input/dist/src/trusted-host.js', 'export const host = true;\n');

    const packed = spawnSync(process.execPath, ['pm', 'pack', '--ignore-scripts', '--filename', 'package.tgz'], {
      cwd: path.join(value.root, '.tmp/sdk-input'),
      encoding: 'utf8',
      timeout: 3000,
      windowsHide: true,
    });

    if (isUnknownSynchronousChild(packed)) outcomeUnknown = true;
    assert.equal(packed.status, 0, packed.stderr);
    sdk = read(value.root, '.tmp/sdk-input/package.tgz');
  }

  const members = new Map<string, Buffer>();
  const transports = new Map<string, Buffer>();
  const artifacts = new Map<string, Record<string, CanonicalJsonValue>>();
  const producers = [];
  const proofCandidates = [];
  const sharedInputs = boundProducers ? undefined : captureTargetFixtureInputs(value.root);

  for (const [index, target] of (['bun-linux-x64', 'bun-windows-x64'] as const).entries()) {
    const request = target === 'bun-linux-x64' ? pair.linux : pair.windows;

    const item = boundProducers
      ? { candidatePath: `.tmp/${target}.json`, bytes: read(value.root, `.tmp/${target}/vida-agent-${version}.tgz`) }
      : await targetCandidateFixture(
          value.root,
          target,
          target,
          operation,
          version,
          sharedInputs,
          request.source_binding,
        );

    const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
    assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));

    const manifest =
      'manifestBytes' in item
        ? item.manifestBytes
        : await reader.readArchiveEntry(
            path.join(value.root, descriptor.archive),
            'package/dist/standalone/manifest.json',
            { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
          );

    const manifestValue = candidateManifest(JSON.parse(manifest.toString()));

    const asset =
      'asset' in item
        ? item.asset
        : await reader.readArchiveEntry(
            path.join(value.root, descriptor.archive),
            'package/dist/standalone/' + manifestValue.asset.file,
            { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
          );

    const candidate: CIDeliveryCandidate = {
      operation_id: operation,
      version,
      source_binding: request.source_binding,
      pack_metadata: packMetadata(descriptor.pack_metadata),
      archive_sha256: sha(item.bytes),
      manifest_sha256: sha(manifest),
      manifest: manifestValue,
    };

    const native = {
      schema: 'VidaCIPhaseResult/v2',
      request_id: request.request_id,
      run_id: '123',
      run_attempt: 1,
      source_binding: request.source_binding,
      archive_sha256: candidate.archive_sha256,
      phase: 'native-build',
      status: 'passed',
      dependency_cache: initialized
        ? { ...dependencyCacheFixture(), key: `vida-bun-install-v1-lock-bun-${manifestValue.pin}-${'a'.repeat(64)}` }
        : dependencyCacheFixture(),
    };

    const zip = new JSZip()
      .file('candidate.json', json(candidate))
      .file('manifest.json', manifest)
      .file(manifestValue.asset.file, asset)
      .file(candidate.pack_metadata[0]!.filename, item.bytes)
      .file('native-build.result.json', json(native));

    if (index === 0)
      zip.file('sdk-package.tgz', sdk).file(
        'sdk-package.receipt.json',
        json({
          schema: 'VidaCISdkPack/v1',
          operation_id: operation,
          version,
          source_commit: commit,
          source_binding: request.source_binding,
          request_id: request.request_id,
          run_id: '123',
          run_attempt: 1,
          archive_sha256: sha(sdk),
          archive_size: sdk.length,
          manifest_sha256: sha(sdkManifest),
        }),
      );
    else zip.file('install-windows.ps1', read(value.root, 'packages/agent/tooling/install-windows.ps1'));
    const savedProducer: unknown = boundProducers?.[index];

    if (boundProducers) assert.ok(isFixtureRecord(savedProducer) && isStringValue(savedProducer.transport_sha256));

    const transport =
      boundProducers && isFixtureRecord(savedProducer) && isStringValue(savedProducer.transport_sha256)
        ? await retainedZip(
            zip,
            savedProducer.transport_sha256,
            lstatSync(path.join(value.root, `.tmp/${target}/vida-agent-${version}.tgz`)).mtime,
          )
        : await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });

    const id = String(index + 1);
    transports.set(id, transport);
    artifacts.set(id, {
      id: Number(id),
      name: ciEvidence.nativeBuildArtifactName(request.request_id, '123', 1),
      expired: false,
      created_at: '2026-10-04T09:00:30Z',
      digest: 'sha256:' + sha(transport),
      workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
    });
    producers.push({ request, run_id: '123', run_attempt: 1, artifact_id: id });
    proofCandidates.push({
      target,
      request_id: request.request_id,
      archive_sha256: candidate.archive_sha256,
      manifest_sha256: candidate.manifest_sha256,
      payload_id: manifestValue.payloadId,
      payload_bytes: manifestValue.asset.bytes,
      payload_sha256: manifestValue.asset.sha256,
      executable: { file: manifestValue.asset.file, bytes: asset.length, sha256: sha(asset) },
    });
    members.set(manifestValue.asset.file, asset);
    members.set(`vida-agent-${target}.manifest.json`, manifest);
    members.set(
      index === 0 ? 'install.sh' : 'install-windows.ps1',
      read(value.root, index === 0 ? 'install/install.sh' : 'packages/agent/tooling/install-windows.ps1'),
    );
    members.set(
      index === 0 ? 'SHA256SUMS-linux-x64' : 'SHA256SUMS-windows-x64',
      Buffer.from(`${sha(manifest)}  vida-agent-${target}.manifest.json\n${sha(asset)}  ${manifestValue.asset.file}\n`),
    );
  }

  members.set(
    'publication-provenance.json',
    Buffer.from(
      json({
        schema: 'VidaGitHubProducerProof/v1',
        source_commit: commit,
        version,
        source_binding: pair.linux.source_binding,
        producers,
        candidates: proofCandidates,
      }) + '\n',
    ),
  );

  if (!initialized) {
    mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
    symlinkSync(
      path.join(sourceRoot, 'packages/agent/node_modules/@openclaw'),
      path.join(value.root, 'packages/agent/node_modules/@openclaw'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
  }

  const sourceWorkflow = read(value.root, '.github/workflows/agent-native-delivery.yml');

  const baseRun = {
    id: 123,
    head_sha: commit,
    workflow_id: 374583166,
    path: '.github/workflows/agent-native-delivery.yml',
    event: 'workflow_dispatch',
    status: 'completed',
    repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
    head_repository: { id: 1340911900 },
  };

  const step = (name: string, number: number, start: string, end: string) => ({
    name,
    number,
    status: 'completed',
    conclusion: 'success',
    started_at: `2026-10-04T${start}Z`,
    completed_at: `2026-10-04T${end}Z`,
  });

  const nativeJobs = ['linux', 'windows'].map((platform, index) => ({
    id: index + 10,
    name: `native-${platform}-x64`,
    run_id: 123,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-04T09:00:00Z',
    completed_at: '2026-10-04T09:01:00Z',
    steps: [step('native-build', 1, '09:00:05', '09:00:20')],
  }));

  const quality = {
    id: 9,
    name: 'release-assurance',
    run_id: 123,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-04T08:58:00Z',
    completed_at: '2026-10-04T08:59:00Z',
    steps: [step('release-assurance', 1, '08:58:05', '08:58:50')],
  };

  const publisherJob = {
    id: 30,
    name: 'publish-public-release',
    run_id: 123,
    run_attempt: 2,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-04T09:02:00Z',
    completed_at: '2026-10-04T09:03:00Z',
    steps: [
      step('publish-release', 1, '09:02:05', '09:02:15'),
      step('upload-publication-receipt', 2, '09:02:20', '09:02:40'),
    ],
  };

  const retainedInputs = ['packages/agent/lib.js'];

  if (!initialized) {
    const retainedTests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = `.tmp/pair-${lane}-fixture.json`;
      write(value.root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

      return {
        lane,
        path: file,
        inputs: retainedInputs,
        sha256: sha(read(value.root, file)),
        input_binding: testInputBinding(value.root, retainedInputs),
      };
    });

    write(value.root, folder + '/tests.json', { operation_id: operation, version, tests: retainedTests });
  }

  const before = [pending, folder + '/release.json', folder + '/native-pair.json'].map((name) =>
    read(value.root, name),
  );

  const priorFetch = globalThis.fetch;

  try {
    const variants = transportProbe
      ? ([
          transportProbe === 'swap'
            ? 'transport-swap'
            : transportProbe === 'candidate'
              ? 'candidate-drift'
              : transportProbe,
        ] as const)
      : onReady || initialized
        ? (['qualification'] as const)
        : (['valid', 'wrong-producer', 'wrong-manifest', 'wrong-target', 'cas-drift', 'qualification'] as const);

    for (const variant of variants) {
      const currentTransports = new Map(transports);
      const currentArtifacts = new Map(artifacts);

      if (variant === 'candidate-drift') {
        const altered = await JSZip.loadAsync(transports.get('1')!);
        const candidateEntry = altered.file('candidate.json');
        assert.ok(candidateEntry);
        const originalCandidate: unknown = JSON.parse(await candidateEntry.async('string'));
        assert.ok(isFixtureRecord(originalCandidate));
        altered.file('candidate.json', json({ ...originalCandidate, operation_id: 'local-foreign' }));
        const bytes = await altered.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
        currentTransports.set('1', bytes);
        currentArtifacts.set('1', { ...artifacts.get('1'), digest: 'sha256:' + sha(bytes) });
      }

      const assets = new Map(members);

      if (variant === 'wrong-manifest')
        assets.set('vida-agent-bun-windows-x64.manifest.json', Buffer.from('different manifest'));

      const selectedProducers = producers.map((producer, index) => {
        if (index !== 0) return producer;

        if (variant === 'wrong-producer') return { ...producer, artifact_id: '3' };

        if (variant === 'wrong-target') {
          const { request_id: _ignored, ...body } = producer.request;
          const wrong = { ...body, target: 'bun-windows-x64' };

          return { ...producer, request: { ...wrong, request_id: sha(json(wrong)) } };
        }

        return producer;
      });

      const claim = {
        schema: 'VidaGitHubPublication/v1',
        operation_id: operation,
        version,
        source_commit: commit,
        source_binding: pair.linux.source_binding,
        producers: selectedProducers,
        assets: [...assets]
          .map(([file, bytes]) => ({ file, bytes: bytes.length, sha256: sha(bytes) }))
          .sort((x, y) => x.file.localeCompare(y.file)),
      };

      const claimDigest = sha(json(claim));

      const receipt = {
        schema: 'VidaGitHubPublicationReceipt/v1',
        tag: `v${version}`,
        release_id: 77,
        url: `https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v${version}`,
        claim_sha256: claimDigest,
        status: 'published',
      };

      const publicationZip = new JSZip().file('receipt.json', JSON.stringify(receipt) + '\n');

      const publisher: unknown = boundProducers
        ? JSON.parse(read(value.root, `${partialBase}/publisher.json`).toString('utf8'))
        : null;

      if (boundProducers)
        assert.ok(
          isFixtureRecord(publisher) && isFixtureRecord(publisher.artifact) && isStringValue(publisher.artifact.digest),
        );

      const receiptZip =
        boundProducers &&
        isFixtureRecord(publisher) &&
        isFixtureRecord(publisher.artifact) &&
        isStringValue(publisher.artifact.digest)
          ? await retainedZip(
              publicationZip,
              publisher.artifact.digest.replace(/^sha256:/, ''),
              lstatSync(path.join(value.root, partialBase, 'intent.json')).mtime,
            )
          : await publicationZip.generateAsync({ type: 'nodebuffer' });

      const receiptArtifact = {
        id: 99,
        name: 'vida-publication-123-2',
        expired: false,
        created_at: '2026-10-04T09:02:30Z',
        digest: 'sha256:' + sha(receiptZip),
        workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
      };

      const remoteAssets = [...assets].map(([name, bytes], index) => ({
        id: 100 + index,
        name,
        size: bytes.length,
        state: 'uploaded',
      }));

      const release = {
        id: 77,
        tag_name: `v${version}`,
        target_commitish: commit,
        name: `VIDA Agent v${version}`,
        body: `VIDA-CI-PUBLICATION/v1\n${claimDigest}\n`,
        draft: false,
        prerelease: false,
      };

      const tagSha = 'c'.repeat(40),
        tagMessage = 'VIDA-CI-PUBLICATION/v1\n' + json(claim);

      const counts = {
        workflow: 0,
        publisherRun: 0,
        producerRun: 0,
        publisherJobs: 0,
        producerJobs: 0,
        publisherArtifact: 0,
        producerArtifacts: 0,
        producerRedirects: 0,
        producerStorage: 0,
      };

      globalThis.fetch = mockedFetch(priorFetch, async (input, init) => {
        const url = fetchURL(input);

        if (url.startsWith('https://productionresults.blob.core.windows.net/')) {
          assert.equal(new Headers(init?.headers).has('Authorization'), false);
          const id = url.split('/').at(-1)!;

          if (id !== '99') counts.producerStorage++;

          return new Response(id === '99' ? receiptZip : currentTransports.get(id === '3' ? '2' : id));
        }

        const base = 'https://api.github.com/repos/pomazanbohdan/vida-stack-lite';
        assert.ok(url.startsWith(base));
        const suffix = url.slice(base.length);

        if (suffix === '/actions/runs/123/attempts/2') {
          counts.publisherRun++;

          if (variant === 'cas-drift')
            write(value.root, pending, {
              schema: 'VidaLocalReleaseState/v1',
              operation_id: operation,
              version: '0.1.99',
              status: 'awaiting_assurance',
            });

          return Response.json({ ...baseRun, run_attempt: 2, conclusion: 'success' });
        }

        if (suffix === '/actions/runs/123/attempts/1') {
          counts.producerRun++;

          const producerRunResponse = { ...baseRun, run_attempt: 1, conclusion: 'failure' };

          if (variant === 'run-drift' && counts.producerRun === 2)
            Object.assign(producerRunResponse, { head_sha: 'e'.repeat(40) });

          return Response.json(producerRunResponse);
        }

        if (suffix.includes('/contents/')) {
          counts.workflow++;
          assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture');

          return Response.json({
            encoding: 'base64',
            content: (variant === 'workflow-drift' && counts.workflow === 2
              ? Buffer.from('foreign workflow')
              : sourceWorkflow
            ).toString('base64'),
          });
        }

        if (suffix === '/actions/runs/123/attempts/2/jobs?per_page=100') {
          counts.publisherJobs++;

          return Response.json({ total_count: 1, jobs: [publisherJob] });
        }

        if (suffix === '/actions/runs/123/attempts/1/jobs?per_page=100') {
          counts.producerJobs++;

          return Response.json({ total_count: 3, jobs: [quality, ...nativeJobs] });
        }

        if (suffix === '/actions/runs/123/artifacts?per_page=100')
          return Response.json({ total_count: 1, artifacts: [receiptArtifact] });

        if (suffix === '/actions/artifacts/99') {
          counts.publisherArtifact++;

          return Response.json(receiptArtifact);
        }

        if (suffix === '/actions/artifacts/1' || suffix === '/actions/artifacts/2') {
          counts.producerArtifacts++;

          return Response.json(currentArtifacts.get(suffix.split('/').at(-1)!));
        }

        if (suffix === '/actions/artifacts/3') return Response.json({ ...artifacts.get('2'), id: 3 });

        if (/^\/actions\/artifacts\/\d+\/zip$/.test(suffix)) {
          if (!suffix.includes('/99/')) counts.producerRedirects++;

          return new Response(null, {
            status: 302,
            headers: { location: 'https://productionresults.blob.core.windows.net/' + suffix.split('/')[3] },
          });
        }

        if (suffix === `/git/ref/tags/v${version}`)
          return Response.json({ ref: `refs/tags/v${version}`, object: { type: 'tag', sha: tagSha } });

        if (suffix === `/git/tags/${tagSha}`)
          return Response.json({ tag: `v${version}`, message: tagMessage, object: { type: 'commit', sha: commit } });

        if (suffix === '/releases?per_page=100') return Response.json([release]);

        if (suffix === '/releases/77/assets?per_page=100') return Response.json(remoteAssets);
        const asset = /^\/releases\/assets\/(\d+)$/.exec(suffix);

        if (asset) return new Response(assets.get(remoteAssets.find((item) => item.id === Number(asset[1]))!.name));
        throw Error('unexpected fixture provider request: ' + suffix);
      });

      const input = {
        root: value.root,
        operation,
        version,
        source_commit: commit,
        run_id: '123',
        run_attempt: 2,
        linux: { request_id: pair.linux.request_id, artifact_id: '1', transport_path: 'unused' },
        windows: { request_id: pair.windows.request_id, artifact_id: '2', transport_path: 'unused' },
        token: 'fixture',
      };

      if (variant === 'workflow-count') {
        for (let invocation = 1; invocation <= 2; invocation++) {
          const observed = await releaseAssurance.observeApprovedGitHubPublication(input);
          assert.equal(observed.producers.length, 2);
          assert.deepEqual(counts, {
            workflow: 2 * invocation,
            publisherRun: invocation,
            producerRun: 2 * invocation,
            publisherJobs: invocation,
            producerJobs: 2 * invocation,
            publisherArtifact: invocation,
            producerArtifacts: 2 * invocation,
            producerRedirects: 2 * invocation,
            producerStorage: 2 * invocation,
          });
        }

        console.error('WORKFLOW_GETS per_observation publisher=1 producers=1 independent_observations=2');
      } else if (variant === 'workflow-drift' || variant === 'run-drift') {
        await assert.rejects(releaseAssurance.observeApprovedGitHubPublication(input), (error: unknown) => {
          assert.ok(error instanceof AggregateError);

          const expected =
            variant === 'workflow-drift' ? 'workflow definition differs' : 'selected download run differs';

          assert.ok(error.errors.some((item) => item instanceof Error && item.message.includes(expected)));

          return true;
        });
        assert.equal(counts.producerArtifacts, variant === 'workflow-drift' ? 0 : 1);
        assert.equal(counts.producerRedirects, variant === 'workflow-drift' ? 0 : 1);
      } else if (variant === 'candidate-drift') {
        await assert.rejects(releaseAssurance.observeApprovedGitHubPublication(input), (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          const messages = error.errors.map((item) => (item instanceof Error ? item.message : String(item)));
          assert.ok(
            messages.some((message: string) => message.includes('candidate, manifest, archive or request differs')),
            messages.join('; '),
          );

          return true;
        });
      } else if (variant === 'transport-swap') {
        const original = nodeFs.readFileSync;
        let changed = false;
        let swapped: Buffer | undefined;

        // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
        const readSpy = spyOn(nodeFs, 'readFileSync').mockImplementation(((
          ...args: Parameters<typeof nodeFs.readFileSync>
        ) => {
          const bytes = original(...args);
          const file = String(args[0]);

          if (!changed && file.includes('vida-release-producer-pair-') && file.endsWith('.zip')) {
            assert.ok(Buffer.isBuffer(bytes));
            swapped = Buffer.concat([bytes, Buffer.from([0])]);
            writeFileSync(file, swapped);
            changed = true;
          }

          return bytes;
        }) as typeof nodeFs.readFileSync);

        try {
          await assert.rejects(releaseAssurance.observeApprovedGitHubPublication(input), (error: unknown) => {
            assert.ok(error instanceof AggregateError);
            assert.ok(
              error.errors.some(
                (item) =>
                  item instanceof Error &&
                  item.message.includes('producer transport digest differs from provider artifact'),
              ),
            );

            return true;
          });
          assert.ok(changed && swapped);
          const originalNames = Object.keys((await JSZip.loadAsync(transports.get('1')!)).files).sort();
          assert.deepEqual(Object.keys((await JSZip.loadAsync(swapped)).files).sort(), originalNames);
          assert.equal(existsSync(path.join(value.root, folder, 'publication-qualification')), false);
        } finally {
          readSpy.mockRestore();
        }
      } else if (variant === 'valid') {
        const originalOpen = ciEvidence.openNativePairCommittedSource;
        let observedSource: string | undefined;

        const opened = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...args) => {
          const source = originalOpen(...args);
          observedSource = source.sourceRoot;

          return source;
        });

        const provider = globalThis.fetch;
        let tampered = false;
        globalThis.fetch = mockedFetch(provider, async (request, options) => {
          if (!tampered) {
            assert.ok(observedSource);
            writeFileSync(path.join(observedSource, 'install/install.sh'), 'changed installer');
            tampered = true;
          }

          return provider(request, options);
        });

        try {
          await assert.rejects(
            releaseAssurance.observeApprovedGitHubPublication(input),
            /Committed producer Source changed/,
          );
          assert.ok(tampered);
          assert.ok(observedSource && !existsSync(observedSource), 'observer Source custody must close after refusal');
          assert.equal(existsSync(path.join(value.root, folder, 'publication-qualification')), false);
        } finally {
          globalThis.fetch = provider;
          opened.mockRestore();
        }

        const originalRead = nodeFs.readFileSync;
        const reads = new Map<string, number>();

        // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
        const readSpy = spyOn(nodeFs, 'readFileSync').mockImplementation(((
          ...args: Parameters<typeof nodeFs.readFileSync>
        ) => {
          const file = String(args[0]);

          if (file.includes('vida-release-producer-pair-') && file.endsWith('.zip'))
            reads.set(file, (reads.get(file) ?? 0) + 1);

          return originalRead(...args);
        }) as typeof nodeFs.readFileSync);

        let result: Awaited<ReturnType<typeof releaseAssurance.observeApprovedGitHubPublication>>;

        try {
          result = await releaseAssurance.observeApprovedGitHubPublication(input);
        } finally {
          readSpy.mockRestore();
        }

        assert.deepEqual(
          [...reads.values()].sort((left, right) => left - right),
          [3, 3],
        );
        console.error('PRODUCER_ZIP_READS each=3 downloader=1 reader=2');
        assert.equal(result.producers.length, 2);
        assert.deepEqual(
          result.producers.map((item) => item.provider.run.conclusion),
          ['failure', 'failure'],
        );
        assert.deepEqual(
          result.producers.map((item) => item.provider.run.run_attempt),
          [1, 1],
        );
        assert.equal(result.publisher.run_attempt, 2);
      } else if (variant === 'qualification') {
        const oldToken = process.env.GITHUB_TOKEN;
        process.env.GITHUB_TOKEN = 'fixture';

        try {
          const args = ['--qualify-published-pair', operation, '123', '2'];
          const base = folder + '/publication-qualification/123-2';

          if (formationGuardProbe) {
            const originalRead = nodeFs.readFileSync;
            const pendingBytes = read(value.root, pending);
            const evidencePath = path.join(value.root, '.tmp/pair-retained-behavior-fixture.json');
            const evidenceBytes = readFileSync(evidencePath);
            let injected = false;

            // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
            const witness = spyOn(nodeFs, 'readFileSync').mockImplementation(((
              ...readArgs: Parameters<typeof nodeFs.readFileSync>
            ) => {
              if (
                !injected &&
                String(readArgs[0]).includes('pair-retained-behavior-fixture.json') &&
                new Error().stack?.includes('recheckLocalReleaseTests')
              ) {
                injected = true;

                if (formationGuardProbe === 'tests') writeFileSync(evidencePath, 'changed test evidence');
                else writeFileSync(path.join(value.root, pending), Buffer.concat([pendingBytes, Buffer.from(' ')]));
              }

              return originalRead(...readArgs);
            }) as typeof nodeFs.readFileSync);

            try {
              await assert.rejects(
                releaseLocal.main(args, value.root),
                formationGuardProbe === 'tests'
                  ? /Local test evidence changed during CI observation/
                  : /Qualification Source or pending changed/,
              );
              assert.ok(injected);
              assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
              assert.equal(existsSync(path.join(value.root, base, 'qualification.json')), false);

              for (const request of [pair.linux, pair.windows])
                assert.equal(existsSync(path.join(value.root, folder, 'ci', request.request_id, 'result.json')), false);
            } finally {
              witness.mockRestore();
              writeFileSync(path.join(value.root, pending), pendingBytes);
              writeFileSync(evidencePath, evidenceBytes);
            }

            return;
          }

          if (!onReady && !initialized) {
            const originalOpen = ciEvidence.openNativePairCommittedSource;
            const originalFormation = ciEvidence.createTargetFormation;
            let observedSource: string | undefined;

            const opened = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...openArgs) => {
              const source = originalOpen(...openArgs);
              observedSource = source.sourceRoot;

              return source;
            });

            const formation = spyOn(ciEvidence, 'createTargetFormation').mockImplementation((...formationArgs) => {
              const result = originalFormation(...formationArgs);
              assert.ok(observedSource);
              writeFileSync(path.join(observedSource, 'install/install.sh'), 'changed after observation');

              return result;
            });

            try {
              await assert.rejects(releaseLocal.main(args, value.root), /Qualification Source or pending changed/);
              assert.ok(
                observedSource && !existsSync(observedSource),
                'qualification Source custody must close after refusal',
              );
              assert.equal(existsSync(path.join(value.root, base)), false);
              assert.deepEqual(
                [pending, folder + '/release.json', folder + '/native-pair.json'].map((name) => read(value.root, name)),
                before,
              );
            } finally {
              formation.mockRestore();
              opened.mockRestore();
            }

            const receiptFile = path.join(value.root, base + '/receipt.json');
            const original = nodeFs.openSync;
            let interrupted = 0;

            const fault = spyOn(nodeFs, 'openSync').mockImplementation(
              (...openArgs: Parameters<typeof nodeFs.openSync>) => {
                if (String(openArgs[0]) === receiptFile && openArgs[1] === 'wx') {
                  interrupted++;
                  throw Error('fixture interruption after install basis');
                }

                return original(...openArgs);
              },
            );

            try {
              await assert.rejects(releaseLocal.main(args, value.root), /fixture interruption after install basis/);
              assert.equal(interrupted, 1);
              assert.equal(
                releaseState(path.join(value.root, folder, 'release.json')).install_basis?.mode,
                'publication',
              );
              assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
            } finally {
              fault.mockRestore();
            }
          }

          const originalOpen = ciEvidence.openNativePairCommittedSource;
          let qualificationOpens = 0;

          const opened = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...openArgs) => {
            if (new Error().stack?.includes('openNativePairSelection')) qualificationOpens++;

            return originalOpen(...openArgs);
          });

          let result: Awaited<ReturnType<typeof releaseLocal.main>>;

          try {
            if (measureOpenings) {
              await releaseAssurance.observeApprovedGitHubPublication(input);
              assert.equal(qualificationOpens, 1, 'standalone observer must open one sealed Source scope');
            }

            result = await releaseLocal.main(args, value.root);
            assert.equal(qualificationOpens, measureOpenings ? 2 : 1, 'qualification must use one sealed Source scope');

            if (measureOpenings) console.error('SOURCE_SCOPE_OPENINGS standalone_plus_qualifier=2 qualifier=1');
          } finally {
            opened.mockRestore();
          }

          if (initialized) return;
          const marker = read(value.root, base + '/qualification.json');
          assert.deepEqual(JSON.parse(marker.toString()), result);
          const installBinding = releaseLocal.verifyPairedNativeInstallBinding(value.root, operation);
          assert.ok(installBinding && installBinding.mode === 'publication');
          assert.equal(installBinding.target, process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64');
          assert.equal(installBinding.run_id, '123');
          assert.equal(installBinding.run_attempt, 1);
          assert.deepEqual(await verifyLocalReleaseAssurance({ root: value.root, operation, version }), {
            source_binding: pair.linux.source_binding,
          });

          if (!onReady) {
            assert.deepEqual(await releaseLocal.main(args, value.root), result);
            rmSync(path.join(value.root, base + '/qualification.json'));
            assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation));
            const journalBefore = read(value.root, folder + '/release.json');
            let installEffects = 0;
            await assert.rejects(
              executeRelease({
                root: value.root,
                operation,
                qualify: async () => {
                  installEffects++;

                  return { source_binding: pair.linux.source_binding };
                },
                command: async () => {
                  installEffects++;

                  return '';
                },
              }),
            );
            assert.equal(installEffects, 0);
            assert.deepEqual(read(value.root, folder + '/release.json'), journalBefore);
            const receiptBefore = read(value.root, base + '/receipt.json');
            write(value.root, base + '/receipt.json', 'conflicting receipt');
            await assert.rejects(releaseLocal.main(args, value.root), /completed retarget retained receipt differs/);
            assert.equal(existsSync(path.join(value.root, base + '/qualification.json')), false);
            assert.equal(read(value.root, base + '/receipt.json').toString(), 'conflicting receipt');
            write(value.root, base + '/receipt.json', receiptBefore);
            const markerFile = path.join(value.root, base + '/qualification.json');
            const originalOpen = nodeFs.openSync;
            let injected = 0;

            const fault = spyOn(nodeFs, 'openSync').mockImplementation(
              (...openArgs: Parameters<typeof nodeFs.openSync>) => {
                if (String(openArgs[0]) === markerFile && openArgs[1] === 'wx') {
                  injected++;
                  throw Error('fixture interruption before marker creation');
                }

                return originalOpen(...openArgs);
              },
            );

            try {
              await assert.rejects(releaseLocal.main(args, value.root), /fixture interruption before marker creation/);
              assert.equal(injected, 1);
              assert.equal(existsSync(markerFile), false);
            } finally {
              fault.mockRestore();
            }

            assert.deepEqual(await releaseLocal.main(args, value.root), result);
            assert.deepEqual(read(value.root, base + '/qualification.json'), marker);
            assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(value.root, operation), installBinding);
            write(value.root, base + '/receipt.json', 'conflicting receipt');
            assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation));
            await assert.rejects(releaseLocal.main(args, value.root));
            assert.deepEqual(read(value.root, base + '/qualification.json'), marker);
            write(value.root, base + '/receipt.json', receiptBefore);
          }

          const target = installBinding.target;
          const manifestFile = `vida-agent-${target}.manifest.json`;
          const executableFile = `vida-agent-${target}${process.platform === 'win32' ? '.exe' : ''}`;
          const nativeManifestBytes = members.get(manifestFile);
          const nativeExecutableBytes = members.get(executableFile);
          assert.ok(nativeManifestBytes && nativeExecutableBytes);
          assert.equal(existsSync(path.join(value.root, 'packages/agent/dist/standalone/manifest.json')), false);
          assert.equal(existsSync(path.join(value.root, 'packages/agent/dist/standalone', executableFile)), false);
          const dataHome = path.join(value.root, '.tmp/synthetic-user');
          mkdirSync(dataHome, { recursive: true });
          const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: dataHome, XDG_DATA_HOME: dataHome };
          const locations = releaseLocal.nativeInstallationPaths({ version, operation, target, env });
          env.PATH = locations.prefix + path.delimiter + (process.env.PATH ?? '');

          const command: typeof runCommand = async (_command, callArgs, options) => {
            const label = path.basename(options?.log ?? '');

            if (label === 'native-version.json') return JSON.stringify({ name: 'vida-agent', version });

            if (label === 'native-instructions.json')
              return JSON.stringify({
                version,
                path: path.join(locations.installed_root, 'instructions/development-lifecycle.md'),
              });

            if (label === 'native-check.json')
              return JSON.stringify({ status: 'prerequisites_valid', bun_pin: '1.4.2', runtime: 'embedded' });

            if (label === 'native-path-observe.json' || label === 'native-path-verify.json') return locations.prefix;

            if (label === 'native-machine-path-observe.json') return '';
            throw Error('unexpected synthetic installer command: ' + JSON.stringify(callArgs));
          };

          const installed = await executeRelease({
            root: value.root,
            operation,
            qualify: verifyLocalReleaseAssurance,
            command,
            env,
            npmCli: path.join(sourceRoot, 'packages/agent/package.json'),
          });

          assert.equal(installed.status, 'successful');
          assert.equal(installed.path_command, locations.path_command);
          assert.deepEqual(readFileSync(locations.path_command), nativeExecutableBytes);
          assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(value.root, operation), installBinding);
          const installedManifest = path.join(locations.installed_root, 'package.json');
          const installedManifestBefore = readFileSync(installedManifest);

          try {
            writeFileSync(installedManifest, Buffer.concat([installedManifestBefore, Buffer.from(' ')]));
            assert.throws(
              () => releaseLocal.verifyInstalledReleaseReceipt(value.root, installed),
              /release tree differs/,
            );
            const successfulFile = path.join(value.root, successful);
            const heldSuccessful = path.join(value.root, '.tmp/held-successful-release.json');
            const journalBeforeRecovery = read(value.root, folder + '/release.json');
            renameSync(successfulFile, heldSuccessful);

            try {
              await assert.rejects(
                releaseLocal.prepareRelease(value.root),
                /Completed publication must be reconciled against installed bytes/,
              );
              assert.equal(existsSync(successfulFile), false);
              assert.deepEqual(read(value.root, folder + '/release.json'), journalBeforeRecovery);
            } finally {
              renameSync(heldSuccessful, successfulFile);
            }
          } finally {
            writeFileSync(installedManifest, installedManifestBefore);
          }

          const extraDirectory = path.join(locations.installed_root, 'unexpected-directory');
          mkdirSync(extraDirectory);

          try {
            assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(value.root, installed), /unknown directory/);
          } finally {
            rmdirSync(extraDirectory);
          }

          const extraLink = path.join(locations.installed_root, 'unexpected-linked-directory');
          symlinkSync(path.join(value.root, '.tmp'), extraLink, process.platform === 'win32' ? 'junction' : 'dir');

          try {
            assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(value.root, installed), /linked entry/);
          } finally {
            nodeFs.unlinkSync(extraLink);
          }

          const heldManifest = path.join(value.root, '.tmp/held-installed-manifest');
          renameSync(installedManifest, heldManifest);

          try {
            assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(value.root, installed));
          } finally {
            renameSync(heldManifest, installedManifest);
          }

          const retainedMarker = path.join(value.root, base, 'qualification.json');
          const markerBytes = readFileSync(retainedMarker);

          try {
            writeFileSync(retainedMarker, 'changed qualification');
            assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(value.root, installed));
          } finally {
            writeFileSync(retainedMarker, markerBytes);
          }

          releaseLocal.verifyInstalledReleaseReceipt(value.root, installed);
          const formationFile = path.join(value.root, '.agent/work/agent-local-release/formed.json');
          const formationBefore = readFileSync(formationFile);
          const journalBeforeFormationDrift = read(value.root, folder + '/release.json');
          writeFileSync(
            formationFile,
            json({ ...JSON.parse(formationBefore.toString('utf8')), digest: 'e'.repeat(64) }),
          );

          try {
            let calls = 0;
            await assert.rejects(
              executeRelease({
                root: value.root,
                operation,
                qualify: verifyLocalReleaseAssurance,
                command: async () => {
                  calls++;
                  throw Error('unexpected install');
                },
                env,
              }),
            );
            assert.equal(calls, 0);
            assert.deepEqual(read(value.root, folder + '/release.json'), journalBeforeFormationDrift);
            assert.deepEqual(readFileSync(locations.path_command), nativeExecutableBytes);
          } finally {
            writeFileSync(formationFile, formationBefore);
          }

          const qualificationDir = path.join(value.root, folder, 'publication-qualification');
          const heldQualificationDir = path.join(value.root, '.tmp/held-publication-qualification');
          renameSync(qualificationDir, heldQualificationDir);

          try {
            assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation));
            const plan = path.join(value.root, folder, 'retarget/plan.json');
            const heldPlan = path.join(value.root, '.tmp/held-qualification-retarget-plan.json');
            renameSync(plan, heldPlan);

            try {
              assert.throws(
                () => releaseLocal.verifyPairedNativeInstallBinding(value.root, operation),
                /Retarget attribution missing/,
              );
            } finally {
              renameSync(heldPlan, plan);
            }
          } finally {
            renameSync(heldQualificationDir, qualificationDir);
          }

          const retargetDir = path.join(value.root, folder, 'retarget');
          const heldRetargetDir = path.join(value.root, '.tmp/held-publication-retarget');
          const journalBeforeLoss = read(value.root, folder + '/release.json');
          const executableBeforeLoss = readFileSync(locations.path_command);
          renameSync(qualificationDir, heldQualificationDir);
          renameSync(retargetDir, heldRetargetDir);

          try {
            let calls = 0;
            await assert.rejects(
              executeRelease({
                root: value.root,
                operation,
                qualify: verifyLocalReleaseAssurance,
                command: async () => {
                  calls++;
                  throw Error('unexpected install');
                },
                env,
              }),
              /Qualified installation custody missing/,
            );
            assert.equal(calls, 0);
            assert.deepEqual(read(value.root, folder + '/release.json'), journalBeforeLoss);
            assert.deepEqual(readFileSync(locations.path_command), executableBeforeLoss);

            const { install_basis: _lostBasis, ...unbound } = releaseState(
              path.join(value.root, folder, 'release.json'),
            );

            write(value.root, folder + '/release.json', unbound);
            const lostJournal = read(value.root, folder + '/release.json');

            try {
              await assert.rejects(
                executeRelease({
                  root: value.root,
                  operation,
                  qualify: verifyLocalReleaseAssurance,
                  command: async () => {
                    calls++;
                    throw Error('unexpected install');
                  },
                  env,
                }),
                /Install basis is unavailable/,
              );
              assert.equal(calls, 0);
              assert.deepEqual(read(value.root, folder + '/release.json'), lostJournal);
              assert.deepEqual(readFileSync(locations.path_command), executableBeforeLoss);
            } finally {
              writeFileSync(path.join(value.root, folder, 'release.json'), journalBeforeLoss);
            }
          } finally {
            renameSync(heldRetargetDir, retargetDir);
            renameSync(heldQualificationDir, qualificationDir);
          }

          if (onReady) {
            try {
              await onReady({
                root: value.root,
                operation,
                version,
                base,
                executable: locations.path_command,
                installedRoot: locations.installed_root,
                manifestBytes: nativeManifestBytes,
                target,
                runId: installBinding.run_id,
                artifactId: installBinding.artifact_id,
                archiveSha256: installBinding.archive_sha256,
              });
            } catch (error) {
              outcomeUnknown = true;
              throw error;
            }
          } else {
            const oldGhToken = process.env.GH_TOKEN;
            const beforeOfflineFetch = globalThis.fetch;
            delete process.env.GITHUB_TOKEN;
            delete process.env.GH_TOKEN;
            globalThis.fetch = mockedFetch(beforeOfflineFetch, async () => {
              throw Error('offline retry must not access provider');
            });

            try {
              assert.deepEqual(await releaseLocal.main(args, value.root), result);
            } finally {
              globalThis.fetch = beforeOfflineFetch;
              process.env.GITHUB_TOKEN = 'fixture';

              if (oldGhToken !== undefined) process.env.GH_TOKEN = oldGhToken;
            }

            const journalPath = folder + '/release.json';
            const beforeEndpoint = read(value.root, journalPath);

            const endpointManifestPath =
              base + '/' + (process.platform === 'win32' ? 'windows' : 'linux') + '/manifest.json';

            const endpointManifest = readFixtureManifest(read(value.root, endpointManifestPath));
            const executable = locations.path_command;
            assert.equal(sha(readFileSync(executable)), endpointManifest.asset.sha256);

            const install = {
              schema: 'VidaNativeInstallationResult/v1',
              action: 'install',
              runtime_accepted: false,
              cleanup_complete: true,
              version,
              sha256: endpointManifest.asset.sha256,
              bytes: endpointManifest.asset.bytes,
              path: executable,
            };

            const oldPath = '.tmp/paired-endpoint/old-manifest.json';
            const oldInstallPath = '.tmp/paired-endpoint/old-install.json';
            const currentInstallPath = '.tmp/paired-endpoint/current-install.json';
            const updatePath = '.tmp/paired-endpoint/update.json';
            write(value.root, oldPath, endpointManifest);
            write(value.root, oldInstallPath, install);
            write(value.root, currentInstallPath, install);

            const update = {
              status: 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED',
              operation_id: operation,
              entry: executable,
              version,
              run_id: installBinding.run_id,
              artifact_id: installBinding.artifact_id,
              runtime_accepted: false,
              developer_unblocked: false,
              installation_observation: install,
            };

            write(value.root, updatePath, update);

            const attestation = {
              schema: 'VidaAgentNativeSelfAttestation/v1' as const,
              executable_path: executable,
              executable_bytes: install.bytes,
              executable_sha256: install.sha256,
              package_name: 'vida-agent',
              package_version: version,
              package_manifest_sha256: 'b'.repeat(64),
              bun_version: endpointManifest.pin,
              runtime_root: value.root,
              resource_payload_id: endpointManifest.payloadId,
            };

            const self = spyOn(installedRuntime, 'currentNativeSelfAttestation').mockReturnValue(attestation);
            const snapshot = spyOn(sourceSnapshots, 'snapshotRuntimeManifestSources');
            const installedSnapshot = spyOn(sourceSnapshots, 'snapshotRuntimePackageSources');

            try {
              const config = loadRuntimeConfig(value.root);
              const paths = [...runtimePackageCodePaths(config.runtime.bundle)].sort();
              const versionStamp = { revision: 1, digest: 'a'.repeat(64) };

              const request = {
                schema: 'QualifiedRuntimeCodeContinuationRequest/v1' as const,
                identity: {
                  repository_id: 'vida-agent',
                  project_ids: ['agent'],
                  integrations_digest: 'b'.repeat(64),
                  work_id: 'fixture',
                },
                attempt: 1,
                nativeSessionHandle: 'fixture',
                leaseGeneration: 1,
                expectedWork: versionStamp,
                expectedLedger: versionStamp,
                expectedJournal: versionStamp,
                expectedMaintenanceGeneration: 0,
                originalSourceScopeDigest: 'c'.repeat(64),
                journalSourceScopeDigest: 'd'.repeat(64),
                nativeSelfAttestationDigest: 'e'.repeat(64),
                oldManifestRef: oldPath,
                oldManifestDigest: sha(read(value.root, oldPath)),
                currentManifestRef: endpointManifestPath,
                currentManifestDigest: installBinding.manifest_sha256,
                oldInstallRef: oldInstallPath,
                currentInstallRef: currentInstallPath,
                systemUpdateRef: updatePath,
                systemUpdateOperationId: operation,
                oldRuntimeCodePaths: paths,
                currentRuntimeCodePaths: paths,
                oldRuntimeCodeDigest: '1'.repeat(64),
                currentRuntimeCodeDigest: '2'.repeat(64),
              };

              const previous: sourceSnapshots.ScopedSourceSnapshot = {
                schema: 'ScopedSourceSnapshot/v1',
                entries: [],
                digest: request.oldRuntimeCodeDigest,
              };

              const next: ReturnType<typeof sourceSnapshots.snapshotRuntimePackageSources> = {
                schema: 'ScopedSourceSnapshot/v1',
                entries: [],
                digest: request.currentRuntimeCodeDigest,
              };

              let manifestRead = 0;
              snapshot.mockImplementation(() => (manifestRead++ % 2 === 0 ? previous : next));
              installedSnapshot.mockReturnValue(next);
              const access = requireSafeRepositoryAccess(value.root);

              const verify = () =>
                endpointOwner.verifyQualifiedRuntimeCodeEndpoints(value.root, config, access, request);

              assert.equal(verify().systemUpdate.operationId, operation);
              write(value.root, updatePath, { ...update, artifact_id: '999' });
              assert.throws(verify, /paired qualification, selected target or installed executable differs/);
              write(value.root, updatePath, update);
              const executableBefore = readFileSync(executable);
              writeFileSync(executable, 'tampered native executable');

              try {
                self.mockReturnValue({
                  ...attestation,
                  executable_bytes: Buffer.byteLength('tampered native executable'),
                  executable_sha256: sha('tampered native executable'),
                });
                assert.throws(verify, /current native manifest asset differs from self/);
              } finally {
                writeFileSync(executable, executableBefore);
                self.mockReturnValue(attestation);
              }

              renameSync(
                path.join(value.root, base + '/qualification.json'),
                path.join(value.root, '.tmp/paired-marker-held.json'),
              );

              try {
                assert.throws(verify);
              } finally {
                renameSync(
                  path.join(value.root, '.tmp/paired-marker-held.json'),
                  path.join(value.root, base + '/qualification.json'),
                );
              }

              assert.deepEqual(read(value.root, journalPath), beforeEndpoint);
            } finally {
              installedSnapshot.mockRestore();
              snapshot.mockRestore();
              self.mockRestore();
            }
          }
        } finally {
          if (oldToken === undefined) delete process.env.GITHUB_TOKEN;
          else process.env.GITHUB_TOKEN = oldToken;
        }
      } else if (variant === 'wrong-target') {
        await assert.rejects(releaseAssurance.observeApprovedGitHubPublication(input), /producer targets invalid/);
      } else if (variant === 'cas-drift') {
        try {
          await assert.rejects(
            releaseAssurance.qualifyApprovedGitHubPublication({
              root: value.root,
              operation,
              run_id: '123',
              run_attempt: 2,
              token: 'fixture',
            }),
            /native pair selection differs from the current journals/,
          );
          assert.equal(existsSync(path.join(value.root, folder + '/publication-qualification')), false);
        } finally {
          write(value.root, pending, before[0]!);
        }
      } else {
        await assert.rejects(releaseAssurance.observeApprovedGitHubPublication(input), (error: unknown) => {
          assert.ok(error instanceof AggregateError);
          const messages = error.errors.map((item) => (item instanceof Error ? item.message : String(item)));
          assert.ok(
            messages.some((message: string) =>
              variant === 'wrong-producer'
                ? message.includes('artifact differs from selected Source/run attempt interval')
                : message.includes('Producer bytes differ from published asset'),
            ),
          );

          return true;
        });
      }

      if (variant !== 'qualification') {
        assert.deepEqual(
          [pending, folder + '/release.json', folder + '/native-pair.json'].map((name) => read(value.root, name)),
          before,
        );
        assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
        assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
      }
    }
  } finally {
    globalThis.fetch = priorFetch;
  }
}

const pairedPublicationBudgetMs = process.platform === 'win32' ? 60_000 : 30_000;

test(
  'sealed publication joins failed original producer pair and rejects producer and manifest drift',
  async () => {
    const started = performance.now();
    await withPairedQualifiedFixture();
    const elapsed = performance.now() - started;
    assert.ok(elapsed <= pairedPublicationBudgetMs, `Paired publication assertions took ${Math.round(elapsed)} ms`);
  },
  pairedPublicationBudgetMs,
);

test('publication qualification refuses an existing archive-only retarget before provider access', async () => {
  const { root } = await sealedRetargetFixture(true);
  const stagedArchive = folder + '/retarget/candidate/archive.tgz';
  write(root, stagedArchive, 'retained partial staging');
  const protectedPaths = [stagedArchive, pending, folder + '/release.json', folder + '/native-pair.json'];
  const before = protectedPaths.map((relative) => read(root, relative));
  const previousFetch = globalThis.fetch;
  const openSource = spyOn(ciEvidence, 'openNativePairCommittedSource');
  let fetches = 0;
  globalThis.fetch = mockedFetch(previousFetch, async () => {
    fetches++;
    throw Error('incomplete retarget reached the provider');
  });

  try {
    await assert.rejects(
      releaseAssurance.qualifyApprovedGitHubPublication({
        root,
        operation,
        run_id: '123',
        run_attempt: 2,
        token: 'fixture',
      }),
      /Qualification retarget is incomplete; preserve UNKNOWN/,
    );
    assert.equal(fetches, 0);
    assert.equal(openSource.mock.calls.length, 0);
    assert.deepEqual(
      protectedPaths.map((relative) => read(root, relative)),
      before,
    );
    assert.deepEqual(readdirSync(path.join(root, folder, 'retarget')), ['candidate']);
    assert.deepEqual(readdirSync(path.join(root, folder, 'retarget/candidate')), ['archive.tgz']);
    assert.equal(existsSync(path.join(root, folder, 'publication-qualification')), false);
  } finally {
    globalThis.fetch = previousFetch;
    openSource.mockRestore();
  }
});

test(
  'publication qualification rejects an incomplete retarget that appears during producer observation',
  async () => {
    const value = await sealedRetargetFixture(true);
    const { root } = value;
    const stagedArchive = folder + '/retarget/candidate/archive.tgz';
    const protectedPaths = [pending, folder + '/release.json', folder + '/native-pair.json'];
    const before = protectedPaths.map((relative) => read(root, relative));
    const readMembers = ciEvidence.readCIProducerFormationMembers;
    let observed = false;

    const reader = spyOn(ciEvidence, 'readCIProducerFormationMembers').mockImplementation(async (input) => {
      const members = await readMembers(input);

      if (!observed) {
        write(root, stagedArchive, 'retarget started during producer observation');
        observed = true;
      }

      return members;
    });

    try {
      await assert.rejects(
        withPairProvider(value, operation, version, folder, pending, async () => {}),
        /Qualification retarget is incomplete; preserve UNKNOWN/,
      );
      assert.equal(observed, true);
      assert.deepEqual(
        protectedPaths.map((relative) => read(root, relative)),
        before,
      );
      assert.equal(read(root, stagedArchive).toString('utf8'), 'retarget started during producer observation');
      assert.equal(existsSync(path.join(root, folder, 'publication-qualification')), false);
    } finally {
      reader.mockRestore();
    }
  },
  pairedPublicationBudgetMs,
);

test('publication observer and qualification use independent single Source scopes', async () => {
  const value = await sealedRetargetFixture(true);
  await withPairProvider(value, operation, version, folder, pending, async () => {}, false, true);
}, 30000);

test('paired qualification marker retries offline with identical retained bytes', async () => {
  const readSource = releaseArtifacts.releaseSourceBinding;
  const stageCandidate = retargetOwner.stageNativeRetargetCandidate;
  let staging = false;
  let stages = 0;
  const duplicateSourceScans: string[] = [];

  const reader = spyOn(releaseArtifacts, 'releaseSourceBinding').mockImplementation((...args) => {
    const callers = new Error().stack ?? '';

    if (staging || callers.includes('sourceObservations') || callers.includes('verifyCIDeliveryFormationPair'))
      duplicateSourceScans.push(args[0] ?? '<cwd>');

    return readSource(...args);
  });

  const stager = spyOn(retargetOwner, 'stageNativeRetargetCandidate').mockImplementation(async (options) => {
    staging = true;
    stages++;

    try {
      return await stageCandidate(options);
    } finally {
      staging = false;
    }
  });

  try {
    await withPairedQualifiedFixture(async ({ root, operation, base }) => {
      const marker = base + '/qualification.json';
      const before = read(root, marker);
      const previousFetch = globalThis.fetch;
      let fetches = 0;
      globalThis.fetch = mockedFetch(previousFetch, async () => {
        fetches++;
        throw Error('unexpected retry fetch');
      });

      try {
        const result = await releaseLocal.main(['--qualify-published-pair', operation, '123', '2'], root);
        assert.deepEqual(result, JSON.parse(before.toString('utf8')));
        assert.deepEqual(read(root, marker), before);
        assert.equal(fetches, 0);
      } finally {
        globalThis.fetch = previousFetch;
      }
    });
    assert.equal(stages, 2);
    assert.deepEqual(duplicateSourceScans, [], 'qualification phases share the descriptor-verified committed Source');
  } finally {
    stager.mockRestore();
    reader.mockRestore();
  }
}, 60000);

for (const [driftGuard, testName] of [
  [1, 'qualified staging refuses committed Source drift before reservation'],
  [2, 'qualified staging refuses committed Source drift after archive copy'],
  [3, 'qualified staging refuses committed Source drift just before the seal'],
] as const) {
  test(
    testName,
    async () => {
      const value = await sealedRetargetFixture(true);
      const stageCandidate = retargetOwner.stageNativeRetargetCandidate;
      const protectedPaths = [pending, folder + '/release.json', archive];
      let protectedBefore: Buffer[] | undefined;
      let scans = 0;
      const scansBeforeGuard: number[] = [];

      const stager = spyOn(retargetOwner, 'stageNativeRetargetCandidate').mockImplementation((options) => {
        const sourceRoot = options.sourceRoot;
        assert.ok(isStringValue(sourceRoot) && sourceRoot.includes('vida-committed-source-'));
        protectedBefore = protectedPaths.map((file) => read(value.root, file));
        const bound = options.boundSource;
        assert.ok(bound);

        return stageCandidate({
          ...options,
          boundSource: {
            ...bound,
            readBinding() {
              scans++;

              return bound.readBinding();
            },
            matchesSource() {
              scans++;

              return bound.matchesSource();
            },
          },
          guard: () => {
            options.guard?.();
            scansBeforeGuard.push(scans);

            if (scansBeforeGuard.length !== driftGuard) return;
            const pin = path.join(sourceRoot, 'packages/agent/.bun-version');
            const bytes = readFileSync(pin);
            bytes.writeUInt8(bytes.readUInt8(0) ^ 1, 0);
            writeFileSync(pin, bytes);
          },
        });
      });

      try {
        await assert.rejects(
          withPairProvider(value, operation, version, folder, pending, async () => {}),
          /committed Source changed|Source changed during staging/,
        );
        assert.deepEqual(scansBeforeGuard, [0, 1, 2].slice(0, driftGuard), 'one Source scan per stage boundary');

        const stages = ['candidate', 'candidates/bun-linux-x64', 'candidates/bun-windows-x64'].map((relative) =>
          path.join(value.root, folder, 'retarget', relative),
        );

        assert.equal(stages.filter(existsSync).length, driftGuard > 1 ? 1 : 0);
        assert.equal(
          stages.filter((stage) => existsSync(path.join(stage, 'archive.tgz'))).length,
          driftGuard > 1 ? 1 : 0,
        );
        assert.equal(
          stages.filter((stage) => existsSync(path.join(stage, 'payload'))).length,
          driftGuard === 3 ? 1 : 0,
        );
        assert.ok(protectedBefore);
        assert.deepEqual(
          protectedPaths.map((file) => read(value.root, file)),
          protectedBefore,
        );

        for (const stage of ['candidate', 'candidates/bun-linux-x64', 'candidates/bun-windows-x64'])
          assert.equal(existsSync(path.join(value.root, folder, 'retarget', stage, 'seal.json')), false);
        assert.equal(existsSync(path.join(value.root, folder, 'retarget/plan.json')), false);
      } finally {
        stager.mockRestore();
      }
    },
    60000,
  );
}

test('qualified retarget refuses committed Source drift before replacing the SDK archive', async () => {
  const value = await sealedRetargetFixture(true);
  const apply = retargetOwner.applyReleaseRetarget;
  const protectedPaths = [pending, folder + '/release.json', archive, folder + '/retarget/state.json'];
  let before: Buffer[] | undefined;
  let injected = false;

  const applying = spyOn(retargetOwner, 'applyReleaseRetarget').mockImplementation((input, options) => {
    assert.ok(options?.boundSource);
    const pin = path.join(options.boundSource.sourceRoot, 'packages/agent/.bun-version');
    before = protectedPaths.map((file) => read(value.root, file));

    return apply(input, {
      ...options,
      guard: () => {
        options.guard?.();
        writeFileSync(pin, 'drift during retarget');
        injected = true;
      },
    });
  });

  try {
    await assert.rejects(
      withPairProvider(value, operation, version, folder, pending, async () => {}),
      /frozen committed Source changed/,
    );
    assert.ok(injected && before);
    assert.deepEqual(
      protectedPaths.map((file) => read(value.root, file)),
      before,
    );
  } finally {
    applying.mockRestore();
  }
}, 30000);

test('qualification refuses committed Source drift after local test evidence before formation writes', async () => {
  const value = await sealedRetargetFixture(true);
  const verify = ciEvidence.verifyCIDeliveryFormationPair;
  let injected = false;

  const forming = spyOn(ciEvidence, 'verifyCIDeliveryFormationPair').mockImplementation((options) => {
    assert.ok(options.boundSource);
    const pin = path.join(options.boundSource.sourceRoot, 'packages/agent/.bun-version');

    return verify({
      ...options,
      recheckLocalTests: () => {
        options.recheckLocalTests();
        writeFileSync(pin, 'drift after local test checks');
        injected = true;
      },
    });
  });

  try {
    await assert.rejects(
      withPairProvider(value, operation, version, folder, pending, async () => {}),
      /Committed producer Source changed during formation/,
    );
    assert.ok(injected);
    assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/formed.json')), false);
    assert.equal(
      existsSync(path.join(value.root, folder, 'publication-qualification/123-2/qualification.json')),
      false,
    );

    for (const request of [value.pair.linux, value.pair.windows])
      assert.equal(existsSync(path.join(value.root, folder, 'ci', request.request_id, 'result.json')), false);
  } finally {
    forming.mockRestore();
  }
}, 30000);

test('paired publication refuses a swapped transport after provider download', async () => {
  const value = await sealedRetargetFixture(true);
  await withPairProvider(value, operation, version, folder, pending, undefined, false, false, 'swap');
}, 30000);

test('paired publication refuses provider-authenticated invalid candidate bytes', async () => {
  const value = await sealedRetargetFixture(true);
  await withPairProvider(value, operation, version, folder, pending, undefined, false, false, 'candidate');
}, 30000);

for (const probe of ['workflow-count', 'workflow-drift', 'run-drift'] as const) {
  test(
    'paired producer workflow observation ' + probe,
    async () => {
      const value = await sealedRetargetFixture(true);
      await withPairProvider(value, operation, version, folder, pending, undefined, false, false, probe);
    },
    30000,
  );
}

test('qualification rechecks Source and pending after local test evidence before formation writes', async () => {
  const value = await sealedRetargetFixture(true);
  await withPairProvider(value, operation, version, folder, pending, async () => {}, false, false, null, 'pending');
}, 30000);

test('qualification rechecks local test evidence before formation writes', async () => {
  const value = await sealedRetargetFixture(true);
  await withPairProvider(value, operation, version, folder, pending, async () => {}, false, false, null, 'tests');
}, 30000);

test(
  'paired successful pointer recovery verifies sealed installed payload',
  () =>
    withPairedQualifiedFixture(async ({ root, operation }) => {
      const successFile = path.join(root, '.agent/work/agent-local-release/successful.json');
      const held = path.join(root, '.tmp/held-successful-before-recovery.json');
      const original = readFileSync(successFile);
      const journal = read(root, `.agent/work/agent-local-release/${operation}/release.json`);
      renameSync(successFile, held);
      const prepared = await releaseLocal.prepareRelease(root);
      assert.ok(prepared);
      assert.deepEqual(readFileSync(successFile), original);
      assert.deepEqual(read(root, `.agent/work/agent-local-release/${operation}/release.json`), journal);
      const retried = await releaseLocal.prepareRelease(root);
      assert.ok(retried);
      assert.equal(retried.operation_id, prepared.operation_id);
      assert.deepEqual(readFileSync(successFile), original);
      nodeFs.unlinkSync(held);
    }),
  60000,
);

test(
  'qualification rejects new custody entries observed during verification',
  () =>
    withPairedQualifiedFixture(async ({ root, operation, base }) => {
      const qualification = () => releaseArtifacts.readUniquePublicationQualification(root, operation);
      const expected = qualification().digest;
      const readBytes = releaseBoundary.readReleaseBytes;

      for (const dir of [path.dirname(base), base, base + '/linux', base + '/windows']) {
        const extra = path.join(root, dir, 'unexpected');
        let added = false;

        const reader = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
          const bytes = readBytes(...args);

          if (!added && args[1] === base + '/receipt.json') {
            mkdirSync(extra);
            added = true;
          }

          return bytes;
        });

        try {
          assert.throws(qualification, /qualification custody inventory differs/);
          assert.equal(added, true);
        } finally {
          reader.mockRestore();

          if (added) rmdirSync(extra);
        }
      }

      assert.equal(qualification().digest, expected);
    }),
  30000,
);

test(
  'paired receipt rejects staged payload drift during installed read',
  () =>
    withPairedQualifiedFixture(async ({ root, operation, installedRoot }) => {
      const candidate = readNativeRetargetCandidate({ root, operation, published: true });
      const payloadRoot = path.dirname(path.dirname(path.dirname(candidate.asset.path)));
      const stagedManifest = path.join(payloadRoot, 'package.json');
      const target = path.join(installedRoot, 'package.json');
      const before = readFileSync(stagedManifest);
      const journalPath = `.agent/work/agent-local-release/${operation}/release.json`;
      const journal = read(root, journalPath);
      const state = releaseState(path.join(root, journalPath));
      const original = nodeFs.lstatSync;
      let changed = false;

      // SAFETY: spy delegates to the original lstatSync and only synthesizes stats for the targeted path; the overloaded signature cannot express the synthetic return.
      const hook = spyOn(nodeFs, 'lstatSync').mockImplementation(((...args: Parameters<typeof nodeFs.lstatSync>) => {
        if (!changed && String(args[0]) === target) {
          changed = true;
          writeFileSync(stagedManifest, Buffer.concat([before, Buffer.from(' ')]));
        }

        return original(...args);
      }) as typeof nodeFs.lstatSync);

      try {
        assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(root, state));
        assert.equal(changed, true);
        assert.deepEqual(read(root, journalPath), journal);
      } finally {
        hook.mockRestore();
        writeFileSync(stagedManifest, before);
      }

      releaseLocal.verifyInstalledReleaseReceipt(root, state);
    }),
  60000,
);

test(
  'paired installed receipt checks prepared and terminal images and fences archive or basis drift',
  () =>
    withPairedQualifiedFixture(async ({ root, operation }) => {
      const journalPath = `.agent/work/agent-local-release/${operation}/release.json`;
      const journal = read(root, journalPath);
      const state = releaseState(path.join(root, journalPath));
      assert.equal(state.status, 'successful');
      assert.equal(state.install_started, true);
      assert.equal(state.install_basis?.mode, 'publication');
      const archive = path.join(root, '.tmp/releases', operation, `vida-agent-${state.version}.tgz`);
      const originalRead = nodeFs.readFileSync;
      let rawArchiveReads = 0;

      const archiveWitness = spyOn(nodeFs, 'readFileSync').mockImplementation(
        new Proxy(originalRead, {
          apply(target, receiver, args: unknown[]) {
            if (isStringValue(args[0]) && path.resolve(args[0]) === archive) rawArchiveReads++;

            return invokeFixtureFunction(target, receiver, args);
          },
        }),
      );

      const originalCandidate = retargetOwner.readNativeRetargetCandidate;
      const originalOpen = ciEvidence.openNativePairCommittedSource;
      const originalQualification = releaseArtifacts.readUniquePublicationQualification;
      let candidateChecks = 0;

      let sourceOpens = 0,
        sourceReleases = 0,
        qualificationChecks = 0;

      const sourceWitness = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...args) => {
        sourceOpens++;
        const source = originalOpen(...args);

        return {
          ...source,
          release: () => {
            sourceReleases++;
            source.release();
          },
        };
      });

      const qualificationWitness = spyOn(releaseArtifacts, 'readUniquePublicationQualification').mockImplementation(
        (...args) => {
          qualificationChecks++;

          return originalQualification(...args);
        },
      );

      const witness = spyOn(retargetOwner, 'readNativeRetargetCandidate').mockImplementation((...args) => {
        candidateChecks++;

        return originalCandidate(...args);
      });

      try {
        const terminal = releaseLocal.verifyInstalledReleaseReceipt(root, state);
        assert.equal(candidateChecks, 2);
        assert.equal(qualificationChecks, 2);
        assert.equal(sourceOpens, 1);
        assert.equal(sourceReleases, 1);
        candidateChecks = 0;
        qualificationChecks = 0;
        sourceOpens = 0;
        sourceReleases = 0;
        assert.deepEqual(
          releaseLocal.verifyInstalledReleaseReceipt(root, { ...state, status: 'installing' }),
          terminal,
        );
        assert.equal(candidateChecks, 2);
        assert.equal(qualificationChecks, 2);
        assert.equal(sourceOpens, 1);
        assert.equal(sourceReleases, 1);
        assert.equal(rawArchiveReads, 0, 'Both archive digests must use the validated descriptor bytes.');
        console.error('INSTALLED_RECEIPT_SCOPE opens=1 releases=1 qualifications=2 candidates=2');
      } finally {
        witness.mockRestore();
        sourceWitness.mockRestore();
        qualificationWitness.mockRestore();
        archiveWitness.mockRestore();
      }

      const archiveBytes = readFileSync(archive);

      try {
        writeFileSync(archive, Buffer.concat([archiveBytes, Buffer.from('x')]));
        assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(root, state));
        assert.deepEqual(read(root, journalPath), journal);
      } finally {
        writeFileSync(archive, archiveBytes);
      }

      const basis = state.install_basis;
      assert.ok(basis);
      assert.throws(() =>
        releaseLocal.verifyInstalledReleaseReceipt(root, {
          ...state,
          install_basis: { ...basis, digest: '0'.repeat(64) },
        }),
      );
      assert.deepEqual(read(root, journalPath), journal);
      releaseLocal.verifyInstalledReleaseReceipt(root, state);
    }),
  60000,
);

test(
  'paired receipt rejects committed Source and operation drift between proof passes',
  () =>
    withPairedQualifiedFixture(async ({ root, operation, installedRoot, executable }) => {
      const journalPath = `.agent/work/agent-local-release/${operation}/release.json`;
      const journal = read(root, journalPath);
      const state = releaseState(path.join(root, journalPath));
      const command = readFileSync(executable);
      const target = path.join(installedRoot, 'package.json');
      const selection = path.join(root, `.agent/work/agent-local-release/${operation}/native-pair.json`);
      const plan = path.join(root, `.agent/work/agent-local-release/${operation}/retarget/plan.json`);
      const originalOpen = ciEvidence.openNativePairCommittedSource;
      const originalStat = nodeFs.lstatSync;

      for (const kind of ['installer-bytes', 'installer-link', 'source-member', 'selection', 'plan'] as const) {
        let sourceRoot = '',
          changed = false,
          releases = 0;

        const linked = path.join(root, '.tmp/receipt-installer-hardlink');
        const ownedFile = kind === 'selection' ? selection : kind === 'plan' ? plan : null;
        const ownedBytes = ownedFile ? readFileSync(ownedFile) : null;

        const sourceWitness = spyOn(ciEvidence, 'openNativePairCommittedSource').mockImplementation((...args) => {
          const source = originalOpen(...args);
          sourceRoot = source.sourceRoot;

          return {
            ...source,
            release: () => {
              releases++;
              source.release();
            },
          };
        });

        // SAFETY: spy delegates to the original lstatSync and only synthesizes stats for the targeted path; the overloaded signature cannot express the synthetic return.
        const hook = spyOn(nodeFs, 'lstatSync').mockImplementation(((...args: Parameters<typeof nodeFs.lstatSync>) => {
          if (!changed && String(args[0]) === target) {
            changed = true;
            const installer = path.join(sourceRoot, 'install/install.sh');

            if (kind === 'installer-link') nodeFs.linkSync(installer, linked);
            else {
              const file =
                kind === 'installer-bytes'
                  ? installer
                  : kind === 'source-member'
                    ? path.join(sourceRoot, 'packages/agent/package.json')
                    : ownedFile!;

              const bytes = readFileSync(file);
              bytes[0] = bytes[0]! ^ 1;
              writeFileSync(file, bytes);
            }
          }

          return originalStat(...args);
        }) as typeof nodeFs.lstatSync);

        try {
          assert.throws(() => releaseLocal.verifyInstalledReleaseReceipt(root, state), Error, kind);
          assert.equal(changed, true, kind);
          assert.equal(releases, 1, kind);
          assert.deepEqual(read(root, journalPath), journal);
          assert.deepEqual(readFileSync(executable), command);
        } finally {
          hook.mockRestore();
          sourceWitness.mockRestore();

          if (ownedFile && ownedBytes) writeFileSync(ownedFile, ownedBytes);

          if (existsSync(linked)) nodeFs.unlinkSync(linked);
        }
      }

      const receipt = releaseLocal.verifyInstalledReleaseReceipt(root, state);
      assert.deepEqual(releaseLocal.verifyInstalledReleaseReceipt(root, state), receipt);
      assert.deepEqual(read(root, journalPath), journal);
    }),
  60000,
);

test('CI request retry preserves custody and Source changes keep the original operation', async () => {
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
});

test('CI request partial first write is UNKNOWN and never overwritten', async () => {
  const value = await fixture(),
    args = { ...value.input, context: ciContext, target: 'bun-linux-x64' };

  const request = recordCIDeliveryRequest(args),
    relative = folder + '/ci/' + request.request_id + '/request.json';

  write(value.root, relative, '{partial');
  assert.throws(() => recordCIDeliveryRequest(args), /partial or changed/);
  assert.equal(read(value.root, relative).toString(), '{partial');
  assert.throws(() => requestForCI({ ...args, context: { ...ciContext, project_ids: ['agent', 'agent'] } }), /project/);
});

test('candidate view reads sealed archive bytes without Source dist and requires exact publication', async () => {
  const value = await fixture();
  await value.stage();
  const candidate = readCandidateWithoutSourceDist(value.input);
  assert.equal(existsSync(path.join(value.root, 'packages/agent/dist')), true);
  assert.equal(sha(readFileSync(candidate.asset.path)), candidate.manifest.asset.sha256);
  assert.throws(() => readCandidate({ ...value.input, published: true }), /published candidate/);
  await plan(value);
  await applyReleaseRetarget(value.input);
  assert.equal(readCandidateWithoutSourceDist({ ...value.input, published: true }).archive_sha256, sha(value.bytes));
});

test('completed retarget handoff checks the canonical archive once and refuses changed bytes', async () => {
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
});

test('staging rejects current Source build inputs omitted from the frozen candidate and retains UNKNOWN reservation', async () => {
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
});

test('CI portable observation joins current synthetic state but never manufactures Runtime proof', async () => {
  const value = await fixture();
  await value.stage();
  await plan(value);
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
  const inputs = ['packages/agent/lib.js'];

  const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
    const file = '.tmp/ci-local-' + lane + '.json';
    write(value.root, file, {
      exit_code: 0,
      command: 'synthetic agent-state observation',
      started_at: 'a',
      completed_at: 'b',
    });

    return {
      lane,
      path: file,
      inputs,
      input_binding: testInputBinding(value.root, inputs),
      sha256: sha(read(value.root, file)),
    };
  });

  write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });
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
});

test('CI wrong issuer checks payload Source target and run bindings deny without effects', async () => {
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
});

test('CI observation failure and candidate drift preserve the existing operation and evidence', async () => {
  const value = await fixture();
  await value.stage();
  await plan(value);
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
});

test('CI asynchronous observation rechecks bytes and isolates candidate mutation', async () => {
  const value = await fixture();
  await value.stage();
  await plan(value);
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
});

for (const changed of ['log', 'proof', 'input'])
  test('CI await rejects changed local ' + changed + ' evidence', async () => {
    const value = await fixture();
    await value.stage();
    await plan(value);
    await applyReleaseRetarget(value.input);

    const proof = ciRecord(value),
      input = '.tmp/operational-input.json';

    write(value.root, input, { state: 'known' });

    const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = '.tmp/await-' + lane + '.json';
      write(value.root, file, { exit_code: 0, command: 'synthetic state', started_at: 'a', completed_at: 'b' });

      return {
        lane,
        path: file,
        inputs: [input],
        input_binding: testInputBinding(value.root, [input]),
        sha256: sha(read(value.root, file)),
      };
    });

    write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });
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
  });

test('same operation preserves pointers, fields, old receipts and lost-ack identity', async () => {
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
});

for (const boundary of ['archive_effect', 'archive', 'release_effect', 'release'])
  test('resume recognizes only retained known phase after ' + boundary, async () => {
    const value = await fixture();
    await value.stage();
    await plan(value);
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
  });

test('retarget refuses release Journal drift after archive acknowledgement', async () => {
  const value = await fixture({ success: true });
  await value.stage();
  await plan(value);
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
  const phases: string[] = [];
  assert.equal(
    (
      await applyReleaseRetarget(value.input, {
        onPhase: (phase) => {
          phases.push(phase);
        },
      })
    ).status,
    'complete',
  );
  assert.deepEqual(phases, ['release_effect', 'release']);
});

test('retarget refuses archive drift after release acknowledgement', async () => {
  const value = await fixture();
  await value.stage();
  await plan(value);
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
  const phases: string[] = [];
  assert.equal(
    (
      await applyReleaseRetarget(value.input, {
        onPhase: (phase) => {
          phases.push(phase);
        },
      })
    ).status,
    'complete',
  );
  assert.deepEqual(phases, []);
});

test('retarget rejects wrong publication bytes before custody acknowledgement', async () => {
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
});

test('busy worker and admission deny before custody or effects', async () => {
  const value = await fixture();
  await value.stage();
  const worker = operationMutex(value.root, operation);

  if (!worker) throw new Error('Retarget operation lock was not acquired.');

  try {
    await Promise.resolve(assert.rejects(plan(value), /busy/));
    const module = new URL('../bin/local-release-artifacts.ts', import.meta.url).href;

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
});

test('active, failed, UNKNOWN and installation-started original states deny', async () => {
  for (const status of ['running', 'failed', 'successful', 'UNKNOWN']) {
    const value = await fixture();
    write(value.root, folder + '/release.json', { ...value.original, status });
    await Promise.resolve(assert.rejects(value.stage(), /eligible|invalid/));
  }

  const value = await fixture();
  write(value.root, folder + '/release.json', { ...value.original, install_started: true });
  await Promise.resolve(assert.rejects(value.stage(), /eligible/));
});

test('existing partial candidate staging is preserved without overwrite', async () => {
  const partial = await fixture();
  mkdirSync(path.join(partial.root, folder + '/retarget/candidate'), { recursive: true });
  await Promise.resolve(assert.rejects(partial.stage(), /EEXIST/));
});

for (const target of ['candidate', 'custody', 'Source', 'pointer', 'archive', 'missing'])
  test(target + ' drift remains UNKNOWN without overwrite', async () => {
    const value = await fixture();
    await value.stage();
    await plan(value);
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
  });

test('admission rollback, source-input binding and CLI attribution stay narrow', async () => {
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
});

test('successful local logs never replace trusted CI/CD delivery evidence', async () => {
  const value = await fixture();
  const inputs = ['packages/agent/lib.js'];

  const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
    const file = '.tmp/log-' + lane + '.json';
    write(value.root, file, { exit_code: 0, command: 'inert observation', started_at: 'a', completed_at: 'b' });

    return {
      lane,
      path: file,
      inputs,
      input_binding: testInputBinding(value.root, inputs),
      sha256: sha(read(value.root, file)),
    };
  });

  write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });
  await Promise.resolve(
    assert.rejects(verifyLocalReleaseTests({ ...value.input, version, ci: undefined }), /GAP-VIDA-CI-DELIVERY-001/),
  );
});

test('public fixed kind is read-only and missing initial ACK resumes only unchanged preimages', async () => {
  const value = await fixture();
  const { runReconcileArtifacts } = await import('../bin/reconcile-artifacts.ts');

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
});

test('mixed release effect before archive ACK and self-consistent forged field changes deny', async () => {
  for (const type of ['mixed', 'field']) {
    const value = await fixture();
    await value.stage();
    await plan(value);
    const frozen = retargetPlan(value.root);

    if (type === 'mixed') {
      write(value.root, archive, value.bytes);
      write(value.root, folder + '/release.json', frozen.release_after);
    } else {
      frozen.release_after.elapsed_ms = 99;
      const { digest: _digest, ...body } = frozen;
      write(value.root, folder + '/retarget/plan.json', { ...body, digest: sha(json(body)) });
    }

    const files = [archive, folder + '/release.json', folder + '/retarget/state.json'];
    const before = files.map((file) => read(value.root, file));
    await Promise.resolve(assert.rejects(applyReleaseRetarget(value.input), /UNKNOWN|continuity|differs/));

    for (const [index, file] of files.entries()) assert.deepEqual(read(value.root, file), before[index]);
  }
});

for (const boundary of ['planning', 'custody_reserved', 'custody_ready'])
  test(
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
  );

test('clean planning lost initial ACK resumes once with unchanged frozen inputs only', async () => {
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
});

test('formation profile validates build identity without installation tests and preserves extended requirements', async () => {
  const value = await fixture();
  await value.stage();
  await plan(value);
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
});

test('CI selected job shape and cardinality fail before artifact reads in both consumers', async () => {
  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const data = githubTransportFixture(request, Buffer.from('inert job-selection transport'));
  const workflow = Buffer.from('inert workflow definition');
  const candidate = ciCandidateForRequest(request, Buffer.from('inert candidate archive; no executable'));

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

        if (url.includes('/contents/'))
          return Response.json({ encoding: 'base64', content: workflow.toString('base64') });
        throw new Error('Fixture rejects unexpected later provider request: ' + url);
      });
      const failure = /(?:provider job|native job|download job|bounded.*job|native step failed)/;

      if (!page.observerOnly) {
        await assert.rejects(
          downloadGitHubCIDelivery({
            root: value.root,
            request,
            profile: data.profile,
            run_id: '17',
            run_attempt: 2,
            artifact_id: '19',
          }),
          failure,
          page.name + ' download',
        );
      }

      await assert.rejects(
        observeGitHubCIDelivery({
          root: value.root,
          request,
          candidate,
          profile: data.profile,
          run_id: 17,
          run_attempt: 2,
          artifact_id: 19,
          transport_path: '.tmp/inert-unread.zip',
        }),
        failure,
        page.name + ' observer',
      );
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
});

test('closed producer observation accepts failed overall run only with successful exact jobs', async () => {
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
        steps: [
          {
            name: 'native-build',
            number: 1,
            status: 'completed',
            conclusion: 'success',
            started_at: '2026-10-04T09:00:05Z',
            completed_at: '2026-10-04T09:00:20Z',
          },
        ],
      };

      const quality = {
        ...job,
        id: 20,
        name: 'release-assurance',
        run_attempt: 2,
        started_at: '2026-10-04T08:58:00Z',
        completed_at: '2026-10-04T08:59:00Z',
        steps: [
          {
            name: 'release-assurance',
            number: 1,
            status: 'completed',
            conclusion: 'success',
            started_at: '2026-10-04T08:58:10Z',
            completed_at: '2026-10-04T08:58:50Z',
          },
        ],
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

        if (url.includes('/contents/'))
          return Response.json({
            encoding: 'base64',
            content: Buffer.from('inert workflow definition').toString('base64'),
          });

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
          await pair.download({
            root: pairRoot.root,
            request,
            profile: data.profile,
            run_id: 17,
            run_attempt: 2,
            artifact_id: 19,
            token: 'fixture-token',
          });
          assert.equal(workflows, 1);
          assert.equal(artifactRequests, 1);
          const foreignProfile = structuredClone(data.profile);
          foreignProfile.github.workflow_sha256 = 'e'.repeat(64);
          await assert.rejects(
            pair.download({
              root: pairRoot.root,
              request,
              profile: foreignProfile,
              run_id: 17,
              run_attempt: 2,
              artifact_id: 20,
              token: 'fixture-token',
            }),
            /paired producer workflow identity differs/,
          );
          assert.equal(workflows, 1);
          assert.equal(artifactRequests, 1);
          assert.equal(
            existsSync(path.join(pairRoot.root, '.tmp/ci-delivery', request.request_id, '17-2-20.zip')),
            false,
          );
        } finally {
          globalThis.fetch = provider;
        }
      } else {
        await assert.rejects(run());
        assert.equal(storage, false);
      }
    }
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test('publisher observation binds exact attempt job and receipt artifact', async () => {
  const root = path.resolve(import.meta.dir, '../../..');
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
      {
        name: 'publish-release',
        number: 4,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-10-04T09:00:05Z',
        completed_at: '2026-10-04T09:00:15Z',
      },
      {
        name: 'upload-publication-receipt',
        number: 6,
        status: 'completed',
        conclusion: 'success',
        started_at: '2026-10-04T09:00:20Z',
        completed_at: '2026-10-04T09:00:40Z',
      },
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

        if (url.includes('/contents/'))
          return Response.json({
            encoding: 'base64',
            content: Buffer.from('inert workflow definition').toString('base64'),
          });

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
});

test('publication receipt bytes bind the observed release and reject drift', () => {
  const observed = { claim: { version: '0.1.27' }, releaseId: 42, claimDigest: 'a'.repeat(64) };

  const receipt = {
    schema: 'VidaGitHubPublicationReceipt/v1',
    tag: 'v0.1.27',
    release_id: 42,
    url: 'https://github.com/pomazanbohdan/vida-stack-lite/releases/tag/v0.1.27',
    claim_sha256: observed.claimDigest,
    status: 'published',
  };

  const bytes = (value: unknown) => Buffer.from(JSON.stringify(value) + '\n');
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
});

test('CI public observer rejects failed runs and identity drift before artifact reads', async () => {
  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const data = githubTransportFixture(request, Buffer.from('inert transport'));
  const candidate = ciCandidateForRequest(request, Buffer.from('inert archive'));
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
      await assert.rejects(
        observeGitHubCIDelivery({
          root: value.root,
          request,
          candidate,
          profile: data.profile,
          run_id: 17,
          run_attempt: 2,
          artifact_id: 19,
          transport_path: '.tmp/inert-unread.zip',
        }),
        /run\/attempt\/workflow differs/,
      );
      assert.equal(calls.length, 1);
      assert.ok(calls[0]?.endsWith('/runs/17/attempts/2'));
      assert.deepEqual(read(value.root, pending), before);
    }
  } finally {
    globalThis.fetch = priorFetch;
  }
});

test('CI provider byte reader rejects oversized and non-byte streams before later requests', async () => {
  const value = await fixture();
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
  const data = githubTransportFixture(request, Buffer.from('inert transport'));
  const candidate = ciCandidateForRequest(request, Buffer.from('inert archive'));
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

      await assert.rejects(
        downloadGitHubCIDelivery({
          root: value.root,
          request,
          profile: data.profile,
          run_id: '17',
          run_attempt: 2,
          artifact_id: '19',
        }),
        failure,
      );
      await assert.rejects(
        observeGitHubCIDelivery({
          root: value.root,
          request,
          candidate,
          profile: data.profile,
          run_id: 17,
          run_attempt: 2,
          artifact_id: 19,
          transport_path: '.tmp/inert-unread.zip',
        }),
        failure,
      );
      assert.equal(calls, 2, kind + ' rejects each first provider response');
      assert.deepEqual(read(value.root, pending), before);
    }
  } finally {
    globalThis.fetch = priorFetch;
  }
});

function captureTargetFixtureInputs(root: string) {
  const buildInputs = new Map<string, Buffer>();

  for (const file of standaloneBuildInputInventory(path.join(root, 'packages/agent')))
    buildInputs.set(file, read(root, 'packages/agent/' + file));
  const readMember = (file: string) => buildInputs.get(file) ?? read(root, 'packages/agent/' + file);

  const manifest = fixtureJSONRecord(
    readMember('package.json').toString('utf8'),
    'captured package manifest is malformed',
  );

  const inputs = [...buildInputs].map(([file, bytes]) => ({ path: file, bytes: bytes.length, sha256: sha(bytes) }));

  const members = { 'package/package.json': json(manifest) };

  if (existsSync(path.join(root, 'packages/agent/lib.js')))
    Object.assign(members, { 'package/lib.js': readMember('lib.js') });

  Object.assign(members, {
    'package/dist/src/index.d.ts': readMember('dist/src/index.d.ts'),
    'package/dist/src/trusted-host.d.ts': readMember('dist/src/trusted-host.d.ts'),
    ...Object.fromEntries([...buildInputs].map(([file, bytes]) => ['package/' + file, bytes])),
  });

  return { inputs, members, pin: readMember('.bun-version').toString('utf8').trim() };
}

async function targetCandidateFixture(
  root: string,
  target: 'bun-linux-x64' | 'bun-windows-x64',
  manifestTarget = target,
  selectedOperation = operation,
  selectedVersion = version,
  source = captureTargetFixtureInputs(root),
  issuedBinding?: string,
) {
  const file = 'vida-agent-' + manifestTarget + (manifestTarget.startsWith('bun-windows-') ? '.exe' : '');
  const asset = Buffer.from('inert asset ' + manifestTarget);

  const native = {
    schema: 'VidaStandaloneBuild/v1',
    version: selectedVersion,
    pin: source.pin,
    target: manifestTarget,
    payloadId: sha('inert embedded payload'),
    inputs: source.inputs,
    asset: { file, bytes: asset.length, sha256: sha(asset) },
  };

  const manifestBytes = Buffer.from(json(native));

  const contents = {
    ...source.members,
    'package/dist/standalone/manifest.json': manifestBytes,
    ['package/dist/standalone/' + file]: asset,
  };

  const bytes = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

  const files = Object.entries(contents).map(([file, value]) => ({
    path: file.slice(8),
    size: Buffer.byteLength(value),
  }));

  const archivePath = '.tmp/' + target + '/vida-agent-' + selectedVersion + '.tgz';
  const candidatePath = '.tmp/' + target + '.json';
  write(root, archivePath, bytes);
  write(root, candidatePath, {
    schema: 'VidaNativeRetargetCandidate/v2',
    operation_id: selectedOperation,
    version: selectedVersion,
    target,
    archive: archivePath,
    pack_metadata: metadata(bytes, files, selectedVersion),
    source_binding: issuedBinding ?? releaseSourceBinding(root).source_binding,
  });

  return { candidatePath, bytes, manifestBytes, asset, assetFile: file };
}

test('native build reports the failed build child and retains its issued intent', async () => {
  const deadline = performance.now() + 4000;
  const target = process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';
  const job = process.platform === 'win32' ? 'native-windows-x64' : 'native-linux-x64';

  for (const oversized of [false, true]) {
    const value = await fixture();
    const initial: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
    assert.ok(isFixtureRecord(initial));
    write(value.root, 'packages/agent/package.json', {
      ...initial,
      packageManager: `bun@${Bun.version}`,
      engines: { bun: Bun.version, node: '24.0.0' },
      scripts: { 'ci:pinned': 'bun fail-ci.ts' },
    });
    write(value.root, 'packages/agent/.bun-version', Bun.version + '\n');
    write(
      value.root,
      'packages/agent/fail-ci.ts',
      `${oversized ? "console.error('x'.repeat(8 * 1024 * 1024 + 1));" : ''} console.log('build stdout marker'); console.error('build stderr marker'); process.exit(7);\n`,
    );
    const request = requestForCI({ ...value.input, context: ciContext, target });
    const base = mkdtempSync(path.join(tmpdir(), 'vida-native-build-failure-'));
    const temporary = path.join(base, 'runner');
    const source = path.join(temporary, 'source');
    const checkout = path.join(base, 'checkout');
    mkdirSync(temporary);
    cpSync(value.root, source, { recursive: true });
    cpSync(value.root, checkout, { recursive: true });
    const commit = 'a'.repeat(40);
    const stdoutFile = path.join(base, 'stdout');
    const stderrFile = path.join(base, 'stderr');

    if (performance.now() >= deadline) {
      outcomeUnknown = true;
      assert.fail('Native build fixture deadline elapsed before child; retain fixture: ' + base);
    }

    const stdoutFd = openSync(stdoutFile, 'wx');
    let result: ReturnType<typeof spawnSync>;

    try {
      result = withWorkspaceDatabaseClose(
        stdoutFd,
        () => {
          const stderrFd = openSync(stderrFile, 'wx');

          return withWorkspaceDatabaseClose(
            stderrFd,
            () =>
              spawnSync(
                process.execPath,
                [
                  path.resolve(import.meta.dir, '../../../tooling/agent/native-ci-delivery.ts'),
                  '--phase',
                  'native-build',
                ],
                {
                  stdio: ['ignore', stdoutFd, stderrFd],
                  timeout: Math.max(1, Math.floor(deadline - performance.now())),
                  env: {
                    ...process.env,
                    ...nativeBuildEnvironment(request, commit),
                    GITHUB_JOB: job,
                    GITHUB_RUN_ID: '123',
                    GITHUB_RUN_ATTEMPT: '1',
                    VIDA_CI_CACHE_ID: '1',
                    VIDA_CI_CACHE_KEY: 'vida-bun-install-v1-lock-bun-' + Bun.version + '-' + 'a'.repeat(64),
                    VIDA_CI_CACHE_REF: 'refs/heads/main',
                    VIDA_CI_CACHE_VERSION: 'inert fixture cache version',
                    VIDA_CI_CACHE_BYTES: '1',
                    VIDA_CI_CACHE_RESTORE: 'miss',
                    VIDA_CI_CACHE_MATCHED_KEY: '',
                    VIDA_CI_CACHE_SAVE: 'confirmed',
                    VIDA_CI_CACHE_SAVE_ACTION: 'success',
                    VIDA_CI_SOURCE_ROOT: source,
                    GITHUB_WORKSPACE: checkout,
                    RUNNER_TEMP: temporary,
                  },
                },
              ),
            closeSync,
            'native build stderr cleanup failed',
          );
        },
        closeSync,
        'native build stdout cleanup failed',
      );
    } catch (error) {
      outcomeUnknown = true;
      throw error;
    }

    if (isUnknownSynchronousChild(result) || performance.now() >= deadline) {
      outcomeUnknown = true;
      assert.fail('UNKNOWN native build child; retain fixture: ' + base);
    }

    const stdout = readFileSync(stdoutFile, 'utf8');
    const stderr = readFileSync(stderrFile, 'utf8');
    assert.equal(result.status, 1, stderr + stdout);
    assert.match(stdout, /"status": "issued"/);

    if (oversized) {
      assert.match(stderr, /Native build diagnostics failed:.*unsafe\/oversized CI file/);
      assert.match(stderr, /build stdout marker/);
    } else {
      assert.match(stdout, /build stdout marker/, stderr);
    }

    assert.match(stderr, /build stderr marker/);
    assert.match(stderr, /Command failed: run ci:pinned/);
    const operationRoot = path.join(temporary, 'vida-ci-operation-123-1');
    assert.equal(existsSync(path.join(operationRoot, 'phases/native-build.intent.json')), true);
    assert.equal(existsSync(path.join(operationRoot, 'phases/native-build.result.json')), false);
  }
});

test('the native producer emits candidate beside the formation result and archive', async () => {
  const value = await fixture();
  const initial: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
  assert.ok(isFixtureRecord(initial));
  write(value.root, 'packages/agent/package.json', {
    ...initial,
    packageManager: `bun@${Bun.version}`,
    engines: { bun: Bun.version, node: '24.0.0' },
  });
  write(value.root, 'packages/agent/.bun-version', Bun.version + '\n');
  const item = await targetCandidateFixture(value.root, 'bun-linux-x64');
  const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
  assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));
  const sourceRoot = path.resolve(import.meta.dir, '../../..');

  const readerEntry = createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve(
    '@openclaw/fs-safe/archive',
  );

  const reader: unknown = await import(readerEntry);
  assert.ok(isArchiveReader(reader), 'qualified archive reader is unavailable');
  const tar = path.join(value.root, descriptor.archive);

  const manifestBytes = await reader.readArchiveEntry(tar, 'package/dist/standalone/manifest.json', {
    kind: 'tar',
    maxBytes: 8 * 1024 * 1024,
  });

  const manifest: unknown = JSON.parse(manifestBytes.toString());
  assert.ok(isFixtureRecord(manifest) && isFixtureRecord(manifest.asset) && isStringValue(manifest.asset.file));

  const asset = await reader.readArchiveEntry(tar, 'package/dist/standalone/' + manifest.asset.file, {
    kind: 'tar',
    maxBytes: 1024 * 1024,
  });

  write(value.root, 'packages/agent/dist/standalone/manifest.json', manifestBytes);
  write(value.root, 'packages/agent/dist/standalone/' + manifest.asset.file, asset);
  const request = requestForCI({ ...value.input, context: ciContext, target: 'bun-linux-x64' });

  const candidate = {
    operation_id: operation,
    version,
    source_binding: request.source_binding,
    pack_metadata: descriptor.pack_metadata,
    archive_sha256: sha(item.bytes),
    manifest_sha256: sha(manifestBytes),
    manifest,
  };

  const base = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-producer-'));
  roots.add(base);
  const temporary = path.join(base, 'runner');
  const source = path.join(temporary, 'source');
  const checkout = path.join(base, 'checkout');
  mkdirSync(temporary);
  cpSync(value.root, source, { recursive: true });
  cpSync(value.root, checkout, { recursive: true });
  const operationRoot = path.join(temporary, 'vida-ci-operation-123-1');
  mkdirSync(operationRoot);
  write(operationRoot, 'candidate.json', candidate);
  write(operationRoot, 'output/vida-agent-' + version + '.tgz', item.bytes);
  write(operationRoot, 'package/dist/standalone/manifest.json', manifestBytes);
  write(operationRoot, 'package/dist/standalone/' + manifest.asset.file, asset);
  const key = 'vida-bun-install-v1-lock-bun-' + Bun.version + '-' + 'a'.repeat(64);
  const cache = { ...dependencyCacheFixture(), key };
  write(operationRoot, 'phases/native-build.result.json', {
    schema: 'VidaCIPhaseResult/v2',
    request_id: request.request_id,
    run_id: '123',
    run_attempt: 1,
    source_binding: request.source_binding,
    archive_sha256: candidate.archive_sha256,
    phase: 'native-build',
    status: 'passed',
    dependency_cache: cache,
  });
  const output = path.join(base, 'github-output');
  writeFileSync(output, '');
  const commit = 'a'.repeat(40);

  const environment = {
    ...process.env,
    ...nativeBuildEnvironment(request, commit),
    GITHUB_JOB: 'native-linux-x64',
    GITHUB_RUN_ID: '123',
    GITHUB_RUN_ATTEMPT: '1',
    VIDA_CI_CACHE_ID: '1',
    VIDA_CI_CACHE_KEY: key,
    VIDA_CI_CACHE_REF: 'refs/heads/main',
    VIDA_CI_CACHE_VERSION: cache.version,
    VIDA_CI_CACHE_BYTES: '1',
    VIDA_CI_CACHE_RESTORE: 'miss',
    VIDA_CI_CACHE_MATCHED_KEY: '',
    VIDA_CI_CACHE_SAVE: 'confirmed',
    VIDA_CI_CACHE_SAVE_ACTION: 'success',
    VIDA_CI_SOURCE_ROOT: source,
    GITHUB_WORKSPACE: checkout,
    RUNNER_TEMP: temporary,
    GITHUB_OUTPUT: output,
  };

  const preload = path.join(base, 'mock-sdk.mjs');
  const sdkOwner = pathToFileURL(path.join(sourceRoot, 'packages/agent/tooling/pack-sdk.ts')).href;
  const producerOwner = path.join(sourceRoot, 'tooling/agent/native-ci-delivery.ts');
  writeFileSync(
    preload,
    `
import { mock } from 'bun:test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
const sdk = await import(${JSON.stringify(sdkOwner)});
mock.module(${JSON.stringify(sdkOwner)}, () => ({
  ...sdk,
  packSdkCompatibility: async ({ destination }) => {
    const archive = path.join(destination, 'fixture-sdk.tgz');
    writeFileSync(archive, 'inert SDK archive');
    return { archive, manifest: { value: { version: ${JSON.stringify(version)} }, bytes: Buffer.from('inert SDK manifest') } };
  }
}));
`,
  );

  const result = spawnSync(
    process.execPath,
    ['--no-env-file', '--no-install', '--preload', preload, producerOwner, '--phase', 'emit-build'],
    {
      env: environment,
      encoding: 'utf8',
    },
  );

  assert.equal(result.status, 0, result.stderr + result.stdout);
  const formationCandidate = path.join(operationRoot, 'output/candidate.json');
  assert.equal(existsSync(formationCandidate), true, 'formation artifact has candidate metadata');
  assert.deepEqual(readFileSync(formationCandidate), readFileSync(path.join(operationRoot, 'candidate.json')));
  assert.equal(existsSync(path.join(operationRoot, 'output/result.json')), true);
  assert.deepEqual(read(operationRoot, 'publication/candidate.json'), readFileSync(formationCandidate));
  assert.deepEqual(read(operationRoot, 'publication/vida-agent-' + version + '.tgz'), item.bytes);
  assert.equal(read(operationRoot, 'publication/sdk-package.tgz').toString(), 'inert SDK archive');
});

test('the approved pair stages provider-bound targets before retarget and formation', async () => {
  const value = await fixture();
  const sourceRoot = path.resolve(import.meta.dir, '../../..');
  const maintained: unknown = JSON.parse(read(sourceRoot, 'packages/agent/package.json').toString());
  const initial: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
  assert.ok(isFixtureRecord(maintained) && isFixtureRecord(maintained.dependencies) && isFixtureRecord(initial));
  write(value.root, 'packages/agent/package.json', {
    ...initial,
    dependencies: { '@openclaw/fs-safe': maintained.dependencies['@openclaw/fs-safe'] },
  });
  write(value.root, 'packages/agent/bun.lock', read(sourceRoot, 'packages/agent/bun.lock'));
  mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
  symlinkSync(
    path.join(sourceRoot, 'packages/agent/node_modules/@openclaw'),
    path.join(value.root, 'packages/agent/node_modules/@openclaw'),
    'dir',
  );
  const inputs = ['packages/agent/lib.js'];

  const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
    const file = '.tmp/' + lane + '-pair-fixture.json';
    write(value.root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

    return {
      lane,
      path: file,
      inputs,
      sha256: sha(read(value.root, file)),
      input_binding: testInputBinding(value.root, inputs),
    };
  });

  write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });

  const readerEntry = createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve(
    '@openclaw/fs-safe/archive',
  );

  const archiveReader: unknown = await import(readerEntry);
  assert.ok(isArchiveReader(archiveReader), 'qualified archive reader is unavailable');
  const workflow = read(value.root, '.github/workflows/agent-native-delivery.yml');
  const commit = 'a'.repeat(40);

  const run = {
    id: 123,
    run_attempt: 1,
    head_sha: commit,
    workflow_id: 374583166,
    path: '.github/workflows/agent-native-delivery.yml',
    event: 'workflow_dispatch',
    status: 'completed',
    conclusion: 'success',
    repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
    head_repository: { id: 1340911900 },
  };

  const jobs = ['linux', 'windows'].map((platform) => ({
    name: 'native-' + platform + '-x64',
    run_id: 123,
    run_attempt: 1,
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-10-04T09:00:00Z',
    completed_at: '2026-10-04T09:01:00Z',
    steps: [{ name: 'native-build', status: 'completed', conclusion: 'success' }],
  }));

  // Producer: the GitHub artifact fixture literals below; every member is a JSON.parse-representable value.
  const artifacts: Record<string, CanonicalJsonValue> = {};
  const selected: Array<{ request_id: string; artifact_id: string; transport_path: string }> = [];

  for (const [index, target] of (['bun-linux-x64', 'bun-windows-x64'] as const).entries()) {
    const item = await targetCandidateFixture(value.root, target);
    const descriptor: unknown = JSON.parse(read(value.root, item.candidatePath).toString());
    assert.ok(isFixtureRecord(descriptor) && isStringValue(descriptor.archive));

    const manifestBytes = await archiveReader.readArchiveEntry(
      path.join(value.root, descriptor.archive),
      'package/dist/standalone/manifest.json',
      { kind: 'tar', maxBytes: 8 * 1024 * 1024 },
    );

    const candidate: CIDeliveryCandidate = {
      operation_id: operation,
      version,
      source_binding: releaseSourceBinding(value.root).source_binding,
      pack_metadata: packMetadata(descriptor.pack_metadata),
      archive_sha256: sha(item.bytes),
      manifest_sha256: sha(manifestBytes),
      manifest: candidateManifest(JSON.parse(manifestBytes.toString())),
    };

    const request = requestForCI({ ...value.input, context: ciContext, target });

    const profile = {
      issuer: 'github-actions',
      repository_id: request.repository_id,
      project_ids: request.project_ids,
      target,
      required_checks: ['native-build'],
    };

    const cache = dependencyCacheFixture();

    const result = encodeCIDeliveryResult({
      request,
      candidate,
      profile,
      observation: {
        issuer: 'github-actions',
        run_id: '123',
        run_attempt: 1,
        conclusion: 'success',
        checks: [{ id: 'native-build', status: 'passed' }],
      },
      dependency_cache: cache,
    });

    const bytes = await new JSZip()
      .file('candidate.json', json(candidate))
      .file('result.json', result)
      .file(candidate.pack_metadata[0]!.filename, item.bytes)
      .generateAsync({ type: 'nodebuffer', compression: 'STORE' });

    const transport = '.tmp/formed-' + index + '.zip';
    write(value.root, transport, bytes);
    const artifactId = String(index + 1);
    artifacts[artifactId] = {
      id: index + 1,
      name: request.request_id + '-1',
      expired: false,
      created_at: '2026-10-04T09:00:30Z',
      digest: 'sha256:' + sha(bytes),
      workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: commit },
    };
    selected.push({ request_id: request.request_id, artifact_id: artifactId, transport_path: transport });
  }

  const stageAndObserve = releaseAssurance.stageApprovedGitHubFormationPair;

  assert.equal(typeof stageAndObserve, 'function');
  const previousFetch = globalThis.fetch;
  globalThis.fetch = mockedFetch(previousFetch, async (input) => {
    const suffix = String(fetchURL(input)).replace('https://api.github.com/repos/pomazanbohdan/vida-stack-lite', '');

    if (suffix === '/actions/runs/123/attempts/1') return Response.json(run);

    if (suffix.includes('/contents/'))
      return Response.json({ encoding: 'base64', content: workflow.toString('base64') });

    if (suffix.includes('/jobs?')) return Response.json({ total_count: jobs.length, jobs });

    if (suffix.startsWith('/actions/artifacts/'))
      return Response.json(artifacts[suffix.slice('/actions/artifacts/'.length)]);
    throw Error('Unexpected provider fixture request');
  });

  try {
    const input = {
      ...value.input,
      version,
      source_commit: commit,
      run_id: '123',
      run_attempt: 1,
      linux: selected[0]!,
      windows: selected[1]!,
      actor: 'isolated fixture controller',
    };

    const before = read(value.root, pending);
    const source = read(value.root, 'packages/agent/lib.js');
    write(value.root, 'packages/agent/lib.js', 'changed source');
    await assert.rejects(stageAndObserve(input), /Source|source/);
    assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
    write(value.root, 'packages/agent/lib.js', source);
    jobs[1]!.conclusion = 'failure';
    await assert.rejects(stageAndObserve(input), /required native job differs/);
    assert.equal(existsSync(path.join(value.root, folder + '/retarget')), false);
    assert.deepEqual(read(value.root, pending), before);
    jobs[1]!.conclusion = 'success';
    const mismatchRoot = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-mismatch-'));
    cpSync(value.root, mismatchRoot, { recursive: true });
    const first = selected[0]!;
    const forgedZip = await new JSZip().loadAsync(read(mismatchRoot, first.transport_path));
    const forgedCandidate = requireCandidate(JSON.parse(await forgedZip.file('candidate.json')!.async('string')));
    forgedCandidate.manifest.payloadId = 'b'.repeat(64);

    const request = requireCIRequest(
      JSON.parse(read(mismatchRoot, folder + '/ci/' + first.request_id + '/request.json').toString()),
    );

    const forgedResult = encodeCIDeliveryResult({
      request,
      candidate: forgedCandidate,
      profile: {
        issuer: 'github-actions',
        repository_id: request.repository_id,
        project_ids: request.project_ids,
        target: request.target,
        required_checks: ['native-build'],
      },
      observation: {
        issuer: 'github-actions',
        run_id: '123',
        run_attempt: 1,
        conclusion: 'success',
        checks: [{ id: 'native-build', status: 'passed' }],
      },
      dependency_cache: dependencyCacheFixture(),
    });

    forgedZip.file('candidate.json', json(forgedCandidate)).file('result.json', forgedResult);
    const forgedBytes = await forgedZip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
    write(mismatchRoot, first.transport_path, forgedBytes);
    const priorArtifact = artifacts['1'];
    assert.ok(isFixtureRecord(priorArtifact));
    artifacts['1'] = { ...priorArtifact, digest: 'sha256:' + sha(forgedBytes) };
    await assert.rejects(stageAndObserve({ ...input, root: mismatchRoot }), /Staged candidate differs/);
    assert.equal(existsSync(path.join(mismatchRoot, folder + '/retarget/candidate/seal.json')), true);
    assert.equal(existsSync(path.join(mismatchRoot, folder + '/retarget/plan.json')), false);
    assert.equal(existsSync(path.join(mismatchRoot, '.agent/work/agent-local-release/formed.json')), false);
    artifacts['1'] = priorArtifact;
    const retainedRoot = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-unknown-'));
    cpSync(value.root, retainedRoot, { recursive: true });
    mkdirSync(path.join(retainedRoot, folder + '/retarget/candidate'), { recursive: true });
    write(retainedRoot, folder + '/retarget/candidate/incomplete', 'retained unknown');
    await assert.rejects(stageAndObserve({ ...input, root: retainedRoot }));
    assert.equal(read(retainedRoot, folder + '/retarget/candidate/incomplete').toString(), 'retained unknown');
    assert.equal(existsSync(path.join(retainedRoot, '.agent/work/agent-local-release/formed.json')), false);
    assert.deepEqual(read(retainedRoot, pending), before);

    const formed = requireFormationResult(
      await releaseLocal.main(
        [
          '--stage-observe-native-pair',
          operation,
          commit,
          '123',
          '1',
          selected[0]!.request_id,
          selected[0]!.artifact_id,
          selected[0]!.transport_path,
          selected[1]!.request_id,
          selected[1]!.artifact_id,
          selected[1]!.transport_path,
          'isolated fixture controller',
        ],
        value.root,
      ),
    );

    assert.equal(formed.schema, 'VidaLocalReleaseFormation/v2');
    assert.equal(formed.targets.length, 2);
    assert.equal(readNativeRetargetCandidate({ ...value.input, published: true }).manifest.target, 'bun-linux-x64');
    assert.equal(
      readNativeRetargetCandidate({ ...value.input, target: 'bun-windows-x64' }).manifest.target,
      'bun-windows-x64',
    );
    assert.equal(existsSync(path.join(value.root, successful)), false);
  } finally {
    globalThis.fetch = previousFetch;
  }
});

test('retarget proof uses the manifest bytes covered by the stage seal', async () => {
  const value = await fixture();
  let complete = false;

  try {
    await value.stage();
    const relative = folder + '/retarget/candidate/payload/dist/standalone/manifest.json';
    const sealed = read(value.root, relative);
    const manifest: unknown = JSON.parse(sealed.toString('utf8'));
    assert.ok(isFixtureRecord(manifest));
    const other = Buffer.from(json({ ...manifest, payloadId: sha('different manifest read') }));
    const readReleaseBytes = releaseBoundary.readReleaseBytes;

    const reread = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((root, file, limit) =>
      root === value.root && file === relative ? other : readReleaseBytes(root, file, limit),
    );

    try {
      assert.equal(readNativeRetargetCandidate(value.input).manifest_sha256, sha(sealed));
    } finally {
      reread.mockRestore();
    }

    write(value.root, relative, other);
    assert.throws(() => readNativeRetargetCandidate(value.input), /candidate stage changed/);
    complete = true;
  } finally {
    if (complete) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
});

test('two target-specific stages retain separate independently validated bytes', async () => {
  const value = await fixture();
  let complete = false;

  try {
    const priorState = read(value.root, folder + '/release.json');
    const priorPending = read(value.root, pending);
    await value.stage();
    const legacy = readNativeRetargetCandidate(value.input);
    assert.throws(() => readNativeRetargetCandidate({ ...value.input, target: 'bun-windows-x64' }));
    const linux = await targetCandidateFixture(value.root, 'bun-linux-x64');
    const windows = await targetCandidateFixture(value.root, 'bun-windows-x64');
    await stageNativeRetargetCandidate({ ...value.input, candidateFile: linux.candidatePath });
    await stageNativeRetargetCandidate({ ...value.input, candidateFile: windows.candidatePath });
    const l = readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' });
    const w = readNativeRetargetCandidate({ ...value.input, target: 'bun-windows-x64' });
    assert.equal(l.manifest.target, 'bun-linux-x64');
    assert.equal(w.manifest.target, 'bun-windows-x64');
    assert.notEqual(l.archive_sha256, w.archive_sha256);
    assert.notEqual(l.manifest.asset.sha256, w.manifest.asset.sha256);
    assert.equal(l.version, w.version);
    assert.equal(l.source_binding, w.source_binding);
    assert.equal(readNativeRetargetCandidate(value.input).candidate_digest, legacy.candidate_digest);
    assert.throws(
      () => readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64', published: true }),
      /published authority/,
    );
    assert.deepEqual(read(value.root, folder + '/release.json'), priorState);
    assert.deepEqual(read(value.root, pending), priorPending);
    write(value.root, pending, {
      schema: 'VidaLocalReleaseState/v1',
      operation_id: operation,
      version: '0.1.3',
      status: 'awaiting_assurance',
    });
    assert.throws(() => readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' }), /not eligible/);
    assert.throws(() => recheckNativeRetargetCandidate(value.root, l), /changed/);
    assert.deepEqual(read(value.root, archive), value.oldBytes);
    complete = true;
  } finally {
    if (complete) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
});

test('target-indexed staging rejects missing and mixed targets and retains failed staging', async () => {
  const value = await fixture();
  let complete = false;

  try {
    const linux = await targetCandidateFixture(value.root, 'bun-linux-x64');

    const invalid = fixtureJSONRecord(
      read(value.root, linux.candidatePath).toString('utf8'),
      'native candidate fixture is malformed',
    );

    delete invalid.target;
    write(value.root, linux.candidatePath, invalid);
    await assert.rejects(stageNativeRetargetCandidate({ ...value.input, candidateFile: linux.candidatePath }));
    assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates')), false);
    await targetCandidateFixture(value.root, 'bun-linux-x64');
    await stageNativeRetargetCandidate({ ...value.input, candidateFile: linux.candidatePath });
    const before = readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' });
    const mixed = await targetCandidateFixture(value.root, 'bun-windows-x64', 'bun-linux-x64');
    await assert.rejects(
      stageNativeRetargetCandidate({ ...value.input, candidateFile: mixed.candidatePath }),
      /candidate manifest target differs/,
    );
    assert.equal(
      readNativeRetargetCandidate({ ...value.input, target: 'bun-linux-x64' }).candidate_digest,
      before.candidate_digest,
    );
    assert.throws(() => readNativeRetargetCandidate({ ...value.input, target: 'bun-windows-x64' }));
    assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates/bun-windows-x64')), true);
    assert.deepEqual(read(value.root, archive), value.oldBytes);
    complete = true;
  } finally {
    if (complete) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
});

test('staging rejects invalid member sizes at metadata parsing before reservation', async () => {
  const value = await fixture();
  let complete = false;

  try {
    const selected = await targetCandidateFixture(value.root, 'bun-linux-x64');
    const candidate: unknown = JSON.parse(read(value.root, selected.candidatePath).toString('utf8'));
    assert.ok(isObjectValue(candidate) && candidate !== null);
    assert.ok('pack_metadata' in candidate);
    const [entry] = releaseBoundary.parseReleasePackMetadata(candidate.pack_metadata);
    const journal = read(value.root, folder + '/release.json');

    for (const size of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
      write(value.root, selected.candidatePath, {
        ...candidate,
        pack_metadata: [
          { ...entry, files: entry.files.map((file, index) => (index === 0 ? { ...file, size } : file)) },
        ],
      });
      await assert.rejects(
        stageNativeRetargetCandidate({ ...value.input, candidateFile: selected.candidatePath }),
        /release pack file metadata invalid/,
      );
    }

    assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates')), false);
    assert.deepEqual(read(value.root, folder + '/release.json'), journal);
    complete = true;
  } finally {
    if (complete) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
});

test('target-indexed staging rejects a different version or Source before reserving', async () => {
  for (const mismatch of ['version', 'source_binding'] as const) {
    const value = await fixture();
    let complete = false;

    try {
      const selected = await targetCandidateFixture(value.root, 'bun-linux-x64');
      const record: unknown = JSON.parse(read(value.root, selected.candidatePath).toString('utf8'));
      assert.ok(isFixtureRecord(record));
      const changed = { ...record, [mismatch]: mismatch === 'version' ? '0.1.3' : 'f'.repeat(64) };
      write(value.root, selected.candidatePath, changed);
      const original = read(value.root, folder + '/release.json');
      await assert.rejects(stageNativeRetargetCandidate({ ...value.input, candidateFile: selected.candidatePath }));
      assert.equal(existsSync(path.join(value.root, folder, 'retarget/candidates')), false);
      assert.deepEqual(read(value.root, folder + '/release.json'), original);
      assert.deepEqual(read(value.root, archive), value.oldBytes);
      complete = true;
    } finally {
      if (complete) {
        rmSync(value.root, { recursive: true, force: true });
        roots.delete(value.root);
      }
    }
  }
});

test('local pack qualification uses current local test evidence without granting CI or install authority', async () => {
  const value = await fixture();
  let complete = false;

  try {
    const inputs = ['packages/agent/lib.js'];
    const lanes = ['retained-behavior', 'static', 'release-local'];

    const tests = lanes.map((lane) => {
      const file = '.tmp/' + lane + '-fixture.json';
      const log = { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' };
      write(value.root, file, log);

      return {
        lane,
        path: file,
        inputs,
        sha256: sha(read(value.root, file)),
        input_binding: testInputBinding(value.root, inputs),
      };
    });

    write(value.root, folder + '/tests.json', { operation_id: operation, version, tests });
    const expected = releaseSourceBinding(value.root).source_binding;
    assert.deepEqual(await verifyLocalPackTests({ ...value.input, version }), { source_binding: expected });
    await assert.rejects(verifyLocalReleaseAssurance({ ...value.input, version }), /CI evidence invalid/);
    write(value.root, '.tmp/static-fixture.json', {
      exit_code: 1,
      command: 'fixture',
      started_at: 'fixture',
      completed_at: 'fixture',
    });
    await assert.rejects(verifyLocalPackTests({ ...value.input, version }), /missing, failed or bound/);
    assert.deepEqual(read(value.root, archive), value.oldBytes);
    complete = true;
  } finally {
    if (complete) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
});

const sdkPackManifestExtra = {
  files: ['lib.js', 'dist/src/index.js'],
  scripts: {},
  main: './lib.js',
  types: './lib.js',
  engines: { bun: '1.4.5', node: '24.0.0', npm: '12.x' },
  dependencies: {},
};

test('SDK pack refuses archive corruption during requalification before recording packed bytes', async () => {
  const { root, input } = await fixture();
  const packageRoot = path.join(root, 'packages/agent');
  const original: unknown = JSON.parse(read(root, 'packages/agent/package.json').toString('utf8'));
  assert.ok(isFixtureRecord(original));
  write(root, 'packages/agent/package.json', {
    ...original,
    ...sdkPackManifestExtra,
    packageManager: `bun@${Bun.version}`,
  });
  write(root, 'packages/agent/.bun-version', Bun.version + '\n');
  mkdirSync(path.join(packageRoot, 'node_modules'));
  symlinkSync(
    path.resolve(import.meta.dir, '../node_modules/tar'),
    path.join(packageRoot, 'node_modules/tar'),
    process.platform === 'win32' ? 'junction' : 'dir',
  );
  const pendingBefore = read(root, pending);
  write(root, folder + '/release.json', pendingBefore);
  const inputs = ['packages/agent/lib.js'];

  const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
    const file = `.tmp/${lane}-pack-proof.json`;
    write(root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

    return { lane, path: file, inputs, sha256: sha(read(root, file)), input_binding: testInputBinding(root, inputs) };
  });

  write(root, folder + '/tests.json', { operation_id: operation, version, tests });

  const contents = {
    'package/package.json': sdkCompatibilityManifest({ root: packageRoot }).bytes,
    'package/lib.js': read(root, 'packages/agent/lib.js'),
  };

  const packed = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

  const files = Object.entries(contents).map(([name, bytes]) => ({
    path: name.slice('package/'.length),
    size: bytes.length,
  }));

  let qualificationCount = 0;
  await assert.rejects(
    executeRelease({
      ...input,
      packOnly: true,
      distribution: 'npm',
      command: async (_command, args) => {
        assert.ok(args.includes('--pack'));
        write(root, archive, packed);

        return json(metadata(packed, files));
      },
      qualify: async (request) => {
        const qualification = await verifyLocalPackTests(request);

        if (++qualificationCount === 2) write(root, archive, packed.subarray(0, packed.length - 8));

        return qualification;
      },
    }),
  );
  assert.equal(qualificationCount, 2);
  const journal = releaseState(path.join(root, folder, 'release.json'));
  assert.equal(journal.status, 'failed');
  assert.equal(journal.tarball_sha256, undefined);
  assert.equal(journal.pack_metadata, undefined);
  assert.match(String(journal.error), /archive integrity differs/);
  assert.deepEqual(read(root, pending), pendingBefore);
});

test('sealed committed successor publishes the SDK package and refuses reuse on custody drift', async () => {
  const value = await preparedNativePairFixture(sdkPackManifestExtra);
  let complete = false;

  try {
    const { root, input } = value;
    const selectedVersion = '0.1.3';
    write(root, 'packages/agent/package.json', Buffer.from(value.recipe.manifest_after, 'base64'));
    const finalCommit = commitFixture(root);
    const repoRoot = path.resolve(import.meta.dir, '../../..');
    mkdirSync(path.join(root, 'packages/agent/node_modules'), { recursive: true });
    symlinkSync(
      path.join(repoRoot, 'packages/agent/node_modules/tar'),
      path.join(root, 'packages/agent/node_modules/tar'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const pair = await ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit });
    assert.equal(pair.linux.source_binding, value.recipe.expected_source_binding);
    const inputs = ['packages/agent/lib.js'];

    const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = '.tmp/' + lane + '-sealed-pack.json';
      write(root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

      return {
        lane,
        path: file,
        inputs,
        sha256: sha(read(root, file)),
        input_binding: testInputBinding(root, inputs),
      };
    });

    write(root, '.agent/work/agent-local-release/' + input.operation + '/tests.json', {
      operation_id: input.operation,
      version: selectedVersion,
      tests,
    });
    const tarballPath = '.tmp/releases/' + input.operation + '/vida-agent-' + selectedVersion + '.tgz';
    const sdkPackage = '.tmp/releases/' + input.operation + '/sdk-package';
    const sdk = sdkCompatibilityManifest({ root: path.join(root, 'packages/agent') }).bytes;
    let buildCalls = 0;
    let packCalls = 0;

    const command: typeof runCommand = async (_command, args, options) => {
      if (isStringValue(args[0]) && args[0].endsWith('build-package.ts')) {
        buildCalls++;
        assert.equal(existsSync(path.join(root, sdkPackage)), false);
        const packageRoot = options?.cwd;
        assert.ok(isStringValue(packageRoot));
        const distFile = path.join(packageRoot, 'dist', 'src', 'index.js');
        mkdirSync(path.dirname(distFile), { recursive: true });
        writeFileSync(distFile, 'export {};\n');
        const secondFile = path.join(packageRoot, 'dist', 'src', 'second.js');
        writeFileSync(secondFile, 'export const second = 1;\n');
        const manifestBytes = readFileSync(path.join(packageRoot, 'package.json'));
        const outputBytes = readFileSync(distFile);

        const receipt = {
          schema: 'CandidatePackageBuild/v1',
          version: selectedVersion,
          declared_node_engine: '24.0.0',
          declaration_runtime: 'bun',
          bun_version: readPin(packageRoot),
          production_entrypoints: ['dist/src/index.js'],
          test_issuers_shipped: false,
          schemas: 1,
          inputs: [{ path: 'package.json', bytes: manifestBytes.length, sha256: sha(manifestBytes) }],
          outputs: [
            { path: 'dist/src/index.js', bytes: outputBytes.length, sha256: sha(outputBytes) },
            {
              path: 'dist/src/second.js',
              bytes: readFileSync(secondFile).length,
              sha256: sha(readFileSync(secondFile)),
            },
          ],
          dependency_custody: 'fixture',
        };

        writeFileSync(path.join(packageRoot, 'dist', 'sdk-formation.json'), json(receipt));

        return '{}';
      }

      assert.ok(args.includes('--pack'));
      packCalls++;
      const packRoot = options?.cwd;
      assert.ok(isStringValue(packRoot));
      assert.equal(packRoot, path.join(root, sdkPackage));

      const contents = {
        'package/package.json': sdk,
        'package/lib.js': readFileSync(path.join(packRoot, 'lib.js')),
      };

      const tarball = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());
      write(root, tarballPath, tarball);

      const files = Object.entries(contents).map(([name, data]) => ({
        path: name.slice('package/'.length),
        size: data.length,
      }));

      return json(metadata(tarball, files, selectedVersion));
    };

    const journalFile = '.agent/work/agent-local-release/' + input.operation + '/release.json';
    const pendingBefore = read(root, pending);

    const pack = () =>
      executeRelease({
        root,
        operation: input.operation,
        packOnly: true,
        distribution: 'npm',
        qualify: verifyLocalPackTests,
        command,
        env: process.env,
      });

    const sourceRead = releaseBoundary.readReleaseBytes;
    const stageReads = new Map<string, number>();
    const retainedReads = new Map<string, number>();
    let legacyStageReads = 0;

    const readWitness = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
      if (String(args[0]).includes('sdk-package-') && ['dist/src/index.js', 'dist/src/second.js'].includes(args[1]))
        stageReads.set(args[1], (stageReads.get(args[1]) ?? 0) + 1);

      if (args[0] === path.join(root, sdkPackage) && ['dist/src/index.js', 'dist/src/second.js'].includes(args[1]))
        retainedReads.set(args[1], (retainedReads.get(args[1]) ?? 0) + 1);

      return sourceRead(...args);
    });

    const originalFileRead = nodeFs.readFileSync;

    // SAFETY: spy delegates to the original readFileSync and only alters the targeted path; the overloaded signature cannot express the synthetic return.
    const legacyWitness = spyOn(nodeFs, 'readFileSync').mockImplementation(((
      ...args: Parameters<typeof nodeFs.readFileSync>
    ) => {
      const file = String(args[0]).replaceAll('\\', '/');

      if (file.includes('sdk-package-') && /\/dist\/src\/(index|second)\.js$/.test(file)) legacyStageReads++;

      return originalFileRead(...args);
    }) as typeof nodeFs.readFileSync);

    let result: Awaited<ReturnType<typeof pack>>;

    try {
      result = await pack();
    } finally {
      legacyWitness.mockRestore();
      readWitness.mockRestore();
    }

    assert.equal(stageReads.get('dist/src/index.js'), 1);
    assert.equal(stageReads.get('dist/src/second.js'), 1);
    assert.equal(retainedReads.get('dist/src/index.js'), 1);
    assert.equal(retainedReads.get('dist/src/second.js'), 1);
    assert.equal(legacyStageReads, 0);
    console.error('SDK_DIST_READS stage_each=1 post_pack_each=1 stage_legacy=0');
    assert.equal(result.status, 'awaiting_assurance');
    const journalBytes = read(root, journalFile);
    const journal: unknown = JSON.parse(journalBytes.toString('utf8'));
    assert.ok(isObjectValue(journal) && journal !== null && 'source_binding' in journal);
    assert.equal(journal.source_binding, value.recipe.expected_source_binding);
    assert.deepEqual(read(root, pending), pendingBefore);
    assert.ok(existsSync(path.join(root, tarballPath)));
    assert.ok(existsSync(path.join(root, sdkPackage, 'dist', 'sdk-formation.json')));
    const tarballBytes = read(root, tarballPath);
    const firstOutput = path.join(root, sdkPackage, 'dist/src/index.js');
    const firstBytes = readFileSync(firstOutput);

    const assertCustody = async () => {
      await assert.rejects(pack(), /SDK package custody differs; preserve UNKNOWN/);
      assert.deepEqual(read(root, journalFile), journalBytes);
      assert.deepEqual(read(root, pending), pendingBefore);
      assert.deepEqual(read(root, tarballPath), tarballBytes);
    };

    try {
      writeFileSync(firstOutput, Buffer.alloc(firstBytes.length, 120));
      await assertCustody();
    } finally {
      writeFileSync(firstOutput, firstBytes);
    }

    try {
      writeFileSync(firstOutput, Buffer.concat([firstBytes, Buffer.from('x')]));
      await assertCustody();
    } finally {
      writeFileSync(firstOutput, firstBytes);
    }

    try {
      nodeFs.truncateSync(firstOutput, 64 * 1024 * 1024 + 1);
      await assertCustody();
    } finally {
      writeFileSync(firstOutput, firstBytes);
    }

    const extra = path.join(root, sdkPackage, 'dist/src/extra.js');

    try {
      writeFileSync(extra, 'unexpected');
      await assertCustody();
    } finally {
      rmSync(extra, { force: true });
    }

    const held = firstOutput + '.held';

    try {
      renameSync(firstOutput, held);
      await assertCustody();
    } finally {
      renameSync(held, firstOutput);
    }

    try {
      renameSync(firstOutput, held);
      nodeFs.linkSync(held, firstOutput);
      await assertCustody();
    } finally {
      rmSync(firstOutput, { force: true });
      renameSync(held, firstOutput);
    }

    const srcDir = path.join(root, sdkPackage, 'dist/src');
    const heldDir = path.join(root, '.tmp/held-sdk-src');

    try {
      renameSync(srcDir, heldDir);
      symlinkSync(heldDir, srcDir, process.platform === 'win32' ? 'junction' : 'dir');
      await assertCustody();
    } finally {
      rmSync(srcDir, { force: true });
      renameSync(heldDir, srcDir);
    }

    const sdkRoot = path.join(root, sdkPackage);
    const heldRoot = path.join(root, '.tmp/held-sdk-root');

    try {
      renameSync(sdkRoot, heldRoot);
      symlinkSync(heldRoot, sdkRoot, process.platform === 'win32' ? 'junction' : 'dir');
      await assertCustody();
    } finally {
      rmSync(sdkRoot, { force: true });
      renameSync(heldRoot, sdkRoot);
    }

    const heldMidScan = path.join(root, '.tmp/held-sdk-output');

    for (const change of ['output', 'membership', 'removal'] as const) {
      let injected = false;

      const drift = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
        const bytes = sourceRead(...args);

        if (!injected && args[0] === path.join(root, sdkPackage) && args[1] === 'dist/src/second.js') {
          injected = true;

          if (change === 'output') writeFileSync(firstOutput, Buffer.alloc(firstBytes.length, 121));
          else if (change === 'membership') writeFileSync(extra, 'added during scan');
          else renameSync(firstOutput, heldMidScan);
        }

        return bytes;
      });

      try {
        await assertCustody();
        assert.ok(injected);
      } finally {
        drift.mockRestore();

        if (existsSync(heldMidScan)) renameSync(heldMidScan, firstOutput);
        writeFileSync(firstOutput, firstBytes);
        rmSync(extra, { force: true });
      }
    }

    let lateOutputReads = 0;
    let lateDriftInjected = false;

    const lateDrift = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...args) => {
      const bytes = sourceRead(...args);

      if (args[0] === sdkRoot && args[1] === 'dist/src/index.js') lateOutputReads++;

      if (!lateDriftInjected && lateOutputReads === 1 && args[1] === 'packages/agent/package.json') {
        lateDriftInjected = true;
        writeFileSync(firstOutput, Buffer.alloc(firstBytes.length, 122));
      }

      return bytes;
    });

    try {
      await assertCustody();
      assert.ok(lateDriftInjected);
      assert.equal(lateOutputReads, 1, 'sealed input checking must not leave output drift to the post-pack pass');
    } finally {
      lateDrift.mockRestore();
      writeFileSync(firstOutput, firstBytes);
    }

    const link = path.join(root, sdkPackage, 'node_modules');
    renameSync(link, link + '.retained');

    try {
      await assert.rejects(pack(), /SDK package custody differs; preserve UNKNOWN.*node_modules/);
    } finally {
      renameSync(link + '.retained', link);
    }

    assert.deepEqual(read(root, journalFile), journalBytes);
    assert.deepEqual(read(root, pending), pendingBefore);
    assert.deepEqual(read(root, tarballPath), tarballBytes);
    assert.equal(buildCalls, 1);
    assert.equal(packCalls, 1);
    complete = true;
  } finally {
    if (complete) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
});

test('sealed committed successor refuses unavailable inputs and incomplete SDK publication', async () => {
  const value = await preparedNativePairFixture(sdkPackManifestExtra);
  let complete = false;

  try {
    const { root, input } = value;
    const selectedVersion = '0.1.3';
    write(root, 'packages/agent/package.json', Buffer.from(value.recipe.manifest_after, 'base64'));
    const finalCommit = commitFixture(root);
    await ciEvidence.issueApprovedNativePair({ ...input, commit: finalCommit });
    const inputs = ['packages/agent/lib.js'];

    const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = '.tmp/' + lane + '-sealed-denied.json';
      write(root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

      return {
        lane,
        path: file,
        inputs,
        sha256: sha(read(root, file)),
        input_binding: testInputBinding(root, inputs),
      };
    });

    write(root, '.agent/work/agent-local-release/' + input.operation + '/tests.json', {
      operation_id: input.operation,
      version: selectedVersion,
      tests,
    });
    const journalFile = '.agent/work/agent-local-release/' + input.operation + '/release.json';
    const pendingBefore = read(root, pending);
    const dependencies = path.join(root, 'packages/agent/node_modules');
    mkdirSync(dependencies);
    const journalBeforeBuild = read(root, journalFile);
    await assert.rejects(
      executeRelease({
        root,
        operation: input.operation,
        packOnly: true,
        distribution: 'npm',
        qualify: verifyLocalPackTests,
        env: process.env,
        command: async (_command, args, options) => {
          assert.ok(args[0]?.endsWith('build-package.ts'));
          assert.ok(isStringValue(options?.cwd));
          write(options.cwd, 'fixture.txt', 'changed unpackaged Source\n');

          return '{}';
        },
      }),
      /SDK package custody differs; preserve UNKNOWN.*Source inventory differs/,
    );
    assert.deepEqual(read(root, journalFile), journalBeforeBuild);
    assert.equal(existsSync(path.join(root, '.tmp/releases', input.operation, 'sdk-package')), false);
    renameSync(dependencies, dependencies + '.fixture');

    const command: typeof runCommand = async () => {
      throw new Error('pack owner must not run without qualified SDK inputs');
    };

    await assert.rejects(
      executeRelease({
        root,
        operation: input.operation,
        packOnly: true,
        distribution: 'npm',
        qualify: verifyLocalPackTests,
        command,
        env: process.env,
      }),
      /dependency inputs are unavailable/,
    );
    assert.deepEqual(read(root, pending), pendingBefore);
    const journal: unknown = JSON.parse(read(root, journalFile).toString('utf8'));
    assert.ok(isObjectValue(journal) && journal !== null && 'error' in journal);
    assert.match(String(journal.error), /dependency inputs are unavailable/);
    assert.equal(existsSync(path.join(root, '.tmp/releases', input.operation, 'sdk-package')), false);
    assert.equal(existsSync(path.join(root, '.tmp/releases', input.operation, 'pack.json')), false);
    assert.equal(
      existsSync(path.join(root, '.tmp/releases', input.operation, 'vida-agent-' + selectedVersion + '.tgz')),
      false,
    );
    complete = true;
  } finally {
    if (complete) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
});

async function formationPairCase(
  caseName:
    | 'integration'
    | 'provider'
    | 'cardinality'
    | 'commit'
    | 'failed'
    | 'mixed-version'
    | 'mixed-source'
    | 'duplicate'
    | 'drift'
    | 'job'
    | 'success'
    | 'integrity'
    | 'assurance'
    | 'ordinary-install'
    | 'ordinary-retry'
    | 'admission-conflict',
) {
  const value = await fixture();
  let complete = false;

  try {
    if (caseName === 'integration') rmSync(path.join(value.root, '.agent'), { recursive: true });
    const originalManifest: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString('utf8'));
    assert.ok(isFixtureRecord(originalManifest));
    const sourceRoot = path.resolve(import.meta.dir, '../../..');
    const maintainedManifest: unknown = JSON.parse(read(sourceRoot, 'packages/agent/package.json').toString('utf8'));
    assert.ok(isObjectValue(maintainedManifest) && maintainedManifest !== null && 'dependencies' in maintainedManifest);
    const maintainedDependenciesValue: unknown = maintainedManifest.dependencies;

    if (!isStringRecord(maintainedDependenciesValue)) throw new Error('maintained manifest dependencies are malformed');
    const maintainedDependencies = maintainedDependenciesValue;
    assert.ok('devDependencies' in maintainedManifest);
    const maintainedDevDependenciesValue: unknown = maintainedManifest.devDependencies;

    if (!isStringRecord(maintainedDevDependenciesValue))
      throw new Error('maintained manifest devDependencies are malformed');
    const maintainedDevDependencies = maintainedDevDependenciesValue;
    write(value.root, 'packages/agent/package.json', {
      ...originalManifest,
      packageManager: `bun@${Bun.version}`,
      scripts: {},
      dependencies: { '@openclaw/fs-safe': maintainedDependencies['@openclaw/fs-safe'] },
      devDependencies: { tar: maintainedDevDependencies.tar },
      engines: { bun: Bun.version, node: '24.0.0', npm: '12.x' },
    });
    write(value.root, 'packages/agent/.bun-version', Bun.version + '\n');
    write(value.root, 'packages/agent/bun.lock', read(sourceRoot, 'packages/agent/bun.lock'));
    mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
    symlinkSync(
      path.join(sourceRoot, 'packages/agent/node_modules/@openclaw'),
      path.join(value.root, 'packages/agent/node_modules/@openclaw'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    symlinkSync(
      path.join(sourceRoot, 'packages/agent/node_modules/tar'),
      path.join(value.root, 'packages/agent/node_modules/tar'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    assert.equal(
      createRequire(path.join(value.root, 'packages/agent/package.json')).resolve('tar'),
      createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve('tar'),
    );

    const installedTar: unknown = createRequire(path.join(value.root, 'packages/agent/package.json'))(
      'tar/package.json',
    );

    assert.ok(isObjectValue(installedTar) && installedTar !== null && 'version' in installedTar);
    assert.equal(installedTar.version, maintainedDevDependencies.tar);

    const prepared =
      caseName === 'integration' ? await prepareRelease(value.root) : { version, operation_id: operation };

    assert.ok(prepared);

    if (caseName === 'integration') assert.equal(prepared.version, '0.1.3');
    const current = { root: value.root, operation: prepared.operation_id };
    const selectedVersion = prepared.version;
    const releaseFolder = '.agent/work/agent-local-release/' + prepared.operation_id;
    const tarballPath = '.tmp/releases/' + prepared.operation_id + '/vida-agent-' + selectedVersion + '.tgz';
    const initial = read(value.root, releaseFolder + '/release.json');
    const inputs = ['packages/agent/lib.js'];

    const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
      const file = '.tmp/' + lane + '-pack-fixture.json';
      write(value.root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

      return {
        lane,
        path: file,
        inputs,
        sha256: sha(read(value.root, file)),
        input_binding: testInputBinding(value.root, inputs),
      };
    });

    write(value.root, releaseFolder + '/tests.json', {
      operation_id: prepared.operation_id,
      version: selectedVersion,
      tests,
    });

    if (caseName === 'integration') {
      let calls = 0;
      const sdk = sdkCompatibilityManifest({ root: path.join(value.root, 'packages/agent') }).bytes;
      const contents = { 'package/package.json': sdk, 'package/lib.js': read(value.root, 'packages/agent/lib.js') };
      const tarball = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

      const files = Object.entries(contents).map(([name, data]) => ({
        path: name.slice('package/'.length),
        size: data.length,
      }));

      const pack = metadata(tarball, files, selectedVersion);

      const command: typeof runCommand = async (_command, args) => {
        calls++;
        assert.ok(args.includes('--pack'));
        write(value.root, tarballPath, tarball);

        return json(pack);
      };

      await assert.rejects(
        executeRelease({
          ...current,
          packOnly: true,
          distribution: 'npm',
          qualify: verifyLocalReleaseTests,
          command,
          npmCli: import.meta.filename,
        }),
        /trusted controller observation/,
      );
      assert.equal(calls, 0);
      write(value.root, releaseFolder + '/release.json', initial);

      const result = await executeRelease({
        ...current,
        packOnly: true,
        distribution: 'npm',
        qualify: verifyLocalPackTests,
        command,
        npmCli: import.meta.filename,
      });

      assert.equal(result.status, 'awaiting_assurance');
      assert.equal(calls, 1);
      assert.deepEqual(read(value.root, tarballPath), tarball);
      await assert.rejects(
        verifyLocalReleaseAssurance({ ...current, version: selectedVersion }),
        /CI evidence invalid/,
      );
      await assert.rejects(
        executeRelease({
          ...current,
          distribution: 'npm',
          qualify: verifyLocalPackTests,
          npmCli: import.meta.filename,
        }),
        /SDK archives are library-only/,
      );
      assert.equal(calls, 1);
    }

    if (caseName === 'ordinary-install')
      write(value.root, 'packages/agent/instructions/development-lifecycle.md', 'fixture instruction\n');

    const primaryTarget =
      caseName === 'ordinary-install' && process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';

    const peerTarget = primaryTarget === 'bun-linux-x64' ? 'bun-windows-x64' : 'bun-linux-x64';

    const primary = await targetCandidateFixture(
      value.root,
      primaryTarget,
      primaryTarget,
      prepared.operation_id,
      selectedVersion,
    );

    const primaryRaw: unknown = JSON.parse(read(value.root, primary.candidatePath).toString('utf8'));

    if (!isFixtureRecord(primaryRaw)) throw new Error('primary native candidate fixture is malformed');
    const { target: _target, ...primaryFields } = primaryRaw;
    const primaryFile = '.tmp/primary-native.json';
    write(value.root, primaryFile, { ...primaryFields, schema: 'VidaNativeRetargetCandidate/v1' });
    await stageNativeRetargetCandidate({ ...current, candidateFile: primaryFile });

    const peer = await targetCandidateFixture(
      value.root,
      peerTarget,
      peerTarget,
      prepared.operation_id,
      selectedVersion,
    );

    await stageNativeRetargetCandidate({ ...current, candidateFile: peer.candidatePath });

    if (caseName === 'integration') {
      await planReleaseRetarget({ ...current, actor: 'isolated fixture controller' });
      await applyReleaseRetarget(current);
      assert.equal(readNativeRetargetCandidate({ ...current, published: true }).manifest.target, 'bun-linux-x64');
      assert.equal(
        readNativeRetargetCandidate({ ...current, target: 'bun-windows-x64' }).manifest.target,
        'bun-windows-x64',
      );
      const beforeDeniedInstall = read(value.root, releaseFolder + '/release.json');
      let installCalls = 0;

      const denyInstall: typeof runCommand = async () => {
        installCalls++;
        throw new Error('Native install must not run without CI');
      };

      await assert.rejects(
        executeRelease({ ...current, qualify: verifyLocalReleaseAssurance, command: denyInstall }),
        /Install basis is unavailable or changed/,
      );
      assert.equal(installCalls, 0);
      const deniedJournal = read(value.root, releaseFolder + '/release.json');
      assert.deepEqual(deniedJournal, beforeDeniedInstall);
      const denied: unknown = JSON.parse(deniedJournal.toString('utf8'));
      assert.ok(isFixtureRecord(denied));

      if (!isFixtureRecord(denied)) throw new Error('denied release journal must be an object');
      assert.notEqual(denied.install_started, true);
      assert.equal(existsSync(path.join(value.root, '.agent/work/agent-local-release/successful.json')), false);
      write(value.root, '.tmp/denied-native-install.json', deniedJournal);
      write(value.root, releaseFolder + '/release.json', beforeDeniedInstall);
      complete = true;

      return;
    }

    const candidate = readNativeRetargetCandidate(current);
    write(value.root, tarballPath, primary.bytes);
    const journal = releaseState(path.join(value.root, releaseFolder, 'release.json'));
    write(
      value.root,
      releaseFolder + '/release.json',
      parseReleaseState({
        ...journal,
        status: ['assurance', 'success', 'ordinary-install', 'ordinary-retry', 'admission-conflict'].includes(caseName)
          ? 'awaiting_assurance'
          : 'running',
        source_binding: candidate.source_binding,
        pack_metadata: candidate.pack_metadata,
        tarball_sha256: candidate.archive_sha256,
      }),
    );
    const context = { schema: 'ProjectContext/v1', repository_id: 'vida-agent', project_ids: ['agent'] };

    const targets: Parameters<typeof verifyCIDeliveryFormationPair>[0]['targets'] = (
      ['bun-linux-x64', 'bun-windows-x64'] as const
    ).map((target, index) => {
      const request = recordCIDeliveryRequest({ ...current, context, target });

      const profile = {
        issuer: 'github-actions',
        repository_id: request.repository_id,
        project_ids: request.project_ids,
        target,
        required_checks: ['native-build'],
        github: {
          repository: 'pomazanbohdan/vida-stack-lite',
          repository_id: 123,
          workflow_id: 456,
          source_commit: 'a'.repeat(40),
          workflow_path: '.github/workflows/agent-native-delivery.yml',
          workflow_sha256: 'b'.repeat(64),
          job: target,
          steps: [{ id: 'native-build', name: 'native-build' }],
        },
      };

      return {
        target,
        request_id: request.request_id,
        profile,
        observe: async ({ request, candidate }) => {
          const checks = [{ id: 'native-build', status: 'passed' }];
          const key = `vida-bun-install-v1-main-bun-${Bun.version}-${'a'.repeat(64)}`;

          const result_bytes = encodeCIDeliveryResult({
            request,
            candidate,
            profile,
            observation: { issuer: 'github-actions', run_id: '123', run_attempt: 1, conclusion: 'success', checks },
            dependency_cache: {
              id: 1,
              key,
              ref: 'refs/heads/main',
              version: 'v1',
              size_in_bytes: 1,
              restore: 'hit',
              matched_key: key,
              save: 'confirmed',
              save_action: 'skipped',
            },
          });

          return {
            schema: 'VidaCIDeliveryObservation/v1',
            issuer: 'github-actions',
            run_id: '123',
            run_attempt: 1,
            artifact_id: String(index + 1),
            conclusion: 'success',
            checks,
            result_bytes,
          };
        },
      };
    });

    const formedPath = path.join(value.root, '.agent/work/agent-local-release/formed.json');
    const oldFetch = globalThis.fetch;

    if (caseName === 'provider') {
      let providerCalls = 0;
      globalThis.fetch = mockedFetch(oldFetch, async (input) => {
        providerCalls++;
        assert.equal(
          String(fetchURL(input)),
          'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/actions/runs/123/attempts/1',
        );

        return new Response(
          JSON.stringify({
            id: 123,
            run_attempt: 1,
            head_sha: 'a'.repeat(40),
            workflow_id: 374583166,
            path: '.github/workflows/agent-native-delivery.yml',
            event: 'workflow_dispatch',
            status: 'in_progress',
            conclusion: null,
            repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
            head_repository: { id: 1340911900 },
          }),
        );
      });

      try {
        await assert.rejects(
          verifyApprovedGitHubFormationPair({
            ...current,
            version: selectedVersion,
            source_commit: 'a'.repeat(40),
            run_id: '123',
            run_attempt: 1,
            linux: { request_id: targets[0]!.request_id, artifact_id: '1', transport_path: '.tmp/linux.zip' },
            windows: { request_id: targets[1]!.request_id, artifact_id: '2', transport_path: '.tmp/windows.zip' },
          }),
          /provider run response malformed|run\/attempt\/workflow differs/,
        );
      } finally {
        globalThis.fetch = oldFetch;
      }

      assert.equal(providerCalls, 1);
      assert.equal(existsSync(formedPath), false);
      complete = true;

      return;
    }

    if (caseName === 'cardinality') {
      await assert.rejects(
        verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets: targets.slice(0, 1) } }),
        /two target/,
      );
      assert.equal(existsSync(formedPath), false);
      complete = true;

      return;
    }

    if (caseName === 'commit') {
      const mismatchedCommit = [...targets];
      const second = mismatchedCommit[1];
      assert.ok(second?.profile.github);
      mismatchedCommit[1] = {
        ...second,
        profile: { ...second.profile, github: { ...second.profile.github, source_commit: 'e'.repeat(40) } },
      };
      await assert.rejects(
        verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets: mismatchedCommit } }),
        /provider run/,
      );
      assert.equal(existsSync(formedPath), false);
      complete = true;

      return;
    }

    if (caseName === 'failed') {
      const failed = targets[1];
      assert.ok(failed);
      const failedTargets = [...targets];
      failedTargets[1] = {
        ...failed,
        observe: async (input) => ({ ...(await failed.observe(input)), conclusion: 'failed' }),
      };
      await assert.rejects(
        verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets: failedTargets } }),
        /actual complete controller observation/,
      );
      assert.equal(existsSync(formedPath), false);
      await assert.rejects(
        verifyLocalReleaseAssurance({ ...current, version: selectedVersion, ci: { targets: failedTargets } }),
        /actual complete controller observation/,
      );
      complete = true;

      return;
    }

    if (caseName === 'mixed-version' || caseName === 'mixed-source') {
      const failed = targets[1];
      assert.ok(failed);

      for (const field of [caseName === 'mixed-version' ? 'version' : 'source_binding'] as const) {
        const mixedTargets = [...targets];
        mixedTargets[1] = {
          ...failed,
          observe: async (input) => {
            const observed = await failed.observe(input);
            const parsed: unknown = JSON.parse(observed.result_bytes.toString('utf8'));
            assert.ok(isFixtureRecord(parsed));

            return {
              ...observed,
              result_bytes: Buffer.from(json({ ...parsed, [field]: field === 'version' ? '0.1.4' : 'f'.repeat(64) })),
            };
          },
        };
        await assert.rejects(
          verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets: mixedTargets } }),
          /result request differs/,
        );
      }

      complete = true;

      return;
    }

    if (caseName === 'duplicate') {
      await assert.rejects(
        verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets: [targets[0]!, targets[0]!] } }),
        /exact Linux and Windows/,
      );
      complete = true;

      return;
    }

    if (caseName === 'drift') {
      const failed = targets[1];
      assert.ok(failed);
      const logPath = '.tmp/static-pack-fixture.json';
      const priorLog = read(value.root, logPath);
      const driftTargets = [...targets];
      driftTargets[1] = {
        ...failed,
        observe: async (input) => {
          const observed = await failed.observe(input);
          write(value.root, logPath, 'changed during observation');

          return observed;
        },
      };
      await assert.rejects(
        verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets: driftTargets } }),
        /Local test evidence changed/,
      );
      write(value.root, logPath, priorLog);
      assert.equal(existsSync(formedPath), false);

      for (const target of targets)
        assert.equal(existsSync(path.join(value.root, releaseFolder, 'ci', target.request_id, 'result.json')), false);
      complete = true;

      return;
    }

    if (caseName === 'integrity' || caseName === 'assurance') {
      const formed = await verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets } });

      if (!('targets' in formed)) throw new Error('Target formation is missing.');
      assert.deepEqual(readConfirmedCIDeliveryFormation(value.root), formed);

      if (caseName === 'integrity') {
        const resultPath = path.join(value.root, releaseFolder, 'ci', formed.targets[0]!.request_id, 'result.json');
        const beforeResult = readFileSync(resultPath);
        writeFileSync(resultPath, 'changed');
        assert.throws(() => readConfirmedCIDeliveryFormation(value.root), /result changed/);
        writeFileSync(resultPath, beforeResult);
      } else {
        await verifyLocalReleaseAssurance({ ...current, version: selectedVersion, ci: { targets } });
        assert.equal(releaseLocal.verifyPairedNativeInstallBinding(value.root, current.operation), null);
        const beforeJournal = read(value.root, releaseFolder + '/release.json');
        let commands = 0;
        await assert.rejects(
          executeRelease({
            ...current,
            qualify: verifyLocalReleaseAssurance,
            command: async () => {
              commands++;
              throw Error('unexpected install');
            },
          }),
          /Install basis is unavailable/,
        );
        assert.equal(commands, 0);
        assert.deepEqual(read(value.root, releaseFolder + '/release.json'), beforeJournal);
      }

      complete = true;

      return;
    }

    const workflowBytes = read(value.root, '.github/workflows/agent-native-delivery.yml');

    const run = {
      id: 123,
      run_attempt: 1,
      head_sha: 'a'.repeat(40),
      workflow_id: 374583166,
      path: '.github/workflows/agent-native-delivery.yml',
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: 'success',
      repository: { id: 1340911900, full_name: 'pomazanbohdan/vida-stack-lite' },
      head_repository: { id: 1340911900 },
    };

    const jobs = (['linux', 'windows'] as const).map((platform) => ({
      name: 'native-' + platform + '-x64',
      run_id: 123,
      run_attempt: 1,
      status: 'completed',
      conclusion: 'success',
      started_at: '2026-10-04T09:00:00Z',
      completed_at: '2026-10-04T09:01:00Z',
      steps: [{ name: 'native-build', status: 'completed', conclusion: 'success' }],
    }));

    // Producer: the GitHub artifact fixture literals below; every member is a JSON.parse-representable value.
    const artifacts: Record<string, CanonicalJsonValue> = {};
    const transportPaths: string[] = [];

    for (const [index, target] of targets.entries()) {
      const request = recordCIDeliveryRequest({ ...current, context, target: target.target });

      const targetCandidate =
        target.target === primaryTarget ? candidate : readNativeRetargetCandidate({ ...current, target: peerTarget });

      const result = await target.observe({ request, candidate: targetCandidate });

      const bytes = await new JSZip()
        .file('result.json', result.result_bytes)
        .file(targetCandidate.pack_metadata[0].filename, target.target === primaryTarget ? primary.bytes : peer.bytes)
        .generateAsync({ type: 'nodebuffer', compression: 'STORE' });

      const transport = '.tmp/provider-' + index + '.zip';
      write(value.root, transport, bytes);
      transportPaths.push(transport);
      artifacts[String(index + 1)] = {
        id: index + 1,
        name: request.request_id + '-1',
        expired: false,
        created_at: '2026-10-04T09:00:30Z',
        digest: 'sha256:' + sha(bytes),
        workflow_run: { id: 123, repository_id: 1340911900, head_repository_id: 1340911900, head_sha: run.head_sha },
      };
    }

    const pairInput = {
      ...current,
      version: selectedVersion,
      source_commit: run.head_sha,
      run_id: '123',
      run_attempt: 1,
      linux: { request_id: targets[0]!.request_id, artifact_id: '1', transport_path: transportPaths[0]! },
      windows: { request_id: targets[1]!.request_id, artifact_id: '2', transport_path: transportPaths[1]! },
    };

    let observedProviderCalls = 0;
    globalThis.fetch = mockedFetch(oldFetch, async (input) => {
      observedProviderCalls++;
      const suffix = String(fetchURL(input)).replace('https://api.github.com/repos/pomazanbohdan/vida-stack-lite', '');

      if (suffix === '/actions/runs/123/attempts/1') return new Response(JSON.stringify(run));

      if (suffix === '/contents/.github/workflows/agent-native-delivery.yml?ref=' + run.head_sha)
        return new Response(JSON.stringify({ encoding: 'base64', content: workflowBytes.toString('base64') }));

      if (suffix === '/actions/runs/123/attempts/1/jobs?per_page=100')
        return new Response(JSON.stringify({ total_count: jobs.length, jobs }));

      if (suffix.startsWith('/actions/artifacts/') && artifacts[suffix.slice('/actions/artifacts/'.length)])
        return new Response(JSON.stringify(artifacts[suffix.slice('/actions/artifacts/'.length)]));
      throw Error('Unexpected provider request');
    });
    let formed;

    try {
      if (caseName === 'job') {
        jobs[1]!.conclusion = 'failure';
        await assert.rejects(verifyApprovedGitHubFormationPair(pairInput), /required native job differs/);
        assert.equal(existsSync(formedPath), false);

        for (const target of targets)
          assert.equal(existsSync(path.join(value.root, releaseFolder, 'ci', target.request_id, 'result.json')), false);
        complete = true;

        return;
      }

      observedProviderCalls = 0;
      formed = await verifyApprovedGitHubFormationPair(pairInput);
      assert.equal(observedProviderCalls, 8);

      if (['ordinary-install', 'ordinary-retry', 'admission-conflict'].includes(caseName)) {
        const binding = releaseLocal.verifyPairedNativeInstallBinding(value.root, current.operation);
        assert.ok(binding && binding.mode === 'ordinary');
        const boundJournal = read(value.root, releaseFolder + '/release.json');

        if (caseName === 'ordinary-retry') {
          await verifyApprovedGitHubFormationPair(pairInput);
          assert.deepEqual(read(value.root, releaseFolder + '/release.json'), boundJournal);
        }

        if (caseName === 'admission-conflict') {
          const foreignPublication = path.join(value.root, releaseFolder, 'publication-qualification');
          mkdirSync(foreignPublication);

          try {
            await assert.rejects(
              verifyApprovedGitHubFormationPair(pairInput),
              /Publication custody cannot become ordinary admission/,
            );
            assert.deepEqual(read(value.root, releaseFolder + '/release.json'), boundJournal);
          } finally {
            rmdirSync(foreignPublication);
          }
        }

        const globalBefore = readFileSync(formedPath);
        writeFileSync(formedPath, 'unrelated historical pointer');

        try {
          assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(value.root, current.operation), binding);
          assert.equal(
            (await verifyLocalReleaseAssurance({ ...current, version: selectedVersion })).source_binding,
            formed.source_binding,
          );
        } finally {
          writeFileSync(formedPath, globalBefore);
        }

        const admission = path.join(value.root, releaseFolder, 'ordinary-install-admission.json');
        const admissionBefore = readFileSync(admission);
        writeFileSync(admission, 'changed');

        try {
          assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(value.root, current.operation));
        } finally {
          writeFileSync(admission, admissionBefore);
        }

        if (caseName === 'ordinary-install') {
          const dataHome = path.join(value.root, '.tmp/ordinary-user');
          write(value.root, 'packages/agent/dist/standalone/manifest.json', primary.manifestBytes);
          write(value.root, 'packages/agent/dist/standalone/' + primary.assetFile, primary.asset);
          mkdirSync(dataHome, { recursive: true });
          const env: NodeJS.ProcessEnv = { ...process.env, LOCALAPPDATA: dataHome, XDG_DATA_HOME: dataHome };

          const locations = releaseLocal.nativeInstallationPaths({
            version: selectedVersion,
            operation: current.operation,
            target: primaryTarget,
            env,
          });

          env.PATH = locations.prefix + path.delimiter + (process.env.PATH ?? '');

          const command: typeof runCommand = async (_command, args, options) => {
            const label = path.basename(options?.log ?? '');

            if (label === 'native-version.json')
              return JSON.stringify({ name: 'vida-agent', version: selectedVersion });

            if (label === 'native-instructions.json')
              return JSON.stringify({
                version: selectedVersion,
                path: path.join(locations.installed_root, 'instructions/development-lifecycle.md'),
              });

            if (label === 'native-check.json')
              return JSON.stringify({
                status: 'prerequisites_valid',
                bun_pin: readPin(path.join(value.root, 'packages/agent')),
                runtime: 'embedded',
              });

            if (label === 'native-path-observe.json' || label === 'native-path-verify.json') return locations.prefix;

            if (label === 'native-machine-path-observe.json') return '';
            throw Error('unexpected ordinary installer command: ' + JSON.stringify(args));
          };

          const installed = await executeRelease({
            ...current,
            qualify: verifyLocalReleaseAssurance,
            command,
            env,
            npmCli: path.join(sourceRoot, 'packages/agent/package.json'),
          });

          assert.equal(installed.status, 'successful');
          assert.equal(installed.path_command, locations.path_command);
          assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(value.root, current.operation), binding);
        }
      }
    } finally {
      globalThis.fetch = oldFetch;
    }

    if (!('targets' in formed)) throw new Error('Target formation is missing.');
    assert.equal(formed.schema, 'VidaLocalReleaseFormation/v2');
    assert.deepEqual(
      formed.targets.map((row) => row.target),
      ['bun-linux-x64', 'bun-windows-x64'],
    );
    assert.deepEqual(readConfirmedCIDeliveryFormation(value.root), formed);
    assert.equal(releaseState(path.join(value.root, releaseFolder, 'release.json')).install_basis?.mode, 'ordinary');
    complete = true;
  } finally {
    if (complete && !outcomeUnknown) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
}

for (const caseName of [
  'integration',
  'provider',
  'cardinality',
  'commit',
  'failed',
  'mixed-version',
  'mixed-source',
  'duplicate',
  'drift',
  'job',
  'success',
  'integrity',
  'assurance',
  'ordinary-install',
  'ordinary-retry',
  'admission-conflict',
] as const) {
  test('formation pair isolated ' + caseName, () => formationPairCase(caseName));
}

test('native formation instruction smoke requires typed payload and complete owned execution', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-native-instruction-'));
  const target = process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';
  const version = '1.2.3';
  const instruction = Buffer.from('declared lifecycle');

  const inputs = [
    {
      path: 'instructions/development-lifecycle.md',
      bytes: instruction.length,
      sha256: createHash('sha256').update(instruction).digest('hex'),
    },
  ];

  const payload = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  assert.deepEqual(discoveryResourceIdentity(inputs), { index: inputs, payloadId: payload });
  const mixed = [{ path: 'other/file', bytes: 1, sha256: sha('x') }, ...inputs];
  assert.deepEqual(discoveryResourceIdentity(mixed), { index: inputs, payloadId: payload });

  const custody: NonNullable<Awaited<ReturnType<typeof executeMutationCommand>>['processCustody']> = {
    pid: 1,
    scope: 'owned-process-group',
    terminationObserved: true,
    processGroupTerminationObserved: true,
    unrefCalled: false,
    attempts: [],
  };

  const cases = [
    'valid',
    'invalid-json',
    'wrong-version',
    'outside',
    'capture-timeout',
    'group-unknown',
    'capture-mismatch',
    'source-workspace',
    'source-executable',
  ] as const;

  for (const scenario of cases) {
    const caseRoot = path.join(root, scenario);
    mkdirSync(caseRoot);

    const execute: typeof executeMutationCommand = async (command, cwd, timeout, limits) => {
      assert.deepEqual(command, [
        path.join(caseRoot, 'formed-executable'),
        'instructions',
        '--path',
        'development-lifecycle',
      ]);
      assert.equal(timeout, 5_000);
      assert.equal(cwd, path.join(caseRoot, 'native-instruction'));
      assert.equal(limits?.ownedProcessGroup, true);

      const file = path.join(
        cwd,
        'home',
        '.vida-agent',
        'runtime',
        version + '-' + payload,
        'instructions',
        'development-lifecycle.md',
      );

      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, instruction);

      const receipt = {
        schema: 'VidaAgentInstruction/v1',
        package: 'vida-agent',
        version: scenario === 'wrong-version' ? '9.9.9' : version,
        path: scenario === 'outside' ? path.join(caseRoot, 'outside.md') : file,
      };

      const stdout = Buffer.from(scenario === 'invalid-json' ? '{' : JSON.stringify(receipt));
      const stderr = Buffer.from('');
      writeFileSync(limits!.stdoutFile!, stdout);
      writeFileSync(limits!.stderrFile!, stderr);

      const capture = (bytes: Buffer) => ({
        bytes: bytes.length,
        sha256: sha(bytes),
        retained_bytes: bytes.length,
        truncated: false,
      });

      const good: Awaited<ReturnType<typeof executeMutationCommand>> = {
        exitCode: 0,
        signal: null,
        spawnError: null,
        timedOut: false,
        processCustody: custody,
        output_capture: { complete: true, stdout: capture(stdout), stderr: capture(stderr) },
      };

      if (scenario === 'capture-timeout') return { ...good, output_capture: { complete: false } };

      if (scenario === 'group-unknown')
        return { ...good, processCustody: { ...custody, processGroupTerminationObserved: false } };

      if (scenario === 'capture-mismatch')
        return {
          ...good,
          output_capture: { complete: true, stdout: capture(Buffer.from('wrong')), stderr: capture(stderr) },
        };

      return good;
    };

    const source = scenario === 'source-workspace' ? caseRoot : path.join(root, 'source');

    const executable =
      scenario === 'source-executable'
        ? path.join(source, 'formed-executable')
        : path.join(caseRoot, 'formed-executable');

    const run = smokeNativeInstruction({ root: caseRoot, source, executable, target, version, inputs, execute });

    if (scenario === 'valid') await run;
    else await assert.rejects(run);
  }
});
