import { randomUUID } from 'node:crypto';
import { expect, test, mock } from 'bun:test';
import { configuredTestContext } from './configured-context.ts';
import { callWithUntrustedArguments } from './helpers/untrusted-call.ts';
import { runtimeConfigDigest, type WorkItemSelection } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { canonicalJsonDigest as digest } from '../src/contracts/public-ingress.ts';
import type { AssignmentAttempt, WorkState } from '../src/host-state.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import * as boundary from '../src/orchestration/mastra-boundary.ts';
import type {
  MastraSessionLedgerState as State,
  MastraSessionLedgerSnapshot as Ledger,
} from '../src/orchestration/persistent-session-handoff.ts';
import type {
  SessionBridgeObservation as Observation,
  SessionBridgeRequest as Request,
} from '../src/orchestration/mastra-session-bridge.ts';
import { compileDevelopmentWorkflow } from '../src/orchestration/workflow-plan.ts';
import { sessionActionsForWave } from '../src/orchestration/session-handoff.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { issueObservedValidationReceipt as issue } from '../src/orchestration/observed-validation.ts';
import { parseObservedValidatorVerdict as parse } from '../src/orchestration/observed-verdicts.ts';
import { observedReceiptEvidenceReference as reference } from '../src/orchestration/observed-receipt-evidence.ts';
import { buildAdmittedImplementationResult as admit } from '../src/orchestration/admitted-implementation-result.ts';
import type { WorkflowSessionReservation } from '../src/runtime-kernel.ts';

const { repositoryRoot: root, config } = configuredTestContext();
const workId = 'observed-validator-test';
const owned = ['packages/agent/TESTING.md'];
const initial = snapshotDeclaredSources(requireSafeRepositoryAccess(root), owned);
const team = 'default-development';
const project = config.teams[team]?.allowed_projects[0];

if (!project) throw new Error('Configured development team has no allowed project.');

const workflowId = 'implementation_change';
const workItem = { kind: 'feature', intent: workflowId, project } as const;
const selection = { team, ...workItem, risk_flags: [], labels: [] } satisfies WorkItemSelection;
const context = { work_id: workId, attempt: 1, scope_digest: initial.digest };
const repositoryId = config.repository.repository_id;
const configDigest = runtimeConfigDigest(config);
const wrong = 'f'.repeat(64);

const packetInput = {
  packet_id: 'observed-validator-packet',
  work_item_id: workId,
  team_id: team,
  workflow_id: workflowId,
  work_item: { ...workItem, risk_flags: [], labels: [] },
  attempt: 1,
  risk_flags: [],
  objective: 'Verify the bounded candidate test contract.',
  acceptance: ['The candidate test contract remains readable.'],
  in_scope: owned,
  out_of_scope: [],
  owned_paths: owned,
  affected_symbols: [],
  skill_refs: [],
  documentation_refs: [],
  code_evidence_refs: [],
  research_artifact_refs: ['artifact://research/fixture/' + 'a'.repeat(64)],
  diagnostics: [],
  failed_approaches: [],
  prohibited_patterns: [],
  implementation_constraints: ['Read only the accepted path.'],
  security_constraints: [],
  expected_tests: ['Verify the bounded file hash.'],
  delivery_conditions: ['All validators pass.'],
  source_revision: initial.digest,
  lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
} satisfies boundary.DevelopmentTaskPacketInput;

const packet = boundary.buildDevelopmentTaskPacket(config, packetInput);

const resultInput = {
  result_id: 'observed-validator-implementation',
  packet_id: packet.packet_id,
  source_revision: packet.source_revision,
  implementation_fingerprint: initial.digest,
  changed_paths: [],
  test_refs: [],
};

const result = boundary.buildImplementationResult(packet, resultInput);
const workflow = compileDevelopmentWorkflow(config, team, workflowId, []);

