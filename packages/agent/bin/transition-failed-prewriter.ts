import {
  createCliHostStateStore,
  closeWorkspaceDatabaseWithAdmission,
  openCliWorkspaceDatabase,
  assertCliWorkspaceDatabaseFile,
} from './workspace-database-cli.ts';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { loadRuntimeConfig } from '../src/config/runtime-config.ts';
import { loadProjectSetContext } from '../src/config/project-context.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';

import { sessionHandoffDatabasePath } from '../src/config/project-paths.ts';
import { validateFailedPrewriterRecoveryBasis } from '../src/orchestration/failed-prewriter-recovery.ts';
import {
  validateFailedPrewriterTransitionRequest,
  type FailedPrewriterRecoveryReceipt,
} from '../src/orchestration/failed-prewriter-transition.ts';
import { verifyFailedPrewriterCurrent } from './recover-failed-prewriter-owner.ts';
import { isRecoveryText, isRecoveryWorkIdentity } from './recovery-request-fields.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

/** @type {(condition: unknown, message: string) => asserts condition} */
const requireTransition: (condition: unknown, message: string) => asserts condition = (condition, message) => {
  if (!condition) throw Error(`failed prewriter transition: ${message}`);
};
/** @param {unknown} left @param {unknown} right */

const same = (left: unknown, right: unknown): boolean => canonicalJsonDigest(left) === canonicalJsonDigest(right);

/** @param {import('../src/host-state.ts').HostStateStore} store
 * @param {import('../src/orchestration/failed-prewriter-transition.ts').FailedPrewriterTransitionRequest} request
 */
function committedTransitionJournalVersion(
  store: import('../src/host-state.ts').HostStateStore,
  request: import('../src/orchestration/failed-prewriter-transition.ts').FailedPrewriterTransitionRequest,
): import('../src/host-state.ts').StateVersion {
  const receipt = store.readFailedPrewriterRecoveryReceipt(request.identity, request.attempt);

  if (!receipt || !same(receipt.request, request))
    throw Error('failed prewriter transition: committed recovery receipt differs from its request');

  return receipt.journal_version;
}

type WorkIdentity = import('../src/host-state.ts').WorkIdentity;

type StateVersion = import('../src/host-state.ts').StateVersion;

type HostTransitionSnapshot = ReturnType<import('../src/host-state.ts').HostStateStore['transitionFailedPrewriter']>;

type FailedPrewriterTransitionRequest =
  import('../src/orchestration/failed-prewriter-transition.ts').FailedPrewriterTransitionRequest;

interface TransitionOptions {
  mode: 'inspect' | 'apply' | 'status';
  root: string;
  requestPath: string;
}

type TransitionResult =
  | {
      status: 'failed_prewriter_transition_recorded';
      work_version: StateVersion;
      ledger_version: StateVersion;
      journal_version: StateVersion;
      request: FailedPrewriterTransitionRequest;
      failed_reports_preserved: true;
      rights_granted: false;
      runtime_accepted: false;
      effects_reissued: false;
    }
  | {
      status: 'failed_prewriter_transition_ready';
      request: FailedPrewriterTransitionRequest;
      rights_granted: false;
      runtime_accepted: false;
      same_attempt: true;
    }
  | {
      status: 'failed_prewriter_transition_applied';
      work_version: HostTransitionSnapshot['workVersion'];
      ledger_version: HostTransitionSnapshot['ledgerVersion'];
      journal_version: StateVersion;
      failed_reports_preserved: true;
      readonly_wave_unissued: true;
      rights_granted: false;
      runtime_accepted: false;
    };

interface TransitionInput {
  schema: 'FailedPrewriterTransitionInput/v1';
  identity: WorkIdentity;
  attempt: number;
  nativeSessionHandle: string;
  recovery_id: string;
  request?: unknown;
}

/** @param {readonly string[]} args @returns {TransitionOptions} */
function transitionOptions(args: readonly string[]): TransitionOptions {
  requireTransition(args.length === 6, 'mode, root and input are required');
  /** @type {Map<string, string>} */
  const values = new Map<string, string>();

  for (let index = 0; index < args.length; index += 2) {
    const key = args[index],
      value = args[index + 1];

    requireTransition(key !== undefined && !values.has(key) && value, 'arguments invalid');
    values.set(key, value);
  }

  const mode = values.get('--mode'),
    root = values.get('--project-root'),
    requestPath = values.get('--request');

  requireTransition([...values.keys()].sort().join(',') === '--mode,--project-root,--request', 'argument set invalid');
  requireTransition(mode === 'inspect' || mode === 'apply' || mode === 'status', 'argument set invalid');
  requireTransition(root !== undefined && path.isAbsolute(root) && requestPath !== undefined, 'argument set invalid');

  return { mode, root, requestPath };
}

