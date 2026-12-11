import { Database } from 'bun:sqlite';
import { expect, setSystemTime, test } from 'bun:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { run } from '../../bin/run.ts';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import type { AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { HostStateStore, type WorkState } from '../../src/host-state.ts';
import {
  buildSessionBridgeRequest,
  parseSessionBridgeRunState,
} from '../../src/orchestration/mastra-session-bridge-contract.ts';
import {
  MastraSessionLedger,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.ts';
import {
  prepareLifecycleForCorrection,
  readCorrectivePacketJournals,
} from '../../src/orchestration/final-assurance.ts';
import { createSessionActionProjector } from '../../src/orchestration/session-handoff.ts';
import { readSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import {
  suspendTerminalOwnerWork,
  type TerminalOwnerSuspensionInput,
} from '../../src/orchestration/suspend-local-work.ts';
import type { DeliveredContinuationProof } from '../../src/orchestration/delivered-work-continuation.ts';
import type { MastraLedgerItem } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  createFailedFinalCorrectionFixture,
  writeFailedFinalPreparationInputs,
} from '../helpers/failed-final-correction-fixture.ts';
import {
  historicalFixture,
  registerRuntimeConfigFixtureCleanup,
  withDatabase,
  type MutableFixture,
} from '../helpers/runtime-config-rebind-fixture.ts';

registerRuntimeConfigFixtureCleanup();
const json = (value: unknown) => JSON.stringify(value, null, 2) + '\n';
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const digestOf = (value: string) => createHash('sha256').update(value).digest('hex');

function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new Error('Expected a fixture result object');
  return value as Record<string, unknown>;
}

function withProfileModel(config: AgentRuntimeConfig, model: string): AgentRuntimeConfig {
  const clone = JSON.parse(JSON.stringify(config)) as MutableFixture<AgentRuntimeConfig>;
  const profiles = Object.values(clone.agents.profiles) as { model: string }[];
  const profile = profiles[0];
  if (!profile) throw new Error('Fixture config has no agent profile');
  profile.model = model;
  return clone;
}

/** Fabricate a closed-config transition proof backed by retained files in the fixture root. */
function historicalTransitionProof(input: {
  readonly root: string;
  readonly workId: string;
  readonly workspaceId: string;
  readonly projectIds: readonly string[];
  readonly baselineConfigDigest: string;
  readonly targetConfigDigest: string;
  readonly operationId?: string;
}): DeliveredContinuationProof {
  const operationId = input.operationId ?? 'historical-transition-' + randomUUID(),
    directory = `.agent/work/${input.workId}`,
    operationPath = `${directory}/historical-transition-operation.json`,
    receiptPath = `${directory}/historical-transition-receipt.json`,
    operationBytes = Buffer.from(json({ schema: 'FixtureTransitionOperation/v1', operation_id: operationId })),
    receiptBytes = Buffer.from(json({ schema: 'FixtureTransitionReceipt/v1', operation_id: operationId }));
  mkdirSync(path.join(input.root, directory), { recursive: true });
  writeFileSync(path.join(input.root, operationPath), operationBytes);
  writeFileSync(path.join(input.root, receiptPath), receiptBytes);
  const transition = {
    schema: 'RuntimeConfigDeliveryTransition/v1' as const,
    operation_path: operationPath,
    operation_sha256: sha(operationBytes),
    operation_plan_digest: digestOf('operation-plan:' + operationId),
    request_id: operationId,
    request_digest: digestOf('request:' + operationId),
    report_digest: digestOf('report:' + operationId),
    source_snapshot_digest: digestOf('source:' + operationId),
    target_config_digest: input.targetConfigDigest,
    target_yaml_sha256: digestOf('yaml:' + operationId),
    receipt_path: receiptPath,
    receipt_sha256: sha(receiptBytes),
    fence: {
      schema: 'MaintenanceFence/v1' as const,
      workspace_id: input.workspaceId,
      revision: 1,
      generation: 1,
      status: 'released' as const,
      binding: {
        schema: 'MaintenanceFenceBinding/v1' as const,
        project_ids: [...input.projectIds],
        operation_id: operationId,
        manifest_digest: digestOf('manifest:' + operationId),
        request_digest: digestOf('fence-request:' + operationId),
        bindings_digest: digestOf('bindings:' + operationId),
        closure_digest: digestOf('closure:' + operationId),
        bundle_digest: digestOf('bundle:' + operationId),
      },
      token_digest: digestOf('token:' + operationId),
    },
    native_self_attestation_digest: digestOf('attestation:' + operationId),
    runtime_accepted: false as const,
  };
  return {
    status: 'closed_config_transition_proven',
    operation_id: operationId,
    baseline_config_digest: input.baselineConfigDigest,
    transition,
    transition_digest: canonicalJsonDigest(transition),
    caller_owner_cas_required: true,
    runtime_accepted: false,
    writes_host_state: false,
  };
}

