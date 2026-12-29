import { expect } from 'bun:test';
import { readHistoricalContinuationLineage } from '../../bin/runtime-code-rebind.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import {
  createHistoricalCorrectiveSuccessorVerifier,
  validateHistoricalCorrectiveSuccessorRequest,
} from '../../src/orchestration/historical-corrective-rebind.ts';
import { HostStateStore, type HostStateSnapshot } from '../../src/host-state.ts';
import type { DeliveredContinuationProof } from '../../src/orchestration/delivered-work-continuation.ts';
import { historicalFixture, retainedSourceCorrectionFixture, withDatabase } from './runtime-config-rebind-fixture.ts';
import {
  json,
  sha,
  digestOf,
  record,
  mutableFixtureCopy,
  livePlanes,
  type TransitionEdits,
} from './historical-corrective-rebind-support.ts';

/**
 * B-1 positive control (V-a2fix-sonnet): a genuine
 * `closed_config_transition_proven` proof over the repo's owner-shaped
 * retained fixture (assembled exactly as the A1 owner reader returns it
 * from the fixture's owner-built completion — see the Windows note below)
 * (`retainedSourceCorrectionFixture`, runtime-config-rebind-fixture.ts —
 * revision-4 applied Source-delivery record whose plan_digest is
 * `canonicalJsonDigest({schema, plan})`) is ACCEPTED by the trusted A2
 * verifier, while the same record under the old plan-only digest formula
 * and a content-tampered plan (digest recomputed) are denied.
 */
