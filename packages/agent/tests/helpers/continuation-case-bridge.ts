import { seedOriginalFrontierEngine } from './original-frontier-engine-fixture.ts';
import {
  seedFrontierHostFixture,
  configuredFrontierRepairHostRoot,
  type MutableCoordinationClaim,
} from './configured-frontier-host-fixture.ts';
import { expect, spyOn } from 'bun:test';
import { Database } from 'bun:sqlite';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { CoordinationLedger, ContractReference, StateVersion, WorkState } from '../../src/host-state.ts';
import { retryPendingWorkspaceDatabaseCloses } from '../../src/config/workspace-database-raw.js';
import type { MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import {
  coordinationComponentJson,
  coordinationLedgerDigest,
  coordinationLedgerJson,
} from '../../src/contracts/envelopes.ts';
import { validateLifecycleAggregate } from '../../src/lifecycle/lifecycle-state.ts';
import { runQualifiedRuntimeCodeContinuation } from '../../bin/qualified-runtime-code-continuation.ts';
import { expectRejection } from './expect-rejection.ts';
import {
  continuationFixture,
  continuationRequestFor,
  fixtureContinuationPlan,
  fixtureWorkspace,
  retainContinuationFixtureRoot,
} from './delivered-work-continuation-fixture.ts';
import { runDeliveredWorkContinuationRepair } from '../../bin/repair-delivered-work-continuation.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import {
  isDatabaseClose,
  requireFixtureValue,
  requireFixturePayloadDigest,
  requireFixtureTextColumn,
  requireFixtureNumberColumn,
} from './continuation-case-checks.ts';
import { resumeFrontierBridgeFixture } from './continuation-case-frontier.ts';

