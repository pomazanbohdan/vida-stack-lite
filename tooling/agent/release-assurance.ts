import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  writeFileSync,
  mkdirSync,
  readdirSync,
  openSync,
  closeSync,
  fsyncSync,
} from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import {
  releaseSourceBinding,
  releaseSourceInputs as sources,
  assertReleaseRetargetSettled,
  releaseIdPattern,
  releaseState,
  decodeReleaseStateBytes,
  saveReleaseState,
  admissionMutex,
  operationMutex,
  selectedTarball,
  withReleaseRepairLocks,
  readPublicationQualification,
  readUniquePublicationQualification,
  type PublicationQualification,
  type InstallBasis,
} from '../../packages/agent/bin/local-release-artifacts.ts';
import { releaseStatIdentity } from '../../packages/agent/src/config/local-release-artifacts-boundary.ts';
import {
  readReleaseBytes,
  releaseDirectory,
  releaseJSON,
  releasePath,
} from '../../packages/agent/src/config/local-release-artifacts-boundary.ts';
import { assertNativeDeliveryEvidenceRepairSettled } from '../../packages/agent/bin/repair-native-delivery-evidence.ts';
import { readPin } from '../../packages/agent/bin/bun.ts';
import { observePublishedRelease, type PublicationClaim } from './release-github-publication.ts';
import { createPublishedReleaseReadClient } from './release-ci-publisher.ts';
import { ownedTempWorkspace, cleanupOwnedWorkspace } from '../../packages/agent/tooling/owned-staging.ts';
import {
  withWorkspaceDatabaseClose,
  withWorkspaceDatabaseCloseAsync,
} from '../../packages/agent/src/config/workspace-database-raw.js';
import { verifyForwardReviewSet } from './controllers/forward-review-proof.ts';
import { recordCISdkBeforeimage, runCommand, verifyPairedNativeInstallBinding } from './release-local.ts';
import {
  verifyCIDeliveryEvidence,
  verifyCIDeliveryFormationPair,
  createTargetFormation,
  observeGitHubCIDelivery,
  observeGitHubCIDeliveryWithCandidate,
  observeGitHubPublisherAttempt,
  validateGitHubPublicationReceiptBytes,
  createClosedGitHubProducerPairObserver,
  readCIProducerFormationMembers,
  validateCIDeliveryFormationMembers,
  validateCIDeliveryRequest,
  minimumNativeDeliveryChecks,
  ciTransportLimit,
  readNativePairSelection,
  readConfirmedCIDeliveryFormation,
  openNativePairCommittedSource,
  recheckNativePairSelection,
  type NativePairSelectionContext,
  type CIDeliveryRequest,
  type CIDeliveryCandidate,
  type ObservedCISdkPack,
  type FormationPointer,
  type FormationPointerV2,
} from './release-ci-evidence.ts';
import {
  stageNativeRetargetCandidate,
  planReleaseRetarget,
  applyReleaseRetarget,
  readNativeRetargetCandidate,
  verifyCompletedReleaseRetargetHandoff,
} from '../../packages/agent/bin/repair-release-retarget.ts';

const rootDefault = fileURLToPath(new URL('../../', import.meta.url));
type SourceObservations = NonNullable<Parameters<typeof sources>[2]>;
type InputObservation = SourceObservations[number];
interface TestEvidence {
  lane: string;
  path: string;
  inputs: string[];
  sha256: string;
  input_binding: string;
}
interface ReviewInput {
  kind: string;
  path: string;
  reverse_path: string;
}
interface ReviewEvidence {
  kind: string;
  path: string;
  sha256: string;
  reverse_path: string;
  reverse_sha256: string;
  status: 'passed';
}
interface RecordTestsInput {
  root?: string;
  operation: string;
  tests: TestEvidence[];
}
interface RecordAssuranceInput {
  root?: string;
  operation: string;
  scope_path: string;
  clear_work_id: string;
  repository_id: string;
  project_id: string;
  reviews: ReviewInput[];
}
interface SealInput {
  root?: string;
  operation: string;
}
type CiEvidence = Parameters<typeof verifyCIDeliveryEvidence>[0]['ci'];
type TargetCiEvidence = { targets: Parameters<typeof verifyCIDeliveryFormationPair>[0]['targets'] };
function isTargetCi(value: CiEvidence | TargetCiEvidence | null | undefined): value is TargetCiEvidence {
  return isRecord(value) && 'targets' in value && Array.isArray(value.targets);
}
interface VerifyInput {
  root?: string;
  operation: string;
  version: string;
  sourceRoot?: string | undefined;
  recheck?: (() => void) | undefined;
  ci?: CiEvidence | TargetCiEvidence | null | undefined;
}
type JsonRecord = Record<string, unknown>;