export async function verifyRetainedProof() {
  const retained = await retainedSourceCorrectionFixture();
  const { f } = retained;
  // The genuine proof exactly as the A1 owner reader returns it
  // (readClosedSourceConfigTransition, runtime-config-rebind.ts:4024-4033)
  // over the fixture's owner-built completion. The reader call itself is
  // not used here: its retained-custody synchronous lock is unavailable on
  // Windows (the same pre-existing failure hits the retained tests in
  // runtime-config-rebind.test.ts on this platform).

  const proof = {
    status: 'closed_config_transition_proven' as const,
    operation_id: 'retained-source-transition',
    baseline_config_digest: f.receipt.config_digest,
    transition: {
      schema: 'RuntimeConfigDeliveryTransition/v1' as const,
      operation_path: retained.completion.operation_path,
      operation_sha256: retained.completion.operation_sha256,
      operation_plan_digest: retained.completion.operation_plan_digest,
      request_id: retained.completion.request_id,
      request_digest: retained.completion.request_digest,
      report_digest: retained.completion.report_digest,
      source_snapshot_digest: retained.completion.source_snapshot_digest,
      target_config_digest: retained.completion.target_config_digest,
      target_yaml_sha256: retained.completion.target_yaml_sha256,
      receipt_path: retained.completion.receipt_path,
      receipt_sha256: retained.completion.receipt_sha256,
      fence: retained.completion.fence,
      native_self_attestation_digest: retained.completion.native_self_attestation_digest,
      runtime_accepted: false as const,
    },
    transition_digest: canonicalJsonDigest(retained.completion),
    caller_owner_cas_required: true as const,
    runtime_accepted: false as const,
    writes_host_state: false as const,
  };

  const config = loadRuntimeConfig(f.root);
  const { old_source, new_source, source_changes } = retained.request;

  const lineage = (prior: string, target: string, operation = proof.operation_id) =>
    readHistoricalContinuationLineage(f.root, config, operation, prior, target, proof);

  expect(lineage(old_source.digest, new_source.digest)).toEqual({
    sourceChanges: source_changes,
    parentManifestDigest: proof.transition.fence.binding.manifest_digest,
    successorManifestDigest: proof.transition.fence.binding.bundle_digest,
  });
  expect(() => lineage(new_source.digest, new_source.digest)).toThrow('exact endpoint images');
  expect(() => lineage(old_source.digest, old_source.digest)).toThrow('closed transition proof');
  expect(() => lineage(old_source.digest, new_source.digest, 'foreign')).toThrow('closed Source operation');

  const live = livePlanes(config),
    verifier = createHistoricalCorrectiveSuccessorVerifier(f.root),
    genuineProof: DeliveredContinuationProof = proof,
    hostFence = proof.transition.fence;

  // Genuine fixture work adapted to the prior binding planes the verifier reads.
  const genuineSubject = historicalFixture('settled_writer_failed_validators'),
    genuineSnapshot = withDatabase(genuineSubject.f, (database) =>
      new HostStateStore(database, genuineSubject.f.workspace).readWorkSessionSnapshot(
        genuineSubject.request.identity,
        1,
      ),
    ),
    genuineWork = genuineSnapshot.host.work;

  if (!genuineWork) throw new Error('B-1 genuine WorkState fixture is missing');

  const snapshot: HostStateSnapshot = {
    work: {
      ...genuineWork,
      workspace_id: f.workspace,
      artifacts: [],
      binding: {
        ...genuineWork.binding,
        config_digest: proof.baseline_config_digest,
        runtime_code_digest: digestOf('owner-shaped-prior-code'),
        schema_digest: digestOf('owner-shaped-prior-schema'),
      },
    },
    ledger: null,
    workVersion: null,
    ledgerVersion: null,
    maintenanceGeneration: proof.transition.fence.generation,
  };

  const buildRequest = (sourceTransition: DeliveredContinuationProof) =>
    validateHistoricalCorrectiveSuccessorRequest({
      identity: {
        repository_id: f.receipt.repository_id,
        project_ids: [...f.receipt.project_ids],
        integrations_digest: f.receipt.integrations_digest,
        work_id: 'owner-shaped-work',
      },
      attempt: 1,
      expectedWork: { revision: 1, digest: digestOf('owner-shaped-work-version') },
      expectedLedger: { revision: 1, digest: digestOf('owner-shaped-ledger-version') },
      expectedJournal: { revision: 1, digest: digestOf('owner-shaped-journal-version') },
      expectedMaintenanceGeneration: proof.transition.fence.generation,
      nativeSessionHandle: 'session',
      config,
      targetRuntimeCodeDigest: live.codeDigest,
      targetSchemaDigest: live.schemaDigest,
      sourceTransition,
    });
  // Positive control: the genuine owner-produced proof verifies.

  const authorization = verifier.verify(buildRequest(genuineProof), snapshot, hostFence);
  expect(authorization).not.toBeNull();
  expect(authorization?.schema).toBe('HistoricalCorrectiveSuccessorAuthorization/v1');
  expect(authorization?.principal).toBe('vida-agent-historical-corrective-successor');
  expect(authorization?.transition_digest).toBe(proof.transition_digest);

  const operationAbsPath = path.join(f.root, retained.operationPath),
    genuineOperationBytes = readFileSync(operationAbsPath),
    retargetedGenuineProof = (mutate: (transition: TransitionEdits) => void): DeliveredContinuationProof => {
      const copy = mutableFixtureCopy(proof);
      const transition = record(copy.transition);
      mutate(transition);
      copy.transition_digest = canonicalJsonDigest(transition);

      return copy;
    };
  // Wrong-formula negative: same genuine plan, plan-only digest.

  const wrongFormula = record(JSON.parse(genuineOperationBytes.toString('utf8')));
  expect(wrongFormula.schema).toBe('SourceDeliveryConfigRebindOperation/v1');
  wrongFormula.plan_digest = canonicalJsonDigest(wrongFormula.plan);
  const wrongFormulaBytes = Buffer.from(json(wrongFormula));
  writeFileSync(operationAbsPath, wrongFormulaBytes);
  expect(() =>
    verifier.verify(
      buildRequest(
        retargetedGenuineProof((transition) => {
          transition.operation_sha256 = sha(wrongFormulaBytes);
          transition.operation_plan_digest = wrongFormula.plan_digest;
        }),
      ),
      snapshot,
      hostFence,
    ),
  ).toThrow(/transition operation record content differs/);
  writeFileSync(operationAbsPath, genuineOperationBytes);
  // Content-tampered plan with correctly recomputed owner digest: the
  // plan-to-proof content join denies.
  const tampered = record(JSON.parse(genuineOperationBytes.toString('utf8')));
  record(tampered.plan).target_config_digest = digestOf('owner-shaped-foreign-target');
  tampered.plan_digest = canonicalJsonDigest({ schema: tampered.schema, plan: tampered.plan });
  const tamperedBytes = Buffer.from(json(tampered));
  writeFileSync(operationAbsPath, tamperedBytes);
  expect(() =>
    verifier.verify(
      buildRequest(
        retargetedGenuineProof((transition) => {
          transition.operation_sha256 = sha(tamperedBytes);
          transition.operation_plan_digest = tampered.plan_digest;
        }),
      ),
      snapshot,
      hostFence,
    ),
  ).toThrow(/transition operation record content differs/);
  writeFileSync(operationAbsPath, genuineOperationBytes);
  // Restored genuine bytes verify again.
  expect(verifier.verify(buildRequest(genuineProof), snapshot, hostFence)?.transition_digest).toBe(
    proof.transition_digest,
  );
}
