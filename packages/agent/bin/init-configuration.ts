import { isRecord } from './run-request-fields.ts';
import { parseDocument, isScalar, isSeq, stringify } from 'yaml';
import { type ProductModelDefinition } from '../src/config/product-model.ts';
import { initializationObservationContext } from './init-core.ts';
import {
  parseRuntimeConfigYaml,
  runtimeConfigDigest,
  applyProductModelToRuntimeConfig,
} from '../src/config/runtime-config.ts';
import {
  sessionHandoffDatabaseRelativePath,
  sessionBridgeDatabaseRelativePath,
  PROJECT_WORKSPACE_DATABASE_PATH,
  RUNTIME_INITIALIZATION_PATH,
} from '../src/config/project-paths.ts';
import { validateRuntimeInitializationReceipt } from '../src/config/runtime-initialization-receipt-validation.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import {
  captureConsumerProjectMoveInventory,
  observeFrozenProjectMove,
  parseConsumerProjectMoves,
  rebaseDocumentationPolicy,
  rebaseProjectPath,
} from './consumer-project-relocation.ts';
import type { ConsumerProjectMove, ConsumerProjectMoveInventory } from './consumer-project-relocation.ts';
import {
  configurationArchivePath,
  consumerConfigurationProjectMappings,
  productRequestSchema,
  validateConsumerConfigurationOperation,
} from './consumer-configuration-validation.ts';
import type {
  ConsumerConfigurationRequestV1,
  ConsumerConfigurationRequestV2,
  VersionedConsumerConfigurationRequest,
} from './consumer-configuration-validation.ts';
import { isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { sha256Hex as digest } from '../src/contracts/check-primitives.ts';

export type { ConsumerConfigurationRequestV1, ConsumerConfigurationRequestV2, VersionedConsumerConfigurationRequest };

/** The flag-based request carried by the CLI. */
export type ConsumerConfigurationRequest = ConsumerConfigurationRequestV1;

/** Moved to the validation leaf (B-E20bz64); re-exported because init-core.ts reaches it through a dynamic import. */
export { consumerConfigurationProjectMappings };

interface ConfigurationPlanRequest {
  readonly repository: string;
  readonly projects: readonly { readonly id: string; readonly root: string }[];
  readonly team_project_grants: readonly string[];
  readonly project_moves?: readonly ConsumerProjectMove[];
}

interface ConsumerConfigurationPlanBase {
  readonly operation_id: string;
  readonly binding: string;
  readonly changes: {
    readonly executor_model?: { readonly from: string; readonly to: string };
    readonly added_projects: readonly string[];
    readonly team_project_grants: readonly string[];
    readonly relocation:
      | 'none'
      | {
          readonly files: number;
          readonly directories: number;
          readonly source_directories_retained: number;
          readonly source_empty_directories_retained: number;
          readonly projection: 'plan_only';
        };
  };
}

export type ConsumerConfigurationPlan = ConsumerConfigurationPlanBase &
  (
    | { readonly schema: 'ConsumerConfigurationPlan/v1'; readonly request: ConfigurationPlanRequest }
    | {
        readonly schema: 'ConsumerConfigurationPlan/v2';
        readonly request: ConfigurationPlanRequest & {
          readonly product_model: ProductModelDefinition;
          readonly legacy_project_id_map: Readonly<Record<string, string>>;
        };
      }
  );

const outputs = [
  ['templates/AGENTS.template.md', 'AGENTS.md'],
  ['templates/AGENT.sidecar.template.md', 'AGENT.sidecar.md'],
  ['templates/agent-runtime.config.template.v1.yaml', 'agent-runtime.config.v1.yaml'],
  ['templates/documentation-policy.template.v1.json', 'docs/agent-instructions/documentation-policy.v1.json'],
] as const;

const text = (data: Uint8Array): string => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);

/** Observes current consumer bytes and derives an opaque, non-authoritative plan. */
export function captureConsumerConfiguration(
  request: VersionedConsumerConfigurationRequest,
  executorModel?: string,
): {
  readonly plan: ConsumerConfigurationPlan;
  readonly targetConfig: string;
  readonly targetPolicy: string;
  readonly relocationInventory: readonly ConsumerProjectMoveInventory[];
  readonly before: readonly Buffer[];
  readonly receipt: Buffer | null;
} {
  return capture(request, undefined, executorModel);
}

export type ConfigurationRecovery = {
  readonly before: readonly Buffer[];
  readonly target: Buffer;
  readonly beforeReceipt: Buffer | null;
  readonly targetReceipt: Buffer | null;
} & ({ readonly pending: Buffer; readonly archived?: false } | { readonly archive: Buffer; readonly archived: true });

/** Internal recovery overlay. The caller validates the exact owned journal first. */
export function captureConsumerConfigurationForRecovery(
  request: VersionedConsumerConfigurationRequest,
  recovery: ConfigurationRecovery,
  executorModel?: string,
): ReturnType<typeof captureConsumerConfiguration> {
  return capture(request, recovery, executorModel);
}

