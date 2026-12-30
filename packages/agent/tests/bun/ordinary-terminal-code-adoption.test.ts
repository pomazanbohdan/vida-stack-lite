import { checkInstallationCheckpoint } from '../helpers/installation-checkpoint.ts';
import { isPlainRecord as isRecord } from '../../src/contracts/canonical-json-core.ts';
import { isRecord as isObjectRecord } from '../../src/contracts/forward-controller-values.ts';
import type { PairedQualifiedFixture as Paired } from '../release-retarget-state.test.ts';
import { isFunctionValue as isFunction, isStringValue } from '../../src/contracts/predicate-primitives.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, spyOn, test } from 'bun:test';
import { runReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';
import * as endpointOwner from '../../bin/recover-completed-source-report.ts';
import * as installedRuntime from '../../bin/runtime-config-rebind.ts';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import * as runtimeConfig from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { ReconciliationGate } from '../../src/host-state.ts';
import { validateQualifiedRuntimeCodeContinuationRequest } from '../../src/orchestration/qualified-runtime-code-continuation.ts';
import * as sourceSnapshots from '../../src/orchestration/scoped-source-snapshot.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createFailedFinalCorrectionFixture } from '../helpers/failed-final-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';
import { checkAdoptionReads, qualifiedRuntimeCodeEndpointFixture } from '../helpers/qualified-runtime-code-fixture.ts';

function isPairedFixtureModule(value: unknown): value is typeof import('../release-retarget-state.test.ts') {
  return isObjectRecord(value) && isFunction(value.withPairedQualifiedFixture) && isFunction(value.readFixtureManifest);
}

const pairedFixtureModule: unknown = await import('../release-retarget-state.test.ts' + '?paired-host-fixture');

if (!isPairedFixtureModule(pairedFixtureModule)) throw new Error('Paired host fixture module shape is invalid');

const { withPairedQualifiedFixture, readFixtureManifest } = pairedFixtureModule;

type Fixture = Omit<Awaited<ReturnType<typeof createFailedFinalCorrectionFixture>>, 'preparationPath'>;

function flags(options: Record<string, string>) {
  return Object.entries(options).flatMap(([key, value]) => ['--' + key, value]);
}

function terminalContext(f: Fixture, kind: 'ordinary' | 'paired') {
  const before = f.store.readWorkSessionSnapshot(f.identity, 1);
  const { work } = before.host;
  assert.ok(work?.lease && before.journal);
  const ticket = before.host.ledger?.tickets.find(({ ticket_id }) => ticket_id === work.lease?.ticket_id);
  assert.ok(ticket?.expires_at);
  expect(before.journal.state.completed.flatMap(({ items }) => items)).toHaveLength(7);

  const bundle = f.config.runtime.bundle;
  const access = runtimeConfig.runtimePackageAccess();
  const paths = runtimeConfig.runtimePackageCodePaths(bundle, access);
  const installedParent = sourceSnapshots.snapshotRuntimePackageSources(access, bundle, paths);
  expect(installedParent.digest).toBe(work.binding.runtime_code_digest);

  const inputs = installedParent.entries.map(({ path, bytes, sha256 }) => ({
    path: path.slice(bundle.length + 1),
    bytes,
    sha256,
  }));

  const write = (relative: string, value: unknown) => writeFileSync(path.join(f.root, relative), JSON.stringify(value));
  const prefix = kind === 'ordinary' ? 'test' : 'paired';
  const parentPath = `.agent/work/${prefix}-parent-manifest.json`;
  const parentInstallPath = `.agent/work/${prefix}-parent-install.json`;
  const updatePath = `.agent/work/${prefix}-system-update.json`;
  const repairId = `test-${kind}-terminal`;
  const files = { parentPath, parentInstallPath, updatePath, repairId };

  return { f, before, work, paths, installedParent, inputs, write, files, expiresAt: ticket.expires_at };
}

type Terminal = ReturnType<typeof terminalContext>;

async function withTerminal(f: Fixture, kind: 'ordinary' | 'paired', check: (context: Terminal) => Promise<void>) {
  let failure: { error: unknown } | undefined;

  try {
    await check(terminalContext(f, kind));
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    const close = () => {
      f.close(failure === undefined);

      return undefined;
    };

    completeOwnedCleanup([close], failure);
  }
}

async function planAdoption(context: Terminal, successorPath: string) {
  const { f, files } = context;
  const scope = flags({ 'project-root': f.root, 'repair-id': files.repairId });
  const base = ['--kind', 'runtime-code', '--basis', 'execution-continuation', ...scope];
  const apply = () => runReconcileArtifacts([...base, '--mode', 'apply']);

  const selection = flags({
    projects: f.identity.project_ids.join(','),
    'work-id': f.identity.work_id,
    attempt: '1',
    'parent-manifest': files.parentPath,
    'parent-install': files.parentInstallPath,
    'successor-manifest': successorPath,
    'system-update': files.updatePath,
  });

  const readRows = nativeDatabaseSnapshotReader(f.database);
  const rows = readRows();
  expect(await runReconcileArtifacts([...base, '--mode', 'inspect', ...selection])).toMatchObject({
    status: 'qualified_runtime_code_ready',
    rights_granted: false,
    runtime_acceptance: false,
  });
  expect(await runReconcileArtifacts([...base, '--mode', 'plan', ...selection])).toMatchObject({
    status: 'qualified_runtime_code_planned',
  });
  expect(readRows()).toEqual(rows);
  const planFile = path.join(f.root, '.agent/work', files.repairId, 'qualified-runtime-code-continuation-plan.v1.json');
  const plan = validateQualifiedRuntimeCodeContinuationRequest(JSON.parse(readFileSync(planFile, 'utf8')));

  async function reject(diagnostic: RegExp, expected = rows) {
    await assert.rejects(apply(), diagnostic);
    expect(readRows()).toEqual(expected);
  }

  async function rejectMissing(file: string, held: string, diagnostic: RegExp) {
    renameSync(file, held);

    try {
      await reject(diagnostic);
    } finally {
      renameSync(held, file);
    }
  }

  async function rejectChanged(file: string, changed: string, diagnostic: RegExp) {
    const original = readFileSync(file);

    try {
      writeFileSync(file, changed);
      await reject(diagnostic);
    } finally {
      writeFileSync(file, original);
    }
  }

  return { ...context, apply, readRows, rows, planFile, plan, reject, rejectMissing, rejectChanged };
}

type Planned = Awaited<ReturnType<typeof planAdoption>>;

async function checkAdoption(context: Planned, targetDigest?: string) {
  const { f, apply, plan, before, work, readRows, rows } = context;
  const adopted = await apply();
  expect(adopted).toMatchObject({
    status: 'qualified_runtime_code_adopted',
    request_id: canonicalJsonDigest(plan),
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  });
  const after = f.store.readWorkSessionSnapshot(f.identity, 1);
  const history = f.store.readQualifiedRuntimeCodeContinuations(f.identity, 1);
  expect(history).toHaveLength(1);
  expect(history[0]?.prior_work).toEqual(work);
  expect(after.journal).toEqual(before.journal);
  expect(after.host.ledger).toEqual(before.host.ledger);
  expect(after.host.ledgerVersion).toEqual(before.host.ledgerVersion);
  expect(after.host.maintenanceGeneration).toBe(before.host.maintenanceGeneration);
  expect(after.host.work?.lease).toEqual(work.lease);
  expect(after.host.work?.execution).toEqual(work.execution);

  if (targetDigest === undefined) {
    expect(after.host.work?.lifecycle.phase).toBe('PLAN');
    expect(after.host.work?.binding.runtime_code_digest).toBe(plan.currentRuntimeCodeDigest);
  } else {
    expect(after.host.work?.binding.runtime_code_digest).toBe(targetDigest);
    expect(after.host.work).toEqual({
      ...work,
      revision: work.revision + 1,
      binding: { ...work.binding, runtime_code_digest: targetDigest, runtime_source_revision: targetDigest },
      lifecycle: {
        ...work.lifecycle,
        revision: work.lifecycle.revision + 1,
        config_binding: { ...work.lifecycle.config_binding, runtime_code_digest: targetDigest },
      },
    });
    const afterRows = readRows();

    const preservedTables = (snapshot: ReturnType<typeof readRows>) =>
      Object.fromEntries(
        Object.entries(snapshot.tables).filter(
          ([name]) => name !== 'agent_host_state' && name !== 'agent_host_qualified_runtime_code_continuation',
        ),
      );

    const preservedHostRows = (snapshot: ReturnType<typeof readRows>) =>
      snapshot.tables.agent_host_state?.filter((row) => {
        if (row.kind !== 'work') return true;
        assert.ok(isStringValue(row.payload));
        const record: unknown = JSON.parse(row.payload);
        assert.ok(isRecord(record) && isRecord(record.binding));

        return record.binding.lifecycle_work_id !== f.identity.work_id;
      });

    expect(preservedTables(afterRows)).toEqual(preservedTables(rows));
    expect(preservedHostRows(afterRows)).toEqual(preservedHostRows(rows));
  }

  expect(await apply()).toEqual(adopted);
  expect(f.store.readWorkSessionSnapshot(f.identity, 1)).toEqual(after);
  expect(f.store.readQualifiedRuntimeCodeContinuations(f.identity, 1)).toHaveLength(1);
}

async function checkOpenGate({ f, reject, plan, readRows, rows }: Planned) {
  const gate: ReconciliationGate = {
    schema: 'ReconciliationGate/v1',
    revision: 1,
    status: 'open',
    fencing_token: randomUUID(),
    closed_work_version: null,
    closed_ledger_version: null,
    binding: {
      schema: 'ReconciliationGateBinding/v1',
      operation_id: 'fixture-reconciliation',
      manifest_digest: '1'.repeat(64),
      request_digest: '2'.repeat(64),
      bindings_digest: '3'.repeat(64),
      closure_digest: '4'.repeat(64),
      work: [{ identity: f.identity, version: plan.expectedWork }],
    },
  };

  const gateDigest = canonicalJsonDigest(gate);
  f.database
    .query('INSERT INTO agent_host_reconciliation VALUES(?,?,?,?)')
    .run(f.store.workspaceId, gate.revision, canonicalJson(gate), gateDigest);

  try {
    await reject(/ordinary code adoption blocked by open reconciliation gate/u, readRows());
  } finally {
    f.database
      .query('DELETE FROM agent_host_reconciliation WHERE workspace_id=? AND digest=?')
      .run(f.store.workspaceId, gateDigest);
  }

  expect(readRows()).toEqual(rows);
}

test('first ordinary terminal code adoption preserves seven reports, lease and Ledger', async () => {
  const f = await createFailedFinalCorrectionFixture('passing');
  await withTerminal(f, 'ordinary', async (context) => {
    const { installedParent, inputs, paths, files, write, expiresAt } = context;
    expect(f.store.readQualifiedRuntimeCodeContinuations(f.identity, 1)).toEqual([]);
    expect(f.store.readInitialSourceContinuationLineageView(f.identity, 1)).toBeNull();
    expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 1)).toBeNull();
    const parentManifest = { schema: 'VidaStandaloneBuild/v1', inputs };
    const successorPath = '.agent/work/test-successor-manifest.json';
    write(files.parentPath, parentManifest);
    write(successorPath, {
      ...parentManifest,
      inputs: inputs.map((entry) => (entry.path === 'package.json' ? { ...entry, sha256: '9'.repeat(64) } : entry)),
    });
    write(files.updatePath, { operation_id: 'test-update' });
    const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(expiresAt) + 1);

    const self = spyOn(installedRuntime, 'currentNativeSelfAttestation').mockReturnValue({
      schema: 'VidaAgentNativeSelfAttestation/v1',
      executable_path: path.join(f.root, 'fixture-vida-agent.exe'),
      executable_bytes: 1,
      executable_sha256: 'a'.repeat(64),
      package_name: 'vida-agent',
      package_version: '0.1.27',
      package_manifest_sha256: 'b'.repeat(64),
      bun_version: Bun.version,
      runtime_root: f.root,
      resource_payload_id: 'c'.repeat(64),
    });

    const verifier = spyOn(endpointOwner, 'verifyQualifiedRuntimeCodeEndpoints').mockImplementation(
      (_root, _config, _access, candidate) => {
        const request = validateQualifiedRuntimeCodeContinuationRequest(candidate);
        expect(request.oldRuntimeCodeDigest).toBe(installedParent.digest);
        const endpoints = qualifiedRuntimeCodeEndpointFixture(request);

        return {
          ...endpoints,
          currentRuntime: { ...endpoints.currentRuntime, codePaths: [...endpoints.currentRuntime.codePaths] },
          nativeSelfAttestationDigest: request.nativeSelfAttestationDigest,
        };
      },
    );

    try {
      const planned = await planAdoption(context, successorPath);
      const { plan, rejectChanged, rejectMissing } = planned;
      expect(plan.oldRuntimeCodePaths).toEqual(paths);
      expect(plan.currentRuntimeCodeDigest).not.toBe(plan.oldRuntimeCodeDigest);

      const partial = JSON.stringify({ ...parentManifest, inputs: inputs.slice(1) });
      const parent = path.join(f.root, files.parentPath);
      await rejectChanged(parent, partial, /parent inventory differs from the qualified request/u);
      await checkOpenGate(planned);
      checkAdoptionReads(planned, planned.before);
      const engine = path.join(f.root, sessionBridgeDatabaseRelativePath(f.config));
      await rejectMissing(engine, engine + '.held', /persisted engine and Journal do not prove the same success/u);
      await checkAdoption(planned);
    } finally {
      verifier.mockRestore();
      self.mockRestore();
      clock.mockRestore();
    }
  });
}, 60000);

