import path from 'node:path';
import { canonicalJsonDigest } from '../contracts/public-ingress.js';
import type { HostStateSnapshot, HostStateStore, StateVersion, WorkIdentity } from '../host-state.js';

/** Exact HostState compare-and-swap references observed before a task-source operation. */
interface TaskSourceExpectedHost {
  readonly work: StateVersion;
  readonly ledger: StateVersion;
  readonly journal: { readonly attempt: number; readonly version: StateVersion };
  readonly maintenance_generation: number;
}

interface TaskSourceBindingInputObject {
  readonly schema?: unknown;
  readonly operation?: unknown;
  readonly operation_id?: unknown;
  readonly request_id?: unknown;
  readonly branch_ref?: unknown;
  readonly expected_host?: unknown;
  readonly canonical_host_root?: unknown;
  readonly source_root?: unknown;
  readonly work_id?: unknown;
  readonly attempt?: unknown;
  readonly thread_id?: unknown;
  readonly repository_id?: unknown;
  readonly project_ids?: unknown;
  readonly report_id?: unknown;
  readonly status?: unknown;
  readonly binding?: unknown;
  readonly reason?: unknown;
  readonly revision?: unknown;
  readonly digest?: unknown;
  readonly journal?: unknown;
  readonly ledger?: unknown;
  readonly maintenance_generation?: unknown;
  readonly work?: unknown;
  readonly version?: unknown;
  readonly config_digest?: unknown;
  readonly project_context_digest?: unknown;
  readonly entries?: unknown;
  readonly path?: unknown;
  readonly exists?: unknown;
  readonly bytes?: unknown;
  readonly sha256?: unknown;
  readonly source_scope?: unknown;
  readonly canonical_host_common_dir?: unknown;
  readonly common_dir?: unknown;
  readonly cwd?: unknown;
  readonly branch?: unknown;
  readonly head?: unknown;
}

interface TaskSourceBindingGitCandidate {
  readonly source_root: unknown;
  readonly common_dir: unknown;
  readonly branch: unknown;
  readonly head: unknown;
  readonly cwd: unknown;
}

interface TaskSourceBindingCandidates {
  readonly request: unknown;
  readonly source_scope: unknown;
  readonly canonical_host_common_dir: unknown;
  readonly git: TaskSourceBindingGitCandidate;
}

/** Project identity is bound to the current configuration and ProjectContext digests. */
interface TaskSourceContextBinding {
  readonly config_digest: string;
  readonly project_context_digest: string;
}

/** A source checkout observation bound to its canonical host and admitted work identity. */
export interface TaskSourceBinding {
  readonly schema: 'TaskSourceBinding/v1';
  readonly operation: TaskSourceBindingRequest['operation'];
  readonly operation_id: string;
  readonly request_id: string;
  readonly branch_ref?: string;
  readonly expected_host: TaskSourceExpectedHost;
  readonly work_id: string;
  readonly attempt: number;
  readonly thread_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
  readonly canonical_host_root: string;
  readonly source_root: string;
  readonly config_digest: string;
  readonly project_context_digest: string;
  readonly source_scope: TaskSourceScope;
  readonly branch: string | null;
  readonly canonical_host_common_dir: string;
  readonly common_dir: string;
  readonly head: string;
  readonly cwd: string;
}

interface TaskSourceScope {
  readonly schema: 'ScopedSourceSnapshot/v1';
  readonly entries: readonly {
    readonly path: string;
    readonly exists: boolean;
    readonly bytes: number | null;
    readonly sha256: string | null;
  }[];
  readonly digest: string;
}

export interface TaskSourceGitObservation {
  readonly source_root: string;
  readonly common_dir: string;
  readonly branch: string | null;
  readonly head: string;
  readonly cwd: string;
}

