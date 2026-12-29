import path from 'node:path';
import {
  repositoryReadOnlyObservation,
  requireSafeRepositoryAccess,
  SafeRepositoryLockContentionError,
  type SafeRepositoryAccess,
  type SafeRepositoryObservation,
} from './safe-repository-access.js';
import {
  INITIALIZED_PROJECT_PATHS,
  PROJECT_CONFIGURATION_PATHS,
  PROJECT_INITIALIZATION_PATH,
  RUNTIME_INITIALIZATION_PENDING_PATH,
  PROJECT_UPGRADE_OPERATION_PATH,
  PROJECT_ACTIVATION_PATH,
  PROJECT_WORKSPACE_DATABASE_PATH,
  STORAGE_ADMISSION_GATE_FILE,
  assertConsumerCleanInitializationInactive,
  bindLoadedConfigurationSource,
  projectUpgradeHistoryPath,
  type RuntimeConfigurationSource,
} from './project-paths.js';
import {
  assertCompletedProjectActivationHistory,
  projectInitializationIdentityDigest,
  validateProjectActivation,
  type ProjectActivationOutput,
} from './project-activation.js';
import { composeDocuments } from './project-configuration-compose-boundary.js';
import { projectConfigurationInputDigest } from './project-configuration-input-boundary.js';
import { assertCurrentProjectConfigurationBinding } from './project-configuration-rebind.js';
import { validateRuntimeInitializationReceipt } from './runtime-initialization-receipt-validation.js';
import { validateProjectInitializationReceipt } from './project-initialization-record.js';
import { canonicalJson, canonicalJsonDigest, freezeJsonValue, isPlainRecord } from '../contracts/public-ingress.js';
import type { WorkItemKind } from '../work-items/catalog.js';
import { assertCondition, RuntimeConfigError } from './runtime-config-error-boundary.js';
import { isString } from './config-json-snapshot-boundary.js';
import {
  runtimePackageAccess,
  readRuntimePackageResourceText,
  runtimePackageCodePaths,
} from './runtime-package-access.js';
import {
  CONFIG_FILE,
  type AgentRoleProfile,
  type WorkflowBinding,
  type WorkflowDefinition,
  type WorkItemSelection,
  type AgentRuntimeConfig,
  isUnknownArray,
  resolveConfigPath,
  parseRuntimeConfigDocument,
  type RuntimeConfigReferenceObservation,
  validateRuntimeConfig,
  validateRuntimeConfigWithAccess,
} from './runtime-config-model.js';
import { sha256Hex } from '../contracts/check-primitives.js';

export type { WorkItemKind } from '../work-items/catalog.js';

export {
  detectNativeNoFollowCapability,
  nativeNoFollowAvailable,
  noFollowFlag,
  requireNativeNoFollowCapability,
  type NativeNoFollowCapability,
} from './host-capability.js';

export { loadRuntimeConfigForSelectedSource as loadRuntimeConfig };

export {
  runtimePackageAccess,
  readRuntimePackageResourceBytes,
  readRuntimePackageResourceText,
  runtimePackageCodePaths,
} from './runtime-package-access.js';

export {
  candidateIsolationGap,
  isReadOnlySourcePrewriter,
  PATH_PROFILE_KEYS,
  type PathProfileKey,
  type RepositoryMode,
  type ProcessingScope,
  type FlowIntent,
  type WorkflowStageKind,
  type MutationScope,
  type PathProfileValues,
  type PathProfileOverride,
  type PathProfileConfig,
  type TrustedPathProfileOverride,
  type AgentRoleProfile,
  type WorkflowAssignment,
  type WorkflowStage,
  type WorkflowDefinition,
  type WorkflowBinding,
  type WorkItemSelection,
  type ResearchDecisionActivationClass,
  type ResearchDecisionPrivacy,
  type ResearchDecisionInstructionStatus,
  type ResearchDecisionInstruction,
  type InstructionRegistry,
  type ResearchDecisionConfig,
  type RuntimeProjectConfig,
  type AgentRuntimeConfig,
  type ProductModelApplicationOptions,
  applyProductModelToRuntimeConfig,
  productModelForRuntimeConfig,
  resolveConfigPath,
  parseRuntimeConfigDocument,
  validateWorkflowConfiguration,
  parseRuntimeConfigYaml,
  validateRuntimeConfigRepairTargetBytes,
  validateRuntimeConfig,
  validateCandidateIsolation,
} from './runtime-config-model.js';

