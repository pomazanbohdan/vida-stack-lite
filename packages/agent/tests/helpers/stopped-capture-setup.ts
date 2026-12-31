import { installLedgerRolloverSchemaOnCopy, ledgerDrainActive } from '../../src/config/host-ledger-rollover-schema.ts';
import { writeFixtureLedger } from './ledger-rollover-fixture.ts';
import { expectRejection } from './expect-rejection.ts';
import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { requireSafeRepositoryAccess } from '../../src/config/safe-repository-access.ts';
import { closeWorkspaceDatabaseWithAdmission } from '../../src/config/storage-read-admission.ts';
import { snapshotDeclaredSources } from '../../src/orchestration/scoped-source-snapshot.ts';
import { openHostStateDatabase } from '../../src/host-state.ts';
import type { RetiredSourceCaptureRequest } from '../../src/host-state.ts';
import { sessionHandoffDatabaseRelativePath } from '../../src/config/project-paths.ts';
import { containedControllerFixture, containedSetupTimeoutMs } from '../contained-controller-fixture.ts';
import * as bunCommands from '../../bin/bun.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { coordinationLedgerJson, coordinationLedgerDigest } from '../../src/contracts/envelopes.ts';
import { createHistoricalResearchFixture } from './historical-research-fixture.ts';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { activeConsumerRoots, bundle } from './stopped-capture-custody.ts';
import {
  required,
  currentJournal,
  completeHost,
  writeJson,
  publicRun,
  at,
  workflowReservation,
} from './stopped-capture-contracts.ts';
import { fixture } from './stopped-capture-fixture.ts';

const setupCleanup = async () => {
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
};