/** Creating this typed request is the explicit opt-in; no request means no separate source tree. */
export interface TaskSourceBindingRequest extends TaskSourceContextBinding {
  readonly schema: 'TaskSourceBindingRequest/v1';
  readonly operation: 'inspect' | 'propose-create' | 'propose-adopt';
  readonly operation_id: string;
  readonly request_id: string;
  readonly branch_ref?: string;
  readonly expected_host: TaskSourceExpectedHost;
  readonly canonical_host_root: string;
  readonly source_root?: string;
  readonly work_id: string;
  readonly attempt: number;
  readonly thread_id: string;
  readonly repository_id: string;
  readonly project_ids: readonly string[];
}

/** A report is cooperative consistency data. It does not authenticate a tool call or grant rights. */
export interface TaskSourceBindingReport {
  readonly schema: 'TaskSourceBindingReport/v1';
  readonly operation: TaskSourceBindingRequest['operation'];
  readonly operation_id: string;
  readonly request_id: string;
  readonly report_id: string;
  readonly expected_host: TaskSourceExpectedHost;
  readonly status: 'observed' | 'proposed' | 'denied' | 'unknown';
  readonly binding: TaskSourceBinding | null;
  readonly reason?: string;
}

const digestPattern = /^[a-f0-9]{64}$/;
const operationPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;

export function validateTaskSourceBindingRequest(candidate: unknown): TaskSourceBindingRequest {
  const value = requireObject(candidate, 'task source request must be an object');
  const schema = value.schema;
  requireBinding(schema === 'TaskSourceBindingRequest/v1', 'task source request schema is invalid');
  const operation = value.operation;
  requireOperation(operation);
  const operationId = validateOperationId(value.operation_id, 'operation ID');
  const requestId = validateOperationId(value.request_id, 'request ID');
  const rawBranchRef = value.branch_ref;
  const branchRef = rawBranchRef === undefined ? undefined : validateCanonicalBranchRef(rawBranchRef);
  requireBinding(
    operation === 'inspect' || branchRef !== undefined,
    'branch ref is required for create and adopt proposals',
  );
  const expectedHost = validateExpectedHost(value.expected_host);
  const canonicalHostRoot = canonicalAbsolutePath(value.canonical_host_root, 'canonical host root');
  const rawSourceRoot = value.source_root;

  const sourceRoot = rawSourceRoot === undefined ? undefined : canonicalAbsolutePath(rawSourceRoot, 'task source root');

  const workId = value.work_id;
  requireBinding(typeof workId === 'string' && workId.length > 0 && workId.length <= 128, 'work ID is invalid');
  const attempt = value.attempt;
  requireBinding(typeof attempt === 'number' && Number.isSafeInteger(attempt) && attempt > 0, 'attempt is invalid');
  requireBinding(expectedHost.journal.attempt === attempt, 'Host journal attempt does not match the task attempt');
  const threadId = value.thread_id;
  requireBinding(typeof threadId === 'string' && threadId.length > 0 && threadId.length <= 256, 'thread ID is invalid');
  const repositoryId = value.repository_id;
  requireBinding(
    typeof repositoryId === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(repositoryId),
    'repository ID is invalid',
  );
  const projectIdsCandidate = value.project_ids;

  if (!Array.isArray(projectIdsCandidate) || projectIdsCandidate.length === 0 || projectIdsCandidate.length > 128)
    throw new Error('project set is invalid');

  const projectIds: string[] = [];

  for (let index = 0; index < projectIdsCandidate.length; index += 1) {
    const projectId: unknown = projectIdsCandidate[index];

    if (typeof projectId !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,63}$/.test(projectId))
      throw new Error('project set must contain unique canonical project IDs');

    projectIds.push(projectId);
  }

  projectIds.sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
  requireBinding(
    new Set(projectIds).size === projectIds.length,
    'project set must contain unique canonical project IDs',
  );
  const frozenProjectIds = Object.freeze(projectIds);
  const context = validateTaskSourceContext(value);

  const requestValue: Pick<TaskSourceBindingRequest, 'schema' | 'operation' | 'operation_id' | 'request_id'> &
    Partial<Pick<TaskSourceBindingRequest, 'branch_ref'>> = {
    schema: 'TaskSourceBindingRequest/v1',
    operation,
    operation_id: operationId,
    request_id: requestId,
  };

  if (branchRef !== undefined) Object.assign(requestValue, { branch_ref: branchRef });

  const withHost = Object.assign(requestValue, {
    expected_host: expectedHost,
    canonical_host_root: canonicalHostRoot,
  });

  if (sourceRoot !== undefined) Object.assign(withHost, { source_root: sourceRoot });

  const request: TaskSourceBindingRequest = Object.freeze(
    Object.assign(withHost, {
      work_id: workId,
      attempt,
      thread_id: threadId,
      repository_id: repositoryId,
      project_ids: frozenProjectIds,
      ...context,
    }),
  );

  requireBinding(
    canonicalJsonDigest(request) === canonicalJsonDigest(value),
    'task source request contains unexpected or noncanonical fields',
  );

  return request;
}