const PROJECT_LOADER_BUNDLE_FILES = [
  'runtime-package/src/config/project-activation.ts',
  'runtime-package/src/config/project-configuration.ts',
  'runtime-package/src/config/project-configuration-rebind.ts',
  'runtime-package/src/config/project-initialization-binding.ts',
  'runtime-package/src/config/project-initialization-record.ts',
  'runtime-package/src/config/project-layout.ts',
  'runtime-package/src/config/project-paths.ts',
  'runtime-package/src/config/project-upgrade-artifacts.ts',
  'runtime-package/src/config/project-upgrade-existing-storage.ts',
  'runtime-package/src/config/project-upgrade-storage.ts',
  'runtime-package/src/config/project-upgrade.ts',
  'runtime-package/src/config/safe-repository-access.ts',
  'runtime-package/src/config/service-operation-custody.ts',
  'runtime-package/src/config/service-operation-launch-capability.ts',
  'runtime-package/src/config/storage-read-admission.ts',
  'runtime-package/src/config/workspace-database.ts',
  'runtime-package/src/config/runtime-config.ts',
  'runtime-package/src/config/runtime-config-model.ts',
  'runtime-package/src/config/runtime-package-access.ts',
  'runtime-package/src/runtime-initialization.ts',
  'runtime-package/src/config/policy.ts',
  'runtime-package/src/host-state.ts',
  'runtime-package/schemas/agent-runtime-config.v1.schema.json',
  'runtime-package/schemas/documentation-policy.v1.schema.json',
  'runtime-package/schemas/project-configuration.v1.schema.json',
  'runtime-package/schemas/config-rebind-operation.v1.schema.json',
  'runtime-package/schemas/runtime-initialization.v2.schema.json',
] as const;

/** Check the selected runtime package contains the complete project-format reader and repair closure. */
export function assertProjectConfigurationBundleCapability(): void {
  const paths = new Set(runtimePackageCodePaths('runtime-package'));
  assertCondition(
    PROJECT_LOADER_BUNDLE_FILES.every((file) => paths.has(file)),
    'runtime bundle does not contain the complete project configuration capability',
  );
}

/** Select the active runtime configuration source for this repository. */
export function activeRuntimeConfigurationSource(access: SafeRepositoryAccess): RuntimeConfigurationSource {
  return selectRuntimeConfigurationSource(access).source;
}

function cacheMatches(cached: CachedConfig | undefined, digest: string): boolean {
  return [Boolean(cached), cached?.source_digest === digest].every(Boolean);
}

interface CachedConfig {
  readonly source_digest: string;
  readonly config: AgentRuntimeConfig;
}

const configCache = new Map<string, CachedConfig>();

const authorizedRuntimeConfigs = new WeakSet<object>();

const authorizedRuntimeConfigRoots = new WeakMap<object, string>();

const loadedConfigDigests = new WeakMap<object, string>();

const capturedConfigurationBindings = new WeakMap<
  object,
  Readonly<{ repository_root: string; source: RuntimeConfigurationSource; source_digest: string }>
>();

/** Successful-load origin only; it grants no authority and does not assert current filesystem bytes. */
export function capturedRuntimeConfigurationBinding(config: AgentRuntimeConfig) {
  const binding = capturedConfigurationBindings.get(config);
  assertCondition(binding !== undefined, 'configuration source binding requires a successful loadRuntimeConfig');

  return binding!;
}

export function runtimeConfigYamlSourceDigest(bytes: Uint8Array): string {
  return CONFIG_FILE + ':' + sha256Hex(bytes);
}

