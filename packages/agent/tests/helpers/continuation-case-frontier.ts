import { pathToFileURL } from 'node:url';
import {
  mutableCoordinationLedger,
  seedFrontierHostFixture,
  type MutableCoordinationLedger,
} from './configured-frontier-host-fixture.ts';
import { configuredFrontierRepairFixture } from './configured-frontier-fixture.ts';
import { expect } from 'bun:test';
import { spawnSync } from 'node:child_process';
import { pinnedEnvironment, boundedSpawnSync, executionBudget } from '../../bin/bun.ts';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { WorkItemSelection } from '../../src/config/runtime-config.ts';
import type { WorkIdentity, WorkState } from '../../src/host-state.ts';
import type { SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge.ts';
import type { SessionHandoffContext } from '../../src/orchestration/session-handoff.ts';
import { canonicalJson, canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import {
  runtimeCodeContinuationProtectedWorkDigest,
  validateQualifiedRuntimeCodeContinuationRequest,
  validateQualifiedRuntimeCodeContinuationReceipt,
} from '../../src/orchestration/qualified-runtime-code-continuation.ts';
import {
  continuationFixture,
  continuationRequestFor,
  runtimeRoot,
  retainContinuationFixtureRoot,
} from './delivered-work-continuation-fixture.ts';
import { applyDeliveredWorkContinuationPlan } from '../../bin/runtime-code-rebind.ts';
import {
  assertApplicableRepairBranch,
  validateConfiguredFrontierRepairReceipt,
} from '../../bin/repair-delivered-work-continuation.ts';
import * as continuationRepair from '../../bin/repair-delivered-work-continuation.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { invokeUntrusted } from './envelopes-boundary-fixture.ts';
import {
  requireFixtureJournalRow,
  requireFixturePayloadDigest,
  requireFixtureValue,
  requireFixtureTextColumn,
  requireSessionBridgeSnapshot,
} from './continuation-case-checks.ts';

const staleRepair = async () => {
  const f = await continuationFixture();

  try {
    const request = continuationRequestFor(f);

    if (request.action.kind !== 'historical_terminal_review')
      throw new Error('Continuation fixture did not provide a historical capture action');

    const captureAction = request.action,
      body = {
        schema: 'VidaDeliveredWorkContinuationPlan/v1',
        repair_id: 'continuation-integrity-20261007',
        actor: 'fixture-owner',
        timestamp: '2026-10-07T00:00:00.000Z',
        source_transition_id: request.sourceTransition.operation_id,
        runtime_code_paths: ['packages/agent/src/runtime-kernel.ts'],
        request,
      } satisfies Omit<Parameters<typeof applyDeliveredWorkContinuationPlan>[0]['plan'], 'digest'>,
      continuation = await applyDeliveredWorkContinuationPlan({
        database: f.db,
        root: f.root,
        workspaceId: f.workspaceId,
        plan: { ...body, digest: canonicalJsonDigest(body) } satisfies Parameters<
          typeof applyDeliveredWorkContinuationPlan
        >[0]['plan'],
        rebuildPlan: async () =>
          ({ ...body, digest: canonicalJsonDigest(body) }) satisfies Parameters<
            typeof applyDeliveredWorkContinuationPlan
          >[0]['plan'],
      }),
      before = continuation.snapshot,
      journalBefore = requireFixtureJournalRow(
        f.db
          .query(
            'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
          )
          .get(f.workspaceId, f.identity.work_id, 1),
      ),
      rowBefore = requireFixturePayloadDigest(
        f.db
          .query(
            'SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
          )
          .get(f.workspaceId, f.identity.work_id, 1, captureAction.capture.action_id),
      );

    expect(continuation.status).toBe('continued');
    f.db
      .query(
        'UPDATE agent_host_delivered_work_continuation SET digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
      )
      .run('0'.repeat(64), f.workspaceId, f.identity.work_id, 1, captureAction.capture.action_id);

    const inspection = f.store.inspectDeliveredWorkContinuationRepair(f.identity, 1, captureAction.capture.action_id),
      planBody = {
        schema: 'DeliveredWorkContinuationIntegrityRepairPlan/v1',
        branch: 'historical_terminal_review',
        repair_id: 'continuation-integrity-20261007',
        actor: 'fixture-owner',
        timestamp: '2026-10-07T00:00:00.000Z',
        inspection,
      },
      plan = { ...planBody, digest: canonicalJsonDigest(planBody) } satisfies Parameters<
        typeof f.store.reserveDeliveredWorkContinuationRepair
      >[0];

    f.store.reserveDeliveredWorkContinuationRepair(plan);
    expect(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).toThrow(/repair is pending or unknown/);
    expect(() => f.store.assertSessionProducerWriteAllowed()).toThrow(/repair is pending or unknown/);
    f.db.exec(`CREATE TRIGGER interrupt_continuation_repair
      BEFORE UPDATE OF digest ON agent_host_delivered_work_continuation
      BEGIN SELECT RAISE(ABORT, 'continuation repair interrupted'); END`);
    expect(() => f.store.applyDeliveredWorkContinuationRepair(plan)).toThrow(/repair interrupted/);
    expect(() => f.store.assertSessionProducerWriteAllowed()).toThrow(/repair is pending or unknown/);
    expect(() => f.store.readDeliveredWorkContinuation(f.identity, 1)).toThrow(/repair is pending or unknown/);

    const interruptedRow = requireFixturePayloadDigest(
      f.db
        .query(
          'SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
        )
        .get(f.workspaceId, f.identity.work_id, 1, captureAction.capture.action_id),
    );

    expect(interruptedRow.payload).toBe(rowBefore.payload);
    expect(interruptedRow.digest).toBe('0'.repeat(64));
    f.db.exec('DROP TRIGGER interrupt_continuation_repair');
    expect(f.store.applyDeliveredWorkContinuationRepair(plan).status).toBe('applied');

    const repaired = f.store.readHostStateSnapshot(f.identity),
      rowAfter = requireFixturePayloadDigest(
        f.db
          .query(
            'SELECT payload,digest FROM agent_host_delivered_work_continuation WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
          )
          .get(f.workspaceId, f.identity.work_id, 1, captureAction.capture.action_id),
      ),
      journalAfter = requireFixtureJournalRow(
        f.db
          .query(
            'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
          )
          .get(f.workspaceId, f.identity.work_id, 1),
      );

    expect(rowAfter.payload).toBe(rowBefore.payload);
    expect(rowAfter.digest).toBe(canonicalJsonDigest(JSON.parse(rowBefore.payload)));
    expect(repaired).toEqual(before);
    expect(journalAfter).toEqual(journalBefore);
    expect(
      requireFixtureValue(f.store.readDeliveredWorkContinuation(f.identity, 1), 'repaired continuation').action_status,
    ).toBe('unissued');
    expect(f.store.applyDeliveredWorkContinuationRepair(plan)).toEqual({
      status: 'already_applied',
      digest: rowAfter.digest,
    });
    f.db
      .query(
        'UPDATE agent_host_mastra_session_ledger SET revision=revision+1 WHERE workspace_id=? AND work_id=? AND attempt=?',
      )
      .run(f.workspaceId, f.identity.work_id, 1);
    expect(() => f.store.applyDeliveredWorkContinuationRepair(plan)).toThrow(/afterimage differs/);
  } finally {
  }
};

const snapshotValidation = () => {
  const input = configuredFrontierRepairFixture(true);
  const { receipt } = input;
  expect(validateConfiguredFrontierRepairReceipt(input).branch).toBe('configured_frontier');
  expect(() => assertApplicableRepairBranch('configured_frontier')).not.toThrow();
  expect(() => assertApplicableRepairBranch('unvalidated-frontier')).toThrow(/unsupported/);

  const altered = {
    ...input,
    receipt: {
      ...receipt,
      frontier_snapshot: {
        ...receipt.frontier_snapshot,
        snapshot_bytes_base64: Buffer.from('changed').toString('base64'),
      },
    },
  };

  expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [altered])).toThrow();
  expect(() =>
    continuationRepair.validateConfiguredFrontierReceiptStructure(configuredFrontierRepairFixture()),
  ).toThrow();
};

