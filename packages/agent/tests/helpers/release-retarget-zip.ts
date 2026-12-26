import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { createDeflateRaw } from 'node:zlib';
import { spyOn } from 'bun:test';
import JSZip from 'jszip';
import * as ownedStaging from '../../tooling/owned-staging.ts';
import { linkFixturePath } from '../../tooling/admission-gate-fixture.js';
import { dependencyCacheFixture } from './release-retarget-fixtures.ts';
import { releaseDigest as sha, releaseJSON as json } from '../../src/config/local-release-artifacts-boundary.ts';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { isRecord as isFixtureRecord } from '../../src/contracts/forward-controller-values.ts';
import {
  encodeCIDeliveryResult,
  nativeDeliveryChecks,
  downloadGitHubCIDelivery,
  ciTransportLimit,
  ciArchiveLimit,
  readCIProducerFormationMembers,
  observeGitHubCIDelivery,
} from '../../../../tooling/agent/release-ci-evidence.ts';
import * as ciEvidence from '../../../../tooling/agent/release-ci-evidence.ts';
import { validateCIArtifactMemberSizes } from '../../../../tooling/agent/native-ci-delivery.ts';
import {
  type RetargetCase,
  type RetargetFixture,
  testFile,
  custody,
  mockedFetch,
  fetchURL,
  pending,
  folder,
  type FetchObservation,
  hasAuthorization,
  type CIDeliveryCandidate,
  type CIDeliveryObservation,
} from './release-retarget-core.ts';
import { requestForCI, ciCandidateForRequest, write, readCandidate } from './release-retarget-candidate.ts';
import { ciContext } from './release-retarget-ci.ts';
import { fixture } from './release-retarget-fixture.ts';
import { read } from './release-retarget-data.ts';
import { githubTransportFixture } from './release-retarget-transport.ts';

const zipCases: RetargetCase[] = [];

function windowsZipRequest(value: RetargetFixture) {
  return requestForCI({ ...value.input, context: ciContext, target: 'bun-windows-x64' });
}

function zipDirectory(root: string, prefix: string) {
  const parent = path.join(root, '.tmp');
  mkdirSync(parent, { recursive: true });

  return mkdtempSync(path.join(parent, prefix));
}

async function producerReader() {
  const root = path.resolve(process.env.VIDA_CI_READER_ROOT ?? path.resolve(path.dirname(testFile), '../../..'));
  const request = windowsZipRequest(await fixture());
  const installer = () => read(root, 'packages/agent/tooling/install-windows.ps1');

  const members = (transport: string, installer_bytes = installer()) =>
    readCIProducerFormationMembers({
      root,
      request,
      transport_path: path.relative(root, transport).split(path.sep).join('/'),
      installer_bytes,
    });

  return { root, request, installer, members };
}

async function assertProducerTransportDrift(
  transport: string,
  bytes: Buffer,
  readMembers: () => ReturnType<typeof readCIProducerFormationMembers>,
) {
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
}

zipCases.push([
  'CI producer ZIP extracts only the exact bounded member set',
  async () => {
    const reader = await producerReader();
    const installer = reader.installer();

    const files = {
      'candidate.json': Buffer.from('{}'),
      [`vida-agent-${reader.request.version}.tgz`]: Buffer.from('archive'),
      'manifest.json': Buffer.from('{}'),
      'vida-agent-bun-windows-x64.exe': Buffer.from('executable'),
      'native-build.result.json': Buffer.from('{}'),
      'install-windows.ps1': installer,
    };

    const directory = zipDirectory(reader.root, 'vida-ci-producer-members-');

    try {
      for (const [variant, file, limit] of [
        ['valid'],
        ['missing'],
        ['extra'],
        ['oversized', 'native-build.result.json', 1],
        ['candidate', 'candidate.json', 8],
        ['manifest', 'manifest.json', 8],
        ['installer', 'install-windows.ps1', 1],
      ] as const) {
        const members = new Map(Object.entries(files));

        if (variant === 'missing') members.delete('manifest.json');
        else if (variant === 'extra') members.set('unexpected', Buffer.from('extra'));
        else if (file) members.set(file, Buffer.alloc(limit * 1024 * 1024 + 1));
        const zip = new JSZip();

        for (const [name, bytes] of members) zip.file(name, bytes);
        const bytes = await zip.generateAsync({ type: 'nodebuffer' });
        const transport = path.join(directory, `${variant}.zip`);
        writeFileSync(transport, bytes, { flag: 'wx' });

        const readMembers = () => reader.members(transport, installer);

        if (variant === 'valid') {
          const result = await readMembers();
          assert.deepEqual(result.asset_bytes, files['vida-agent-bun-windows-x64.exe']);
          assert.deepEqual(result.installer_bytes, installer);
          assert.equal(result.transport_sha256, sha(bytes));
          await assertProducerTransportDrift(transport, bytes, readMembers);
        } else if (variant !== 'missing' && variant !== 'extra')
          await assert.rejects(readMembers(), /archive entry rejected by filter/);
        else await assert.rejects(readMembers());
        assert.deepEqual(readFileSync(transport), bytes);
      }
    } finally {
      if (!custody.outcomeUnknown) rmSync(directory, { recursive: true, force: true });
    }
  },
]);

