import { afterAll, describe, expect, setSystemTime, spyOn, test } from 'bun:test';
import assert from 'node:assert/strict';
import { Database } from 'bun:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import * as fs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runReconcileArtifacts } from '../bin/reconcile-artifacts.ts';
import { hasCompletedTerminalStage, historicalConfiguredContexts, main, run, writeDurable } from '../bin/run.ts';
import {
  acquireStorageReadAdmission,
  closeWorkspaceDatabaseWithAdmission,
  openAdmittedWorkspaceDatabase,
} from '../src/config/storage-read-admission.ts';
import { sessionBridgeDatabaseRelativePath, sessionHandoffDatabaseRelativePath } from '../src/config/project-paths.ts';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import type { CanonicalJsonObject, CanonicalJsonValue } from '../src/contracts/canonical-json-core.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';
import { deriveWorkspaceId, loadRuntimeConfig, runtimeConfigDigest } from '../src/index.ts';
import {
  type AgentRuntimeConfig,
  runtimePackageAccess,
  runtimePackageCodePaths,
} from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { type RuntimeInitializationReceipt } from '../src/config/initialization-record.js';
import { snapshotDeclaredSources, snapshotRuntimePackageSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { compareScopedSourceSnapshots } from '../src/orchestration/scoped-source-snapshot-comparison.ts';
import { MastraSessionBridge } from '../src/orchestration/mastra-session-bridge.ts';
import {
  HostStateStore,
  inspectHostWorkspaceDatabase,
  type StateVersion,
  type WorkIdentity,
  type WorkState,
} from '../src/host-state.ts';
import {
  MastraSessionLedger,
  openConfiguredMastraSessionLedger,
  sessionHandoffDatabasePath,
} from '../src/orchestration/persistent-session-handoff.ts';
import {
  finishWorkspaceDatabaseClose,
  withWorkspaceDatabaseCloseAsync,
  type DatabaseWorkOutcome,
} from '../src/config/workspace-database-raw.ts';
import { readSessionEngineSnapshot } from '../src/orchestration/session-engine-snapshot.ts';
import {
  parseSessionBridgeObservation,
  type SessionBridgeObservation,
} from '../src/orchestration/mastra-session-bridge-contract.ts';
import * as observedResearchActivation from '../src/orchestration/observed-research-activation.ts';
import { bindRuntimeInitialization } from '../src/runtime-initialization.ts';
import { completeOwnedCleanup } from '../tooling/owned-cleanup-completion.ts';
import { fixtureInitializationTemplates } from './helpers/runtime-initialization-fixture.js';
import { bindControlledRuntimeInitialization } from './helpers/controlled-runtime-initialization-fixture.js';
import { pauseReadonlyDispatchHostFixture } from './helpers/readonly-dispatch-host-fixture.js';
import {
  admittedInput,
  continuationState,
  createInitialSourceWorkFixture,
  expiredOwnerTime,
  issueInitialSourceFixtureWriter,
  prepareInitialSourceFrontier,
  workLease,
} from './helpers/initial-source-work-fixture.js';
import { prepareNativeUnnormalizedSynthesis } from './helpers/native-synthesis-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from './helpers/native-database-snapshot.ts';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from './helpers/failed-final-correction-fixture.ts';
import { markInitialSourceTimingPhase } from './helpers/initial-source-run-timing-diagnostic.ts';
import {
  parseJsonUnknown,
  parseTestRunPayload,
  requireIssuedActions,
  requireNextActions,
  requireRecord,
  requireStateVersion,
} from './helpers/run-entrypoint-test-support.ts';
import {
  bindConfiguredFrontierCurrentRuntimeEndpoint,
  seedFrontierHostFixture,
  withConfiguredFrontierHostFixture,
} from './helpers/configured-frontier-host-fixture.ts';
import {
  createPrewriterPreparationObservation,
  runSourcePrewriterPublicActions,
} from './helpers/public-prewriter-fixture.ts';
import type { DeliveredWorkContinuationRequest } from '../src/orchestration/delivered-work-continuation.ts';
import type { LocalWorkAdmissionInput } from '../src/orchestration/local-work-admission.ts';
import {
  createFixture,
  ownedMutationFixture,
  record,
  requireFixtureWorkState,
  requireTypedFunction,
  runSuccessfully,
  setupFixture,
  snapshotAuthorityFixture,
  teardownFixture,
} from './helpers/run-entrypoint-shared.ts';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const mutationMode = process.env.AGENT_RUNTIME_MUTATION_PART === 'bun';
const v8CoverageMode = process.env.AGENT_RUNTIME_V8_COVERAGE === '1';
const nativeCoverageMode = process.env.AGENT_RUNTIME_NATIVE_COVERAGE_MAIN === '1';

function isStateVersion(value: unknown): value is StateVersion {
  return (
    isRecord(value) &&
    isNumberValue(value.revision) &&
    Number.isSafeInteger(value.revision) &&
    value.revision > 0 &&
    isStringValue(value.digest) &&
    /^[a-f0-9]{64}$/.test(value.digest)
  );
}

if (mutationMode || v8CoverageMode || nativeCoverageMode) {
  const repositoryRoot = setupFixture();

  const common = [
    '--project-root',
    repositoryRoot,
    '--repository',
    'fixture-repository',
    '--project',
    'fixture-project',
    '--work-path',
    'agent-runtime-new',
    '--work-id',
    'work-17',
    '--attempt',
    '2',
    '--scope-digest',
    'a'.repeat(64),
    '--team',
    'default-development',
    '--kind',
    'research',
    '--intent',
    'information_research',
  ];

  afterAll(teardownFixture);

  const observeOwnedDatabaseLifetime = async (databasePath: string) => {
    const openedHandles = new Set<Database>();
    const closedHandles = new Set<Database>();
    const rawDatabase = await import('../src/config/workspace-database-raw.ts');
    const hostDatabase = await import('../src/host-state.ts');

    const track = (database: Database) => {
      if (path.resolve(database.filename) === databasePath) openedHandles.add(database);

      return database;
    };

    const originalOpen = rawDatabase.openUnadmittedWorkspaceDatabase;

    const openSpy = spyOn(rawDatabase, 'openUnadmittedWorkspaceDatabase').mockImplementation(
      (...parameters: Parameters<typeof originalOpen>) => track(originalOpen(...parameters)),
    );

    const originalHostOpen = hostDatabase.openHostStateDatabase;

    const hostOpenSpy = spyOn(hostDatabase, 'openHostStateDatabase').mockImplementation(
      (...parameters: Parameters<typeof originalHostOpen>) => track(originalHostOpen(...parameters)),
    );

    const originalClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

    requireTypedFunction<Database['close']>(originalClose, 'SQLite close method is unavailable');

    const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
      this: Database,
      ...parameters: Parameters<Database['close']>
    ) {
      originalClose.call(this, ...parameters);

      if (openedHandles.has(this)) closedHandles.add(this);
    });

    return {
      assertAllClosed(): void {
        expect(openedHandles.size).toBeGreaterThan(0);
        expect(closedHandles.size).toBe(openedHandles.size);
        expect([...openedHandles].every((database) => closedHandles.has(database))).toBe(true);
      },
      restore: (): void => {
        const errors: unknown[] = [];

        for (const spy of [closeSpy, openSpy, hostOpenSpy]) {
          try {
            spy.mockRestore();
          } catch (error) {
            errors.push(error);
          }
        }

        if (errors.length === 1) throw errors[0];

        if (errors.length > 1) throw new AggregateError(errors, 'Database lifetime observers could not both restore');
      },
    };
  };

  const initialSourceRunArguments = (
    sourceFixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>>,
  ): string[] => {
    const input = admittedInput(sourceFixture);
    const projectId = sourceFixture.identity.project_ids[0];
    assert.ok(projectId);

    return [
      '--project-root',
      sourceFixture.root,
      '--repository',
      sourceFixture.config.repository.repository_id,
      '--project',
      projectId,
      '--work-path',
      sourceFixture.documents[0],
      '--work-id',
      sourceFixture.identity.work_id,
      '--attempt',
      '1',
      '--scope-digest',
      sourceFixture.originalSource.digest,
      '--team',
      input.selection.team,
      '--kind',
      input.selection.kind,
      '--intent',
      input.selection.intent,
      '--workflow',
      'task_execution',
    ];
  };

  const researchFixtureSummary = (actionOrder: number, sourceDigest: string | null) => {
    assert.ok(sourceDigest);
    const sourceId = `fixture-source-${actionOrder}`;

    return JSON.stringify({
      schema: 'VidaResearchObservationOutput/v1',
      topic: `Public CLI research action ${actionOrder}`,
      objective: 'Inspect the fixture without changing code.',
      question: 'What does the fixture show?',
      source_refs: [
        {
          source_id: sourceId,
          source_kind: 'internal',
          locator: `AGENT.sidecar.md#fixture-${actionOrder}`,
          title: 'Fixture sidecar',
          claim: 'AC-CLI-1 SR-CLI-1: the fixture supports read-only research.',
          retrieved_at: '2026-10-07T00:00:00Z',
          version_or_date: '2026-10-07',
          independence_group: 'fixture',
          digest: sourceDigest,
        },
      ],
      findings: [
        {
          finding_id: `fixture-${actionOrder}`,
          statement: 'The fixture source is present.',
          source_ids: [sourceId],
          evidence_class: 'Code',
          status: 'confirmed',
        },
      ],
      uncertainties: [],
      conflicts: [],
      evidence_classes: ['Code'],
      br_ids: [],
      sr_ids: ['SR-CLI-1'],
      ac_ids: ['AC-CLI-1'],
      gap_ids: [],
      options: [
        {
          option_id: 'retain',
          label: 'Retain evidence',
          description: 'Preserve the read-only finding.',
          evidence_refs: [sourceId],
        },
      ],
      recommendation: {
        option_id: 'retain',
        rationale: 'The fixture source supports the finding.',
        evidence_refs: [sourceId],
      },
      completeness: {
        status: 'pass',
        required_questions: ['What does the fixture show?'],
        answered_questions: ['What does the fixture show?'],
        missing_questions: [],
        material_gaps: [],
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'not_required',
          live_check: null,
        },
      },
      readiness: 'informational',
    });
  };

  const prepareMutationIntake = (
    args: readonly string[],
    config: AgentRuntimeConfig,
    options: { readonly sourcePath?: string; readonly risk?: 'low' | 'medium' | 'high' } = {},
  ) => {
    const valueAfter = (flag: string) => {
      const index = args.indexOf(flag);
      const value = args[index + 1];

      if (index < 0 || !value) throw new Error(`Mutation fixture is missing ${flag}.`);

      return value;
    };

    const root = valueAfter('--project-root');
    const workId = valueAfter('--work-id');
    const projectId = valueAfter('--project');
    const project = config.projects.find((candidate) => candidate.project_id === projectId);

    if (!project) throw new Error(`Mutation fixture project is missing: ${projectId}`);
    const projectRoot = path.resolve(root, project.project_root);
    const sourcePath = options.sourcePath ?? path.relative(root, path.join(projectRoot, 'mutation-fixture-source.md'));
    const sourceAbsolutePath = path.resolve(root, sourcePath);

    if (!sourceAbsolutePath.startsWith(`${path.resolve(root)}${path.sep}`))
      throw new Error('Mutation fixture source must be inside the repository root.');
    mkdirSync(path.dirname(sourceAbsolutePath), { recursive: true });

    if (!existsSync(sourceAbsolutePath)) writeFileSync(sourceAbsolutePath, '# Public CLI mutation fixture source\n');
    const source = snapshotDeclaredSources(requireSafeRepositoryAccess(root), [sourcePath]);
    const sourceEntry = source.entries[0];

    if (!sourceEntry) throw new Error('Mutation fixture source snapshot entry is missing');
    const workDir = path.join(root, '.agent', 'work', workId);
    mkdirSync(workDir, { recursive: true });
    const relative = (name: string) => `.agent/work/${workId}/${name}`;
    const runtimePaths = runtimePackageCodePaths(config.runtime.bundle);

    const scope = {
      schema: 'ImplementationScope/v1',
      scope_id: `scope-${workId}`,
      work_id: workId,
      source_revision: source.digest,
      ac_ids: ['AC-CLI-1'],
      allowed_paths: [sourcePath],
      implementation_paths: [sourcePath],
      documentation_paths: [],
      changed_symbols: [],
      non_goals: ['Source mutation'],
      acceptance_trace: ['AC-CLI-1'],
      behavior_trace: ['SR-CLI-1'],
      test_trace: ['Public CLI mutation fixture'],
      diagnostic_trace: ['Fixture'],
      attribution: { thread_id: 'mutation-native-session', pointer: relative('intake.json') },
      owner: 'fixture',
      created_at: new Date().toISOString(),
    };

    const acceptance = {
      schema: 'AcceptanceManifest/v1',
      id: `acceptance-${workId}`,
      version: 1,
      ac_ids: scope.ac_ids,
      source: sourcePath,
      scope: scope.scope_id,
      source_revision: source.digest,
      contracts: [
        {
          id: 'AC-CLI-1',
          definition: 'Keep public CLI state and report handling bound to this admitted attempt.',
          sr: 'SR-CLI-1',
          evidence: ['fixture'],
        },
      ],
    };

    const workItem: LocalWorkAdmissionInput['workItem'] = {
      schema: 'WorkItem/v1',
      id: workId,
      provider: 'local',
      provider_type: 'Research',
      canonical_kind: 'research',
      intent: 'information_research',
      project_id: projectId,
      title: 'Public CLI mutation fixture',
      description: 'Exercise the public CLI with explicitly admitted work.',
      risk_flags: [],
      labels: [],
    };

    const intake = {
      schema: 'VidaLocalSessionIntake/v1',
      native_session_handle: 'mutation-native-session',
      work_item: workItem,
      scope_path: relative('scope.json'),
      acceptance_path: relative('acceptance.json'),
      runtime_code_paths: runtimePaths,
      route: 'R2',
      risk: options.risk ?? 'low',
      change_kind: 'fix',
    };

    writeFileSync(path.join(workDir, 'scope.json'), record(scope));
    writeFileSync(path.join(workDir, 'acceptance.json'), record(acceptance));
    const intakePath = path.join(workDir, 'intake.json');
    writeFileSync(intakePath, record(intake));
    const admittedArgs = args.map((value, index) => (args[index - 1] === '--scope-digest' ? source.digest : value));

    return {
      args: admittedArgs,
      admissionArgs: [...admittedArgs, '--intake', intakePath],
      nativeSessionHandle: intake.native_session_handle,
      sourceEntry,
      runtimePaths,
    };
  };

  describe('vida-agent run mutation path', () => {
    test('rejects missing scope and duplicate or excessive derived scope paths', async () => {
      const args = [...common, '--workflow', 'information_research_light'];
      args.splice(args.indexOf('--scope-digest'), 2);

      const cases: readonly (readonly [string[], string, string])[] = [
        [[], 'GAP-VIDA-RUN-CLI-001', 'All launcher arguments are required.'],
        [
          ['--scope-path', 'source.ts', '--inspect', 'true'],
          'GAP-VIDA-RUN-CLI-001',
          'All launcher arguments are required.',
        ],
        [
          ['--scope-path', 'source.ts', '--scope-path', 'source.ts'],
          'GAP-VIDA-RUN-CLI-003',
          'Scope paths must be unique and bounded.',
        ],
        [
          Array.from({ length: 513 }, (_, index) => ['--scope-path', `source-${index}.ts`]).flat(),
          'GAP-VIDA-RUN-CLI-003',
          'Scope paths must be unique and bounded.',
        ],
      ];

      for (const [options, code, message] of cases) {
        await Promise.resolve(expect(run([...args, ...options])).rejects.toMatchObject({ code, message }));
      }
    });

    test('rejects unsafe roots and identifiers before reading project authority', async () => {
      const args = [...common, '--workflow', 'information_research_light'];

      const withValue = (key: string, value: string): string[] =>
        args.map((entry, index) => (args[index - 1] === key ? value : entry));

      const invalidArguments: readonly (readonly [string[], string])[] = [
        [withValue('--project-root', 'relative-root'), 'GAP-VIDA-RUN-CLI-002'],
        [withValue('--project-root', path.join(tmpdir(), `vida-run-absent-${randomUUID()}`)), 'GAP-VIDA-RUN-CLI-004'],
        [withValue('--repository', 'Uppercase'), 'GAP-VIDA-RUN-CLI-003'],
        [withValue('--project', 'invalid_project'), 'GAP-VIDA-RUN-CLI-003'],
        [withValue('--work-id', 'unsafe/id'), 'GAP-VIDA-RUN-CLI-003'],
        [withValue('--attempt', '0'), 'GAP-VIDA-RUN-CLI-003'],
        [withValue('--scope-digest', 'z'.repeat(64)), 'GAP-VIDA-RUN-CLI-003'],
      ];

      for (const [candidate, code] of invalidArguments) {
        await Promise.resolve(expect(run(candidate)).rejects.toMatchObject({ code }));
      }
    });

    test('rejects invalid initialization status and an escaping work path without creating work', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-context-'));
      let completed = false;

      try {
        const { args, config, initialization, initializationPath } = createFixture(root);
        writeFileSync(initializationPath, record({ ...initialization, workspace_binding_status: 'unknown' }));
        const deniedReceipt = readFileSync(initializationPath);

        const scopePath = path.join(root, 'AGENTS.md'),
          scopeBefore = readFileSync(scopePath);

        const derivedScopeArgs = [...args];
        derivedScopeArgs.splice(derivedScopeArgs.indexOf('--scope-digest'), 2);
        derivedScopeArgs.push('--scope-path', 'AGENTS.md');

        for (const candidate of [
          args,
          derivedScopeArgs,
          ['--project-root', root, '--task-source-operation', 'inspect', '--task-source-request', 'request.json'],
          [
            '--project-root',
            root,
            '--task-source-operation',
            'report',
            '--task-source-request',
            'request.json',
            '--task-source-report',
            'report.json',
          ],
        ]) {
          await Promise.resolve(
            expect(run(candidate)).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CONTEXT-001',
              message: 'Runtime initialization authority is unavailable.',
            }),
          );
          expect(readFileSync(initializationPath)).toEqual(deniedReceipt);
          expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
        }

        expect(readFileSync(scopePath)).toEqual(scopeBefore);
        expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);

        const fileRoot = args.map((entry, index) =>
          args[index - 1] === '--project-root' ? initializationPath : entry,
        );

        await Promise.resolve(
          expect(run(fileRoot)).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CLI-004',
            message: 'The project root must be an existing canonical directory.',
          }),
        );
        expect(readFileSync(initializationPath)).toEqual(deniedReceipt);
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
        writeFileSync(initializationPath, record(initialization));
        const escaping = args.map((entry, index) => (args[index - 1] === '--work-path' ? '../escape' : entry));
        await Promise.resolve(
          expect(run(escaping)).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'The work path is not bound to the selected project context.',
          }),
        );
        expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
        completed = true;
      } finally {
        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed run refusal fixture: ${root}\n`);
      }
    });

    test('requires current Host Work before starting a configured workflow', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-no-work-'));
      let completed = false;

      try {
        const { args, config } = createFixture(root);
        const databasePath = sessionHandoffDatabasePath(root, config);
        expect(existsSync(databasePath)).toBe(false);
        await Promise.resolve(
          expect(run(args)).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Current admitted Work is unavailable for workflow execution.',
          }),
        );
        expect(existsSync(databasePath)).toBe(true);

        const after = inspectHostWorkspaceDatabase(
          root,
          path.relative(root, databasePath),
          deriveWorkspaceId(config.repository.repository_id, root),
        );

        expect(after.work).toEqual([]);
        expect(after.journals).toEqual([]);
        expect(after.admission_attempts).toEqual([]);
        completed = true;
      } finally {
        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed run missing-Host fixture: ${root}\n`);
      }
    });

    for (const risk of ['medium', 'high'] as const) {
      test(`accepts ${risk} lifecycle risk on admitted workflow work`, async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'vida-run-lifecycle-risk-'));
        const fixture = ownedMutationFixture(root, 30_000);
        let completed = false;

        try {
          const { args, config } = createFixture(root);
          const admitted = prepareMutationIntake(args, config, { risk });
          expect(fixture.invoke(admitted.admissionArgs).status).toBe('prepared');
          completed = true;
        } finally {
          if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
          else
            process.stderr.write(
              `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} ${risk}-risk run fixture: ${root}\n`,
            );
        }
      }, 30_000);
    }

    test('CLI rejects a changed scope after component preparation without issuing its wave', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-persisted-'));
      const fixture = ownedMutationFixture(root, 30_000);
      let completed = false;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config);
        const prepared = parseTestRunPayload(await runSuccessfully(admitted.admissionArgs));
        expect(prepared.status).toBe('prepared');
        expect(requireIssuedActions(prepared)).toEqual([]);
        const nextActions = requireNextActions(prepared);
        expect(nextActions.length).toBeGreaterThan(0);
        const databaseRelativePath = path.relative(root, sessionHandoffDatabasePath(root, config));
        const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
        const before = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        expect(before.work).toHaveLength(1);
        expect(before.journals).toHaveLength(1);
        const journal = before.journals[0];
        assert.ok(journal);
        expect(journal.version).toEqual(requireStateVersion(prepared.state_version));
        expect(
          journal.state.items.map((item) => ({
            action_id: item.request.action_id,
            issue_id: item.issue_id,
            observation: item.observation,
          })),
        ).toEqual(
          nextActions.map((item) => ({
            action_id: item.request.action_id,
            issue_id: null,
            observation: null,
          })),
        );

        const changed = admitted.args.map((entry, index) =>
          admitted.args[index - 1] === '--scope-digest' ? 'b'.repeat(64) : entry,
        );

        const preparedVersion = requireStateVersion(prepared.state_version);
        expect(
          fixture.invoke(
            [
              ...changed,
              '--expected-revision',
              String(preparedVersion.revision),
              '--expected-digest',
              preparedVersion.digest,
              '--issue-wave',
              'true',
            ],
            1,
          ),
        ).toMatchObject({
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message:
            'The requested project context could not be bound. Next action: inspect the exact work and check its issued contract before retrying.',
        });
        expect(requireStateVersion(fixture.invoke(admitted.args).state_version)).toEqual(preparedVersion);
        const after = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        expect(after.work).toEqual(before.work);
        expect(after.journals).toEqual(before.journals);
        completed = true;
      } finally {
        if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
        else
          process.stderr.write(
            `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture: ${root}\n`,
          );
      }
    }, 30_000);

    test('rejects incomplete selector authority before project context', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-selector-'));
      let completed = false;

      try {
        mkdirSync(path.join(root, '.agent', 'cutover'), { recursive: true });
        writeFileSync(path.join(root, '.agent', 'cutover', 'incomplete'), 'x');

        const args = [...common].map((value, index) =>
          common[index - 1] === '--project-root'
            ? root
            : common[index - 1] === '--work-id'
              ? `mutation-run-${randomUUID()}`
              : value,
        );

        await Promise.resolve(
          expect(run([...args, '--workflow', 'information_research_light'])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
          }),
        );
        const selectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
        const selectorBytes = Buffer.from(record({ schema: 'ActiveRuntimeSelector/v1' }));
        writeFileSync(selectorPath, selectorBytes);
        await Promise.resolve(
          expect(run([...args, '--workflow', 'information_research_light'])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message: 'Active selector fields are invalid.',
          }),
        );
        expect(readFileSync(selectorPath)).toEqual(selectorBytes);
        expect(readdirSync(path.join(root, '.agent', 'cutover'))).toEqual(['incomplete']);
        completed = true;
      } finally {
        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed run refusal fixture: ${root}\n`);
      }
    });

    test('rejects independent repository and requested-project drift before creating state', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-identity-'));
      let completed = false;

      try {
        const { args, initialization, initializationPath } = createFixture(root);

        const withRepository = (repository: string) =>
          args.map((value, index) => (args[index - 1] === '--repository' ? repository : value));

        const cases = [
          {
            initialization,
            args: withRepository('other-repository'),
            message: 'Runtime initialization repository identity is stale.',
          },
          {
            initialization: { ...initialization, repository_id: 'other-repository' },
            args: withRepository('other-repository'),
            message: 'Runtime initialization repository identity is stale.',
          },
          {
            initialization,
            args: [...args, '--project', 'foreign-project'],
            message: 'The project context is not bound to the requested identity.',
          },
        ];

        for (const entry of cases) {
          writeFileSync(initializationPath, record(entry.initialization));
          await Promise.resolve(
            expect(run(entry.args)).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CONTEXT-001',
              message: entry.message,
            }),
          );
          expect(existsSync(path.join(root, '.agent', 'work'))).toBe(false);
        }

        completed = true;
      } finally {
        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed run refusal fixture: ${root}\n`);
      }
    });

    test('accepts the same configured project set in either receipt order', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-project-set-'));
      const fixture = ownedMutationFixture(root, 30_000);
      let completed = false;

      try {
        const { args, initialization, initializationPath, config } = createFixture(root, 'agent-runtime-new', true);
        const admitted = prepareMutationIntake(args, config);
        expect(initialization.project_ids).toEqual(['alpha-project', 'mutation-project']);
        const prepared = parseTestRunPayload(await runSuccessfully(admitted.admissionArgs));
        expect(prepared.status).toBe('prepared');
        expect(requireIssuedActions(prepared)).toEqual([]);
        writeFileSync(
          initializationPath,
          record({ ...initialization, project_ids: [...initialization.project_ids].reverse() }),
        );

        const secondArgs = args.map((value, index) =>
          args[index - 1] === '--work-id' ? `mutation-run-${randomUUID()}` : value,
        );

        const secondAdmitted = prepareMutationIntake(secondArgs, config);
        expect(fixture.invoke(secondAdmitted.admissionArgs).status).toBe('prepared');
        completed = true;
      } finally {
        if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
        else
          process.stderr.write(
            `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture: ${root}\n`,
          );
      }
    }, 30_000);

    test('closes the intake ledger when a secondary project path profile fails', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-project-set-close-'));
      const fixture = ownedMutationFixture(root, 30_000);
      let completed = false;

      try {
        const { args, initialization, initializationPath, config } = createFixture(root, 'agent-runtime-new', true);

        if (config.schema !== 'AgentRuntimeConfig/v1') throw new Error('Fixture requires a v1 runtime config');
        const defaultTeam = config.teams['default-development'];
        assert.ok(defaultTeam);
        const missingPolicyPath = 'docs/agent-instructions/unavailable-alpha-policy.v1.json';

        const secondaryProfileFailure: AgentRuntimeConfig = {
          ...config,
          teams: {
            ...config.teams,
            'default-development': {
              ...defaultTeam,
              allowed_projects: [...defaultTeam.allowed_projects, 'alpha-project'],
            },
          },
          projects: config.projects.map((project) =>
            project.project_id === 'alpha-project'
              ? {
                  ...project,
                  path_overrides: {
                    ...project.path_overrides,
                    documentation_policy_path: missingPolicyPath,
                  },
                }
              : project,
          ),
        };

        writeFileSync(path.join(root, 'agent-runtime.config.v1.yaml'), record(secondaryProfileFailure));
        const activeConfig = loadRuntimeConfig(root);
        expect(
          activeConfig.projects.find((project) => project.project_id === 'alpha-project')?.path_overrides
            ?.documentation_policy_path,
        ).toBe(missingPolicyPath);
        writeFileSync(
          initializationPath,
          record({ ...initialization, config_digest: runtimeConfigDigest(activeConfig) }),
        );
        const admitted = prepareMutationIntake([...args, '--project', 'alpha-project'], activeConfig);
        await Promise.resolve(
          expect(run(admitted.admissionArgs)).rejects.toMatchObject({
            code: 'GAP-RTNEW-PATH-PROFILE-001',
            message: `GAP-RTNEW-PATH-PROFILE-001: path documentation_policy_path is unavailable: ${missingPolicyPath}`,
          }),
        );
        const databaseRelativePath = path.relative(root, sessionHandoffDatabasePath(root, activeConfig));

        const afterFailure = inspectHostWorkspaceDatabase(
          root,
          databaseRelativePath,
          deriveWorkspaceId(activeConfig.repository.repository_id, root),
        );

        expect({
          work: afterFailure.work,
          journals: afterFailure.journals,
          attempts: afterFailure.admission_attempts,
        }).toEqual({ work: [], journals: [], attempts: [] });
        expect(existsSync(path.join(root, missingPolicyPath))).toBe(false);
        completed = true;
      } finally {
        if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
        else
          process.stderr.write(
            `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} project-set close fixture: ${root}\n`,
          );
      }
    }, 30_000);

    test('rejects unreadable and malformed caller intake before Host database creation', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-before-db-'));
      const deadline = performance.now() + 5_000;
      let completed = false;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config);
        const originalIntakePath = admitted.admissionArgs[admitted.admissionArgs.indexOf('--intake') + 1];
        assert.ok(originalIntakePath);

        const originalIntake = requireRecord(
          JSON.parse(readFileSync(originalIntakePath, 'utf8')),
          'valid intake fixture',
        );

        const intakeDir = path.dirname(originalIntakePath);

        const cases: readonly { readonly name: string; readonly bytes?: Buffer }[] = [
          { name: 'missing' },
          { name: 'unreadable-json', bytes: Buffer.from('{') },
          { name: 'schema-invalid', bytes: Buffer.from(record({ ...originalIntake, schema: 'Wrong/v1' })) },
        ];

        for (const [index, entry] of cases.entries()) {
          const intakePath = path.join(intakeDir, `caller-${index}-${entry.name}.json`);

          if (entry.bytes) writeFileSync(intakePath, entry.bytes);
          else expect(existsSync(intakePath)).toBe(false);
          await Promise.resolve(
            expect(run([...admitted.args, '--intake', intakePath])).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CONTEXT-001',
              message: 'The local session intake is invalid.',
            }),
          );
          expect(existsSync(sessionHandoffDatabasePath(root, config))).toBe(false);
        }

        completed = true;
      } finally {
        if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed or over-budget early intake fixture: ${root}\n`);
      }
    }, 5_000);

    test('closes an empty admission ledger for a valid intake with foreign Work identity', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-identity-'));
      const deadline = performance.now() + 5_000;
      let completed = false;
      let restoreDatabaseCloseSpy: (() => void) | undefined;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config);
        const originalIntakePath = admitted.admissionArgs[admitted.admissionArgs.indexOf('--intake') + 1];
        assert.ok(originalIntakePath);

        const originalIntake = requireRecord(
          JSON.parse(readFileSync(originalIntakePath, 'utf8')),
          'valid intake fixture',
        );

        const workItem = requireRecord(originalIntake.work_item, 'valid intake work item');
        const mismatchedPath = path.join(path.dirname(originalIntakePath), 'caller-identity-mismatch.json');
        writeFileSync(
          mismatchedPath,
          record({ ...originalIntake, work_item: { ...workItem, id: 'other-admitted-work' } }),
        );
        const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
        const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
        restoreDatabaseCloseSpy = databaseLifetime.restore;
        await Promise.resolve(
          expect(run([...admitted.args, '--intake', mismatchedPath])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Intake identity differs from current configured work.',
          }),
        );
        restoreDatabaseCloseSpy();
        restoreDatabaseCloseSpy = undefined;
        databaseLifetime.assertAllClosed();

        const after = inspectHostWorkspaceDatabase(
          root,
          path.relative(root, databasePath),
          deriveWorkspaceId(config.repository.repository_id, root),
        );

        expect({
          work: after.work,
          journals: after.journals,
          attempts: after.admission_attempts,
        }).toEqual({ work: [], journals: [], attempts: [] });
        completed = true;
      } finally {
        restoreDatabaseCloseSpy?.();

        if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed or over-budget intake identity fixture: ${root}\n`);
      }
    }, 5_000);

    test('closes admitted ownership validation after intake changes between public reads', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-owned-intake-drift-'));
      const deadline = performance.now() + 5_000;
      let completed = false;
      let primaryFailure: { error: unknown } | undefined;
      let restoreRead: (() => void) | undefined;
      let restoreLifetime: (() => void) | undefined;
      let restoreIntake: (() => void) | undefined;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config);
        const prepared = parseTestRunPayload(await run(admitted.admissionArgs));
        expect(prepared.status).toBe('prepared');
        const databasePath = sessionHandoffDatabasePath(root, config);
        const databaseRelativePath = path.relative(root, databasePath);
        const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
        const before = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        const work = before.work[0];
        assert.ok(work?.state.lease);
        const intake = work.state.artifacts.find((entry) => entry.artifact_id === 'local-session-intake');
        assert.ok(intake);
        const intakeFile = path.join(root, intake.path);
        const intakeBytes = readFileSync(intakeFile);
        restoreIntake = () => writeFileSync(intakeFile, intakeBytes);
        const lifetime = await observeOwnedDatabaseLifetime(databasePath);
        restoreLifetime = lifetime.restore;
        const execution = await import('../src/orchestration/admitted-session-execution.ts');
        const originalRead = execution.readAdmittedSessionIntake;
        let driftObserved = false;

        const readSpy = spyOn(execution, 'readAdmittedSessionIntake').mockImplementation(
          (...parameters: Parameters<typeof originalRead>) => {
            if (parameters[0] === root) {
              driftObserved = true;
              writeFileSync(intakeFile, Buffer.concat([intakeBytes, Buffer.from('\n')]));
            }

            return originalRead(...parameters);
          },
        );

        restoreRead = () => readSpy.mockRestore();
        await assert.rejects(run(admitted.args), { message: 'admitted local session intake changed' });
        expect(driftObserved).toBe(true);
        lifetime.assertAllClosed();
        restoreRead();
        restoreRead = undefined;
        restoreIntake();
        restoreIntake = undefined;
        expect(readFileSync(intakeFile).equals(intakeBytes)).toBe(true);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(before);
        const resumed = parseTestRunPayload(await run(admitted.args));
        expect(resumed.status).toBe('resumed');
        expect(resumed.state_version).toEqual(prepared.state_version);
        expect(requireNextActions(resumed)).toEqual(requireNextActions(prepared));
        lifetime.assertAllClosed();
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(before);
        expect(performance.now()).toBeLessThan(deadline - 250);
        completed = true;
      } catch (error) {
        primaryFailure = { error };
        throw error;
      } finally {
        completeOwnedCleanup(
          [
            () => {
              restoreRead?.();
              restoreRead = undefined;
            },
            () => {
              restoreIntake?.();
              restoreIntake = undefined;
            },
            () => {
              restoreLifetime?.();
              restoreLifetime = undefined;
            },
            () => {
              if (completed && !restoreRead && !restoreIntake && !restoreLifetime && performance.now() < deadline - 250)
                rmSync(root, { recursive: true, force: true });
              else process.stderr.write(`Retained failed or over-budget owned intake drift fixture: ${root}\n`);
            },
          ],
          primaryFailure,
        );
      }
    }, 5_000);

    test('closes admission after the caller intake changes between public reads', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-toctou-'));
      const deadline = performance.now() + 5_000;
      let completed = false;
      let primaryFailed = false;
      let primaryError: unknown;
      let restoreDatabaseCloseSpy: (() => void) | undefined;
      let restoreHandoffSpy: (() => void) | undefined;
      let originalIntakeBytes: Buffer | undefined;
      let callerPath: string | undefined;
      let intakeRestored = false;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config);
        const candidatePath = admitted.admissionArgs[admitted.admissionArgs.indexOf('--intake') + 1];
        assert.ok(candidatePath);
        const callerIntakePath: string = candidatePath;
        callerPath = callerIntakePath;
        const savedIntakeBytes = readFileSync(callerIntakePath);
        originalIntakeBytes = savedIntakeBytes;
        const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
        const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
        restoreDatabaseCloseSpy = databaseLifetime.restore;

        const handoff = await import('../src/orchestration/persistent-session-handoff.ts');
        const originalOpen = handoff.openConfiguredMastraSessionLedger;
        let changedCallerIntake = false;

        const openSpy = spyOn(handoff, 'openConfiguredMastraSessionLedger').mockImplementation(
          (...parameters: Parameters<typeof originalOpen>) => {
            const ledger = originalOpen(...parameters);

            if (!changedCallerIntake && parameters[0] === root) {
              changedCallerIntake = true;
              writeFileSync(callerIntakePath, Buffer.from('{'));
            }

            return ledger;
          },
        );

        restoreHandoffSpy = () => openSpy.mockRestore();

        await Promise.resolve(
          expect(run(admitted.admissionArgs)).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'The local session intake is invalid.',
          }),
        );
        expect(changedCallerIntake).toBe(true);
        databaseLifetime.assertAllClosed();
        writeFileSync(callerIntakePath, savedIntakeBytes);
        expect(readFileSync(callerIntakePath).equals(savedIntakeBytes)).toBe(true);
        intakeRestored = true;
        restoreDatabaseCloseSpy?.();
        restoreDatabaseCloseSpy = undefined;
        restoreHandoffSpy?.();
        restoreHandoffSpy = undefined;

        const after = inspectHostWorkspaceDatabase(
          root,
          path.relative(root, databasePath),
          deriveWorkspaceId(config.repository.repository_id, root),
        );

        expect({
          work: after.work,
          journals: after.journals,
          attempts: after.admission_attempts,
        }).toEqual({ work: [], journals: [], attempts: [] });
        completed = true;
      } catch (error) {
        primaryFailed = true;
        primaryError = error;
      }

      const flatErrors: unknown[] = [];

      if (primaryFailed) flatErrors.push(primaryError);

      try {
        if (!intakeRestored && callerPath && originalIntakeBytes) {
          writeFileSync(callerPath, originalIntakeBytes);
          expect(readFileSync(callerPath).equals(originalIntakeBytes)).toBe(true);
          intakeRestored = true;
        }
      } catch (error) {
        flatErrors.push(error);
      }

      try {
        restoreDatabaseCloseSpy?.();
      } catch (error) {
        flatErrors.push(error);
      }

      try {
        restoreHandoffSpy?.();
      } catch (error) {
        flatErrors.push(error);
      }

      if (completed && flatErrors.length === 0 && performance.now() < deadline - 250) {
        try {
          rmSync(root, { recursive: true, force: true });
        } catch (error) {
          flatErrors.push(error);
        }
      } else process.stderr.write(`Retained failed or over-budget intake TOCTOU fixture: ${root}\n`);

      if (flatErrors.length === 1) throw flatErrors[0];

      if (flatErrors.length > 1) throw new AggregateError(flatErrors, 'Intake TOCTOU case and cleanup failed');
    }, 5_000);

    test('closes admission when recording a valid intake attempt fails', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-intake-attempt-close-'));
      const deadline = performance.now() + 5_000;
      let completed = false;
      let restoreAdmissionSpy: (() => void) | undefined;
      let restoreDatabaseCloseSpy: (() => void) | undefined;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config);
        const workId = args[args.indexOf('--work-id') + 1];
        assert.ok(workId);
        const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
        const failure = new Error('injected valid admission-attempt write failure');
        let failureInjected = false;

        const originalRecord: unknown = Object.getOwnPropertyDescriptor(
          HostStateStore.prototype,
          'recordAdmissionAttempt',
        )?.value;

        requireTypedFunction<HostStateStore['recordAdmissionAttempt']>(
          originalRecord,
          'recordAdmissionAttempt method is unavailable',
        );

        const admissionSpy = spyOn(HostStateStore.prototype, 'recordAdmissionAttempt').mockImplementation(function (
          this: HostStateStore,
          ...parameters: Parameters<HostStateStore['recordAdmissionAttempt']>
        ) {
          if (!failureInjected && parameters[0] === workId) {
            failureInjected = true;
            throw failure;
          }

          return originalRecord.call(this, ...parameters);
        });

        restoreAdmissionSpy = () => admissionSpy.mockRestore();
        const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
        restoreDatabaseCloseSpy = databaseLifetime.restore;

        await Promise.resolve(expect(run(admitted.admissionArgs)).rejects.toBe(failure));
        expect(failureInjected).toBe(true);
        restoreAdmissionSpy();
        restoreAdmissionSpy = undefined;
        restoreDatabaseCloseSpy();
        restoreDatabaseCloseSpy = undefined;
        databaseLifetime.assertAllClosed();

        const after = inspectHostWorkspaceDatabase(
          root,
          path.relative(root, databasePath),
          deriveWorkspaceId(config.repository.repository_id, root),
        );

        expect({
          work: after.work,
          journals: after.journals,
          attempts: after.admission_attempts,
        }).toEqual({ work: [], journals: [], attempts: [] });
        completed = true;
      } finally {
        restoreAdmissionSpy?.();
        restoreDatabaseCloseSpy?.();

        if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed or over-budget admission-attempt fixture: ${root}\n`);
      }
    }, 5_000);

    test('closes both owned ledgers when a shape-valid correction plan belongs to other work', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-correction-refusal-'));
      const deadline = performance.now() + 5_000;
      let completed = false;
      let restoreDatabaseCloseSpy: (() => void) | undefined;

      try {
        const { args, config } = createFixture(root);
        const planPath = path.join(root, 'caller-correction-plan.json');
        writeFileSync(
          planPath,
          record({
            schema: 'CorrectiveExecutionPlan/v1',
            work_id: 'other-admitted-work',
            attempt: 1,
            stage_ids: ['develop_task'],
            user_instruction_ref: 'fixture:caller-correction-plan',
            preparation_path: '.agent/work/other-admitted-work/preparation.json',
          }),
        );
        const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
        const databaseLifetime = await observeOwnedDatabaseLifetime(databasePath);
        restoreDatabaseCloseSpy = databaseLifetime.restore;
        await Promise.resolve(
          expect(
            run([...args, '--correct', planPath, '--expected-revision', '1', '--expected-digest', 'a'.repeat(64)]),
          ).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Correction plan belongs to another work or attempt.',
          }),
        );
        restoreDatabaseCloseSpy();
        restoreDatabaseCloseSpy = undefined;
        databaseLifetime.assertAllClosed();

        const after = inspectHostWorkspaceDatabase(
          root,
          path.relative(root, databasePath),
          deriveWorkspaceId(config.repository.repository_id, root),
        );

        expect({
          work: after.work,
          journals: after.journals,
          attempts: after.admission_attempts,
        }).toEqual({ work: [], journals: [], attempts: [] });
        completed = true;
      } finally {
        restoreDatabaseCloseSpy?.();

        if (completed && performance.now() < deadline - 250) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed or over-budget correction refusal fixture: ${root}\n`);
      }
    }, 5_000);

    test('closes the intake ledger when the admission Host snapshot read fails', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-admission-snapshot-close-'));
      let completed = false;
      let restoreSnapshotSpy: (() => void) | undefined;
      let restoreDatabaseCloseSpy: (() => void) | undefined;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config);
        const workId = args[args.indexOf('--work-id') + 1];
        assert.ok(workId);
        const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
        const failure = new Error('injected admission Host snapshot read failure');
        let snapshotFailureInjected = false;

        const originalRead: unknown = Object.getOwnPropertyDescriptor(
          HostStateStore.prototype,
          'readHostStateSnapshot',
        )?.value;

        requireTypedFunction<HostStateStore['readHostStateSnapshot']>(
          originalRead,
          'readHostStateSnapshot method is unavailable',
        );

        const snapshotSpy = spyOn(HostStateStore.prototype, 'readHostStateSnapshot').mockImplementation(function (
          this: HostStateStore,
          identity: WorkIdentity,
        ) {
          if (!snapshotFailureInjected && identity.work_id === workId) {
            snapshotFailureInjected = true;
            throw failure;
          }

          return originalRead.call(this, identity);
        });

        restoreSnapshotSpy = () => snapshotSpy.mockRestore();
        const originalClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

        requireTypedFunction<Database['close']>(originalClose, 'SQLite close method is unavailable');
        const closedDatabasePaths: string[] = [];

        const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
          this: Database,
          ...parameters: Parameters<Database['close']>
        ) {
          const filename = path.resolve(this.filename);
          originalClose.call(this, ...parameters);

          if (filename === databasePath) closedDatabasePaths.push(filename);
        });

        restoreDatabaseCloseSpy = () => closeSpy.mockRestore();

        await Promise.resolve(expect(run(admitted.admissionArgs)).rejects.toBe(failure));
        expect(snapshotFailureInjected).toBe(true);
        expect(closedDatabasePaths).toEqual([databasePath]);

        restoreSnapshotSpy();
        restoreSnapshotSpy = undefined;
        restoreDatabaseCloseSpy();
        restoreDatabaseCloseSpy = undefined;

        const afterFailure = inspectHostWorkspaceDatabase(
          root,
          path.relative(root, databasePath),
          deriveWorkspaceId(config.repository.repository_id, root),
        );

        expect({
          work: afterFailure.work,
          journals: afterFailure.journals,
          attempts: afterFailure.admission_attempts,
        }).toEqual({ work: [], journals: [], attempts: [] });
        completed = true;
      } finally {
        restoreSnapshotSpy?.();
        restoreDatabaseCloseSpy?.();

        if (completed) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained failed admission snapshot close fixture: ${root}\n`);
      }
    }, 30_000);

    const configuredFrontierRunArgs = (root: string, request: DeliveredWorkContinuationRequest, inspect = true) => {
      const sourcePaths = request.currentSourceScope.entries.map((entry) => entry.path);
      const workPath = sourcePaths[0];
      const projectId = request.identity.project_ids[0];

      if (!workPath || !projectId) throw new Error('Configured frontier is missing its current Source or project path');

      return {
        sourcePaths,
        args: [
          '--project-root',
          root,
          '--repository',
          request.identity.repository_id,
          '--project',
          projectId,
          '--work-path',
          workPath,
          '--work-id',
          request.identity.work_id,
          '--attempt',
          String(request.attempt),
          '--scope-digest',
          request.currentSourceScope.digest,
          '--team',
          'default-development',
          '--kind',
          'task',
          '--intent',
          'task_execution',
          '--workflow',
          request.action.workflow_id,
          ...(inspect ? ['--inspect', 'true'] : []),
        ],
      };
    };

    type ConfiguredFrontierHostAction = Parameters<typeof withConfiguredFrontierHostFixture>[0];

    type ConfiguredFrontierRunFixture = Parameters<ConfiguredFrontierHostAction>[0];

    type ConfiguredFrontierRunSetup = Parameters<ConfiguredFrontierHostAction>[1];

    const issueConfiguredFrontierWave = async (
      fixture: ConfiguredFrontierRunFixture,
      setup: ConfiguredFrontierRunSetup,
    ) => {
      const { root, config, input, intakePath } = setup;
      const { request } = bindConfiguredFrontierCurrentRuntimeEndpoint(input, { root, config, intakePath });
      seedFrontierHostFixture(fixture, input);
      await bindControlledRuntimeInitialization(root, config, fixture.store);

      const { args } = configuredFrontierRunArgs(root, request, false),
        expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ],
        issued = parseTestRunPayload(
          await runSuccessfully([
            ...args,
            ...expected(requireStateVersion(input.receipt.journal_version)),
            '--issue-wave',
            'true',
          ]),
        ),
        initial = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

      if (!initial) throw new Error('Configured-frontier issue did not persist its native continuation');
      expect(issued.status).toBe('issued');
      expect(initial.action_status).toBe('issued');
      expect(initial.items.length).toBeGreaterThan(0);

      return {
        request,
        initial,
        successorWork: input.receipt.successor_work,
        reportArgs: (version: StateVersion, reportPath: string) => [
          ...args,
          ...expected(version),
          '--report',
          reportPath,
        ],
        stateVersion: requireStateVersion(issued.state_version),
      };
    };

    test('maps configured-frontier Source paths and closes the ledger when its snapshot fails', async () => {
      await withConfiguredFrontierHostFixture(async (fixture, setup) => {
        const { root, config, workspaceId, input, intakePath } = setup;
        const { request } = bindConfiguredFrontierCurrentRuntimeEndpoint(input, { root, config, intakePath });
        seedFrontierHostFixture(fixture, input);
        await bindControlledRuntimeInitialization(root, config, fixture.store);
        const workId = request.identity.work_id;
        const databasePath = path.resolve(sessionHandoffDatabasePath(root, config));
        const databaseRelativePath = path.relative(root, databasePath);
        const { args, sourcePaths } = configuredFrontierRunArgs(root, request);
        acquireStorageReadAdmission(root, workspaceId, databaseRelativePath).close();
        const before = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        const failure = new Error('injected configured-frontier Source snapshot failure');
        const capturedSourcePaths: string[][] = [];
        let snapshotFailureInjected = false;
        const failedHostStates = new WeakSet<HostStateStore>();

        const originalSnapshot: unknown = Object.getOwnPropertyDescriptor(
          HostStateStore.prototype,
          'snapshotCurrentTaskSourceSources',
        )?.value;

        requireTypedFunction<HostStateStore['snapshotCurrentTaskSourceSources']>(
          originalSnapshot,
          'snapshotCurrentTaskSourceSources method is unavailable',
        );

        const snapshotSpy = spyOn(HostStateStore.prototype, 'snapshotCurrentTaskSourceSources').mockImplementation(
          function (
            this: HostStateStore,
            identity: WorkIdentity,
            threadId: string,
            paths: readonly string[],
            attempt?: number,
          ) {
            if (!snapshotFailureInjected && identity.work_id === workId) {
              snapshotFailureInjected = true;
              failedHostStates.add(this);
              capturedSourcePaths.push([...paths]);
              throw failure;
            }

            return originalSnapshot.call(this, identity, threadId, paths, attempt);
          },
        );

        const originalClose: unknown = Object.getOwnPropertyDescriptor(MastraSessionLedger.prototype, 'close')?.value;

        requireTypedFunction<MastraSessionLedger['close']>(originalClose, 'session ledger close method is unavailable');
        const closedOwnerLedgers: MastraSessionLedger[] = [];

        const closeSpy = spyOn(MastraSessionLedger.prototype, 'close').mockImplementation(function (
          this: MastraSessionLedger,
          ...parameters: Parameters<MastraSessionLedger['close']>
        ) {
          originalClose.call(this, ...parameters);

          if (failedHostStates.has(this.hostState)) closedOwnerLedgers.push(this);
        });

        try {
          await Promise.resolve(expect(run(args)).rejects.toBe(failure));
          expect(snapshotFailureInjected).toBe(true);
          expect(capturedSourcePaths).toEqual([sourcePaths]);
          expect(closedOwnerLedgers).toHaveLength(1);
          const after = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
          expect({
            work: after.work,
            ledger: after.ledger,
            ledger_version: after.ledger_version,
            journals: after.journals,
          }).toEqual({
            work: before.work,
            ledger: before.ledger,
            ledger_version: before.ledger_version,
            journals: before.journals,
          });
        } finally {
          snapshotSpy.mockRestore();
          closeSpy.mockRestore();
        }
      }, 'normal');
    }, 30_000);

    test('rejects a configured-frontier report whose action was not issued', async () => {
      await withConfiguredFrontierHostFixture(
        async (fixture, setup) => {
          const { root, config, input, intakePath } = setup;
          const { request } = bindConfiguredFrontierCurrentRuntimeEndpoint(input, { root, config, intakePath });
          seedFrontierHostFixture(fixture, input);
          await bindControlledRuntimeInitialization(root, config, fixture.store);
          const { args } = configuredFrontierRunArgs(root, request, false);

          const expected = (version: ReturnType<typeof requireStateVersion>) => [
            '--expected-revision',
            String(version.revision),
            '--expected-digest',
            version.digest,
          ];

          const issued = parseTestRunPayload(
            await runSuccessfully([
              ...args,
              ...expected(requireStateVersion(input.receipt.journal_version)),
              '--issue-wave',
              'true',
            ]),
          );

          expect(issued.status).toBe('issued');
          const issuedActions = requireIssuedActions(issued);
          expect(issuedActions.length).toBeGreaterThan(0);
          const issuedAction = issuedActions[0];

          if (!issuedAction || !isStringValue(issuedAction.issue_id))
            throw new Error('Configured-frontier issue is missing its retained ID');
          const issuedActionIds = new Set(issuedActions.map((action) => action.request.action_id));

          const unmatchedActionId = Array.from({ length: issuedActions.length + 1 }, (_, index) =>
            index.toString(16).padStart(64, '0'),
          ).find((actionId) => !issuedActionIds.has(actionId));

          if (!unmatchedActionId)
            throw new Error('Configured-frontier report action unexpectedly matched an issued ID');
          const summary = 'Rejected the configured-frontier report because its action was not issued.';

          const observation = {
            schema: 'VidaSessionObservation/v1',
            action_id: unmatchedActionId,
            issue_id: issuedAction.issue_id,
            agent_id: 'fixture:configured-frontier-rejection',
            tool_call_ref: 'fixture:configured-frontier-rejection-call',
            status: 'reported_complete',
            summary,
            output_digest: canonicalJsonDigest(summary),
            evidence_refs: ['fixture:configured-frontier-rejection-evidence'],
          } as const;

          const reportPath = path.join(root, 'configured-frontier-report.json');
          writeFileSync(reportPath, JSON.stringify(observation));
          const readDatabase = nativeDatabaseSnapshotReader(fixture.db);
          const reportBefore = readFileSync(reportPath);
          const beforeReport = readDatabase();
          await Promise.resolve(
            expect(run([...args, '--report', reportPath])).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CLI-001',
              message:
                'Mutation modes require one mode and an exact expected state version; renewal also requires the current owner and lease generation.',
            }),
          );
          expect(readDatabase()).toEqual(beforeReport);
          expect(readFileSync(reportPath)).toEqual(reportBefore);
          await Promise.resolve(
            expect(
              run([...args, ...expected(requireStateVersion(issued.state_version)), '--report', reportPath]),
            ).rejects.toThrow('Prewriter report has no matching retained issuance.'),
          );
          expect(readDatabase()).toEqual(beforeReport);
          expect(readFileSync(reportPath)).toEqual(reportBefore);

          const originalSnapshot: unknown = Object.getOwnPropertyDescriptor(
            HostStateStore.prototype,
            'readHostStateSnapshot',
          )?.value;

          requireTypedFunction<HostStateStore['readHostStateSnapshot']>(
            originalSnapshot,
            'readHostStateSnapshot method is unavailable',
          );

          let matchingSnapshotCount = 0;

          const snapshotSpy = spyOn(HostStateStore.prototype, 'readHostStateSnapshot').mockImplementation(function (
            this: HostStateStore,
            identity: WorkIdentity,
          ): ReturnType<HostStateStore['readHostStateSnapshot']> {
            const snapshot = originalSnapshot.call(this, identity);

            if (identity.work_id === request.identity.work_id) {
              matchingSnapshotCount += 1;

              if (matchingSnapshotCount === 2) return { ...snapshot, work: null };
            }

            return snapshot;
          });

          try {
            await Promise.resolve(
              expect(
                run([...args, ...expected(requireStateVersion(issued.state_version)), '--report', reportPath]),
              ).rejects.toMatchObject({
                code: 'GAP-VIDA-RUN-CONTEXT-001',
                message: 'Delivered prewriter continuation has no current Host work.',
              }),
            );
            expect(matchingSnapshotCount).toBe(3);
            expect(readDatabase()).toEqual(beforeReport);
            expect(readFileSync(reportPath)).toEqual(reportBefore);
          } finally {
            snapshotSpy.mockRestore();
          }
        },
        'normal',
        'unmatched-prewriter-report',
      );
    }, 30_000);

    test('rejects a reported_failed configured-frontier observation before resuming the wave', async () => {
      await withConfiguredFrontierHostFixture(
        async (fixture, setup) => {
          const root = setup.root;

          const {
            request,
            initial,
            reportArgs,
            stateVersion: issuedVersion,
          } = await issueConfiguredFrontierWave(fixture, setup);

          let stateVersion = issuedVersion;
          const bridgeOpenSpy = spyOn(MastraSessionBridge, 'open');

          try {
            for (const [index, item] of initial.items.entries()) {
              if (!isStringValue(item.issue_id))
                throw new Error('Configured-frontier issue is missing its retained ID');
              const summary = `Configured-frontier failed report ${index}`;

              const observation = {
                schema: 'VidaSessionObservation/v1',
                action_id: item.request.action_id,
                issue_id: item.issue_id,
                agent_id: 'fixture:configured-frontier-failed-report',
                tool_call_ref: 'fixture:configured-frontier-failed-report-' + index,
                status: 'reported_failed',
                summary,
                output_digest: canonicalJsonDigest(summary),
                evidence_refs: ['fixture:configured-frontier-failed-report-evidence'],
              } as const;

              const reportPath = path.join(root, `configured-frontier-failed-report-${index}.json`);
              writeFileSync(reportPath, JSON.stringify(observation));
              const reportArguments = reportArgs(stateVersion, reportPath);

              if (index === initial.items.length - 1) {
                await Promise.resolve(
                  expect(run(reportArguments)).rejects.toMatchObject({
                    code: 'GAP-VIDA-RUN-CONTEXT-001',
                    message: 'The current prewriter wave contains a failed or incomplete report.',
                  }),
                );
                expect(bridgeOpenSpy).not.toHaveBeenCalled();
              } else await runSuccessfully(reportArguments);
              const current = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

              if (!current) throw new Error('Configured-frontier report removed its native continuation');
              stateVersion = current.journal.version;
            }
          } finally {
            bridgeOpenSpy.mockRestore();
          }

          const reported = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

          if (!reported) throw new Error('Configured-frontier report did not remain in the native ledger');
          expect(reported.action_status).toBe('reported');
          expect(reported.items.map((item) => item.observation?.status)).toEqual(
            initial.items.map(() => 'reported_failed'),
          );
          expect(reported.journal.state.completed).toEqual(initial.journal.state.completed);
        },
        'normal',
        'unmatched-prewriter-report',
      );
    }, 30_000);

    test('accepts a complete prewriter report before bridge resume', async () => {
      await withConfiguredFrontierHostFixture(
        async (fixture, setup) => {
          const root = setup.root;

          const {
            request,
            initial,
            successorWork,
            reportArgs,
            stateVersion: issuedVersion,
          } = await issueConfiguredFrontierWave(fixture, setup);

          let stateVersion = issuedVersion;
          const bridgeOpenSpy = spyOn(MastraSessionBridge, 'open');

          try {
            bridgeOpenSpy.mockRejectedValue(new Error('configured-frontier-resume-sentinel'));

            for (const [index, item] of initial.items.entries()) {
              if (!isStringValue(item.issue_id))
                throw new Error('Configured-frontier issue is missing its retained ID');

              const preparation = createPrewriterPreparationObservation(
                { issue_id: item.issue_id, request: item.request },
                { work: successorWork, workId: request.identity.work_id },
                request.attempt,
              );

              const summary = JSON.stringify(preparation);

              const observation = {
                schema: 'VidaSessionObservation/v1',
                action_id: item.request.action_id,
                issue_id: item.issue_id,
                agent_id: preparation.observer_id,
                tool_call_ref: 'fixture:configured-frontier-complete-report-' + index,
                status: 'reported_complete',
                summary,
                output_digest: canonicalJsonDigest(summary),
                evidence_refs: preparation.evidence_refs,
              } as const;

              const reportPath = path.join(root, `configured-frontier-complete-report-${index}.json`);
              writeFileSync(reportPath, JSON.stringify(observation));
              const reportArguments = reportArgs(stateVersion, reportPath);

              if (index === initial.items.length - 1) {
                await Promise.resolve(
                  expect(run(reportArguments)).rejects.toThrow('configured-frontier-resume-sentinel'),
                );
                expect(bridgeOpenSpy).toHaveBeenCalledTimes(1);
                expect(bridgeOpenSpy.mock.calls[0]?.[0]).toMatchObject({
                  configuredFrontier: { identity: request.identity, attempt: request.attempt },
                });
              } else await runSuccessfully(reportArguments);
              const current = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

              if (!current) throw new Error('Configured-frontier report removed its native continuation');
              stateVersion = current.journal.version;
            }
          } finally {
            bridgeOpenSpy.mockRestore();
          }

          const reported = fixture.store.readDeliveredWorkContinuation(request.identity, request.attempt);

          if (!reported) throw new Error('Complete configured-frontier reports lost their native continuation');
          expect(reported.action_status).toBe('reported');
          expect(reported.items.map((item) => item.observation?.status)).toEqual(
            initial.items.map(() => 'reported_complete'),
          );
          expect(reported.journal.state.items.map((item) => item.observation?.status)).toEqual(
            initial.items.map(() => 'reported_complete'),
          );
          expect(reported.journal.state.completed).toEqual(initial.journal.state.completed);
        },
        'normal',
        'unmatched-prewriter-report',
      );
    }, 30_000);

    const withRunOption = (args: readonly string[], flag: string, value: string) => {
      const candidate = [...args];
      const index = candidate.indexOf(flag);

      if (index < 0 || index + 1 >= candidate.length) throw Error(`fixture does not include a value for ${flag}`);
      candidate[index + 1] = value;

      return candidate;
    };

    const contextDenials = [
      {
        name: 'stale repository identity',
        changed: { repository_id: 'other-repository' },
        expected: {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message:
            'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
        },
      },
      {
        name: 'stale project identity',
        changed: { project_ids: ['other-project'] },
        expected: {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message:
            'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
        },
      },
      {
        name: 'stale integrations digest',
        changed: { integrations_digest: 'b'.repeat(64) },
        expected: {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message:
            'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
        },
      },
      {
        name: 'stale config digest',
        changed: { config_digest: 'b'.repeat(64) },
        expected: {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message:
            'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
        },
      },
      {
        name: 'stale workspace identity',
        changed: { workspace_id: 'other-workspace' },
        expected: {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message:
            'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
        },
      },
      {
        name: 'stale schema digest',
        changed: { schema_sha256: 'b'.repeat(64) },
        expected: {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message:
            'Phase: context binding. Reason: configured context is unavailable or stale. Next action: Inspect project initialization and configured package resources before continuing.',
        },
      },
      {
        name: 'incomplete CLI arguments',
        candidate: (args: readonly string[]) => args.slice(0, -2),
        expected: {
          code: 'GAP-VIDA-RUN-CLI-001',
          message:
            'Launcher arguments are incomplete or contain an unsupported option. Next action: inspect the exact work and check its issued contract before retrying.',
        },
      },
      {
        name: 'forged thread authority',
        candidate: (args: readonly string[]) => [...args, '--thread-id', 'forged'],
        expected: {
          code: 'GAP-VIDA-RUN-CLI-001',
          message:
            'Launcher arguments are incomplete or contain an unsupported option. Next action: inspect the exact work and check its issued contract before retrying.',
        },
      },
      {
        name: 'unsupported workflow',
        candidate: (args: readonly string[]) => args.slice(0, -1).concat('task_execution'),
        expected: {
          code: 'GAP-VIDA-RUN-WORKFLOW-001',
          message:
            'The requested workflow is not configured for this selection. Next action: inspect the exact work and check its issued contract before retrying.',
        },
      },
      {
        name: 'invalid workflow kind',
        candidate: (args: readonly string[]) => withRunOption(args, '--kind', 'not-a-work-item-kind'),
        expected: {
          code: 'GAP-VIDA-RUN-EXECUTION-001',
          message:
            'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
        },
      },
      {
        name: 'invalid workflow intent',
        candidate: (args: readonly string[]) => withRunOption(args, '--intent', 'not-a-work-item-intent'),
        expected: {
          code: 'GAP-VIDA-RUN-EXECUTION-001',
          message:
            'The requested run was blocked by runtime validation. Next action: inspect the exact work and check its issued contract before retrying.',
        },
      },
    ] as const;

    for (const denial of contextDenials) {
      test(`rejects ${denial.name} without creating Work`, async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'vida-run-negative-context-'));
        let completed = false;

        try {
          const { args, initialization, initializationPath, config } = createFixture(root);

          if ('changed' in denial) writeFileSync(initializationPath, record({ ...initialization, ...denial.changed }));
          const candidate = 'candidate' in denial ? denial.candidate(args) : args;
          const logged: string[] = [];
          const errors: string[] = [];
          const exit: Partial<Pick<NodeJS.Process, 'exitCode'>> = {};
          await main({
            isMain: true,
            args: candidate,
            execute: run,
            io: {
              log: (value: string) => logged.push(value),
              error: (value: string) => errors.push(value),
            },
            exit,
          });
          expect(logged).toEqual([]);
          expect(exit.exitCode).toBe(1);
          expect(errors).toHaveLength(1);
          expect(JSON.parse(errors[0] ?? 'null')).toEqual({
            schema: 'VidaAgentRunResult/v1',
            status: 'blocked',
            ...denial.expected,
          });
          const databasePath = sessionHandoffDatabasePath(root, config);

          if (existsSync(databasePath)) {
            const observed = inspectHostWorkspaceDatabase(
              root,
              path.relative(root, databasePath),
              deriveWorkspaceId(config.repository.repository_id, root),
            );

            expect(observed.work).toEqual([]);
            expect(observed.journals).toEqual([]);
          }

          completed = true;
        } finally {
          if (completed) rmSync(root, { recursive: true, force: true });
          else process.stderr.write(`Retained failed public run fixture: ${root}\n`);
        }
      }, 5_000);
    }

    test('returns terminal research synthesis bound to its admitted artifact and rejects changed bytes', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-terminal-research-'));
      let completed = false;
      let pendingIssue = false;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config, { sourcePath: 'AGENT.sidecar.md' });

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const prepared = parseTestRunPayload(await runSuccessfully(admitted.admissionArgs));
        let version = requireStateVersion(prepared.state_version);

        const issue = async () => {
          pendingIssue = true;

          const raw = requireRecord(
            await runSuccessfully([...admitted.args, ...expected(version), '--issue-wave', 'true']),
            'Issued terminal research wave',
          );

          expect(raw.status).toBe('wave_issued');
          version = requireStateVersion(parseTestRunPayload(raw).state_version);

          return raw;
        };

        const report = async (
          item: ReturnType<typeof requireIssuedActions>[number],
          summary: string,
          evidenceRefs: string[],
        ) => {
          const observation = {
            schema: 'VidaSessionObservation/v1',
            action_id: item.request.action_id,
            issue_id: item.issue_id,
            agent_id: 'fixture:terminal-research',
            tool_call_ref: `fixture:${item.request.action_id}`,
            status: 'reported_complete',
            summary,
            output_digest: canonicalJsonDigest(summary),
            evidence_refs: evidenceRefs,
          };

          const file = path.join(root, `report-${item.request.stage_id}-${item.request.assignment_index}.json`);
          writeFileSync(file, JSON.stringify(observation), { flag: 'wx' });

          const raw = requireRecord(
            await runSuccessfully([...admitted.args, ...expected(version), '--report', file]),
            'Terminal research report result',
          );

          version = requireStateVersion(parseTestRunPayload(raw).state_version);

          return raw;
        };

        const researchRaw = await issue();
        const researchActions = requireIssuedActions(parseTestRunPayload(researchRaw));
        expect(researchActions).toHaveLength(3);

        for (const item of researchActions) {
          expect(item.request.stage_id).toBe('research_parallel');
          await report(item, researchFixtureSummary(item.action.action_order, admitted.sourceEntry.sha256), [
            `fixture-source-${item.action.action_order}`,
          ]);
        }

        pendingIssue = false;
        const synthesisRaw = await issue();
        const synthesisActions = requireIssuedActions(parseTestRunPayload(synthesisRaw));
        expect(synthesisActions).toHaveLength(1);
        const synthesisAction = synthesisActions[0]!;
        assert.ok(isStringValue(synthesisAction.issue_id));
        expect(synthesisAction.request.stage_id).toBe('synthesize_research');

        const issuedActionsValue: unknown = synthesisRaw.issued_actions;

        if (!Array.isArray(issuedActionsValue)) throw Error('Issued synthesis actions are absent');
        const issuedActions: readonly unknown[] = issuedActionsValue;

        const catalog = requireRecord(
          requireRecord(issuedActions[0], 'Issued synthesis').synthesis_source_catalog,
          'Admitted synthesis source catalog',
        );

        assert.ok(Array.isArray(catalog.sources) && catalog.sources.length > 0);
        const key = requireRecord(catalog.sources[0], 'Admitted synthesis source').key;
        assert.equal(isStringValue(key), true);

        const completeness: unknown = requireRecord(
          JSON.parse(researchFixtureSummary(0, admitted.sourceEntry.sha256)),
          'research fixture output',
        ).completeness;

        const summary = JSON.stringify({
          schema: 'VidaSynthesisObservationOutput/v1',
          topic: 'Public terminal research',
          findings: [
            {
              finding_id: 'terminal-finding',
              statement: 'AC-CLI-1 SR-CLI-1: the fixture supports read-only research.',
              source_refs: [key],
              evidence_class: 'Code',
              status: 'confirmed',
            },
          ],
          uncertainties: [],
          conflicts: [],
          br_ids: [],
          sr_ids: ['SR-CLI-1'],
          ac_ids: ['AC-CLI-1'],
          gap_ids: [],
          options: [
            {
              option_id: 'retain',
              label: 'Retain evidence',
              description: 'Preserve the admitted finding.',
              evidence_refs: [key],
            },
          ],
          recommendation: { option_id: 'retain', rationale: 'Use admitted research.', evidence_refs: [key] },
          completeness,
          readiness: 'informational',
        });

        const retryArgs = [
          ...admitted.args,
          ...expected(version),
          '--report',
          path.join(
            root,
            `report-${synthesisAction.request.stage_id}-${synthesisAction.request.assignment_index}.json`,
          ),
        ];

        const result = await report(synthesisAction, summary, [String(key)]);
        pendingIssue = false;
        expect(result.resume_status).toBe('complete');
        expect(result.next_actions).toEqual([]);
        expect(result.issued_actions).toEqual([]);
        expect(result.delivery_instruction).toBeNull();
        const synthesis = requireRecord(result.research_synthesis, 'Terminal synthesis');
        expect(synthesis.schema).toBe('ResearchSynthesis/v1');
        assert.ok(isStringValue(synthesis.digest));
        const relativeDatabase = path.relative(root, sessionHandoffDatabasePath(root, config));
        const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
        const before = inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId);

        const artifact = before.work[0]?.state.artifacts.find(
          (item) => item.schema === 'ResearchSynthesis/v1' && item.artifact_id === synthesis.bundle_id,
        );

        assert.ok(artifact);
        expect(before.journals).toHaveLength(1);
        const recoveredReport = requireRecord(await runSuccessfully(retryArgs), 'Retrieved terminal synthesis report');
        expect(recoveredReport.status).toBe('report_retrieved');
        expect(recoveredReport.resume_status).toBe('complete');
        expect(recoveredReport.research_synthesis).toEqual(synthesis);
        expect(recoveredReport.state_version).toEqual(version);
        expect(recoveredReport.issued_actions).toEqual([]);
        expect(inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId)).toEqual(before);
        const terminalJournal = { ...before.journals[0]!, resume_status: 'blocked' as const };

        const observations = terminalJournal.state.completed.flatMap((wave) =>
          wave.items.map((item) => {
            assert.ok(item.observation);

            return item.observation;
          }),
        );

        const engine = {
          run_id: terminalJournal.state.run_id,
          status: 'success' as const,
          step_id: null,
          requests: [],
          observations,
        };

        const terminalStage = config.workflows.information_research_light?.stages.find(
          (stage) => stage.id === 'synthesize_research',
        );

        const qualifies = (
          snapshot: import('../src/orchestration/mastra-session-bridge.ts').SessionBridgeSnapshot,
          journal = terminalJournal,
        ) => hasCompletedTerminalStage(journal, snapshot, terminalStage, engine.run_id, false);

        expect(qualifies(engine)).toBe(true);
        expect(qualifies({ ...engine, observations: observations.map(parseSessionBridgeObservation) })).toBe(true);
        expect(
          qualifies({
            ...engine,
            observations: observations.map((observation, index) =>
              index === 0 ? { ...observation, unexpected: true } : observation,
            ),
          }),
        ).toBe(false);
        const firstObservation = observations[0]!;
        assert.throws(() => parseSessionBridgeObservation({ ...firstObservation, summary: undefined }));
        assert.throws(() => parseSessionBridgeObservation({ ...firstObservation, unexpected: true }));
        assert.throws(() => parseSessionBridgeObservation({ ...firstObservation, summary: Symbol('non-JSON') }));

        for (const status of ['failed', 'canceled', 'unknown', 'suspended'] as const)
          expect(qualifies({ ...engine, status })).toBe(false);
        expect(qualifies({ ...engine, run_id: 'foreign-run' })).toBe(false);
        expect(qualifies({ ...engine, step_id: 'wave-0' })).toBe(false);
        expect(qualifies({ ...engine, requests: [synthesisAction.request] })).toBe(false);
        expect(qualifies({ ...engine, observations: observations.slice(1) })).toBe(false);
        expect(
          qualifies({
            ...engine,
            observations: observations.map((observation, index) =>
              index === 0 ? { ...observation, summary: 'altered retained observation' } : observation,
            ),
          }),
        ).toBe(false);
        expect(qualifies({ ...engine, observations: [...observations].reverse() })).toBe(false);
        expect(qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, step_id: 'wave-0' } })).toBe(
          false,
        );
        expect(qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, completed: [] } })).toBe(
          false,
        );
        expect(hasCompletedTerminalStage(terminalJournal, engine, terminalStage, 'foreign-run', false)).toBe(false);
        expect(hasCompletedTerminalStage(terminalJournal, engine, terminalStage, engine.run_id, true)).toBe(false);
        expect(hasCompletedTerminalStage(terminalJournal, engine, undefined, engine.run_id, false)).toBe(false);
        expect(
          hasCompletedTerminalStage(
            terminalJournal,
            engine,
            { id: 'fixture-terminal-delivery', kind: 'deliver', produces: [] },
            engine.run_id,
            false,
          ),
        ).toBe(false);
        expect(
          hasCompletedTerminalStage(
            terminalJournal,
            engine,
            { id: 'fixture-terminal-synthesis', kind: 'synthesize', produces: [] },
            engine.run_id,
            false,
          ),
        ).toBe(false);
        expect(
          hasCompletedTerminalStage(
            terminalJournal,
            engine,
            { id: 'fixture-implement', kind: 'implement', produces: [] },
            engine.run_id,
            false,
          ),
        ).toBe(false);
        const deliveryStage = { id: 'fixture-terminal-delivery', kind: 'deliver', produces: [] };

        const deliveryJournal = {
          ...terminalJournal,
          state: {
            ...terminalJournal.state,
            completed: terminalJournal.state.completed.map((wave, waveIndex) => ({
              ...wave,
              items: wave.items.map((item, itemIndex) =>
                waveIndex === 0 && itemIndex === 0
                  ? { ...item, request: { ...item.request, stage_id: deliveryStage.id } }
                  : item,
              ),
            })),
          },
        };

        expect(hasCompletedTerminalStage(deliveryJournal, engine, deliveryStage, engine.run_id, false)).toBe(true);
        expect(
          hasCompletedTerminalStage(
            deliveryJournal,
            engine,
            { ...deliveryStage, id: 'foreign-terminal' },
            engine.run_id,
            false,
          ),
        ).toBe(false);
        expect(
          hasCompletedTerminalStage(
            {
              ...deliveryJournal,
              state: {
                ...deliveryJournal.state,
                completed: [...deliveryJournal.state.completed, deliveryJournal.state.completed[0]!],
              },
            },
            {
              ...engine,
              observations: [
                ...engine.observations,
                ...deliveryJournal.state.completed[0]!.items.map((item) => item.observation!),
              ],
            },
            deliveryStage,
            engine.run_id,
            false,
          ),
        ).toBe(false);

        const synthesisItem = before.journals[0]!.state.completed.flatMap((wave) => wave.items).find(
          (item) => item.request.action_id === synthesisAction.request.action_id,
        );

        assert.ok(synthesisItem?.research_normalization && synthesisItem.observation);
        expect(
          qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, run_id: 'foreign-run' } }),
        ).toBe(false);
        expect(
          qualifies(engine, { ...terminalJournal, state: { ...terminalJournal.state, items: [synthesisItem] } }),
        ).toBe(false);
        expect(
          qualifies(engine, {
            ...terminalJournal,
            state: {
              ...terminalJournal.state,
              completed: [{ step_id: 'wave-0', items: [{ ...synthesisItem, observation: null }] }],
            },
          }),
        ).toBe(false);
        expect(synthesisItem.issue_id).toBe(synthesisAction.issue_id);
        expect(synthesisItem.observation.summary).toBe(summary);
        const plan = synthesisItem.research_normalization;
        expect(plan.binding.action_id).toBe(synthesisAction.request.action_id);
        expect(plan.binding.issue_id).toBe(synthesisAction.issue_id);
        expect(plan.observation_digest).toBe(canonicalJsonDigest(synthesisItem.observation));
        expect(plan.record_path).toBe(artifact.path);
        expect(plan.record_sha256).toBe(artifact.sha256);
        expect(plan.result_digest).toBe(synthesis.digest);
        expect(artifact.stage_id).toBe(synthesisAction.request.stage_id);
        const artifactPath = path.join(root, artifact.path);
        const original = readFileSync(artifactPath);
        expect(JSON.parse(original.toString())).toEqual(synthesis);
        expect(createHash('sha256').update(original).digest('hex')).toBe(artifact.sha256);

        try {
          writeFileSync(artifactPath, Buffer.concat([original, Buffer.from(' ')]));
          await assert.rejects(run(admitted.args), { message: 'Terminal synthesis bytes changed.' });

          const driftedReport = requireRecord(
            await runSuccessfully(retryArgs),
            'Retrieved report with changed artifact',
          );

          expect(driftedReport.status).toBe('report_retrieved');
          expect(driftedReport.resume_status).toBe('blocked');
          expect(driftedReport.research_synthesis).toBeUndefined();
          expect(driftedReport.state_version).toEqual(version);
          expect(inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId)).toEqual(before);
        } finally {
          writeFileSync(artifactPath, original);
        }

        const retried = requireRecord(await runSuccessfully(admitted.args), 'Restored terminal synthesis');
        expect(retried.research_synthesis).toEqual(synthesis);
        expect(retried.state_version).toEqual(version);
        expect(inspectHostWorkspaceDatabase(root, relativeDatabase, workspaceId)).toEqual(before);
        completed = true;
      } finally {
        if (completed && !pendingIssue) rmSync(root, { recursive: true, force: true });
        else process.stderr.write(`Retained terminal research fixture: ${root}\n`);
      }
    }, 60_000);

    test('keeps CAS and report handling bound to one admitted attempt', async () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-run-mutation-'));
      const fixture = ownedMutationFixture(root, 60_000);
      let completed = false;

      try {
        const { args, config } = createFixture(root);
        const admitted = prepareMutationIntake(args, config, { sourcePath: 'AGENT.sidecar.md', risk: 'high' });
        const { sourceEntry, runtimePaths } = admitted;

        const runtimeSnapshot = snapshotRuntimePackageSources(
          runtimePackageAccess(),
          config.runtime.bundle,
          runtimePaths,
        );

        expect(runtimeSnapshot.entries.every((entry) => entry.exists)).toBe(true);
        const prepared = fixture.invoke(admitted.admissionArgs, 0, 'run-admission-prepared');
        expect(prepared.status).toBe('prepared');
        const preparedActions = requireNextActions(prepared);
        const preparedVersion = requireStateVersion(prepared.state_version);
        expect(preparedActions.length).toBeGreaterThan(1);

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const databaseRelativePath = path.relative(root, sessionHandoffDatabasePath(root, config));
        const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
        const beforeRenewal = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        const beforeWork = beforeRenewal.work[0];
        const beforeJournal = beforeRenewal.journals[0];
        assert.ok(beforeWork?.state.lease && beforeJournal);
        const preparedWorkId = beforeWork.identity.work_id;
        expect(beforeJournal.version).toEqual(preparedVersion);
        const retirementRequestRef = 'unissued-retirement-inspect.json';
        const retirementRequestPath = path.join(root, retirementRequestRef);

        const retirementRequestBytes = Buffer.from(
          JSON.stringify({ identity: beforeWork.identity, attempt: beforeJournal.attempt }),
        );

        const retirementInspectArgs = [
          '--retire-interrupted-source-owner',
          'true',
          '--mode',
          'inspect',
          '--project-root',
          root,
          '--native-session-handle',
          admitted.nativeSessionHandle,
          '--request',
          retirementRequestRef,
        ];

        writeFileSync(retirementRequestPath, retirementRequestBytes);
        await assert.rejects(run(retirementInspectArgs), {
          message: 'Interrupted Source retirement requires one exact pending Source issue',
        });
        expect(readFileSync(retirementRequestPath)).toEqual(retirementRequestBytes);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeRenewal);
        const incompleteWitnessDirectory = path.join(root, '.agent', 'cutover', 'uncompleted-witness');
        expect(existsSync(incompleteWitnessDirectory)).toBe(false);
        await assert.rejects(
          run([
            ...admitted.args,
            '--export-staged-witness',
            'uncompleted-witness',
            '--payload-manifest-sha256',
            'a'.repeat(64),
          ]),
          { message: 'staged runtime witness: journal identity or checksum differs' },
        );
        expect(existsSync(incompleteWitnessDirectory)).toBe(false);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeRenewal);

        const inspectedPrepared = requireRecord(
          await runSuccessfully([...admitted.args, '--inspect', 'true']),
          'prepared attempt public inspection',
        );

        expect(inspectedPrepared).toMatchObject({
          schema: 'VidaLocalSessionInspection/v1',
          status: 'inspected',
          work_id: preparedWorkId,
          attempt: 1,
          journal_version: preparedVersion,
          work_version: beforeWork.version,
          ledger_version: beforeRenewal.ledger_version,
          lease: beforeWork.state.lease,
        });
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeRenewal);

        const resumedPrepared = requireRecord(
          await runSuccessfully(admitted.args),
          'persisted prepared attempt public re-entry',
        );

        assert.ok(beforeJournal.state.source_scope && preparedActions[0]);
        expect(resumedPrepared).toMatchObject({
          status: 'resumed',
          workflow: preparedActions[0].request.workflow_id,
          mastra_run_id: beforeJournal.state.run_id,
          mastra_step_id: beforeJournal.state.step_id,
          state_version: preparedVersion,
          source_snapshot_digest: beforeJournal.state.source_scope.digest,
          reconciliation_required: null,
          issued_actions: [],
          completed_observations: [],
        });
        expect(parseTestRunPayload(resumedPrepared)).toEqual({ ...prepared, status: 'resumed' });
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeRenewal);

        const renewalArgs = [
          ...admitted.args,
          ...expected(preparedVersion),
          '--renew-lease',
          'true',
          '--native-session-handle',
          admitted.nativeSessionHandle,
          '--lease-generation',
          String(beforeWork.state.lease.generation),
        ];

        for (const [flag, value] of [
          ['--native-session-handle', admitted.nativeSessionHandle + '-foreign'],
          ['--lease-generation', String(beforeWork.state.lease.generation + 1)],
        ] as const) {
          const changed = renewalArgs.map((entry, index) => (renewalArgs[index - 1] === flag ? value : entry));
          await assert.rejects(run(changed), /lease renewal owner, fencing identity or live expiry differs/);
          expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeRenewal);
        }

        const renewed = requireRecord(await run(renewalArgs), 'lease renewal inspection');
        expect(renewed).toMatchObject({
          schema: 'VidaLocalSessionInspection/v1',
          status: 'inspected',
          work_id: preparedWorkId,
          attempt: 1,
          lease: {
            ticket_id: beforeWork.state.lease.ticket_id,
            thread_id: admitted.nativeSessionHandle,
            generation: beforeWork.state.lease.generation,
          },
        });
        const renewedJournalVersion: unknown = renewed.journal_version;

        if (!isStateVersion(renewedJournalVersion)) throw Error('run result state version is missing');
        const renewedVersion = requireStateVersion(renewedJournalVersion);
        expect(renewedVersion).toEqual({ revision: preparedVersion.revision + 1, digest: preparedVersion.digest });
        const afterRenewal = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        const afterWork = afterRenewal.work[0];
        const afterJournal = afterRenewal.journals[0];
        assert.ok(afterWork?.state.lease && afterJournal);

        const beforeTicket = beforeRenewal.ledger?.tickets.find(
          (ticket) => ticket.ticket_id === beforeWork.state.lease?.ticket_id,
        );

        const afterTicket = afterRenewal.ledger?.tickets.find(
          (ticket) => ticket.ticket_id === afterWork.state.lease?.ticket_id,
        );

        assert.ok(beforeTicket?.expires_at && afterTicket?.expires_at);
        expect(afterWork.version).not.toEqual(beforeWork.version);
        expect(afterRenewal.ledger_version).not.toEqual(beforeRenewal.ledger_version);
        expect(afterWork.state.lease).toEqual(beforeWork.state.lease);
        expect(Date.parse(afterTicket.expires_at)).toBeGreaterThan(Date.parse(beforeTicket.expires_at));
        expect(afterJournal).toEqual({ ...beforeJournal, version: renewedVersion });
        expect(afterRenewal.admission_attempts).toEqual(beforeRenewal.admission_attempts);
        expect(renewed.work_version).toEqual(afterWork.version);
        expect(renewed.ledger_version).toEqual(afterRenewal.ledger_version);
        expect(renewed.journal_version).toEqual(afterJournal.version);
        expect(afterJournal.state.source_scope).toEqual(beforeJournal.state.source_scope);
        const preservedScope = beforeJournal.state.source_scope;
        assert.ok(preservedScope);
        expect(preservedScope.entries.find((entry) => entry.path === 'AGENT.sidecar.md')).toMatchObject({
          path: 'AGENT.sidecar.md',
          sha256: sourceEntry.sha256,
        });
        expect(preservedScope).toEqual(
          snapshotDeclaredSources(requireSafeRepositoryAccess(root), ['AGENT.sidecar.md']),
        );
        const intakeReference = afterWork.state.artifacts.find((entry) => entry.artifact_id === 'local-session-intake');
        assert.ok(intakeReference);
        const intakeFile = path.join(root, intakeReference.path);
        const originalIntakeBytes = readFileSync(intakeFile);
        const malformedIntakeBytes = Buffer.from('[]');

        const malformedIntakeWork: WorkState = {
          ...afterWork.state,
          artifacts: afterWork.state.artifacts.map((entry) =>
            entry.artifact_id === 'local-session-intake'
              ? {
                  ...entry,
                  sha256: createHash('sha256').update(malformedIntakeBytes).digest('hex'),
                }
              : entry,
          ),
        };

        const persistedWorkRowId = JSON.stringify([
          afterWork.identity.repository_id,
          afterWork.identity.project_ids,
          afterWork.identity.integrations_digest,
          afterWork.identity.work_id,
        ]);

        const updatePersistedWork = (expectedVersion: StateVersion, next: WorkState): void => {
          const database = openAdmittedWorkspaceDatabase(root, databaseRelativePath, workspaceId, false);
          let outcome: DatabaseWorkOutcome<number>;

          try {
            const result = database
              .query(
                "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=?",
              )
              .run(
                canonicalJson(next),
                canonicalJsonDigest(next),
                workspaceId,
                persistedWorkRowId,
                expectedVersion.revision,
                expectedVersion.digest,
              );

            outcome = { ok: true, value: result.changes };
          } catch (error) {
            outcome = { ok: false, error };
          }

          expect(
            finishWorkspaceDatabaseClose(
              database,
              outcome,
              closeWorkspaceDatabaseWithAdmission,
              'Malformed intake Work reseal and database close failed',
            ),
          ).toBe(1);
        };

        let malformedIntakeRefusalVerified = false;

        try {
          writeFileSync(intakeFile, malformedIntakeBytes);
          updatePersistedWork(afterWork.version, malformedIntakeWork);
          const beforeMalformedIntake = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);

          const persistedIntakeReference = beforeMalformedIntake.work[0]?.state.artifacts.find(
            (entry) => entry.artifact_id === 'local-session-intake',
          );

          assert.ok(persistedIntakeReference);
          const persistedIntakeBytes = readFileSync(intakeFile);
          expect(persistedIntakeBytes).toEqual(malformedIntakeBytes);
          expect(persistedIntakeBytes.length).toBeLessThanOrEqual(32768);
          expect(createHash('sha256').update(persistedIntakeBytes).digest('hex')).toBe(persistedIntakeReference.sha256);
          expect(JSON.parse(persistedIntakeBytes.toString('utf8'))).toEqual([]);
          await Promise.resolve(
            expect(
              run([
                ...admitted.args,
                ...expected(renewedVersion),
                '--renew-lease',
                'true',
                '--native-session-handle',
                admitted.nativeSessionHandle,
                '--lease-generation',
                String(afterWork.state.lease.generation),
              ]),
            ).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CONTEXT-001',
              message: 'Current admitted intake changed.',
            }),
          );
          expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeMalformedIntake);
          malformedIntakeRefusalVerified = true;
        } finally {
          if (malformedIntakeRefusalVerified) {
            writeFileSync(intakeFile, originalIntakeBytes);
            updatePersistedWork(
              { revision: afterWork.version.revision, digest: canonicalJsonDigest(malformedIntakeWork) },
              afterWork.state,
            );
            expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterRenewal);
          }
        }

        const sourceFile = path.join(root, 'AGENT.sidecar.md');
        const originalSourceBytes = readFileSync(sourceFile);

        try {
          writeFileSync(sourceFile, '# Changed after lease admission\n');
          await Promise.resolve(
            expect(
              run([
                ...admitted.args,
                ...expected(renewedVersion),
                '--renew-lease',
                'true',
                '--native-session-handle',
                admitted.nativeSessionHandle,
                '--lease-generation',
                String(afterWork.state.lease.generation),
              ]),
            ).rejects.toMatchObject({
              code: 'GAP-VIDA-RUN-CONTEXT-001',
              message: 'Lease renewal source changed outside issued writer authority.',
            }),
          );
          expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterRenewal);
        } finally {
          writeFileSync(sourceFile, originalSourceBytes);
        }

        await assert.rejects(run(renewalArgs), /lease renewal journal CAS changed/);
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(afterRenewal);

        const issued = fixture.invoke(
          [...admitted.args, ...expected(renewedVersion), '--issue-wave', 'true'],
          0,
          'run-issue-wave',
        );

        expect(issued.status).toBe('wave_issued');
        const issuedActions = requireIssuedActions(issued);
        const issuedVersion = requireStateVersion(issued.state_version);
        expect(issuedActions.map((item) => item.action.action_id)).toEqual(
          preparedActions.map((item) => item.request.action_id),
        );
        const beforeInvalidReports = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
        await assert.rejects(run([...admitted.args, ...expected(preparedVersion), '--issue-wave', 'true']), {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'The Mastra session ledger version is stale.',
        });
        expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeInvalidReports);
        const reportFile = path.join(root, 'report.json');

        for (const invalid of ['', '{', 'x'.repeat(32769)]) {
          writeFileSync(reportFile, invalid);
          await assert.rejects(run([...admitted.args, ...expected(issuedVersion), '--report', reportFile]), {
            code: 'GAP-VIDA-RUN-REPORT-001',
            message: 'Report file is unavailable or invalid.',
          });
          expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeInvalidReports);
        }

        writeFileSync(reportFile, '{}');
        const secondLink = path.join(root, 'report-hardlink.json');
        linkSync(reportFile, secondLink);
        expect(fixture.invoke([...admitted.args, ...expected(issuedVersion), '--report', reportFile], 1)).toMatchObject(
          {
            code: 'GAP-VIDA-RUN-REPORT-001',
            message:
              'The session report is missing, unsafe, oversized, or invalid JSON. Next action: inspect the exact work and check its issued contract before retrying.',
          },
        );
        unlinkSync(secondLink);
        expect(requireStateVersion(parseTestRunPayload(await runSuccessfully(admitted.args)).state_version)).toEqual(
          issuedVersion,
        );
        let version = issuedVersion;

        for (const item of issuedActions) {
          const action = item.action;

          if (!isStringValue(item.issue_id)) throw Error('issued action lacks its issue identity');
          const sourceId = `fixture-source-${action.action_order}`;
          const summary = researchFixtureSummary(action.action_order, sourceEntry.sha256);
          writeFileSync(
            reportFile,
            JSON.stringify({
              schema: 'VidaSessionObservation/v1',
              action_id: action.action_id,
              issue_id: item.issue_id,
              agent_id: `test-${action.action_order}`,
              tool_call_ref: `tool-${action.action_order}`,
              status: 'reported_complete',
              summary,
              output_digest: canonicalJsonDigest(summary),
              evidence_refs: [sourceId],
            }),
          );
          const reportArgs = [...admitted.args, ...expected(version), '--report', reportFile];

          const result =
            item === issuedActions[0]
              ? fixture.invoke(reportArgs)
              : parseTestRunPayload(await runSuccessfully(reportArgs));

          version = requireStateVersion(result.state_version);

          if (item === issuedActions.at(-1)) {
            expect(result.resume_status).toBe('ready');
            expect(requireNextActions(result)[0]?.request.wave_index).toBe(1);
            expect(requireIssuedActions(result)).toEqual([]);

            const observed = inspectHostWorkspaceDatabase(
              root,
              path.relative(root, sessionHandoffDatabasePath(root, config)),
              deriveWorkspaceId(config.repository.repository_id, root),
            );

            expect(observed.journals).toHaveLength(1);
            const journal = observed.journals[0];
            assert.ok(journal);
            expect(journal.version).toEqual(version);
            expect(
              journal.state.items.map((entry) => ({
                action_id: entry.request.action_id,
                issue_id: entry.issue_id,
                observation: entry.observation,
              })),
            ).toEqual(
              requireNextActions(result).map((entry) => ({
                action_id: entry.request.action_id,
                issue_id: null,
                observation: null,
              })),
            );
            const selected = observed.work[0];
            assert.ok(selected && observed.ledger_version);
            expect(observed.work).toHaveLength(1);
            expect(selected.state.execution.assignment_attempts).toEqual([]);

            const request = {
              schema: 'CompletedReadonlyReleaseRequest/v1',
              workspace_id: observed.workspace_id,
              identity: selected.identity,
              attempt: journal.attempt,
              expectedWork: selected.version,
              expectedLedger: observed.ledger_version,
              expectedJournal: journal.version,
              nativeSessionHandle: admitted.nativeSessionHandle,
              userRequestPointer: 'fixture:readonly-release-inspection',
              requestIntent: 'linked_correction',
            };

            const requestRef = 'readonly-request.json';
            const requestFile = path.join(root, requestRef);
            const requestBytes = Buffer.from(JSON.stringify(request));
            const planRef = `readonly-release-plan-${selected.identity.work_id}.json`;
            const planFile = path.join(root, planRef);

            const inspectDatabases = () =>
              [
                path.relative(root, sessionHandoffDatabasePath(root, config)),
                sessionBridgeDatabaseRelativePath(config),
              ].map((relative) => {
                const database = openAdmittedWorkspaceDatabase(root, relative, observed.workspace_id, true);
                let outcome: DatabaseWorkOutcome<ReturnType<ReturnType<typeof nativeDatabaseSnapshotReader>>>;

                try {
                  outcome = { ok: true, value: nativeDatabaseSnapshotReader(database)() };
                } catch (error) {
                  outcome = { ok: false, error };
                }

                return finishWorkspaceDatabaseClose(
                  database,
                  outcome,
                  closeWorkspaceDatabaseWithAdmission,
                  'Readonly release snapshot and database close failed',
                );
              });

            const databasesBefore = inspectDatabases();

            const releaseArgs = (mode: string) => [
              '--release-completed-readonly',
              'true',
              '--mode',
              mode,
              '--project-root',
              root,
              '--request',
              requestRef,
            ];

            const completedResearch = journal.state.completed.flatMap((wave) => wave.items);
            expect(completedResearch).toHaveLength(issuedActions.length);
            expect(completedResearch.every((item) => item.research_activation && item.research_normalization)).toBe(
              true,
            );
            expect(journal.attempt).toBe(beforeJournal.attempt);
            await assert.rejects(run(retirementInspectArgs), {
              message: 'Interrupted Source retirement requires one exact pending Source issue',
            });
            expect(readFileSync(retirementRequestPath)).toEqual(retirementRequestBytes);
            expect(inspectDatabases()).toEqual(databasesBefore);
            const staleJournal = { ...request.expectedJournal, revision: request.expectedJournal.revision - 1 };

            for (const [mode, changed, message] of [
              ['inspect', request, 'Readonly release actual accepted readonly action differs'],
              ['plan', request, 'Readonly release actual accepted readonly action differs'],
              [
                'inspect',
                { ...request, expectedJournal: staleJournal },
                'Readonly release journal identity/CAS differs',
              ],
              [
                'inspect',
                { ...request, identity: { ...request.identity, project_ids: [] } },
                'Readonly release identity differs',
              ],
            ] as const) {
              const changedBytes = changed === request ? requestBytes : Buffer.from(JSON.stringify(changed));
              writeFileSync(requestFile, changedBytes);
              await assert.rejects(
                run(releaseArgs(mode)),
                (error: unknown) => error instanceof Error && error.message === message,
              );
              expect(readFileSync(requestFile)).toEqual(changedBytes);
              expect(inspectDatabases()).toEqual(databasesBefore);
              expect(existsSync(planFile)).toBe(false);
            }
          }
        }

        const originalReportBytes = readFileSync(reportFile);

        const submittedObservation = requireRecord(
          parseJsonUnknown(originalReportBytes.toString('utf8')),
          'last accepted session report',
        );

        const inspectClaimProjection = () => {
          const observed = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);

          return {
            work: observed.work,
            ledger: observed.ledger,
            ledger_version: observed.ledger_version,
            journals: observed.journals,
            admission_attempts: observed.admission_attempts,
          };
        };

        const beforeExactRetry = inspectClaimProjection();

        const exactRetry = parseTestRunPayload(
          await runSuccessfully([...admitted.args, ...expected(version), '--report', reportFile]),
        );

        expect(exactRetry.status).toBe('report_retrieved');
        expect(exactRetry.recorded_observation).toEqual(submittedObservation);
        expect(requireStateVersion(exactRetry.state_version)).toEqual(version);
        expect(inspectClaimProjection()).toEqual(beforeExactRetry);

        const originalSummary = submittedObservation.summary;

        if (!isStringValue(originalSummary)) throw new Error('last accepted report summary is invalid');
        const conflictingSummary = `${originalSummary}!`;

        const conflictingReport = {
          ...submittedObservation,
          summary: conflictingSummary,
          output_digest: canonicalJsonDigest(conflictingSummary),
        };

        try {
          writeFileSync(reportFile, JSON.stringify(conflictingReport));
          await assert.rejects(run([...admitted.args, ...expected(version), '--report', reportFile]), /retry differs/);
          expect(inspectClaimProjection()).toEqual(beforeExactRetry);
        } finally {
          writeFileSync(reportFile, originalReportBytes);
        }

        const beforeExpiredRecovery = inspectClaimProjection();
        const recoveryWork = beforeExpiredRecovery.work[0];
        const recoveryJournal = beforeExpiredRecovery.journals[0];
        assert.ok(recoveryWork?.state.lease && beforeExpiredRecovery.ledger && recoveryJournal);
        const recoveryLease = recoveryWork.state.lease;

        const recoveryTicket = beforeExpiredRecovery.ledger.tickets.find(
          (ticket) => ticket.ticket_id === recoveryLease.ticket_id,
        );

        assert.ok(recoveryTicket?.expires_at);

        const recoveryClaims = beforeExpiredRecovery.ledger.claims.filter(
          (claim) => claim.ticket_id === recoveryLease.ticket_id && claim.status === 'active',
        );

        expect(recoveryClaims).toHaveLength(1);
        expect(recoveryClaims[0]).toMatchObject({
          work_id: recoveryWork.identity.work_id,
          thread_id: recoveryLease.thread_id,
          generation: recoveryLease.generation,
          lease_expires_at: recoveryTicket.expires_at,
        });
        expect(recoveryWork.state.lifecycle.phase).toBe('INTAKE');
        expect(recoveryWork.state.execution.assignment_attempts).toEqual([]);
        expect(recoveryJournal.state.completed.length).toBeGreaterThan(0);
        expect(
          recoveryJournal.state.completed.every(
            (wave) =>
              wave.items.length > 0 &&
              wave.items.every(
                (item) =>
                  item.issue_id !== null &&
                  item.observation?.status === 'reported_complete' &&
                  item.host_reservation === undefined,
              ),
          ),
        ).toBe(true);
        expect(recoveryJournal.state.items.length).toBeGreaterThan(0);
        expect(
          recoveryJournal.state.items.every(
            (item) => item.issue_id === null && item.observation === null && item.host_reservation === undefined,
          ),
        ).toBe(true);
        expect(
          recoveryWork.state.lifecycle.references.some(
            (reference) =>
              reference.kind === 'execution_approval' &&
              reference.disposition === 'current' &&
              reference.decision === 'approved',
          ),
        ).toBe(false);
        const recoveryScope = recoveryJournal.state.source_scope;
        assert.ok(recoveryScope);
        const recoveryExpiresAt = Date.parse(recoveryTicket.expires_at) + 1;
        expect(Number.isFinite(recoveryExpiresAt)).toBe(true);

        try {
          setSystemTime(new Date(recoveryExpiresAt));
          await assert.rejects(
            run([
              ...admitted.args,
              ...expected(recoveryJournal.version),
              '--recover-expired-lease',
              'true',
              '--rebind-current-bundle',
              'true',
              '--native-session-handle',
              admitted.nativeSessionHandle,
              '--lease-generation',
              String(recoveryLease.generation),
            ]),
            (error: unknown) => {
              expect(error).toMatchObject({
                code: 'GAP-VIDA-RUN-CONTEXT-001',
                message: 'Expired recovery requires the existing attributable source authority.',
              });

              return true;
            },
          );
          expect(inspectClaimProjection()).toEqual(beforeExpiredRecovery);

          const nullSourceScopeJournal = { ...recoveryJournal.state, source_scope: null };
          const journalDatabase = openAdmittedWorkspaceDatabase(root, databaseRelativePath, workspaceId, false);
          let resealOutcome: DatabaseWorkOutcome<number>;

          try {
            const update = journalDatabase
              .query(
                'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
              )
              .run(
                recoveryJournal.version.revision + 1,
                canonicalJson(nullSourceScopeJournal),
                canonicalJsonDigest(nullSourceScopeJournal),
                workspaceId,
                recoveryWork.identity.work_id,
                recoveryJournal.state.attempt,
                recoveryJournal.version.revision,
                recoveryJournal.version.digest,
              );

            resealOutcome = { ok: true, value: update.changes };
          } catch (error) {
            resealOutcome = { ok: false, error };
          }

          expect(
            finishWorkspaceDatabaseClose(
              journalDatabase,
              resealOutcome,
              closeWorkspaceDatabaseWithAdmission,
              'Null source-scope Journal reseal and database close failed',
            ),
          ).toBe(1);

          const nullSourceScopeVersion = {
            revision: recoveryJournal.version.revision + 1,
            digest: canonicalJsonDigest(nullSourceScopeJournal),
          };

          const beforeNullSourceScopeRecovery = inspectClaimProjection();
          expect(beforeNullSourceScopeRecovery.journals[0]?.version).toEqual(nullSourceScopeVersion);
          expect(beforeNullSourceScopeRecovery.journals[0]?.state.source_scope).toBeNull();
          await assert.rejects(
            run([
              ...admitted.args,
              ...expected(nullSourceScopeVersion),
              '--recover-expired-lease',
              'true',
              '--rebind-current-bundle',
              'true',
              '--native-session-handle',
              admitted.nativeSessionHandle,
              '--lease-generation',
              String(recoveryLease.generation),
            ]),
            (error: unknown) => {
              expect(error).toMatchObject({
                code: 'GAP-VIDA-RUN-CONTEXT-001',
                message: 'Expired recovery source scope is unavailable.',
              });

              return true;
            },
          );
          expect(inspectClaimProjection()).toEqual(beforeNullSourceScopeRecovery);
        } finally {
          setSystemTime();
        }

        completed = true;
      } finally {
        if (completed && !fixture.hasUnknown()) rmSync(root, { recursive: true, force: true });
        else
          process.stderr.write(
            `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture: ${root}\n`,
          );
      }
    }, 60_000);

    const inspectCompletedReadonlyOwner = async (sourceProject: boolean, missingCurrentHostTable = false) => {
      let root: string | undefined;
      let completed = false;
      let pendingIssue = false;

      try {
        const fixture = await createInitialSourceWorkFixture({
          onRoot: (value) => (root = value),
          sourceProject,
          configure: (config) => {
            const task = config.workflows.task_execution;
            assert.ok(task);

            const configured = {
              ...config,
              workflows: {
                ...config.workflows,
                task_execution: {
                  ...task,
                  stages: task.stages.map((stage) =>
                    stage.id === 'synthesize_task'
                      ? { ...stage, context_source_ids: ['runtime-development-lifecycle'] }
                      : stage,
                  ),
                },
              },
            };

            if (!sourceProject && root) {
              const schema = readFileSync(path.join(packageRoot, 'schemas/runtime-initialization.v1.schema.json'));
              const initializationPath = path.join(root, '.agent', 'runtime-initialization.v1.json');

              const initialization: RuntimeInitializationReceipt = {
                schema: 'RuntimeInitialization/v1',
                version: 1,
                provenance: 'generated',
                repository_id: configured.repository.repository_id,
                project_ids: configured.projects.map((project) => project.project_id).sort(),
                integrations_digest: canonicalJsonDigest(configured.integrations),
                workspace_id: deriveWorkspaceId(configured.repository.repository_id, root),
                workspace_binding_status: 'pending',
                bundle: configured.runtime.bundle,
                config_digest: runtimeConfigDigest(configured),
                schema_sha256: createHash('sha256').update(schema).digest('hex'),
                templates: fixtureInitializationTemplates(root, packageRoot),
                created_at: new Date().toISOString(),
              };

              mkdirSync(path.dirname(initializationPath), { recursive: true });
              writeFileSync(initializationPath, record(initialization), { flag: 'wx' });
            }

            return configured;
          },
        });

        const f = fixture;
        await withWorkspaceDatabaseCloseAsync(
          f,
          async () => {
            assert.ok(f.store && f.ledger && f.bridge);
            const input = admittedInput(f);

            if (!sourceProject) await bindRuntimeInitialization(f.root, f.store);
            const args = initialSourceRunArguments(f);
            const originalHistory = parseTestRunPayload(await runSuccessfully(args));
            expect(historicalConfiguredContexts(requireNextActions(originalHistory))).toHaveLength(1);
            const beforeIssue = f.ledger.resume(f.identity.work_id, 1);
            assert.ok(beforeIssue);
            expect(beforeIssue.state.items.map((item) => item.request.stage_id)).toEqual(['synthesize_task']);

            const expected = (version: StateVersion) => [
              '--expected-revision',
              String(version.revision),
              '--expected-digest',
              version.digest,
            ];

            pendingIssue = true;

            const issued = parseTestRunPayload(
              await runSuccessfully([...args, ...expected(beforeIssue.version), '--issue-wave', 'true']),
            );

            expect(issued.status).toBe('wave_issued');
            const actions = requireIssuedActions(issued);
            expect(actions).toHaveLength(1);
            const action = actions[0]!;
            assert.ok(isStringValue(action.issue_id));
            expect(action.request.stage_id).toBe('synthesize_task');

            const stage = f.config.workflows.task_execution?.stages.find(
              (entry) => entry.id === action.request.stage_id,
            );

            assert.ok(stage);
            expect(stage.produces).not.toContain('ResearchResult/v1');
            expect(stage.produces).not.toContain('ResearchSynthesis/v1');
            const summary = 'Controlled readonly task synthesis; no external dispatch';

            const report: SessionBridgeObservation = {
              schema: 'VidaSessionObservation/v1',
              action_id: action.request.action_id,
              issue_id: action.issue_id,
              agent_id: 'fixture:readonly-synthesizer',
              tool_call_ref: 'fixture:readonly-synthesis',
              status: 'reported_complete',
              summary,
              output_digest: canonicalJsonDigest(summary),
              evidence_refs: ['local://fixture/readonly-synthesis'],
            };

            const reportPath = path.join(f.root, 'readonly-synthesis-report.json');
            writeFileSync(reportPath, JSON.stringify(report), { flag: 'wx' });

            const reported = parseTestRunPayload(
              await runSuccessfully([
                ...args,
                ...expected(requireStateVersion(issued.state_version)),
                '--report',
                reportPath,
              ]),
            );

            expect(reported.resume_status).toBe('ready');
            pendingIssue = false;

            if (!sourceProject) {
              const frontierJournal = f.ledger.resume(f.identity.work_id, 1);
              assert.ok(frontierJournal);

              const expectedFrontier = (version: StateVersion) => [
                '--expected-revision',
                String(version.revision),
                '--expected-digest',
                version.digest,
              ];

              const issuedFrontier = parseTestRunPayload(
                await runSuccessfully([...args, ...expectedFrontier(frontierJournal.version), '--issue-wave', 'true']),
              );

              expect(issuedFrontier.status).toBe('wave_issued');
              const frontierActions = requireIssuedActions(issuedFrontier);
              expect(frontierActions.length).toBeGreaterThan(0);
              let frontierVersion = requireStateVersion(issuedFrontier.state_version);
              const frontierReportPath = path.join(f.root, 'readonly-frontier-report.json');
              const expiredAt = expiredOwnerTime(f);

              try {
                for (const [index, item] of frontierActions.entries()) {
                  assert.ok(isStringValue(item.issue_id));
                  const work = requireFixtureWorkState(f.store, f.identity);

                  const preparationKind =
                    item.action.role === 'source-planner' ? 'source_plan' : 'implementation_policy';

                  const mechanic = preparationKind === 'source_plan' ? 'scope_acceptance_trace' : 'root_cause_owner';
                  const evidenceRef = preparationKind === 'source_plan' ? 'source-plan.md' : 'security-review.md';
                  const agentId = `fixture:${item.action.role}`;

                  const summary = JSON.stringify({
                    schema: 'LifecyclePreparationObservation/v1',
                    record_id: `fixture:preparation-gap-${index}`,
                    kind: preparationKind,
                    work_id: f.identity.work_id,
                    attempt: 1,
                    source_revision: work.binding.work_source_revision,
                    scope_id: work.binding.scope_id,
                    config_digest: work.binding.config_digest,
                    ac_ids: work.binding.ac_ids,
                    observed_at: new Date().toISOString(),
                    observer_id: agentId,
                    status: 'gap',
                    evidence_refs: [evidenceRef],
                    observations: [
                      {
                        mechanic,
                        actual: 'The available evidence leaves preparation as a GAP.',
                        evidence_ref: evidenceRef,
                      },
                    ],
                    gaps: ['Preparation remains a GAP.'],
                  });

                  const frontierObservation: SessionBridgeObservation = {
                    schema: 'VidaSessionObservation/v1',
                    action_id: item.request.action_id,
                    issue_id: item.issue_id,
                    agent_id: agentId,
                    tool_call_ref: `fixture:readonly-frontier-call-${index}`,
                    status: 'reported_complete',
                    summary,
                    output_digest: canonicalJsonDigest(summary),
                    evidence_refs: [evidenceRef],
                  };

                  writeFileSync(frontierReportPath, JSON.stringify(frontierObservation), {
                    flag: index === 0 ? 'wx' : 'w',
                  });
                  const reportArgs = [...args, ...expectedFrontier(frontierVersion), '--report', frontierReportPath];

                  if (index === frontierActions.length - 1) {
                    let resumeFailure: unknown;
                    const originalOpen = MastraSessionBridge.open.bind(MastraSessionBridge);

                    const openSpy = spyOn(MastraSessionBridge, 'open').mockImplementation(async (...openArgs) => {
                      const opened = await originalOpen(...openArgs);
                      const originalResume = opened.resume.bind(opened);
                      opened.resume = async (...resumeArgs) => {
                        setSystemTime(new Date(expiredAt));

                        try {
                          return await originalResume(...resumeArgs);
                        } catch (error) {
                          resumeFailure = error;
                          throw error;
                        }
                      };

                      return opened;
                    });

                    try {
                      const recovered = parseTestRunPayload(await runSuccessfully(reportArgs));
                      expect(resumeFailure).toMatchObject({
                        code: 'GAP-HOST-STATE-001',
                        message: 'session producer owner claim/FIFO/expiry differs',
                      });
                      expect(recovered.status).toBe('report_retrieved');
                      expect(recovered.resume_status).toBe('ready_to_resume');
                      expect(recovered.issued_actions).toEqual([]);
                      expect(recovered.recorded_observation).toEqual(frontierObservation);
                      expect(recovered.state_version).toEqual(f.ledger.resume(f.identity.work_id, 1)?.version);
                    } finally {
                      openSpy.mockRestore();
                    }
                  } else {
                    const result = parseTestRunPayload(await runSuccessfully(reportArgs));
                    frontierVersion = requireStateVersion(result.state_version);
                  }
                }
              } finally {
                setSystemTime();
              }

              const reportedFrontier = f.ledger.resume(f.identity.work_id, 1);
              assert.ok(reportedFrontier);
              expect(reportedFrontier.state.items.map((item) => item.observation?.status)).toEqual(
                frontierActions.map(() => 'reported_complete'),
              );
              expect(reportedFrontier.state.items.map((item) => item.request.action_id).sort()).toEqual(
                frontierActions.map((item) => item.request.action_id).sort(),
              );
              expect(reportedFrontier.state.items.every((item) => item.issue_id !== null)).toBe(true);
              expect(new Set(reportedFrontier.state.items.map((item) => item.issue_id)).size).toBe(
                frontierActions.length,
              );
              expect(
                reportedFrontier.state.items.map((item) => {
                  assert.ok(item.observation);

                  return requireRecord(JSON.parse(item.observation.summary), 'Preparation observation').status;
                }),
              ).toEqual(frontierActions.map(() => 'gap'));
              const suspendedFrontier = await f.bridge.snapshot();
              assert.ok(suspendedFrontier);
              expect(suspendedFrontier.status).toBe('suspended');
              expect(suspendedFrontier.step_id).toBe(reportedFrontier.state.step_id);
              expect(suspendedFrontier.requests.map((item) => item.action_id)).toEqual(
                frontierActions.map((item) => item.request.action_id),
              );
            }

            const databaseRelative = path
              .relative(f.root, sessionHandoffDatabasePath(f.root, f.config))
              .split(path.sep)
              .join('/');

            const workspaceId = deriveWorkspaceId(f.config.repository.repository_id, f.root);
            const before = inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId);
            expect(before.work).toHaveLength(1);
            expect(before.journals).toHaveLength(1);
            const selected = before.work[0]!;
            const journal = before.journals[0]!;
            const observed = journal.state.completed.flatMap((wave) => wave.items);
            expect(observed).toHaveLength(1);
            expect(observed[0]!.issue_id).toBe(action.issue_id);
            expect(observed[0]!.observation).toEqual(report);
            expect(observed[0]!.host_reservation).toBeUndefined();
            expect(observed[0]!.research_activation).toBeUndefined();
            expect(observed[0]!.research_normalization).toBeUndefined();
            expect(selected.state.execution.assignment_attempts).toEqual([]);
            expect(journal.state.items.length).toBeGreaterThan(0);
            expect(
              journal.state.items.every(
                (item) =>
                  item.host_reservation === undefined &&
                  item.research_activation === undefined &&
                  item.research_normalization === undefined,
              ),
            ).toBe(true);

            if (sourceProject)
              expect(journal.state.items.every((item) => item.issue_id === null && item.observation === null)).toBe(
                true,
              );
            else
              expect(
                journal.state.items.every(
                  (item) => item.issue_id !== null && item.observation?.status === 'reported_complete',
                ),
              ).toBe(true);
            const engineBefore = await f.bridge.snapshot();
            assert.ok(engineBefore);
            expect(engineBefore.status).toBe('suspended');
            expect(engineBefore.step_id).toBe(journal.state.step_id);
            expect(engineBefore.requests).toEqual(journal.state.items.map((item) => item.request));
            assert.ok(before.ledger_version);

            const request = {
              schema: 'CompletedReadonlyReleaseRequest/v1',
              workspace_id: workspaceId,
              identity: selected.identity,
              attempt: journal.attempt,
              expectedWork: selected.version,
              expectedLedger: before.ledger_version,
              expectedJournal: journal.version,
              nativeSessionHandle: input.nativeSessionHandle,
              userRequestPointer: 'fixture:completed-readonly-inspect',
              requestIntent: 'linked_correction',
            };

            const requestPath = path.join(f.root, 'readonly-release-request.json');
            const requestBytes = Buffer.from(JSON.stringify(request));
            writeFileSync(requestPath, requestBytes, { flag: 'wx' });

            const inspectArgs = [
              '--release-completed-readonly',
              'true',
              '--mode',
              'inspect',
              '--project-root',
              f.root,
              '--request',
              'readonly-release-request.json',
            ];

            if (missingCurrentHostTable) {
              const fixtureDatabase = f.database;
              assert.ok(fixtureDatabase);
              fixtureDatabase.exec('DROP TABLE agent_host_final_assurance');
              await assert.rejects(run(inspectArgs), {
                message: 'read-only Host inspection requires the existing current schema',
              });
              expect(
                Boolean(
                  fixtureDatabase
                    .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_final_assurance'")
                    .get(),
                ),
              ).toBe(false);
              expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(before);
              expect(await f.bridge.snapshot()).toEqual(engineBefore);
              expect(readFileSync(requestPath)).toEqual(requestBytes);
              expect(
                existsSync(path.join(f.root, 'readonly-release-plan-' + selected.identity.work_id + '.json')),
              ).toBe(false);

              return;
            }

            const result = requireRecord(await runSuccessfully(inspectArgs), 'Readonly release inspection');
            expect(result.status).toBe('readonly_release_inspected');
            expect(result.rights_granted).toBe(false);
            assert.ok(isStringValue(result.plan_ref));
            expect(existsSync(path.join(f.root, result.plan_ref))).toBe(false);
            expect(readFileSync(requestPath)).toEqual(requestBytes);
            expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(before);
            expect(await f.bridge.snapshot()).toEqual(engineBefore);

            if (!sourceProject) {
              const nextWorkBytes = Buffer.from(JSON.stringify({ ...request, requestIntent: 'next_work' }));

              try {
                writeFileSync(requestPath, nextWorkBytes);
                const nextWork = requireRecord(await runSuccessfully(inspectArgs), 'Next-work readonly inspection');
                expect(nextWork.status).toBe('readonly_release_inspected');
                expect(nextWork.rights_granted).toBe(false);
                assert.ok(isStringValue(nextWork.plan_ref));
                expect(existsSync(path.join(f.root, nextWork.plan_ref))).toBe(false);
                expect(readFileSync(requestPath)).toEqual(nextWorkBytes);
                expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(before);
                expect(await f.bridge.snapshot()).toEqual(engineBefore);
              } finally {
                writeFileSync(requestPath, requestBytes);
              }

              expect(readFileSync(requestPath)).toEqual(requestBytes);
            }

            const historicalRequestPath = path.join(f.root, 'historical-readonly-request.json');
            const historyPath = path.join(f.root, 'original-readonly-history.json');
            const baselinePath = path.join(f.root, 'original-readonly-config.yaml');
            writeFileSync(
              historicalRequestPath,
              JSON.stringify({
                schema: 'HistoricalOwnerReleaseRequest/v1',
                identity: selected.identity,
                attempt: journal.attempt,
                userRequestPointer: 'fixture:historical-readonly-context-binding',
                requestIntent: 'next_work',
                predicate: 'completed_readonly',
              }),
              { flag: 'wx' },
            );
            const historyBytes = Buffer.from(JSON.stringify(originalHistory));
            writeFileSync(historyPath, historyBytes, { flag: 'wx' });
            writeFileSync(baselinePath, readFileSync(path.join(f.root, 'agent-runtime.config.v1.yaml')), {
              flag: 'wx',
            });

            const historicalArgs = [
              '--release-historical-owner',
              'true',
              '--mode',
              'inspect',
              '--project-root',
              f.root,
              '--native-session-handle',
              input.nativeSessionHandle,
              '--baseline-config',
              'original-readonly-config.yaml',
              '--request',
              'historical-readonly-request.json',
              '--context-history',
              'original-readonly-history.json',
            ];

            const preservedPaths = [
              historicalRequestPath,
              baselinePath,
              requestPath,
              path.join(f.root, 'agent-runtime.config.v1.yaml'),
              path.join(f.root, '.agent/runtime-initialization.v1.json'),
              path.join(f.root, f.scopePath),
              path.join(f.root, f.acceptancePath),
              path.join(f.root, f.sourceAuthorizationPath),
              path.join(f.root, f.intakePath),
              path.join(f.root, f.rawIntakePath),
            ];

            const preservedBytes = preservedPaths.map((file) => readFileSync(file));

            const assertHistoricalInputsUnchanged = () => {
              expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
              assert.deepEqual(
                snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), f.documents),
                f.originalSource,
              );
            };

            if (sourceProject) {
              const historical = requireRecord(await runSuccessfully(historicalArgs), 'Historical owner inspection');
              expect(historical.status).toBe('historical_owner_release_inspected');
              expect(historical.rights_granted).toBe(false);
              expect(historical.runtime_acceptance).toBe(false);
              expect(historical.caller_identity_authenticated).toBe(false);
              expect(historical.caller_authorization_required).toBe(true);
              const historicalRequest = requireRecord(historical.request, 'Historical owner request');
              expect(historicalRequest.identity).toEqual(selected.identity);
              const inspection = requireRecord(historicalRequest.inspection, 'Historical owner binding');
              expect(inspection.expectedWork).toEqual(selected.version);
              expect(inspection.expectedLedger).toEqual(before.ledger_version);
              expect(inspection.expectedJournal).toEqual(journal.version);
              expect(inspection.nativeSessionHandle).toBe(input.nativeSessionHandle);
              expect(inspection.current_config_binding).toBe(runtimeConfigDigest(f.config));
            } else {
              await assert.rejects(run(historicalArgs), {
                message:
                  'vida runtime-config rebind: historical baseline is not the local accepted Source configuration',
              });
            }

            expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(before);
            expect(await f.bridge.snapshot()).toEqual(engineBefore);
            assertHistoricalInputsUnchanged();
            expect(readFileSync(historyPath)).toEqual(historyBytes);
            const foreignHistory = structuredClone(originalHistory);
            const foreignContexts = historicalConfiguredContexts(requireNextActions(foreignHistory));
            assert.ok(foreignContexts[0]);
            foreignContexts[0].digest = 'f'.repeat(64);
            expect(foreignContexts[0].digest).not.toBe(
              historicalConfiguredContexts(requireNextActions(originalHistory))[0]?.digest,
            );

            try {
              const foreignHistoryBytes = Buffer.from(JSON.stringify(foreignHistory));
              writeFileSync(historyPath, foreignHistoryBytes);
              await assert.rejects(run(historicalArgs), { message: 'Historical context history action differs' });
              expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(before);
              expect(await f.bridge.snapshot()).toEqual(engineBefore);
              assertHistoricalInputsUnchanged();
              expect(readFileSync(historyPath)).toEqual(foreignHistoryBytes);
            } finally {
              writeFileSync(historyPath, historyBytes);
            }

            expect(readFileSync(historyPath)).toEqual(historyBytes);
            expect(existsSync(path.join(f.root, result.plan_ref))).toBe(false);

            try {
              for (const field of ['expectedWork', 'expectedLedger'] as const) {
                writeFileSync(
                  requestPath,
                  JSON.stringify({
                    ...request,
                    [field]: { ...request[field], revision: request[field].revision + 1 },
                  }),
                );
                await assert.rejects(run(inspectArgs), { message: 'Readonly release work/ledger CAS differs' });
                expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(before);
                expect(await f.bridge.snapshot()).toEqual(engineBefore);
                expect(existsSync(path.join(f.root, result.plan_ref))).toBe(false);
              }
            } finally {
              writeFileSync(requestPath, requestBytes);
            }

            expect(readFileSync(requestPath)).toEqual(requestBytes);

            if (!sourceProject) {
              const modeArgs = (mode: string) => [...inspectArgs.slice(0, 3), mode, ...inspectArgs.slice(4)];
              const planned = requireRecord(await runSuccessfully(modeArgs('plan')), 'Readonly release plan');
              expect(planned.status).toBe('readonly_release_planned');
              expect(planned.rights_granted).toBe(false);
              expect(planned.plan_ref).toBe(result.plan_ref);
              const planBytes = readFileSync(path.join(f.root, result.plan_ref));
              const plan = requireRecord(JSON.parse(planBytes.toString('utf8')), 'Readonly release plan record');
              expect(plan).toMatchObject({
                schema: 'CompletedReadonlyReleasePlan/v1',
                request_digest: canonicalJsonDigest(request),
                request,
                rights_granted: false,
                canonical_acceptance: false,
              });
              expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(before);
              expect(await f.bridge.snapshot()).toEqual(engineBefore);

              const ownerBeforeRelease = f.store.readHostStateSnapshot(f.identity);
              assert.ok(ownerBeforeRelease.work && ownerBeforeRelease.ledger);
              const lease = ownerBeforeRelease.work.lease;
              assert.ok(lease);

              const releaseResult = requireRecord(
                await runSuccessfully(modeArgs('apply')),
                'Readonly release apply result',
              );

              expect(releaseResult).toMatchObject({
                status: 'completed_readonly_owner_released',
                rights_granted: false,
                canonical_acceptance: false,
                runtime_acceptance: false,
              });
              const ownerAfterRelease = f.store.readHostStateSnapshot(f.identity);
              assert.ok(ownerAfterRelease.work && ownerAfterRelease.ledger);
              expect(ownerAfterRelease.work).toEqual({
                ...ownerBeforeRelease.work,
                revision: ownerBeforeRelease.work.revision + 1,
                lease: null,
                execution: { ...ownerBeforeRelease.work.execution, status: 'suspended' },
                lifecycle: {
                  ...ownerBeforeRelease.work.lifecycle,
                  revision: ownerBeforeRelease.work.revision + 1,
                  next_action: 'Attributable correction may acquire a fresh fence; Runtime acceptance remains pending.',
                },
              });
              expect(ownerAfterRelease.work.lifecycle.phase).toBe(ownerBeforeRelease.work.lifecycle.phase);
              expect(ownerAfterRelease.work.lifecycle.assurance).toEqual(ownerBeforeRelease.work.lifecycle.assurance);
              expect(ownerAfterRelease.work.execution.assignment_attempts).toEqual(
                ownerBeforeRelease.work.execution.assignment_attempts,
              );

              const ledgerBeforeRelease = ownerBeforeRelease.ledger,
                ledgerAfterRelease = ownerAfterRelease.ledger,
                releaseOperations = ledgerAfterRelease.operations.slice(ledgerBeforeRelease.operations.length),
                releasedTicketIds = new Set(releaseOperations.map((operation) => operation.ticket_id));

              const activeLeaseClaims = ledgerBeforeRelease.claims.filter(
                (claim) => claim.ticket_id === lease.ticket_id && claim.status === 'active',
              );

              expect(activeLeaseClaims).toHaveLength(1);
              expect(ledgerAfterRelease.revision).toBe(ledgerBeforeRelease.revision + 1);
              expect(ledgerAfterRelease.tickets).toHaveLength(ledgerBeforeRelease.tickets.length);
              expect(ledgerAfterRelease.claims).toHaveLength(ledgerBeforeRelease.claims.length);
              expect(ledgerAfterRelease.operations.slice(0, ledgerBeforeRelease.operations.length)).toEqual([
                ...ledgerBeforeRelease.operations,
              ]);
              expect(releasedTicketIds.has(lease.ticket_id)).toBe(true);
              expect(new Set(releaseOperations.map((operation) => operation.ticket_id)).size).toBe(
                releaseOperations.length,
              );

              for (const operation of releaseOperations) {
                const priorTicket = ledgerBeforeRelease.tickets.find((item) => item.ticket_id === operation.ticket_id);
                assert.ok(priorTicket);
                expect(operation).toMatchObject({
                  kind: 'release',
                  ticket_id: priorTicket.ticket_id,
                  work_id: priorTicket.work_id,
                  thread_id: priorTicket.thread_id,
                  source_revision: priorTicket.source_revision,
                  resources: priorTicket.exclusive_resources,
                  from_ledger_revision: ledgerBeforeRelease.revision,
                  to_ledger_revision: ledgerBeforeRelease.revision + 1,
                  decided_by: input.nativeSessionHandle,
                  decision_pointer: request.userRequestPointer,
                });
              }

              for (const previousTicket of ledgerBeforeRelease.tickets) {
                const currentTicket = ledgerAfterRelease.tickets.find(
                  (item) => item.ticket_id === previousTicket.ticket_id,
                );

                assert.ok(currentTicket);

                if (releasedTicketIds.has(previousTicket.ticket_id))
                  expect(currentTicket).toEqual({
                    ...previousTicket,
                    status: 'released',
                    active_resources: [],
                    blocked_resources: [],
                    expires_at: null,
                  });
                else expect(currentTicket).toEqual(previousTicket);
              }

              for (const [index, previousClaim] of ledgerBeforeRelease.claims.entries()) {
                const currentClaim = ledgerAfterRelease.claims[index];
                assert.ok(currentClaim);

                if (previousClaim.ticket_id === lease.ticket_id && previousClaim.status === 'active') {
                  expect(currentClaim.status).toBe('released');

                  const restoredClaim: typeof previousClaim = {
                    ...currentClaim,
                    status: previousClaim.status,
                    renewed_at: previousClaim.renewed_at,
                  };

                  expect(restoredClaim).toEqual(previousClaim);
                } else expect(currentClaim).toEqual(previousClaim);
              }

              const restoredLedger: typeof ledgerBeforeRelease = {
                ...ledgerAfterRelease,
                revision: ledgerBeforeRelease.revision,
                tickets: ledgerAfterRelease.tickets.map((ticket) => {
                  if (!releasedTicketIds.has(ticket.ticket_id)) return ticket;
                  const previous = ledgerBeforeRelease.tickets.find((entry) => entry.ticket_id === ticket.ticket_id);
                  assert.ok(previous);

                  return previous;
                }),
                claims: ledgerAfterRelease.claims.map((claim, index) => {
                  const previous = ledgerBeforeRelease.claims[index];
                  assert.ok(previous);

                  return previous.ticket_id === lease.ticket_id && previous.status === 'active'
                    ? { ...claim, status: previous.status, renewed_at: previous.renewed_at }
                    : claim;
                }),
                operations: ledgerBeforeRelease.operations,
              };

              expect(restoredLedger).toEqual(ledgerBeforeRelease);
              const afterRelease = inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId);
              expect(afterRelease.work[0]!.state).toEqual(ownerAfterRelease.work);
              expect(afterRelease.journals).toEqual(before.journals);
              expect(afterRelease.ledger_version?.revision).toBe(before.ledger_version!.revision + 1);
              expect(await f.bridge.snapshot()).toEqual(engineBefore);
              expect(readFileSync(path.join(f.root, result.plan_ref))).toEqual(planBytes);
              expect(readFileSync(requestPath)).toEqual(requestBytes);
              expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
              assertHistoricalInputsUnchanged();

              const resumed = requireRecord(
                await runSuccessfully(modeArgs('resume')),
                'Readonly release resume result',
              );

              expect(resumed).toEqual(releaseResult);
              expect(f.store.readHostStateSnapshot(f.identity)).toEqual(ownerAfterRelease);
              expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(afterRelease);
              expect(await f.bridge.snapshot()).toEqual(engineBefore);
              expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);

              const retried = requireRecord(
                await runSuccessfully(modeArgs('resume')),
                'Readonly release idempotent retry result',
              );

              expect(retried).toEqual(resumed);
              expect(f.store.readHostStateSnapshot(f.identity)).toEqual(ownerAfterRelease);
              expect(inspectHostWorkspaceDatabase(f.root, databaseRelative, workspaceId)).toEqual(afterRelease);
              expect(await f.bridge.snapshot()).toEqual(engineBefore);
              expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
              assertHistoricalInputsUnchanged();
            }
          },
          (owner) => owner.close(),
          'Readonly inspection operation and fixture close failed',
        );
        completed = true;
      } finally {
        if (root && completed && !pendingIssue) rmSync(root, { recursive: true, force: true });
        else if (root) process.stderr.write(`Retained readonly release inspection fixture: ${root}\n`);
      }
    };

    test('inspects completed task_execution readonly owner against the suspended configured frontier', async () => {
      await inspectCompletedReadonlyOwner(false);
      await inspectCompletedReadonlyOwner(false, true);
    }, 60_000);
    test(
      'inspects completed task_execution readonly owner in the Source project',
      () => inspectCompletedReadonlyOwner(true),
      60_000,
    );

    test('persists maintained synthesis and issues the configured developer frontier without dispatch', async () => {
      let root: string | undefined;
      let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
      let sessionLedger: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;
      let completed = false;
      let pendingNativeIssue = false;
      const failures: unknown[] = [];

      try {
        fixture = await createInitialSourceWorkFixture({
          researchSynthesis: true,
          configure: (config) => {
            const contextSource = config.knowledge.sources.find((source) => source.id === 'project-context');

            if (!contextSource || contextSource.kind !== 'local' || contextSource.location !== 'AGENT.sidecar.md')
              throw new Error('Configured context fixture source must be its owned AGENT.sidecar.md file');

            const productContextSource = {
              ...contextSource,
              id: 'project-product-context',
              location: 'docs/PRODUCT.md',
            };

            const taskWorkflow = config.workflows.task_execution;

            if (!taskWorkflow) throw new Error('Configured context fixture task workflow is unavailable');
            let developerStages = 0;

            const stages = taskWorkflow.stages.map((stage) => {
              if (stage.id !== 'develop_task') return stage;
              developerStages += 1;

              return { ...stage, context_source_ids: [contextSource.id, productContextSource.id] };
            });

            if (developerStages !== 1) throw new Error('Configured context fixture developer stage is ambiguous');

            return {
              ...config,
              knowledge: {
                ...config.knowledge,
                sources: [...config.knowledge.sources, productContextSource],
              },
              workflows: {
                ...config.workflows,
                task_execution: { ...taskWorkflow, stages },
              },
            };
          },
          onRoot: (value) => (root = value),
        });
        const sourceFixture = fixture;
        const input = admittedInput(sourceFixture);
        assert.ok(sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);

        const configuredSynthesis = sourceFixture.config.workflows.task_execution?.stages.find(
          (stage) => stage.id === 'synthesize_task',
        );

        assert.ok(configuredSynthesis);
        expect(configuredSynthesis.produces).toContain('ResearchSynthesis/v1');
        await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);

        const produced = await prepareNativeUnnormalizedSynthesis(sourceFixture, {
          stopBeforeSynthesisReport: true,
        });

        expect(produced.originalItem.request.stage_id).toBe('synthesize_task');
        expect(produced.originalItem.observation).toBeNull();
        const synthesisActivation = produced.originalItem.research_activation;
        assert.ok(synthesisActivation);
        expect(produced.validatedSynthesis.schema).toBe('ResearchSynthesis/v1');
        expect(produced.validatedSynthesis.bundle_id).toBe(
          `synthesis-${produced.originalItem.request.action_id.slice(0, 40)}`,
        );
        expect(produced.validatedSynthesis.created_at).toBe(synthesisActivation.use.timestamp);
        expect(produced.validatedSynthesis.updated_at).toBe(synthesisActivation.use.timestamp);

        const projectId = sourceFixture.identity.project_ids[0];
        assert.ok(projectId);
        const args = initialSourceRunArguments(sourceFixture);

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const reportPath = path.join(
          sourceFixture.root,
          '.agent/work',
          sourceFixture.identity.work_id,
          'synthesis-report.json',
        );

        writeFileSync(reportPath, JSON.stringify(produced.synthesisReport));
        const reportBytes = readFileSync(reportPath);
        expect(reportBytes.length).toBeLessThanOrEqual(32 * 1024);
        const reportArguments = [...args, ...expected(produced.journal.version), '--report', reportPath];
        const ownerToClose = fixture;
        fixture = undefined;
        await ownerToClose.close();
        const reportedRaw = requireRecord(await runSuccessfully(reportArguments), 'Public synthesis report result');
        const reported = parseTestRunPayload(reportedRaw);
        expect(reported.status).toBe('resumed');
        expect(requireIssuedActions(reported)).toHaveLength(0);
        assert.ok(Array.isArray(reportedRaw.completed_observations));
        expect(reportedRaw.completed_observations).toContainEqual(produced.synthesisReport);

        sessionLedger = openConfiguredMastraSessionLedger(sourceFixture.root);
        const reportedWork = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity).work;
        assert.ok(reportedWork);

        const publicInput = {
          args,
          publicRun: runSuccessfully,
          sync: () => sessionLedger?.resume(sourceFixture.identity.work_id, 1) ?? null,
          repositoryRoot: sourceFixture.root,
          workId: sourceFixture.identity.work_id,
          attempt: 1,
          work: reportedWork,
        };

        const beforePrewriter = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(beforePrewriter);
        expect(beforePrewriter.state.items.length).toBeGreaterThan(0);
        expect(
          beforePrewriter.state.items.every(
            (item) =>
              item.request.stage_id === 'review_source_prewrite' &&
              item.request.workflow_id === 'task_execution' &&
              item.issue_id === null &&
              item.host_reservation === undefined,
          ),
        ).toBe(true);
        const prepared = await runSourcePrewriterPublicActions(publicInput);
        expect(prepared.state.items.some((item) => item.request.stage_id === 'develop_task')).toBe(true);
        expect(
          prepared.state.items.every((item) => item.issue_id === null && item.host_reservation === undefined),
        ).toBe(true);
        const current = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(current);
        expect(current.state.items).toEqual(prepared.state.items);
        const ledgerToClose = sessionLedger;
        sessionLedger = undefined;
        ledgerToClose.close();

        const databaseRelativePath = sessionHandoffDatabaseRelativePath(sourceFixture.config);
        const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);
        const inspected = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);

        const persistedWork = inspected.work.find(
          (entry) => entry.identity.work_id === sourceFixture.identity.work_id,
        )?.state;

        const persistedJournal = inspected.journals.find(
          (entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1,
        )?.state;

        const persistedLedger = inspected.ledger;
        assert.ok(persistedWork && persistedJournal && persistedLedger);
        const priorWriterLease = persistedWork.lease;
        assert.ok(priorWriterLease);

        const priorWriterTicket = persistedLedger.tickets.find(
          (ticket) => ticket.ticket_id === priorWriterLease.ticket_id,
        );

        assert.ok(priorWriterTicket);
        expect(priorWriterTicket.status).toBe('active');
        expect(priorWriterTicket.thread_id).toBe(priorWriterLease.thread_id);
        expect(priorWriterTicket.generation).toBe(priorWriterLease.generation);
        expect(priorWriterTicket.source_revision).toBe(persistedWork.binding.work_source_revision);
        expect(persistedWork.binding.work_source_revision).toBe(sourceFixture.originalSource.digest);

        const writerResources = [
          ...persistedWork.binding.implementation_paths.map((implementationPath) => 'file:' + implementationPath),
          ...priorWriterTicket.exclusive_resources.filter((resource) => !resource.startsWith('file:')),
        ].sort();

        expect(priorWriterTicket.exclusive_resources.some((resource) => resource.startsWith('file:'))).toBe(false);

        const completedSynthesis = persistedJournal.completed
          .flatMap((wave) => wave.items)
          .find((item) => item.request.action_id === produced.originalItem.request.action_id);

        assert.ok(completedSynthesis);
        expect(completedSynthesis.observation).toEqual(produced.synthesisReport);
        const plan = completedSynthesis.research_normalization;
        assert.ok(plan);
        expect(plan.schema).toBe('ObservedSynthesisRecordPlan/v1');
        expect(plan.observation_digest).toBe(canonicalJsonDigest(produced.synthesisReport));
        expect(plan.result_digest).toBe(produced.validatedSynthesis.digest);
        expect(plan.record_path).toBeTypeOf('string');
        expect(plan.record_path.length).toBeGreaterThan(0);
        expect(plan.record_sha256).toBeTypeOf('string');
        expect(plan.record_sha256).toMatch(/^[a-f0-9]{64}$/u);
        expect(plan.record_path.startsWith(sourceFixture.config.research_decision.paths.research_records + '/')).toBe(
          true,
        );
        expect(plan.record_path.endsWith('.synthesis.json')).toBe(true);

        const synthesisArtifacts = persistedWork.artifacts.filter(
          (artifact) =>
            artifact.schema === produced.validatedSynthesis.schema &&
            artifact.stage_id === 'synthesize_task' &&
            artifact.path === plan.record_path &&
            artifact.sha256 === plan.record_sha256,
        );

        expect(synthesisArtifacts).toHaveLength(1);
        const synthesisArtifact = synthesisArtifacts[0];
        assert.ok(synthesisArtifact);
        expect(synthesisArtifact.artifact_id).toBe(produced.validatedSynthesis.bundle_id);
        const synthesisBytes = readFileSync(path.join(sourceFixture.root, synthesisArtifact.path));
        expect(synthesisBytes.length).toBeLessThanOrEqual(64 * 1024);
        expect(createHash('sha256').update(synthesisBytes).digest('hex')).toBe(plan.record_sha256);
        expect(JSON.parse(synthesisBytes.toString('utf8'))).toEqual(produced.validatedSynthesis);
        expect(persistedJournal.items.some((item) => item.request.stage_id === 'develop_task')).toBe(true);
        expect(
          persistedJournal.items.every((item) => item.issue_id === null && item.host_reservation === undefined),
        ).toBe(true);
        expect(
          persistedJournal.completed
            .flatMap((wave) => wave.items)
            .some((item) => item.request.stage_id === 'develop_task' && item.issue_id !== null),
        ).toBe(false);
        expect(readFileSync(reportPath)).toEqual(reportBytes);

        const developerItem = persistedJournal.items.find((item) => item.request.stage_id === 'develop_task');
        assert.ok(developerItem);
        const implementationPaths = reportedWork.lifecycle.scope.implementation_paths;
        expect(implementationPaths.length).toBeGreaterThan(0);

        const implementationBytes = implementationPaths.map(
          (implementationPath) =>
            [implementationPath, readFileSync(path.join(sourceFixture.root, implementationPath))] as const,
        );

        const contextSourceBytes = readFileSync(path.join(sourceFixture.root, 'AGENT.sidecar.md'));
        const productContextBytes = readFileSync(path.join(sourceFixture.root, 'docs/PRODUCT.md'));
        const contextSourceSha256 = createHash('sha256').update(contextSourceBytes).digest('hex');
        const productContextSha256 = createHash('sha256').update(productContextBytes).digest('hex');
        const issueArgs = [...args, ...expected(current.version), '--issue-wave', 'true'];
        pendingNativeIssue = true;
        const issuedValue = await runSuccessfully(issueArgs);

        const issueResponsePath = path.join(
          sourceFixture.root,
          '.agent/work',
          sourceFixture.identity.work_id,
          'developer-issue-return.json',
        );

        const issueResponseBytes = `${JSON.stringify(issuedValue, null, 2)}\n`;

        if (Buffer.byteLength(issueResponseBytes) > 32 * 1024)
          throw new Error('Public developer issue response exceeds the bounded retained evidence size');
        writeDurable(issueResponsePath, issuedValue);
        const issuedRaw = requireRecord(issuedValue, 'Public developer issue result');
        const issued = parseTestRunPayload(issuedRaw);
        expect(issued.status).toBe('wave_issued');
        const issuedActions = requireIssuedActions(issued);
        expect(issuedActions).toHaveLength(1);
        const issuedDeveloper = issuedActions[0];
        assert.ok(issuedDeveloper);
        const developerIssueId = issuedDeveloper.issue_id;
        assert.ok(isStringValue(developerIssueId));
        const developerHostAttemptId = issuedDeveloper.host_attempt_id;
        assert.ok(isStringValue(developerHostAttemptId));
        expect(issuedDeveloper.request).toEqual(developerItem.request);
        expect(issuedDeveloper.request.schema).toBe('VidaSessionRequest/v1');
        expect(issuedDeveloper.request.run_id).toBe(current.state.run_id);
        expect(issuedDeveloper.request.action_id).toBe(developerItem.request.action_id);
        expect(issuedDeveloper.request.workflow_id).toBe('task_execution');
        expect(issuedDeveloper.request.stage_id).toBe('develop_task');
        expect(issuedDeveloper.request.scope_digest).toBe(sourceFixture.originalSource.digest);
        expect(issuedDeveloper.request.assignment_index).toBe(0);
        expect(issuedDeveloper.action.stage_kind).toBe('develop');
        expect(issuedDeveloper.action.role).toBe('developer-orchestrator');
        expect(issuedDeveloper.action.mutation_scope).toBe('repository_source');
        expect(issuedDeveloper.action.resolved_profile.profile_id).toBe('executor');
        expect(issuedDeveloper.action.resolved_profile.mutation_scope).toBe('repository_source');
        expect(issuedDeveloper.action.consumes).toEqual(['DevelopmentTaskPacket/v1']);
        expect(issuedDeveloper.action.produces).toEqual(['ImplementationResult/v1']);
        const developerContext = issuedDeveloper.configured_context;
        assert.ok(developerContext);
        expect(developerContext.schema).toBe('ConfiguredContext/v1');
        expect(developerContext.work_id).toBe(sourceFixture.identity.work_id);
        expect(developerContext.attempt).toBe(1);
        expect(developerContext.entries).toEqual([
          {
            id: 'project-context',
            kind: 'local',
            location: 'AGENT.sidecar.md',
            title: 'Project-owned requirements and source map',
            status: 'local_excerpt',
            sha256: contextSourceSha256,
            bytes: contextSourceBytes.length,
            content: contextSourceBytes.toString('utf8'),
            truncated: false,
          },
          {
            id: 'project-product-context',
            kind: 'local',
            location: 'docs/PRODUCT.md',
            title: 'Project-owned requirements and source map',
            status: 'local_excerpt',
            sha256: productContextSha256,
            bytes: productContextBytes.length,
            content: productContextBytes.toString('utf8'),
            truncated: false,
          },
        ]);
        expect(developerContext.digest).toMatch(/^[a-f0-9]{64}$/u);
        expect(issuedDeveloper.request.configured_context_digest).toBe(developerContext.digest);
        expect(issuedDeveloper.request.configured_context_files).toEqual([
          {
            path: 'AGENT.sidecar.md',
            sha256: contextSourceSha256,
          },
          {
            path: 'docs/PRODUCT.md',
            sha256: productContextSha256,
          },
        ]);
        const developerPacket = requireRecord(issuedDeveloper.development_packet, 'Issued DevelopmentTaskPacket');
        const packetId = developerPacket.packet_id;
        assert.ok(isStringValue(packetId));
        const packetDigest = developerPacket.digest;
        assert.ok(isStringValue(packetDigest));
        expect(developerPacket.schema).toBe('DevelopmentTaskPacket/v1');
        expect(developerPacket.work_item_id).toBe(sourceFixture.identity.work_id);
        expect(developerPacket.attempt).toBe(1);
        expect(developerPacket.team_id).toBe(input.selection.team);
        expect(developerPacket.workflow_id).toBe('task_execution');
        expect(developerPacket.source_revision).toBe(sourceFixture.originalSource.digest);
        expect(packetId).toMatch(/^[A-Za-z0-9._:-]+$/u);
        expect(packetDigest).toMatch(/^[a-f0-9]{64}$/u);
        expect(developerPacket.owned_paths).toEqual(reportedWork.lifecycle.scope.implementation_paths);
        expect(developerPacket.documentation_refs).toEqual([...sourceFixture.documents, 'AGENT.sidecar.md'].sort());

        sessionLedger = openConfiguredMastraSessionLedger(sourceFixture.root);
        const issuedJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(issuedJournal);
        expect(issued.state_version).toEqual(issuedJournal.version);

        const pendingDeveloper = issuedJournal.state.items.find(
          (item) => item.request.action_id === developerItem.request.action_id,
        );

        assert.ok(pendingDeveloper);
        const hostReservation = pendingDeveloper.host_reservation;
        assert.ok(hostReservation);
        expect(hostReservation.schema).toBe('WorkflowSessionReservation/v1');
        expect(hostReservation.request.workItemId).toBe(sourceFixture.identity.work_id);
        expect(hostReservation.request.workflowId).toBe('task_execution');
        expect(hostReservation.request.stageId).toBe('develop_task');
        expect(hostReservation.request.assignmentIndex).toBe(0);
        expect(hostReservation.receipt.identity).toEqual(sourceFixture.identity);
        expect(pendingDeveloper.issue_id).toBe(developerIssueId);
        expect(hostReservation.receipt.attempt.attempt_id).toBe(developerHostAttemptId);
        expect(hostReservation.approvalAction).toBe('source.write');
        expect(hostReservation.receipt.attempt.status).toBe('started');
        expect(pendingDeveloper.observation).toBeNull();
        expect(
          issuedJournal.state.items.every(
            (item) => item.request.stage_id !== 'develop_task' || item.observation === null,
          ),
        ).toBe(true);
        const issuedHost = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
        const issuedWork = issuedHost.work;
        const issuedLedger = issuedHost.ledger;
        assert.ok(issuedWork);
        assert.ok(issuedLedger);
        assert.ok(issuedHost.workVersion);
        expect(hostReservation.receipt.workVersion).toEqual(issuedHost.workVersion);
        const issuedLease = hostReservation.receipt.attempt.lease;
        assert.ok(issuedLease);
        expect(issuedLease.thread_id).toBe(priorWriterLease.thread_id);
        expect(issuedLease.generation).toBe(persistedLedger.open_generation);
        expect(issuedLease.ticket_id).not.toBe(priorWriterLease.ticket_id);
        expect(hostReservation.authorization?.approval?.status).toBe('commit_unknown');
        const activeWriterTicket = issuedLedger.tickets.find((ticket) => ticket.ticket_id === issuedLease.ticket_id);
        assert.ok(activeWriterTicket);
        expect(activeWriterTicket.ticket_id).toBeTruthy();
        expect(activeWriterTicket.ticket_id).not.toBe(priorWriterTicket.ticket_id);
        expect(activeWriterTicket.work_id).toBe(sourceFixture.identity.work_id);
        expect(activeWriterTicket.thread_id).toBe(issuedLease.thread_id);
        expect(activeWriterTicket.generation).toBe(issuedLease.generation);
        expect(activeWriterTicket.source_revision).toBe(persistedWork.binding.work_source_revision);
        expect(activeWriterTicket.status).toBe('active');
        expect(activeWriterTicket.exclusive_resources).toEqual(writerResources);
        expect(activeWriterTicket.active_resources).toEqual(writerResources);
        expect(activeWriterTicket.blocked_resources).toEqual([]);
        expect(activeWriterTicket.claim_ids).toHaveLength(1);
        const activeClaimId = activeWriterTicket.claim_ids[0];
        assert.ok(activeClaimId);
        expect(activeClaimId).not.toBe(priorWriterTicket.claim_ids[0]);
        const activeWriterClaim = issuedLedger.claims.find((claim) => claim.claim_id === activeClaimId);
        assert.ok(activeWriterClaim);
        expect(activeWriterClaim.ticket_id).toBe(activeWriterTicket.ticket_id);
        expect(activeWriterClaim.work_id).toBe(activeWriterTicket.work_id);
        expect(activeWriterClaim.thread_id).toBe(issuedLease.thread_id);
        expect(activeWriterClaim.generation).toBe(issuedLease.generation);
        expect(activeWriterClaim.resources).toEqual(writerResources);
        expect(activeWriterClaim.status).toBe('active');
        expect(issuedLedger.claims.filter((claim) => claim.ticket_id === activeWriterTicket.ticket_id)).toEqual([
          activeWriterClaim,
        ]);

        const releasedPriorTicket = issuedLedger.tickets.find(
          (ticket) => ticket.ticket_id === priorWriterTicket.ticket_id,
        );

        assert.ok(releasedPriorTicket);
        expect(releasedPriorTicket.status).toBe('released');
        expect(releasedPriorTicket.active_resources).toEqual([]);
        expect(issuedWork.lease).toEqual(issuedLease);

        const startedAttempt = issuedWork.execution.assignment_attempts.find(
          (attempt) => attempt.attempt_id === developerHostAttemptId,
        );

        assert.ok(startedAttempt);
        expect(startedAttempt).toEqual(hostReservation.receipt.attempt);
        expect(startedAttempt.status).toBe('started');
        expect(startedAttempt.stage_id).toBe('develop_task');
        expect(startedAttempt.assignment_index).toBe(0);
        const expectedWorkRevision = persistedWork.revision + 2;
        expect(issuedWork).toEqual({
          ...persistedWork,
          revision: expectedWorkRevision,
          lease: issuedLease,
          execution: {
            ...persistedWork.execution,
            assignment_attempts: [...persistedWork.execution.assignment_attempts, hostReservation.receipt.attempt],
          },
          lifecycle: {
            ...persistedWork.lifecycle,
            revision: expectedWorkRevision,
          },
        });

        for (const [implementationPath, bytes] of implementationBytes)
          expect(readFileSync(path.join(sourceFixture.root, implementationPath))).toEqual(bytes);

        const syntheticSummary = 'Controlled unit-test observation; no developer was dispatched.';

        const syntheticObservation = {
          schema: 'VidaSessionObservation/v1',
          action_id: issuedDeveloper.request.action_id,
          host_attempt_id: developerHostAttemptId,
          changed_paths: ['docs/PRODUCT.md'],
          issue_id: developerIssueId,
          agent_id: 'fixture:controlled-report',
          tool_call_ref: `fixture:controlled-report:${developerIssueId}`,
          status: 'reported_complete',
          summary: syntheticSummary,
          output_digest: canonicalJsonDigest(syntheticSummary),
          evidence_refs: ['fixture:synthetic-unit-observation'],
        } satisfies SessionBridgeObservation;

        const syntheticReportPath = path.join(
          sourceFixture.root,
          '.agent/work',
          sourceFixture.identity.work_id,
          'controlled-developer-report.json',
        );

        writeDurable(syntheticReportPath, syntheticObservation);
        const reportExpected = expected(issuedJournal.version);
        const reportArgs = [...args, ...reportExpected, '--report', syntheticReportPath];
        const beforeRefusalHost = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
        const beforeRefusalJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(beforeRefusalJournal);
        const changedProductBytes = Buffer.concat([productContextBytes, Buffer.from('\nControlled fixture output.\n')]);
        const changedSidecarBytes = Buffer.concat([contextSourceBytes, Buffer.from('\nTemporary context drift.\n')]);
        writeFileSync(path.join(sourceFixture.root, 'docs/PRODUCT.md'), changedProductBytes);
        writeFileSync(path.join(sourceFixture.root, 'AGENT.sidecar.md'), changedSidecarBytes);
        const driftedDatabase = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
        await assert.rejects(run(reportArgs), (error: unknown) => {
          expect(error).toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Configured context changed outside the admitted native output.',
          });

          return true;
        });
        expect(sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity)).toEqual(beforeRefusalHost);
        const afterRefusalJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(afterRefusalJournal);
        expect(afterRefusalJournal).toEqual(beforeRefusalJournal);

        const afterRefusalDatabase = inspectHostWorkspaceDatabase(
          sourceFixture.root,
          databaseRelativePath,
          workspaceId,
        );

        expect(afterRefusalDatabase).toEqual(driftedDatabase);
        writeFileSync(path.join(sourceFixture.root, 'AGENT.sidecar.md'), contextSourceBytes);
        expect(readFileSync(path.join(sourceFixture.root, 'docs/PRODUCT.md'))).toEqual(changedProductBytes);
        const acceptedRaw = requireRecord(await runSuccessfully(reportArgs), 'Controlled synthetic developer report');
        expect(acceptedRaw.status).toBe('resumed');
        expect(acceptedRaw.completed_observations).toContainEqual(syntheticObservation);
        const acceptedJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(acceptedJournal);

        const completedDeveloper = acceptedJournal.state.completed
          .flatMap((wave) => wave.items)
          .find((item) => item.request.action_id === issuedDeveloper.request.action_id);

        assert.ok(completedDeveloper);
        expect(completedDeveloper.issue_id).toBe(developerIssueId);
        expect(completedDeveloper.observation).toEqual(syntheticObservation);
        const acceptedHost = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
        assert.ok(acceptedHost.work && acceptedHost.ledger);

        const completedAttempt = acceptedHost.work.execution.assignment_attempts.find(
          (attempt) => attempt.attempt_id === developerHostAttemptId,
        );

        assert.ok(completedAttempt);
        expect(completedAttempt.status).toBe('completed');
        assert.ok(acceptedHost.work.lease);

        const executionTicket = acceptedHost.ledger.tickets.find(
          (ticket) => ticket.ticket_id === acceptedHost.work?.lease?.ticket_id,
        );

        assert.ok(executionTicket);
        expect(executionTicket.exclusive_resources).toEqual(['execution:' + sourceFixture.identity.work_id]);

        const releasedWriterTicket = acceptedHost.ledger.tickets.find(
          (ticket) => ticket.ticket_id === issuedLease.ticket_id,
        );

        assert.ok(releasedWriterTicket);
        expect(releasedWriterTicket.status).toBe('released');
        expect(releasedWriterTicket.active_resources).toEqual([]);
        expect(acceptedJournal.state.items.some((item) => item.request.stage_id === 'develop_task')).toBe(false);
        pendingNativeIssue = false;
        const validationVersion = acceptedJournal.version;
        pendingNativeIssue = true;

        const validationRaw = requireRecord(
          await runSuccessfully([...args, ...expected(validationVersion), '--issue-wave', 'true']),
          'Issued validation wave',
        );

        const validationIssued = parseTestRunPayload(validationRaw);
        expect(validationIssued.status).toBe('wave_issued');
        const validationActions = requireIssuedActions(validationIssued);
        expect(validationActions).toHaveLength(2);
        expect(validationActions.every((item) => item.request.stage_id === 'validate_focused')).toBe(true);
        assert.ok(Array.isArray(validationRaw.issued_actions));

        for (const rawAction of validationRaw.issued_actions) {
          const issuedAction = requireRecord(rawAction, 'Issued validation action');
          const implementation = requireRecord(issuedAction.implementation_result, 'Issued implementation result');
          const packet = requireRecord(issuedAction.development_packet, 'Issued validation packet');
          expect(implementation).toMatchObject({
            schema: 'ImplementationResult/v1',
            packet_id: packet.packet_id,
            implementation_fingerprint: acceptedJournal.state.source_scope?.digest,
            changed_paths: ['docs/PRODUCT.md'],
          });
        }

        const validationJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(validationJournal);
        expect(validationIssued.state_version).toEqual(validationJournal.version);
        expect(validationJournal.state.items.every((item) => item.issue_id !== null && item.observation === null)).toBe(
          true,
        );
        const afterValidationIssue = sessionLedger.hostState.readHostStateSnapshot(sourceFixture.identity);
        assert.ok(afterValidationIssue.work?.lease && afterValidationIssue.ledger);
        expect(afterValidationIssue.work.execution.assignment_attempts).toEqual(
          acceptedHost.work.execution.assignment_attempts,
        );

        const validationTicket = afterValidationIssue.ledger.tickets.find(
          (ticket) => ticket.ticket_id === afterValidationIssue.work?.lease?.ticket_id,
        );

        assert.ok(validationTicket);
        expect(validationTicket.exclusive_resources).toEqual(['execution:' + sourceFixture.identity.work_id]);
        expect(validationRaw.validation_receipt_statuses).toEqual([]);
        let validatorVersion = validationJournal.version;

        for (const item of validationActions) {
          const summary = JSON.stringify({
            schema: 'VidaValidatorVerdict/v1',
            verdict: 'pass',
            findings: [],
            evidence_refs: ['local://fixture/controlled-validator-result'],
          });

          const observation = {
            schema: 'VidaSessionObservation/v1',
            action_id: item.request.action_id,
            issue_id: item.issue_id,
            agent_id: `fixture:validator-${item.request.role}`,
            tool_call_ref: `fixture:validator-${item.request.action_id}`,
            status: 'reported_complete',
            summary,
            output_digest: canonicalJsonDigest(summary),
            evidence_refs: ['local://fixture/controlled-validator-result'],
          };

          const reportFile = path.join(sourceFixture.root, `validator-${item.request.assignment_index}.json`);
          writeFileSync(reportFile, JSON.stringify(observation), { flag: 'wx' });

          const reported = parseTestRunPayload(
            await runSuccessfully([...args, ...expected(validatorVersion), '--report', reportFile]),
          );

          validatorVersion = requireStateVersion(reported.state_version);
          const observedJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
          assert.ok(observedJournal);

          const observedItems: readonly unknown[] = [
            ...observedJournal.state.items,
            ...observedJournal.state.completed.flatMap((wave) => wave.items),
          ];

          const observedItem = requireRecord(
            observedItems.find((candidate) => {
              const entry = requireRecord(candidate, 'Observed validator journal item');

              return requireRecord(entry.request, 'Observed validator request').action_id === item.request.action_id;
            }),
            'Matching observed validator journal item',
          );

          expect(observedItem.issue_id).toBe(item.issue_id);
          expect(observedItem.observation).toEqual(observation);
        }

        pendingNativeIssue = false;
        const nextJournal = sessionLedger.resume(sourceFixture.identity.work_id, 1);
        assert.ok(nextJournal);
        expect(nextJournal.state.items.every((item) => item.issue_id === null)).toBe(true);
        expect(
          nextJournal.state.items.every((item) => {
            const stage = sourceFixture.config.workflows.task_execution?.stages.find(
              (entry) => entry.id === item.request.stage_id,
            );

            return stage?.kind === 'test' && stage.consumes.includes('ValidationReceipt/v1');
          }),
        ).toBe(true);
        pendingNativeIssue = true;

        const testerRaw = requireRecord(
          await runSuccessfully([...args, ...expected(validatorVersion), '--issue-wave', 'true']),
          'Issued tester with observed validation receipts',
        );

        expect(testerRaw.status).toBe('wave_issued');
        const testerActions = requireIssuedActions(parseTestRunPayload(testerRaw));
        expect(testerActions).toHaveLength(nextJournal.state.items.length);
        expect(testerActions.map((item) => item.request.action_id)).toEqual(
          nextJournal.state.items.map((item) => item.request.action_id),
        );
        assert.ok(Array.isArray(testerRaw.validation_receipt_statuses));
        expect(testerRaw.validation_receipt_statuses).toHaveLength(validationActions.length);
        expect(
          testerRaw.validation_receipt_statuses
            .map((value) => {
              const receipt = requireRecord(value, 'Observed validation receipt status');
              expect(receipt.receipt_id).toMatch(/^validation-[a-f0-9]{40}$/);
              expect(receipt.verdict).toBe('pass');
              expect(receipt.implementation_fingerprint).toBe(acceptedJournal.state.source_scope?.digest);
              assert.equal(isStringValue(receipt.validator_role), true);

              return receipt.validator_role;
            })
            .sort((left, right) => String(left).localeCompare(String(right))),
        ).toEqual(validationActions.map((item) => item.request.role).sort((left, right) => left.localeCompare(right)));
        completed = true;
      } catch (error) {
        failures.push(error);
      } finally {
        if (sessionLedger) {
          const ledgerToClose = sessionLedger;
          sessionLedger = undefined;

          try {
            ledgerToClose.close();
          } catch (error) {
            failures.push(error);
          }
        }

        if (fixture) {
          const ownerToClose = fixture;
          fixture = undefined;

          try {
            await ownerToClose.close();
          } catch (error) {
            failures.push(error);
          }
        }
      }

      if (failures.length > 0 || !completed) {
        if (root) process.stderr.write(`Retained failed native synthesis CLI fixture: ${root}\n`);

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, 'Native synthesis CLI operation or resource close failed');
        throw new Error('Native synthesis CLI fixture did not complete');
      }

      if (root && pendingNativeIssue)
        process.stderr.write(
          JSON.stringify({
            operation: 'native-synthesis-cli',
            root,
            cleanup: 'retained',
            reason: 'issued-readonly-outcome-unobserved',
          }) + '\n',
        );
      else if (root) rmSync(root, { recursive: true, force: true });
    }, 60_000);

    test('reports a fresh paused read-only replacement through public run', async () => {
      let root: string | undefined;
      let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
      let observerLedger: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;
      let completed = false;
      const failures: unknown[] = [];

      try {
        fixture = await createInitialSourceWorkFixture({
          cooperativeSynthesis: true,
          researchSynthesis: true,
          researchAssignments: 1,
          onRoot: (value) => (root = value),
        });
        const sourceFixture = fixture;
        const input = admittedInput(sourceFixture);
        const initial = continuationState(sourceFixture);
        const sourceScope = initial.journal.source_scope;
        assert.ok(sourceScope && sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);
        const projectId = sourceFixture.identity.project_ids[0];
        const sourceEntry = sourceScope.entries[0];
        const acceptedAcIds = initial.work.binding.ac_ids;
        assert.ok(projectId && sourceEntry && acceptedAcIds.length > 0);
        await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);
        const pausedFixture = pauseReadonlyDispatchHostFixture(sourceFixture);
        const oldItem = pausedFixture.item;
        const oldActionId = oldItem.request.action_id;
        const oldIssueId = pausedFixture.issueId;

        const repair = [
          '--kind',
          'readonly-dispatch',
          '--project-root',
          sourceFixture.root,
          '--repair-id',
          pausedFixture.plan.repair_id,
          '--actor',
          pausedFixture.plan.actor,
          '--timestamp',
          pausedFixture.plan.timestamp,
          '--projects',
          sourceFixture.identity.project_ids.join(','),
          '--work-id',
          sourceFixture.identity.work_id,
          '--attempt',
          '1',
          '--action-id',
          oldActionId,
          '--issue-id',
          oldIssueId,
          '--native-handle',
          pausedFixture.plan.prior_native_handle,
        ];

        const planned = requireRecord(
          await runReconcileArtifacts(['--mode', 'plan', ...repair]),
          'readonly repair plan',
        );

        expect(planned.status).toBe('planned');

        const applied = requireRecord(
          await runReconcileArtifacts(['--mode', 'apply', ...repair.slice(0, 6)]),
          'readonly repair apply',
        );

        expect(applied.status).toBe('prepared');
        expect(applied.old_issue_outcome).toBe('unknown');

        await sourceFixture.close();

        const args = [
          '--project-root',
          sourceFixture.root,
          '--repository',
          sourceFixture.config.repository.repository_id,
          '--project',
          projectId,
          '--work-path',
          sourceFixture.documents[0],
          '--work-id',
          sourceFixture.identity.work_id,
          '--attempt',
          '1',
          '--scope-digest',
          sourceScope.digest,
          '--team',
          input.selection.team,
          '--kind',
          input.selection.kind,
          '--intent',
          input.selection.intent,
          '--workflow',
          initial.work.binding.workflow_id,
        ];

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const issuedRaw = requireRecord(
          await run([...args, ...expected(pausedFixture.journal.version), '--issue-wave', 'true']),
          'issued readonly replacement',
        );

        const issued = parseTestRunPayload({
          schema: issuedRaw.schema,
          status: issuedRaw.status,
          state_version: issuedRaw.state_version,
        });

        assert.ok(Array.isArray(issuedRaw.issued_actions));
        expect(issuedRaw.issued_actions).toHaveLength(1);
        const replacement = requireRecord(issuedRaw.issued_actions[0], 'readonly replacement action');
        const replacementRequest = requireRecord(replacement.request, 'readonly replacement request');
        assert.ok(isStringValue(replacement.issue_id) && isStringValue(replacementRequest.action_id));
        const replacementActionId = replacementRequest.action_id;
        const replacementIssueId = replacement.issue_id;
        expect(replacementRequest.action_id).not.toBe(oldActionId);
        expect(replacement.issue_id).not.toBe(oldIssueId);
        expect(replacementRequest.stage_id).toBe('research_parallel');
        expect(replacement.instruction_activation).toBeDefined();
        const sourceId = 'replacement-admitted-source';

        const output = {
          schema: 'VidaResearchObservationOutput/v1',
          topic: 'Replacement read-only research',
          objective: 'Report the admitted fixture source after replacement activation.',
          question: 'What does the admitted fixture document support?',
          source_refs: [
            {
              source_id: sourceId,
              source_kind: 'internal',
              locator: sourceEntry.path,
              title: 'Admitted fixture document',
              claim: `${acceptedAcIds.join(' ')}: the admitted source supports this read-only finding.`,
              retrieved_at: '2026-10-25T00:00:00Z',
              version_or_date: '2026-10-25',
              independence_group: 'fixture',
              digest: sourceEntry.sha256,
            },
          ],
          findings: [
            {
              finding_id: 'replacement-admitted-source',
              statement: 'The admitted fixture document is present.',
              source_ids: [sourceId],
              evidence_class: 'Code',
              status: 'confirmed',
            },
          ],
          uncertainties: [],
          conflicts: [],
          evidence_classes: ['Code'],
          br_ids: [],
          sr_ids: [],
          ac_ids: [...acceptedAcIds],
          gap_ids: [],
          options: [
            {
              option_id: 'retain',
              label: 'Retain evidence',
              description: 'Preserve the bounded result.',
              evidence_refs: [sourceId],
            },
          ],
          recommendation: {
            option_id: 'retain',
            rationale: 'The admitted source supports the finding.',
            evidence_refs: [sourceId],
          },
          completeness: {
            status: 'pass',
            required_questions: ['What does the admitted fixture document support?'],
            answered_questions: ['What does the admitted fixture document support?'],
            missing_questions: [],
            material_gaps: [],
            external_validation: {
              required: false,
              source_count: 0,
              minimum_sources: 0,
              status: 'not_required',
              live_check: null,
            },
          },
          readiness: 'informational',
        };

        const summary = JSON.stringify(output);

        const reportPath = path.join(
          sourceFixture.root,
          '.agent',
          'work',
          sourceFixture.identity.work_id,
          'replacement-report.json',
        );

        const observation = (reportSummary: string): SessionBridgeObservation => ({
          schema: 'VidaSessionObservation/v1',
          action_id: replacementActionId,
          issue_id: replacementIssueId,
          agent_id: 'fixture:replacement-researcher',
          tool_call_ref: `fixture:replacement:${replacementActionId}`,
          status: 'reported_complete',
          summary: reportSummary,
          output_digest: canonicalJsonDigest(reportSummary),
          evidence_refs: [sourceId],
        });

        const foreignReportPath = path.join(path.dirname(reportPath), 'replacement-foreign-report.json');
        writeFileSync(
          foreignReportPath,
          JSON.stringify(observation(JSON.stringify({ ...output, ac_ids: ['AC-FOREIGN'] }))),
          { flag: 'wx' },
        );
        const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);

        const databaseRelativePath = path.relative(
          sourceFixture.root,
          sessionHandoffDatabasePath(sourceFixture.root, sourceFixture.config),
        );

        const inspectReplacementState = () =>
          inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);

        const beforeDenied = inspectReplacementState();
        const issuedJournal = beforeDenied.journals[0];
        const activation = issuedJournal?.state.items[0]?.research_activation;
        assert.ok(activation);
        expect(issuedJournal?.state.items[0]?.research_normalization).toBeUndefined();
        const activationHistoryFile = path.join(sourceFixture.root, activation.plan.history_path);
        const activationHistory = readFileSync(activationHistoryFile);

        const retrieved = requireRecord(
          await run([...args, ...expected(requireStateVersion(issued.state_version)), '--issue-wave', 'true']),
          'retrieved readonly replacement',
        );

        expect(retrieved.status).toBe('wave_retrieved');
        expect(retrieved.issued_actions).toEqual(issuedRaw.issued_actions);
        expect(retrieved.state_version).toEqual(issued.state_version);
        expect(inspectReplacementState()).toEqual(beforeDenied);
        expect(readFileSync(activationHistoryFile).equals(activationHistory)).toBe(true);
        await assert.rejects(
          run([...args, ...expected(requireStateVersion(issued.state_version)), '--report', foreignReportPath]),
          { code: 'GAP-VIDA-RUN-REPORT-001', message: 'Replacement research output differs from required scope.' },
        );
        const afterDenied = inspectReplacementState();
        expect(afterDenied).toEqual(beforeDenied);
        writeFileSync(reportPath, JSON.stringify(observation(summary)), { flag: 'wx' });
        const reportOpens = spyOn(fs, 'openSync');
        let reported: Record<string, CanonicalJsonValue>;

        try {
          // SAFETY: the run payload is the CLI's VidaAgentRunResult/v1 JSON contract; every member is emitted as
          // a structural canonical value, and the shared requireRecord gate cannot narrow to canonical, so assert
          // at this single producer gate for the property reads below.
          reported = requireRecord(
            await run([...args, ...expected(requireStateVersion(issued.state_version)), '--report', reportPath]),
            'replacement public report',
          ) as Record<string, CanonicalJsonValue>;
          expect(reportOpens.mock.calls.filter(([file]) => file === reportPath)).toHaveLength(1);
        } finally {
          reportOpens.mockRestore();
        }

        expect(reported.status).toBe('replacement_observed');
        expect(reported.prior_issue_outcome).toBe('unknown');
        expect(reported.issued_actions).toEqual([]);
        expect(reported.next_actions).toEqual([]);
        expect(reported.resume_status).toBe('ready_to_resume');
        const afterReport = inspectReplacementState();
        const resultingJournal = afterReport.journals[0];
        assert.ok(resultingJournal);
        const replacementResult = resultingJournal.state.items.find((item) => item.request.action_id === oldActionId);
        expect(replacementResult?.issue_id).toBe(replacement.issue_id);
        expect(replacementResult?.observation?.status).toBe('reported_complete');
        expect(replacementResult?.observation).toEqual({ ...observation(summary), action_id: oldActionId });
        const normalization = replacementResult?.research_normalization;
        assert.ok(normalization);

        const normalizedRecord = requireRecord(
          parseJsonUnknown(readFileSync(path.join(sourceFixture.root, normalization.record_path), 'utf8')),
          'normalized replacement research',
        );

        expect(normalizedRecord).toMatchObject({
          schema: 'ResearchResult/v1',
          work_item_id: sourceFixture.identity.work_id,
          source_refs: output.source_refs,
          ac_ids: acceptedAcIds,
          digest: normalization.result_digest,
        });
        observerLedger = openConfiguredMastraSessionLedger(sourceFixture.root);
        expect(observerLedger.replacementDispatch(sourceFixture.identity.work_id, 1, oldActionId)?.prior_issue_id).toBe(
          oldIssueId,
        );
        completed = true;
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          observerLedger?.close();
        } catch (error) {
          failures.push(error);
        }

        try {
          await fixture?.close();
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length > 0 || !completed) {
        if (root) process.stderr.write(`Retained failed readonly replacement report fixture: ${root}\n`);

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, 'Readonly replacement report or resource close failed');
        throw new Error('Readonly replacement public report fixture did not complete');
      }

      if (root)
        process.stderr.write(
          JSON.stringify({
            operation: 'readonly-replacement-public-report',
            root,
            cleanup: 'retained',
            reason: 'original-readonly-issue-unknown',
          }) + '\n',
        );
    }, 60_000);

    test('recovers an unexposed research wave after activation preparation fails', async () => {
      let root: string | undefined;
      let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
      let activationSpy: { mockRestore(): void } | undefined;
      let completed = false;
      const failures: unknown[] = [];
      const marker = new Error('second research activation preparation failed');

      try {
        fixture = await createInitialSourceWorkFixture({
          researchSynthesis: true,
          researchAssignments: 2,
          onRoot: (value) => (root = value),
        });
        const sourceFixture = fixture;
        const input = admittedInput(sourceFixture);
        const initial = continuationState(sourceFixture);
        const sourceScope = initial.journal.source_scope;
        assert.ok(sourceScope && sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);
        const projectId = sourceFixture.identity.project_ids[0];
        assert.ok(projectId);

        const args = [
          '--project-root',
          sourceFixture.root,
          '--repository',
          sourceFixture.config.repository.repository_id,
          '--project',
          projectId,
          '--work-path',
          sourceFixture.documents[0],
          '--work-id',
          sourceFixture.identity.work_id,
          '--attempt',
          '1',
          '--scope-digest',
          sourceScope.digest,
          '--team',
          input.selection.team,
          '--kind',
          input.selection.kind,
          '--intent',
          input.selection.intent,
          '--workflow',
          'task_execution',
        ];

        await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);
        const ownerToClose = fixture;
        fixture = undefined;
        await ownerToClose.close();

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const prepared = parseTestRunPayload(await run(args));
        const preparedVersion = requireStateVersion(prepared.state_version);
        const databaseRelativePath = sessionHandoffDatabaseRelativePath(sourceFixture.config);
        const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);
        const readSnapshot = () => inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
        let activationCalls = 0;
        const activate = observedResearchActivation.issueObservedResearchActivation;
        activationSpy = spyOn(observedResearchActivation, 'issueObservedResearchActivation').mockImplementation(
          async (activationInput) => {
            activationCalls += 1;

            if (activationCalls === 2) throw marker;

            return await activate(activationInput);
          },
        );
        let issueFailure: unknown;

        try {
          await run([...args, ...expected(preparedVersion), '--issue-wave', 'true']);
        } catch (error) {
          issueFailure = error;
        } finally {
          activationSpy.mockRestore();
          activationSpy = undefined;
        }

        expect(issueFailure).toBe(marker);
        expect(activationCalls).toBe(2);

        const beforeRecovery = readSnapshot();

        const beforeJournal = beforeRecovery.journals.find(
          (entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1,
        );

        assert.ok(beforeJournal);
        expect(beforeJournal.state.research_wave_exposure).toBe('preparing');
        expect(beforeJournal.state.items).toHaveLength(2);
        const originalIssueIds = beforeJournal.state.items.map((item) => item.issue_id);
        expect(originalIssueIds.every((issueId) => isStringValue(issueId))).toBe(true);
        expect(new Set(originalIssueIds).size).toBe(2);
        const firstActivation = beforeJournal.state.items[0]?.research_activation;
        assert.ok(firstActivation);
        expect(firstActivation.plan.history_path).toBe(
          path.posix.join(
            sourceFixture.config.research_decision.paths.activation_history,
            sourceFixture.identity.work_id,
            'instruction-activation-history.jsonl',
          ),
        );
        const historyFile = path.join(sourceFixture.root, firstActivation.plan.history_path);
        const beforeHistory = readFileSync(historyFile);
        expect(beforeHistory.toString('utf8').endsWith('\n')).toBe(true);
        const parsedBeforeHistory: unknown = beforeHistory.toString('utf8').trimEnd().split('\n').map(parseJsonUnknown);
        expect(parsedBeforeHistory).toEqual([firstActivation.use]);
        expect(beforeJournal.state.items[1]?.research_activation).toBeUndefined();
        expect(beforeJournal.state.items.every((item) => item.observation === null)).toBe(true);
        expect(beforeJournal.state.items.every((item) => item.host_reservation === undefined)).toBe(true);

        const beforeWork = beforeRecovery.work.find(
          (entry) => entry.identity.work_id === sourceFixture.identity.work_id,
        );

        assert.ok(beforeWork);
        expect(beforeWork.state.execution.assignment_attempts).toEqual([]);

        const recoveredRaw = requireRecord(
          await run([...args, ...expected(beforeJournal.version), '--issue-wave', 'true']),
          'Recovered public research wave result',
        );

        const recovered = parseTestRunPayload(recoveredRaw);
        expect(recovered.status).toBe('wave_recovered');
        expect(recovered.research_preparation_status).toBe('exposure_possible');
        const recoveredActions = requireIssuedActions(recovered);
        expect(recoveredActions).toHaveLength(2);
        expect(recoveredActions.map((action) => action.issue_id)).toEqual(originalIssueIds);
        const afterRecovery = readSnapshot();

        const recoveredJournal = afterRecovery.journals.find(
          (entry) => entry.work_id === sourceFixture.identity.work_id && entry.attempt === 1,
        );

        assert.ok(recoveredJournal);
        expect(recovered.state_version).toEqual(recoveredJournal.version);
        expect(recoveredJournal.state.research_wave_exposure).toBe('possible');
        expect(recoveredJournal.state.items.map((item) => item.issue_id)).toEqual(originalIssueIds);
        expect(recoveredJournal.state.items[0]?.research_activation).toEqual(firstActivation);
        assert.ok(recoveredJournal.state.items[1]?.research_activation);
        const recoveredHistory = readFileSync(historyFile);
        expect(recoveredHistory.subarray(0, beforeHistory.length).equals(beforeHistory)).toBe(true);
        expect(recoveredHistory.toString('utf8').endsWith('\n')).toBe(true);

        const parsedRecoveredHistory: unknown = recoveredHistory
          .toString('utf8')
          .trimEnd()
          .split('\n')
          .map(parseJsonUnknown);

        expect(parsedRecoveredHistory).toEqual(
          recoveredJournal.state.items.map((item) => item.research_activation?.use),
        );
        expect(recoveredActions.map((action) => action.instruction_activation)).toEqual(
          recoveredJournal.state.items.map((item) => item.research_activation?.use),
        );
        expect(recoveredJournal.state.items.every((item) => item.observation === null)).toBe(true);
        expect(recoveredJournal.state.items.every((item) => item.host_reservation === undefined)).toBe(true);
        expect(afterRecovery.work).toEqual(beforeRecovery.work);
        expect(afterRecovery.ledger).toEqual(beforeRecovery.ledger);

        let repeatedIssueFailure: unknown;

        try {
          await run([...args, ...expected(requireStateVersion(recovered.state_version)), '--issue-wave', 'true']);
        } catch (error) {
          repeatedIssueFailure = error;
        }

        expect(repeatedIssueFailure).toMatchObject({
          code: 'GAP-VIDA-RUN-EXECUTION-001',
          message:
            'Research batch exposure may already have occurred; report or reconcile the existing issue before any retry.',
        });
        const afterDeniedRetry = readSnapshot();
        expect(afterDeniedRetry.work).toEqual(afterRecovery.work);
        expect(afterDeniedRetry.ledger).toEqual(afterRecovery.ledger);
        expect(afterDeniedRetry.journals).toEqual(afterRecovery.journals);
        expect(afterDeniedRetry.admission_attempts).toEqual(afterRecovery.admission_attempts);
        expect(readFileSync(historyFile).equals(recoveredHistory)).toBe(true);
        completed = true;
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          activationSpy?.mockRestore();
        } catch (error) {
          failures.push(error);
        }

        try {
          await fixture?.close();
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length > 0 || !completed) {
        if (root) process.stderr.write(`Retained failed research preparation recovery fixture: ${root}\n`);

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, 'Research preparation recovery assertions or resource close failed');
        throw new Error('Research preparation recovery fixture did not complete');
      }

      if (root)
        process.stderr.write(
          JSON.stringify({
            operation: 'research-preparation-recovery',
            root,
            cleanup: 'retained',
            reason: 'issued-readonly-outcome-unobserved',
          }) + '\n',
        );
    }, 60_000);

    test('refuses partially issued research preparation before context admission through public run', async () => {
      let root: string | undefined;
      let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
      let completed = false;

      try {
        fixture = await createInitialSourceWorkFixture({
          researchSynthesis: true,
          researchAssignments: 2,
          onRoot: (value) => (root = value),
        });
        const sourceFixture = fixture;
        const input = admittedInput(sourceFixture);
        const initial = continuationState(sourceFixture);
        const sourceScope = initial.journal.source_scope;
        assert.ok(sourceScope && sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);
        const projectId = sourceFixture.identity.project_ids[0];
        assert.ok(projectId);

        const args = [
          '--project-root',
          sourceFixture.root,
          '--repository',
          sourceFixture.config.repository.repository_id,
          '--project',
          projectId,
          '--work-path',
          sourceFixture.documents[0],
          '--work-id',
          sourceFixture.identity.work_id,
          '--attempt',
          '1',
          '--scope-digest',
          sourceScope.digest,
          '--team',
          input.selection.team,
          '--kind',
          input.selection.kind,
          '--intent',
          input.selection.intent,
          '--workflow',
          'task_execution',
        ];

        await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);
        await sourceFixture.bridge.close();
        sourceFixture.bridge = null;
        sourceFixture.ledger.close();
        sourceFixture.ledger = null;
        sourceFixture.database?.close(true);
        sourceFixture.database = null;
        sourceFixture.store = null;

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const prepared = parseTestRunPayload(await run(args));
        const preparedVersion = requireStateVersion(prepared.state_version);
        const issued = parseTestRunPayload(await run([...args, ...expected(preparedVersion), '--issue-wave', 'true']));
        const issuedActions = requireIssuedActions(issued);
        expect(issuedActions).toHaveLength(2);
        const issuedAction = issuedActions[0];
        assert.ok(issuedAction?.issue_id);
        let journalVersion: StateVersion | undefined;
        const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);
        const databasePath = sessionHandoffDatabasePath(sourceFixture.root, sourceFixture.config);
        const database = new Database(databasePath);

        try {
          const row = database
            .query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
              'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
            )
            .get(workspaceId, sourceFixture.identity.work_id, 1);

          assert.ok(row);

          const stateValue: unknown = JSON.parse(row.payload);

          if (!isRecord(stateValue)) throw Error('persisted journal state is not an object');
          const state = stateValue;
          const itemsValue: unknown = state.items;

          if (!Array.isArray(itemsValue)) throw Error('persisted journal items are absent');
          const items: readonly unknown[] = itemsValue;

          expect(state.research_wave_exposure).toBe('possible');
          expect(items).toHaveLength(2);
          expect(items.every((item) => isRecord(item) && item.issue_id !== null)).toBe(true);

          const partial = {
            ...state,
            research_wave_exposure: 'preparing' as const,
            items: items.map((item, index) => {
              if (index !== 1) return item;
              const itemRecord = requireRecord(item, 'persisted journal item');

              const unprepared = Object.fromEntries(
                Object.entries({ ...itemRecord, issue_id: null, observation: null }).filter(
                  ([key]) =>
                    key !== 'host_reservation' && key !== 'research_activation' && key !== 'research_normalization',
                ),
              );

              return unprepared;
            }),
          };

          const update = database
            .query(
              'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND revision=? AND digest=?',
            )
            .run(
              row.revision + 1,
              canonicalJson(partial),
              canonicalJsonDigest(partial),
              workspaceId,
              sourceFixture.identity.work_id,
              1,
              row.revision,
              row.digest,
            );

          expect(update.changes).toBe(1);
          journalVersion = { revision: row.revision + 1, digest: canonicalJsonDigest(partial) };
        } finally {
          database.close(true);
        }

        const databaseRelativePath = path.relative(sourceFixture.root, databasePath);
        const beforeRecovery = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
        const journal = beforeRecovery.journals[0];
        assert.ok(journal);
        expect(journal.state.research_wave_exposure).toBe('preparing');
        expect(journal.state.items.map((item) => item.issue_id)).toEqual([issuedAction.issue_id, null]);
        expect(journal.state.items[0]?.issue_id).toBe(issuedAction.issue_id);
        assert.ok(journalVersion);
        const validatingLedger = openConfiguredMastraSessionLedger(sourceFixture.root);

        try {
          expect(validatingLedger.resume(sourceFixture.identity.work_id, 1)?.state).toEqual(journal.state);
        } finally {
          validatingLedger.close();
        }

        await Promise.resolve(
          expect(run([...args, ...expected(journalVersion), '--issue-wave', 'true'])).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-EXECUTION-001',
            message: 'Research preparation is not safely resumable for the current wave.',
          }),
        );
        const afterRecovery = inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);
        expect(afterRecovery.work).toEqual(beforeRecovery.work);
        expect(afterRecovery.ledger).toEqual(beforeRecovery.ledger);
        expect(afterRecovery.journals).toEqual(beforeRecovery.journals);
        expect(afterRecovery.admission_attempts).toEqual(beforeRecovery.admission_attempts);
        completed = true;
      } finally {
        try {
          await fixture?.close();
        } finally {
          if (root && completed) rmSync(root, { recursive: true, force: true });
          else if (root) process.stderr.write(`Retained unsafe research preparation fixture: ${root}\n`);
        }
      }
    }, 60_000);

    test('validates an accepted delivery proposal through public run', async () => {
      let fixture: FailedFinalCorrectionFixture | undefined;

      let completed = false,
        pendingAssuranceIssue = false;

      try {
        fixture = await createFailedFinalCorrectionFixture('passing', { noEffectRetry: 'next-writer' });
        const assuranceFixture = fixture;

        const delivery = fixture.journal.state.completed
          .flatMap((wave) => wave.items)
          .find((item) => item.request.stage_id === 'prepare_delivery');

        assert.ok(delivery?.issue_id && delivery.observation);
        expect(delivery.observation).toMatchObject({
          action_id: delivery.request.action_id,
          issue_id: delivery.issue_id,
          status: 'reported_complete',
        });

        const deliveryProposal = requireRecord(
          parseJsonUnknown(delivery.observation.summary),
          'accepted delivery proposal summary',
        );

        expect(deliveryProposal).toMatchObject({
          schema: 'VidaDeliveryProposal/v1',
          destination: 'isolated-fixture',
        });

        const work = fixture.store.readHostStateSnapshot(fixture.identity).work;
        assert.ok(work);
        const noEffectAttempt = work.execution.assignment_attempts.find((attempt) => attempt.status === 'no_effect');
        const writerAttempt = work.execution.assignment_attempts.find((attempt) => attempt.stage_id === 'develop_task');
        assert.ok(noEffectAttempt?.reconciliation && writerAttempt);
        expect(noEffectAttempt.stage_id).not.toBe(writerAttempt.stage_id);
        expect(writerAttempt.status).toBe('completed');
        expect(writerAttempt.previous_attempt_id).toBeNull();
        const sourceScope = fixture.journal.state.source_scope;
        assert.ok(sourceScope);

        const preparation = requireRecord(
          parseJsonUnknown(readFileSync(path.join(fixture.root, fixture.preparationPath), 'utf8')),
          'fixture final assurance preparation',
        );

        if (!isStringValue(preparation.delivery_manifest_path))
          throw new Error('Fixture preparation has no declared delivery manifest path.');
        const deliveryManifestPath = preparation.delivery_manifest_path;
        expect(deliveryManifestPath).toBe(`.agent/work/${fixture.identity.work_id}/delivery.json`);
        expect(sourceScope.entries.some((entry) => entry.path === deliveryManifestPath)).toBe(false);
        writeFileSync(
          path.join(fixture.root, ...deliveryManifestPath.split('/')),
          JSON.stringify({
            schema: 'FinalAssuranceDelivery/v1',
            work_id: fixture.identity.work_id,
            implementation_fingerprint: sourceScope.digest,
            destination: deliveryProposal.destination,
            order: deliveryProposal.order,
            post_deployment_checks: deliveryProposal.post_deployment_checks,
            created_files: deliveryProposal.created,
            modified_files: deliveryProposal.modified,
            repository_only_files: deliveryProposal.do_not_deploy,
          }),
        );
        const projectId = fixture.identity.project_ids[0];
        assert.ok(projectId);
        const version = fixture.journal.version;

        const runArgs = [
            '--project-root',
            fixture.root,
            '--repository',
            fixture.config.repository.repository_id,
            '--project',
            projectId,
            '--work-path',
            'AGENT.sidecar.md',
            '--work-id',
            fixture.identity.work_id,
            '--attempt',
            '1',
            '--scope-digest',
            work.binding.work_source_revision,
            '--team',
            fixture.producerInput.selection.team,
            '--kind',
            fixture.producerInput.selection.kind,
            '--intent',
            fixture.producerInput.selection.intent,
            '--workflow',
            fixture.producerInput.workflowId,
          ],
          expected = (stateVersion: { revision: number; digest: string }) => [
            '--expected-revision',
            String(stateVersion.revision),
            '--expected-digest',
            stateVersion.digest,
          ],
          // Producer: the run payload is the CLI's VidaAgentRunResult/v1 JSON contract (parseTestRunPayload below
          // validates its identity members); every member is emitted as a structural JSON value.
          publicRun = async (
            args: string[],
          ): Promise<Record<string, CanonicalJsonValue> & { state_version: StateVersion }> => {
            // SAFETY: the run result is the emitted JSON payload contract, so its members are structural canonical
            // values; the shared requireRecord gate cannot narrow to canonical, so assert at this single producer
            // gate for the spread return below.
            const result = requireRecord(
              await run([...runArgs, ...args]),
              'public final assurance operation result',
            ) as Record<string, CanonicalJsonValue>;

            const typedResult = parseTestRunPayload({
              schema: result.schema,
              status: result.status,
              state_version: result.state_version,
            });

            // SAFETY: state_version is the payload's validated JSON member (requireStateVersion checks its shape);
            // the object it returns is a structural JSON record, so satisfy the canonical index contract of the
            // narrowed return annotation.
            return {
              ...result,
              state_version: requireStateVersion(typedResult.state_version) as StateVersion & CanonicalJsonObject,
            };
          };

        const terminalHost = fixture.store.readHostStateSnapshot(fixture.identity);
        const terminalJournal = fixture.ledger.resume(fixture.identity.work_id, 1);
        assert.ok(terminalJournal);
        expect(terminalJournal.resume_status).toBe('blocked');
        const terminal = await publicRun([]);
        expect(terminal.resume_status).toBe('complete');
        expect(terminal.state_version).toEqual(terminalJournal.version);
        expect(terminal.next_actions).toEqual([]);
        expect(terminal.issued_actions).toEqual([]);
        // SAFETY: terminal.delivery_instruction is a member of the emitted JSON payload contract (narrowed above),
        // so its members are structural canonical values; the shared requireRecord gate cannot narrow to canonical,
        // so assert at this single producer gate for the toEqual comparisons below.

        const instruction = requireRecord(terminal.delivery_instruction, 'terminal delivery instruction') as Record<
          string,
          CanonicalJsonValue
        >;

        expect(instruction).toMatchObject({
          implementation_fingerprint: sourceScope.digest,
          destination: deliveryProposal.destination,
          order: deliveryProposal.order,
        });
        expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
        expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
        const currentSourcePath = path.join(fixture.root, 'AGENT.sidecar.md');
        const currentSourceBytes = readFileSync(currentSourcePath);

        try {
          writeFileSync(
            currentSourcePath,
            Buffer.concat([currentSourceBytes, Buffer.from('\nchanged terminal Source\n')]),
          );
          await assert.rejects(run(runArgs), { code: 'GAP-VIDA-RUN-CONTEXT-001' });
          expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
          expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
        } finally {
          writeFileSync(currentSourcePath, currentSourceBytes);
        }

        expect(readFileSync(currentSourcePath)).toEqual(currentSourceBytes);
        const terminalRetry = await publicRun([]);
        expect(terminalRetry.delivery_instruction).toEqual(instruction);
        expect(terminalRetry.state_version).toEqual(terminalJournal.version);
        expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
        expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
        assert.ok(work.execution.run_id);

        const engineBinding = {
          repositoryRoot: fixture.root,
          config: fixture.config,
          selection: fixture.producerInput.selection,
          context: fixture.producerInput.context,
          workflowId: fixture.producerInput.workflowId,
          runId: work.execution.run_id,
        };

        const beforeStaleEngine = readSessionEngineSnapshot(engineBinding);
        assert.ok(beforeStaleEngine);
        const preparationPath = path.join(fixture.root, fixture.preparationPath);
        const preparationBytes = readFileSync(preparationPath);
        assert.ok(isStringValue(preparation.clear_path));

        const preservedPaths = [
          'docs/agent-instructions/documentation-policy.v1.json',
          preparation.clear_path,
          deliveryManifestPath,
        ].map((relative) => path.join(assuranceFixture.root, relative));

        const preservedBytes = preservedPaths.map((file) => readFileSync(file));
        const retrySourcePaths = sourceScope.entries.map((entry) => entry.path);
        const beforeRetrySource = snapshotDeclaredSources(requireSafeRepositoryAccess(fixture.root), retrySourcePaths);

        const expectPreparationInputsUnchanged = () => {
          expect(readFileSync(preparationPath)).toEqual(preparationBytes);
          expect(preservedPaths.map((file) => readFileSync(file))).toEqual(preservedBytes);
          expect(
            compareScopedSourceSnapshots(
              beforeRetrySource,
              snapshotDeclaredSources(requireSafeRepositoryAccess(assuranceFixture.root), retrySourcePaths),
            ),
          ).toEqual([]);
        };

        expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toBeNull();
        expect(version).toEqual(terminalJournal.version);
        const staleVersion = { ...version, digest: (version.digest[0] === 'a' ? 'b' : 'a') + version.digest.slice(1) };
        await assert.rejects(run([...runArgs, ...expected(staleVersion), '--prepare-assurance', preparationPath]), {
          code: 'GAP-VIDA-RUN-CONTEXT-001',
          message: 'Assurance preparation journal version is stale.',
        });
        expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(terminalHost);
        expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
        expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toBeNull();
        expect(readSessionEngineSnapshot(engineBinding)).toEqual(beforeStaleEngine);
        expectPreparationInputsUnchanged();
        markInitialSourceTimingPhase('case.assurance.started');
        const assurance = await publicRun([...expected(version), '--prepare-assurance', preparationPath]);
        expect(assurance.status).toBe('assurance_resumed');
        expect(assurance.assurance_status).toBe('ready');
        expect(assurance.issued_actions).toEqual([]);
        assert.ok(Array.isArray(assurance.next_actions));
        const nextActions = assurance.next_actions.map((action) => requireRecord(action, 'final assurance action'));
        expect(
          nextActions.map(
            (action) => requireRecord(action.packet, 'current assurance packet').implementation_fingerprint,
          ),
        ).toEqual([sourceScope.digest, sourceScope.digest, sourceScope.digest]);
        expect(nextActions.map((action) => [action.kind, action.perspective, action.issue_id])).toEqual([
          ['review', 'correctness', null],
          ['review', 'security', null],
          ['review', 'assurance', null],
        ]);
        expect(nextActions.every((action) => action.tool === 'spawn_agent')).toBe(true);
        const beforeRetryHost = fixture.store.readHostStateSnapshot(fixture.identity);
        const beforeRetryJournal = fixture.ledger.resume(fixture.identity.work_id, 1);
        const beforeRetryAssurance = fixture.store.readFinalAssurance(fixture.identity, 1);
        assert.ok(beforeRetryJournal && beforeRetryAssurance);
        const beforeRetryEngine = readSessionEngineSnapshot(engineBinding);
        assert.ok(beforeRetryEngine);
        const alternatePreparationPath = path.join(path.dirname(preparationPath), 'foreign-preparation.json');
        expect(existsSync(alternatePreparationPath)).toBe(false);
        await assert.rejects(
          run([...runArgs, ...expected(assurance.state_version), '--prepare-assurance', alternatePreparationPath]),
          {
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Assurance preparation retry differs from the current packet.',
          },
        );
        expect(existsSync(alternatePreparationPath)).toBe(false);
        expectPreparationInputsUnchanged();
        expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(beforeRetryHost);
        expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(beforeRetryJournal);
        expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toEqual(beforeRetryAssurance);
        expect(readSessionEngineSnapshot(engineBinding)).toEqual(beforeRetryEngine);
        pendingAssuranceIssue = true;

        const issueReviews = await publicRun([
          ...expected(requireStateVersion(assurance.state_version)),
          '--issue-wave',
          'true',
        ]);

        expect(issueReviews.status).toBe('assurance_wave_issued');
        expect(issueReviews.assurance_status).toBe('issued_outcome_uncertain');
        expect(issueReviews.next_actions).toEqual([]);
        assert.ok(Array.isArray(issueReviews.issued_actions));

        // SAFETY: issued_actions members are the emitted JSON payload contract of the narrowed publicRun result
        // above, so each record is structural canonical; the shared requireRecord gate cannot narrow to canonical,
        // so assert at this single producer gate for the reportBody/reportPathFor calls below.
        const issuedReviews = issueReviews.issued_actions.map(
          (action) => requireRecord(action, 'issued final assurance review') as Record<string, CanonicalJsonValue>,
        );

        expect(issuedReviews.map((action) => [action.kind, action.perspective])).toEqual([
          ['review', 'correctness'],
          ['review', 'security'],
          ['review', 'assurance'],
        ]);
        expect(issuedReviews.every((action) => isStringValue(action.issue_id))).toBe(true);

        // Producer: issued/reverse action records and the persisted review observation are JSON-representable
        // payloads serialized into report files via JSON.stringify and parsed by the CLI's report gate.
        const reportBody = (
          action: Record<string, CanonicalJsonValue>,
          kind: 'review' | 'reverse',
          review?: Record<string, CanonicalJsonValue>,
        ) => {
          const packet = requireRecord(action.packet, 'issued assurance packet');

          const actionId = action.action_id,
            issueId = action.issue_id;

          if (!isStringValue(actionId) || !isStringValue(issueId))
            throw new Error('Issued assurance action lacks its returned IDs.');

          if (!isStringValue(action.perspective)) throw new Error('Issued assurance action lacks its perspective.');

          let reviewActionId: string | undefined,
            reviewIssueId: string | undefined,
            agentId = `fixture:reviewer-${String(action.perspective)}`,
            historyId = `fixture:review-history-${String(action.perspective)}`;

          if (kind === 'reverse') {
            const acceptedReview = requireRecord(review, 'accepted review observation');

            if (
              !isStringValue(acceptedReview.action_id) ||
              !isStringValue(acceptedReview.issue_id) ||
              !isStringValue(acceptedReview.agent_id) ||
              !isStringValue(acceptedReview.history_id)
            )
              throw new Error('Accepted review observation lacks its returned bindings.');
            reviewActionId = acceptedReview.action_id;
            reviewIssueId = acceptedReview.issue_id;
            agentId = acceptedReview.agent_id;
            historyId = acceptedReview.history_id;
          }

          const report = {
            schema: kind === 'review' ? 'FinalAssuranceReview/v1' : 'FinalAssuranceReverse/v1',
            work_id: packet.work_id,
            attempt: packet.attempt,
            packet_id: packet.packet_id,
            action_id: actionId,
            issue_id: issueId,
            generation: packet.generation,
            implementation_fingerprint: packet.implementation_fingerprint,
            scope_id: packet.scope_id,
          };

          if (kind === 'review') Object.assign(report, { perspective: action.perspective });

          if (kind === 'reverse')
            Object.assign(report, { review_action_id: reviewActionId, review_issue_id: reviewIssueId });

          Object.assign(report, {
            agent_id: agentId,
            history_id: historyId,
            tool_call_ref: `fixture:${kind}-${String(action.perspective)}`,
            verdict: 'pass',
            evidence_refs: [`local://fixture/${kind}-${String(action.perspective)}`],
            checks: {
              scope_and_trace: 'pass',
              tests_security_rollback: 'pass',
              evidence_invalidation_binding: 'pass',
            },
          });

          if (kind === 'review') Object.assign(report, { findings: [] });

          return report;
        };

        // Producer: issued/reverse action records build the report file names below; they are JSON-representable.
        const reportPathFor = (kind: string, action: Record<string, CanonicalJsonValue>) => {
          if (!isStringValue(action.perspective)) throw new Error('Issued action lacks its perspective.');

          const perspective = String(action.perspective);

          return path.join(
            assuranceFixture.root,
            '.agent',
            'work',
            assuranceFixture.identity.work_id,
            `${kind}-${perspective}.json`,
          );
        };

        const firstReview = issuedReviews[0];
        assert.ok(firstReview);
        const firstReviewPath = reportPathFor('final-review', firstReview);
        writeFileSync(firstReviewPath, JSON.stringify(reportBody(firstReview, 'review')));

        const hostBeforeStaleReport = fixture.store.readHostStateSnapshot(fixture.identity),
          finalBeforeStaleReport = fixture.store.readFinalAssurance(fixture.identity, 1);

        assert.ok(finalBeforeStaleReport);
        await Promise.resolve(
          expect(
            publicRun([...expected(requireStateVersion(assurance.state_version)), '--report', firstReviewPath]),
          ).rejects.toMatchObject({
            code: 'GAP-VIDA-RUN-CONTEXT-001',
            message: 'Final assurance journal version is stale.',
          }),
        );
        expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(hostBeforeStaleReport);
        expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toEqual(finalBeforeStaleReport);

        let currentVersion = requireStateVersion(issueReviews.state_version),
          finalReviewResult: Record<string, CanonicalJsonValue> | undefined;

        for (const [index, review] of issuedReviews.entries()) {
          const reportPath = reportPathFor('final-review', review);
          writeFileSync(reportPath, JSON.stringify(reportBody(review, 'review')));
          const expectedBeforeReport = currentVersion;
          const reported = await publicRun([...expected(currentVersion), '--report', reportPath]);
          expect(reported.status).toBe('assurance_reported');
          currentVersion = requireStateVersion(reported.state_version);
          finalReviewResult = reported;

          if (review === firstReview) {
            const retry = await publicRun([...expected(currentVersion), '--report', reportPath]);
            expect(retry.status).toBe('assurance_report_retrieved');
            expect(retry.state_version).toEqual(reported.state_version);

            const hostBeforeConflict = fixture.store.readHostStateSnapshot(fixture.identity),
              finalBeforeConflict = fixture.store.readFinalAssurance(fixture.identity, 1),
              conflictingReportPath = reportPathFor('conflicting-final-review', review);

            writeFileSync(
              conflictingReportPath,
              JSON.stringify({ ...reportBody(review, 'review'), findings: ['conflicting retry'] }),
            );
            await Promise.resolve(
              expect(publicRun([...expected(currentVersion), '--report', conflictingReportPath])).rejects.toThrow(
                /changed report retry conflicts/u,
              ),
            );
            expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(hostBeforeConflict);
            expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toEqual(finalBeforeConflict);
          }

          if (index < issuedReviews.length - 1) {
            expect(reported.assurance_status).toBe('issued_outcome_uncertain');
            expect(reported.next_actions).toEqual([]);
          } else {
            assert.ok(Array.isArray(reported.next_actions));

            const reportedReverseActions = reported.next_actions.map((action) =>
              requireRecord(action, 'third-review response reverse action'),
            );

            expect(reportedReverseActions.map((action) => [action.kind, action.perspective])).toEqual([
              ['reverse', 'correctness'],
              ['reverse', 'security'],
              ['reverse', 'assurance'],
            ]);

            const hostBeforeRetry = fixture.store.readHostStateSnapshot(fixture.identity),
              finalBeforeRetry = fixture.store.readFinalAssurance(fixture.identity, 1),
              retry = await publicRun([...expected(expectedBeforeReport), '--report', reportPath]);

            assert.ok(finalBeforeRetry);
            expect(finalBeforeRetry.version).toEqual(reported.state_version);
            expect(retry.status).toBe('assurance_report_retrieved');
            expect(retry.state_version).toEqual(finalBeforeRetry.version);
            expect(retry.assurance_status).toBe('ready');
            expect(retry.next_actions).toEqual(reported.next_actions);
            expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(hostBeforeRetry);
            expect(fixture.store.readFinalAssurance(fixture.identity, 1)).toEqual(finalBeforeRetry);
            finalReviewResult = retry;
          }
        }

        assert.ok(finalReviewResult);
        expect(finalReviewResult.assurance_status).toBe('ready');
        assert.ok(Array.isArray(finalReviewResult.next_actions));

        const reverseActions = finalReviewResult.next_actions.map((action) =>
          requireRecord(action, 'public next final assurance reverse action'),
        );

        expect(reverseActions.map((action) => [action.kind, action.perspective])).toEqual([
          ['reverse', 'correctness'],
          ['reverse', 'security'],
          ['reverse', 'assurance'],
        ]);

        for (const reverse of reverseActions) {
          expect(reverse.issue_id).toBeNull();
          expect(reverse.target_agent_id).toBeNull();
          expect(reverse.tool).toBe('followup_task');
          const review = requireRecord(reverse.review, 'perspective-bound accepted review');
          expect(review.schema).toBe('FinalAssuranceReview/v1');
          expect(review.perspective).toBe(reverse.perspective);
          expect(review.verdict).toBe('pass');
          expect(review.action_id).toBe(
            issuedReviews.find((candidate) => candidate.perspective === reverse.perspective)?.action_id,
          );
          expect(review.issue_id).toBe(
            issuedReviews.find((candidate) => candidate.perspective === reverse.perspective)?.issue_id,
          );
        }

        const issueReverses = await publicRun([...expected(currentVersion), '--issue-wave', 'true']);
        expect(issueReverses.status).toBe('assurance_wave_issued');
        assert.ok(Array.isArray(issueReverses.issued_actions));

        // SAFETY: issued_actions members are the emitted JSON payload contract of the narrowed publicRun result
        // above, so each record is structural canonical; the shared requireRecord gate cannot narrow to canonical,
        // so assert at this single producer gate for the reportPathFor/reportBody calls below.
        const issuedReverses = issueReverses.issued_actions.map(
          (action) => requireRecord(action, 'issued final assurance reverse') as Record<string, CanonicalJsonValue>,
        );

        expect(issuedReverses.map((action) => [action.kind, action.perspective])).toEqual([
          ['reverse', 'correctness'],
          ['reverse', 'security'],
          ['reverse', 'assurance'],
        ]);
        currentVersion = requireStateVersion(issueReverses.state_version);
        let reverseResult: Record<string, CanonicalJsonValue> | undefined;

        for (const [index, reverse] of issuedReverses.entries()) {
          // SAFETY: the persisted observation round-trips through the host-state store as JSON, so its members
          // are structural canonical values; the shared requireRecord gate cannot narrow to canonical, so assert
          // at this single gate for the reportBody third-argument call below.
          const acceptedReview = requireRecord(
            fixture.store
              .readFinalAssurance(fixture.identity, 1)
              ?.state.actions.find((action) => action.kind === 'review' && action.perspective === reverse.perspective)
              ?.observation,
            'persisted perspective review observation',
          ) as Record<string, CanonicalJsonValue>;

          expect(reverse.target_agent_id).toBe(acceptedReview.agent_id);
          const reportPath = reportPathFor('final-reverse', reverse);
          writeFileSync(reportPath, JSON.stringify(reportBody(reverse, 'reverse', acceptedReview)));

          if (index === issuedReverses.length - 1) {
            const hostBeforeDelivery = fixture.store.readHostStateSnapshot(fixture.identity);
            const journalBeforeDelivery = fixture.ledger.resume(fixture.identity.work_id, 1);
            const manifestFile = path.join(fixture.root, deliveryManifestPath);
            const manifestBytes = readFileSync(manifestFile);
            const manifest = requireRecord(parseJsonUnknown(manifestBytes.toString('utf8')), 'delivery manifest');
            let blocked: Awaited<ReturnType<typeof publicRun>>;

            try {
              writeFileSync(manifestFile, JSON.stringify({ ...manifest, work_id: 'foreign-work' }));
              blocked = await publicRun([...expected(currentVersion), '--report', reportPath]);
            } finally {
              writeFileSync(manifestFile, manifestBytes);
            }

            expect(blocked.status).toBe('assurance_reported');
            expect(blocked.assurance_status).toBe('reviewed');
            expect(blocked.delivery_gap).toBe('GAP-FINAL-ASSURANCE-001: current explicit delivery manifest missing');
            expect(blocked.delivery_manifest).toBeNull();
            expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(hostBeforeDelivery);
            expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(journalBeforeDelivery);
            const accepted = fixture.store.readFinalAssurance(fixture.identity, 1);
            assert.ok(accepted);
            expect(accepted.version).toEqual(blocked.state_version);
            expect(accepted.state.actions.every((entry) => entry.issue_id && entry.observation)).toBe(true);

            for (const entry of accepted.state.actions) {
              const receiptPath = path.join(
                fixture.root,
                '.agent',
                'work',
                work.binding.lifecycle_work_id,
                `final-${entry.action_id}.json`,
              );

              expect(parseJsonUnknown(readFileSync(receiptPath, 'utf8'))).toEqual(entry.observation);
            }

            expectPreparationInputsUnchanged();
            currentVersion = blocked.state_version;
          }

          const reported = await publicRun([...expected(currentVersion), '--report', reportPath]);
          expect(reported.delivery_gap).toBeNull();
          expect(reported.status).toBe(index === issuedReverses.length - 1 ? 'delivery' : 'assurance_reported');
          currentVersion = requireStateVersion(reported.state_version);
          reverseResult = reported;
        }

        assert.ok(reverseResult);
        expect(reverseResult.assurance_status).toBe('reviewed');
        const finalAssurance = fixture.store.readFinalAssurance(fixture.identity, 1);
        assert.ok(finalAssurance);
        expect(finalAssurance.version).toEqual(currentVersion);
        expect(finalAssurance.state.actions.every((action) => action.issue_id && action.observation)).toBe(true);

        for (const action of finalAssurance.state.actions) {
          const observation = action.observation;
          assert.ok(observation);

          if (!isStringValue(action.issue_id)) throw new Error('Persisted assurance issue ID is absent.');
          expect(observation.action_id).toBe(action.action_id);
          expect(observation.issue_id).toBe(action.issue_id);

          if (action.kind === 'reverse') {
            if (observation.schema !== 'FinalAssuranceReverse/v1')
              throw new Error('Persisted reverse action has a non-reverse observation.');

            const pairedReview = finalAssurance.state.actions.find(
              (candidate) => candidate.kind === 'review' && candidate.perspective === action.perspective,
            );

            if (!pairedReview || !isStringValue(pairedReview.issue_id) || !pairedReview.observation)
              throw new Error('Persisted reverse action lacks its accepted review binding.');
            expect(observation.schema).toBe('FinalAssuranceReverse/v1');
            expect(observation.review_action_id).toBe(pairedReview.action_id);
            expect(observation.review_issue_id).toBe(pairedReview.issue_id);
          }
        }

        const completedHost = fixture.store.readHostStateSnapshot(fixture.identity);
        assert.ok(completedHost.work);
        expect(completedHost.work.lifecycle.phase).toBe('DELIVERY');
        const deliveryManifest = requireRecord(reverseResult.delivery_manifest, 'public delivery manifest');

        const deliveryReference = completedHost.work.lifecycle.references.find(
          (reference) => reference.kind === 'delivery_manifest' && reference.disposition === 'current',
        );

        assert.ok(deliveryReference);
        assert.ok(isStringValue(deliveryManifest.path));
        expect(deliveryReference.path).toBe(deliveryManifest.path);
        markInitialSourceTimingPhase('case.assurance.complete');
        const witnessHost = fixture.store.readHostStateSnapshot(fixture.identity);
        const witnessGeneration = 'fixture-completed-delivery';

        const payloadManifest = Buffer.from(
          JSON.stringify({
            schema: 'FixtureEvidencePayload/v1',
            journal: terminalJournal.version,
            runtime_acceptance: false,
          }),
        );

        const payloadManifestPath = path.join(fixture.root, 'fixture-evidence-payload.json');
        writeFileSync(payloadManifestPath, payloadManifest, { flag: 'wx' });
        const payloadManifestSha256 = createHash('sha256').update(payloadManifest).digest('hex');

        const witnessArgs = [
          ...runArgs,
          '--export-staged-witness',
          witnessGeneration,
          '--payload-manifest-sha256',
          payloadManifestSha256,
        ];

        const exported = requireRecord(await runSuccessfully(witnessArgs), 'completed staged witness export');
        expect(exported.status).toBe('staged_witness_exported');
        const exportDirectory = path.join(fixture.root, '.agent', 'cutover', witnessGeneration);
        const witnessBytes = readFileSync(path.join(exportDirectory, 'witness.json'));
        const witness = requireRecord(parseJsonUnknown(witnessBytes.toString('utf8')), 'native staged witness');
        expect(witness).toMatchObject({
          schema: 'VidaStagedRuntimeWitness/v1',
          payload_manifest_sha256: payloadManifestSha256,
          work_id: fixture.identity.work_id,
          attempt: 1,
          run_id: terminalJournal.state.run_id,
          ledger_revision: terminalJournal.version.revision,
          ledger_digest: terminalJournal.version.digest,
          mastra_status: 'success',
        });
        expect(witness.ledger_state).toEqual(terminalJournal.state);
        const witnessEvidenceBytes = readFileSync(path.join(exportDirectory, 'staged_runtime.json'));
        expect(exported.path).toBe(`.agent/cutover/${witnessGeneration}/staged_runtime.json`);
        expect(exported.sha256).toBe(createHash('sha256').update(witnessEvidenceBytes).digest('hex'));

        const witnessEvidence = requireRecord(
          parseJsonUnknown(witnessEvidenceBytes.toString('utf8')),
          'staged witness evidence',
        );

        expect(witnessEvidence.witness).toEqual({
          path: `.agent/cutover/${witnessGeneration}/witness.json`,
          sha256: createHash('sha256').update(witnessBytes).digest('hex'),
        });

        const expectedObservations = terminalJournal.state.completed.flatMap((wave) =>
          wave.items.map((item) => item.observation),
        );

        assert.ok(Array.isArray(witnessEvidence.observations));
        expect(witnessEvidence.observations).toHaveLength(expectedObservations.length);

        for (const [index, reference] of witnessEvidence.observations.entries()) {
          const ref = requireRecord(reference, 'staged observation reference');
          expect(ref.path).toBe(`.agent/cutover/${witnessGeneration}/observation-${index}.json`);
          const bytes = readFileSync(path.join(exportDirectory, `observation-${index}.json`));
          expect(ref.sha256).toBe(createHash('sha256').update(bytes).digest('hex'));
          const parsedObservation: unknown = parseJsonUnknown(bytes.toString('utf8'));
          expect(parsedObservation).toEqual(expectedObservations[index]);
        }

        const exportBeforeRetry = snapshotAuthorityFixture(exportDirectory);
        await assert.rejects(run(witnessArgs), { code: 'EEXIST' });
        expect(snapshotAuthorityFixture(exportDirectory)).toEqual(exportBeforeRetry);
        expect(readFileSync(payloadManifestPath)).toEqual(payloadManifest);
        expect(fixture.store.readHostStateSnapshot(fixture.identity)).toEqual(witnessHost);
        expect(fixture.ledger.resume(fixture.identity.work_id, 1)).toEqual(terminalJournal);
        markInitialSourceTimingPhase('case.export.complete');
        pendingAssuranceIssue = false;
        completed = true;
      } finally {
        fixture?.close(() => completed && !pendingAssuranceIssue);
      }
    }, 90_000);

    test('accepts a changed initial Source writer report through public run', async () => {
      let root: string | undefined;
      let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
      let completed = false;
      let clockHeld = false;
      const failures: unknown[] = [];

      try {
        fixture = await createInitialSourceWorkFixture({ onRoot: (value) => (root = value) });
        const sourceFixture = fixture;
        const input = admittedInput(sourceFixture);
        const clockFloor = expiredOwnerTime(sourceFixture);
        setSystemTime(new Date(clockFloor));
        clockHeld = true;
        await prepareInitialSourceFrontier(sourceFixture, 'writer');
        const originalReceipt = sourceFixture.store?.readInitialSourceContinuationReceipt(sourceFixture.identity, 1);
        assert.ok(originalReceipt);
        const issued = await issueInitialSourceFixtureWriter(sourceFixture);
        const before = continuationState(sourceFixture);
        const item = before.journal.items[0];
        const sourceScope = before.journal.source_scope;
        assert.ok(item?.issue_id && sourceScope && sourceFixture.store);
        expect(item.issue_id).toBe(issued.writer.issue_id);
        expect(item.host_reservation?.approvalAction).toBe('source.write');
        expect(item.host_reservation?.receipt.attempt.attempt_id).toBe(issued.hostAttemptId);
        expect(item.request.scope_digest).toBe(originalReceipt.request.currentSourceScope.digest);
        expect(sourceScope.digest).toBe(originalReceipt.request.currentSourceScope.digest);
        expect(item.observation).toBeNull();
        expect(item.host_reservation?.authorization).toMatchObject({
          receipt: { attempt: { status: 'started' } },
          approval: { status: 'commit_unknown' },
        });
        assert.ok(sourceFixture.bridge);
        const engineBeforeRetirement = await sourceFixture.bridge.snapshot();

        const sourceBeforeRetirement = snapshotDeclaredSources(
          requireSafeRepositoryAccess(sourceFixture.root),
          sourceFixture.documents,
        );

        expect(compareScopedSourceSnapshots(sourceScope, sourceBeforeRetirement)).toEqual([]);

        const retirementPath = path.join(
          sourceFixture.root,
          '.agent',
          'work',
          sourceFixture.identity.work_id,
          'interrupted-source-inspect.json',
        );

        const retirementBytes = Buffer.from(JSON.stringify({ identity: sourceFixture.identity, attempt: 1 }));
        writeFileSync(retirementPath, retirementBytes, { flag: 'wx' });

        const retirementArgs = [
          '--retire-interrupted-source-owner',
          'true',
          '--mode',
          'inspect',
          '--project-root',
          sourceFixture.root,
          '--native-session-handle',
          input.nativeSessionHandle,
          '--request',
          path.relative(sourceFixture.root, retirementPath),
        ];

        const foreignOwnerArgs = [...retirementArgs];
        foreignOwnerArgs[foreignOwnerArgs.indexOf('--native-session-handle') + 1] =
          input.nativeSessionHandle + '-foreign';
        await assert.rejects(run(foreignOwnerArgs), {
          message: 'Interrupted Source retirement current owner or project binding differs',
        });
        expect(continuationState(sourceFixture)).toEqual(before);
        expect(await sourceFixture.bridge.snapshot()).toEqual(engineBeforeRetirement);
        expect(readFileSync(retirementPath)).toEqual(retirementBytes);
        assert.deepEqual(
          snapshotDeclaredSources(requireSafeRepositoryAccess(sourceFixture.root), sourceFixture.documents),
          sourceBeforeRetirement,
        );
        const retirement = requireRecord(await runSuccessfully(retirementArgs), 'Interrupted Source inspection');
        expect(retirement).toEqual({
          status: 'interrupted_source_retirement_inspected',
          request: {
            identity: sourceFixture.identity,
            attempt: 1,
            actionId: item.request.action_id,
            issueId: item.issue_id,
            expectedWork: before.workVersion,
            expectedLedger: before.ledgerVersion,
            expectedJournal: before.journalVersion,
            expectedMaintenanceGeneration: before.maintenanceGeneration,
          },
          owner_thread_id: input.nativeSessionHandle,
          rights_granted: false,
          attempt_outcome_resolved: false,
        });
        expect(continuationState(sourceFixture)).toEqual(before);
        expect(await sourceFixture.bridge.snapshot()).toEqual(engineBeforeRetirement);
        expect(readFileSync(retirementPath)).toEqual(retirementBytes);
        assert.deepEqual(
          snapshotDeclaredSources(requireSafeRepositoryAccess(sourceFixture.root), sourceFixture.documents),
          sourceBeforeRetirement,
        );
        const projectId = sourceFixture.identity.project_ids[0];
        assert.ok(projectId);

        const args = [
          '--project-root',
          sourceFixture.root,
          '--repository',
          sourceFixture.config.repository.repository_id,
          '--project',
          projectId,
          '--work-path',
          sourceFixture.documents[0],
          '--work-id',
          sourceFixture.identity.work_id,
          '--attempt',
          '1',
          '--scope-digest',
          originalReceipt.request.currentSourceScope.digest,
          '--team',
          input.selection.team,
          '--kind',
          input.selection.kind,
          '--intent',
          input.selection.intent,
          '--workflow',
          'task_execution',
        ];

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const changedPath = sourceFixture.documents[0];

        const sourceAuthorizationReference = before.work.lifecycle.references.find(
          (reference) =>
            reference.kind === 'execution_approval' &&
            reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
            reference.disposition === 'current' &&
            reference.decision === 'approved',
        );

        assert.ok(sourceAuthorizationReference);
        const sourceAuthorizationBytes = readFileSync(path.join(sourceFixture.root, sourceAuthorizationReference.path));
        expect(createHash('sha256').update(sourceAuthorizationBytes).digest('hex')).toBe(
          sourceAuthorizationReference.sha256,
        );

        const sourceAuthorization = requireRecord(
          parseJsonUnknown(sourceAuthorizationBytes.toString('utf8')),
          'initial Source writer authorization',
        );

        expect(sourceAuthorization.scope_digest).not.toBe(before.work.binding.work_source_revision);
        await assert.rejects(
          run([
            ...args,
            ...expected(before.journalVersion),
            '--renew-lease',
            'true',
            '--native-session-handle',
            input.nativeSessionHandle,
            '--lease-generation',
            String(workLease(before.work).generation),
          ]),
          { code: 'GAP-VIDA-RUN-CONTEXT-001', message: 'Writer heartbeat source authority changed.' },
        );
        expect(continuationState(sourceFixture)).toEqual(before);
        writeFileSync(
          path.join(sourceFixture.root, changedPath),
          readFileSync(path.join(sourceFixture.root, changedPath), 'utf8') + 'public initial-source writer report\n',
        );

        const sourceAfter = snapshotDeclaredSources(
          requireSafeRepositoryAccess(sourceFixture.root),
          sourceFixture.documents,
        );

        const changedPaths = compareScopedSourceSnapshots(sourceScope, sourceAfter)
          .map((change) => change.path)
          .sort();

        expect(changedPaths).toEqual([changedPath]);

        const reportPath = path.join(
          sourceFixture.root,
          '.agent',
          'work',
          sourceFixture.identity.work_id,
          'initial-source-writer-report.json',
        );

        const summary = 'The issued initial Source writer changed one implementation path.';

        const observation: SessionBridgeObservation = {
          schema: 'VidaSessionObservation/v1',
          action_id: item.request.action_id,
          issue_id: item.issue_id,
          host_attempt_id: issued.hostAttemptId,
          agent_id: 'fixture:initial-source-public-writer',
          tool_call_ref: 'fixture:initial-source-public-writer-call',
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          changed_paths: changedPaths,
          evidence_refs: ['fixture://initial-source-public-writer'],
        };

        await assert.rejects(
          run([...args, ...expected(before.journalVersion), '--issue-wave', 'true']),
          /Initial Source continuation does not match the current scoped Source snapshot/,
        );
        expect(continuationState(sourceFixture)).toEqual(before);
        const foreignReportPath = path.join(path.dirname(reportPath), 'initial-source-writer-foreign-report.json');
        writeFileSync(
          foreignReportPath,
          JSON.stringify({ ...observation, action_id: canonicalJsonDigest('foreign initial-source action') }),
          { flag: 'wx' },
        );
        await assert.rejects(
          run([...args, ...expected(before.journalVersion), '--report', foreignReportPath]),
          /Initial Source continuation does not match the current scoped Source snapshot/,
        );
        expect(continuationState(sourceFixture)).toEqual(before);
        writeFileSync(reportPath, JSON.stringify(observation), { flag: 'wx' });

        const raw = requireRecord(
          await runSuccessfully([...args, ...expected(before.journalVersion), '--report', reportPath]),
          'accepted public initial Source writer report',
        );

        const result = parseTestRunPayload(raw);
        expect(raw.mastra_run_id).toBe(before.work.execution.run_id);
        const after = continuationState(sourceFixture);
        expect(result.state_version).toEqual(after.journalVersion);
        expect(sourceFixture.store.readInitialSourceContinuationReceipt(sourceFixture.identity, 1)).toEqual(
          originalReceipt,
        );

        const observedItem = [...after.journal.completed.flatMap((wave) => wave.items), ...after.journal.items].find(
          (candidate) => candidate.request.action_id === item.request.action_id,
        );

        expect(observedItem?.observation).toEqual(observation);

        const completedAttempt = after.work.execution.assignment_attempts.find(
          (attempt) => attempt.attempt_id === issued.hostAttemptId,
        );

        expect(completedAttempt).toMatchObject({
          status: 'completed',
          result: observation,
          result_digest: canonicalJsonDigest(observation),
        });
        expect(after.journal.source_scope).toEqual(sourceAfter);
        expect(after.work.execution.run_id).toBe(before.work.execution.run_id);
        expect(
          after.ledger.claims.some(
            (claim) => claim.status === 'active' && claim.resources.some((resource) => resource.startsWith('file:')),
          ),
        ).toBe(false);
        const reportBytes = readFileSync(reportPath);

        const retried = requireRecord(
          await runSuccessfully([...args, ...expected(after.journalVersion), '--report', reportPath]),
          'retried public initial Source writer report',
        );

        expect(retried.mastra_run_id).toBe(before.work.execution.run_id);
        expect(continuationState(sourceFixture)).toEqual(after);
        expect(readFileSync(reportPath).equals(reportBytes)).toBe(true);
        completed = true;
      } catch (error) {
        failures.push(error);
      } finally {
        try {
          await fixture?.close();
        } catch (error) {
          failures.push(error);
        }

        try {
          if (clockHeld) setSystemTime();
        } catch (error) {
          failures.push(error);
        }
      }

      if (failures.length > 0 || !completed) {
        if (root) process.stderr.write(`Retained failed initial Source public report fixture: ${root}\n`);

        if (failures.length === 1) throw failures[0];

        if (failures.length > 1)
          throw new AggregateError(failures, 'Initial Source public report assertions or resource close failed');
        throw new Error('Initial Source public report fixture did not complete');
      }

      if (root) rmSync(root, { recursive: true, force: true });
    }, 60_000);

    test('recovers an authorized source lease after accepted research through public run', async () => {
      let root: string | undefined;
      let fixture: Awaited<ReturnType<typeof createInitialSourceWorkFixture>> | undefined;
      let completed = false;

      try {
        fixture = await createInitialSourceWorkFixture({
          researchSynthesis: true,
          onRoot: (value) => (root = value),
        });
        const sourceFixture = fixture;
        const input = admittedInput(sourceFixture);
        const initial = continuationState(sourceFixture);
        const initialSourceScope = initial.journal.source_scope;
        assert.ok(initialSourceScope && sourceFixture.store && sourceFixture.bridge && sourceFixture.ledger);
        expect(initial.work.lifecycle.phase).toBe('INTAKE');
        expect(initial.work.execution.assignment_attempts).toEqual([]);

        const initialAuthority = initial.work.lifecycle.references.find(
          (reference) =>
            reference.kind === 'execution_approval' &&
            reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
            reference.disposition === 'current' &&
            reference.decision === 'approved',
        );

        assert.ok(initialAuthority);
        const initialAuthorityBytes = readFileSync(path.join(sourceFixture.root, initialAuthority.path));
        expect(createHash('sha256').update(initialAuthorityBytes).digest('hex')).toBe(initialAuthority.sha256);
        const projectId = sourceFixture.identity.project_ids[0];
        assert.ok(projectId);

        const args = [
          '--project-root',
          sourceFixture.root,
          '--repository',
          sourceFixture.config.repository.repository_id,
          '--project',
          projectId,
          '--work-path',
          sourceFixture.documents[0],
          '--work-id',
          sourceFixture.identity.work_id,
          '--attempt',
          '1',
          '--scope-digest',
          initialSourceScope.digest,
          '--team',
          input.selection.team,
          '--kind',
          input.selection.kind,
          '--intent',
          input.selection.intent,
          '--workflow',
          'task_execution',
        ];

        await bindControlledRuntimeInitialization(sourceFixture.root, sourceFixture.config, sourceFixture.store);
        await sourceFixture.bridge.close();
        sourceFixture.bridge = null;
        sourceFixture.ledger.close();
        sourceFixture.ledger = null;
        sourceFixture.database?.close(true);
        sourceFixture.database = null;
        sourceFixture.store = null;

        const expected = (version: StateVersion) => [
          '--expected-revision',
          String(version.revision),
          '--expected-digest',
          version.digest,
        ];

        const prepared = parseTestRunPayload(await run(args));
        const preparedVersion = requireStateVersion(prepared.state_version);
        const issued = parseTestRunPayload(await run([...args, ...expected(preparedVersion), '--issue-wave', 'true']));
        const issuedActions = requireIssuedActions(issued);
        expect(issuedActions).toHaveLength(1);
        const issuedAction = issuedActions[0];
        assert.ok(issuedAction?.issue_id);
        expect(issuedAction.action.stage_id).toBe('research_parallel');
        const issuedVersion = requireStateVersion(issued.state_version);
        const sourceEntry = initialSourceScope.entries[0];
        assert.ok(sourceEntry);
        const sourceId = 'accepted-initial-source';

        const summary = JSON.stringify({
          schema: 'VidaResearchObservationOutput/v1',
          topic: 'Initial source recovery prerequisite',
          objective: 'Accept the read-only research prerequisite.',
          question: 'What does the admitted fixture document support?',
          source_refs: [
            {
              source_id: sourceId,
              source_kind: 'internal',
              locator: sourceEntry.path,
              title: 'Admitted fixture document',
              claim: 'AC-INITIAL-SOURCE SR-INITIAL-SOURCE: the accepted source supports the initial work item.',
              retrieved_at: '2026-10-07T00:00:00Z',
              version_or_date: '2026-10-07',
              independence_group: 'fixture',
              digest: sourceEntry.sha256,
            },
          ],
          findings: [
            {
              finding_id: 'accepted-initial-source',
              statement: 'The admitted fixture document is present.',
              source_ids: [sourceId],
              evidence_class: 'Code',
              status: 'confirmed',
            },
          ],
          uncertainties: [],
          conflicts: [],
          evidence_classes: ['Code'],
          br_ids: [],
          sr_ids: ['SR-INITIAL-SOURCE'],
          ac_ids: ['AC-INITIAL-SOURCE'],
          gap_ids: [],
          options: [
            {
              option_id: 'retain',
              label: 'Retain accepted evidence',
              description: 'Use the bounded read-only result.',
              evidence_refs: [sourceId],
            },
          ],
          recommendation: {
            option_id: 'retain',
            rationale: 'The admitted fixture document supports the result.',
            evidence_refs: [sourceId],
          },
          completeness: {
            status: 'pass',
            required_questions: ['What does the admitted fixture document support?'],
            answered_questions: ['What does the admitted fixture document support?'],
            missing_questions: [],
            material_gaps: [],
            external_validation: {
              required: false,
              source_count: 0,
              minimum_sources: 0,
              status: 'not_required',
              live_check: null,
            },
          },
          readiness: 'informational',
        });

        const reportPath = path.join(
          sourceFixture.root,
          '.agent',
          'work',
          sourceFixture.identity.work_id,
          'initial-research-report.json',
        );

        writeFileSync(
          reportPath,
          JSON.stringify({
            schema: 'VidaSessionObservation/v1',
            action_id: issuedAction.action.action_id,
            issue_id: issuedAction.issue_id,
            agent_id: 'fixture:accepted-researcher',
            tool_call_ref: 'fixture:accepted-initial-source-research',
            status: 'reported_complete',
            summary,
            output_digest: canonicalJsonDigest(summary),
            evidence_refs: [sourceId],
          }),
        );

        const reported = requireRecord(
          await run([...args, ...expected(issuedVersion), '--report', reportPath]),
          'accepted initial research report',
        );

        expect(reported.resume_status).toBe('ready');

        const workspaceId = deriveWorkspaceId(sourceFixture.config.repository.repository_id, sourceFixture.root);

        const databaseRelativePath = path.relative(
          sourceFixture.root,
          sessionHandoffDatabasePath(sourceFixture.root, sourceFixture.config),
        );

        const inspectRecoveryState = () =>
          inspectHostWorkspaceDatabase(sourceFixture.root, databaseRelativePath, workspaceId);

        const beforeRecovery = inspectRecoveryState();
        const recoveryWork = beforeRecovery.work[0];
        const recoveryJournal = beforeRecovery.journals[0];
        assert.ok(recoveryWork?.state.lease && beforeRecovery.ledger && recoveryJournal);
        const recoveryLease = recoveryWork.state.lease;

        const recoveryTicket = beforeRecovery.ledger.tickets.find(
          (ticket) => ticket.ticket_id === recoveryLease.ticket_id,
        );

        assert.ok(recoveryTicket?.expires_at);

        const recoveryClaims = beforeRecovery.ledger.claims.filter(
          (claim) => claim.ticket_id === recoveryLease.ticket_id && claim.status === 'active',
        );

        expect(recoveryClaims).toHaveLength(1);
        expect(recoveryClaims[0]).toMatchObject({
          work_id: recoveryWork.identity.work_id,
          thread_id: recoveryLease.thread_id,
          generation: recoveryLease.generation,
          lease_expires_at: recoveryTicket.expires_at,
        });
        expect(recoveryWork.state.lifecycle.phase).toBe('INTAKE');
        expect(recoveryWork.state.execution.assignment_attempts).toEqual([]);
        expect(recoveryJournal.state.completed.length).toBeGreaterThan(0);
        expect(
          recoveryJournal.state.completed.every(
            (wave) =>
              wave.items.length > 0 &&
              wave.items.every(
                (item) =>
                  item.issue_id !== null &&
                  item.observation?.status === 'reported_complete' &&
                  item.host_reservation === undefined &&
                  item.research_normalization !== undefined,
              ),
          ),
        ).toBe(true);
        expect(
          recoveryJournal.state.items.every(
            (item) => item.issue_id === null && item.observation === null && item.host_reservation === undefined,
          ),
        ).toBe(true);

        const approvedAuthority = recoveryWork.state.lifecycle.references.find(
          (reference) =>
            reference.kind === 'execution_approval' &&
            reference.artifact_schema === 'LocalSourceWriteAuthorization/v1' &&
            reference.disposition === 'current' &&
            reference.decision === 'approved',
        );

        assert.ok(approvedAuthority);
        expect(approvedAuthority.sha256).toBe(initialAuthority.sha256);
        const recoveryVersion = recoveryJournal.version;

        const recoveryExpiresAt = expiredOwnerTime(sourceFixture, {
          work: recoveryWork.state,
          ledger: beforeRecovery.ledger,
        });

        try {
          setSystemTime(new Date(recoveryExpiresAt));

          const recovered = requireRecord(
            await run([
              ...args,
              ...expected(recoveryVersion),
              '--recover-expired-lease',
              'true',
              '--rebind-current-bundle',
              'true',
              '--native-session-handle',
              input.nativeSessionHandle,
              '--lease-generation',
              String(recoveryLease.generation),
            ]),
            'authorized expired initial-source recovery',
          );

          expect(recovered.status).toBe('inspected');
          expect(recovered.work_id).toBe(sourceFixture.identity.work_id);
          const afterRecovery = inspectRecoveryState();
          const recoveredWork = afterRecovery.work[0];
          assert.ok(recoveredWork?.state.lease && afterRecovery.journals[0] && afterRecovery.ledger);
          expect(recoveredWork.state.lease.thread_id).toBe(recoveryLease.thread_id);
          expect(recoveredWork.state.lease.generation).toBe(recoveryLease.generation);
          expect(recoveredWork.state.lease.ticket_id).not.toBe(recoveryLease.ticket_id);

          const retiredTicket = afterRecovery.ledger.tickets.find(
            (ticket) => ticket.ticket_id === recoveryLease.ticket_id,
          );

          const retiredClaim = afterRecovery.ledger.claims.find((claim) => claim.ticket_id === recoveryLease.ticket_id);

          const successorTicket = afterRecovery.ledger.tickets.find(
            (ticket) => ticket.ticket_id === recoveredWork.state.lease!.ticket_id,
          );

          const successorClaims = afterRecovery.ledger.claims.filter(
            (claim) => claim.ticket_id === recoveredWork.state.lease!.ticket_id && claim.status === 'active',
          );

          const rebind = afterRecovery.ledger.rebinds.find(
            (entry) => entry.previous_ticket_id === recoveryLease.ticket_id,
          );

          expect({ retiredTicket: retiredTicket?.status, retiredClaim: retiredClaim?.status }).toEqual({
            retiredTicket: 'read_only',
            retiredClaim: 'recovered',
          });
          expect(successorTicket).toMatchObject({
            status: 'active',
            thread_id: recoveryLease.thread_id,
            generation: beforeRecovery.ledger.open_generation,
          });
          expect(successorClaims).toHaveLength(1);
          expect(successorClaims[0]).toMatchObject({
            work_id: recoveredWork.identity.work_id,
            thread_id: recoveryLease.thread_id,
            generation: beforeRecovery.ledger.open_generation,
            lease_expires_at: successorTicket!.expires_at,
          });
          expect(rebind).toMatchObject({
            previous_ticket_id: recoveryLease.ticket_id,
            ticket_id: recoveredWork.state.lease.ticket_id,
            thread_id: recoveryLease.thread_id,
            decided_by: recoveryLease.thread_id,
            reason: 'expired same-owner quiescent lease recovery',
          });
          expect(afterRecovery.journals[0]!.state).toEqual(recoveryJournal.state);
          expect(afterRecovery.admission_attempts).toEqual(beforeRecovery.admission_attempts);
          completed = true;
        } finally {
          setSystemTime();
        }
      } finally {
        try {
          await fixture?.close();
        } finally {
          if (root && completed) rmSync(root, { recursive: true, force: true });
          else if (root) process.stderr.write(`Retained authorized recovery fixture: ${root}\n`);
        }
      }
    }, 60_000);

    for (const selectorPhase of ['released', 'staged'] as const) {
      test(`binds admission to the ${selectorPhase} journal and released maintenance proof`, async () => {
        const root = mkdtempSync(path.join(tmpdir(), 'vida-run-selected-'));
        const dependenciesLink = path.join(root, 'vida-agent', 'node_modules');
        const fixture = ownedMutationFixture(root, 90_000, path.join(root, 'vida-agent'));
        let completed = false;

        try {
          markInitialSourceTimingPhase('selected.fixture.started');
          const { args, config } = createFixture(root, 'vida-agent');
          markInitialSourceTimingPhase('selected.fixture.ready');
          const admitted = prepareMutationIntake(args, config);
          const generation = `selected-${randomUUID()}`;
          const generationRoot = path.join(root, '.agent', 'cutover', generation);
          mkdirSync(generationRoot, { recursive: true });

          const selectorIntent = {
            schema: 'ActiveRuntimeSelector/v1',
            generation,
            runtime: 'vida-agent',
            bundle_root: 'vida-agent',
            config_path: 'agent-runtime.config.v1.yaml',
            archive_manifest_sha256: 'a'.repeat(64),
            plan_sha256: 'b'.repeat(64),
            payload_manifest_sha256: 'c'.repeat(64),
            state_policy: 'clean_start_no_ticket_transfer',
          };

          const evidence = Object.fromEntries(
            ['parity', 'security', 'assurance', 'rollback', 'dev', 'staged_runtime'].map((kind) => {
              const relativePath = `.agent/cutover/${generation}/${kind}-evidence.json`;
              const bytes = Buffer.from(record({ schema: 'FixtureCutoverEvidence/v1', kind }));
              writeFileSync(path.join(root, ...relativePath.split('/')), bytes);

              return [
                kind,
                {
                  actor: 'fixture',
                  path: relativePath,
                  pointer: `fixture:${kind}`,
                  sha256: createHash('sha256').update(bytes).digest('hex'),
                  status: 'passed',
                },
              ];
            }),
          );

          const activationDecision = {
            schema: 'VidaCutoverActivationDecision/v1',
            actor: 'fixture',
            cutover_id: generation,
            evidence,
            outcome: 'approved',
            payload_manifest_sha256: selectorIntent.payload_manifest_sha256,
            plan_sha256: selectorIntent.plan_sha256,
            pointer: 'fixture:activation',
            selector_intent_sha256: createHash('sha256').update(record(selectorIntent)).digest('hex'),
          };

          const activationDecisionSha256 = createHash('sha256').update(record(activationDecision)).digest('hex');
          const selector = { ...selectorIntent, activation_decision_sha256: activationDecisionSha256 };
          const selectorSha256 = createHash('sha256').update(record(selector)).digest('hex');

          const selectorCommit = {
            schema: 'VidaPreparedSelectorCommit/v1',
            cutover_id: generation,
            plan_sha256: selector.plan_sha256,
            activation_decision_sha256: selector.activation_decision_sha256,
            selector_sha256: selectorSha256,
          };

          const journal = {
            schema: 'VidaPreparedInstallJournal/v1',
            cutover_id: generation,
            plan_sha256: selector.plan_sha256,
            archive_manifest_sha256: selector.archive_manifest_sha256,
            payload_manifest_sha256: selector.payload_manifest_sha256,
            state_policy: selector.state_policy,
            status: 'installing',
          };

          const ready = {
            schema: 'VidaPreparedInstallReady/v1',
            cutover_id: generation,
            plan_sha256: selector.plan_sha256,
            state_policy: selector.state_policy,
            status: 'ready_for_selector',
          };

          const releasedLock = {
            schema: 'VidaCutoverMaintenanceLock/v1',
            cutover_id: generation,
            operator: 'test',
            attestation: 'old_runtime_quiesced',
            plan_sha256: selector.plan_sha256,
            archive_manifest_sha256: selector.archive_manifest_sha256,
            payload_manifest_sha256: selector.payload_manifest_sha256,
            expected_file_count: 0,
            archive_manifest: { manifest_sha256: selector.archive_manifest_sha256 },
            plan: { schema: 'VidaPreparedInstallPlan/v1', plan_sha256: selector.plan_sha256 },
            state_policy: selector.state_policy,
            activation_decision_path: `.agent/cutover/${generation}/activation-decision.v1.json`,
            activation_decision_sha256: selector.activation_decision_sha256,
          };

          const release = {
            schema: 'VidaCutoverMaintenanceRelease/v1',
            cutover_id: generation,
            operator: 'test',
            lock_sha256: createHash('sha256').update(record(releasedLock)).digest('hex'),
            status: 'released_by_explicit_operator_action',
          };

          // Producer: the journal/ready/releasedLock/release literals and the per-record override literals are
          // JSON-representable values serialized into the generation directory via record() below.
          const records: readonly (readonly [
            string,
            Record<string, CanonicalJsonValue>,
            Record<string, CanonicalJsonValue>,
          ])[] = [
            ['prepared-install.json', journal, { plan_sha256: 'd'.repeat(64) }],
            ['install-ready.json', ready, { status: 'not-ready' }],
            ['maintenance-lock.released.v1.json', releasedLock, { cutover_id: 'other-generation' }],
            ['maintenance-release.v1.json', release, { lock_sha256: 'd'.repeat(64) }],
          ];

          writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(selector));

          for (const [name, value] of records) writeFileSync(path.join(generationRoot, name), record(value));
          writeFileSync(path.join(generationRoot, 'activation-decision.v1.json'), record(activationDecision));
          writeFileSync(path.join(generationRoot, 'selector-commit.json'), record(selectorCommit));
          writeFileSync(
            path.join(generationRoot, 'cutoff-witness.json'),
            record({
              schema: 'VidaNewWorkCutoffWitness/v1',
              generation,
              selector_sha256: selectorSha256,
              first_admitted_work_attempt: null,
            }),
          );
          const databasePath = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
          const bundlePath = path.join(root, 'vida-agent');
          const retainedBundlePath = path.join(root, '.vida-agent-fixture-original');

          const withPackageIdentity = async <T>(action: () => T | Promise<T>): Promise<T> => {
            renameSync(bundlePath, retainedBundlePath);
            let bundleRestored = false;

            try {
              symlinkSync(packageRoot, bundlePath, process.platform === 'win32' ? 'junction' : 'dir');

              return await action();
            } finally {
              const currentBundle = lstatSync(bundlePath, { throwIfNoEntry: false });

              if (currentBundle?.isSymbolicLink()) unlinkSync(bundlePath);

              if (!existsSync(bundlePath)) renameSync(retainedBundlePath, bundlePath);
              bundleRestored =
                existsSync(bundlePath) && !lstatSync(bundlePath).isSymbolicLink() && !existsSync(retainedBundlePath);
              expect(bundleRestored).toBe(true);
            }
          };

          const runWithPackageIdentity = async (expected: { code: string; message: string }, runArgs = admitted.args) =>
            withPackageIdentity(async () => {
              await Promise.resolve(expect(run(runArgs)).rejects.toMatchObject(expected));
            });

          const initializeHostDatabase = () => {
            markInitialSourceTimingPhase('selected.database.started');
            mkdirSync(path.dirname(databasePath), { recursive: true });
            const database = new Database(databasePath, { strict: true });
            new HostStateStore(
              database,
              deriveWorkspaceId(config.repository.repository_id, root),
              undefined,
              undefined,
              undefined,
              undefined,
              root,
            );
            database.close();
            markInitialSourceTimingPhase('selected.database.ready');
          };

          markInitialSourceTimingPhase('selected.authority.ready');

          if (selectorPhase === 'released') {
            const invalidDecision = {
              ...activationDecision,
              evidence: { ...evidence, parity: { ...evidence.parity, unexpected: 'reject-extra-field' } },
            };

            const invalidDecisionSha256 = createHash('sha256').update(record(invalidDecision)).digest('hex');
            const invalidSelector = { ...selector, activation_decision_sha256: invalidDecisionSha256 };
            const invalidSelectorSha256 = createHash('sha256').update(record(invalidSelector)).digest('hex');

            const invalidCommit = {
              ...selectorCommit,
              activation_decision_sha256: invalidDecisionSha256,
              selector_sha256: invalidSelectorSha256,
            };

            const invalidEvidenceSelectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
            const invalidEvidenceDecisionPath = path.join(generationRoot, 'activation-decision.v1.json');
            const invalidEvidenceCommitPath = path.join(generationRoot, 'selector-commit.json');
            writeFileSync(invalidEvidenceSelectorPath, record(invalidSelector));
            writeFileSync(invalidEvidenceDecisionPath, record(invalidDecision));
            writeFileSync(invalidEvidenceCommitPath, record(invalidCommit));
            const beforeInvalidEvidenceRun = snapshotAuthorityFixture(path.join(root, '.agent'));
            expect(existsSync(databasePath)).toBe(false);
            await runWithPackageIdentity({
              code: 'GAP-VIDA-RUN-SELECTOR-001',
              message: 'Prepared cutover decision or selector commit is invalid.',
            });
            expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeInvalidEvidenceRun);
            expect(existsSync(databasePath)).toBe(false);

            writeFileSync(invalidEvidenceSelectorPath, record(selector));
            writeFileSync(invalidEvidenceDecisionPath, record(activationDecision));
            writeFileSync(invalidEvidenceCommitPath, record(selectorCommit));
            const maintenanceLockPath = path.join(generationRoot, 'maintenance-lock.v1.json');
            writeFileSync(maintenanceLockPath, record({ schema: 'VidaCutoverMaintenanceLock/v1' }));
            const beforeValidEvidenceRun = snapshotAuthorityFixture(path.join(root, '.agent'));
            await runWithPackageIdentity({
              code: 'GAP-VIDA-RUN-SELECTOR-001',
              message: 'Cutover maintenance is still active.',
            });
            expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeValidEvidenceRun);
            expect(existsSync(databasePath)).toBe(false);
            unlinkSync(maintenanceLockPath);

            initializeHostDatabase();

            const inspectWorkId = `inspect-absent-${randomUUID()}`;

            const inspectArgs = admitted.args.map((value, index) =>
              admitted.args[index - 1] === '--work-id' ? inspectWorkId : value,
            );

            const selectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
            const cutoffPath = path.join(generationRoot, 'cutoff-witness.json');
            const selectorBytes = readFileSync(selectorPath);
            const cutoffBytes = readFileSync(cutoffPath);
            markInitialSourceTimingPhase('selected.child.started');
            const inspected = fixture.invokeInspection([...inspectArgs, '--inspect', 'true']);
            markInitialSourceTimingPhase('selected.child.complete');
            expect(inspected).toMatchObject({ schema: 'VidaLocalSessionInspection/v1', status: 'inspected' });
            expect(inspected.diagnosis).toMatchObject({ reason: 'session_absent' });
            expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
            expect(readFileSync(cutoffPath).equals(cutoffBytes)).toBe(true);
            expect(
              inspectHostWorkspaceDatabase(
                root,
                path.relative(root, databasePath).replaceAll('\\', '/'),
                deriveWorkspaceId(config.repository.repository_id, root),
              ).admission_attempts,
            ).toEqual([]);
            const databaseRelativePath = path.relative(root, databasePath).replaceAll('\\', '/');
            const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);

            const expectReadOnlyRefusal = async (expected: { code: string; message: string }) => {
              const beforeAuthority = snapshotAuthorityFixture(path.join(root, '.agent'));
              const beforeDatabase = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
              expect(beforeDatabase.admission_attempts).toEqual([]);
              await Promise.resolve(expect(run([...inspectArgs, '--inspect', 'true'])).rejects.toMatchObject(expected));
              expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeAuthority);
              expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(beforeDatabase);
            };

            await withPackageIdentity(async () => {
              const preparedInstallPath = path.join(generationRoot, 'prepared-install.json');
              const preparedInstallBytes = readFileSync(preparedInstallPath);
              const activationDecisionPath = path.join(generationRoot, 'activation-decision.v1.json');
              const activationDecisionBytes = readFileSync(activationDecisionPath);
              const selectorCommitPath = path.join(generationRoot, 'selector-commit.json');
              const selectorCommitBytes = readFileSync(selectorCommitPath);
              const releasedLockPath = path.join(generationRoot, 'maintenance-lock.released.v1.json');
              const releasedLockBytes = readFileSync(releasedLockPath);
              const maintenanceReleasePath = path.join(generationRoot, 'maintenance-release.v1.json');
              const maintenanceReleaseBytes = readFileSync(maintenanceReleasePath);

              try {
                writeFileSync(selectorPath, record({ ...selector, state_policy: 'forward_only_preserve_work' }));
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Prepared selector is incomplete.',
                });
                writeFileSync(selectorPath, selectorBytes);

                const incompleteJournal = { ...journal, status: 'not-installing' };
                writeFileSync(preparedInstallPath, record(incompleteJournal));
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Prepared cutover journal is incomplete.',
                });
                writeFileSync(preparedInstallPath, preparedInstallBytes);

                writeFileSync(selectorPath, record(invalidSelector));
                writeFileSync(activationDecisionPath, record(invalidDecision));
                writeFileSync(selectorCommitPath, record(invalidCommit));
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Prepared cutover decision or selector commit is invalid.',
                });

                const invalidDecisionWithExtraField = { ...activationDecision, unexpected: 'reject-extra-field' };

                const invalidDecisionWithExtraFieldSha256 = createHash('sha256')
                  .update(record(invalidDecisionWithExtraField))
                  .digest('hex');

                const selectorForInvalidDecision = {
                  ...selector,
                  activation_decision_sha256: invalidDecisionWithExtraFieldSha256,
                };

                const selectorForInvalidDecisionSha256 = createHash('sha256')
                  .update(record(selectorForInvalidDecision))
                  .digest('hex');

                const commitForInvalidDecision = {
                  ...selectorCommit,
                  activation_decision_sha256: invalidDecisionWithExtraFieldSha256,
                  selector_sha256: selectorForInvalidDecisionSha256,
                };

                const releasedLockForInvalidDecision = {
                  ...releasedLock,
                  activation_decision_sha256: invalidDecisionWithExtraFieldSha256,
                };

                const maintenanceReleaseForInvalidDecisionLock = {
                  ...release,
                  lock_sha256: createHash('sha256').update(record(releasedLockForInvalidDecision)).digest('hex'),
                };

                writeFileSync(selectorPath, record(selectorForInvalidDecision));
                writeFileSync(activationDecisionPath, record(invalidDecisionWithExtraField));
                writeFileSync(selectorCommitPath, record(commitForInvalidDecision));
                writeFileSync(releasedLockPath, record(releasedLockForInvalidDecision));
                writeFileSync(maintenanceReleasePath, record(maintenanceReleaseForInvalidDecisionLock));
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Prepared cutover decision or selector commit is invalid.',
                });
              } finally {
                writeFileSync(selectorPath, selectorBytes);
                writeFileSync(preparedInstallPath, preparedInstallBytes);
                writeFileSync(activationDecisionPath, activationDecisionBytes);
                writeFileSync(selectorCommitPath, selectorCommitBytes);
                writeFileSync(releasedLockPath, releasedLockBytes);
                writeFileSync(maintenanceReleasePath, maintenanceReleaseBytes);
              }

              expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
              expect(readFileSync(preparedInstallPath).equals(preparedInstallBytes)).toBe(true);
              expect(readFileSync(activationDecisionPath).equals(activationDecisionBytes)).toBe(true);
              expect(readFileSync(selectorCommitPath).equals(selectorCommitBytes)).toBe(true);
              expect(readFileSync(releasedLockPath).equals(releasedLockBytes)).toBe(true);
              expect(readFileSync(maintenanceReleasePath).equals(maintenanceReleaseBytes)).toBe(true);

              const forwardIntentPath = path.join(generationRoot, 'forward-intent.v1.json');
              expect(existsSync(forwardIntentPath)).toBe(false);
              const beforeForwardAuthority = snapshotAuthorityFixture(path.join(root, '.agent'));

              try {
                writeFileSync(forwardIntentPath, record({ schema: 'WrongForwardUpdateIntent/v1' }));
                writeFileSync(selectorPath, record({ ...selector, state_policy: 'clean_start_no_ticket_transfer' }));
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Forward selector is incomplete.',
                });
                writeFileSync(selectorPath, record({ ...selector, state_policy: 'forward_only_preserve_work' }));
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Cutover authority has an invalid shape or encoding.',
                });
              } finally {
                writeFileSync(selectorPath, selectorBytes);
                rmSync(forwardIntentPath, { force: true });
              }

              expect(existsSync(forwardIntentPath)).toBe(false);
              expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeForwardAuthority);

              const repairRecords = [
                ['repair-plan.v1.json', 'VidaActiveLauncherRepairPlan/v1'],
                ['repair-authorization.v1.json', 'VidaActiveLauncherRepairAuthorization/v1'],
                ['repair-decision.v1.json', 'VidaActiveLauncherRepairDecision/v1'],
                ['repair-selector-commit.v1.json', 'VidaActiveLauncherRepairSelectorCommit/v1'],
              ] as const;

              const repairPaths = repairRecords.map(([name]) => path.join(generationRoot, name));
              expect(repairPaths.every((file) => !existsSync(file))).toBe(true);
              const beforeRepairAuthority = snapshotAuthorityFixture(path.join(root, '.agent'));

              try {
                for (const [name, schema] of repairRecords)
                  writeFileSync(path.join(generationRoot, name), record({ schema }));

                const incompleteRepairSelector = Object.fromEntries(
                  Object.entries(selector).filter(
                    ([key]) =>
                      key !== 'payload_manifest_sha256' &&
                      key !== 'state_policy' &&
                      key !== 'activation_decision_sha256',
                  ),
                );

                writeFileSync(selectorPath, record(incompleteRepairSelector));
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Repair selector is incomplete.',
                });
                writeFileSync(selectorPath, selectorBytes);
                await expectReadOnlyRefusal({
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Repair authority is invalid.',
                });
              } finally {
                writeFileSync(selectorPath, selectorBytes);

                for (const file of repairPaths) rmSync(file, { force: true });
              }

              expect(repairPaths.every((file) => !existsSync(file))).toBe(true);
              expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeRepairAuthority);
            });
            expect(fixture.invoke(admitted.admissionArgs, 0).runtime_selector_observed).toBe(true);
          }

          if (selectorPhase === 'released') {
            for (const [name, value, changed] of records) {
              const file = path.join(generationRoot, name);
              writeFileSync(file, record({ ...value, ...changed }));
              expect(fixture.invoke(admitted.args, 1)).toMatchObject({
                code: 'GAP-VIDA-RUN-SELECTOR-001',
                message:
                  'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
              });
              writeFileSync(file, record(value));
            }

            const retainedPath = path.join(generationRoot, 'maintenance-lock.released.v1.json');
            const releasePath = path.join(generationRoot, 'maintenance-release.v1.json');

            const lockFieldChanges: readonly (readonly [string, string])[] = [
              ['cutover_id', 'other-generation'],
              ['plan_sha256', 'd'.repeat(64)],
              ['archive_manifest_sha256', 'd'.repeat(64)],
              ['payload_manifest_sha256', 'd'.repeat(64)],
            ];

            for (const [field, value] of lockFieldChanges) {
              const changedLock = { ...releasedLock, [field]: value };
              writeFileSync(retainedPath, record(changedLock));
              writeFileSync(
                releasePath,
                record({ ...release, lock_sha256: createHash('sha256').update(record(changedLock)).digest('hex') }),
              );
              expect(fixture.invoke(admitted.args, 1)).toMatchObject({
                code: 'GAP-VIDA-RUN-SELECTOR-001',
                message:
                  'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
              });
              writeFileSync(retainedPath, record(releasedLock));
              writeFileSync(releasePath, record(release));
            }

            for (const changed of [{ cutover_id: 'other-generation' }, { status: 'not-released' }]) {
              writeFileSync(releasePath, record({ ...release, ...changed }));
              expect(fixture.invoke(admitted.args, 1)).toMatchObject({
                code: 'GAP-VIDA-RUN-SELECTOR-001',
                message:
                  'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
              });
              writeFileSync(releasePath, record(release));
            }

            const cutoffPath = path.join(generationRoot, 'cutoff-witness.json');
            const witness = requireRecord(parseJsonUnknown(readFileSync(cutoffPath, 'utf8')), 'cutoff witness');
            unlinkSync(cutoffPath);
            expect(fixture.invoke(admitted.args, 1)).toMatchObject({
              code: 'GAP-VIDA-RUN-CUTOFF-001',
              message:
                'The new-work cutoff witness could not be recorded. Next action: inspect the exact work and check its issued contract before retrying.',
            });

            for (const changed of [
              { generation: 'other-generation' },
              { selector_sha256: 'd'.repeat(64) },
              { first_admitted_work_attempt: '' },
              { first_admitted_work_attempt: 0 },
            ]) {
              writeFileSync(cutoffPath, record({ ...witness, ...changed }));
              expect(fixture.invoke(admitted.args, 1)).toMatchObject({
                code: 'GAP-VIDA-RUN-CUTOFF-001',
                message:
                  'The new-work cutoff witness could not be recorded. Next action: inspect the exact work and check its issued contract before retrying.',
              });
            }

            writeFileSync(cutoffPath, record(witness));
            const cutoffLock = path.join(generationRoot, 'cutoff-witness.lock');
            writeFileSync(cutoffLock, 'held');
            expect(fixture.invoke(admitted.args, 1)).toMatchObject({
              code: 'GAP-VIDA-RUN-CUTOFF-001',
              message:
                'The new-work cutoff witness could not be recorded. Next action: inspect the exact work and check its issued contract before retrying.',
            });
            unlinkSync(cutoffLock);
          }

          writeFileSync(
            path.join(root, '.agent', 'active-runtime-selector.v1.json'),
            record({
              ...selector,
              plan_sha256: 'd'.repeat(64),
            }),
          );
          expect(fixture.invoke(admitted.args, 1)).toMatchObject({
            code: 'GAP-VIDA-RUN-SELECTOR-001',
            message:
              'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
          });

          if (selectorPhase === 'staged') {
            const stagedGeneration = `staged-${randomUUID()}`;
            const stagedRoot = path.join(root, '.agent', 'cutover', stagedGeneration);
            mkdirSync(stagedRoot);

            const stagedSelector = Object.fromEntries(
              Object.entries({ ...selector, generation: stagedGeneration }).filter(
                ([key]) =>
                  key !== 'payload_manifest_sha256' && key !== 'state_policy' && key !== 'activation_decision_sha256',
              ),
            );

            const stagedJournal = {
              schema: 'VidaCutoverStageJournal/v1',
              cutover_id: stagedGeneration,
              plan_sha256: stagedSelector.plan_sha256,
              archive_manifest_sha256: stagedSelector.archive_manifest_sha256,
              selector_sha256: createHash('sha256').update(record(stagedSelector)).digest('hex'),
              status: 'staged',
            };

            const stagedLock = Object.fromEntries(
              Object.entries({ ...releasedLock, cutover_id: stagedGeneration }).filter(
                ([key]) => key !== 'payload_manifest_sha256',
              ),
            );

            const stagedReceipt = {
              ...release,
              cutover_id: stagedGeneration,
              lock_sha256: createHash('sha256').update(record(stagedLock)).digest('hex'),
            };

            const stagedJournalPath = path.join(stagedRoot, 'journal.json');
            const stagedLockPath = path.join(stagedRoot, 'maintenance-lock.released.v1.json');
            const stagedReleasePath = path.join(stagedRoot, 'maintenance-release.v1.json');
            writeFileSync(path.join(root, '.agent', 'active-runtime-selector.v1.json'), record(stagedSelector));
            writeFileSync(stagedJournalPath, record(stagedJournal));
            writeFileSync(stagedLockPath, record(stagedLock));
            writeFileSync(stagedReleasePath, record(stagedReceipt));
            writeFileSync(
              path.join(stagedRoot, 'cutoff-witness.json'),
              record({
                schema: 'VidaNewWorkCutoffWitness/v1',
                generation: stagedGeneration,
                selector_sha256: stagedJournal.selector_sha256,
                first_admitted_work_attempt: null,
              }),
            );

            const stagedArgs = args.map((value, index) =>
              args[index - 1] === '--work-id' ? `mutation-run-${randomUUID()}` : value,
            );

            const stagedAdmitted = prepareMutationIntake(stagedArgs, config);
            initializeHostDatabase();
            const inspectWorkId = `inspect-staged-${randomUUID()}`;

            const inspectArgs = stagedAdmitted.args.map((value, index) =>
              stagedAdmitted.args[index - 1] === '--work-id' ? inspectWorkId : value,
            );

            const selectorPath = path.join(root, '.agent', 'active-runtime-selector.v1.json');
            const cutoffPath = path.join(stagedRoot, 'cutoff-witness.json');
            const selectorBytes = readFileSync(selectorPath);
            const cutoffBytes = readFileSync(cutoffPath);
            const databaseRelativePath = path.relative(root, databasePath).replaceAll('\\', '/');
            const workspaceId = deriveWorkspaceId(config.repository.repository_id, root);
            acquireStorageReadAdmission(root, workspaceId, databaseRelativePath).close();
            const beforeDatabaseInspection = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
            expect(beforeDatabaseInspection.admission_attempts).toEqual([]);

            const inspected = requireRecord(
              await withPackageIdentity(() => run([...inspectArgs, '--inspect', 'true'])),
              'staged selector public inspection',
            );

            expect(inspected).toMatchObject({ schema: 'VidaLocalSessionInspection/v1', status: 'inspected' });
            expect(inspected.diagnosis).toMatchObject({ reason: 'session_absent' });
            expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
            expect(readFileSync(cutoffPath).equals(cutoffBytes)).toBe(true);
            const afterDatabaseInspection = inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId);
            expect(afterDatabaseInspection).toEqual(beforeDatabaseInspection);
            expect(afterDatabaseInspection.admission_attempts).toEqual([]);
            const stagedJournalBytes = readFileSync(stagedJournalPath);
            const stagedLockBytes = readFileSync(stagedLockPath);
            const stagedReleaseBytes = readFileSync(stagedReleasePath);
            const beforeIncompleteStagedJournal = snapshotAuthorityFixture(path.join(root, '.agent'));

            try {
              writeFileSync(stagedJournalPath, record({ ...stagedJournal, status: 'not-staged' }));
              await runWithPackageIdentity(
                {
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Cutover journal is incomplete.',
                },
                [...inspectArgs, '--inspect', 'true'],
              );
            } finally {
              writeFileSync(stagedJournalPath, stagedJournalBytes);
            }

            expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeIncompleteStagedJournal);
            expect(readFileSync(stagedJournalPath).equals(stagedJournalBytes)).toBe(true);
            expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(
              afterDatabaseInspection,
            );
            const inconsistentLock = { ...stagedLock, payload_manifest_sha256: 'd'.repeat(64) };

            const inconsistentReceipt = {
              ...stagedReceipt,
              lock_sha256: createHash('sha256').update(record(inconsistentLock)).digest('hex'),
            };

            try {
              writeFileSync(stagedLockPath, record(inconsistentLock));
              writeFileSync(stagedReleasePath, record(inconsistentReceipt));
              await runWithPackageIdentity(
                {
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Cutover maintenance release proof is invalid.',
                },
                [...inspectArgs, '--inspect', 'true'],
              );
            } finally {
              writeFileSync(stagedLockPath, stagedLockBytes);
              writeFileSync(stagedReleasePath, stagedReleaseBytes);
            }

            expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
            expect(readFileSync(stagedJournalPath).equals(stagedJournalBytes)).toBe(true);
            expect(readFileSync(stagedLockPath).equals(stagedLockBytes)).toBe(true);
            expect(readFileSync(stagedReleasePath).equals(stagedReleaseBytes)).toBe(true);
            expect(readFileSync(cutoffPath).equals(cutoffBytes)).toBe(true);
            expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(
              afterDatabaseInspection,
            );
            const cutoverRoot = path.join(root, '.agent', 'cutover');
            const retainedCutoverRoot = path.join(root, `.fixture-cutover-retained-${randomUUID()}`);
            const retainedSelectorPath = path.join(root, `.fixture-selector-retained-${randomUUID()}`);
            const cutoverBeforeInspection = snapshotAuthorityFixture(cutoverRoot);
            let cutoverMoved = false;
            let selectorMoved = false;
            let emptyCutoverCreated = false;

            try {
              renameSync(cutoverRoot, retainedCutoverRoot);
              cutoverMoved = true;
              renameSync(selectorPath, retainedSelectorPath);
              selectorMoved = true;
              mkdirSync(cutoverRoot);
              emptyCutoverCreated = true;
              expect(readdirSync(cutoverRoot)).toEqual([]);
              expect(existsSync(selectorPath)).toBe(false);

              const inspectedWithoutSelector = requireRecord(
                await withPackageIdentity(() => run([...inspectArgs, '--inspect', 'true'])),
                'empty cutover public inspection',
              );

              expect(inspectedWithoutSelector).toMatchObject({
                schema: 'VidaLocalSessionInspection/v1',
                status: 'inspected',
              });
              expect(inspectedWithoutSelector.diagnosis).toMatchObject({ reason: 'session_absent' });
              expect(readdirSync(cutoverRoot)).toEqual([]);
              expect(existsSync(selectorPath)).toBe(false);
              expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(
                afterDatabaseInspection,
              );
            } finally {
              if (emptyCutoverCreated) rmSync(cutoverRoot, { recursive: true, force: true });

              if (cutoverMoved) renameSync(retainedCutoverRoot, cutoverRoot);

              if (selectorMoved) renameSync(retainedSelectorPath, selectorPath);
            }

            expect(snapshotAuthorityFixture(cutoverRoot)).toEqual(cutoverBeforeInspection);
            expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
            const invalidBindingBytes = Buffer.from(record({ ...stagedSelector, runtime: 'foreign-runtime' }));
            writeFileSync(selectorPath, invalidBindingBytes);

            try {
              const beforeInvalidBindingInspection = snapshotAuthorityFixture(path.join(root, '.agent'));
              await runWithPackageIdentity(
                {
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Active selector does not bind this installed bundle.',
                },
                [...inspectArgs, '--inspect', 'true'],
              );
              expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeInvalidBindingInspection);
              expect(readFileSync(selectorPath).equals(invalidBindingBytes)).toBe(true);
              expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(
                afterDatabaseInspection,
              );
              expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId).admission_attempts).toEqual(
                [],
              );
            } finally {
              writeFileSync(selectorPath, selectorBytes);
            }

            expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
            const forwardIntentPath = path.join(stagedRoot, 'forward-intent.v1.json');
            expect(existsSync(forwardIntentPath)).toBe(false);
            const beforeForwardMarker = snapshotAuthorityFixture(path.join(root, '.agent'));
            let forwardMarkerOwned = false;

            try {
              forwardMarkerOwned = true;
              writeFileSync(forwardIntentPath, record({ schema: 'VidaForwardUpdateMaintenance/v1' }));
              const beforeForwardInspection = snapshotAuthorityFixture(path.join(root, '.agent'));
              await runWithPackageIdentity(
                {
                  code: 'GAP-VIDA-RUN-SELECTOR-001',
                  message: 'Forward selector is incomplete.',
                },
                [...inspectArgs, '--inspect', 'true'],
              );
              expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeForwardInspection);
              expect(readFileSync(selectorPath).equals(selectorBytes)).toBe(true);
              expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId)).toEqual(
                afterDatabaseInspection,
              );
              expect(inspectHostWorkspaceDatabase(root, databaseRelativePath, workspaceId).admission_attempts).toEqual(
                [],
              );
            } finally {
              if (forwardMarkerOwned) rmSync(forwardIntentPath, { force: true });
            }

            expect(existsSync(forwardIntentPath)).toBe(false);
            expect(snapshotAuthorityFixture(path.join(root, '.agent'))).toEqual(beforeForwardMarker);
            expect(fixture.invoke(stagedAdmitted.admissionArgs, 0).runtime_selector_observed).toBe(true);

            for (const changed of [
              { cutover_id: 'other-generation' },
              { plan_sha256: 'd'.repeat(64) },
              { archive_manifest_sha256: 'd'.repeat(64) },
              { selector_sha256: 'd'.repeat(64) },
              { status: 'not-staged' },
            ]) {
              writeFileSync(stagedJournalPath, record({ ...stagedJournal, ...changed }));
              expect(fixture.invoke(stagedAdmitted.args, 1)).toMatchObject({
                code: 'GAP-VIDA-RUN-SELECTOR-001',
                message:
                  'The active runtime selector or cutover journal is invalid. Next action: inspect the exact work and check its issued contract before retrying.',
              });
            }
          }

          completed = true;
        } finally {
          if (completed && !fixture.hasUnknown()) {
            if (existsSync(dependenciesLink)) unlinkSync(dependenciesLink);
            rmSync(root, { recursive: true, force: true });
          } else
            process.stderr.write(
              `Retained ${fixture.hasUnknown() ? 'uncertain' : 'failed'} public run fixture and dependency link: ${root}\n`,
            );
        }
      }, 90_000);
    }
  });
}
