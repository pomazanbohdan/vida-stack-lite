import type { CorrectiveExecution } from '../../src/orchestration/final-assurance.js';
import { expect } from 'bun:test';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse as parseYaml, stringify as stringifyYaml } from 'yaml';
import { initializeProjectFromBundle } from '../../bin/init-core.ts';
import { type WorkItemSelection } from '../../src/config/runtime-config.js';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.js';
import type {
  SessionAgentOutcome,
  SessionWorkflowHandoff,
  SessionHandoffContext,
} from '../../src/orchestration/session-handoff.js';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const configName = 'agent-runtime.config.v1.yaml';
const fixtureDir = () => mkdtempSync(path.join(tmpdir(), 'vida-session-handoff-'));

export async function createFixture() {
  const fixtureRoot = fixtureDir();
  const bundleRoot = path.join(fixtureRoot, 'vida-agent');
  mkdirSync(bundleRoot);

  for (const entry of ['templates', 'instructions', 'schemas', 'TESTING.md', 'package.json'])
    cpSync(path.join(packageRoot, entry), path.join(bundleRoot, entry), { recursive: true, dereference: false });
  expect(
    await initializeProjectFromBundle(
      { projectRoot: fixtureRoot, repository: 'session-handoff-test', projectMappings: ['refactoring=.'] },
      bundleRoot,
    ),
  ).toMatchObject({ status: 'initialized' });

  return fixtureRoot;
}

function parseConfig(rootPath: string) {
  const parsed: unknown = parseYaml(readFileSync(path.join(rootPath, configName), 'utf8'));

  if (!isRecord(parsed)) throw new Error('runtime configuration YAML is not an object');

  return parsed;
}

type Yaml = ReturnType<typeof parseConfig>;

function recordAt(value: Yaml, key: string): Yaml {
  const nested = value[key];

  if (!isRecord(nested)) throw new Error(`configuration field ${key} is not an object`);

  return nested;
}

function arrayAt(value: Yaml, key: string): unknown[] {
  const nested = value[key];

  if (!Array.isArray(nested)) throw new Error(`configuration field ${key} is not an array`);

  return nested;
}

export function withConfigFixture<T>(root: string, edit: (config: Yaml) => T, check: (path: string, data: T) => void) {
  const deadline = performance.now() + 5000;
  const fixtureRoot = fixtureDir();
  let failure: { error: unknown } | undefined;

  try {
    cpSync(root, fixtureRoot, {
      recursive: true,
      dereference: false,
      filter: (entry) => path.basename(entry) !== '.agent',
    });
    const config = parseConfig(fixtureRoot);
    const data = edit(config);
    writeFileSync(path.join(fixtureRoot, configName), stringifyYaml(config));
    check(fixtureRoot, data);

    expect(performance.now()).toBeLessThan(deadline);
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    completeOwnedCleanup(
      [
        () => {
          if (failure) {
            console.error('Retained failed session configuration fixture: ' + fixtureRoot);

            return;
          }

          rmSync(fixtureRoot, { recursive: true, force: true });

          if (performance.now() >= deadline) throw new Error('Session configuration cleanup exhausted its deadline');
        },
      ],
      failure,
    );
  }
}

function implementation(config: Yaml) {
  const workflow = recordAt(recordAt(config, 'workflows'), 'implementation_new');
  const stages = arrayAt(workflow, 'stages');

  const stage = (id: string) => {
    const found = stages.find((entry) => isRecord(entry) && entry.id === id);

    if (!isRecord(found)) throw new Error('Missing implementation stage ' + id);

    return found;
  };

  return { workflow, stages, stage };
}