type ConfigurationObservation = ReturnType<typeof initializationObservationContext>;

type RecoveryJournal = ReturnType<typeof validateConsumerConfigurationOperation>;

const pendingPath = '.agent/runtime-initialization.pending.v1.json';

function requireRecoveryArchive(ctx: ConfigurationObservation, journal: RecoveryJournal, journalBytes: Buffer) {
  const physical = ctx.observation;
  const archivePath = configurationArchivePath(journal.operation_id);

  if (
    journal.operation_id !== `config-${journal.binding}` ||
    journal.progress !== 'complete' ||
    journal.root !== ctx.canonicalRoot ||
    requireSafeRepositoryAccess(ctx.canonicalRoot).directoryIdentity('.', 'configuration root') !==
      journal.root_identity ||
    physical.fileExists(pendingPath, 'pending initialization') ||
    !physical.fileExists(archivePath, 'configuration archive') ||
    !physical.readBytes(archivePath, 'configuration archive').equals(journalBytes)
  )
    throw new Error('Recovery archive ownership changed');
}

function requireRecoveryOverlay(
  request: VersionedConsumerConfigurationRequest,
  recovery: ConfigurationRecovery,
  frozen: RecoveryJournal,
) {
  if (
    JSON.stringify(frozen.request) !== JSON.stringify(request) ||
    frozen.before.length !== 4 ||
    frozen.before.some((entry, i) => entry.base64 !== recovery.before[i]?.toString('base64')) ||
    frozen.target?.base64 !== recovery.target.toString('base64') ||
    (recovery.beforeReceipt === null
      ? frozen.receipt !== null
      : frozen.receipt?.before?.base64 !== recovery.beforeReceipt.toString('base64') ||
        frozen.receipt?.target?.base64 !== recovery.targetReceipt?.toString('base64'))
  )
    throw new Error('Recovery overlay differs from journal');
}

function requireRecoveryPolicy(journal: RecoveryJournal, atPolicyTarget: boolean, atBefore: boolean) {
  const policy = journal.relocation?.policy;

  if (
    policy &&
    ((policy.state === 'not-started' && !atBefore) ||
      ((policy.state === 'completed' || journal.progress !== 'intent') && !atPolicyTarget))
  )
    throw new Error('Recovery policy progress differs');
}

function readRecoveryOutputs(
  physical: ConfigurationObservation['observation'],
  recovery: ConfigurationRecovery,
  journal: RecoveryJournal,
) {
  const policy = journal.relocation?.policy;
  const targetPolicy = policy ? Buffer.from(policy.target.base64, 'base64') : null;
  let configAtTarget = false;
  let policyAtTarget = false;

  for (const [i, [, output]] of outputs.entries()) {
    const actual = physical.readBytes(output, 'existing integration output');
    const atBefore = actual.equals(recovery.before[i]!);
    const config = i === 2;
    const policyOutput = i === 3;

    const atTarget = config
      ? actual.equals(recovery.target)
      : policyOutput && targetPolicy !== null && actual.equals(targetPolicy);

    if (!atBefore && !atTarget) throw new Error('Recovery outputs differ');

    if (config) configAtTarget = atTarget;

    if (policyOutput) {
      requireRecoveryPolicy(journal, atTarget, atBefore);
      policyAtTarget = atTarget;
    }
  }

  return { configAtTarget, policyAtTarget };
}

function requireRecoveryRelocation(
  journal: RecoveryJournal,
  recovery: ConfigurationRecovery,
  { configAtTarget, policyAtTarget }: ReturnType<typeof readRecoveryOutputs>,
) {
  if (journal.relocation && !recovery.before[2]!.equals(recovery.target) && configAtTarget && !policyAtTarget)
    throw new Error('Recovery configuration precedes policy');

  if (
    journal.relocation &&
    (journal.progress !== 'intent' || configAtTarget) &&
    journal.relocation.inventory.some((item) => item.files.some((file) => file.state === 'not-started'))
  )
    throw new Error('Recovery configuration precedes relocation');
}

function readRecoveryReceipt(physical: ConfigurationObservation['observation'], recovery: ConfigurationRecovery) {
  const receiptExists = physical.fileExists(RUNTIME_INITIALIZATION_PATH, 'initialization receipt');
  const { beforeReceipt, targetReceipt } = recovery;

  if (receiptExists !== (beforeReceipt !== null) || (receiptExists && targetReceipt === null))
    throw new Error('Recovery receipt differs');

  const actualReceipt = receiptExists
    ? physical.readBytes(RUNTIME_INITIALIZATION_PATH, 'initialization receipt')
    : null;

  const receiptAtBefore = beforeReceipt !== null && actualReceipt?.equals(beforeReceipt) === true;
  const receiptAtTarget = targetReceipt !== null && actualReceipt?.equals(targetReceipt) === true;

  if (receiptExists && !receiptAtBefore && !receiptAtTarget) throw new Error('Recovery receipt differs');

  return { beforeReceipt, targetReceipt, receiptAtBefore, receiptAtTarget };
}