const sha = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('hex');
function parseJSON(text: string): unknown {
  const value: unknown = JSON.parse(text);
  return value;
}
function read(file: string): unknown {
  return parseJSON(readFileSync(file, 'utf8'));
}
function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function asRecord(value: unknown, message: string): JsonRecord {
  if (!isRecord(value)) throw new Error(message);
  return value;
}
function requiredString(value: JsonRecord, key: string, message: string): string {
  const field = value[key];
  if (typeof field !== 'string' || !field) throw new Error(message);
  return field;
}
function isTestEvidence(value: unknown): value is TestEvidence {
  return (
    isRecord(value) &&
    Array.isArray(value.inputs) &&
    typeof value.lane === 'string' &&
    typeof value.path === 'string' &&
    typeof value.sha256 === 'string' &&
    typeof value.input_binding === 'string' &&
    value.inputs.every((input: unknown) => typeof input === 'string')
  );
}
function isScopeEntry(value: unknown): value is JsonRecord & { exists: true; path: string; sha256: string } {
  return isRecord(value) && value.exists === true && typeof value.path === 'string' && typeof value.sha256 === 'string';
}
function testEvidenceRows(value: unknown): TestEvidence[] {
  if (!Array.isArray(value) || !value.every(isTestEvidence)) throw new Error('Test evidence records invalid.');
  return value;
}
function releasePackFilename(value: unknown): string {
  if (!Array.isArray(value) || value.length !== 1 || !isRecord(value[0]) || typeof value[0].filename !== 'string')
    throw new Error('Release pack metadata invalid.');
  return value[0].filename;
}
function isScopeSnapshot(value: unknown): value is JsonRecord & {
  schema: 'ScopedSourceSnapshot/v1';
  digest: string;
  entries: Array<JsonRecord & { exists: true; path: string; sha256: string }>;
} {
  return (
    isRecord(value) &&
    value.schema === 'ScopedSourceSnapshot/v1' &&
    typeof value.digest === 'string' &&
    !!value.digest &&
    Array.isArray(value.entries) &&
    value.entries.length > 0 &&
    value.entries.every(isScopeEntry)
  );
}
function isPromiseLike(value: unknown): value is PromiseLike<unknown> {
  return (
    value !== null &&
    (typeof value === 'object' || typeof value === 'function') &&
    'then' in value &&
    typeof value.then === 'function'
  );
}
export function testInputBinding(root: string, inputs: string[], observations?: SourceObservations): string {
  if (!Array.isArray(inputs) || !inputs.length || new Set(inputs).size !== inputs.length)
    throw new Error('Test inputs must be a nonempty exact set.');
  const entries = inputs
    .slice()
    .sort()
    .flatMap((relative) => {
      if (
        typeof relative !== 'string' ||
        !relative ||
        relative.includes('\\') ||
        relative.startsWith('/') ||
        relative.split('/').some((part) => !part || part === '.' || part === '..' || part.includes(':'))
      )
        throw new Error('Test input path invalid.');
      return sources(root, relative, observations);
    });
  return sha(JSON.stringify(entries));
}
function localFile(root: string, relative: string): string {
  const current = releasePath(root, relative);
  if (!lstatSync(current).isFile()) throw new Error('Assurance evidence must be a regular file.');
  return current;
}
function withAssuranceWriteLocks<T>(root: string, operation: string, action: () => T): T {
  const admission = admissionMutex(root);
  let worker: ReturnType<typeof operationMutex> | undefined;
  try {
    worker = operationMutex(root, operation);
    if (!worker) throw new Error('Local release: operation busy.');
    assertReleaseRetargetSettled(root, operation);
    assertNativeDeliveryEvidenceRepairSettled(root, operation);
    const pending = asRecord(
      read(path.join(root, '.agent/work/agent-local-release/pending.json')),
      'Pending release invalid.',
    );
    const current = releaseState(releasePath(root, '.agent/work/agent-local-release/' + operation + '/release.json'));
    const manifest = asRecord(read(path.join(root, 'packages/agent/package.json')), 'Package manifest invalid.');
    if (
      pending.operation_id !== operation ||
      pending.version !== current.version ||
      current.operation_id !== operation ||
      current.version !== manifest.version ||
      current.status !== 'awaiting_assurance' ||
      current.install_started
    )
      throw new Error('Local release: current awaiting-assurance operation required.');
    const result = action();
    if (isPromiseLike(result)) throw new Error('Local release: proof writer must be synchronous.');
    return result;
  } finally {
    try {
      worker?.close();
    } finally {
      admission.close();
    }
  }
}
export function recordLocalTestEvidence({ root = rootDefault, operation, tests }: RecordTestsInput) {
  return withAssuranceWriteLocks(root, operation, () => {
    if (!Array.isArray(tests)) throw new Error('Test evidence operation differs.');
    const pending = asRecord(
      read(path.join(root, '.agent/work/agent-local-release/pending.json')),
      'Pending release invalid.',
    );
    const recorded = tests.map(({ lane, path: relative, inputs }) => {
      const raw = readFileSync(localFile(root, relative));
      const log = asRecord(parseJSON(raw.toString('utf8')), 'Test log invalid.');
      if (log.exit_code !== 0 || !log.command || !log.started_at || !log.completed_at)
        throw new Error('Actual successful test log required.');
      return { lane, path: relative, inputs, input_binding: testInputBinding(root, inputs), sha256: sha(raw) };
    });
    const record = {
      schema: 'VidaLocalReleaseTests/v1',
      operation_id: operation,
      version: requiredString(pending, 'version', 'Pending release version invalid.'),
      tests: recorded,
    };
    writeFileSync(
      path.join(root, '.agent/work/agent-local-release', operation, 'tests.json'),
      JSON.stringify(record, null, 2) + '\n',
    );
    return record;
  });
}
export function recordLocalAssurance({
  root = rootDefault,
  operation,
  scope_path,
  clear_work_id,
  repository_id,
  project_id,
  reviews,
}: RecordAssuranceInput) {
  return withAssuranceWriteLocks(root, operation, () => {
    const folder = path.join(root, '.agent/work/agent-local-release', operation);
    const seal = asRecord(read(path.join(folder, 'source-seal.json')), 'Source seal invalid.');
    const evidence: ReviewEvidence[] = reviews.map(({ kind, path: relative, reverse_path }) => ({
      kind,
      path: relative,
      reverse_path,
      sha256: sha(readFileSync(localFile(root, relative))),
      reverse_sha256: sha(readFileSync(localFile(root, reverse_path))),
      status: 'passed',
    }));
    const sealedFingerprint = requiredString(seal, 'sealed_fingerprint', 'Source seal fingerprint invalid.');
    verifyForwardReviewSet(root, operation, sealedFingerprint, evidence, '.agent/release-assurance');
    const record = {
      schema: 'VidaLocalReleaseAssurance/v1',
      operation_id: operation,
      sealed_fingerprint: sealedFingerprint,
      scope_path,
      clear_work_id,
      repository_id,
      project_id,
      reviews: evidence,
    };
    writeFileSync(path.join(folder, 'assurance.json'), JSON.stringify(record, null, 2) + '\n');
    return { operation_id: operation, status: 'joined' };
  });
}
export function writeLocalSourceSeal({ root = rootDefault, operation }: SealInput) {
  return withAssuranceWriteLocks(root, operation, () => {
    const pending = asRecord(
      read(path.join(root, '.agent/work/agent-local-release/pending.json')),
      'Pending release invalid.',
    );
    if (pending.operation_id !== operation) throw new Error('Pending release differs.');
    const seal: {
      operation_id: string;
      version: string;
      source_binding: string;
      tarball_sha256?: string;
      sealed_fingerprint?: string;
    } = {
      operation_id: operation,
      version: requiredString(pending, 'version', 'Pending release version invalid.'),
      ...releaseSourceBinding(root),
    };
    const release = asRecord(
      read(path.join(root, '.agent/work/agent-local-release', operation, 'release.json')),
      'Release record invalid.',
    );
    const packFilename = releasePackFilename(release.pack_metadata);
    const releaseVersion = requiredString(release, 'version', 'Release version invalid.');
    const tarball = selectedTarball(
      release.pack_metadata,
      path.dirname(releasePath(root, '.tmp/releases/' + operation + '/' + packFilename)),
      releaseVersion,
    );
    seal.tarball_sha256 = sha(readFileSync(tarball));
    seal.sealed_fingerprint = sha(JSON.stringify([seal.source_binding, seal.tarball_sha256]));
    const folder = path.join(root, '.agent/work/agent-local-release', operation);
    writeFileSync(path.join(folder, 'source-seal.json'), JSON.stringify(seal, null, 2) + '\n');
    return {
      operation_id: operation,
      status: 'sealed_awaiting_assurance',
      source_binding: seal.source_binding,
      sealed_fingerprint: seal.sealed_fingerprint,
    };
  });
}
function captureLocalReleaseTests({ root = rootDefault, operation, version, sourceRoot }: VerifyInput) {
  assertReleaseRetargetSettled(root, operation);
  const folder = path.join(root, '.agent/work/agent-local-release', operation);
  const proofFile = path.join(folder, 'tests.json');
  if (!existsSync(proofFile))
    throw new Error(
      'awaiting_assurance: current local retained-behavior/static logs and CI/CD build/install evidence in the release-local lane are required.',
    );
  const proofRelative = path.relative(root, proofFile).split(path.sep).join('/');
  const proofBytes = readFileSync(localFile(root, proofRelative));
  const proof = asRecord(parseJSON(proofBytes.toString('utf8')), 'Tests proof invalid.');
  const observedEvidence: Array<{ path: string; bytes: Buffer }> = [{ path: proofRelative, bytes: proofBytes }];
  const inputObservations: InputObservation[] = [];
  const bindings = new Map<string, string>();
  if (proof.operation_id !== operation || proof.version !== version)
    throw new Error('Tests operation binding differs.');
  const testEvidence = testEvidenceRows(proof.tests);
  const required = ['retained-behavior', 'static', 'release-local'];
  if (
    testEvidence.length !== required.length ||
    testEvidence
      .map((test) => test.lane)
      .sort()
      .join() !== required.sort().join()
  )
    throw new Error('Actual required test lanes missing.');
  const sourceTree = sourceRoot ?? root;
  for (const test of testEvidence) {
    const raw = readFileSync(localFile(root, test.path));
    const result = asRecord(parseJSON(raw.toString('utf8')), 'Test log invalid.');
    const inputKey = JSON.stringify(test.inputs);
    if (!bindings.has(inputKey)) bindings.set(inputKey, testInputBinding(sourceTree, test.inputs, inputObservations));
    if (
      sha(raw) !== test.sha256 ||
      test.input_binding !== bindings.get(inputKey) ||
      result.exit_code !== 0 ||
      !result.command ||
      !result.started_at ||
      !result.completed_at
    )
      throw new Error('Test log is missing, failed or bound to other source.');
    observedEvidence.push({ path: test.path, bytes: raw });
  }
  return { root, sourceTree, observedEvidence, inputObservations };
}

function recheckLocalReleaseTests(capture: ReturnType<typeof captureLocalReleaseTests>): void {
  const { root, sourceTree, observedEvidence, inputObservations } = capture;
  for (const evidence of observedEvidence)
    if (!readFileSync(localFile(root, evidence.path)).equals(evidence.bytes))
      throw Error('Local test evidence changed during CI observation.');
  for (const input of inputObservations) {
    const stat = lstatSync(releasePath(sourceTree, input.path), { bigint: true });
    if (JSON.stringify(releaseStatIdentity(stat)) !== JSON.stringify(input.identity))
      throw Error('Local test input changed during CI observation.');
  }
}

/** Local tests authorize only formation of an inert SDK archive, never installation or publication. */
export async function verifyLocalPackTests(input: VerifyInput): Promise<{ source_binding: string }> {
  const root = input.root ?? rootDefault;
  const sourceTree = input.sourceRoot ?? root;
  const before = releaseSourceBinding(sourceTree).source_binding;
  const pending = releaseState(releasePath(root, '.agent/work/agent-local-release/pending.json'));
  const journal = releaseState(releasePath(root, `.agent/work/agent-local-release/${input.operation}/release.json`));
  if (
    pending.operation_id !== input.operation ||
    pending.version !== input.version ||
    journal.operation_id !== input.operation ||
    journal.version !== input.version ||
    journal.install_started ||
    !['awaiting_assurance', 'running', 'packing'].includes(journal.status)
  )
    throw new Error('Local pack operation differs or is no longer eligible.');
  const capture = captureLocalReleaseTests(input);
  recheckLocalReleaseTests(capture);
  input.recheck?.();
  if (releaseSourceBinding(sourceTree).source_binding !== before)
    throw new Error('Local pack Source changed during test inspection.');
  return { source_binding: before };
}

export async function verifyLocalReleaseTests(input: VerifyInput) {
  const capture = captureLocalReleaseTests(input);
  const { root, operation, version, ci, sourceRoot, recheck } = {
    ...input,
    root: input.root ?? rootDefault,
  };
  if (isTargetCi(ci))
    return verifyCIDeliveryFormationPair({
      root,
      operation,
      version,
      targets: ci.targets,
      sourceRoot,
      recheck,
      recheckLocalTests: () => recheckLocalReleaseTests(capture),
    });
  const joined = await verifyCIDeliveryEvidence({ root, operation, version, sourceRoot, recheck, ci });
  recheckLocalReleaseTests(capture);
  return joined;
}
type ApprovedGitHubPair = {
  root?: string;
  operation: string;
  version: string;
  source_commit: string;
  run_id: string;
  run_attempt: number;
  linux: { request_id: string; artifact_id: string; transport_path: string };
  windows: { request_id: string; artifact_id: string; transport_path: string };
  token?: string;
  sourceRoot?: string | undefined;
};
type SealedNativePair = {
  sourceRoot: string;
  boundSource: ReturnType<typeof openNativePairCommittedSource>['boundSource'];
  release: () => void;
  recheck: () => void;
  matchesSource: () => boolean;
  requests: Pick<NativePairSelectionContext, 'linux' | 'windows'>;
};
/**
 * Resolve the operation's durable native-pair selection. A sealed operation must
 * match the exact committed commit, version and both request IDs; all Source reads
 * then run against the materialized committed tree while evidence stays canonical.
 */
