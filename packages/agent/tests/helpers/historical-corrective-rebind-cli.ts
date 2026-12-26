import { expect } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { run } from '../../bin/run.ts';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import {
  historicalCorrectiveSuccessorBinding,
  type HistoricalCorrectiveSuccessorRequest,
} from '../../src/orchestration/historical-corrective-rebind.ts';
import { type WorkState } from '../../src/host-state.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { prepareLifecycleForCorrection } from '../../src/orchestration/final-assurance.ts';
import { writeFailedFinalPreparationInputs } from './failed-final-correction-fixture.ts';
import { assertAdmittedRuntimeCodeCurrent } from '../../src/orchestration/admitted-session-execution.ts';
import { agentHostRowSnapshot } from './agent-host-row-snapshot.ts';
import { historicalTransitionProof } from './historical-corrective-rebind-transition-fixture.ts';
import {
  json,
  digestOf,
  record,
  withProfileModel,
  livePlanes,
  mutateIntakeToStaleInventory,
  insertDerivedImplementationPolicyRef,
  setHostFence,
} from './historical-corrective-rebind-support.ts';
import { withFailedTester } from './historical-corrective-rebind-release.ts';

export async function verifyCliSuccessor() {
  await withFailedTester(async (f, release) => {
    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    const { baselineYaml, released } = await release(ticket.expires_at, 'fixture:a2-cli-successor-release');
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));

    const live = livePlanes(configB),
      proof = historicalTransitionProof({
        root: f.root,
        workId: f.identity.work_id,
        workspaceId: f.store.workspaceId,
        projectIds: f.identity.project_ids,
        repositoryId: work0.binding.repository_id,
        bundle: configB.runtime.bundle,
        integrationsDigest: canonicalJsonDigest(configB.integrations),
        baselineConfigDigest: releasedWork.binding.config_digest,
        targetConfigDigest,
        baselineYaml,
      });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const predictedWork: WorkState = {
      ...releasedWork,
      binding: historicalCorrectiveSuccessorBinding(releasedWork.binding, {
        targetConfigDigest,
        targetRuntimeCodeDigest: live.codeDigest,
        targetSchemaDigest: live.schemaDigest,
      }),
      lifecycle: {
        ...releasedWork.lifecycle,
        config_binding: {
          config_digest: targetConfigDigest,
          schema_digest: live.schemaDigest,
          runtime_code_digest: live.codeDigest,
        },
      },
    };

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: predictedWork,
      attempt: 1,
    });

    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');
    writeFileSync(
      planPath,
      json({
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: f.identity.work_id,
        attempt: 1,
        stage_ids: ['develop_task', 'validate_focused', 'test_task'],
        user_instruction_ref: 'fixture:a2-cli-happy',
        preparation_path: preparationPath,
        historical_successor: {
          native_session_handle: 'session',
          target_runtime_code_digest: live.codeDigest,
          target_schema_digest: live.schemaDigest,
          source_transition: proof,
        },
      }),
    );

    const correctArgs = (revision: string, digest: string) => [
      '--project-root',
      f.root,
      '--repository',
      f.identity.repository_id,
      '--project',
      f.identity.project_ids[0]!,
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      f.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      releasedWork.binding.work_source_revision,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      'task_execution',
      '--correct',
      planPath,
      '--expected-revision',
      revision,
      '--expected-digest',
      digest,
    ];
    // Caller expected-version mismatch against PRE-successor state denies
    // before the successor commits (no blind retry hiding real conflicts).

    const rowsBeforeStale = agentHostRowSnapshot(f.database);
    await assert.rejects(
      run(correctArgs(String(released.journal!.version.revision), digestOf('stale-digest'))),
      /Correction journal version is stale/,
    );
    expect(agentHostRowSnapshot(f.database)).toEqual(rowsBeforeStale);
    // Happy path: one --correct invocation commits the successor (journal
    // revision +1) and completes prepare+authorize under B.

    const result = record(
      await run(correctArgs(String(released.journal!.version.revision), released.journal!.version.digest)),
    );

    expect(result.status).toBe('correction_authorized');
    const successorWork = f.store.readHostStateSnapshot(f.identity).work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(live.codeDigest);
    expect(successorWork.binding.schema_digest).toBe(live.schemaDigest);
    expect(successorWork.lifecycle.assurance.correction_count).toBe(1);
    const journalAfter = f.store.readWorkSessionJournal(f.identity)!;
    // Successor bumps revision +1 (content unchanged); authorize adds its own +1.
    expect(journalAfter.version.revision).toBe(released.journal!.version.revision + 2);
    expect(journalAfter.state.corrective_execution?.correction_generation).toBe(1);

    const authority = record(
      JSON.parse(
        readFileSync(path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json'), 'utf8'),
      ),
    );

    expect(authority.config_digest).toBe(targetConfigDigest);
  });
}