function rawRows(database: Database) {
  return {
    host: database.query('SELECT * FROM agent_host_state ORDER BY kind,id').all(),
    journal: database.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY work_id,attempt').all(),
  };
}

test('A2 S-D tester generation-0: successor, reacquisition, prepare and authorize under B', async () => {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;
  let clockHeld = false;
  try {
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
        baselineConfigDigest: work0.binding.config_digest,
        targetConfigDigest,
      }),
      successorRequest = (overrides: Record<string, unknown> = {}) => {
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
    const beforeLive = rawRows(f.database);
    expect(() => f.store.commitHistoricalCorrectiveSuccessor(successorRequest() as never)).toThrow(
      /still holds a live lease/,
    );
    expect(rawRows(f.database)).toEqual(beforeLive);

    // Supported A-side entry release (existing owner): ordinary failed-tester disposal.
    const ticket = initial.host.ledger.tickets.find((entry) => entry.ticket_id === work0.lease!.ticket_id);
    if (!ticket?.expires_at) throw new Error('Fixture ticket expiry missing');
    writeFileSync(path.join(f.root, 'baseline.yaml'), readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')));
    const requestPath = path.join(f.root, 'terminal-release.json');
    writeFileSync(
      requestPath,
      json({
        schema: 'TerminalOwnerReleaseRequest/v1',
        kind: 'ordinary_completed_writer_failed_test',
        identity: f.identity,
        attempt: 1,
        userRequestPointer: 'fixture:a2-ordinary-terminal-release',
        requestIntent: 'next_work',
      }),
    );
    const releaseArgs = (mode: string) => [
      '--release-terminal-owner',
      'true',
      '--mode',
      mode,
      '--project-root',
      f.root,
      '--native-session-handle',
      'session',
      '--baseline-config',
      'baseline.yaml',
      '--request',
      'terminal-release.json',
    ];
    setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));
    clockHeld = true;
    const inspected = record(await run(releaseArgs('inspect')));
    expect(inspected.status).toBe('terminal_owner_release_inspected');
    writeFileSync(requestPath, json(inspected.request));
    expect(record(await run(releaseArgs('apply'))).status).toBe('terminal_owner_released');
    const released = f.store.readWorkSessionSnapshot(f.identity, 1);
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
    const initialization = JSON.parse(readFileSync(initializationPath, 'utf8')) as { config_digest: string };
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
    const rowsBeforeCliDeny = rawRows(f.database);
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
    expect(rawRows(f.database)).toEqual(rowsBeforeCliDeny);

    const deniedSuccessor = (request: unknown, pattern: RegExp) => {
      const before = rawRows(f.database);
      expect(() => f.store.commitHistoricalCorrectiveSuccessor(request as never)).toThrow(pattern);
      expect(rawRows(f.database)).toEqual(before);
    };
    // Unproven baseline.
    deniedSuccessor(
      successorRequest({
        sourceTransition: { ...proof, baseline_config_digest: digestOf('foreign-baseline') },
      }),
      /baseline differs/,
    );
    // Foreign retained operation record (bytes tampered after proof issuance).
    const operationPath = path.join(f.root, '.agent/work', f.identity.work_id, 'historical-transition-operation.json');
    const operationBytes = readFileSync(operationPath);
    writeFileSync(operationPath, Buffer.concat([operationBytes, Buffer.from(' ')]));
    deniedSuccessor(successorRequest(), /operation record differs/);
    writeFileSync(operationPath, operationBytes);
    // Changed repository identity plane in B.
    const configForeignRepo = JSON.parse(JSON.stringify(configB)) as MutableFixture<AgentRuntimeConfig>;
    configForeignRepo.repository.repository_id += '-foreign';
    deniedSuccessor(successorRequest({ config: configForeignRepo }), /changed repository identity/);
    // Failed stage absent in B.
    const configNoTester = JSON.parse(JSON.stringify(configB)) as MutableFixture<AgentRuntimeConfig>;
    const workflowNT = configNoTester.workflows[releasedWork.binding.workflow_id]!;
    workflowNT.stages = workflowNT.stages.filter((stage) => stage.id !== 'test_task');
    deniedSuccessor(successorRequest({ config: configNoTester }), /focused verdict/);
    // Completed original writer missing for a new B-closure develop writer.
    const configExtraWriter = JSON.parse(JSON.stringify(configB)) as MutableFixture<AgentRuntimeConfig>;
    const workflowEW = configExtraWriter.workflows[releasedWork.binding.workflow_id]!;
    const developClone = structuredClone(
      workflowEW.stages.find((stage) => stage.id === 'develop_task')!,
    ) as MutableFixture<(typeof workflowEW.stages)[number]>;
    developClone.id = 'develop_extra';
    workflowEW.stages = [...workflowEW.stages, developClone];
    const validateStage = workflowEW.stages.find((stage) => stage.id === 'validate_focused')!;
    validateStage.required_after = [...new Set([...validateStage.required_after, 'develop_extra'])];
    deniedSuccessor(successorRequest({ config: configExtraWriter }), /completed original writer/);
    // Assignment-index role instability in B.
    const configRoleSwap = JSON.parse(JSON.stringify(configB)) as MutableFixture<AgentRuntimeConfig>;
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
    const journalRow = f.database
      .query('SELECT payload,digest,revision FROM agent_host_mastra_session_ledger WHERE work_id=? AND attempt=1')
      .get(f.identity.work_id) as { payload: string; digest: string; revision: number };
    const tamperedJournal = JSON.parse(journalRow.payload) as MutableFixture<MastraSessionLedgerState>;
    tamperedJournal.items = tamperedJournal.items.map((item) => ({ ...item, observation: null }));
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(canonicalJson(tamperedJournal), canonicalJsonDigest(tamperedJournal), f.identity.work_id);
    deniedSuccessor(successorRequest(), /unfinished issued effects/);
    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=? AND attempt=1')
      .run(journalRow.payload, journalRow.digest, f.identity.work_id);

    // Admitted: successor binding + lease reacquisition in one transaction.
    const request = successorRequest();
    const committed = f.store.commitHistoricalCorrectiveSuccessor(request as never);
    expect(committed.status).toBe('committed');
    const successorWork = committed.snapshot.work!;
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
    const retried = f.store.commitHistoricalCorrectiveSuccessor(request as never);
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
    const authority = JSON.parse(
      readFileSync(path.join(f.root, '.agent/work', f.identity.work_id, 'correction-1-authorization.json'), 'utf8'),
    ) as { config_digest: string };
    expect(authority.config_digest).toBe(targetConfigDigest);
    expect(ledgerB.resume(f.identity.work_id, 1)?.state.corrective_execution).toEqual(execution);
    completed = true;
  } finally {
    if (clockHeld) setSystemTime();
    f.close(completed);
  }
}, 180_000);

