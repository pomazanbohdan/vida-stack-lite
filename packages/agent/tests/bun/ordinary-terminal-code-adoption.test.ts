import { isPlainRecord as isRecord } from '../../src/contracts/canonical-json-core.ts';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cpSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, spyOn, test } from 'bun:test';
import { runReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';
import * as endpointOwner from '../../bin/recover-completed-source-report.ts';
import * as installedRuntime from '../../bin/runtime-config-rebind.ts';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as runtimeConfig from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { runtimePackageAccess, runtimePackageCodePaths } from '../../src/config/runtime-config.ts';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { ReconciliationGate } from '../../src/host-state.ts';
import { validateQualifiedRuntimeCodeContinuationRequest } from '../../src/orchestration/qualified-runtime-code-continuation.ts';
import { snapshotRuntimePackageSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import * as sourceSnapshots from '../../src/orchestration/scoped-source-snapshot.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createFailedFinalCorrectionFixture } from '../helpers/failed-final-correction-fixture.ts';
import { markInitialSourceTimingPhase } from '../helpers/initial-source-run-timing-diagnostic.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';
import { qualifiedRuntimeCodeEndpointFixture } from '../helpers/qualified-runtime-code-fixture.ts';

const { withPairedQualifiedFixture, readFixtureManifest } = (await import(
  '../release-retarget-state.test.ts' + '?paired-host-fixture'
)) as typeof import('../release-retarget-state.test.ts');

test('first ordinary terminal code adoption preserves seven reports, lease and Ledger', async () => {
  const f = await createFailedFinalCorrectionFixture('passing');
  let completed = false;
  let failure: { error: unknown } | undefined;
  try {
    const before = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work = before.host.work;
    const journal = before.journal;
    assert.ok(work?.lease && journal);
    const ticket = before.host.ledger?.tickets.find(({ ticket_id }) => ticket_id === work.lease?.ticket_id);
    assert.ok(ticket?.expires_at);
    expect(f.store.readQualifiedRuntimeCodeContinuations(f.identity, 1)).toEqual([]);
    expect(f.store.readInitialSourceContinuationLineageView(f.identity, 1)).toBeNull();
    expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 1)).toBeNull();
    expect(journal.state.completed.flatMap(({ items }) => items)).toHaveLength(7);

    const bundle = f.config.runtime.bundle;
    const access = runtimePackageAccess();
    const paths = runtimePackageCodePaths(bundle, access);
    const installedParent = snapshotRuntimePackageSources(access, bundle, paths);
    expect(installedParent.digest).toBe(work.binding.runtime_code_digest);
    const inputs = installedParent.entries.map(({ path, bytes, sha256 }) => ({
      path: path.slice(bundle.length + 1),
      bytes,
      sha256,
    }));
    const parentManifest = { schema: 'VidaStandaloneBuild/v1', inputs };
    const successorManifest = {
      ...parentManifest,
      inputs: inputs.map((entry) => (entry.path === 'package.json' ? { ...entry, sha256: '9'.repeat(64) } : entry)),
    };
    const write = (relative: string, value: unknown) =>
      writeFileSync(path.join(f.root, relative), JSON.stringify(value));

    const parentPath = '.agent/work/test-parent-manifest.json';
    const successorPath = '.agent/work/test-successor-manifest.json';
    const updatePath = '.agent/work/test-system-update.json';
    write(parentPath, parentManifest);
    write(successorPath, successorManifest);
    write(updatePath, { operation_id: 'test-update' });

    const base = [
      '--kind',
      'runtime-code',
      '--basis',
      'execution-continuation',
      '--project-root',
      f.root,
      '--repair-id',
      'test-ordinary-terminal',
    ];
    const selection = [
      '--projects',
      f.identity.project_ids.join(','),
      '--work-id',
      f.identity.work_id,
      '--attempt',
      '1',
      '--parent-manifest',
      parentPath,
      '--parent-install',
      '.agent/work/test-parent-install.json',
      '--successor-manifest',
      successorPath,
      '--system-update',
      updatePath,
    ];
    const apply = () => runReconcileArtifacts([...base, '--mode', 'apply']);
    const readRows = nativeDatabaseSnapshotReader(f.database);
    const rows = readRows();
    const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(ticket.expires_at) + 1);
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
    // Keep the public owner and database real. Only the CI installation attestation is a fixture.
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
      expect(await runReconcileArtifacts([...base, '--mode', 'inspect', ...selection])).toMatchObject({
        status: 'qualified_runtime_code_ready',
        rights_granted: false,
        runtime_acceptance: false,
      });
      expect(await runReconcileArtifacts([...base, '--mode', 'plan', ...selection])).toMatchObject({
        status: 'qualified_runtime_code_planned',
      });
      expect(readRows()).toEqual(rows);
      const planPath = '.agent/work/test-ordinary-terminal/qualified-runtime-code-continuation-plan.v1.json';
      const plan = validateQualifiedRuntimeCodeContinuationRequest(
        JSON.parse(readFileSync(path.join(f.root, planPath), 'utf8')),
      );
      expect(plan.oldRuntimeCodePaths).toEqual(paths);
      expect(plan.currentRuntimeCodeDigest).not.toBe(plan.oldRuntimeCodeDigest);

      try {
        write(parentPath, { ...parentManifest, inputs: inputs.slice(1) });
        await assert.rejects(apply(), /parent inventory differs from the qualified request/u);
        expect(readRows()).toEqual(rows);
      } finally {
        write(parentPath, parentManifest);
      }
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
        const withGate = readRows();
        await assert.rejects(apply(), /ordinary code adoption blocked by open reconciliation gate/u);
        expect(readRows()).toEqual(withGate);
      } finally {
        f.database
          .query('DELETE FROM agent_host_reconciliation WHERE workspace_id=? AND digest=?')
          .run(f.store.workspaceId, gateDigest);
      }
      expect(readRows()).toEqual(rows);

      const enginePath = path.join(f.root, sessionBridgeDatabaseRelativePath(f.config));
      const heldEngine = enginePath + '.held';
      renameSync(enginePath, heldEngine);
      try {
        await assert.rejects(apply(), /persisted engine and Journal do not prove the same success/u);
        expect(readRows()).toEqual(rows);
      } finally {
        renameSync(heldEngine, enginePath);
      }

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
      expect(after.journal).toEqual(journal);
      expect(after.host.ledger).toEqual(before.host.ledger);
      expect(after.host.ledgerVersion).toEqual(before.host.ledgerVersion);
      expect(after.host.maintenanceGeneration).toBe(before.host.maintenanceGeneration);
      expect(after.host.work?.lease).toEqual(work.lease);
      expect(after.host.work?.execution).toEqual(work.execution);
      expect(after.host.work?.lifecycle.phase).toBe('PLAN');
      expect(after.host.work?.binding.runtime_code_digest).toBe(plan.currentRuntimeCodeDigest);
      expect(await apply()).toEqual(adopted);
      expect(f.store.readWorkSessionSnapshot(f.identity, 1)).toEqual(after);
      completed = true;
    } finally {
      verifier.mockRestore();
      self.mockRestore();
      clock.mockRestore();
    }
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          f.close(completed);
          return undefined;
        },
      ],
      failure,
    );
  }
}, 60000);