function openNativePairSelection(
  root: string,
  input: Pick<ApprovedGitHubPair, 'operation' | 'version' | 'source_commit' | 'linux' | 'windows'>,
): SealedNativePair | null {
  const context = readNativePairSelection(root, input.operation);
  if (!context) return null;
  const { selection } = context;
  if (input.source_commit !== selection.commit) throw Error('Native pair selection commit differs.');
  if (input.version !== selection.version) throw Error('Native pair selection version differs.');
  if (
    input.linux.request_id !== selection.linux_request_id ||
    input.windows.request_id !== selection.windows_request_id
  )
    throw Error('Native pair request selection differs.');
  const materialized = openNativePairCommittedSource(root, context);
  return {
    sourceRoot: materialized.sourceRoot,
    boundSource: materialized.boundSource,
    release: () => materialized.release(),
    matchesSource: materialized.matchesSource,
    requests: { linux: context.linux, windows: context.windows },
    recheck: () => recheckNativePairSelection(root, input.operation, context),
  };
}
function approvedGitHubTargets(input: ApprovedGitHubPair, requests?: SealedNativePair['requests']) {
  const root = input.root ?? rootDefault;
  const sourceTree = input.sourceRoot ?? root;
  if (!/^[a-f0-9]{40}$/.test(input.source_commit)) throw Error('Selected Source commit is invalid.');
  const workflowPath = '.github/workflows/agent-native-delivery.yml';
  const file = releasePath(sourceTree, workflowPath);
  const stat = lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 8 * 1024 * 1024)
    throw Error('Selected workflow Source is invalid.');
  const workflowHash = sha(readFileSync(file));
  const targets = (['bun-linux-x64', 'bun-windows-x64'] as const).map((target) => {
    const selected = target === 'bun-linux-x64' ? input.linux : input.windows;
    const profile = {
      issuer: 'github-actions',
      repository_id: 'vida-agent',
      project_ids: ['agent'],
      target,
      required_checks: [...minimumNativeDeliveryChecks],
      github: {
        repository: 'pomazanbohdan/vida-stack-lite',
        repository_id: 1340911900,
        workflow_id: 374583166,
        source_commit: input.source_commit,
        workflow_path: workflowPath,
        workflow_sha256: workflowHash,
        job: target === 'bun-linux-x64' ? 'native-linux-x64' : 'native-windows-x64',
        steps: [{ id: 'native-build', name: 'native-build' }],
      },
    };
    return {
      target,
      request_id: selected.request_id,
      request: target === 'bun-linux-x64' ? requests?.linux : requests?.windows,
      profile,
      observe: ({ request, candidate }: { request: CIDeliveryRequest; candidate: CIDeliveryCandidate }) =>
        observeGitHubCIDelivery({
          root,
          request,
          candidate,
          profile,
          run_id: input.run_id,
          run_attempt: input.run_attempt,
          artifact_id: selected.artifact_id,
          transport_path: selected.transport_path,
          ...(input.sourceRoot ? { source_root: input.sourceRoot } : {}),
          ...(input.token ? { token: input.token } : {}),
          signal: AbortSignal.timeout(30_000),
        }),
    };
  });
  return targets;
}
function checkProducerCustody(workspace: ReturnType<typeof ownedTempWorkspace>, message: string): void {
  const directory = lstatSync(workspace.dir, { bigint: true });
  if (
    !directory.isDirectory() ||
    directory.isSymbolicLink() ||
    !workspace.exactIdentity ||
    directory.dev !== workspace.exactIdentity.dev ||
    directory.ino !== workspace.exactIdentity.ino
  )
    throw Error(message);
}
function checkPublishedAsset(
  assets: PublicationClaim['assets'],
  file: string,
  data: Buffer,
  message: string,
  digest = sha(data),
): void {
  const found = assets.filter((item) => item.file === file);
  if (found.length !== 1 || found[0]?.bytes !== data.length || found[0]?.sha256 !== digest) throw Error(message);
}
/** Observe the publisher and hosted release against the sealed pair without writing qualification state. */
export async function observeApprovedGitHubPublication(input: ApprovedGitHubPair) {
  const root = input.root ?? rootDefault;
  if (!input.token || /[\p{Cc}]/u.test(input.token)) throw Error('Publication observation token required.');
  const sealed = openNativePairSelection(root, input);
  if (!sealed) throw Error('Sealed native pair required for publication observation.');
  return withWorkspaceDatabaseCloseAsync(
    sealed,
    () => observeSealedGitHubPublication(input, sealed),
    (source) => source.release(),
    'Committed publication observation and Source cleanup failed.',
  );
}
async function observeSealedGitHubPublication(input: ApprovedGitHubPair, sealed: SealedNativePair) {
  const root = input.root ?? rootDefault;
  if (!input.token || /[\p{Cc}]/u.test(input.token)) throw Error('Publication observation token required.');
  const linuxInstaller = readReleaseBytes(sealed.sourceRoot, 'install/install.sh', 1024 * 1024);
  const recheck = () => {
    sealed.recheck();
    if (
      !sealed.matchesSource() ||
      !readReleaseBytes(sealed.sourceRoot, 'install/install.sh', 1024 * 1024).equals(linuxInstaller)
    )
      throw Error('Committed producer Source changed during observation.');
  };
  recheck();
  const targets = approvedGitHubTargets({ ...input, sourceRoot: sealed.sourceRoot }, sealed.requests);
  const target = targets[0];
  if (!target) throw Error('Publication workflow selection missing.');
  const publisher = await observeGitHubPublisherAttempt({
    root,
    source_root: sealed.sourceRoot,
    policy: target.profile.github,
    run_id: input.run_id,
    run_attempt: input.run_attempt,
    token: input.token,
    signal: AbortSignal.timeout(30_000),
  });
  recheck();
  const observed = await observePublishedRelease({
    api: createPublishedReleaseReadClient(input.token),
    operation_id: input.operation,
    version: input.version,
    requests: new Map([
      [sealed.requests.linux.request_id, sealed.requests.linux],
      [sealed.requests.windows.request_id, sealed.requests.windows],
    ]),
  });
  if (
    !isDeepStrictEqual(
      { commit: observed.claim.source_commit, binding: observed.claim.source_binding },
      { commit: input.source_commit, binding: sealed.requests.linux.source_binding },
    ) ||
    observed.claim.producers.some((producer) => producer.run_id !== String(input.run_id))
  )
    throw Error('Published Source or producer run differs from sealed selection.');
  validateGitHubPublicationReceiptBytes({ bytes: publisher.receipt_bytes, observed });
  recheck();
  const producers = observed.claim.producers;
  if (
    producers.length !== 2 ||
    producers.some((item) => item.run_attempt > input.run_attempt) ||
    producers[0]?.run_id !== producers[1]?.run_id ||
    producers[0]?.run_attempt !== producers[1]?.run_attempt ||
    producers[0]?.artifact_id === producers[1]?.artifact_id ||
    new Set(producers.map((item) => item.request.target)).size !== 2
  )
    throw Error('Published producer pair differs from publication attempt.');
  const workspace = ownedTempWorkspace('vida-release-producer-pair-');
  let finished = false;
  try {
    checkProducerCustody(workspace, 'Producer custody directory differs.');
    const pin = readPin(path.join(sealed.sourceRoot, 'packages/agent'));
    const rows = [];
    const producerObserver = createClosedGitHubProducerPairObserver();
    for (const target of targets) {
      const producer = producers.find((item) => item.request.target === target.target);
      const request = target.target === 'bun-linux-x64' ? sealed.requests.linux : sealed.requests.windows;
      if (!producer || !isDeepStrictEqual(producer.request, request))
        throw Error('Published producer request differs.');
      recheck();
      const downloaded = await producerObserver.download({
        root: workspace.dir,
        request,
        profile: target.profile,
        run_id: producer.run_id,
        run_attempt: producer.run_attempt,
        artifact_id: producer.artifact_id,
        token: input.token,
        signal: AbortSignal.timeout(120_000),
      });
      recheck();
      const windows = target.target === 'bun-windows-x64';
      const installer = readReleaseBytes(
        sealed.sourceRoot,
        windows ? 'packages/agent/tooling/install-windows.ps1' : 'install/install.sh',
        1024 * 1024,
      );
      const members = await readCIProducerFormationMembers({
        root: workspace.dir,
        reader_root: root,
        source_root: sealed.sourceRoot,
        request,
        transport_path: downloaded.transport_path,
        installer_bytes: installer,
        expected_transport_digest: downloaded.proof.artifact.digest,
        ...(!windows
          ? { sdk: { source_commit: input.source_commit, run_id: producer.run_id, run_attempt: producer.run_attempt } }
          : {}),
      });
      const verified = validateCIDeliveryFormationMembers({
        request,
        members,
        profile: target.profile,
        providerObservation: {
          issuer: 'github-actions',
          run_id: producer.run_id,
          run_attempt: producer.run_attempt,
          artifact_id: producer.artifact_id,
        },
      });
      if (verified.candidate.manifest.pin !== pin) throw Error('Producer Bun pin differs from Source.');
      if (verified.candidate.manifest.asset.file !== `vida-agent-${target.target}${windows ? '.exe' : ''}`)
        throw Error('Producer manifest asset name differs from target.');
      const manifestSha256 = verified.candidate.manifest_sha256;
      const assetSha256 = verified.candidate.manifest.asset.sha256;
      const names = [
        { file: `vida-agent-${target.target}${windows ? '.exe' : ''}`, data: members.asset_bytes, digest: assetSha256 },
        { file: `vida-agent-${target.target}.manifest.json`, data: members.manifest_bytes, digest: manifestSha256 },
        { file: windows ? 'install-windows.ps1' : 'install.sh', data: members.installer_bytes },
        {
          file: `SHA256SUMS-${windows ? 'windows-x64' : 'linux-x64'}`,
          data: Buffer.from(
            `${manifestSha256}  vida-agent-${target.target}.manifest.json\n${assetSha256}  vida-agent-${target.target}${windows ? '.exe' : ''}\n`,
          ),
        },
      ];
      for (const asset of names)
        checkPublishedAsset(
          observed.claim.assets,
          asset.file,
          asset.data,
          'Producer bytes differ from published asset.',
          asset.digest,
        );
      recheck();
      rows.push({
        request,
        provider: downloaded.proof,
        provider_sha256: sha(releaseJSON(downloaded.proof)),
        job_sha256: sha(releaseJSON(downloaded.proof.job)),
        quality_job_sha256: downloaded.proof.quality_job ? sha(releaseJSON(downloaded.proof.quality_job)) : null,
        transport_sha256: members.transport_sha256,
        candidate: verified.candidate,
        result_bytes: verified.observation.result_bytes,
        result_sha256: sha(verified.observation.result_bytes),
        archive_bytes: members.archive_bytes,
        manifest_bytes: members.manifest_bytes,
        native_result_bytes: members.native_build_result_bytes,
        installer_bytes: members.installer_bytes,
        archive_sha256: verified.candidate.archive_sha256,
        native_result_sha256: sha(members.native_build_result_bytes),
        manifest_sha256: manifestSha256,
        asset_sha256: assetSha256,
        ...(members.sdk ? { sdk: members.sdk } : {}),
      });
    }
    if (rows.length !== 2) throw Error('Complete producer pair required.');
    const provenance = Buffer.from(
      releaseJSON({
        schema: 'VidaGitHubProducerProof/v1',
        source_commit: input.source_commit,
        version: input.version,
        source_binding: sealed.requests.linux.source_binding,
        producers: observed.claim.producers,
        candidates: rows.map((row) => ({
          target: row.request.target,
          request_id: row.request.request_id,
          archive_sha256: row.candidate.archive_sha256,
          manifest_sha256: row.candidate.manifest_sha256,
          payload_id: row.candidate.manifest.payloadId,
          payload_bytes: row.candidate.manifest.asset.bytes,
          payload_sha256: row.candidate.manifest.asset.sha256,
          executable: {
            file: row.candidate.manifest.asset.file,
            bytes: row.candidate.manifest.asset.bytes,
            sha256: row.candidate.manifest.asset.sha256,
          },
        })),
      }) + '\n',
    );
    checkPublishedAsset(
      observed.claim.assets,
      'publication-provenance.json',
      provenance,
      'Producer provenance differs from published asset.',
    );
    checkProducerCustody(workspace, 'Producer custody directory changed.');
    recheck();
    finished = true;
    return { publisher, observed, producers: rows };
  } catch (error) {
    throw new AggregateError([error], `Producer observation failed; retained temporary custody: ${workspace.dir}`);
  } finally {
    if (finished && cleanupOwnedWorkspace(workspace) !== 'removed')
      throw Error(`Producer observation cleanup incomplete: ${workspace.dir}`);
  }
}
function qualificationFile(root: string, relative: string, expected: Buffer): void {
  const file = releasePath(root, relative, true);
  if (existsSync(file)) {
    if (!readReleaseBytes(root, relative, 240 * 1024 * 1024).equals(expected))
      throw Error('Qualification retained bytes conflict; preserve UNKNOWN.');
    return;
  }
  const fd = openSync(file, 'wx', 0o600);
  try {
    writeFileSync(fd, expected);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  if (!readReleaseBytes(root, relative, 240 * 1024 * 1024).equals(expected))
    throw Error('Qualification retained bytes differ; preserve UNKNOWN.');
}
function qualificationMaybeBytes(root: string, relative: string): Buffer | null {
  return existsSync(releasePath(root, relative, true)) ? readReleaseBytes(root, relative) : null;
}
function qualificationDirectoryEntries(root: string, relative: string, allowed: string[]): void {
  const file = releasePath(root, relative, true);
  if (existsSync(file) && readdirSync(file).some((entry) => !allowed.includes(entry)))
    throw Error('Qualification custody contains foreign entries; preserve UNKNOWN.');
}
/** Qualify one sealed publication, retaining evidence before the final operation-owned marker. */
export async function qualifyApprovedGitHubPublication(input: {
  root?: string;
  operation: string;
  run_id: string;
  run_attempt: number;
  token: string;
}): Promise<PublicationQualification> {
  const root = input.root ?? rootDefault;
  if (
    !releaseIdPattern.test(input.operation) ||
    !/^[1-9][0-9]*$/.test(input.run_id) ||
    !Number.isSafeInteger(Number(input.run_id)) ||
    !Number.isSafeInteger(input.run_attempt) ||
    input.run_attempt <= 0
  )
    throw Error('Publication qualification selection invalid.');
  const operationPath = `.agent/work/agent-local-release/${input.operation}`;
  const base = `${operationPath}/publication-qualification/${input.run_id}-${input.run_attempt}`;
  const markerPath = `${base}/qualification.json`;
  if (existsSync(releasePath(root, markerPath, true)))
    return readPublicationQualification(root, input.operation, input.run_id, input.run_attempt);
  if (!input.token || /[\p{Cc}]/u.test(input.token)) throw Error('Publication observation token required.');
  const context = readNativePairSelection(root, input.operation);
  if (!context) throw Error('Sealed native pair required for qualification.');
  const selected = {
    root,
    operation: input.operation,
    version: context.selection.version,
    source_commit: context.selection.commit,
    run_id: input.run_id,
    run_attempt: input.run_attempt,
    token: input.token,
    linux: { request_id: context.linux.request_id, artifact_id: '', transport_path: '' },
    windows: { request_id: context.windows.request_id, artifact_id: '', transport_path: '' },
  };
  const journalPath = `${operationPath}/release.json`;
  const pendingPath = '.agent/work/agent-local-release/pending.json';
  const formationPath = '.agent/work/agent-local-release/formed.json';
  const initialJournal = readReleaseBytes(root, journalPath);
  const initialPending = readReleaseBytes(root, pendingPath);
  const journalState = decodeReleaseStateBytes(initialJournal);
  const pendingState = decodeReleaseStateBytes(initialPending);
  const expectedIdentity = { operation: input.operation, version: context.selection.version };
  if (
    !isDeepStrictEqual({ operation: journalState.operation_id, version: journalState.version }, expectedIdentity) ||
    !isDeepStrictEqual({ operation: pendingState.operation_id, version: pendingState.version }, expectedIdentity) ||
    journalState.status !== 'awaiting_assurance' ||
    journalState.install_started ||
    pendingState.install_started
  )
    throw Error('Qualification release state is not eligible.');
  const intentPath = `${base}/intent.json`;
  const intentBefore = qualificationMaybeBytes(root, intentPath);
  if (
    journalState.install_basis &&
    (journalState.install_basis.mode !== 'publication' ||
      !intentBefore ||
      sha(intentBefore) !== journalState.install_basis.intent_sha256)
  )
    throw Error('Existing install basis cannot be rebound; preserve UNKNOWN.');
  const retarget = `${operationPath}/retarget`;
  const incompleteRetarget = 'Qualification retarget is incomplete; preserve UNKNOWN.';
  if (existsSync(releasePath(root, retarget, true)) && !existsSync(releasePath(root, retarget + '/plan.json', true)))
    throw Error(incompleteRetarget);
  const initialFormation = qualificationMaybeBytes(root, formationPath);
  const selectionBytes = readReleaseBytes(root, `${operationPath}/native-pair.json`);
  const sealed = openNativePairSelection(root, selected);
  if (!sealed) throw Error('Sealed native pair disappeared.');
  return withWorkspaceDatabaseCloseAsync(
    sealed,
    async () => {
      const linuxInstaller = readReleaseBytes(sealed.sourceRoot, 'install/install.sh', 1024 * 1024);
      const observed = await observeSealedGitHubPublication(selected, sealed);
      const formationRows = observed.producers.map((row, index) => {
        const target: 'bun-linux-x64' | 'bun-windows-x64' = index === 0 ? 'bun-linux-x64' : 'bun-windows-x64';
        if (row.request.target !== target) throw Error('Qualified producer order differs.');
        return {
          target,
          request_id: row.request.request_id,
          run_id: String(row.provider.run.id),
          run_attempt: row.provider.run.run_attempt,
          artifact_id: String(row.provider.artifact.id),
          result_sha256: row.result_sha256,
        };
      });
      if (formationRows.length !== 2) throw Error('Complete producer pair required.');
      const expectedFormation = createTargetFormation(
        input.operation,
        context.selection.version,
        context.selection.source_binding,
        formationRows,
      );
      let formationCommitted = false;
      let expectedBasis: InstallBasis | undefined;
      const assertReleaseState = () => {
        if (
          sealed.requests.linux.source_binding !== context.selection.source_binding ||
          !readReleaseBytes(sealed.sourceRoot, 'install/install.sh', 1024 * 1024).equals(linuxInstaller) ||
          !readReleaseBytes(root, pendingPath).equals(initialPending)
        )
          throw Error('Qualification Source or pending changed; preserve UNKNOWN.');
        if (
          expectedBasis &&
          !isDeepStrictEqual(releaseState(releasePath(root, journalPath)).install_basis, expectedBasis)
        )
          throw Error('Qualification install basis changed; preserve UNKNOWN.');
        if (!formationCommitted && !isDeepStrictEqual(qualificationMaybeBytes(root, formationPath), initialFormation))
          throw Error('Qualification prior formation changed; preserve UNKNOWN.');
      };
      const guardReleaseState = () => {
        sealed.recheck();
        assertReleaseState();
      };
      const guard = () => {
        sealed.recheck();
        if (!sealed.matchesSource()) throw Error('Qualification Source or pending changed; preserve UNKNOWN.');
        assertReleaseState();
      };
      const binding = {
        operation_id: input.operation,
        version: context.selection.version,
        source_commit: context.selection.commit,
        source_binding: context.selection.source_binding,
        selection_sha256: sha(selectionBytes),
        publication_run_id: input.run_id,
        publication_attempt: input.run_attempt,
        receipt_sha256: observed.publisher.receipt_sha256,
        claim_sha256: observed.observed.claimDigest,
        publisher_sha256: sha(releaseJSON(observed.publisher.proof)),
        producers: observed.producers.map((row) => ({
          request_id: row.request.request_id,
          result_sha256: row.result_sha256,
          archive_sha256: row.archive_sha256,
          manifest_sha256: row.manifest_sha256,
          native_result_sha256: row.native_result_sha256,
          transport_sha256: row.transport_sha256,
          provider_sha256: row.provider_sha256,
        })),
      };
      let boundJournal = initialJournal;
      let retargetComplete = false;
      if (existsSync(releasePath(root, retarget, true))) {
        const completed = await verifyCompletedReleaseRetargetHandoff({
          root,
          operation: input.operation,
          sourceRoot: sealed.sourceRoot,
        });
        if (!completed) throw Error(incompleteRetarget);
        const original = observed.producers[0];
        const sdk = original?.sdk;
        const sdkPath = `${operationPath}/ci-sdk-intake.json`;
        const sdkValue: unknown = JSON.parse(readReleaseBytes(root, sdkPath).toString('utf8'));
        if (
          !original ||
          !sdk ||
          !isRecord(sdkValue) ||
          !isDeepStrictEqual(
            {
              schema: sdkValue.schema,
              operation: sdkValue.operation_id,
              version: sdkValue.version,
              source: sdkValue.source_binding,
              run: sdkValue.run_id,
              attempt: sdkValue.run_attempt,
              receipt: sdkValue.sdk_receipt_sha256,
              archive: sdkValue.archive_sha256,
            },
            {
              schema: 'VidaCISdkIntake/v1',
              operation: input.operation,
              version: context.selection.version,
              source: context.selection.source_binding,
              run: String(original.provider.run.id),
              attempt: original.provider.run.run_attempt,
              receipt: sha(sdk.receipt_bytes),
              archive: sha(sdk.archive_bytes),
            },
          ) ||
          completed.previous_archive_sha256 !== sha(sdk.archive_bytes) ||
          !isDeepStrictEqual(
            sdkValue.pair,
            observed.producers.map((row) => ({
              request_id: row.request.request_id,
              artifact_id: String(row.provider.artifact.id),
              transport_sha256: row.transport_sha256,
            })),
          )
        )
          throw Error('Qualification retained SDK evidence differs; preserve UNKNOWN.');
        retargetComplete = true;
      }
      let storedPrior: string | null = initialFormation ? sha(initialFormation) : null;
      await withReleaseRepairLocks(root, input.operation, () => {
        guard();
        if (
          !readReleaseBytes(root, journalPath).equals(initialJournal) ||
          !readReleaseBytes(root, `${operationPath}/native-pair.json`).equals(selectionBytes) ||
          !isDeepStrictEqual(qualificationMaybeBytes(root, formationPath), initialFormation)
        )
          throw Error('Qualification preimage changed during observation; preserve UNKNOWN.');
        if (intentBefore) {
          if (!readReleaseBytes(root, intentPath).equals(intentBefore))
            throw Error('Qualification intent changed during observation; preserve UNKNOWN.');
          const raw: unknown = JSON.parse(intentBefore.toString('utf8'));
          if (
            !isRecord(raw) ||
            raw.schema !== 'VidaPublicationQualificationIntent/v1' ||
            !isRecord(raw.binding) ||
            !isDeepStrictEqual(raw.binding, binding) ||
            typeof raw.initial_journal_sha256 !== 'string' ||
            typeof raw.pending_sha256 !== 'string' ||
            !(raw.prior_formation_sha256 === null || typeof raw.prior_formation_sha256 === 'string') ||
            typeof raw.digest !== 'string' ||
            !intentBefore.equals(Buffer.from(releaseJSON(raw)))
          )
            throw Error('Qualification intent differs; preserve UNKNOWN.');
          const { digest, ...body } = raw;
          if (digest !== sha(releaseJSON(body)) || raw.pending_sha256 !== sha(initialPending))
            throw Error('Qualification intent checksum differs; preserve UNKNOWN.');
          storedPrior = raw.prior_formation_sha256;
          const { install_basis: _basis, ...unboundJournal } = journalState;
          if (
            sha(initialJournal) !== raw.initial_journal_sha256 &&
            sha(releaseJSON(unboundJournal)) !== raw.initial_journal_sha256 &&
            !retargetComplete
          ) {
            const sdkPath = `${operationPath}/ci-sdk-intake.json`;
            const sdkValue: unknown = JSON.parse(readReleaseBytes(root, sdkPath).toString('utf8'));
            if (
              !isRecord(sdkValue) ||
              sdkValue.operation_id !== input.operation ||
              (sdkValue.before_journal_sha256 !== sha(initialJournal) &&
                sdkValue.packed_journal_sha256 !== sha(initialJournal))
            )
              throw Error('Qualification journal phase differs; preserve UNKNOWN.');
          }
          if ((initialFormation ? sha(initialFormation) : null) !== storedPrior) {
            const formation = readConfirmedCIDeliveryFormation(root);
            if (
              !formation ||
              formation.schema !== 'VidaLocalReleaseFormation/v2' ||
              formation.operation_id !== input.operation ||
              formation.source_binding !== context.selection.source_binding ||
              formation.targets.some((row, index) => row.result_sha256 !== observed.producers[index]?.result_sha256)
            )
              throw Error('Qualification prior formation changed; preserve UNKNOWN.');
          }
        } else {
          if (existsSync(releasePath(root, base, true)) || retargetComplete)
            throw Error('Qualification custody has no intent; preserve UNKNOWN.');
          releaseDirectory(root, base);
          const body = {
            schema: 'VidaPublicationQualificationIntent/v1',
            binding,
            initial_journal_sha256: sha(initialJournal),
            pending_sha256: sha(initialPending),
            prior_formation_sha256: storedPrior,
          };
          qualificationFile(root, intentPath, Buffer.from(releaseJSON({ ...body, digest: sha(releaseJSON(body)) })));
        }
        const frozenIntent: unknown = JSON.parse(readReleaseBytes(root, intentPath).toString('utf8'));
        if (!isRecord(frozenIntent) || typeof frozenIntent.initial_journal_sha256 !== 'string')
          throw Error('Qualification beforeimage identity missing; preserve UNKNOWN.');
        const beforeJournalPath = `${base}/before-journal.json`;
        const retainedBefore = qualificationMaybeBytes(root, beforeJournalPath);
        const { install_basis: _priorBasis, ...unboundState } = journalState;
        const candidateBefore = journalState.install_basis ? Buffer.from(releaseJSON(unboundState)) : initialJournal;
        const beforeJournal = retainedBefore ?? candidateBefore;
        if (sha(beforeJournal) !== frozenIntent.initial_journal_sha256)
          throw Error('Qualification beforeimage differs; preserve UNKNOWN.');
        qualificationFile(root, beforeJournalPath, beforeJournal);
        const basisBody = {
          schema: 'VidaReleaseInstallBasis/v1' as const,
          mode: 'publication' as const,
          operation_id: input.operation,
          intent_sha256: sha(readReleaseBytes(root, intentPath)),
          formation_digest: expectedFormation.digest,
        };
        const basis = { ...basisBody, digest: sha(releaseJSON(basisBody)) };
        if (journalState.install_basis && !isDeepStrictEqual(journalState.install_basis, basis))
          throw Error('Qualification install basis differs; preserve UNKNOWN.');
        if (!journalState.install_basis) {
          saveReleaseState(releasePath(root, journalPath), { ...journalState, install_basis: basis });
          boundJournal = readReleaseBytes(root, journalPath);
          if (!boundJournal.equals(Buffer.from(releaseJSON({ ...journalState, install_basis: basis }))))
            throw Error('Qualification install basis readback differs; preserve UNKNOWN.');
        }
        expectedBasis = basis;
        qualificationDirectoryEntries(root, base, [
          'intent.json',
          'before-journal.json',
          'receipt.json',
          'claim.json',
          'publisher.json',
          'sdk.tgz',
          'sdk-receipt.json',
          'workflow.yml',
          'linux',
          'windows',
          'qualification.json',
        ]);
        qualificationFile(root, `${base}/receipt.json`, observed.publisher.receipt_bytes);
        qualificationFile(root, `${base}/claim.json`, Buffer.from(releaseJSON(observed.observed.claim)));
        qualificationFile(root, `${base}/publisher.json`, Buffer.from(releaseJSON(observed.publisher.proof)));
        qualificationFile(
          root,
          `${base}/workflow.yml`,
          readReleaseBytes(sealed.sourceRoot, '.github/workflows/agent-native-delivery.yml'),
        );
        const sdk = observed.producers[0]?.sdk;
        if (!sdk) throw Error('Qualified Linux SDK evidence missing.');
        qualificationFile(root, `${base}/sdk.tgz`, sdk.archive_bytes);
        qualificationFile(root, `${base}/sdk-receipt.json`, sdk.receipt_bytes);
        for (const row of observed.producers) {
          const target = row.request.target === 'bun-linux-x64' ? 'linux' : 'windows';
          const dir = `${base}/${target}`;
          releaseDirectory(root, dir);
          qualificationDirectoryEntries(root, dir, [
            `vida-agent-${context.selection.version}.tgz`,
            'candidate.json',
            'result.json',
            'provider.json',
            'manifest.json',
            'native-result.json',
            'installer',
          ]);
          qualificationFile(root, `${dir}/vida-agent-${context.selection.version}.tgz`, row.archive_bytes);
          qualificationFile(root, `${dir}/provider.json`, Buffer.from(releaseJSON(row.provider)));
          qualificationFile(root, `${dir}/result.json`, row.result_bytes);
          qualificationFile(root, `${dir}/manifest.json`, row.manifest_bytes);
          qualificationFile(root, `${dir}/native-result.json`, row.native_result_bytes);
          qualificationFile(root, `${dir}/installer`, row.installer_bytes);
          const primary = process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';
          qualificationFile(
            root,
            `${dir}/candidate.json`,
            Buffer.from(
              releaseJSON({
                schema:
                  row.request.target === primary ? 'VidaNativeRetargetCandidate/v1' : 'VidaNativeRetargetCandidate/v2',
                operation_id: input.operation,
                version: context.selection.version,
                source_binding: context.selection.source_binding,
                archive: `${dir}/vida-agent-${context.selection.version}.tgz`,
                pack_metadata: row.candidate.pack_metadata,
                ...(row.request.target === primary ? {} : { target: row.request.target }),
              }),
            ),
          );
        }
      });
      guard();
      const original = observed.producers[0];
      const sdk = original?.sdk;
      if (!original || !sdk) throw Error('Qualified producer SDK missing.');
      if (!retargetComplete) {
        await recordCISdkBeforeimage({
          root,
          operation: input.operation,
          version: context.selection.version,
          sourceBinding: context.selection.source_binding,
          sdk,
          runId: String(original.provider.run.id),
          runAttempt: original.provider.run.run_attempt,
          pair: observed.producers.map((row) => ({
            request_id: row.request.request_id,
            artifact_id: String(row.provider.artifact.id),
            transport_sha256: row.transport_sha256,
          })),
          expectedJournal: boundJournal,
          expectedPending: initialPending,
          recheck: guard,
        });
        for (const row of observed.producers) {
          const target = row.request.target === 'bun-linux-x64' ? 'linux' : 'windows';
          await stageNativeRetargetCandidate({
            root,
            operation: input.operation,
            candidateFile: `${base}/${target}/candidate.json`,
            sourceRoot: sealed.sourceRoot,
            boundSource: sealed.boundSource,
            guard: guardReleaseState,
          });
        }
        const source = { root, operation: input.operation, sourceRoot: sealed.sourceRoot };
        const options = { guard: guardReleaseState, boundSource: sealed.boundSource };
        await planReleaseRetarget({ ...source, actor: 'qualified-publication' }, options);
        await applyReleaseRetarget(source, options);
      }
      const targets = approvedGitHubTargets({ ...selected, sourceRoot: sealed.sourceRoot }, sealed.requests).map(
        (target, index) => {
          const row = observed.producers[index];
          if (!row || row.request.target !== target.target) throw Error('Qualified producer order differs.');
          return {
            ...target,
            observe: async () => ({
              schema: 'VidaCIDeliveryObservation/v1' as const,
              issuer: 'github-actions',
              run_id: String(row.provider.run.id),
              run_attempt: row.provider.run.run_attempt,
              artifact_id: String(row.provider.artifact.id),
              conclusion: 'success',
              checks: [{ id: 'native-build', status: 'passed' }],
              result_bytes: row.result_bytes,
            }),
          };
        },
      );
      const retainedTests = captureLocalReleaseTests({
        root,
        operation: input.operation,
        version: context.selection.version,
        sourceRoot: sealed.sourceRoot,
      });
      const formation = await verifyCIDeliveryFormationPair({
        root,
        operation: input.operation,
        version: context.selection.version,
        sourceRoot: sealed.sourceRoot,
        targets,
        boundSource: sealed.boundSource,
        recheck: guardReleaseState,
        recheckLocalTests: () => recheckLocalReleaseTests(retainedTests),
      });
      if (!isDeepStrictEqual(formation, expectedFormation))
        throw Error('Qualified expected formation differs; preserve UNKNOWN.');
      formationCommitted = true;
      return withReleaseRepairLocks(root, input.operation, () => {
        guard();
        const confirmed = readConfirmedCIDeliveryFormation(root);
        if (
          !confirmed ||
          confirmed.schema !== 'VidaLocalReleaseFormation/v2' ||
          !isDeepStrictEqual(confirmed, formation)
        )
          throw Error('Qualification formation readback differs; preserve UNKNOWN.');
        const pub = observed.publisher;
        const rows = observed.producers.map((row) => {
          if (!row.provider.job.id) throw Error('Qualified producer job identity missing.');
          return {
            target: row.request.target as 'bun-linux-x64' | 'bun-windows-x64',
            request_id: row.request.request_id,
            run_id: String(row.provider.run.id),
            run_attempt: row.provider.run.run_attempt,
            job_id: row.provider.job.id,
            quality_job_id: row.provider.quality_job?.id ?? null,
            artifact_id: String(row.provider.artifact.id),
            manifest_sha256: row.manifest_sha256,
            result_sha256: row.result_sha256,
            archive_sha256: row.archive_sha256,
            transport_sha256: row.transport_sha256,
            native_result_sha256: row.native_result_sha256,
            candidate_sha256: sha(
              readReleaseBytes(
                root,
                `${base}/${row.request.target === 'bun-linux-x64' ? 'linux' : 'windows'}/candidate.json`,
              ),
            ),
            installer_sha256: sha(row.installer_bytes),
            provider_sha256: row.provider_sha256,
          };
        });
        const body = {
          schema: 'VidaPublicationQualification/v1' as const,
          operation_id: input.operation,
          version: context.selection.version,
          source_commit: context.selection.commit,
          source_binding: context.selection.source_binding,
          formation_digest: formation.digest,
          intent_sha256: sha(readReleaseBytes(root, intentPath)),
          sdk_archive_sha256: sha(readReleaseBytes(root, `${base}/sdk.tgz`, ciTransportLimit)),
          sdk_receipt_sha256: sha(readReleaseBytes(root, `${base}/sdk-receipt.json`)),
          publication: {
            run_id: pub.run_id,
            run_attempt: pub.run_attempt,
            job_id: pub.job_id,
            artifact_id: pub.artifact_id,
            transport_sha256: pub.transport_sha256,
            receipt_sha256: pub.receipt_sha256,
            tag_sha: observed.observed.tagSha,
            release_id: observed.observed.releaseId,
            claim_sha256: observed.observed.claimDigest,
            assets_sha256: observed.observed.assetInventoryDigest,
            workflow_sha256: sha(readReleaseBytes(root, `${base}/workflow.yml`)),
            provider_sha256: sha(releaseJSON(pub.proof)),
          },
          producers: rows,
        };
        qualificationFile(root, markerPath, Buffer.from(releaseJSON({ ...body, digest: sha(releaseJSON(body)) })));
        return readPublicationQualification(root, input.operation, input.run_id, input.run_attempt);
      });
    },
    (source) => source.release(),
    'Publication qualification and Source cleanup failed.',
  );
}
function recheckCISdkPairReadback(
  root: string,
  input: ApprovedGitHubPair,
  sealed: SealedNativePair | null,
  previousArchive?: string,
): void {
  const receipt = `.agent/work/agent-local-release/${input.operation}/ci-sdk-intake.json`;
  if (!existsSync(releasePath(root, receipt, true))) {
    if (previousArchive) throw Error('Existing retarget lacks exact CI SDK pair custody; preserve UNKNOWN.');
    return;
  }
  const recorded: unknown = parseJSON(readReleaseBytes(root, receipt).toString('utf8'));
  if (
    !isRecord(recorded) ||
    recorded.schema !== 'VidaCISdkIntake/v1' ||
    recorded.operation_id !== input.operation ||
    recorded.version !== input.version ||
    !sealed ||
    recorded.source_binding !== sealed.requests.linux.source_binding ||
    recorded.run_id !== input.run_id ||
    recorded.run_attempt !== input.run_attempt ||
    (previousArchive !== undefined && recorded.archive_sha256 !== previousArchive)
  )
    throw Error('CI SDK pair readback differs from recorded custody; preserve UNKNOWN.');
  const selected = [input.linux, input.windows].map((item) => ({
    request_id: item.request_id,
    artifact_id: item.artifact_id,
    transport_sha256: sha(readReleaseBytes(root, item.transport_path, ciTransportLimit)),
  }));
  if (!isDeepStrictEqual(recorded.pair, selected))
    throw Error('CI SDK pair readback differs from recorded transports; preserve UNKNOWN.');
}

async function verifyObservedGitHubFormationPair(input: ApprovedGitHubPair, sealed: SealedNativePair | null) {
  const root = input.root ?? rootDefault;
  const recheck = () => {
    sealed?.recheck();
    recheckCISdkPairReadback(root, input, sealed);
  };
  recheck();
  const targets = approvedGitHubTargets({ ...input, sourceRoot: sealed?.sourceRoot }, sealed?.requests);
  const beforeJournal = readReleaseBytes(root, `.agent/work/agent-local-release/${input.operation}/release.json`);
  const beforePending = readReleaseBytes(root, '.agent/work/agent-local-release/pending.json');
  await verifyLocalReleaseTests({
    root,
    operation: input.operation,
    version: input.version,
    sourceRoot: sealed?.sourceRoot,
    recheck,
    ci: { targets },
  });
  const formed = readConfirmedCIDeliveryFormation(root);
  if (!formed || formed.schema !== 'VidaLocalReleaseFormation/v2' || formed.operation_id !== input.operation)
    throw Error('Ordinary install formation readback differs.');
  await bindOrdinaryInstall(
    root,
    input.operation,
    input.version,
    beforeJournal,
    beforePending,
    formed,
    sealed?.sourceRoot,
    recheck,
  );
  return formed;
}
/** Observe the fixed project workflow only after its actual run has completed. */
export async function verifyApprovedGitHubFormationPair(input: ApprovedGitHubPair) {
  const root = input.root ?? rootDefault;
  const sealed = openNativePairSelection(root, input);
  return withWorkspaceDatabaseCloseAsync(
    sealed,
    () => verifyObservedGitHubFormationPair(input, sealed),
    (source) => source?.release(),
    'Native pair verification and Source cleanup failed.',
  );
}
/** Verify both provider artifacts before staging either target through the existing retarget owner. */
export async function stageApprovedGitHubFormationPair(input: ApprovedGitHubPair & { actor: string }) {
  const root = input.root ?? rootDefault;
  if (typeof input.actor !== 'string' || !input.actor.trim() || input.actor.length > 256)
    throw Error('Retarget actor is invalid.');
  const retarget = `.agent/work/agent-local-release/${input.operation}/retarget`;
  const sealed = openNativePairSelection(root, input);
  const sourceRoot = sealed?.sourceRoot;
  return withWorkspaceDatabaseCloseAsync(
    sealed,
    async () => {
      if (existsSync(releasePath(root, retarget, true))) {
        const completed = await verifyCompletedReleaseRetargetHandoff({ root, operation: input.operation, sourceRoot });
        if (!completed) throw Error('Existing retarget staging requires inspection; preserve UNKNOWN.');
        recheckCISdkPairReadback(root, input, sealed, completed.previous_archive_sha256);
        return await verifyObservedGitHubFormationPair(input, sealed);
      }
      const journalSnapshot = readReleaseBytes(root, `.agent/work/agent-local-release/${input.operation}/release.json`);
      const pendingSnapshot = readReleaseBytes(root, '.agent/work/agent-local-release/pending.json');
      const source = releaseSourceBinding(sourceRoot ?? root).source_binding;
      const targets = approvedGitHubTargets({ ...input, sourceRoot }, sealed?.requests);
      if (input.linux.artifact_id === input.windows.artifact_id) throw Error('Selected target artifacts differ.');
      const rows: Array<{
        target: 'bun-linux-x64' | 'bun-windows-x64';
        request: CIDeliveryRequest;
        request_bytes: Buffer;
        selected: ApprovedGitHubPair['linux'];
        candidate: CIDeliveryCandidate;
        archive_bytes: Buffer;
        transport_sha256: string;
        sdk?: ObservedCISdkPack;
      }> = [];
      for (const target of targets) {
        const selected = target.target === 'bun-linux-x64' ? input.linux : input.windows;
        if (!/^[a-f0-9]{64}$/.test(selected.request_id)) throw Error('Target request identity invalid.');
        const requestPath = `.agent/work/agent-local-release/${input.operation}/ci/${selected.request_id}/request.json`;
        sealed?.recheck();
        const requestBytes = target.request
          ? Buffer.from(releaseJSON(target.request))
          : readFileSync(localFile(root, requestPath));
        const request: unknown = target.request ?? parseJSON(requestBytes.toString('utf8'));
        validateCIDeliveryRequest(request);
        if (
          request.request_id !== selected.request_id ||
          request.operation_id !== input.operation ||
          request.version !== input.version ||
          request.target !== target.target ||
          request.source_binding !== source
        )
          throw Error('Target request or Source differs.');
        const observed = await observeGitHubCIDeliveryWithCandidate({
          root,
          request,
          profile: target.profile,
          run_id: input.run_id,
          run_attempt: input.run_attempt,
          artifact_id: selected.artifact_id,
          transport_path: selected.transport_path,
          ...(sourceRoot ? { source_root: sourceRoot } : {}),
          ...(input.token ? { token: input.token } : {}),
          signal: AbortSignal.timeout(30_000),
        });
        sealed?.recheck();
        rows.push({ target: target.target, request, request_bytes: requestBytes, selected, ...observed });
      }
      if (rows.length !== 2 || releaseSourceBinding(sourceRoot ?? root).source_binding !== source)
        throw Error('Target Source changed.');
      for (const row of rows) {
        const requestPath = `.agent/work/agent-local-release/${input.operation}/ci/${row.request.request_id}/request.json`;
        const transport = localFile(root, row.selected.transport_path);
        const transportStat = lstatSync(transport);
        if (!transportStat.isFile() || transportStat.size > ciTransportLimit)
          throw Error('Provider transport invalid.');
        if (
          !readFileSync(localFile(root, requestPath)).equals(row.request_bytes) ||
          sha(readFileSync(transport)) !== row.transport_sha256
        )
          throw Error('Target request or provider transport changed.');
      }
      sealed?.recheck();
      if (existsSync(releasePath(root, retarget, true)))
        throw Error('Retarget staging changed during provider observation; preserve UNKNOWN.');
      const sdk = rows.find((row) => row.target === 'bun-linux-x64')?.sdk;
      if (sdk) {
        if (!sealed) throw Error('CI SDK intake requires a committed pair selection.');
        await recordCISdkBeforeimage({
          root,
          operation: input.operation,
          version: input.version,
          sourceBinding: source,
          sdk,
          runId: input.run_id,
          runAttempt: input.run_attempt,
          pair: rows.map((row) => ({
            request_id: row.request.request_id,
            artifact_id: row.selected.artifact_id,
            transport_sha256: row.transport_sha256,
          })),
          expectedJournal: journalSnapshot,
          expectedPending: pendingSnapshot,
          recheck: sealed.recheck,
        });
      }
      const parent = `.tmp/ci-retarget/${input.operation}`;
      releaseDirectory(root, parent);
      const primary = process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';
      for (const row of rows) {
        const folder = `${parent}/${row.request.request_id}`;
        mkdirSync(releasePath(root, folder, true), { mode: 0o700 });
        const archive = `${folder}/${row.candidate.pack_metadata[0]!.filename}`;
        writeFileSync(releasePath(root, archive, true), row.archive_bytes, { flag: 'wx', mode: 0o600 });
        const descriptor = `${folder}/candidate.json`;
        writeFileSync(
          releasePath(root, descriptor, true),
          JSON.stringify({
            schema: row.target === primary ? 'VidaNativeRetargetCandidate/v1' : 'VidaNativeRetargetCandidate/v2',
            operation_id: input.operation,
            version: input.version,
            source_binding: source,
            archive,
            pack_metadata: row.candidate.pack_metadata,
            ...(row.target === primary ? {} : { target: row.target }),
          }),
          { flag: 'wx', mode: 0o600 },
        );
        await stageNativeRetargetCandidate({
          root,
          operation: input.operation,
          candidateFile: descriptor,
          sourceRoot,
          guard: sealed?.recheck,
        });
        const staged = readNativeRetargetCandidate({
          root,
          operation: input.operation,
          ...(row.target === primary ? {} : { target: row.target }),
          sourceRoot,
        });
        if (
          staged.archive_sha256 !== row.candidate.archive_sha256 ||
          staged.manifest_sha256 !== row.candidate.manifest_sha256 ||
          !isDeepStrictEqual(staged.manifest, row.candidate.manifest)
        )
          throw Error('Staged candidate differs from provider observation; preserve stage.');
      }
      await planReleaseRetarget(
        { root, operation: input.operation, actor: input.actor, sourceRoot },
        { guard: sealed?.recheck },
      );
      await applyReleaseRetarget({ root, operation: input.operation, sourceRoot }, { guard: sealed?.recheck });
      return await verifyObservedGitHubFormationPair(input, sealed);
    },
    (source) => source?.release(),
    'Native pair staging and Source cleanup failed.',
  );
}
function verifyQualifiedPublicationAssurance(root: string, operation: string, version: string) {
  const state = releaseState(releasePath(root, `.agent/work/agent-local-release/${operation}/release.json`));
  if (state.install_basis?.mode === 'ordinary') {
    const binding = verifyPairedNativeInstallBinding(root, operation);
    if (binding?.mode !== 'ordinary' || state.version !== version || typeof state.source_binding !== 'string')
      throw Error('Ordinary install assurance differs; preserve UNKNOWN.');
    const context = readNativePairSelection(root, operation, 'historical');
    const source = context ? openNativePairCommittedSource(root, context) : null;
    return withWorkspaceDatabaseClose(
      source,
      () => {
        const sourceRoot = source?.sourceRoot ?? root;
        const tests = captureLocalReleaseTests({ root, operation, version, sourceRoot });
        recheckLocalReleaseTests(tests);
        if (context) recheckNativePairSelection(root, operation, context, 'historical');
        if (releaseSourceBinding(sourceRoot).source_binding !== state.source_binding)
          throw Error('Ordinary install Source changed.');
        return { source_binding: state.source_binding };
      },
      (committed) => committed?.release(),
      'Ordinary assurance and Source cleanup failed.',
    );
  }
  const formed = readConfirmedCIDeliveryFormation(root);
  if (
    formed?.schema === 'VidaLocalReleaseFormation/v2' &&
    formed.operation_id === operation &&
    formed.version === version
  ) {
    const qualification = readUniquePublicationQualification(root, operation);
    if (qualification.formation_digest !== formed.digest || qualification.version !== version)
      throw Error('Paired publication qualification differs.');
    const context = readNativePairSelection(root, operation, 'historical');
    if (!context) throw Error('Sealed native pair required for qualification.');
    const source = openNativePairCommittedSource(root, context);
    return withWorkspaceDatabaseClose(
      source,
      () => {
        const tests = captureLocalReleaseTests({ root, operation, version, sourceRoot: source.sourceRoot });
        recheckNativePairSelection(root, operation, context, 'historical');
        recheckLocalReleaseTests(tests);
        if (releaseSourceBinding(source.sourceRoot).source_binding !== qualification.source_binding)
          throw Error('Paired qualification Source changed.');
        return { source_binding: qualification.source_binding };
      },
      (committed) => committed.release(),
      'Publication assurance and Source cleanup failed.',
    );
  }
  throw new Error('CI evidence invalid.');
}
async function bindOrdinaryInstall(
  root: string,
  operation: string,
  version: string,
  beforeJournal: Buffer,
  beforePending: Buffer,
  formation: FormationPointer | FormationPointerV2,
  sourceRoot?: string,
  recheck?: () => void,
): Promise<void> {
  const journalPath = `.agent/work/agent-local-release/${operation}/release.json`;
  await withReleaseRepairLocks(root, operation, () => {
    recheck?.();
    if (
      !readReleaseBytes(root, journalPath).equals(beforeJournal) ||
      !readReleaseBytes(root, '.agent/work/agent-local-release/pending.json').equals(beforePending) ||
      !isDeepStrictEqual(readConfirmedCIDeliveryFormation(root), formation)
    )
      throw Error('Ordinary install admission changed; preserve UNKNOWN.');
    const state = releaseState(releasePath(root, journalPath));
    if (existsSync(releasePath(root, `.agent/work/agent-local-release/${operation}/publication-qualification`, true)))
      throw Error('Publication custody cannot become ordinary admission; preserve UNKNOWN.');
    if (
      state.operation_id !== operation ||
      state.version !== version ||
      (!state.install_basis && (state.status !== 'awaiting_assurance' || state.install_started)) ||
      typeof state.tarball_sha256 !== 'string' ||
      state.source_binding !== formation.source_binding ||
      formation.operation_id !== operation ||
      formation.version !== version
    )
      throw Error('Ordinary install admission is not eligible.');
    const candidate = readNativeRetargetCandidate({ root, operation, published: true, sourceRoot });
    if (
      candidate.archive_sha256 !== state.tarball_sha256 ||
      candidate.source_binding !== state.source_binding ||
      releaseSourceBinding(sourceRoot ?? root).source_binding !== state.source_binding
    )
      throw Error('Ordinary install candidate or Source changed; preserve UNKNOWN.');
    const admission = {
      schema: 'VidaOrdinaryInstallAdmission/v1',
      operation_id: operation,
      version,
      source_binding: formation.source_binding,
      candidate_sha256: state.tarball_sha256,
      formation,
    };
    const admissionBytes = Buffer.from(releaseJSON(admission));
    const basisBody = {
      schema: 'VidaReleaseInstallBasis/v1' as const,
      mode: 'ordinary' as const,
      operation_id: operation,
      admission_sha256: sha(admissionBytes),
      candidate_sha256: state.tarball_sha256,
    };
    const basis = { ...basisBody, digest: sha(releaseJSON(basisBody)) };
    if (state.install_basis && !isDeepStrictEqual(state.install_basis, basis))
      throw Error('Ordinary install basis differs; preserve UNKNOWN.');
    qualificationFile(
      root,
      `.agent/work/agent-local-release/${operation}/ordinary-install-admission.json`,
      admissionBytes,
    );
    if (!state.install_basis) saveReleaseState(releasePath(root, journalPath), { ...state, install_basis: basis });
    if (!isDeepStrictEqual(releaseState(releasePath(root, journalPath)).install_basis, basis))
      throw Error('Ordinary install basis readback differs; preserve UNKNOWN.');
  });
}
export async function verifyLocalReleaseAssurance({
  root = rootDefault,
  operation,
  version,
  ci,
  sourceRoot,
  recheck,
}: VerifyInput) {
  if (!isRecord(ci)) return verifyQualifiedPublicationAssurance(root, operation, version);
  if (isTargetCi(ci)) {
    if (
      ci.targets.length === 2 &&
      ci.targets.every(
        (item) => JSON.stringify(item.profile.required_checks) === JSON.stringify(minimumNativeDeliveryChecks),
      )
    )
      return verifyLocalReleaseTests({ root, operation, version, ci, sourceRoot, recheck });
  } else {
    const profile = isRecord(ci.profile) ? ci.profile : undefined;
    if (JSON.stringify(profile?.required_checks) === JSON.stringify(minimumNativeDeliveryChecks))
      return verifyCIDeliveryEvidence({ root, operation, version, ci, sourceRoot, recheck });
  }
  const tested = await verifyLocalReleaseTests({ root, operation, version, ci });
  const folder = path.join(root, '.agent/work/agent-local-release', operation);
  const seal = asRecord(read(path.join(folder, 'source-seal.json')), 'Source seal invalid.');
  const proofFile = path.join(folder, 'assurance.json');
  if (!existsSync(proofFile))
    throw new Error('awaiting_assurance: three actual fresh reviews, reverse validation and current CLEAR required.');
  const proof = asRecord(read(proofFile), 'Assurance proof invalid.');
  const release = asRecord(read(path.join(folder, 'release.json')), 'Release record invalid.');
  const packFilename = releasePackFilename(release.pack_metadata);
  const sealedFingerprint = requiredString(seal, 'sealed_fingerprint', 'Source seal fingerprint invalid.');
  const sourceBinding = requiredString(seal, 'source_binding', 'Source seal binding invalid.');
  const tarballSha256 = requiredString(seal, 'tarball_sha256', 'Source seal archive digest invalid.');
  const tarball = path.join(root, '.tmp/releases', operation, packFilename);
  if (
    seal.operation_id !== operation ||
    seal.version !== version ||
    sourceBinding !== tested.source_binding ||
    proof.operation_id !== operation ||
    proof.sealed_fingerprint !== sealedFingerprint ||
    sha(readFileSync(tarball)) !== tarballSha256
  )
    throw new Error('Assurance source, archive or operation binding differs.');
  verifyForwardReviewSet(root, operation, sealedFingerprint, proof.reviews, '.agent/release-assurance');
  const scopePath = requiredString(proof, 'scope_path', 'Public source scope path missing.');
  const scope = asRecord(read(localFile(root, scopePath)), 'Public source scope evidence invalid.');
  if (!isScopeSnapshot(scope)) throw new Error('Public source scope evidence missing.');
  for (const entry of scope.entries)
    if (!entry.exists || sha(readFileSync(localFile(root, entry.path))) !== entry.sha256)
      throw new Error('Public source scope evidence is stale.');
  if (
    !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(requiredString(proof, 'clear_work_id', 'CLEAR work context invalid.')) ||
    !/^[a-z0-9][a-z0-9-]{0,63}$/.test(requiredString(proof, 'repository_id', 'CLEAR work context invalid.')) ||
    !/^[a-z0-9][a-z0-9-]{0,63}$/.test(requiredString(proof, 'project_id', 'CLEAR work context invalid.'))
  )
    throw new Error('CLEAR work context invalid.');
  const repositoryId = requiredString(proof, 'repository_id', 'CLEAR repository invalid.');
  const projectId = requiredString(proof, 'project_id', 'CLEAR project invalid.');
  const clearWorkId = requiredString(proof, 'clear_work_id', 'CLEAR work identifier invalid.');
  const sourceRevision = requiredString(scope, 'digest', 'Public source scope digest invalid.');
  const output = await runCommand(
    process.execPath,
    [
      path.join(root, 'packages/agent/bin/vida-agent.ts'),
      'documentation-clear',
      '--mode',
      'verify',
      '--project-root',
      root,
      '--repository',
      repositoryId,
      '--project',
      projectId,
      '--work-id',
      clearWorkId,
      '--source-revision',
      sourceRevision,
    ],
    { cwd: root },
  );
  const closeout = asRecord(parseJSON(output), 'Current public CLEAR closeout response invalid.');
  if (closeout.status !== 'verified') throw new Error('Current public CLEAR closeout is not verified.');
  return { source_binding: sourceBinding };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [mode, operation] = process.argv.slice(2);
  if ((mode !== '--source' && mode !== '--seal') || !operation || !/^[a-z0-9][a-z0-9-]{0,95}$/.test(operation))
    throw new Error('Usage: release-assurance.mjs --source OPERATION | --seal OPERATION');
  if (mode === '--source') {
    const pending = asRecord(
      read(path.join(rootDefault, '.agent/work/agent-local-release/pending.json')),
      'Pending release invalid.',
    );
    if (pending.operation_id !== operation) throw new Error('Pending release differs.');
    console.log(
      JSON.stringify({
        operation_id: operation,
        version: requiredString(pending, 'version', 'Pending release version invalid.'),
        ...releaseSourceBinding(),
      }),
    );
    process.exitCode = 0;
  } else {
    console.log(JSON.stringify(writeLocalSourceSeal({ root: rootDefault, operation })));
  }
}