/** Cooperative settled corrective image (gen-1) on the seeded historical fixture. */
function correctiveSettledFixture(mode: 'write' | 'readonly' | 'inert') {
  const subject = historicalFixture('settled_writer_failed_validators'),
    { f, state, request: oldRequest } = subject;
  f.put('agent-runtime.config.v1.yaml', f.oldYaml);
  // Seeded contract digests are canonicalJsonDigest('fixture-binding'); the
  // exact canonical bytes satisfy prepare's scope/acceptance contract reads.
  f.put('.agent/scope.json', canonicalJson('fixture-binding'));
  f.put('.agent/acceptance.json', canonicalJson('fixture-binding'));
  const config = loadRuntimeConfig(f.root),
    identity = oldRequest.identity;
  const current = withDatabase(f, (database) =>
    new HostStateStore(database, f.workspace).readWorkSessionSnapshot(identity, 1),
  );
  const work = current.host.work;
  const originalSource = state.completed.flatMap((wave) => wave.items).find((item) => item.host_reservation);
  if (!work?.execution.run_id || !current.journal || !originalSource?.host_reservation || !originalSource.observation)
    throw new Error('Fixture completed Source result is missing');
  const stageIds =
    mode === 'readonly' ? ['validate_focused', 'test_task'] : ['develop_task', 'validate_focused', 'test_task'];
  const engineId = randomUUID(),
    authorizationPath = '.agent/work/' + identity.work_id + '/correction-1-authorization.json';
  const authority = {
    schema: 'CorrectiveAssignmentAuthorization/v1',
    work_id: identity.work_id,
    attempt: 1,
    run_id: work.execution.run_id,
    base_run_id: work.execution.run_id,
    engine_run_id: engineId,
    correction_generation: 1,
    source_revision: work.binding.work_source_revision,
    scope_id: work.binding.scope_id,
    config_digest: runtimeConfigDigest(config),
    implementation_fingerprint: state.source_scope?.digest,
    ac_ids: work.binding.ac_ids,
    allowed_paths: work.lifecycle.scope.allowed_paths,
    stage_ids: stageIds,
    predecessor_attempt_ids: work.execution.assignment_attempts.map((attempt) => attempt.attempt_id),
    failed_action_ids: state.items.map((item) => item.request.action_id),
    user_instruction_ref: 'fixture:cooperative-authority',
    issued_at: new Date().toISOString(),
    work_version: current.host.workVersion,
    ledger_version: current.host.ledgerVersion,
    journal_version: current.journal.version,
  };
  const authorityBytes = Buffer.from(json(authority));
  f.put(authorizationPath, authorityBytes);
  const execution = {
    schema: 'CorrectiveExecution/v1' as const,
    base_run_id: work.execution.run_id,
    engine_run_id: engineId,
    correction_generation: 1,
    stage_ids: stageIds,
    authorization: {
      schema: 'CorrectiveAssignmentAuthorization/v1' as const,
      path: authorizationPath,
      sha256: sha(authorityBytes),
    },
  };
  const context = { work_id: identity.work_id, attempt: 1, scope_digest: work.binding.work_source_revision };
  const selection = {
    team: work.binding.team_id,
    kind: 'task' as const,
    intent: 'task_execution' as const,
    project: identity.project_ids[0]!,
    risk_flags: [],
    labels: [],
  };
  let prior = parseSessionBridgeRunState({
    ...context,
    workflow_id: work.binding.workflow_id,
    config_digest: runtimeConfigDigest(config),
    selection,
    observations: [],
  });
  const engineContext: Record<string, unknown> = { input: prior },
    completed: Array<MastraSessionLedgerState['completed'][number]> = [];
  const projector = createSessionActionProjector(config, selection, work.binding.workflow_id, work.lifecycle.risk);
  const waves = projector.executableWaveIndices(stageIds);
  let failedItems: MastraLedgerItem[] = [],
    sourceObservation = originalSource.observation;
  if (mode !== 'inert') {
    for (const wave of waves) {
      const items = projector.actionsForWave(context, wave, [], execution).map((action) => {
        const request = buildSessionBridgeRequest({
          runId: engineId,
          workflowId: work.binding.workflow_id,
          configDigest: runtimeConfigDigest(config),
          context,
          waveIndex: wave,
          action,
          configuredContext: null,
          priorResults: prior.observations,
          correctiveExecution: execution,
        });
        const issue_id = randomUUID(),
          failed = action.stage_kind === 'test';
        const body =
          action.stage_kind === 'validate'
            ? {
                schema: 'VidaValidatorVerdict/v1',
                verdict: 'pass',
                findings: [],
                evidence_refs: ['local://fixture/code'],
              }
            : { schema: 'VidaTesterVerdict/v1', status: 'fail', evidence_refs: ['local://fixture/test'] };
        const summary = action.stage_kind === 'develop' ? originalSource.observation!.summary : json(body);
        const { host_attempt_id, changed_paths, ...readonlyObservation } = originalSource.observation!;
        const observation = {
          ...readonlyObservation,
          action_id: request.action_id,
          issue_id,
          status: failed ? ('reported_failed' as const) : ('reported_complete' as const),
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs:
            action.stage_kind === 'develop' ? originalSource.observation!.evidence_refs : body.evidence_refs,
          ...(action.stage_kind === 'develop' ? { host_attempt_id, changed_paths } : {}),
        };
        if (action.stage_kind === 'develop') sourceObservation = observation;
        return {
          request,
          issue_id,
          observation,
          ...(action.stage_kind === 'develop' ? { host_reservation: originalSource.host_reservation } : {}),
        };
      });
      const id = 'wave-' + wave;
      if (wave === waves.at(-1)) {
        failedItems = items;
        engineContext[id] = {
          status: 'suspended',
          payload: prior,
          suspendPayload: { requests: items.map((item) => item.request) },
        };
      } else {
        const output = {
          ...prior,
          observations: [
            ...prior.observations,
            ...items.flatMap((item) => (item.observation ? [item.observation] : [])),
          ],
        };
        engineContext[id] = {
          status: 'success',
          payload: prior,
          resumePayload: { observations: items.map((item) => item.observation) },
          output,
        };
        completed.push({ step_id: id, items });
        prior = output;
      }
    }
  }
  const executionApprovalPath = `.agent/work/${identity.work_id}/execution-approval.json`,
    executionApprovalBytes = Buffer.from(
      json({ schema: 'FixtureExecutionApproval/v1', work_id: identity.work_id, decision: 'approved' }),
    );
  f.put(executionApprovalPath, executionApprovalBytes);
  const recoveryPath = `.agent/work/${identity.work_id}/correction-1-recovery.json`,
    recovery = {
      schema: 'CorrectiveExecutionRecovery/v1',
      work_id: identity.work_id,
      attempt: 1,
      generation: 1,
      original_work: work,
      original_journal: { version: current.journal.version, state: current.journal!.state },
    },
    recoveryBytes = Buffer.from(json(recovery));
  f.put(recoveryPath, recoveryBytes);
  const nextWork: WorkState = {
    ...work,
    revision: work.revision + 1,
    execution: {
      ...work.execution,
      assignment_attempts: work.execution.assignment_attempts.map((attempt) =>
        attempt.attempt_id === sourceObservation.host_attempt_id
          ? { ...attempt, result: sourceObservation, result_digest: canonicalJsonDigest(sourceObservation) }
          : attempt,
      ),
    },
    lifecycle: {
      ...work.lifecycle,
      revision: work.lifecycle.revision + 1,
      assurance: { ...work.lifecycle.assurance, correction_count: 1 },
      references: [
        ...work.lifecycle.references,
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'execution_approval',
          artifact_schema: 'FixtureExecutionApproval/v1',
          record_id: 'execution-approval-1',
          path: executionApprovalPath,
          sha256: sha(executionApprovalBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'approved',
          disposition: 'current',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'correction_authorization',
          artifact_schema: authority.schema,
          record_id: 'cooperative-correction-1',
          path: authorizationPath,
          sha256: sha(authorityBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'approved',
          // Mirrors the real gen-1 authorize transition, which retires its
          // own correction_authorization reference on VERIFY→EXECUTE.
          disposition: 'retired',
        },
        {
          schema: 'LifecycleArtifactReference/v1',
          kind: 'recovery',
          artifact_schema: 'CorrectiveExecutionRecovery/v1',
          record_id: 'recovery-1',
          path: recoveryPath,
          sha256: sha(recoveryBytes),
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision: 'fail',
          disposition: 'current',
        },
      ],
    },
  };
  const step = mode === 'inert' ? null : 'wave-' + waves.at(-1);
  const journal: MastraSessionLedgerState = {
    ...state,
    run_id: engineId,
    corrective_execution: execution,
    step_id: step,
    items: failedItems,
    completed,
  };
  withDatabase(f, (database) => {
    database
      .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE kind='work'")
      .run(nextWork.revision, json(nextWork), canonicalJsonDigest(nextWork));
    database
      .query('UPDATE agent_host_mastra_session_ledger SET revision=revision+1,payload=?,digest=?')
      .run(json(journal), canonicalJsonDigest(journal));
  });
  if (mode !== 'inert') {
    const native = new Database(path.join(f.root, '.agent/work/mastra-workflows.v1.sqlite'), { strict: true });
    try {
      native.query('INSERT INTO mastra_workflow_snapshot VALUES(?,?,jsonb(?))').run(
        work.binding.workflow_id,
        engineId,
        json({
          runId: engineId,
          status: 'suspended',
          context: engineContext,
          suspendedPaths: step ? { [step]: [waves.length - 1] } : {},
        }),
      );
    } finally {
      native.close();
    }
  }
  return { f, identity, config, selection, context, execution, recoveryPath };
}

test('A2 S-D2-write settled gen-1: lineage join at journal read, prepare and archive comparator', async () => {
  const subject = correctiveSettledFixture('write');
  const { f } = subject;
  const database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });
  try {
    const store = new HostStateStore(database, f.workspace, undefined, undefined, undefined, undefined, f.root);
    const before = store.readWorkSessionSnapshot(subject.identity, 1);
    const workBefore = before.host.work!,
      lease = workBefore.lease!,
      claim = before.host.ledger!.claims.find((item) => item.ticket_id === lease.ticket_id)!;
    const engineSnapshot = readSessionEngineSnapshot({
      repositoryRoot: f.root,
      config: subject.config,
      selection: subject.selection,
      context: subject.context,
      workflowId: workBefore.binding.workflow_id,
      runId: subject.execution.engine_run_id,
      correctiveExecution: subject.execution,
      lifecycleRisk: workBefore.lifecycle.risk,
    });
    if (!engineSnapshot) throw new Error('Corrective engine is missing');
    const input: TerminalOwnerSuspensionInput = {
      store,
      identity: subject.identity,
      config: subject.config,
      kind: 'corrective_source_frontier',
      engineSnapshot,
      journal: { state: before.journal!.state, version: before.journal!.version, resume_status: 'ready_to_resume' },
      expectedWork: before.host.workVersion!,
      expectedLedger: before.host.ledgerVersion!,
      expectedMaintenanceGeneration: before.host.maintenanceGeneration!,
      nativeSessionHandle: 'fixture-thread',
      userRequestPointer: 'fixture:a2-corrective-release',
      requestIntent: 'next_work',
      ownerTicketId: lease.ticket_id,
      ownerClaimId: claim.claim_id,
      ownerGeneration: lease.generation,
      documentationContext: {
        repository_root: f.root,
        repository_id: subject.identity.repository_id,
        project_id: subject.identity.project_ids[0]!,
        work_id: subject.identity.work_id,
      },
    };
    suspendTerminalOwnerWork(
      input,
      canonicalJsonDigest({ fixture: 'a2-corrective-disposal', work: subject.identity.work_id }),
    );
    const released = store.readWorkSessionSnapshot(subject.identity, 1);
    expect(released.host.work?.lease).toBeNull();
    expect(released.host.work?.lifecycle.assurance.correction_count).toBe(1);

    // Deliver B into the fixture root (as the proven transition did), then
    // load it: the session ledger's fresh-config guard binds reads to B.
    f.put('agent-runtime.config.v1.yaml', f.target);
    const configB = loadRuntimeConfig(f.root),
      targetConfigDigest = runtimeConfigDigest(configB),
      proof = historicalTransitionProof({
        root: f.root,
        workId: subject.identity.work_id,
        workspaceId: store.workspaceId,
        projectIds: subject.identity.project_ids,
        baselineConfigDigest: released.host.work!.binding.config_digest,
        targetConfigDigest,
      });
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
      targetRuntimeCodeDigest: released.host.work!.binding.runtime_code_digest,
      targetSchemaDigest: released.host.work!.binding.schema_digest,
      sourceTransition: proof,
    });
    expect(committed.status).toBe('committed');
    expect(committed.snapshot.work?.binding.config_digest).toBe(targetConfigDigest);
    expect(committed.snapshot.work?.lifecycle.assurance.correction_count).toBe(1);

    // Site 1: the journal-read assert (the exact call MastraSessionLedger.#read
    // makes for every corrective journal read) passes only via the
    // authority-lineage join. The cooperative gen-1 journal items are not
    // ledger-#read-clean, so the Host assert is exercised directly here;
    // ledger resume is asserted below on the real gen-2 journal.
    const ledgerB = new MastraSessionLedger(database, f.workspace, configB, f.root, store);
    expect(() => store.assertCorrectiveExecutionForWork(subject.identity.work_id, 1, subject.execution)).not.toThrow();
    expect(() =>
      store.assertCorrectiveExecutionForWork(subject.identity.work_id, 1, {
        ...subject.execution,
        correction_generation: 99,
      }),
    ).toThrow();
    const resumed = {
      version: journalSnap.version,
      state: journalSnap.state,
      resume_status: 'blocked' as const,
    };
    expect(resumed.state.corrective_execution?.correction_generation).toBe(1);
    expect(resumed.state).toEqual(journalSnap.state);

    const receipt = store.readHistoricalCorrectiveSuccessor(subject.identity, 1)!;
    const lineage = { priorBinding: receipt.prior_work.binding, successorBinding: receipt.successor_binding };
    const successorWork = store.readHostStateSnapshot(subject.identity).work!;
    // Site 2 + archive comparator (site 3): packet journals verify through lineage…
    const packets = readCorrectivePacketJournals(f.root, successorWork, resumed!, undefined, undefined, lineage);
    expect(packets.predecessor.run_id).toBe(subject.execution.base_run_id);
    // …and deny with a foreign lineage or a foreign archived binding.
    expect(() =>
      readCorrectivePacketJournals(f.root, successorWork, resumed!, undefined, undefined, {
        priorBinding: { ...lineage.priorBinding, config_digest: digestOf('foreign-a') },
        successorBinding: lineage.successorBinding,
      }),
    ).toThrow(/corrective authority contract differs/);
    const recoveryAbs = path.join(f.root, subject.recoveryPath),
      recoveryBytes = readFileSync(recoveryAbs);
    const tamperedRecovery = JSON.parse(recoveryBytes.toString('utf8')) as {
      original_work: WorkState;
    };
    tamperedRecovery.original_work.binding.config_digest = digestOf('foreign-archive');
    const tamperedBytes = Buffer.from(json(tamperedRecovery));
    writeFileSync(recoveryAbs, tamperedBytes);
    const tamperedWork: WorkState = {
      ...successorWork,
      lifecycle: {
        ...successorWork.lifecycle,
        references: successorWork.lifecycle.references.map((ref) =>
          ref.kind === 'recovery' && ref.record_id === 'recovery-1' ? { ...ref, sha256: sha(tamperedBytes) } : ref,
        ),
      },
    };
    expect(() => readCorrectivePacketJournals(f.root, tamperedWork, resumed!, undefined, undefined, lineage)).toThrow(
      /corrective recovery work or Journal binding differs/,
    );
    writeFileSync(recoveryAbs, recoveryBytes);

    // Prepare under B (lineage at prepare), then authorize generation 2.
    const { preparationPath } = await writeFailedFinalPreparationInputs({
      root: f.root,
      work: successorWork,
      attempt: 1,
    });
    const journalB = { ...resumed, version: store.readWorkSessionJournal(subject.identity)!.version };
    const prepared = prepareLifecycleForCorrection({
      root: f.root,
      config: configB,
      store,
      identity: subject.identity,
      journal: journalB,
      preparationPath,
    });
    expect(prepared.work?.lifecycle.phase).toBe('VERIFY');
    const recovery1Before = readFileSync(recoveryAbs);
    const second = store.authorizeCorrectiveExecution({
      identity: subject.identity,
      attempt: 1,
      expectedWork: prepared.workVersion!,
      expectedLedger: prepared.ledgerVersion!,
      expectedJournal: journalB.version,
      stageIds: ['develop_task', 'validate_focused', 'test_task'],
      userInstructionRef: 'fixture:a2-second-correction',
      config: configB,
    });
    expect(second.correction_generation).toBe(2);
    const authority2 = JSON.parse(
      readFileSync(
        path.join(f.root, '.agent/work', subject.identity.work_id, 'correction-2-authorization.json'),
        'utf8',
      ),
    ) as { config_digest: string };
    expect(authority2.config_digest).toBe(targetConfigDigest);
    expect(readFileSync(recoveryAbs)).toEqual(recovery1Before);
    expect(ledgerB.resume(subject.identity.work_id, 1)?.state.corrective_execution).toEqual(second);
  } finally {
    database.close();
  }
}, 180_000);