function preparePair(context: Terminal, qualified: Paired) {
  const { f, inputs, write, files } = context;
  const releaseDir = '.agent/work/agent-local-release';
  const target = path.join(f.root, releaseDir);
  mkdirSync(path.dirname(target), { recursive: true });
  cpSync(path.join(qualified.root, releaseDir), target, { recursive: true, errorOnExist: true, force: false });
  const manifest = readFixtureManifest(qualified.manifestBytes);

  const parentManifest = {
    schema: 'VidaStandaloneBuild/v1',
    version: '0.1.1',
    pin: Bun.version,
    payloadId: 'd'.repeat(64),
    asset: { file: 'old-native', sha256: 'a'.repeat(64), bytes: 1 },
    inputs,
  };

  const installation = (version: string, asset: { sha256: string; bytes: number }, executable: string) => ({
    schema: 'VidaNativeInstallationResult/v1',
    action: 'install',
    runtime_accepted: false,
    cleanup_complete: true,
    version,
    sha256: asset.sha256,
    bytes: asset.bytes,
    path: executable,
  });

  const oldInstall = installation(parentManifest.version, parentManifest.asset, path.join(f.root, 'old-native'));
  const install = installation(qualified.version, manifest.asset, qualified.executable);

  const update = {
    status: 'CURRENT_SYSTEM_REPAIR_CHECKPOINT_UPDATED',
    operation_id: qualified.operation,
    entry: qualified.executable,
    version: qualified.version,
    run_id: qualified.runId,
    artifact_id: qualified.artifactId,
    runtime_accepted: false,
    developer_unblocked: false,
    installation_observation: install,
  };

  const successorPath = qualified.base + '/' + (process.platform === 'win32' ? 'windows' : 'linux') + '/manifest.json';
  write(files.parentPath, parentManifest);
  write(files.parentInstallPath, oldInstall);

  return { releaseDir, manifest, update, install, successorPath };
}