function transitionInput(value: unknown, inspecting: boolean): TransitionInput {
  requireTransition(isPlainRecord(value), 'input shape invalid');
  const fields = 'attempt,identity,nativeSessionHandle,recovery_id,' + (inspecting ? '' : 'request,') + 'schema';
  requireTransition(
    Object.keys(value).sort().join(',') === fields &&
      value.schema === 'FailedPrewriterTransitionInput/v1' &&
      isRecoveryWorkIdentity(value.identity) &&
      isRecoveryText(value.nativeSessionHandle, 256) &&
      isStringValue(value.recovery_id) &&
      isNumberValue(value.attempt) &&
      Number.isSafeInteger(value.attempt) &&
      value.attempt > 0,
    'input shape invalid',
  );

  return {
    schema: value.schema,
    identity: value.identity,
    attempt: value.attempt,
    nativeSessionHandle: value.nativeSessionHandle,
    recovery_id: value.recovery_id,
    request: value.request,
  };
}

function recordedTransition(
  recorded: FailedPrewriterRecoveryReceipt,
  input: TransitionInput,
  inspecting: boolean,
): TransitionResult {
  requireTransition(
    recorded.request.recovery_id === input.recovery_id &&
      recorded.request.nativeSessionHandle === input.nativeSessionHandle &&
      same(recorded.request.identity, input.identity) &&
      recorded.request.attempt === input.attempt &&
      (inspecting || same(input.request, recorded.request)),
    'recorded recovery intent differs',
  );

  return {
    status: 'failed_prewriter_transition_recorded',
    work_version: recorded.work_version,
    ledger_version: recorded.ledger_version,
    journal_version: recorded.journal_version,
    request: recorded.request,
    failed_reports_preserved: true,
    rights_granted: false,
    runtime_accepted: false,
    effects_reissued: false,
  };
}

export function transitionFailedPrewriter(args: readonly string[]): TransitionResult {
  const { mode, root, requestPath } = transitionOptions(args),
    access = requireSafeRepositoryAccess(root);

  const bytes = access.readBytes(requestPath, 'failed prewriter transition input');
  requireTransition(bytes.length > 0 && bytes.length <= 1024 * 1024, 'input exceeds bound');
  /** @type {unknown} */
  const parsed: unknown = JSON.parse(bytes.toString('utf8'));

  const inspecting = mode !== 'apply',
    input = transitionInput(parsed, inspecting);

  const config = loadRuntimeConfig(root),
    project = loadProjectSetContext(root, config, input.identity.repository_id, input.identity.project_ids);

  requireTransition(
    same(input.identity, {
      repository_id: project.repository_id,
      project_ids: project.project_ids,
      integrations_digest: project.integrations_digest,
      work_id: input.identity.work_id,
    }),
    'project identity differs',
  );
  const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
  const file = sessionHandoffDatabasePath(root, config);
  assertCliWorkspaceDatabaseFile(access, file);
  const database = openCliWorkspaceDatabase(root, file, workspaceId, inspecting);

  try {
    const store = createCliHostStateStore(database, workspaceId, undefined, undefined, undefined, undefined, root);
    const recorded = store.readFailedPrewriterRecoveryReceipt(input.identity, input.attempt);

    if (recorded) return recordedTransition(recorded, input, inspecting);

    requireTransition(mode !== 'status', 'recovery has no recorded result');
    const { host, journal } = store.readWorkSessionSnapshot(input.identity, input.attempt);
    requireTransition(
      host.work && host.ledger && host.workVersion && host.ledgerVersion && journal,
      'original work unavailable',
    );
    validateFailedPrewriterRecoveryBasis({
      identity: input.identity,
      attempt: input.attempt,
      work: host.work,
      ledger: host.ledger,
      journal: journal.state,
      nativeSessionHandle: input.nativeSessionHandle,
      now: Date.now(),
      leaseState: 'live',
    });

    const request = validateFailedPrewriterTransitionRequest({
      schema: 'FailedPrewriterTransitionRequest/v1',
      recovery_id: input.recovery_id,
      identity: input.identity,
      attempt: input.attempt,
      nativeSessionHandle: input.nativeSessionHandle,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
    });

    const verifyCurrent = (
      work: import('../src/host-state.ts').WorkState,
      state: import('../src/orchestration/persistent-session-handoff.ts').MastraSessionLedgerState,
    ) => {
      verifyFailedPrewriterCurrent(root, input, project.project_context_digest, work, state);
      requireTransition(access.readBytes(requestPath, 'transition input stability').equals(bytes), 'request changed');
    };

    if (inspecting) {
      verifyCurrent(host.work, journal.state);

      return {
        status: 'failed_prewriter_transition_ready',
        request,
        rights_granted: false,
        runtime_accepted: false,
        same_attempt: true,
      };
    }

    requireTransition(same(request, input.request), 'frozen transition or current versions changed');

    const result = store.transitionFailedPrewriter({ request, verifyCurrent });

    return {
      status: 'failed_prewriter_transition_applied',
      work_version: result.workVersion,
      ledger_version: result.ledgerVersion,
      journal_version: committedTransitionJournalVersion(store, request),
      failed_reports_preserved: true,
      readonly_wave_unissued: true,
      rights_granted: false,
      runtime_accepted: false,
    };
  } finally {
    closeWorkspaceDatabaseWithAdmission(database);
  }
}
