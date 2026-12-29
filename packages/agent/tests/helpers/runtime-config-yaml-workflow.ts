import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { expect } from 'bun:test';
import { stringify as stringifyYaml } from 'yaml';
import { expectReturned } from './expect-rejection.ts';
import {
  compileDevelopmentWorkflow,
  loadRuntimeConfig,
  RuntimeConfigError,
  validateRuntimeConfig,
} from '../../src/index.ts';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import {
  loadRuntimeConfig as loadRuntimeConfigSource,
  validateRuntimeConfig as validateRuntimeConfigSource,
  parseRuntimeConfigYaml,
  selectWorkflow as selectWorkflowSource,
} from '../../src/config/runtime-config.ts';
import {
  authorityText,
  repositoryRoot,
  required,
  malformedJson,
  record,
  setMalformedPath,
  malformedPath,
  unknownArray,
  fixtureProject,
  setFixtureField,
  mutableClone,
  mutableJsonConfigClone,
  fixtureRoot,
} from './runtime-config-yaml-fixtures.ts';

export const workflowCases = {
  async 'workflow selection chooses the lowest matching priority'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    setFixtureField(document, 'workflow_bindings', [
      ...document.workflow_bindings,
      {
        ...mutableClone(
          required(
            document.workflow_bindings.find((binding) => binding.id === 'bug-default'),
            'bug binding',
          ),
        ),
        id: 'priority-bug',
        priority: 5,
      },
    ]);
    const current = loadRuntimeConfigSource(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));
    expect(
      selectWorkflowSource(current, {
        team: 'default-development',
        kind: 'bug',
        intent: 'bug_fix',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      }).binding_id,
    ).toBe('priority-bug');
  },
  'workflow selection rejects malformed input and an unavailable team'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));

    const selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    const invalidSelection = { ...selection };
    Reflect.set(invalidSelection, 'kind', 'unknown');
    expect(() => selectWorkflowSource(sourceConfig, invalidSelection)).toThrow(
      'workflow selection work item kind is invalid',
    );
    expect(() =>
      selectWorkflowSource(sourceConfig, {
        ...selection,
        team: '',
        get project(): never {
          throw new Error('project read before team validation');
        },
      }),
    ).toThrow('workflow selection identity is invalid');
    let missingTeamFailure: unknown;

    try {
      selectWorkflowSource(sourceConfig, { ...selection, team: 'missing-team' });
    } catch (error) {
      missingTeamFailure = error;
    }

    expect(
      missingTeamFailure instanceof RuntimeConfigError &&
        missingTeamFailure.message === 'workflow selection team is unavailable',
    ).toBe(true);
  },
  async 'workflow selection distinguishes explicit risk and complete label matching'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));

    const bugBinding = required(
      document.workflow_bindings.find((binding) => binding.id === 'bug-default'),
      'bug binding',
    );

    setFixtureField(document, 'workflow_bindings', [
      ...document.workflow_bindings.map((binding) =>
        binding === bugBinding ? { ...binding, priority: Number.MAX_SAFE_INTEGER } : binding,
      ),
      {
        ...mutableClone(bugBinding),
        id: 'security-bug',
        priority: 5,
        risks: ['security'],
      },
      {
        ...mutableClone(bugBinding),
        id: 'labeled-bug',
        priority: 6,
        labels: ['urgent', 'high'],
      },
    ]);
    const current = loadRuntimeConfigSource(await fixtureRoot(stringifyYaml(document, { lineWidth: 0 })));

    const selection: WorkItemSelection = {
      team: 'default-development',
      kind: 'bug',
      intent: 'bug_fix',
      project: fixtureProject(config),
      risk_flags: [],
      labels: [],
    };

    expect(selectWorkflowSource(current, selection).binding_id).toBe('bug-default');
    expect(selectWorkflowSource(current, { ...selection, risk_flags: ['security'] }).binding_id).toBe('security-bug');
    expect(selectWorkflowSource(current, { ...selection, labels: ['urgent'] }).binding_id).toBe('bug-default');
    expect(selectWorkflowSource(current, { ...selection, labels: ['urgent', 'high'] }).binding_id).toBe('labeled-bug');
    let reads = 0;

    const changing = {
      ...selection,
      get risk_flags() {
        return ++reads === 1 ? ['security'] : [];
      },
      labels: ['urgent', 'high'],
    };

    expect(selectWorkflowSource(current, changing).binding_id).toBe('security-bug');
    expect(reads).toBe(1);
  },

  'configures role-specific instructions and conditional research contours'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(Object.keys(config.agents.role_instructions).sort()).toEqual(
      Object.keys(required(config.teams['default-development'], 'default team').roles).sort(),
    );
    expect(
      required(config.agents.role_instructions['developer-orchestrator'], 'developer instructions').rules.join(' '),
    ).toMatch(/immutable packet/i);
    expect(required(config.agents.role_instructions.tester, 'tester instructions').rules.join(' ')).toMatch(
      /verification commands/i,
    );
    expect(
      required(config.agents.role_instructions['delivery-agent'], 'delivery instructions').rules.join(' '),
    ).toMatch(/required receipts/i);
    const normal = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix');
    const elevated = compileDevelopmentWorkflow(config, 'default-development', 'bug_fix', ['security']);
    expect(
      required(required(normal.waves[0], 'normal first wave')[0], 'normal first assignment group').assignments.map(
        (item) => item.role,
      ),
    ).not.toContain('security-data-researcher');
    expect(
      required(
        required(elevated.waves[0], 'elevated first wave')[0],
        'elevated first assignment group',
      ).assignments.map((item) => item.role),
    ).toContain('security-data-researcher');
  },

  'keeps research light and source mutation developer-only'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const research = required(config.workflows.information_research_light, 'research workflow');
    expect(research.assurance_profile).toBe('research_light');
    expect(research.stages.every((stage) => ['research', 'synthesize'].includes(stage.kind))).toBe(true);

    for (const [workflowId, workflow] of Object.entries(config.workflows)) {
      const developers = workflow.stages.filter((stage) => stage.kind === 'develop');

      if (workflow.assurance_profile === 'research_light') expect(developers).toHaveLength(0);
      else {
        expect(developers).toHaveLength(1);
        expect(required(developers[0], 'developer stage').assignments).toEqual([
          { role: 'developer-orchestrator', profile: 'executor' },
        ]);
      }

      for (const stage of workflow.stages) {
        for (const assignment of stage.assignments) {
          const profile = required(config.agents.profiles[assignment.profile], `profile ${assignment.profile}`);

          if (stage.kind === 'develop' && assignment.role === 'developer-orchestrator')
            expect(profile.mutation_scope).toBe('repository_source');
          else expect(profile.mutation_scope).toBe('none');
        }
      }

      expect(workflow.max_attempts).toBeGreaterThan(0);
      expect(workflow.edges.every(([from, to]) => from !== to)).toBe(true);
      expect(compileDevelopmentWorkflow(config, 'default-development', workflowId).waves.length).toBeGreaterThan(0);
    }
  },

  'orders validation, testing, and delivery after development'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const workflowId of ['implementation_new', 'implementation_change', 'bug_fix', 'task_execution']) {
      const compiled = compileDevelopmentWorkflow(config, 'default-development', workflowId);

      const positions = new Map(
        compiled.waves.flatMap((wave, waveIndex) => wave.map((stage) => [stage.kind, waveIndex] as const)),
      );

      expect(required(positions.get('test'), 'test stage position')).toBeGreaterThan(
        required(positions.get('develop'), 'develop stage position'),
      );
      expect(required(positions.get('validate'), 'validate stage position')).toBeGreaterThan(
        required(positions.get('develop'), 'develop stage position'),
      );
      expect(required(positions.get('deliver'), 'deliver stage position')).toBeGreaterThan(
        required(positions.get('test'), 'test stage position'),
      );
      expect(required(positions.get('deliver'), 'deliver stage position')).toBeGreaterThan(
        required(positions.get('validate'), 'validate stage position'),
      );
    }
  },

  'rejects unsupported standalone barrier stages while preserving DAG join barriers'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const changed = malformedJson(config);
    setMalformedPath(changed, ['workflows', 'information_research_light', 'stages', 0, 'mode'], 'barrier');
    expect(() => validateRuntimeConfig(changed)).toThrow(
      /mode.*allowed values|must be equal to one of the allowed values/i,
    );
    const compiled = compileDevelopmentWorkflow(config, 'default-development', 'information_research_light');
    expect(compiled.waves.flat().some((stage) => stage.mode === 'parallel')).toBe(true);
  },

  'rejects source-write capability on a validator'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const changed = malformedJson(config);
    setMalformedPath(changed, ['agents', 'profiles', 'reviewer-correctness', 'mutation_scope'], 'repository_source');
    expect(() => validateRuntimeConfig(changed)).toThrow(/mutation scope|outside developer/i);
  },
  'rejects source-write tools on read-only policies'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const sourceWriteTool of ['runtime.write', 'source.write']) {
      const changed = malformedJson(config);

      const policyId = required(
        malformedPath(changed, ['agents', 'profiles', 'reviewer-correctness', 'tools_policy']),
        'reviewer tools policy',
      );

      if (!isStringValue(policyId)) throw new Error('Expected reviewer tools policy identifier');

      const allowedToolsValue = malformedPath(changed, ['agents', 'tool_policies', policyId, 'allowed_tools']);

      if (!Array.isArray(allowedToolsValue)) throw new Error('allowed tools fixture is not an array');
      const allowedTools: unknown[] = allowedToolsValue;
      allowedTools.push(sourceWriteTool);
      expect(() => validateRuntimeConfig(changed)).toThrow(/source-write tools/i);
    }
  },
  'requires repository references to be regular files'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const changed = malformedJson(config);
    setMalformedPath(changed, ['repository', 'sidecar'], '.git');
    expect(() => validateRuntimeConfig(changed, repositoryRoot)).toThrow(
      /required reference|regular file|directory|unsafe/i,
    );
  },

  'rejects duplicate or incomplete current-v1 integration bindings'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    for (const [field, message] of [
      ['id', /integration provider id is duplicated/],
      ['project_id', /integration provider project is duplicated/],
      ['namespace', /integration provider namespace is duplicated/],
    ] as const) {
      const changed = malformedJson(config);
      const providers = unknownArray(malformedPath(changed, ['integrations', 'providers']), 'integrations.providers');
      const first = record(required(providers[0], 'first provider'), 'first provider');
      setMalformedPath(changed, ['integrations', 'providers', 1, field], required(first[field], field));
      expect(() => validateRuntimeConfigSource(changed)).toThrow(message);
    }

    const missing = malformedJson(config);
    const missingProviders = malformedPath(missing, ['integrations', 'providers']);
    const providerRows = unknownArray(missingProviders, 'integrations.providers');
    providerRows.pop();
    expect(() => validateRuntimeConfigSource(missing)).toThrow(
      /project integration binding is not configured|cover each configured project exactly once/,
    );
  },

  'permits equal and nested project roots while retaining unique project identities'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const equal = mutableJsonConfigClone(config);
    setFixtureField(
      required(equal.projects[1], 'second project'),
      'project_root',
      required(equal.projects[0], 'first project').project_root,
    );
    expect(validateRuntimeConfigSource(equal).projects.map((project) => project.project_id)).toEqual(
      config.projects.map((project) => project.project_id),
    );

    const nested = mutableJsonConfigClone(config);
    setFixtureField(
      required(nested.projects[1], 'second project'),
      'project_root',
      required(nested.projects[0], 'first project').project_root + '/nested',
    );
    expect(required(validateRuntimeConfigSource(nested).projects[1], 'validated second project').project_root).toBe(
      required(nested.projects[0], 'first project').project_root + '/nested',
    );

    const duplicateIdentity = malformedJson(config);
    setMalformedPath(
      duplicateIdentity,
      ['projects', 1, 'project_id'],
      required(config.projects[0], 'first project').project_id,
    );
    expect(() => validateRuntimeConfigSource(duplicateIdentity)).toThrow(/duplicate project_id/);
  },
};
