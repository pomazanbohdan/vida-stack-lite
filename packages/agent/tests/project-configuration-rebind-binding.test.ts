import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.js';
import { projectInitializationIdentityDigest } from '../src/config/project-activation.js';
import {
  validateProjectInitializationReceipt,
  type ProjectInitializationReceipt,
} from '../src/config/project-initialization-record.js';
import { projectConfigurationInputDigest } from '../src/config/project-configuration-input-boundary.js';
import {
  PROJECT_CONFIGURATION_PATHS,
  PROJECT_WORKSPACE_DATABASE_PATH,
  projectConfigurationRebindPath,
} from '../src/config/project-paths.js';
import type { AgentRuntimeConfig } from '../src/config/runtime-config.js';
import { requireSafeRepositoryAccess, type SafeRepositoryAccess } from '../src/config/safe-repository-access.js';
import {
  assertCurrentProjectConfigurationBinding,
  type ProjectConfigurationInputTexts,
} from '../src/config/project-configuration-rebind.js';
import { configuredTestContext } from './configured-context.ts';

interface ProjectInputSet {
  schema: 'ProjectConfigurationInputSet/v1';
  input_digest: string;
  config_digest: string;
  project: { path: string; text: string; sha256: string };
  agents: { path: string; text: string; sha256: string };
  flows: { path: string; text: string; sha256: string };
}

interface RebindPlan {
  configuration_format: 'project-split-v2';
  baseline_inputs: ProjectInputSet;
  target_inputs: ProjectInputSet;
  operation_id: string;
  repository_root: string;
  repository_id: string;
  project_ids: string[];
  workspace_id: string;
  baseline_yaml: string;
  target_yaml: string;
  baseline_receipt: string;
  old_config_digest: string;
  target_config_digest: string;
  actor: string;
  instruction_ref: string;
  created_at: string;
  initialization_schema_digest: string;
  selector_digest: string;
  bundle_digest: string;
  state_digest: string;
  token: string;
}

interface RebindOperation {
  schema: 'ConfigRebindOperation/v1';
  revision: number;
  phase: 'planned' | 'fenced' | 'applied' | 'abandoned_no_effect';
  maintenance_released: boolean;
  plan_digest: string;
  plan: RebindPlan;
}

interface Fixture {
  root: string;
  access: SafeRepositoryAccess;
  config: AgentRuntimeConfig;
  inputs: ProjectConfigurationInputTexts;
  inputDigest: string;
  receipt: ProjectInitializationReceipt;
  operation: RebindOperation;
}

const { config } = configuredTestContext();
const operationId = 'fixture-rebind';
const workspaceId = 'a'.repeat(64);

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function inputs(prefix: string): ProjectConfigurationInputTexts {
  return {
    project: `project: ${prefix}\n`,
    agents: `agents: ${prefix}\n`,
    flows: `flows: ${prefix}\n`,
  };
}

function inputSet(texts: ProjectConfigurationInputTexts, configDigest: string): ProjectInputSet {
  return {
    schema: 'ProjectConfigurationInputSet/v1',
    input_digest: projectConfigurationInputDigest(texts),
    config_digest: configDigest,
    project: {
      path: PROJECT_CONFIGURATION_PATHS.project,
      text: texts.project,
      sha256: sha256(texts.project),
    },
    agents: {
      path: PROJECT_CONFIGURATION_PATHS.agents,
      text: texts.agents,
      sha256: sha256(texts.agents),
    },
    flows: {
      path: PROJECT_CONFIGURATION_PATHS.flows,
      text: texts.flows,
      sha256: sha256(texts.flows),
    },
  };
}