export function assertLoadedRuntimeConfig(config: AgentRuntimeConfig, repositoryRoot?: string): void {
  assertCondition(authorizedRuntimeConfigs.has(config), 'runtime config must come from loadRuntimeConfig');
  const boundRoot = authorizedRuntimeConfigRoots.get(config);
  assertCondition(boundRoot !== undefined, 'runtime config repository binding is missing');
  const access = requireSafeRepositoryAccess(boundRoot!);
  assertConsumerCleanInitializationInactive(repositoryReadOnlyObservation(access));
  assertConsumerConfigurationInactive(access);

  if (repositoryRoot !== undefined) {
    assertCondition(path.isAbsolute(repositoryRoot), 'runtime config root must be absolute');
    assertCondition(
      authorizedRuntimeConfigRoots.get(config) === path.resolve(repositoryRoot),
      'runtime config is not bound to the repository root',
    );
  }
}

/** Observe the selected configuration without granting authority to the returned copy. */
export function readRuntimeConfigurationForObservation(repositoryRoot: string): {
  readonly config: AgentRuntimeConfig;
  readonly source: RuntimeConfigurationSource;
  readonly source_digest: string;
} {
  assertCondition(path.isAbsolute(repositoryRoot), 'repository root must be absolute');
  const root = path.resolve(repositoryRoot);
  const access = repositoryReadOnlyObservation(requireSafeRepositoryAccess(root));
  const snapshot = readRuntimeConfigSnapshot(root, access, configCache.get(root));

  return Object.freeze({
    config: freezeJsonValue(structuredClone(snapshot.config)),
    source: snapshot.source,
    source_digest: snapshot.source_digest,
  });
}

/** Validate legacy references against the outputs verified by the pending initialization owner. */
export function readRuntimeConfigurationForInitializationRecovery(
  access: SafeRepositoryObservation,
  missingOutputs: readonly { readonly output: string; readonly content: string }[],
): AgentRuntimeConfig {
  const root = access.repository_root;
  const planned = new Map(missingOutputs.map(({ output, content }) => [resolveConfigPath(root, output), content]));

  const references: RuntimeConfigReferenceObservation = {
    fileExists(target, label) {
      return access.fileExists(target, label) || planned.has(target);
    },
    readText(target, label) {
      const content = planned.get(target);

      return content !== undefined && !access.fileExists(target, label) ? content : access.readText(target, label);
    },
  };

  return freezeJsonValue(readRuntimeConfigSnapshot(root, access, undefined, references).config);
}

/** Read and validate configured identity without creating repository CAS sidecars or granting config authority. */
export function readRuntimeConfigIdentityForObservation(repositoryRoot: string): {
  readonly repository_id: string;
  readonly project_ids: string[];
  readonly bundle: string;
} {
  const snapshot = readRuntimeConfigurationForObservation(repositoryRoot);

  return Object.freeze({
    repository_id: snapshot.config.repository.repository_id,
    project_ids: snapshot.config.projects.map((project) => project.project_id),
    bundle: snapshot.config.runtime.bundle,
  });
}

function loadRuntimeConfigForSelectedSource(repositoryRoot: string): AgentRuntimeConfig {
  assertCondition(path.isAbsolute(repositoryRoot), 'repository root must be absolute');
  const root = path.resolve(repositoryRoot);
  const access = requireSafeRepositoryAccess(root);
  const cached = configCache.get(root);
  const snapshot = readRuntimeConfigSnapshot(root, access, cached);
  const config = snapshot.config;

  if (!authorizedRuntimeConfigs.has(config)) authorizedRuntimeConfigs.add(config);
  authorizedRuntimeConfigRoots.set(config, root);
  bindLoadedConfigurationSource(config, snapshot.source);

  if (!cacheMatches(cached, snapshot.source_digest))
    configCache.set(root, { source_digest: snapshot.source_digest, config });
  capturedConfigurationBindings.set(
    config,
    Object.freeze({ repository_root: root, source: snapshot.source, source_digest: snapshot.source_digest }),
  );

  return config;
}

