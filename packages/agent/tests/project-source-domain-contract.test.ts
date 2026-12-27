import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'bun:test';
import { stringify } from 'yaml';
import { parseRuntimeConfigDocument, validateRuntimeConfig } from '../src/config/runtime-config.ts';
import { prepareVidaProjectConfiguration } from '../src/config/project-layout.ts';
import {
  composeProjectConfigurationInputs,
  parseProjectConfiguration,
  splitRuntimeConfig,
  type ProjectConfiguration,
} from '../src/config/project-configuration.ts';
import { LEGACY_RUNTIME_CONFIGURATION_PATH, PROJECT_CONFIGURATION_PATHS } from '../src/config/project-paths.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const candidateRoot = path.resolve(packageRoot, '../..');

const original = validateRuntimeConfig(
  parseRuntimeConfigDocument(readFileSync(path.join(candidateRoot, 'agent-runtime.config.v1.yaml'), 'utf8')),
  undefined,
  LEGACY_RUNTIME_CONFIGURATION_PATH,
);

const sourceTail = '#research_decision.registry.instructions.';

type ProjectConfigurationInputs = {
  readonly project: string;
  readonly agents: string;
  readonly flows: string;
};

const prepared = prepareVidaProjectConfiguration(original);
const legacy = splitRuntimeConfig(original, LEGACY_RUNTIME_CONFIGURATION_PATH);
const legacyInputs = asInputs(legacy);

describe('project instruction source domains', () => {
  test('project layout relocates managed profile paths and preserves product paths under the same prefix', () => {
    const overrides = {
      code_root: '.agent/work/source',
      wiki_path: 'AGENT.sidecar.md',
      wiki_root: '.agent/work/wiki',
      ledger_root: '.agent/work/ledger',
      documentation_map_path: '.agent/work-copy/map.md',
    };

    const projects = original.projects.map((project, index) =>
      index === 0 ? { ...project, path_overrides: overrides } : project,
    );

    const result = prepareVidaProjectConfiguration({ ...original, projects });
    expect(result.config.projects[0]?.path_overrides).toEqual({
      ...overrides,
      wiki_path: '.vida/AGENT.sidecar.md',
      ledger_root: '.vida/work/ledger',
    });
  });

  test('round-trips genuine legacy and prepared .vida instructions through real split and composition', () => {
    expect(legacy.project.research_decision.registry.instructions).toEqual(
      original.research_decision.registry.instructions,
    );
    const legacyParsed = parseProjectConfiguration(legacyInputs, undefined, LEGACY_RUNTIME_CONFIGURATION_PATH);
    expect(legacyParsed.config).toEqual(original);
    expect(
      composeProjectConfigurationInputs(legacyInputs, undefined, LEGACY_RUNTIME_CONFIGURATION_PATH).config,
    ).toEqual(original);

    const preparedInstructions = prepared.documents.project.research_decision.registry.instructions;
    expect(preparedInstructions.length).toBeGreaterThan(0);
    preparedInstructions.forEach((instruction, index) => {
      expect(instruction.source_path).toBe(PROJECT_CONFIGURATION_PATHS.project + sourceTail + index);
    });
    const parsed = parseProjectConfiguration(prepared.inputs, undefined, PROJECT_CONFIGURATION_PATHS.project);
    const composed = composeProjectConfigurationInputs(prepared.inputs, undefined, PROJECT_CONFIGURATION_PATHS.project);
    expect(parsed.config).toEqual(prepared.config);
    expect(composed.config).toEqual(prepared.config);
    expect(splitRuntimeConfig(prepared.config, PROJECT_CONFIGURATION_PATHS.project)).toEqual(prepared.documents);
  });

  test('accepts each domain only when it is the explicitly selected source', () => {
    const vidaInputs = prepared.inputs;

    expect(() => parseProjectConfiguration(legacyInputs, undefined, LEGACY_RUNTIME_CONFIGURATION_PATH)).not.toThrow();
    expect(() => parseProjectConfiguration(vidaInputs, undefined, PROJECT_CONFIGURATION_PATHS.project)).not.toThrow();
    expect(() => parseProjectConfiguration(legacyInputs, undefined, PROJECT_CONFIGURATION_PATHS.project)).toThrow(
      /source binding is invalid/,
    );
    expect(() => parseProjectConfiguration(vidaInputs, undefined, LEGACY_RUNTIME_CONFIGURATION_PATH)).toThrow(
      /source binding is invalid/,
    );
  });

  test('rejects mixed, stale, foreign, wrong-index and suffix-traversal source bindings', () => {
    const inputs = prepared.documents;
    const first = inputs.project.research_decision.registry.instructions[0];

    if (first === undefined) throw new Error('Expected a configured instruction row.');

    for (const source_path of [
      LEGACY_RUNTIME_CONFIGURATION_PATH + sourceTail + '0',
      PROJECT_CONFIGURATION_PATHS.project + sourceTail + '64',
      '.other/project.yaml' + sourceTail + '0',
      '.vida/project.yaml/../project.yaml' + sourceTail + '0',
    ]) {
      const candidate = withInstruction({ source_path });
      expect(
        () => parseProjectConfiguration(candidate, undefined, PROJECT_CONFIGURATION_PATHS.project),
        source_path,
      ).toThrow();
    }

    const valid = withInstruction({ source_path: PROJECT_CONFIGURATION_PATHS.project + sourceTail + '0' });
    expect(() => parseProjectConfiguration(valid, undefined, LEGACY_RUNTIME_CONFIGURATION_PATH)).toThrow(
      /source binding is invalid/,
    );
    expect(first.source_path).toBe(PROJECT_CONFIGURATION_PATHS.project + sourceTail + '0');
  });

  test('rejects stale instruction content digests after otherwise valid source binding', () => {
    const invalid = withInstruction({ source_sha256: '0'.repeat(64) });

    expect(() => parseProjectConfiguration(invalid, undefined, PROJECT_CONFIGURATION_PATHS.project)).toThrow(
      /instruction source digest is stale/,
    );
  });

  test('pins the complete canonical schema bytes to the schema activated by the validator', () => {
    const schemaBytes = readFileSync(path.join(packageRoot, 'schemas/agent-runtime-config.v1.schema.json'));
    const source = readFileSync(path.join(packageRoot, 'src/config/runtime-config-model.ts'), 'utf8');
    const pin = source.match(/const CONFIG_SCHEMA_SHA256 = '([0-9a-f]{64})';/u)?.[1];

    if (pin === undefined) throw new Error('Runtime schema digest pin is missing.');
    expect(createHash('sha256').update(schemaBytes).digest('hex')).toBe(pin);
  });
});

function asInputs(documents: ProjectConfiguration): ProjectConfigurationInputs {
  return {
    project: stringify(documents.project, { lineWidth: 0 }),
    agents: stringify(documents.agents, { lineWidth: 0 }),
    flows: stringify(documents.flows, { lineWidth: 0 }),
  };
}

function withInstruction(change: { source_path: string } | { source_sha256: string }): ProjectConfigurationInputs {
  const project = prepared.documents.project;
  const { digest: _digest, ...registry } = project.research_decision.registry;

  const instructions = registry.instructions.map((instruction, index) =>
    index === 0 ? { ...instruction, ...change } : instruction,
  );

  const body = { ...registry, instructions };

  const changed = {
    ...project,
    research_decision: {
      ...project.research_decision,
      registry: { ...body, digest: canonicalJsonDigest(body) },
    },
  };

  return { ...prepared.inputs, project: stringify(changed, { lineWidth: 0 }) };
}