async function openBridgeFixture({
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

  return { f, databasePath };
}

function frontierRepairArgs(root: string, repairId: string, workId: string, actionId: string) {
  const prefix = ['--kind', 'delivered-work-continuation', '--project-root', root, '--repair-id', repairId];

  const details = [
    '--actor',
    'fixture-owner',
    '--timestamp',
    '2026-10-08T00:00:00.000Z',
    '--projects',
    'agent',
    '--work-id',
    workId,
    '--attempt',
    '1',
    '--action-id',
    actionId,
  ];

  return { prefix, details };
}

async function expectAdmittedCloseFailure(
  root: string,
  { f, databasePath }: Awaited<ReturnType<typeof openBridgeFixture>>,
  closeError: Error,
  run: () =>
    | ReturnType<typeof runDeliveredWorkContinuationRepair>
    | ReturnType<typeof runQualifiedRuntimeCodeContinuation>,
  checkFailure: (failure: AggregateError) => void,
  message: string,
) {
  const originalClose: unknown = Object.getOwnPropertyDescriptor(Database.prototype, 'close')?.value;

  if (!isDatabaseClose(originalClose)) throw new Error('SQLite close method is unavailable');
  let closeFaultInjected = false;

  const closeSpy = spyOn(Database.prototype, 'close').mockImplementation(function (this: Database, force?: boolean) {
    if (!closeFaultInjected && this !== f.db && path.resolve(this.filename) === path.resolve(databasePath)) {
      closeFaultInjected = true;
      throw closeError;
    }

    originalClose.call(this, force);
  });

  let assertionFailed = false;
  let assertionFailure: unknown;

  try {
    let caught: unknown;

    try {
      await run();
    } catch (error) {
      caught = error;
    }

    expect(closeFaultInjected).toBe(true);
    expect(caught).toBeInstanceOf(AggregateError);

    if (!(caught instanceof AggregateError)) throw new Error('Expected primary and admitted-close failures');
    expect(caught.errors).toHaveLength(2);

    const cleanupError: unknown = caught.errors[1];
    checkFailure(caught);
    expect(cleanupError).toBeInstanceOf(AggregateError);

    if (!(cleanupError instanceof AggregateError)) throw new Error('Expected retained admitted-close failure');
    expect(cleanupError.errors).toEqual([closeError]);
  } catch (error) {
    assertionFailed = true;
    assertionFailure = error;
  } finally {
    closeSpy.mockRestore();
  }

  let cleanupFailed = false;
  let cleanupFailure: unknown;

  try {
    retryPendingWorkspaceDatabaseCloses();
  } catch (error) {
    cleanupFailed = true;
    cleanupFailure = error;
    retainContinuationFixtureRoot(root);
  }

  if (assertionFailed && cleanupFailed) throw new AggregateError([assertionFailure, cleanupFailure], message);

  if (assertionFailed) throw assertionFailure;

  if (cleanupFailed) throw cleanupFailure;
}

function captureBridgeState(f: Awaited<ReturnType<typeof continuationFixture>>) {
  const journalQuery =
    'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?';

  const readJournal = () => f.db.query(journalQuery).get(fixtureWorkspace, f.identity.work_id, 1);
  const before = f.store.readHostStateSnapshot(f.identity);
  const journalBefore = readJournal();

  return () => {
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    expect(readJournal()).toEqual(journalBefore);
  };
}

async function replayContinuationPlan(
  root: string,
  request: ReturnType<typeof continuationRequestFor>,
  continuationId: string,
) {
  const { runRuntimeCodeRebind } = await import('../../bin/runtime-code-rebind.ts');
  const plan = fixtureContinuationPlan(request);
  const directory = path.join(root, '.agent/work', plan.repair_id);
  mkdirSync(directory, { recursive: true });
  const file = path.join(directory, 'delivered-work-continuation-plan.v1.json');
  writeFileSync(file, JSON.stringify(plan), { flag: 'wx' });
  const args = ['--kind', 'runtime-code', '--project-root', root, '--repair-id', plan.repair_id, '--mode'];

  for (const mode of ['apply', 'resume']) {
    const response = await runRuntimeCodeRebind([...args, mode]);
    expect(response).toMatchObject({
      status: 'already_continued',
      plan_digest: plan.digest,
      continuation_id: continuationId,
      action: null,
      runtime_accepted: false,
      accepted_result: false,
    });

    if (request.action.kind === 'historical_terminal_review') {
      expect(response).toHaveProperty('retained_issue_id', request.action.capture.issue_id);
      expect(response).not.toHaveProperty('retained_unissued_action_id');
    } else {
      expect(response).toHaveProperty('retained_unissued_action_id', request.action.request.action_id);
      expect(response).not.toHaveProperty('retained_issue_id');
    }
  }

  writeFileSync(file, JSON.stringify({ ...plan, actor: 'changed-owner' }));
  await expectRejection(runRuntimeCodeRebind([...args, 'resume']), 'delivered continuation plan digest invalid');
}

const currentWave = async (proofKind: 'delivery' | 'normal' | 'normal-large' | 'normal-history') => {
  const fixture = configuredFrontierRepairHostRoot(
    proofKind === 'normal-large' || proofKind === 'normal-history' ? 'normal' : proofKind,
  );

  const { root, config, workspaceId, input } = fixture;

  try {
    // Another completed operation may advance the ledger after this work's release.
    const priorLedger = input.receipt.prior_ledger;
    const originalLedger = structuredClone(priorLedger);
    expect(coordinationLedgerJson(originalLedger)).toBe(canonicalJson(originalLedger));
    expect(coordinationLedgerDigest(originalLedger)).toBe(canonicalJsonDigest(originalLedger));
    priorLedger.revision += 1;
    priorLedger.tickets.push({
      ...requireFixtureValue(priorLedger.tickets[0], 'prior ledger ticket'),
      ticket_id: 'other-ticket',
      work_id: 'other-work',
      thread_id: 'other-thread',
      sequence: priorLedger.next_sequence++,
      claim_ids: ['other-claim'],
      exclusive_resources: ['file:other.ts'],
    });
    priorLedger.claims.push({
      ...requireFixtureValue(priorLedger.claims[0], 'prior ledger claim'),
      claim_id: 'other-claim',
      ticket_id: 'other-ticket',
      work_id: 'other-work',
      thread_id: 'other-thread',
      resources: ['file:other.ts'],
    });
    priorLedger.operations.push({
      ...requireFixtureValue(priorLedger.operations[0], 'prior ledger operation'),
      operation_id: 'unrelated-release',
      ticket_id: 'other-ticket',
      work_id: 'other-work',
      thread_id: 'other-thread',
      resources: ['file:other.ts'],
      from_ledger_revision: priorLedger.revision - 1,
      to_ledger_revision: priorLedger.revision,
    });

    if (proofKind === 'normal-large' || proofKind === 'normal-history') {
      // 223 small legal records exceed the old generic 10,000-node ceiling
      // within one Ledger. Keep the original composite-size bridge fixture.
      for (let index = 0; index < (proofKind === 'normal-history' ? 223 : 16); index++) {
        const resources =
          proofKind === 'normal-history'
            ? [`file:unrelated/${index}.ts`]
            : Array.from(
                { length: 64 },
                (_, resource) => `file:unrelated/${index}/${String(resource).padStart(3, '0')}.ts`,
              );

        const ticketId = 'unrelated-ticket-' + index,
          claimId = 'unrelated-claim-' + index,
          workId = 'unrelated-work-' + index;

        priorLedger.tickets.push({
          ...requireFixtureValue(priorLedger.tickets[0], 'prior ledger ticket'),
          ticket_id: ticketId,
          work_id: workId,
          thread_id: workId,
          sequence: priorLedger.next_sequence++,
          exclusive_resources: resources,
          claim_ids: [claimId],
        });
        priorLedger.claims.push({
          ...requireFixtureValue(priorLedger.claims[0], 'prior ledger claim'),
          claim_id: claimId,
          ticket_id: ticketId,
          work_id: workId,
          thread_id: workId,
          resources,
        });
        priorLedger.operations.push({
          ...requireFixtureValue(priorLedger.operations[0], 'prior ledger operation'),
          operation_id: 'unrelated-release-' + index,
          ticket_id: ticketId,
          work_id: workId,
          thread_id: workId,
          resources,
          from_ledger_revision: priorLedger.revision,
          to_ledger_revision: ++priorLedger.revision,
        });
      }
    }

    if (proofKind === 'normal-history') {
      expect(() => canonicalJson(priorLedger)).toThrow(/node budget/);
      expect(JSON.parse(coordinationLedgerJson(priorLedger))).toEqual(priorLedger);
    }

    const priorVersion = { revision: priorLedger.revision, digest: coordinationLedgerDigest(priorLedger) };
    const request = { ...input.receipt.request, expectedLedger: priorVersion };
    const requestDigest = canonicalJsonDigest(request);
    input.receipt = {
      ...input.receipt,
      prior_ledger_version: priorVersion,
      request,
      request_digest: requestDigest,
      authorization: { ...input.receipt.authorization, request_digest: requestDigest },
    };
    const { f } = await openBridgeFixture(fixture);

    const prior = input.receipt;

    const priorStateRows: readonly (
      | readonly ['work', WorkState, StateVersion]
      | readonly ['ledger', CoordinationLedger, StateVersion]
    )[] = [
      ['work', prior.prior_work, prior.prior_work_version],
      ['ledger', prior.prior_ledger, prior.prior_ledger_version],
    ];

    for (const [kind, value, version] of priorStateRows) {
      const payload = kind === 'ledger' ? coordinationLedgerJson(value) : canonicalJson(value);
      f.db
        .query('UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind=?')
        .run(version.revision, payload, version.digest, workspaceId, kind);
    }

    f.db
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .run(
        prior.prior_journal_version.revision,
        canonicalJson(prior.prior_journal),
        prior.prior_journal_version.digest,
        workspaceId,
        f.identity.work_id,
      );
    await seedOriginalFrontierEngine(root, config, input);
    const before = f.store.readHostStateSnapshot(f.identity);
    await Promise.resolve(
      expect(
        f.store.continueDeliveredWork({
          ...prior.request,
          expectedLedger: { ...prior.request.expectedLedger, revision: prior.request.expectedLedger.revision - 1 },
        }),
      ).rejects.toThrow(),
    );
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
    const result = await f.store.continueDeliveredWork(prior.request);

    if (proofKind === 'normal-large' || proofKind === 'normal-history') {
      expect(() => canonicalJsonDigest(result)).toThrow(/node budget/);

      if (proofKind === 'normal-history') {
        expect(() => canonicalJsonDigest(result.snapshot)).toThrow(/node budget/);
        expect(() => canonicalJsonDigest(result.receipt)).toThrow(/node budget/);
      } else {
        expect(() => canonicalJsonDigest(result.snapshot)).not.toThrow();
        expect(() => canonicalJsonDigest(result.receipt)).not.toThrow();
      }

      expect(() => coordinationLedgerJson(result.snapshot.ledger)).not.toThrow();
      expect(() => coordinationLedgerJson(result.receipt.prior_ledger)).not.toThrow();
      expect(() => coordinationLedgerJson(result.receipt.successor_ledger)).not.toThrow();
      expect(coordinationLedgerDigest(result.snapshot.ledger)).toBe(
        requireFixtureValue(result.snapshot.ledgerVersion, 'continued ledger version').digest,
      );
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(result.snapshot);

      for (const value of [
        result,
        result.snapshot,
        result.snapshot.ledger,
        result.receipt,
        result.receipt.prior_ledger,
        result.receipt.successor_ledger,
        result.action,
      ])
        expect(Object.isFrozen(value)).toBe(true);
      expect(
        Object.isFrozen(
          requireFixtureValue(result.receipt.prior_ledger.tickets[0], 'prior ledger first ticket').exclusive_resources,
        ),
      ).toBe(true);
    }

    expect(
      requireFixtureValue(result.receipt.successor_ledger.tickets.at(-1), 'successor active ticket')
        .exclusive_resources,
    ).toEqual(requireFixtureValue(prior.prior_ledger.tickets[0], 'prior frontier ticket').exclusive_resources);
    expect(
      requireFixtureValue(result.receipt.successor_ledger.claims.at(-1), 'successor active claim').resources,
    ).toEqual(requireFixtureValue(prior.prior_ledger.claims[0], 'prior frontier claim').resources);
    expect(result.status).toBe('continued');
    expect(result.receipt.historical_capture).toBeNull();
    expect(result.receipt.successor_journal.run_id).toBe(prior.prior_journal.run_id);
    expect(result.receipt.successor_journal.items.map((item) => item.request.role)).toEqual([
      'source-planner',
      'security-prewriter',
    ]);
    expect(result.receipt.successor_journal.completed).toEqual(prior.prior_journal.completed);
    expect(requireFixtureValue(result.receipt.prior_journal.items[0], 'prior journal item').request).toEqual(
      prior.request.action.request,
    );
    expect(result.receipt.successor_work.contracts).toEqual(prior.prior_work.contracts);
    expect(result.receipt.successor_work.artifacts).toEqual(prior.prior_work.artifacts);
    expect(result.receipt.successor_work.lifecycle.risk).toBe(prior.prior_work.lifecycle.risk);
    expect(result.receipt.rights_granted).toBe(false);

    if (proofKind === 'normal')
      await replayContinuationPlan(fixture.root, prior.request, result.receipt.continuation_id);

    const retry = await f.store.continueDeliveredWork(prior.request);
    expect(retry.status).toBe('already_continued');
    expect(retry.receipt).toEqual(result.receipt);
    expect(retry.action).toBeNull();
    expect(retry.snapshot.workVersion).toEqual(result.snapshot.workVersion);
    expect(retry.snapshot.ledgerVersion).toEqual(result.snapshot.ledgerVersion);
    expect(Object.isFrozen(retry.receipt.prior_ledger)).toBe(true);
    expect(
      requireFixtureValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'continued lookup').items,
    ).toHaveLength(2);
    // Large retained-history proof ends at persisted retry/lookup; all original
    // variants still exercise the full independent engine bridge and restart.

    if (proofKind === 'normal-history') return;

    const delivered = f.store.readHostStateSnapshot(f.identity),
      deliveredLedger = requireFixtureValue(delivered.ledger, 'delivered frontier ledger'),
      activeTicket = requireFixtureValue(deliveredLedger.tickets.at(-1), 'active frontier ticket');

    const fileResource = requireFixtureValue(
      activeTicket.exclusive_resources.find((resource) => resource.startsWith('file:')),
      'frontier file resource',
    );

    const conflict = {
      ...activeTicket,
      ticket_id: 'foreign-file-only',
      work_id: 'other-work',
      thread_id: 'other-thread',
      sequence: activeTicket.sequence + 1,
      claim_ids: ['foreign-claim'],
      exclusive_resources: [fileResource],
      active_resources: [fileResource],
    };

    const conflictClaim: MutableCoordinationClaim = {
      ...requireFixtureValue(deliveredLedger.claims.at(-1), 'active frontier claim'),
      claim_id: 'foreign-claim',
      ticket_id: conflict.ticket_id,
      work_id: conflict.work_id,
      thread_id: conflict.thread_id,
      resources: [fileResource],
    };

    const writeLedger = (ledger: CoordinationLedger) => {
      const payload = coordinationComponentJson(ledger),
        digest = createHash('sha256').update(payload).digest('hex');

      return f.db
        .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='ledger'")
        .run(ledger.revision, payload, digest, workspaceId);
    };

    writeLedger({
      ...deliveredLedger,
      next_sequence: conflict.sequence + 1,
      tickets: [...deliveredLedger.tickets, conflict],
      claims: [...deliveredLedger.claims, conflictClaim],
    });
    expect(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).toThrow(/FIFO/);
    writeLedger({
      ...deliveredLedger,
      next_sequence: conflict.sequence + 1,
      tickets: [
        ...deliveredLedger.tickets,
        { ...conflict, status: 'queued', claim_ids: [], expires_at: null, active_resources: [] },
      ],
    });
    expect(
      requireFixtureValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'queued owner lookup').items,
    ).toHaveLength(2);
    writeLedger(deliveredLedger);

    const reports: MastraSessionLedgerState['items'] = result.receipt.successor_journal.items.map((item, index) => {
      const issue = index === 0 ? '71e62a38-b44b-470e-b732-81cefbaf983a' : 'fa354d58-05f9-4a5f-8f39-5b594cb9d95d';
      const summary = 'Fixture current prewriter report ' + index;

      return {
        ...item,
        issue_id: issue,
        observation: {
          schema: 'VidaSessionObservation/v1',
          action_id: item.request.action_id,
          issue_id: issue,
          agent_id: 'fixture-prewriter-' + index,
          tool_call_ref: 'fixture-call-' + index,
          status: 'reported_complete',
          summary,
          output_digest: canonicalJsonDigest(summary),
          evidence_refs: [],
        },
      };
    });

    const reportedJournal = { ...result.receipt.successor_journal, items: reports };
    f.db
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=revision+1,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
      )
      .run(canonicalJson(reportedJournal), canonicalJsonDigest(reportedJournal), workspaceId, f.identity.work_id);

    const bridgeResult = resumeFrontierBridgeFixture({
      root,
      workspaceId,
      identity: f.identity,
      context: input.prewriterBinding.context,
      selection: input.prewriterBinding.selection,
      observations: reports.map((item) => requireFixtureValue(item.observation, 'prewriter report observation')),
      runId: prior.prior_journal.run_id,
    });

    expect(bridgeResult.after.run_id).toBe(prior.prior_journal.run_id);
    expect(bridgeResult.after.step_id).toBe('wave-2');
    expect(bridgeResult.after.requests.map((request) => request.role)).toEqual(['developer-orchestrator']);
    expect(bridgeResult.restart).toEqual(bridgeResult.after);
    expect(bridgeResult.retained).toEqual(result.receipt);
  } catch (error) {
    retainContinuationFixtureRoot(root);
    throw error;
  }
};