/** Consumer configuration owns the pending slot; only valid legacy init intents pass. */
export function assertConsumerConfigurationInactive(access: SafeRepositoryAccess | SafeRepositoryObservation): void {
  const label = 'pending initialization intent';
  const pending = readIdleConfigSlot(access, (view) => view.fileExists(RUNTIME_INITIALIZATION_PENDING_PATH, label));

  if (!pending) return;
  const bytes = access.readBytes(RUNTIME_INITIALIZATION_PENDING_PATH, 'pending initialization intent');
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  assertCondition(Buffer.from(text, 'utf8').equals(bytes), 'pending initialization intent UTF-8 differs');
  const value: unknown = JSON.parse(text);

  const schema = readRuntimePackageResourceText(
    runtimePackageAccess(),
    'schemas/runtime-initialization.v1.schema.json',
    'initialization schema',
  );

  const intent = validateRuntimeInitializationReceipt(value, schema);
  assertCondition(
    intent.provenance === 'generated' && intent.workspace_binding_status === 'pending',
    'pending initialization intent is unknown',
  );
}

function readRuntimeConfigSnapshot(
  root: string,
  access: SafeRepositoryAccess | SafeRepositoryObservation,
  cached: CachedConfig | undefined,
  legacyReferences: RuntimeConfigReferenceObservation = access,
) {
  assertConsumerConfigurationInactive(access);
  const projectFiles = cached ? warmProjectFiles(access) : access;
  const selection = selectRuntimeConfigurationSource(access, projectFiles);
  const source = selection.source;

  const loaded =
    source === CONFIG_FILE
      ? readLegacyRuntimeConfiguration(access, root, cached, legacyReferences)
      : readProjectRuntimeConfiguration(projectFiles, root, selection, cached);

  assertConsumerConfigurationInactive(access);
  assertCondition(
    recheckRuntimeConfigurationSelection(access, selection, projectFiles),
    'runtime configuration source changed during its read.',
  );

  return { ...loaded, source };
}

type ProjectConfigurationFiles = Pick<SafeRepositoryObservation, 'repository_root' | 'readText' | 'readBytes'>;

function warmProjectFiles(access: SafeRepositoryAccess | SafeRepositoryObservation): ProjectConfigurationFiles {
  return {
    repository_root: access.repository_root,
    readText: (target, label) => readIdleConfigSlot(access, (view) => view.readText(target, label)),
    readBytes: (target, label) => readIdleConfigSlot(access, (view) => view.readBytes(target, label)),
  };
}

interface RuntimeConfigurationSelection {
  readonly source: RuntimeConfigurationSource;
  readonly activation?: ReturnType<typeof validateProjectActivation>;
  readonly activation_bytes?: string;
  readonly history_path?: string;
  readonly history_bytes?: string;
  readonly outputs?: readonly ProjectActivationOutput[];
}

const PROJECT_UPGRADE_OUTPUT_EVIDENCE_PATHS = Object.freeze([
  PROJECT_UPGRADE_OPERATION_PATH,
  PROJECT_INITIALIZATION_PATH,
  ...Object.values(PROJECT_CONFIGURATION_PATHS),
  INITIALIZED_PROJECT_PATHS.sidecar,
  INITIALIZED_PROJECT_PATHS.projectPolicy,
  INITIALIZED_PROJECT_PATHS.documentationPolicy,
  PROJECT_WORKSPACE_DATABASE_PATH,
  PROJECT_WORKSPACE_DATABASE_PATH + '-wal',
  PROJECT_WORKSPACE_DATABASE_PATH + '-shm',
  PROJECT_WORKSPACE_DATABASE_PATH + '-journal',
  '.vida/layout.v1.json',
]);

function isProjectUpgradeStagingName(name: string): boolean {
  return name.startsWith('.upgrade-intent-') || name.startsWith('.activation-');
}

function isProjectUpgradeDatabaseStagingName(name: string): boolean {
  return name.startsWith('.upgrade-') && name.endsWith('.sqlite');
}

function observedProjectPathExists(
  access: SafeRepositoryAccess | SafeRepositoryObservation,
  target: string,
  label: string,
): boolean {
  return 'observeFileExists' in access && access.observeFileExists !== undefined
    ? access.observeFileExists(target, label)
    : access.fileExists(target, label);
}