export async function verifyStaleReentry() {
  await withFailedTester(async (f, release) => {
    const live = livePlanes(f.config);
    // Masked-case regression: protected intake carries the prior bundle
    // inventory (266 = live − successor module), not the live inventory.
    const staleCount = mutateIntakeToStaleInventory({ root: f.root, database: f.database, identity: f.identity });
    expect(staleCount).toBe(live.codePaths.length - 1);
    // Unjoined mismatch still denies fail-closed before any successor.
    expect(() => assertAdmittedRuntimeCodeCurrent(f.root, f.store, f.identity)).toThrow(
      /admitted runtime inventory differs/,
    );
    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    const { baselineYaml, released } = await release(ticket.expires_at, 'fixture:a2-stale-cli-release');
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));

    const proof = historicalTransitionProof({
      root: f.root,
      workId: f.identity.work_id,
      workspaceId: f.store.workspaceId,
      projectIds: f.identity.project_ids,
      repositoryId: work0.binding.repository_id,
      bundle: configB.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const predictedWork: WorkState = {
      ...releasedWork,
      binding: historicalCorrectiveSuccessorBinding(releasedWork.binding, {
        targetConfigDigest,
        targetRuntimeCodeDigest: live.codeDigest,
        targetSchemaDigest: live.schemaDigest,
      }),
      lifecycle: {
        ...releasedWork.lifecycle,
        config_binding: {
          config_digest: targetConfigDigest,
          schema_digest: live.schemaDigest,
          runtime_code_digest: live.codeDigest,
        },
      },
    };

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: predictedWork,
      attempt: 1,
    });

    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');

    const writePlan = (stageIds: string[]) =>
      writeFileSync(
        planPath,
        json({
          schema: 'CorrectiveExecutionPlan/v1',
          work_id: f.identity.work_id,
          attempt: 1,
          stage_ids: stageIds,
          user_instruction_ref: 'fixture:a2-stale-cli',
          preparation_path: preparationPath,
          historical_successor: {
            native_session_handle: 'session',
            target_runtime_code_digest: live.codeDigest,
            target_schema_digest: live.schemaDigest,
            source_transition: proof,
          },
        }),
      );

    const correctArgs = (revision: string, digest: string) => [
      '--project-root',
      f.root,
      '--repository',
      f.identity.repository_id,
      '--project',
      f.identity.project_ids[0]!,
      '--work-path',
      'AGENT.sidecar.md',
      '--work-id',
      f.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      releasedWork.binding.work_source_revision,
      '--team',
      'default-development',
      '--kind',
      'task',
      '--intent',
      'task_execution',
      '--workflow',
      'task_execution',
      '--correct',
      planPath,
      '--expected-revision',
      revision,
      '--expected-digest',
      digest,
    ];
    // First invocation commits the successor (journal +1) and reaches
    // authorize under B — denied there on stage selection, proving the
    // stale-inventory guard joined via the successor receipt.

    writePlan(['develop_task']);
    await assert.rejects(
      run(correctArgs(String(released.journal!.version.revision), released.journal!.version.digest)),
      /corrective stage selection differs/,
    );
    expect(f.store.readHistoricalCorrectiveSuccessor(f.identity, 1)?.successor_binding.config_digest).toBe(
      targetConfigDigest,
    );
    expect(f.store.readWorkSessionJournal(f.identity)?.version.revision).toBe(released.journal!.version.revision + 1);
    // Re-entry in one --correct invocation with the stale pre-successor
    // journal version: no double successor, refreshed lineage, authorize.
    writePlan(['develop_task', 'validate_focused', 'test_task']);

    const result = record(
      await run(correctArgs(String(released.journal!.version.revision), released.journal!.version.digest)),
    );

    expect(result.status).toBe('correction_authorized');
    expect(f.store.readHostStateSnapshot(f.identity).work?.binding.config_digest).toBe(targetConfigDigest);
    expect(f.store.readHostStateSnapshot(f.identity).work?.lifecycle.assurance.correction_count).toBe(1);
    expect(f.store.readWorkSessionJournal(f.identity)?.version.revision).toBe(released.journal!.version.revision + 2);

    const authority = record(
      JSON.parse(
        readFileSync(path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json'), 'utf8'),
      ),
    );

    expect(authority.config_digest).toBe(targetConfigDigest);
  });
}