const waveProof = () => {
  const input = configuredFrontierRepairFixture(true);
  expect(validateConfiguredFrontierRepairReceipt(input).branch).toBe('configured_frontier');
  expect(input.receipt.successor_journal.items).toHaveLength(2);
  expect(input.receipt.successor_journal.completed).toEqual(input.receipt.prior_journal.completed);

  const replaceJournal = <T>(journal: T) => {
    const receipt = {
      ...input.receipt,
      successor_journal: journal,
      journal_version: { ...input.receipt.journal_version, digest: canonicalJsonDigest(journal) },
    };

    return { ...input, receipt, current: { ...input.current, journal, journal_version: receipt.journal_version } };
  };

  const original = input.receipt.successor_journal;

  const malformedItemSets: readonly unknown[][] = [
    original.items.filter((item) => item.request.role !== 'security-prewriter'),
    [{ ...original.items[0], request: input.receipt.request.action.request }, original.items[1]],
    [original.items[0], original.items[0]],
    [original.items[0], { ...original.items[1], issue_id: 'already-issued' }],
  ];

  for (const items of malformedItemSets) {
    const malformed: unknown = replaceJournal({ ...original, items });
    expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [malformed])).toThrow();
  }

  const mismatchedBinding = {
    ...input,
    prewriterBinding: { ...input.prewriterBinding, workflowId: 'bug_fix' },
  };

  expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [mismatchedBinding])).toThrow();

  const missingSecurity = replaceJournal({
    ...original,
    items: original.items.filter((item) => item.request.role !== 'security-prewriter'),
  });

  const missingSecurityRecord = isPlainRecord(missingSecurity) ? { ...missingSecurity } : {};

  const missingRisk = {
    ...missingSecurityRecord,
    prewriterBinding: {
      ...input.prewriterBinding,
      selection: { ...input.prewriterBinding.selection, risk_flags: [] },
      lifecycleRisk: 'low',
    },
  };

  expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [missingRisk])).toThrow();
  const changedSource = configuredFrontierRepairFixture(true, true);
  expect(validateConfiguredFrontierRepairReceipt(changedSource).branch).toBe('configured_frontier');
  expect(changedSource.receipt.request.action.request.scope_digest).not.toBe(
    changedSource.receipt.request.action.source_scope_digest,
  );

  const missingSourceChanges = {
    ...changedSource,
    receipt: { ...changedSource.receipt, request: { ...changedSource.receipt.request, authorizedSourceChanges: [] } },
  };

  expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [missingSourceChanges])).toThrow();
};

