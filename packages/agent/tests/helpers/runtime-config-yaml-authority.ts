import { expect, spyOn } from 'bun:test';
import { rejectionReason } from './expect-rejection.ts';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Composer, stringify as stringifyYaml } from 'yaml';
import {
  compileDevelopmentWorkflow,
  loadRuntimeConfig,
  RuntimeConfigError,
  resolveAgentRoleProfile,
  runtimeConfigDigest,
} from '../../src/index.ts';
import {
  assertLoadedRuntimeConfig,
  loadRuntimeConfig as loadRuntimeConfigSource,
  validateRuntimeConfig as validateRuntimeConfigSource,
  validateRuntimeConfigRepairTargetBytes,
  parseRuntimeConfigYaml,
  parseRuntimeConfigDocument,
  resolveConfigPath,
  validateWorkflowConfiguration,
} from '../../src/config/runtime-config.ts';
import { snapshotRuntimeConfig } from '../../src/config/config-json-snapshot-boundary.ts';
import {
  packageRoot,
  temporaryRoots,
  authorityText,
  repositoryRoot,
  required,
  malformedJson,
  setMalformedPath,
  setFixtureField,
  mutableClone,
  fixtureRoot,
  expectYamlFailure,
} from './runtime-config-yaml-fixtures.ts';

