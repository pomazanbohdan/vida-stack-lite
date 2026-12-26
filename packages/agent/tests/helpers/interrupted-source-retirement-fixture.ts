import {
  runPreparationFixtureInProcess,
  runTaskSynthesisPublicActions,
  runSourcePrewriterPublicActions,
} from './public-prewriter-fixture.ts';
import { run } from '../../bin/run.ts';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { bindRuntimeInitialization } from '../../src/runtime-initialization.ts';
import { acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import { openAdmittedSessionExecution } from '../../src/orchestration/admitted-session-execution.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { MastraSessionBridge } from '../../src/orchestration/mastra-session-bridge.ts';
import {
  prepareWorkflowExecution,
  reserveWorkflowAssignmentForSession,
  type WorkflowExecutionCapability,
  type WorkflowSessionReservation,
} from '../../src/runtime-kernel.ts';
import { requireValue } from './interrupted-source-retirement-records.ts';
import {
  type MastraSessionBridgeInstance,
  traceFixturePhases,
  beginFixturePhase,
  traceFixtureOperation,
  openAdmission,
} from './interrupted-source-retirement-admission.ts';

export async function prepareFixture({
  deadline,
  issueWriter = true,
  tracePhases = false,
  inProcessPreparation = false,
}: {
  deadline: number;
  issueWriter?: boolean;
  tracePhases?: boolean;
  inProcessPreparation?: boolean;
}) {
  function requireSetupTime(phase: string) {
    if (!Number.isFinite(deadline))
      throw new Error(`Interrupted Source fixture has an invalid case deadline before ${phase}`);

    if (!(performance.now() < deadline))
      throw new Error(`Interrupted Source fixture case deadline expired before ${phase}`);
  }

  requireSetupTime('fixture-files');
  const root = mkdtempSync(path.join(tmpdir(), 'vida-stopped-source-'));

  let ledgerHandle: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined,
    bridgeHandle: MastraSessionBridgeInstance | undefined;

  const extraBridges: MastraSessionBridgeInstance[] = [];

  let connectionsClosed = false,
    primaryBridgeClosed = false,
    ledgerClosed = false;

  const closedExtraBridges = new Set<MastraSessionBridgeInstance>();

  async function closeConnections() {
    if (connectionsClosed) return;
    const failures: unknown[] = [];

    for (const extra of extraBridges) {
      if (closedExtraBridges.has(extra)) continue;

      try {
        await extra.close();
        closedExtraBridges.add(extra);
      } catch (error) {
        failures.push(error);
      }
    }

    if (bridgeHandle !== undefined && !primaryBridgeClosed) {
      try {
        await bridgeHandle.close();
        primaryBridgeClosed = true;
      } catch (error) {
        failures.push(error);
      }
    }

    if (ledgerHandle !== undefined && !ledgerClosed) {
      try {
        ledgerHandle.close();
        ledgerClosed = true;
      } catch (error) {
        failures.push(error);
      }
    }

    if (failures.length > 0) {
      console.error(`Fixture connections failed to close; root retained: ${root}`);
      throw new AggregateError(failures, 'Interrupted Source fixture connection cleanup failed');
    }

    connectionsClosed = true;
  }

  async function close({
    removeRoot = false,
    deadline: cleanupDeadline = Number.NEGATIVE_INFINITY,
  } = {}): Promise<boolean> {
    await closeConnections();

    if (!removeRoot || !Number.isFinite(cleanupDeadline) || !(performance.now() < cleanupDeadline)) {
      console.warn(`Retained incomplete or expired interrupted Source fixture root: ${root}`);

      return false;
    }

    try {
      await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });

      return true;
    } catch (error) {
      console.error(`Fixture cleanup failed; root retained or uncertain: ${root}`, error);
      throw error;
    }
  }

  try {
    const { config, workspace, ledger, store, readJournal, selection, admission, publicFixture, laterWriter } =
      openAdmission(
        root,
        tracePhases,
        requireSetupTime,
        (opened) => {
          ledgerHandle = opened;
        },
        extraBridges,
      );

    const endAdmissionBridge = beginFixturePhase(tracePhases, 'admission-and-bridge-start');
    let original: ReturnType<typeof admission>, bridge: MastraSessionBridgeInstance;

    try {
      requireSetupTime('admission-and-bridge-start');
      original = admission();
      const { input: admittedInput } = original;
      requireSetupTime('bridge-open');

      const openBridge = () =>
        MastraSessionBridge.open({
          ledger,
          projectIds: [selection.project],
          repositoryRoot: root,
          config,
          selection,
          context: admittedInput.context,
          workflowId: 'task_execution',
          workspaceId: workspace,
        });

      bridge = await (tracePhases ? traceFixtureOperation(true, 'bridge-open', openBridge) : openBridge());
      bridgeHandle = bridge;
      requireSetupTime('bridge-start');

      if (tracePhases) await traceFixtureOperation(true, 'bridge-start', () => bridge.start(original.source));
      else await bridge.start(original.source);
    } finally {
      endAdmissionBridge();
    }

    const { input, identity, source } = original;
    const sync = () => readJournal('stopped', 1);
    requireSetupTime('runtime-initialization-binding');
    const endRuntimeBinding = beginFixturePhase(tracePhases, 'runtime-initialization-binding');

    try {
      await bindRuntimeInitialization(root, store);
    } finally {
      endRuntimeBinding();
    }

    const originalPublicFixture = publicFixture(original);
    requireSetupTime('task-synthesis-helper');
    const endSynthesis = beginFixturePhase(tracePhases, 'task-synthesis-helper');
    let journal: ReturnType<typeof readJournal>;

    try {
      journal = inProcessPreparation
        ? await runPreparationFixtureInProcess(
            originalPublicFixture,
            { ledger, bridge, source },
            tracePhases
              ? (label, operation) => traceFixtureOperation(true, `preparation-${label}`, operation)
              : undefined,
          )
        : await runTaskSynthesisPublicActions(originalPublicFixture);
    } finally {
      endSynthesis();
    }

    const readonlyObservation = requireValue(
      journal.state.completed[0]?.items[0]?.observation,
      'Completed readonly observation',
    );

    let reservation: WorkflowSessionReservation | undefined,
      executionCapability: WorkflowExecutionCapability | undefined;

    const issue = async () => {
      requireSetupTime('public-cli-writer-issue');
      const end = beginFixturePhase(tracePhases, 'public-cli-writer-issue');

      try {
        return await run([
          ...originalPublicFixture.args,
          '--issue-wave',
          'true',
          '--expected-revision',
          String(journal.version.revision),
          '--expected-digest',
          journal.version.digest,
        ]);
      } finally {
        end();
      }
    };

    if (!inProcessPreparation) {
      requireSetupTime('source-prewriter-helper');
      const endPrewriter = beginFixturePhase(tracePhases, 'source-prewriter-helper');

      try {
        journal = await runSourcePrewriterPublicActions(originalPublicFixture);
      } finally {
        endPrewriter();
      }
    }

    if (issueWriter) {
      requireSetupTime('writer-issue-and-execution-open');
      const endWriterIssue = beginFixturePhase(tracePhases, 'writer-issue-and-execution-open');

      try {
        if (inProcessPreparation) {
          journal = sync();

          const item = requireValue(
            journal.state.items.find((entry) => entry.request.stage_id === 'develop_task'),
            'Prepared public writer action',
          );

          const before = tracePhases
            ? await traceFixtureOperation(true, 'writer-host-snapshot', () => store.readHostStateSnapshot(identity))
            : store.readHostStateSnapshot(identity);

          const acquireWriterLease = () =>
            acquireLocalSourceWriterLease({
              repositoryRoot: root,
              config,
              store,
              identity,
              nativeSessionHandle: input.nativeSessionHandle,
              stageId: item.request.stage_id,
              assignmentIndex: item.request.assignment_index,
              expectedWork: requireValue(before.workVersion, 'writer work version'),
              expectedLedger: requireValue(before.ledgerVersion, 'writer ledger version'),
              expectedSessionJournal: { attempt: input.context.attempt, version: journal.version },
            });

          if (tracePhases) await traceFixtureOperation(true, 'writer-lease-acquire', acquireWriterLease);
          else acquireWriterLease();
          requireSetupTime('execution-open');
          const openExecution = () => openAdmittedSessionExecution(root, store, 'sample', 'stopped');

          const execution = await (tracePhases
            ? traceFixtureOperation(true, 'writer-execution-open', openExecution)
            : openExecution());

          executionCapability = requireValue(
            execution.composition.workflowExecutionCapability,
            'Actual execution capability',
          );

          const prepareWriter = () =>
            prepareWorkflowExecution(executionCapability!, {
              repositoryRoot: root,
              configDigest: runtimeConfigDigest(config),
              teamId: selection.team,
              workItemId: input.context.work_id,
            });

          const prepared = await (tracePhases
            ? traceFixtureOperation(true, 'writer-workflow-prepare', prepareWriter)
            : prepareWriter());

          const reserveWriter = () =>
            reserveWorkflowAssignmentForSession(executionCapability!, {
              repositoryRoot: root,
              configDigest: runtimeConfigDigest(config),
              teamId: selection.team,
              workflowId: item.request.workflow_id,
              stageId: item.request.stage_id,
              assignmentIndex: item.request.assignment_index,
              workItemId: input.context.work_id,
              workItemDigest: prepared.workItemDigest,
              workContextDigest: prepared.workContextDigest,
              input: { bindings_manifest_ref: item.request.bindings_manifest_ref },
            });

          const issuedReservation = await (tracePhases
            ? traceFixtureOperation(true, 'writer-reserve', reserveWriter)
            : reserveWriter());

          reservation = issuedReservation;

          const issueWriter = () =>
            ledger.issueWave('stopped', input.context.attempt, journal.version, {
              [item.request.action_id]: issuedReservation,
            });

          journal = tracePhases
            ? await traceFixtureOperation(true, 'writer-journal-issue', issueWriter)
            : issueWriter();
        } else {
          await issue();
          journal = sync();
          const item = requireValue(journal.state.items[0], 'Public writer action');

          if (item.request.stage_id !== 'develop_task' || item.issue_id === null)
            throw new Error('Public fixture did not issue its configured writer');
          reservation = requireValue(item.host_reservation, 'Kernel-produced writer reservation');
          requireSetupTime('execution-open');
          const execution = await openAdmittedSessionExecution(root, store, 'sample', 'stopped');
          executionCapability = requireValue(
            execution.composition.workflowExecutionCapability,
            'Actual execution capability',
          );
        }
      } finally {
        endWriterIssue();
      }
    }

    requireSetupTime('fixture-ready');

    return {
      root,
      config,
      workspace,
      ledger,
      store,
      identity,
      executionCapability,
      readJournal,
      input,
      source,
      reservation,
      issue,
      readonlyObservation,
      close,
      closeConnections,
      admission,
      laterWriter,
    };
  } catch (error) {
    console.warn(`Retained interrupted Source fixture root after setup failure: ${root}`);

    try {
      await close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Source fixture setup and cleanup failed', {
        cause: cleanupError,
      });
    }

    throw error;
  }
}