const leaseExpiry = () => {
  const input = configuredFrontierRepairFixture(true);

  const ledger = {
    ...input.receipt.successor_ledger,
    tickets: input.receipt.successor_ledger.tickets.map((ticket) =>
      ticket.status === 'active' ? { ...ticket, expires_at: '2020-01-01T00:00:00.000Z' } : ticket,
    ),
    claims: input.receipt.successor_ledger.claims.map((claim) =>
      claim.status === 'active' ? { ...claim, lease_expires_at: '2020-01-01T00:00:00.000Z' } : claim,
    ),
  };

  const receipt = {
    ...input.receipt,
    successor_ledger: ledger,
    ledger_version: { ...input.receipt.ledger_version, digest: canonicalJsonDigest(ledger) },
  };

  const current = { ...input.current, ledger, ledger_version: receipt.ledger_version };
  const historical = { receipt, prewriterBinding: input.prewriterBinding };
  expect(continuationRepair.validateConfiguredFrontierReceiptStructure(historical).branch).toBe('configured_frontier');
  expect(() => validateConfiguredFrontierRepairReceipt({ ...historical, current })).toThrow(/expired/);
  const currentWork = requireFixtureValue(input.current.work, 'current frontier work');

  const advanced = {
    ...input,
    current: { ...input.current, work: { ...currentWork, revision: currentWork.revision + 1 } },
  };

  expect(() => invokeUntrusted(validateConfiguredFrontierRepairReceipt, [advanced])).toThrow(/dependency/);
  expect(invokeUntrusted(continuationRepair.validateConfiguredFrontierReceiptStructure, [advanced])).toMatchObject({
    branch: 'configured_frontier',
  });
  expect(continuationRepair.validateConfiguredFrontierReceiptStructure({ receipt }).branch).toBe('configured_frontier');
  expect(() => validateConfiguredFrontierRepairReceipt({ receipt: input.receipt, current: input.current })).toThrow(
    /trusted current prewriter binding/,
  );
};

