import { expectRejection } from './helpers/expect-rejection.ts';
import { test as bunTest, expect, afterAll, beforeAll, describe, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { cpSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { canonicalJson } from '../src/contracts/canonical-json-core.ts';
import {
  loadRuntimeConfig,
  runtimeConfigDigest,
  runtimePackageAccess,
  type WorkItemSelection,
} from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../src/config/storage-read-admission.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { HostStateStore, openHostStateDatabase, inspectHostWorkspaceDatabase } from '../src/host-state.ts';
import type { HostStateSnapshot, RetiredSourceCaptureRequest } from '../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { deriveWorkspaceId } from '../src/workspace-identity.ts';
import { admitLocalSessionWork, acquireLocalSourceWriterLease } from '../src/orchestration/local-work-admission.ts';
import { reconcileUnissuedLocalSessionAction } from '../src/orchestration/local-session-reconciliation.ts';
import { buildAdmittedDevelopmentPacket } from '../src/orchestration/admitted-development-packet.ts';
import { readAdmittedSessionIntake } from '../src/orchestration/admitted-session-execution.ts';
import {
  openConfiguredMastraSessionLedger,
  type MastraSessionLedgerSnapshot,
} from '../src/orchestration/persistent-session-handoff.ts';
import { MastraSessionBridge, sessionBridgeDatabasePath } from '../src/orchestration/mastra-session-bridge.ts';
import type { WorkflowSessionReservation } from '../src/runtime-kernel.ts';
import { suspendLocalWork, suspendCompletedReadOnlyWork } from '../src/orchestration/suspend-local-work.ts';
import { run } from '../bin/run.ts';
import { bindControlledRuntimeInitialization } from './helpers/controlled-runtime-initialization-fixture.ts';
import {
  runPreparationFixtureInProcess,
  runSynthesisFixtureInProcess,
  runTaskSynthesisPublicActions,
  runSourcePrewriterPublicActions,
} from './helpers/public-prewriter-fixture.ts';
import { createPublicCliFixturePhaseMarker } from './helpers/public-cli-fixture-runner.ts';
import { containedControllerFixture, type ContainedControllerFixture } from './contained-controller-fixture.ts';
import * as bunCommands from '../bin/bun.ts';
import { snapshotRuntimePackageSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { coordinationLedgerJson, coordinationLedgerDigest } from '../src/contracts/envelopes.ts';
import { createHistoricalResearchFixture } from './helpers/historical-research-fixture.ts';
import { writeFailedFinalPreparationInputs } from './helpers/failed-final-correction-fixture.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isObjectValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

type UnknownCallable = (this: unknown, ...args: unknown[]) => unknown;

function isUnknownCallable(value: unknown): value is UnknownCallable {
  return typeof value === 'function';
}

type ExecutionBudget = ReturnType<ContainedControllerFixture['caseBudget']>;

type SessionLedger = ReturnType<typeof openConfiguredMastraSessionLedger>;

type SessionObservation = NonNullable<MastraSessionLedgerSnapshot['state']['items'][number]['observation']>;

type StoppedCaptureRequest = Parameters<SessionLedger['hostState']['captureStoppedSourceObservation']>[0];

type StoppedCaptureOperation = Mutable<Omit<StoppedCaptureRequest, 'verifyCurrent' | 'fault'>>;

type Mutable<T> = { -readonly [Key in keyof T]: T[Key] };

type RetiredCaptureOperation = Mutable<Omit<RetiredSourceCaptureRequest, 'verifyCurrent' | 'fault'>>;

type WorkflowReservation = WorkflowSessionReservation;

interface JsonRecord {
  [key: string]: unknown;
}

interface RetiredTurnArtifact extends JsonRecord {
  data: {
    turns: Array<{ items: JsonRecord[] }>;
    thread: JsonRecord;
  };
}

function isJournalVersion(value: unknown): value is { readonly revision: number; readonly digest: string } {
  return isRecord(value) && isNumberValue(value.revision) && isStringValue(value.digest);
}

function isNativeBindingGetter(value: unknown): value is () => Record<string, unknown> {
  return typeof value === 'function';
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isRetiredTurnArtifact(value: unknown): value is RetiredTurnArtifact {
  if (!isRecord(value) || !isRecord(value.data)) return false;
  const data = value.data;

  if (!isUnknownArray(data.turns) || !isRecord(data.thread)) return false;

  return data.turns.every(
    (turn: unknown) =>
      isRecord(turn) && isUnknownArray(turn.items) && turn.items.every((item: unknown) => isRecord(item)),
  );
}

function caseBudgetValue(): ExecutionBudget {
  if (!caseBudget) throw new Error('Contained controller case budget is unavailable.');

  return caseBudget;
}

function workflowReservation(value: WorkflowReservation | undefined): WorkflowReservation {
  if (!value) throw new Error('Writer fixture did not reserve its configured workflow assignment.');

  return value;
}

function at<T>(values: readonly T[], index: number, label: string): T {
  const value = values[index];

  if (value === undefined) throw new Error(`${label} is missing.`);

  return value;
}

function required<T>(value: T | null | undefined, label: string): T {
  if (value === null || value === undefined) throw new Error(`${label} is missing.`);

  return value;
}

type CompleteHostSnapshot = HostStateSnapshot & {
  readonly work: NonNullable<HostStateSnapshot['work']>;
  readonly ledger: NonNullable<HostStateSnapshot['ledger']>;
  readonly workVersion: NonNullable<HostStateSnapshot['workVersion']>;
  readonly ledgerVersion: NonNullable<HostStateSnapshot['ledgerVersion']>;
};

function completeHost(snapshot: HostStateSnapshot): CompleteHostSnapshot {
  const { work, ledger, workVersion, ledgerVersion } = snapshot;

  if (!work || !ledger || !workVersion || !ledgerVersion) throw new Error('Fixture Host snapshot is incomplete.');

  return { ...snapshot, work, ledger, workVersion, ledgerVersion };
}

type LedgerSnapshot = NonNullable<ReturnType<SessionLedger['resume']>>;

type ConfigModule = { runtimePackageAccess: typeof runtimePackageAccess };

type SnapshotModule = { snapshotRuntimePackageSources: typeof snapshotRuntimePackageSources };

type RunModule = { run: typeof run };

function isConfigModule(value: unknown): value is ConfigModule {
  return isRecord(value) && typeof value.runtimePackageAccess === 'function';
}

function isSnapshotModule(value: unknown): value is SnapshotModule {
  return isRecord(value) && typeof value.snapshotRuntimePackageSources === 'function';
}

function isRunModule(value: unknown): value is RunModule {
  return isRecord(value) && typeof value.run === 'function';
}

function currentJournal(ledger: SessionLedger, workId: string, attempt: number): LedgerSnapshot {
  const snapshot = ledger.resume(workId, attempt);

  if (!snapshot) throw new Error(`Session journal ${workId}/${attempt} is missing.`);

  return snapshot;
}

function assertMalformedSiblingRefusals(
  f: Pick<Awaited<ReturnType<typeof fixture>>, 'ledger' | 'workspace' | 'identity' | 'ddl'>,
  actionId: string,
  capture: (version: LedgerSnapshot['version'], fault?: () => never) => void,
  message: string,
  kind: 'stopped' | 'retired',
): void {
  const db = f.ledger.sessionProducerBinding().database;
  const journal = currentJournal(f.ledger, f.identity.work_id, 1);

  const readRow = () =>
    required(
      db
        .query<{ revision: number; payload: string; digest: string }, [string, string]>(
          'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
        )
        .get(f.workspace, f.identity.work_id),
      'Original capture Journal row',
    );

  const original = readRow();
  expect({ revision: original.revision, digest: original.digest }).toEqual(journal.version);

  const target = required(
    journal.state.items.find((item) => item.request.action_id === actionId),
    'Original issued capture item',
  );

  expect(target.issue_id).not.toBeNull();
  expect(target.observation).toBeNull();
  expect(target.host_reservation).toBeDefined();
  const research = createHistoricalResearchFixture({ onRoot: (root) => activeConsumerRoots.push(root) });

  const observed = required(
    journal.state.completed
      .flatMap((wave) => wave.items)
      .find((item) => item.observation !== null && item.request.action_id !== actionId),
    'Completed native capture preparation',
  );

  const blank = { request: target.request, issue_id: null, observation: null };
  const distinctBlank = { ...blank, request: observed.request };

  const variants: {
    sibling: LedgerSnapshot['state']['items'][number];
    message: string;
    abortAfterProjection?: boolean;
    moveTargetToCompleted?: boolean;
  }[] = [
    { sibling: target, message },
    { sibling: { ...target, issue_id: null }, message },
    {
      sibling: { ...blank, research_activation: { use: research.activationUse, plan: research.activationPlan } },
      message,
    },
    { sibling: { ...blank, research_normalization: research.plan }, message },
    { sibling: blank, message: 'terminal writer journal transition differs from completed host outcome' },
    { sibling: distinctBlank, message: 'controlled sibling projection rollback', abortAfterProjection: true },
  ];

  if (kind === 'stopped') variants.push({ sibling: { ...observed, issue_id: null }, message });
  else
    variants.push({
      sibling: distinctBlank,
      message: 'controlled sibling projection rollback',
      abortAfterProjection: true,
      moveTargetToCompleted: true,
    });
  const hostRows = () => db.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all();

  const beforeHost = hostRows(),
    beforeDdl = f.ddl();

  const replace = db.query(
    'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1 AND revision=? AND payload=? AND digest=?',
  );

  for (const variant of variants) {
    const completedWave = at(journal.state.completed, 0, 'Original completed preparation wave');

    const state = variant.moveTargetToCompleted
      ? {
          ...journal.state,
          items: [variant.sibling],
          completed: [
            { ...completedWave, items: [...completedWave.items, target] },
            ...journal.state.completed.slice(1),
          ],
        }
      : { ...journal.state, items: [...journal.state.items, variant.sibling] };

    const corrupted = {
      revision: original.revision + 1,
      payload: canonicalJson(state),
      digest: canonicalJsonDigest(state),
    };

    let replaced = false;
    let primaryFailure: { error: unknown } | undefined;

    try {
      replaced =
        replace.run(
          corrupted.revision,
          corrupted.payload,
          corrupted.digest,
          f.workspace,
          f.identity.work_id,
          original.revision,
          original.payload,
          original.digest,
        ).changes === 1;
      expect(replaced).toBe(true);
      let projectionFaultCalls = 0;

      const fault = variant.abortAfterProjection
        ? () => {
            projectionFaultCalls += 1;
            throw new Error('controlled sibling projection rollback');
          }
        : undefined;

      expect(() => capture({ revision: corrupted.revision, digest: corrupted.digest }, fault)).toThrow(variant.message);
      expect(projectionFaultCalls).toBe(variant.abortAfterProjection ? 1 : 0);
      expect(db.inTransaction).toBe(false);
      expect(hostRows()).toEqual(beforeHost);
      expect(readRow()).toEqual(corrupted);
      expect(f.ddl()).toEqual(beforeDdl);
    } catch (error) {
      primaryFailure = { error };
      throw error;
    } finally {
      completeOwnedCleanup(
        [
          () => {
            if (replaced)
              expect(
                replace.run(
                  original.revision,
                  original.payload,
                  original.digest,
                  f.workspace,
                  f.identity.work_id,
                  corrupted.revision,
                  corrupted.payload,
                  corrupted.digest,
                ).changes,
              ).toBe(1);
            expect(readRow()).toEqual(original);
          },
        ],
        primaryFailure,
      );
    }
  }

  expect(currentJournal(f.ledger, f.identity.work_id, 1)).toEqual(journal);
}

async function publicRun(args: string[], runner: typeof run = run): Promise<JsonRecord> {
  const result: unknown = await runner(args);

  if (!isRecord(result)) throw new Error('Public run returned a non-object result.');

  return result;
}

const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
let runtimeConfigTemplate: string | undefined;
let containedPackage: ContainedControllerFixture | undefined;
let containedPreparationFailed = false;
let containedPreparationFailure: unknown;
let candidateBinding: string | undefined;
const cleanupHookOptions = { timeout: 15000 };
let caseBudget: ExecutionBudget | undefined;
let containedCasesInFlight = 0;
let deferFixtureCleanup = false;
let activeConsumerRoots: string[] = [];
const successfulConsumerRoots: string[] = [];
const retainedConsumerRoots: string[] = [];
const phaseReceipt = process.env.VIDA_STOPPED_SOURCE_PHASE_LOG;
const markPhase = phaseReceipt === undefined ? undefined : createPublicCliFixturePhaseMarker(phaseReceipt);

function candidateBindingValue(): string {
  if (!candidateBinding) throw new Error('Contained controller binding is unavailable.');

  return candidateBinding;
}

function ensureContainedPackage(prepare = containedControllerFixture): ContainedControllerFixture {
  if (containedPreparationFailed) throw containedPreparationFailure;

  if (!containedPackage) {
    try {
      containedPackage = prepare(bundle);
      candidateBinding = containedPackage.binding;
    } catch (error) {
      containedPreparationFailed = true;
      containedPreparationFailure = error;
      throw error;
    }
  }

  return containedPackage;
}

const test = (
  name: string,
  body: () => Promise<void>,
  timeout: number,
  { sourceOnly = false }: { sourceOnly?: boolean } = {},
): void => {
  const ownedBody = async () => {
    if (!sourceOnly && containedPreparationFailed) throw containedPreparationFailure;
    containedCasesInFlight += 1;

    const priorDeferCleanup = deferFixtureCleanup,
      priorActiveRoots = activeConsumerRoots,
      caseRoots: string[] = [];

    deferFixtureCleanup = true;
    activeConsumerRoots = caseRoots;

    try {
      let primaryFailure: unknown;
      let hasPrimaryFailure = false;

      try {
        await body();
      } catch (error) {
        primaryFailure = error;
        hasPrimaryFailure = true;
      }

      let cleanupFailure: unknown;
      let hasCleanupFailure = false;

      try {
        if (!sourceOnly) ensureContainedPackage().assertUnchanged();
      } catch (error) {
        cleanupFailure = error;
        hasCleanupFailure = true;
      }

      const keep = hasPrimaryFailure || hasCleanupFailure || (!sourceOnly && ensureContainedPackage().retained);

      if (keep) {
        if (!sourceOnly && (hasCleanupFailure || ensureContainedPackage().retained)) ensureContainedPackage().retain();
        retainedConsumerRoots.push(...caseRoots);

        for (const root of caseRoots) console.warn('Failed or uncertain consumer fixture retained: ' + root);
      } else {
        successfulConsumerRoots.push(...caseRoots);
      }

      if (hasPrimaryFailure && hasCleanupFailure)
        throw new AggregateError([primaryFailure, cleanupFailure], 'Test body and package custody check both failed.');

      if (hasPrimaryFailure) throw primaryFailure;

      if (hasCleanupFailure) throw cleanupFailure;
    } finally {
      containedCasesInFlight -= 1;
      deferFixtureCleanup = priorDeferCleanup;
      activeConsumerRoots = priorActiveRoots;
    }
  };

  if (sourceOnly) {
    bunTest(name, ownedBody, timeout);

    return;
  }

  describe(() => {
    beforeAll(() => {
      const fixturePackage = ensureContainedPackage();
      caseBudget = fixturePackage.caseBudget();
      fixturePackage.assertUnchanged();
      caseBudgetValue().remaining();
    }, 60000);
    bunTest(name, ownedBody, timeout);
  });
};

afterAll(() => {
  if (containedCasesInFlight > 0) {
    containedPackage?.retain();

    for (const root of activeConsumerRoots) console.warn('Timed-out consumer fixture retained: ' + root);

    for (const root of successfulConsumerRoots)
      console.warn('Consumer fixture retained while a case is in flight: ' + root);

    return containedPackage?.close();
  }

  if (retainedConsumerRoots.length > 0) {
    containedPackage?.retain();

    for (const root of retainedConsumerRoots) console.warn('Consumer fixture retained for failure review: ' + root);
  }

  return (async () => {
    for (const [index, root] of successfulConsumerRoots.entries()) {
      try {
        await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
      } catch (error) {
        containedPackage?.retain();
        console.error('Successful consumer fixture cleanup failed; retained: ' + root, error);

        for (const pendingRoot of successfulConsumerRoots.slice(index + 1))
          console.warn('Consumer fixture cleanup not attempted; retained: ' + pendingRoot);
        throw error;
      }
    }

    await containedPackage?.close();
  })();
}, cleanupHookOptions);

function copiedRun(args: string[]): JsonRecord {
  if (!containedPackage) throw new Error('Contained controller fixture is unavailable.');
  const result = containedPackage.run(args, caseBudgetValue());

  if (!isRecord(result.payload)) throw new Error('Contained run payload is not a JSON object.');

  if (result.status !== 0)
    throw new Error(isStringValue(result.payload.message) ? result.payload.message : 'Contained run failed.');

  return result.payload;
}

function jsonText(value: unknown): string {
  const encoded = JSON.stringify(value);

  if (encoded === undefined) throw new Error('Fixture JSON value is not serializable.');

  return encoded;
}

const writeJson = (root: string, file: string, value: unknown): void => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  writeFileSync(path.join(root, file), jsonText(value));
};

type FixtureSetupClose = () => void | Promise<void>;

type FixtureOptions = {
  writer?: boolean;
  readonlyPaths?: string[];
  extraImplementationPaths?: string[];
  earlierDisjointPeers?: boolean;
  readonlyHostPreparation?: boolean;
  unissuedNoEffectPreparation?: boolean;
};

async function fixture(options: FixtureOptions = {}, prepare: typeof buildFixture = buildFixture) {
  const closes: FixtureSetupClose[] = [];

  try {
    return await prepare(options, closes);
  } catch (error) {
    const failures: unknown[] = [error];

    for (const close of closes.reverse()) {
      try {
        await close();
      } catch (failure) {
        failures.push(failure);
      }
    }

    if (failures.length > 1)
      throw new AggregateError(failures, 'Stopped-source fixture setup and cleanup failed.', { cause: error });
    throw error;
  }
}

async function buildFixture(
  {
    writer = true,
    readonlyPaths = [],
    extraImplementationPaths = [],
    earlierDisjointPeers = false,
    readonlyHostPreparation = false,
    unissuedNoEffectPreparation = false,
  }: FixtureOptions,
  setupCloses: FixtureSetupClose[],
) {
  markPhase?.('fixture:start');
  const root = mkdtempSync(path.join(tmpdir(), 'vida-stopped-source-'));

  if (deferFixtureCleanup) activeConsumerRoots.push(root);
  writeFileSync(
    path.join(root, 'agent-runtime.config.v1.yaml'),
    (runtimeConfigTemplate ??= readFileSync(
      path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml'),
      'utf8',
    ))
      .replaceAll('{{REPOSITORY}}', 'stopped-source-repository')
      .replaceAll('{{REPOSITORY_PREFIX}}', 'STOPPEDSOURCEREPOSITORY')
      .replaceAll('{{PROJECT}}', 'sample')
      .replaceAll('{{PRODUCT_PREFIX}}', 'SAMPLE')
      .replaceAll('{{BUNDLE}}', 'vida-agent'),
  );
  writeFileSync(path.join(root, 'AGENTS.md'), 'Synthetic fixture policy');
  writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic source preimage');

  for (const extraPath of extraImplementationPaths)
    writeFileSync(path.join(root, extraPath), 'Synthetic source preimage ' + extraPath);
  writeJson(root, 'docs/agent-instructions/documentation-policy.v1.json', {
    schema: 'DocumentationPolicy/v1',
    policy_id: 'synthetic-stopped-policy',
    project_id: 'sample',
    source_path: 'docs/agent-instructions/documentation-policy.v1.json',
    owner: 'synthetic-fixture',
    required: false,
    canonical_roots: ['docs'],
    map_paths: ['AGENT.sidecar.md'],
    excluded_roots: [],
    changelog_required: false,
    changelog_path: null,
    relations: ['documents'],
    updated_at: new Date().toISOString(),
  });
  mkdirSync(path.join(root, '.agent'), { recursive: true });

  const config = loadRuntimeConfig(root),
    workspace = deriveWorkspaceId(config.repository.repository_id, root),
    databaseRelativePath = sessionHandoffDatabaseRelativePath(config);

  mkdirSync(path.dirname(path.join(root, databaseRelativePath)), { recursive: true });
  const initializationDatabase = openHostStateDatabase(root, databaseRelativePath, workspace);

  try {
    markPhase?.('fixture:bind-runtime');
    await bindControlledRuntimeInitialization(root, config, new HostStateStore(initializationDatabase, workspace));
  } finally {
    closeWorkspaceDatabaseWithAdmission(initializationDatabase);
  }

  const ledger = openConfiguredMastraSessionLedger(root),
    store = ledger.hostState;

  setupCloses.push(() => ledger.close());

  const selection: WorkItemSelection = {
    team: 'default-development',
    kind: 'task',
    intent: 'task_execution',
    project: 'sample',
    risk_flags: [],
    labels: [],
  };

  function admission(id: string = 'stopped', file: string = 'AGENT.sidecar.md', thread: string = 'synthetic-owner') {
    markPhase?.('admission:' + id + ':setup');

    const stoppedExtra = id === 'stopped' ? [...readonlyPaths, ...extraImplementationPaths] : [];

    const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), [...new Set([file, ...stoppedExtra])]),
      scopePath = `.agent/work/${id}/scope.json`,
      acceptancePath = `.agent/work/${id}/acceptance.json`,
      ac = 'AC-' + id;

    const scope = {
      schema: 'ImplementationScope/v1',
      scope_id: 'scope-' + id,
      work_id: id,
      source_revision: source.digest,
      ac_ids: [ac],
      allowed_paths: [...new Set([file, ...stoppedExtra])],
      implementation_paths: id === 'stopped' ? [file, ...extraImplementationPaths] : [file],
      documentation_paths: [],
      changed_symbols: [],
      non_goals: ['Runtime acceptance'],
      acceptance_trace: [ac],
      behavior_trace: ['SR-' + id],
      test_trace: ['synthetic fixture'],
      diagnostic_trace: ['synthetic fixture'],
      attribution: { thread_id: thread, pointer: 'synthetic-request:' + id },
      owner: 'synthetic-fixture',
      created_at: new Date().toISOString(),
    };

    writeJson(root, scopePath, scope);
    writeJson(root, acceptancePath, {
      schema: 'AcceptanceManifest/v1',
      id: 'acceptance-' + id,
      version: 1,
      ac_ids: [ac],
      source: file,
      scope: scope.scope_id,
      source_revision: source.digest,
      contracts: [
        {
          id: ac,
          definition: 'Preserve original terminal failure without acceptance',
          sr: 'SR-' + id,
          evidence: ['synthetic fixture'],
        },
      ],
    });
    const authorizationPath = `.agent/work/${id}/authorization.json`;
    writeJson(root, authorizationPath, {
      schema: 'LocalSourceWriteAuthorization/v1',
      action: 'source.write',
      user_instruction_ref: 'synthetic-request:' + id,
      work_id: id,
      attempt: 1,
      scope_digest: source.digest,
      config_digest: runtimeConfigDigest(config),
      workflow_id: 'task_execution',
      stage_ids: ['develop_task'],
      implementation_paths: id === 'stopped' ? [file, ...extraImplementationPaths] : [file],
      native_session_handle: thread,
    });

    const input = {
      repositoryRoot: root,
      config,
      store,
      selection,
      context: { work_id: id, attempt: 1, scope_digest: source.digest },
      nativeSessionHandle: thread,
      workItem: {
        schema: 'WorkItem/v1',
        id,
        canonical_kind: 'task',
        intent: 'task_execution',
        project_id: 'sample',
        title: 'Synthetic stopped fixture ' + id,
        description: 'Synthetic boundary fixture',
        risk_flags: [],
        labels: [],
        provider: 'local',
        provider_type: 'Task',
      },
      scopePath,
      acceptancePath,
      sourceAuthorizationPath: authorizationPath,
      runtimeCodePaths: ['vida-agent/bin/run.ts'],
      route: 'R2',
      risk: 'low',
      changeKind: 'feature',
      intakePath: `.agent/work/${id}/raw-intake.json`,
    } satisfies Parameters<typeof admitLocalSessionWork>[0];

    writeJson(root, input.intakePath, {
      schema: 'VidaLocalSessionIntake/v1',
      work_item: input.workItem,
      native_session_handle: thread,
      scope_path: scopePath,
      acceptance_path: acceptancePath,
      source_authorization_path: authorizationPath,
      runtime_code_paths: input.runtimeCodePaths,
      route: input.route,
      risk: input.risk,
      change_kind: input.changeKind,
    });
    markPhase?.('admission:' + id + ':admit');

    const admitted = admitLocalSessionWork(input),
      work = required(admitted.host.work, 'Admitted Host work'),
      identity = {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: id,
      };

    markPhase?.('admission:' + id + ':end');

    return { input, source, identity, admitted };
  }

  const extraBridges: MastraSessionBridge[] = [];

  const earlierPeers = earlierDisjointPeers
    ? ['earlier-disjoint-owner', 'earlier-disjoint-waiter'].map((id, index) => {
        const peer = admission(id, 'AGENTS.md', 'synthetic-' + id);
        const before = completeHost(store.readHostStateSnapshot(peer.identity));

        const acquire = () =>
          acquireLocalSourceWriterLease({
            repositoryRoot: root,
            config,
            store,
            identity: peer.identity,
            nativeSessionHandle: peer.input.nativeSessionHandle,
            stageId: 'develop_task',
            assignmentIndex: 0,
            expectedWork: before.workVersion,
            expectedLedger: before.ledgerVersion,
          });

        if (index === 0) acquire();
        else expect(acquire).toThrow('queued behind an earlier exclusive resource');
        const after = completeHost(store.readHostStateSnapshot(peer.identity));

        return { identity: peer.identity, work: after.work, version: after.workVersion };
      })
    : [];

  const earlierLedger = earlierPeers.length
    ? completeHost(store.readHostStateSnapshot(earlierPeers[0]!.identity)).ledger
    : undefined;

  const earlierTickets =
    earlierLedger?.tickets.filter((ticket) => earlierPeers.some((peer) => peer.identity.work_id === ticket.work_id)) ??
    [];

  const earlierClaims =
    earlierLedger?.claims.filter((claim) => earlierTickets.some((ticket) => ticket.ticket_id === claim.ticket_id)) ??
    [];

  const original = admission(),
    { input, identity, source } = original;

  const bridge = await MastraSessionBridge.open({
    ledger,
    projectIds: [selection.project],
    repositoryRoot: root,
    config,
    selection,
    context: input.context,
    workflowId: 'task_execution',
    workspaceId: workspace,
  });

  setupCloses.push(() => bridge.close());
  await bridge.start(source);
  const sync = () => currentJournal(ledger, 'stopped', 1);

  if (unissuedNoEffectPreparation) {
    const noEffectJournal = sync(),
      item = at(noEffectJournal.state.items, 0, 'Initial unissued readonly action');

    expect(item.issue_id).toBeNull();
    expect(item.observation).toBeNull();

    const stage = required(
      config.workflows[item.request.workflow_id]?.stages.find((entry) => entry.id === item.request.stage_id),
      'Configured unissued readonly stage',
    );

    const assignment = required(stage.assignments[item.request.assignment_index], 'Unissued readonly assignment'),
      profile = config.agents.profiles[assignment.profile];

    expect(profile?.mutation_scope).toBe('none');

    const before = completeHost(store.readHostStateSnapshot(identity)),
      sourceScope = required(noEffectJournal.state.source_scope, 'Unissued no-effect source snapshot'),
      intent = {
        fixture_only: true,
        operation: 'read-current-config',
        config_digest: before.work.binding.config_digest,
        readonly_action_id: item.request.action_id,
      },
      started = store.claimWorkflowAttempt({
        identity,
        expectedWork: before.workVersion,
        expectedLedger: before.ledgerVersion,
        expectedMaintenanceGeneration: before.maintenanceGeneration,
        stageId: item.request.stage_id,
        assignmentIndex: item.request.assignment_index,
        requestDigest: canonicalJsonDigest(intent),
        lease: required(before.work.lease, 'Admitted unissued readonly lease'),
      });

    const proofPath = `.agent/work/${identity.work_id}/reconciliation/local-no-effect.json`,
      decisionPath = `.agent/work/${identity.work_id}/reconciliation/recovery-decision.json`,
      inspectedAt = new Date().toISOString(),
      attempt = started.attempt,
      proof = {
        schema: 'LocalSessionNoEffectEvidence/v1',
        work_id: identity.work_id,
        attempt: noEffectJournal.state.attempt,
        action_id: item.request.action_id,
        host_attempt_id: attempt.attempt_id,
        request_digest: attempt.request_digest,
        workflow_id: item.request.workflow_id,
        config_digest: runtimeConfigDigest(config),
        scope_digest: before.work.binding.work_source_revision,
        source_snapshot_digest: sourceScope.digest,
        native_session_handle: attempt.lease.thread_id,
        successor_session_handle: attempt.lease.thread_id,
        ticket_id: attempt.lease.ticket_id,
        lease_generation: attempt.lease.generation,
        native_inspection_ref: 'fixture:no-provider-entry-before-in-process-preparation',
        decision_path: decisionPath,
        inspected_by: attempt.lease.thread_id,
        inspected_at: inspectedAt,
        finding: 'confirmed_not_invoked_and_quiescent',
      } as const,
      proofBytes = Buffer.from(JSON.stringify(proof)),
      providerEvidence = {
        schema: proof.schema,
        path: proofPath,
        sha256: createHash('sha256').update(proofBytes).digest('hex'),
      },
      decision = {
        schema: 'WorkflowAttemptRecoveryDecision/v1',
        work_id: identity.work_id,
        work_item_id: before.work.binding.provider_work_item_id,
        source_revision: before.work.binding.work_source_revision,
        scope_id: before.work.binding.scope_id,
        ac_ids: [...before.work.binding.ac_ids],
        action_id: item.request.action_id,
        host_attempt_id: attempt.attempt_id,
        provider_evidence: providerEvidence,
        outcome: 'no_effect',
        retry_lease: {
          ticket_id: attempt.lease.ticket_id,
          thread_id: attempt.lease.thread_id,
          generation: attempt.lease.generation + 1,
        },
        decided_by: attempt.lease.thread_id,
        decided_at: inspectedAt,
        reason: 'The fixture has not invoked its in-process preparation producer yet.',
      } as const;

    mkdirSync(path.dirname(path.join(root, proofPath)), { recursive: true });
    writeFileSync(path.join(root, proofPath), proofBytes, { flag: 'wx' });
    writeFileSync(path.join(root, decisionPath), JSON.stringify(decision), { flag: 'wx' });

    const reconciled = await reconcileUnissuedLocalSessionAction({
      root,
      proofPath,
      store,
      identity,
      journal: noEffectJournal,
      configDigest: runtimeConfigDigest(config),
    });

    expect(
      reconciled.work?.execution.assignment_attempts.find((entry) => entry.attempt_id === attempt.attempt_id),
    ).toMatchObject({
      status: 'no_effect',
      reconciliation: { principal: 'trusted-local-session-no-effect', retry_lease: decision.retry_lease },
    });
  }

  const args = [
    '--project-root',
    root,
    '--repository',
    config.repository.repository_id,
    '--project',
    selection.project,
    '--work-path',
    'AGENT.sidecar.md',
    '--work-id',
    input.context.work_id,
    '--attempt',
    String(input.context.attempt),
    '--scope-digest',
    source.digest,
    '--team',
    selection.team,
    '--kind',
    selection.kind,
    '--intent',
    selection.intent,
    '--workflow',
    'task_execution',
  ];

  const publicFixture = {
    args,
    publicRun,
    sync,
    repositoryRoot: root,
    workId: input.context.work_id,
    attempt: input.context.attempt,
    work: required(original.admitted.host.work, 'Admitted public fixture work'),
  };

  markPhase?.('fixture:task-synthesis');

  let journal = writer
    ? await runPreparationFixtureInProcess(publicFixture, { ledger, bridge, source })
    : await runSynthesisFixtureInProcess(publicFixture, { ledger, bridge, source });

  const readonlyObservation = required(
    at(journal.state.completed, 0, 'Completed readonly wave').items[0]?.observation,
    'Completed readonly observation',
  );

  let readonlyPreparation: ReturnType<typeof store.completeWorkflowAttempt> | undefined;

  if (readonlyHostPreparation) {
    if (!writer) throw new Error('Readonly Host preparation requires the subsequent writer fixture');

    const priorItem = required(
      journal.state.completed.flatMap((wave) => wave.items).find((item) => item.observation !== null),
      'Completed readonly action before writer issue',
    );

    const stage = required(
      config.workflows[priorItem.request.workflow_id]?.stages.find((entry) => entry.id === priorItem.request.stage_id),
      'Configured readonly preparation stage',
    );

    const assignment = required(
      stage.assignments[priorItem.request.assignment_index],
      'Readonly preparation assignment',
    );

    expect(config.agents.profiles[assignment.profile]?.mutation_scope).toBe('none');
    const before = completeHost(store.readHostStateSnapshot(identity));

    const intent = {
      fixture_only: true,
      operation: 'read-current-config',
      config_digest: before.work.binding.config_digest,
      readonly_action_id: priorItem.request.action_id,
    };

    const preparation = store.claimWorkflowAttempt({
      identity,
      expectedWork: before.workVersion,
      expectedLedger: before.ledgerVersion,
      expectedMaintenanceGeneration: before.maintenanceGeneration,
      stageId: priorItem.request.stage_id,
      assignmentIndex: priorItem.request.assignment_index,
      requestDigest: canonicalJsonDigest(intent),
      lease: required(before.work.lease, 'Admitted readonly preparation lease'),
    });

    const result = { ...intent, config_digest: runtimeConfigDigest(loadRuntimeConfig(root)) };
    expect(result.config_digest).toBe(intent.config_digest);
    readonlyPreparation = store.completeWorkflowAttempt(preparation, result);
    expect(readonlyPreparation.attempt).toMatchObject({
      status: 'completed',
      result,
      result_digest: canonicalJsonDigest(result),
    });
  }

  let reservation: WorkflowReservation | undefined;

  if (writer) {
    markPhase?.('fixture:issue-wave');
    await publicRun([
      ...args,
      '--issue-wave',
      'true',
      '--expected-revision',
      String(journal.version.revision),
      '--expected-digest',
      journal.version.digest,
    ]);
    journal = sync();
    const item = at(journal.state.items, 0, 'Issued writer action');

    if (item.request.stage_id !== 'develop_task' || item.issue_id === null)
      throw new Error('Public fixture did not issue its configured writer');
    reservation = required(item.host_reservation, 'Kernel-produced writer reservation');
  }

  markPhase?.('fixture:ready');
  const databasePath = sessionHandoffDatabaseRelativePath(config);
  const inspect = () => inspectHostWorkspaceDatabase(root, databasePath, workspace);

  const ddl = () => {
    const db = openHostStateDatabase(root, databasePath, workspace);

    try {
      return db
        .query<{ type: string; name: string; tbl_name: string; sql: string | null }, []>(
          'SELECT type,name,tbl_name,sql FROM sqlite_master ORDER BY type,name',
        )
        .all();
    } finally {
      closeWorkspaceDatabaseWithAdmission(db);
    }
  };

  async function close(): Promise<void> {
    for (const extra of extraBridges) await extra.close();
    await bridge.close();
    ledger.close();

    if (deferFixtureCleanup) return;

    try {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      if (!isRecord(error) || error.code !== 'EBUSY') throw error;
      console.warn('Fixture cleanup deferred (closed SQLite handles, OS EBUSY): ' + root);
    }
  }

  async function laterWriter(id: string, file: string) {
    markPhase?.('later-writer:' + id + ':start');

    if (file !== 'AGENT.sidecar.md') writeFileSync(path.join(root, file), 'Synthetic disjoint source');
    const next = admission(id, file, 'synthetic-' + id);
    markPhase?.('later-writer:' + id + ':bridge-open');

    const nextBridge = await MastraSessionBridge.open({
      ledger,
      projectIds: [selection.project],
      repositoryRoot: root,
      config,
      selection,
      context: next.input.context,
      workflowId: 'task_execution',
      workspaceId: workspace,
    });

    extraBridges.push(nextBridge);
    await nextBridge.start(next.source);

    const nextSync = () => currentJournal(ledger, id, 1),
      nextPublicFixture = {
        args: [
          '--project-root',
          root,
          '--repository',
          config.repository.repository_id,
          '--project',
          selection.project,
          '--work-path',
          file,
          '--work-id',
          id,
          '--attempt',
          '1',
          '--scope-digest',
          next.source.digest,
          '--team',
          selection.team,
          '--kind',
          selection.kind,
          '--intent',
          selection.intent,
          '--workflow',
          'task_execution',
        ],
        publicRun,
        sync: nextSync,
        repositoryRoot: root,
        workId: id,
        attempt: 1,
        work: required(next.admitted.host.work, 'Later public fixture work'),
      };

    markPhase?.('later-writer:' + id + ':task-synthesis');
    let nextJournal = await runTaskSynthesisPublicActions(nextPublicFixture);
    markPhase?.('later-writer:' + id + ':source-prewriter');
    nextJournal = await runSourcePrewriterPublicActions(nextPublicFixture);
    markPhase?.('later-writer:' + id + ':issue-wave');
    await publicRun([
      ...nextPublicFixture.args,
      '--issue-wave',
      'true',
      '--expected-revision',
      String(nextJournal.version.revision),
      '--expected-digest',
      nextJournal.version.digest,
    ]);
    nextJournal = nextSync();
    const host = completeHost(store.readHostStateSnapshot(next.identity));
    markPhase?.('later-writer:' + id + ':acquire-source-lease');
    acquireLocalSourceWriterLease({
      repositoryRoot: root,
      config,
      store,
      identity: next.identity,
      nativeSessionHandle: next.input.nativeSessionHandle,
      stageId: 'develop_task',
      assignmentIndex: 0,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedSessionJournal: { attempt: 1, version: nextJournal.version },
    });
    markPhase?.('later-writer:' + id + ':end');

    return { ...next, journal: nextJournal };
  }

  function completeAndReleaseOverlappingWriter(next: Awaited<ReturnType<typeof laterWriter>>) {
    const pendingJournal = currentJournal(ledger, next.identity.work_id, 1),
      pendingItem = at(pendingJournal.state.items, 0, 'Later overlapping writer action'),
      reservation = required(pendingItem.host_reservation, 'Later overlapping writer Host reservation'),
      summary = 'Completed the issued overlapping source write';

    writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic completed overlapping source write');

    const updatedScope = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']),
      observation: SessionObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: pendingItem.request.action_id,
        issue_id: required(pendingItem.issue_id, 'Later overlapping writer issue'),
        host_attempt_id: reservation.receipt.attempt.attempt_id,
        agent_id: 'synthetic-later-overlap-writer',
        tool_call_ref: 'local:synthetic-later-overlap-writer',
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        changed_paths: ['AGENT.sidecar.md'],
        evidence_refs: ['local:synthetic-later-overlap-writer'],
      };

    store.completeWorkflowAttempt(reservation.receipt, observation);

    const completedJournal = ledger.report(next.identity.work_id, 1, pendingJournal.version, observation, updatedScope),
      host = completeHost(store.readHostStateSnapshot(next.identity));

    suspendLocalWork({
      store,
      identity: next.identity,
      journal: completedJournal,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      nativeSessionHandle: next.input.nativeSessionHandle,
      userRequestPointer: 'synthetic-release-overlap',
      requestIntent: 'linked_correction',
      documentationContext: {
        repository_root: root,
        repository_id: next.identity.repository_id,
        project_id: 'sample',
        work_id: next.identity.work_id,
      },
      config,
    });

    return { completedJournal, host, observation, reservation, updatedScope };
  }

  function captureInput({
    containedReviews = true,
    drift = false,
    recordedFailure = false,
    unrecordedZeroChange = false,
    changedPathsOverride,
  }: {
    containedReviews?: boolean;
    drift?: boolean;
    recordedFailure?: boolean;
    unrecordedZeroChange?: boolean;
    changedPathsOverride?: readonly string[];
  } = {}) {
    markPhase?.('capture-input:start');

    const current = currentJournal(ledger, 'stopped', 1),
      pending = at(current.state.items, 0, 'Pending stopped-source action'),
      writer = workflowReservation(reservation);

    if (!recordedFailure && !unrecordedZeroChange)
      writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic partial candidate bytes');
    const candidatePaths = current.state.source_scope?.entries.map((entry) => entry.path) ?? ['AGENT.sidecar.md'];
    const terminalCandidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths);

    const terminalRef = '.agent/work/stopped/synthetic-terminal.json',
      ownerRef = '.agent/work/stopped/synthetic-owner-manifest.json',
      summary = recordedFailure
        ? 'Synthetic Source writer failed before changing files'
        : 'Synthetic partial stopped Source outcome',
      changedPaths = changedPathsOverride
        ? [...changedPathsOverride]
        : recordedFailure || unrecordedZeroChange
          ? []
          : ['AGENT.sidecar.md'];

    const observation: SessionObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: pending.request.action_id,
      issue_id: required(pending.issue_id, 'Stopped-source action issue'),
      host_attempt_id: writer.receipt.attempt.attempt_id,
      agent_id: 'synthetic-native-writer',
      tool_call_ref: 'local:synthetic-stopped',
      status: 'reported_failed',
      summary,
      output_digest: canonicalJsonDigest(summary),
      changed_paths: changedPaths,
      evidence_refs: recordedFailure ? ['local:synthetic-failed-report'] : [terminalRef],
    };

    let expectedJournal = current.version;

    if (recordedFailure) {
      store.markWorkflowAttemptUncertain(writer.receipt);
      expectedJournal = ledger.report('stopped', 1, current.version, observation).version;
    }

    const host = completeHost(store.readHostStateSnapshot(identity));

    const sourceIoEndedAt = new Date().toISOString(),
      terminalInventory = {
        schema: 'StoppedSourceTerminalActorInventory/v1' as const,
        entries: terminalCandidate.entries.map((entry) =>
          entry.exists
            ? {
                path: entry.path,
                presence: 'present' as const,
                sha256: required(entry.sha256, 'Terminal digest'),
                size: required(entry.bytes, 'Terminal size'),
              }
            : { path: entry.path, presence: 'absent' as const, sha256: null, size: null },
        ),
        actors: [
          {
            actor_id: observation.agent_id,
            in_scope_paths: [...required(host.work, 'Stopped-source Host work').binding.implementation_paths].sort(),
            changed_paths: changedPaths,
          },
        ],
      };

    writeJson(root, terminalRef, {
      schema: 'RootObservedStoppedSource/v1',
      status: 'partial_stopped',
      actor: observation.agent_id,
      action_id: observation.action_id,
      issue_id: observation.issue_id,
      host_attempt_id: observation.host_attempt_id,
      observation_ref: terminalRef,
      native_status: 'completed',
      source_turn_id: 'synthetic-original-turn',
      final_message_id: 'synthetic-final-message',
      current_tmp_only_turn_id: 'synthetic-maintenance-turn',
      owner_thread_id: input.nativeSessionHandle,
      source_io_ended_at: sourceIoEndedAt,
      terminal_inventory: terminalInventory,
    });

    const oldPresence = (entry: (typeof terminalCandidate.entries)[number]) =>
      entry.exists
        ? {
            path: entry.path,
            presence: 'present' as const,
            sha256: required(entry.sha256, 'Source before digest'),
            size: required(entry.bytes, 'Source before size'),
          }
        : { path: entry.path, presence: 'absent' as const, sha256: null, size: null };

    let operationCandidate: StoppedCaptureOperation['candidateSnapshot'] | undefined;

    if (drift || recordedFailure) {
      if (!recordedFailure && readonlyPaths.length === 0)
        throw new Error('Drift fixture requires original readonly paths.');

      const externalChanges: Extract<
        StoppedCaptureOperation['candidateSnapshot'],
        { schema: 'StoppedSourceDriftCandidate/v1' }
      >['external_changes'][number][] = [];

      for (const [index, readonlyPath] of (recordedFailure ? [] : readonlyPaths).entries()) {
        const terminal = terminalCandidate.entries.find((entry) => entry.path === readonlyPath);

        if (!terminal) throw new Error('Drift fixture readonly path is outside the terminal inventory.');
        writeFileSync(path.join(root, readonlyPath), 'Synthetic later external readonly change');

        const currentCandidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths),
          currentEntry = currentCandidate.entries.find((entry) => entry.path === readonlyPath);

        if (!currentEntry) throw new Error('Drift fixture current readonly path is absent from the inventory.');

        const eventRef = '.agent/work/stopped/readonly-change-' + index + '.json',
          beforePresence = oldPresence(terminal),
          currentPresence = oldPresence(currentEntry),
          observedAt = new Date(Date.parse(sourceIoEndedAt) + 1).toISOString();

        const externalChange = {
          path: readonlyPath,
          actor_id: 'synthetic-external-readonly-actor',
          event_ref: eventRef,
          observed_at: observedAt,
          before: beforePresence,
          terminal: beforePresence,
          current: currentPresence,
        };

        writeJson(root, eventRef, {
          schema: 'RootObservedReadonlySourceChange/v1',
          action_id: observation.action_id,
          issue_id: observation.issue_id,
          host_attempt_id: observation.host_attempt_id,
          owner_thread_id: input.nativeSessionHandle,
          source_io_ended_at: sourceIoEndedAt,
          path: readonlyPath,
          actor_id: externalChange.actor_id,
          observed_at: observedAt,
          before: beforePresence,
          terminal: beforePresence,
          current: currentPresence,
        });
        externalChanges.push(externalChange);
      }

      operationCandidate = {
        schema: 'StoppedSourceDriftCandidate/v1',
        entries: snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths).entries.map(oldPresence),
        source_io_ended_at: sourceIoEndedAt,
        terminal_inventory: terminalInventory,
        external_changes: externalChanges,
      };
    }

    const operation: StoppedCaptureOperation = {
      identity,
      attempt: 1,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal,
      nativeSessionHandle: input.nativeSessionHandle,
      observation,
      terminalEvidence: {
        schema: 'StoppedSourceTerminalEvidence/v1',
        native_actor: observation.agent_id,
        observation_ref: terminalRef,
        owner_decision_ref: ownerRef,
        terminal: 'partial_stopped',
      },
      candidateSnapshot: operationCandidate ?? {
        schema: 'UnverifiedSourceSnapshot/v1',
        entries: terminalCandidate.entries.map((entry) => ({
          path: entry.path,
          sha256: required(entry.sha256, 'Candidate source digest'),
          size: required(entry.bytes, 'Candidate source size'),
        })),
      },
    };

    if (containedReviews) {
      const requestDigest = canonicalJsonDigest(operation);

      const reviews = [0, 1, 2].map((index) => ({
        actor_id: 'synthetic-candidate-reviewer-' + index,
        history_ref: 'synthetic-history-' + index,
        tool_call_ref: 'local:synthetic-candidate-review-' + index,
        verdict: 'pass',
        candidate_binding: candidateBindingValue(),
        receipt_ref: '.agent/work/stopped/synthetic-review-' + index + '.json',
      }));

      for (const review of reviews)
        writeJson(root, review.receipt_ref, {
          schema: 'StoppedSourceCandidateReview/v1',
          ...review,
          request_digest: requestDigest,
        });
      writeJson(root, ownerRef, {
        schema: 'StoppedSourceCaptureAuthorization/v1',
        action: 'source.capture-failed-and-release',
        owner_thread_id: input.nativeSessionHandle,
        request_digest: requestDigest,
        candidate_binding: candidateBindingValue(),
        source_turn_id: 'synthetic-original-turn',
        status: 'approved_exact_manifest',
        reviews,
      });
    }

    const requestRef = '.agent/work/stopped/capture-request.json';
    writeJson(root, requestRef, { workspace_id: workspace, ...operation });

    const verifyCurrent = () => {
      const candidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), candidatePaths);

      const actual = candidate.entries.map((entry) => ({
        path: entry.path,
        exists: entry.exists,
        sha256: entry.sha256,
        bytes: entry.bytes,
      }));

      if (operation.candidateSnapshot.schema === 'UnverifiedSourceSnapshot/v1')
        expect(actual).toEqual(
          terminalCandidate.entries.map((entry) => ({
            path: entry.path,
            exists: entry.exists,
            sha256: entry.sha256,
            bytes: entry.bytes,
          })),
        );
      else
        expect(actual).toEqual(
          operation.candidateSnapshot.entries.map((entry) => ({
            path: entry.path,
            exists: entry.presence === 'present',
            sha256: entry.sha256,
            bytes: entry.size,
          })),
        );
      expect(loadRuntimeConfig(root)).toEqual(config);
      const terminal: unknown = JSON.parse(readFileSync(path.join(root, terminalRef), 'utf8'));
      expect(isRecord(terminal) ? terminal.actor : undefined).toBe(observation.agent_id);
    };

    markPhase?.('capture-input:end');

    return {
      operation,
      requestRef,
      verifyCurrent,
      cli: (mode: 'inspect' | 'plan' | 'apply' | 'resume') =>
        copiedRun([
          '--capture-stopped-source',
          'true',
          '--mode',
          mode,
          '--project-root',
          root,
          '--request',
          requestRef,
        ]),
    };
  }

  function retirementRequest(): Parameters<typeof store.retireInterruptedSourceOwner>[0] {
    const host = completeHost(store.readHostStateSnapshot(identity)),
      journal = currentJournal(ledger, 'stopped', 1),
      item = at(journal.state.items, 0, 'Retired-source action');

    return {
      identity,
      attempt: 1,
      actionId: item.request.action_id,
      issueId: required(item.issue_id, 'Retired-source action issue'),
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      authorization: required(workflowReservation(reservation).authorization, 'Writer approval authorization'),
      operatorHandle: input.nativeSessionHandle,
      decisionPointer: 'synthetic:retired-source-capture-owner-release',
      evidence: {
        schema: 'InterruptedSourceRetirementEvidence/v1',
        source_thread_id: 'synthetic-original-turn',
        source_thread_status: 'interrupted',
        read_thread_ref: 'synthetic:original-turn-interrupted',
        list_agents_ref: 'synthetic:no-active-source-writers',
        active_source_writer_ids: [],
      },
    };
  }

  function retireOwner(request = retirementRequest()) {
    return store.retireInterruptedSourceOwner(request);
  }

  function retiredCaptureInput(
    retirement: ReturnType<typeof retireOwner>,
    { preserveCandidate = false }: { preserveCandidate?: boolean } = {},
  ) {
    if (!preserveCandidate) writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic partial candidate bytes');

    const candidate = snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']),
      host = completeHost(store.readHostStateSnapshot(identity)),
      journal = currentJournal(ledger, 'stopped', 1),
      item = at(journal.state.items, 0, 'Retired-source action'),
      issueId = required(item.issue_id, 'Retired-source action issue'),
      summary = 'Synthetic original Source turn was interrupted after a partial write',
      observation: SessionObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: issueId,
        host_attempt_id: workflowReservation(reservation).receipt.attempt.attempt_id,
        agent_id: 'synthetic-native-writer',
        tool_call_ref: 'local:synthetic-retired-source-write',
        status: 'reported_failed',
        summary,
        output_digest: canonicalJsonDigest(summary),
        changed_paths: ['AGENT.sidecar.md'],
        evidence_refs: ['local:synthetic-retired-source-write'],
      },
      sourceThreadId = 'synthetic-native-source-thread',
      sourceTurnId = 'synthetic-original-turn',
      terminalEvidence: RetiredSourceCaptureRequest['terminalEvidence'] = {
        schema: 'RetiredSourceTerminalEvidence/v1',
        source_thread_id: sourceThreadId,
        source_thread_status: 'notLoaded',
        source_turn_status: 'interrupted',
        source_turn_id: sourceTurnId,
        operator_thread_id: input.nativeSessionHandle,
        original_actor_id: observation.agent_id,
        final_message_id: null,
        action_id: item.request.action_id,
        issue_id: issueId,
        host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
        active_source_writer_ids: [],
        observed_commands: [],
        original_tool_records: [
          {
            call_ref: 'synthetic-file-change',
            actor_id: observation.agent_id,
            action_id: item.request.action_id,
            issue_id: issueId,
            host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
            status: 'completed',
            changed_paths: ['AGENT.sidecar.md'],
          },
        ],
        later_grants: [],
      },
      candidateSnapshot: RetiredSourceCaptureRequest['candidateSnapshot'] = {
        schema: 'UnverifiedSourceSnapshot/v1',
        entries: candidate.entries.map((entry) => ({
          path: entry.path,
          sha256: required(entry.sha256, 'Candidate source digest'),
          size: required(entry.bytes, 'Candidate source size'),
        })),
      };

    const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex'),
      packet = {
        schema: 'DevelopmentTaskPacket/v1',
        work_item_id: 'stopped',
        attempt: 1,
        packet_id: 'synthetic-packet',
        digest: canonicalJsonDigest('synthetic-packet'),
      },
      issued = {
        request: item.request,
        action: {
          action_id: item.request.action_id,
          stage_id: item.request.stage_id,
          scope_digest: item.request.scope_digest,
        },
        issue_id: issueId,
        host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
        development_packet: packet,
      },
      commands = [
        {
          type: 'commandExecution',
          id: 'synthetic-issue',
          command: 'vida-agent run --issue-wave true',
          status: 'completed' as const,
          exitCode: 0,
          output: {
            truncated: false,
            text: jsonText({ schema: 'VidaAgentRunResult/v1', issued_actions: [issued] }),
          },
        },
        {
          type: 'commandExecution',
          id: 'synthetic-wave',
          command: 'vida-agent inspect issued packet',
          status: 'completed' as const,
          exitCode: 0,
          output: {
            truncated: false,
            text: jsonText({
              status: 'wave_issued',
              issue_id: issueId,
              host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
              packet_id: packet.packet_id,
            }),
          },
        },
      ],
      diff = '@@ -1 +1 @@\n-Synthetic source preimage\n+Synthetic partial candidate bytes\n',
      artifact = {
        schema: 'CoreNativeIssuedTurnRead/v1',
        host: 'local',
        tool: 'mcp__codex_app__read_thread',
        max_output_chars_per_item: 20000,
        data: {
          thread: { id: sourceThreadId, kind: 'codex', status: { type: 'notLoaded' } },
          turns: [
            {
              id: sourceTurnId,
              status: 'interrupted',
              items: [
                ...commands,
                {
                  type: 'fileChange',
                  id: 'synthetic-file-change',
                  status: 'completed',
                  changes: [
                    {
                      path: path.join(root, 'AGENT.sidecar.md'),
                      kind: { type: 'update' },
                      diff: { text: diff, truncated: false },
                    },
                  ],
                },
              ],
            },
          ],
        },
      },
      artifactRef = '.tmp/retired-source-native-read.json';

    writeJson(root, artifactRef, artifact);

    const observedCommands: RetiredSourceCaptureRequest['terminalEvidence']['observed_commands'] = commands.map(
      (entry) => ({
        ref: entry.id,
        status: entry.status,
        exit_code: entry.exitCode,
        command_sha256: digest(entry.command),
        output_sha256: digest(entry.output.text),
        output_present: true,
        output_truncated: false,
      }),
    );

    const attributions: RetiredSourceCaptureRequest['attributions'] = [
      {
        path: 'AGENT.sidecar.md',
        event_ref: 'synthetic-file-change',
        kind: 'file_change',
        evidence_sha256: digest(diff),
      },
    ];

    const nativeReadResult: RetiredSourceCaptureRequest['nativeReadResult'] = {
      schema: 'RetiredSourceNativeTurnEvidence/v1',
      artifact_ref: artifactRef,
      artifact_sha256: digest(readFileSync(path.join(root, artifactRef))),
      thread_id: terminalEvidence.source_thread_id,
      thread_status: 'notLoaded',
      turn_id: terminalEvidence.source_turn_id,
      turn_status: 'interrupted',
      issue: {
        action_id: item.request.action_id,
        issue_id: issueId,
        host_attempt_id: required(observation.host_attempt_id, 'Original writer attempt'),
        packet_id: packet.packet_id,
        packet_digest: packet.digest,
        work_item_id: packet.work_item_id,
        attempt: 1,
        stage_id: item.request.stage_id,
        scope_digest: item.request.scope_digest,
      },
      command_refs: commands.map((entry) => entry.id),
      file_change_refs: ['synthetic-file-change'],
      source_effects: attributions,
    };

    const operation: RetiredCaptureOperation = {
      schema: 'RetiredSourceCapture/v1',
      identity,
      attempt: 1,
      actionId: item.request.action_id,
      issueId,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      expectedJournal: journal.version,
      expectedMaintenanceGeneration: host.maintenanceGeneration,
      retirementOperationId: retirement.operation_id,
      retirementClaimId: required(
        completeHost(retirement.snapshot).ledger.claims.find(
          (entry) => entry.ticket_id === workflowReservation(reservation).receipt.attempt.lease.ticket_id,
        )?.claim_id,
        'Retired source claim',
      ),
      operatorHandle: input.nativeSessionHandle,
      nativeTurnEvidenceRef: artifactRef,
      nativeReadResult,
      observation,
      terminalEvidence: { ...terminalEvidence, observed_commands: observedCommands },
      candidateSnapshot,
      attributions,
    };

    const verifyCurrent = () => {
      expect(snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md'])).toEqual(candidate);
      expect(loadRuntimeConfig(root)).toEqual(config);
    };

    return { operation, verifyCurrent };
  }

  return {
    root,
    config,
    workspace,
    ledger,
    store,
    identity,
    input,
    source,
    reservation,
    readonlyObservation,
    readonlyPreparation,
    inspect,
    ddl,
    close,
    captureInput,
    retirementRequest,
    retireOwner,
    retiredCaptureInput,
    admission,
    laterWriter,
    completeAndReleaseOverlappingWriter,
    earlierPeers,
    earlierTickets,
    earlierClaims,
  };
}

