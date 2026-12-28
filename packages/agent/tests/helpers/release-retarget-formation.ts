import type { executeMutationCommand } from '../../tooling/mutation-evidence.ts';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import JSZip from 'jszip';
import { readPin } from '../../bin/bun.ts';
import { discoveryResourceIdentity } from '../../bin/standalone-resources.ts';
import { linkFixturePath } from '../../tooling/admission-gate-fixture.js';
import { parseReleaseState, releaseState } from '../../bin/local-release-artifacts.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import {
  stageNativeRetargetCandidate,
  planReleaseRetarget,
  applyReleaseRetarget,
  readNativeRetargetCandidate,
} from '../../bin/repair-release-retarget.ts';
import { executeRelease, prepareRelease, runCommand } from '../../../../tooling/agent/release-local.ts';
import * as releaseLocal from '../../../../tooling/agent/release-local.ts';
import {
  testInputBinding,
  verifyLocalPackTests,
  verifyLocalReleaseTests,
  verifyLocalReleaseAssurance,
  verifyApprovedGitHubFormationPair,
} from '../../../../tooling/agent/release-assurance.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import type { CanonicalJsonValue } from '../../src/contracts/canonical-json-core.ts';
import {
  type verifyCIDeliveryFormationPair,
  readConfirmedCIDeliveryFormation,
  recordCIDeliveryRequest,
  encodeCIDeliveryResult,
} from '../../../../tooling/agent/release-ci-evidence.ts';
import { smokeNativeInstruction } from '../../../../tooling/agent/native-ci-delivery.ts';
import { sdkCompatibilityManifest } from '../../tooling/pack-sdk.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import {
  type RetargetCase,
  testFile,
  version,
  operation,
  mockedFetch,
  fetchURL,
  custody,
  roots,
} from './release-retarget-core.ts';
import { read, isStringRecord } from './release-retarget-data.ts';
import { write, metadata } from './release-retarget-candidate.ts';
import { targetCandidateFixture } from './release-retarget-target.ts';
import { fixture } from './release-retarget-fixture.ts';

const formationCases: RetargetCase[] = [];

const formationScenarios = [
  ['integration', 'integration'],
  ['provider', 'incomplete'],
  ['cardinality', 'invalid'],
  ['commit', 'invalid'],
  ['failed', 'invalid'],
  ['mixed-version', 'invalid'],
  ['mixed-source', 'invalid'],
  ['duplicate', 'invalid'],
  ['drift', 'invalid'],
  ['job', 'provider'],
  ['success', 'provider'],
  ['integrity', 'integrity'],
  ['assurance', 'integrity'],
  ['ordinary-install', 'provider'],
  ['ordinary-retry', 'provider'],
  ['admission-conflict', 'provider'],
] as const;

type FormationScenario = (typeof formationScenarios)[number][0];

function installFormationDependencies(root: string) {
  const originalManifest: unknown = JSON.parse(read(root, 'packages/agent/package.json').toString('utf8'));
  assert.ok(isFixtureRecord(originalManifest));
  const sourceRoot = path.resolve(path.dirname(testFile), '../../..');
  const maintainedManifest: unknown = JSON.parse(read(sourceRoot, 'packages/agent/package.json').toString('utf8'));
  assert.ok(isObjectValue(maintainedManifest) && maintainedManifest !== null && 'dependencies' in maintainedManifest);

  const { dependencies: maintainedDependencies } = maintainedManifest;

  if (!isStringRecord(maintainedDependencies)) throw new Error('maintained manifest dependencies are malformed');
  assert.ok('devDependencies' in maintainedManifest);
  const { devDependencies: maintainedDevDependencies } = maintainedManifest;

  if (!isStringRecord(maintainedDevDependencies)) throw new Error('maintained manifest devDependencies are malformed');
  write(root, 'packages/agent/package.json', {
    ...originalManifest,
    packageManager: `bun@${Bun.version}`,
    scripts: {},
    dependencies: { '@openclaw/fs-safe': maintainedDependencies['@openclaw/fs-safe'] },
    devDependencies: { tar: maintainedDevDependencies.tar },
    engines: { bun: Bun.version, node: '24.0.0', npm: '12.x' },
  });
  write(root, 'packages/agent/.bun-version', Bun.version + '\n');
  write(root, 'packages/agent/bun.lock', read(sourceRoot, 'packages/agent/bun.lock'));
  mkdirSync(path.join(root, 'packages/agent/node_modules'));

  for (const name of ['@openclaw', 'tar']) {
    const dir = path.join('packages/agent/node_modules', name);
    linkFixturePath(path.join(root, dir), path.join(sourceRoot, dir));
  }

  const localRequire = createRequire(path.join(root, 'packages/agent/package.json'));
  assert.equal(
    localRequire.resolve('tar'),
    createRequire(path.join(sourceRoot, 'packages/agent/package.json')).resolve('tar'),
  );
  const installedTar: unknown = localRequire('tar/package.json');
  assert.ok(isObjectValue(installedTar) && installedTar !== null && 'version' in installedTar);
  assert.equal(installedTar.version, maintainedDevDependencies.tar);

  return sourceRoot;
}