const successorDrift = () => {
  const input = configuredFrontierRepairFixture(true);
  const work = input.receipt.successor_work;

  const changed: readonly WorkState[] = [
    { ...work, execution: { ...work.execution, run_id: 'replacement-run' } },
    { ...work, lifecycle: { ...work.lifecycle, risk: 'low' } },
    {
      ...work,
      lifecycle: {
        ...work.lifecycle,
        scope: { ...work.lifecycle.scope, allowed_paths: [...work.lifecycle.scope.allowed_paths, 'extra.ts'] },
      },
    },
    {
      ...work,
      contracts: { ...work.contracts, scope: { ...work.contracts.scope, path: '.agent/another-scope.json' } },
    },
    {
      ...work,
      artifacts: [
        {
          artifact_id: 'forged',
          path: 'extra.json',
          schema: 'WorkItem/v1',
          sha256: '7'.repeat(64),
          stage_id: 'intake',
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: ['AC-1'],
        },
      ],
    },
  ];

  for (const successor of changed) {
    const receipt = {
      ...input.receipt,
      successor_work: successor,
      successor_binding: successor.binding,
      work_version: { revision: successor.revision, digest: canonicalJsonDigest(successor) },
    };

    expect(() =>
      invokeUntrusted(continuationRepair.validateConfiguredFrontierReceiptStructure, [{ receipt }]),
    ).toThrow();
  }
};

