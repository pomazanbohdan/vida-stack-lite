import path from 'node:path';
import { validateRuntimeInitializationReceipt } from '../src/config/runtime-initialization-receipt-validation.ts';
import { readRuntimePackageResourceText, runtimePackageAccess } from '../src/config/runtime-config.ts';
import { repositoryReadOnlyObservation, requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { canonicalRepositoryRoot, deriveWorkspaceId } from '../src/workspace-identity.ts';
import { withExclusiveInitConfigAdmission } from '../src/config/storage-read-admission.ts';
import { captureConsumerConfiguration, captureConsumerConfigurationForRecovery } from './init-configuration.ts';
import type {
  ConfigurationRecovery,
  VersionedConsumerConfigurationRequest as ConsumerConfigurationRequest,
} from './init-configuration.ts';
import { RUNTIME_INITIALIZATION_PATH, assertConsumerCleanInitializationInactive } from '../src/config/project-paths.ts';
import { derivePendingConfigurationReceipt } from './init-core.ts';
import {
  consumerConfigurationProjectMappings,
  decoder,
  decoded,
  sha,
  validateConsumerConfigurationOperation,
  configurationArchivePath,
  configurationJournalHeader,
  retiredConfigurationJournalSchema,
  retiredConfigurationArchivePath,
  retiredConfigurationJournalRefusal,
  validateFrozenRelocation,
} from './consumer-configuration-validation.ts';
import type { Bytes, ConsumerConfigurationOperation, FrozenRelocation } from './consumer-configuration-validation.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';
import { SHA256_HEX } from '../src/contracts/check-primitives.ts';

const pending = '.agent/runtime-initialization.pending.v1.json';

/** Observe only. A valid record conveys no right to resume it. */
export function inspectConsumerConfigurationOperation(projectRoot: string) {
  if (
    !path.isAbsolute(projectRoot) ||
    path.resolve(projectRoot) !== projectRoot ||
    canonicalRepositoryRoot(projectRoot) !== projectRoot
  )
    throw new Error('Project root must be canonical and physical');
  const view = repositoryReadOnlyObservation(requireSafeRepositoryAccess(projectRoot));

  if (!view.fileExists(pending, 'pending initialization')) return { status: 'no_pending' };

  try {
    const value: unknown = JSON.parse(decoder.decode(view.readBytes(pending, 'pending initialization')));

    if (retiredConfigurationJournalSchema.safeParse(value).success)
      return { status: 'unsupported_configuration_journal' };

    try {
      const operation = validateConsumerConfigurationOperation(value);

      return { status: operation.root === projectRoot ? 'configuration_pending' : 'unknown_pending' };
    } catch {
      const raw = readRuntimePackageResourceText(
        runtimePackageAccess(),
        'schemas/runtime-initialization.v1.schema.json',
        'initialization schema',
      );

      validateRuntimeInitializationReceipt(value, raw);

      return { status: 'legacy_initialization_pending' };
    }
  } catch {
    return { status: 'unknown_pending' };
  }
}

const configPath = 'agent-runtime.config.v1.yaml';
const encoded = (bytes: Uint8Array): Bytes => ({ base64: Buffer.from(bytes).toString('base64'), sha256: sha(bytes) });
const serialize = (record: ConsumerConfigurationOperation): string => JSON.stringify(record) + '\n';

const policyPath = 'docs/agent-instructions/documentation-policy.v1.json';

type Completion = {
  readonly operation_id: string;
  readonly status: 'completed';
  readonly relocation?: {
    readonly source_directories_retained: number;
    readonly source_empty_directories_retained: number;
  };
};

/** Freeze only the qualified capture. Recovery must requalify each original object before reading its bytes. */
export function freezeConsumerRelocation(
  request: ConsumerConfigurationRequest,
  capture: ReturnType<typeof captureConsumerConfiguration>,
  rootIdentity: string,
): FrozenRelocation {
  const relocation: FrozenRelocation = {
    inventory: capture.relocationInventory.map((item) => ({
      ...item,
      files: item.files.map(({ source, destination, identity, sha256, bytes }) => {
        if (sha(bytes) !== sha256) throw new Error('Relocation capture bytes differ from digest');

        return { source, destination, identity, sha256, size: bytes.length, state: 'not-started' as const };
      }),
    })),
    policy: {
      before: encoded(capture.before[3]!),
      target: encoded(Buffer.from(capture.targetPolicy)),
      state: 'not-started',
    },
  };

  validateFrozenRelocation({
    request,
    before: capture.before.map(encoded),
    target: encoded(Buffer.from(capture.targetConfig)),
    root_identity: rootIdentity,
    relocation,
  });

  if (
    JSON.stringify(capture.plan.request.project_moves) !== JSON.stringify(relocation.inventory.map((item) => item.move))
  )
    throw new Error('Relocation capture differs from plan');

  return relocation;
}

function rootIdentity(root: string): string {
  if (!path.isAbsolute(root) || path.resolve(root) !== root || canonicalRepositoryRoot(root) !== root)
    throw new Error('Project root must be canonical and physical');

  return requireSafeRepositoryAccess(root).directoryIdentity('.', 'configuration root');
}

type Capture = ReturnType<typeof captureConsumerConfiguration>;

type Access = ReturnType<typeof requireSafeRepositoryAccess>;

type Admission = { readonly assertActive: () => void };

type MoveItem = FrozenRelocation['inventory'][number];

function sameModel(left: ConsumerConfigurationRequest, right: ConsumerConfigurationRequest) {
  if (left.schema !== right.schema) return false;

  if (left.schema !== 'ConsumerConfigurationRequest/v2' || right.schema !== 'ConsumerConfigurationRequest/v2')
    return true;

  return (
    JSON.stringify(left.productModel) === JSON.stringify(right.productModel) &&
    JSON.stringify(left.legacyProjectIdMap ?? {}) === JSON.stringify(right.legacyProjectIdMap ?? {})
  );
}

function sameRequest(left: ConsumerConfigurationRequest, right: ConsumerConfigurationRequest): boolean {
  return (
    left.projectRoot === right.projectRoot &&
    left.repository === right.repository &&
    JSON.stringify(consumerConfigurationProjectMappings(left)) ===
      JSON.stringify(consumerConfigurationProjectMappings(right)) &&
    JSON.stringify(left.teamProjectGrants ?? []) === JSON.stringify(right.teamProjectGrants ?? []) &&
    JSON.stringify(left.projectMoves ?? []) === JSON.stringify(right.projectMoves ?? []) &&
    sameModel(left, right)
  );
}

function matchesPlan(capture: Capture, record: ConsumerConfigurationOperation) {
  return (
    capture.plan.binding === record.binding &&
    capture.plan.operation_id === record.operation_id &&
    Buffer.from(capture.targetConfig).equals(decoded(record.target))
  );
}

function checkBeforeIntent(fresh: Capture, record: ConsumerConfigurationOperation) {
  if (
    (fresh.receipt === null) !== (record.receipt === null) ||
    (fresh.receipt && record.receipt && !fresh.receipt.equals(decoded(record.receipt.before))) ||
    !matchesPlan(fresh, record)
  )
    throw new Error('Configuration binding changed before intent');
}

function assertRoot(proof: Admission, root: string, identity: string) {
  proof.assertActive();

  if (rootIdentity(root) !== identity) throw new Error('Root identity changed');
}

/** Start one configuration operation from a freshly bound plan. */
export async function applyConsumerConfiguration(
  request: ConsumerConfigurationRequest,
  expectedBinding: string,
  operationId: string,
  executorModel?: string,
): Promise<Completion> {
  const frozenRequest = structuredClone(request);
  const root = frozenRequest.projectRoot;
  const initialIdentity = rootIdentity(root);

  if (!SHA256_HEX.test(expectedBinding) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(operationId))
    throw new Error('Invalid operation identity or binding');
  const workspace = deriveWorkspaceId(frozenRequest.repository, root);

  return withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
    assertRoot(proof, root, initialIdentity);
    const access = requireSafeRepositoryAccess(root);
    assertConsumerCleanInitializationInactive(repositoryReadOnlyObservation(access));

    if (access.fileExists(configurationArchivePath(operationId), 'configuration archive'))
      throw new Error('Configuration archive already exists');
    const capture = captureConsumerConfiguration(frozenRequest, executorModel);

    if (capture.plan.binding !== expectedBinding) throw new Error('Configuration plan binding changed');

    if (capture.plan.operation_id !== operationId)
      throw new Error('Configuration operation identity differs from plan');

    const derived = capture.receipt
      ? await derivePendingConfigurationReceipt(frozenRequest, capture, proof.assertActive, undefined, executorModel)
      : null;

    const operationInput = {
      ...configurationJournalHeader,
      operation_id: operationId,
      root,
      root_identity: initialIdentity,
      workspace_id: workspace,
      request: frozenRequest,
      binding: capture.plan.binding,
      before: capture.before.map(encoded),
      target: encoded(Buffer.from(capture.targetConfig)),
      receipt: derived
        ? { before: encoded(derived.beforeReceipt), target: encoded(Buffer.from(derived.targetReceipt)) }
        : null,
    };

    if (capture.relocationInventory.length)
      Object.assign(operationInput, {
        relocation: freezeConsumerRelocation(frozenRequest, capture, initialIdentity),
      });

    Object.assign(operationInput, { progress: 'intent' });

    const record = validateConsumerConfigurationOperation(operationInput);

    assertRoot(proof, root, initialIdentity);
    await access.ensureDirectoryAsync('.agent', 'configuration namespace');
    assertRoot(proof, root, initialIdentity);
    access.assertDirectory('.agent', 'configuration namespace');

    if (access.fileExists(configurationArchivePath(operationId), 'configuration archive'))
      throw new Error('Configuration archive already exists');
    const fresh = captureConsumerConfiguration(frozenRequest, executorModel);

    checkBeforeIntent(fresh, record);
    const intent = serialize(record);
    await access.writeExclusiveAtomicAsync(pending, intent, 'configuration intent');

    return finishOperation(record, Buffer.from(intent), proof, executorModel);
  });
}

