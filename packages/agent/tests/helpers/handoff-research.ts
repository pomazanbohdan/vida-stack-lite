import { fixtureDrain } from './ledger-rollover-fixture.ts';
import { expect } from 'bun:test';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { type WorkIdentity } from '../../src/host-state.ts';
import { loadProjectContext } from '../../src/config/project-context.ts';
import { validateActivationUse } from '../../src/research-decision.ts';
import type { ObservedActivationUseWritePlan } from '../../src/research-decision.ts';
import { mastraLedgerStatus } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  sessionResources,
  mastraLedger,
  root,
  config,
  workspaceId,
  bridgeRequest,
  mastraObservation,
  mastraState,
  seedMastraLedger,
  requiredMastraSnapshot,
  mastraItemAt,
} from './handoff-fixture.ts';

const checkOptionalReceipts = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-optional-reads-'));
  const { database, instance, workId } = mastraLedger('missing-optional-receipts');
  const binding = instance.sessionProducerBinding();
  expect(binding).toMatchObject({
    database,
    host: instance.hostState,
    repositoryRoot: root,
    config,
    workspaceId,
  });
  const project = loadProjectContext(root, config, config.repository.repository_id, config.projects[0]!.project_id);

  const identity: WorkIdentity = {
    repository_id: project.repository_id,
    project_ids: project.project_ids,
    integrations_digest: project.integrations_digest,
    work_id: workId,
  };

  expect(instance.readInitialSourceContinuationReceipt(identity, 1)).toBeNull();
  expect(() => instance.readInitialSourceContinuationReceipt(identity, 0)).toThrow(
    'initial-source receipt ProjectContext or attempt differs',
  );

  const actionId = 'a'.repeat(64);

  const request = bridgeRequest({
    actionId,
    workflowId: 'information_research_light',
    stageId: 'research_parallel',
    assignmentIndex: 0,
  });

  const observation = mastraObservation(request, '77777777-7777-4777-8777-777777777777', 'missing-ref');
  expect(instance.resume(workId, 1)).toBeNull();
  expect(instance.currentSnapshot(workId)).toBeNull();
  expect(() => instance.currentSnapshot('../foreign-work')).toThrow('session work ID is invalid');
  expect(instance.preparedReadOnlyReplacement(workId, 1, actionId)).toBeNull();
  expect(instance.replacementDispatch(workId, 1, actionId)).toBeNull();
  expect(instance.replacementNativeHandle(workId, 1, actionId)).toBeNull();
  expect(instance.synthesisCorrection(workId, 1, actionId)).toBeNull();
  expect(instance.retrieveReportedObservation(workId, 1, observation)).toBeNull();

  const tables = database
    .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type='table'")
    .all()
    .map((row) => row.name);

  expect(tables).not.toContain('agent_host_readonly_dispatch_repair');
  expect(tables).not.toContain('agent_host_readonly_dispatch_activation');
  expect(tables).not.toContain('agent_host_synthesis_observation_correction');
};

const checkResumeStatus = () => {
  const request = bridgeRequest({
    actionId: 'e'.repeat(64),
    workflowId: 'information_research_light',
    stageId: 'research_parallel',
    assignmentIndex: 0,
  });

  const issueId = '66666666-6666-4666-8666-666666666666';
  const open = mastraState('resume-status-work', [request]);
  expect(mastraLedgerStatus(open)).toBe('ready');
  expect(mastraLedgerStatus({ ...open, step_id: null })).toBe('blocked');
  expect(
    mastraLedgerStatus({
      ...open,
      items: [{ request, issue_id: issueId, observation: null }],
    }),
  ).toBe('issued_outcome_uncertain');

  const complete = mastraObservation(request, issueId, 'resume-status-invocation');
  expect(
    mastraLedgerStatus({
      ...open,
      items: [{ request, issue_id: issueId, observation: complete }],
    }),
  ).toBe('ready_to_resume');
  expect(
    mastraLedgerStatus({
      ...open,
      items: [{ request, issue_id: issueId, observation: { ...complete, status: 'reported_failed' } }],
    }),
  ).toBe('blocked');
};

