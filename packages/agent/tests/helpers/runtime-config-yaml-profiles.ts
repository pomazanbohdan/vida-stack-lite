import { expect } from 'bun:test';
import { stringify as stringifyYaml } from 'yaml';
import { expectReturned } from './expect-rejection.ts';
import {
  compileDevelopmentWorkflow,
  loadRuntimeConfig,
  resolveAgentRoleProfile,
  resolveProviderWorkItemKind,
  selectWorkflow,
} from '../../src/index.ts';
import type { FlowIntent, WorkItemKind, WorkItemSelection } from '../../src/config/runtime-config.ts';
import { buildDevelopmentTaskPacket as buildDevelopmentTaskPacketSource } from '../../src/orchestration/mastra-boundary.ts';
import type { DevelopmentTaskPacketInput } from '../../src/orchestration/mastra-boundary.ts';
import {
  loadRuntimeConfig as loadRuntimeConfigSource,
  validateRuntimeConfig as validateRuntimeConfigSource,
  parseRuntimeConfigYaml,
  requireConfiguredOperation,
} from '../../src/config/runtime-config.ts';
import { prepareSessionWorkflowHandoffFromConfig } from '../../src/orchestration/session-handoff.ts';
import {
  authorityText,
  repositoryRoot,
  required,
  malformedJson,
  setMalformedPath,
  fixtureProject,
  setFixtureField,
  mutableClone,
  mutableJsonConfigClone,
  fixtureRoot,
} from './runtime-config-yaml-fixtures.ts';

