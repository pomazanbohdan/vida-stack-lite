import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import type { SpawnSyncReturns } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { ResearchResult } from '../src/research-decision.ts';
import { main } from '../bin/run.ts';
import { citedResearchConstraints } from '../src/orchestration/admitted-development-packet.ts';
import { HostStateStore } from '../src/host-state.ts';
import { MastraSessionLedger } from '../src/orchestration/persistent-session-handoff.ts';
import { parseSessionBridgeRequest } from '../src/orchestration/mastra-session-bridge.ts';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import {
  createPrewriterPreparationObservation,
  runSourcePrewriterPublicActions,
  runTaskSynthesisPublicActions,
} from './helpers/public-prewriter-fixture.ts';
import { isRecord } from '../src/contracts/forward-controller-values.ts';
import { isNumberValue, isStringValue } from '../src/contracts/predicate-primitives.ts';

import { prepareAuditWriter, parseInvocation, rowValue } from './helpers/audit-writer.ts';

type PublicFailure = { readonly status: string; readonly message: string };

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) throw new Error(`${label} must be an object`);

  return value;
}

function requireUnknownArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array`);

  return value;
}

function requireString(value: unknown, label: string): string {
  if (!isStringValue(value)) throw new Error(`${label} must be a string`);

  return value;
}

function requireStringArray(value: unknown, label: string): string[] {
  const values = requireUnknownArray(value, label);

  return values.map((entry, index) => {
    if (!isStringValue(entry)) throw new Error(`${label} item ${index} must be a string`);

    return entry;
  });
}

function parsePublicFailure(value: unknown): PublicFailure {
  const failure = requireRecord(value, 'public failure');

  return {
    status: requireString(failure.status, 'public failure status'),
    message: requireString(failure.message, 'public failure message'),
  };
}

function readLedger(value: unknown) {
  const ledger = requireRecord(value, 'ledger');

  const claims = requireUnknownArray(ledger.claims, 'ledger claims').map((entry, index) => {
    const claim = requireRecord(entry, `ledger claim ${index}`);

    return {
      status: requireString(claim.status, `ledger claim ${index} status`),
      resources: requireStringArray(claim.resources, `ledger claim ${index} resources`),
    };
  });

  const tickets = requireUnknownArray(ledger.tickets, 'ledger tickets').map((entry, index) => {
    const ticket = requireRecord(entry, `ledger ticket ${index}`);

    return { status: requireString(ticket.status, `ledger ticket ${index} status`) };
  });

  return { claims, tickets };
}

function readWork(value: unknown) {
  const work = requireRecord(value, 'work');
  const execution = requireRecord(work.execution, 'work execution');

  const assignmentAttempts = requireUnknownArray(execution.assignment_attempts, 'assignment attempts').map(
    (entry, index) => {
      const attempt = requireRecord(entry, `assignment attempt ${index}`);
      const lease = requireRecord(attempt.lease, `assignment attempt ${index} lease`);

      return {
        status: requireString(attempt.status, `assignment attempt ${index} status`),
        lease: { ticket_id: requireString(lease.ticket_id, `assignment attempt ${index} ticket id`) },
      };
    },
  );

  const lease = requireRecord(work.lease, 'work lease');

  return {
    execution: { assignment_attempts: assignmentAttempts },
    lease: { ticket_id: requireString(lease.ticket_id, 'work lease ticket id') },
  };
}

function invocationResult(overrides: Partial<SpawnSyncReturns<string>> = {}): SpawnSyncReturns<string> {
  return {
    pid: 1,
    output: [null, '', ''],
    stdout: '',
    stderr: '',
    status: 0,
    signal: null,
    ...overrides,
  };
}

test('audit invocation rejects unknown process outcomes before reading output', () => {
  const secret = 'private-timeout-output';

  for (const result of [
    invocationResult({ status: null, signal: 'SIGTERM', stderr: secret }),
    invocationResult({ status: 1, signal: 'SIGTERM', stderr: secret }),
    invocationResult({ status: null, stderr: secret }),
    invocationResult({ status: 1, error: new Error(secret), stderr: secret }),
  ]) {
    expect(() => parseInvocation(result)).toThrow(/^child process outcome is unknown$/);
  }
});

test('audit invocation rejects terminal malformed JSON without exposing stderr', () => {
  const secret = 'private-malformed-output';
  expect(() => parseInvocation(invocationResult({ status: 1, stderr: secret }))).toThrow(
    /^child process returned invalid JSON result$/,
  );
});

test('audit invocation accepts a terminal status-one JSON denial from stderr', () => {
  const result = parseInvocation(invocationResult({ status: 1, stderr: '{"status":"blocked"}\n' }));
  expect(result.status).toBe(1);
  expect(result.payload).toEqual({ status: 'blocked' });
});

test('audit diagnostics distinguish expiry, CAS and artifact validation without exposing supplied secrets', async () => {
  const publicFailure = async (error: Error): Promise<PublicFailure> => {
    const output: unknown[] = [];
    await main({
      isMain: true,
      args: [],
      execute: async () => {
        throw error;
      },
      io: {
        log: () => {
          throw new Error('failure diagnostic fixture emitted success output');
        },
        error: (value: string) => {
          const parsed: unknown = JSON.parse(value);
          output.push(parsed);
        },
      },
      exit: {},
    });

    expect(output).toHaveLength(1);
    expect(JSON.stringify(output)).not.toMatch(/private-|never-publish-this/);

    return parsePublicFailure(output[0]);
  };

  const expired = await publicFailure(new Error('ownership lease expired token=private-expiry-secret'));
  const stale = await publicFailure(new Error('CAS version changed Authorization: Bearer private-cas-secret'));

  const malformed = await publicFailure(
    new Error('synthesis summary has unsupported fields secret://private-artifact-secret'),
  );

  expect(new Set([expired.message, stale.message, malformed.message]).size).toBe(3);

  for (const result of [expired, stale, malformed]) {
    expect(result.status).toBe('blocked');
    expect(result.message).toContain('Phase:');
    expect(result.message).toContain('Next action:');
  }

  const unknown = await publicFailure(new Error('password=never-publish-this https://example.test/private-path'));
  expect(unknown.message).not.toContain('never-publish-this');
  expect(unknown.message).not.toContain('private-path');
});

test('audit research constraints retain confirmed citations and reject missing sources without inventing classifications', () => {
  const result = {
    result_id: 'research-fixture',
    source_refs: [
      {
        source_kind: 'internal',
        source_id: 'current-code',
        locator: 'fixture:current-code',
        title: 'Current code',
        claim: 'Current fixture source.',
        retrieved_at: '2026-10-11T00:00:00.000Z',
      },
    ],
    findings: [
      {
        finding_id: 'scope-guard',
        statement: 'Retain the exact same-file writer guard.',
        source_ids: ['current-code'],
        evidence_class: 'Code',
        status: 'confirmed',
      },
      {
        finding_id: 'unproven',
        statement: 'Do not promote this hypothesis.',
        source_ids: ['current-code'],
        evidence_class: 'Code',
        status: 'tentative',
      },
    ],
  } satisfies Pick<ResearchResult, 'result_id' | 'source_refs' | 'findings'>;

  expect(citedResearchConstraints(result)).toEqual([
    'Research research-fixture/scope-guard [current-code]: Retain the exact same-file writer guard.',
  ]);
  expect(() => citedResearchConstraints({ ...result, source_refs: [] })).toThrow('matching cited source');
});

async function preparePrewriter(root: string, sessionDatabase: Database, setup: ReturnType<typeof prepareAuditWriter>) {
  const { rows, invoke, args, config } = setup;
  const initialRows = rows();
  const initialLedger = rowValue(initialRows, 'ledger');
  const activeClaim = readLedger(initialLedger).claims.find((claim) => claim.status === 'active');
  expect(activeClaim).toBeDefined();
  expect(activeClaim?.resources).toEqual(['execution:writer-work']);
  const workPayload = requireRecord(rowValue(initialRows, 'work'), 'persisted work state');
  const workspaceId = requireString(workPayload.workspace_id, 'work workspace id');

  const sessionHost = new HostStateStore(
    sessionDatabase,
    workspaceId,
    undefined,
    undefined,
    undefined,
    undefined,
    root,
  );

  const sessionLedger = new MastraSessionLedger(sessionDatabase, workspaceId, config, root, sessionHost);

  const workBinding = requireRecord(workPayload.binding, 'persisted work binding');

  const identity = {
    repository_id: requireString(workBinding.repository_id, 'work repository id'),
    project_ids: requireStringArray(workBinding.project_ids, 'work project ids'),
    integrations_digest: requireString(workBinding.integrations_digest, 'work integrations digest'),
    work_id: requireString(workBinding.lifecycle_work_id, 'work identity id'),
  };

  const fixtureWork = sessionHost.readHostStateSnapshot(identity).work;

  if (!fixtureWork || fixtureWork.workspace_id !== workspaceId)
    throw new Error('current Host snapshot did not contain the expected work');

  const publicFixture = {
    args,
    publicRun: (publicArgs: string[]) => {
      const result = parseInvocation(invoke('run.ts', publicArgs));
      expect(result.status, result.stderr).toBe(0);

      return result.payload;
    },
    sync: () => sessionLedger.resume('writer-work', 1),
    repositoryRoot: root,
    workId: 'writer-work',
    attempt: 1,
    work: fixtureWork,
  };

  await runTaskSynthesisPublicActions(publicFixture);

  return { ...setup, root, publicFixture, fixtureWork, sessionLedger };
}

async function withPrewriter(
  prefix: string,
  check: (fixture: Awaited<ReturnType<typeof preparePrewriter>>) => void | Promise<void>,
) {
  const root = mkdtempSync(path.join(tmpdir(), prefix));
  let fixtureComplete = false;

  try {
    const setup = prepareAuditWriter(root);
    const db = new Database(setup.dbPath);

    try {
      await check(await preparePrewriter(root, db, setup));
      fixtureComplete = true;
    } finally {
      db.close();
    }
  } finally {
    if (fixtureComplete) rmSync(root, { recursive: true, force: true });
    else console.error('Retained incomplete audit fixture', root);
  }
}

test('audit core preserves risk and labels through resumed prewriter and admits the configured writer packet', async () => {
  await withPrewriter(
    'vida-writer-admission-',
    async ({ issueWave, publicFixture, sessionLedger, rows, config, root }) => {
      const prewriter = await runSourcePrewriterPublicActions(publicFixture);
      const priorRows = rows();
      const priorLedger = rowValue(priorRows, 'ledger');
      const priorWork = rowValue(priorRows, 'work');
      const priorSessionJournal = sessionLedger.resume('writer-work', 1);

      if (!priorSessionJournal) throw new Error('prewriter session journal is unavailable');
      expect(priorSessionJournal).toEqual(prewriter);
      const version = requireRecord(prewriter.version, 'prewriter state version');
      const revision = version.revision;
      const digest = requireString(version.digest, 'state version digest');

      if (!isNumberValue(revision)) throw new Error('state version revision must be a number');

      const stale = issueWave(revision + 1, digest);

      expect(stale.status).toBe(1);
      const staleRows = rows();
      expect(rowValue(staleRows, 'ledger')).toEqual(priorLedger);
      expect(rowValue(staleRows, 'work')).toEqual(priorWork);
      expect(sessionLedger.resume('writer-work', 1)).toEqual(priorSessionJournal);

      const issued = issueWave(revision, digest);

      expect(issued.status, issued.stderr).toBe(0);
      const issuedPayload = requireRecord(issued.payload, 'issued result');
      expect(issuedPayload.status).toBe('wave_issued');
      const issuedActions = requireUnknownArray(issuedPayload.issued_actions, 'issued actions');
      const firstIssuedAction = requireRecord(issuedActions[0], 'first issued action');
      expect(firstIssuedAction.host_attempt_id).toBeDefined();
      const issuedRequest = parseSessionBridgeRequest(firstIssuedAction.request);
      const taskWorkflow = config.workflows.task_execution;

      if (!taskWorkflow) throw new Error('configured task workflow is missing');
      const writerStage = taskWorkflow.stages.find((stage) => stage.id === 'develop_task');

      if (!writerStage) throw new Error('configured task writer stage is missing');

      const configuredWriterIndex = writerStage.assignments.findIndex(
        (assignment) => assignment.role === 'developer-orchestrator' && assignment.profile === 'executor',
      );

      expect(writerStage.kind).toBe('develop');
      expect(configuredWriterIndex).toBeGreaterThanOrEqual(0);
      const configuredWriter = writerStage.assignments[configuredWriterIndex];

      if (!configuredWriter) throw new Error('configured task writer assignment is missing');
      expect(issuedRequest.workflow_id).toBe('task_execution');
      expect(issuedRequest.stage_id).toBe(writerStage.id);
      expect(issuedRequest.assignment_index).toBe(configuredWriterIndex);
      expect(issuedRequest.role).toBe(configuredWriter.role);
      const packet = firstIssuedAction.development_packet;
      expect(packet).toBeDefined();
      const developmentPacket = requireRecord(packet, 'development packet');
      const workItem = requireRecord(developmentPacket.work_item, 'development packet work item');
      expect(developmentPacket.workflow_id).toBe('task_execution');
      expect(workItem.kind).toBe('task');
      expect(workItem.intent).toBe('task_execution');
      expect(workItem.risk_flags).toEqual(['concurrency']);
      expect(workItem.labels).toEqual(['audit-sensitive']);
      expect(requireStringArray(developmentPacket.implementation_constraints, 'implementation constraints')).toContain(
        'Modify only admitted implementation paths: src/task.ts',
      );
      expect(firstIssuedAction.implementation_result).toBeUndefined();
      const finalRows = rows();
      const ledger = readLedger(rowValue(finalRows, 'ledger'));
      const work = readWork(rowValue(finalRows, 'work'));
      const finalActiveClaim = ledger.claims.find((claim) => claim.status === 'active');
      expect(finalActiveClaim).toBeDefined();
      expect(finalActiveClaim?.resources).toEqual(['execution:writer-work', 'file:src/task.ts']);
      expect(ledger.tickets[0]?.status).toBe('released');
      const firstAttempt = work.execution.assignment_attempts[0];
      expect(firstAttempt?.status).toBe('started');
      expect(firstAttempt?.lease.ticket_id).toBe(work.lease.ticket_id);
      expect(readFileSync(path.join(root, 'src', 'task.ts'), 'utf8')).toBe('export const task = true;\n');
    },
  );
}, 120_000);

test('committed prewriter report returns persisted state when attached preparation fails', async () => {
  await withPrewriter(
    'vida-prewriter-ack-',
    ({ issueWave, reportArgs, invoke, publicFixture, sessionLedger, fixtureWork, root }) => {
      const prewriteJournal = sessionLedger.resume('writer-work', 1);

      if (!prewriteJournal) throw new Error('prewriter session journal is unavailable');

      const issued = issueWave(prewriteJournal.version.revision, prewriteJournal.version.digest);

      expect(issued.status, issued.stderr).toBe(0);
      const issuedPayload = requireRecord(issued.payload, 'issued result');
      expect(issuedPayload.status).toBe('wave_issued');

      const issuedActions = requireUnknownArray(issuedPayload.issued_actions, 'issued actions').map((entry) =>
        requireRecord(entry, 'issued action'),
      );

      const plannerEntry = issuedActions.find((entry) => {
        const request = requireRecord(entry.request, 'issued action request');

        return request.role === 'source-planner';
      });

      if (!plannerEntry || !isStringValue(plannerEntry.issue_id))
        throw new Error('configured source planner issuance is missing');
      const plannerRequest = parseSessionBridgeRequest(plannerEntry.request);

      const preparation = createPrewriterPreparationObservation(
        { issue_id: plannerEntry.issue_id, request: plannerRequest },
        { work: fixtureWork, workId: 'writer-work' },
        1,
      );

      const summary = JSON.stringify(preparation);

      const observation = {
        schema: 'VidaSessionObservation/v1',
        action_id: plannerRequest.action_id,
        issue_id: plannerEntry.issue_id,
        agent_id: 'fixture:foreign-observer',
        tool_call_ref: 'fixture:correction-prewriter-call-' + plannerEntry.issue_id,
        status: 'reported_complete',
        summary,
        output_digest: canonicalJsonDigest(summary),
        evidence_refs: preparation.evidence_refs,
      };

      const reportPath = path.join(root, '.agent', 'work', 'writer-work', 'planner-report.json');
      writeFileSync(reportPath, JSON.stringify(observation));
      const issuedVersion = requireRecord(issuedPayload.state_version, 'issued state version');

      if (!isNumberValue(issuedVersion.revision)) throw new Error('issued revision must be a number');

      const firstReport = reportArgs(reportPath, {
        revision: issuedVersion.revision,
        digest: requireString(issuedVersion.digest, 'issued state version digest'),
      });

      const reported = requireRecord(publicFixture.publicRun(firstReport), 'committed prewriter report result');
      expect(reported.status).toBe('report_retrieved');
      expect(reported.recorded_observation).toEqual(observation);
      const committed = sessionLedger.resume('writer-work', 1);

      if (!committed) throw new Error('committed prewriter journal is unavailable');

      const committedItem = [...committed.state.items, ...committed.state.completed.flatMap((wave) => wave.items)].find(
        (item) => item.request.action_id === plannerRequest.action_id,
      );

      if (!committedItem?.observation) throw new Error('committed prewriter observation is missing');
      expect(canonicalJsonDigest(committedItem.observation)).toBe(canonicalJsonDigest(observation));
      const retryVersion = committed.version;

      const retry = requireRecord(
        publicFixture.publicRun(reportArgs(reportPath, retryVersion)),
        'prewriter report retry result',
      );

      expect(retry.status).toBe('report_retrieved');
      const conflictingSummary = summary + ' ';
      writeFileSync(
        reportPath,
        JSON.stringify({
          ...observation,
          summary: conflictingSummary,
          output_digest: canonicalJsonDigest(conflictingSummary),
        }),
      );

      const conflicting = parseInvocation(invoke('run.ts', reportArgs(reportPath, retryVersion)));

      expect(conflicting.status).toBe(1);
      expect(parsePublicFailure(conflicting.payload).status).toBe('blocked');
    },
  );
}, 120_000);