const joinHistory = () => {
  const input = configuredFrontierRepairFixture(true);

  const rebind = (
    prior: WorkState,
    successor: WorkState,
    priorLedger = input.receipt.prior_ledger,
    successorLedger = input.receipt.successor_ledger,
  ) => {
    const priorVersion = { revision: prior.revision, digest: canonicalJsonDigest(prior) };
    const priorLedgerVersion = { revision: priorLedger.revision, digest: canonicalJsonDigest(priorLedger) };
    const request = { ...input.receipt.request, expectedWork: priorVersion, expectedLedger: priorLedgerVersion };

    return {
      receipt: {
        ...input.receipt,
        request,
        request_digest: canonicalJsonDigest(request),
        authorization: { ...input.receipt.authorization, request_digest: canonicalJsonDigest(request) },
        prior_work: prior,
        prior_work_version: priorVersion,
        prior_ledger: priorLedger,
        prior_ledger_version: priorLedgerVersion,
        successor_work: successor,
        successor_binding: successor.binding,
        work_version: { revision: successor.revision, digest: canonicalJsonDigest(successor) },
        successor_ledger: successorLedger,
        ledger_version: { revision: successorLedger.revision, digest: canonicalJsonDigest(successorLedger) },
      },
    };
  };

  const prior = input.receipt.prior_work,
    next = input.receipt.successor_work;

  expect(() =>
    continuationRepair.validateConfiguredFrontierReceiptStructure(
      rebind(
        { ...prior, execution: { ...prior.execution, run_id: 'borrowed-run' } },
        { ...next, execution: { ...next.execution, run_id: 'borrowed-run' } },
      ),
    ),
  ).toThrow();

  const scope = {
    ...prior.lifecycle.scope,
    allowed_paths: ['unrelated.ts'],
    fingerprint_paths: ['unrelated.ts'],
    implementation_paths: ['unrelated.ts'],
  };

  expect(() =>
    continuationRepair.validateConfiguredFrontierReceiptStructure(
      rebind(
        { ...prior, lifecycle: { ...prior.lifecycle, scope } },
        { ...next, lifecycle: { ...next.lifecycle, scope } },
      ),
    ),
  ).toThrow();
  const wrongSource = '7'.repeat(64);

  const wrongPriorLedger = {
    ...input.receipt.prior_ledger,
    tickets: input.receipt.prior_ledger.tickets.map((ticket) => ({ ...ticket, source_revision: wrongSource })),
    operations: input.receipt.prior_ledger.operations.map((operation) => ({
      ...operation,
      source_revision: wrongSource,
    })),
  };

  const wrongNextLedger = {
    ...input.receipt.successor_ledger,
    tickets: input.receipt.successor_ledger.tickets.map((ticket) =>
      ticket.status === 'released' ? { ...ticket, source_revision: wrongSource } : ticket,
    ),
    operations: wrongPriorLedger.operations,
  };

  expect(() =>
    continuationRepair.validateConfiguredFrontierReceiptStructure(
      rebind(
        {
          ...prior,
          binding: { ...prior.binding, work_source_revision: wrongSource },
          lifecycle: { ...prior.lifecycle, source_revision: wrongSource },
        },
        next,
        wrongPriorLedger,
        wrongNextLedger,
      ),
    ),
  ).toThrow();

  const malformedLedgerMutators: readonly ((ledger: MutableCoordinationLedger) => void)[] = [
    (ledger) => {
      requireFixtureValue(ledger.operations[0], 'first ledger operation')['from_ledger_revision'] = 1.5;
    },
    (ledger) => {
      requireFixtureValue(ledger.operations[0], 'first ledger operation')['to_ledger_revision'] =
        Number.MAX_SAFE_INTEGER + 1;
    },
    (ledger) => {
      const firstOperation = requireFixtureValue(ledger.operations[0], 'first ledger operation');
      ledger.operations.push({ ...firstOperation, operation_id: 'malformed-kind', kind: 'acquire' });
    },
    (ledger) => {
      requireFixtureValue(ledger.tickets[0], 'first ledger ticket').generation = 1.5;
      requireFixtureValue(ledger.claims[0], 'first ledger claim').generation = 1.5;
    },
    (ledger) => {
      requireFixtureValue(ledger.tickets[0], 'first ledger ticket').sequence = Number.MAX_SAFE_INTEGER + 1;
    },
  ];

  for (const mutate of malformedLedgerMutators) {
    const malformed = mutableCoordinationLedger(input.receipt.prior_ledger);
    mutate(malformed);

    const nextLedger = {
      ...input.receipt.successor_ledger,
      operations: malformed.operations,
      tickets: [
        requireFixtureValue(malformed.tickets[0], 'malformed first ticket'),
        requireFixtureValue(input.receipt.successor_ledger.tickets[1], 'successor second ticket'),
      ],
      claims: [
        requireFixtureValue(malformed.claims[0], 'malformed first claim'),
        requireFixtureValue(input.receipt.successor_ledger.claims[1], 'successor second claim'),
      ],
    };

    expect(() =>
      continuationRepair.validateConfiguredFrontierReceiptStructure(rebind(prior, next, malformed, nextLedger)),
    ).toThrow(/coordination ledger rejected|non-canonical JSON number/);
  }

  const wrongRevision = { ...input.receipt.successor_ledger, revision: input.receipt.prior_ledger.revision + 2 };
  expect(() =>
    continuationRepair.validateConfiguredFrontierReceiptStructure(
      rebind(prior, next, input.receipt.prior_ledger, wrongRevision),
    ),
  ).toThrow();
  const originalTransition = input.receipt.request.sourceTransition.transition;

  if (originalTransition.schema !== 'RuntimeConfigDeliveryTransition/v1')
    throw new Error('Frontier fixture did not provide its runtime config delivery transition');

  const request = {
    ...input.receipt.request,
    expectedMaintenanceGeneration: originalTransition.fence.generation + 1,
  };

  const receipt = {
    ...input.receipt,
    request,
    request_digest: canonicalJsonDigest(request),
    authorization: { ...input.receipt.authorization, request_digest: canonicalJsonDigest(request) },
  };

  expect(() => continuationRepair.validateConfiguredFrontierReceiptStructure({ receipt })).toThrow();
};