export const authorityCases = {
  'validates exact repair target bytes without granting runtime config authority'() {
    const source = loadRuntimeConfigSource(repositoryRoot);
    const target = validateRuntimeConfigRepairTargetBytes(Buffer.from(authorityText, 'utf8'), repositoryRoot);
    expect(runtimeConfigDigest(target)).toBe(runtimeConfigDigest(source));
    expect(target).not.toBe(source);
    expect(() => assertLoadedRuntimeConfig(target, repositoryRoot)).toThrow(/must come from loadRuntimeConfig/);
    const withBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(authorityText, 'utf8')]);
    expect(runtimeConfigDigest(validateRuntimeConfigRepairTargetBytes(withBom, repositoryRoot))).toBe(
      runtimeConfigDigest(source),
    );
    expect(() => validateRuntimeConfigRepairTargetBytes(Uint8Array.of(0xc3, 0x28), repositoryRoot)).toThrow();
    expect(() => validateRuntimeConfigRepairTargetBytes(Buffer.alloc(4 * 1024 * 1024 + 1), repositoryRoot)).toThrow(
      /too large/,
    );
    expect(() => validateRuntimeConfigRepairTargetBytes(Buffer.from(authorityText), '.')).toThrow(/absolute/);
    expect(() =>
      validateRuntimeConfigRepairTargetBytes(
        Buffer.from(authorityText.replace('AgentRuntimeConfig/v1', 'AgentRuntimeConfig/v2'), 'utf8'),
        repositoryRoot,
      ),
    ).toThrow();
  },

  'current v1 permits a relocated bundle with coherent contained roots'() {
    const config = mutableClone(loadRuntimeConfigSource(repositoryRoot));
    setFixtureField(config, 'runtime', {
      bundle: 'tools/agents',
      schema_root: 'tools/agents/schemas',
      instruction_root: 'tools/agents/instructions',
      tooling_root: 'tools/agents/tooling',
    });
    setFixtureField(config.verification.differential.oracle, 'module', 'verification/reference.cjs');
    expect(validateRuntimeConfigSource(config).runtime.bundle).toBe('tools/agents');

    for (const invalid of ['tools/agents-other/instructions', '../instructions', 'tools/agents/../outside']) {
      expect(() =>
        validateRuntimeConfigSource({
          ...config,
          runtime: { ...config.runtime, instruction_root: invalid },
        }),
      ).toThrow();
    }

    expect(() =>
      validateRuntimeConfigSource({
        ...config,
        runtime: { ...config.runtime, schema_root: 'elsewhere/schemas' },
      }),
    ).toThrow(/GAP-RTNEW-ISOLATION/);
    setFixtureField(config.verification.differential.oracle, 'module', '../outside.cjs');
    expect(() => validateRuntimeConfigSource(config)).toThrow();
  },

  'loads, freezes, caches, and digests the fixed authority'() {
    const config = loadRuntimeConfig(repositoryRoot);
    expect(config.schema).toBe('AgentRuntimeConfig/v1');
    expect(config.version).toBe(1);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(required(config.workflows.bug_fix, 'bug-fix workflow').stages)).toBe(true);
    expect(loadRuntimeConfig(repositoryRoot)).toBe(config);
    expect(runtimeConfigDigest(config)).toMatch(/^[a-f0-9]{64}$/);
    expect(resolveAgentRoleProfile(repositoryRoot, 'researcher')).toBe(
      required(config.agents.profiles['researcher'], 'researcher profile'),
    );
  },

  async 'reloads changed root YAML bytes before returning an authorized config'() {
    const root = await fixtureRoot();
    const first = loadRuntimeConfigSource(root);

    const changed = authorityText.replace(
      /^config_revision: (\d+)$/m,
      (_, revision) => `config_revision: ${Number(revision) + 1}`,
    );

    expect(changed).not.toBe(authorityText);
    await writeFile(path.join(root, 'agent-runtime.config.v1.yaml'), changed);
    const next = loadRuntimeConfigSource(root);
    expect(next).not.toBe(first);
    expect(next.config_revision).toBe(first.config_revision + 1);
    expect(runtimeConfigDigest(next)).not.toBe(runtimeConfigDigest(first));
    expect(loadRuntimeConfigSource(root)).toBe(next);
    expect(() => assertLoadedRuntimeConfig(next, root)).not.toThrow();
  },

  async 'ignores environment, caller CWD, and alternate-file selectors'() {
    const expectedConfigId = parseRuntimeConfigYaml(authorityText).config_id;
    const originalCwd = process.cwd.bind(process);
    const prior = process.env.AGENT_RUNTIME_CONFIG;
    const outside = await mkdtemp(path.join(tmpdir(), 'runtime-cwd-'));
    temporaryRoots.push(outside);
    process.env.AGENT_RUNTIME_CONFIG = path.join(outside, 'malicious.yaml');
    process.cwd = () => outside;

    try {
      expect(loadRuntimeConfig(repositoryRoot).config_id).toBe(expectedConfigId);
      expect(() => loadRuntimeConfig('.')).toThrow(/absolute/);
    } finally {
      process.cwd = originalCwd;

      if (prior === undefined) delete process.env.AGENT_RUNTIME_CONFIG;
      else process.env.AGENT_RUNTIME_CONFIG = prior;
    }
  },

  async 'rejects duplicate keys, aliases, anchors, merge keys, and custom tags'() {
    await expectYamlFailure((yaml) => yaml + '\nschema: AgentRuntimeConfig/v1\n', /duplicate|Map keys/i);
    await expectYamlFailure(
      (yaml) => yaml.replace('schema: AgentRuntimeConfig/v1', 'schema: &identity AgentRuntimeConfig/v1'),
      /anchors/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('schema: AgentRuntimeConfig/v1', 'schema: *identity'),
      /aliases are forbidden/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('schema: AgentRuntimeConfig/v1', 'schema: !runtime AgentRuntimeConfig/v1'),
      /tags|tag/i,
    );
    await expectYamlFailure((yaml) => yaml + '\n<<: { forbidden: true }\n', /merge keys are forbidden/i);

    expect(() => parseRuntimeConfigDocument('items: [&item value]')).toThrow(/anchors are forbidden/i);
    expect(() => parseRuntimeConfigDocument('items: [!!str value]')).toThrow(/explicit\/custom tags are forbidden/i);
  },

  'reports noncanonical numbers as numeric errors when capturing a config'() {
    expect(() => snapshotRuntimeConfig({ value: Number.MAX_SAFE_INTEGER + 1 })).toThrow(
      /runtime config\.value must contain canonical JSON numbers/u,
    );
  },

  'parses explicit empty documents and preserves the default path label'() {
    for (const raw of ['', '---\n']) expect(parseRuntimeConfigDocument(raw)).toBeNull();
    expect(resolveConfigPath(repositoryRoot, 'AGENTS.md')).toBe(path.join(repositoryRoot, 'AGENTS.md'));
  },

  'rejects a composer contract failure before consuming a missing document'() {
    const compose = spyOn(Composer.prototype, 'compose').mockImplementation(function* () {
      yield* [];
    });

    try {
      let failure: unknown;

      try {
        parseRuntimeConfigDocument('schema: AgentRuntimeConfig/v1\n');
      } catch (error) {
        failure = error;
      }

      expect(failure instanceof RuntimeConfigError && failure.message === 'runtime YAML document is unavailable').toBe(
        true,
      );
    } finally {
      compose.mockRestore();
    }
  },

  async 'denies caller-owned workflow outputs that drift between producer and availability admission'() {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflowId = 'implementation_new';
    const workflow = required(candidate.workflows[workflowId], 'implementation workflow');

    const producer = required(
      workflow.stages.find((stage) => stage.id === 'synthesize_task'),
      'task synthesizer',
    );

    expect(producer.assignments).toHaveLength(1);
    const original = producer.produces;
    let reads = 0;
    Object.defineProperty(producer, 'produces', {
      enumerable: true,
      get() {
        // Assignment, declared-artifact, producer-map, and availability reads see valid arrays.
        return ++reads === 3 ? [] : original;
      },
    });
    const failure = await rejectionReason(Promise.resolve().then(() => validateWorkflowConfiguration(candidate)));
    expect(failure).toBeInstanceOf(RuntimeConfigError);
    expect(failure).toHaveProperty(
      'message',
      `workflow ${workflowId} consumes DevelopmentTaskPacket/v1 without a causal producer`,
    );
    expect(reads).toBe(4);
  },

  'rejects a schema-shaped context skill ref containing traversal dots'() {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflow = required(candidate.workflows.information_research_light, 'research workflow');
    const stage = required(workflow.stages[0], 'research stage');
    setFixtureField(stage, 'context_skill_refs', ['.codex/skills/a..b/SKILL.md']);
    expect(() => validateRuntimeConfigSource(candidate)).toThrow(
      `workflow information_research_light stage ${stage.id} has an unsafe context skill ref`,
    );
  },

  'rejects a literal credential in a schema-permitted dynamic role key'() {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const team = required(candidate.teams['default-development'], 'development team');
    setFixtureField(team.roles, 'token', 'not-an-opaque-secret');
    expect(() => validateRuntimeConfigSource(candidate)).toThrow(
      '$.teams.default-development.roles.token must be an opaque secret reference',
    );
  },

  async 'loads and compiles legacy workflow configuration without the new prewrite stage for read-only inspection'() {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));
    const workflowIds = ['implementation_new', 'implementation_change', 'bug_fix', 'task_execution'];

    for (const workflowId of workflowIds) {
      const workflow = required(candidate.workflows[workflowId], workflowId);

      const developer = required(
        workflow.stages.find((stage) => stage.kind === 'develop'),
        'developer',
      );

      setFixtureField(
        workflow,
        'stages',
        workflow.stages.filter((stage) => stage.id !== 'review_source_prewrite'),
      );
      setFixtureField(
        workflow,
        'edges',
        workflow.edges.filter(([from, to]) => from !== 'review_source_prewrite' && to !== 'review_source_prewrite'),
      );
      setFixtureField(developer, 'required_after', ['synthesize_task']);
      setFixtureField(workflow, 'edges', [...workflow.edges, ['synthesize_task', developer.id]]);
    }

    const legacyConfig = loadRuntimeConfig(await fixtureRoot(stringifyYaml(candidate)));

    for (const workflowId of workflowIds) {
      for (const risks of [[], ['high']]) {
        const compiled = compileDevelopmentWorkflow(legacyConfig, 'default-development', workflowId, risks);
        expect(compiled.waves.flat().some((stage) => stage.id === 'review_source_prewrite')).toBe(false);
      }
    }
  },

  async 'rejects a read-only bypass shape when security filter moved to the whole stage'() {
    const candidate = mutableClone(parseRuntimeConfigYaml(authorityText));

    const stage = required(
      required(candidate.workflows.implementation_new, 'implementation workflow').stages.find(
        (value) => value.id === 'review_source_prewrite',
      ),
      'prewrite stage',
    );

    setFixtureField(stage, 'risk_flags', ['security', 'data_loss', 'migration', 'high']);
    Reflect.deleteProperty(
      required(
        stage.assignments.find((assignment) => assignment.role === 'security-prewriter'),
        'security prewriter',
      ),
      'risk_flags',
    );
    const root = await fixtureRoot(stringifyYaml(candidate));
    expect(() => loadRuntimeConfig(root)).toThrow(
      /permits only the exact configured read-only source planner|cannot produce its stage artifacts/,
    );
  },

  async 'rejects unknown fields, malformed scalars, unsafe paths, and literal credentials'() {
    await expectYamlFailure((yaml) => yaml + '\nunknown_setting: true\n', /additional properties|validation failed/i);

    for (const [needle, inserted] of [
      ['  checkpoint_name: resume.json', '  derived_root: .planning/agent-flow'],
      [/^  processing_scope: .+$/m, '  shared_path_keys: []'],
      [/^    delivery_group: .+$/m, '    dashboard_port: 6422'],
      ['      mutation_scope: repository_source', '      ponytail: full'],
      ['observability:\n', '  schema: AgentTracePolicy/v1\n  capture_payloads: false\n  trace_fields: []'],
    ] as const) {
      await expectYamlFailure((yaml) => {
        expect(yaml).not.toContain(inserted);
        const transformed = yaml.replace(needle, (matched) => matched.trimEnd() + '\n' + inserted + '\n');
        expect(transformed).toContain(inserted);

        return transformed;
      }, /additional properties|validation failed/i);
    }

    await expectYamlFailure((yaml) => {
      const config = malformedJson(parseRuntimeConfigYaml(yaml));
      setMalformedPath(config, ['work_items', 'types', 'epic'], { level: 0, child_kinds: [] });

      return stringifyYaml(config, { lineWidth: 0 });
    }, /additional properties|validation failed/i);
    await expectYamlFailure(
      (yaml) => yaml.replace(/config_revision: \d+/, 'config_revision: wrong'),
      /integer|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('sidecar: AGENT.sidecar.md', 'sidecar: ../AGENT.sidecar.md'),
      /repository-relative|unsafe path/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace(/(\r?\n)    schema_text:/, '$1    actions: []$1    schema_text:'),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace(/(\r?\n)    sandbox:/, '$1      require_result: true$1    sandbox:'),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) =>
        yaml.replace(
          /(\r?\n)    hitl:/,
          '$1    memory:$1      store_id: candidate-storage$1      provider: libsql$1    hitl:',
        ),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace(/(\r?\n)governance:/, '$1secrets:$1  references: []$1governance:'),
      /additional properties|validation failed/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('description: Configured develop role.', 'description: token=PLAINTEXT'),
      /opaque secret|literal|credential/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('description: Configured develop role.', 'description: Bearer AbCdEfGh'),
      /opaque secret|literal|credential/i,
    );
    await expectYamlFailure(
      (yaml) => yaml.replace('https://', 'https://user:password@'),
      /opaque secret|literal|credential/i,
    );
  },

  async 'removed component settings are absent and not needed by any consumer'() {
    const removed = [
      'config/agent-profiles.v1.json',
      'config/authorization/cedar-policy.v1.cedar',
      'config/authorization/cedar-schema.v1.json',
      'config/governance/edictum-policy.v1.json',
      'config/integrations/edictum-workflow.v1.yml',
      'config/orchestration/mastra-policy.v1.json',
      'config/platform-knowledge.sources.json',
      'config/runtime-operations.v1.json',
    ];

    for (const removedPath of removed) {
      await Promise.resolve(
        expect(readFile(path.join(packageRoot, removedPath))).rejects.toMatchObject({ code: 'ENOENT' }),
      );
    }

    expect(loadRuntimeConfig(repositoryRoot).authorization.cedar.policy).toContain('permit');
  },
};