function hasProjectUpgradeStagingEvidence(access: SafeRepositoryAccess | SafeRepositoryObservation): boolean {
  const projectStaging =
    observedProjectPathExists(access, '.vida', 'project upgrade staging directory') &&
    access.listFiles('.vida', 'project upgrade staging directory').some(isProjectUpgradeStagingName);

  const workRoot = INITIALIZED_PROJECT_PATHS.work;

  const databaseStaging =
    observedProjectPathExists(access, workRoot, 'project upgrade database staging directory') &&
    access.listFiles(workRoot, 'project upgrade database staging directory').some(isProjectUpgradeDatabaseStagingName);

  return projectStaging || databaseStaging;
}

function hasProjectUpgradeOutputEvidence(access: SafeRepositoryAccess | SafeRepositoryObservation): boolean {
  if (!observedProjectPathExists(access, '.vida', 'project upgrade output directory')) return false;
  const entries = access.listFiles('.vida', 'project upgrade output directory');
  // A lone admission gate is legacy reader control. Any other entry keeps the guarded probes.

  if (entries.length === 1 && entries[0] === STORAGE_ADMISSION_GATE_FILE) return false;

  const fixedOutputExists = PROJECT_UPGRADE_OUTPUT_EVIDENCE_PATHS.some((file) =>
    observedProjectPathExists(access, file, 'project upgrade output evidence'),
  );

  if (fixedOutputExists) return true;
  const instructionDirectory = INITIALIZED_PROJECT_PATHS.instructions;

  const publishedInstructions =
    observedProjectPathExists(access, instructionDirectory, 'project upgrade instruction output') &&
    access.listFiles(instructionDirectory, 'project upgrade instruction output').length > 0;

  return publishedInstructions || hasProjectUpgradeStagingEvidence(access);
}

function selectRuntimeConfigurationSource(
  access: SafeRepositoryAccess | SafeRepositoryObservation,
  files: ProjectConfigurationFiles = access,
): RuntimeConfigurationSelection {
  if (!observedProjectPathExists(access, PROJECT_ACTIVATION_PATH, 'project activation')) {
    assertCondition(
      !hasProjectUpgradeOutputEvidence(access),
      'Project activation is missing while current .vida outputs remain; recover the existing upgrade before configuration access.',
    );

    return { source: CONFIG_FILE };
  }

  assertProjectConfigurationBundleCapability();
  const activationBytes = files.readText(PROJECT_ACTIVATION_PATH, 'project activation');
  const activationJson: unknown = JSON.parse(activationBytes);
  const activation = validateProjectActivation(activationJson);
  const historyPath = projectUpgradeHistoryPath(activation.operation_id);
  const historyBytes = files.readText(historyPath, 'completed project upgrade history');

  const outputs = assertCompletedProjectActivationHistory(
    historyBytes,
    activationBytes,
    activation,
    access.repository_root,
  );

  return {
    source: PROJECT_CONFIGURATION_PATHS.project,
    activation,
    activation_bytes: activationBytes,
    history_path: historyPath,
    history_bytes: historyBytes,
    outputs,
  };
}

function recheckRuntimeConfigurationSelection(
  access: SafeRepositoryAccess | SafeRepositoryObservation,
  selection: RuntimeConfigurationSelection,
  files: ProjectConfigurationFiles,
): boolean {
  if (selection.source === CONFIG_FILE)
    return (
      !observedProjectPathExists(access, PROJECT_ACTIVATION_PATH, 'project activation') &&
      !hasProjectUpgradeOutputEvidence(access)
    );

  return (
    files.readText(PROJECT_ACTIVATION_PATH, 'project activation') === selection.activation_bytes &&
    files.readText(selection.history_path!, 'completed project upgrade history') === selection.history_bytes
  );
}

