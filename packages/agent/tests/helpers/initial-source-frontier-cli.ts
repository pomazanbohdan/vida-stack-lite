import { validateInitialSourceContinuationLineage } from '../../src/orchestration/admitted-development-packet.ts';
import {
  initialSourceFrontierCodeRebindRecord,
  type InitialSourceFrontierCodeRebindReceipt,
} from '../../src/orchestration/initial-source-frontier-code-rebind.ts';
import type {
  InitialSourceContinuationReceipt,
  InitialSourceContinuationState,
} from '../../src/orchestration/initial-source-continuation.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { expect, spyOn } from 'bun:test';
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import * as native from '../../bin/bun.ts';
import { currentNativeSelfAttestation } from '../../bin/runtime-config-rebind.ts';
import { runReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';
import { runtimePackageAccess } from '../../src/config/runtime-config.ts';
import * as snapshots from '../../src/orchestration/scoped-source-snapshot.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import {
  hostStore,
  continuationState,
  frontierCodeRequest,
  type InitialWorkFixture,
} from './initial-source-work-fixture.ts';
import { expectRejection } from './expect-rejection.ts';
import { prepareInitialSourceWaveOne, withInitialWork } from './initial-source-continuation-shared.ts';

function put(root: string, relative: string, bytes: string | Buffer) {
  const file = path.join(root, relative);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);

  return file;
}

function verifiedFixtureBytes(
  access: Parameters<typeof snapshots.readRuntimePackageSourceResourceBytes>[0],
  input: Pick<snapshots.ScopedSourceEntry, 'path' | 'bytes' | 'sha256'>,
) {
  const bytes = snapshots.readRuntimePackageSourceResourceBytes(access, input.path, 'frontier CLI fixture');

  if (bytes.length !== input.bytes || sha256Hex(bytes) !== input.sha256)
    throw new Error('frontier CLI package changed during copy: ' + input.path);

  return bytes;
}

export function verifyPackageCopy() {
  const original = Buffer.from('original');
  const input = { path: 'src/module.ts', bytes: original.length, sha256: sha256Hex(original) };
  let current = original;

  const reader = {
    fileExists: () => true,
    readBytes: () => {
      throw new Error('shared package CAS read');
    },
    readVerifiedCaptureBytes: () => current,
  };

  expect(verifiedFixtureBytes(reader, input)).toEqual(original);
  current = Buffer.from('modified');
  expect(() => verifiedFixtureBytes(reader, input)).toThrow('package changed during copy');
}

function preparePackage(f: InitialWorkFixture, paths: readonly string[]) {
  const bundle = f.config.runtime.bundle;
  const access = runtimePackageAccess();
  const parent = snapshots.snapshotRuntimePackageSources(access, bundle, paths);
  const root = path.join(f.root, '.tmp', '0.1.2-' + 'b'.repeat(64));

  const inputs = parent.entries.map((entry) => ({
    path: entry.path.slice(bundle.length + 1),
    bytes: entry.bytes,
    sha256: entry.sha256,
  }));

  const changed = inputs.find((input) => input.path.endsWith('.ts') || input.path.endsWith('.js'));

  if (!changed) throw new Error('fixture requires a runtime module');

  for (const input of inputs) {
    const bytes = verifiedFixtureBytes(access, input);

    put(root, input.path, input === changed ? Buffer.concat([bytes, Buffer.from('\n// fixture successor\n')]) : bytes);
  }

  put(root, 'package.json', JSON.stringify({ name: 'vida-agent', version: '0.1.2' }));
  put(root, '.bun-version', process.versions.bun);
  const successor = snapshots.snapshotRuntimePackageSources(requireSafeRepositoryAccess(root), bundle, paths);
  const executable = put(f.root, '.tmp/fixture/vida-agent', 'fixture executable');

  return { root, executable, parent, successor, inputs, moduleFile: path.join(root, changed.path) };
}