export async function verifySupersededPlan() {
  await withFailedTester(async (f, release) => {
    const derivedRecordId = insertDerivedImplementationPolicyRef({
      root: f.root,
      database: f.database,
      identity: f.identity,
    });

    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work!;
    expect(work0.lifecycle.phase).toBe('PLAN');
    expect(
      work0.lifecycle.references
        .filter((ref) => ref.kind === 'implementation_policy' && ref.disposition === 'current')
        .map((ref) => ref.record_id),
    ).toEqual([derivedRecordId]);
    const ticket = initial.host.ledger!.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    const { baselineYaml, released } = await release(ticket.expires_at, 'fixture:a2-plan-supersede-release');
    const releasedWork = released.host.work!;
    let configB = withProfileModel(f.config, 'fixture-model-b');
    const targetConfigDigest = runtimeConfigDigest(configB);
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);

    const proof = historicalTransitionProof({
      root: f.root,
      workId: f.identity.work_id,
      workspaceId: f.store.workspaceId,
      projectIds: f.identity.project_ids,
      repositoryId: work0.binding.repository_id,
      bundle: configB.runtime.bundle,
      integrationsDigest: canonicalJsonDigest(configB.integrations),
      baselineConfigDigest: releasedWork.binding.config_digest,
      targetConfigDigest,
      baselineYaml,
    });

    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const successorRequest = (): HistoricalCorrectiveSuccessorRequest => {
      const snap = f.store.readHostStateSnapshot(f.identity),
        journal = f.store.readWorkSessionJournal(f.identity);

      if (!snap.workVersion || !snap.ledgerVersion || !journal || snap.maintenanceGeneration === undefined)
        throw new Error('Successor fixture versions missing');

      return {
        identity: f.identity,
        attempt: 1,
        expectedWork: snap.workVersion,
        expectedLedger: snap.ledgerVersion,
        expectedJournal: journal.version,
        expectedMaintenanceGeneration: snap.maintenanceGeneration,
        nativeSessionHandle: 'session',
        config: configB,
        targetRuntimeCodeDigest: work0.binding.runtime_code_digest,
        targetSchemaDigest: work0.binding.schema_digest,
        sourceTransition: proof,
      };
    };

    const committed = f.store.commitHistoricalCorrectiveSuccessor(successorRequest());
    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(
      successorWork.lifecycle.references
        .filter((ref) => ref.kind === 'implementation_policy' && ref.disposition === 'current')
        .map((ref) => ref.record_id),
    ).toEqual([derivedRecordId]);
    // Already-successor-bound re-entry returns the retained receipt.
    const reentered = f.store.commitHistoricalCorrectiveSuccessor(successorRequest());
    expect(reentered.status).toBe('already_committed');
    expect(reentered.snapshot.workVersion).toEqual(committed.snapshot.workVersion);
    const ledgerB = new MastraSessionLedger(f.database, f.store.workspaceId, configB, f.root, f.store);
    const successorJournal = ledgerB.resume(f.identity.work_id, 1)!;

    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: successorWork,
      attempt: 1,
    });

    const prepared = prepareLifecycleForCorrection({
      root: f.root,
      config: configB,
      store: f.store,
      identity: f.identity,
      journal: successorJournal,
      preparationPath,
    });

    expect(prepared.work?.lifecycle.phase).toBe('VERIFY');
    const policyRefs = prepared.work!.lifecycle.references.filter((ref) => ref.kind === 'implementation_policy');
    expect(policyRefs.filter((ref) => ref.disposition === 'current').map((ref) => ref.record_id)).toEqual([
      'implementation_policy',
    ]);
    expect(policyRefs.find((ref) => ref.record_id === derivedRecordId)?.disposition).toBe('retired');

    const execution = f.store.authorizeCorrectiveExecution({
      identity: f.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: successorJournal.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-plan-supersede',
      config: configB,
    });

    expect(execution.correction_generation).toBe(1);
  });
}