const originalAdmission = async () => {
  const fixture = configuredFrontierRepairHostRoot('normal', true);
  const { root, config, workspaceId, input } = fixture;
  const priorBase = input.receipt.prior_work;
  const priorSourceScope = requireFixtureValue(input.receipt.prior_journal.source_scope, 'admission source scope');
  const scopeBytes = Buffer.from(canonicalJson(priorSourceScope));
  const scopePath = '.agent/admission-source-snapshot.json';
  writeFileSync(path.join(root, scopePath), scopeBytes);
  const sourceArtifact = requireFixtureValue(priorBase.artifacts[0], 'prior source artifact');

  const artifacts: WorkState['artifacts'] = [
    {
      ...sourceArtifact,
      artifact_id: 'admission-source-snapshot',
      schema: 'ScopedSourceSnapshot/v1',
      path: scopePath,
      sha256: createHash('sha256').update(scopeBytes).digest('hex'),
    },
    ...priorBase.artifacts,
  ];

  type LifecycleReferenceRecord = Extract<
    WorkState['lifecycle']['references'][number],
    { schema: 'LifecycleArtifactReference/v1' }
  >;

  const referencePairs: readonly (readonly [LifecycleReferenceRecord['kind'], ContractReference])[] = [
    ['implementation_scope', priorBase.contracts.scope],
    ['acceptance_manifest', priorBase.contracts.acceptance],
    [
      'execution_approval',
      { schema: 'LocalSourceWriteAuthorization/v1', path: '.agent/source-approval.json', sha256: '8'.repeat(64) },
    ],
  ];

  const references: WorkState['lifecycle']['references'] = referencePairs.map(([kind, ref]) => ({
    schema: 'LifecycleArtifactReference/v1',
    kind,
    artifact_schema: ref.schema,
    record_id: kind,
    path: ref.path,
    sha256: ref.sha256,
    source_revision: priorBase.binding.work_source_revision,
    scope_id: priorBase.binding.scope_id,
    ac_ids: priorBase.binding.ac_ids,
    generation: null,
    implementation_fingerprint: null,
    delivery_cycle_id: null,
    principal: 'fixture-owner',
    decision: 'approved',
    disposition: 'current',
  }));

  const prior: WorkState = {
    ...priorBase,
    artifacts,
    lifecycle: { ...priorBase.lifecycle, references },
  };

  const priorVersion = { revision: prior.revision, digest: canonicalJsonDigest(prior) };
  const request = { ...input.receipt.request, expectedWork: priorVersion };
  const requestDigest = canonicalJsonDigest(request);
  input.receipt = {
    ...input.receipt,
    prior_work: prior,
    prior_work_version: priorVersion,
    request,
    request_digest: requestDigest,
    authorization: { ...input.receipt.authorization, request_digest: requestDigest },
  };
  const { f } = await openBridgeFixture(fixture);

  const priorStateRows: readonly (
    | readonly ['work', WorkState, StateVersion]
    | readonly ['ledger', CoordinationLedger, StateVersion]
  )[] = [
    ['work', prior, priorVersion],
    ['ledger', input.receipt.prior_ledger, input.receipt.prior_ledger_version],
  ];

  for (const [kind, value, version] of priorStateRows)
    f.db
      .query('UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind=?')
      .run(version.revision, canonicalJson(value), version.digest, workspaceId, kind);
  f.db
    .query(
      'UPDATE agent_host_mastra_session_ledger SET revision=?,payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=1',
    )
    .run(
      input.receipt.prior_journal_version.revision,
      canonicalJson(input.receipt.prior_journal),
      input.receipt.prior_journal_version.digest,
      workspaceId,
      request.identity.work_id,
    );
  await seedOriginalFrontierEngine(root, config, input);
  const result = await f.store.continueDeliveredWork(request);
  expect(result.status).toBe('continued');
  expect(result.receipt.successor_work.lifecycle.references).toEqual(prior.lifecycle.references);
  expect(result.receipt.successor_work.artifacts).toEqual(prior.artifacts);
  expect(f.store.readHostStateSnapshot(request.identity).work).toEqual(result.receipt.successor_work);
  expect(result.receipt.rights_granted).toBe(false);
  const continued = f.store.readHostStateSnapshot(request.identity);
  const continuedWork = requireFixtureValue(continued.work, 'continued lifecycle work');
  expect(() => validateLifecycleAggregate(continuedWork)).toThrow(/authority binding/);

  const tampered: WorkState = {
    ...continuedWork,
    lifecycle: {
      ...continuedWork.lifecycle,
      references: continuedWork.lifecycle.references.map((reference, index) =>
        index === 0 && !isStringValue(reference) ? { ...reference, sha256: '2'.repeat(64) } : reference,
      ),
    },
  };

  expect(() => f.store.projectLifecycleTransition(tampered, 'TRACE', 'Trace the retained admission.')).toThrow(
    /authority binding/,
  );
  const oldReference = requireFixtureValue(prior.lifecycle.references[0], 'prior lifecycle reference');

  if (isStringValue(oldReference)) throw new Error('Fixture lifecycle reference is not a contract record');

  const staleTest: WorkState = {
    ...continuedWork,
    lifecycle: {
      ...continuedWork.lifecycle,
      references: [
        ...continuedWork.lifecycle.references,
        {
          ...oldReference,
          kind: 'test_receipt',
          record_id: 'old-test',
          artifact_schema: 'TestReceipt/v1',
          path: '.agent/old-test.json',
          decision: 'pass',
        },
      ],
    },
  };

  expect(() => f.store.projectLifecycleTransition(staleTest, 'TRACE', 'Trace the retained admission.')).toThrow(
    /authority binding/,
  );

  for (const index of [0, 1]) {
    const wrongIntake: WorkState = {
      ...continuedWork,
      artifacts: continuedWork.artifacts.map((artifact, artifactIndex) =>
        artifactIndex === index ? { ...artifact, sha256: '2'.repeat(64) } : artifact,
      ),
    };

    expect(() => f.store.projectLifecycleTransition(wrongIntake, 'TRACE', 'Trace the retained admission.')).toThrow(
      /artifact reference/,
    );
  }

  const priorArtifact = requireFixtureValue(prior.artifacts[0], 'prior artifact');

  const unrelatedArtifact: WorkState = {
    ...continuedWork,
    artifacts: [
      ...continuedWork.artifacts,
      {
        ...priorArtifact,
        artifact_id: 'old-other',
        schema: 'TestReceipt/v1',
        path: '.agent/foreign-artifact.json',
      },
    ],
  };

  expect(() => f.store.projectLifecycleTransition(unrelatedArtifact, 'TRACE', 'Trace the retained admission.')).toThrow(
    /artifact reference/,
  );

  const advance = (nextWork: WorkState) => {
    const current = f.store.readHostStateSnapshot(request.identity);
    const currentLedger = requireFixtureValue(current.ledger, 'lifecycle current ledger');

    return f.store.compareAndSwapHostState({
      expectedWork: requireFixtureValue(current.workVersion, 'lifecycle current work version'),
      expectedLedger: requireFixtureValue(current.ledgerVersion, 'lifecycle current ledger version'),
      expectedMaintenanceGeneration: current.maintenanceGeneration,
      nextWork,
      nextLedger: { ...currentLedger, revision: currentLedger.revision + 1 },
    });
  };

  const traced = advance(f.store.projectLifecycleTransition(continuedWork, 'TRACE', 'Trace the retained admission.'));
  const tracedWork = requireFixtureValue(traced.work, 'traced lifecycle work');

  const planRef: LifecycleReferenceRecord = {
    schema: 'LifecycleArtifactReference/v1',
    kind: 'source_plan',
    artifact_schema: 'SourcePlan/v1',
    record_id: 'current-plan',
    path: '.agent/current-plan.json',
    sha256: '9'.repeat(64),
    source_revision: tracedWork.binding.work_source_revision,
    scope_id: tracedWork.binding.scope_id,
    ac_ids: tracedWork.binding.ac_ids,
    generation: null,
    implementation_fingerprint: null,
    delivery_cycle_id: null,
    principal: 'fixture-owner',
    decision: 'pass',
    disposition: 'current',
  };

  const prepared = advance({
    ...tracedWork,
    revision: tracedWork.revision + 1,
    lifecycle: {
      ...tracedWork.lifecycle,
      revision: tracedWork.revision + 1,
      references: [...tracedWork.lifecycle.references, planRef],
    },
  });

  const preparedWork = requireFixtureValue(prepared.work, 'prepared lifecycle work');
  const planned = advance(f.store.projectLifecycleTransition(preparedWork, 'PLAN', 'Plan the current Source work.'));
  const plannedWork = requireFixtureValue(planned.work, 'planned lifecycle work');
  expect(plannedWork.lifecycle.phase).toBe('PLAN');
  expect(() => f.store.projectLifecycleTransition(plannedWork, 'EXECUTE', 'Execute current Source work.')).toThrow(
    /current execution_approval/,
  );
  expect(plannedWork.lifecycle.references.slice(0, 3)).toEqual([...prior.lifecycle.references]);
  expect(plannedWork.artifacts).toEqual(prior.artifacts);
  expect(f.store.readHostStateSnapshot(request.identity).work).toEqual(plannedWork);

  const storedReceipt = requireFixturePayloadDigest(
    f.db
      .query('SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=?')
      .get(workspaceId),
  );

  f.db.query('DELETE FROM agent_host_delivered_work_continuation WHERE workspace_id=?').run(workspaceId);
  expect(() => f.store.readHostStateSnapshot(request.identity)).toThrow(/authority binding/);
  f.db
    .query('INSERT INTO agent_host_delivered_work_continuation VALUES(?,?,?,?,?,?)')
    .run(
      workspaceId,
      request.identity.work_id,
      1,
      request.action.request.action_id,
      storedReceipt.payload,
      storedReceipt.digest,
    );
  expect(f.store.readHostStateSnapshot(request.identity).work).toEqual(plannedWork);
};