test(
  'stopped-source setup preserves primary and cleanup errors and closes acquired SQLite handles',
  async () => {
    const deadlineAt = performance.now() + 5000;
    const constructorFailure = new Error('controlled research setup failure');
    let declaredResearchRoot: string | undefined;
    expect(() =>
      createHistoricalResearchFixture({
        onRoot(root) {
          declaredResearchRoot = root;
          activeConsumerRoots.push(root);
          throw constructorFailure;
        },
      }),
    ).toThrow(constructorFailure);
    const registeredResearchRoot = required(declaredResearchRoot, 'Declared research setup root');
    expect(activeConsumerRoots).toContain(registeredResearchRoot);
    expect(readdirSync(registeredResearchRoot)).toEqual([]);

    for (const setupFailure of [new Error('controlled setup failure'), undefined]) {
      const first = new Database(':memory:');
      const second = new Database(':memory:');
      const cleanupFailure = new Error('controlled cleanup acknowledgement failure');
      const calls: string[] = [];
      let firstClosed = false;
      let secondClosed = false;

      try {
        let failure: unknown;

        try {
          await fixture({ writer: false }, async (options, closes) => {
            expect(options).toEqual({ writer: false });
            closes.push(() => {
              calls.push('first');
              first.close(true);
              firstClosed = true;
            });
            closes.push(async () => {
              calls.push('second');
              second.close(true);
              secondClosed = true;
              throw cleanupFailure;
            });
            throw setupFailure;
          });
        } catch (error) {
          failure = error;
        }

        expect(failure).toBeInstanceOf(AggregateError);

        if (!(failure instanceof AggregateError)) throw new Error('Expected setup and cleanup causes.');
        expect(failure.errors).toEqual([setupFailure, cleanupFailure]);
        expect(calls).toEqual(['second', 'first']);
        expect(() => first.query('SELECT 1').get()).toThrow(/closed|not open/u);
        expect(() => second.query('SELECT 1').get()).toThrow(/closed|not open/u);
      } finally {
        if (!secondClosed) second.close(true);

        if (!firstClosed) first.close(true);
      }
    }

    expect(performance.now()).toBeLessThan(deadlineAt);
  },
  5000,
  { sourceOnly: true },
);

