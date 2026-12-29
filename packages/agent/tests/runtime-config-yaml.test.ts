import { afterAll, describe, expect, spyOn, test } from 'bun:test';
import { rejectionReason } from './helpers/expect-rejection.ts';
import { readFile, rm, writeFile } from 'node:fs/promises';
import { Workflow } from '@mastra/core/workflows';
import path from 'node:path';
import { stringify as stringifyYaml } from 'yaml';
import { expectReturned } from './helpers/expect-rejection.ts';
import { loadRuntimeConfig, runtimeConfigDigest } from '../src/index.ts';
import { buildDevelopmentTaskPacket as buildDevelopmentTaskPacketSource } from '../src/orchestration/mastra-boundary.ts';
import {
  loadRuntimeConfig as loadRuntimeConfigSource,
  parseRuntimeConfigYaml,
  requireConfiguredOperation,
  validateRuntimeConfig,
  validateWorkflowConfiguration,
  selectWorkflow as selectWorkflowSource,
} from '../src/config/runtime-config.ts';
import {
  temporaryRoots,
  authorityText,
  repositoryRoot,
  required,
  fixtureProject,
  setFixtureField,
  applyBindingMismatch,
  mutableClone,
  mutableJsonConfigClone,
  fixtureRoot,
  configuredOperationVariant,
} from './helpers/runtime-config-yaml-fixtures.ts';
import { authorityCases } from './helpers/runtime-config-yaml-authority.ts';
import { profileCases } from './helpers/runtime-config-yaml-profiles.ts';
import { workflowCases } from './helpers/runtime-config-yaml-workflow.ts';
import { toolCases } from './helpers/runtime-config-yaml-tools.ts';
import { packetInput, packetCases } from './helpers/runtime-config-yaml-packets.ts';
import { retryCases } from './helpers/runtime-config-yaml-retry.ts';
import { deliveryCases } from './helpers/runtime-config-yaml-delivery.ts';
import { configuredMastraUnitExecutionFixture, dispatchCases } from './helpers/runtime-config-yaml-dispatch.ts';
import { libSqlCases } from './helpers/runtime-config-yaml-libsql.ts';

function researchFlow() {
  const config = mutableClone(parseRuntimeConfigYaml(authorityText));
  const workflow = required(config.workflows.information_research_light, 'research workflow');

  const root = required(
    workflow.stages.find((stage) => stage.id === workflow.entry_stage),
    'research entry',
  );

  const join = required(
    workflow.stages.find((stage) => stage.id === 'synthesize_research'),
    'synthesis',
  );

  return { config, workflow, root, join };
}

test('rejects remote knowledge before unsafe repository paths and local sources after them', () => {
  const config = mutableClone(parseRuntimeConfigYaml(authorityText));
  const source = required(config.knowledge.sources[0], 'knowledge source');
  const markers = config.repository.root_markers;
  setFixtureField(config.repository, 'root_markers', ['../outside']);
  setFixtureField(source, 'kind', 'official');
  setFixtureField(source, 'location', 'http://example.test');

  expect(() => validateRuntimeConfig(config)).toThrow('knowledge source ' + source.id + ' is not HTTPS');

  setFixtureField(source, 'kind', 'local');
  setFixtureField(source, 'location', '../source');
  expect(() => validateRuntimeConfig(config)).toThrow('repository marker ../outside contains an unsafe path segment');

  setFixtureField(config.repository, 'root_markers', markers);
  expect(() => validateRuntimeConfig(config)).toThrow(
    'knowledge source ' + source.id + ' contains an unsafe path segment',
  );
});

test('workflow artifacts cannot cross sibling branches before they join', () => {
  const { config, workflow, root, join } = researchFlow();
  const producer = { ...root, id: 'producer', required_after: [root.id] };
  const sibling = { ...root, id: 'sibling', required_after: [root.id], produces: [] };
  setFixtureField(root, 'produces', []);
  setFixtureField(join, 'required_after', [sibling.id, producer.id]);
  setFixtureField(workflow, 'stages', [join, sibling, producer, root]);
  setFixtureField(workflow, 'edges', [
    [root.id, producer.id],
    [root.id, sibling.id],
    [producer.id, join.id],
    [sibling.id, join.id],
  ]);
  expect(() => validateWorkflowConfiguration(config)).not.toThrow();
  setFixtureField(join, 'required_after', [sibling.id]);
  setFixtureField(
    workflow,
    'edges',
    workflow.edges.filter(([from]) => from !== producer.id),
  );
  expect(() => validateWorkflowConfiguration(config)).toThrow(/ResearchResult.*without a causal producer/u);
  setFixtureField(join, 'required_after', [root.id]);
  setFixtureField(workflow, 'edges', [
    [root.id, join.id],
    [root.id, producer.id],
    [root.id, sibling.id],
  ]);
  expect(() => validateWorkflowConfiguration(config)).toThrow(/ResearchResult.*before it is produced/u);
});