export async function fixture(options: { deadline: number; tracePhases?: boolean; inProcessPreparation?: boolean }) {
  const prepared = await prepareFixture({
    ...options,
    tracePhases: options.tracePhases ?? traceFixturePhases,
  });

  try {
    return { ...prepared, reservation: requireValue(prepared.reservation, 'workflow reservation') };
  } catch (error) {
    try {
      await prepared.close();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], 'Source fixture return and cleanup failed', {
        cause: cleanupError,
      });
    }

    throw error;
  }
}

export type RetirementFixtureCaseOutcome = {
  readonly deadline: number;
  readonly completed: boolean;
  readonly bodyFailed: boolean;
  readonly bodyError?: unknown;
};

export async function closeTestFixture(
  f: Pick<Awaited<ReturnType<typeof prepareFixture>>, 'close'>,
  outcome: RetirementFixtureCaseOutcome,
  closeOther?: () => void,
): Promise<boolean> {
  const failures: unknown[] = [];

  try {
    closeOther?.();
  } catch (error) {
    failures.push(error);
  }

  let removed = false;

  try {
    removed = await f.close({
      removeRoot: outcome.completed && failures.length === 0,
      deadline: outcome.deadline,
    });
  } catch (error) {
    failures.push(error);
  }

  if (outcome.completed && performance.now() >= outcome.deadline)
    failures.push(new Error('Completed case exceeded its fixture cleanup deadline'));

  if (failures.length > 0)
    throw new AggregateError(
      [...(outcome.bodyFailed ? [outcome.bodyError] : []), ...failures],
      'Interrupted Source case fixture cleanup failed',
    );

  return removed;
}