const publicRepair = async (proofKind: 'delivery' | 'normal') => {
  const fixture = configuredFrontierRepairHostRoot(proofKind);
  const { root, workspaceId, input } = fixture;
  const { f } = await openBridgeFixture(fixture);
  seedFrontierHostFixture(f, input, true);

  const { prefix, details } = frontierRepairArgs(
    root,
    'frontier-integrity',
    f.identity.work_id,
    input.receipt.request.action.request.action_id,
  );

  const unsafeAttempt = [...details];
  unsafeAttempt[unsafeAttempt.indexOf('--attempt') + 1] = '9007199254740993';
  await expectRejection(
    runDeliveredWorkContinuationRepair([...prefix, '--mode', 'plan', ...unsafeAttempt]),
    /inspect\/plan identity or attribution missing/,
  );
  const planned: unknown = await runDeliveredWorkContinuationRepair([...prefix, '--mode', 'plan', ...details]);

  if (!isPlainRecord(planned)) throw new Error('Fixture repair plan returned no result record');
  expect(planned.branch).toBe('configured_frontier');
  expect((await runDeliveredWorkContinuationRepair([...prefix, '--mode', 'apply'])).status).toBe('applied');
  expect((await runDeliveredWorkContinuationRepair([...prefix, '--mode', 'resume'])).status).toBe('already_applied');
  const finalSnapshot = f.store.readHostStateSnapshot(f.identity);
  expect(finalSnapshot.work).toEqual(input.receipt.successor_work);
  expect(finalSnapshot.ledger).toEqual(input.receipt.successor_ledger);

  const row: unknown = f.db
    .query('SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=?')
    .get(workspaceId);

  expect(requireFixtureTextColumn(row, 'payload')).toBe(canonicalJson(input.receipt));
  expect(requireFixtureTextColumn(row, 'digest')).toBe(canonicalJsonDigest(input.receipt));
};

