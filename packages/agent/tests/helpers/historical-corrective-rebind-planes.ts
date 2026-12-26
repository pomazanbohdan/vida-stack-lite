import { expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { type HistoricalCorrectiveSuccessorRequest } from '../../src/orchestration/historical-corrective-rebind.ts';
import { prepareLifecycleForCorrection } from '../../src/orchestration/final-assurance.ts';
import { writeFailedFinalPreparationInputs } from './failed-final-correction-fixture.ts';
import { checkedString, querySqliteRow } from './runtime-config-rebind-fixture.ts';
import { expectRowsUnchanged } from './agent-host-row-snapshot.ts';
import { historicalTransitionProof, ownerFenceBinding } from './historical-corrective-rebind-transition-fixture.ts';
import {
  json,
  sha,
  digestOf,
  record,
  mutableWorkState,
  withProfileModel,
  livePlanes,
  setHostFence,
} from './historical-corrective-rebind-support.ts';
import { parentManifestDigestFor, historicalRebindProof } from './historical-corrective-rebind-proof.ts';
import { releaseCooperativeWrite } from './historical-corrective-rebind-release.ts';
import { correctiveSettledFixture } from './historical-corrective-rebind-settled.ts';

export async function verifySchemaSuccessor() {
  const subject = correctiveSettledFixture('write', () => ({
    codeDigest: digestOf('sk-prior-code'),
    schemaDigest: digestOf('sk-prior-schema'),
  }));

  const { database, store } = releaseCooperativeWrite(subject);

  try {
    const released = store.readWorkSessionSnapshot(subject.identity, 1);
    expect(released.host.work?.lifecycle.assurance.correction_count).toBe(1);

    const config = loadRuntimeConfig(subject.f.root),
      live = livePlanes(config),
      targetConfigDigest = runtimeConfigDigest(config);

    const proof = historicalTransitionProof({
      root: subject.f.root,
      workId: subject.identity.work_id,
      workspaceId: store.workspaceId,
      projectIds: subject.identity.project_ids,
      repositoryId: subject.identity.repository_id,
      bundle: config.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(config.integrations),
      baselineConfigDigest: targetConfigDigest,
      targetConfigDigest,
      baselineYaml: subject.f.oldYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(database, store.workspaceId, proof.transition.fence);

    const snap = store.readHostStateSnapshot(subject.identity),
      journalSnap = store.readWorkSessionJournal(subject.identity)!;

    expect(snap.work!.binding.config_digest).toBe(targetConfigDigest);
    expect(snap.work!.binding.schema_digest).toBe(digestOf('sk-prior-schema'));

    const committed = store.commitHistoricalCorrectiveSuccessor({
      identity: subject.identity,
      attempt: 1,
      expectedWork: snap.workVersion!,
      expectedLedger: snap.ledgerVersion!,
      expectedJournal: journalSnap.version,
      expectedMaintenanceGeneration: snap.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      config,
      targetRuntimeCodeDigest: live.codeDigest,
      targetSchemaDigest: live.schemaDigest,
      sourceTransition: proof,
    });

    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(live.codeDigest);
    expect(successorWork.binding.schema_digest).toBe(live.schemaDigest);
    expect(successorWork.lifecycle.config_binding).toEqual({
      config_digest: targetConfigDigest,
      schema_digest: live.schemaDigest,
      runtime_code_digest: live.codeDigest,
    });
    expect(successorWork.lifecycle.assurance.correction_count).toBe(1);

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: subject.f.root,
      work: successorWork,
      attempt: 1,
    });

    const journalB = {
      version: store.readWorkSessionJournal(subject.identity)!.version,
      state: journalSnap.state,
      resume_status: 'blocked' as const,
    };

    const prepared = prepareLifecycleForCorrection({
      root: subject.f.root,
      config,
      store,
      identity: subject.identity,
      journal: journalB,
      preparationPath,
    });

    const second = store.authorizeCorrectiveExecution({
      identity: subject.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: journalB.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-sk-correction',
      config,
    });

    expect(second.correction_generation).toBe(2);
  } finally {
    database.close();
  }
}

export async function verifyRebindBranch() {
  const subject = correctiveSettledFixture('write', (config) => ({
    codeDigest: parentManifestDigestFor(config),
    schemaDigest: digestOf('rebind-prior-schema'),
  }));

  const { database, store } = releaseCooperativeWrite(subject);

  try {
    const released = store.readWorkSessionSnapshot(subject.identity, 1);
    const releasedWork = released.host.work!;
    subject.f.put('agent-runtime.config.v1.yaml', stringifyYaml(withProfileModel(subject.config, 'fixture-model-b')));

    const configB = loadRuntimeConfig(subject.f.root),
      live = livePlanes(configB),
      targetConfigDigest = runtimeConfigDigest(configB);
    // Recreate the intake record with the executing bundle's exact paths:
    // the seeded intake predates the current bundle inventory naming.

    const intakePath = `.agent/work/${subject.identity.work_id}/local-session-intake.v1.json`,
      intakeBytes = Buffer.from(
        json({
          schema: 'VidaLocalSessionIntake/v1',
          work_item: {},
          native_session_handle: 'fixture-thread',
          runtime_code_paths: [...live.codePaths],
        }),
      );

    subject.f.put(intakePath, intakeBytes);

    const intakeRow = querySqliteRow<{ payload: string }>(
      database,
      "SELECT payload FROM agent_host_state WHERE kind='work'",
      'work state row',
    );

    const workRow = mutableWorkState(intakeRow.payload);

    const intakeArtifact = {
      artifact_id: 'local-session-intake',
      schema: 'VidaLocalSessionIntake/v1',
      path: intakePath,
      sha256: sha(intakeBytes),
      stage_id: 'intake',
      source_revision: workRow.binding.work_source_revision,
      scope_id: workRow.binding.scope_id,
      ac_ids: workRow.binding.ac_ids,
    };

    workRow.artifacts = [
      ...workRow.artifacts.filter((artifact) => artifact.artifact_id !== 'local-session-intake'),
      intakeArtifact,
    ];
    database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(canonicalJson(workRow), canonicalJsonDigest(workRow));

    const intakeRef = { path: intakePath, sha256: sha(intakeBytes) },
      intakePaths: readonly string[] = live.codePaths;

    const proof = historicalRebindProof({
      root: subject.f.root,
      workspaceId: store.workspaceId,
      identity: subject.identity,
      config: configB,
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml: subject.f.oldYaml,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      live,
      intakePaths,
      intakeRef,
    });

    if (proof.status !== 'closed_config_rebind_proven') throw new Error('Fixture proof shape missing');
    // Host retained released fence (A1 reader join): binding is exactly
    // fenceBinding(retained plan, plan_digest) for the rebind operation.

    const rebindOperation = record(
        JSON.parse(readFileSync(path.join(subject.f.root, proof.transition.operation_path), 'utf8')),
      ),
      rebindFence = {
        schema: 'MaintenanceFence/v1' as const,
        workspace_id: store.workspaceId,
        revision: 1,
        generation: 1,
        status: 'released' as const,
        binding: ownerFenceBinding(
          record(rebindOperation.plan),
          checkedString(rebindOperation.plan_digest, 'rebind operation plan digest'),
        ),
        token_digest: digestOf('rebind-fence-token'),
      };

    setHostFence(database, store.workspaceId, rebindFence);

    const rebindRequest = (): HistoricalCorrectiveSuccessorRequest => {
        const freshSnap = store.readHostStateSnapshot(subject.identity),
          freshJournal = store.readWorkSessionJournal(subject.identity)!;

        return {
          identity: subject.identity,
          attempt: 1,
          expectedWork: freshSnap.workVersion!,
          expectedLedger: freshSnap.ledgerVersion!,
          expectedJournal: freshJournal.version,
          expectedMaintenanceGeneration: freshSnap.maintenanceGeneration!,
          nativeSessionHandle: 'fixture-thread',
          config: configB,
          targetRuntimeCodeDigest: live.codeDigest,
          targetSchemaDigest: live.schemaDigest,
          sourceTransition: proof,
        };
      },
      deniedRebind = (request: HistoricalCorrectiveSuccessorRequest, pattern: RegExp) => {
        expectRowsUnchanged(database, () => {
          expect(() => store.commitHistoricalCorrectiveSuccessor(request)).toThrow(pattern);
        });
      };
    // Rebind-branch fence negative: Host fence binding closure differs from
    // fenceBinding(plan, plan_digest) — the verifier denies in-branch.

    setHostFence(database, store.workspaceId, {
      ...rebindFence,
      binding: { ...rebindFence.binding, closure_digest: digestOf('foreign-rebind-closure') },
    });
    deniedRebind(
      rebindRequest(),
      /trusted transition proof does not rebuild \(transition released fence differs from the retained operation plan\)/,
    );
    setHostFence(database, store.workspaceId, rebindFence);
    // Rebind-branch manifest negative: successor manifest bytes tampered
    // after proof issuance no longer match the retained digest.

    const successorAbsPath = path.join(subject.f.root, proof.transition.successor_manifest_ref),
      successorGoodBytes = readFileSync(successorAbsPath);

    writeFileSync(successorAbsPath, Buffer.concat([successorGoodBytes, Buffer.from(' ')]));
    deniedRebind(
      rebindRequest(),
      /trusted transition proof does not rebuild \(transition successor manifest record differs/,
    );
    writeFileSync(successorAbsPath, successorGoodBytes);

    const snap = store.readHostStateSnapshot(subject.identity),
      journalSnap = store.readWorkSessionJournal(subject.identity)!;

    const committed = store.commitHistoricalCorrectiveSuccessor({
      identity: subject.identity,
      attempt: 1,
      expectedWork: snap.workVersion!,
      expectedLedger: snap.ledgerVersion!,
      expectedJournal: journalSnap.version,
      expectedMaintenanceGeneration: snap.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      config: configB,
      targetRuntimeCodeDigest: live.codeDigest,
      targetSchemaDigest: live.schemaDigest,
      sourceTransition: proof,
    });

    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(live.codeDigest);
    expect(successorWork.binding.schema_digest).toBe(live.schemaDigest);
    expect(successorWork.lifecycle.config_binding).toEqual({
      config_digest: targetConfigDigest,
      schema_digest: live.schemaDigest,
      runtime_code_digest: live.codeDigest,
    });
    expect(successorWork.lifecycle.assurance.correction_count).toBe(1);

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: subject.f.root,
      work: successorWork,
      attempt: 1,
    });

    const journalB = {
      version: store.readWorkSessionJournal(subject.identity)!.version,
      state: journalSnap.state,
      resume_status: 'blocked' as const,
    };

    const prepared = prepareLifecycleForCorrection({
      root: subject.f.root,
      config: configB,
      store,
      identity: subject.identity,
      journal: journalB,
      preparationPath,
    });

    const second = store.authorizeCorrectiveExecution({
      identity: subject.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: journalB.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-rebind-correction',
      config: configB,
    });

    expect(second.correction_generation).toBe(2);
  } finally {
    database.close();
  }
}