function recoveryReceiptAdvanced(receipt: ReturnType<typeof readRecoveryReceipt>) {
  const { beforeReceipt, targetReceipt, receiptAtTarget } = receipt;

  return receiptAtTarget && beforeReceipt !== null && targetReceipt !== null && !beforeReceipt.equals(targetReceipt);
}

function requireRecoveryProgress(
  journal: RecoveryJournal,
  configAtTarget: boolean,
  receipt: ReturnType<typeof readRecoveryReceipt>,
) {
  const { beforeReceipt, targetReceipt, receiptAtBefore, receiptAtTarget } = receipt;

  if (recoveryReceiptAdvanced(receipt) && !configAtTarget) throw new Error('Recovery receipt precedes configuration');

  if (journal.progress === 'intent') {
    if (beforeReceipt && !receiptAtBefore) throw new Error('Recovery receipt progress differs');

    return;
  }

  if (!configAtTarget) throw new Error('Recovery configuration progress differs');

  if (journal.progress !== 'config_applied' && targetReceipt && !receiptAtTarget)
    throw new Error('Recovery receipt progress differs');
}

function requireRecoveryOwnership(
  ctx: ConfigurationObservation,
  archived: boolean,
  journal: RecoveryJournal,
  journalBytes: Buffer,
) {
  const physical = ctx.observation;

  if (archived) return requireRecoveryArchive(ctx, journal, journalBytes);

  if (
    !physical.fileExists(pendingPath, 'pending initialization') ||
    physical.fileExists(configurationArchivePath(journal.operation_id), 'configuration archive') ||
    !physical.readBytes(pendingPath, 'pending initialization').equals(journalBytes)
  )
    throw new Error('Recovery pending ownership changed');
}

function recoverySource(recovery: ConfigurationRecovery) {
  return recovery.archived ? { archived: true, bytes: recovery.archive } : { archived: false, bytes: recovery.pending };
}

function captureRecovery(
  ctx: ConfigurationObservation,
  request: VersionedConsumerConfigurationRequest,
  recovery: ConfigurationRecovery,
) {
  const { archived, bytes } = recoverySource(recovery);
  const journalBytes = Buffer.from(bytes);
  const journal = validateConsumerConfigurationOperation(JSON.parse(text(journalBytes)));

  const check = () => {
    if (recovery.before.length !== 4) throw new Error('Recovery before images differ');

    const current = recoverySource(recovery);

    if (archived !== current.archived || !journalBytes.equals(current.bytes))
      throw new Error('Recovery journal changed during planning');

    requireRecoveryOwnership(ctx, archived, journal, journalBytes);
    requireRecoveryOverlay(request, recovery, journal);
    const state = readRecoveryOutputs(ctx.observation, recovery, journal);
    requireRecoveryRelocation(journal, recovery, state);
    requireRecoveryProgress(journal, state.configAtTarget, readRecoveryReceipt(ctx.observation, recovery));
  };

  check();

  const physical = ctx.observation;

  const view = {
    ...physical,
    fileExists: (target: string, label: string) =>
      target === pendingPath ? false : physical.fileExists(target, label),
    readBytes: (target: string, label: string) => {
      if (target === RUNTIME_INITIALIZATION_PATH && recovery.beforeReceipt) return Buffer.from(recovery.beforeReceipt);
      const index = outputs.findIndex(([, output]) => output === target);

      return index < 0 ? physical.readBytes(target, label) : Buffer.from(recovery.before[index] ?? Buffer.alloc(0));
    },
  };

  const verifyPlan = (plan: ConsumerConfigurationPlan, target: string, targetPolicy: string) => {
    check();

    if (
      !Buffer.from(target).equals(recovery.target) ||
      plan.binding !== journal.binding ||
      plan.operation_id !== journal.operation_id ||
      (journal.relocation &&
        !Buffer.from(targetPolicy).equals(Buffer.from(journal.relocation.policy.target.base64, 'base64')))
    )
      throw new Error('Recovery target or receipt differs');
  };

  return { journal, view, verifyPlan };
}

type ExistingConfig = ReturnType<typeof parseRuntimeConfigYaml>;

type ConfigurationView = ConfigurationObservation['observation'];

type ProductRequest = ReturnType<typeof productRequestSchema.parse>;

type ConfigurationDocument = ReturnType<typeof parseDocument>;