function writeEvidence(
  f: InitialWorkFixture,
  request: ReturnType<typeof frontierCodeRequest>,
  pkg: ReturnType<typeof preparePackage>,
) {
  const self = currentNativeSelfAttestation();

  if (!self) throw new Error('missing fixture runtime');

  const version = self.package_version,
    operation_id = 'fixture-frontier-update';

  const asset = { sha256: self.executable_sha256, bytes: self.executable_bytes };

  const manifest = {
    schema: 'VidaStandaloneBuild/v1',
    version,
    pin: self.bun_version,
    payloadId: self.resource_payload_id,
    asset,
  };

  const inputs = pkg.successor.entries.map((entry) => ({
    path: entry.path.slice(f.config.runtime.bundle.length + 1),
    bytes: entry.bytes,
    sha256: entry.sha256,
  }));

  put(f.root, request.parentManifestRef, JSON.stringify({ schema: manifest.schema, inputs: pkg.inputs }));
  put(f.root, request.successorManifestRef, JSON.stringify({ ...manifest, inputs }));

  const installation_observation = {
    schema: 'VidaNativeInstallationResult/v1',
    action: 'update',
    runtime_accepted: false,
    cleanup_complete: true,
    ...asset,
    version,
    path: self.executable_path,
  };

  const update = {
    status: 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED',
    operation_id,
    entry: self.executable_path,
    version,
    runtime_accepted: false,
    developer_unblocked: false,
    installation_observation,
  };

  put(f.root, request.systemUpdateRef, JSON.stringify(update));
  const release = JSON.stringify({ schema: 'VidaLocalReleaseState/v1', operation_id, version, status: 'successful' });
  const base = '.agent/work/agent-local-release/';
  put(f.root, base + operation_id + '/release.json', release);
  put(f.root, base + 'pending.json', release);

  return { release, pending: base + 'pending.json' };
}

async function exerciseFrontier(
  f: InitialWorkFixture,
  request: ReturnType<typeof frontierCodeRequest>,
  pkg: ReturnType<typeof preparePackage>,
) {
  const before = continuationState(f);

  const stored = () =>
    hostStore(f).readInitialSourceFrontierCodeRebindReceipt(f.identity, request.attempt, request.initialContinuationId);

  const { release, pending } = writeEvidence(f, request, pkg);

  const common = [
    '--kind',
    'runtime-code',
    '--basis',
    'initial-source-frontier',
    '--repair-id',
    'fixture-frontier',
    '--project-root',
    f.root,
  ];

  const evidence = [
    '--projects',
    f.identity.project_ids.join(','),
    '--work-id',
    f.identity.work_id,
    '--attempt',
    String(request.attempt),
    '--action-id',
    request.actionId,
    '--parent-manifest',
    request.parentManifestRef,
    '--successor-manifest',
    request.successorManifestRef,
    '--system-update',
    request.systemUpdateRef,
  ];

  const run = (mode: string, options: string[] = []) => runReconcileArtifacts([...common, '--mode', mode, ...options]);
  const planFile = path.join(f.root, '.agent/work/fixture-frontier/initial-source-frontier-code-rebind-plan.v1.json');

  const binding = {
    action_id: request.actionId,
    old_runtime_code_digest: pkg.parent.digest,
    new_runtime_code_digest: pkg.successor.digest,
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  };

  await expectRejection(run('resume'), 'missing or unexpected arguments');
  expect(await run('inspect', evidence)).toMatchObject({ ...binding, status: 'rebindable_initial_source_frontier' });
  expect(existsSync(planFile)).toBe(false);
  expect(await run('plan', evidence)).toMatchObject({ ...binding, status: 'planned' });
  expect(existsSync(planFile)).toBe(true);
  put(f.root, pending, release.replace('fixture-frontier-update', 'another-update'));
  await expectRejection(run('apply'), 'current release-owner operation');
  expect(continuationState(f)).toEqual(before);
  put(f.root, pending, release);
  const bytes = readFileSync(pkg.moduleFile);
  writeFileSync(pkg.moduleFile, Buffer.concat([bytes, Buffer.from('// drift')]));
  await expectRejection(run('apply'), 'parent/target code, current native installation or system update differ');
  expect(continuationState(f)).toEqual(before);
  expect(stored()).toBeNull();
  writeFileSync(pkg.moduleFile, bytes);
  expect(await run('apply')).toMatchObject({ ...binding, status: 'rebound' });
  const after = continuationState(f);
  const receipt = stored();
  expect(receipt).toMatchObject({ status: 'rebound', rights_granted: false });
  expect(after.workVersion.revision).toBe(before.workVersion.revision + 1);
  expect(after.work.binding.runtime_code_digest).toBe(pkg.successor.digest);
  expect(after.ledger).toEqual(before.ledger);
  expect(after.journal).toEqual(before.journal);
  expect(after.work.lease).toEqual(before.work.lease);
  expect(await run('apply')).toMatchObject({ ...binding, status: 'already_rebound' });
  expect(continuationState(f)).toEqual(after);
  expect(stored()).toEqual(receipt);
}