const pairedAdoptionChecksMs = 60_000;
const pairedAdoptionPreparationMs = process.platform === 'win32' ? 120_000 : pairedAdoptionChecksMs;
const pairedAdoptionWatchdogMs =
  process.platform === 'win32' ? pairedAdoptionPreparationMs + pairedAdoptionChecksMs : pairedAdoptionChecksMs;

test(
  'paired ordinary terminal adoption validates retained qualification before Host CAS',
  async () => {
    const preparationStarted = performance.now();
    markInitialSourceTimingPhase('paired-adoption.preparation-started');
    const f = await createFailedFinalCorrectionFixture('passing', { preparationInputs: false });
    let completed = false;
    let failure: { error: unknown } | undefined;
    try {
      const before = f.store.readWorkSessionSnapshot(f.identity, 1);
      const work = before.host.work;
      const journal = before.journal;
      assert.ok(work?.lease && journal);
      const ticket = before.host.ledger?.tickets.find(({ ticket_id }) => ticket_id === work.lease?.ticket_id);
      assert.ok(ticket?.expires_at);
      expect(journal.state.completed.flatMap(({ items }) => items)).toHaveLength(7);
      const bundle = f.config.runtime.bundle;
      const access = runtimePackageAccess();
      const paths = runtimePackageCodePaths(bundle, access);
      const parent = snapshotRuntimePackageSources(access, bundle, paths);
      expect(parent.digest).toBe(work.binding.runtime_code_digest);
      await withPairedQualifiedFixture(async (qualified) => {
        const releaseDir = '.agent/work/agent-local-release';
        mkdirSync(path.dirname(path.join(f.root, releaseDir)), { recursive: true });
        cpSync(path.join(qualified.root, releaseDir), path.join(f.root, releaseDir), {
          recursive: true,
          errorOnExist: true,
          force: false,
        });
        const manifest = readFixtureManifest(qualified.manifestBytes);
        const parentManifest = {
          schema: 'VidaStandaloneBuild/v1',
          version: '0.1.1',
          pin: Bun.version,
          payloadId: 'd'.repeat(64),
          asset: { file: 'old-native', sha256: 'a'.repeat(64), bytes: 1 },
          inputs: parent.entries.map(({ path: entry, bytes, sha256 }) => ({
            path: entry.slice(bundle.length + 1),
            bytes,
            sha256,
          })),
        };
        const oldInstall = {
          schema: 'VidaNativeInstallationResult/v1',
          action: 'install',
          runtime_accepted: false,
          cleanup_complete: true,
          version: parentManifest.version,
          sha256: parentManifest.asset.sha256,
          bytes: parentManifest.asset.bytes,
          path: path.join(f.root, 'old-native'),
        };
        const install = {
          schema: 'VidaNativeInstallationResult/v1',
          action: 'install',
          runtime_accepted: false,
          cleanup_complete: true,
          version: qualified.version,
          sha256: manifest.asset.sha256,
          bytes: manifest.asset.bytes,
          path: qualified.executable,
        };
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
        const parentPath = '.agent/work/paired-parent-manifest.json';
        const parentInstallPath = '.agent/work/paired-parent-install.json';
        const updatePath = '.agent/work/paired-system-update.json';
        const successorPath =
          qualified.base + '/' + (process.platform === 'win32' ? 'windows' : 'linux') + '/manifest.json';
        const write = (relative: string, value: unknown) =>
          writeFileSync(path.join(f.root, relative), JSON.stringify(value));
        write(parentPath, parentManifest);
        write(parentInstallPath, oldInstall);
        write(updatePath, update);
        const base = [
          '--kind',
          'runtime-code',
          '--basis',
          'execution-continuation',
          '--project-root',
          f.root,
          '--repair-id',
          'test-paired-terminal',
        ];
        const selection = [
          '--projects',
          f.identity.project_ids.join(','),
          '--work-id',
          f.identity.work_id,
          '--attempt',
          '1',
          '--parent-manifest',
          parentPath,
          '--parent-install',
          parentInstallPath,
          '--successor-manifest',
          successorPath,
          '--system-update',
          updatePath,
        ];
        const apply = () => runReconcileArtifacts([...base, '--mode', 'apply']);
        const readRows = nativeDatabaseSnapshotReader(f.database);
        const rows = readRows();
        const targetDigest = canonicalJsonDigest({ fixture: 'paired-inventory', parent: parent.digest });
        const nativeSnapshot = { ...parent, digest: targetDigest };
        const realManifestSnapshot = sourceSnapshots.snapshotRuntimeManifestSources;
        const clock = spyOn(Date, 'now').mockReturnValue(Date.parse(ticket.expires_at!) + 1);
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
            (value as { payloadId?: string }).payloadId === manifest.payloadId
              ? nativeSnapshot
              : realManifestSnapshot(value, scope, selected),
        );
        const installed = spyOn(sourceSnapshots, 'snapshotRuntimePackageSources').mockReturnValue(nativeSnapshot);
        try {
          const checksStarted = performance.now();
          const preparationElapsed = checksStarted - preparationStarted;
          assert.ok(
            preparationElapsed <= pairedAdoptionPreparationMs,
            `Paired adoption preparation took ${Math.round(preparationElapsed)} ms with a ${pairedAdoptionPreparationMs} ms limit`,
          );
          markInitialSourceTimingPhase('paired-adoption.checks-started');
          expect(await runReconcileArtifacts([...base, '--mode', 'inspect', ...selection])).toMatchObject({
            status: 'qualified_runtime_code_ready',
            rights_granted: false,
            runtime_acceptance: false,
          });
          expect(await runReconcileArtifacts([...base, '--mode', 'plan', ...selection])).toMatchObject({
            status: 'qualified_runtime_code_planned',
          });
          expect(readRows()).toEqual(rows);
          const planFile = path.join(
            f.root,
            '.agent/work/test-paired-terminal/qualified-runtime-code-continuation-plan.v1.json',
          );
          const planBytes = readFileSync(planFile);
          const plan = validateQualifiedRuntimeCodeContinuationRequest(JSON.parse(planBytes.toString('utf8')));
          expect(plan.currentRuntimeCodeDigest).toBe(targetDigest);
          const endpointAccess = requireSafeRepositoryAccess(f.root);
          const qualifyRead = spyOn(releaseArtifacts, 'readUniquePublicationQualification');
          const inventoryRead = spyOn(runtimeConfig, 'runtimePackageCodePaths');
          const formationFile = path.join(f.root, releaseDir, 'formed.json');
          const formationBytes = readFileSync(formationFile);
          try {
            for (const [badUpdate, diagnostic] of [
              [{ ...update, status: 'foreign' }, /native update status differs/],
              [{ ...update, operation_id: 'local-foreign' }, /native update operation ID differs/],
              [{ ...update, entry: path.join(f.root, 'foreign-native') }, /native update executable path differs/],
              [{ ...update, version: '0.0.0' }, /system update version or acceptance state differs/],
            ] as const) {
              write(updatePath, badUpdate);
              assert.throws(
                () => endpointOwner.verifyQualifiedRuntimeCodeEndpoints(f.root, f.config, endpointAccess, plan),
                diagnostic,
              );
              expect(readRows()).toEqual(rows);
            }
            write(updatePath, update);
            writeFileSync(
              formationFile,
              JSON.stringify({ ...JSON.parse(formationBytes.toString()), operation_id: 'local-foreign' }),
            );
            assert.throws(
              () => endpointOwner.verifyQualifiedRuntimeCodeEndpoints(f.root, f.config, endpointAccess, plan),
              /current formation owner differs/,
            );
            expect(readRows()).toEqual(rows);
            expect(qualifyRead).toHaveBeenCalledTimes(0);
            expect(inventoryRead).toHaveBeenCalledTimes(0);
          } finally {
            qualifyRead.mockRestore();
            inventoryRead.mockRestore();
            write(updatePath, update);
            writeFileSync(formationFile, formationBytes);
          }
          writeFileSync(
            planFile,
            JSON.stringify({
              ...plan,
              expectedWork: { ...plan.expectedWork, revision: plan.expectedWork.revision + 1 },
            }),
          );
          try {
            await assert.rejects(apply(), /current CAS or maintenance differs/u);
            expect(readRows()).toEqual(rows);
          } finally {
            writeFileSync(planFile, planBytes);
          }
          const publisherFile = path.join(f.root, qualified.base, 'publisher.json');
          const receiptFile = path.join(f.root, qualified.base, 'receipt.json');
          const receiptBytes = readFileSync(receiptFile);
          const originalBoundRead = releaseArtifacts.readReleaseBytes;
          let drifted = false;
          const driftRead = spyOn(releaseArtifacts, 'readReleaseBytes').mockImplementation((...readArgs) => {
            const bytes = originalBoundRead(...readArgs);
            if (!drifted && readArgs[0] === f.root && readArgs[1] === qualified.base + '/claim.json') {
              drifted = true;
              writeFileSync(receiptFile, Buffer.concat([receiptBytes, Buffer.from(' ')]));
            }
            return bytes;
          });
          try {
            await assert.rejects(apply(), /publication qualification changed during read/u);
            expect(drifted).toBe(true);
            expect(readRows()).toEqual(rows);
          } finally {
            driftRead.mockRestore();
            writeFileSync(receiptFile, receiptBytes);
          }
          const publisherBytes = readFileSync(publisherFile);
          const publisher: unknown = JSON.parse(publisherBytes.toString('utf8'));
          assert.ok(isRecord(publisher) && isRecord(publisher.run));
          writeFileSync(
            publisherFile,
            canonicalJson({ ...publisher, run: { ...publisher.run, head_sha: 'e'.repeat(40) } }),
          );
          try {
            await assert.rejects(apply(), /retained publisher proof differs/u);
            expect(readRows()).toEqual(rows);
          } finally {
            writeFileSync(publisherFile, publisherBytes);
          }
          const marker = path.join(f.root, qualified.base, 'qualification.json');
          const heldMarker = path.join(f.root, '.agent/work/paired-marker-held.json');
          renameSync(marker, heldMarker);
          try {
            await assert.rejects(apply(), /Local release: path missing/u);
            expect(readRows()).toEqual(rows);
          } finally {
            renameSync(heldMarker, marker);
          }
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
          expect(after.journal).toEqual(journal);
          expect(after.host.ledger).toEqual(before.host.ledger);
          expect(after.host.ledgerVersion).toEqual(before.host.ledgerVersion);
          expect(after.host.maintenanceGeneration).toBe(before.host.maintenanceGeneration);
          expect(after.host.work?.lease).toEqual(work.lease);
          expect(after.host.work?.execution).toEqual(work.execution);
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
              assert.equal(typeof row.payload, 'string');
              const record: unknown = JSON.parse(String(row.payload));
              assert.ok(isRecord(record) && isRecord(record.binding));
              return record.binding.lifecycle_work_id !== f.identity.work_id;
            });
          expect(preservedTables(afterRows)).toEqual(preservedTables(rows));
          expect(preservedHostRows(afterRows)).toEqual(preservedHostRows(rows));
          expect(await apply()).toEqual(adopted);
          expect(f.store.readWorkSessionSnapshot(f.identity, 1)).toEqual(after);
          expect(f.store.readQualifiedRuntimeCodeContinuations(f.identity, 1)).toHaveLength(1);
          const checksElapsed = performance.now() - checksStarted;
          assert.ok(
            checksElapsed <= pairedAdoptionChecksMs,
            `Paired adoption checks took ${Math.round(checksElapsed)} ms with a ${pairedAdoptionChecksMs} ms limit`,
          );
          markInitialSourceTimingPhase('paired-adoption.checks-complete');
          completed = true;
        } finally {
          installed.mockRestore();
          snapshots.mockRestore();
          self.mockRestore();
          clock.mockRestore();
        }
      });
    } catch (error) {
      failure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            f.close(completed);
            return undefined;
          },
        ],
        failure,
      );
    }
  },
  pairedAdoptionWatchdogMs,
);