function existingIntegration(
  ctx: ConfigurationObservation,
  view: ConfigurationView,
  request: VersionedConsumerConfigurationRequest,
) {
  if (view.fileExists(pendingPath, 'pending initialization'))
    throw new Error('Pending initialization or configuration requires recovery');
  const before = outputs.map(([, output]) => view.readBytes(output, 'existing integration output'));

  if (before.some((entry) => entry.length === 0)) throw new Error('Existing integration output is empty');
  const configBytes = before[2];
  const policyBytes = before[3];

  if (!configBytes || !policyBytes) throw new Error('Existing integration outputs are incomplete');
  let config: ReturnType<typeof parseRuntimeConfigYaml>;

  try {
    config = parseRuntimeConfigYaml(text(configBytes));
  } catch {
    throw new Error('Existing configuration is invalid');
  }

  if (
    config.repository.repository_id !== request.repository ||
    config.repository.policy !== 'AGENTS.md' ||
    config.repository.sidecar !== 'AGENT.sidecar.md'
  )
    throw new Error('Existing repository binding differs');

  try {
    ctx.validatePolicy(config, text(policyBytes));
  } catch {
    throw new Error('Existing documentation policy is invalid');
  }

  return { before, configBytes, policyBytes, config };
}

function sortedTeamGrants(request: VersionedConsumerConfigurationRequest) {
  if (request.teamProjectGrants !== undefined && !Array.isArray(request.teamProjectGrants))
    throw new Error('Team grants must be an array of TEAM=PROJECT mappings');
  const grants: string[] = [];

  for (const grant of request.teamProjectGrants ?? []) {
    if (!isStringValue(grant)) throw new Error('Team grants must be unique TEAM=PROJECT mappings');
    grants.push(grant);
  }

  if (new Set(grants).size !== grants.length) throw new Error('Team grants must be unique TEAM=PROJECT mappings');

  return grants.sort();
}

function requireCurrentProjects(
  current: ReadonlyMap<string, string>,
  selected: ReadonlyMap<string, { readonly root: string }>,
  mappedId: (id: string) => string,
  moves: readonly ConsumerProjectMove[],
) {
  const moving = new Set(moves.map((move) => move.id));

  for (const [id, root] of current) {
    const requested = selected.get(mappedId(id));

    if (!requested) throw new Error('Removing or renaming a project is unsupported');

    if (requested.root !== root && !moving.has(id)) throw new Error('Project relocation requires an explicit move');
  }
}

function configurationProjects(
  ctx: ConfigurationObservation,
  request: VersionedConsumerConfigurationRequest,
  config: ExistingConfig,
  productRequest: ProductRequest | undefined,
  recoveryJournal: RecoveryJournal | undefined,
) {
  const current = new Map(config.projects.map((project) => [project.project_id, project.project_root]));
  const mappedId = (id: string) => productRequest?.legacyProjectIdMap?.[id] ?? id;

  if (
    (request.projectMoves ?? []).length &&
    productRequest &&
    Object.keys(productRequest.legacyProjectIdMap ?? {}).length
  )
    throw new Error('Project identity adoption and physical relocation require separate operations');
  const moveProjects = productRequest ? new Map([...current].map(([id, root]) => [mappedId(id), root])) : current;
  const moves = parseConsumerProjectMoves(request.projectMoves, moveProjects, ctx.selectedProjects);

  const inventory = recoveryJournal?.relocation
    ? recoveryJournal.relocation.inventory.map((item) => observeFrozenProjectMove(ctx.canonicalRoot, item))
    : moves.map((move) => captureConsumerProjectMoveInventory(ctx.canonicalRoot, move));

  const grants = sortedTeamGrants(request);
  const selected = new Map(ctx.selectedProjects.map((entry) => [entry.id, entry]));

  const parsedGrants = grants.map((grant) => {
    const parts = grant.split('=');
    const team = parts[0];
    const project = parts[1];

    if (parts.length !== 2 || !team || !project || !Object.hasOwn(config.teams, team) || !selected.has(project))
      throw new Error('Team grant must name an existing team and desired project');
    const existingTeam = config.teams[team];

    if (!existingTeam || existingTeam.allowed_projects.some((id) => mappedId(id) === project))
      throw new Error('Team grant already exists');

    return { team, project };
  });

  requireCurrentProjects(current, selected, mappedId, moves);

  return { current, mappedId, moves, inventory, grants, parsedGrants };
}

function hasWorkState(view: ConfigurationView, config: ExistingConfig) {
  return (
    view.fileExists(config.control.coordination_ledger, 'coordination ledger') ||
    (view.fileExists(config.control.work_root, 'work state') &&
      view.listFiles(config.control.work_root, 'work state').length > 0)
  );
}

function hasHostDatabase(view: ConfigurationView, databasePaths: readonly string[]) {
  return databasePaths.some((database) =>
    ['', '-wal', '-shm', '-journal'].some((suffix) => view.fileExists(database + suffix, 'Host database observation')),
  );
}

