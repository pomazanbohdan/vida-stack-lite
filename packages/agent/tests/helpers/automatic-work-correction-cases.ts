import { expect, spyOn, setSystemTime, type Mock } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { expectRejection } from './expect-rejection.ts';
import { Database } from 'bun:sqlite';
import { appendFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, type AgentRuntimeConfig } from '../../src/config/runtime-config.ts';
import * as runtimeConfig from '../../src/config/runtime-config.js';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import {
  HostStateStore,
  type StateVersion,
  type RuntimeCodeRebindRequest,
  type RuntimeCodeRebindVerifier,
  type RuntimeCodeRebindAuthorization,
  inspectHostWorkspaceDatabase,
} from '../../src/host-state.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import { readSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import { createStagedRuntimeWitness } from '../../src/orchestration/staged-runtime-witness.ts';
import {
  MastraSessionLedger,
  type MastraSessionLedgerState,
} from '../../src/orchestration/persistent-session-handoff.ts';
import { stringify as stringifyYaml } from 'yaml';
import { buildAdmittedDevelopmentPacket } from '../../src/orchestration/admitted-development-packet.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { run } from '../../bin/run.ts';
import {
  reportFailedFinalValidatorWave,
  writeFailedFinalPreparationInputs,
} from './failed-final-correction-fixture.ts';
import { prepareFinalAssurance, prepareLifecycleForCorrection } from '../../src/orchestration/final-assurance.ts';
import { inspectLocalSession } from '../../src/orchestration/inspect-local-session.ts';
import { expectCorrectiveAuthorizationMetadata, observeMetadataReads } from './ledger-cache-observer.ts';
import { fixtureInitializationTemplates } from './runtime-initialization-fixture.ts';
import { runPrewriterFixtureInProcess } from './public-prewriter-fixture.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { parseMastraSessionLedgerState } from '../../src/orchestration/mastra-session-ledger-codec.ts';
import {
  createNativeTsPublicCliFixtureRunner,
  createPublicCliFixtureCustody,
  createPublicCliFixturePhaseMarker,
} from './public-cli-fixture-runner.ts';
import { workflowWorkItemSchema } from '../../src/orchestration/workflow-session-reservation-contract.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  bundle,
  parseJsonRecord,
  requireRecordField,
  requireHostWork,
  requireJournalVersion,
  requireSessionJournal,
  requireIssueId,
  requireWorkLease,
  requireWorkRunId,
  requireTicket,
  requireArrayItem,
  requireInspectedWork,
  parseWorkStateJson,
  requireUnknownRecord,
  requireUnknownRecordArray,
  requireStateVersionValue,
  requireCorrectiveExecution,
  parseAgentRuntimeConfigYaml,
  fixture,
  assertCompleteHostSnapshot,
  admitLocalSessionWork,
  acquireLocalSourceWriterLease,
} from './automatic-work-absorption-support.ts';

const followupValidationStage = 'validate_followup';

function configureFollowupValidation(root: string): AgentRuntimeConfig {
  const file = path.join(root, 'agent-runtime.config.v1.yaml');
  const config = parseAgentRuntimeConfigYaml(readFileSync(file, 'utf8'));
  const workflow = config.workflows.task_execution;
  const validation = workflow?.stages.find(({ id }) => id === 'validate_focused');

  if (!workflow || !validation) throw new Error('Fixture task workflow is missing focused validation.');

  const followup: typeof validation = {
    ...structuredClone(validation),
    id: followupValidationStage,
    mode: 'single',
    assignments: [{ role: 'regression-validator', profile: 'reviewer-correctness' }],
    required_after: [validation.id],
  };

  const stages = workflow.stages.flatMap((stage) => {
    if (stage.id === validation.id) return [stage, followup];

    if (stage.id === 'test_task') return [{ ...stage, required_after: [...stage.required_after, followup.id] }];

    return [stage];
  });

  const edges = [...workflow.edges, [validation.id, followup.id], [followup.id, 'test_task']];
  writeFileSync(
    file,
    stringifyYaml({ ...config, workflows: { ...config.workflows, task_execution: { ...workflow, stages, edges } } }),
  );

  return loadRuntimeConfig(root);
}

const correctiveCliCustody = createPublicCliFixtureCustody();

// Success includes two complete workflows, cold CLI starts, and expiry/rebind controls.

type CorrectionScenario = 'validate' | 'test' | 'runtime-rebind' | 'success' | 'readonly' | 'test-write';

export const correctiveCaseTimeoutMs = (scenario: CorrectionScenario) => (scenario === 'success' ? 360_000 : 180_000);