test('workflow admission rejects a prerequisite removed after ordering', () => {
  const { config, workflow, root, join } = researchFlow();
  const extra = { ...root, id: 'extra', required_after: [root.id], produces: [] };
  setFixtureField(workflow, 'stages', [root, extra, join]);
  setFixtureField(workflow, 'edges', [...workflow.edges, [root.id, extra.id], [extra.id, join.id]]);
  setFixtureField(join, 'required_after', [root.id, extra.id]);
  const consumes = join.consumes;
  Object.defineProperty(join, 'consumes', {
    get() {
      setFixtureField(join, 'required_after', [root.id]);

      return consumes;
    },
  });
  expect(() => validateWorkflowConfiguration(config)).toThrow(/workflow prerequisites changed/u);
});

test('deep workflows report an unreachable stage without exhausting the stack', () => {
  const { config, workflow, root, join } = researchFlow();

  const chain = Array.from({ length: 30000 }, (_, i) => ({
    ...root,
    id: 'hop' + i,
    required_after: [i ? 'hop' + (i - 1) : root.id],
    produces: [],
  }));

  setFixtureField(join, 'required_after', [chain.at(-1)!.id]);
  setFixtureField(workflow, 'stages', [root, ...chain, join, { ...root, id: 'isolated' }]);
  setFixtureField(
    workflow,
    'edges',
    [...chain, join].map((stage) => [stage.required_after[0]!, stage.id]),
  );
  expect(() => validateWorkflowConfiguration(config)).toThrow(/cyclic or has unreachable stages/u);
});

function registerCases(cases: Record<string, () => void | Promise<void>>, timeout?: number) {
  for (const [title, run] of Object.entries(cases)) test(title, run, timeout);
}

test('loaded config digest rejects new inherited hooks after caching without invoking accessors', async () => {
  const root = await fixtureRoot();

  const loaded = loadRuntimeConfig(root),
    original = runtimeConfigDigest(loaded);

  expect(Object.isFrozen(loaded)).toBe(true);
  expect(runtimeConfigDigest(loaded)).toBe(original);

  for (const prototype of [Array.prototype, Object.prototype]) {
    for (const accessor of [false, true]) {
      const previous = Object.getOwnPropertyDescriptor(prototype, 'toJSON');

      let reads = 0,
        rejected;

      try {
        Object.defineProperty(
          prototype,
          'toJSON',
          accessor
            ? {
                configurable: true,
                get() {
                  reads += 1;

                  return () => null;
                },
              }
            : {
                configurable: true,
                value() {
                  reads += 1;

                  return null;
                },
              },
        );

        try {
          runtimeConfigDigest(loaded);
        } catch (error) {
          rejected = error instanceof Error ? error : new Error(String(error));
        }
      } finally {
        if (previous) Object.defineProperty(prototype, 'toJSON', previous);
        else Reflect.deleteProperty(prototype, 'toJSON');
      }

      expect(rejected?.message).toContain('serialization hook');
      expect(reads).toBe(0);
      expect(runtimeConfigDigest(loaded)).toBe(original);
    }
  }
});

test('config digest keeps mutable callers and fresh YAML revisions current', async () => {
  const root = await fixtureRoot();

  const first = loadRuntimeConfig(root),
    firstDigest = runtimeConfigDigest(first);

  const mutable = mutableJsonConfigClone(first);
  expect(runtimeConfigDigest(mutable)).toBe(firstDigest);
  setFixtureField(mutable, 'config_revision', mutable.config_revision + 1);
  expect(runtimeConfigDigest(mutable)).not.toBe(firstDigest);
  const yaml = await readFile(path.join(root, 'agent-runtime.config.v1.yaml'), 'utf8');
  await writeFile(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    yaml.replace(/config_revision: \d+/, `config_revision: ${first.config_revision + 1}`),
  );
  const current = loadRuntimeConfig(root);
  expect(current).not.toBe(first);
  expect(current.config_revision).toBe(first.config_revision + 1);
  expect(runtimeConfigDigest(current)).not.toBe(firstDigest);
  expect(runtimeConfigDigest(first)).toBe(firstDigest);
});

afterAll(async () => {
  await Promise.all(temporaryRoots.map((root) => rm(root, { recursive: true, force: true })));
}, 300_000);

describe('one strict YAML authority', () => {
  registerCases(authorityCases);
});