const planFailure = async () => {
  const fixture = configuredFrontierRepairHostRoot('normal');
  const { root } = fixture;
  const opened = await openBridgeFixture(fixture);

  const prefix = [
    '--kind',
    'delivered-work-continuation',
    '--project-root',
    root,
    '--repair-id',
    'missing-plan-close-failure',
    '--mode',
    'apply',
  ];

  const closeError = new Error('injected delivered-work repair close failure');
  await expectAdmittedCloseFailure(
    root,
    opened,
    closeError,
    () => runDeliveredWorkContinuationRepair(prefix),
    (failure) => {
      const repairError: unknown = failure.errors[0];
      expect(repairError).toMatchObject({ code: 'ENOENT' });
    },
    'Repair close regression and fixture cleanup failed',
  );
};

export const continuationPlannerInputs = async (basis: string) => {
  const fixture = configuredFrontierRepairHostRoot('normal');
  const { f } = await openBridgeFixture(fixture);
  const { runRuntimeCodeRebind } = await import('../../bin/runtime-code-rebind.ts');
  const before = f.store.readHostStateSnapshot(f.identity);

  const args = [
    '--kind',
    'runtime-code',
    '--basis',
    basis,
    '--project-root',
    fixture.root,
    '--repair-id',
    'continuation-check',
    '--projects',
    'agent',
    '--work-id',
    f.identity.work_id,
    '--attempt',
    '1',
    '--actor',
    'fixture-owner',
    '--timestamp',
    '2026-10-08T00:00:00.000Z',
    '--source-transition-id',
    'transition-check',
  ];

  const evidence = ['--native-handle', 'original-thread', '--owner-no-call-ref', 'WORK.md#request'];

  const details =
    basis === 'configured-frontier-continuation'
      ? [
          '--parent-manifest',
          'parent',
          '--successor-manifest',
          'successor',
          '--system-update',
          'update',
          '--source-correction',
          'source',
        ]
      : ['--action-id', 'a'.repeat(64), '--issue-id', 'original-issue', '--forward-operation-id', 'forward-check'];

  for (const mode of ['inspect', 'plan']) {
    const command = [...args, '--mode', mode, ...details];
    const configured = basis === 'configured-frontier-continuation';
    const foreign = configured ? '--issue-id' : '--parent-manifest';

    await expectRejection(
      runRuntimeCodeRebind([...command, ...evidence]),
      configured
        ? 'original protected intake is missing'
        : 'exact retained terminal body, owner or original request pointer is unavailable',
    );

    for (const invalid of [evidence.slice(2), evidence.slice(0, 2), [...evidence, foreign, 'unexpected']]) {
      await expectRejection(runRuntimeCodeRebind([...command, ...invalid]), 'missing or unexpected arguments');
    }
  }

  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);

  if (basis === 'delivered-config-continuation') {
    const directory = path.join(fixture.root, '.agent/work/transition-check');
    mkdirSync(directory, { recursive: true });
    writeFileSync(path.join(directory, 'runtime-config-delivery-operation.v1.json'), '{}', { flag: 'wx' });

    const captured = [
      ...args,
      '--mode',
      'plan',
      '--action-id',
      f.capture.action_id,
      '--issue-id',
      f.capture.issue_id,
      '--forward-operation-id',
      'transition-check',
      '--native-handle',
      f.threadId,
      '--owner-no-call-ref',
    ];

    await expectRejection(
      runRuntimeCodeRebind([...captured, 'WORK.md#different-owner']),
      'exact retained terminal body, owner or original request pointer is unavailable',
    );
    await expectRejection(
      runRuntimeCodeRebind([...captured, 'WORK.md#accepted-request']),
      'frozen operation invalid or foreign',
    );
    expect(
      existsSync(path.join(fixture.root, '.agent/work/continuation-check/delivered-work-continuation-plan.v1.json')),
    ).toBe(false);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);

    const request = continuationRequestFor(f);
    const result = await f.store.continueDeliveredWork(request);
    expect(result.status).toBe('continued');
    await replayContinuationPlan(fixture.root, request, result.receipt.continuation_id);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(result.snapshot);
  }
};