function requestFor(kind: 'develop' | 'validate'): Request {
  const index = workflow.waves.findIndex((wave) =>
    wave.some(
      (stage) => stage.kind === kind && (kind === 'develop' || stage.produces.includes('ValidationReceipt/v1')),
    ),
  );

  if (index < 0) throw Error('Missing stage: ' + kind);
  const actions = sessionActionsForWave(config, selection, context, workflowId, index, []);
  const action = kind === 'develop' ? actions[0] : actions.find((item) => item.role === 'correctness-validator');

  if (!action) throw Error('Missing assignment: ' + kind);

  return {
    schema: 'VidaSessionRequest/v1',
    run_id: 'fixture-run',
    workflow_id: workflowId,
    wave_index: index,
    action_id: action.action_id,
    assignment_index: action.assignment_index,
    stage_id: action.stage_id,
    role: action.role,
    config_digest: configDigest,
    scope_digest: initial.digest,
    bindings_manifest_ref: 'b'.repeat(64),
  };
}

const request = requestFor('validate');
const evidenceRefs = ['packages/agent/TESTING.md#validator'];

const verdict = (status: 'pass' | 'fail', evidence_refs = evidenceRefs) =>
  JSON.stringify({ schema: 'VidaValidatorVerdict/v1', verdict: status, findings: [], evidence_refs });

const summary = verdict('pass');

const observation = {
  schema: 'VidaSessionObservation/v1',
  action_id: request.action_id,
  issue_id: randomUUID(),
  agent_id: 'native-validator',
  tool_call_ref: 'observed-test-ref',
  status: 'reported_complete',
  summary,
  output_digest: digest(summary),
  evidence_refs: evidenceRefs,
} satisfies Observation;

const authority: boundary.DeliveryEvidenceAuthority = {
  issueValidationReceipt: (input) => ({ schema: 'ValidationReceipt/v1', ...input }),
  issueTestReceipt: () => {
    throw Error('Unexpected test receipt');
  },
};

type Entry = State['completed'][number]['items'][number];

const item = { request, issue_id: observation.issue_id, observation };

function completed(entry: Entry): Ledger {
  const state: State = {
    schema: 'MastraSessionLedger/v1',
    workspace_id: 'observed-validator-workspace',
    work_id: workId,
    attempt: 1,
    run_id: request.run_id,
    source_scope: initial,
    step_id: null,
    items: [],
    completed: [{ step_id: 'wave-' + entry.request.wave_index, items: [entry] }],
  };

  return { version: { revision: 1, digest: digest(state) }, state, resume_status: 'complete' };
}

const journal = completed(item);

const evidence = { repositoryRoot: root, config, packet };
const input = { ...evidence, implementationResult: result, journal, actionId: request.action_id, authority };

const issueWith = (changes: Partial<Parameters<typeof issue>[0]>) => issue({ ...input, ...changes });

test('Validator verdicts bind only their own role, status and observed references', () => {
  const read = (change: Partial<Observation>) => parse({ ...observation, ...change }).verdict;
  const failed = verdict('fail');
  const foreign = JSON.stringify({ schema: 'VidaTesterVerdict/v1', status: 'pass', evidence_refs: evidenceRefs });
  expect(read({})).toBe('pass');
  expect(read({ status: 'reported_failed', summary: failed })).toBe('fail');
  expect(() => read({ summary: '{' })).toThrow('observed validation: validator summary is not structured JSON');
  expect(() => read({ summary: foreign })).toThrow(/VidaValidatorVerdict/);
  expect(() => read({ evidence_refs: ['changed'] })).toThrow(/evidence references differ/);
  expect(() => read({ summary: failed })).toThrow(/status differs/);
});

test('issues a role and final-fingerprint bound receipt from a matching observed validator', () => {
  for (const refs of [packet.skill_refs, packet.documentation_refs, packet.code_evidence_refs, result.test_refs])
    expect(refs).toEqual([]);
  const receipt = issue(input);
  const { action_id, run_id } = request;
  const { output_digest } = observation;
  expect(receipt.validator_role).toBe('correctness-validator');
  expect(receipt.packet_digest).toBe(packet.digest);
  expect(receipt.implementation_fingerprint).toBe(initial.digest);
  expect(receipt.evidence_refs).toEqual([`artifact://session-observation/${run_id}/${action_id}/${output_digest}`]);
  expect(observation.evidence_refs).toEqual(evidenceRefs);
  expect(() => reference(journal, action_id, wrong)).toThrow(/unique persisted observation/);
  expect(() => reference(journal, wrong, output_digest)).toThrow(/unique persisted observation/);
});

