import { expect } from 'bun:test';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { expectReturned } from './expect-rejection.ts';
import { buildDevelopmentTaskPacket, loadRuntimeConfig, validateRuntimeConfig } from '../../src/index.ts';
import type { FlowIntent, WorkItemKind } from '../../src/config/runtime-config.ts';
import { buildDevelopmentTaskPacket as buildDevelopmentTaskPacketSource } from '../../src/orchestration/mastra-boundary.ts';
import type { DevelopmentTaskPacketInput } from '../../src/orchestration/mastra-boundary.ts';
import type {} from '../../src/orchestration/mastra-boundary.ts';
import {
  loadRuntimeConfig as loadRuntimeConfigSource,
  parseRuntimeConfigYaml,
} from '../../src/config/runtime-config.ts';
import {
  packageRoot,
  repositoryRoot,
  required,
  malformedJson,
  setMalformedPath,
  malformedPath,
  requiredStringArray,
  unknownArray,
  schemaRequiredFields,
  fixtureProject,
  configuredOperationVariant,
} from './runtime-config-yaml-fixtures.ts';

export function packetInput(overrides: Partial<DevelopmentTaskPacketInput> = {}): DevelopmentTaskPacketInput {
  const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
  const workflowId = overrides.workflow_id ?? 'bug_fix';
  const riskFlags = overrides.risk_flags ?? [];

  interface WorkflowKindLookup {
    [workflowId: string]: WorkItemKind;
  }

  interface WorkflowIntentLookup {
    [workflowId: string]: FlowIntent;
  }

  const workflowKinds: WorkflowKindLookup = {
    bug_fix: 'bug',
    task_execution: 'task',
    implementation_change: 'story',
    implementation_new: 'feature',
  };

  const workflowIntents: WorkflowIntentLookup = {
    bug_fix: 'bug_fix',
    task_execution: 'task_execution',
    implementation_change: 'implementation_change',
    implementation_new: 'implementation_new',
  };

  const workItem = {
    kind: required(workflowKinds[workflowId], `work item kind for ${workflowId}`),
    intent: required(workflowIntents[workflowId], `workflow intent for ${workflowId}`),
    project: fixtureProject(config),
    risk_flags: [...riskFlags],
    labels: [],
  };

  return {
    packet_id: 'packet-default',
    work_item_id: 'work-default',
    team_id: 'default-development',
    workflow_id: workflowId,
    work_item: workItem,
    attempt: 1,
    risk_flags: riskFlags,
    objective: 'Complete the configured work.',
    acceptance: ['The focused acceptance passes.'],
    in_scope: ['agent-runtime.config.v1.yaml'],
    out_of_scope: [],
    owned_paths: [
      'agent-runtime.config.v1.yaml',
      'agent-runtime-new/src/orchestration/mastra-boundary.ts',
      'agent-runtime-new/TESTING.md',
    ],
    affected_symbols: [],
    skill_refs: ['skill://gsd-fast'],
    documentation_refs: ['agent-runtime-new/TESTING.md#Artifact contract tests'],
    code_evidence_refs: ['agent-runtime.config.v1.yaml'],
    research_artifact_refs: workflowId === 'task_execution' ? [] : ['artifact://research/research/' + 'a'.repeat(64)],
    diagnostics: [],
    failed_approaches: [],
    prohibited_patterns: [],
    implementation_constraints: ['Modify only owned paths.'],
    security_constraints: [],
    expected_tests: ['bun test tests/runtime-config-yaml.test.ts'],
    delivery_conditions: ['All configured gates pass.'],
    source_revision: 'git:test',
    lease_expires_at: new Date(Date.now() + 60_000).toISOString(),
    ...overrides,
  };
}