const checkResearchExposure = async () => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-preparation-'));
  const { database, instance, workId } = mastraLedger('research-wave');

  const request = bridgeRequest({
    actionId: 'f'.repeat(64),
    workflowId: 'information_research_light',
    stageId: 'research_parallel',
    assignmentIndex: 0,
  });

  seedMastraLedger(database, mastraState(workId, [request]));
  const prepared = requiredMastraSnapshot(instance.resume(workId, 1));
  const issued = instance.issueWave(workId, 1, prepared.version);
  expect(issued.state.research_wave_exposure).toBe('preparing');
  expect(mastraItemAt(issued, 0).issue_id).toBeTruthy();
  expect(() => instance.markResearchWaveExposurePossible(workId, 1, issued.version)).toThrow(
    /every instruction activation to be committed/,
  );
  expect(() =>
    instance.report(
      workId,
      1,
      issued.version,
      mastraObservation(request, mastraItemAt(issued, 0).issue_id, 'premature-report'),
    ),
  ).toThrow(/report is premature/);
  expect(instance.resume(workId, 1)).toEqual(issued);

  const issueId = mastraItemAt(issued, 0).issue_id;

  if (issueId === null) throw new Error('issued research action has no issue identifier');
  const actionId = request.action_id;

  const binding = {
    work_id: workId,
    attempt: 1,
    run_id: request.run_id,
    action_id: actionId,
    issue_id: issueId,
    scope_id: 'scope-1',
    scope_digest: request.scope_digest,
    source_revision: 'revision-1',
    source_scope_digest: request.scope_digest,
    config_digest: request.config_digest,
    maintenance_generation: 0,
    lease_ticket_id: 'ticket-1',
    lease_thread_id: 'thread-1',
    lease_generation: 1,
  };

  const useBody = {
    schema: 'InstructionActivationUse/v1',
    use_id: 'research-recovery-use',
    work_item_id: workId,
    source_revision: binding.source_revision,
    scope_id: binding.scope_id,
    risk: 'low',
    phase: 'trace',
    lane: 'researcher',
    trigger: 'research_intent',
    required_instruction_ids: [],
    instruction_ids: ['fixture-instruction'],
    registry_digest: '1'.repeat(64),
    source_digests: [{ instruction_id: 'fixture-instruction', source_sha256: '2'.repeat(64) }],
    cache_status: 'hit',
    actor: 'fixture-agent',
    pointer: '.agent/work/research-recovery',
    timestamp: '2026-10-02T00:00:00.000Z',
  };

  const use = validateActivationUse({ ...useBody, digest: canonicalJsonDigest(useBody) });

  const planBody: Omit<ObservedActivationUseWritePlan, 'digest'> = {
    schema: 'ObservedActivationUseWritePlan/v1',
    binding,
    use_digest: use.digest,
    history_path: `research/activation/${workId}/instruction-activation-history.jsonl`,
    history_pre_sha256: null,
    history_sha256: '3'.repeat(64),
  };

  const reserve = (maintenanceGeneration: number) => {
    const body = { ...planBody, binding: { ...binding, maintenance_generation: maintenanceGeneration } };

    return instance.reserveResearchActivation(workId, 1, issued.version, actionId, use, {
      ...body,
      digest: canonicalJsonDigest(body),
    });
  };

  const beforeReservation = database.serialize();
  expect(() => reserve(binding.maintenance_generation + 1)).toThrow(/maintenance generation/);
  expect(database.serialize()).toEqual(beforeReservation);
  const reserved = reserve(binding.maintenance_generation);
  const expose = () => instance.markResearchWaveExposurePossible(workId, 1, reserved.version);
  const clearDrain = fixtureDrain(database, workspaceId);
  const stopped = database.serialize();
  expect(expose).toThrow(/admission stopped until rollover/);
  expect(database.serialize()).toEqual(stopped);
  expect(instance.resume(workId, 1)).toEqual(reserved);
  clearDrain();
  const exposed = expose();
  expect(exposed.state.research_wave_exposure).toBe('possible');
  expect(() => instance.beginLegacyResearchPreparationRecovery(workId, 1, exposed.version)).toThrow(/unmarked journal/);
  expect(() => instance.issueWave(workId, 1, exposed.version)).toThrow(/already issued/);
};

const checkLegacyWave = async (stageId: string) => {
  sessionResources.scratch = await mkdtemp(path.join(tmpdir(), 'mastra-legacy-recovery-'));
  const { database, instance, workId } = mastraLedger('legacy-recovery');

  const request = bridgeRequest({
    actionId: '9'.repeat(64),
    workflowId: 'information_research_light',
    stageId,
    assignmentIndex: 0,
  });

  const issueId = '66666666-6666-4666-8666-666666666666';
  seedMastraLedger(database, mastraState(workId, [request], [{ request, issue_id: issueId, observation: null }]));
  const legacy = requiredMastraSnapshot(instance.resume(workId, 1));
  const recovered = instance.beginLegacyResearchPreparationRecovery(workId, 1, legacy.version);
  expect(recovered.state.research_wave_exposure).toBe('preparing');
  expect(mastraItemAt(recovered, 0).issue_id).toBe(issueId);
  expect(mastraItemAt(recovered, 0).observation).toBeNull();
  expect(recovered.state.items).toEqual(legacy.state.items);
  expect(recovered.version.revision).toBe(legacy.version.revision + 1);
  expect(() => instance.beginLegacyResearchPreparationRecovery(workId, 1, recovered.version)).toThrow(
    /unmarked journal/,
  );
  expect(instance.resume(workId, 1)).toEqual(recovered);
};

export { checkOptionalReceipts, checkResumeStatus, checkResearchExposure, checkLegacyWave };