test('optional packet reference categories still reject malformed entries', () => {
  const check =
    (patch: Partial<Record<'skill_refs' | 'documentation_refs' | 'code_evidence_refs', (string | null)[]>>) => () =>
      callWithUntrustedArguments(boundary.buildDevelopmentTaskPacket, [config, { ...packetInput, ...patch }]);

  expect(check({ skill_refs: [''] })).toThrow(/packet skill references/);
  expect(check({ documentation_refs: ['same', 'same'] })).toThrow(/packet documentation references/);
  expect(check({ code_evidence_refs: [null] })).toThrow(/packet code evidence references/);
  const invalid = { ...resultInput, result_id: 'malformed-test-ref', test_refs: [''] };
  expect(() => boundary.buildImplementationResult(packet, invalid)).toThrow(/implementation result test references/);
});

test('rejects foreign action, work, report, stale fingerprint, and inconsistent verdict bindings', () => {
  const mismatch = /persisted validation source or work binding differs/;

  const change = (delta: Partial<State>) =>
    issueWith({ journal: { ...journal, state: { ...journal.state, ...delta } } });

  const replace = (entry: Entry) => change({ completed: completed(entry).state.completed });
  const missing = /no unique persisted observation/;
  const waves = journal.state.completed;
  const retained = /retained validation cannot replace a current corrective assignment/;
  expect(() => issueWith({ actionId: wrong })).toThrow(missing);
  expect(() => issueWith({ retainedValidation: { journal, item } })).toThrow(retained);
  expect(() => change({ completed: [...waves, ...waves] })).toThrow(missing);
  expect(() => change({ completed: [], items: [item] })).toThrow(missing);
  expect(() => issueWith({ implementationResult: { ...result, implementation_fingerprint: wrong } })).toThrow(mismatch);
  expect(() => change({ work_id: 'foreign-work' })).toThrow(mismatch);
  expect(() => change({ run_id: 'foreign-run' })).toThrow(mismatch);
  expect(() => replace({ ...item, request: { ...request, run_id: 'foreign-run' } })).toThrow(mismatch);
  expect(() => replace({ ...item, issue_id: 'foreign-issue' })).toThrow(
    /validator observation is not bound to the issued action/,
  );
  expect(() => parse({ ...observation, status: 'reported_failed' })).toThrow(/status differs/);

  for (const path of [
    '../outside.txt',
    'packages/agent/TESTING.md#../outside.txt',
    'https://example.com/report',
    'C:/outside.txt',
    'packages/agent\\TESTING.md',
  ]) {
    const evidence_refs = [path];
    expect(() => parse({ ...observation, summary: verdict('pass', evidence_refs), evidence_refs })).toThrow(
      /safe internal citation/,
    );
  }

  expect(() => replace({ ...item, request: { ...request, role: 'requirements-validator' } })).toThrow(
    /configured stage/,
  );
});