/** Seed validated code history in an isolated reader fixture; this is not native adoption proof. */
function seedQualifiedCodeReaderHop(f: Awaited<ReturnType<typeof continuationFixture>>, label: 'H1' | 'H2') {
  const current = f.store.readHostStateSnapshot(f.identity),
    journal = requireFixtureValue(f.store.readWorkSessionJournal(f.identity), 'code reader journal');

  const work = requireFixtureValue(current.work, 'code reader work'),
    lease = requireFixtureValue(work.lease, 'code reader work lease'),
    journalSourceScope = requireFixtureValue(journal.state.source_scope, 'code reader journal source scope'),
    currentWorkVersion = requireFixtureValue(current.workVersion, 'code reader work version'),
    currentLedgerVersion = requireFixtureValue(current.ledgerVersion, 'code reader ledger version'),
    prior = f.store.readQualifiedRuntimeCodeContinuations(f.identity, 1).at(-1);

  const paths = prior?.request.currentRuntimeCodePaths ?? ['packages/agent/bin/run.mjs'];

  const request = validateQualifiedRuntimeCodeContinuationRequest({
    schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: lease.thread_id,
    leaseGeneration: lease.generation,
    expectedWork: currentWorkVersion,
    expectedLedger: currentLedgerVersion,
    expectedJournal: journal.version,
    expectedMaintenanceGeneration: current.maintenanceGeneration,
    originalSourceScopeDigest: work.binding.work_source_revision,
    journalSourceScopeDigest: journalSourceScope.digest,
    oldRuntimeCodeDigest: work.binding.runtime_code_digest,
    currentRuntimeCodeDigest: canonicalJsonDigest('fixture-code-' + label),
    oldRuntimeCodePaths: paths,
    currentRuntimeCodePaths: paths,
    oldManifestRef: prior?.request.currentManifestRef ?? '.tmp/fixture/old-manifest.json',
    oldManifestDigest: prior?.request.currentManifestDigest ?? canonicalJsonDigest('fixture-old-manifest'),
    oldInstallRef: prior?.request.currentInstallRef ?? '.tmp/fixture/old-install.json',
    currentManifestRef: '.tmp/fixture/' + label + '-manifest.json',
    currentManifestDigest: canonicalJsonDigest(label + '-manifest'),
    currentInstallRef: '.tmp/fixture/' + label + '-install.json',
    systemUpdateRef: '.tmp/fixture/' + label + '-install.json',
    systemUpdateOperationId: 'fixture-update-' + label,
    nativeSelfAttestationDigest: canonicalJsonDigest(label + '-self'),
  });

  const next = {
    ...work,
    revision: work.revision + 1,
    binding: {
      ...work.binding,
      runtime_code_digest: request.currentRuntimeCodeDigest,
      runtime_source_revision: request.currentRuntimeCodeDigest,
    },
    lifecycle: {
      ...work.lifecycle,
      revision: work.revision + 1,
      config_binding: { ...work.lifecycle.config_binding, runtime_code_digest: request.currentRuntimeCodeDigest },
    },
  };

  const endpoint = (current: boolean) =>
    current
      ? {
          codeDigest: request.currentRuntimeCodeDigest,
          codePaths: request.currentRuntimeCodePaths,
          manifestRef: request.currentManifestRef,
          manifestDigest: request.currentManifestDigest,
          installRef: request.currentInstallRef,
        }
      : {
          codeDigest: request.oldRuntimeCodeDigest,
          codePaths: request.oldRuntimeCodePaths,
          manifestRef: request.oldManifestRef,
          manifestDigest: request.oldManifestDigest,
          installRef: request.oldInstallRef,
        };

  const receipt = validateQualifiedRuntimeCodeContinuationReceipt({
    schema: 'QualifiedRuntimeCodeContinuationReceipt/v1',
    request,
    request_digest: canonicalJsonDigest(request),
    protected_work_digest: runtimeCodeContinuationProtectedWorkDigest(work),
    work_version: { revision: next.revision, digest: canonicalJsonDigest(next) },
    endpoint_proof: {
      oldRuntime: endpoint(false),
      currentRuntime: endpoint(true),
      systemUpdate: { ref: request.systemUpdateRef, operationId: request.systemUpdateOperationId },
      nativeSelfAttestationDigest: request.nativeSelfAttestationDigest,
    },
    status: 'adopted',
    rights_granted: false,
    accepted_result: false,
    runtime_acceptance: false,
  });

  f.db
    .transaction(() => {
      f.db.exec(
        'CREATE TABLE IF NOT EXISTS agent_host_qualified_runtime_code_continuation (workspace_id TEXT NOT NULL,work_id TEXT NOT NULL,attempt INTEGER NOT NULL,request_id TEXT NOT NULL,work_revision INTEGER NOT NULL,payload TEXT NOT NULL,digest TEXT NOT NULL,PRIMARY KEY(workspace_id,work_id,attempt,request_id),UNIQUE(workspace_id,work_id,work_revision))',
      );
      f.db
        .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='work'")
        .run(next.revision, canonicalJson(next), canonicalJsonDigest(next), f.workspaceId);
      f.db
        .query('INSERT INTO agent_host_qualified_runtime_code_continuation VALUES(?,?,?,?,?,?,?)')
        .run(
          f.workspaceId,
          f.identity.work_id,
          1,
          receipt.request_digest,
          next.revision,
          canonicalJson(receipt),
          canonicalJsonDigest(receipt),
        );
    })
    .immediate();

  return receipt;
}