function receipt(
  configDigest: string,
  inputDigest: string,
  currentConfigDigest: string,
  currentInputDigest: string,
  configurationRebindId: string | null,
): ProjectInitializationReceipt {
  return {
    schema: 'RuntimeInitialization/v2',
    version: 2,
    provenance: 'project-upgrade',
    repository_id: config.repository.repository_id,
    project_ids: config.projects.map((project) => project.project_id).sort(),
    workspace_id: workspaceId,
    workspace_binding_status: 'bound',
    bundle: config.runtime.bundle,
    bundle_digest: sha256('bundle'),
    config_digest: configDigest,
    input_digest: inputDigest,
    current_config_digest: currentConfigDigest,
    current_input_digest: currentInputDigest,
    configuration_rebind_id: configurationRebindId,
    operation_id: 'fixture-upgrade',
    database_path: PROJECT_WORKSPACE_DATABASE_PATH,
    configuration_inputs: {
      project: PROJECT_CONFIGURATION_PATHS.project,
      agents: PROJECT_CONFIGURATION_PATHS.agents,
      flows: PROJECT_CONFIGURATION_PATHS.flows,
    },
    prepared_artifacts: Array.from({ length: 8 }, (_, index) => ({
      path: `runtime/artifact-${index}.json`,
      sha256: sha256(`artifact-${index}`),
    })),
    created_at: '2026-10-10T00:00:00.000Z',
  };
}

function resign(operation: RebindOperation): void {
  operation.plan_digest = canonicalJsonDigest(operation.plan);
}

function persist(root: string, operation: RebindOperation): void {
  const relativePath = projectConfigurationRebindPath(operationId);
  const absolutePath = path.join(root, relativePath);
  mkdirSync(path.dirname(absolutePath), { recursive: true });
  writeFileSync(absolutePath, JSON.stringify(operation));
}

function fixture(): Fixture {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-project-config-rebind-'));
  const access = requireSafeRepositoryAccess(root);
  const baselineTexts = inputs('baseline');
  const targetTexts = inputs('target');
  const targetConfigDigest = canonicalJsonDigest(config);
  const baselineInputSet = inputSet(baselineTexts, targetConfigDigest);
  const targetInputSet = inputSet(targetTexts, targetConfigDigest);

  const baselineReceipt = receipt(
    baselineInputSet.config_digest,
    baselineInputSet.input_digest,
    baselineInputSet.config_digest,
    baselineInputSet.input_digest,
    null,
  );

  const targetReceipt: ProjectInitializationReceipt = {
    ...baselineReceipt,
    current_config_digest: targetInputSet.config_digest,
    current_input_digest: targetInputSet.input_digest,
    configuration_rebind_id: operationId,
  };

  const plan: RebindPlan = {
    configuration_format: 'project-split-v2',
    baseline_inputs: baselineInputSet,
    target_inputs: targetInputSet,
    operation_id: operationId,
    repository_root: root,
    repository_id: config.repository.repository_id,
    project_ids: [...targetReceipt.project_ids],
    workspace_id: workspaceId,
    baseline_yaml: '',
    target_yaml: '',
    baseline_receipt: JSON.stringify(baselineReceipt),
    old_config_digest: baselineInputSet.config_digest,
    target_config_digest: targetInputSet.config_digest,
    actor: 'focused test fixture',
    instruction_ref: 'project configuration rebind contract',
    created_at: '2026-10-10T00:00:00.000Z',
    initialization_schema_digest: sha256('initialization schema'),
    selector_digest: sha256('selector'),
    bundle_digest: sha256('bundle'),
    state_digest: sha256('state'),
    token: '123e4567-e89b-42d3-a456-426614174000',
  };

  const operation: RebindOperation = {
    schema: 'ConfigRebindOperation/v1',
    revision: 2,
    phase: 'applied',
    maintenance_released: true,
    plan_digest: '',
    plan,
  };

  return {
    root,
    access,
    config,
    inputs: targetTexts,
    inputDigest: targetInputSet.input_digest,
    receipt: targetReceipt,
    operation,
  };
}

test('initial activation accepts matching current config and exact input digests', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'vida-project-config-initial-binding-'));

  try {
    const access = requireSafeRepositoryAccess(root);
    const currentInputs = inputs('initial');
    const inputDigest = projectConfigurationInputDigest(currentInputs);
    const configDigest = canonicalJsonDigest(config);
    const currentReceipt = receipt(configDigest, inputDigest, configDigest, inputDigest, null);
    expect(() =>
      assertCurrentProjectConfigurationBinding(access, config, inputDigest, currentReceipt, currentInputs),
    ).not.toThrow();
  } catch (error) {
    console.error(`Retained initial project configuration fixture at ${root}`);
    throw error;
  }

  rmSync(root, { recursive: true, force: true });
});