async function oversizedExecutableZip(reader: Awaited<ReturnType<typeof producerReader>>) {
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
    .file(`vida-agent-${reader.request.version}.tgz`, 'archive')
    .file('manifest.json', '{}')
    .file('native-build.result.json', '{}')
    .file('install-windows.ps1', reader.installer())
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
  ] as const) {
    bytes.writeUInt16LE(8, header + method);
    bytes.writeUInt32LE(crc >>> 0, header + crcOffset);
    bytes.writeUInt32LE(compressed.length, header + compressedOffset);
    bytes.writeUInt32LE(size, header + sizeOffset);
  }

  bytes.writeUInt32LE(original.readUInt32LE(end + 16) + compressed.length, shiftedEnd + 16);
  assert.ok(bytes.length < ciTransportLimit);

  return bytes;
}

zipCases.push([
  'CI ZIP executable member bound rejects a compressed member above the archive limit',
  async () => {
    const reader = await producerReader();
    const bytes = await oversizedExecutableZip(reader);
    const directory = zipDirectory(reader.root, 'vida-ci-member-bound-');
    const transport = path.join(directory, 'formation.zip');
    const originalMode = process.env.FS_SAFE_NATIVE_MODE;

    try {
      writeFileSync(transport, bytes, { flag: 'wx' });
      process.env.FS_SAFE_NATIVE_MODE = 'off';
      await assert.rejects(reader.members(transport), {
        name: 'ArchiveSecurityError',
        code: 'entry-filtered',
        message: 'archive entry rejected by filter: vida-agent-bun-windows-x64.exe',
      });
      assert.deepEqual(readFileSync(transport), bytes);
    } finally {
      if (originalMode === undefined) delete process.env.FS_SAFE_NATIVE_MODE;
      else process.env.FS_SAFE_NATIVE_MODE = originalMode;

      if (!custody.outcomeUnknown) rmSync(directory, { recursive: true, force: true });
    }
  },
  30000,
]);