export async function publicSameWorkCorrection(scenario: CorrectionScenario) {
  using fixtureCustody = correctiveCliCustody.enter();
  const deadline = performance.now() + correctiveCaseTimeoutMs(scenario);
  const writesTests = scenario === 'test-write';
  const fixesProduct = scenario === 'test';
  const scopedWriter = writesTests || fixesProduct;
  const failureStage = fixesProduct ? 'test' : 'validate';
  const fixtureSetupStartedNs = process.hrtime.bigint();
  const f = fixture(true, true);
  const diagnosticReceiptPath = path.join(f.root, '.tmp', 'public-cli-' + scenario + '.ndjson');
  const markPhase = createPublicCliFixturePhaseMarker(diagnosticReceiptPath, fixtureSetupStartedNs);
  let reboundPackage: Mock<typeof runtimeConfig.runtimePackageAccess> | undefined;
  markPhase('fixture_setup', fixtureSetupStartedNs);

  let failure: unknown,
    didFail = false,
    retainFixtureRootOnUnknown = false;

  const publicCli = createNativeTsPublicCliFixtureRunner({
    bundleRoot: bundle,
    diagnosticReceiptPath,
    fixtureRoot: f.root,
    onUnknown: () => {
      retainFixtureRootOnUnknown = true;
      fixtureCustody.retainUnknown();
    },
  });

  const publicRun = async (args: readonly string[]) => {
    const result = await publicCli.spawnBounded(args, deadline);

    if (result.status !== 0 || result.error || result.signal)
      throw new Error(
        JSON.stringify({
          status: result.status,
          signal: result.signal,
          error: result.error?.message,
          stderr: result.stderr?.slice(-4096),
          stdout: result.stdout?.slice(-4096),
        }),
      );

    return parseJsonRecord(result.stdout);
  };
  // Setup uses the same run implementation in-process; public process-boundary assertions stay below.

  const runFixture = async (args: readonly string[]) => {
    markPhase('in_process_run_start');
    const result = await run([...args]);
    markPhase('in_process_run_returned');

    if (!isPlainRecord(result)) throw new Error('in-process fixture run result is malformed');

    return parseJsonRecord(JSON.stringify(result));
  };

  // Keep real authorization retrieval for validate/success and real blocked-plan output for scoped writers.
  const runAuthorizeRetrieval = scopedWriter ? runFixture : publicRun;
  const runBlockedPlan = scenario === 'validate' || scenario === 'success' ? runFixture : publicRun;

  try {
    try {
      const config = scenario === 'success' ? configureFollowupValidation(f.root) : f.config;

      const correctiveStageIds = [
        ...(scenario === 'readonly' ? [] : ['develop_task']),
        'validate_focused',
        ...(scenario === 'success' ? [followupValidationStage] : []),
        'test_task',
      ];

      const productRelative = 'parity.ts';
      const testRelative = 'tests/parity.test.ts';
      const sourceRelative = fixesProduct ? productRelative : writesTests ? testRelative : 'AGENT.sidecar.md';
      const sourcePath = path.join(f.root, sourceRelative);
      const productPath = path.join(f.root, productRelative);
      const testPath = path.join(f.root, testRelative);
      const productSource = 'export const isEven = (value: number) => value % 2 === 0;\n';
      const imports = "import { expect, test } from 'bun:test';\nimport { isEven } from '../parity';\n";
      const evenTest = "test('recognizes even numbers', () => expect(isEven(2)).toBe(true));\n";
      const oddTest = "test('rejects odd numbers', () => expect(isEven(3)).toBe(false));\n";
      const testSource = imports + evenTest + oddTest;

      if (scopedWriter) {
        mkdirSync(path.dirname(testPath));
        writeFileSync(productPath, productSource);
        writeFileSync(testPath, fixesProduct ? testSource : imports);
      }

      const runParityTests = () =>
        spawnSync(process.execPath, ['test', '--no-env-file', testRelative], {
          cwd: f.root,
          encoding: 'utf8',
          timeout: 5_000,
        });

      const allowedPaths = scopedWriter ? [productRelative, testRelative] : [sourceRelative];
      const implementationPaths = fixesProduct ? [productRelative] : allowedPaths;

      const id = 'corrective-public',
        input = f.prepare(id, 'user:current-correction', 'session', implementationPaths, allowedPaths);

      input.config = config;
      const context = input.context;

      if (!context) throw new Error('corrective public fixture has no session execution context');
      input.selection = { ...input.selection, kind: 'task', intent: 'task_execution' };
      input.workItem = {
        ...input.workItem,
        canonical_kind: 'task',
        intent: 'task_execution',
        provider_type: 'Task',
      };
      input.sourceAuthorizationPath = `.agent/work/${id}/authorization.json`;
      writeFileSync(
        path.join(f.root, input.sourceAuthorizationPath),
        JSON.stringify({
          schema: 'LocalSourceWriteAuthorization/v1',
          action: 'source.write',
          user_instruction_ref: 'fixture:actual-owner-directive',
          work_id: id,
          attempt: 1,
          scope_digest: input.context.scope_digest,
          config_digest: runtimeConfigDigest(config),
          workflow_id: 'task_execution',
          stage_ids: ['develop_task'],
          implementation_paths: implementationPaths,
          native_session_handle: 'session',
        }),
      );
      input.intakePath = `.agent/work/${id}/raw-intake.json`;
      writeFileSync(
        path.join(f.root, input.intakePath),
        JSON.stringify({
          schema: 'VidaLocalSessionIntake/v1',
          work_item: input.workItem,
          native_session_handle: input.nativeSessionHandle,
          scope_path: input.scopePath,
          acceptance_path: input.acceptancePath,
          source_authorization_path: input.sourceAuthorizationPath,
          runtime_code_paths: input.runtimeCodePaths,
          route: input.route,
          risk: input.risk,
          change_kind: input.changeKind,
        }),
      );

      const initial = admitLocalSessionWork(input),
        work = initial.host.work,
        identity = {
          repository_id: work.binding.repository_id,
          project_ids: work.binding.project_ids,
          integrations_digest: work.binding.integrations_digest,
          work_id: id,
        };

      writeFileSync(
        path.join(f.root, '.agent/runtime-initialization.v1.json'),
        JSON.stringify({
          schema: 'RuntimeInitialization/v1',
          version: 1,
          repository_id: config.repository.repository_id,
          project_ids: ['sample'],
          integrations_digest: canonicalJsonDigest(config.integrations),
          workspace_id: f.store.workspaceId,
          workspace_binding_status: 'pending',
          bundle: config.runtime.bundle,
          config_digest: runtimeConfigDigest(config),
          schema_sha256: createHash('sha256')
            .update(readFileSync(path.join(bundle, 'schemas/runtime-initialization.v1.schema.json')))
            .digest('hex'),
          templates: fixtureInitializationTemplates(f.root, bundle),
          created_at: new Date().toISOString(),
        }),
      );
      acquireLocalSourceWriterLease({
        repositoryRoot: f.root,
        config,
        store: f.store,
        identity,
        nativeSessionHandle: 'session',
        stageId: 'develop_task',
        assignmentIndex: 0,
        expectedWork: initial.host.workVersion,
        expectedLedger: initial.host.ledgerVersion,
      });

      const args = [
        '--project-root',
        f.root,
        '--repository',
        config.repository.repository_id,
        '--project',
        'sample',
        '--work-path',
        sourceRelative,
        '--work-id',
        id,
        '--attempt',
        '1',
        '--scope-digest',
        work.binding.work_source_revision,
        '--team',
        'default-development',
        '--kind',
        'task',
        '--intent',
        'task_execution',
        '--workflow',
        'task_execution',
      ];

      const fixtureSource = snapshotDeclaredSources(
        requireSafeRepositoryAccess(f.root),
        work.lifecycle.scope.allowed_paths,
      );

      markPhase('initial_workflow_setup');

      const fixtureHost = new HostStateStore(
        f.database,
        f.store.workspaceId,
        undefined,
        undefined,
        undefined,
        undefined,
        f.root,
      );

      const ledger = new MastraSessionLedger(f.database, f.store.workspaceId, config, f.root, fixtureHost);

      const bridge = await MastraSessionBridge.open({
        ledger,
        projectIds: [input.selection.project],
        repositoryRoot: f.root,
        config,
        selection: input.selection,
        context: input.context,
        workflowId: 'task_execution',
        workspaceId: f.store.workspaceId,
      });

      await bridge.start(fixtureSource);
      const sync = () => requireSessionJournal(ledger.resume(id, 1));
      let journal = sync();

      const observed = (
        item: MastraSessionLedgerState['items'][number],
        summary: string,
        status: Parameters<MastraSessionLedger['report']>[3]['status'] = 'reported_complete',
      ): Parameters<MastraSessionLedger['report']>[3] => {
        if (!item.issue_id) throw new Error('issued fixture request has no issue id');

        return {
          schema: 'VidaSessionObservation/v1',
          action_id: item.request.action_id,
          issue_id: item.issue_id,
          agent_id: item.request.stage_id + '-' + item.request.assignment_index,
          tool_call_ref: 'local:original-' + item.request.action_id,
          status,
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: ['local://fixture/terminal'],
        };
      };

      journal = requireSessionJournal(ledger.issueWave(id, 1, journal.version));

      for (const item of journal.state.items)
        journal = requireSessionJournal(
          ledger.report(id, 1, journal.version, observed(item, 'Observed fixture synthesis'), fixtureSource),
        );
      const suspendedStepId = journal.state.step_id;

      if (suspendedStepId === null) throw new Error('fixture Mastra Journal has no suspended step');

      const suspendedObservations = journal.state.items.map((item) => {
        if (!item.observation) throw new Error(`suspended item ${item.request.action_id} has no observation`);

        return item.observation;
      });

      await bridge.resume(suspendedStepId, suspendedObservations, fixtureSource);
      journal = sync();
      journal = await runPrewriterFixtureInProcess(
        {
          args,
          publicRun: runFixture,
          sync,
          repositoryRoot: f.root,
          workId: id,
          attempt: input.context.attempt,
          work,
        },
        { ledger, bridge, source: fixtureSource },
      );

      const issuedWriter = requireUnknownRecord(
        await runFixture([
          ...args,
          '--issue-wave',
          'true',
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ]),
        'issued writer result',
      );

      const issuedActions = requireUnknownRecordArray(issuedWriter.issued_actions, 'issued writer actions'),
        issuedAction = issuedActions[0];

      if (!issuedAction || !isStringValue(issuedAction.host_attempt_id))
        throw new Error('issued writer action has no Host attempt id');
      expect(issuedActions).toHaveLength(1);
      journal = sync();
      const writerItem = journal.state.items[0];

      if (!writerItem?.host_reservation) throw new Error('issued writer Journal item has no reservation');
      const reservation = writerItem.host_reservation;
      expect(reservation.approvalAction).toBe('source.write');
      const claimed = reservation.receipt;
      expect(issuedAction.host_attempt_id).toBe(claimed.attempt.attempt_id);

      const changedPaths = writesTests
        ? [productRelative, testRelative]
        : scopedWriter || ['success', 'readonly'].includes(scenario)
          ? [sourceRelative]
          : [];

      const defectiveProduct = productSource.replace('=== 0', writesTests ? '>= 0' : '=== 1');

      if (scopedWriter) writeFileSync(productPath, defectiveProduct);

      if (writesTests) appendFileSync(testPath, evenTest);
      else if (!fixesProduct && changedPaths.length) appendFileSync(sourcePath, '\nFixture Source edit.\n');

      const writer = {
        ...observed(writerItem, 'Actual isolated fixture writer terminal'),
        host_attempt_id: claimed.attempt.attempt_id,
        changed_paths: changedPaths,
      };

      const writerReport = path.join(f.root, '.agent/work/' + id + '/report-develop_task-0.json');
      writeFileSync(writerReport, JSON.stringify(writer));
      await runFixture([
        ...args,
        '--report',
        writerReport,
        '--expected-revision',
        String(journal.version.revision),
        '--expected-digest',
        journal.version.digest,
      ]);
      journal = sync();
      journal = requireSessionJournal(ledger.issueWave(id, 1, journal.version));
      markPhase('initial_reports_and_block');

      const report = async (
        item: MastraSessionLedgerState['items'][number],
        summary: string,
        status: Parameters<MastraSessionLedger['report']>[3]['status'],
        execute: ((args: string[]) => unknown) | 'initial-readonly' = publicRun,
        evidenceRef = 'local://fixture/terminal',
      ) => {
        const observation = { ...observed(item, summary, status), evidence_refs: [evidenceRef] },
          file = path.join(
            f.root,
            '.agent/work/' + id + '/report-' + item.request.stage_id + '-' + item.request.assignment_index + '.json',
          );

        writeFileSync(file, JSON.stringify(observation));

        if (execute === 'initial-readonly') {
          if (item.host_reservation || item.request.stage_id !== 'validate_focused')
            throw new Error('Expected a readonly focused validator');

          const source = snapshotDeclaredSources(
            requireSafeRepositoryAccess(f.root),
            work.lifecycle.scope.allowed_paths,
          );

          const reported = ledger.report(id, 1, journal.version, observation, source);
          expect(reported.version.revision).toBeGreaterThan(journal.version.revision);
          expect(sync()).toEqual(reported);

          return;
        }

        await execute([
          ...args,
          '--report',
          file,
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ]);
      };

      // Exercise both passing and failing partial waves through the CLI once.
      const firstValidator =
        fixesProduct || scenario === 'validate' ? undefined : journal.state.items[0]?.request.action_id;

      journal = await reportFailedFinalValidatorWave({
        journal,
        outcome: fixesProduct ? 'failed-tester' : 'failed',
        evidenceRef: 'local://fixture/terminal',
        report: async (item, summary, status) => {
          // Keep the second report on the CLI for the real block or engine resume.
          const execute = item.request.action_id === firstValidator ? 'initial-readonly' : runFixture;
          await report(item, summary, status, execute);
          journal = sync();

          return journal;
        },
      });

      if (fixesProduct) {
        journal = requireSessionJournal(ledger.issueWave(id, 1, journal.version));
        const failedTests = runParityTests();
        expect(failedTests.error).toBeUndefined();
        expect(failedTests.status).toBe(1);
        expect(failedTests.stderr).toContain('2 fail');
        const evidenceRef = '.tmp/original-fixture-tests.stderr';
        writeFileSync(path.join(f.root, evidenceRef), failedTests.stderr);
        await report(
          requireArrayItem(journal.state.items, 0, 'failed tester request'),
          JSON.stringify({
            schema: 'VidaTesterVerdict/v1',
            status: 'fail',
            evidence_refs: [evidenceRef],
          }),
          'reported_failed',
          runFixture,
          evidenceRef,
        );
        journal = sync();
      }

      const original = journal.state;

      if (changedPaths.length) expect(original.source_scope?.digest).not.toBe(context.scope_digest);
      expect(original.items.filter((item) => item.observation?.status === 'reported_failed')).toHaveLength(
        failureStage === 'validate' ? 2 : 1,
      );
      expect(sync().resume_status).toBe('blocked');
      const blockedBridgeSnapshot = await bridge.snapshot();

      if (!blockedBridgeSnapshot) throw new Error('blocked execution bridge snapshot is missing');
      expect(blockedBridgeSnapshot.status).toBe('suspended');
      expect(original.run_id).toBe(requireWorkRunId(work));

      if (failureStage === 'validate') {
        const beforeHost = f.store.readHostStateSnapshot(identity),
          beforeJournal = sync();

        assertCompleteHostSnapshot(beforeHost);

        const denied = await publicCli.spawnBounded(
          [
            ...args,
            '--issue-wave',
            'true',
            '--expected-revision',
            String(beforeJournal.version.revision),
            '--expected-digest',
            beforeJournal.version.digest,
          ],
          deadline,
        );

        expect(denied.status).toBe(1);
        expect(denied.signal).toBeNull();
        expect(denied.error).toBeUndefined();

        const denialLines = denied.stderr
          .trim()
          .split(/\r?\n/u)
          .filter((line) => line.startsWith('{"schema":"VidaAgentRunResult/v1"'));

        expect(denialLines).toHaveLength(1);
        const denial = parseJsonRecord(requireArrayItem(denialLines, 0, 'public denial result'));
        expect(denial).toMatchObject({
          schema: 'VidaAgentRunResult/v1',
          status: 'blocked',
          code: 'GAP-VIDA-RUN-EXECUTION-001',
        });
        expect(denied.stdout.trim()).toBe('');
        expect(denial.issued_actions ?? []).toEqual([]);
        expect(denial.next_actions ?? []).toEqual([]);
        expect(requireSessionJournal(ledger.resume(id, 1))).toEqual(beforeJournal);
        expect(requireHostWork(f.store.readHostStateSnapshot(identity)).execution.assignment_attempts).toEqual(
          beforeHost.work.execution.assignment_attempts,
        );
        expect(beforeJournal.state.source_scope).toEqual(
          snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), work.lifecycle.scope.allowed_paths),
        );
        const deniedBridgeSnapshot = await bridge.snapshot();

        if (!deniedBridgeSnapshot) throw new Error('denied execution bridge snapshot is missing');
        expect(deniedBridgeSnapshot.status).toBe('suspended');
      }

      markPhase('correction_clear_preparation');
      await bridge.close();
      const originalVersion = requireJournalVersion(f.store.readWorkSessionJournal(identity));

      const { preparationPath } = await writeFailedFinalPreparationInputs({
        root: f.root,
        work,
        attempt: 1,
        policyId: 'corrective-public-fixture',
      });

      const planPath = path.join(f.root, `.agent/work/${id}/correction-plan.json`);

      const correctionPlan = {
        schema: 'CorrectiveExecutionPlan/v1',
        work_id: id,
        attempt: 1,
        stage_ids: correctiveStageIds,
      };

      if (scopedWriter) Object.assign(correctionPlan, { implementation_paths: [sourceRelative] });

      Object.assign(correctionPlan, {
        user_instruction_ref: 'fixture:actual-correction-owner',
        preparation_path: preparationPath,
      });

      writeFileSync(planPath, JSON.stringify(correctionPlan));

      if (scenario === 'readonly') {
        const sourceBytes = readFileSync(sourcePath);
        const baseWork = requireHostWork(fixtureHost.readHostStateSnapshot(identity));
        const acceptedWriter = baseWork.execution.assignment_attempts;
        expect(acceptedWriter).toHaveLength(1);
        const fingerprint = original.source_scope!.digest;

        const correct = (file: string, version: StateVersion) =>
          runFixture([
            ...args,
            '--correct',
            file,
            '--expected-revision',
            String(version.revision),
            '--expected-digest',
            version.digest,
          ]);

        const issue = async (stage: string, count: number) => {
          journal = sync();

          const issued = await runFixture([
            ...args,
            '--issue-wave',
            'true',
            '--expected-revision',
            String(journal.version.revision),
            '--expected-digest',
            journal.version.digest,
          ]);

          const actions = requireUnknownRecordArray(issued.issued_actions, 'readonly issued actions');
          expect(actions).toHaveLength(count);

          for (const action of actions) {
            expect(requireRecordField(action, 'request').stage_id).toBe(stage);
            expect(action.implementation_result).toMatchObject({
              implementation_fingerprint: fingerprint,
              changed_paths: ['AGENT.sidecar.md'],
            });
          }

          journal = sync();
          expect(journal.state.items.every(({ host_reservation }) => !host_reservation)).toBe(true);

          return issued;
        };

        const first = await correct(planPath, originalVersion);
        const firstExecution = requireCorrectiveExecution(first.corrective_execution);
        expect(firstExecution.correction_generation).toBe(1);
        expect(firstExecution.stage_ids).toEqual(['validate_focused', 'test_task']);
        expect(await correct(planPath, originalVersion)).toEqual(first);
        await runFixture(args);
        const beforeDrift = sync();
        const hostBeforeDrift = fixtureHost.readHostStateSnapshot(identity);

        try {
          writeFileSync(sourcePath, Buffer.concat([sourceBytes, Buffer.from('unexpected drift')]));
          await expectRejection(
            runFixture([
              ...args,
              '--issue-wave',
              'true',
              '--expected-revision',
              String(beforeDrift.version.revision),
              '--expected-digest',
              beforeDrift.version.digest,
            ]),
            /source|scope/i,
          );
          expect(sync()).toEqual(beforeDrift);
          expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(hostBeforeDrift);
        } finally {
          writeFileSync(sourcePath, sourceBytes);
        }

        await issue('validate_focused', 2);

        const pass = JSON.stringify({
          schema: 'VidaValidatorVerdict/v1',
          verdict: 'pass',
          findings: [],
          evidence_refs: ['local://fixture/terminal'],
        });

        for (const item of journal.state.items) {
          await report(item, pass, 'reported_complete', runFixture);
          journal = sync();
        }

        const failedTestIssue = await issue('test_task', 1);
        expect(
          requireUnknownRecordArray(failedTestIssue.validation_receipt_statuses, 'current validation receipts'),
        ).toHaveLength(2);

        const testerVerdict = (status: 'pass' | 'fail') =>
          JSON.stringify({
            schema: 'VidaTesterVerdict/v1',
            status,
            evidence_refs: ['local://fixture/terminal'],
          });

        await report(
          requireArrayItem(journal.state.items, 0, 'first readonly tester'),
          testerVerdict('fail'),
          'reported_failed',
          runFixture,
        );
        journal = sync();
        const failedTester = journal;
        const secondPlan = path.join(f.root, '.agent/work/' + id + '/correction-tester-only.json');
        writeFileSync(
          secondPlan,
          JSON.stringify({
            schema: 'CorrectiveExecutionPlan/v1',
            work_id: id,
            attempt: 1,
            stage_ids: ['test_task'],
            user_instruction_ref: 'fixture:retry-readonly-tester',
            preparation_path: preparationPath,
          }),
        );
        const second = await correct(secondPlan, failedTester.version);
        const secondExecution = requireCorrectiveExecution(second.corrective_execution);
        expect(secondExecution.correction_generation).toBe(2);
        expect(secondExecution.stage_ids).toEqual(['test_task']);
        await runFixture(args);
        const beforeArchiveDrift = sync();
        const hostBeforeArchiveDrift = fixtureHost.readHostStateSnapshot(identity);
        const archivePath = path.join(f.root, '.agent/work/' + id + '/correction-2-recovery.json');
        const archiveBytes = readFileSync(archivePath);

        try {
          writeFileSync(archivePath, Buffer.concat([archiveBytes, Buffer.from('\n')]));
          await expectRejection(issue('test_task', 1), /corrective recovery bytes differ/);
          expect(sync()).toEqual(beforeArchiveDrift);
          expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(hostBeforeArchiveDrift);
        } finally {
          writeFileSync(archivePath, archiveBytes);
        }

        const issuedTester = await issue('test_task', 1);

        const retained = requireUnknownRecordArray(
          issuedTester.validation_receipt_statuses,
          'retained validation receipts',
        );

        expect(
          retained.map(({ validator_role, verdict, implementation_fingerprint }) => [
            validator_role,
            verdict,
            implementation_fingerprint,
          ]),
        ).toEqual([
          ['correctness-validator', 'pass', fingerprint],
          ['requirements-validator', 'pass', fingerprint],
        ]);
        expect(readFileSync(sourcePath)).toEqual(sourceBytes);
        const hostBeforeExpiry = fixtureHost.readHostStateSnapshot(identity);
        assertCompleteHostSnapshot(hostBeforeExpiry);
        const lease = hostBeforeExpiry.work.lease;
        const ticket = hostBeforeExpiry.ledger.tickets.find(({ ticket_id }) => ticket_id === lease?.ticket_id);

        if (!lease || !ticket?.expires_at) throw new Error('Readonly tester has no execution lease');

        const recover = () =>
          runFixture([
            ...args,
            '--recover-expired-lease',
            'true',
            '--rebind-current-bundle',
            'true',
            '--native-session-handle',
            input.nativeSessionHandle,
            '--lease-generation',
            String(lease.generation),
            '--expected-revision',
            String(journal.version.revision),
            '--expected-digest',
            journal.version.digest,
          ]);

        setSystemTime(new Date(Date.parse(ticket.expires_at) + 1));

        try {
          await expectRejection(recover(), 'expired read-only correction requires a complete passing focused wave');
          expect(sync()).toEqual(journal);
          expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(hostBeforeExpiry);
          await report(
            requireArrayItem(journal.state.items, 0, 'second readonly tester'),
            testerVerdict('pass'),
            'reported_complete',
            runFixture,
          );
          journal = sync();
          expect(journal.resume_status).toBe('ready_to_resume');
          const accepted = journal;
          await recover();
          const recovered = sync();
          expect(recovered.state).toEqual(accepted.state);
          expect(recovered.version).toEqual({
            revision: accepted.version.revision + 1,
            digest: accepted.version.digest,
          });
          await runFixture(args);
        } finally {
          setSystemTime();
        }

        expect(sync().state.step_id).toBeNull();
        expect(requireHostWork(fixtureHost.readHostStateSnapshot(identity)).execution.assignment_attempts).toEqual(
          acceptedWriter,
        );

        const witness = await createStagedRuntimeWitness({
          repositoryRoot: f.root,
          payloadManifestSha256: canonicalJsonDigest('readonly correction completion'),
          workId: id,
          attempt: 1,
          lifecycleRisk: input.risk,
          selection: input.selection,
        });

        expect(witness.mastra_status).toBe('success');
        expect(witness.run_id).toBe(secondExecution.engine_run_id);
        expect(witness.ledger_state).toEqual(sync().state);

        const final = prepareFinalAssurance({
          root: f.root,
          config,
          store: fixtureHost,
          identity,
          journal: sync(),
          preparationPath,
        });

        expect(final.state.packet.implementation_fingerprint).toBe(fingerprint);
        const reviewed = requireHostWork(fixtureHost.readHostStateSnapshot(identity));
        expect(reviewed.execution.assignment_attempts).toEqual(acceptedWriter);
        expect(
          reviewed.lifecycle.references.filter(
            ({ kind, disposition }) => kind === 'validation_receipt' && disposition === 'current',
          ),
        ).toHaveLength(2);
        expect(
          reviewed.lifecycle.references.filter(
            ({ kind, disposition }) => kind === 'test_receipt' && disposition === 'current',
          ),
        ).toHaveLength(1);

        return;
      }

      if (scenario === 'runtime-rebind') {
        prepareLifecycleForCorrection({
          root: f.root,
          config,
          store: fixtureHost,
          identity,
          journal: requireSessionJournal(ledger.resume(id, 1)),
          preparationPath,
        });
        let current = fixtureHost.readHostStateSnapshot(identity);
        assertCompleteHostSnapshot(current);
        const negative = original.items.find((item) => item.observation?.status === 'reported_failed');

        if (!negative) throw new Error('original corrective Journal has no failed terminal observation');
        const principal = 'synthetic-forward-rebind-verifier';

        const verifier: RuntimeCodeRebindVerifier = {
          principal,
          verify: (request: RuntimeCodeRebindRequest) => {
            const authorization: RuntimeCodeRebindAuthorization = {
              schema: 'VidaRuntimeCodeRebindAuthorization/v1',
              request_digest: canonicalJsonDigest(request),
              principal,
              forward_operation_id: request.forwardOperationId,
              parent_manifest_digest: request.parentManifestDigest,
              successor_manifest_digest: request.successorManifestDigest,
            };

            if (request.focusedFailureCorrection)
              Object.assign(authorization, {
                owner_correction_pointer: request.focusedFailureCorrection.ownerCorrectionPointer,
              });

            return authorization;
          },
        };

        const reboundStore = new HostStateStore(
          f.database,
          f.store.workspaceId,
          undefined,
          undefined,
          undefined,
          undefined,
          f.root,
          verifier,
        );

        const request: RuntimeCodeRebindRequest = {
          identity,
          attempt: 1,
          actionId: negative.request.action_id,
          issueId: requireIssueId(negative),
          nativeSessionHandle: 'session',
          expectedWork: current.workVersion,
          expectedLedger: current.ledgerVersion,
          expectedJournal: requireSessionJournal(ledger.resume(id, 1)).version,
          expectedMaintenanceGeneration: current.maintenanceGeneration,
          oldRuntimeCodeDigest: current.work.binding.runtime_code_digest,
          newRuntimeCodeDigest: canonicalJsonDigest('synthetic-fixture-successor-package'),
          forwardOperationId: 'synthetic-forward-operation',
          parentManifestDigest: canonicalJsonDigest('synthetic-parent-manifest'),
          successorManifestDigest: canonicalJsonDigest('synthetic-successor-manifest'),
          focusedFailureCorrection: {
            ownerCorrectionPointer: 'synthetic-owner:correct-known-terminal-failures',
          },
        };

        const oldAttempts = structuredClone(current.work.execution.assignment_attempts),
          oldJournal = structuredClone(requireSessionJournal(ledger.resume(id, 1))),
          priorImplementation = current.work.lifecycle.references.find(
            (reference) => reference.kind === 'implementation_result' && reference.disposition === 'current',
          );

        expect(priorImplementation).toBeDefined();
        f.database.exec(
          'CREATE TABLE agent_host_runtime_code_rebind (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, action_id TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id,work_id,attempt,action_id))',
        );
        f.database.exec(
          "CREATE TRIGGER reject_synthetic_rebind BEFORE INSERT ON agent_host_runtime_code_rebind BEGIN SELECT RAISE(ABORT,'synthetic receipt rollback'); END",
        );
        await Promise.resolve(
          expect(reboundStore.rebindRuntimeCode(request)).rejects.toThrow('synthetic receipt rollback'),
        );
        expect(reboundStore.readHostStateSnapshot(identity)).toEqual(current);
        expect(
          f.database
            .query<{ payload: string; digest: string }, [string]>(
              'SELECT payload,digest FROM agent_host_runtime_code_rebind WHERE work_id=?',
            )
            .get(id),
        ).toBeNull();
        f.database.exec('DROP TRIGGER reject_synthetic_rebind');
        const rebound = await reboundStore.rebindRuntimeCode(request);
        const reboundWork = requireHostWork(rebound);
        expect(reboundWork.binding.runtime_code_digest).toBe(request.newRuntimeCodeDigest);
        expect(reboundWork.execution.assignment_attempts).toEqual(oldAttempts);
        expect(reboundWork.lifecycle.phase).toBe('VERIFY');
        expect(reboundWork.lifecycle.seal).toEqual(current.work.lifecycle.seal);
        expect(reboundWork.lifecycle.assurance).toEqual(current.work.lifecycle.assurance);
        expect(
          reboundWork.lifecycle.references.find((reference) => reference.kind === 'execution_approval')?.disposition,
        ).toBe('current');

        if (!priorImplementation) throw new Error('current Work has no implementation evidence reference');
        expect(
          reboundWork.lifecycle.references.find(
            (reference) =>
              reference.kind === 'implementation_result' && reference.record_id === priorImplementation.record_id,
          )?.disposition,
        ).toBe('current');
        expect(requireSessionJournal(ledger.resume(id, 1))).toEqual(oldJournal);
        expect(reboundStore.readWorkSessionJournal(identity)).toEqual({
          attempt: 1,
          version: oldJournal.version,
          state: oldJournal.state,
        });

        const restarted = new HostStateStore(
          f.database,
          f.store.workspaceId,
          undefined,
          undefined,
          undefined,
          undefined,
          f.root,
          verifier,
        );

        const databasePath = path.join(f.root, config.control.work_root, 'session-handoff.v1.sqlite');
        expect(requireHostWork(restarted.readHostStateSnapshot(identity)).execution.assignment_attempts).toEqual(
          oldAttempts,
        );
        expect(
          requireInspectedWork(
            inspectHostWorkspaceDatabase(
              f.root,
              path.relative(f.root, databasePath).replaceAll('\\', '/'),
              f.store.workspaceId,
            ),
            id,
          ).execution.assignment_attempts,
        ).toEqual(oldAttempts);

        const row = f.database
          .query<{ payload: string; digest: string }, [string]>(
            'SELECT payload,digest FROM agent_host_runtime_code_rebind WHERE work_id=?',
          )
          .get(id);

        if (!row) throw new Error('runtime-code rebind receipt is missing');
        const receipt = parseJsonRecord(row.payload);
        const bindingHistory = requireRecordField(receipt, 'binding_history');

        const originalWork = parseWorkStateJson(JSON.stringify(requireRecordField(bindingHistory, 'original_work')));

        expect(originalWork.binding).toEqual(requireHostWork(current).binding);
        expect(bindingHistory.terminal_attempt_ids).toEqual(oldAttempts.map((attempt) => attempt.attempt_id));

        const successorRow = f.database
          .query<{ revision: number; payload: string; digest: string }, [string, string]>(
            "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
          )
          .get(f.store.workspaceId, id);

        if (!successorRow) throw new Error('runtime-code successor Work is missing');
        f.database
          .query(
            "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
          )
          .run(
            current.work.revision,
            canonicalJson(current.work),
            canonicalJsonDigest(current.work),
            f.store.workspaceId,
            id,
          );
        expect(() => restarted.readHostStateSnapshot(identity)).toThrow('runtime binding history authority differs');
        expect(() =>
          inspectHostWorkspaceDatabase(
            f.root,
            path.relative(f.root, databasePath).replaceAll('\\', '/'),
            f.store.workspaceId,
          ),
        ).toThrow('runtime binding history authority differs');
        f.database
          .query(
            "UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
          )
          .run(successorRow.revision, successorRow.payload, successorRow.digest, f.store.workspaceId, id);
        expect(requireHostWork(restarted.readHostStateSnapshot(identity)).binding.runtime_code_digest).toBe(
          request.newRuntimeCodeDigest,
        );
        expect(
          requireInspectedWork(
            inspectHostWorkspaceDatabase(
              f.root,
              path.relative(f.root, databasePath).replaceAll('\\', '/'),
              f.store.workspaceId,
            ),
            id,
          ).binding.runtime_code_digest,
        ).toBe(request.newRuntimeCodeDigest);
        const bad = structuredClone(receipt);
        requireRecordField(bad, 'binding_history').terminal_attempt_ids = ['foreign-terminal-attempt'];
        f.database
          .query('UPDATE agent_host_runtime_code_rebind SET payload=?,digest=? WHERE work_id=?')
          .run(canonicalJson(bad), canonicalJsonDigest(bad), id);
        expect(() => restarted.readHostStateSnapshot(identity)).toThrow('unknown or unlisted');
        f.database
          .query('UPDATE agent_host_runtime_code_rebind SET payload=?,digest=? WHERE work_id=?')
          .run(row.payload, row.digest, id);
        expect(requireHostWork(restarted.readHostStateSnapshot(identity)).binding.runtime_code_digest).toBe(
          request.newRuntimeCodeDigest,
        );

        return;
      }

      markPhase('correction_prepare_and_inspect');
      // TEST-only accepted reports reached Host through the real configured session APIs above.
      // Prepare once, then observe the public Host authorization API in this same SQLite isolate.

      const beforeAuthorization = prepareLifecycleForCorrection({
          root: f.root,
          config,
          store: fixtureHost,
          identity,
          journal: requireSessionJournal(ledger.resume(id, 1)),
          preparationPath,
        }),
        currentJournal = requireSessionJournal(ledger.resume(id, 1));

      assertCompleteHostSnapshot(beforeAuthorization);
      expect(beforeAuthorization.work.lifecycle.phase).toBe('VERIFY');
      expect(beforeAuthorization.work.lease).not.toBeNull();

      const authorizeArgs = [
        ...args,
        '--correct',
        planPath,
        '--expected-revision',
        String(originalVersion.revision),
        '--expected-digest',
        originalVersion.digest,
      ];

      if (writesTests) {
        const approvedPlan = readFileSync(planPath);
        const outsideScope = parseJsonRecord(approvedPlan.toString('utf8'));
        outsideScope.implementation_paths = ['unadmitted.test.ts'];
        writeFileSync(planPath, JSON.stringify(outsideScope));

        try {
          await expectRejection(
            runFixture(authorizeArgs),
            'corrective implementation paths exceed admitted Source scope',
          );
          expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(beforeAuthorization);
          expect(sync()).toEqual(currentJournal);
        } finally {
          writeFileSync(planPath, approvedPlan);
        }
      }

      const cachedExecution = scopedWriter
        ? requireCorrectiveExecution((await publicRun(authorizeArgs)).corrective_execution)
        : (() => {
            const observed = observeMetadataReads(f.database, () =>
              fixtureHost.authorizeCorrectiveExecution({
                identity,
                attempt: 1,
                expectedWork: beforeAuthorization.workVersion,
                expectedLedger: beforeAuthorization.ledgerVersion,
                expectedJournal: currentJournal.version,
                stageIds: correctiveStageIds,
                userInstructionRef: 'fixture:actual-correction-owner',
                config,
              }),
            );

            expect(observed.error).toBeUndefined();
            expectCorrectiveAuthorizationMetadata(observed.reads);

            return requireCorrectiveExecution(observed.result);
          })();

      if (scenario === 'validate') {
        const inspectionExecution = cachedExecution,
          inspectionInput = {
            repositoryRoot: f.root,
            config,
            projectIds: identity.project_ids,
            integrationsDigest: identity.integrations_digest,
            workId: id,
            attempt: 1,
          },
          authorizedJournal = requireSessionJournal(ledger.resume(id, 1)),
          inspectionRows = () => ({
            host: f.database
              .query(
                "SELECT workspace_id,kind,id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind IN ('work','ledger') ORDER BY kind,id",
              )
              .all(f.store.workspaceId),
            journal: f.database
              .query<
                {
                  workspace_id: string;
                  work_id: string;
                  attempt: number;
                  revision: number;
                  payload: string;
                  digest: string;
                },
                [string, string, number]
              >(
                'SELECT workspace_id,work_id,attempt,revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
              )
              .all(f.store.workspaceId, id, 1),
          }),
          originalInspectionRows = inspectionRows(),
          originalInspectionState = authorizedJournal.state,
          originalJournalRow = originalInspectionRows.journal[0];

        if (!originalJournalRow) throw new Error('original corrective inspection journal row is missing');

        const saveInspectionState = (state: typeof originalInspectionState) =>
            f.database
              .query(
                'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=?',
              )
              .run(JSON.stringify(state), canonicalJsonDigest(state), f.store.workspaceId, id, 1),
          restoreInspectionState = () =>
            f.database
              .query(
                'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=?',
              )
              .run(originalJournalRow.payload, originalJournalRow.digest, f.store.workspaceId, id, 1),
          denyInspectionVariant = (state: typeof originalInspectionState, message: string) => {
            try {
              saveInspectionState(state);
              const retainedRows = inspectionRows();
              expect(() => inspectLocalSession(inspectionInput)).toThrow(message);
              expect(inspectionRows()).toEqual(retainedRows);
            } finally {
              restoreInspectionState();
            }

            expect(inspectionRows()).toEqual(originalInspectionRows);
          };

        expect(inspectLocalSession(inspectionInput)).toMatchObject({
          status: 'inspected',
          work_id: id,
          attempt: 1,
        });
        expect(inspectionRows()).toEqual(originalInspectionRows);
        denyInspectionVariant(
          { ...originalInspectionState, corrective_execution: null },
          'work and journal run differ',
        );
        denyInspectionVariant(
          {
            ...originalInspectionState,
            corrective_execution: { ...inspectionExecution, engine_run_id: randomUUID() },
          },
          'corrective session binding differs',
        );
        denyInspectionVariant(
          {
            ...originalInspectionState,
            corrective_execution: { ...inspectionExecution, base_run_id: 'foreign-base-run' },
          },
          'corrective session binding differs',
        );
        denyInspectionVariant(
          {
            ...originalInspectionState,
            corrective_execution: {
              ...inspectionExecution,
              correction_generation: inspectionExecution.correction_generation + 1,
            },
          },
          'corrective session binding differs',
        );
        denyInspectionVariant({ ...originalInspectionState, attempt: 2 }, 'journal identity is invalid');
        denyInspectionVariant(
          {
            ...originalInspectionState,
            corrective_execution: {
              ...inspectionExecution,
              authorization: {
                ...inspectionExecution.authorization,
                path: inspectionExecution.authorization.path + '.foreign',
              },
            },
          },
          'consumed Host correction authority missing',
        );

        const inspectionAuthorityPath = path.join(f.root, inspectionExecution.authorization.path),
          inspectionAuthorityBytes = readFileSync(inspectionAuthorityPath);

        try {
          writeFileSync(inspectionAuthorityPath, Buffer.concat([inspectionAuthorityBytes, Buffer.from(' ')]));
          const retainedRows = inspectionRows();
          expect(() => inspectLocalSession(inspectionInput)).toThrow('corrective authority bytes differ');
          expect(inspectionRows()).toEqual(retainedRows);
        } finally {
          writeFileSync(inspectionAuthorityPath, inspectionAuthorityBytes);
        }

        expect(inspectionRows()).toEqual(originalInspectionRows);
      }

      // The CLI retry is a read-only retrieval: run.mjs calls retrieveCorrectiveAuthorization
      // first and returns that existing authorization before any preparation or write.
      markPhase('public_authorize_deny_resume');
      const authorized = await runAuthorizeRetrieval(authorizeArgs);
      const authorizedExecution = requireCorrectiveExecution(authorized.corrective_execution);
      expect(authorizedExecution).toEqual(cachedExecution);
      expect(requireHostWork(f.store.readHostStateSnapshot(identity)).lifecycle.assurance.correction_count).toBe(1);
      const originalPlan = readFileSync(planPath);
      const changedPlan = parseJsonRecord(originalPlan.toString('utf8'));
      changedPlan.user_instruction_ref = 'fixture:changed-owner';
      writeFileSync(planPath, JSON.stringify(changedPlan));
      // Where the blocked-plan spawn is absorbed in-process (validate), the rejection asserts the
      // precise rejection reason the in-process run() throws (design §7.5 rejection-reason mapping);
      // retained real children keep asserting the public blocked envelope status.
      await expectRejection(
        runBlockedPlan([
          ...args,
          '--correct',
          planPath,
          '--expected-revision',
          String(originalVersion.revision),
          '--expected-digest',
          originalVersion.digest,
        ]),
        scenario === 'validate' || scenario === 'success' ? 'corrective authorization instruction differs' : 'blocked',
      );
      writeFileSync(planPath, originalPlan);

      if (writesTests) {
        const current = fixtureHost.readHostStateSnapshot(identity);
        const frontier = sync();
        const changedScope = parseJsonRecord(originalPlan.toString('utf8'));
        changedScope.implementation_paths = implementationPaths;
        writeFileSync(planPath, JSON.stringify(changedScope));

        try {
          await expectRejection(runFixture(authorizeArgs), 'corrective authorization implementation paths differ');
          expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(current);
          expect(sync()).toEqual(frontier);
        } finally {
          writeFileSync(planPath, originalPlan);
        }
      }

      expect(authorized.status).toBe('correction_authorized');
      const baseRunId = authorizedExecution.base_run_id;

      if (baseRunId === null) throw new Error('corrective execution omitted its base run id');
      const originalRunId = requireWorkRunId(work);
      expect(baseRunId).toBe(originalRunId);
      expect(authorizedExecution.engine_run_id).not.toBe(originalRunId);
      expect(
        f.store
          .readHostStateSnapshot(identity)
          .work?.lifecycle.references.find((ref) => ref.kind === 'correction_authorization')?.disposition,
      ).toBe('retired');
      const resumed = await runFixture(args);
      const resumedRunId = resumed.mastra_run_id;

      if (!isStringValue(resumedRunId)) throw new Error('corrective resume omitted Mastra run id');
      expect(resumedRunId).toBe(authorizedExecution.engine_run_id);
      const resumedActions = requireUnknownRecordArray(resumed.next_actions, 'corrective resume next actions');
      expect(resumedActions.map((action) => requireRecordField(action, 'request').stage_id)).toEqual(['develop_task']);

      if (scenario === 'success') {
        const current = requireSessionJournal(ledger.resume(id, 1));
        const currentRunId = current.state.run_id;

        if (!currentRunId) throw new Error('suspended correction Journal has no workflow run id');
        const engine = new Database(path.join(f.root, config.control.work_root, 'mastra-workflows.v1.sqlite'));

        const originalSnapshot = engine
          .query<{ snapshot: string; parsed: string }, [string]>(
            'SELECT snapshot,json(snapshot) AS parsed FROM mastra_workflow_snapshot WHERE run_id=?',
          )
          .get(currentRunId);

        if (!originalSnapshot) throw new Error('suspended engine snapshot is missing');

        try {
          const substituted = parseJsonRecord(originalSnapshot.parsed);
          const snapshotContext = requireRecordField(substituted, 'context');
          const stepId = current.state.step_id;

          if (stepId === null) throw new Error('suspended engine snapshot has no current step');
          const step = requireRecordField(snapshotContext, stepId);
          const suspendPayload = requireRecordField(step, 'suspendPayload');
          const requests = suspendPayload.requests;

          if (!Array.isArray(requests) || !isPlainRecord(requests[0]))
            throw new Error('suspended engine snapshot has no corrective request');
          const correctiveExecution = requests[0].corrective_execution;

          if (!isPlainRecord(correctiveExecution))
            throw new Error('suspended engine snapshot has no corrective execution');
          correctiveExecution.stage_ids = ['test_task'];
          engine
            .query('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?')
            .run(JSON.stringify(substituted), currentRunId);
          expect(() =>
            readSessionEngineSnapshot({
              repositoryRoot: f.root,
              config,
              selection: input.selection,
              context,
              workflowId: 'task_execution',
              runId: currentRunId,
              correctiveExecution: requireCorrectiveExecution(current.state.corrective_execution),
            }),
          ).toThrow(/frontier requests/);
          expect(requireSessionJournal(ledger.resume(id, 1))).toEqual(current);
        } finally {
          engine
            .query('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
            .run(originalSnapshot.snapshot, currentRunId);
          engine.close();
        }
      }

      markPhase('public_issue_wave');

      const issued = await runFixture([
        ...args,
        '--issue-wave',
        'true',
        '--expected-revision',
        String(requireStateVersionValue(resumed.state_version).revision),
        '--expected-digest',
        requireStateVersionValue(resumed.state_version).digest,
      ]);

      markPhase('post_issue_recovery');

      const correctiveActions = requireUnknownRecordArray(issued.issued_actions, 'corrective issue-wave actions'),
        correctiveAction = correctiveActions[0];

      if (!correctiveAction || !isStringValue(correctiveAction.host_attempt_id))
        throw new Error('corrective issue-wave action is missing its Host attempt id');
      const issuedRequest = requireRecordField(correctiveAction, 'request');
      expect(correctiveActions).toHaveLength(1);
      expect(requireCorrectiveExecution(issuedRequest.corrective_execution)).toEqual(authorizedExecution);
      const assigned = f.store.readHostStateSnapshot(identity);
      assertCompleteHostSnapshot(assigned);
      const currentAttempts = assigned.work.execution.assignment_attempts;

      if (scopedWriter) {
        const writerTicket = requireTicket(assigned.ledger, requireWorkLease(assigned.work).ticket_id);
        expect(writerTicket.active_resources).toEqual(['execution:' + id, 'file:' + sourceRelative]);
        expect(writerTicket.exclusive_resources).toEqual(writerTicket.active_resources);
        expect(assigned.work.binding.implementation_paths).toEqual(implementationPaths);
        expect(assigned.work.lifecycle.scope.allowed_paths).toEqual(allowedPaths);

        if (writesTests) {
          const authorityPath = path.join(f.root, authorizedExecution.authorization.path);
          const originalAuthority = readFileSync(authorityPath);

          try {
            appendFileSync(authorityPath, ' ');
            expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(assigned);
            expect(fixtureHost.readWorkspaceSnapshot().work[0]?.work).toEqual(assigned.work);
            expect(() => fixtureHost.assertCorrectiveExecution(identity, 1, authorizedExecution)).toThrow(
              'corrective authority bytes differ',
            );
          } finally {
            writeFileSync(authorityPath, originalAuthority);
          }
        }

        const packet = buildAdmittedDevelopmentPacket({
          repositoryRoot: f.root,
          config,
          host: assigned,
          sourceStore: fixtureHost,
          ledger: sync(),
          workItem: workflowWorkItemSchema.parse(input.workItem),
          selection: input.selection,
          configuredContext: null,
        });

        expect(packet.in_scope).toEqual([sourceRelative]);
        expect(packet.owned_paths).toEqual([sourceRelative]);

        if (fixesProduct) writeFileSync(productPath, productSource);
        else appendFileSync(sourcePath, oddTest);
      }

      const boundHost = new HostStateStore(
        f.database,
        f.store.workspaceId,
        undefined,
        undefined,
        undefined,
        undefined,
        f.root,
      );

      expect(() => boundHost.assertCorrectiveExecutionForWork(id, 2, authorizedExecution)).toThrow(
        'corrective authority contract differs',
      );
      expect(currentAttempts).toHaveLength(2);
      const correctiveAttempt = requireArrayItem(currentAttempts, 1, 'corrective Host assignment attempt');
      expect(correctiveAttempt.correction_generation).toBe(1);
      expect(correctiveAttempt.previous_attempt_id).toBe(claimed.attempt.attempt_id);
      expect(
        requireArrayItem(
          requireHostWork(f.store.readHostStateSnapshot(identity)).execution.assignment_attempts,
          0,
          'original Host assignment attempt',
        ).attempt_id,
      ).toBe(claimed.attempt.attempt_id);

      const recoveryRecord = parseJsonRecord(
          f.database
            .query<{ payload: string }, [string]>('SELECT payload FROM agent_host_corrective_recovery WHERE work_id=?')
            .get(id)?.payload ?? '',
        ),
        originalJournalRecord = requireRecordField(recoveryRecord, 'original_journal');

      expect(parseMastraSessionLedgerState(originalJournalRecord.state)).toEqual(original);

      if (failureStage === 'validate' || fixesProduct) {
        journal = requireSessionJournal(ledger.resume(id, 1));
        const correctionWriter = journal.state.items[0];

        if (!correctionWriter) throw new Error('corrective writer Journal item is missing');

        const corrected = {
          ...observed(correctionWriter, 'Observed corrective writer terminal'),
          host_attempt_id: correctiveAction.host_attempt_id,
          changed_paths: scopedWriter ? [sourceRelative] : [],
        };

        const correctionReport = path.join(f.root, '.agent/work/' + id + '/correction-writer-report.json');

        const reportArgs = [
          ...args,
          '--report',
          correctionReport,
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ];

        if (writesTests) {
          const beforeRejectedReport = fixtureHost.readHostStateSnapshot(identity);

          try {
            appendFileSync(productPath, '\n// Fixture drift outside the issued grant.\n');
            writeFileSync(correctionReport, JSON.stringify(corrected));
            await expectRejection(runFixture(reportArgs), 'Observed native source changes differ from scoped files.');
            writeFileSync(correctionReport, JSON.stringify({ ...corrected, changed_paths: implementationPaths }));
            await expectRejection(
              runFixture(reportArgs),
              'Observed native source changes exceed the issued writer scope.',
            );
            expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(beforeRejectedReport);
            expect(sync()).toEqual(journal);
          } finally {
            writeFileSync(productPath, defectiveProduct);
          }
        }

        writeFileSync(correctionReport, JSON.stringify(corrected));
        await runFixture(reportArgs);
        journal = requireSessionJournal(ledger.resume(id, 1));
        expect(journal.state.items.map((item) => item.request.stage_id)).toEqual([
          'validate_focused',
          'validate_focused',
        ]);
        await runFixture([
          ...args,
          '--issue-wave',
          'true',
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ]);
        journal = requireSessionJournal(ledger.resume(id, 1));

        const passingVerdict = JSON.stringify({
          schema: 'VidaValidatorVerdict/v1',
          verdict: 'pass',
          findings: [],
          evidence_refs: ['local://fixture/terminal'],
        });

        if (scenario === 'success') {
          const firstWave = journal.state.items;
          const firstStep = journal.state.step_id;

          for (const item of firstWave) {
            await report(item, passingVerdict, 'reported_complete', runFixture);
            journal = requireSessionJournal(ledger.resume(id, 1));
          }

          const completedWave = journal.state.completed.find(({ step_id }) => step_id === firstStep);
          expect(
            completedWave?.items.map(({ request, host_reservation, observation }) => ({
              action: request.action_id,
              reserved: host_reservation !== undefined,
              status: observation?.status,
            })),
          ).toEqual(
            firstWave.map(({ request }) => ({
              action: request.action_id,
              reserved: false,
              status: 'reported_complete',
            })),
          );
          expect(journal.state.items.map(({ request }) => request.stage_id)).toEqual([followupValidationStage]);
          await runFixture([
            ...args,
            '--issue-wave',
            'true',
            '--expected-revision',
            String(journal.version.revision),
            '--expected-digest',
            journal.version.digest,
          ]);
          journal = requireSessionJournal(ledger.resume(id, 1));
        }

        const validationItems = [...journal.state.items];
        const hostBeforeExpiry = scenario === 'success' ? fixtureHost.readHostStateSnapshot(identity) : null;

        const activeTicket = hostBeforeExpiry?.ledger?.tickets.find(
          (ticket) => ticket.ticket_id === hostBeforeExpiry.work?.lease?.ticket_id,
        );

        const recoveryArgs = () => [
          ...args,
          '--recover-expired-lease',
          'true',
          '--rebind-current-bundle',
          'true',
          '--native-session-handle',
          input.nativeSessionHandle,
          '--lease-generation',
          String(activeTicket?.generation),
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ];

        try {
          for (const [index, item] of validationItems.entries()) {
            if (scenario === 'success' && index === validationItems.length - 1) {
              if (!activeTicket?.expires_at) throw new Error('corrective fixture execution ticket missing');
              setSystemTime(new Date(Date.parse(activeTicket.expires_at) + 1));
              const beforeMissingReport = fixtureHost.readHostStateSnapshot(identity);
              await expectRejection(
                runFixture(recoveryArgs()),
                'expired corrective recovery requires a complete passing validation wave',
              );
              expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(beforeMissingReport);
              expect(ledger.resume(id, 1)).toEqual(journal);
            }

            await report(item, passingVerdict, 'reported_complete', runFixture);
            journal = requireSessionJournal(ledger.resume(id, 1));
          }

          if (scenario === 'success') {
            expect(journal.resume_status).toBe('ready_to_resume');
            const beforeRecovery = fixtureHost.readHostStateSnapshot(identity);
            const recover = recoveryArgs();
            const recoveryPath = path.join(f.root, '.agent/work/' + id + '/correction-1-recovery.json');
            const recoveryBytes = readFileSync(recoveryPath);

            try {
              writeFileSync(recoveryPath, Buffer.concat([recoveryBytes, Buffer.from('\n')]));
              await expectRejection(runFixture(recover), 'expired corrective recovery archive bytes differ');
              expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(beforeRecovery);
              expect(ledger.resume(id, 1)).toEqual(journal);
            } finally {
              writeFileSync(recoveryPath, recoveryBytes);
            }

            const acceptedSource = readFileSync(sourcePath);

            try {
              writeFileSync(sourcePath, Buffer.concat([acceptedSource, Buffer.from('\nUnexpected drift.\n')]));
              await expectRejection(runFixture(recover), 'Expired lease recovery declared source changed.');
              expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(beforeRecovery);
              expect(ledger.resume(id, 1)).toEqual(journal);
            } finally {
              writeFileSync(sourcePath, acceptedSource);
            }

            const runtimeAccess = runtimeConfig.runtimePackageAccess();
            const readVerified = runtimeAccess.readVerifiedCaptureBytes;

            if (!readVerified) throw new Error('fixture requires verified runtime reads');
            const successorSuffix = Buffer.from('\n// Fixture successor runtime bytes.\n');
            reboundPackage = spyOn(runtimeConfig, 'runtimePackageAccess').mockReturnValue({
              ...runtimeAccess,
              readVerifiedCaptureBytes(target, label, limit) {
                const bytes = readVerified.call(runtimeAccess, target, label, limit);

                return target === 'src/host-state.ts' ? Buffer.concat([bytes, successorSuffix]) : bytes;
              },
            });
            f.database.exec(
              'CREATE TABLE agent_host_runtime_code_rebind (workspace_id TEXT NOT NULL, work_id TEXT NOT NULL, attempt INTEGER NOT NULL, action_id TEXT NOT NULL, payload TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(workspace_id,work_id,attempt,action_id))',
            );
            f.database.exec(
              "CREATE TRIGGER reject_expired_lease_runtime_history BEFORE INSERT ON agent_host_runtime_code_rebind BEGIN SELECT RAISE(ABORT,'controlled expired lease history failure'); END",
            );

            try {
              await expectRejection(runFixture(recover), 'controlled expired lease history failure');
              expect(fixtureHost.readHostStateSnapshot(identity)).toEqual(beforeRecovery);
              expect(ledger.resume(id, 1)).toEqual(journal);
            } finally {
              f.database.exec('DROP TRIGGER reject_expired_lease_runtime_history');
            }

            await runFixture(recover);
            const renewed = requireSessionJournal(ledger.resume(id, 1));

            for (const [field, replacement, reason] of [
              ['$.work_version.revision', 0, 'expired lease runtime binding history identity differs'],
              [
                '$.new_runtime_code_digest',
                'invalid',
                'expired lease runtime binding history terminal custody differs',
              ],
            ] as const) {
              const changed = f.database
                .query<{ payload: string; original: string; digest: string }, [string, string | number, string]>(
                  'SELECT json_replace(payload, ?, ?) AS payload, payload AS original, digest FROM agent_host_runtime_code_rebind WHERE work_id=?',
                )
                .get(field, replacement, id);

              if (!changed) throw new Error('Missing expired lease history');
              const value: unknown = JSON.parse(changed.payload);

              const update = f.database.query(
                'UPDATE agent_host_runtime_code_rebind SET payload=?, digest=? WHERE work_id=? AND digest=?',
              );

              const digest = canonicalJsonDigest(value);

              try {
                expect(update.run(canonicalJson(value), digest, id, changed.digest).changes).toBe(1);
                expect(() => fixtureHost.readHostStateSnapshot(identity)).toThrow(reason);
              } finally {
                expect(update.run(changed.original, changed.digest, id, digest).changes).toBe(1);
              }
            }

            const afterRecovery = new HostStateStore(
              f.database,
              f.store.workspaceId,
              undefined,
              undefined,
              undefined,
              undefined,
              f.root,
            ).readHostStateSnapshot(identity);

            expect(afterRecovery.work?.lease?.ticket_id).not.toBe(activeTicket?.ticket_id);
            expect(
              afterRecovery.ledger?.tickets.find((ticket) => ticket.ticket_id === activeTicket?.ticket_id),
            ).toMatchObject({ status: 'read_only', active_resources: [] });
            expect(afterRecovery.work?.execution.assignment_attempts).toEqual(
              beforeRecovery.work?.execution.assignment_attempts,
            );
            expect(afterRecovery.work?.binding.runtime_code_digest).not.toBe(
              beforeRecovery.work?.binding.runtime_code_digest,
            );
            expect(renewed.version).toEqual({
              revision: journal.version.revision + 1,
              digest: journal.version.digest,
            });
            expect(renewed.state).toEqual(journal.state);
            await runFixture(args);
            journal = requireSessionJournal(ledger.resume(id, 1));
          }
        } finally {
          setSystemTime();
        }

        expect(journal.state.items.map((item) => item.request.stage_id)).toEqual(['test_task']);
        await runFixture([
          ...args,
          '--issue-wave',
          'true',
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ]);
        journal = requireSessionJournal(ledger.resume(id, 1));
        const testerItem = requireArrayItem(journal.state.items, 0, 'corrective tester Journal item');
        const testerPass = scenario === 'success' || fixesProduct;

        const reportParityTests = async (
          item: MastraSessionLedgerState['items'][number],
          evidenceRef: string,
          expectedFailures: number,
        ) => {
          expect(item.host_reservation).toBeUndefined();
          const result = runParityTests();
          expect(result.error).toBeUndefined();
          expect(result.status).toBe(expectedFailures ? 1 : 0);
          expect(result.stderr).toContain(`${2 - expectedFailures} pass`);
          expect(result.stderr).toContain(`${expectedFailures} fail`);
          writeFileSync(path.join(f.root, evidenceRef), result.stderr);
          await report(
            item,
            JSON.stringify({
              schema: 'VidaTesterVerdict/v1',
              status: expectedFailures ? 'fail' : 'pass',
              evidence_refs: [evidenceRef],
            }),
            expectedFailures ? 'reported_failed' : 'reported_complete',
            runFixture,
            evidenceRef,
          );
        };

        if (scopedWriter) {
          expect(readFileSync(productPath, 'utf8')).toBe(writesTests ? defectiveProduct : productSource);
          expect(readFileSync(testPath, 'utf8')).toBe(testSource);
          expect(journal.state.source_scope?.digest).not.toBe(original.source_scope?.digest);
          await reportParityTests(testerItem, '.tmp/corrective-fixture-tests.stderr', writesTests ? 1 : 0);
        } else {
          await report(
            testerItem,
            JSON.stringify({
              schema: 'VidaTesterVerdict/v1',
              status: testerPass ? 'pass' : 'fail',
              evidence_refs: ['local://fixture/terminal'],
            }),
            testerPass ? 'reported_complete' : 'reported_failed',
            runFixture,
          );
        }

        journal = requireSessionJournal(ledger.resume(id, 1));
        expect(journal.resume_status).toBe('blocked');

        if (testerPass) expect(journal.state.step_id).toBeNull();
        expect(journal.state.attempt).toBe(1);
        expect(journal.state.work_id).toBe(id);

        const completedWriter = journal.state.completed
          .flatMap((wave) => wave.items)
          .find((item) => item.request.stage_id === 'develop_task');

        if (!completedWriter?.observation) throw new Error('corrective writer completion is missing');
        expect(completedWriter.observation.host_attempt_id).toBe(correctiveAction.host_attempt_id);

        if (scopedWriter) {
          expect(completedWriter.observation.changed_paths).toEqual([sourceRelative]);
          const terminalHost = fixtureHost.readHostStateSnapshot(identity);
          assertCompleteHostSnapshot(terminalHost);
          expect(
            requireTicket(terminalHost.ledger, requireWorkLease(terminalHost.work).ticket_id).active_resources,
          ).toEqual(['execution:' + id]);

          if (writesTests) {
            const failedTester = journal.state.items[0]?.observation;
            expect(failedTester?.status).toBe('reported_failed');
            const firstFingerprint = journal.state.source_scope?.digest;
            const testBytes = readFileSync(testPath);
            const productPlan = path.join(f.root, '.agent/work/' + id + '/correction-product-plan.json');
            writeFileSync(
              productPlan,
              JSON.stringify({
                schema: 'CorrectiveExecutionPlan/v1',
                work_id: id,
                attempt: 1,
                stage_ids: correctiveStageIds,
                implementation_paths: [productRelative],
                user_instruction_ref: 'fixture:fix-observed-product-defect',
                preparation_path: preparationPath,
              }),
            );

            const transition = (operation: string[], execute = runFixture) =>
              execute([
                ...args,
                ...operation,
                '--expected-revision',
                String(journal.version.revision),
                '--expected-digest',
                journal.version.digest,
              ]);

            const second = await transition(['--correct', productPlan]);
            const nextExecution = requireCorrectiveExecution(second.corrective_execution);
            expect(nextExecution.correction_generation).toBe(2);
            expect(nextExecution.base_run_id).toBe(authorizedExecution.base_run_id);
            expect(nextExecution.engine_run_id).not.toBe(authorizedExecution.engine_run_id);
            await runFixture(args);

            const issue = async (execute = runFixture) => {
              const result = await transition(['--issue-wave', 'true'], execute);
              journal = sync();

              return result;
            };

            journal = sync();
            const next = await issue();
            const nextActions = requireUnknownRecordArray(next.issued_actions, 'product correction issue');
            expect(nextActions).toHaveLength(1);
            const nextAction = requireArrayItem(nextActions, 0, 'product correction writer');
            expect(requireRecordField(nextAction, 'request').stage_id).toBe('develop_task');
            const host = fixtureHost.readHostStateSnapshot(identity);
            assertCompleteHostSnapshot(host);
            const attempts = host.work.execution.assignment_attempts;
            expect(attempts.slice(0, 2)).toEqual([...terminalHost.work.execution.assignment_attempts]);
            expect(attempts).toHaveLength(3);
            const productWriter = requireArrayItem(attempts, 2, 'product writer Host attempt');
            expect(productWriter).toMatchObject({
              attempt_id: nextAction.host_attempt_id,
              previous_attempt_id: correctiveAction.host_attempt_id,
              correction_generation: 2,
            });
            const ticket = requireTicket(host.ledger, requireWorkLease(host.work).ticket_id);
            expect(ticket.active_resources).toEqual(['execution:' + id, 'file:' + productRelative]);
            expect(host.work.binding.implementation_paths).toEqual(implementationPaths);

            const packet = buildAdmittedDevelopmentPacket({
              repositoryRoot: f.root,
              config,
              host,
              sourceStore: fixtureHost,
              ledger: journal,
              workItem: workflowWorkItemSchema.parse(input.workItem),
              selection: input.selection,
              configuredContext: null,
            });

            expect(packet.owned_paths).toEqual([productRelative]);
            expect(packet.diagnostics[0]?.error_class).toBe('tester_failure');
            writeFileSync(productPath, productSource);
            const productReport = path.join(f.root, '.agent/work/' + id + '/correction-product-report.json');
            const nextWriter = requireArrayItem(journal.state.items, 0, 'product writer Journal item');
            writeFileSync(
              productReport,
              JSON.stringify({
                ...observed(nextWriter, 'Observed product correction after one failing test'),
                host_attempt_id: productWriter.attempt_id,
                changed_paths: [productRelative],
              }),
            );
            await transition(['--report', productReport]);
            journal = sync();
            await issue();
            expect(journal.state.items.map((item) => item.request.stage_id)).toEqual([
              'validate_focused',
              'validate_focused',
            ]);

            for (const item of journal.state.items) {
              await report(item, passingVerdict, 'reported_complete', runFixture);
              journal = sync();
            }

            await issue();
            expect(readFileSync(testPath)).toEqual(testBytes);
            expect(journal.state.source_scope?.digest).not.toBe(firstFingerprint);
            await reportParityTests(
              requireArrayItem(journal.state.items, 0, 'product correction tester'),
              '.tmp/corrective-product-tests.stderr',
              0,
            );
            journal = sync();
            expect(journal.state.step_id).toBeNull();
            const settled = fixtureHost.readHostStateSnapshot(identity);
            assertCompleteHostSnapshot(settled);
            expect(requireTicket(settled.ledger, requireWorkLease(settled.work).ticket_id).active_resources).toEqual([
              'execution:' + id,
            ]);
          }

          const source = journal.state.source_scope;

          if (!source) throw new Error('corrective verification omitted the full Source scope');
          expect(source.entries.map(({ path }) => path)).toEqual(allowedPaths);

          const final = prepareFinalAssurance({
            root: f.root,
            config,
            store: fixtureHost,
            identity,
            journal,
            preparationPath,
          });

          expect(final.state.packet.implementation_fingerprint).toBe(source.digest);
        }

        if (scenario === 'validate') {
          const failedTester = journal;
          const firstPrefix = path.join(f.root, '.agent/work/' + id + '/correction-1-');
          const firstFiles = ['authorization.json', 'feedback.json', 'recovery.json'];
          const firstBytes = firstFiles.map((file) => readFileSync(firstPrefix + file));

          const beforeSecond = prepareLifecycleForCorrection({
            root: f.root,
            config,
            store: fixtureHost,
            identity,
            journal,
            preparationPath,
          });

          assertCompleteHostSnapshot(beforeSecond);

          const route = {
            identity,
            attempt: 1,
            expectedWork: beforeSecond.workVersion,
            expectedLedger: beforeSecond.ledgerVersion,
            expectedJournal: failedTester.version,
            userInstructionRef: 'fixture:second-correction-owner',
            config,
          };

          const second = fixtureHost.authorizeCorrectiveExecution({ ...route, stageIds: correctiveStageIds });
          expect(second.correction_generation).toBe(2);
          expect(second.base_run_id).toBe(authorizedExecution.base_run_id);
          expect(second.engine_run_id).not.toBe(authorizedExecution.engine_run_id);
          const afterSecond = requireHostWork(fixtureHost.readHostStateSnapshot(identity));
          expect(afterSecond.execution.assignment_attempts).toEqual(beforeSecond.work.execution.assignment_attempts);
          expect(firstFiles.map((file) => readFileSync(firstPrefix + file))).toEqual(firstBytes);

          const retained = parseJsonRecord(
            readFileSync(path.join(f.root, '.agent/work/' + id + '/correction-2-recovery.json'), 'utf8'),
          );

          expect(retained.original_journal).toEqual({
            state: failedTester.state,
            version: failedTester.version,
          });
          const next = await runFixture(args);
          expect(
            requireUnknownRecordArray(next.next_actions, 'second correction next actions').map(
              (item) => requireRecordField(item, 'request').stage_id,
            ),
          ).toEqual(['develop_task']);
          const failedObservation = requireArrayItem(failedTester.state.items, 0, 'failed tester').observation;

          if (!failedObservation) throw new Error('Second correction has no retained tester failure');
          const secondJournal = requireSessionJournal(ledger.resume(id, 1));

          const packet = () =>
            buildAdmittedDevelopmentPacket({
              repositoryRoot: f.root,
              config,
              host: fixtureHost.readHostStateSnapshot(identity),
              sourceStore: fixtureHost,
              ledger: secondJournal,
              workItem: workflowWorkItemSchema.parse(input.workItem),
              selection: input.selection,
              configuredContext: null,
            });

          const evidenceRef =
            'artifact://session-observation/' +
            [failedTester.state.run_id, failedObservation.action_id, failedObservation.output_digest].join('/');

          expect(packet().diagnostics).toEqual([
            {
              error_class: 'tester_failure',
              log_ref: evidenceRef,
              message: 'Prior tester reported failure; inspect its bound observation evidence.',
            },
          ]);
          const archivePath = path.join(f.root, '.agent/work/' + id + '/correction-2-recovery.json');
          const archiveBytes = readFileSync(archivePath);

          try {
            writeFileSync(archivePath, Buffer.concat([archiveBytes, Buffer.from('\n')]));
            expect(packet).toThrow('corrective recovery bytes differ');
          } finally {
            writeFileSync(archivePath, archiveBytes);
          }

          expect(readFileSync(archivePath)).toEqual(archiveBytes);
          expect(ledger.resume(id, 1)).toEqual(secondJournal);
        }

        if (scenario === 'success') {
          const binding = {
            repositoryRoot: f.root,
            config,
            selection: input.selection,
            context,
            workflowId: 'task_execution',
            runId: authorizedExecution.engine_run_id,
          };

          expect(() => readSessionEngineSnapshot(binding)).toThrow(/execution prefix/);
          const before = requireSessionJournal(ledger.resume(id, 1));

          const completedEngineSnapshot = readSessionEngineSnapshot({
            ...binding,
            correctiveExecution: authorizedExecution,
          });

          if (!completedEngineSnapshot) throw new Error('completed corrective engine snapshot is missing');
          expect(completedEngineSnapshot.status).toBe('success');

          const witness = await createStagedRuntimeWitness({
            repositoryRoot: f.root,
            payloadManifestSha256: canonicalJsonDigest({ fixture: 'corrective completion' }),
            workId: id,
            attempt: 1,
            lifecycleRisk: input.risk,
            selection: input.selection,
          });

          expect(witness.mastra_status).toBe('success');
          expect(witness.run_id).toBe(authorizedExecution.engine_run_id);
          expect(witness.ledger_state).toEqual(before.state);
          expect(requireSessionJournal(ledger.resume(id, 1))).toEqual(before);
        }
      }

      markPhase('terminal_assertions_cleanup');
    } catch (error) {
      failure = error;
      didFail = true;
    } finally {
      reboundPackage?.mockRestore();
      f.close({ retainRoot: retainFixtureRootOnUnknown });
      expect(existsSync(f.root)).toBe(retainFixtureRootOnUnknown);
    }
  } catch (cleanupFailure) {
    if (didFail)
      throw new AggregateError(
        [failure, cleanupFailure],
        'Public correction failed; owned fixture cleanup also failed',
        { cause: cleanupFailure },
      );
    throw cleanupFailure;
  }

  if (didFail) throw failure;
}