test(
  'contained controller setup fences every later attempt after failure including thrown undefined',
  async () => {
    const previousPackage = containedPackage;
    const previousBinding = candidateBinding;
    const previousPreparationFailed = containedPreparationFailed;
    const previousPreparationFailure = containedPreparationFailure;
    const deadlineAt = performance.now() + 5000;

    try {
      for (const failure of [new Error('controlled controller setup failure'), undefined]) {
        containedPackage = undefined;
        candidateBinding = undefined;
        containedPreparationFailed = false;
        containedPreparationFailure = undefined;
        let attempts = 0;

        const prepare = () => {
          attempts++;
          throw failure;
        };

        for (let index = 0; index < 3; index++) {
          let caught = false;
          let observed: unknown;

          try {
            ensureContainedPackage(prepare);
          } catch (error) {
            caught = true;
            observed = error;
          }

          expect(caught).toBe(true);
          expect(observed).toBe(failure);
        }

        expect(attempts).toBe(1);
      }

      expect(performance.now()).toBeLessThan(deadlineAt);
    } finally {
      containedPackage = previousPackage;
      candidateBinding = previousBinding;
      containedPreparationFailed = previousPreparationFailed;
      containedPreparationFailure = previousPreparationFailure;
    }
  },
  5000,
  { sourceOnly: true },
);

test(
  'contained controller retains exact stdout and stderr when its native command is uncertain',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-stopped-source-output-control-'));
    const repository = path.join(root, 'repository');
    const packageRoot = path.join(repository, 'packages/agent');
    mkdirSync(path.join(repository, 'docs'), { recursive: true });
    mkdirSync(path.join(packageRoot, 'docs'), { recursive: true });

    for (const directory of ['templates', 'instructions', 'schemas'])
      mkdirSync(path.join(packageRoot, directory), { recursive: true });

    for (const file of ['TESTING.md', 'package.json'])
      writeFileSync(path.join(packageRoot, file), 'Inert command output control\n');

    for (const file of ['AGENTS.md', 'AGENT.sidecar.md', 'agent-runtime.config.v1.yaml'])
      writeFileSync(path.join(repository, file), 'Inert command output control\n');

    for (const file of ['.bun-version', 'bunfig.toml'])
      writeFileSync(path.join(packageRoot, file), readFileSync(path.join(bundle, file)));
    const stdout = 'inert stdout π\n';
    const stderr = 'inert stderr π\n';

    const result = bunCommands.boundedSpawnSync(
      spawnSync,
      process.execPath,
      [
        '--no-env-file',
        '--no-install',
        '-e',
        `import {writeSync} from 'node:fs'; writeSync(1, ${JSON.stringify(stdout)}); writeSync(2, ${JSON.stringify(stderr)}); process.kill(process.pid, 'SIGTERM');`,
      ],
      { cwd: root, encoding: 'utf8', timeout: 1000, maxBuffer: 2048 },
      'inert output retention control',
    );

    if (
      result.error ||
      result.timedOut ||
      result.status !== (process.platform === 'win32' ? 1 : null) ||
      result.signal !== (process.platform === 'win32' ? null : 'SIGTERM') ||
      result.stdout !== stdout ||
      result.stderr !== stderr
    )
      throw new Error('Inert native control did not reach self-termination with complete output.');
    let ownedRoot: string | undefined;
    const uncertainResult = process.platform === 'win32' ? { ...result, status: null, signal: null } : result;

    const command = spyOn(bunCommands, 'boundedSpawnSync').mockImplementation((_spawn, _executable, args) => {
      const driver = args.at(-1);

      if (!driver?.endsWith('prepare.mjs')) throw new Error('Unexpected inert fixture command.');
      ownedRoot = path.dirname(driver);

      return uncertainResult;
    });

    try {
      expect(() => containedControllerFixture(packageRoot)).toThrow('uncertain command outcome');
      expect(command).toHaveBeenCalledTimes(1);

      if (!ownedRoot) throw new Error('Controlled command did not enter the fixture owner.');
      expect(readFileSync(path.join(ownedRoot, 'failed-command-1.stdout.log'))).toEqual(Buffer.from(stdout));
      expect(readFileSync(path.join(ownedRoot, 'failed-command-1.stderr.log'))).toEqual(Buffer.from(stderr));
    } finally {
      command.mockRestore();
      console.warn('Inert output control retained: ' + root + '; command owner: ' + (ownedRoot ?? 'not entered'));
    }
  },
  5000,
  { sourceOnly: true },
);

