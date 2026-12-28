import { expect, spyOn } from 'bun:test';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import * as nodeFs from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { archiveCapturedWriter, checkCaptureDrift } from './stopped-release-archive.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { acquireLocalSourceWriterLease } from '../../src/orchestration/local-work-admission.ts';
import { buildAdmittedDevelopmentPacket } from '../../src/orchestration/admitted-development-packet.ts';
import { writeFailedFinalPreparationInputs } from './failed-final-correction-fixture.ts';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import { isObjectValue } from '../../src/contracts/predicate-primitives.ts';
import { fixture } from './stopped-capture-fixture.ts';
import {
  completeHost,
  currentJournal,
  isJournalVersion,
  required,
  at,
  type SessionObservation,
  publicRun,
  workflowReservation,
  writeJson,
  type StoppedCaptureOperation,
} from './stopped-capture-contracts.ts';

// ---------------------------------------------------------------------------
// A2b writer-correction chains (capture -> reacquisition -> authorization ->
// PLAN->PLAN at the pre-writer frontier -> packet reads -> corrective writer
// -> downstream).
// ---------------------------------------------------------------------------

type A2bFixture = Awaited<ReturnType<typeof fixture>>;

type A2bSourceStore = NonNullable<Parameters<typeof buildAdmittedDevelopmentPacket>[0]['sourceStore']>;

const writerStageIds = ['develop_task', 'validate_focused', 'test_task'];

function captureRecordedWriterFailure(f: A2bFixture): void {
  const c = f.captureInput({ containedReviews: false, recordedFailure: true });
  f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
}

function a2bGenerationFilesAbsent(f: A2bFixture, generation = 1): void {
  for (const suffix of ['authorization', 'recovery', 'feedback'])
    expect(existsSync(path.join(f.root, `.agent/work/stopped/correction-${generation}-${suffix}.json`))).toBe(false);
}

function a2bReacquire(f: A2bFixture) {
  const host = completeHost(f.store.readHostStateSnapshot(f.identity));
  let reads = 0;

  const reacquired = completeHost(
    f.store.reacquireWriterCorrectionLease({
      identity: f.identity,
      attempt: 1,
      expectedWork: host.workVersion,
      expectedLedger: host.ledgerVersion,
      nativeSessionHandle: f.input.nativeSessionHandle,
      get config() {
        reads++;

        return f.config;
      },
    }),
  );

  expect(reads).toBe(1);

  return reacquired;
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

async function a2bIssueWave(f: A2bFixture) {
  // A plain resume prepares the corrective engine snapshot; issue-wave then issues.
  await publicRun([...f.args]);
  const journal = currentJournal(f.ledger, 'stopped', 1);

  return publicRun([
    ...f.args,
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

  const result = await publicRun([...f.args]);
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
    ...f.args,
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

function writerCase(check: (f: A2bFixture) => void | Promise<void>, options?: Parameters<typeof fixture>[0]) {
  return async () => {
    const f = await fixture(options);

    try {
      const pending = check(f);

      if (pending !== undefined) await pending;
    } finally {
      await f.close();
    }
  };
}

function ownedArtifactCase(
  prefix: string,
  check: (probe: {
    root: string;
    access: ReturnType<typeof requireSafeRepositoryAccess>;
    relative: string;
    absolute: string;
  }) => void | Promise<void>,
  windowsOnly = false,
) {
  return async () => {
    if (windowsOnly && process.platform !== 'win32') {
      expect(process.platform).not.toBe('win32');

      return;
    }

    const root = mkdtempSync(path.join(tmpdir(), prefix));

    try {
      mkdirSync(path.join(root, '.git'));
      mkdirSync(path.join(root, 'probe'));
      const access = requireSafeRepositoryAccess(root);
      const relative = 'probe/owned.txt';
      const pending = check({ root, access, relative, absolute: path.join(root, relative) });

      if (pending !== undefined) await pending;
    } finally {
      nodeFs.rmSync(root, { recursive: true, force: true });
    }
  };
}

function reacquireRecordedWriter(f: A2bFixture) {
  captureRecordedWriterFailure(f);
  a2bReacquire(f);
}

function captureDriftedWriter(f: A2bFixture) {
  const c = f.captureInput({ containedReviews: false, drift: true });
  f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });
}

function retryWriterAuthorization(
  f: A2bFixture,
  journal: ReturnType<typeof journalBeforeAuthorizeVersion>,
  implementationPaths?: string[],
) {
  type Paths = { implementationPaths?: string[] };

  const paths: Paths = {};

  if (implementationPaths !== undefined) paths.implementationPaths = implementationPaths;

  return f.store.retrieveCorrectiveAuthorization({
    identity: f.identity,
    attempt: 1,
    journal,
    stageIds: writerStageIds,
    ...paths,
    userInstructionRef: 'fixture:writer-correction-owner',
  });
}

function verifyWriterRetry(
  f: A2bFixture,
  journalBeforeAuthorize: ReturnType<typeof journalBeforeAuthorizeVersion>,
  expectedRunId: string,
) {
  const retried = retryWriterAuthorization(f, journalBeforeAuthorize, ['AGENT.sidecar.md']);

  expect(retried?.engine_run_id).toBe(expectedRunId);
  expect(() => retryWriterAuthorization(f, journalBeforeAuthorize)).toThrow('explicit implementation paths');

  let reads = 0;
  expect(() =>
    f.store.retrieveCorrectiveAuthorization({
      identity: f.identity,
      attempt: 1,
      journal: journalBeforeAuthorize,
      stageIds: writerStageIds,
      get implementationPaths() {
        return ++reads === 1 ? ['outside-admission.ts'] : ['AGENT.sidecar.md'];
      },
      userInstructionRef: 'fixture:writer-correction-owner',
    }),
  ).toThrow('corrective implementation paths exceed admitted Source scope');
  expect(reads).toBe(1);
}

function acquireCorrectionTicket(f: A2bFixture, journalAfterAuthorize: ReturnType<typeof currentJournal>) {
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
}

const zeroChange = writerCase(async (f) => {
  const c = f.captureInput({ containedReviews: false, recordedFailure: true });
  f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent });

  await archiveCapturedWriter(
    f,
    () => f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent }),
    () => a2bReacquire(f),
  );

  f.reopen();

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

  verifyWriterRetry(f, journalBeforeAuthorize, execution.engine_run_id);

  // First packet read under the execution-only lease, before any file ticket.
  const first = a2bBuildPacket(f);
  expect(first.packet.diagnostics?.some((entry) => entry.error_class === 'writer_failure')).toBe(true);
  expect(first.packet.failed_approaches?.some((entry) => entry.startsWith('Failed writer observation '))).toBe(true);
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
  acquireCorrectionTicket(f, journalAfterAuthorize);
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
});