function receiptEvidence(
  ctx: ConfigurationObservation,
  before: readonly Buffer[],
  receipt: ReturnType<typeof validateRuntimeInitializationReceipt>,
) {
  const evidence = outputs.map(([template, output], i) => ({
    template,
    template_sha256: digest(ctx.readPackageBytes(template)),
    output,
    output_sha256: digest(before[i] ?? new Uint8Array()),
  }));

  if (
    receipt.templates.some(
      (entry, i) => entry.template !== evidence[i]?.template || entry.template_sha256 !== evidence[i]?.template_sha256,
    )
  )
    throw new Error('Executing templates differ from the receipt; older bundle validation is unsupported');

  return evidence;
}

function initializationReceipt(
  ctx: ConfigurationObservation,
  view: ConfigurationView,
  request: VersionedConsumerConfigurationRequest,
  existing: ReturnType<typeof existingIntegration>,
  current: ReadonlyMap<string, string>,
) {
  const { before, config } = existing;
  const rawSchema = text(ctx.readPackageBytes('schemas/runtime-initialization.v1.schema.json'));

  if (!view.fileExists(RUNTIME_INITIALIZATION_PATH, 'initialization receipt')) return null;
  const receiptBytes = view.readBytes(RUNTIME_INITIALIZATION_PATH, 'initialization receipt');
  const receipt = validateRuntimeInitializationReceipt(JSON.parse(text(receiptBytes)), rawSchema);

  const evidence = receiptEvidence(ctx, before, receipt);

  if (
    receipt.workspace_binding_status !== 'pending' ||
    receipt.repository_id !== request.repository ||
    receipt.workspace_id !== deriveWorkspaceId(request.repository, ctx.canonicalRoot) ||
    receipt.bundle !== config.runtime.bundle ||
    receipt.config_digest !== runtimeConfigDigest(config) ||
    receipt.integrations_digest !== canonicalJsonDigest(config.integrations) ||
    JSON.stringify(receipt.project_ids) !== JSON.stringify([...current.keys()].sort()) ||
    JSON.stringify(receipt.templates) !== JSON.stringify(evidence)
  )
    throw new Error('Initialization receipt differs or workspace is bound');

  return receiptBytes;
}

function captureEligibility(
  ctx: ConfigurationObservation,
  view: ConfigurationView,
  request: VersionedConsumerConfigurationRequest,
  existing: ReturnType<typeof existingIntegration>,
  current: ReadonlyMap<string, string>,
) {
  const { config, before } = existing;
  const directories = ctx.selectedProjects.map((project) => [project.id, ctx.projectDirectoryIdentity(project.root)]);

  if (hasWorkState(view, config)) throw new Error('Existing work or coordination state is not eligible');

  const databasePaths = [
    sessionHandoffDatabaseRelativePath(config),
    sessionBridgeDatabaseRelativePath(config),
    PROJECT_WORKSPACE_DATABASE_PATH,
  ];

  if (hasHostDatabase(view, databasePaths)) throw new Error('Host database state is not eligible');
  const receiptBytes = initializationReceipt(ctx, view, request, existing, current);

  const verify = () => {
    if (
      view.fileExists(pendingPath, 'pending initialization') ||
      outputs.some(
        ([, output], i) => !view.readBytes(output, 'existing integration output').equals(before[i] ?? Buffer.alloc(0)),
      ) ||
      hasHostDatabase(view, databasePaths) ||
      view.fileExists(RUNTIME_INITIALIZATION_PATH, 'initialization receipt') !== (receiptBytes !== null) ||
      (receiptBytes !== null &&
        !view.readBytes(RUNTIME_INITIALIZATION_PATH, 'initialization receipt').equals(receiptBytes)) ||
      hasWorkState(view, config) ||
      ctx.selectedProjects.some((project, i) => ctx.projectDirectoryIdentity(project.root) !== directories[i]?.[1])
    )
      throw new Error('Configuration observations changed during planning');
  };

  return { directories, receiptBytes, verify };
}

function executorOffsets(range: number[] | null | undefined, configSource: string) {
  const validRange =
    Array.isArray(range) &&
    range.length === 3 &&
    range.every((offset) => Number.isInteger(offset)) &&
    range[0]! >= 0 &&
    range[1]! > range[0]! &&
    range[1]! <= configSource.length;

  if (!validRange) throw new Error('Executor model scalar range is unsupported');

  return { start: range[0]!, end: range[1]! };
}

function executorRange(range: number[] | null | undefined, configSource: string, model: string) {
  const { start, end } = executorOffsets(range, configSource);
  const raw = configSource.slice(start, end);
  const scalar = raw && !/[\r\n]/.test(raw) ? parseDocument(raw) : undefined;
  const scalarNode = scalar?.contents;

  if (!raw || scalar === undefined || scalar.errors.length > 0 || !isScalar(scalarNode) || scalarNode.value !== model)
    throw new Error('Executor model scalar range is unsupported');

  return { start, end };
}