test(
  'retired Source capture settles only the issued failure and retries through its separate public route',
  async () => {
    const f = await fixture({
      earlierDisjointPeers: true,
      readonlyHostPreparation: true,
      unissuedNoEffectPreparation: true,
    });

    let bodyFailure: { error: unknown } | undefined;

    try {
      const readonlyPreparation = required(f.readonlyPreparation, 'Completed Host config read before writer issue');
      const request = f.retirementRequest();
      const originalHost = f.inspect();
      const originalJournal = currentJournal(f.ledger, 'stopped', 1);
      const original = completeHost(f.store.readHostStateSnapshot(f.identity));
      expect(original.work.execution.assignment_attempts).toHaveLength(3);
      expect(
        original.work.execution.assignment_attempts.find(
          (entry) => entry.attempt_id === readonlyPreparation.attempt.attempt_id,
        ),
      ).toEqual(readonlyPreparation.attempt);

      const noEffectAttempt = required(
        original.work.execution.assignment_attempts.find((entry) => entry.status === 'no_effect'),
        'Reconciled unissued readonly Host attempt',
      );

      expect(noEffectAttempt.reconciliation).toMatchObject({
        principal: 'trusted-local-session-no-effect',
        outcome: 'no_effect',
        retry_lease: {
          ...noEffectAttempt.lease,
          generation: noEffectAttempt.lease.generation + 1,
        },
      });
      expect(
        original.ledger.tickets.find((entry) => entry.ticket_id === noEffectAttempt.lease.ticket_id),
      ).toMatchObject({ generation: noEffectAttempt.reconciliation?.retry_lease?.generation });

      const targetTicket = required(
        original.ledger.tickets.find((ticket) => ticket.ticket_id === original.work.lease?.ticket_id),
        'Original Source ticket',
      );

      const earlierWaiter = required(
        f.earlierTickets.find((ticket) => ticket.status === 'queued'),
        'Earlier disjoint queued Source waiter',
      );

      const earlierOwner = required(
        f.earlierTickets.find(
          (ticket) => ticket.status === 'active' && ticket.active_resources.includes('file:AGENTS.md'),
        ),
        'Earlier disjoint Source owner',
      );

      expect(earlierWaiter.sequence).toBeLessThan(targetTicket.sequence);
      expect(earlierWaiter.exclusive_resources).toContain('file:AGENTS.md');
      expect(
        earlierWaiter.exclusive_resources.some((resource) => targetTicket.exclusive_resources.includes(resource)),
      ).toBe(false);
      expect(
        f.earlierClaims.find((claim) => claim.ticket_id === earlierOwner.ticket_id && claim.status === 'active')
          ?.resources,
      ).toEqual(earlierOwner.active_resources);

      for (const { denied, error } of [
        {
          denied: {
            ...request,
            expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 },
          },
          error: 'state compare-and-swap conflict',
        },
        {
          denied: {
            ...request,
            expectedJournal: { ...request.expectedJournal, revision: request.expectedJournal.revision + 1 },
          },
          error: 'interrupted Source retirement journal CAS changed',
        },
      ]) {
        expect(() => f.retireOwner(denied)).toThrow(error);
        expect(f.inspect()).toEqual(originalHost);
        expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(originalJournal);
      }

      const retirement = f.retireOwner(request);
      const retiredState = f.inspect();
      const retiredJournal = currentJournal(f.ledger, 'stopped', 1);
      expect(f.retireOwner(request)).toEqual(retirement);
      expect(f.inspect()).toEqual(retiredState);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(retiredJournal);

      for (const peer of f.earlierPeers) {
        const retainedPeer = completeHost(f.store.readHostStateSnapshot(peer.identity));
        expect(retainedPeer.work).toEqual(peer.work);
        expect(retainedPeer.workVersion).toEqual(peer.version);
      }

      const retainedLedger = completeHost(f.store.readHostStateSnapshot(f.identity)).ledger;
      expect(
        retainedLedger.tickets.filter((ticket) => f.earlierTickets.some((peer) => peer.ticket_id === ticket.ticket_id)),
      ).toEqual(f.earlierTickets);
      expect(
        retainedLedger.claims.filter((claim) => f.earlierClaims.some((peer) => peer.claim_id === claim.claim_id)),
      ).toEqual(f.earlierClaims);
      expect(retirement.attempt_receipt.attempt).toMatchObject({
        status: 'uncertain',
        result: null,
        result_digest: null,
      });

      const historicalRead = {
        identity: f.identity,
        threadId: f.input.nativeSessionHandle,
        attempt: 1,
        canonicalHostRoot: f.root,
        paths: f.source.entries.map((entry) => entry.path),
      };

      const historicalBefore = f.inspect();
      const journalBeforeRead = currentJournal(f.ledger, 'stopped', 1);

      const expectedSource = {
        schema: 'ScopedSourceSnapshot/v1' as const,
        entries: [...historicalRead.paths].sort().map((file) => {
          const bytes = readFileSync(path.join(f.root, file));

          return {
            path: file,
            exists: true,
            bytes: bytes.length,
            sha256: createHash('sha256').update(bytes).digest('hex'),
          };
        }),
      };

      expect(f.store.snapshotHistoricalTaskSourceSources(historicalRead)).toEqual({
        ...expectedSource,
        digest: canonicalJsonDigest(expectedSource),
      });
      expect(() => f.store.snapshotHistoricalTaskSourceSources({ ...historicalRead, attempt: 0 })).toThrow(
        'historical task source read context is invalid',
      );
      expect(() => f.store.snapshotHistoricalTaskSourceSources({ ...historicalRead, attempt: 2 })).toThrow(
        'historical task source original journal is missing or changed',
      );
      expect(() =>
        f.store.snapshotHistoricalTaskSourceSources({ ...historicalRead, threadId: 'foreign-owner' }),
      ).toThrow('historical task source original owner differs');
      expect(() => f.store.snapshotHistoricalTaskSourceSources({ ...historicalRead, paths: [] })).toThrow(
        'historical task source paths differ from original fingerprint scope',
      );
      expect(() =>
        f.store.snapshotHistoricalTaskSourceSources({
          ...historicalRead,
          identity: { ...f.identity, repository_id: 'foreign-historical-repository' },
        }),
      ).toThrow('historical task source canonical Host root differs');
      expect(() =>
        f.ledger
          .sessionProducerBinding()
          .database.transaction(() => f.store.snapshotHistoricalTaskSourceSources(historicalRead))
          .deferred(),
      ).toThrow('historical task source read context is invalid');
      expect(f.inspect()).toEqual(historicalBefore);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBeforeRead);

      const c = f.retiredCaptureInput(retirement),
        before = f.inspect(),
        ddl = f.ddl(),
        journalBefore = currentJournal(f.ledger, 'stopped', 1),
        incomplete = { ...c.operation, attributions: [] };

      expect(() => f.store.captureRetiredSourceObservation({ ...incomplete, verifyCurrent: c.verifyCurrent })).toThrow(
        'attribution is incomplete',
      );
      expect(() =>
        f.store.captureRetiredSourceObservation({
          ...c.operation,
          verifyCurrent: c.verifyCurrent,
          fault() {
            throw Error('synthetic retired-source post-write fault');
          },
        }),
      ).toThrow('synthetic retired-source post-write fault');
      expect(f.inspect()).toEqual(before);
      expect(f.ddl()).toEqual(ddl);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);

      const originalThreadStatus = c.operation.terminalEvidence.source_thread_status;
      f.store.captureRetiredSourceObservation({
        ...c.operation,
        verifyCurrent: () => {
          c.verifyCurrent();
          expect(Reflect.set(c.operation.terminalEvidence, 'source_thread_status', 'mutated-during-verification')).toBe(
            true,
          );
        },
      });
      const db = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);

      try {
        const row = db
          .query<{ payload: string }, [string, string, number, string]>(
            'SELECT payload FROM agent_host_retired_source_capture WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
          )
          .get(f.workspace, c.operation.identity.work_id, c.operation.attempt, c.operation.actionId);

        expect(row).not.toBeNull();
        const receipt: unknown = JSON.parse(row!.payload);
        expect(receipt).toMatchObject({
          request: { terminalEvidence: { source_thread_status: originalThreadStatus } },
          terminal_evidence: { source_thread_status: originalThreadStatus },
        });
      } finally {
        closeWorkspaceDatabaseWithAdmission(db);
        expect(Reflect.set(c.operation.terminalEvidence, 'source_thread_status', originalThreadStatus)).toBe(true);
      }

      const requestRef = '.agent/work/stopped/retired-source-capture.json';
      writeJson(f.root, requestRef, { workspace_id: f.workspace, ...c.operation });

      const args = [
        '--capture-retired-source',
        'true',
        '--project-root',
        f.root,
        '--native-session-handle',
        f.input.nativeSessionHandle,
        '--request',
        requestRef,
      ];

      const result = await publicRun(args);
      expect(result).toMatchObject({
        schema: 'RetiredSourceCapture/v1',
        status: 'captured_original_partial_source_failure',
        rights_granted: false,
        canonical_acceptance: false,
        runtime_acceptance: false,
      });

      const after = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journal = currentJournal(f.ledger, 'stopped', 1);

      expect(after.work.lease).toBeNull();
      expect(after.work.execution.status).toBe('suspended');
      expect(
        after.work.execution.assignment_attempts.filter(
          (entry) => entry.attempt_id !== retirement.attempt_receipt.attempt.attempt_id,
        ),
      ).toEqual([noEffectAttempt, readonlyPreparation.attempt]);
      expect(
        after.work.execution.assignment_attempts.find(
          (entry) => entry.attempt_id === retirement.attempt_receipt.attempt.attempt_id,
        ),
      ).toMatchObject({
        status: 'completed',
        result: c.operation.observation,
      });
      expect(at(journal.state.items, 0, 'Captured journal item').observation).toEqual(c.operation.observation);
      expect(journal.state.source_scope).toEqual(f.source);
      expect(
        after.ledger.tickets.find(
          (entry) => entry.ticket_id === workflowReservation(f.reservation).receipt.attempt.lease.ticket_id,
        )?.status,
      ).toBe('released');
      const retried = await publicRun(args);
      expect(retried.work_version).toEqual(result.work_version);
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(after);
      writeJson(f.root, requestRef, {
        workspace_id: f.workspace,
        ...c.operation,
        terminalEvidence: { ...c.operation.terminalEvidence, source_turn_id: 'synthetic-changed-turn' },
      });
      await expectRejection(publicRun(args), 'original thread or interrupted turn differs');
    } catch (error) {
      bodyFailure = { error };
      throw error;
    } finally {
      try {
        await f.close();
      } catch (error) {
        completeOwnedCleanup(
          [
            () => {
              throw error;
            },
          ],
          bodyFailure,
        );
      }
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'retired Source capture rejects foreign retirement, stale CAS and an active overlapping writer',
  async () => {
    const f = await fixture();

    try {
      const retirement = f.retireOwner(),
        c = f.retiredCaptureInput(retirement),
        before = f.inspect(),
        malformedRequestRef = '.agent/work/stopped/malformed-retired-capture.json';

      const malformedArgs = [
        '--capture-retired-source',
        'true',
        '--project-root',
        f.root,
        '--native-session-handle',
        f.input.nativeSessionHandle,
        '--request',
        malformedRequestRef,
      ];

      for (const change of [
        { retirementOperationId: 'foreign-retirement-operation' },
        { expectedWork: { ...c.operation.expectedWork, revision: c.operation.expectedWork.revision + 1 } },
        { terminalEvidence: { ...c.operation.terminalEvidence, final_message_id: 'invented-final-message' } },
      ]) {
        if ('terminalEvidence' in change) {
          const malformedRequest = {
            ...c.operation,
            ...change,
            verifyCurrent: c.verifyCurrent,
          };

          expect(() => {
            const capture: unknown = f.store.captureRetiredSourceObservation.bind(f.store);

            if (!isUnknownCallable(capture)) throw new Error('captureRetiredSourceObservation is unavailable');
            capture.call(undefined, malformedRequest);
          }).toThrow('retired-source terminal caller evidence is incomplete or mismatched');
          writeJson(f.root, malformedRequestRef, { workspace_id: f.workspace, ...c.operation, ...change });
          await expectRejection(publicRun(malformedArgs), 'Retired-source request workspace or owner binding differs');
        } else {
          expect(() =>
            f.store.captureRetiredSourceObservation({
              ...c.operation,
              ...change,
              verifyCurrent: c.verifyCurrent,
            }),
          ).toThrow();
        }
      }

      expect(f.inspect()).toEqual(before);
      const overlap = await f.laterWriter('later-overlap', 'AGENT.sidecar.md');

      const current = completeHost(f.store.readHostStateSnapshot(f.identity)),
        overlapping = f.retiredCaptureInput(retirement);

      expect(() =>
        f.store.captureRetiredSourceObservation({
          ...overlapping.operation,
          expectedWork: current.workVersion,
          expectedLedger: current.ledgerVersion,
          verifyCurrent: overlapping.verifyCurrent,
        }),
      ).toThrow('active Source ownership');
      const completed = f.completeAndReleaseOverlappingWriter(overlap);

      const peer = await f.laterWriter('disjoint-peer', 'disjoint.ts'),
        peerJournal = currentJournal(f.ledger, peer.identity.work_id, 1),
        peerReservation = required(
          at(peerJournal.state.items, 0, 'Disjoint peer issued writer').host_reservation,
          'Disjoint peer writer Host reservation',
        ),
        uncertainPeer = f.store.markWorkflowAttemptUncertain(peerReservation.receipt),
        peerBefore = completeHost(f.store.readHostStateSnapshot(peer.identity)),
        peerTicket = required(
          peerBefore.ledger.tickets.find((entry) => entry.ticket_id === peerBefore.work.lease?.ticket_id),
          'Active disjoint peer ticket',
        ),
        peerClaims = peerBefore.ledger.claims.filter(
          (entry) => entry.ticket_id === peerTicket.ticket_id && entry.status === 'active',
        ),
        released = completeHost(f.store.readHostStateSnapshot(f.identity)),
        ticketId = completed.reservation.receipt.attempt.lease.ticket_id,
        claim = required(
          released.ledger.claims.find((entry) => entry.ticket_id === ticketId),
          'Released later writer claim',
        ),
        fresh = f.retiredCaptureInput(retirement, { preserveCandidate: true }),
        grant: RetiredSourceCaptureRequest['terminalEvidence']['later_grants'][number] = {
          work_id: overlap.identity.work_id,
          ticket_id: ticketId,
          claim_id: claim.claim_id,
          actor_id: completed.observation.agent_id,
          action_id: completed.observation.action_id,
          issue_id: completed.observation.issue_id,
          host_attempt_id: completed.reservation.receipt.attempt.attempt_id,
          changed_paths: required(completed.observation.changed_paths, 'Later writer changed paths'),
          evidence_ref: at(completed.observation.evidence_refs, 0, 'Later writer evidence'),
        };

      expect(claim.status).toBe('released');
      expect(peerTicket.status).toBe('active');
      expect(peerClaims).toHaveLength(1);
      expect(peerTicket.exclusive_resources.length).toBeGreaterThan(0);
      expect(peerTicket.exclusive_resources).not.toContain('file:AGENT.sidecar.md');
      expect(peerTicket.active_resources).toEqual(peerTicket.exclusive_resources);
      expect(peerClaims[0]?.resources).toEqual(peerTicket.exclusive_resources);
      expect(uncertainPeer.attempt).toEqual({
        ...peerReservation.receipt.attempt,
        status: 'uncertain',
        result: null,
        result_digest: null,
      });
      expect(peerBefore.work.execution.assignment_attempts).toContainEqual(uncertainPeer.attempt);
      expect(currentJournal(f.ledger, peer.identity.work_id, 1)).toEqual(peerJournal);
      expect(released.ledger.tickets.find((entry) => entry.ticket_id === ticketId)?.status).toBe('released');
      expect(snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), ['AGENT.sidecar.md'])).toEqual(
        completed.updatedScope,
      );

      const releasedBefore = f.inspect(),
        journalBefore = currentJournal(f.ledger, 'stopped', 1),
        ddlBefore = f.ddl(),
        originalObservation = required(fresh.operation.observation, 'Original retired observation'),
        terminalEvidence = { ...fresh.operation.terminalEvidence, later_grants: [grant] },
        request = { ...fresh.operation, terminalEvidence, verifyCurrent: fresh.verifyCurrent },
        denials: readonly [typeof terminalEvidence.later_grants, string][] = [
          [[], 'original writes, later grants or active Source ownership are incomplete'],
          [
            [{ ...grant, claim_id: 'foreign-claim' }],
            'original writes, later grants or active Source ownership are incomplete',
          ],
          [
            [{ ...grant, actor_id: 'foreign-actor' }],
            'later Source grant lacks its exact terminal Host and Journal evidence',
          ],
          [
            [{ ...grant, host_attempt_id: canonicalJsonDigest('foreign-later-attempt') }],
            'later Source grant lacks its exact terminal Host and Journal evidence',
          ],
          [
            [{ ...grant, evidence_ref: 'local:foreign-evidence' }],
            'later Source grant lacks its exact terminal Host and Journal evidence',
          ],
        ];

      for (const [laterGrants, message] of denials) {
        expect(() =>
          f.store.captureRetiredSourceObservation({
            ...request,
            terminalEvidence: { ...terminalEvidence, later_grants: laterGrants },
          }),
        ).toThrow(message);
        expect(f.inspect()).toEqual(releasedBefore);
        expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);
        expect(f.ddl()).toEqual(ddlBefore);
      }

      const db = f.ledger.sessionProducerBinding().database;

      const laterJournalRow = required(
        db
          .query<{ revision: number; payload: string; digest: string }, [string, string]>(
            'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=1',
          )
          .get(f.workspace, overlap.identity.work_id),
        'Later writer original Journal witness',
      );

      const invalidDigest = '0'.repeat(64);
      expect(laterJournalRow.digest).not.toBe(invalidDigest);

      const updateLaterDigest = db.query(
        'UPDATE agent_host_mastra_session_ledger SET digest=? WHERE workspace_id=? AND work_id=? AND attempt=1 AND revision=? AND payload=? AND digest=?',
      );

      let witnessFailure: { error: unknown } | undefined;
      let witnessChanged = false;

      try {
        witnessChanged =
          updateLaterDigest.run(
            invalidDigest,
            f.workspace,
            overlap.identity.work_id,
            laterJournalRow.revision,
            laterJournalRow.payload,
            laterJournalRow.digest,
          ).changes === 1;
        expect(witnessChanged).toBe(true);
        const hostRows = db.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all();

        const journalRows = db
          .query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt')
          .all();

        expect(() => f.store.captureRetiredSourceObservation(request)).toThrow(
          'later Source grant lacks its exact terminal Host and Journal evidence',
        );
        expect(db.inTransaction).toBe(false);
        expect(db.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all()).toEqual(hostRows);
        expect(
          db.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt').all(),
        ).toEqual(journalRows);
        expect(f.ddl()).toEqual(ddlBefore);
      } catch (error) {
        witnessFailure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              if (witnessChanged)
                expect(
                  updateLaterDigest.run(
                    laterJournalRow.digest,
                    f.workspace,
                    overlap.identity.work_id,
                    laterJournalRow.revision,
                    laterJournalRow.payload,
                    invalidDigest,
                  ).changes,
                ).toBe(1);
            },
          ],
          witnessFailure,
        );
      }

      expect(f.inspect()).toEqual(releasedBefore);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);

      const ledgerRow = required(
        db
          .query<{ revision: number; payload: string; digest: string }, [string]>(
            "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
          )
          .get(f.workspace),
        'Retired capture original Ledger row',
      );

      const retiredClaimIndex = released.ledger.claims.findIndex(
        (entry) => entry.claim_id === fresh.operation.retirementClaimId,
      );

      const laterClaimIndex = released.ledger.claims.findIndex((entry) => entry.claim_id === claim.claim_id);
      expect(retiredClaimIndex).toBeGreaterThanOrEqual(0);
      expect(laterClaimIndex).toBeGreaterThan(retiredClaimIndex);

      const reorderedLedger = {
        ...released.ledger,
        claims: [claim, ...released.ledger.claims.filter((entry) => entry.claim_id !== claim.claim_id)],
      };

      const reorderedPayload = coordinationLedgerJson(reorderedLedger);
      const reorderedDigest = coordinationLedgerDigest(reorderedLedger);

      const updateLedger = db.query(
        "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND payload=? AND digest=?",
      );

      expect(
        updateLedger.run(
          reorderedPayload,
          reorderedDigest,
          f.workspace,
          ledgerRow.revision,
          ledgerRow.payload,
          ledgerRow.digest,
        ).changes,
      ).toBe(1);
      let reorderFailure: { error: unknown } | undefined;

      try {
        const reordered = completeHost(f.store.readHostStateSnapshot(f.identity));
        const reorderedWorkspace = f.inspect();
        expect(reordered.work).toEqual(released.work);
        expect(reordered.ledger).toEqual(reorderedLedger);
        expect(reordered.ledger.operations).toEqual(released.ledger.operations);
        expect(() =>
          f.store.captureRetiredSourceObservation({
            ...request,
            expectedLedger: reordered.ledgerVersion,
            terminalEvidence: { ...terminalEvidence, later_grants: [{ ...grant, actor_id: 'foreign-actor' }] },
          }),
        ).toThrow('later Source grant lacks its exact terminal Host and Journal evidence');
        expect(f.inspect()).toEqual(reorderedWorkspace);
        expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);
        expect(f.ddl()).toEqual(ddlBefore);
        expect(
          db
            .query(
              "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
            )
            .get(f.workspace),
        ).toEqual({ ...ledgerRow, payload: reorderedPayload, digest: reorderedDigest });
      } catch (error) {
        reorderFailure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              expect(
                updateLedger.run(
                  ledgerRow.payload,
                  ledgerRow.digest,
                  f.workspace,
                  ledgerRow.revision,
                  reorderedPayload,
                  reorderedDigest,
                ).changes,
              ).toBe(1);
            },
          ],
          reorderFailure,
        );
      }

      expect(f.inspect()).toEqual(releasedBefore);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);

      const captured = f.store.captureRetiredSourceObservation(request),
        after = completeHost(captured.snapshot),
        capturedJournal = currentJournal(f.ledger, 'stopped', 1);

      expect(after.work.execution.status).toBe('suspended');
      expect(after.work.lease).toBeNull();
      expect(after.ledger.tickets).toEqual(released.ledger.tickets);
      expect(after.ledger.claims).toEqual(released.ledger.claims);
      expect(
        after.work.execution.assignment_attempts.find(
          (entry) => entry.attempt_id === originalObservation.host_attempt_id,
        ),
      ).toMatchObject({ status: 'completed', result: fresh.operation.observation });
      expect(at(capturedJournal.state.items, 0, 'Captured original retired issue').observation).toEqual(
        fresh.operation.observation,
      );
      expect(capturedJournal.state.source_scope).toEqual(f.source);
      expect(f.store.captureRetiredSourceObservation(request)).toEqual(captured);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(capturedJournal);
      expect(f.store.readHostStateSnapshot(peer.identity).work).toEqual(peerBefore.work);
      expect(currentJournal(f.ledger, peer.identity.work_id, 1)).toEqual(peerJournal);
      expect(readFileSync(path.join(f.root, 'disjoint.ts'), 'utf8')).toBe('Synthetic disjoint source');
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'retired Source capture accounts command patches, exact exclusions and unresolved outcomes',
  async () => {
    const f = await fixture();

    try {
      const originalReceipt = workflowReservation(f.reservation).receipt;
      const originalJournal = currentJournal(f.ledger, 'stopped', 1);
      const uncertain = f.store.markWorkflowAttemptUncertain(originalReceipt);
      expect(uncertain.attempt).toEqual({
        ...originalReceipt.attempt,
        status: 'uncertain',
        result: null,
        result_digest: null,
      });
      const prepared = completeHost(f.store.readHostStateSnapshot(f.identity));
      expect(prepared.work.execution.assignment_attempts).toEqual([uncertain.attempt]);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(originalJournal);
      const request = f.retirementRequest();
      expect(request.expectedWork).toEqual(prepared.workVersion);
      expect(request.authorization.receipt).toEqual(originalReceipt);
      expect(required(request.authorization.approval, 'Original uncertain writer approval').status).toBe(
        'commit_unknown',
      );
      const retirement = f.retireOwner(request);
      expect(retirement.attempt_receipt.attempt).toEqual(uncertain.attempt);
      expect(retirement.attempt_receipt.workVersion).toEqual(completeHost(retirement.snapshot).workVersion);
      const retired = f.inspect();
      expect(f.retireOwner(request)).toEqual(retirement);
      expect(f.inspect()).toEqual(retired);
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(originalJournal);

      const c = f.retiredCaptureInput(retirement),
        before = f.inspect(),
        artifactPath = path.join(f.root, c.operation.nativeTurnEvidenceRef),
        retainedArtifactValue: unknown = JSON.parse(readFileSync(artifactPath, 'utf8')),
        requestRef = '.agent/work/stopped/retired-command-capture.json',
        args = [
          '--capture-retired-source',
          'true',
          '--project-root',
          f.root,
          '--native-session-handle',
          f.input.nativeSessionHandle,
          '--request',
          requestRef,
        ];

      const event = {
        type: 'commandExecution',
        id: 'synthetic-command-patch',
        status: 'failed',
        exitCode: 1,
        command: "git apply '.tmp/original.patch'",
        output: { text: '', truncated: false },
      };

      if (!isRetiredTurnArtifact(retainedArtifactValue)) throw new Error('Retained native turn artifact is invalid.');
      const artifact = { schema: 'RetiredSourceTurnRead/v1', data: retainedArtifactValue.data };
      at(artifact.data.turns, 0, 'Retired source turn').items.push(event);
      writeJson(f.root, c.operation.nativeTurnEvidenceRef, artifact);
      writeJson(f.root, requestRef, { workspace_id: f.workspace, ...c.operation });
      await expectRejection(publicRun(args), 'patch outcome is unresolved');
      expect(f.inspect()).toEqual(before);
      mkdirSync(path.join(f.root, '.tmp'), { recursive: true });
      writeFileSync(
        path.join(f.root, '.tmp/original.patch'),
        'diff --git a/AGENT.sidecar.md b/AGENT.sidecar.md\n--- a/AGENT.sidecar.md\n+++ b/AGENT.sidecar.md\n@@ -1 +1 @@\n-old\n+new\n' +
          'diff --git a/outside-source.txt b/outside-source.txt\n--- a/outside-source.txt\n+++ b/outside-source.txt\n@@ -1 +1 @@\n-old\n+new\n',
      );
      event.status = 'completed';
      event.exitCode = 0;
      event.command =
        "git apply --check '.tmp/not-retained.patch'; git apply --exclude='outside-source.txt' '.tmp/original.patch'";

      const standalone = {
        type: 'commandExecution',
        id: 'synthetic-unscoped-write',
        status: 'completed',
        exitCode: 0,
        command: "Path('packages/agent/src/outside.ts').write_text('unexpected')",
        output: { text: '', truncated: false },
      };

      at(artifact.data.turns, 0, 'Retired source turn').items.push(standalone);

      for (const command of [
        standalone.command,
        "with Path('docs/outside.md').open('a') as f: f.write('unexpected')",
      ]) {
        standalone.command = command;
        writeJson(f.root, c.operation.nativeTurnEvidenceRef, artifact);
        await expectRejection(publicRun(args), 'outside the original scope');
        expect(f.inspect()).toEqual(before);
      }

      at(artifact.data.turns, 0, 'Retired source turn').items.pop();
      writeJson(f.root, c.operation.nativeTurnEvidenceRef, artifact);
      assertMalformedSiblingRefusals(
        f,
        c.operation.actionId,
        (expectedJournal, fault) => {
          const request = {
            ...c.operation,
            expectedJournal,
            verifyCurrent: c.verifyCurrent,
          };

          if (fault) Object.assign(request, { fault });

          return f.store.captureRetiredSourceObservation(request);
        },
        'retired-source pending issue, protected reservation or scope differs',
        'retired',
      );
      expect(await publicRun(args)).toMatchObject({
        status: 'captured_original_partial_source_failure',
        rights_granted: false,
      });
      expect(
        at(currentJournal(f.ledger, 'stopped', 1).state.items, 0, 'Captured retired journal item').observation
          ?.changed_paths,
      ).toEqual(['AGENT.sidecar.md']);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.execution.status).toBe('suspended');
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'direct stopped Source capture succeeds without synthesis proposal fields',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false }),
        beforeJournal = currentJournal(f.ledger, 'stopped', 1);

      expect(Object.hasOwn(c.operation, 'nextWork')).toBe(false);
      expect(Object.hasOwn(c.operation, 'nextLedger')).toBe(false);

      const settled = completeHost(
          f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent }),
        ),
        afterJournal = currentJournal(f.ledger, 'stopped', 1),
        expectedJournal = {
          ...beforeJournal.state,
          items: beforeJournal.state.items.map((item, index) =>
            index === 0 ? { ...item, observation: c.operation.observation } : item,
          ),
        };

      expect(settled.work.lease).toBeNull();
      expect(settled.work.execution.status).toBe('suspended');
      expect(at(settled.work.execution.assignment_attempts, 0, 'Settled attempt')).toMatchObject({
        status: 'completed',
        result: { status: 'reported_failed', changed_paths: ['AGENT.sidecar.md'] },
      });
      expect(
        settled.ledger.tickets.find(
          (entry) => entry.ticket_id === workflowReservation(f.reservation).receipt.attempt.lease.ticket_id,
        )?.status,
      ).toBe('released');
      expect(afterJournal.state).toEqual(expectedJournal);
      expect(afterJournal.state.source_scope).toEqual(f.source);
      expect(f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toEqual(
        settled,
      );
      expect(currentJournal(f.ledger, 'stopped', 1).state).toEqual(afterJournal.state);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test('public stopped capture preserves failure, rolls back all fields and DDL, then retries without new rights', async () => {
  const f = await fixture();

  try {
    const c = f.captureInput(),
      before = f.inspect(),
      ddl = f.ddl();

    expect(() =>
      f.store.captureStoppedSourceObservation({
        ...c.operation,
        verifyCurrent: c.verifyCurrent,
        fault() {
          throw Error('synthetic post-settlement fault');
        },
      }),
    ).toThrow('synthetic post-settlement fault');
    expect(f.inspect()).toEqual(before);
    expect(f.ddl()).toEqual(ddl);
    assertMalformedSiblingRefusals(
      f,
      required(c.operation.observation, 'Stopped-source observation').action_id,
      (expectedJournal, fault) => {
        const request = {
          ...c.operation,
          expectedJournal,
          verifyCurrent: c.verifyCurrent,
        };

        if (fault) Object.assign(request, { fault });

        return f.store.captureStoppedSourceObservation(request);
      },
      'other issued outcome remains pending',
      'stopped',
    );
    expect(c.cli('inspect').status).toBe('inspect_current');
    expect(c.cli('plan').status).toBe('planned');
    const result = c.cli('apply');
    expect(result).toMatchObject({
      status: 'captured_partial_source_released',
      rights_granted: false,
      canonical_acceptance: false,
    });

    const settled = completeHost(f.store.readHostStateSnapshot(f.identity)),
      journal = currentJournal(f.ledger, 'stopped', 1);

    expect(settled.work.lease).toBeNull();
    expect(settled.work.execution.status).toBe('suspended');
    expect(settled.work.lifecycle.phase).toBe(at(before.work, 0, 'Before Host work').state.lifecycle.phase);
    expect(at(settled.work.execution.assignment_attempts, 0, 'Settled attempt').result).toEqual(
      c.operation.observation,
    );
    expect(at(journal.state.items, 0, 'Captured journal item').observation).toEqual(c.operation.observation);
    expect(journal.state.source_scope).toEqual(f.source);
    expect(c.cli('resume').work_version).toEqual(result.work_version);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(settled);

    const changed = {
      ...c.operation,
      observation: {
        ...required(c.operation.observation, 'Stopped-source observation'),
        tool_call_ref: 'local:synthetic-changed',
      },
    };

    expect(() => f.store.captureStoppedSourceObservation({ ...changed, verifyCurrent: c.verifyCurrent })).toThrow(
      'retry differs',
    );

    const next = {
      ...settled.work,
      revision: settled.work.revision + 1,
      lifecycle: {
        ...settled.work.lifecycle,
        revision: settled.work.lifecycle.revision + 1,
        next_action: 'Synthetic later dependent write',
      },
    };

    f.store.compareAndSwapHostState({
      expectedWork: settled.workVersion,
      expectedLedger: settled.ledgerVersion,
      nextWork: next,
      nextLedger: { ...settled.ledger, revision: settled.ledger.revision + 1 },
    });
    expect(() => f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toThrow(
      'dependent work write',
    );
  } finally {
    await f.close();
  }
}, 60000);

test(
  'strict stopped capture releases its own rights after separately evidenced readonly drift',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md', 'later-external.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, drift: true });
      expect(c.operation.candidateSnapshot.schema).toBe('StoppedSourceDriftCandidate/v1');
      const candidate = c.operation.candidateSnapshot;

      if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw new Error('Strict drift fixture missing.');
      expect(candidate.external_changes).toHaveLength(2);
      expect(candidate.external_changes[1]?.terminal.presence).toBe('absent');
      expect(candidate.external_changes[1]?.current.presence).toBe('present');

      const before = f.inspect(),
        beforeDdl = f.ddl();

      expect(() =>
        f.store.captureStoppedSourceObservation({
          ...c.operation,
          verifyCurrent: c.verifyCurrent,
          fault: () => {
            throw new Error('Synthetic capture rollback');
          },
        }),
      ).toThrow('Synthetic capture rollback');
      expect(f.inspect()).toEqual(before);
      expect(f.ddl()).toEqual(beforeDdl);
      const result = f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      expect(f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toEqual(
        result,
      );

      const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journal = currentJournal(f.ledger, 'stopped', 1);

      expect(result.workVersion).toEqual(host.workVersion);
      expect(host.work.lease).toBeNull();
      expect(host.work.execution.status).toBe('suspended');
      expect(at(host.work.execution.assignment_attempts, 0, 'Captured partial attempt').result).toEqual(
        c.operation.observation,
      );
      expect(at(journal.state.items, 0, 'Captured partial item').observation).toEqual(c.operation.observation);
      expect(journal.state.source_scope).toEqual(f.source);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'strict stopped capture refuses a post-I/O owned overwrite with an unchanged changed-path set',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, drift: true }),
        before = f.inspect(),
        beforeDdl = f.ddl(),
        candidate = c.operation.candidateSnapshot;

      if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw new Error('Strict drift fixture missing.');
      const later = Buffer.from('Post-I/O overwrite of the already observed owned output');
      writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), later);
      c.operation.candidateSnapshot = {
        ...candidate,
        entries: candidate.entries.map((entry) =>
          entry.path === 'AGENT.sidecar.md'
            ? {
                path: entry.path,
                presence: 'present' as const,
                sha256: createHash('sha256').update(later).digest('hex'),
                size: later.length,
              }
            : entry,
        ),
      };
      expect(() => f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toThrow(
        'stopped-source owned or external changes differ',
      );
      expect(f.inspect()).toEqual(before);
      expect(f.ddl()).toEqual(beforeDdl);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'strict stopped capture rejects incomplete terminal and foreign external proofs atomically',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md', 'later-external.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, drift: true }),
        candidate = c.operation.candidateSnapshot,
        before = f.inspect(),
        beforeDdl = f.ddl();

      if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw new Error('Strict drift fixture missing.');

      const terminal = candidate.terminal_inventory,
        first = required(terminal.entries[0], 'First terminal entry'),
        event = required(candidate.external_changes[0], 'First external event'),
        actor = required(terminal.actors[0], 'Original actor');

      const variants: (typeof candidate)[] = [
        { ...candidate, terminal_inventory: { ...terminal, entries: terminal.entries.slice(1) } },
        { ...candidate, terminal_inventory: { ...terminal, entries: terminal.entries.map(() => first) } },
        {
          ...candidate,
          terminal_inventory: {
            ...terminal,
            entries: terminal.entries.map((entry, index) =>
              index === 0 ? { ...entry, path: 'outside-original-scope.md' } : entry,
            ),
          },
        },
        {
          ...candidate,
          terminal_inventory: {
            ...terminal,
            entries: terminal.entries.map((entry) =>
              entry.path === 'AGENT.sidecar.md' && entry.presence === 'present'
                ? { ...entry, sha256: '0'.repeat(64) }
                : entry,
            ),
          },
        },
        {
          ...candidate,
          terminal_inventory: {
            ...terminal,
            entries: terminal.entries.map((entry) =>
              entry.path === 'AGENT.sidecar.md'
                ? { path: entry.path, presence: 'absent', sha256: null, size: null }
                : entry,
            ),
          },
        },
        {
          ...candidate,
          terminal_inventory: {
            ...terminal,
            entries: terminal.entries.map((entry) => (entry.path === event.path ? event.current : entry)),
          },
        },
        {
          ...candidate,
          terminal_inventory: { ...terminal, actors: [{ ...actor, actor_id: 'foreign-original-actor' }] },
        },
        { ...candidate, terminal_inventory: { ...terminal, actors: [{ ...actor, changed_paths: [] }] } },
        {
          ...candidate,
          terminal_inventory: {
            ...terminal,
            actors: [{ ...actor, changed_paths: [...actor.changed_paths, ...actor.changed_paths] }],
          },
        },
        { ...candidate, external_changes: candidate.external_changes.slice(1) },
        { ...candidate, external_changes: candidate.external_changes.map(() => event) },
        ...[
          { ...event, actor_id: actor.actor_id },
          { ...event, observed_at: candidate.source_io_ended_at },
          { ...event, observed_at: new Date(Date.parse(candidate.source_io_ended_at) - 1).toISOString() },
          { ...event, before: event.current },
          { ...event, terminal: event.current },
          { ...event, current: event.before },
        ].map((changed) => ({
          ...candidate,
          external_changes: candidate.external_changes.map((entry, index) => (index === 0 ? changed : entry)),
        })),
      ];

      for (const changed of variants) {
        expect(() =>
          f.store.captureStoppedSourceObservation({
            ...c.operation,
            candidateSnapshot: changed,
            verifyCurrent: c.verifyCurrent,
          }),
        ).toThrow();
        expect(f.inspect()).toEqual(before);
        expect(f.ddl()).toEqual(beforeDdl);
      }

      for (const foreign of [
        {
          ...c.operation,
          expectedWork: { ...c.operation.expectedWork, revision: c.operation.expectedWork.revision + 1 },
        },
        { ...c.operation, nativeSessionHandle: 'foreign-owner' },
        {
          ...c.operation,
          observation: { ...required(c.operation.observation, 'Observation'), issue_id: 'foreign-issue' },
        },
        {
          ...c.operation,
          observation: { ...required(c.operation.observation, 'Observation'), status: 'reported_complete' as const },
        },
      ]) {
        expect(() => f.store.captureStoppedSourceObservation({ ...foreign, verifyCurrent: c.verifyCurrent })).toThrow();
        expect(f.inspect()).toEqual(before);
        expect(f.ddl()).toEqual(beforeDdl);
      }

      expect(
        f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent }).work?.lease,
      ).toBeNull();
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'stopped capture settles a recorded failure and keeps its journal version on retry',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true }),
        recorded = currentJournal(f.ledger, 'stopped', 1),
        before = f.inspect(),
        beforeDdl = f.ddl(),
        observation = required(c.operation.observation, 'Recorded Source failure'),
        candidate = c.operation.candidateSnapshot;

      if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw Error('Complete terminal inventory required.');
      expect(at(recorded.state.items, 0, 'Recorded Source item').observation).toEqual(observation);
      expect(observation.evidence_refs).not.toContain(c.operation.terminalEvidence.observation_ref);

      for (const [rejected, reason] of [
        [
          { ...c.operation, observation: { ...observation, tool_call_ref: 'local:changed-report' } },
          'stopped-source recorded failure requires the exact observation',
        ],
        [
          {
            ...c.operation,
            candidateSnapshot: { schema: 'StoppedSourceCandidatePresence/v1', entries: candidate.entries },
          },
          'stopped-source recorded failure requires the exact observation',
        ],
        [
          {
            ...c.operation,
            candidateSnapshot: {
              ...candidate,
              terminal_inventory: {
                ...candidate.terminal_inventory,
                entries: candidate.terminal_inventory.entries.slice(1),
              },
            },
          },
          'stopped-source owned or external changes differ',
        ],
      ] as const) {
        expect(() => f.store.captureStoppedSourceObservation({ ...rejected, verifyCurrent: c.verifyCurrent })).toThrow(
          reason,
        );
        expect(f.inspect()).toEqual(before);
        expect(f.ddl()).toEqual(beforeDdl);
      }

      expect(() =>
        f.store.captureStoppedSourceObservation({
          ...c.operation,
          verifyCurrent: c.verifyCurrent,
          fault() {
            throw Error('synthetic recorded capture rollback');
          },
        }),
      ).toThrow('synthetic recorded capture rollback');
      expect(f.inspect()).toEqual(before);
      expect(f.ddl()).toEqual(beforeDdl);

      const plan = await publicRun([
        '--capture-stopped-source',
        'true',
        '--mode',
        'plan',
        '--project-root',
        f.root,
        '--request',
        c.requestRef,
      ]);

      expect(plan).toMatchObject({
        status: 'planned',
        request_digest: canonicalJsonDigest(c.operation),
      });

      const settled = completeHost(
        f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent }),
      );

      expect(settled.work.lease).toBeNull();
      expect(settled.work.execution.status).toBe('suspended');
      expect(at(settled.work.execution.assignment_attempts, 0, 'Settled attempt')).toMatchObject({
        status: 'completed',
        result: observation,
      });
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(recorded);
      expect(f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toEqual(
        settled,
      );
      expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(recorded);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'strict stopped capture preserves byte-v1 and presence-v2 compatibility',
  async () => {
    for (const presence of [false, true]) {
      const f = await fixture();

      try {
        const c = f.captureInput({ containedReviews: false });

        if (presence)
          c.operation.candidateSnapshot = {
            schema: 'StoppedSourceCandidatePresence/v1',
            entries: c.operation.candidateSnapshot.entries.map((entry) => ({
              path: entry.path,
              presence: 'present',
              sha256: required(entry.sha256, 'Legacy digest'),
              size: required(entry.size, 'Legacy size'),
            })),
          };
        expect(
          f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent }).work?.lease,
        ).toBeNull();
        expect(currentJournal(f.ledger, 'stopped', 1).state.source_scope).toEqual(f.source);
      } finally {
        await f.close();
      }
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'strict stopped capture public Source entrypoint verifies terminal evidence before inspect and plan',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md', 'later-external.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, drift: true }),
        before = f.inspect(),
        beforeDdl = f.ddl(),
        candidate = c.operation.candidateSnapshot;

      if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw new Error('Strict drift fixture missing.');
      const actor = required(candidate.terminal_inventory.actors[0], 'Original actor');
      c.operation.candidateSnapshot = {
        ...candidate,
        terminal_inventory: {
          ...candidate.terminal_inventory,
          actors: [...candidate.terminal_inventory.actors, { ...actor, actor_id: 'synthetic-coauthor' }],
        },
      };
      const terminalPath = path.join(f.root, c.operation.terminalEvidence.observation_ref);
      const terminal: unknown = JSON.parse(readFileSync(terminalPath, 'utf8'));

      if (!isRecord(terminal)) throw new Error('Terminal fixture record missing.');
      terminal.terminal_inventory = c.operation.candidateSnapshot.terminal_inventory;
      writeJson(f.root, c.operation.terminalEvidence.observation_ref, terminal);
      writeJson(f.root, c.requestRef, { workspace_id: f.workspace, ...c.operation });

      const invoke = (mode: string) =>
        run(['--capture-stopped-source', 'true', '--mode', mode, '--project-root', f.root, '--request', c.requestRef]);

      for (const native_status of ['active', 'unknown']) {
        writeJson(f.root, c.operation.terminalEvidence.observation_ref, { ...terminal, native_status });
        await expectRejection(invoke('inspect'), 'Actual stopped SOURCE turn provenance incomplete');
        expect(f.inspect()).toEqual(before);
        expect(f.ddl()).toEqual(beforeDdl);
      }

      writeJson(f.root, c.operation.terminalEvidence.observation_ref, terminal);
      expect(await invoke('inspect')).toMatchObject({ status: 'inspect_current' });
      expect(await invoke('plan')).toMatchObject({ status: 'planned' });
      expect(f.inspect()).toEqual(before);
      expect(f.ddl()).toEqual(beforeDdl);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'strict stopped capture refuses disguised out-of-scope writer drift without effects',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, drift: true }),
        before = f.inspect(),
        beforeDdl = f.ddl(),
        candidate = c.operation.candidateSnapshot;

      if (candidate.schema !== 'StoppedSourceDriftCandidate/v1') throw new Error('Strict drift fixture missing.');

      const actor = candidate.terminal_inventory.actors[0],
        observation = c.operation.observation;

      if (!actor || !observation) throw new Error('Strict drift fixture actor or observation missing.');
      c.operation.candidateSnapshot = {
        ...candidate,
        terminal_inventory: {
          ...candidate.terminal_inventory,
          actors: candidate.terminal_inventory.actors.map((entry, index) =>
            index === 0 ? { ...entry, changed_paths: [...entry.changed_paths, 'AGENTS.md'] } : entry,
          ),
        },
      };
      c.operation.observation = {
        ...observation,
        changed_paths: [...required(observation.changed_paths, 'Stopped-source changed paths'), 'AGENTS.md'],
      };
      expect(() => f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toThrow(
        'stopped-source owned or external changes differ',
      );
      expect(f.inspect()).toEqual(before);
      expect(f.ddl()).toEqual(beforeDdl);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test('stopped capture keeps the persisted candidate snapshot bound to the owned request after verification', async () => {
  const f = await fixture();

  try {
    const c = f.captureInput(),
      ownedCandidate = structuredClone(c.operation.candidateSnapshot);

    const observation = c.operation.observation;

    if (!observation) throw new Error('Stopped capture fixture observation is absent.');
    let verified = false;

    const result = f.store.captureStoppedSourceObservation({
      ...c.operation,
      verifyCurrent: () => {
        c.verifyCurrent();
        verified = true;
        const current = c.operation.candidateSnapshot;

        if (current.schema !== 'UnverifiedSourceSnapshot/v1') throw new Error('Expected legacy byte-v1 candidate.');
        c.operation.candidateSnapshot = {
          ...current,
          entries: current.entries.map((entry, index) => (index === 0 ? { ...entry, sha256: 'a'.repeat(64) } : entry)),
        };
      },
    });

    expect(verified).toBe(true);
    expect(result.work?.execution.status).toBe('suspended');

    const db = openHostStateDatabase(f.root, sessionHandoffDatabaseRelativePath(f.config), f.workspace);

    try {
      const row = db
        .query<{ payload: string }, [string, string, number, string]>(
          'SELECT payload FROM agent_host_stopped_source_capture WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
        )
        .get(f.workspace, c.operation.identity.work_id, c.operation.attempt, observation.action_id);

      expect(row).not.toBeNull();
      const receipt: unknown = JSON.parse(row!.payload);

      if (!isRecord(receipt) || !isRecord(receipt.request)) throw new Error('Capture receipt request is not a record.');
      expect(receipt.request.candidateSnapshot).toEqual(ownedCandidate);
      expect(receipt.candidate_snapshot).toEqual(ownedCandidate);

      const repeated = f.store.captureStoppedSourceObservation({
        ...c.operation,
        candidateSnapshot: ownedCandidate,
        verifyCurrent: c.verifyCurrent,
      });

      expect(repeated.workVersion).toEqual(result.workVersion);
      expect(repeated.work).toEqual(result.work);
    } finally {
      closeWorkspaceDatabaseWithAdmission(db);
    }
  } finally {
    await f.close();
  }
}, 60000);

test('foreign identities and stale capture versions cannot settle protected stopped Source', async () => {
  const f = await fixture();

  try {
    const c = f.captureInput(),
      before = f.inspect();

    for (const change of [
      { identity: { ...f.identity, work_id: 'synthetic-foreign' } },
      { attempt: 2 },
      { nativeSessionHandle: 'synthetic-foreign-owner' },
      { expectedWork: { ...c.operation.expectedWork, revision: c.operation.expectedWork.revision + 1 } },
      { expectedJournal: { ...c.operation.expectedJournal, revision: c.operation.expectedJournal.revision + 1 } },
      { terminalEvidence: { ...c.operation.terminalEvidence, native_actor: 'synthetic-foreign-actor' } },
    ])
      expect(() =>
        f.store.captureStoppedSourceObservation({ ...c.operation, ...change, verifyCurrent: c.verifyCurrent }),
      ).toThrow();
    expect(f.inspect()).toEqual(before);
  } finally {
    await f.close();
  }
}, 60000);

test('another started or unknown Host effect blocks capture without fabricating task success', async () => {
  const f = await fixture();

  try {
    const c = f.captureInput(),
      host = completeHost(f.store.readHostStateSnapshot(f.identity)),
      activeLease = required(host.work.lease, 'Active stopped-source writer lease'),
      receipt = f.store.claimWorkflowAttempt({
        identity: f.identity,
        expectedWork: host.workVersion,
        expectedLedger: host.ledgerVersion,
        stageId: 'validate_focused',
        assignmentIndex: 0,
        requestDigest: canonicalJsonDigest({ synthetic: 'other-pending-effect' }),
        lease: activeLease,
      });

    for (const unknown of [false, true]) {
      if (unknown) f.store.markWorkflowAttemptUncertain(receipt);

      const current = completeHost(f.store.readHostStateSnapshot(f.identity)),
        before = f.inspect();

      expect(() =>
        f.store.captureStoppedSourceObservation({
          ...c.operation,
          expectedWork: current.workVersion,
          expectedLedger: current.ledgerVersion,
          verifyCurrent: c.verifyCurrent,
        }),
      ).toThrow('another Host effect');
      expect(f.inspect()).toEqual(before);
    }
  } finally {
    await f.close();
  }
}, 60000);

test('completed configured readonly egress can release with a fully inert unissued develop wave', async () => {
  const f = await fixture({ writer: false });

  try {
    const host = completeHost(f.store.readHostStateSnapshot(f.identity));
    const journal = currentJournal(f.ledger, 'stopped', 1);
    const taskWorkflow = required(f.config.workflows.task_execution, 'Configured task execution workflow');

    const stage = taskWorkflow.stages.find(
      (entry) =>
        entry.id ===
        at(at(journal.state.completed, 0, 'Completed readonly wave').items, 0, 'Completed readonly item').request
          .stage_id,
    );

    if (!stage) throw new Error('Completed readonly stage is missing from the configured workflow.');
    const assignment = at(stage.assignments, 0, 'Readonly assignment');
    const profile = f.config.agents.profiles[assignment.profile];

    if (!profile) throw new Error('Configured readonly agent profile is missing.');
    expect(profile.mutation_scope).toBe('none');
    expect(profile.egress_policy).toBe('official_docs');
    expect(
      journal.state.items.every(
        (item) =>
          item.issue_id === null &&
          item.observation === null &&
          !item.host_reservation &&
          !item.research_activation &&
          !item.research_normalization,
      ),
    ).toBe(true);

    const request = {
        schema: 'CompletedReadonlyReleaseRequest/v1',
        workspace_id: f.workspace,
        identity: f.identity,
        attempt: 1,
        expectedWork: host.workVersion,
        expectedLedger: host.ledgerVersion,
        expectedJournal: journal.version,
        nativeSessionHandle: f.input.nativeSessionHandle,
        userRequestPointer: 'synthetic-owner:release-readonly',
        requestIntent: 'linked_correction',
      },
      requestRef = '.agent/work/stopped/readonly-request.json';

    writeJson(f.root, requestRef, request);

    const cli = (mode: 'inspect' | 'plan' | 'apply') =>
      copiedRun([
        '--release-completed-readonly',
        'true',
        '--mode',
        mode,
        '--project-root',
        f.root,
        '--request',
        requestRef,
      ]);

    expect(cli('inspect').status).toBe('readonly_release_inspected');
    expect(cli('plan').status).toBe('readonly_release_planned');
    expect(cli('apply')).toMatchObject({
      status: 'completed_readonly_owner_released',
      rights_granted: false,
      canonical_acceptance: false,
      runtime_acceptance: false,
    });
    expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.execution.assignment_attempts).toEqual([]);
    expect(currentJournal(f.ledger, 'stopped', 1).state).toEqual(journal.state);
  } finally {
    await f.close();
  }
}, 60000);