test('A2 probe: entry-denied shapes deny at the successor transaction without CAS write', () => {
  const cases = [
    {
      name: 'S-E-empty (nothing issued)',
      build: () => correctiveSettledFixture('inert'),
      pattern: /generation authorized under A/,
      handle: 'fixture-thread',
    },
    {
      name: 'S-D2-readonly settled gen-1',
      build: () => correctiveSettledFixture('readonly'),
      pattern: /no supported release route/,
      handle: 'fixture-thread',
    },
  ] as const;
  for (const entry of cases) {
    const subject = entry.build(),
      { f } = subject,
      database = new Database(path.join(f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });
    try {
      const store = new HostStateStore(database, f.workspace, undefined, undefined, undefined, undefined, f.root),
        snap = store.readHostStateSnapshot(subject.identity),
        journal = store.readWorkSessionJournal(subject.identity)!,
        configB = withProfileModel(subject.config, 'fixture-model-b');
      const before = rawRows(database);
      expect(() =>
        store.commitHistoricalCorrectiveSuccessor({
          identity: subject.identity,
          attempt: 1,
          expectedWork: snap.workVersion!,
          expectedLedger: snap.ledgerVersion!,
          expectedJournal: journal.version,
          expectedMaintenanceGeneration: snap.maintenanceGeneration!,
          nativeSessionHandle: entry.handle,
          config: configB,
          targetRuntimeCodeDigest: snap.work!.binding.runtime_code_digest,
          targetSchemaDigest: snap.work!.binding.schema_digest,
          sourceTransition: historicalTransitionProof({
            root: f.root,
            workId: subject.identity.work_id,
            workspaceId: store.workspaceId,
            projectIds: subject.identity.project_ids,
            baselineConfigDigest: snap.work!.binding.config_digest,
            targetConfigDigest: runtimeConfigDigest(configB),
          }),
        }),
      ).toThrow(entry.pattern);
      expect(rawRows(database)).toEqual(before);
    } finally {
      database.close();
    }
  }
  // Validator-FAIL generation-0 (seeded base journal, no failed tester frontier).
  const subject = historicalFixture('settled_writer_failed_validators');
  subject.f.put('agent-runtime.config.v1.yaml', subject.f.oldYaml);
  const configA = loadRuntimeConfig(subject.f.root),
    database = new Database(path.join(subject.f.root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });
  try {
    const store = new HostStateStore(
        database,
        subject.f.workspace,
        undefined,
        undefined,
        undefined,
        undefined,
        subject.f.root,
      ),
      snap = store.readHostStateSnapshot(subject.request.identity),
      journal = store.readWorkSessionJournal(subject.request.identity)!,
      configB = withProfileModel(configA, 'fixture-model-b');
    const before = rawRows(database);
    expect(() =>
      store.commitHistoricalCorrectiveSuccessor({
        identity: subject.request.identity,
        attempt: 1,
        expectedWork: snap.workVersion!,
        expectedLedger: snap.ledgerVersion!,
        expectedJournal: journal.version,
        expectedMaintenanceGeneration: snap.maintenanceGeneration!,
        nativeSessionHandle: 'fixture-thread',
        config: configB,
        targetRuntimeCodeDigest: snap.work!.binding.runtime_code_digest,
        targetSchemaDigest: snap.work!.binding.schema_digest,
        sourceTransition: historicalTransitionProof({
          root: subject.f.root,
          workId: subject.request.identity.work_id,
          workspaceId: store.workspaceId,
          projectIds: subject.request.identity.project_ids,
          baselineConfigDigest: snap.work!.binding.config_digest,
          targetConfigDigest: runtimeConfigDigest(configB),
        }),
      }),
    ).toThrow(/no supported release route/);
    expect(rawRows(database)).toEqual(before);
  } finally {
    database.close();
  }
}, 180_000);