function readOperation(view: ReturnType<typeof repositoryReadOnlyObservation>, operationId: string) {
  const hasPending = view.fileExists(pending, 'configuration intent');
  const archive = configurationArchivePath(operationId);
  const hasArchive = view.fileExists(archive, 'configuration archive');

  if (hasPending && hasArchive) throw new Error('Configuration pending and archive conflict');

  if (hasPending) return { bytes: view.readBytes(pending, 'configuration intent'), archived: false };

  if (hasArchive) return { bytes: view.readBytes(archive, 'configuration archive'), archived: true };

  throw new Error(
    view.fileExists(retiredConfigurationArchivePath(operationId), 'configuration archive')
      ? retiredConfigurationJournalRefusal
      : 'Configuration operation not found',
  );
}

/** Resume only the exact owned journal and its observed old or target state. */
export async function resumeConsumerConfiguration(
  request: ConsumerConfigurationRequest,
  operationId: string,
  executorModel?: string,
): Promise<Completion> {
  if (!isStringValue(operationId) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(operationId))
    throw new Error('Invalid operation identity');
  const frozenRequest = structuredClone(request);
  const root = frozenRequest.projectRoot;
  const identity = rootIdentity(root);
  const workspace = deriveWorkspaceId(frozenRequest.repository, root);

  return withExclusiveInitConfigAdmission(root, workspace, async (proof) => {
    proof.assertActive();
    const access = requireSafeRepositoryAccess(root);
    const view = repositoryReadOnlyObservation(access);
    assertConsumerCleanInitializationInactive(view);
    const { bytes, archived } = readOperation(view, operationId);
    const record = validateConsumerConfigurationOperation(JSON.parse(decoder.decode(bytes)));

    if (
      record.operation_id !== operationId ||
      record.root !== root ||
      record.root_identity !== identity ||
      record.workspace_id !== workspace ||
      !sameRequest(record.request, frozenRequest)
    )
      throw new Error('Configuration operation identity differs');

    if (archived) return observeArchivedCompletion(record, bytes, proof, executorModel);

    return finishOperation(record, bytes, proof, executorModel);
  });
}