export function verifyFrontierCli() {
  return withInitialWork(async (f) => {
    await prepareInitialSourceWaveOne(f, false);
    const request = frontierCodeRequest(f);
    const pkg = preparePackage(f, request.runtimeCodePaths);
    expect(pkg.parent.digest).toBe(request.oldRuntimeCodeDigest);
    const runtime = spyOn(native, 'standaloneRuntime').mockReturnValue({ root: pkg.root, executable: pkg.executable });
    const snapshot = snapshots.snapshotRuntimePackageSources;
    const reader = requireSafeRepositoryAccess(pkg.root);

    const installed = spyOn(snapshots, 'snapshotRuntimePackageSources').mockImplementation((_reader, bundle, paths) =>
      snapshot(reader, bundle, paths),
    );

    try {
      await exerciseFrontier(f, request, pkg);
    } finally {
      installed.mockRestore();
      runtime.mockRestore();
    }
  });
}

export function nativeTarget(name: string, currentRuntimeCodePaths: readonly string[]) {
  const install = `.tmp/${name}/install.json`;

  return {
    currentRuntimeCodePaths,
    currentRuntimeCodeDigest: canonicalJsonDigest(name),
    currentManifestRef: `.tmp/${name}/manifest.json`,
    currentManifestDigest: canonicalJsonDigest(name + '-manifest'),
    currentInstallRef: install,
    systemUpdateRef: install,
    systemUpdateOperationId: 'fixture-' + name,
    nativeSelfAttestationDigest: canonicalJsonDigest(name + '-self'),
  };
}

export function resealFrontier(
  receipt: InitialSourceFrontierCodeRebindReceipt,
  changes: Partial<InitialSourceFrontierCodeRebindReceipt['record']>,
) {
  const record = { ...receipt.record, ...changes };

  return { ...receipt, record, record_digest: initialSourceFrontierCodeRebindRecord(record).digest };
}

export function changedFrontierOwners({ record }: InitialSourceFrontierCodeRebindReceipt) {
  const identity = { ...record.identity, work_id: 'foreign-work' };

  return [{ identity }, { attempt: record.attempt + 1 }].map((change) => {
    const request = { ...record.request, ...change };

    return { ...change, request, request_digest: canonicalJsonDigest(request) };
  });
}

export function expectFrontierBindingDenials(
  after: InitialSourceContinuationState,
  initialReceipt: InitialSourceContinuationReceipt,
  receipt: InitialSourceFrontierCodeRebindReceipt,
) {
  for (const mismatch of [
    { sourceScopeDigest: canonicalJsonDigest('other-scope') },
    { configDigest: canonicalJsonDigest('other-config') },
    { nativeSessionHandle: 'other-owner' },
    { leaseGeneration: receipt.record.request.leaseGeneration + 1 },
    { actionId: canonicalJsonDigest('other-action') },
  ]) {
    const request = { ...receipt.record.request, ...mismatch };
    const changed = resealFrontier(receipt, { request, request_digest: canonicalJsonDigest(request) });
    expect(() => validateInitialSourceContinuationLineage(after.work, initialReceipt, after.journal, changed)).toThrow(
      /Host code rebind does not prove/,
    );
  }
}
