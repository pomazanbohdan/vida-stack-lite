import { writeControlledRuntimeInitializationReceipt } from './controlled-runtime-initialization-fixture.ts';
import { runTaskSynthesisPublicActions, runSourcePrewriterPublicActions } from './public-prewriter-fixture.ts';
import { run } from '../../bin/run.ts';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadRuntimeConfig, runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import { admitLocalSessionWork, acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import type { AgentRuntimeConfig, WorkItemSelection } from '../../src/config/runtime-config.ts';
import type { LocalWorkAdmissionInput } from '../../src/orchestration/local-work-admission.ts';
import { requireValue } from './interrupted-source-retirement-records.ts';

export type MastraSessionBridgeInstance = Awaited<ReturnType<typeof MastraSessionBridge.open>>;

export const bundle = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
export const traceFixturePhases = process.env.VIDA_TEST_FIXTURE_PHASES === '1';

export function beginFixturePhase(enabled: boolean, label: string): () => void {
  const started = performance.now();

  if (enabled) console.error(`[interrupted-source phase:start] ${label}`);

  return () => {
    if (enabled)
      console.error(`[interrupted-source phase:end] ${label} elapsed_ms=${(performance.now() - started).toFixed(1)}`);
  };
}

export async function traceFixtureOperation<T>(
  enabled: boolean,
  label: string,
  operation: () => T | Promise<T>,
): Promise<Awaited<T>> {
  const end = beginFixturePhase(enabled, label);

  try {
    return await operation();
  } finally {
    end();
  }
}

export function traceFixtureValue<T>(enabled: boolean, label: string, operation: () => T): T {
  if (!enabled) return operation();
  const end = beginFixturePhase(enabled, label);

  try {
    return operation();
  } finally {
    end();
  }
}

export const writeJson = <T>(root: string, file: string, value: T): void => {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
  const serialized = JSON.stringify(value);

  if (serialized === undefined) throw new Error('Synthetic JSON fixture is not serializable');
  writeFileSync(path.join(root, file), serialized);
};

export function openAdmission(
  root: string,
  tracePhases: boolean,
  requireSetupTime: (phase: string) => void,
  registerLedger: (ledger: ReturnType<typeof openConfiguredMastraSessionLedger>) => void,
  extraBridges: MastraSessionBridgeInstance[],
) {
  const endFixtureFiles = beginFixturePhase(tracePhases, 'fixture-files');

  try {
    writeFileSync(
      path.join(root, 'agent-runtime.config.v1.yaml'),
      readFileSync(path.join(bundle, 'templates/agent-runtime.config.template.v1.yaml'), 'utf8')
        .replaceAll('{{REPOSITORY}}', 'stopped-source-repository')
        .replaceAll('{{REPOSITORY_PREFIX}}', 'STOPPEDSOURCEREPOSITORY')
        .replaceAll('{{PROJECT}}', 'sample')
        .replaceAll('{{PRODUCT_PREFIX}}', 'SAMPLE')
        .replaceAll('{{BUNDLE}}', 'vida-agent'),
    );
    writeFileSync(path.join(root, 'AGENTS.md'), 'Synthetic fixture policy');
    writeFileSync(path.join(root, 'AGENT.sidecar.md'), 'Synthetic source preimage');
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
  } finally {
    endFixtureFiles();
  }

  requireSetupTime('config-and-ledger-open');
  const endConfigLedger = beginFixturePhase(tracePhases, 'config-and-ledger-open');

  const config: AgentRuntimeConfig = loadRuntimeConfig(root),
    workspace = deriveWorkspaceId(config.repository.repository_id, root);

  requireSetupTime('runtime-initialization-receipt');
  writeControlledRuntimeInitializationReceipt(root, config);
  requireSetupTime('ledger-open');
  const ledger = openConfiguredMastraSessionLedger(root);
  registerLedger(ledger);
  const store = ledger.hostState;
  const readJournal = (id: string, attempt: number) => requireValue(ledger.resume(id, attempt), 'session journal');

  const selection: WorkItemSelection = {
    team: 'default-development',
    kind: 'task',
    intent: 'task_execution',
    project: 'sample',
    risk_flags: [],
    labels: [],
  };

  endConfigLedger();

  function admission(id: string = 'stopped', file: string = 'AGENT.sidecar.md', thread: string = 'synthetic-owner') {
    const source = traceFixtureValue(tracePhases, 'admission-source-snapshot', () =>
        snapshotDeclaredSources(requireSafeRepositoryAccess(root), [file]),
      ),
      scopePath = `.agent/work/${id}/scope.json`,
      acceptancePath = `.agent/work/${id}/acceptance.json`,
      ac = 'AC-' + id;

    const scope = {
      schema: 'ImplementationScope/v1',
      scope_id: 'scope-' + id,
      work_id: id,
      source_revision: source.digest,
      ac_ids: [ac],
      allowed_paths: [file],
      implementation_paths: [file],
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
      implementation_paths: [file],
      native_session_handle: thread,
    });

    const input: LocalWorkAdmissionInput = {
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
    };

    const intakePath = `.agent/work/${id}/raw-intake.json`;
    writeJson(root, intakePath, {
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
    const admittedInput: LocalWorkAdmissionInput = { ...input, intakePath };

    const admitted = traceFixtureValue(tracePhases, 'admit-local-session-work', () =>
        admitLocalSessionWork(admittedInput),
      ),
      work = requireValue(admitted.host.work, 'admitted work'),
      identity = {
        repository_id: work.binding.repository_id,
        project_ids: work.binding.project_ids,
        integrations_digest: work.binding.integrations_digest,
        work_id: id,
      };

    return { input: admittedInput, source, identity, admitted };
  }

  function publicFixture(admissionResult: ReturnType<typeof admission>) {
    const { input: admittedInput, source: admittedSource, admitted } = admissionResult;

    return {
      args: [
        '--project-root',
        root,
        '--repository',
        config.repository.repository_id,
        '--project',
        selection.project,
        '--work-path',
        requireValue(admittedSource.entries[0], 'Admitted Source path').path,
        '--work-id',
        admittedInput.context.work_id,
        '--attempt',
        String(admittedInput.context.attempt),
        '--scope-digest',
        admittedSource.digest,
        '--team',
        selection.team,
        '--kind',
        selection.kind,
        '--intent',
        selection.intent,
        '--workflow',
        'task_execution',
      ],
      publicRun: async (args: string[]) => {
        const label = args.includes('--issue-wave') ? 'public-cli-issue-wave' : 'public-cli-report';
        requireSetupTime(label);

        return traceFixtureOperation(tracePhases, label, () => run(args));
      },
      sync: () => readJournal(admittedInput.context.work_id, admittedInput.context.attempt),
      repositoryRoot: root,
      workId: admittedInput.context.work_id,
      attempt: admittedInput.context.attempt,
      work: requireValue(admitted.host.work, 'Admitted public fixture work'),
    };
  }

  type AdmissionResult = ReturnType<typeof admission>;

  async function laterWriter(
    id: string,
    file: string,
    { readonly = false, ownershipOnly = false }: { readonly?: boolean; ownershipOnly?: boolean } = {},
  ): Promise<AdmissionResult & { readonly journal: ReturnType<typeof readJournal> | null }> {
    requireSetupTime('later-writer-admission');

    if (file !== 'AGENT.sidecar.md') writeFileSync(path.join(root, file), 'Synthetic disjoint source');
    const next = admission(id, file, 'synthetic-' + id);

    if (ownershipOnly) {
      requireSetupTime('later-writer-ownership');

      const host = store.readHostStateSnapshot(next.identity),
        expectedWork = requireValue(host.workVersion, 'work version'),
        expectedLedger = requireValue(host.ledgerVersion, 'ledger version');

      acquireLocalSourceWriterLease({
        repositoryRoot: root,
        config,
        store,
        identity: next.identity,
        nativeSessionHandle: next.input.nativeSessionHandle,
        stageId: 'develop_task',
        assignmentIndex: 0,
        expectedWork,
        expectedLedger,
      });

      return { ...next, journal: null };
    }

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
    const nextSync = () => readJournal(id, 1);
    let nextJournal = nextSync();

    if (readonly) {
      nextJournal = ledger.issueWave(id, 1, nextJournal.version);

      return { ...next, journal: nextJournal };
    }

    const nextPublicFixture = publicFixture(next);
    await runTaskSynthesisPublicActions(nextPublicFixture);
    nextJournal = await runSourcePrewriterPublicActions(nextPublicFixture);
    const host = store.readHostStateSnapshot(next.identity);
    acquireLocalSourceWriterLease({
      repositoryRoot: root,
      config,
      store,
      identity: next.identity,
      nativeSessionHandle: next.input.nativeSessionHandle,
      stageId: 'develop_task',
      assignmentIndex: 0,
      expectedWork: requireValue(host.workVersion, 'work version'),
      expectedLedger: requireValue(host.ledgerVersion, 'ledger version'),
      expectedSessionJournal: { attempt: 1, version: nextJournal.version },
    });

    return { ...next, journal: nextJournal };
  }

  return { config, workspace, ledger, store, readJournal, selection, admission, publicFixture, laterWriter };
}