export function validateTaskSourceBindingReport(candidate: unknown): TaskSourceBindingReport {
  const value = requireObject(candidate, 'task source report must be an object');
  const schema = value.schema;
  requireBinding(schema === 'TaskSourceBindingReport/v1', 'task source report schema is invalid');
  const operation = value.operation;
  requireOperation(operation);
  const operationId = validateOperationId(value.operation_id, 'operation ID');
  const requestId = validateOperationId(value.request_id, 'request ID');
  const reportId = validateOperationId(value.report_id, 'report ID');
  const expectedHost = validateExpectedHost(value.expected_host);
  const statusCandidate = value.status;

  let status: TaskSourceBindingReport['status'];

  if (
    statusCandidate === 'observed' ||
    statusCandidate === 'proposed' ||
    statusCandidate === 'denied' ||
    statusCandidate === 'unknown'
  ) {
    status = statusCandidate;
  } else {
    throw new Error('task source report status is invalid');
  }

  const bindingCandidate = value.binding;
  requireBinding(
    bindingCandidate === null || (bindingCandidate !== undefined && typeof bindingCandidate === 'object'),
    'task source report binding is invalid',
  );
  requireBinding(
    (status === 'observed') === (bindingCandidate !== null),
    'observed reports require a binding and other outcomes must not contain one',
  );
  const binding = bindingCandidate === null ? null : validateTaskSourceBinding(bindingCandidate);
  const reasonCandidate = value.reason;

  let reason: string | undefined;

  if (reasonCandidate !== undefined) {
    if (typeof reasonCandidate !== 'string' || reasonCandidate.length > 512)
      throw new Error('task source report reason is invalid');
    reason = reasonCandidate;
  }

  const reportValue: Omit<TaskSourceBindingReport, 'reason'> = {
    schema: 'TaskSourceBindingReport/v1',
    operation,
    operation_id: operationId,
    request_id: requestId,
    report_id: reportId,
    expected_host: expectedHost,
    status,
    binding,
  };

  if (reason !== undefined) Object.assign(reportValue, { reason });

  const report: TaskSourceBindingReport = Object.freeze(reportValue);

  requireBinding(
    canonicalJsonDigest(report) === canonicalJsonDigest(value),
    'task source report contains unexpected or noncanonical fields',
  );

  return report;
}