export function configureRisks(config: Yaml) {
  const { workflow, stages, stage } = implementation(config);
  const research = stage('research_parallel');

  const extend = (id: string, risk_flags: string[]) => {
    const copy = { ...structuredClone(research), id, risk_flags, required_after: ['research_parallel'] };
    stages.push(copy);
    arrayAt(workflow, 'edges').push(['research_parallel', id]);

    return copy;
  };

  extend('optional_security_research', ['security']);
  const optional = extend('optional_assignment_research', []);

  const roles = arrayAt(optional, 'assignments').map((entry, index) => {
    if (!isRecord(entry) || !isStringValue(entry.role)) throw new Error('Research assignment role is missing');
    entry.risk_flags = index === 0 ? ['security'] : [];

    return entry.role;
  });

  if (roles.length < 2) throw new Error('Research assignments are missing');
  const prewriter = stage('review_source_prewrite');
  prewriter.risk_flags = [];
  const planner = arrayAt(prewriter, 'assignments').find((entry) => isRecord(entry) && entry.role === 'source-planner');

  if (!isRecord(planner)) throw new Error('Source planner assignment is missing');
  planner.risk_flags = [];

  return roles;
}

export function gateResearch(config: Yaml, all: boolean) {
  const stages = arrayAt(recordAt(recordAt(config, 'workflows'), 'information_research_light'), 'stages');

  for (const entry of all ? stages : [stages[0]]) {
    if (!isRecord(entry)) throw new Error('Research stage is missing');
    entry.risk_flags = ['security'];
  }
}

export function configureProfile(config: Yaml) {
  const agents = recordAt(config, 'agents');
  const executor = recordAt(recordAt(agents, 'profiles'), 'executor');
  executor.model = 'gpt-6-luna';
  executor.reasoning = 'high';
  executor.execution_mode = 'fast';
  executor.tools_policy = 'custom_developer';
  executor.egress_policy = 'custom_egress';
  const toolPolicies = recordAt(agents, 'tool_policies');
  toolPolicies.custom_developer = structuredClone(recordAt(toolPolicies, 'developer'));
  recordAt(agents, 'egress_policies').custom_egress = { allowed_hosts: ['docs.example.test'] };
  implementation(config).stage('develop_change').context_skill_refs = ['.codex/skills/source-review/SKILL.md'];

  return recordAt(toolPolicies, 'developer');
}

export function configureTeam(config: Yaml, override: boolean) {
  const team = recordAt(recordAt(config, 'teams'), 'default-development');
  const roles = recordAt(team, 'roles');

  if (override) {
    roles['developer-orchestrator'] = 'tester';
    recordAt(team, 'stage_overrides').develop_change = 'executor';
  } else roles['code-researcher'] = 'researcher';
}

export function splitReview(config: Yaml) {
  const { workflow, stages, stage } = implementation(config);
  const validate = stage('validate_parallel');
  const testStage = stage('test_repository');
  arrayAt(testStage, 'required_after').push('independent_review');
  const validateIndex = stages.indexOf(validate);
  const assignments = arrayAt(validate, 'assignments');

  const requirements = assignments.findIndex(
    (assignment) => isRecord(assignment) && assignment.role === 'requirements-validator',
  );

  if (requirements < 0) throw new Error('implementation workflow is missing the requirements validator');
  stages.splice(validateIndex + 1, 0, {
    ...structuredClone(validate),
    id: 'independent_review',
    mode: 'single',
    assignments: assignments.splice(requirements, 1),
  });
  arrayAt(workflow, 'edges').push(['develop_change', 'independent_review'], ['independent_review', 'test_repository']);
}

export const context: SessionHandoffContext = { work_id: 'work-17', attempt: 2, scope_digest: 'a'.repeat(64) };

export function selection(kind: WorkItemSelection['kind'], intent: WorkItemSelection['intent']): WorkItemSelection {
  return { team: 'default-development', kind, intent, project: 'refactoring', risk_flags: [], labels: [] };
}