export const packetCases = {
  async 'packet builder accepts another configured read-only profile'() {
    const current = await configuredOperationVariant('buildDevelopmentTaskPacket', 'profile', 'web-researcher');
    const packet = expectReturned(() => buildDevelopmentTaskPacketSource(current, packetInput()));
    expect(packet).not.toBeNull();
    expect(packet).toBeTypeOf('object');
    expect(packet.schema).toBe('DevelopmentTaskPacket/v1');
  },
  async 'packet builder rejects a non-read-only tool policy even with no mutation scope'() {
    const current = await configuredOperationVariant('buildDevelopmentTaskPacket', 'profile', 'reviewer-correctness');
    expect(() => buildDevelopmentTaskPacketSource(current, packetInput())).toThrow(
      'configured operation profile is unavailable: buildDevelopmentTaskPacket',
    );
  },
  'packet builder rejects an unavailable team and malformed lists after registry validation'() {
    const sourceConfig = expectReturned(() => loadRuntimeConfigSource(repositoryRoot));
    expect(() => buildDevelopmentTaskPacketSource(sourceConfig, packetInput({ team_id: 'missing-team' }))).toThrow(
      /packet team is unavailable/,
    );
    expect(() => buildDevelopmentTaskPacketSource(sourceConfig, packetInput({ acceptance: [''] }))).toThrow(
      /packet acceptance/,
    );
  },
  'binds packet workflow, work item selection, and risk flags'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(() =>
      buildDevelopmentTaskPacket(
        config,
        packetInput({
          work_item: {
            kind: 'feature',
            intent: 'implementation_new',
            project: fixtureProject(config),
            risk_flags: [],
            labels: [],
          },
        }),
      ),
    ).toThrow(/not bound/);
    expect(() =>
      buildDevelopmentTaskPacket(
        config,
        packetInput({
          work_item: {
            kind: 'bug',
            intent: 'bug_fix',
            project: fixtureProject(config),
            risk_flags: ['security'],
            labels: [],
          },
        }),
      ),
    ).toThrow(/risk flags are not bound/);
  },

  'rejects sensitive packet text and unsafe owned paths'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(() => buildDevelopmentTaskPacket(config, packetInput({ out_of_scope: ['token:abc'] }))).toThrow(
      /sensitive material/,
    );
    expect(() => buildDevelopmentTaskPacket(config, packetInput({ out_of_scope: ['"password":"TOPSECRET"'] }))).toThrow(
      /sensitive material/,
    );
    expect(() =>
      buildDevelopmentTaskPacket(config, packetInput({ implementation_constraints: ['api_key=abc'] })),
    ).toThrow(/sensitive material/);

    for (const sensitive of [
      'x-amz-signature=abc123',
      'https://example.test/callback?access_token=abc123',
      'oauth_code=abc123',
      'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.signature123',
    ]) {
      expect(() => buildDevelopmentTaskPacket(config, packetInput({ out_of_scope: [sensitive] }))).toThrow(
        /sensitive material/,
      );
    }

    for (const ownedPath of [
      '../outside',
      'CON',
      'notes.',
      'drive:file',
      'wild*card',
      '.git/config',
      '.GIT/hooks/pre-commit',
      'CONIN$',
      'CONOUT$',
      'CLOCK$',
      'COM¹',
      'LPT³',
    ]) {
      expect(() => buildDevelopmentTaskPacket(config, packetInput({ owned_paths: [ownedPath] }))).toThrow(
        /repository-relative/,
      );
    }
  },

  'requires digest-bound research artifact references'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    expect(() =>
      buildDevelopmentTaskPacket(config, packetInput({ research_artifact_refs: ['ResearchResult/v1#research'] })),
    ).toThrow(/digest-bound/);
    expect(
      buildDevelopmentTaskPacket(
        config,
        packetInput({ research_artifact_refs: ['artifact://research/research/' + 'a'.repeat(64)] }),
      ).research_artifact_refs,
    ).toHaveLength(1);

    for (const id of ['Research', 'research~draft']) {
      expect(() =>
        buildDevelopmentTaskPacket(
          config,
          packetInput({ research_artifact_refs: ['artifact://research/' + id + '/' + 'a'.repeat(64)] }),
        ),
      ).toThrow(/digest-bound/);
    }
  },

  async 'root and template bind research roles and stages to complete executable schemas'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));

    const template = parseRuntimeConfigYaml(
      (await readFile(path.join(packageRoot, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8'))
        .replaceAll('{{BUNDLE}}', 'runtime')
        .replaceAll('{{REPOSITORY}}', 'example-repository')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'EXAMPLEREPOSITORY')
        .replaceAll('{{PROJECT}}', 'example-project')
        .replaceAll('{{PRODUCT_PREFIX}}', 'EXAMPLEPROJECT'),
    );

    for (const current of [config, template]) {
      for (const [id, name] of [
        ['ResearchResult/v1', 'research-result'],
        ['ResearchSynthesis/v1', 'research-synthesis'],
      ] as const) {
        const contract = required(current.artifact_contracts[id], `contract ${id}`);

        const schemaRequired = schemaRequiredFields(
          await readFile(path.join(packageRoot, 'schemas', name + '.v1.schema.json'), 'utf8'),
        );

        expect([...contract.required_fields].sort((a, b) => a.localeCompare(b))).toEqual(
          [...schemaRequired].sort((a, b) => a.localeCompare(b)),
        );
        const drifted = malformedJson(current);
        const driftedFieldsValue = malformedPath(drifted, ['artifact_contracts', id, 'required_fields']);
        requiredStringArray(driftedFieldsValue, `${id}.required_fields`);
        const driftedFields = unknownArray(driftedFieldsValue, `${id}.required_fields`);
        driftedFields.pop();
        expect(() => validateRuntimeConfig(drifted)).toThrow(/implemented boundary/);
      }

      expect(current.artifact_contracts['ResearchArtifact/v1']).toBeUndefined();
      expect(current.artifact_contracts['ResearchBundle/v1']).toBeUndefined();

      for (const workflow of Object.values(current.workflows)) {
        for (const stage of workflow.stages) {
          if (stage.kind === 'research') expect(stage.produces).toEqual(['ResearchResult/v1']);

          if (stage.consumes.includes('ResearchResult/v1')) expect(stage.produces).toContain('ResearchSynthesis/v1');
        }
      }

      for (const retired of ['ResearchArtifact/v1', 'ResearchBundle/v1']) {
        const invalid = malformedJson(current);
        setMalformedPath(invalid, ['artifact_contracts', retired], { schema: retired, required_fields: ['schema'] });
        expect(() => validateRuntimeConfig(invalid)).toThrow(/no executable boundary/);
      }
    }
  },
  'contains only final v1 identities'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const contracts = config.artifact_contracts;
    expect(Object.keys(contracts).every((id) => id.endsWith('/v1'))).toBe(true);
    expect(Object.entries(contracts).every(([id, contract]) => id === contract.schema)).toBe(true);
  },

  'developer packet carries research, failures, tests, ownership, and delivery conditions'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const contracts = config.artifact_contracts;
    const fields = new Set(required(contracts['DevelopmentTaskPacket/v1'], 'packet contract').required_fields);

    for (const field of [
      'acceptance',
      'risk_flags',
      'owned_paths',
      'skill_refs',
      'documentation_refs',
      'code_evidence_refs',
      'research_artifact_refs',
      'diagnostics',
      'failed_approaches',
      'prohibited_patterns',
      'expected_tests',
      'delivery_conditions',
      'source_revision',
      'lease_expires_at',
    ])
      expect(fields.has(field)).toBe(true);
  },

  'defines validator, tester, failure, and delivery handoffs'() {
    const config = expectReturned(() => loadRuntimeConfig(repositoryRoot));
    const contracts = config.artifact_contracts;

    for (const id of [
      'FailureArtifact/v1',
      'ValidationReceipt/v1',
      'TesterInstruction/v1',
      'TestReceipt/v1',
      'DeliveryInstruction/v1',
      'DeliveryReceipt/v1',
    ])
      expect(contracts[id]).toBeDefined();
  },
};