test('completed readonly release tolerates package and declared-source drift while releasing only the old owner', async () => {
  mkdirSync(path.join(bundle, '.tmp'), { recursive: true });

  const f = await fixture({ writer: false }),
    packageFixtureRoot = mkdtempSync(path.join(bundle, '.tmp', 'readonly-release-drift-')),
    packageRoot = path.join(packageFixtureRoot, 'vida-agent');

  try {
    mkdirSync(packageRoot);
    const excluded = ['node_modules', '.tmp', '.agent', 'coverage', '.pack-inspect'];

    for (const entry of readdirSync(bundle)) {
      if (!excluded.includes(entry))
        cpSync(path.join(bundle, entry), path.join(packageRoot, entry), { recursive: true });
    }

    const clonedRuntimeValue: unknown = await import(
      pathToFileURL(path.join(packageRoot, 'src/config/runtime-config.ts')).href
    );

    const clonedSnapshotsValue: unknown = await import(
      pathToFileURL(path.join(packageRoot, 'src/orchestration/scoped-source-snapshot.ts')).href
    );

    const clonedRunValue: unknown = await import(pathToFileURL(path.join(packageRoot, 'bin/run.ts')).href);

    if (!isConfigModule(clonedRuntimeValue)) throw new Error('Copied runtime module has no typed package accessor.');

    if (!isSnapshotModule(clonedSnapshotsValue)) throw new Error('Copied snapshot module has no source snapshotter.');

    if (!isRunModule(clonedRunValue)) throw new Error('Copied public run module has no run entrypoint.');
    const host = completeHost(f.store.readHostStateSnapshot(f.identity));
    const journal = currentJournal(f.ledger, 'stopped', 1);
    const runtimeCodePaths = readAdmittedSessionIntake(f.root, f.store, f.identity).runtime_code_paths;
    const sourceScope = required(journal.state.source_scope, 'Captured readonly source scope');
    const scopedPaths = sourceScope.entries.map((entry) => entry.path);

    const beforePackage = clonedSnapshotsValue.snapshotRuntimePackageSources(
      clonedRuntimeValue.runtimePackageAccess(),
      f.config.runtime.bundle,
      runtimeCodePaths,
    );

    const beforeProject = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), scopedPaths);
    expect(beforePackage.digest).toBe(host.work.binding.runtime_code_digest);
    expect(beforeProject.digest).toBe(sourceScope.digest);

    writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'Synthetic changed scoped source');
    writeFileSync(
      path.join(packageRoot, 'bin/run.ts'),
      Buffer.concat([
        readFileSync(path.join(packageRoot, 'bin/run.ts')),
        Buffer.from('\n// synthetic package drift\n'),
      ]),
    );

    const afterPackage = clonedSnapshotsValue.snapshotRuntimePackageSources(
        clonedRuntimeValue.runtimePackageAccess(),
        f.config.runtime.bundle,
        runtimeCodePaths,
      ),
      afterProject = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), scopedPaths);

    expect(afterPackage.digest).not.toBe(beforePackage.digest);
    expect(afterProject.digest).not.toBe(beforeProject.digest);

    const request = {
        schema: 'CompletedReadonlyReleaseRequest/v1',
        workspace_id: f.workspace,
        identity: f.identity,
        attempt: 1,
        expectedWork: host.workVersion,
        expectedLedger: host.ledgerVersion,
        expectedJournal: journal.version,
        nativeSessionHandle: f.input.nativeSessionHandle,
        userRequestPointer: 'synthetic-owner:release-readonly-after-drift',
        requestIntent: 'linked_correction',
      },
      requestRef = '.agent/work/stopped/readonly-request.json';

    writeJson(f.root, requestRef, request);

    const cli = (mode: 'inspect' | 'plan' | 'apply') =>
      publicRun(
        ['--release-completed-readonly', 'true', '--mode', mode, '--project-root', f.root, '--request', requestRef],
        clonedRunValue.run,
      );

    expect((await cli('inspect')).status).toBe('readonly_release_inspected');
    expect((await cli('plan')).status).toBe('readonly_release_planned');
    expect(await cli('apply')).toMatchObject({
      status: 'completed_readonly_owner_released',
      rights_granted: false,
      canonical_acceptance: false,
      runtime_acceptance: false,
    });
    expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.execution.assignment_attempts).toEqual([]);
    expect(currentJournal(f.ledger, 'stopped', 1).state).toEqual(journal.state);
  } finally {
    await f.close();
    await rm(packageFixtureRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
  }
}, 60000);