/** Check exact cooperative request/report identity and binding correspondence. */
export function validateTaskSourceBindingExchange(
  requestCandidate: unknown,
  reportCandidate: unknown,
): TaskSourceBindingReport {
  const request = validateTaskSourceBindingRequest(requestCandidate);
  const report = validateTaskSourceBindingReport(reportCandidate);
  requireBinding(report.operation === request.operation, 'task source report operation does not match its request');
  requireBinding(
    report.operation_id === request.operation_id,
    'task source report operation ID does not match its request',
  );
  requireBinding(report.request_id === request.request_id, 'task source report request ID does not match its request');
  requireBinding(
    canonicalJsonDigest(report.expected_host) === canonicalJsonDigest(request.expected_host),
    'task source report Host CAS references do not match its request',
  );

  if (report.binding !== null) {
    const binding = report.binding;
    requireBinding(binding.operation === request.operation, 'task source binding operation does not match its request');
    requireBinding(
      binding.operation_id === request.operation_id,
      'task source binding operation ID does not match its request',
    );
    requireBinding(
      binding.request_id === request.request_id,
      'task source binding request ID does not match its request',
    );
    requireBinding(
      binding.branch_ref === request.branch_ref,
      'task source binding branch ref does not match its request',
    );
    requireBinding(
      canonicalJsonDigest(binding.expected_host) === canonicalJsonDigest(request.expected_host),
      'task source binding Host CAS references do not match its request',
    );
    requireBinding(binding.work_id === request.work_id, 'task source binding work ID does not match its request');
    requireBinding(binding.attempt === request.attempt, 'task source binding attempt does not match its request');
    requireBinding(binding.thread_id === request.thread_id, 'task source binding thread ID does not match its request');
    requireBinding(
      binding.repository_id === request.repository_id,
      'task source binding repository ID does not match its request',
    );
    requireBinding(
      canonicalJsonDigest(binding.project_ids) === canonicalJsonDigest(request.project_ids),
      'task source binding project set does not match its request',
    );
    requireBinding(
      binding.canonical_host_root === request.canonical_host_root,
      'task source binding host root does not match its request',
    );
    requireBinding(
      binding.source_root === resolveTaskSourceRoot(request.canonical_host_root, request.source_root),
      'task source binding source root does not match its request',
    );
    requireBinding(
      binding.config_digest === request.config_digest,
      'task source binding configuration does not match its request',
    );
    requireBinding(
      binding.project_context_digest === request.project_context_digest,
      'task source binding ProjectContext does not match its request',
    );
  }

  return report;
}

function requireBinding(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(message);
}

function requireObject(candidate: unknown, message: string): TaskSourceBindingInputObject {
  requireBinding(candidate !== null && typeof candidate === 'object', message);

  return candidate;
}

function validateOperationId(value: unknown, label: string): string {
  requireBinding(typeof value === 'string' && operationPattern.test(value), `${label} is invalid`);

  return value;
}

function requireOperation(value: unknown): asserts value is TaskSourceBindingRequest['operation'] {
  requireBinding(
    value === 'inspect' || value === 'propose-create' || value === 'propose-adopt',
    'task source request operation is invalid',
  );
}

function validateCanonicalBranchRef(value: unknown): string {
  requireBinding(
    typeof value === 'string' && value.startsWith('refs/heads/'),
    'branch ref must use canonical refs/heads/<name> form',
  );
  requireBinding(value.length <= 1024, 'branch ref is too long');
  const name = value.slice('refs/heads/'.length);
  const components = name.split('/');

  const hasForbiddenCharacter = Array.from(name).some((character) => {
    const code = character.codePointAt(0) ?? 0;

    return code < 0x21 || code === 0x7f || '~^:?*['.includes(character) || character === '\\';
  });

  requireBinding(
    name.length > 0 &&
      !name.startsWith('/') &&
      !name.endsWith('/') &&
      !name.includes('//') &&
      !name.includes('..') &&
      !name.includes('@{') &&
      !hasForbiddenCharacter &&
      !name.endsWith('.') &&
      components.every(
        (component) => component.length > 0 && !component.startsWith('.') && !component.endsWith('.lock'),
      ),
    'branch ref is not a canonical Git head reference',
  );

  return value;
}

function canonicalAbsolutePath(value: unknown, label: string): string {
  requireBinding(typeof value === 'string' && value.length > 0 && path.isAbsolute(value), `${label} must be absolute`);
  const resolved = path.resolve(value);
  requireBinding(resolved === value, `${label} must be canonical`);

  return resolved;
}

function validateStateVersion(candidate: unknown, label: string): StateVersion {
  const value = requireObject(candidate, `${label} must be an object`);
  requireBinding(Object.keys(value).sort().join(',') === 'digest,revision', `${label} contains unexpected fields`);
  const revision = value.revision;
  requireBinding(
    typeof revision === 'number' && Number.isSafeInteger(revision) && revision > 0,
    `${label} revision is invalid`,
  );
  const digest = value.digest;
  requireBinding(typeof digest === 'string' && digestPattern.test(digest), `${label} digest is invalid`);

  return Object.freeze({ revision, digest });
}