// Pure reader fixture. The synthetic reservation grants no Host rights.
function completedDevelopmentFixture(writerWorkflow = workflowId) {
  const developer = requestFor('develop');
  const stage = config.workflows[workflowId]?.stages.find((s) => s.id === developer.stage_id);
  const assignment = stage?.assignments[developer.assignment_index];

  const operation = config.operations.registry.find(
    (entry) => entry.profile === config.orchestration.mastra.default_profile && entry.tool === 'runtime.read',
  );

  const profile = operation && config.agents.profiles[operation.profile];
  const roleInstruction = config.agents.role_instructions[developer.role];

  if (!stage || !assignment || !operation || !profile || !roleInstruction)
    throw Error('Configured workflow invocation evidence is unavailable.');

  const identity = {
    repository_id: repositoryId,
    project_ids: [selection.project],
    integrations_digest: 'c'.repeat(64),
    work_id: workId,
  };

  const workItemDigest = digest(workItem);
  const config_binding = { config_digest: configDigest, schema_digest: wrong, runtime_code_digest: 'a'.repeat(64) };

  const binding = {
    repository_id: repositoryId,
    project_ids: identity.project_ids,
    integrations_digest: identity.integrations_digest,
    team_id: team,
    workflow_id: workflowId,
    provider_work_item_id: workId,
    lifecycle_work_id: workId,
    work_item_digest: workItemDigest,
    work_source_revision: initial.digest,
    scope_id: 'observed-validator-scope',
    scope_contract_digest: 'd'.repeat(64),
    acceptance_manifest_digest: 'e'.repeat(64),
    ac_ids: ['observed-validator-ac'],
    implementation_paths: owned,
    allowed_resources: owned,
    ...config_binding,
    runtime_source_revision: initial.digest,
  };

  const lease = { thread_id: 'observed-validator-caller', ticket_id: 'observed-validator-ticket', generation: 1 };
  const executionSummary = 'Observed bounded fixture execution';

  const report = {
    schema: 'VidaSessionObservation/v1',
    action_id: developer.action_id,
    issue_id: randomUUID(),
    host_attempt_id: 'd'.repeat(64),
    changed_paths: [],
    agent_id: 'native-developer',
    tool_call_ref: 'native-developer-ref',
    status: 'reported_complete',
    summary: executionSummary,
    output_digest: digest(executionSummary),
    evidence_refs: [],
  } satisfies Observation;

  const slot = { stage_id: developer.stage_id, assignment_index: developer.assignment_index };

  const attempt = {
    assignment_id: developer.action_id,
    attempt_id: report.host_attempt_id,
    previous_attempt_id: null,
    request_digest: digest(developer),
    ...slot,
    correction_generation: 0,
    correction_authorization: null,
    lease,
    status: 'completed',
    result: report,
    result_digest: digest(report),
    reconciliation: null,
  } satisfies AssignmentAttempt;

  const common = { configDigest, teamId: team, workflowId, assignmentIndex: developer.assignment_index, input: {} };

  const assignmentRequest = {
    ...common,
    repositoryRoot: root,
    stageId: developer.stage_id,
    workItemId: workId,
    workItemDigest,
    workContextDigest: '1'.repeat(64),
  };

  const reservation: WorkflowSessionReservation = {
    schema: 'WorkflowSessionReservation/v1',
    request: assignmentRequest,
    invocation: {
      ...common,
      operation,
      authentication: {
        schema: 'TrustedHostAuthentication/v1',
        repositoryRoot: root,
        repositoryId,
        projectIds: identity.project_ids,
        integrationsDigest: identity.integrations_digest,
        principal: workId,
        configRevision: 1,
        permittedOperations: [],
      },
      project: loadProjectSetContext(root, config, repositoryId, identity.project_ids),
      stage,
      assignment,
      attempt,
      profile,
      roleInstruction,
      roleInstructionDigest: digest(roleInstruction),
      riskFlags: selection.risk_flags,
      workItem: {
        schema: 'WorkItem/v1',
        id: workId,
        provider: 'fixture',
        provider_type: 'fixture',
        canonical_kind: workItem.kind,
        intent: workflowId,
        project_id: selection.project,
        title: 'Observed validator fixture',
        description: 'Typed persisted workflow reservation fixture.',
        labels: [],
        risk_flags: [],
      },
      workContext: {
        schema: 'WorkExecutionContext/v1',
        binding,
        permit: {
          context_digest: assignmentRequest.workContextDigest,
          checkpoint_revision: 1,
          checkpoint_digest: '2'.repeat(64),
          runtime_current_revision: 1,
          ...slot,
          dispatch_authorized: false,
          lease: {
            ...lease,
            ledger_revision: 1,
            expires_at: new Date(Date.now() + 60_000).toISOString(),
            active_resources: owned,
            blocked_resources: [],
          },
        },
      },
    },
    receipt: { identity, workVersion: { revision: 1, digest: '3'.repeat(64) }, attempt, maintenanceGeneration: 0 },
    requestDigest: digest(assignmentRequest),
    approvalAction: null,
    authorization: null,
  };

  const ledger = completed({
    request: { ...developer, workflow_id: writerWorkflow },
    issue_id: report.issue_id,
    observation: report,
    host_reservation: reservation,
  });

  const work: WorkState = {
    schema: 'WorkState/v1',
    workspace_id: journal.state.workspace_id,
    revision: 1,
    binding,
    contracts: {
      scope: { schema: 'Scope/v1', path: 'scope.json', sha256: binding.scope_contract_digest },
      acceptance: { schema: 'Acceptance/v1', path: 'acceptance.json', sha256: binding.acceptance_manifest_digest },
      decisions: [],
    },
    lease,
    execution: {
      run_id: request.run_id,
      input_digest: 'b'.repeat(64),
      phase: 'execute',
      status: 'active',
      assignment_attempts: [attempt],
    },
    lifecycle: {
      schema: 'LifecycleState/v1',
      revision: 1,
      phase: 'EXECUTE',
      source_revision: initial.digest,
      next_action: 'validate',
      route: 'R1',
      risk: 'low',
      change_kind: 'feature',
      config_binding,
      scope: {
        scope_id: binding.scope_id,
        allowed_paths: owned,
        fingerprint_paths: owned,
        implementation_paths: owned,
        documentation_paths: [],
      },
      seal: null,
      assurance: {
        epoch: 'observed-validator-epoch',
        review_generation: 0,
        correction_count: 0,
        review_failure_count: 0,
        delivery_cycle_id: null,
      },
      references: [],
    },
    artifacts: [],
  };

  const host = {
    work,
    ledger: null,
    workVersion: { revision: 1, digest: '1'.repeat(64) },
    ledgerVersion: null,
    maintenanceGeneration: 0,
  };

  return { host, ledger, identity };
}