function executorTarget(document: ConfigurationDocument, configSource: string, executorModel: string) {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]{0,127}$/.test(executorModel))
    throw new Error('Executor model is not a supported scalar');
  const modelNode: unknown = document.getIn(['agents', 'profiles', 'executor', 'model'], true);

  if (!isScalar(modelNode) || !isStringValue(modelNode.value) || modelNode.anchor || modelNode.tag)
    throw new Error('Executor model is not a plain configuration scalar');

  if (modelNode.value === executorModel) throw new Error('Executor model is unchanged');
  const { start, end } = executorRange(modelNode.range, configSource, modelNode.value);

  return configSource.slice(0, start) + JSON.stringify(executorModel) + configSource.slice(end);
}

function relocateProject(document: ConfigurationDocument, config: ExistingConfig, move: ConsumerProjectMove) {
  const index = config.projects.findIndex((project) => project.project_id === move.id);

  if (index < 0) throw new Error('Relocation project is missing');
  const project = config.projects[index]!;
  document.setIn(['projects', index, 'project_root'], move.newRoot);

  const productPaths: [readonly (string | number)[], string][] = [
    [['documents', 'root'], project.documents.root],
    [['documents', 'index'], project.documents.index],
    [['documents', 'requirements', 'root'], project.documents.requirements.root],
    ...Object.entries(project.documents.requirements.areas).flatMap(([area, paths]) =>
      Object.entries(paths).map(([kind, value]): [readonly (string | number)[], string] => [
        ['documents', 'requirements', 'areas', area, kind],
        value,
      ]),
    ),
    [['documents', 'research'], project.documents.research],
    [['documents', 'decisions'], project.documents.decisions],
    [['work_items', 'storage_root'], project.work_items.storage_root],
  ];

  for (const [field, value] of productPaths) {
    if (!isStringValue(value)) throw new Error('Project path is invalid');
    document.setIn(['projects', index, ...field], rebaseProjectPath(value, [move]));
  }

  const selectors = project.code_selectors;

  if (!selectors) throw new Error('Project selectors are invalid');

  for (let i = 0; i < selectors.length; i++)
    document.setIn(['projects', index, 'code_selectors', i], rebaseProjectPath(selectors[i]!, [move]));
  const overrides = project.path_overrides;

  if (overrides)
    for (const [key, value] of Object.entries(overrides)) {
      if (!isStringValue(value)) throw new Error('Project path override is invalid');
      document.setIn(['projects', index, 'path_overrides', key], rebaseProjectPath(value, [move]));
    }
}

function updateBundle(document: ConfigurationDocument, config: ExistingConfig, defaults: ExistingConfig) {
  const oldBundlePrefix = config.runtime.bundle + '/';

  if (config.runtime.bundle !== defaults.runtime.bundle) {
    for (const [index, source] of config.knowledge.sources.entries()) {
      if (source.kind === 'local' && source.location.startsWith(oldBundlePrefix))
        document.setIn(
          ['knowledge', 'sources', index, 'location'],
          defaults.runtime.bundle + '/' + source.location.slice(oldBundlePrefix.length),
        );
    }
  }

  for (const key of ['bundle', 'schema_root', 'instruction_root', 'tooling_root'] as const)
    document.setIn(['runtime', key], defaults.runtime[key]);
}

function configurationCollections(configSource: string) {
  const document = parseDocument(configSource);

  if (document.errors.length) throw new Error('Existing configuration is invalid');
  const projects = document.get('projects');
  const providers = document.getIn(['integrations', 'providers']);

  if (!isSeq(projects) || !isSeq(providers)) throw new Error('Configuration collections are invalid');

  return { projects, providers, document };
}

function addProjectsAndGrants(
  collections: ReturnType<typeof configurationCollections>,
  added: ConfigurationObservation['selectedProjects'],
  defaults: ExistingConfig | null,
  config: ExistingConfig,
  parsedGrants: ReturnType<typeof configurationProjects>['parsedGrants'],
) {
  const { document, projects, providers } = collections;

  for (const project of added) {
    const defaultProject = defaults?.projects.find((entry) => entry.project_id === project.id);
    const defaultProvider = defaults?.integrations.providers.find((entry) => entry.project_id === project.id);

    if (!defaultProject || !defaultProvider) throw new Error('Executing template lacks project defaults');

    if (config.integrations.providers.some((entry) => entry.id === defaultProvider.id))
      throw new Error('Default integration conflicts with an existing provider');
    projects.add(document.createNode(defaultProject));
    providers.add(document.createNode(defaultProvider));
  }

  for (const { team, project } of parsedGrants) {
    const allowed = document.getIn(['teams', team, 'allowed_projects']);

    if (!isSeq(allowed)) throw new Error('Team project allowlist is invalid');
    allowed.add(project);
  }
}