test('completed readonly release rejects absent and null engine completion evidence', async () => {
  for (const tamper of ['missing', 'null']) {
    const f = await fixture({ writer: false });

    try {
      const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journal = currentJournal(f.ledger, 'stopped', 1),
        request = {
          schema: 'CompletedReadonlyReleaseRequest/v1',
          workspace_id: f.workspace,
          identity: f.identity,
          attempt: 1,
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          expectedJournal: journal.version,
          nativeSessionHandle: f.input.nativeSessionHandle,
          userRequestPointer: 'synthetic-owner:release-readonly-corrupt-engine',
          requestIntent: 'linked_correction',
        },
        requestRef = '.agent/work/stopped/readonly-request.json';

      writeJson(f.root, requestRef, request);
      expect(
        (
          await publicRun([
            '--release-completed-readonly',
            'true',
            '--mode',
            'inspect',
            '--project-root',
            f.root,
            '--request',
            requestRef,
          ])
        ).status,
      ).toBe('readonly_release_inspected');
      const engine = new Database(sessionBridgeDatabasePath(f.root, f.config), { strict: true });

      try {
        const row = engine
          .query<{ snapshot: string }, [string]>(
            'SELECT json(snapshot) AS snapshot FROM mastra_workflow_snapshot WHERE run_id=?',
          )
          .get(required(host.work.execution.run_id, 'Stored workflow run'));

        if (!row) throw new Error('Stored workflow snapshot row is missing.');
        const snapshotValue: unknown = JSON.parse(row.snapshot);

        const waveIndex = at(
          at(journal.state.completed, 0, 'Completed readonly wave').items,
          0,
          'Completed readonly item',
        ).request.wave_index;

        const snapshot = snapshotValue;

        if (!isRecord(snapshot) || !isRecord(snapshot.context)) throw new Error('Stored workflow snapshot is invalid.');
        const workflowContext = snapshot.context;
        const completedWaveValue = workflowContext['wave-' + waveIndex];

        if (!isRecord(completedWaveValue)) throw new Error('Stored completed wave is invalid.');
        const completedWave = completedWaveValue;
        expect(completedWave.status).toBe('success');

        if (tamper === 'missing') delete completedWave.resumePayload;
        else completedWave.resumePayload = null;
        engine
          .query('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
          .run(jsonText(snapshot), host.work.execution.run_id);
      } finally {
        engine.close();
      }

      const before = f.inspect(),
        cli = () =>
          publicRun([
            '--release-completed-readonly',
            'true',
            '--mode',
            'inspect',
            '--project-root',
            f.root,
            '--request',
            requestRef,
          ]);

      await expectRejection(cli(), 'Readonly release actual engine completion differs');

      const denied = ensureContainedPackage().run(
        [
          '--release-completed-readonly',
          'true',
          '--mode',
          'inspect',
          '--project-root',
          f.root,
          '--request',
          requestRef,
        ],
        caseBudgetValue(),
      );

      expect(denied.status).toBe(1);
      expect(denied.payload).toMatchObject({
        schema: 'VidaAgentRunResult/v1',
        status: 'blocked',
        code: 'GAP-VIDA-RUN-EXECUTION-001',
      });
      expect(f.inspect()).toEqual(before);
    } finally {
      await f.close();
    }
  }
}, 60000);

test('exact stopped capture retry permits disjoint progress but rejects later overlapping active and released rights', async () => {
  const f = await fixture();

  try {
    const c = f.captureInput();
    markPhase?.('stopped-capture:plan');
    c.cli('plan');
    markPhase?.('stopped-capture:apply');
    c.cli('apply');
    const settled = completeHost(f.store.readHostStateSnapshot(f.identity));
    await f.laterWriter('disjoint', 'disjoint.txt');
    markPhase?.('stopped-capture:disjoint-resume');
    expect(c.cli('resume').work_version).toEqual(settled.workVersion);
    const overlap = await f.laterWriter('overlap', 'AGENT.sidecar.md');
    const active = f.inspect();
    expect(() => f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toThrow(
      'newer scope grant',
    );
    expect(f.inspect()).toEqual(active);

    const pendingJournal = currentJournal(f.ledger, 'overlap', 1),
      activeHost = completeHost(f.store.readHostStateSnapshot(overlap.identity));

    expect(() =>
      suspendLocalWork({
        store: f.store,
        identity: overlap.identity,
        journal: pendingJournal,
        expectedWork: activeHost.workVersion,
        expectedLedger: activeHost.ledgerVersion,
        nativeSessionHandle: overlap.input.nativeSessionHandle,
        userRequestPointer: 'synthetic-deny-unreported-overlap',
        requestIntent: 'linked_correction',
        documentationContext: {
          repository_root: f.root,
          repository_id: overlap.identity.repository_id,
          project_id: 'sample',
          work_id: 'overlap',
        },
        config: f.config,
      }),
    ).toThrow('source observation is not an authoritative completed host result');
    expect(f.inspect()).toEqual(active);

    const { completedJournal, host, observation, reservation, updatedScope } =
      f.completeAndReleaseOverlappingWriter(overlap);

    expect(completedJournal.state.items[0]?.observation).toEqual(observation);
    expect(
      host.work.execution.assignment_attempts.find(
        (attempt) => attempt.attempt_id === reservation.receipt.attempt.attempt_id,
      ),
    ).toMatchObject({
      attempt_id: reservation.receipt.attempt.attempt_id,
      status: 'completed',
      result: observation,
      result_digest: canonicalJsonDigest(observation),
    });
    const released = f.inspect();

    const originalCandidate = c.operation.candidateSnapshot.entries,
      liveCandidate = updatedScope.entries.map((entry) => ({
        path: entry.path,
        sha256: required(entry.sha256, 'Updated source digest'),
        size: required(entry.bytes, 'Updated source size'),
      }));

    expect(liveCandidate).not.toEqual(originalCandidate);

    let originalVerifierInvoked = false,
      originalVerifierCompleted = false;

    expect(() =>
      f.store.captureStoppedSourceObservation({
        ...c.operation,
        verifyCurrent: () => {
          originalVerifierInvoked = true;
          c.verifyCurrent();
          originalVerifierCompleted = true;
        },
      }),
    ).toThrow('expect(received).toEqual(expected)');
    expect(originalVerifierInvoked).toBe(true);
    expect(originalVerifierCompleted).toBe(false);
    expect(f.inspect()).toEqual(released);

    // This low-level verifier isolates the released-rights guard. It does not
    // establish original-candidate authorization or public-route acceptance.
    expect(() =>
      f.store.captureStoppedSourceObservation({
        ...c.operation,
        verifyCurrent: () => {
          expect(snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), ['AGENT.sidecar.md'])).toEqual(
            updatedScope,
          );
          expect(loadRuntimeConfig(f.root)).toEqual(f.config);
        },
      }),
    ).toThrow('newer scope grant');
    expect(f.inspect()).toEqual(released);
  } finally {
    await f.close();
  }
}, 60000);

test('completed readonly release denies started and uncertain writer activity', async () => {
  const f = await fixture();

  try {
    for (const uncertain of [false, true]) {
      if (uncertain) f.store.markWorkflowAttemptUncertain(workflowReservation(f.reservation).receipt);

      const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journal = currentJournal(f.ledger, 'stopped', 1),
        before = f.inspect();

      expect(() =>
        suspendCompletedReadOnlyWork({
          store: f.store,
          identity: f.identity,
          journal,
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          nativeSessionHandle: f.input.nativeSessionHandle,
          userRequestPointer: 'synthetic-readonly-denial',
          requestIntent: 'linked_correction',
          documentationContext: {
            repository_root: f.root,
            repository_id: f.identity.repository_id,
            project_id: 'sample',
            work_id: 'stopped',
          },
          config: f.config,
        }),
      ).toThrow('session journal has unfinished issued effects');
      expect(f.inspect()).toEqual(before);
    }
  } finally {
    await f.close();
  }
}, 60000);

// ---------------------------------------------------------------------------
// A2b writer-correction chains (capture -> reacquisition -> authorization ->
// PLAN->PLAN at the pre-writer frontier -> packet reads -> corrective writer
// -> downstream).
// ---------------------------------------------------------------------------

type A2bFixture = Awaited<ReturnType<typeof fixture>>;

type A2bSourceStore = NonNullable<Parameters<typeof buildAdmittedDevelopmentPacket>[0]['sourceStore']>;

const writerStageIds = ['develop_task', 'validate_focused', 'test_task'];

function a2bRunArgs(f: A2bFixture): string[] {
  return [
    '--project-root',
    f.root,
    '--repository',
    f.config.repository.repository_id,
    '--project',
    'sample',
    '--work-path',
    'AGENT.sidecar.md',
    '--work-id',
    'stopped',
    '--attempt',
    '1',
    '--scope-digest',
    f.source.digest,
    '--team',
    'default-development',
    '--kind',
    'task',
    '--intent',
    'task_execution',
    '--workflow',
    'task_execution',
  ];
}

function a2bGenerationFilesAbsent(f: A2bFixture, generation = 1): void {
  for (const suffix of ['authorization', 'recovery', 'feedback'])
    expect(existsSync(path.join(f.root, `.agent/work/stopped/correction-${generation}-${suffix}.json`))).toBe(false);
}

function a2bReacquire(f: A2bFixture) {
  const host = completeHost(f.store.readHostStateSnapshot(f.identity));

  return completeHost(
    f.store.reacquireWriterCorrectionLease({
      identity: f.identity,
      attempt: 1,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      nativeSessionHandle: f.input.nativeSessionHandle,
      config: f.config,
    }),
  );
}

function a2bAuthorize(f: A2bFixture, implementationPaths: readonly string[]) {
  const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
    journal = currentJournal(f.ledger, 'stopped', 1);

  return f.store.authorizeCorrectiveExecution({
    identity: f.identity,
    attempt: 1,
    expectedWork: host.workVersion,
    expectedLedger: host.ledgerVersion,
    expectedJournal: journal.version,
    stageIds: writerStageIds,
    implementationPaths,
    userInstructionRef: 'fixture:writer-correction-owner',
    config: f.config,
  });
}

function journalBeforeAuthorizeVersion(f: A2bFixture) {
  const authority: unknown = JSON.parse(
    readFileSync(path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'), 'utf8'),
  );

  if (!isRecord(authority) || !isJournalVersion(authority.journal_version))
    throw new Error('Authority journal version missing.');

  return authority.journal_version;
}

function a2bBuildPacket(f: A2bFixture, store: A2bSourceStore = f.store) {
  const host = completeHost(f.store.readHostStateSnapshot(f.identity));

  return buildAdmittedDevelopmentPacket(
    {
      repositoryRoot: f.root,
      config: f.config,
      host,
      sourceStore: store,
      ledger: currentJournal(f.ledger, 'stopped', 1),
      workItem: f.input.workItem,
      selection: f.input.selection,
      configuredContext: null,
    },
    'capture',
  );
}

function a2bTicket(f: A2bFixture) {
  const host = completeHost(f.store.readHostStateSnapshot(f.identity));

  return required(
    host.ledger.tickets.find((ticket) => ticket.ticket_id === host.work.lease?.ticket_id),
    'A2b current ticket',
  );
}

async function a2bCompleteCorrectiveWriter(f: A2bFixture, bytes: string) {
  writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), bytes);

  const journal = currentJournal(f.ledger, 'stopped', 1),
    item = at(journal.state.items, 0, 'Corrective writer item'),
    reservation = required(item.host_reservation, 'Corrective writer reservation'),
    host = completeHost(f.store.readHostStateSnapshot(f.identity)),
    scope = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), host.work.lifecycle.scope.allowed_paths),
    summary = 'Corrective writer completed the issued source write';

  const observation: SessionObservation = {
    schema: 'VidaSessionObservation/v1',
    action_id: item.request.action_id,
    issue_id: required(item.issue_id, 'Corrective writer issue'),
    host_attempt_id: reservation.receipt.attempt.attempt_id,
    agent_id: 'synthetic-corrective-writer',
    tool_call_ref: 'local:synthetic-corrective-writer',
    status: 'reported_complete',
    summary,
    output_digest: canonicalJsonDigest(summary),
    changed_paths: ['AGENT.sidecar.md'],
    evidence_refs: ['local:synthetic-corrective-writer'],
  };

  f.store.completeWorkflowAttempt(reservation.receipt, observation);

  return f.ledger.report('stopped', 1, journal.version, observation, scope);
}

async function a2bIssueWave(f: A2bFixture): Promise<JsonRecord> {
  // A plain resume prepares the corrective engine snapshot; issue-wave then issues.
  await publicRun([...a2bRunArgs(f)]);
  const journal = currentJournal(f.ledger, 'stopped', 1);

  return publicRun([
    ...a2bRunArgs(f),
    '--issue-wave',
    'true',
    '--expected-revision',
    String(journal.version.revision),
    '--expected-digest',
    journal.version.digest,
  ]);
}

async function a2bDownstreamValidatorsPass(f: A2bFixture): Promise<void> {
  let journal = currentJournal(f.ledger, 'stopped', 1);
  await a2bIssueWave(f);
  journal = currentJournal(f.ledger, 'stopped', 1);
  expect(journal.state.items.length).toBe(2);
  expect(journal.state.items.every((item) => item.request.stage_id === 'validate_focused')).toBe(true);
  // Downstream packet reads compare live bytes with the accepted postimage.
  a2bBuildPacket(f);

  const scope = snapshotDeclaredSources(
    requireSafeRepositoryAccess(f.root),
    completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.scope.allowed_paths,
  );

  for (const item of [...journal.state.items]) {
    const summary = JSON.stringify({
      schema: 'VidaValidatorVerdict/v1',
      verdict: 'pass',
      findings: [],
      evidence_refs: ['local://fixture/synthetic-corrective-validator-pass'],
    });

    const observation: SessionObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: required(item.issue_id, 'Corrective validator issue'),
      agent_id: 'fixture:corrective-validator',
      tool_call_ref: 'fixture:corrective-validator-' + item.request.action_id,
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: ['local://fixture/synthetic-corrective-validator-pass'],
    };

    journal = f.ledger.report('stopped', 1, journal.version, observation, scope);
  }

  expect(
    journal.state.completed
      .flatMap((wave) => wave.items)
      .filter((item) => item.request.stage_id === 'validate_focused')
      .every((item) => item.observation?.status === 'reported_complete'),
  ).toBe(true);

  await a2bIssueWave(f);
  journal = currentJournal(f.ledger, 'stopped', 1);
  expect(journal.state.items.length).toBeGreaterThan(0);
  expect(journal.state.items.every((item) => item.request.stage_id === 'test_task')).toBe(true);
  a2bBuildPacket(f);

  const evidence = ['local://fixture/synthetic-corrective-tester-pass'];

  for (const item of [...journal.state.items]) {
    const summary = JSON.stringify({ schema: 'VidaTesterVerdict/v1', status: 'pass', evidence_refs: evidence });
    journal = f.ledger.report(
      'stopped',
      1,
      journal.version,
      {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: required(item.issue_id, 'Corrective tester issue'),
        agent_id: 'fixture:corrective-tester',
        tool_call_ref: 'fixture:corrective-tester-' + item.request.action_id,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: evidence,
      },
      scope,
    );
  }

  const result = await publicRun(a2bRunArgs(f));
  journal = currentJournal(f.ledger, 'stopped', 1);
  expect(journal.state.step_id).toBeNull();
  expect(journal.state.items).toEqual([]);
  expect(
    journal.state.completed
      .flatMap((wave) => wave.items)
      .some((item) => item.request.stage_id === 'test_task' && item.observation?.status === 'reported_complete'),
  ).toBe(true);
  expect(result.status).toBe('resumed');
  expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.phase).toBe('PLAN');

  mkdirSync(path.join(f.root, 'docs/agent-instructions'), { recursive: true });

  const work = completeHost(f.store.readHostStateSnapshot(f.identity)).work,
    { preparationPath } = await writeFailedFinalPreparationInputs({ root: f.root, work, attempt: 1 });

  const prepared = await publicRun([
    ...a2bRunArgs(f),
    '--prepare-assurance',
    path.join(f.root, preparationPath),
    '--expected-revision',
    String(journal.version.revision),
    '--expected-digest',
    journal.version.digest,
  ]);

  expect(prepared.status).toBe('assurance_resumed');
  expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.phase).toBe('VERIFY');
}