function completedResult(record: ConsumerConfigurationOperation): Completion {
  if (!record.relocation) return { operation_id: record.operation_id, status: 'completed' };
  const dirs = record.relocation.inventory.flatMap((item) => item.directories);
  const view = repositoryReadOnlyObservation(requireSafeRepositoryAccess(record.root));

  return {
    operation_id: record.operation_id,
    status: 'completed',
    relocation: {
      source_directories_retained: dirs.length,
      source_empty_directories_retained: dirs.filter(
        (dir) => view.listFiles(dir.path, 'retained source directory').length === 0,
      ).length,
    },
  };
}

/** Observe a complete owned archive without replaying effects. */

function incompleteDirectories(item: MoveItem) {
  if (item.pendingDirectory) return true;
  const targets = new Set(item.targetDirectories?.map((dir) => dir.path));

  return item.directories.some(
    (dir) =>
      dir.path !== item.move.oldRoot && !targets.has(item.move.newRoot + dir.path.slice(item.move.oldRoot.length)),
  );
}

function incompleteRelocation(relocation: FrozenRelocation) {
  return (
    relocation.policy.state !== 'completed' ||
    relocation.inventory.some(
      (item) => item.files.some((file) => file.state !== 'completed') || incompleteDirectories(item),
    )
  );
}