async function prepareFormationRelease(root: string, caseName: FormationScenario) {
  if (caseName === 'integration') rmSync(path.join(root, '.agent'), { recursive: true });

  const sourceRoot = installFormationDependencies(root);
  const prepared = caseName === 'integration' ? await prepareRelease(root) : { version, operation_id: operation };

  assert.ok(prepared);

  if (caseName === 'integration') assert.equal(prepared.version, '0.1.3');
  const current = { root, operation: prepared.operation_id };
  const selectedVersion = prepared.version;
  const releaseFolder = '.agent/work/agent-local-release/' + prepared.operation_id;
  const tarballPath = '.tmp/releases/' + prepared.operation_id + '/vida-agent-' + selectedVersion + '.tgz';
  const initial = read(root, releaseFolder + '/release.json');
  const inputs = ['packages/agent/lib.js'];

  const tests = ['retained-behavior', 'static', 'release-local'].map((lane) => {
    const file = '.tmp/' + lane + '-pack-fixture.json';
    write(root, file, { exit_code: 0, command: 'fixture', started_at: 'fixture', completed_at: 'fixture' });

    return {
      lane,
      path: file,
      inputs,
      sha256: sha(read(root, file)),
      input_binding: testInputBinding(root, inputs),
    };
  });

  write(root, releaseFolder + '/tests.json', {
    operation_id: prepared.operation_id,
    version: selectedVersion,
    tests,
  });

  return { current, selectedVersion, releaseFolder, tarballPath, sourceRoot, initial, caseName };
}

type FormationRelease = Awaited<ReturnType<typeof prepareFormationRelease>>;

async function checkSdkPack({ current, selectedVersion, tarballPath, releaseFolder, initial }: FormationRelease) {
  const { root } = current;
  let calls = 0;
  const sdk = sdkCompatibilityManifest({ root: path.join(root, 'packages/agent') }).bytes;
  const contents = { 'package/package.json': sdk, 'package/lib.js': read(root, 'packages/agent/lib.js') };
  const tarball = Buffer.from(await new Bun.Archive(contents, { compress: 'gzip' }).bytes());

  const files = Object.entries(contents).map(([name, data]) => ({
    path: name.slice('package/'.length),
    size: data.length,
  }));

  const pack = metadata(tarball, files, selectedVersion);

  const command: typeof runCommand = async (_command, args) => {
    calls++;
    assert.ok(args.includes('--pack'));
    write(root, tarballPath, tarball);

    return json(pack);
  };

  const npm = { ...current, distribution: 'npm', npmCli: testFile } as const;
  const packOnly = { ...npm, packOnly: true, command } as const;
  await assert.rejects(
    executeRelease({ ...packOnly, qualify: verifyLocalReleaseTests }),
    /trusted controller observation/,
  );
  assert.equal(calls, 0);
  write(root, releaseFolder + '/release.json', initial);

  const result = await executeRelease({ ...packOnly, qualify: verifyLocalPackTests });
  assert.equal(result.status, 'awaiting_assurance');
  assert.equal(calls, 1);
  assert.deepEqual(read(root, tarballPath), tarball);
  await assert.rejects(verifyLocalReleaseAssurance({ ...current, version: selectedVersion }), /CI evidence invalid/);

  await assert.rejects(executeRelease({ ...npm, qualify: verifyLocalPackTests }), /SDK archives are library-only/);
  assert.equal(calls, 1);
}

