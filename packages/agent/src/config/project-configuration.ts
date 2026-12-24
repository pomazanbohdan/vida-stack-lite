import { isPlainRecord } from '../contracts/public-ingress.js';
import {
  LEGACY_RUNTIME_CONFIGURATION_PATH,
  PROJECT_CONFIGURATION_PATHS,
  type RuntimeConfigurationSource,
} from './project-paths.js';

export { PROJECT_CONFIGURATION_PATHS } from './project-paths.js';

import { parseRuntimeConfigDocument, validateRuntimeConfig, type AgentRuntimeConfig } from './runtime-config-model.js';
import { snapshotRuntimeConfig } from './config-json-snapshot-boundary.js';
import { composeDocuments } from './project-configuration-compose-boundary.js';
import { RuntimeConfigError } from './runtime-config-error-boundary.js';
import { isStringValue } from '../contracts/predicate-primitives.js';
import {
  COMPONENT_KEYS,
  projectConfigurationInputDigest,
  type ComponentKey,
} from './project-configuration-input-boundary.js';

const COMPONENT_REFERENCES = Object.freeze({ agents: 'agents.yaml', flows: 'flows.yaml' });

type PartitionedField =
  | 'schema'
  | 'version'
  | 'config_revision'
  | 'agents'
  | 'teams'
  | 'workflows'
  | 'workflow_bindings';

export interface ProjectConfiguration {
  readonly project: Omit<AgentRuntimeConfig, PartitionedField> & {
    readonly schema: 'VidaProjectConfig/v1';
    readonly revision: number;
    readonly components: typeof COMPONENT_REFERENCES;
  };
  readonly agents: Pick<AgentRuntimeConfig, 'agents' | 'teams' | 'config_id'> & {
    readonly schema: 'VidaAgentsConfig/v1';
    readonly revision: number;
  };
  readonly flows: Pick<AgentRuntimeConfig, 'workflows' | 'workflow_bindings' | 'config_id'> & {
    readonly schema: 'VidaFlowsConfig/v1';
    readonly revision: number;
  };
}

interface ComposedProjectConfiguration {
  readonly documents: ProjectConfiguration;
  readonly config: AgentRuntimeConfig;
}

interface ProjectConfigurationComposition extends ComposedProjectConfiguration {
  readonly captured: Readonly<Record<ComponentKey, string>>;
}

export interface ParsedProjectConfiguration extends ComposedProjectConfiguration {
  /** Binds every fixed input path and exact UTF-8 text, including schema and revision. */
  readonly input_digest: string;
}

/** @internal Parse and compose one captured file set without calculating its input digest. */
export function composeProjectConfigurationInputs(
  inputs: unknown,
  repositoryRoot?: string,
  source: RuntimeConfigurationSource = LEGACY_RUNTIME_CONFIGURATION_PATH,
): ProjectConfigurationComposition {
  const sources = snapshotRuntimeConfig(inputs);

  if (
    Object.keys(PROJECT_CONFIGURATION_PATHS).length !== COMPONENT_KEYS.length ||
    !isPlainRecord(sources) ||
    Object.keys(sources).length !== COMPONENT_KEYS.length
  )
    throw new RuntimeConfigError('Project configuration requires exactly project, agents and flows text inputs.');
  const { project, agents, flows } = sources;

  if (!isStringValue(project) || !isStringValue(agents) || !isStringValue(flows))
    throw new RuntimeConfigError('Project configuration input must be UTF-8 text.');
  const captured = Object.freeze({ project, agents, flows });

  const { documents, assembled } = composeDocuments(
    parseRuntimeConfigDocument(project),
    parseRuntimeConfigDocument(agents),
    parseRuntimeConfigDocument(flows),
  );

  const config = validateRuntimeConfig(assembled, repositoryRoot, source);

  return Object.freeze({ documents, config, captured });
}

/** Parse one captured file set. Filesystem snapshot/activation remains the upgrade owner's job. */
export function parseProjectConfiguration(
  inputs: unknown,
  repositoryRoot?: string,
  source: RuntimeConfigurationSource = LEGACY_RUNTIME_CONFIGURATION_PATH,
): ParsedProjectConfiguration {
  const { config, documents, captured } = composeProjectConfigurationInputs(inputs, repositoryRoot, source);

  return Object.freeze({
    documents,
    config,
    input_digest: projectConfigurationInputDigest(captured),
  });
}

/** Migration-only pure conversion. Preserve configured values and paths; perform no writes. */
export function splitRuntimeConfig(
  value: unknown,
  source: RuntimeConfigurationSource = LEGACY_RUNTIME_CONFIGURATION_PATH,
): ProjectConfiguration {
  const config = validateRuntimeConfig(value, undefined, source);

  const {
    schema: _schema,
    version: _version,
    config_revision,
    agents,
    teams,
    workflows,
    workflow_bindings,
    ...project
  } = config;

  const { documents, assembled } = composeDocuments(
    { ...project, schema: 'VidaProjectConfig/v1', revision: config_revision, components: COMPONENT_REFERENCES },
    { schema: 'VidaAgentsConfig/v1', config_id: config.config_id, revision: 1, agents, teams },
    { schema: 'VidaFlowsConfig/v1', config_id: config.config_id, revision: 1, workflows, workflow_bindings },
  );

  const composed = validateRuntimeConfig(assembled, undefined, source);

  if (!Bun.deepEquals(config, composed, true))
    throw new RuntimeConfigError('Project configuration conversion changed runtime values.');

  return documents;
}
