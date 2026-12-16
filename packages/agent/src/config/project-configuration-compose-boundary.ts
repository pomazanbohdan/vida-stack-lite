/**
 * Project configuration compose documents leaf: composeDocuments, the
 * component ajv validator singleton (componentValidator/validator), and the
 * documents candidate interface, moved verbatim from project-configuration.ts
 * (lane B-E20bz82, SCC config C2 composeDocuments assembly leaf). The compose
 * body segments moved without logic edits: snapshot, component schema
 * validation, identity check, strip, and the assembled runtime-config
 * argument. The validateRuntimeConfig call and the frozen {documents, config}
 * return stayed with each caller because validateRuntimeConfig lives in
 * runtime-config.ts. The only former closure state (componentValidator and
 * validator) moved with the segments; no parameter beyond the former compose
 * data parameters was needed. The leaf value-imports only the A1 error leaf,
 * the A2 snapshot leaf, contracts, ajv, and the schema JSON. Its single
 * type-only import of ProjectConfiguration from the former owner cannot take
 * part in a cycle because import/no-cycle ignores type-only edges (verified
 * on oxlint 1.98.0).
 */

import { Ajv2020 } from 'ajv/dist/2020.js';
import type { ValidateFunction } from 'ajv';
import runtimeSchema from '../../schemas/agent-runtime-config.v1.schema.json' with { type: 'json' };
import componentsSchema from '../../schemas/project-configuration.v1.schema.json' with { type: 'json' };
import { freezeJsonValue } from '../contracts/public-ingress.js';
import { RuntimeConfigError } from './runtime-config-error-boundary.js';
import { snapshotRuntimeConfig } from './config-json-snapshot-boundary.js';
import type { ProjectConfiguration } from './project-configuration.js';

interface ProjectConfigurationDocumentsCandidate {
  readonly project: unknown;
  readonly agents: unknown;
  readonly flows: unknown;
}

let componentValidator: ValidateFunction<ProjectConfiguration> | undefined;

function validator(): ValidateFunction<ProjectConfiguration> {
  if (componentValidator === undefined) {
    const ajv = new Ajv2020({ strict: true, allErrors: false, ownProperties: true });
    ajv.addSchema(runtimeSchema);
    componentValidator = ajv.compile<ProjectConfiguration>(componentsSchema);
  }

  return componentValidator;
}

/** Assemble the frozen component documents and the runtime-config argument without validating it. */
export function composeDocuments(project: unknown, agents: unknown, flows: unknown) {
  const documents: ProjectConfigurationDocumentsCandidate = {
    project: snapshotRuntimeConfig(project),
    agents: snapshotRuntimeConfig(agents),
    flows: snapshotRuntimeConfig(flows),
  };

  if (!validator()(documents))
    throw new RuntimeConfigError('Project configuration component schema is invalid; use a supported upgrade.');
  const checkedDocuments = documents;

  if (
    checkedDocuments.project.config_id !== checkedDocuments.agents.config_id ||
    checkedDocuments.project.config_id !== checkedDocuments.flows.config_id
  )
    throw new RuntimeConfigError('Project configuration component identities differ.');
  const { schema: _schema, revision, components: _components, ...settings } = checkedDocuments.project;

  const assembled = {
    ...settings,
    schema: 'AgentRuntimeConfig/v1',
    version: 1,
    config_revision: revision,
    agents: checkedDocuments.agents.agents,
    teams: checkedDocuments.agents.teams,
    workflows: checkedDocuments.flows.workflows,
    workflow_bindings: checkedDocuments.flows.workflow_bindings,
  };

  return Object.freeze({ documents: freezeJsonValue(documents), assembled });
}