function validateExpectedHost(candidate: unknown): TaskSourceExpectedHost {
  const value = requireObject(candidate, 'expected Host state is invalid');
  requireBinding(
    Object.keys(value).sort().join(',') === 'journal,ledger,maintenance_generation,work',
    'expected Host state contains unexpected fields',
  );
  const journal = requireObject(value.journal, 'expected Host journal reference is invalid');
  requireBinding(
    Object.keys(journal).sort().join(',') === 'attempt,version',
    'expected Host journal reference contains unexpected fields',
  );
  const journalAttempt = journal.attempt;
  requireBinding(
    typeof journalAttempt === 'number' && Number.isSafeInteger(journalAttempt) && journalAttempt > 0,
    'expected Host journal attempt is invalid',
  );
  const maintenanceGeneration = value.maintenance_generation;
  requireBinding(
    typeof maintenanceGeneration === 'number' &&
      Number.isSafeInteger(maintenanceGeneration) &&
      maintenanceGeneration >= 0,
    'maintenance generation is invalid',
  );

  return Object.freeze({
    work: validateStateVersion(value.work, 'expected work version'),
    ledger: validateStateVersion(value.ledger, 'expected ledger version'),
    journal: Object.freeze({
      attempt: journalAttempt,
      version: validateStateVersion(journal.version, 'expected journal version'),
    }),
    maintenance_generation: maintenanceGeneration,
  });
}

function validateTaskSourceContext(value: TaskSourceBindingInputObject): TaskSourceContextBinding {
  const configDigest = value.config_digest;
  requireBinding(
    typeof configDigest === 'string' && digestPattern.test(configDigest),
    'configuration digest is invalid',
  );
  const projectContextDigest = value.project_context_digest;
  requireBinding(
    typeof projectContextDigest === 'string' && digestPattern.test(projectContextDigest),
    'ProjectContext digest is invalid',
  );

  return Object.freeze({
    config_digest: configDigest,
    project_context_digest: projectContextDigest,
  });
}

/** An omitted task source keeps the current host repository root. This function performs no I/O. */
export function resolveTaskSourceRoot(canonicalHostRoot: string, sourceRoot?: string): string {
  const host = canonicalAbsolutePath(canonicalHostRoot, 'canonical host root');

  return sourceRoot === undefined ? host : canonicalAbsolutePath(sourceRoot, 'task source root');
}

/** The exact branch/worktree resources shared by reservation and retained history. */
export function taskSourceResourcePair(repositoryRoot: string, request: TaskSourceBindingRequest): readonly string[] {
  requireBinding(
    request.operation !== 'inspect' && request.source_root !== undefined && request.branch_ref !== undefined,
    'TaskSource resource reservation requires an explicit branch and Source root',
  );

  const sourceRoot = resolveTaskSourceRoot(repositoryRoot, request.source_root),
    rootKey = process.platform === 'win32' ? sourceRoot.toLocaleLowerCase('en-US') : sourceRoot;

  return [`branch:${request.branch_ref}`, `worktree:${rootKey}`].sort();
}

/** Resolve source-file access from a typed Host binding; null preserves canonical-root behavior. */
export function resolveTaskSourceFileRoot(input: {
  readonly canonicalHostRoot: string;
  readonly binding: TaskSourceBinding | null;
  readonly identity: WorkIdentity;
  readonly attempt: number;
  readonly threadId: string;
  readonly configDigest: string;
  readonly projectContextDigest: string;
  readonly sourceScopeDigest: string;
}): string {
  const hostRoot = canonicalAbsolutePath(input.canonicalHostRoot, 'canonical Host root');

  if (input.binding === null) return hostRoot;
  const binding = validateTaskSourceBinding(input.binding);
  requireBinding(
    binding.canonical_host_root === hostRoot &&
      binding.work_id === input.identity.work_id &&
      binding.repository_id === input.identity.repository_id &&
      canonicalJsonDigest(binding.project_ids) === canonicalJsonDigest(input.identity.project_ids) &&
      binding.attempt === input.attempt &&
      binding.thread_id === input.threadId &&
      binding.config_digest === input.configDigest &&
      binding.project_context_digest === input.projectContextDigest &&
      binding.source_scope.digest === input.sourceScopeDigest,
    'current Host task-source binding differs from the admitted file context',
  );

  return binding.source_root;
}