function readLegacyRuntimeConfiguration(
  access: SafeRepositoryAccess | SafeRepositoryObservation,
  root: string,
  cached: CachedConfig | undefined,
  references: RuntimeConfigReferenceObservation,
) {
  const target = resolveConfigPath(root, CONFIG_FILE, 'runtime config');
  const capture = (view: SafeRepositoryAccess | SafeRepositoryObservation) => view.readBytes(target, 'runtime config');
  const bytes = cached ? readIdleConfigSlot(access, capture) : capture(access);
  const sourceDigest = runtimeConfigYamlSourceDigest(bytes);

  return {
    source_digest: sourceDigest,
    config: cacheMatches(cached, sourceDigest)
      ? cached!.config
      : validateRuntimeConfigWithAccess(
          parseRuntimeConfigDocument(bytes.toString('utf8')),
          root,
          CONFIG_FILE,
          references,
        ),
  };
}

function readIdleConfigSlot<T>(
  access: SafeRepositoryAccess | SafeRepositoryObservation,
  read: (view: SafeRepositoryAccess | SafeRepositoryObservation) => T,
): T {
  if (
    !('withExclusiveLock' in access) ||
    !access.observeFileExists ||
    !access.observeListFiles ||
    !access.readVerifiedCaptureBytes
  )
    return read(access);

  try {
    return read(repositoryReadOnlyObservation(access));
  } catch (error) {
    // Keep the ordinary reader responsible for lock contention and abandoned-owner recovery.
    if (!(error instanceof SafeRepositoryLockContentionError)) throw error;

    return read(access);
  }
}

function readProjectRuntimeConfiguration(
  access: ProjectConfigurationFiles,
  root: string,
  selection: RuntimeConfigurationSelection,
  cached: CachedConfig | undefined,
) {
  const activationBytes = selection.activation_bytes!;
  const activation = selection.activation!;

  const inputs = {
    project: access.readText(PROJECT_CONFIGURATION_PATHS.project, 'project runtime config'),
    agents: access.readText(PROJECT_CONFIGURATION_PATHS.agents, 'project agent config'),
    flows: access.readText(PROJECT_CONFIGURATION_PATHS.flows, 'project flow config'),
  };

  const inputDigest = projectConfigurationInputDigest(inputs);
  const receiptBytes = access.readBytes(PROJECT_INITIALIZATION_PATH, 'project initialization receipt');
  const receiptText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(receiptBytes);
  assertCondition(Buffer.from(receiptText, 'utf8').equals(receiptBytes), 'Project initialization UTF-8 differs.');
  const receiptJson: unknown = JSON.parse(receiptText);
  const receipt = validateProjectInitializationReceipt(receiptJson);
  assertProjectInputIdentity(inputDigest, receipt, activation);
  assertProjectOutputClosure(access, selection.outputs!, receipt.prepared_artifacts);

  const sourceDigest = new Bun.CryptoHasher('sha256')
    .update(PROJECT_CONFIGURATION_PATHS.project + '\0')
    .update(activationBytes)
    .update('\0')
    .update(selection.history_bytes!)
    .update('\0')
    .update(inputDigest)
    .update('\0')
    .update(receiptBytes)
    .digest('hex');

  const config = cacheMatches(cached, sourceDigest)
    ? cached!.config
    : validateRuntimeConfig(
        composeDocuments(
          parseRuntimeConfigDocument(inputs.project),
          parseRuntimeConfigDocument(inputs.agents),
          parseRuntimeConfigDocument(inputs.flows),
        ).assembled,
        root,
        PROJECT_CONFIGURATION_PATHS.project,
      );

  assertCurrentProjectConfigurationBinding(access, config, inputDigest, receipt, inputs);

  return { source_digest: sourceDigest, config };
}

function assertProjectInputIdentity(
  inputDigest: string,
  receipt: ReturnType<typeof validateProjectInitializationReceipt>,
  activation: ReturnType<typeof validateProjectActivation>,
): void {
  assertCondition(
    inputDigest === receipt.current_input_digest &&
      receipt.operation_id === activation.operation_id &&
      receipt.bundle_digest === activation.bundle_digest &&
      receipt.input_digest === activation.input_digest &&
      receipt.config_digest === activation.config_digest &&
      projectInitializationIdentityDigest(receipt) === activation.receipt_identity_digest,
    'activated project configuration differs from its exact initialization closure',
  );
}