function recoveryBytes(record: ConsumerConfigurationOperation) {
  return {
    before: record.before.map(decoded),
    target: decoded(record.target),
    beforeReceipt: record.receipt ? decoded(record.receipt.before) : null,
    targetReceipt: record.receipt ? decoded(record.receipt.target) : null,
  };
}

function captureRecovery(
  record: ConsumerConfigurationOperation,
  recovery: ConfigurationRecovery,
  executorModel?: string,
) {
  const capture = captureConsumerConfigurationForRecovery(record.request, recovery, executorModel);

  if ((!recovery.archived && (capture.receipt === null) !== (record.receipt === null)) || !matchesPlan(capture, record))
    throw new Error('Frozen configuration binding changed');

  return capture;
}

async function verifyReceipt(
  record: ConsumerConfigurationOperation,
  capture: Capture,
  proof: Admission,
  recovery: ConfigurationRecovery,
  executorModel?: string,
) {
  if (!record.receipt) throw new Error('Frozen receipt binding changed');

  const derived = await derivePendingConfigurationReceipt(
    record.request,
    capture,
    proof.assertActive,
    recovery,
    executorModel,
  );

  if (
    !derived.beforeReceipt.equals(decoded(record.receipt.before)) ||
    !Buffer.from(derived.targetReceipt).equals(decoded(record.receipt.target))
  )
    throw new Error('Frozen receipt binding changed');
}

async function observeArchivedCompletion(
  record: ConsumerConfigurationOperation,
  archive: Buffer,
  proof: Admission,
  executorModel?: string,
): Promise<Completion> {
  if (
    record.operation_id !== `config-${record.binding}` ||
    record.progress !== 'complete' ||
    (record.relocation && incompleteRelocation(record.relocation))
  )
    throw new Error('Configuration archive is not complete');

  const recovery = {
    archived: true as const,
    archive,
    ...recoveryBytes(record),
  };

  const check = () => {
    assertRoot(proof, record.root, record.root_identity);

    return captureRecovery(record, recovery, executorModel);
  };

  const capture = check();

  if (!record.receipt && !record.relocation) return completedResult(record);

  if (record.receipt) await verifyReceipt(record, capture, proof, recovery, executorModel);

  const result = completedResult(record);
  check();

  return result;
}