async function stageFormationPair({ current, caseName, selectedVersion }: FormationRelease) {
  const { root } = current;

  if (caseName === 'ordinary-install')
    write(root, 'packages/agent/instructions/development-lifecycle.md', 'fixture instruction\n');

  const primaryTarget =
    caseName === 'ordinary-install' && process.platform === 'win32' ? 'bun-windows-x64' : 'bun-linux-x64';

  const peerTarget = primaryTarget === 'bun-linux-x64' ? 'bun-windows-x64' : 'bun-linux-x64';

  const stageTarget = (target: 'bun-linux-x64' | 'bun-windows-x64') =>
    targetCandidateFixture(root, target, target, current.operation, selectedVersion);

  const primary = await stageTarget(primaryTarget);
  const primaryRaw: unknown = JSON.parse(read(root, primary.candidatePath).toString('utf8'));

  if (!isFixtureRecord(primaryRaw)) throw new Error('primary native candidate fixture is malformed');
  const { target: _target, ...primaryFields } = primaryRaw;
  const primaryFile = '.tmp/primary-native.json';

  if (caseName === 'ordinary-retry') {
    const stage = () => stageNativeRetargetCandidate({ ...current, candidateFile: primaryFile });
    write(root, primaryFile, { ...primaryRaw, schema: 'VidaNativeRetargetCandidate/v1' });
    await assert.rejects(stage(), /repair contract fields differ/);
    write(root, primaryFile, primaryFields);
    await assert.rejects(stage(), /candidate identity differs/);
    write(root, primaryFile, { ...primaryRaw, target: 'foreign' });
    await assert.rejects(stage(), /candidate identity differs/);
  }

  write(root, primaryFile, { ...primaryFields, schema: 'VidaNativeRetargetCandidate/v1' });
  await stageNativeRetargetCandidate({ ...current, candidateFile: primaryFile });

  const peer = await stageTarget(peerTarget);
  await stageNativeRetargetCandidate({ ...current, candidateFile: peer.candidatePath });

  return { primary, peer, primaryTarget, peerTarget } as const;
}

async function checkDeniedNativeInstall({ current, releaseFolder }: FormationRelease) {
  const { root } = current;
  await planReleaseRetarget({ ...current, actor: 'isolated fixture controller' });
  await applyReleaseRetarget(current);
  assert.equal(readNativeRetargetCandidate({ ...current, published: true }).manifest.target, 'bun-linux-x64');
  assert.equal(
    readNativeRetargetCandidate({ ...current, target: 'bun-windows-x64' }).manifest.target,
    'bun-windows-x64',
  );
  const beforeDeniedInstall = read(root, releaseFolder + '/release.json');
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
  const deniedJournal = read(root, releaseFolder + '/release.json');
  assert.deepEqual(deniedJournal, beforeDeniedInstall);
  const denied: unknown = JSON.parse(deniedJournal.toString('utf8'));
  assert.ok(isFixtureRecord(denied));

  if (!isFixtureRecord(denied)) throw new Error('denied release journal must be an object');
  assert.notEqual(denied.install_started, true);
  assert.equal(existsSync(path.join(root, '.agent/work/agent-local-release/successful.json')), false);
  write(root, '.tmp/denied-native-install.json', deniedJournal);
  write(root, releaseFolder + '/release.json', beforeDeniedInstall);
}

type StagedFormation = Awaited<ReturnType<typeof stageFormationPair>>;

function prepareFormationTargets(
  { current, tarballPath, releaseFolder, caseName }: FormationRelease,
  { primary }: StagedFormation,
) {
  const { root } = current;
  const candidate = readNativeRetargetCandidate(current);
  write(root, tarballPath, primary.bytes);
  const journal = releaseState(path.join(root, releaseFolder, 'release.json'));
  write(
    root,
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

        const observation = {
          issuer: 'github-actions',
          run_id: '123',
          run_attempt: 1,
          conclusion: 'success',
          checks,
        } as const;

        const result_bytes = encodeCIDeliveryResult({
          request,
          candidate,
          profile,
          observation,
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
          ...observation,
          artifact_id: String(index + 1),
          result_bytes,
        };
      },
    };
  });

  const formedPath = path.join(root, '.agent/work/agent-local-release/formed.json');

  return { targets, context, candidate, formedPath };
}