function assertProjectOutputClosure(
  access: Pick<ProjectConfigurationFiles, 'readBytes'>,
  outputs: readonly ProjectActivationOutput[],
  preparedArtifacts: ReturnType<typeof validateProjectInitializationReceipt>['prepared_artifacts'],
): void {
  const initialization = outputs.filter((output) => output.path === PROJECT_INITIALIZATION_PATH);

  const isConfigInput = (file: string): boolean =>
    Object.values(PROJECT_CONFIGURATION_PATHS).some((input) => input === file);

  const prepared = outputs.flatMap((output) =>
    output.path !== PROJECT_INITIALIZATION_PATH && !isConfigInput(output.path)
      ? [{ path: output.path, sha256: output.sha256 }]
      : [],
  );

  const expected = preparedArtifacts.filter((output) => !isConfigInput(output.path));
  assertCondition(initialization.length === 1, 'activated project initialization output is missing or duplicated');
  assertCondition(
    canonicalJsonDigest(prepared) === canonicalJsonDigest(expected),
    'activated project output closure differs from its receipt',
  );

  for (const output of outputs) {
    if (output.path !== PROJECT_INITIALIZATION_PATH && !isConfigInput(output.path)) {
      const digest = new Bun.CryptoHasher('sha256')
        .update(access.readBytes(output.path, 'activated project output'))
        .digest('hex');

      assertCondition(digest === output.sha256, 'activated project output changed: ' + output.path);
    }
  }
}

export function runtimeConfigDigest(config: AgentRuntimeConfig): string {
  if (!authorizedRuntimeConfigs.has(config)) return canonicalJsonDigest(config);
  // Loaded records have null prototypes; their frozen arrays retain this live hook check.
  canonicalJson([]);
  const existing = loadedConfigDigests.get(config);

  if (existing !== undefined) return existing;
  const digest = canonicalJsonDigest(config);
  loadedConfigDigests.set(config, digest);

  return digest;
}

function requireRegistration<T>(value: T | undefined, message: () => string): T {
  if (value === undefined) throw new RuntimeConfigError(message());

  return value;
}

export function resolveAgentRoleProfile(repositoryRoot: string, profileId: string): AgentRoleProfile {
  assertCondition(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(profileId), 'agent role profile id is invalid');
  const profile = loadRuntimeConfigForSelectedSource(repositoryRoot).agents.profiles[profileId];

  return requireRegistration(profile, () => 'agent role profile is not registered: ' + profileId);
}

export function resolveProviderWorkItemKind(
  config: AgentRuntimeConfig,
  provider: string,
  providerType: string,
): WorkItemKind {
  assertLoadedRuntimeConfig(config);

  const mapping = config.work_items.provider_mappings.find((item) =>
    [item.provider === provider, item.provider_type === providerType].every(Boolean),
  );

  return requireRegistration(
    mapping,
    () => 'work item provider type is not registered: ' + provider + '/' + providerType,
  ).canonical_kind;
}

function isSelectionText<Value>(value: Value): value is Value & string {
  return isString(value) && Boolean(value.trim());
}

function selectionList(input: readonly string[], index: number): readonly string[] {
  const invalid = 'workflow selection list ' + index + ' is invalid';
  assertCondition(isUnknownArray(input), invalid);
  const length = input.length;
  assertCondition(length <= 64, invalid);

  const values = Array.from({ length }, (_, item) => {
    assertCondition(Object.hasOwn(input, item), invalid);
    const value = input[item];
    assertCondition(isSelectionText(value), invalid);

    return value;
  });

  assertCondition(new Set(values).size === length, 'workflow selection list ' + index + ' contains duplicates');

  return values;
}

