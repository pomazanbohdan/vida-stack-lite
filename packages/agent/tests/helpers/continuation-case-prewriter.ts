import { seedOriginalFrontierEngine } from './original-frontier-engine-fixture.ts';
import {
  bindFrontierContractReferences,
  failedFrontierJournalFixture,
  mutableCoordinationLedger,
  seedFrontierHostFixture,
  configuredFrontierRepairHostRoot,
} from './configured-frontier-host-fixture.ts';
import { configuredFrontierRepairFixture } from './configured-frontier-fixture.ts';
import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { spawnSync } from 'node:child_process';
import { pinnedEnvironment, boundedSpawnSync, executionBudget } from '../../bin/bun.ts';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { StateVersion, WorkState } from '../../src/host-state.ts';
import { HostStateStore } from '../../src/host-state.ts';
import type {
  FailedPrewriterRecoveryReceipt,
  FailedPrewriterTransitionRequest,
} from '../../src/orchestration/failed-prewriter-transition.ts';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import type { SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { validateFailedPrewriterRecoveryBasis } from '../../src/orchestration/failed-prewriter-recovery.ts';
import { readConfiguredContinuationSessionEngineSnapshot } from '../../src/orchestration/session-engine-snapshot.ts';
import {
  validateFailedPrewriterRecoveryReceipt,
  serializeFailedPrewriterRecoveryReceipt,
  failedPrewriterRecoveryDigest,
  configuredFrontierRecoveryViewDigest,
  effectiveConfiguredFrontier,
} from '../../src/orchestration/failed-prewriter-transition.ts';
import { transitionFailedPrewriter } from '../../bin/transition-failed-prewriter.ts';
import { run as runAgent } from '../../bin/run.ts';
import { acceptedContractSourceRevision } from '../../src/orchestration/admitted-development-packet.ts';
import { compareScopedSourceSnapshots } from '../../src/orchestration/scoped-source-snapshot-comparison.ts';
import { MastraSessionLedger } from '../../src/orchestration/persistent-session-handoff.ts';
import { continuationFixture, runtimeRoot, sourceScope } from './delivered-work-continuation-fixture.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { invokeUntrusted } from './envelopes-boundary-fixture.ts';
import {
  requireFixtureTextColumn,
  requireFixtureValue,
  assertFixtureValue,
  type NestedContinuationValue,
} from './continuation-case-checks.ts';
import { seedQualifiedCodeReaderHop, resumeFrontierBridgeFixture } from './continuation-case-frontier.ts';

async function openPrewriterHost({
  root,
  config,
  workspaceId,
  input,
}: ReturnType<typeof configuredFrontierRepairHostRoot>) {
  const databasePath = path.join(root, config.control.work_root, 'session-handoff.v1.sqlite');
  mkdirSync(path.dirname(databasePath), { recursive: true });

  const f = await continuationFixture({
    root,
    config,
    workspaceId,
    databasePath,
    repositoryRoot: root,
    identity: input.receipt.request.identity,
  });

  seedFrontierHostFixture(f, input);

  const writeFailedJournal = (failed: MastraSessionLedgerState) => {
    f.db
      .query(
        'UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .run(canonicalJson(failed), canonicalJsonDigest(failed), workspaceId, f.identity.work_id);
  };

  const expectOriginalReceipt = (originalBytes: string) => {
    expect(
      requireFixtureTextColumn(
        f.db.query('SELECT payload FROM agent_host_delivered_work_continuation WHERE workspace_id=?').get(workspaceId),
        'payload',
      ),
    ).toBe(originalBytes);
  };

  const expectStoredState = (
    host: ReturnType<HostStateStore['readHostStateSnapshot']>,
    journal: ReturnType<HostStateStore['readWorkSessionJournal']>,
  ) => {
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(host);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
  };

  return { f, databasePath, writeFailedJournal, expectOriginalReceipt, expectStoredState };
}

function populateSharedPrewriterLedger(
  input: ReturnType<typeof configuredFrontierRepairHostRoot>['input'],
  extraTickets: number,
) {
  const priorLedger = input.receipt.prior_ledger,
    successorLedger = input.receipt.successor_ledger;

  const priorTicket = requireFixtureValue(priorLedger.tickets[0], 'prior coordination ticket'),
    priorClaim = requireFixtureValue(priorLedger.claims[0], 'prior coordination claim'),
    priorOperation = requireFixtureValue(priorLedger.operations[0], 'prior coordination operation');

  for (let index = 0; index < extraTickets; index++) {
    const resources = Array.from(
      { length: 64 },
      (_, item) => `file:unrelated/${index}/${String(item).padStart(3, '0')}.ts`,
    );

    const ticketId = `unrelated-ticket-${index}`,
      claimId = `unrelated-claim-${index}`,
      workId = `unrelated-work-${index}`;

    const ticket = {
      ...priorTicket,
      ticket_id: ticketId,
      claim_ids: [claimId],
      work_id: workId,
      thread_id: workId,
      sequence: priorLedger.next_sequence++,
      exclusive_resources: resources,
    };

    const claim = {
      ...priorClaim,
      claim_id: claimId,
      ticket_id: ticketId,
      work_id: workId,
      thread_id: workId,
      resources,
    };

    const release = {
      ...priorOperation,
      operation_id: `unrelated-release-${index}`,
      ticket_id: ticketId,
      work_id: workId,
      thread_id: workId,
      resources,
      from_ledger_revision: priorLedger.revision,
      to_ledger_revision: ++priorLedger.revision,
    };

    priorLedger.tickets.push(ticket);
    priorLedger.claims.push(claim);
    priorLedger.operations.push(release);
    successorLedger.tickets.splice(-1, 0, ticket);
    successorLedger.claims.splice(-1, 0, claim);

    if (successorLedger.operations !== priorLedger.operations) successorLedger.operations.push(release);
  }

  successorLedger.revision = priorLedger.revision + 1;
  const finalTicket = requireFixtureValue(successorLedger.tickets.at(-1), 'successor coordination ticket');
  finalTicket.sequence = priorLedger.next_sequence;
  successorLedger.next_sequence = priorLedger.next_sequence + 1;

  const ledgerBeforeVersion: StateVersion = {
    revision: priorLedger.revision,
    digest: canonicalJsonDigest(priorLedger),
  };

  input.receipt.prior_ledger_version = ledgerBeforeVersion;
  input.receipt.ledger_version = { revision: successorLedger.revision, digest: canonicalJsonDigest(successorLedger) };
  input.receipt.request = { ...input.receipt.request, expectedLedger: ledgerBeforeVersion };
  bindFrontierContractReferences(input);
}

type ReplayFixture = {
  prepare: (field: string | null) => string[];
  expectUnchanged: () => void;
};

const failedWave = async (extraTickets: number, checkRetries: (fixture: ReplayFixture) => void) => {
  const hostFixture = configuredFrontierRepairHostRoot('normal');
  const { root, config, workspaceId, input } = hostFixture;
  populateSharedPrewriterLedger(input, extraTickets);

  const { f, databasePath, writeFailedJournal, expectOriginalReceipt, expectStoredState } =
    await openPrewriterHost(hostFixture);

  await seedOriginalFrontierEngine(root, config, input);
  const h1 = extraTickets === 0 ? seedQualifiedCodeReaderHop(f, 'H1') : null;

  const failed = failedFrontierJournalFixture(
    input.receipt.successor_journal,
    'Known fixture packet failure',
    'fixture:reviewer',
    'fixture:failed',
  );

  writeFailedJournal(failed);

  const before = f.store.readHostStateSnapshot(f.identity),
    journal = requireFixtureValue(f.store.readWorkSessionJournal(f.identity), 'work session journal'),
    failedSourceScope = requireFixtureValue(failed.source_scope, 'failed journal source scope');

  assertFixtureValue(before.work, 'prior work');
  assertFixtureValue(before.workVersion, 'prior work version');
  assertFixtureValue(before.ledgerVersion, 'prior ledger version');

  const originalBytes = canonicalJson(input.receipt),
    changed = sourceScope(
      failedSourceScope.entries.map((item) => ({
        ...item,
        bytes: requireFixtureValue(item.bytes, `byte count for ${item.path}`) + 1,
        sha256: '9'.repeat(64),
      })),
    );

  const originalProof = input.receipt.request.sourceTransition;

  if (originalProof.status !== 'closed_config_rebind_proven')
    throw new Error('Configured frontier fixture did not provide a closed config rebind proof');

  const transition = {
    ...originalProof.transition,
    target_runtime_code_digest: h1?.request.currentRuntimeCodeDigest ?? 'd'.repeat(64),
  };

  const proof: FailedPrewriterTransitionRequest['sourceTransition'] = {
    ...originalProof,
    transition,
    transition_digest: canonicalJsonDigest(transition),
  };

  const request: FailedPrewriterTransitionRequest = {
    schema: 'FailedPrewriterTransitionRequest/v1',
    recovery_id: 'fixture-failed-wave',
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: input.receipt.request.nativeSessionHandle,
    original_receipt_digest: canonicalJsonDigest(input.receipt),
    expectedWork: requireFixtureValue(before.workVersion, 'work version'),
    expectedLedger: requireFixtureValue(before.ledgerVersion, 'ledger version'),
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: before.maintenanceGeneration,
    currentSourceScope: changed,
    authorizedSourceChanges: compareScopedSourceSnapshots(failedSourceScope, changed),
    sourceTransition: proof,
    targetProjectContextDigest: input.receipt.request.targetProjectContextDigest,
  };

  const expectNoRecovery = () => {
    expectStoredState(before, journal);
    expect(f.store.readFailedPrewriterRecoveryReceipt(f.identity, 1)).toBeNull();
  };

  for (const key of ['expectedWork', 'expectedLedger', 'expectedJournal'] as const) {
    expect(() =>
      f.store.transitionFailedPrewriter({
        request: { ...request, [key]: { ...request[key], revision: request[key].revision + 1 } },
        verifyCurrent: () => {},
      }),
    ).toThrow();
    expectStoredState(before, journal);
  }

  for (const [verifyCurrent, reason] of [
    [() => Promise.resolve(), /synchronously/],
    [async () => {}, /synchronous/],
  ] as const) {
    expect(() =>
      invokeUntrusted(f.store.transitionFailedPrewriter.bind(f.store), [{ request, verifyCurrent }]),
    ).toThrow(reason);
  }

  expectStoredState(before, journal);
  expect(() =>
    f.store.transitionFailedPrewriter({
      request,
      verifyCurrent: () => {
        throw Error('fixture current native proof changed');
      },
    }),
  ).toThrow(/current native proof changed/);
  expectNoRecovery();
  f.db.exec(
    "CREATE TRIGGER reject_failed_wave_write BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(ABORT,'injected failed wave update'); END",
  );

  try {
    expect(() => f.store.transitionFailedPrewriter({ request, verifyCurrent: () => {} })).toThrow(
      /injected failed wave update/,
    );
    expectNoRecovery();
    expectOriginalReceipt(originalBytes);
  } finally {
    f.db.exec('DROP TRIGGER reject_failed_wave_write');
  }

  expect(() =>
    f.store.transitionFailedPrewriter({
      request,
      verifyCurrent: (inspected) => {
        Reflect.set(inspected.sourceTransition.transition, 'target_runtime_code_digest', 'c'.repeat(64));
        throw Error('fixture current proof rejected');
      },
    }),
  ).toThrow(/current proof rejected/);
  expectNoRecovery();

  const result = f.store.transitionFailedPrewriter({
    request,
    verifyCurrent: (inspected) => {
      expect(Object.isFrozen(inspected)).toBe(true);
      expect(Reflect.set(inspected.sourceTransition.transition, 'target_runtime_code_digest', 'c'.repeat(64))).toBe(
        false,
      );
    },
  });

  assertFixtureValue(result.work, 'recovered work');
  assertFixtureValue(result.ledger, 'recovered ledger');
  const recoveredWork = requireFixtureValue(result.work, 'recovered work');
  expect(recoveredWork.binding.work_source_revision).toBe(changed.digest);
  expect(recoveredWork.binding.runtime_code_digest).toBe(transition.target_runtime_code_digest);
  expect(recoveredWork.execution.assignment_attempts).toEqual([]);
  expectOriginalReceipt(originalBytes);

  const recovered = requireFixtureValue(
    f.store.readFailedPrewriterRecoveryReceipt(f.identity, 1),
    'failed-prewriter recovery receipt',
  );

  expect(recovered.request).toEqual(request);

  const recoveryView = requireFixtureValue(
    f.store.readConfiguredFrontierRecoveryView(f.identity, 1),
    'configured-frontier recovery view',
  );

  if (h1) {
    expect(recovered.prior_work_version).toEqual(h1.work_version);
    expect(effectiveConfiguredFrontier(recoveryView).currentBinding).toEqual(recovered.successor_work.binding);
  }

  for (const value of [
    recovered,
    recovered.prior_ledger.tickets,
    requireFixtureValue(recovered.successor_ledger.tickets.at(-1), 'last successor ticket').exclusive_resources,
    recoveryView,
    recoveryView.original,
    recoveryView.recovery,
  ])
    expect(Object.isFrozen(value)).toBe(true);

  if (extraTickets) {
    const failures = [recovered, recoveryView].map((value) => {
      try {
        canonicalJson(value);
      } catch (error) {
        return error instanceof Error ? error.message : '';
      }

      return '';
    });

    for (const message of failures) expect(message).toMatch(/node budget/);
  } else {
    expect(serializeFailedPrewriterRecoveryReceipt(recovered)).toBe(canonicalJson(recovered));
    expect(failedPrewriterRecoveryDigest(recovered)).toBe(canonicalJsonDigest(recovered));
    expect(configuredFrontierRecoveryViewDigest(recoveryView)).toBe(canonicalJsonDigest(recoveryView));
  }

  expect(configuredFrontierRecoveryViewDigest(recoveryView)).toMatch(/^[a-f0-9]{64}$/);
  const getter = { ...recovered };
  Object.defineProperty(getter, 'created_at', {
    enumerable: true,
    get: () => {
      throw Error('Getter must not execute');
    },
  });
  expect(() => serializeFailedPrewriterRecoveryReceipt(getter)).toThrow(/data properties/);

  for (const depth of [-1, -2, 0.5, Infinity, NaN, 64])
    expect(() => serializeFailedPrewriterRecoveryReceipt(recovered, depth)).toThrow(/root depth invalid/);

  const nestedValue = (depth: number) => {
    let nested: NestedContinuationValue = null;

    for (let index = 0; index < depth; index++) nested = { v: nested };

    return nested;
  };

  const malformedReceipt = { ...recovered, created_at: nestedValue(64) };
  expect(() => invokeUntrusted(serializeFailedPrewriterRecoveryReceipt, [malformedReceipt])).toThrow(/depth budget/);

  const malformedView = {
    ...recoveryView,
    recovery: { ...recovered, created_at: nestedValue(63) },
  };

  expect(() => invokeUntrusted(configuredFrontierRecoveryViewDigest, [malformedView])).toThrow(/depth budget/);
  const missingRecovery = { ...recoveryView, recovery: undefined };
  expect(() => invokeUntrusted(configuredFrontierRecoveryViewDigest, [missingRecovery])).toThrow();
  const recoveredJournal = requireFixtureValue(f.store.readWorkSessionJournal(f.identity), 'recovered journal');
  expect(acceptedContractSourceRevision(recoveredWork, recoveredJournal, recoveryView)).toBe(
    input.receipt.prior_work.binding.work_source_revision,
  );
  expect(acceptedContractSourceRevision(recoveredWork, recoveredJournal)).toBe(changed.digest);
  expect(() =>
    acceptedContractSourceRevision(recoveredWork, recoveredJournal, { ...recoveryView, recovery: null }),
  ).toThrow(h1 ? /protected same-attempt descendant/ : /configured code history does not preserve its successor/);
  expect(() =>
    acceptedContractSourceRevision(
      recoveredWork,
      { ...recoveredJournal, state: { ...recoveredJournal.state, run_id: 'foreign-run' } },
      recoveryView,
    ),
  ).toThrow(/original admission/);
  expect(recovered.prior_journal).toEqual(failed);
  expect(recovered.successor_journal.completed).toEqual(input.receipt.prior_journal.completed);
  expect(recovered.rights_granted).toBe(false);
  expect(recovered.successor_journal.items.every((item) => item.issue_id === null && item.observation === null)).toBe(
    true,
  );
  expect(
    recovered.successor_journal.items.every(
      (item) => !failed.items.some((prior) => prior.request.action_id === item.request.action_id),
    ),
  ).toBe(true);
  expect(
    requireFixtureValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'delivered continuation').items.map(
      (item) => item.request,
    ),
  ).toEqual(recovered.successor_journal.items.map((item) => item.request));
  const priorRunId = requireFixtureValue(input.receipt.prior_work.execution.run_id, 'prior work run id');

  const currentEngine = readConfiguredContinuationSessionEngineSnapshot(
    {
      ...input.prewriterBinding,
      context: { ...input.prewriterBinding.context, scope_digest: changed.digest },
      runId: priorRunId,
    },
    input.receipt,
    recovered,
    recoveryView.runtimeCodeContinuations,
  );

  expect(currentEngine.status).toBe('suspended');
  expect(currentEngine.run_id).toBe(priorRunId);
  expect(currentEngine.requests).toEqual(recovered.successor_journal.items.map((item) => item.request));

  const firstFailedItem = requireFixtureValue(failed.items[0], 'first failed wave item'),
    firstFailedObservation = requireFixtureValue(firstFailedItem.observation, 'first failed observation');

  const session = new MastraSessionLedger(f.db, workspaceId, config, root, f.store);
  const readArchive = spyOn(f.store, 'findArchivedReportedObservation');

  try {
    expect(session.retrieveReportedObservation(f.identity.work_id, 1, firstFailedObservation)).toMatchObject({
      snapshot: { version: recovered.journal_version, state: recovered.successor_journal },
      item: firstFailedItem,
    });
    expect(readArchive).toHaveBeenCalledTimes(1);
  } finally {
    readArchive.mockRestore();
  }

  const malformedObservation = {
    ...firstFailedObservation,
    summary: 'changed archived report',
  };

  expect(() =>
    invokeUntrusted(f.store.findArchivedReportedObservation.bind(f.store), [
      f.identity.work_id,
      1,
      malformedObservation,
    ]),
  ).toThrow();
  const recordedTransition = request.sourceTransition.transition;

  if (recordedTransition.schema !== 'ConfiguredRuntimeEndpointTransition/v1')
    throw new Error('Fixture expected the current configured endpoint transition');

  const recordedInput = {
    schema: 'FailedPrewriterTransitionInput/v1',
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: request.nativeSessionHandle,
    recovery_id: request.recovery_id,
    sourceTransitionId: request.sourceTransition.operation_id,
    parentManifestRef: recordedTransition.parent_manifest_ref,
    successorManifestRef: recordedTransition.successor_manifest_ref,
    systemUpdateRef: recordedTransition.system_update_ref,
    sourceCorrectionRef: recordedTransition.source_correction_ref,
  };

  const requestPath = '.agent/failed-transition-retry.json';

  const after = f.store.readHostStateSnapshot(f.identity),
    afterJournal = requireFixtureValue(f.store.readWorkSessionJournal(f.identity), 'post-recovery journal');

  const transitionArgs = (mode: string) => ['--mode', mode, '--project-root', root, '--request', requestPath];

  const replayRecorded = (mode: string) => {
    const recordedRequestInput = { ...recordedInput };

    if (mode === 'apply') Object.assign(recordedRequestInput, { request });
    writeFileSync(path.join(root, requestPath), canonicalJson(recordedRequestInput));

    return transitionFailedPrewriter(transitionArgs(mode));
  };

  for (const mode of ['status', 'inspect', 'apply']) {
    const status = replayRecorded(mode);
    expect(status.status).toBe('failed_prewriter_transition_recorded');

    if (status.status !== 'failed_prewriter_transition_recorded')
      throw new Error('fixture expected the recorded transition result');
    expect(status.effects_reissued).toBe(false);
    expect(status.request).toEqual(request);
    expectStoredState(after, afterJournal);
  }

  const prepare = (field: string | null) => {
    const change = field === null ? {} : { [field]: 'foreign' };
    writeFileSync(path.join(root, requestPath), canonicalJson({ ...recordedInput, request, ...change }));

    return transitionArgs('apply');
  };

  writeFileSync(
    path.join(root, requestPath),
    canonicalJson({ ...recordedInput, request: { ...request, recovery_id: 'foreign' } }),
  );
  expect(() => transitionFailedPrewriter(transitionArgs('apply'))).toThrow(/recorded recovery intent differs/);
  expectStoredState(after, afterJournal);

  if (extraTickets === 0) checkRetries({ prepare, expectUnchanged: () => expectStoredState(after, afterJournal) });

  writeFileSync(path.join(root, requestPath), canonicalJson(recordedInput));

  const dispatched: unknown = await runAgent(['--transition-failed-prewriter', 'true', ...transitionArgs('status')]);

  if (!isPlainRecord(dispatched)) throw new Error('Fixture CLI dispatch returned no public result record');
  expect(dispatched.status).toBe('failed_prewriter_transition_recorded');
  expect(dispatched.effects_reissued).toBe(false);
  expect(dispatched.request).toEqual(request);
  expectStoredState(after, afterJournal);

  const invalidRecoveryCases: readonly ((value: FailedPrewriterRecoveryReceipt) => FailedPrewriterRecoveryReceipt)[] = [
    (value) => ({
      ...value,
      successor_work: {
        ...value.successor_work,
        lifecycle: { ...value.successor_work.lifecycle, phase: 'EXECUTE' },
      },
    }),
    (value) => ({
      ...value,
      successor_journal: {
        ...value.successor_journal,
        items: value.successor_journal.items.map((item, index) =>
          index === 0
            ? { ...item, observation: requireFixtureValue(failed.items[0]?.observation, 'failed observation') }
            : item,
        ),
      },
    }),
    (value) => ({ ...value, successor_ledger: { ...value.successor_ledger, notices: [{}] } }),
    (value) => ({
      ...value,
      successor_journal: { ...value.successor_journal, items: value.successor_journal.items.slice(0, -1) },
    }),
  ];

  for (const mutate of invalidRecoveryCases) {
    const changed = mutate(recovered);

    const invalid: FailedPrewriterRecoveryReceipt = {
      ...changed,
      work_version: { ...changed.work_version, digest: canonicalJsonDigest(changed.successor_work) },
      ledger_version: { ...changed.ledger_version, digest: canonicalJsonDigest(changed.successor_ledger) },
      journal_version: { ...changed.journal_version, digest: canonicalJsonDigest(changed.successor_journal) },
    };

    expect(() => validateFailedPrewriterRecoveryReceipt(invalid)).toThrow();
  }

  let issued = session.issueWave(f.identity.work_id, 1, afterJournal.version);
  const evidence_ref = '.agent/recovered-fixture-evidence.md';
  writeFileSync(
    path.join(root, evidence_ref),
    'Synthetic current Source preparation for the recovery bridge regression.\n',
  );

  const observations: SessionBridgeObservation[] = issued.state.items.map((item, index) => {
    const kind = item.request.role === 'source-planner' ? 'source_plan' : 'implementation_policy';
    const agent_id = `fixture:recovered-prewriter-${index}`;

    const mechanics =
      kind === 'source_plan'
        ? ['scope_acceptance_trace', 'verification_rollback']
        : ['root_cause_owner', 'affected_callers', 'existing_primitives'];

    const summary = canonicalJson({
      schema: 'LifecyclePreparationObservation/v1',
      record_id: `recovered-${index}`,
      kind,
      work_id: f.identity.work_id,
      attempt: 1,
      source_revision: changed.digest,
      scope_id: recoveredWork.binding.scope_id,
      config_digest: recoveredWork.binding.config_digest,
      ac_ids: recoveredWork.binding.ac_ids,
      status: 'pass',
      observer_id: agent_id,
      observed_at: new Date().toISOString(),
      evidence_refs: [evidence_ref],
      gaps: [],
      observations: mechanics.map((mechanic) => ({
        mechanic,
        actual: 'Fixture current preparation observed',
        evidence_ref,
      })),
    });

    return {
      schema: 'VidaSessionObservation/v1',
      action_id: item.request.action_id,
      issue_id: requireFixtureValue(item.issue_id, `issue id for ${item.request.action_id}`),
      agent_id,
      tool_call_ref: `fixture:recovered-${index}`,
      status: 'reported_complete',
      summary,
      output_digest: canonicalJsonDigest(summary),
      evidence_refs: [evidence_ref],
    };
  });
  // This isolates physical engine continuation; native endpoint/admission is a separate qualification boundary.

  const reportedJournal: MastraSessionLedgerState = {
    ...issued.state,
    items: issued.state.items.map((item, index) => ({
      ...item,
      observation: requireFixtureValue(observations[index], `bridge observation ${index}`),
    })),
  };

  f.db
    .query(
      'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .run(
      issued.version.revision + 1,
      canonicalJson(reportedJournal),
      canonicalJsonDigest(reportedJournal),
      workspaceId,
      f.identity.work_id,
    );

  const advanced = resumeFrontierBridgeFixture({
    root,
    workspaceId,
    identity: f.identity,
    context: { ...input.prewriterBinding.context, scope_digest: changed.digest },
    selection: input.prewriterBinding.selection,
    observations,
    runId: requireFixtureValue(input.receipt.prior_journal.run_id, 'prior journal run id'),
  });

  expect(advanced.before.run_id).toBe(input.receipt.prior_journal.run_id);
  expect(advanced.before.requests).toEqual(recovered.successor_journal.items.map((item) => item.request));
  expect(advanced.after.run_id).toBe(input.receipt.prior_journal.run_id);
  expect(advanced.after.step_id).toBe('wave-2');
  expect(advanced.after.requests.map((item) => item.role)).toEqual(['developer-orchestrator']);
  expect(
    advanced.after.requests.every((item) => !failed.items.some((prior) => prior.request.action_id === item.action_id)),
  ).toBe(true);
  expect(advanced.restart).toEqual(advanced.after);
  expect(advanced.retained).toEqual(input.receipt);
  expect(f.store.readFailedPrewriterRecoveryReceipt(f.identity, 1)).toEqual(recovered);
  expect(f.store.findArchivedReportedObservation(f.identity.work_id, 1, firstFailedObservation)).toEqual(
    firstFailedItem,
  );
  const reopenedDb = new Database(databasePath, { readonly: true, strict: true });

  try {
    const reopened = new HostStateStore(reopenedDb, workspaceId, undefined, undefined, undefined, undefined, root);
    expect(reopened.readFailedPrewriterRecoveryReceipt(f.identity, 1)).toEqual(recovered);
    expect(reopened.readConfiguredFrontierRecoveryView(f.identity, 1)).toEqual(recoveryView);
    expect(
      requireFixtureValue(reopened.readHostStateSnapshot(f.identity).work, 'reopened recovered work').binding,
    ).toEqual(recovered.successor_work.binding);
  } finally {
    reopenedDb.close(true);
  }

  if (h1) {
    const h2 = seedQualifiedCodeReaderHop(f, 'H2');

    const adopted = requireFixtureValue(
      f.store.readConfiguredFrontierRecoveryView(f.identity, 1),
      'adopted configured-frontier recovery view',
    );

    expect(adopted.runtimeCodeContinuations).toEqual([h1, h2]);
    expect(effectiveConfiguredFrontier(adopted).currentBinding.runtime_code_digest).toBe(
      h2.request.currentRuntimeCodeDigest,
    );
    expect(f.store.readDeliveredWorkContinuationReceipt(f.identity, 1)).toEqual(input.receipt);
    expect(f.store.readDeliveredWorkContinuation(f.identity, 1)).toBeNull();

    const adoptedHost = f.store.readHostStateSnapshot(f.identity),
      adoptedJournal = f.store.readWorkSessionJournal(f.identity);

    for (const mode of ['status', 'inspect', 'apply']) {
      expect(replayRecorded(mode).status).toBe('failed_prewriter_transition_recorded');
      expectStoredState(adoptedHost, adoptedJournal);
    }

    expect(
      acceptedContractSourceRevision(
        requireFixtureValue(f.store.readHostStateSnapshot(f.identity).work, 'adopted host work'),
        requireFixtureValue(f.store.readWorkSessionJournal(f.identity), 'adopted host journal'),
        adopted,
      ),
    ).toBe(input.receipt.prior_work.binding.work_source_revision);
    expectOriginalReceipt(originalBytes);
  }
};

const ownerRecovery = async () => {
  const hostFixture = configuredFrontierRepairHostRoot();
  const { root, workspaceId, input, intakePath } = hostFixture;
  let receipt = input.receipt;

  const prior = receipt.prior_work,
    successor = receipt.successor_work;

  const authorizationPath = '.agent/source-authority.json';

  const authority = {
    schema: 'LocalSourceWriteAuthorization/v1',
    action: 'source.write',
    user_instruction_ref: receipt.request.originalRequestPointer,
    work_id: receipt.request.identity.work_id,
    attempt: 1,
    scope_digest: prior.binding.work_source_revision,
    config_digest: prior.binding.config_digest,
    workflow_id: prior.binding.workflow_id,
    stage_ids: ['develop_task'],
    implementation_paths: prior.binding.implementation_paths,
    native_session_handle: receipt.request.nativeSessionHandle,
  };

  const authorityBytes = Buffer.from(canonicalJson(authority));
  writeFileSync(path.join(root, authorizationPath), authorityBytes);
  const decodedIntake: unknown = JSON.parse(readFileSync(path.join(root, intakePath), 'utf8'));

  if (!isPlainRecord(decodedIntake)) throw new Error('Fixture intake is not an object');
  const intake = decodedIntake;
  const intakeBytes = Buffer.from(canonicalJson({ ...intake, source_authorization_path: authorizationPath }));
  writeFileSync(path.join(root, intakePath), intakeBytes);

  const approval: WorkState['lifecycle']['references'][number] = {
    schema: 'LifecycleArtifactReference/v1',
    kind: 'execution_approval',
    artifact_schema: 'LocalSourceWriteAuthorization/v1',
    record_id: authority.user_instruction_ref,
    path: authorizationPath,
    sha256: createHash('sha256').update(authorityBytes).digest('hex'),
    source_revision: prior.binding.work_source_revision,
    scope_id: prior.binding.scope_id,
    ac_ids: prior.binding.ac_ids,
    generation: null,
    implementation_fingerprint: null,
    delivery_cycle_id: null,
    principal: 'local-session:' + canonicalJsonDigest(receipt.request.nativeSessionHandle),
    decision: 'approved',
    disposition: 'current',
  };

  const workWithApproval = (work: WorkState): WorkState => ({
    ...work,
    artifacts: work.artifacts.map((item) =>
      item.artifact_id === 'local-session-intake'
        ? { ...item, sha256: createHash('sha256').update(intakeBytes).digest('hex') }
        : item,
    ),
    lifecycle: { ...work.lifecycle, references: [approval] },
  });

  const priorWork = workWithApproval(prior),
    successorWork = workWithApproval(successor),
    priorWorkVersion = { revision: priorWork.revision, digest: canonicalJsonDigest(priorWork) },
    workVersion = { revision: successorWork.revision, digest: canonicalJsonDigest(successorWork) },
    request = { ...receipt.request, expectedWork: priorWorkVersion };

  receipt = {
    ...receipt,
    prior_work: priorWork,
    prior_work_version: priorWorkVersion,
    successor_work: successorWork,
    work_version: workVersion,
    request,
    request_digest: canonicalJsonDigest(request),
    authorization: { ...receipt.authorization, request_digest: canonicalJsonDigest(request) },
  };
  input.receipt = receipt;
  const { f, databasePath, writeFailedJournal, expectOriginalReceipt } = await openPrewriterHost(hostFixture);
  const ledger = mutableCoordinationLedger(receipt.successor_ledger);

  const expiry = new Date(Date.now() - 1000).toISOString();

  const activeTicket = requireFixtureValue(
      ledger.tickets.find((item) => item.status === 'active'),
      'active ticket',
    ),
    activeClaim = requireFixtureValue(
      ledger.claims.find((item) => item.status === 'active'),
      'active claim',
    );

  activeTicket.expires_at = expiry;
  activeClaim.lease_expires_at = expiry;

  const updatedJournal = failedFrontierJournalFixture(
    receipt.successor_journal,
    'Known readonly fixture gap',
    'fixture:reviewer',
    'fixture:result',
  );

  f.db
    .query("UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='ledger'")
    .run(canonicalJson(ledger), canonicalJsonDigest(ledger), workspaceId);
  writeFailedJournal(updatedJournal);
  f.db.exec('CREATE TABLE fixture_host_size (padding BLOB)');
  f.db.exec('INSERT INTO fixture_host_size VALUES (zeroblob(9437184))');
  f.db.exec('DROP TABLE fixture_host_size');
  f.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  expect(statSync(databasePath).size).toBeGreaterThan(8 * 1024 * 1024);

  const before = f.store.readHostStateSnapshot(f.identity),
    originalBytes = canonicalJson(receipt);

  const requestPath = '.agent/owner-recovery-request.json',
    file = path.join(root, requestPath);

  writeFileSync(
    file,
    canonicalJson({
      schema: 'FailedPrewriterOwnerRecoveryRequest/v1',
      identity: f.identity,
      attempt: 1,
      nativeSessionHandle: receipt.request.nativeSessionHandle,
    }),
  );

  const bundle = path.join(runtimeRoot, 'packages/agent'),
    budget = executionBudget(60_000);

  const invoke = (mode: string, status: number) => {
    const result = boundedSpawnSync(
      spawnSync,
      process.execPath,
      [
        path.join(bundle, 'bin/run.ts'),
        '--recover-failed-prewriter-owner',
        'true',
        '--mode',
        mode,
        '--project-root',
        root,
        '--request',
        requestPath,
      ],
      {
        cwd: root,
        env: pinnedEnvironment(process.execPath, process.env, bundle),
        windowsHide: true,
        encoding: 'utf8',
        budget,
      },
      'public failed prewriter owner recovery',
    );

    expect(result.error).toBeUndefined();
    expect(result.signal).toBeNull();
    expect(result.status).toBe(status);

    if (status !== 0) expect(result.stdout).toBe('');
    const output = status === 0 ? result.stdout : result.stderr;

    if (!isStringValue(output)) throw new Error('Fixture CLI response has no UTF-8 text output');
    const parsed: unknown = JSON.parse(output);

    if (!isPlainRecord(parsed)) throw new Error('Fixture CLI response is not an object');

    if (mode === 'inspect') {
      if (!isPlainRecord(parsed.request)) throw new Error('Fixture CLI response has no request record');
    } else if (status !== 0) {
      expect(parsed).toMatchObject({ schema: 'VidaAgentRunResult/v1', status: 'blocked' });
    }

    return parsed;
  };

  const inspected = invoke('inspect', 0);

  if (!isPlainRecord(inspected.request)) throw new Error('Fixture CLI request is not an object');
  const inspectedRequest = inspected.request;
  expect(inspected.status).toBe('failed_prewriter_owner_recovery_ready');
  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  writeFileSync(file, canonicalJson({ ...inspectedRequest, nativeSessionHandle: 'foreign' }));
  expect(invoke('apply', 1)).toMatchObject({ schema: 'VidaAgentRunResult/v1', status: 'blocked' });
  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
  writeFileSync(file, canonicalJson(inspectedRequest));
  expect(invoke('apply', 0)).toMatchObject({
    status: 'failed_prewriter_owner_recovered',
    rights_granted: false,
    failed_reports_preserved: true,
    source_bindings_changed: false,
  });
  expect(requireFixtureValue(f.store.readWorkSessionJournal(f.identity), 'recovered journal').state).toEqual(
    updatedJournal,
  );
  expect(requireFixtureValue(f.store.readHostStateSnapshot(f.identity).work, 'recovered work').binding).toEqual(
    requireFixtureValue(before.work, 'before work').binding,
  );
  expectOriginalReceipt(originalBytes);
  const current = f.store.readHostStateSnapshot(f.identity);
  expect(invoke('apply', 1).status).toBe('blocked');
  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(current);
};

const recoveryBasis = () => {
  const fixture = configuredFrontierRepairFixture(true),
    original = fixture.receipt;

  const work = original.successor_work,
    ledger = mutableCoordinationLedger(original.successor_ledger),
    now = Date.now();

  const lease = requireFixtureValue(work.lease, 'successor work lease'),
    ticket = requireFixtureValue(
      ledger.tickets.find((item) => item.ticket_id === lease.ticket_id),
      'successor ticket',
    ),
    claim = requireFixtureValue(
      ledger.claims.find((item) => item.ticket_id === ticket.ticket_id && item.status === 'active'),
      'successor claim',
    );

  ticket.expires_at = claim.lease_expires_at = new Date(now - 1000).toISOString();

  const journal: MastraSessionLedgerState = {
    ...original.successor_journal,
    items: original.successor_journal.items.map((item, index) => {
      const issue_id = randomUUID(),
        summary = JSON.stringify({ status: 'gap', message: 'packet missing' });

      return {
        ...item,
        issue_id,
        observation: {
          schema: 'VidaSessionObservation/v1',
          action_id: item.request.action_id,
          issue_id,
          agent_id: 'fixture:readonly',
          tool_call_ref: 'fixture:prewriter-' + index,
          status: 'reported_failed',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: ['fixture:packet-gap'],
        },
      };
    }),
  };

  const input = { original, work, ledger, journal, nativeSessionHandle: original.request.nativeSessionHandle, now };

  const originalBytes = canonicalJson(original),
    failedBytes = canonicalJson(journal);

  expect(() => validateFailedPrewriterRecoveryBasis(input)).not.toThrow();
  expect(ticket.exclusive_resources.some((item) => item.startsWith('file:'))).toBe(true);
  expect(canonicalJson(original)).toBe(originalBytes);
  expect(canonicalJson(journal)).toBe(failedBytes);

  const changeFirst = (change: (item: (typeof journal.items)[number]) => object) => ({
    ...input,
    journal: { ...journal, items: journal.items.map((item, index) => (index === 0 ? change(item) : item)) },
  });

  const changeSecondTicket = (change: (ticket: (typeof ledger.tickets)[number]) => object) => ({
    ...input,
    ledger: { ...ledger, tickets: ledger.tickets.map((item, index) => (index === 1 ? change(item) : item)) },
  });

  const invalidBasisCases = [
    changeFirst((item) => ({ ...item, observation: null })),
    changeFirst((item) =>
      item.observation ? { ...item, observation: { ...item.observation, status: 'reported_complete' } } : item,
    ),
    changeFirst((item) =>
      item.observation ? { ...item, observation: { ...item.observation, output_digest: '0'.repeat(64) } } : item,
    ),
    changeFirst((item) => ({ ...item, host_reservation: {} })),
    changeFirst((item) => ({ ...item, research_activation: {} })),
    { ...input, work: { ...work, execution: { ...work.execution, assignment_attempts: [{}] } } },
    { ...input, nativeSessionHandle: 'foreign' },
    changeSecondTicket((item) => ({ ...item, expires_at: new Date(now + 1000).toISOString() })),
    changeSecondTicket((item) => ({ ...item, exclusive_resources: item.exclusive_resources.slice(0, -1) })),
    {
      ...input,
      ledger: {
        ...ledger,
        claims: [
          ...ledger.claims,
          { ...requireFixtureValue(ledger.claims[1], 'claim for foreign-owner case'), ticket_id: 'foreign' },
        ],
      },
    },
    {
      ...input,
      ledger: {
        ...ledger,
        tickets: [
          ...ledger.tickets,
          {
            ...requireFixtureValue(ledger.tickets[1], 'ticket for queued-owner case'),
            ticket_id: 'queued',
            status: 'queued',
          },
        ],
      },
    },
    { ...input, journal: { ...journal, completed: [] } },
    changeFirst((item) => ({ ...item, request: { ...item.request, role: 'developer-orchestrator' } })),
    {
      ...input,
      work: { ...work, execution: { ...work.execution, run_id: 'foreign-run' } },
      journal: { ...journal, run_id: 'foreign-run' },
    },
  ];

  for (const invalid of invalidBasisCases) {
    expect(() => invokeUntrusted(validateFailedPrewriterRecoveryBasis, [invalid])).toThrow();
  }
};

export { failedWave, ownerRecovery, recoveryBasis };