function denyBadEndpoints(
  { f, plan, readRows, rows, write, files: { updatePath } }: Planned,
  { releaseDir, update }: ReturnType<typeof preparePair>,
) {
  const access = requireSafeRepositoryAccess(f.root);
  const verify = () => endpointOwner.verifyQualifiedRuntimeCodeEndpoints(f.root, f.config, access, plan);
  const qualifyRead = spyOn(releaseArtifacts, 'readUniquePublicationQualification');
  const inventoryRead = spyOn(runtimeConfig, 'runtimePackageCodePaths');
  const file = path.join(f.root, releaseDir, 'formed.json');
  const original = readFileSync(file);

  try {
    for (const [badUpdate, diagnostic] of [
      [{ ...update, runtime_accepted: true }, /native update runtime acceptance is invalid/],
      [{ ...update, developer_unblocked: true }, /native update developer acceptance is invalid/],
      [{ ...update, status: 'foreign' }, /native update status differs/],
      [{ ...update, operation_id: 'local-foreign' }, /native update operation ID differs/],
      [{ ...update, entry: path.join(f.root, 'foreign-native') }, /native update executable path differs/],
      [{ ...update, version: '0.0.0' }, /system update version or acceptance state differs/],
    ] as const) {
      write(updatePath, badUpdate);
      assert.throws(verify, diagnostic);
      expect(readRows()).toEqual(rows);
    }

    write(updatePath, update);
    const formation: unknown = JSON.parse(original.toString());
    assert.ok(isRecord(formation));
    writeFileSync(file, JSON.stringify({ ...formation, operation_id: 'local-foreign' }));
    assert.throws(verify, /current formation owner differs/);
    expect(readRows()).toEqual(rows);
    expect(qualifyRead).toHaveBeenCalledTimes(0);
    expect(inventoryRead).toHaveBeenCalledTimes(0);
  } finally {
    qualifyRead.mockRestore();
    inventoryRead.mockRestore();
    write(updatePath, update);
    writeFileSync(file, original);
  }
}