const partialCapture = writerCase(
  async (f) => {
    // Ack-lost fence: started + commit_unknown before capture admits no correction.
    const preCapture = f.inspect();
    expect(() => a2bReacquire(f)).toThrow();
    expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
    expect(f.inspect()).toEqual(preCapture);
    a2bGenerationFilesAbsent(f);

    captureDriftedWriter(f);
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

    expect(retryWriterAuthorization(f, journalBeforeAuthorize, ['AGENT.sidecar.md'])?.engine_run_id).toBe(
      execution.engine_run_id,
    );
    expect(() => retryWriterAuthorization(f, journalBeforeAuthorize, ['AGENT.sidecar.md', 'AGENTS.md'])).toThrow();

    // First packet read under execution-only lease passes via the Host receipt join
    // (readonly capture-time event is evidential, not a deny).
    a2bBuildPacket(f);
    acquireCorrectionTicket(f, journalAfterAuthorize);
    expect(a2bTicket(f).active_resources.filter((resource) => resource.startsWith('file:'))).toEqual([
      'file:AGENT.sidecar.md',
    ]);
    a2bBuildPacket(f);

    const issued = await a2bIssueWave(f);
    expect(issued.status).toBe('wave_issued');
    const completed = await a2bCompleteCorrectiveWriter(f, 'Synthetic corrective overwrite bytes\n');
    expect(completed.state.source_scope?.digest).not.toBe(f.source.digest);
    expect(readFileSync(path.join(f.root, 'AGENT.sidecar.md'), 'utf8')).toBe('Synthetic corrective overwrite bytes\n');

    await a2bDownstreamValidatorsPass(f);
  },
  { readonlyPaths: ['AGENTS.md'] },
);

const recordedPartial = writerCase((f) => {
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
  expect(() => f.store.captureStoppedSourceObservation({ ...c.operation, verifyCurrent: c.verifyCurrent })).toThrow();
  expect(f.inspect()).toEqual(before);
  expect(() => a2bReacquire(f)).toThrow();
  expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
  expect(f.inspect()).toEqual(before);
  a2bGenerationFilesAbsent(f);
});