const historyRead = async () => {
  const input = configuredFrontierRepairFixture(true);
  const f = await continuationFixture({ identity: input.receipt.request.identity });
  seedFrontierHostFixture(f, input);
  expect(f.store.readHostStateSnapshot(f.identity).workVersion).toEqual(input.receipt.work_version);

  const progressed = {
    ...input.receipt.successor_work,
    revision: 12,
    lifecycle: { ...input.receipt.successor_work.lifecycle, revision: 12 },
  };

  f.db
    .query("UPDATE agent_host_state SET revision=?,payload=?,digest=? WHERE workspace_id=? AND kind='work'")
    .run(12, canonicalJson(progressed), canonicalJsonDigest(progressed), f.workspaceId);
  expect(f.store.readHostStateSnapshot(f.identity).work).toEqual(progressed);
  expect(
    requireFixtureTextColumn(
      f.db.query('SELECT payload FROM agent_host_delivered_work_continuation WHERE workspace_id=?').get(f.workspaceId),
      'payload',
    ),
  ).toBe(canonicalJson(input.receipt));
  expect(input.receipt.successor_journal.completed).toEqual(input.receipt.prior_journal.completed);
};

function resumeFrontierBridgeFixture({
  root,
  workspaceId,
  identity,
  context,
  selection,
  observations,
  runId,
}: {
  root: string;
  workspaceId: string;
  identity: WorkIdentity;
  context: SessionHandoffContext;
  selection: WorkItemSelection;
  observations: SessionBridgeObservation[];
  runId: string;
}) {
  const bridgePayload = path.join(root, 'current-bridge-fixture.json');
  writeFileSync(
    bridgePayload,
    JSON.stringify({ root, workspaceId, identity, context, selection, observations, runId }),
  );
  const sourceBase = pathToFileURL(path.join(runtimeRoot, 'packages', 'agent', 'src') + path.sep).href;

  const code = `import fs from 'node:fs'; import {Database} from 'bun:sqlite';
import {loadRuntimeConfig} from '${sourceBase}config/runtime-config.ts';
import {HostStateStore} from '${sourceBase}host-state.ts';
import {MastraSessionLedger,sessionHandoffDatabasePath} from '${sourceBase}orchestration/persistent-session-handoff.ts';
import {MastraSessionBridge} from '${sourceBase}orchestration/mastra-session-bridge.ts';
const value=JSON.parse(fs.readFileSync(process.env.VIDA_BRIDGE_INPUT,'utf8')); const config=loadRuntimeConfig(value.root);
const traceEnabled=process.env.VIDA_FRONTIER_PHASE_TRACE==='1';
const mark=(phase,edge,started)=>{if(traceEnabled)process.stderr.write(JSON.stringify({event:'frontier-phase',phase,edge,elapsed_ms:Math.round((performance.now()-started)*100)/100})+'\\n')};
const timed=(phase,run)=>{const started=traceEnabled?performance.now():0;mark(phase,'start',started);try{return run()}finally{mark(phase,'end',started)}};
const timedAsync=async(phase,run)=>{const started=traceEnabled?performance.now():0;mark(phase,'start',started);try{return await run()}finally{mark(phase,'end',started)}};
if(traceEnabled){
let profileOne;
if(process.env.VIDA_FRONTIER_CPU_PROFILE_PATH){const {profile}=await import('bun:jsc');let sampled=false;profileOne=(label,call)=>{if(label!=='host.assertSessionProducerCurrent'||sampled)return call();sampled=true;let result;const report=profile(()=>{result=call()},1000);fs.writeFileSync(process.env.VIDA_FRONTIER_CPU_PROFILE_PATH,JSON.stringify(report),{flag:'wx'});return result}};
const traceMethod=(owner,name,label,asyncResult=false)=>{const original=owner[name];if(typeof original!=='function')throw Error('Fixture trace method is missing: '+label);owner[name]=function(...args){const call=()=>original.call(this,...args);return asyncResult?timedAsync(label,call):timed(label,()=>profileOne?profileOne(label,call):call())}};
for(const name of ['readDeliveredWorkContinuationReceipt','readFailedPrewriterRecoveryReceipt','readQualifiedRuntimeCodeContinuations','readHostStateSnapshot','assertSessionProducerCurrent','settleSessionProducer'])traceMethod(HostStateStore.prototype,name,'host.'+name);
for(const name of ['beginSessionProducer','syncFromSessionProducer','resume'])traceMethod(MastraSessionLedger.prototype,name,'ledger.'+name);
traceMethod(MastraSessionBridge.prototype,'snapshot','bridge.inner-snapshot',true);
const {LibSQLStore}=await import('@mastra/libsql');traceMethod(LibSQLStore.prototype,'init','storage.init',true);
}
const database=new Database(sessionHandoffDatabasePath(value.root,config),{strict:true}); const host=new HostStateStore(database,value.workspaceId,undefined,undefined,undefined,undefined,value.root);
const ledger=new MastraSessionLedger(database,value.workspaceId,config,value.root,host);
const args={repositoryRoot:value.root,config,selection:value.selection,context:value.context,workflowId:'task_execution',workspaceId:value.workspaceId,ledger,projectIds:['agent'],lifecycleRisk:'high',configuredFrontier:{identity:value.identity,attempt:1}};
const bridge=await timedAsync('bridge.open',()=>MastraSessionBridge.open(args)); const before=await timedAsync('bridge.snapshot',()=>bridge.snapshot()); const after=await timedAsync('bridge.resume',()=>bridge.resume(before.step_id,value.observations,ledger.resume(value.identity.work_id,1).state.source_scope));
const reopened=await timedAsync('bridge.reopen',()=>MastraSessionBridge.open(args)); const restart=await timedAsync('bridge.restart-snapshot',()=>reopened.snapshot());
fs.writeFileSync(value.root+'/bridge-result.json',JSON.stringify({before,after,restart,retained:host.readDeliveredWorkContinuationReceipt(value.identity,1)})); process.exit(0);`;

  const childEnvironment: NodeJS.ProcessEnv = {
    ...pinnedEnvironment(process.execPath),
    VIDA_BRIDGE_INPUT: bridgePayload,
    VIDA_FRONTIER_PHASE_TRACE: process.env.VIDA_FRONTIER_PHASE_TRACE === '1' ? '1' : '0',
  };

  if (process.env.VIDA_FRONTIER_CPU_PROFILE_PATH !== undefined)
    Object.assign(childEnvironment, { VIDA_FRONTIER_CPU_PROFILE_PATH: process.env.VIDA_FRONTIER_CPU_PROFILE_PATH });

  const child = boundedSpawnSync(
    spawnSync,
    process.execPath,
    ['-e', code],
    {
      cwd: path.join(runtimeRoot, 'packages', 'agent'),
      windowsHide: true,
      encoding: 'utf8',
      env: childEnvironment,
      budget: executionBudget(60_000),
    },
    'fixture same-run frontier resume',
  );

  if (process.env.VIDA_FRONTIER_PHASE_TRACE === '1' && isStringValue(child.stderr))
    for (const line of child.stderr.split('\n'))
      if (line.startsWith('{"event":"frontier-phase"')) process.stderr.write(line + '\n');

  if (child.error || child.signal || child.status !== 0) retainContinuationFixtureRoot(root);
  expect(child.error).toBeUndefined();
  expect(child.signal).toBeNull();

  if (child.status !== 0) throw new Error(isStringValue(child.stderr) ? child.stderr : 'Fixture bridge failed');
  const decoded: unknown = JSON.parse(readFileSync(path.join(root, 'bridge-result.json'), 'utf8'));

  if (!isPlainRecord(decoded)) throw new Error('Fixture bridge result is not an object');

  return {
    before: requireSessionBridgeSnapshot(decoded.before),
    after: requireSessionBridgeSnapshot(decoded.after),
    restart: requireSessionBridgeSnapshot(decoded.restart),
    retained: decoded.retained,
  };
}

export {
  staleRepair,
  snapshotValidation,
  waveProof,
  leaseExpiry,
  successorDrift,
  joinHistory,
  historyRead,
  seedQualifiedCodeReaderHop,
  resumeFrontierBridgeFixture,
};