/** Resolve the current task root from a Host-validated binding; an unconfigured Host keeps the canonical root. */
export function resolveCurrentTaskSourceFileRoot(input: {
  readonly store: Pick<HostStateStore, 'readCurrentTaskSourceBinding'>;
  readonly host: HostStateSnapshot;
  readonly canonicalHostRoot: string;
  readonly attempt?: number;
}): string {
  const hostRoot = canonicalAbsolutePath(input.canonicalHostRoot, 'canonical Host root');
  const work = input.host.work;
  requireBinding(
    work !== null && work !== undefined && work.lease !== null,
    'current Host lease is required for task source root',
  );

  const identity: WorkIdentity = {
    repository_id: work.binding.repository_id,
    project_ids: work.binding.project_ids,
    integrations_digest: work.binding.integrations_digest,
    work_id: work.binding.lifecycle_work_id,
  };

  let binding: TaskSourceBinding | null;

  try {
    binding = input.store.readCurrentTaskSourceBinding(identity, work.lease.thread_id, input.attempt);
  } catch (error) {
    // A Host store without a configured repository root cannot contain a TaskSource operation.
    if (error instanceof Error && error.message === 'task source binding read context is invalid') return hostRoot;
    throw error;
  }

  return resolveTaskSourceRoot(hostRoot, binding?.source_root);
}

/** Exact fixed Git invocations. The caller invokes native Git and retains the actual observations. */
export function taskSourceGitArgv(sourceRoot: string): readonly (readonly string[])[] {
  const root = canonicalAbsolutePath(sourceRoot, 'task source root');

  return Object.freeze([
    Object.freeze(['-C', root, 'rev-parse', '--show-toplevel']),
    Object.freeze(['-C', root, 'rev-parse', '--path-format=absolute', '--git-common-dir']),
    Object.freeze(['-C', root, 'branch', '--show-current']),
    Object.freeze(['-C', root, 'rev-parse', 'HEAD']),
  ]);
}

function oneLine(value: unknown, label: string): string {
  requireBinding(typeof value === 'string', `${label} output must be text`);
  const line = value.endsWith('\r\n') ? value.slice(0, -2) : value.endsWith('\n') ? value.slice(0, -1) : value;
  requireBinding(line.length > 0 && !/[\r\n\0]/.test(line), `${label} output must contain exactly one nonempty line`);

  return line;
}

/** Parse fixed Git outputs. Lexical path agreement is not proof of physical path identity. */
export function parseTaskSourceGitObservation(
  sourceRoot: string,
  outputs: readonly [string, string, string, string],
  cwd: string,
): TaskSourceGitObservation {
  const root = canonicalAbsolutePath(sourceRoot, 'task source root');
  const topLevel = path.resolve(oneLine(outputs[0], 'Git top-level'));
  requireBinding(topLevel === root, 'Git top-level does not match the task source root');
  const commonOutput = oneLine(outputs[1], 'Git common directory');
  const commonDir = canonicalAbsolutePath(path.resolve(root, commonOutput), 'Git common directory');

  const rawBranch =
    outputs[2] === '' || outputs[2] === '\n' || outputs[2] === '\r\n' ? '' : oneLine(outputs[2], 'Git branch');

  const head = oneLine(outputs[3], 'Git HEAD').toLowerCase();
  requireBinding(/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head), 'Git HEAD must be a full object ID');

  return Object.freeze({
    source_root: root,
    common_dir: commonDir,
    branch: rawBranch || null,
    head,
    cwd: canonicalAbsolutePath(cwd, 'caller working directory'),
  });
}