function duplicateResultHeaders(bytes: Buffer) {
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

zipCases.push([
  'CI public observer rejects duplicate physical ZIP names before accepting result bytes',
  async () => {
    const repositoryRoot = path.resolve(path.dirname(testFile), '../../..');
    const readerRoot = path.resolve(process.env.VIDA_CI_READER_ROOT ?? repositoryRoot);

    for (const file of ['package.json', 'bun.lock'])
      assert.deepEqual(
        read(readerRoot, 'packages/agent/' + file),
        read(repositoryRoot, 'packages/agent/' + file),
        'GAP-VIDA-CI-DELIVERY-001: reader fixture must retain current Source metadata and exact lock',
      );

    const value = await fixture();
    const request = windowsZipRequest(value);
    const workflow = Buffer.from('inert workflow definition');
    const nested = Buffer.from('inert candidate archive; no executable');
    const candidate = ciCandidateForRequest(request, nested);
    const directory = zipDirectory(readerRoot, 'vida-ci-zip-');
    const originalFetch = globalThis.fetch;

    try {
      for (const duplicate of [false, true]) {
        const zip = new JSZip()
          .file('result.json', '{"inert":true}')
          .file(candidate.pack_metadata[0]!.filename, nested);

        if (duplicate) zip.file('shadow.json', '{"inert":"duplicate"}');
        const bytes: Buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });

        if (duplicate) duplicateResultHeaders(bytes);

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
          const suffix = fetchURL(input).replace('https://api.github.com/repos/' + data.profile.github.repository, '');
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
          await assert.rejects(
            observe(),
            /GAP-VIDA-CI-DELIVERY-001: qualified ZIP reader unavailable or artifact invalid/,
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

      if (!custody.outcomeUnknown) {
        assert.equal(path.dirname(directory), path.join(readerRoot, '.tmp'));
        assert.ok(path.basename(directory).startsWith('vida-ci-zip-'));
        rmSync(directory, { recursive: true, force: true });
      }
    }
  },
]);

function installZipReader(value: RetargetFixture) {
  const repositoryRoot = path.resolve(path.dirname(testFile), '../../..');
  const maintained: unknown = JSON.parse(read(repositoryRoot, 'packages/agent/package.json').toString());
  const initial: unknown = JSON.parse(read(value.root, 'packages/agent/package.json').toString());
  assert.ok(isFixtureRecord(maintained) && isFixtureRecord(maintained.dependencies) && isFixtureRecord(initial));
  write(value.root, 'packages/agent/package.json', {
    ...initial,
    dependencies: { '@openclaw/fs-safe': maintained.dependencies['@openclaw/fs-safe'] },
  });
  write(value.root, 'packages/agent/bun.lock', read(repositoryRoot, 'packages/agent/bun.lock'));
  mkdirSync(path.join(value.root, 'packages/agent/node_modules'));
  linkFixturePath(
    path.join(value.root, 'packages/agent/node_modules/@openclaw'),
    path.join(repositoryRoot, 'packages/agent/node_modules/@openclaw'),
  );
}

const githubZipRun = { run_id: '17', run_attempt: 2, artifact_id: '19' };

zipCases.push([
  'provider-bound formation ZIP returns candidate only after the actual run and matching result are checked',
  async () => {
    const value = await fixture();
    installZipReader(value);
    const request = windowsZipRequest(value);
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

    assert.equal(isFunctionValue(observe), true);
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
          ...githubZipRun,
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
  },
]);

zipCases.push([
  'CI build member sizes admit combined large artifacts and enforce each member bound',
  () => {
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
  },
]);

for (const [kind, length] of [
  ['complete'],
  ['large-declared', String(257 * 1024 * 1024)],
  ['unrelated-malformed'],
  ['partial'],
  ['oversized', String(ciTransportLimit + 1)],
  ['malformed-length', 'invalid'],
  ['wrong-digest'],
  ['wrong-commit'],
] as const)
  zipCases.push([
    'CI explicit mocked transport ' + kind + ' keeps bounded custody and never forwards credentials',
    async () => {
      const value = await fixture(),
        request = windowsZipRequest(value),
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
          const jobs =
            kind === 'unrelated-malformed' ? [null, { name: 'unrelated', steps: null }, data.job] : [data.job];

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

        return new Response(bytes, { headers: length ? { 'content-length': length } : {} });
      });

      const options = {
        root: value.root,
        request,
        profile: data.profile,
        ...githubZipRun,
        token: 'explicit-inert-fixture-token',
      };

      const relative = '.tmp/ci-delivery/' + request.request_id + '/17-2-19.zip';

      try {
        if (kind === 'complete' || kind === 'large-declared' || kind === 'unrelated-malformed') {
          assert.equal((await downloadGitHubCIDelivery(options)).transport_path, relative);
          assert.deepEqual(read(value.root, relative), bytes);
        } else {
          await assert.rejects(downloadGitHubCIDelivery(options));
          assert.equal(existsSync(path.join(value.root, relative)), kind !== 'wrong-commit');
        }

        if (kind !== 'wrong-commit') {
          const count = calls.length;
          await assert.rejects(downloadGitHubCIDelivery(options), /retained download exists/);
          assert.equal(calls.length, count);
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
    },
  ]);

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

export { zipCases, ciRecord };