async function checkRetainedProof(planned: Planned, qualified: Paired) {
  const { f, planFile, plan, reject, rejectMissing, rejectChanged } = planned;
  const expectedWork = { ...plan.expectedWork, revision: plan.expectedWork.revision + 1 };
  const stale = JSON.stringify({ ...plan, expectedWork });
  await rejectChanged(planFile, stale, /current CAS or maintenance differs/u);

  const publisherFile = path.join(f.root, qualified.base, 'publisher.json');
  const receiptFile = path.join(f.root, qualified.base, 'receipt.json');
  const receiptBytes = readFileSync(receiptFile);
  const originalBoundRead = releaseBoundary.readReleaseBytes;
  let drifted = false;

  const driftRead = spyOn(releaseBoundary, 'readReleaseBytes').mockImplementation((...readArgs) => {
    const bytes = originalBoundRead(...readArgs);

    if (!drifted && readArgs[0] === f.root && readArgs[1] === qualified.base + '/claim.json') {
      drifted = true;
      writeFileSync(receiptFile, Buffer.concat([receiptBytes, Buffer.from(' ')]));
    }

    return bytes;
  });

  try {
    await reject(/publication qualification changed during read/u);
    expect(drifted).toBe(true);
  } finally {
    driftRead.mockRestore();
    writeFileSync(receiptFile, receiptBytes);
  }

  const publisher: unknown = JSON.parse(readFileSync(publisherFile, 'utf8'));
  assert.ok(isRecord(publisher) && isRecord(publisher.run));
  const forged = canonicalJson({ ...publisher, run: { ...publisher.run, head_sha: 'e'.repeat(40) } });
  await rejectChanged(publisherFile, forged, /retained publisher proof differs/u);

  const marker = path.join(f.root, qualified.base, 'qualification.json');
  const heldMarker = path.join(f.root, '.agent/work/paired-marker-held.json');
  await rejectMissing(marker, heldMarker, /Local release: path missing/u);
}