function validateScope(scope: TaskSourceBindingInputObject): TaskSourceScope {
  requireBinding(
    Object.keys(scope)
      .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
      .join(',') === ['digest', 'entries', 'schema'].join(','),
    'source scope contains unexpected fields',
  );
  const schema = scope.schema;
  requireBinding(schema === 'ScopedSourceSnapshot/v1', 'source scope schema is invalid');
  const entriesCandidate = scope.entries;
  requireBinding(
    Array.isArray(entriesCandidate) && entriesCandidate.length > 0 && entriesCandidate.length <= 512,
    'source scope entries are invalid',
  );
  const rawEntries: unknown[] = entriesCandidate;

  const entries: {
    readonly path: string;
    readonly exists: boolean;
    readonly bytes: number | null;
    readonly sha256: string | null;
  }[] = [];

  let previous = '';

  for (const candidateEntry of rawEntries) {
    const entry = requireObject(candidateEntry, 'source scope entry contains unexpected fields');
    requireBinding(
      Object.keys(entry)
        .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0))
        .join(',') === ['bytes', 'exists', 'path', 'sha256'].join(','),
      'source scope entry contains unexpected fields',
    );
    const entryPath = entry.path;
    requireBinding(
      typeof entryPath === 'string' &&
        entryPath.length > 0 &&
        entryPath.length <= 512 &&
        !entryPath.includes('\\') &&
        !entryPath.startsWith('/') &&
        !/^[A-Za-z]:/.test(entryPath) &&
        !Array.from(entryPath).some((character) => character.charCodeAt(0) < 32) &&
        entryPath.split('/').every((part) => part && part !== '.' && part !== '..') &&
        entryPath > previous,
      'source scope paths must be canonical, sorted, and unique',
    );
    previous = entryPath;
    const exists = entry.exists;
    requireBinding(typeof exists === 'boolean', 'source scope existence flag is invalid');
    const bytes = entry.bytes;
    const sha256 = entry.sha256;

    if (exists) {
      requireBinding(
        typeof bytes === 'number' && Number.isSafeInteger(bytes) && bytes >= 0,
        'source scope byte count is invalid',
      );
      requireBinding(typeof sha256 === 'string' && digestPattern.test(sha256), 'source scope digest is invalid');
      entries.push({ path: entryPath, exists, bytes, sha256 });
    } else {
      requireBinding(bytes === null && sha256 === null, 'absent source entries must have null content fields');
      entries.push({ path: entryPath, exists, bytes, sha256 });
    }
  }

  const digest = scope.digest;
  const body = { schema, entries: rawEntries };
  requireBinding(
    typeof digest === 'string' && digest === canonicalJsonDigest(body),
    'source scope digest does not match its entries',
  );

  return Object.freeze({
    schema,
    entries: Object.freeze(entries.map((entry) => Object.freeze(entry))),
    digest,
  });
}

export interface CreateTaskSourceBindingInput {
  readonly request: TaskSourceBindingRequest;
  readonly source_scope: TaskSourceScope;
  /** Fixed Git observation of `canonical_host_root` from the trusted caller. */
  readonly canonical_host_common_dir: string;
  /** Fixed Git observation of the requested task source root. */
  readonly git: TaskSourceGitObservation;
}

export function createTaskSourceBinding(input: CreateTaskSourceBindingInput): TaskSourceBinding {
  return createTaskSourceBindingFromCandidates(input);
}