describe('profiles, work items, teams, and workflow graphs', () => {
  registerCases(profileCases);

  test.each([
    ['missing', null],
    ['tool', 'runtime.write'],
    ['governance_stage', 'source-write'],
    ['evidence_class', 'Runtime'],
    ['profile', 'researcher'],
  ])('direct workflow selection rejects incompatible %s operation declaration', async (field, value) => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const current = await configuredOperationVariant('selectWorkflow', field, value);
    expect(() =>
      selectWorkflowSource(current, {
        team: 'default-development',
        kind: 'bug',
        intent: 'bug_fix',
        project: fixtureProject(config),
        risk_flags: [],
        labels: [],
      }),
    ).toThrow(/configured operation.*unavailable: selectWorkflow/);
  });
  test.each([
    ['missing', 'unregistered', 'runtime.read', 'read-evidence', 'Decision'],
    ['tool', 'selectWorkflow', 'runtime.write', 'read-evidence', 'Decision'],
    ['stage', 'selectWorkflow', 'runtime.read', 'source-write', 'Decision'],
    ['evidence', 'selectWorkflow', 'runtime.read', 'read-evidence', 'Runtime'],
  ] as const)('operation lookup rejects %s mismatch', (_kind, id, tool, stage, evidence) => {
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));
    expect(() => requireConfiguredOperation(sourceConfig, id, tool, stage, evidence)).toThrow(
      'configured operation is unavailable: ' + id,
    );
  });
  test.each([
    ['team', 'shadow-development'],
    ['work_item_kinds', ['feature']],
    ['intents', ['implementation_change']],
    ['projects', undefined],
    ['risks', ['security']],
    ['labels', ['urgent']],
  ] as const)('workflow selection skips a higher-priority binding with mismatched %s', async (field, value) => {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const document = mutableClone(parseRuntimeConfigYaml(authorityText));
    setFixtureField(
      document.teams,
      'shadow-development',
      mutableClone(required(document.teams['default-development'], 'default team')),
    );

    const shadowBinding = mutableClone(
      required(
        document.workflow_bindings.find((binding) => binding.id === 'bug-default'),
        'bug binding',
      ),
    );

    setFixtureField(shadowBinding, 'id', 'shadow-bug');
    setFixtureField(shadowBinding, 'priority', 5);
    applyBindingMismatch(shadowBinding, field, value, document);
    setFixtureField(document, 'workflow_bindings', [...document.workflow_bindings, shadowBinding]);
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
    ).toBe('bug-default');
  });

  registerCases(workflowCases);

  registerCases(toolCases);
});

describe('final v1 artifact contracts', () => {
  test.each([
    ['missing', null],
    ['tool', 'runtime.write'],
    ['governance_stage', 'source-write'],
    ['evidence_class', 'Runtime'],
    ['profile', 'executor'],
  ])('packet builder rejects incompatible %s operation declaration', async (field, value) => {
    const current = await configuredOperationVariant('buildDevelopmentTaskPacket', field, value);
    expect(() => buildDevelopmentTaskPacketSource(current, packetInput())).toThrow(
      /configured operation.*unavailable: buildDevelopmentTaskPacket/,
    );
  });

  registerCases(packetCases);

  registerCases(retryCases);

  registerCases(deliveryCases);
});

registerCases(dispatchCases);

test.each([
  [
    'tripwire',
    { status: 'tripwire', tripwire: { reason: 'dependency tripwire fixture' } },
    'workflow tripwire: dependency tripwire fixture',
  ],
  ['suspended', { status: 'suspended' }, 'workflow stopped with status suspended'],
] as const)('public Mastra dispatch preserves dependency %s status', async (_label, result, message) => {
  const createRun = spyOn(Workflow.prototype, 'createRun').mockImplementation(async function (
    this: Workflow,
    ...args: Parameters<Workflow['createRun']>
  ) {
    createRun.mockRestore();
    const run = await this.createRun(...args);
    const start = run.start.bind(run);

    const substitutedStart = spyOn(run, 'start').mockImplementation(async (...startArgs) => {
      try {
        const observed = await start(...startArgs);
        expect(observed.status).toBe('success');

        const substituted = { ...observed };
        Object.assign(substituted, result);

        return substituted;
      } finally {
        substitutedStart.mockRestore();
      }
    });

    return run;
  });

  try {
    const fixture = await configuredMastraUnitExecutionFixture(false);
    const failure = await rejectionReason(fixture.graph.dispatch(fixture.workItem.id));
    expect(failure).toBeInstanceOf(Error);

    if (!(failure instanceof Error)) throw new Error('Expected public dispatch to reject with an Error.');
    expect(failure.message).toContain(message);
    expect(fixture.dispatchedRoles.slice().sort()).toEqual([
      'code-researcher',
      'documentation-researcher',
      'platform-researcher',
      'research-synthesizer',
    ]);
  } finally {
    createRun.mockRestore();
  }
});

registerCases(libSqlCases, 5000);