export function simulatedReports(
  state: SessionWorkflowHandoff,
  status: SessionAgentOutcome['status'] = 'reported_complete',
) {
  return state.actions.map((action) => {
    const summary = `${action.role} returned a simulated session result`;

    return {
      action_id: action.action_id,
      handoff_digest: state.digest,
      work_id: action.work_id,
      attempt: action.attempt,
      scope_digest: action.scope_digest,
      wave_index: action.wave_index,
      action_order: action.action_order,
      stage_id: action.stage_id,
      role: action.role,
      status,
      summary,
      session_result: {
        issue_id: `simulated-issue-${action.action_id}`,
        agent_id: `simulated-agent-${action.action_order}`,
        tool_call_ref: `simulated-tool-${action.action_id}`,
        output_digest: canonicalJsonDigest(summary),
      },
      evidence_refs: [`simulated-evidence:${action.action_id}`],
    };
  });
}

export const selections: ReadonlyArray<readonly [string, WorkItemSelection['kind'], WorkItemSelection['intent']]> = [
  ['information_research_light', 'research', 'information_research'],
  ['implementation_new', 'feature', 'implementation_new'],
  ['implementation_change', 'feature', 'implementation_change'],
  ['bug_fix', 'bug', 'bug_fix'],
  ['task_execution', 'task', 'task_execution'],
];

export const reseal = (candidate: SessionWorkflowHandoff): SessionWorkflowHandoff => {
  const { digest: _digest, ...body } = candidate;

  return { ...body, digest: canonicalJsonDigest(body) };
};

export function correctiveExecution(stageId: string): CorrectiveExecution {
  return {
    schema: 'CorrectiveExecution/v1',
    base_run_id: 'base-run',
    engine_run_id: '00000000-0000-4000-8000-000000000001',
    correction_generation: 1,
    stage_ids: [stageId],
    authorization: {
      schema: 'CorrectiveAssignmentAuthorization/v1',
      path: '.agent/work/work-17/correction-authorization.json',
      sha256: 'c'.repeat(64),
    },
  };
}

export function invalidOutcomes(report: SessionAgentOutcome) {
  const changes: [string, unknown, string][] = [
    ['stage_id', 'foreign', 'binding or order'],
    ['role', 'foreign', 'binding or order'],
    ['status', 'pass', 'status'],
    ['summary', 4, 'summary'],
    ['summary', 'x'.repeat(4097), 'summary'],
    ['evidence_refs', {}, 'evidence'],
    ['evidence_refs', [4], 'evidence'],
    ['evidence_refs', [''], 'evidence'],
    ['evidence_refs', ['x'.repeat(513)], 'evidence'],
    ['session_result', null, 'session result'],
    ['session_result', { ...report.session_result, extra: true }, 'session result'],
  ];

  for (const field of ['issue_id', 'agent_id', 'tool_call_ref'])
    for (const value of [4, '', 'x'.repeat(257)])
      changes.push(['session_result', { ...report.session_result, [field]: value }, 'session result']);

  return changes;
}

export function invalidBindings(first: SessionAgentOutcome, second: SessionAgentOutcome) {
  const malformedBindings: ReadonlyArray<readonly [string, unknown]> = [
    ['work_id', 'foreign-work'],
    ['attempt', 3],
    ['scope_digest', 'b'.repeat(64)],
    ['wave_index', 1],
    ['action_order', 1],
    ['handoff_digest', 'b'.repeat(64)],
    ['action_id', 'forged'],
  ];

  const changes: [string, unknown, RegExp][] = malformedBindings.map(([field, value]) => [
    field,
    value,
    /binding or order/,
  ]);

  changes.push(
    ['session_result', { ...first.session_result, output_digest: 'b'.repeat(64) }, /session result is invalid/],
    [
      'session_result',
      { ...first.session_result, tool_call_ref: second.session_result.tool_call_ref },
      /outside an allowed configured slot batch/,
    ],
    ['session_result', undefined, /canonical|session result/i],
    ['approved', true, /outcome fields are invalid/],
  );

  return changes;
}