function configurationTarget(
  existing: ReturnType<typeof existingIntegration>,
  changes: ReturnType<typeof configurationProjects>,
  added: ConfigurationObservation['selectedProjects'],
  defaults: ExistingConfig | null,
  productRequest: ProductRequest | undefined,
  executorModel: string | undefined,
) {
  const { config, configBytes } = existing;
  const { moves, parsedGrants } = changes;
  const configSource = text(configBytes);
  const collections = configurationCollections(configSource);
  const { document } = collections;

  if (executorModel !== undefined) {
    if (productRequest || moves.length || parsedGrants.length || added.length)
      throw new Error('Executor model change excludes product, grant and relocation inputs');

    return executorTarget(document, configSource, executorModel);
  }

  for (const move of moves) relocateProject(document, config, move);
  addProjectsAndGrants(collections, added, defaults, config, parsedGrants);

  if (defaults) updateBundle(document, config, defaults);

  return productRequest
    ? stringify(
        applyProductModelToRuntimeConfig(
          parseRuntimeConfigYaml(String(document)),
          productRequest.productModel,
          productRequest.legacyProjectIdMap === undefined
            ? {}
            : { legacy_project_id_map: productRequest.legacyProjectIdMap },
        ),
      )
    : String(document);
}

const executorModelDigest = (value: ReturnType<typeof parseRuntimeConfigYaml>): string => {
  const copy: unknown = JSON.parse(JSON.stringify(value));

  if (isRecord(copy)) {
    const agents: unknown = copy.agents;

    if (isRecord(agents)) {
      const profiles: unknown = agents.profiles;

      if (isRecord(profiles)) {
        const executor: unknown = profiles.executor;

        if (executor !== null && isObjectValue(executor)) Object.assign(executor, { model: null });
      }
    }
  }

  return canonicalJsonDigest(copy);
};

function validateTarget(
  ctx: ConfigurationObservation,
  config: ExistingConfig,
  target: string,
  targetPolicy: string,
  inventory: readonly ConsumerProjectMoveInventory[],
  executorModel: string | undefined,
) {
  let targetConfig: ReturnType<typeof parseRuntimeConfigYaml>;

  try {
    targetConfig = parseRuntimeConfigYaml(target);
  } catch {
    throw new Error('Derived target configuration is invalid');
  }

  ctx.validatePolicy(targetConfig, targetPolicy);
  ctx.validateReferences(
    targetConfig,
    inventory.map((entry) => ({ ...entry.move, directories: entry.directories, files: entry.files })),
  );

  if (executorModel !== undefined) {
    if (
      targetConfig.agents.profiles['executor']?.model !== executorModel ||
      executorModelDigest(config) !== executorModelDigest(targetConfig)
    )
      throw new Error('Executor model change altered other configuration');
  }
}

function configurationPackageBinding(ctx: ConfigurationObservation, productRequest: ProductRequest | undefined) {
  const packagePaths = [
    ...new Set([
      ...ctx.packageCodePaths(),
      ...outputs.map(([template]) => template),
      'package.json',
      'schemas/runtime-initialization.v1.schema.json',
      'schemas/documentation-policy.v1.schema.json',
      'schemas/agent-runtime-config.v1.schema.json',
      'schemas/research-result.v1.schema.json',
      'schemas/research-synthesis.v1.schema.json',
      ...(productRequest
        ? ['schemas/product-model.v1.schema.json', 'schemas/consumer-configuration-operation.v2.schema.json']
        : []),
    ]),
  ].sort();

  return ctx.readPackageBinding(packagePaths);
}

function verifyInventory(
  ctx: ConfigurationObservation,
  inventory: readonly ConsumerProjectMoveInventory[],
  recoveryJournal: RecoveryJournal | undefined,
) {
  for (const item of inventory) {
    const frozen = recoveryJournal?.relocation?.inventory.find((entry) => entry.move.id === item.move.id);

    const fresh = frozen
      ? observeFrozenProjectMove(ctx.canonicalRoot, frozen)
      : captureConsumerProjectMoveInventory(ctx.canonicalRoot, item.move);

    if (JSON.stringify(fresh) !== JSON.stringify(item)) throw new Error('Relocation inventory changed during planning');
  }
}

function configurationRequest(
  ctx: ConfigurationObservation,
  request: VersionedConsumerConfigurationRequest,
  changes: ReturnType<typeof configurationProjects>,
  productRequest: ProductRequest | undefined,
) {
  const { moves, grants } = changes;

  const canonicalRequest = {
    repository: request.repository,
    projects: ctx.selectedProjects,
    team_project_grants: grants,
  };

  if (moves.length) Object.assign(canonicalRequest, { project_moves: moves });

  if (productRequest)
    Object.assign(canonicalRequest, {
      product_model: productRequest.productModel,
      legacy_project_id_map: productRequest.legacyProjectIdMap ?? {},
    });

  return canonicalRequest;
}