function withBinding(check: (value: Fixture, verify: () => () => void) => void) {
  const value = fixture();

  const verify = () => {
    resign(value.operation);
    persist(value.root, value.operation);

    return () =>
      assertCurrentProjectConfigurationBinding(
        value.access,
        value.config,
        value.inputDigest,
        value.receipt,
        value.inputs,
      );
  };

  try {
    check(value, verify);
  } catch (error) {
    console.error('Retained project configuration rebind fixture at', value.root);
    throw error;
  }

  rmSync(value.root, { recursive: true, force: true });
}

test('completed project split rebind accepts exact operation, target inputs, and receipt beforeimage', () => {
  withBinding((value, verify) => {
    expect(value.receipt.configuration_rebind_id).toBe(operationId);
    const baselineReceipt: unknown = JSON.parse(value.operation.plan.baseline_receipt);

    if (!isPlainRecord(baselineReceipt)) throw new Error('Expected a receipt beforeimage object');

    const immutableFields = [
      'schema',
      'version',
      'provenance',
      'repository_id',
      'project_ids',
      'workspace_id',
      'bundle',
      'bundle_digest',
      'config_digest',
      'input_digest',
      'operation_id',
      'database_path',
      'configuration_inputs',
      'project',
      'agents',
      'flows',
      'prepared_artifacts',
      'path',
      'sha256',
      'created_at',
    ].sort();

    const expected = sha256(JSON.stringify(value.receipt, immutableFields));
    expect(projectInitializationIdentityDigest(validateProjectInitializationReceipt(baselineReceipt))).toBe(expected);
    expect(projectInitializationIdentityDigest(value.receipt)).toBe(expected);
    expect(verify()).not.toThrow();
  });
});

const denials: [title: string, reason: string, change: (value: Fixture) => void][] = [
  [
    'completed rebind rejects a plan whose operation identity differs from its receipt pointer',
    'operation identity differs',
    (value) => {
      value.operation.plan.operation_id = 'different-operation';
    },
  ],
  [
    'completed rebind rejects repository identity drift even when the plan is rehashed',
    'repository differs',
    (value) => {
      value.operation.plan.repository_id = 'foreign-repository';
    },
  ],
  [
    'completed rebind rejects target input bytes that no longer match their frozen hash',
    'input bytes differ',
    (value) => {
      value.operation.plan.target_inputs.project.text += '# changed\n';
    },
  ],
  [
    'completed rebind rejects a target input digest that does not bind its fixed text set',
    'Project configuration rebind input digest differs',
    (value) => {
      value.operation.plan.target_inputs.input_digest = sha256('different input set');
    },
  ],
  [
    'completed rebind rejects current input text that differs from the frozen target set',
    'Project text inputs differ from rebind target',
    (value) => {
      value.inputs = { ...value.inputs, flows: `${value.inputs.flows}# changed\n` };
    },
  ],
  [
    'completed rebind requires the applied phase',
    'not applied',
    (value) => {
      value.operation.phase = 'fenced';
    },
  ],
  [
    'completed rebind requires maintenance to be released',
    'maintenance is not released',
    (value) => {
      value.operation.maintenance_released = false;
    },
  ],
  [
    'completed rebind rejects a receipt beforeimage whose operation pointer did not advance',
    'operation pointer did not advance',
    (value) => {
      const beforeReceipt: unknown = JSON.parse(value.operation.plan.baseline_receipt);

      if (!isPlainRecord(beforeReceipt)) throw new Error('Expected a receipt beforeimage object');
      beforeReceipt.configuration_rebind_id = operationId;
      value.operation.plan.baseline_receipt = JSON.stringify(beforeReceipt);
    },
  ],
];

test.each(denials)('%s', (_title, reason, change) => {
  withBinding((value, verify) => {
    change(value);
    expect(verify()).toThrow(reason);
  });
});

test('the rebind operation stays under its fixed repository work path', () => {
  expect(projectConfigurationRebindPath(operationId)).toBe(
    '.vida/work/configuration-rebind/fixture-rebind/runtime-config-rebind-operation.v1.json',
  );
});