type FormationPair = FormationRelease & StagedFormation & ReturnType<typeof prepareFormationTargets>;

function providerRun() {
  return {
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
}

function githubPairInput({ current, selectedVersion, targets }: FormationPair, transportPaths: string[]) {
  return {
    ...current,
    version: selectedVersion,
    source_commit: providerRun().head_sha,
    run_id: '123',
    run_attempt: 1,
    linux: { request_id: targets[0]!.request_id, artifact_id: '1', transport_path: transportPaths[0]! },
    windows: { request_id: targets[1]!.request_id, artifact_id: '2', transport_path: transportPaths[1]! },
  };
}

async function checkIncompleteProvider(pair: FormationPair) {
  const { formedPath } = pair;
  const oldFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = mockedFetch(oldFetch, async (input) => {
    providerCalls++;
    assert.equal(
      String(fetchURL(input)),
      'https://api.github.com/repos/pomazanbohdan/vida-stack-lite/actions/runs/123/attempts/1',
    );

    return new Response(JSON.stringify({ ...providerRun(), status: 'in_progress', conclusion: null }));
  });

  try {
    await assert.rejects(
      verifyApprovedGitHubFormationPair(githubPairInput(pair, ['.tmp/linux.zip', '.tmp/windows.zip'])),
      /provider run response malformed|run\/attempt\/workflow differs/,
    );
  } finally {
    globalThis.fetch = oldFetch;
  }

  assert.equal(providerCalls, 1);
  assert.equal(existsSync(formedPath), false);
}

async function checkInvalidFormation(pair: FormationPair) {
  const { caseName, current, selectedVersion, targets, formedPath, releaseFolder } = pair;
  const { root } = current;
  const input = (rows: typeof targets) => ({ ...current, version: selectedVersion, ci: { targets: rows } });

  if (caseName === 'duplicate') {
    await assert.rejects(verifyLocalReleaseTests(input([targets[0]!, targets[0]!])), /exact Linux and Windows/);

    return;
  }

  if (caseName === 'cardinality') {
    await assert.rejects(verifyLocalReleaseTests(input(targets.slice(0, 1))), /two target/);
    assert.equal(existsSync(formedPath), false);

    return;
  }

  const changed = [...targets];
  const second = targets[1];

  if (caseName === 'commit') {
    assert.ok(second?.profile.github);
    changed[1] = {
      ...second,
      profile: { ...second.profile, github: { ...second.profile.github, source_commit: 'e'.repeat(40) } },
    };

    await assert.rejects(verifyLocalReleaseTests(input(changed)), /provider run/);
    assert.equal(existsSync(formedPath), false);

    return;
  }

  assert.ok(second);
  const logPath = '.tmp/static-pack-fixture.json';
  const priorLog = caseName === 'drift' ? read(root, logPath) : undefined;
  changed[1] = {
    ...second,
    observe: async (request) => {
      const observed = await second.observe(request);

      if (caseName === 'failed') return { ...observed, conclusion: 'failed' };

      if (caseName === 'drift') {
        write(root, logPath, 'changed during observation');

        return observed;
      }

      const field = caseName === 'mixed-version' ? 'version' : 'source_binding';
      const parsed: unknown = JSON.parse(observed.result_bytes.toString('utf8'));
      assert.ok(isFixtureRecord(parsed));

      return {
        ...observed,
        result_bytes: Buffer.from(json({ ...parsed, [field]: field === 'version' ? '0.1.4' : 'f'.repeat(64) })),
      };
    },
  };

  if (caseName === 'failed') {
    const reason = /actual complete controller observation/;
    await assert.rejects(verifyLocalReleaseTests(input(changed)), reason);
    assert.equal(existsSync(formedPath), false);
    await assert.rejects(verifyLocalReleaseAssurance(input(changed)), reason);

    return;
  }

  if (priorLog !== undefined) {
    await assert.rejects(verifyLocalReleaseTests(input(changed)), /Local test evidence changed/);
    write(root, logPath, priorLog);
    assert.equal(existsSync(formedPath), false);

    for (const target of targets)
      assert.equal(existsSync(path.join(root, releaseFolder, 'ci', target.request_id, 'result.json')), false);

    return;
  }

  await assert.rejects(verifyLocalReleaseTests(input(changed)), /result request differs/);
}

async function checkFormationIntegrity({ current, releaseFolder, caseName, targets, selectedVersion }: FormationPair) {
  const { root } = current;
  const formed = await verifyLocalReleaseTests({ ...current, version: selectedVersion, ci: { targets } });

  if (!('targets' in formed)) throw new Error('Target formation is missing.');
  assert.deepEqual(readConfirmedCIDeliveryFormation(root), formed);

  if (caseName === 'integrity') {
    const resultPath = path.join(root, releaseFolder, 'ci', formed.targets[0]!.request_id, 'result.json');
    const beforeResult = readFileSync(resultPath);
    writeFileSync(resultPath, 'changed');
    assert.throws(() => readConfirmedCIDeliveryFormation(root), /result changed/);
    writeFileSync(resultPath, beforeResult);
  } else {
    await verifyLocalReleaseAssurance({ ...current, version: selectedVersion, ci: { targets } });
    assert.equal(releaseLocal.verifyPairedNativeInstallBinding(root, current.operation), null);
    const beforeJournal = read(root, releaseFolder + '/release.json');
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
    assert.deepEqual(read(root, releaseFolder + '/release.json'), beforeJournal);
  }
}

async function providerArtifacts(pair: FormationPair) {
  const { current, targets, context, primaryTarget, peerTarget, candidate, primary, peer } = pair;
  const { root } = current;
  const run = providerRun();
  const workflowBytes = read(root, '.github/workflows/agent-native-delivery.yml');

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
    write(root, transport, bytes);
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

  return { run, jobs, artifacts, workflowBytes, transportPaths };
}

async function installOrdinaryFormation(pair: FormationPair) {
  const { current, sourceRoot, selectedVersion, primary, primaryTarget } = pair;
  const { root } = current;
  const dataHome = path.join(root, '.tmp/ordinary-user');
  write(root, 'packages/agent/dist/standalone/manifest.json', primary.manifestBytes);
  write(root, 'packages/agent/dist/standalone/' + primary.assetFile, primary.asset);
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

    if (label === 'native-version.json') return JSON.stringify({ name: 'vida-agent', version: selectedVersion });

    if (label === 'native-instructions.json')
      return JSON.stringify({
        version: selectedVersion,
        path: path.join(locations.installed_root, 'instructions/development-lifecycle.md'),
      });

    if (label === 'native-check.json')
      return JSON.stringify({
        status: 'prerequisites_valid',
        bun_pin: readPin(path.join(root, 'packages/agent')),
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
}

async function checkOrdinaryAdmission(
  pair: FormationPair,
  pairInput: ReturnType<typeof githubPairInput>,
  formed: Awaited<ReturnType<typeof verifyApprovedGitHubFormationPair>>,
) {
  const { caseName, current, releaseFolder, formedPath, selectedVersion } = pair;
  const { root } = current;
  const binding = releaseLocal.verifyPairedNativeInstallBinding(root, current.operation);
  assert.ok(binding && binding.mode === 'ordinary');
  const boundJournal = read(root, releaseFolder + '/release.json');

  if (caseName === 'ordinary-retry') {
    await verifyApprovedGitHubFormationPair(pairInput);
    assert.deepEqual(read(root, releaseFolder + '/release.json'), boundJournal);
  }

  if (caseName === 'admission-conflict') {
    const foreignPublication = path.join(root, releaseFolder, 'publication-qualification');
    mkdirSync(foreignPublication);

    try {
      await assert.rejects(
        verifyApprovedGitHubFormationPair(pairInput),
        /Publication custody cannot become ordinary admission/,
      );
      assert.deepEqual(read(root, releaseFolder + '/release.json'), boundJournal);
    } finally {
      rmdirSync(foreignPublication);
    }
  }

  const globalBefore = readFileSync(formedPath);
  writeFileSync(formedPath, 'unrelated historical pointer');

  try {
    assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(root, current.operation), binding);
    assert.equal(
      (await verifyLocalReleaseAssurance({ ...current, version: selectedVersion })).source_binding,
      formed.source_binding,
    );
  } finally {
    writeFileSync(formedPath, globalBefore);
  }

  const admission = path.join(root, releaseFolder, 'ordinary-install-admission.json');
  const admissionBefore = readFileSync(admission);
  writeFileSync(admission, 'changed');

  try {
    assert.throws(() => releaseLocal.verifyPairedNativeInstallBinding(root, current.operation));
  } finally {
    writeFileSync(admission, admissionBefore);
  }

  if (caseName === 'ordinary-install') {
    await installOrdinaryFormation(pair);
    assert.deepEqual(releaseLocal.verifyPairedNativeInstallBinding(root, current.operation), binding);
  }
}

async function checkProviderFormation(pair: FormationPair) {
  const { caseName, current, targets, formedPath, releaseFolder } = pair;
  const { root } = current;
  const { run, jobs, artifacts, workflowBytes, transportPaths } = await providerArtifacts(pair);
  const pairInput = githubPairInput(pair, transportPaths);
  const oldFetch = globalThis.fetch;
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
        assert.equal(existsSync(path.join(root, releaseFolder, 'ci', target.request_id, 'result.json')), false);

      return;
    }

    formed = await verifyApprovedGitHubFormationPair(pairInput);
    assert.equal(observedProviderCalls, 8);

    if (['ordinary-install', 'ordinary-retry', 'admission-conflict'].includes(caseName)) {
      await checkOrdinaryAdmission(pair, pairInput, formed);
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
  assert.deepEqual(readConfirmedCIDeliveryFormation(root), formed);
  assert.equal(releaseState(path.join(root, releaseFolder, 'release.json')).install_basis?.mode, 'ordinary');
}

async function formationPairCase([caseName, kind]: (typeof formationScenarios)[number]) {
  const value = await fixture();
  let complete = false;

  try {
    const release = await prepareFormationRelease(value.root, caseName);

    if (caseName === 'integration') await checkSdkPack(release);
    const staged = await stageFormationPair(release);

    if (caseName === 'integration') await checkDeniedNativeInstall(release);
    else {
      const pair = { ...release, ...staged, ...prepareFormationTargets(release, staged) };

      if (kind === 'incomplete') await checkIncompleteProvider(pair);
      else if (kind === 'integrity') await checkFormationIntegrity(pair);
      else if (kind === 'invalid') await checkInvalidFormation(pair);
      else await checkProviderFormation(pair);
    }

    complete = true;
  } finally {
    if (complete && !custody.outcomeUnknown) {
      rmSync(value.root, { recursive: true, force: true });
      roots.delete(value.root);
    }
  }
}

for (const scenario of formationScenarios) {
  const [caseName] = scenario;
  formationCases.push(['formation pair isolated ' + caseName, () => formationPairCase(scenario)]);
}

function instructionExecutor(
  caseRoot: string,
  scenario: string,
  version: string,
  payload: string,
  instruction: Buffer,
): typeof executeMutationCommand {
  const custody: NonNullable<Awaited<ReturnType<typeof executeMutationCommand>>['processCustody']> = {
    pid: 1,
    scope: 'owned-process-group',
    terminationObserved: true,
    processGroupTerminationObserved: true,
    unrefCalled: false,
    attempts: [],
  };

  return async (command, cwd, timeout, limits) => {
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
}

formationCases.push([
  'native formation instruction smoke requires typed payload and complete owned execution',
  async () => {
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

      const execute = instructionExecutor(caseRoot, scenario, version, payload, instruction);
      const source = scenario === 'source-workspace' ? caseRoot : path.join(root, 'source');

      const executable =
        scenario === 'source-executable'
          ? path.join(source, 'formed-executable')
          : path.join(caseRoot, 'formed-executable');

      const run = smokeNativeInstruction({ root: caseRoot, source, executable, target, version, inputs, execute });

      if (scenario === 'valid') await run;
      else await assert.rejects(run);
    }
  },
]);

export { formationCases };
