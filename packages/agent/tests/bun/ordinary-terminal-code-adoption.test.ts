import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { expect, spyOn, test } from 'bun:test';
import { runReconcileArtifacts } from '../../bin/reconcile-artifacts.ts';
import * as endpointOwner from '../../bin/recover-completed-source-report.ts';
import * as installedRuntime from '../../bin/runtime-config-rebind.ts';
import { runtimePackageAccess, runtimePackageCodePaths } from '../../src/config/runtime-config.ts';
import { sessionBridgeDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { ReconciliationGate } from '../../src/host-state.ts';
import { validateQualifiedRuntimeCodeContinuationRequest } from '../../src/orchestration/qualified-runtime-code-continuation.ts';
import { snapshotRuntimePackageSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { createFailedFinalCorrectionFixture } from '../helpers/failed-final-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from '../helpers/native-database-snapshot.ts';
import { qualifiedRuntimeCodeEndpointFixture } from '../helpers/qualified-runtime-code-fixture.ts';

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