const retainOutput = async () => {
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

  const command = spyOn(bunCommands, 'boundedSpawnSync').mockImplementation((_spawn, _executable, args, options) => {
    const driver = args.at(-1);

    if (!driver?.endsWith('prepare.mjs')) throw new Error('Unexpected inert fixture command.');
    expect(options.budget?.remaining()).toBeLessThan(containedSetupTimeoutMs);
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
};

type RetirementFixture = Awaited<ReturnType<typeof fixture>>;

function retiredCaptureArgs(f: RetirementFixture, requestRef: string) {
  return [
    '--capture-retired-source',
    'true',
    '--project-root',
    f.root,
    '--native-session-handle',
    f.input.nativeSessionHandle,
    '--request',
    requestRef,
  ];
}

function retireWithEarlierPeers(f: RetirementFixture) {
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
  expect(original.ledger.tickets.find((entry) => entry.ticket_id === noEffectAttempt.lease.ticket_id)).toMatchObject({
    generation: noEffectAttempt.reconciliation?.retry_lease?.generation,
  });

  const targetTicket = required(
    original.ledger.tickets.find((ticket) => ticket.ticket_id === original.work.lease?.ticket_id),
    'Original Source ticket',
  );

  const earlierWaiter = required(
    f.earlierTickets.find((ticket) => ticket.status === 'queued'),
    'Earlier disjoint queued Source waiter',
  );

  const earlierOwner = required(
    f.earlierTickets.find((ticket) => ticket.status === 'active' && ticket.active_resources.includes('file:AGENTS.md')),
    'Earlier disjoint Source owner',
  );

  expect(earlierWaiter.sequence).toBeLessThan(targetTicket.sequence);
  expect(earlierWaiter.exclusive_resources).toContain('file:AGENTS.md');
  expect(
    earlierWaiter.exclusive_resources.some((resource) => targetTicket.exclusive_resources.includes(resource)),
  ).toBe(false);
  expect(
    f.earlierClaims.find((claim) => claim.ticket_id === earlierOwner.ticket_id && claim.status === 'active')?.resources,
  ).toEqual(earlierOwner.active_resources);

  for (const [field, error] of [
    ['expectedWork', 'state compare-and-swap conflict'],
    ['expectedJournal', 'interrupted Source retirement journal CAS changed'],
  ] as const) {
    const version = request[field];
    const denied = { ...request, [field]: { ...version, revision: version.revision + 1 } };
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

  return { retirement, noEffectAttempt, readonlyPreparation };
}

function checkHistoricalSource(f: RetirementFixture) {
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

  const refusals: readonly [Partial<typeof historicalRead>, string][] = [
    [{ attempt: 0 }, 'historical task source read context is invalid'],
    [{ attempt: 2 }, 'historical task source original journal is missing or changed'],
    [{ threadId: 'foreign-owner' }, 'historical task source original owner differs'],
    [{ paths: [] }, 'historical task source paths differ from original fingerprint scope'],
    [
      { identity: { ...f.identity, repository_id: 'foreign-historical-repository' } },
      'historical task source canonical Host root differs',
    ],
  ];

  for (const [change, message] of refusals)
    expect(() => f.store.snapshotHistoricalTaskSourceSources({ ...historicalRead, ...change })).toThrow(message);

  expect(() =>
    f.ledger
      .sessionProducerBinding()
      .database.transaction(() => f.store.snapshotHistoricalTaskSourceSources(historicalRead))
      .deferred(),
  ).toThrow('historical task source read context is invalid');
  expect(f.inspect()).toEqual(historicalBefore);
  expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBeforeRead);
}

function captureAfterRollback(f: RetirementFixture, retirement: ReturnType<RetirementFixture['retireOwner']>) {
  const c = f.retiredCaptureInput(retirement),
    before = f.inspect(),
    ddl = f.ddl(),
    journalBefore = currentJournal(f.ledger, 'stopped', 1),
    incomplete = { ...c.operation, attributions: [] };

  for (const invalid of [
    { active_source_writer_ids: '' },
    { active_source_writer_ids: { length: 0 } },
    { active_source_writer_ids: ['still-writing'] },
    { later_grants: null },
    { later_grants: [null] },
  ]) {
    const terminalEvidence = Object.assign({}, c.operation.terminalEvidence, invalid);
    expect(() =>
      f.store.captureRetiredSourceObservation({
        ...c.operation,
        terminalEvidence,
        verifyCurrent() {
          throw new Error('invalid terminal evidence reached verification');
        },
      }),
    ).toThrow('retired-source terminal caller evidence');
  }

  expect(f.inspect()).toEqual(before);
  expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);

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

  return c;
}

async function refuseMalformedRetirement(f: RetirementFixture) {
  const retirement = f.retireOwner(),
    c = f.retiredCaptureInput(retirement),
    before = f.inspect(),
    malformedRequestRef = '.agent/work/stopped/malformed-retired-capture.json';

  const malformedArgs = retiredCaptureArgs(f, malformedRequestRef);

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
        const capture = f.store.captureRetiredSourceObservation.bind(f.store);

        if (!isFunctionValue(capture)) throw new Error('captureRetiredSourceObservation is unavailable');
        // @ts-expect-error The public boundary must reject a forged non-null final_message_id.
        capture(malformedRequest);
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

  return retirement;
}

function withRetirementRowFault(check: () => void, restore: () => undefined) {
  let primary: { error: unknown } | undefined;

  try {
    check();
  } catch (error) {
    primary = { error };
    throw error;
  } finally {
    completeOwnedCleanup([restore], primary);
  }
}

async function checkOverlappingWriter(f: RetirementFixture, retirement: ReturnType<RetirementFixture['retireOwner']>) {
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
    request = { ...fresh.operation, terminalEvidence, verifyCurrent: fresh.verifyCurrent };

  const missingGrantEvidence = 'later Source grant lacks its exact terminal Host and Journal evidence';

  function checkLaterGrants() {
    const incomplete = 'original writes, later grants or active Source ownership are incomplete';

    const denials: readonly [typeof terminalEvidence.later_grants, string][] = [
      [[], incomplete],
      [[{ ...grant, claim_id: 'foreign-claim' }], incomplete],
      [[{ ...grant, actor_id: 'foreign-actor' }], missingGrantEvidence],
      [[{ ...grant, host_attempt_id: canonicalJsonDigest('foreign-later-attempt') }], missingGrantEvidence],
      [[{ ...grant, evidence_ref: 'local:foreign-evidence' }], missingGrantEvidence],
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
  }

  function refuseChangedWitness() {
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

    const changeDigest = (before: string, after: string) =>
      updateLaterDigest.run(
        after,
        f.workspace,
        overlap.identity.work_id,
        laterJournalRow.revision,
        laterJournalRow.payload,
        before,
      ).changes;

    const readHostRows = () => db.query('SELECT * FROM agent_host_state ORDER BY workspace_id,kind,id').all();

    const readJournalRows = () =>
      db.query('SELECT * FROM agent_host_mastra_session_ledger ORDER BY workspace_id,work_id,attempt').all();

    let witnessChanged = false;

    withRetirementRowFault(
      () => {
        witnessChanged = changeDigest(laterJournalRow.digest, invalidDigest) === 1;
        expect(witnessChanged).toBe(true);
        const hostRows = readHostRows();
        const journalRows = readJournalRows();
        expect(() => f.store.captureRetiredSourceObservation(request)).toThrow(missingGrantEvidence);
        expect(db.inTransaction).toBe(false);
        expect(readHostRows()).toEqual(hostRows);
        expect(readJournalRows()).toEqual(journalRows);
        expect(f.ddl()).toEqual(ddlBefore);
      },
      () => {
        if (witnessChanged) expect(changeDigest(invalidDigest, laterJournalRow.digest)).toBe(1);
      },
    );
  }

  function refuseReorderedLedger() {
    const readLedger = () =>
      db
        .query<{ revision: number; payload: string; digest: string }, [string]>(
          "SELECT revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='ledger' AND id='shared'",
        )
        .get(f.workspace);

    const ledgerRow = required(readLedger(), 'Retired capture original Ledger row');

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

    const changed = {
      payload: coordinationLedgerJson(reorderedLedger),
      digest: coordinationLedgerDigest(reorderedLedger),
    };

    const updateLedger = db.query(
      "UPDATE agent_host_state SET payload=?,digest=? WHERE workspace_id=? AND kind='ledger' AND id='shared' AND revision=? AND payload=? AND digest=?",
    );

    const replaceLedger = (before: { payload: string; digest: string }, after: { payload: string; digest: string }) =>
      updateLedger.run(after.payload, after.digest, f.workspace, ledgerRow.revision, before.payload, before.digest)
        .changes;

    expect(replaceLedger(ledgerRow, changed)).toBe(1);

    withRetirementRowFault(
      () => {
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
        ).toThrow(missingGrantEvidence);
        expect(f.inspect()).toEqual(reorderedWorkspace);
        expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);
        expect(f.ddl()).toEqual(ddlBefore);

        expect(readLedger()).toEqual({ ...ledgerRow, ...changed });
      },
      () => {
        expect(replaceLedger(changed, ledgerRow)).toBe(1);
      },
    );
  }

  checkLaterGrants();
  const db = f.ledger.sessionProducerBinding().database;

  for (const probe of [refuseChangedWitness, refuseReorderedLedger]) {
    probe();
    expect(f.inspect()).toEqual(releasedBefore);
    expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(journalBefore);
  }

  const open = released.ledger.tickets.filter((ticket) =>
    ['active', 'queued', 'ready_for_handoff'].includes(ticket.status),
  ).length;

  installLedgerRolloverSchemaOnCopy(db, createHash('sha256').update(db.serialize()).digest('hex'));
  db.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(f.store.workspaceId);

  const expectedLedger = writeFixtureLedger(db, {
    ...released.ledger,
    revision: Number.MAX_SAFE_INTEGER - open - 1,
  });

  const atLimit = { ...request, expectedLedger };

  const captured = f.store.captureRetiredSourceObservation(atLimit),
    after = completeHost(captured.snapshot),
    capturedJournal = currentJournal(f.ledger, 'stopped', 1);

  expect(after.work.execution.status).toBe('suspended');
  expect(after.work.lease).toBeNull();
  expect(ledgerDrainActive(db, f.store.workspaceId)).toBe(true);
  expect(after.ledgerVersion).toEqual(expectedLedger);
  expect(after.ledger.tickets).toEqual(released.ledger.tickets);
  expect(after.ledger.claims).toEqual(released.ledger.claims);
  expect(
    after.work.execution.assignment_attempts.find((entry) => entry.attempt_id === originalObservation.host_attempt_id),
  ).toMatchObject({ status: 'completed', result: fresh.operation.observation });
  expect(at(capturedJournal.state.items, 0, 'Captured original retired issue').observation).toEqual(
    fresh.operation.observation,
  );
  expect(capturedJournal.state.source_scope).toEqual(f.source);
  expect(f.store.captureRetiredSourceObservation(atLimit)).toEqual(captured);
  expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(capturedJournal);
  expect(f.store.readHostStateSnapshot(peer.identity).work).toEqual(peerBefore.work);
  expect(currentJournal(f.ledger, peer.identity.work_id, 1)).toEqual(peerJournal);
  expect(readFileSync(path.join(f.root, 'disjoint.ts'), 'utf8')).toBe('Synthetic disjoint source');
}

function retireUncertainAttempt(f: RetirementFixture) {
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
  expect(required(request.authorization.approval, 'Original uncertain writer approval').status).toBe('commit_unknown');
  const retirement = f.retireOwner(request);
  expect(retirement.attempt_receipt.attempt).toEqual(uncertain.attempt);
  expect(retirement.attempt_receipt.workVersion).toEqual(completeHost(retirement.snapshot).workVersion);
  const retired = f.inspect();
  expect(f.retireOwner(request)).toEqual(retirement);
  expect(f.inspect()).toEqual(retired);
  expect(currentJournal(f.ledger, 'stopped', 1)).toEqual(originalJournal);

  return retirement;
}

export {
  setupCleanup,
  retainOutput,
  retireWithEarlierPeers,
  checkHistoricalSource,
  captureAfterRollback,
  retiredCaptureArgs,
  refuseMalformedRetirement,
  checkOverlappingWriter,
  retireUncertainAttempt,
};