test('builds implementation evidence from a matching persisted completion and rejects unknown outcomes', () => {
  const { host, ledger } = completedDevelopmentFixture();
  const build = (work: WorkState) => admit({ ...evidence, host: { ...host, work }, ledger });
  const actual = build(host.work);
  expect(actual.implementation_fingerprint).toBe(initial.digest);
  expect(actual.test_refs).toEqual([]);
  const foreign = completedDevelopmentFixture('foreign');
  expect(() => admit({ ...evidence, ...foreign })).toThrow(/developer action/);

  for (const status of ['started', 'uncertain'] as const) {
    const { execution } = host.work;
    const assignment_attempts = execution.assignment_attempts.map((attempt) => ({ ...attempt, status }));
    const work = { ...host.work, execution: { ...execution, assignment_attempts } };
    expect(() => build(work)).toThrow(/durably completed/);
  }
});

test('does not issue a validation receipt when admitted source changes after implementation evidence', () => {
  const { host, identity } = completedDevelopmentFixture();
  const entries = initial.entries.map((entry) => (entry.path === owned[0] ? { ...entry, sha256: wrong } : entry));
  const changed = { schema: 'ScopedSourceSnapshot/v1' as const, entries };
  const snapshot = mock(() => ({ ...changed, digest: digest(changed) }));
  const issueValidationReceipt = mock(authority.issueValidationReceipt);
  const sourceStore = { snapshotCurrentTaskSourceSources: snapshot };
  const changedInput = { host, sourceStore, authority: { ...authority, issueValidationReceipt } };
  expect(() => issueWith(changedInput)).toThrow('observed validation: source changed after implementation evidence');
  expect(snapshot).toHaveBeenCalledTimes(1);
  expect(snapshot).toHaveBeenCalledWith(identity, 'observed-validator-caller', owned, 1);
  expect(issueValidationReceipt).not.toHaveBeenCalled();
});
