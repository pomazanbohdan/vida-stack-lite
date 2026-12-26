import { fixtureModuleExports } from '../../tooling/admission-gate-fixture.js';
import { expectRejection } from './expect-rejection.ts';
import { expect } from 'bun:test';
import { cpSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { openConfiguredMastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import type { InterruptedSourceRetirementRequest } from '../../src/host-state.ts';
import type { Database } from 'bun:sqlite';
import {
  requireFunction,
  requireRecord,
  requireRetirementInspection,
  requireValue,
} from './interrupted-source-retirement-records.ts';
import { bundle, traceFixturePhases, beginFixturePhase, writeJson } from './interrupted-source-retirement-admission.ts';
import {
  prepareFixture,
  fixture,
  closeTestFixture,
  type RetirementFixtureCaseOutcome,
} from './interrupted-source-retirement-fixture.ts';

export type Prepared = Awaited<ReturnType<typeof prepareFixture>>;

export type Issued = Awaited<ReturnType<typeof fixture>>;

export type Resources = { database?: Database | undefined };

export async function withFixture<T extends Prepared>(
  deadline: number,
  f: T,
  body: (f: T, resources: Resources) => Promise<void> | void,
  traceCleanup = false,
) {
  const resources: Resources = {};

  let completed = false,
    bodyFailed = false,
    bodyError: unknown;

  try {
    await body(f, resources);
    completed = true;
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
    throw error;
  } finally {
    const end = beginFixturePhase(traceCleanup && traceFixturePhases, 'selected-case-cleanup');

    try {
      await closeTestFixture(f, { deadline, completed, bodyFailed, bodyError }, () => {
        if (resources.database !== undefined) closeWorkspaceDatabaseWithAdmission(resources.database);
      });
    } finally {
      end();
    }
  }
}

export async function withIssued(
  body: (f: Issued, resources: Resources) => Promise<void> | void,
  timeout = 60000,
  traceCleanup = false,
) {
  const deadline = performance.now() + timeout;
  await withFixture(deadline, await fixture({ deadline, inProcessPreparation: true }), body, traceCleanup);
}

async function closeRecoveryFixture(
  f: Awaited<ReturnType<typeof fixture>>,
  outcome: RetirementFixtureCaseOutcome,
  cloneRoot: string,
  closeOther: () => void,
): Promise<void> {
  try {
    const removed = await closeTestFixture(f, outcome, closeOther);

    if (removed && outcome.completed && performance.now() < outcome.deadline)
      await rm(cloneRoot, { recursive: true, force: true });
    else console.warn(`Retained incomplete or expired interrupted recovery package root: ${cloneRoot}`);
  } catch (error) {
    console.warn(`Interrupted recovery package cleanup incomplete; root retained or uncertain: ${cloneRoot}`);
    throw error;
  }
}

export async function verifyPackageRecovery() {
  const deadline = performance.now() + 60000;

  let completed = false,
    bodyFailed = false,
    bodyError: unknown;

  mkdirSync(path.join(bundle, '.tmp'), { recursive: true });

  const f = await fixture({ deadline, inProcessPreparation: true }),
    cloneRoot = mkdtempSync(path.join(bundle, '.tmp', 'interrupted-recovery-')),
    packageRoot = path.join(cloneRoot, 'vida-agent'),
    realNow = Date.now;

  let observer: ReturnType<typeof openConfiguredMastraSessionLedger> | undefined;

  try {
    mkdirSync(packageRoot);
    const excluded = ['node_modules', '.tmp', '.agent', 'coverage', '.pack-inspect'];

    for (const entry of readdirSync(bundle)) {
      if (!excluded.includes(entry))
        cpSync(path.join(bundle, entry), path.join(packageRoot, entry), { recursive: true });
    }

    const before = f.store.readHostStateSnapshot(f.identity),
      originalJournal = f.readJournal('stopped', 1);

    writeFileSync(
      path.join(packageRoot, 'bin/run.ts'),
      readFileSync(path.join(packageRoot, 'bin/run.ts'), 'utf8') + '\n// synthetic post-admission runtime drift\n',
    );
    writeFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'Synthetic changed Source after interruption');
    await f.closeConnections();
    f.executionCapability = undefined;
    Date.now = () => realNow() + 3 * 60 * 60 * 1000;
    const loaded: unknown = await import(pathToFileURL(path.join(packageRoot, 'bin/run.ts')).href);
    const cliModule = fixtureModuleExports(loaded);

    const run = requireFunction(cliModule.run, 'public CLI entry point'),
      requestRef = '.agent/work/stopped/retirement.json',
      cli = async (mode: 'inspect' | 'apply', handle: string = f.input.nativeSessionHandle) =>
        requireRecord(
          await run([
            '--retire-interrupted-source-owner',
            'true',
            '--mode',
            mode,
            '--project-root',
            f.root,
            '--native-session-handle',
            handle,
            '--request',
            requestRef,
          ]),
          'public retirement CLI result',
        );

    writeJson(f.root, requestRef, { identity: f.identity, attempt: 1 });
    await expectRejection(cli('inspect', 'foreign-owner'), 'owner');
    const inspected = requireRetirementInspection(await cli('inspect'));
    expect(inspected.status).toBe('interrupted_source_retirement_inspected');
    expect(inspected.owner_thread_id).toBe(f.input.nativeSessionHandle);
    const originalItem = requireValue(originalJournal.state.items[0], 'original journal action');
    expect(inspected.request.actionId).toBe(originalItem.request.action_id);
    expect(inspected.request.issueId).toBe(requireValue(originalItem.issue_id, 'original issue ID'));

    const request: Omit<InterruptedSourceRetirementRequest, 'authorization' | 'operatorHandle'> = {
      ...inspected.request,
      decisionPointer: 'synthetic-owner:relinquish-for-interrupted-child',
      evidence: {
        schema: 'InterruptedSourceRetirementEvidence/v1',
        source_thread_id: 'synthetic-interrupted-child',
        source_thread_status: 'interrupted',
        read_thread_ref: 'synthetic:actual-child-interrupted',
        list_agents_ref: 'synthetic:no-running-source-writers',
        active_source_writer_ids: [],
      },
    };

    writeJson(f.root, requestRef, {
      ...request,
      expectedWork: { ...request.expectedWork, revision: request.expectedWork.revision + 1 },
    });
    await expectRejection(cli('apply'), 'CAS');
    writeJson(f.root, requestRef, { ...request, evidence: { ...request.evidence, source_thread_status: 'running' } });
    await expectRejection(cli('apply'), 'Interrupted Source retirement request shape differs');
    writeJson(f.root, requestRef, request);
    const released = requireRecord(await cli('apply'), 'retirement result');
    expect(released).toMatchObject({
      status: 'interrupted_source_owner_released',
      attempt_status: 'uncertain',
      rights_granted: false,
      attempt_outcome_resolved: false,
    });
    expect(requireRecord(await cli('apply'), 'retirement retry result').operation_id).toBe(released.operation_id);
    observer = openConfiguredMastraSessionLedger(f.root);

    const after = observer.hostState.readHostStateSnapshot(f.identity),
      afterWork = requireValue(after.work, 'retired Work state'),
      afterLedger = requireValue(after.ledger, 'retired ledger');

    expect(afterWork.execution.status).toBe('suspended');
    expect(afterWork.lease).toBeNull();
    expect(requireValue(afterWork.execution.assignment_attempts[0], 'retired attempt')).toMatchObject({
      status: 'uncertain',
      result: null,
      result_digest: null,
    });
    expect(afterLedger.tickets.length).toBe(requireValue(before.ledger, 'before ledger').tickets.length);
    expect(observer.hostState.readWorkSessionJournal(f.identity)).toEqual({
      attempt: 1,
      version: originalJournal.version,
      state: originalJournal.state,
    });
    completed = true;
  } catch (error) {
    bodyFailed = true;
    bodyError = error;
    throw error;
  } finally {
    await closeRecoveryFixture(f, { deadline, completed, bodyFailed, bodyError }, cloneRoot, () => {
      Date.now = realNow;
      observer?.close();
    });
  }
}