export const profileCases = {
  async 'opt-in Luna max survives config loading and session assignment formation'() {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));

    const lunaIds = Object.entries(candidate.agents.profiles)
      .filter(([, profile]) => profile.model === 'gpt-6-luna')
      .map(([id, profile]) => {
        setFixtureField(profile, 'reasoning', 'max');

        return id;
      });

    expect(lunaIds).toContain('researcher');
    const root = await fixtureRoot(stringifyYaml(candidate, { lineWidth: 0 }));
    const config = loadRuntimeConfig(root);

    for (const id of lunaIds) expect(resolveAgentRoleProfile(root, id).reasoning).toBe('max');

    const selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'research',
      intent: 'information_research',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    const handoff = prepareSessionWorkflowHandoffFromConfig(config, selection, {
      work_id: 'work-luna',
      attempt: 1,
      scope_digest: 'a'.repeat(64),
    });

    const actions = handoff.actions.filter((action) => action.model === 'gpt-6-luna');
    expect(actions.length).toBeGreaterThan(0);

    for (const action of actions) {
      expect(action.reasoning).toBe('max');
      expect(action.resolved_profile.reasoning).toBe('max');
      expect(action.resolved_profile.mutation_scope).toBe('none');
    }

    for (const [field, value, message] of [
      ['model', 'other', /gpt-6-luna/],
      ['reasoning', 'high', /xhigh|max/],
      ['execution_mode', 'standard', /fast/],
      ['mutation_scope', 'repository_source', /mutation scope|read-only/],
      ['tools_policy', 'missing', /tool policy/],
      ['egress_policy', 'missing', /egress policy/],
    ] as const) {
      const invalid = mutableClone(candidate);
      Reflect.set(required(invalid.agents.profiles.researcher, 'researcher'), field, value);
      const invalidRoot = await fixtureRoot(stringifyYaml(invalid, { lineWidth: 0 }));
      expect(() => loadRuntimeConfig(invalidRoot)).toThrow(message);
    }
  },

  'uses Luna xhigh fast for every research profile'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const id of ['researcher', 'web-researcher', 'codebase-mapper']) {
      expect(config.agents.profiles[id]).toMatchObject({
        model: 'gpt-6-luna',
        reasoning: 'xhigh',
        execution_mode: 'fast',
        mutation_scope: 'none',
      });
    }
  },
  'uses Luna max default for the stage-4 blind architect'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(config.agents.profiles.architect).toMatchObject({
      model: 'gpt-6-luna',
      reasoning: 'max',
      execution_mode: 'standard',
      mutation_scope: 'none',
      tools_policy: 'read_only',
      egress_policy: 'official_docs',
    });
  },

  'normalizes universal Azure, Jira, and internal work item kinds'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(resolveProviderWorkItemKind(config, 'azure', 'Product Backlog Item')).toBe('pbi');
    expect(resolveProviderWorkItemKind(config, 'azure', 'Bug')).toBe('bug');
    expect(resolveProviderWorkItemKind(config, 'jira', 'Story')).toBe('story');
    expect(resolveProviderWorkItemKind(config, 'jira', 'Epic')).toBe('epic');
    expect(resolveProviderWorkItemKind(config, 'internal', 'Research')).toBe('research');
    expect(() => resolveProviderWorkItemKind(config, 'jira', 'Unknown')).toThrow(/not registered/);
  },

  async 'blocks duplicate post-write validator roles only when both assignments are effective'() {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(candidate.workflows.task_execution, 'task workflow');

    const validation = required(
      workflow.stages.find(({ id }) => id === 'validate_focused'),
      'focused validation stage',
    );

    const repeated = required(
      validation.assignments.find(({ role }) => role === 'correctness-validator'),
      'focused correctness validator',
    );

    const tester = required(
      workflow.stages.find(({ id }) => id === 'test_task'),
      'tester stage',
    );

    setFixtureField(repeated, 'risk_flags', ['security']);

    const followup: typeof validation = {
      ...structuredClone(validation),
      id: 'validate_followup',
      mode: 'single',
      assignments: [{ role: repeated.role, profile: repeated.profile }],
      required_after: [validation.id],
    };

    setFixtureField(workflow, 'stages', [...workflow.stages, followup]);
    setFixtureField(tester, 'required_after', [...tester.required_after, followup.id]);
    setFixtureField(workflow, 'edges', [...workflow.edges, [validation.id, followup.id], [followup.id, tester.id]]);
    const root = await fixtureRoot(stringifyYaml(candidate, { lineWidth: 0 }));
    const config = loadRuntimeConfig(root);
    const ordinary = compileDevelopmentWorkflow(config, 'default-development', 'task_execution');
    expect(
      ordinary.waves
        .flat()
        .filter((stage) => stage.produces.includes('ValidationReceipt/v1'))
        .flatMap((stage) => stage.assignments.map(({ role }) => role)),
    ).toEqual(['requirements-validator', 'correctness-validator']);
    expect(() => compileDevelopmentWorkflow(config, 'default-development', 'task_execution', ['security'])).toThrow(
      'workflow task_execution requires distinct effective validation receipt roles',
    );
  },

  'selects each intent deterministically'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const cases: readonly [WorkItemKind, FlowIntent, string][] = [
      ['research', 'information_research', 'information_research_light'],
      ['bug', 'bug_fix', 'bug_fix'],
      ['feature', 'implementation_new', 'implementation_new'],
      ['story', 'implementation_change', 'implementation_change'],
      ['task', 'task_execution', 'task_execution'],
    ];

    for (const [kind, intent, expected] of cases) {
      const selection = selectWorkflow(config, {
        team: 'default-development',
        kind,
        intent,
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      });

      expect(selection.workflow_id).toBe(expected);
    }
  },
  'operation lookup rejects forged configuration and selects the requested registry entry'() {
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));
    const forged = parseRuntimeConfigYaml(authorityText);
    expect(() =>
      requireConfiguredOperation(forged, 'selectWorkflow', 'runtime.read', 'read-evidence', 'Decision'),
    ).toThrow(/must come from loadRuntimeConfig/);
    expect(
      requireConfiguredOperation(sourceConfig, 'selectWorkflow', 'runtime.read', 'read-evidence', 'Decision').id,
    ).toBe('selectWorkflow');
  },
  'direct packet construction rejects a forged configuration before reading packet fields'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const forged = parseRuntimeConfigYaml(authorityText);

    const unreadPacket = {
      packet_id: 'unread-packet',
      work_item_id: 'unread-work',
      team_id: 'default-development',
      workflow_id: 'bug_fix',
      work_item: { kind: 'bug', intent: 'bug_fix', project: fixtureProject(config), risk_flags: [], labels: [] },
      attempt: 1,
      risk_flags: [],
      objective: 'unread objective',
      acceptance: [],
      in_scope: [],
      out_of_scope: [],
      owned_paths: [],
      affected_symbols: [],
      skill_refs: [],
      documentation_refs: [],
      code_evidence_refs: [],
      research_artifact_refs: [],
      diagnostics: [],
      failed_approaches: [],
      prohibited_patterns: [],
      implementation_constraints: [],
      security_constraints: [],
      expected_tests: [],
      delivery_conditions: [],
      source_revision: 'fixture',
      lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
    } satisfies DevelopmentTaskPacketInput;

    Object.defineProperty(unreadPacket, 'packet_id', {
      configurable: true,
      get() {
        throw new Error('packet fields must not be read');
      },
    });
    expect(() => buildDevelopmentTaskPacketSource(forged, unreadPacket)).toThrow(/must come from loadRuntimeConfig/);
  },
  'configuration rejects operation IDs without an executable consumer'() {
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    setFixtureField(document.operations, 'registry', [
      ...document.operations.registry,
      {
        ...required(document.operations.registry[0], 'first operation'),
        id: 'unimplementedOperation',
      },
    ]);
    expect(() => validateRuntimeConfigSource(document)).toThrow(
      'operation unimplementedOperation has no runtime consumer',
    );
  },
  'keeps approval admission in Mastra HITL and rejects a second Edictum required-for list'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(config.governance.edictum.approval).toEqual({ clock_skew_ms: 60000, max_age_ms: 300000 });
    expect(config.orchestration.mastra.hitl.approval_required_for).toEqual(['source.write', 'delivery.execute']);
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    const malformed = malformedJson(document);
    setMalformedPath(malformed, ['governance', 'edictum', 'approval', 'required_for'], ['runtime.write']);
    expect(() => validateRuntimeConfigSource(malformed)).toThrow(/additional properties|validation failed/i);
  },
  'enforces project and work item kind allowlists before workflow selection'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const base: WorkItemSelection = {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    expect(() => selectWorkflow(config, { ...base, project: 'unregistered-project' })).toThrow(
      /project is not allowed/,
    );
    const forged = mutableJsonConfigClone(config);
    setFixtureField(forged, 'workflow_bindings', [
      {
        id: 'forged-binding',
        priority: 0,
        team: 'default-development',
        work_item_kinds: ['bug'],
        intents: ['bug_fix'],
        projects: ['*'],
        risks: ['*'],
        labels: [],
        workflow: 'bug_fix',
      },
      ...forged.workflow_bindings,
    ]);
    expect(() => selectWorkflow(forged, { ...base })).toThrow(/loadRuntimeConfig/);
  },
};