const invalidFrontierInputs = async () => {
  const fixture = configuredFrontierRepairHostRoot('normal');
  const { f } = await openBridgeFixture(fixture);
  const { runRuntimeCodeRebind } = await import('../../bin/runtime-code-rebind.ts');
  const before = f.store.readHostStateSnapshot(f.identity);

  for (const [projects, parent] of [
    ['agent,agent', 'parent'],
    ['powers,agent', 'parent'],
    ['agent', '../parent'],
  ] as const) {
    await expectRejection(
      runRuntimeCodeRebind([
        '--kind',
        'runtime-code',
        '--basis',
        'initial-source-frontier',
        '--mode',
        'plan',
        '--project-root',
        fixture.root,
        '--repair-id',
        'frontier-validation',
        '--projects',
        projects,
        '--work-id',
        f.identity.work_id,
        '--attempt',
        '1',
        '--action-id',
        'a'.repeat(64),
        '--parent-manifest',
        parent,
        '--successor-manifest',
        'successor',
        '--system-update',
        'update',
      ]),
      'initial-source frontier plan inputs are invalid',
    );
  }

  expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
};

const malformedRuntime = async () => {
  const fixture = configuredFrontierRepairHostRoot('normal');
  const { root } = fixture;
  const opened = await openBridgeFixture(fixture);
  const { f } = opened;

  const repairId = 'qualified-close-failure';
  const planPath = path.join(root, '.agent', 'work', repairId, 'qualified-runtime-code-continuation-plan.v1.json');
  mkdirSync(path.dirname(planPath), { recursive: true });
  writeFileSync(planPath, '[');
  const planBytes = readFileSync(planPath);
  const hostBefore = f.store.readHostStateSnapshot(f.identity);
  const closeError = new Error('injected qualified continuation close failure');
  await expectAdmittedCloseFailure(
    root,
    opened,
    closeError,
    () =>
      runQualifiedRuntimeCodeContinuation({
        '--project-root': root,
        '--repair-id': repairId,
        '--mode': 'apply',
      }),
    (failure) => {
      const planError: unknown = failure.errors[0];
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(hostBefore);
      expect(readFileSync(planPath)).toEqual(planBytes);
      expect(planError).toBeInstanceOf(SyntaxError);
    },
    'Qualified continuation close regression and fixture cleanup failed',
  );
};