function relocationPreview(
  moves: readonly ConsumerProjectMove[],
  inventory: readonly ConsumerProjectMoveInventory[],
): ConsumerConfigurationPlanBase['changes']['relocation'] {
  if (!moves.length) return 'none';

  const directoryCount = inventory.reduce((n, item) => n + item.directories.length, 0);

  return {
    files: inventory.reduce((n, item) => n + item.files.length, 0),
    directories: directoryCount,
    source_directories_retained: directoryCount,
    source_empty_directories_retained: inventory.reduce(
      (n, item) => n + item.directories.filter((dir) => dir.entries.length === 0).length,
      0,
    ),
    projection: 'plan_only',
  };
}

function capture(
  request: ConsumerConfigurationRequestV1 | ConsumerConfigurationRequestV2,
  recovery?: ConfigurationRecovery,
  executorModel?: string,
) {
  const projectMappings = consumerConfigurationProjectMappings(request);

  const productRequest =
    request.schema === 'ConsumerConfigurationRequest/v2' ? productRequestSchema.parse(request) : undefined;

  const ctx = initializationObservationContext({ ...request, projectMappings });
  const physical = ctx.observation;
  const capturedRecovery = recovery ? captureRecovery(ctx, request, recovery) : undefined;
  const recoveryJournal = capturedRecovery?.journal;

  const view = capturedRecovery?.view ?? physical;

  const existing = existingIntegration(ctx, view, request);
  const { config, policyBytes, before } = existing;
  const changes = configurationProjects(ctx, request, config, productRequest, recoveryJournal);
  const { current, mappedId, moves, inventory, grants } = changes;
  const { directories, receiptBytes, verify } = captureEligibility(ctx, view, request, existing, current);
  const defaults = executorModel === undefined ? ctx.defaultConfig() : null;
  const mappedCurrent = new Set([...current.keys()].map(mappedId));
  const added = ctx.selectedProjects.filter((project) => !mappedCurrent.has(project.id));
  const target = configurationTarget(existing, changes, added, defaults, productRequest, executorModel);
  const targetPolicy = rebaseDocumentationPolicy(text(policyBytes), moves);
  validateTarget(ctx, config, target, targetPolicy, inventory, executorModel);
  const packageBinding = configurationPackageBinding(ctx, productRequest);
  verify();
  verifyInventory(ctx, inventory, recoveryJournal);
  const canonicalRequest = configurationRequest(ctx, request, changes, productRequest);

  const relocationBinding = moves.length
    ? {
        targetPolicy: digest(targetPolicy),
        inventory: inventory.map((item) => ({
          move: item.move,
          rootIdentity: item.rootIdentity,
          destinationIdentity: item.destinationIdentity,
          directories: item.directories,
          files: item.files.map(({ source, destination, identity, sha256 }) => ({
            source,
            destination,
            identity,
            sha256,
          })),
        })),
      }
    : {};

  const binding = digest(
    JSON.stringify({
      canonicalRequest,
      root: ctx.canonicalRoot,
      bundle: ctx.bundle,
      directories,
      before: before.map(digest),
      receipt: receiptBytes && digest(receiptBytes),
      target: digest(target),
      packageBinding,
      ...relocationBinding,
    }),
  );

  const details: ConsumerConfigurationPlanBase = {
    operation_id: `config-${binding}`,
    binding,
    changes: {
      added_projects: added.map((entry) => entry.id),
      team_project_grants: grants,
      relocation: relocationPreview(moves, inventory),
    },
  };

  if (executorModel !== undefined)
    Object.assign(details.changes, {
      executor_model: { from: config.agents.profiles['executor']!.model, to: executorModel },
    });

  const plan: ConsumerConfigurationPlan = productRequest
    ? {
        ...details,
        schema: 'ConsumerConfigurationPlan/v2',
        request: {
          ...canonicalRequest,
          product_model: productRequest.productModel,
          legacy_project_id_map: productRequest.legacyProjectIdMap ?? {},
        },
      }
    : { ...details, schema: 'ConsumerConfigurationPlan/v1', request: canonicalRequest };

  capturedRecovery?.verifyPlan(plan, target, targetPolicy);

  return { plan, targetConfig: target, targetPolicy, relocationInventory: inventory, before, receipt: receiptBytes };
}

export function planConsumerConfiguration(
  request: VersionedConsumerConfigurationRequest,
  executorModel?: string,
): ConsumerConfigurationPlan {
  return captureConsumerConfiguration(request, executorModel).plan;
}

/** Derive the v1 request identity and project mappings from the current consumer configuration. */
export function consumerConfigurationExecutorModelRequest(projectRoot: string): ConsumerConfigurationRequestV1 {
  const config = parseRuntimeConfigYaml(
    text(requireSafeRepositoryAccess(projectRoot).readBytes('agent-runtime.config.v1.yaml', 'runtime configuration')),
  );

  return {
    projectRoot,
    repository: config.repository.repository_id,
    projectMappings: config.projects.map((project) => `${project.project_id}=${project.project_root}`),
  };
}