test(
  'A2b F1 chain: recorded zero-change capture reacquires, authorizes PLAN->PLAN, corrective writer changes bytes, downstream validators pass',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });

      const reviewGeneration = completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance
        .review_generation;

      a2bReacquire(f);
      expect(a2bTicket(f).exclusive_resources).toEqual(['execution:stopped']);
      const execution = a2bAuthorize(f, ['AGENT.sidecar.md']);
      const authorized = completeHost(f.store.readHostStateSnapshot(f.identity));
      // The pre-writer frontier is PLAN; the typed writer transition stays in it.
      expect(authorized.work.lifecycle.phase).toBe('PLAN');
      expect(authorized.work.lifecycle.assurance.correction_count).toBe(1);
      expect(authorized.work.lifecycle.assurance.review_generation).toBe(reviewGeneration);
      expect(authorized.work.lifecycle.seal).toBeNull();

      // Exact retry: equal explicit paths return the same execution; absence throws (never null).
      const journalAfterAuthorize = currentJournal(f.ledger, 'stopped', 1),
        journalBeforeAuthorize = journalBeforeAuthorizeVersion(f);

      const retried = f.store.retrieveCorrectiveAuthorization({
        identity: f.identity,
        attempt: 1,
        journal: journalBeforeAuthorize,
        stageIds: writerStageIds,
        implementationPaths: ['AGENT.sidecar.md'],
        userInstructionRef: 'fixture:writer-correction-owner',
      });

      expect(retried?.engine_run_id).toBe(execution.engine_run_id);
      expect(() =>
        f.store.retrieveCorrectiveAuthorization({
          identity: f.identity,
          attempt: 1,
          journal: journalBeforeAuthorize,
          stageIds: writerStageIds,
          userInstructionRef: 'fixture:writer-correction-owner',
        }),
      ).toThrow('explicit implementation paths');

      // First packet read under the execution-only lease, before any file ticket.
      const first = a2bBuildPacket(f);
      expect(first.packet.diagnostics?.some((entry) => entry.error_class === 'writer_failure')).toBe(true);
      expect(first.packet.failed_approaches?.some((entry) => entry.startsWith('Failed writer observation '))).toBe(
        true,
      );
      expect(a2bTicket(f).exclusive_resources).toEqual(['execution:stopped']);

      // Missing/foreign receipt denies at that first read, before the file ticket.
      const actionId = required(c.operation.observation, 'Stopped-source observation').action_id;

      const boundStore: A2bSourceStore = {
        snapshotCurrentTaskSourceSources: f.store.snapshotCurrentTaskSourceSources.bind(f.store),
        readHistoricalCorrectiveSuccessor: f.store.readHistoricalCorrectiveSuccessor.bind(f.store),
      };

      expect(() => a2bBuildPacket(f, boundStore)).toThrow('capture receipt');
      const genuine = f.store.readStoppedSourceCaptureReceipt(f.identity, 1, actionId);
      expect(genuine?.schema).toBe('StoppedSourceCaptureReceipt/v3');
      const genuineReceipt = required(genuine, 'Stopped-source capture receipt');

      const tampered = {
        ...genuineReceipt,
        request: {
          ...genuineReceipt.request,
          observation: { ...genuineReceipt.request.observation, agent_id: 'foreign-writer' },
        },
      };

      const foreign: A2bSourceStore = {
        snapshotCurrentTaskSourceSources: f.store.snapshotCurrentTaskSourceSources.bind(f.store),
        readHistoricalCorrectiveSuccessor: f.store.readHistoricalCorrectiveSuccessor.bind(f.store),
        readStoppedSourceCaptureReceipt: () => tampered,
      };

      expect(() => a2bBuildPacket(f, foreign)).toThrow();
      expect(a2bTicket(f).exclusive_resources).toEqual(['execution:stopped']);

      // Genuine foreign receipt: a real v3 record captured for another
      // work's action (internally consistent, wrong action binding) denies
      // at the same first read, still before any file ticket.
      const other = await fixture();

      try {
        const oc = other.captureInput({ containedReviews: false, recordedFailure: true });
        other.store.captureStoppedSourceObservation({ ...oc.operation, verifyCurrent: oc.verifyCurrent });

        const foreignGenuine = other.store.readStoppedSourceCaptureReceipt(
          other.identity,
          1,
          required(oc.operation.observation, 'Stopped-source observation').action_id,
        );

        expect(foreignGenuine?.schema).toBe('StoppedSourceCaptureReceipt/v3');

        const genuineForeign: A2bSourceStore = {
          snapshotCurrentTaskSourceSources: f.store.snapshotCurrentTaskSourceSources.bind(f.store),
          readHistoricalCorrectiveSuccessor: f.store.readHistoricalCorrectiveSuccessor.bind(f.store),
          readStoppedSourceCaptureReceipt: () => foreignGenuine,
        };

        expect(() => a2bBuildPacket(f, genuineForeign)).toThrow('capture receipt binding differs');
      } finally {
        await other.close();
      }

      expect(a2bTicket(f).exclusive_resources).toEqual(['execution:stopped']);

      // Post-authorize file ticket on exactly the issued set, then preflight rebuilds the packet.
      const beforeTicket = completeHost(f.store.readHostStateSnapshot(f.identity));
      acquireLocalSourceWriterLease({
        repositoryRoot: f.root,
        config: f.config,
        store: f.store,
        identity: f.identity,
        nativeSessionHandle: f.input.nativeSessionHandle,
        stageId: 'develop_task',
        assignmentIndex: 0,
        expectedWork: beforeTicket.workVersion,
        expectedLedger: beforeTicket.ledgerVersion,
        expectedSessionJournal: { attempt: 1, version: journalAfterAuthorize.version },
      });
      expect(a2bTicket(f).active_resources.filter((resource) => resource.startsWith('file:'))).toEqual([
        'file:AGENT.sidecar.md',
      ]);
      a2bBuildPacket(f);

      const issued = await a2bIssueWave(f);
      expect(issued.status).toBe('wave_issued');
      const completed = await a2bCompleteCorrectiveWriter(f, 'Synthetic corrective writer bytes\n');
      expect(completed.state.source_scope?.digest).not.toBe(f.source.digest);
      expect(
        [...completed.state.completed.flatMap((wave) => wave.items), ...completed.state.items].some(
          (item) => item.observation?.status === 'reported_complete' && item.observation.changed_paths?.length === 1,
        ),
      ).toBe(true);

      await a2bDownstreamValidatorsPass(f);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b F3a chain: unrecorded partial capture binds affected postimage, corrective writer overwrites only affected paths, downstream passes',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      // Ack-lost fence: started + commit_unknown before capture admits no correction.
      const preCapture = f.inspect();
      expect(() => a2bReacquire(f)).toThrow();
      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
      expect(f.inspect()).toEqual(preCapture);
      a2bGenerationFilesAbsent(f);

      const c = f.captureInput({ containedReviews: false, drift: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);
      const execution = a2bAuthorize(f, ['AGENT.sidecar.md']);

      const authorityBytes = readFileSync(
        path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'),
        'utf8',
      );

      const authority: unknown = JSON.parse(authorityBytes);
      expect(
        isObjectValue(authority) && authority !== null && 'allowed_paths' in authority ? authority.allowed_paths : null,
      ).toEqual(['AGENT.sidecar.md']);

      // Exact retry: full scope differs from the affected grant and denies.
      const journalAfterAuthorize = currentJournal(f.ledger, 'stopped', 1),
        journalBeforeAuthorize = journalBeforeAuthorizeVersion(f);

      expect(
        f.store.retrieveCorrectiveAuthorization({
          identity: f.identity,
          attempt: 1,
          journal: journalBeforeAuthorize,
          stageIds: writerStageIds,
          implementationPaths: ['AGENT.sidecar.md'],
          userInstructionRef: 'fixture:writer-correction-owner',
        })?.engine_run_id,
      ).toBe(execution.engine_run_id);
      expect(() =>
        f.store.retrieveCorrectiveAuthorization({
          identity: f.identity,
          attempt: 1,
          journal: journalBeforeAuthorize,
          stageIds: writerStageIds,
          implementationPaths: ['AGENT.sidecar.md', 'AGENTS.md'],
          userInstructionRef: 'fixture:writer-correction-owner',
        }),
      ).toThrow();

      // First packet read under execution-only lease passes via the Host receipt join
      // (readonly capture-time event is evidential, not a deny).
      a2bBuildPacket(f);
      const beforeTicket = completeHost(f.store.readHostStateSnapshot(f.identity));
      acquireLocalSourceWriterLease({
        repositoryRoot: f.root,
        config: f.config,
        store: f.store,
        identity: f.identity,
        nativeSessionHandle: f.input.nativeSessionHandle,
        stageId: 'develop_task',
        assignmentIndex: 0,
        expectedWork: beforeTicket.workVersion,
        expectedLedger: beforeTicket.ledgerVersion,
        expectedSessionJournal: { attempt: 1, version: journalAfterAuthorize.version },
      });
      expect(a2bTicket(f).active_resources.filter((resource) => resource.startsWith('file:'))).toEqual([
        'file:AGENT.sidecar.md',
      ]);
      a2bBuildPacket(f);

      const issued = await a2bIssueWave(f);
      expect(issued.status).toBe('wave_issued');
      const completed = await a2bCompleteCorrectiveWriter(f, 'Synthetic corrective overwrite bytes\n');
      expect(completed.state.source_scope?.digest).not.toBe(f.source.digest);
      expect(readFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'utf8')).toBe(
        'Synthetic corrective overwrite bytes\n',
      );

      await a2bDownstreamValidatorsPass(f);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b F3b control: recorded partial failure stays denied and fenced with no correction generation files',
  async () => {
    const f = await fixture();

    try {
      writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'Synthetic recorded partial bytes');

      const reservation = workflowReservation(f.reservation),
        journal = currentJournal(f.ledger, 'stopped', 1),
        item = at(journal.state.items, 0, 'Recorded partial writer item'),
        summary = 'Synthetic recorded partial failure';

      const observation: SessionObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: required(item.issue_id, 'Recorded partial issue'),
        host_attempt_id: reservation.receipt.attempt.attempt_id,
        agent_id: 'synthetic-native-writer',
        tool_call_ref: 'local:synthetic-recorded-partial',
        status: 'reported_failed',
        summary,
        output_digest: canonicalJsonDigest(summary),
        changed_paths: ['AGENT.sidecar.md'],
        evidence_refs: ['local:synthetic-recorded-partial'],
      };

      f.store.markWorkflowAttemptUncertain(reservation.receipt);
      f.ledger.report('stopped', 1, journal.version, observation);
      const c = f.captureInput({ containedReviews: false });
      const before = f.inspect();
      expect(() =>
        f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent }),
      ).toThrow();
      expect(f.inspect()).toEqual(before);
      expect(() => a2bReacquire(f)).toThrow();
      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b post-capture drift denies on both baselines before artifact writes; unchanged capture-time readonly event passes',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, drift: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'Synthetic post-capture owned drift');
      let before = f.inspect();
      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f);

      writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'Synthetic partial candidate bytes');
      writeFileSync(path.join(f.root, 'AGENTS.md'), 'Synthetic post-capture readonly drift');
      before = f.inspect();
      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f);

      // Restoring the verified capture-time readonly bytes admits authorization again.
      writeFileSync(path.join(f.root, 'AGENTS.md'), 'Synthetic later external readonly change');
      a2bAuthorize(f, ['AGENT.sidecar.md']);
      expect(existsSync(path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'))).toBe(true);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b cross-config --correct denies precommit before successor commit at both moments, raw DB unchanged',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      const journal = currentJournal(f.ledger, 'stopped', 1);
      writeJson(f.root, '.agent/work/stopped/correction-plan.json', {
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: 'stopped',
        attempt: 1,
        stage_ids: writerStageIds,
        implementation_paths: ['AGENT.sidecar.md'],
        user_instruction_ref: 'fixture:writer-correction-owner',
        preparation_path: '.agent/work/stopped/preparation.json',
      });
      const configB = structuredClone(f.config);

      Object.defineProperty(configB.repository, 'title', { value: 'stopped-source-repository altered' });
      expect(runtimeConfigDigest(configB)).not.toBe(runtimeConfigDigest(f.config));

      // Moment (i): settled under A, authorization attempted under B -> deny at
      // the config-equality precommit gate, before any artifact write.
      a2bReacquire(f);
      const beforeFirst = f.inspect();
      const hostNow = completeHost(f.store.readHostStateSnapshot(f.identity));
      expect(() =>
        f.store.authorizeCorrectiveExecution({
          identity: f.identity,
          attempt: 1,
          expectedWork: hostNow.workVersion,
          expectedLedger: hostNow.ledgerVersion,
          expectedJournal: journal.version,
          stageIds: writerStageIds,
          implementationPaths: ['AGENT.sidecar.md'],
          userInstructionRef: 'fixture:writer-correction-owner',
          config: configB,
        }),
      ).toThrow('corrective workflow configuration differs');
      expect(f.inspect()).toEqual(beforeFirst);
      a2bGenerationFilesAbsent(f);

      // Moment (ii): generation authorized under A, authorization attempted under B.
      a2bAuthorize(f, ['AGENT.sidecar.md']);

      const authorityPath = path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'),
        authorityBytes = readFileSync(authorityPath),
        correctiveJournal = currentJournal(f.ledger, 'stopped', 1),
        hostAfter = completeHost(f.store.readHostStateSnapshot(f.identity)),
        beforeSecond = f.inspect();

      expect(() =>
        f.store.authorizeCorrectiveExecution({
          identity: f.identity,
          attempt: 1,
          expectedWork: hostAfter.workVersion,
          expectedLedger: hostAfter.ledgerVersion,
          expectedJournal: correctiveJournal.version,
          stageIds: writerStageIds,
          implementationPaths: ['AGENT.sidecar.md'],
          userInstructionRef: 'fixture:writer-correction-owner',
          config: configB,
        }),
      ).toThrow('corrective workflow configuration differs');
      expect(readFileSync(authorityPath)).toEqual(authorityBytes);
      expect(f.inspect()).toEqual(beforeSecond);

      // Post-authorize moment: a packet build under configuration B for the
      // generation authorized under A denies at the packet/config binding,
      // before any corrective issue; rows stay unchanged.
      expect(() =>
        buildAdmittedDevelopmentPacket(
          {
            repositoryRoot: f.root,
            config: configB,
            host: hostAfter,
            sourceStore: f.store,
            ledger: correctiveJournal,
            workItem: f.input.workItem,
            selection: f.input.selection,
            configuredContext: null,
          },
          'capture',
        ),
      ).toThrow();
      expect(f.inspect()).toEqual(beforeSecond);

      // CLI: a B-config --correct invocation denies before any successor commit
      // (the runtime-initialization binding rejects the stale config even
      // earlier); no successor row is created and the DB stays unchanged.
      const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml'),
        originalYaml = readFileSync(configPath, 'utf8');

      writeFileSync(
        configPath,
        originalYaml.replace('stopped-source-repository repository', 'stopped-source-repository altered'),
      );
      const beforeCli = f.inspect();
      let failure: unknown;

      try {
        await publicRun([
          ...a2bRunArgs(f),
          '--correct',
          path.join(f.root, '.agent/work/stopped/correction-plan.json'),
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ]);
      } catch (error) {
        failure = error;
      }

      expect(failure).toBeInstanceOf(Error);
      expect(f.inspect()).toEqual(beforeCli);
      expect(readFileSync(authorityPath)).toEqual(authorityBytes);
      expect(f.ddl().some((row) => row.name.includes('historical_corrective_successor'))).toBe(false);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b FIFO overlap denies reacquisition at the reacquisition boundary, work remains suspended without a ticket',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      const c = f.captureInput({ containedReviews: false, drift: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      await f.laterWriter('overlap', 'AGENT.sidecar.md');
      const host = completeHost(f.store.readHostStateSnapshot(f.identity));
      expect(host.work.execution.status).toBe('suspended');
      expect(host.work.lease).toBeNull();
      const before = f.inspect();
      expect(() => a2bReacquire(f)).toThrow();
      expect(f.inspect()).toEqual(before);
      const after = completeHost(f.store.readHostStateSnapshot(f.identity));
      expect(after.work.execution.status).toBe('suspended');
      expect(after.work.lease).toBeNull();
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b generic Host CAS cannot advance writer correction at either stage; rows and files unchanged',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      const host = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journal = currentJournal(f.ledger, 'stopped', 1),
        ref = (
          kind: 'correction_authorization' | 'recovery' | 'feedback_consumption',
          recordId: string,
          decision: 'approved' | 'fail' | 'accepted',
        ): (typeof host.work.lifecycle.references)[number] => ({
          schema: 'LifecycleArtifactReference/v1',
          kind,
          artifact_schema:
            kind === 'correction_authorization'
              ? 'CorrectiveAssignmentAuthorization/v1'
              : kind === 'recovery'
                ? 'CorrectiveExecutionRecovery/v1'
                : 'CorrectiveFeedbackConsumption/v1',
          record_id: recordId,
          path:
            '.agent/work/stopped/correction-1-' +
            (kind === 'correction_authorization' ? 'authorization' : kind === 'recovery' ? 'recovery' : 'feedback') +
            '.json',
          sha256: 'd'.repeat(64),
          source_revision: host.work.binding.work_source_revision,
          scope_id: host.work.binding.scope_id,
          ac_ids: [...host.work.binding.ac_ids],
          generation: null,
          implementation_fingerprint: null,
          delivery_cycle_id: null,
          principal: null,
          decision,
          disposition: 'current',
        });

      const seeded: typeof host.work = {
        ...host.work,
        revision: host.work.revision + 1,
        lifecycle: {
          ...host.work.lifecycle,
          revision: host.work.lifecycle.revision + 1,
          references: [
            ...host.work.lifecycle.references,
            ref('correction_authorization', 'correction_authorization-1', 'approved'),
            ref('recovery', 'recovery-1', 'fail'),
            ref('feedback_consumption', 'feedback_consumption-1', 'accepted'),
          ],
        },
      };

      // Stage 1: generic CAS must not persist the next-generation reference
      // triple (with or without its files); admission is gated on the
      // dedicated Host authorization path.
      const before = f.inspect();

      expect(() =>
        f.store.compareAndSwapHostState({
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          expectedMaintenanceGeneration: host.maintenanceGeneration,
          expectedSessionJournal: { attempt: 1, version: journal.version },
          nextWork: seeded,
          nextLedger: { ...host.ledger, revision: host.ledger.revision + 1 },
        }),
      ).toThrow('dedicated Host authorization path');
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f);

      // Stage 2: the authentic projected increment (typed transition of the
      // seeded middle, revision-adjusted to the current row) likewise
      // denies through generic CAS; the correction count stays 0.
      const projectedNext = f.store.projectLifecycleTransition(
          seeded,
          host.work.lifecycle.phase,
          'Issue only the Host-authorized corrective configured stages; preserve original terminal evidence.',
        ),
        projected: typeof host.work = {
          ...projectedNext,
          revision: host.work.revision + 1,
          lifecycle: { ...projectedNext.lifecycle, revision: host.work.lifecycle.revision + 1 },
        };

      expect(projected.lifecycle.assurance.correction_count).toBe(1);
      expect(() =>
        f.store.compareAndSwapHostState({
          expectedWork: host.workVersion,
          expectedLedger: host.ledgerVersion,
          expectedMaintenanceGeneration: host.maintenanceGeneration,
          expectedSessionJournal: { attempt: 1, version: journal.version },
          nextWork: projected,
          nextLedger: { ...host.ledger, revision: host.ledger.revision + 1 },
        }),
      ).toThrow('dedicated Host authorization path');
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance.correction_count).toBe(0);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b gen-N: a second writer authorization after generation 1 is fenced',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);
      a2bAuthorize(f, ['AGENT.sidecar.md']);
      const before = f.inspect();
      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
      expect(() => a2bReacquire(f)).toThrow();
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f, 2);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b capture-created zero-change with readonly drift is fenced at correction admission; no full-set grant',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'] });

    try {
      // Third receipt shape: initially empty journal observation, zero writer
      // changes, evidenced readonly drift. Capture settlement itself succeeds
      // and persists a real v3 receipt (kept intact); correction admission
      // must refuse it rather than granting the full issued set.
      const c = f.captureInput({ containedReviews: false, drift: true, unrecordedZeroChange: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });

      const actionId = required(c.operation.observation, 'Stopped-source observation').action_id;

      expect(f.store.readStoppedSourceCaptureReceipt(f.identity, 1, actionId)?.schema).toBe(
        'StoppedSourceCaptureReceipt/v3',
      );

      const settled = currentJournal(f.ledger, 'stopped', 1),
        settledItem = [...settled.state.items, ...settled.state.completed.flatMap((wave) => wave.items)].find(
          (item) => item.request.action_id === actionId,
        );

      expect(settledItem?.observation?.status).toBe('reported_failed');
      expect(settledItem?.observation?.changed_paths).toEqual([]);

      const before = f.inspect();

      expect(() => a2bReacquire(f)).toThrow('foreign or inconsistent');
      expect(f.inspect()).toEqual(before);
      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f);

      const host = completeHost(f.store.readHostStateSnapshot(f.identity));

      expect(host.work.lifecycle.assurance.correction_count).toBe(0);
      expect(host.work.execution.status).toBe('suspended');
      expect(host.work.lease).toBeNull();
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b conflicting artifact bytes deny authorization without DB refs recording the projected bytes',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      // Conflicting bytes already occupy a generation artifact path when the
      // projected artifacts are persisted. Authorization must deny, leave
      // the conflicting bytes untouched, and record no DB refs for the
      // projected bytes (rows unchanged, sibling artifacts absent).
      const feedbackPath = path.join(f.root, '.agent/work/stopped/correction-1-feedback.json');

      writeFileSync(feedbackPath, 'Conflicting bytes published at the artifact path');
      const before = f.inspect();

      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow('corrective artifact retry differs');
      expect(f.inspect()).toEqual(before);
      expect(readFileSync(feedbackPath, 'utf8')).toBe('Conflicting bytes published at the artifact path');
      expect(existsSync(path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'))).toBe(false);
      expect(existsSync(path.join(f.root, '.agent/work/stopped/correction-1-recovery.json'))).toBe(false);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance.correction_count).toBe(0);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b late conflicting artifact bytes inserted during projection deny and restore this invocation files',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      // Conflicting feedback bytes appear during projection, after all three
      // describe checks: persistence of feedback denies, the authorization
      // and recovery files written by this invocation are restored (absent),
      // the foreign feedback bytes stay untouched, and no DB refs record the
      // projected bytes (rows unchanged, correction count stays zero).
      const feedbackPath = path.join(f.root, '.agent/work/stopped/correction-1-feedback.json');

      const before = f.inspect();
      const project = f.store.projectLifecycleTransition.bind(f.store);

      const probe = spyOn(f.store, 'projectLifecycleTransition').mockImplementation((...args) => {
        const next = project(...args);
        writeFileSync(feedbackPath, 'Conflicting bytes published at the artifact path');

        return next;
      });

      try {
        expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow('corrective artifact retry differs');
        expect(probe).toHaveBeenCalledTimes(1);
      } finally {
        probe.mockRestore();
      }

      expect(f.inspect()).toEqual(before);
      expect(readFileSync(feedbackPath, 'utf8')).toBe('Conflicting bytes published at the artifact path');
      expect(existsSync(path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'))).toBe(false);
      expect(existsSync(path.join(f.root, '.agent/work/stopped/correction-1-recovery.json'))).toBe(false);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance.correction_count).toBe(0);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

function sameOpenedFile(fd: number, absolute: string): boolean {
  try {
    const opened = nodeFs.fstatSync(fd, { bigint: true }),
      named = nodeFs.lstatSync(absolute, { bigint: true });

    return opened.dev === named.dev && opened.ino === named.ino;
  } catch {
    return false;
  }
}

test(
  'A2b owned artifacts: same-bytes replacement before restore is foreign, preserved, and reported unresolved chained to the denial',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      const authPath = path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'),
        recoveryPath = path.join(f.root, '.agent/work/stopped/correction-1-recovery.json'),
        feedbackPath = path.join(f.root, '.agent/work/stopped/correction-1-feedback.json'),
        before = f.inspect(),
        project = f.store.projectLifecycleTransition.bind(f.store);

      const probe = spyOn(f.store, 'projectLifecycleTransition').mockImplementation((...args) => {
        const next = project(...args);

        writeFileSync(feedbackPath, 'Conflicting bytes published at the artifact path');

        return next;
      });

      // When the recovery artifact is synced, this invocation's authorization
      // file has been persisted but restore has not run: replace it with a new
      // object carrying identical bytes. Byte equality must not authorize its
      // removal, because ownership bound to the created object no longer holds.
      const realFsync = nodeFs.fsyncSync;

      type AuthorizationReplacement = { bytes?: Buffer<ArrayBuffer> };

      const replacement: AuthorizationReplacement = {};

      const syncProbe = spyOn(nodeFs, 'fsyncSync').mockImplementation((fd: number) => {
        if (replacement.bytes === undefined && sameOpenedFile(fd, recoveryPath)) {
          const bytes = readFileSync(authPath);

          nodeFs.rmSync(authPath);
          writeFileSync(authPath, bytes);
          replacement.bytes = bytes;
        }

        return realFsync(fd);
      });

      let thrown: unknown;

      try {
        a2bAuthorize(f, ['AGENT.sidecar.md']);
      } catch (error) {
        thrown = error;
      } finally {
        syncProbe.mockRestore();
        probe.mockRestore();
      }

      const replacedBytes = replacement.bytes;

      if (replacedBytes === undefined) throw new Error('Expected the authorization artifact to be replaced');
      expect(thrown).toBeInstanceOf(Error);

      if (!(thrown instanceof Error)) throw new Error('Expected the thrown value to be an Error.');

      expect(thrown.message).toContain('corrective artifact cleanup incomplete');
      expect(thrown.message).toContain('correction-1-authorization.json');
      expect(thrown.cause).toBeInstanceOf(Error);

      const cause = thrown.cause;

      if (!(cause instanceof Error)) throw new Error('Expected the thrown cause to be an Error.');

      expect(cause.message).toBe('corrective artifact retry differs');
      expect(readFileSync(authPath)).toEqual(replacedBytes);
      expect(existsSync(recoveryPath)).toBe(false);
      expect(readFileSync(feedbackPath, 'utf8')).toBe('Conflicting bytes published at the artifact path');
      expect(f.inspect()).toEqual(before);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance.correction_count).toBe(0);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b owned artifacts: writer failure after exclusive create leaves a tracked partial file that restore removes',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      const authPath = path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'),
        before = f.inspect(),
        realFsync = nodeFs.fsyncSync;

      let injected = false;

      // Fail the authorization writer's sync, after exclusive create and write:
      // tracking began inside the writer at create time, so the partial artifact
      // is restored by identity and the injected failure propagates unchanged.
      const syncProbe = spyOn(nodeFs, 'fsyncSync').mockImplementation((fd: number) => {
        if (!injected && sameOpenedFile(fd, authPath)) {
          injected = true;
          throw new Error('injected artifact fsync failure');
        }

        return realFsync(fd);
      });

      try {
        expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow('injected artifact fsync failure');
      } finally {
        syncProbe.mockRestore();
      }

      expect(injected).toBe(true);
      a2bGenerationFilesAbsent(f);
      expect(f.inspect()).toEqual(before);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance.correction_count).toBe(0);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'owned exclusive primitives bind removal to the created object, never to pathname or bytes alone',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-owned-artifact-'));

    try {
      mkdirSync(path.join(root, '.git'));
      mkdirSync(path.join(root, 'probe'));

      const access = requireSafeRepositoryAccess(root),
        relative = 'probe/owned.txt',
        absolute = path.join(root, relative),
        digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

      expect(access.writeExclusiveOwned).toBeInstanceOf(Function);
      expect(access.removeOwnedFile).toBeInstanceOf(Function);

      let identity = '';

      const returned = access.writeExclusiveOwned!(relative, 'owned bytes\n', 'owned probe', (created) => {
        identity = created;
      });

      expect(returned).toBe(identity);

      const ownedBytes = readFileSync(absolute);

      // Same bytes in a new object: foreign, and left byte-for-byte intact.
      nodeFs.rmSync(absolute);
      writeFileSync(absolute, ownedBytes);
      expect(access.removeOwnedFile!(relative, identity, digest(ownedBytes), 'owned probe')).toBe('foreign');
      expect(readFileSync(absolute)).toEqual(ownedBytes);

      // Same object modified in place: digest mismatch is foreign too; identity
      // alone (null digest, the partial-write case) still removes it.
      nodeFs.rmSync(absolute);
      const secondIdentity = access.writeExclusiveOwned!(relative, 'second\n', 'owned probe', () => undefined);

      writeFileSync(absolute, 'tampered\n');
      expect(access.removeOwnedFile!(relative, secondIdentity, digest(Buffer.from('second\n')), 'owned probe')).toBe(
        'foreign',
      );
      expect(readFileSync(absolute, 'utf8')).toBe('tampered\n');
      expect(access.removeOwnedFile!(relative, secondIdentity, null, 'owned probe')).toBe('removed');
      expect(access.removeOwnedFile!(relative, secondIdentity, null, 'owned probe')).toBe('absent');

      // Failure after exclusive create: identity was already reported inside the
      // writer, so the partial file is tracked and removable by identity.
      let partialIdentity = '';

      expect(() =>
        access.writeExclusiveOwned!(relative, 'partial\n', 'owned probe', (created) => {
          partialIdentity = created;
          throw new Error('failure after create');
        }),
      ).toThrow('failure after create');
      expect(existsSync(absolute)).toBe(true);
      expect(access.removeOwnedFile!(relative, partialIdentity, null, 'owned probe')).toBe('removed');
      expect(existsSync(absolute)).toBe(false);
    } finally {
      nodeFs.rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'owned exclusive primitives: parent replacement between create and cleanup is drift, never clean absent, and the original artifact survives',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-owned-parent-'));

    try {
      mkdirSync(path.join(root, '.git'));
      mkdirSync(path.join(root, 'probe'));

      const access = requireSafeRepositoryAccess(root),
        relative = 'probe/owned.txt',
        absolute = path.join(root, relative);

      const identity = access.writeExclusiveOwned!(relative, 'owned bytes\n', 'owned probe', () => undefined);
      const createdBytes = readFileSync(absolute);

      // Replace the creation parent directory wholesale: the pathname parent
      // now denotes a different directory that holds no entry at this name.
      nodeFs.renameSync(path.join(root, 'probe'), path.join(root, 'probe-original'));
      mkdirSync(path.join(root, 'probe'));

      expect(() => access.removeOwnedFile!(relative, identity, null, 'owned probe')).toThrow(/parent drift/u);
      expect(readFileSync(path.join(root, 'probe-original', 'owned.txt'))).toEqual(createdBytes);
      expect(existsSync(absolute)).toBe(false);
    } finally {
      nodeFs.rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'owned exclusive primitives: initial identity observation failure after create is contained, never a silent leak',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-owned-observation-'));

    try {
      mkdirSync(path.join(root, '.git'));
      mkdirSync(path.join(root, 'probe'));

      const access = requireSafeRepositoryAccess(root),
        relative = 'probe/owned.txt',
        absolute = path.join(root, relative),
        realFstat = nodeFs.fstatSync;

      let injected = false,
        created = false;

      const sameAsTarget = (fd: number): boolean => {
        try {
          const opened = realFstat(fd, { bigint: true }),
            named = nodeFs.lstatSync(absolute, { bigint: true });

          return opened.dev === named.dev && opened.ino === named.ino;
        } catch {
          return false;
        }
      };

      // Fail only the writer's initial identity observation (the first
      // fstatSync on the just-created fd). The writer must then contain the
      // leak itself: re-observe and remove the created entry beneath the
      // anchored parent, fire no creation callback, and propagate the
      // original observation failure with no file left behind.
      function fstatSyncProbe(fd: number): nodeFs.Stats;
      function fstatSyncProbe(fd: number, options: { bigint: true }): nodeFs.BigIntStats;
      function fstatSyncProbe(fd: number, options?: { bigint?: boolean }): nodeFs.Stats | nodeFs.BigIntStats {
        if (!injected && sameAsTarget(fd)) {
          injected = true;
          throw new Error('injected initial identity observation failure');
        }

        return options === undefined ? realFstat(fd) : realFstat(fd, options);
      }

      const probe = spyOn(nodeFs, 'fstatSync').mockImplementation(fstatSyncProbe);

      try {
        expect(() =>
          access.writeExclusiveOwned!(relative, 'partial\n', 'owned probe', () => {
            created = true;
          }),
        ).toThrow('injected initial identity observation failure');
      } finally {
        probe.mockRestore();
      }

      expect(injected).toBe(true);
      expect(created).toBe(false);
      expect(existsSync(absolute)).toBe(false);
    } finally {
      nodeFs.rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'owned exclusive primitives: basename moved away before contained removal is named unresolved, never a silent leak',
  async () => {
    const root = mkdtempSync(path.join(tmpdir(), 'vida-owned-unverified-'));

    try {
      mkdirSync(path.join(root, '.git'));
      mkdirSync(path.join(root, 'probe'));

      const access = requireSafeRepositoryAccess(root),
        relative = 'probe/owned.txt',
        absolute = path.join(root, relative),
        movedAbsolute = path.join(root, 'probe', 'moved.txt'),
        realFstat = nodeFs.fstatSync;

      let injected = false,
        created = false,
        moved = false;

      let targetDev: bigint | undefined, targetIno: bigint | undefined;

      const sameAsTarget = (fd: number): boolean => {
        try {
          const opened = realFstat(fd, { bigint: true }),
            named = nodeFs.lstatSync(absolute, { bigint: true });

          return opened.dev === named.dev && opened.ino === named.ino;
        } catch {
          return false;
        }
      };

      // The first writer-fd fstat throws the injected observation failure.
      // Contained cleanup then re-observes the still-open writer fd; on that
      // re-observation the created entry is moved away from its basename
      // (it stays linked, nlink 1, under the moved name). A missing basename
      // at that point is indistinguishable from verified removal in the old
      // code, which returned success and propagated the observation error
      // alone while the object survived untracked. The writer must instead
      // surface the named unresolved effect for the target, with the
      // observation failure as cause, and leave the moved object in place.
      function fstatSyncProbe(fd: number): nodeFs.Stats;
      function fstatSyncProbe(fd: number, options: { bigint: true }): nodeFs.BigIntStats;
      function fstatSyncProbe(fd: number, options?: { bigint?: boolean }): nodeFs.Stats | nodeFs.BigIntStats {
        if (injected && !moved && targetDev !== undefined && targetIno !== undefined) {
          try {
            const stats = realFstat(fd, { bigint: true });

            if (stats.dev === targetDev && stats.ino === targetIno) {
              moved = true;
              nodeFs.renameSync(absolute, movedAbsolute);
            }
          } catch {
            // Fall through to the real observation below; the assertions on
            // `moved` and the thrown error surface any failure to move.
          }
        }

        if (!injected && sameAsTarget(fd)) {
          try {
            const stats = realFstat(fd, { bigint: true });

            targetDev = stats.dev;
            targetIno = stats.ino;
          } catch {
            // Identity capture for the move trigger is best-effort here; the
            // injected throw below is the load-bearing behavior.
          }

          injected = true;
          throw new Error('injected initial identity observation failure');
        }

        return options === undefined ? realFstat(fd) : realFstat(fd, options);
      }

      const probe = spyOn(nodeFs, 'fstatSync').mockImplementation(fstatSyncProbe);

      let thrown: unknown;

      try {
        try {
          access.writeExclusiveOwned!(relative, 'partial\n', 'owned probe', () => {
            created = true;
          });
        } catch (error) {
          thrown = error;
        }
      } finally {
        probe.mockRestore();
      }

      expect(injected).toBe(true);
      expect(moved).toBe(true);
      expect(created).toBe(false);
      expect(thrown).toBeInstanceOf(Error);

      const message = thrown instanceof Error ? thrown.message : '';

      expect(message).toContain('could not be identity-observed after exclusive create');
      expect(message).toContain('unresolved storage effect remains at: ' + relative);

      const chain: unknown[] = [thrown];

      if (thrown instanceof Error) chain.push(thrown.cause);

      if (thrown instanceof AggregateError) {
        for (const entry of thrown.errors) {
          chain.push(entry);

          if (entry instanceof Error) chain.push(entry.cause);
        }
      }

      const chainText = chain.map((entry) => (entry instanceof Error ? entry.message : String(entry))).join(' | ');

      expect(chainText).toContain('injected initial identity observation failure');
      expect(existsSync(absolute)).toBe(false);
      expect(existsSync(movedAbsolute)).toBe(true);
    } finally {
      nodeFs.rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'owned exclusive primitives: Windows removal capability is pinned by exact identity; a mutated native export fails closed before creation',
  async () => {
    if (process.platform !== 'win32') {
      expect(process.platform).not.toBe('win32');

      return;
    }

    const root = mkdtempSync(path.join(tmpdir(), 'vida-owned-qualification-'));

    try {
      mkdirSync(path.join(root, '.git'));
      mkdirSync(path.join(root, 'probe'));

      const access = requireSafeRepositoryAccess(root),
        relative = 'probe/owned.txt',
        absolute = path.join(root, relative);

      expect(access.writeExclusiveOwned).toBeInstanceOf(Function);
      expect(access.removeOwnedFile).toBeInstanceOf(Function);

      const { createRequire } = await import('node:module');
      const moduleRequire = createRequire(import.meta.url);
      const packageRoot = path.resolve(path.dirname(moduleRequire.resolve('@openclaw/fs-safe')), '..');

      const nativeModule: unknown = moduleRequire(path.join(packageRoot, 'dist', 'native.js'));
      const getNativeBinding: unknown = isRecord(nativeModule) ? nativeModule.getNativeBinding : undefined;
      const binding = isNativeBindingGetter(getNativeBinding) ? getNativeBinding() : undefined;

      expect(binding).toBeTruthy();
      const original = binding!['rootRemovalUnlink'];

      expect(original).toBeTypeOf('function');

      let created = false;

      binding!['rootRemovalUnlink'] = () => {
        throw new Error('tampered removal export');
      };

      try {
        expect(() =>
          access.writeExclusiveOwned!(relative, 'owned\n', 'owned probe', () => {
            created = true;
          }),
        ).toThrow(/qualified pinned native/u);
        expect(created).toBe(false);
        expect(existsSync(absolute)).toBe(false);
        expect(() =>
          access.removeOwnedFile!(
            relative,
            '{"birthtime_ns":"1","dev":"1","ino":"1","parent":{"birthtime_ns":"1","dev":"1","ino":"1"}}',
            null,
            'owned probe',
          ),
        ).toThrow(/qualified pinned native/u);
      } finally {
        binding!['rootRemovalUnlink'] = original;
      }

      const identity = access.writeExclusiveOwned!(relative, 'owned\n', 'owned probe', () => undefined);

      expect(access.removeOwnedFile!(relative, identity, null, 'owned probe')).toBe('removed');
      expect(existsSync(absolute)).toBe(false);
    } finally {
      nodeFs.rmSync(root, { recursive: true, force: true });
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b owned artifacts: parent replacement between create and cleanup surfaces unresolved drift and preserves the originals',
  async () => {
    if (process.platform !== 'win32') {
      expect(process.platform).not.toBe('win32');

      return;
    }

    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });

      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      const stoppedDir = path.join(f.root, '.agent/work/stopped'),
        movedDir = path.join(f.root, '.agent/work/stopped-moved'),
        authPath = path.join(stoppedDir, 'correction-1-authorization.json'),
        recoveryPath = path.join(stoppedDir, 'correction-1-recovery.json'),
        feedbackPath = path.join(stoppedDir, 'correction-1-feedback.json'),
        before = f.inspect(),
        realFsync = nodeFs.fsyncSync,
        realLstat = nodeFs.lstatSync;

      let armed = false,
        swapped = false;

      // Arm when the recovery artifact is synced (authorization already
      // persisted beneath the original parent). The swap itself runs at the
      // feedback persist existence check, when no artifact fd is open:
      // replace the parent directory and publish foreign feedback bytes in
      // the replacement, forcing the persistence denial that triggers
      // cleanup of the invocation-owned authorization/recovery artifacts.
      const syncProbe = spyOn(nodeFs, 'fsyncSync').mockImplementation((fd: number) => {
        if (!armed && sameOpenedFile(fd, recoveryPath)) armed = true;

        return realFsync(fd);
      });

      function lstatSyncProbe(target: nodeFs.PathLike): nodeFs.Stats;
      function lstatSyncProbe(target: nodeFs.PathLike, options: { bigint: true }): nodeFs.BigIntStats;
      function lstatSyncProbe(
        target: nodeFs.PathLike,
        options?: { bigint?: boolean },
      ): nodeFs.Stats | nodeFs.BigIntStats {
        if (armed && !swapped && target === feedbackPath) {
          swapped = true;
          nodeFs.renameSync(stoppedDir, movedDir);
          mkdirSync(stoppedDir);
          writeFileSync(feedbackPath, 'Conflicting bytes published at the artifact path');
        }

        return options === undefined ? realLstat(target) : realLstat(target, options);
      }

      const lstatProbe = spyOn(nodeFs, 'lstatSync').mockImplementation(lstatSyncProbe);

      let thrown: unknown;

      try {
        a2bAuthorize(f, ['AGENT.sidecar.md']);
      } catch (error) {
        thrown = error;
      } finally {
        syncProbe.mockRestore();
        lstatProbe.mockRestore();
      }

      expect(armed).toBe(true);
      expect(swapped).toBe(true);
      expect(thrown).toBeInstanceOf(Error);

      if (!(thrown instanceof Error)) throw new Error('Expected the thrown value to be an Error.');

      expect(thrown.message).toContain('corrective artifact cleanup incomplete');
      expect(thrown.message).toContain('correction-1-authorization.json');
      expect(thrown.message).toContain('correction-1-recovery.json');
      expect(thrown.message).toContain('parent drift');
      expect(thrown.cause).toBeInstanceOf(Error);

      const cause = thrown.cause;

      if (!(cause instanceof Error)) throw new Error('Expected the thrown cause to be an Error.');

      expect(cause.message).toBe('corrective artifact retry differs');
      expect(existsSync(path.join(movedDir, 'correction-1-authorization.json'))).toBe(true);
      expect(existsSync(path.join(movedDir, 'correction-1-recovery.json'))).toBe(true);
      expect(existsSync(authPath)).toBe(false);
      expect(existsSync(recoveryPath)).toBe(false);
      expect(readFileSync(feedbackPath, 'utf8')).toBe('Conflicting bytes published at the artifact path');
      expect(f.inspect()).toEqual(before);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance.correction_count).toBe(0);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b F3a strict narrowing: single-path postimage from a multi-path issued set grants only the affected subset',
  async () => {
    const f = await fixture({ readonlyPaths: ['AGENTS.md'], extraImplementationPaths: ['WRITER-SECOND.md'] });

    try {
      const c = f.captureInput({
        containedReviews: false,
        drift: true,
        changedPathsOverride: ['AGENT.sidecar.md'],
      });

      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);

      // The full issued set is not the affected set: it must deny before any
      // artifact write, leaving rows unchanged.
      const before = f.inspect();

      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md', 'WRITER-SECOND.md'])).toThrow();
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f);

      const execution = a2bAuthorize(f, ['AGENT.sidecar.md']),
        authority: unknown = JSON.parse(
          readFileSync(path.join(f.root, '.agent/work/stopped/correction-1-authorization.json'), 'utf8'),
        );

      expect(
        isObjectValue(authority) && authority !== null && 'allowed_paths' in authority ? authority.allowed_paths : null,
      ).toEqual(['AGENT.sidecar.md']);

      // Exact retry: affected subset returns the same execution; full set denies.
      const journalBeforeAuthorize = journalBeforeAuthorizeVersion(f);

      expect(
        f.store.retrieveCorrectiveAuthorization({
          identity: f.identity,
          attempt: 1,
          journal: journalBeforeAuthorize,
          stageIds: writerStageIds,
          implementationPaths: ['AGENT.sidecar.md'],
          userInstructionRef: 'fixture:writer-correction-owner',
        })?.engine_run_id,
      ).toBe(execution.engine_run_id);
      expect(() =>
        f.store.retrieveCorrectiveAuthorization({
          identity: f.identity,
          attempt: 1,
          journal: journalBeforeAuthorize,
          stageIds: writerStageIds,
          implementationPaths: ['AGENT.sidecar.md', 'WRITER-SECOND.md'],
          userInstructionRef: 'fixture:writer-correction-owner',
        }),
      ).toThrow();

      // First packet read passes; the file ticket is exactly the affected subset.
      a2bBuildPacket(f);

      const journalAfterAuthorize = currentJournal(f.ledger, 'stopped', 1),
        beforeTicket = completeHost(f.store.readHostStateSnapshot(f.identity));

      acquireLocalSourceWriterLease({
        repositoryRoot: f.root,
        config: f.config,
        store: f.store,
        identity: f.identity,
        nativeSessionHandle: f.input.nativeSessionHandle,
        stageId: 'develop_task',
        assignmentIndex: 0,
        expectedWork: beforeTicket.workVersion,
        expectedLedger: beforeTicket.ledgerVersion,
        expectedSessionJournal: { attempt: 1, version: journalAfterAuthorize.version },
      });
      expect(a2bTicket(f).active_resources.filter((resource) => resource.startsWith('file:'))).toEqual([
        'file:AGENT.sidecar.md',
      ]);

      const issued = await a2bIssueWave(f);
      expect(issued.status).toBe('wave_issued');
      await a2bCompleteCorrectiveWriter(f, 'Synthetic narrowing overwrite bytes\n');
      expect(readFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'utf8')).toBe('Synthetic narrowing overwrite bytes\n');
      expect(readFileSync(path.join(f.root, 'WRITER-SECOND.md'), 'utf8')).toBe(
        'Synthetic source preimage WRITER-SECOND.md',
      );

      await a2bDownstreamValidatorsPass(f);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);

test(
  'A2b gen-N retry-fail: a second writer FAIL after generation 1 is fenced at capture and admission',
  async () => {
    const f = await fixture();

    try {
      const c = f.captureInput({ containedReviews: false, recordedFailure: true });
      f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
      a2bReacquire(f);
      a2bAuthorize(f, ['AGENT.sidecar.md']);

      const journalAfterAuthorize = currentJournal(f.ledger, 'stopped', 1),
        beforeTicket = completeHost(f.store.readHostStateSnapshot(f.identity));

      acquireLocalSourceWriterLease({
        repositoryRoot: f.root,
        config: f.config,
        store: f.store,
        identity: f.identity,
        nativeSessionHandle: f.input.nativeSessionHandle,
        stageId: 'develop_task',
        assignmentIndex: 0,
        expectedWork: beforeTicket.workVersion,
        expectedLedger: beforeTicket.ledgerVersion,
        expectedSessionJournal: { attempt: 1, version: journalAfterAuthorize.version },
      });
      const issued = await a2bIssueWave(f);
      expect(issued.status).toBe('wave_issued');

      // The corrective writer fails again, recorded with zero changes.
      const journal = currentJournal(f.ledger, 'stopped', 1),
        item = at(journal.state.items, 0, 'Corrective writer item'),
        reservation = required(item.host_reservation, 'Corrective writer reservation'),
        summary = 'Synthetic corrective writer failed again before changing files';

      const observation: SessionObservation = {
        schema: 'VidaSessionObservation/v1',
        action_id: item.request.action_id,
        issue_id: required(item.issue_id, 'Corrective writer issue'),
        host_attempt_id: reservation.receipt.attempt.attempt_id,
        agent_id: 'synthetic-corrective-writer',
        tool_call_ref: 'local:synthetic-corrective-retry-fail',
        status: 'reported_failed',
        summary,
        output_digest: canonicalJsonDigest(summary),
        changed_paths: [],
        evidence_refs: ['local:synthetic-corrective-retry-fail'],
      };

      f.store.markWorkflowAttemptUncertain(reservation.receipt);
      f.ledger.report('stopped', 1, journal.version, observation);

      // A capture operation for the second FAIL fences at the gen-N base-run
      // join before any receipt or generation artifact is recorded.
      const hostNow = completeHost(f.store.readHostStateSnapshot(f.identity)),
        journalNow = currentJournal(f.ledger, 'stopped', 1),
        candidatePaths = journalNow.state.source_scope?.entries.map((entry) => entry.path) ?? ['AGENT.sidecar.md'],
        terminalCandidate = snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), candidatePaths),
        presence = (entry: (typeof terminalCandidate.entries)[number]) =>
          entry.exists
            ? {
                path: entry.path,
                presence: 'present' as const,
                sha256: required(entry.sha256, 'Gen-N terminal digest'),
                size: required(entry.bytes, 'Gen-N terminal size'),
              }
            : { path: entry.path, presence: 'absent' as const, sha256: null, size: null },
        sourceIoEndedAt = new Date().toISOString(),
        terminalInventory = {
          schema: 'StoppedSourceTerminalActorInventory/v1' as const,
          entries: terminalCandidate.entries.map(presence),
          actors: [
            {
              actor_id: observation.agent_id,
              in_scope_paths: [...hostNow.work.binding.implementation_paths].sort(),
              changed_paths: [],
            },
          ],
        },
        evidenceRef = '.agent/work/stopped/synthetic-terminal-gen2.json';

      writeJson(f.root, evidenceRef, {
        schema: 'RootObservedStoppedSource/v1',
        status: 'partial_stopped',
        actor: observation.agent_id,
        action_id: observation.action_id,
        issue_id: observation.issue_id,
        host_attempt_id: observation.host_attempt_id,
        observation_ref: evidenceRef,
        native_status: 'completed',
        source_turn_id: 'synthetic-gen2-turn',
        final_message_id: 'synthetic-gen2-final-message',
        current_tmp_only_turn_id: 'synthetic-gen2-maintenance-turn',
        owner_thread_id: f.input.nativeSessionHandle,
        source_io_ended_at: sourceIoEndedAt,
        terminal_inventory: terminalInventory,
      });

      const operation: StoppedCaptureOperation = {
        identity: f.identity,
        attempt: 1,
        expectedWork: hostNow.workVersion,
        expectedLedger: hostNow.ledgerVersion,
        expectedJournal: journalNow.version,
        nativeSessionHandle: f.input.nativeSessionHandle,
        observation,
        terminalEvidence: {
          schema: 'StoppedSourceTerminalEvidence/v1',
          native_actor: observation.agent_id,
          observation_ref: evidenceRef,
          owner_decision_ref: '.agent/work/stopped/synthetic-owner-manifest.json',
          terminal: 'partial_stopped',
        },
        candidateSnapshot: {
          schema: 'StoppedSourceDriftCandidate/v1',
          entries: terminalCandidate.entries.map(presence),
          source_io_ended_at: sourceIoEndedAt,
          terminal_inventory: terminalInventory,
          external_changes: [],
        },
      };

      const before = f.inspect();

      expect(() => f.store.captureStoppedSourceObservation({ ...operation, verifyCurrent: () => {} })).toThrow();
      expect(f.inspect()).toEqual(before);
      expect(() => a2bReacquire(f)).toThrow();
      expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
      expect(f.inspect()).toEqual(before);
      a2bGenerationFilesAbsent(f, 2);
      expect(completeHost(f.store.readHostStateSnapshot(f.identity)).work.lifecycle.assurance.correction_count).toBe(1);
    } finally {
      await f.close();
    }
  },
  60000,
  { sourceOnly: true },
);