const denyDrift = writerCase(
  (f) => {
    captureDriftedWriter(f);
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
  },
  { readonlyPaths: ['AGENTS.md'] },
);

const crossConfig = writerCase(async (f) => {
  captureRecordedWriterFailure(f);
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
      ...f.args,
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
});

const fifoOverlap = writerCase(
  async (f) => {
    captureDriftedWriter(f);
    await f.laterWriter('overlap', 'agent.sidecar.md');
    const host = completeHost(f.store.readHostStateSnapshot(f.identity));
    expect(host.work.execution.status).toBe('suspended');
    expect(host.work.lease).toBeNull();
    const before = f.inspect();
    expect(() => a2bReacquire(f)).toThrow('earlier contender overlaps the reacquisition set');
    expect(f.inspect()).toEqual(before);
    const after = completeHost(f.store.readHostStateSnapshot(f.identity));
    expect(after.work.execution.status).toBe('suspended');
    expect(after.work.lease).toBeNull();
  },
  { readonlyPaths: ['AGENTS.md'] },
);

const guardCas = writerCase((f) => {
  reacquireRecordedWriter(f);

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
});

const fenceGeneration = writerCase((f) => {
  captureRecordedWriterFailure(f);
  checkCaptureDrift(f, () => a2bReacquire(f));

  a2bReacquire(f);
  a2bAuthorize(f, ['AGENT.sidecar.md']);
  const before = f.inspect();
  expect(() => a2bAuthorize(f, ['AGENT.sidecar.md'])).toThrow();
  expect(() => a2bReacquire(f)).toThrow();
  expect(f.inspect()).toEqual(before);
  a2bGenerationFilesAbsent(f, 2);
});

const readonlyDrift = writerCase(
  (f) => {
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
  },
  { readonlyPaths: ['AGENTS.md'] },
);

const conflictingBytes = writerCase((f) => {
  reacquireRecordedWriter(f);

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
});

const lateConflict = writerCase((f) => {
  reacquireRecordedWriter(f);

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
});

function sameOpenedFile(fd: number, absolute: string, readStat?: typeof nodeFs.fstatSync): boolean {
  try {
    const opened = readStat ? readStat(fd, { bigint: true }) : nodeFs.fstatSync(fd, { bigint: true }),
      named = nodeFs.lstatSync(absolute, { bigint: true });

    return opened.dev === named.dev && opened.ino === named.ino;
  } catch {
    return false;
  }
}

const foreignRestore = writerCase((f) => {
  reacquireRecordedWriter(f);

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
});

const exclusiveCreate = writerCase((f) => {
  reacquireRecordedWriter(f);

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
});

const parentReplacement = async () => {
  if (process.platform !== 'win32') {
    expect(process.platform).not.toBe('win32');

    return;
  }

  const f = await fixture();

  try {
    reacquireRecordedWriter(f);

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
};

const strictNarrowing = writerCase(
  async (f) => {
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

    expect(retryWriterAuthorization(f, journalBeforeAuthorize, ['AGENT.sidecar.md'])?.engine_run_id).toBe(
      execution.engine_run_id,
    );
    expect(() =>
      retryWriterAuthorization(f, journalBeforeAuthorize, ['AGENT.sidecar.md', 'WRITER-SECOND.md']),
    ).toThrow();

    // First packet read passes; the file ticket is exactly the affected subset.
    a2bBuildPacket(f);

    acquireCorrectionTicket(f, currentJournal(f.ledger, 'stopped', 1));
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
  },
  { readonlyPaths: ['AGENTS.md'], extraImplementationPaths: ['WRITER-SECOND.md'] },
);

const secondFailure = writerCase(async (f) => {
  reacquireRecordedWriter(f);
  a2bAuthorize(f, ['AGENT.sidecar.md']);

  acquireCorrectionTicket(f, currentJournal(f.ledger, 'stopped', 1));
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
});

export {
  zeroChange,
  partialCapture,
  recordedPartial,
  denyDrift,
  crossConfig,
  fifoOverlap,
  guardCas,
  fenceGeneration,
  readonlyDrift,
  conflictingBytes,
  lateConflict,
  foreignRestore,
  exclusiveCreate,
  parentReplacement,
  strictNarrowing,
  secondFailure,
  ownedArtifactCase,
  sameOpenedFile,
};