function createTaskSourceBindingFromCandidates(input: TaskSourceBindingCandidates): TaskSourceBinding {
  const request = validateTaskSourceBindingRequest(input.request);
  const sourceScopeCandidate = input.source_scope;

  if (sourceScopeCandidate === null || sourceScopeCandidate === undefined)
    throw new TypeError('Cannot convert undefined or null to object');

  const sourceScope = validateScope(requireObject(sourceScopeCandidate, 'source scope contains unexpected fields'));
  const sourceRoot = resolveTaskSourceRoot(request.canonical_host_root, request.source_root);

  const canonicalHostCommonDir = canonicalAbsolutePath(
    input.canonical_host_common_dir,
    'canonical host Git common directory',
  );

  const git = input.git;
  requireBinding(
    canonicalAbsolutePath(git.source_root, 'task source root') === sourceRoot,
    'Git observation does not match the requested task source root',
  );
  const commonDir = canonicalAbsolutePath(git.common_dir, 'task source Git common directory');
  requireBinding(
    commonDir === canonicalHostCommonDir,
    'task source Git common directory does not match the canonical host repository',
  );
  const cwd = canonicalAbsolutePath(git.cwd, 'caller working directory');
  const branch = git.branch;
  requireBinding(
    branch === null ||
      (typeof branch === 'string' &&
        branch.length > 0 &&
        !Array.from(branch).some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)),
    'Git branch is invalid',
  );

  if (request.branch_ref !== undefined) {
    requireBinding(
      branch === request.branch_ref.slice('refs/heads/'.length),
      'observed Git branch does not match the requested branch ref',
    );
  }

  const head = git.head;
  requireBinding(typeof head === 'string' && /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head), 'Git HEAD is invalid');

  const bindingValue: Pick<TaskSourceBinding, 'schema' | 'operation' | 'operation_id' | 'request_id'> &
    Partial<Pick<TaskSourceBinding, 'branch_ref'>> = {
    schema: 'TaskSourceBinding/v1',
    operation: request.operation,
    operation_id: request.operation_id,
    request_id: request.request_id,
  };

  if (request.branch_ref !== undefined) Object.assign(bindingValue, { branch_ref: request.branch_ref });

  const binding: TaskSourceBinding = Object.freeze(
    Object.assign(bindingValue, {
      expected_host: request.expected_host,
      work_id: request.work_id,
      attempt: request.attempt,
      thread_id: request.thread_id,
      repository_id: request.repository_id,
      project_ids: request.project_ids,
      canonical_host_root: request.canonical_host_root,
      source_root: sourceRoot,
      config_digest: request.config_digest,
      project_context_digest: request.project_context_digest,
      source_scope: sourceScope,
      branch,
      canonical_host_common_dir: canonicalHostCommonDir,
      common_dir: commonDir,
      head,
      cwd,
    }),
  );

  return binding;
}

/** Validate persisted or received bindings without granting authority or performing effects. */
export function validateTaskSourceBinding(candidate: unknown): TaskSourceBinding {
  const value = requireObject(candidate, 'task source binding must be an object');
  const schema = value.schema;
  requireBinding(schema === 'TaskSourceBinding/v1', 'task source binding schema is invalid');
  const operation = value.operation;
  requireOperation(operation);

  const requestValue = {
    schema: 'TaskSourceBindingRequest/v1',
    operation,
    operation_id: value.operation_id,
    request_id: value.request_id,
  };

  const branchRef = value.branch_ref;

  if (branchRef !== undefined) Object.assign(requestValue, { branch_ref: branchRef });

  const requestCandidate = Object.assign(requestValue, {
    expected_host: value.expected_host,
    canonical_host_root: value.canonical_host_root,
    source_root: value.source_root,
    work_id: value.work_id,
    attempt: value.attempt,
    thread_id: value.thread_id,
    repository_id: value.repository_id,
    project_ids: value.project_ids,
    config_digest: value.config_digest,
    project_context_digest: value.project_context_digest,
  });

  const binding = createTaskSourceBindingFromCandidates({
    request: requestCandidate,
    source_scope: value.source_scope,
    canonical_host_common_dir: value.canonical_host_common_dir,
    git: {
      source_root: value.source_root,
      common_dir: value.common_dir,
      branch: value.branch,
      head: value.head,
      cwd: value.cwd,
    },
  });

  requireBinding(
    canonicalJsonDigest(binding) === canonicalJsonDigest(value),
    'task source binding contains unexpected or noncanonical fields',
  );

  return binding;
}
