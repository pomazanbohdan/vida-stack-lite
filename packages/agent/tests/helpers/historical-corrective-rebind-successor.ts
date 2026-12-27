import { expect, setSystemTime } from 'bun:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { run } from '../../bin/run.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { type HistoricalCorrectiveSuccessorRequest } from '../../src/orchestration/historical-corrective-rebind.ts';
import { HostStateStore } from '../../src/host-state.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { prepareLifecycleForCorrection } from '../../src/orchestration/final-assurance.ts';
import { writeFailedFinalPreparationInputs } from './failed-final-correction-fixture.ts';
import { querySqliteRow } from './runtime-config-rebind-fixture.ts';
import { agentHostRowSnapshot, expectRowsUnchanged } from './agent-host-row-snapshot.ts';
import { historicalTransitionProof } from './historical-corrective-rebind-transition-fixture.ts';
import {
  json,
  digestOf,
  record,
  mutableFixtureCopy,
  mutableWorkState,
  mutableSessionJournal,
  withProfileModel,
  setHostFence,
} from './historical-corrective-rebind-support.ts';
import { withFailedTester } from './historical-corrective-rebind-release.ts';
import { verifyTampering } from './historical-corrective-rebind-tampering.ts';

export async function verifyReacquisition() {
  await withFailedTester(async (f, release) => {
    const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
    const work0 = initial.host.work;

    if (
      !work0?.lease ||
      !initial.host.ledger ||
      !initial.journal ||
      !initial.host.workVersion ||
      !initial.host.ledgerVersion
    )
      throw new Error('Fixture owner missing');
    expect(work0.lifecycle.assurance.correction_count).toBe(0);
    expect(initial.journal.state.corrective_execution ?? null).toBeNull();

    let configB = withProfileModel(f.config, 'fixture-model-b'),
      targetConfigDigest = runtimeConfigDigest(configB),
      proof = historicalTransitionProof({
        root: f.root,
        workId: f.identity.work_id,
        workspaceId: f.store.workspaceId,
        projectIds: f.identity.project_ids,
        repositoryId: work0.binding.repository_id,
        bundle: f.config.runtime.bundle,
        integrationsDigest: canonicalJsonDigest(f.config.integrations),
        baselineConfigDigest: work0.binding.config_digest,
        targetConfigDigest,
        baselineYaml: readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), 'utf8'),
      }),
      successorRequest = (
        overrides: Partial<HistoricalCorrectiveSuccessorRequest> = {},
      ): HistoricalCorrectiveSuccessorRequest => {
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
          ...overrides,
        };
      };
    // Live lease: no released entry yet → denied at successor, no CAS write.

    const beforeLive = agentHostRowSnapshot(f.database);
    expect(() => f.store.commitHistoricalCorrectiveSuccessor(successorRequest())).toThrow(/still holds a live lease/);
    expect(agentHostRowSnapshot(f.database)).toEqual(beforeLive);

    // Supported A-side entry release (existing owner): ordinary failed-tester disposal.
    const ticket = initial.host.ledger.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);

    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    const { released } = await release(ticket.expires_at, 'fixture:a2-ordinary-terminal-release', true);
    expect(released.host.work?.lease).toBeNull();
    expect(released.host.work?.execution.status).toBe('suspended');
    const releasedWork = released.host.work!;
    // Deliver B into the fixture root (the proven transition already moved
    // the installed configuration); Host task-source resolution loads it.
    writeFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml'), stringifyYaml(configB));
    configB = loadRuntimeConfig(f.root);
    expect(runtimeConfigDigest(configB)).toBe(targetConfigDigest);
    // CLI surface: --correct under B without a historical successor plan is
    // denied at apply time naming the successor transaction (no planner
    // inspect result claimed), with no CAS write.
    const initializationPath = path.join(f.root, '.agent/runtime-initialization.v1.json');
    const initialization = record(JSON.parse(readFileSync(initializationPath, 'utf8')));
    initialization.config_digest = targetConfigDigest;
    writeFileSync(initializationPath, json(initialization));
    const planPath = path.join(f.root, '.agent/work', f.identity.work_id, 'correction-plan.json');
    writeFileSync(
      planPath,
      json({
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: f.identity.work_id,
        attempt: 1,
        stage_ids: ['develop_task', 'validate_focused', 'test_task'],
        user_instruction_ref: 'fixture:a2-cli-successor',
        preparation_path: `.agent/work/${f.identity.work_id}/preparation.json`,
      }),
    );
    const rowsBeforeCliDeny = agentHostRowSnapshot(f.database);
    await assert.rejects(
      run([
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
        String(released.journal!.version.revision),
        '--expected-digest',
        released.journal!.version.digest,
      ]),
      /Historical corrective successor requires/,
    );
    expect(agentHostRowSnapshot(f.database)).toEqual(rowsBeforeCliDeny);

    // The proven transition's released fence is the Host retained fence record.
    if (proof.status !== 'closed_config_transition_proven') throw new Error('Fixture proof shape missing');
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);

    const deniedSuccessor = (request: HistoricalCorrectiveSuccessorRequest, pattern: RegExp) => {
      expectRowsUnchanged(f.database, () => {
        expect(() => f.store.commitHistoricalCorrectiveSuccessor(request)).toThrow(pattern);
      });
    };
    // Unproven baseline.

    deniedSuccessor(
      successorRequest({
        sourceTransition: { ...proof, baseline_config_digest: digestOf('foreign-baseline') },
      }),
      /baseline differs/,
    );
    // Foreign retained operation record (bytes tampered after proof issuance).
    const operationPath = path.join(f.root, proof.transition.operation_path);
    const operationBytes = readFileSync(operationPath);
    writeFileSync(operationPath, Buffer.concat([operationBytes, Buffer.from(' ')]));
    deniedSuccessor(successorRequest(), /operation record differs/);
    writeFileSync(operationPath, operationBytes);
    // Changed repository identity plane in B.
    const configForeignRepo = mutableFixtureCopy(configB);
    configForeignRepo.repository.repository_id += '-foreign';
    deniedSuccessor(successorRequest({ config: configForeignRepo }), /changed repository identity/);
    // Failed stage absent in B.
    const configNoTester = mutableFixtureCopy(configB);
    const workflowNT = configNoTester.workflows[releasedWork.binding.workflow_id]!;
    workflowNT.stages = workflowNT.stages.filter((stage) => stage.id !== 'test_task');
    deniedSuccessor(successorRequest({ config: configNoTester }), /focused verdict/);
    // Completed original writer missing for a new B-closure develop writer.
    const configExtraWriter = mutableFixtureCopy(configB);
    const workflowEW = configExtraWriter.workflows[releasedWork.binding.workflow_id]!;

    const developClone = mutableFixtureCopy(workflowEW.stages.find((stage) => stage.id === 'develop_task')!);

    developClone.id = 'develop_extra';
    workflowEW.stages = [...workflowEW.stages, developClone];
    const validateStage = workflowEW.stages.find((stage) => stage.id === 'validate_focused')!;
    validateStage.required_after = [...new Set([...validateStage.required_after, 'develop_extra'])];
    deniedSuccessor(successorRequest({ config: configExtraWriter }), /completed original writer/);
    // Assignment-index role instability in B.
    const configRoleSwap = mutableFixtureCopy(configB);

    const validateSwap = configRoleSwap.workflows[releasedWork.binding.workflow_id]!.stages.find(
      (stage) => stage.id === 'validate_focused',
    )!;

    validateSwap.assignments = validateSwap.assignments.map((assignment, index) =>
      index === 0 ? { ...assignment, role: 'foreign-role' } : assignment,
    );
    deniedSuccessor(successorRequest({ config: configRoleSwap }), /assignment-index role differs/);
    // Source drift vs journal fingerprint.
    const scopePath = path.join(f.root, 'AGENT.sidecar.md');
    const scopeBytes = readFileSync(scopePath);
    writeFileSync(scopePath, Buffer.concat([scopeBytes, Buffer.from('\nA2 drift.\n')]));
    deniedSuccessor(successorRequest(), /Source differs/);
    writeFileSync(scopePath, scopeBytes);
    // UNKNOWN journal item (issued, unobserved) → unsettled deny.

    const journalRow = querySqliteRow<{ payload: string; digest: string; revision: number }>(
      f.database,
      'SELECT payload,digest,revision FROM agent_host_mastra_session_ledger WHERE work_id=? AND attempt=1',
      'session ledger journal row',
      f.identity.work_id,
    );

    const tamperedJournal = mutableSessionJournal(journalRow.payload);
    tamperedJournal.items = tamperedJournal.items.map((item) => ({ ...item, observation: null }));
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(canonicalJson(tamperedJournal), canonicalJsonDigest(tamperedJournal), f.identity.work_id);
    deniedSuccessor(successorRequest(), /unfinished issued effects/);
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(journalRow.payload, journalRow.digest, f.identity.work_id);

    // Forged self-consistent proof: hash-valid but content-free operation
    // record (no plan, hence no baseline_yaml). Denied at the assignment-
    // index baseline audit, before the verifier runs; the verifier-specific
    // negatives below carry a parseable baseline so they reach the verifier.
    deniedSuccessor(
      successorRequest({
        sourceTransition: historicalTransitionProof({
          root: f.root,
          workId: f.identity.work_id,
          workspaceId: f.store.workspaceId,
          projectIds: f.identity.project_ids,
          repositoryId: work0.binding.repository_id,
          bundle: f.config.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(f.config.integrations),
          baselineConfigDigest: work0.binding.config_digest,
          targetConfigDigest,
          baselineYaml: readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8'),
          forgeContent: true,
        }),
      }),
      /assignment-index baseline is unavailable/,
    );
    verifyTampering(f, proof, operationPath, successorRequest, deniedSuccessor);
    // Plane ties: request targets must equal the executing-bundle planes.
    deniedSuccessor(
      successorRequest({ targetRuntimeCodeDigest: digestOf('foreign-runtime-code') }),
      /trusted transition proof does not rebuild \(transition runtime-code or schema plane differs/,
    );
    deniedSuccessor(
      successorRequest({ targetSchemaDigest: digestOf('foreign-schema') }),
      /trusted transition proof does not rebuild \(transition runtime-code or schema plane differs/,
    );
    // Delivered-config tie: proof and request agree on a foreign target
    // that is not the configuration delivered on disk.
    const configForeignModel = withProfileModel(configB, 'fixture-model-foreign');
    deniedSuccessor(
      successorRequest({
        config: configForeignModel,
        sourceTransition: historicalTransitionProof({
          root: f.root,
          workId: f.identity.work_id,
          workspaceId: f.store.workspaceId,
          projectIds: f.identity.project_ids,
          repositoryId: work0.binding.repository_id,
          bundle: f.config.runtime.bundle,
          integrationsDigest: canonicalJsonDigest(f.config.integrations),
          baselineConfigDigest: work0.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(configForeignModel),
          baselineYaml: readFileSync(path.join(f.root, 'baseline.yaml'), 'utf8'),
        }),
      }),
      /trusted transition proof does not rebuild \(transition target differs from the delivered configuration on disk\)/,
    );
    // A verifier returning a foreign authorization is denied by the Host
    // comparison before any CAS write.
    const rowsBeforeStub = agentHostRowSnapshot(f.database);

    const stubStore = new HostStateStore(
      f.database,
      f.store.workspaceId,
      undefined,
      undefined,
      undefined,
      undefined,
      f.root,
      undefined,
      undefined,
      undefined,
      false,
      {
        principal: 'vida-agent-historical-corrective-successor',
        verify: () => ({
          schema: 'HistoricalCorrectiveSuccessorAuthorization/v1' as const,
          request_digest: digestOf('stub-request'),
          principal: 'vida-agent-historical-corrective-successor',
          transition_digest: proof.transition_digest,
        }),
      },
    );

    expect(() => stubStore.commitHistoricalCorrectiveSuccessor(successorRequest())).toThrow(
      /trusted transition authorization differs/,
    );
    expect(agentHostRowSnapshot(f.database)).toEqual(rowsBeforeStub);
    // Held maintenance fence in the Host retained fence record blocks the transaction.
    const heldRequest = successorRequest();
    setHostFence(f.database, f.store.workspaceId, {
      ...proof.transition.fence,
      status: 'held',
    });
    deniedSuccessor(heldRequest, /working access blocked by maintenance fence/);
    setHostFence(f.database, f.store.workspaceId, proof.transition.fence);
    // Retained assignment-index profile instability in B.
    const configProfileSwap = mutableFixtureCopy(configB);

    const validateProfile = configProfileSwap.workflows[releasedWork.binding.workflow_id]!.stages.find(
      (stage) => stage.id === 'validate_focused',
    )!;

    validateProfile.assignments = validateProfile.assignments.map((assignment, index) =>
      index === 0 ? { ...assignment, profile: 'foreign-profile' } : assignment,
    );
    deniedSuccessor(successorRequest({ config: configProfileSwap }), /assignment-index profile differs/);
    // UNKNOWN Host assignment attempt blocks (any UNKNOWN).

    const workRow = querySqliteRow<{ payload: string; digest: string }>(
      f.database,
      "SELECT payload,digest FROM agent_host_state WHERE kind='work'",
      'work state row',
    );

    const tamperedWork = mutableWorkState(workRow.payload);
    tamperedWork.execution.assignment_attempts = tamperedWork.execution.assignment_attempts.map((attempt, index) =>
      index === 0 ? { ...attempt, status: 'started' as const, result: null, result_digest: null } : attempt,
    );
    f.database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(canonicalJson(tamperedWork), canonicalJsonDigest(tamperedWork));
    deniedSuccessor(successorRequest(), /unknown or unsettled Host/);
    f.database
      .query("UPDATE agent_host_state SET payload=?,digest=? WHERE kind='work'")
      .run(workRow.payload, workRow.digest);
    // Frozen bookkeeping UNKNOWN: a completed-wave item with a host
    // reservation but no observation remains an unverified issued effect.

    const journalRow2 = querySqliteRow<{ payload: string; digest: string }>(
      f.database,
      'SELECT payload,digest FROM agent_host_mastra_session_ledger WHERE work_id=? AND attempt=1',
      'session ledger journal row',
      f.identity.work_id,
    );

    const tamperedJournal2 = mutableSessionJournal(journalRow2.payload);

    const bookkeepingItem = tamperedJournal2.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.host_reservation !== undefined);

    if (!bookkeepingItem) throw new Error('Fixture bookkeeping item missing');
    bookkeepingItem.observation = null;
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(canonicalJson(tamperedJournal2), canonicalJsonDigest(tamperedJournal2), f.identity.work_id);
    deniedSuccessor(successorRequest(), /unfinished issued effects/);
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(journalRow2.payload, journalRow2.digest, f.identity.work_id);

    // Admitted: successor binding + lease reacquisition in one transaction.
    const request = successorRequest();
    const committed = f.store.commitHistoricalCorrectiveSuccessor(request);
    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;

    const original = querySqliteRow<{ payload: string; digest: string }>(
      f.database,
      "SELECT payload,digest FROM agent_host_state WHERE kind='work'",
      'successor work row',
    );

    const update = f.database.query(
      "UPDATE agent_host_state SET payload=?,digest=?,revision=? WHERE kind='work' AND digest=?",
    );

    for (const revision of [successorWork.revision, successorWork.revision + 1]) {
      const changed = {
        ...successorWork,
        revision,
        execution: { ...successorWork.execution, input_digest: canonicalJsonDigest('other input') },
      };

      const digest = canonicalJsonDigest(changed);

      try {
        expect(update.run(canonicalJson(changed), digest, revision, original.digest).changes).toBe(1);
        expect(() => f.store.readHostStateSnapshot(f.identity)).toThrow(
          'historical corrective successor binding history is not continuous',
        );
      } finally {
        expect(update.run(original.payload, original.digest, successorWork.revision, digest).changes).toBe(1);
      }

      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(committed.snapshot);
    }

    expect(successorWork.binding.config_digest).toBe(targetConfigDigest);
    expect(successorWork.binding.runtime_code_digest).toBe(releasedWork.binding.runtime_code_digest);
    expect(successorWork.binding.schema_digest).toBe(releasedWork.binding.schema_digest);
    expect(successorWork.binding.work_source_revision).toBe(releasedWork.binding.work_source_revision);
    expect(successorWork.binding.scope_id).toBe(releasedWork.binding.scope_id);
    expect(successorWork.binding.ac_ids).toEqual(releasedWork.binding.ac_ids);
    expect(successorWork.lifecycle.config_binding).toEqual({
      config_digest: targetConfigDigest,
      schema_digest: releasedWork.binding.schema_digest,
      runtime_code_digest: releasedWork.binding.runtime_code_digest,
    });
    expect(successorWork.lease?.thread_id).toBe('session');
    expect(successorWork.execution.status).toBe('active');
    expect(successorWork.lifecycle.assurance.correction_count).toBe(0);
    expect(successorWork.execution.assignment_attempts).toEqual(releasedWork.execution.assignment_attempts);
    const ledgerB = new MastraSessionLedger(f.database, f.store.workspaceId, configB, f.root, f.store);
    const successorJournal = ledgerB.resume(f.identity.work_id, 1);
    expect(successorJournal?.state).toEqual(released.journal!.state);
    expect(successorJournal?.version.revision).toBe(released.journal!.version.revision + 1);
    const receipt = f.store.readHistoricalCorrectiveSuccessor(f.identity, 1);
    expect(receipt?.prior_work.binding.config_digest).toBe(releasedWork.binding.config_digest);
    // Exact retry returns the retained result without another CAS write.
    const retried = f.store.commitHistoricalCorrectiveSuccessor(request);
    expect(retried.status).toBe('already_committed');
    expect(retried.snapshot.workVersion).toEqual(committed.snapshot.workVersion);

    // Prepare under B with B-bound prerequisite records, then authorize gen 1.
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
      journal: successorJournal!,
      preparationPath,
    });

    expect(prepared.work?.binding.config_digest).toBe(targetConfigDigest);
    expect(prepared.work?.lifecycle.phase).toBe('VERIFY');
    const newTicket = prepared.ledger?.tickets.find((entry) => entry.ticket_id === successorWork.lease!.ticket_id);

    if (!newTicket?.expires_at) throw new Error('Reacquired ticket expiry missing');

    const issued = () =>
      f.store.authorizeCorrectiveExecution({
        identity: f.identity,
        attempt: 1,
        expectedWork: prepared.workVersion!,
        expectedLedger: prepared.ledgerVersion!,
        expectedJournal: successorJournal!.version,
        stageIds: ['develop_task', 'validate_focused', 'test_task'],
        userInstructionRef: 'fixture:a2-historical-correction',
        config: configB,
      });
    // Post-commit race: lease expiry between successor and authorize leaves the
    // successor-bound Work fenced, with no generation consumed.

    setSystemTime(new Date(Date.parse(newTicket.expires_at) + 1000));
    expect(issued).toThrow(/corrective lease is not live/);
    expect(f.store.readHostStateSnapshot(f.identity).work?.binding.config_digest).toBe(targetConfigDigest);
    expect(f.store.readHostStateSnapshot(f.identity).work?.lifecycle.assurance.correction_count).toBe(0);
    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    const execution = issued();
    expect(execution.correction_generation).toBe(1);

    const authority = record(
      JSON.parse(
        readFileSync(path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json'), 'utf8'),
      ),
    );

    expect(authority.config_digest).toBe(targetConfigDigest);
    expect(ledgerB.resume(f.identity.work_id, 1)?.state.corrective_execution).toEqual(execution);
  });
}