function readOutputState(access: Access, record: ConsumerConfigurationOperation) {
  const current = access.readBytes(configPath, 'configuration output');
  const old = current.equals(decoded(record.before[2]!));
  const target = current.equals(decoded(record.target));

  if ((!old && !target) || (record.progress !== 'intent' && !target))
    throw new Error('Configuration output does not match journal progress');

  if (!record.receipt) return { old, target, receiptOld: false, receiptTarget: false };
  const receipt = access.readBytes(RUNTIME_INITIALIZATION_PATH, 'initialization receipt');
  const receiptOld = receipt.equals(decoded(record.receipt.before));
  const receiptTarget = receipt.equals(decoded(record.receipt.target));

  if (!receiptOld && !receiptTarget) throw new Error('Receipt state differs');

  return { old, target, receiptOld, receiptTarget };
}

async function finishOperation(
  initial: ConsumerConfigurationOperation,
  initialBytes: Buffer,
  proof: Admission,
  executorModel?: string,
): Promise<Completion> {
  let record = initial;
  let bytes = initialBytes;
  const access = requireSafeRepositoryAccess(record.root);

  const revalidate = async () => {
    assertRoot(proof, record.root, record.root_identity);
    const recovery = { pending: bytes, ...recoveryBytes(record) };
    const capture = captureRecovery(record, recovery, executorModel);

    if (record.receipt) await verifyReceipt(record, capture, proof, recovery, executorModel);

    return readOutputState(access, record);
  };

  const advance = async (progress: ConsumerConfigurationOperation['progress']) => {
    const current = await revalidate();

    if (
      !current.target ||
      ((progress === 'receipt_applied' || progress === 'complete') && record.receipt && !current.receiptTarget)
    )
      throw new Error('Configuration or receipt target has not been observed');
    const next = { ...record, progress };
    const nextText = serialize(next);
    proof.assertActive();
    await access.replaceAtomicAsync(pending, sha(bytes), nextText, 'configuration intent progress');
    record = next;
    bytes = Buffer.from(nextText);
  };

  const updateRelocation = async (nextRelocation: FrozenRelocation) => {
    await revalidate();
    const next = { ...record, relocation: nextRelocation };
    validateConsumerConfigurationOperation(next);
    const nextText = serialize(next);
    proof.assertActive();
    await access.replaceAtomicAsync(pending, sha(bytes), nextText, 'relocation intent progress');
    record = next;
    bytes = Buffer.from(nextText);
  };

  const currentIntent = () => {
    proof.assertActive();

    if (
      rootIdentity(record.root) !== record.root_identity ||
      !access.readBytes(pending, 'relocation intent').equals(bytes)
    )
      throw new Error('Relocation intent ownership changed');
  };

  const finishMove = async (i: number) => {
    const setItem = async (item: MoveItem) => {
      const relocation = record.relocation!;
      await updateRelocation({
        ...relocation,
        inventory: relocation.inventory.map((entry, index) => (index === i ? item : entry)),
      });
    };

    const getItem = () => record.relocation!.inventory[i]!;

    const rememberDirectory = async (target: string) => {
      const item = getItem();
      const directory = { path: target, identity: access.directoryIdentity(target, 'relocation target directory') };
      const { pendingDirectory: _pendingDirectory, ...rest } = item;
      await setItem({ ...rest, targetDirectories: [...(item.targetDirectories ?? []), directory] });
    };

    const item = getItem();

    if (item.pendingDirectory) await rememberDirectory(item.pendingDirectory);

    const paths = item.directories
      .map((dir) => item.move.newRoot + dir.path.slice(item.move.oldRoot.length))
      .filter((dir) => dir !== item.move.newRoot)
      .sort((a, b) => a.split('/').length - b.split('/').length || a.localeCompare(b));

    const targets = new Set(getItem().targetDirectories?.map((dir) => dir.path));

    for (const target of paths) {
      if (targets.has(target)) continue;
      await setItem({ ...getItem(), pendingDirectory: target });
      currentIntent();
      await access.ensureDirectoryAsync(target, 'relocation target directory');
      await rememberDirectory(target);
      targets.add(target);
    }

    await finishFiles(getItem, setItem);
  };

  const finishFiles = async (getItem: () => MoveItem, setItem: (item: MoveItem) => Promise<void>) => {
    const count = getItem().files.length;

    for (let j = 0; j < count; j++) {
      let item = getItem();
      const file = item.files[j]!;

      if (file.state === 'completed') continue;

      if (file.state === 'not-started') {
        await setItem({
          ...item,
          files: item.files.map((entry, index) => (index === j ? { ...entry, state: 'issued' as const } : entry)),
        });
        currentIntent();
        await access.moveNoReplaceAsync(file.source, file.destination, file.sha256, 'relocation file');
      }

      item = getItem();
      await setItem({
        ...item,
        files: item.files.map((entry, index) => (index === j ? { ...entry, state: 'completed' as const } : entry)),
      });
    }
  };

  const finishPolicy = async () => {
    let relocation = record.relocation!;

    if (relocation.inventory.some((item) => item.files.some((file) => file.state !== 'completed')))
      throw new Error('Relocation files are incomplete');

    if (relocation.policy.state === 'not-started') {
      if (decoded(relocation.policy.before).equals(decoded(relocation.policy.target))) {
        if (relocation.inventory.some(incompleteDirectories))
          throw new Error('Relocation target directories are incomplete');
      } else {
        await updateRelocation({ ...relocation, policy: { ...relocation.policy, state: 'issued' } });
        currentIntent();
        await access.replaceAtomicAsync(
          policyPath,
          relocation.policy.before.sha256,
          decoder.decode(decoded(relocation.policy.target)),
          'relocation policy',
        );
      }
    }

    relocation = record.relocation!;
    await revalidate();

    if (!access.readBytes(policyPath, 'relocation policy').equals(decoded(relocation.policy.target)))
      throw new Error('Relocation policy outcome is unknown');

    if (relocation.policy.state !== 'completed')
      await updateRelocation({ ...relocation, policy: { ...relocation.policy, state: 'completed' } });
  };

  if (record.relocation) {
    if (record.progress !== 'intent' && incompleteRelocation(record.relocation))
      throw new Error('Relocation progress precedes effects');

    for (let i = 0; i < record.relocation.inventory.length; i++) await finishMove(i);
    await finishPolicy();
  }

  const finishOutputs = async () => {
    const state = await revalidate();

    if (record.progress === 'intent' && state.old && !state.target) {
      proof.assertActive();
      await access.replaceAtomicAsync(
        configPath,
        record.before[2]!.sha256,
        decoder.decode(decoded(record.target)),
        'configuration output',
      );
    }

    if (record.progress === 'intent') await advance('config_applied');

    if (record.progress === 'config_applied') {
      const receiptState = await revalidate();

      if (record.receipt && receiptState.receiptOld && !receiptState.receiptTarget) {
        proof.assertActive();
        await access.replaceAtomicAsync(
          RUNTIME_INITIALIZATION_PATH,
          record.receipt.before.sha256,
          decoder.decode(decoded(record.receipt.target)),
          'initialization receipt',
        );
      }

      await advance('receipt_applied');
    }

    if (record.progress === 'receipt_applied') await advance('complete');
  };

  await finishOutputs();
  await revalidate();
  const result = completedResult(record);

  if (access.fileExists(configurationArchivePath(record.operation_id), 'configuration archive'))
    throw new Error('Configuration archive already exists');
  proof.assertActive();
  await access.moveNoReplaceAsync(
    pending,
    configurationArchivePath(record.operation_id),
    sha(bytes),
    'configuration archive',
  );
  proof.assertActive();

  if (
    access.fileExists(pending, 'configuration intent') ||
    !access.readBytes(configurationArchivePath(record.operation_id), 'configuration archive').equals(bytes)
  )
    throw new Error('Configuration archive outcome is unknown');

  return result;
}