test('paired ordinary terminal adoption validates retained qualification before Host CAS', async () => {
  const f = await createFailedFinalCorrectionFixture('passing', { preparationInputs: false });
  await withTerminal(f, 'paired', async (context) => {
    const { installedParent: parent, expiresAt } = context;
    await withPairedQualifiedFixture(async (qualified) => {
      const pair = preparePair(context, qualified);
      const { manifest, install, successorPath } = pair;
      const targetDigest = canonicalJsonDigest({ fixture: 'paired-inventory', parent: parent.digest });
      const nativeSnapshot = { ...parent, digest: targetDigest };
      const realManifestSnapshot = sourceSnapshots.snapshotRuntimeManifestSources;
      const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(expiresAt) + 1);

      const self = spyOn(installedRuntime, 'currentNativeSelfAttestation').mockReturnValue({
        schema: 'VidaAgentNativeSelfAttestation/v1',
        executable_path: qualified.executable,
        executable_bytes: install.bytes,
        executable_sha256: install.sha256,
        package_name: 'vida-agent',
        package_version: qualified.version,
        package_manifest_sha256: 'b'.repeat(64),
        bun_version: manifest.pin,
        runtime_root: qualified.installedRoot,
        resource_payload_id: manifest.payloadId,
      });

      const snapshots = spyOn(sourceSnapshots, 'snapshotRuntimeManifestSources').mockImplementation(
        (value, scope, selected) =>
          isRecord(value) && value.payloadId === manifest.payloadId
            ? nativeSnapshot
            : realManifestSnapshot(value, scope, selected),
      );

      const installed = spyOn(sourceSnapshots, 'snapshotRuntimePackageSources').mockReturnValue(nativeSnapshot);

      try {
        await checkInstallationCheckpoint(f.root, successorPath, pair.update, context.files.updatePath);
        const planned = await planAdoption(context, successorPath);
        expect(planned.plan.currentRuntimeCodeDigest).toBe(targetDigest);
        denyBadEndpoints(planned, pair);
        await checkRetainedProof(planned, qualified);
        await checkAdoption(planned, targetDigest);
      } finally {
        for (const mock of [installed, snapshots, self, clock]) mock.mockRestore();
      }
    });
  });
}, 60000);