function validateWorkflowSelection(input: WorkItemSelection): WorkItemSelection {
  assertCondition(isPlainRecord(input), 'workflow selection must be a plain object');
  const fields = ['team', 'kind', 'intent', 'project', 'risk_flags', 'labels'];
  assertCondition(
    Object.keys(input).length === fields.length && fields.every((field) => Object.hasOwn(input, field)),
    'workflow selection fields are invalid',
  );
  const invalidIdentity = 'workflow selection identity is invalid';
  const { team } = input;
  assertCondition(isSelectionText(team), invalidIdentity);
  const { project } = input;
  assertCondition(isSelectionText(project), invalidIdentity);
  const { kind } = input;
  assertCondition(
    ['epic', 'feature', 'pbi', 'story', 'bug', 'task', 'research'].includes(kind),
    'workflow selection work item kind is invalid',
  );
  const { intent } = input;
  assertCondition(
    ['information_research', 'implementation_new', 'implementation_change', 'bug_fix', 'task_execution'].includes(
      intent,
    ),
    'workflow selection intent is invalid',
  );

  return {
    team,
    project,
    kind,
    intent,
    risk_flags: selectionList(input.risk_flags, 0),
    labels: selectionList(input.labels, 1),
  };
}

function matchesSelection(binding: WorkflowBinding, selection: WorkItemSelection): boolean {
  return (
    binding.team === selection.team &&
    binding.work_item_kinds.includes(selection.kind) &&
    binding.intents.includes(selection.intent) &&
    (binding.projects.includes('*') || binding.projects.includes(selection.project)) &&
    (binding.risks.includes('*') || selection.risk_flags.some((risk) => binding.risks.includes(risk))) &&
    binding.labels.every((label) => selection.labels.includes(label))
  );
}

function matchingBinding(
  bindings: readonly WorkflowBinding[],
  selection: WorkItemSelection,
): WorkflowBinding | undefined {
  let best: WorkflowBinding | undefined;

  for (const binding of bindings) {
    if (best !== undefined && binding.priority >= best.priority) continue;

    if (matchesSelection(binding, selection)) best = binding;
  }

  return best;
}

export function requireConfiguredOperation(
  config: AgentRuntimeConfig,
  id: string,
  tool: string,
  governanceStage: string,
  evidenceClass: AgentRuntimeConfig['operations']['registry'][number]['evidence_class'],
): AgentRuntimeConfig['operations']['registry'][number] {
  assertLoadedRuntimeConfig(config);
  const operation = config.operations.registry.find((entry) => entry.id === id);
  assertCondition(
    [
      operation?.tool === tool,
      operation?.governance_stage === governanceStage,
      operation?.evidence_class === evidenceClass,
    ].every(Boolean),
    'configured operation is unavailable: ' + id,
  );

  return operation!;
}

export function selectWorkflow(
  config: AgentRuntimeConfig,
  selection: WorkItemSelection,
): { readonly binding_id: string; readonly workflow_id: string; readonly workflow: WorkflowDefinition } {
  const operation = requireConfiguredOperation(config, 'selectWorkflow', 'runtime.read', 'read-evidence', 'Decision');
  assertCondition(
    operation.profile === config.orchestration.mastra.default_profile,
    'configured operation profile is unavailable: selectWorkflow',
  );
  const validated = validateWorkflowSelection(selection);
  const team = config.teams[validated.team];

  assertCondition(team?.enabled === true, 'workflow selection team is unavailable');
  assertCondition(
    team.allowed_projects.includes(validated.project),
    'workflow selection project is not allowed for the team',
  );
  assertCondition(
    team.allowed_work_item_kinds.includes(validated.kind),
    'workflow selection work item kind is not allowed for the team',
  );

  const binding = matchingBinding(config.workflow_bindings, validated);
  assertCondition(binding !== undefined, 'no configured workflow binding matches the work item');
  const workflow = config.workflows[binding.workflow];

  assertCondition(workflow !== undefined, 'selected workflow is not registered');

  return Object.freeze({
    binding_id: binding.id,
    workflow_id: binding.workflow,
    workflow,
  });
}

export function validateConfiguredRepositoryAccess(repositoryRoot: string): SafeRepositoryAccess {
  const root = path.resolve(repositoryRoot);
  loadRuntimeConfigForSelectedSource(root);

  return requireSafeRepositoryAccess(root);
}