// Five public repair calls measured 5.56s total, with no phase reaching 2s.

const intakeDrift = async (proofKind: 'delivery' | 'normal') => {
  const fixture = configuredFrontierRepairHostRoot(proofKind);
  const { root, workspaceId, input, intakePath } = fixture;
  const { f } = await openBridgeFixture(fixture);
  seedFrontierHostFixture(f, input, true);

  const { prefix, details } = frontierRepairArgs(
    root,
    'frontier-interrupted',
    f.identity.work_id,
    input.receipt.request.action.request.action_id,
  );

  await runDeliveredWorkContinuationRepair([...prefix, '--mode', 'plan', ...details]);
  const original = readFileSync(path.join(root, intakePath));
  writeFileSync(path.join(root, intakePath), '{}');
  await expectRejection(runDeliveredWorkContinuationRepair([...prefix, '--mode', 'apply']), /intake bytes differ/);
  expect(
    requireFixtureNumberColumn(
      f.db
        .query(
          "SELECT count(*) AS n FROM agent_host_governance WHERE workspace_id=? AND store_id='vida-delivered-continuation-repairs'",
        )
        .get(workspaceId),
      'n',
    ),
  ).toBe(0);
  writeFileSync(path.join(root, intakePath), original);
  f.db.exec(
    "CREATE TRIGGER frontier_repair_interrupt BEFORE UPDATE OF digest ON agent_host_delivered_work_continuation BEGIN SELECT RAISE(ABORT,'fixture interrupted frontier repair'); END",
  );
  await expectRejection(
    runDeliveredWorkContinuationRepair([...prefix, '--mode', 'apply']),
    /fixture interrupted frontier repair/,
  );

  const operation: unknown = f.db
    .query(
      "SELECT payload FROM agent_host_governance WHERE workspace_id=? AND store_id='vida-delivered-continuation-repairs' AND kind='operation'",
    )
    .get(workspaceId);

  const decodedOperation: unknown = JSON.parse(requireFixtureTextColumn(operation, 'payload'));

  if (!isPlainRecord(decodedOperation)) throw new Error('Fixture repair operation is not an object');
  expect(decodedOperation.status).toBe('commit_unknown');
  expect(() => f.store.assertSessionProducerWriteAllowed()).toThrow(/repair/);
  expect(
    requireFixtureTextColumn(
      f.db.query('SELECT digest FROM agent_host_delivered_work_continuation WHERE workspace_id=?').get(workspaceId),
      'digest',
    ),
  ).toBe('0'.repeat(64));
  f.db.exec('DROP TRIGGER frontier_repair_interrupt');
  expect((await runDeliveredWorkContinuationRepair([...prefix, '--mode', 'resume'])).status).toBe('applied');
  expect((await runDeliveredWorkContinuationRepair([...prefix, '--mode', 'resume'])).status).toBe('already_applied');
  const finalSnapshot = f.store.readHostStateSnapshot(f.identity);
  expect(finalSnapshot.work).toEqual(input.receipt.successor_work);
  expect(finalSnapshot.ledger).toEqual(input.receipt.successor_ledger);
};

const unknownIssue = async () => {
  const f = await continuationFixture({ uncertain: true });

  const request = continuationRequestFor(f);
  const expectUnchanged = captureBridgeState(f);
  await Promise.resolve(expect(f.store.continueDeliveredWork(request)).rejects.toThrow(/unresolved outcome/));
  expectUnchanged();
};

// A1 negative matrix (draft §4 test item 3, QC-13=A/D-11a). Planner-decidable
// cases deny at the planner projection/reader surface (existing surface kept);
// apply-only cases deny at Host/prewriter apply with cause+disposition text.

export {
  currentWave,
  originalAdmission,
  publicRepair,
  planFailure,
  invalidFrontierInputs,
  malformedRuntime,
  intakeDrift,
  unknownIssue,
  captureBridgeState,
};
