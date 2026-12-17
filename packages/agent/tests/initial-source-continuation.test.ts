import { qualifiedRuntimeCodeEndpointFixture } from './helpers/qualified-runtime-code-fixture.ts';
import {
  withInitialSourceCleanup as withCleanup,
  hostStore,
  hostLedger,
  hostDatabase,
  admittedInput,
  workLease,
  workRunId,
  completeHostState,
  currentJournal,
  continuationState,
  changeOneAcceptedDocument,
  currentProof,
  initialRequest,
  frontierCodeRequest,
  fixtureFrontierProof,
  trustedHostFixtureVerifier,
  withExpiredOwner,
} from './helpers/initial-source-work-fixture.ts';
import {
  completedSourceRecoveryCase,
  expectNoChange,
  expectedRunVersion,
  firstValue,
  fixtureChild,
  isUnknownCallable,
  parseIssuedActions,
  prepareInitialSourceWaveOne,
  registerFixtureTest,
  requireRecord,
  requireString,
  runAgent,
  withInitialWork,
  withoutFrontierCodeBinding,
} from './helpers/initial-source-continuation-shared.ts';
import { test, expect, spyOn } from 'bun:test';
import { Database, type SQLQueryBindings } from 'bun:sqlite';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { loadRuntimeConfig, runtimeConfigDigest, runtimePackageCodePaths } from '../src/config/runtime-config.ts';
import { requireSafeRepositoryAccess } from '../src/config/safe-repository-access.ts';
import { snapshotDeclaredSources } from '../src/orchestration/scoped-source-snapshot.ts';
import { HostStateStore } from '../src/host-state.ts';
import {
  initialSourceFrontierCodeRebindRecord,
  validateInitialSourceFrontierCodeRebindReceipt,
} from '../src/orchestration/initial-source-frontier-code-rebind.ts';
import {
  validateQualifiedRuntimeCodeContinuationRequest,
  validateQualifiedRuntimeCodePreparedPlanRefresh,
} from '../src/orchestration/qualified-runtime-code-continuation.ts';
import {
  MastraSessionLedger,
  openConfiguredMastraSessionLedger,
} from '../src/orchestration/persistent-session-handoff.ts';
import { readInitialSourceContinuationSessionEngineSnapshot } from '../src/orchestration/session-engine-snapshot.ts';
import { validateInitialSourceContinuationRequest } from '../src/orchestration/initial-source-continuation.ts';
import type { CoordinationLedger } from '../src/contracts/envelopes.ts';
import type { InitialSourceFrontierCodeRebindRequest } from '../src/orchestration/initial-source-frontier-code-rebind.ts';
import type { MastraSessionLedger as MastraSessionLedgerType } from '../src/orchestration/persistent-session-handoff.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

/** Pure request fixtures establish no Host authority or native qualification. */
if (!fixtureChild) {
  test('prepared code refresh permits only the current native target fields', () => {
    const prior = validateQualifiedRuntimeCodeContinuationRequest({
      schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
      identity: {
        repository_id: 'fixture',
        project_ids: ['agent'],
        integrations_digest: 'a'.repeat(64),
        work_id: 'work',
      },
      attempt: 1,
      nativeSessionHandle: 'fixture-owner',
      leaseGeneration: 1,
      expectedWork: { revision: 2, digest: 'b'.repeat(64) },
      expectedLedger: { revision: 3, digest: 'c'.repeat(64) },
      expectedJournal: { revision: 4, digest: 'd'.repeat(64) },
      expectedMaintenanceGeneration: 0,
      originalSourceScopeDigest: 'e'.repeat(64),
      journalSourceScopeDigest: 'f'.repeat(64),
      oldRuntimeCodeDigest: '0'.repeat(64),
      currentRuntimeCodeDigest: '1'.repeat(64),
      oldRuntimeCodePaths: ['bin/run.mjs'],
      currentRuntimeCodePaths: ['bin/run.mjs'],
      oldManifestRef: '.tmp/parent/manifest.json',
      oldManifestDigest: '2'.repeat(64),
      oldInstallRef: '.tmp/parent/install.json',
      currentManifestRef: '.tmp/current/manifest.json',
      currentManifestDigest: '3'.repeat(64),
      currentInstallRef: '.tmp/current/install.json',
      systemUpdateRef: '.tmp/current/install.json',
      systemUpdateOperationId: 'fixture-current',
      nativeSelfAttestationDigest: '4'.repeat(64),
    });

    const target = {
      ...prior,
      currentRuntimeCodeDigest: '5'.repeat(64),
      currentRuntimeCodePaths: ['bin/run.mjs', 'src/host-state.ts'],
      currentManifestRef: '.tmp/next/manifest.json',
      currentManifestDigest: '6'.repeat(64),
      currentInstallRef: '.tmp/next/install.json',
      systemUpdateRef: '.tmp/next/install.json',
      systemUpdateOperationId: 'fixture-next',
      nativeSelfAttestationDigest: '7'.repeat(64),
    };

    expect(validateQualifiedRuntimeCodePreparedPlanRefresh(prior, target)).toEqual(target);
    expect(validateQualifiedRuntimeCodePreparedPlanRefresh(prior, prior)).toEqual(prior);

    for (const changed of [
      { identity: { ...prior.identity, repository_id: 'foreign' } },
      { identity: { ...prior.identity, project_ids: ['plugin'] } },
      { identity: { ...prior.identity, integrations_digest: '8'.repeat(64) } },
      { identity: { ...prior.identity, work_id: 'other-work' } },
      { attempt: 2 },
      { nativeSessionHandle: 'foreign-owner' },
      { leaseGeneration: 2 },
      { expectedWork: { ...prior.expectedWork, revision: 3 } },
      { expectedLedger: { ...prior.expectedLedger, digest: '8'.repeat(64) } },
      { expectedJournal: { ...prior.expectedJournal, revision: 5 } },
      { expectedMaintenanceGeneration: 1 },
      { originalSourceScopeDigest: '8'.repeat(64) },
      { journalSourceScopeDigest: '8'.repeat(64) },
      { oldRuntimeCodeDigest: '8'.repeat(64) },
      { oldRuntimeCodePaths: ['src/host-state.ts'] },
      { oldManifestRef: '.tmp/foreign/manifest.json' },
      { oldManifestDigest: '8'.repeat(64) },
      { oldInstallRef: '.tmp/foreign/install.json' },
    ])
      expect(() => validateQualifiedRuntimeCodePreparedPlanRefresh(prior, { ...target, ...changed })).toThrow(
        /changed original identity, parent, Source or CAS/,
      );

    for (const changed of [
      { currentRuntimeCodeDigest: prior.oldRuntimeCodeDigest },
      { currentRuntimeCodePaths: ['../escape'] },
      { currentManifestRef: '/outside/manifest.json' },
      { nativeSelfAttestationDigest: 'invalid' },
      { extra: true },
    ])
      expect(() => validateQualifiedRuntimeCodePreparedPlanRefresh(prior, { ...target, ...changed })).toThrow();
  });
}

registerFixtureTest(
  'continues real admitted initial work on the same attempt and replays its durable receipt',
  async () =>
    withInitialWork(async (f) => {
      const { priorRunId, args, reportedStateVersion, summary, observation } = await prepareInitialSourceWaveOne(f);
      const reportedLedger = hostLedger(f);
      reportedLedger.close();
      f.ledger = null;
      f.store = null;

      const prewriter = requireRecord(
        await runAgent([...args, ...expectedRunVersion(reportedStateVersion), '--issue-wave', 'true']),
        'initial Source prewriter issue',
      );

      expect(requireString(prewriter.status, 'prewriter status')).toBe('wave_issued');
      expect(requireString(prewriter.mastra_run_id, 'prewriter mastra_run_id')).toBe(priorRunId);
      const prewriterActions = parseIssuedActions(prewriter.issued_actions, 'prewriter actions');
      expect(prewriterActions.length).toBeGreaterThan(0);
      expect(prewriterActions.every((item) => item.request.stage_id === 'review_source_prewrite')).toBe(true);
      const firstPrewriter = firstValue(prewriterActions, 'prewriter actions');
      expect(
        firstPrewriter.development_packet?.implementation_constraints.some((value) => value.includes(summary)),
      ).toBe(true);

      const completedLedger = openConfiguredMastraSessionLedger(f.root);
      f.ledger = completedLedger;
      f.store = completedLedger.hostState;
      const journal = currentJournal(f);
      expect(journal.state.run_id).toBe(priorRunId);
      expect(journal.state.completed).toHaveLength(1);
      const completedWave = firstValue(journal.state.completed, 'Completed Initial Source Journal wave');
      expect(firstValue(completedWave.items, 'Completed Initial Source Journal observation').observation).toEqual(
        observation,
      );
      expect(journal.state.items.every((item) => item.issue_id !== null)).toBe(true);
      expect(journal.state.items.every((item) => item.request.stage_id === 'review_source_prewrite')).toBe(true);
    }),
);

registerFixtureTest(
  'recovers the exact completed Initial Source writer report into a readonly follow-up under current code',
  completedSourceRecoveryCase('none'),
);

registerFixtureTest(
  'refreshes SAME prepared code plan with unchanged Host state and guarded crash concurrency',
  completedSourceRecoveryCase('guards'),
);

registerFixtureTest(
  'retries SAME prepared code plan after terminated publication before replacement',
  completedSourceRecoveryCase('crash-before'),
);

registerFixtureTest(
  'retries SAME prepared code plan after terminated publication after replacement',
  completedSourceRecoveryCase('crash-after'),
);

registerFixtureTest(
  'rebinds code at the real unissued readonly frontier without changing source authority',
  async () => {
    await withInitialWork(async (f) => {
      await prepareInitialSourceWaveOne(f);
      const request = frontierCodeRequest(f);
      const proof = fixtureFrontierProof(request);
      const before = continuationState(f);
      const initialReceiptBefore = hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1);

      const sourceAuthorization = before.work.lifecycle.references.find(
        (entry) => entry.artifact_schema === 'LocalSourceWriteAuthorization/v1',
      );

      const retainedPaths = [
        f.scopePath,
        f.acceptancePath,
        f.sourceAuthorizationPath,
        f.intakePath,
        f.rawIntakePath,
        ...f.documents,
      ];

      const retainedBytes = retainedPaths.map((relative) => readFileSync(path.join(f.root, relative)));

      const commit = () =>
        hostStore(f).commitReadOnlyFrontierRuntimeCode(request, trustedHostFixtureVerifier(f, proof));

      const storedValue = commit();
      const receipt = validateInitialSourceFrontierCodeRebindReceipt(storedValue);
      expect(receipt.status).toBe('rebound');
      expect(receipt.rights_granted).toBe(false);
      expect(receipt.accepted_result).toBe(false);
      expect(receipt.runtime_acceptance).toBe(false);
      expect(receipt.record.request.runtimeCodePaths).toEqual(
        [...runtimePackageCodePaths(f.config.runtime.bundle)].sort(),
      );
      expect(receipt.record.endpoint_proof).toEqual(proof);
      expect(receipt.record.prior_ledger).toEqual(before.ledger);
      expect(receipt.record.prior_journal).toEqual(before.journal);

      const foreignEndpointRecord = {
        ...receipt.record,
        endpoint_proof: { ...receipt.record.endpoint_proof, systemUpdateOperationId: 'foreign-system-update' },
      };

      expect(() =>
        validateInitialSourceFrontierCodeRebindReceipt({
          ...receipt,
          record: foreignEndpointRecord,
          record_digest: initialSourceFrontierCodeRebindRecord(foreignEndpointRecord).digest,
        }),
      ).toThrow(/endpoint proof differs from request/u);

      const after = continuationState(f);
      expect(after.work).toEqual(receipt.record.successor_work);
      expect(withoutFrontierCodeBinding(after.work)).toEqual(withoutFrontierCodeBinding(before.work));
      expect(after.work.revision).toBe(before.work.revision + 1);
      expect(after.work.lifecycle.revision).toBe(before.work.lifecycle.revision + 1);
      expect(after.work.binding.runtime_code_digest).toBe(request.newRuntimeCodeDigest);
      expect(after.ledger).toEqual(before.ledger);
      expect(after.journal).toEqual(before.journal);
      expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toEqual(initialReceiptBefore);
      expect(sourceAuthorization).toBeDefined();

      for (const [index, relative] of retainedPaths.entries()) {
        const retained = retainedBytes[index];

        if (retained === undefined) throw new Error('Initial Source fixture beforeimage is missing');
        expect(readFileSync(path.join(f.root, relative))).toEqual(retained);
      }

      expect(
        hostStore(f).readInitialSourceFrontierCodeRebindReceipt(f.identity, 1, receipt.original_receipt_id),
      ).toEqual(receipt);
      expect(commit()).toEqual(receipt);
      expect(continuationState(f)).toEqual(after);
      const initialReceipt = hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1);

      if (!initialReceipt) throw new Error('Initial Source lineage fixture receipt is unavailable');

      const binding = {
        repositoryRoot: f.root,
        config: f.config,
        selection: admittedInput(f).selection,
        context: { ...admittedInput(f).context, scope_digest: request.sourceScopeDigest },
        workflowId: 'task_execution',
        runId: workRunId(after.work),
      };

      expect(after.journal.source_scope?.digest).toBe(initialReceipt.request.currentSourceScope.digest);
      const engineJournal = currentJournal(f);
      const engineHost = hostStore(f).readHostStateSnapshot(f.identity);
      expect(() =>
        readInitialSourceContinuationSessionEngineSnapshot(binding, initialReceipt, engineJournal, engineHost),
      ).toThrow();
      expect(
        readInitialSourceContinuationSessionEngineSnapshot(binding, initialReceipt, engineJournal, engineHost, receipt)
          .run_id,
      ).toBe(binding.runId);
      expect(() =>
        validateInitialSourceFrontierCodeRebindReceipt({
          ...receipt,
          record: {
            ...receipt.record,
            work_version: { ...receipt.record.work_version, extra: true },
          },
        }),
      ).toThrow();
      expect(() =>
        readInitialSourceContinuationSessionEngineSnapshot(binding, initialReceipt, engineJournal, engineHost, {
          ...receipt,
          current_runtime_code_digest: canonicalJsonDigest('changed-code'),
        }),
      ).toThrow();

      const producer = hostLedger(f).beginSessionProducer({
        ...binding,
        projectIds: f.identity.project_ids,
        phase: 'initialize',
      });

      hostStore(f).assertSessionProducerCurrent(producer);
      hostStore(f).settleSessionProducer(producer, after.journalVersion);
      expect(continuationState(f)).toEqual(after);

      const codeRequest = validateQualifiedRuntimeCodeContinuationRequest({
        schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
        identity: f.identity,
        attempt: 1,
        nativeSessionHandle: workLease(after.work).thread_id,
        leaseGeneration: workLease(after.work).generation,
        expectedWork: after.workVersion,
        expectedLedger: after.ledgerVersion,
        expectedJournal: after.journalVersion,
        expectedMaintenanceGeneration: after.maintenanceGeneration,
        originalSourceScopeDigest: after.work.binding.work_source_revision,
        journalSourceScopeDigest: request.sourceScopeDigest,
        oldRuntimeCodeDigest: request.newRuntimeCodeDigest,
        currentRuntimeCodeDigest: canonicalJsonDigest('fixture-qualified-code-after-frontier'),
        oldRuntimeCodePaths: request.runtimeCodePaths,
        currentRuntimeCodePaths: request.runtimeCodePaths,
        oldManifestRef: request.successorManifestRef,
        oldManifestDigest: request.successorManifestDigest,
        oldInstallRef: request.systemUpdateRef,
        currentManifestRef: '.tmp/fixture/later-code-manifest.json',
        currentManifestDigest: canonicalJsonDigest('fixture-later-code-manifest'),
        currentInstallRef: '.tmp/fixture/later-code-install.json',
        systemUpdateRef: '.tmp/fixture/later-code-install.json',
        systemUpdateOperationId: 'fixture-later-code-install',
        nativeSelfAttestationDigest: canonicalJsonDigest('fixture-later-code-self'),
      });
      // Endpoint fixtures prove this reader join, not native qualification or rights.

      hostStore(f).commitQualifiedRuntimeCodeContinuation(codeRequest, qualifiedRuntimeCodeEndpointFixture);
      const later = continuationState(f);
      expect(later.journal).toEqual(after.journal);
      expect(later.ledger).toEqual(after.ledger);
      expect(later.work.lease).toEqual(after.work.lease);
      expect(
        hostStore(f).readInitialSourceFrontierCodeRebindReceipt(f.identity, 1, receipt.original_receipt_id),
      ).toEqual(receipt);
    });
  },
);

registerFixtureTest('keeps an expired exact owner claim expired during code-only recovery control', async () => {
  await withInitialWork(async (f) => {
    await prepareInitialSourceWaveOne(f);
    const request = frontierCodeRequest(f);
    const proof = fixtureFrontierProof(request);
    const before = continuationState(f);

    const receipt = withExpiredOwner(f, () =>
      hostStore(f).commitReadOnlyFrontierRuntimeCode(request, trustedHostFixtureVerifier(f, proof)),
    );

    const after = continuationState(f);
    expect(receipt.status).toBe('rebound');
    expect(after.work.lease).toEqual(before.work.lease);
    expect(after.ledger).toEqual(before.ledger);
    expect(after.journal).toEqual(before.journal);
    expect(receipt.rights_granted).toBe(false);
  });
});

registerFixtureTest('denies changed or stale frontier proof and an issued current wave without writes', async () => {
  await withInitialWork(async (f) => {
    await prepareInitialSourceWaveOne(f);
    const base = frontierCodeRequest(f);
    const proof = fixtureFrontierProof(base);
    const before = continuationState(f);

    const reject = (request: InitialSourceFrontierCodeRebindRequest) =>
      expect(() =>
        hostStore(f).commitReadOnlyFrontierRuntimeCode(request, trustedHostFixtureVerifier(f, proof)),
      ).toThrow();

    reject({ ...base, nativeSessionHandle: 'foreign-thread' });
    reject({ ...base, expectedWork: { ...base.expectedWork, digest: canonicalJsonDigest('stale') } });
    reject({ ...base, expectedJournal: { ...base.expectedJournal, digest: canonicalJsonDigest('stale-journal') } });
    reject({ ...base, initialContinuationId: 'wrong-history' });
    reject({ ...base, initialContinuationRequestDigest: canonicalJsonDigest('changed-permission-history') });
    reject({ ...base, configDigest: canonicalJsonDigest('changed-config') });
    reject({ ...base, sourceScopeDigest: canonicalJsonDigest('changed-source-scope') });
    reject({ ...base, parentManifestDigest: canonicalJsonDigest('wrong-parent') });
    reject({ ...base, runtimeCodePaths: base.runtimeCodePaths.slice(1) });

    const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
    const configBefore = readFileSync(configPath);

    try {
      writeFileSync(
        configPath,
        configBefore.toString('utf8').replace('initial-source-repository', 'changed-source-repository'),
      );
      reject(base);
    } finally {
      writeFileSync(configPath, configBefore);
    }

    const sourceDriftPath = path.join(f.root, f.documents[0]);
    const sourceBefore = readFileSync(sourceDriftPath);

    try {
      writeFileSync(sourceDriftPath, sourceBefore.toString('utf8') + 'out-of-band source change\n');
      reject(base);
    } finally {
      writeFileSync(sourceDriftPath, sourceBefore);
    }

    const permissionRef = before.work.lifecycle.references.find(
      (entry) => entry.artifact_schema === 'LocalSourceWriteAuthorization/v1',
    );

    if (!permissionRef) throw new Error('Initial Source permission fixture is unavailable');
    const permissionPath = path.join(f.root, permissionRef.path);
    const permissionBefore = readFileSync(permissionPath);

    try {
      writeFileSync(permissionPath, permissionBefore.toString('utf8') + '\n');
      reject(base);
    } finally {
      writeFileSync(permissionPath, permissionBefore);
    }

    expect(continuationState(f)).toEqual(before);

    const issued = hostLedger(f).issueWave(f.identity.work_id, 1, before.journalVersion);
    const issuedState = continuationState(f);
    const issuedRequest = frontierCodeRequest(f);
    expect(issued.state.items.every((item) => item.issue_id !== null)).toBe(true);
    expect(() =>
      hostStore(f).commitReadOnlyFrontierRuntimeCode(
        issuedRequest,
        trustedHostFixtureVerifier(f, fixtureFrontierProof(issuedRequest)),
      ),
    ).toThrow();
    expect(continuationState(f)).toEqual(issuedState);
  });
});

registerFixtureTest(
  'denies a changed owner, a live owner, and an overlapping queued waiter without writes',
  async () => {
    for (const scenario of ['foreign', 'live', 'queued'])
      await withInitialWork(async (f) => {
        changeOneAcceptedDocument(f);
        let request = initialRequest(f);

        if (scenario === 'foreign') request = { ...request, nativeSessionHandle: 'foreign-thread' };

        if (scenario === 'queued') {
          const before = completeHostState(hostStore(f).readHostStateSnapshot(f.identity));
          const owner = before.ledger.tickets.find((ticket) => ticket.ticket_id === workLease(before.work).ticket_id);

          if (!owner) throw new Error('Initial Source fixture owner ticket is unavailable');

          const queuedTicket: CoordinationLedger['tickets'][number] = {
            ...owner,
            ticket_id: 'ticket-' + randomUUID(),
            thread_id: 'queued-thread',
            sequence: before.ledger.next_sequence,
            status: 'queued',
            claim_ids: [],
            expires_at: null,
            active_resources: [],
            blocked_resources: owner.exclusive_resources,
            created_at: new Date().toISOString(),
          };

          hostStore(f).compareAndSwapHostState({
            expectedWork: before.workVersion,
            expectedLedger: before.ledgerVersion,
            expectedMaintenanceGeneration: before.maintenanceGeneration,
            nextWork: {
              ...before.work,
              revision: before.work.revision + 1,
              lifecycle: { ...before.work.lifecycle, revision: before.work.lifecycle.revision + 1 },
            },
            nextLedger: {
              ...before.ledger,
              revision: before.ledger.revision + 1,
              next_sequence: before.ledger.next_sequence + 1,
              tickets: [...before.ledger.tickets, queuedTicket],
            },
          });
          request = initialRequest(f);
        }

        expectNoChange(f, request, scenario !== 'live');
      });
  },
);

registerFixtureTest('denies preparation and possible exposure on an unissued initial wave', async () => {
  const markers: readonly ('preparing' | 'possible')[] = ['preparing', 'possible'];

  for (const marker of markers)
    await withInitialWork(async (f) => {
      changeOneAcceptedDocument(f);
      const request = initialRequest(f);
      const baseline = continuationState(f);
      const journal = { ...baseline.journal, research_wave_exposure: marker };
      const journalVersion = { ...baseline.journalVersion, digest: canonicalJsonDigest(journal) };
      const state = { ...baseline, journal, journalVersion };
      const changedRequest = { ...request, expectedJournal: journalVersion };
      withExpiredOwner(f, () => {
        expect(() => validateInitialSourceContinuationRequest(request, baseline, f.config)).not.toThrow();
        expect(() => validateInitialSourceContinuationRequest(changedRequest, state, f.config)).toThrow(
          /Work is not the expired, execution-only, unissued first readonly wave/,
        );
      });
      expect(continuationState(f)).toEqual(baseline);
      expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toBeNull();
    });
});

registerFixtureTest('denies an issued unknown wave, a reserved wave, and any observed first action', async () => {
  for (const scenario of ['issued', 'reserved', 'observed'])
    await withInitialWork(async (f) => {
      if (scenario === 'reserved') {
        changeOneAcceptedDocument(f);
        const request = initialRequest(f);
        const baseline = continuationState(f);
        const first = firstValue(baseline.journal.items, 'Unissued readonly action');
        expect(first.issue_id).toBeNull();
        expect(first.host_reservation).toBeUndefined();
        const ledger = hostLedger(f);
        const database = ledger.sessionProducerBinding().database;

        const row = database.query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
          'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
        );

        const rawBefore = row.get(hostStore(f).workspaceId, f.identity.work_id, 1);
        expect(rawBefore).not.toBeNull();
        // A partial writer reservation is rejected during the producer's transactional reread.
        // Observe exact durable bytes/CAS; never fabricate a valid readonly provider grant.
        expect(() => {
          const issueWave: unknown = ledger.issueWave.bind(ledger);

          if (!isUnknownCallable(issueWave)) throw new Error('session ledger issueWave is unavailable');
          void issueWave.call(undefined, f.identity.work_id, 1, baseline.journalVersion, {
            [first.request.action_id]: {
              schema: 'WorkflowSessionReservation/v1',
              request: {
                workItemId: f.identity.work_id,
                stageId: first.request.stage_id,
                assignmentIndex: first.request.assignment_index,
              },
              receipt: { identity: f.identity, attempt: { attempt_id: 'fixture-incomplete' } },
            },
          });
        }).toThrow('invocation');
        expect(row.get(hostStore(f).workspaceId, f.identity.work_id, 1)).toEqual(rawBefore);
        expect(continuationState(f)).toEqual(baseline);
        // Readonly first waves never receive a real writer reservation. Test rejection of forged input.

        const malformedJournal = {
          ...baseline.journal,
          items: [{ ...first, host_reservation: { fixture: 'forged-readonly-reservation' } }],
        };

        const malformedVersion = { ...baseline.journalVersion, digest: canonicalJsonDigest(malformedJournal) };
        const malformedState = { ...baseline, journal: malformedJournal, journalVersion: malformedVersion };
        const malformedRequest = { ...request, expectedJournal: malformedVersion };
        withExpiredOwner(f, () => {
          expect(() => validateInitialSourceContinuationRequest(request, baseline, f.config)).not.toThrow();
          expect(() => {
            const validate: unknown = validateInitialSourceContinuationRequest;

            if (!isUnknownCallable(validate))
              throw new Error('validateInitialSourceContinuationRequest is unavailable');
            void validate.call(undefined, malformedRequest, malformedState, f.config);
          }).toThrow('Work is not the expired, execution-only, unissued first readonly wave');
        });
        expect(continuationState(f)).toEqual(baseline);
        expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toBeNull();

        return;
      } else {
        changeOneAcceptedDocument(f);
        let journal = currentJournal(f);
        journal = hostLedger(f).issueWave(f.identity.work_id, 1, journal.version);

        if (scenario === 'observed') {
          const item = firstValue(journal.state.items, 'issued Initial Source Journal item');
          const issueId = item.issue_id;

          if (!issueId) throw new Error('Issued Initial Source Journal item has no issue ID');
          const summary = 'Observed the initial readonly action.';
          journal = hostLedger(f).report(
            f.identity.work_id,
            1,
            journal.version,
            {
              schema: 'VidaSessionObservation/v1',
              action_id: item.request.action_id,
              issue_id: issueId,
              agent_id: item.request.stage_id + '-0',
              tool_call_ref: 'fixture:initial-observation',
              status: 'reported_complete',
              summary,
              output_digest: canonicalJsonDigest(summary),
              evidence_refs: ['fixture://initial-observation'],
            },
            f.originalSource,
          );
        }
      }

      expectNoChange(f, initialRequest(f));
    });
});

registerFixtureTest(
  'rejects request drift, an unaccepted fourth path, intake or approval byte drift, and source TOCTOU',
  async () => {
    for (const scenario of ['workflow', 'fourth-path', 'intake', 'approval', 'source'])
      await withInitialWork(async (f) => {
        changeOneAcceptedDocument(f);
        const request = initialRequest(f);

        if (scenario === 'workflow') {
          expectNoChange(f, {
            ...request,
            currentInitialRequest: { ...request.currentInitialRequest, workflow_id: 'implementation_change' },
          });
        } else if (scenario === 'fourth-path') {
          const extra = 'docs/UNACCEPTED.md';
          writeFileSync(path.join(f.root, extra), 'outside the accepted scope\n');
          expectNoChange(f, {
            ...request,
            currentSourceScope: snapshotDeclaredSources(requireSafeRepositoryAccess(f.root), [...f.documents, extra]),
          });
        } else {
          const relative =
            scenario === 'intake' ? f.intakePath : scenario === 'approval' ? f.sourceAuthorizationPath : f.documents[1];

          writeFileSync(
            path.join(f.root, relative),
            readFileSync(path.join(f.root, relative), 'utf8') + 'post-request drift\n',
          );
          expectNoChange(f, request);
        }
      });
  },
);

registerFixtureTest(
  'rejects an altered engine beforeimage and atomically rolls back a Journal CAS failure',
  async () => {
    for (const scenario of ['engine', 'journal-cas'])
      await withInitialWork(async (f) => {
        changeOneAcceptedDocument(f);
        const request = initialRequest(f);
        const beforeHost = completeHostState(hostStore(f).readHostStateSnapshot(f.identity));
        const beforeJournal = currentJournal(f);

        if (scenario === 'engine') {
          const enginePath = path.join(f.root, f.config.control.work_root, 'mastra-workflows.v1.sqlite');
          const engineDb = new Database(enginePath);
          let snapshotBytes: Uint8Array | null = null;
          let snapshotMayBeChanged = false;
          await withCleanup(
            () => {
              const savedValue: unknown = engineDb
                .query('SELECT snapshot,json(snapshot) AS parsed FROM mastra_workflow_snapshot WHERE run_id=?')
                .get(workRunId(beforeHost.work));

              const saved = requireRecord(savedValue, 'Initial Source engine snapshot beforeimage');

              if (!(saved.snapshot instanceof Uint8Array))
                throw new Error('Initial Source engine snapshot beforeimage is not bytes');
              snapshotBytes = Uint8Array.from(saved.snapshot);

              const parsedValue: unknown = JSON.parse(
                requireString(saved.parsed, 'Initial Source parsed engine snapshot'),
              );

              const altered = requireRecord(parsedValue, 'Initial Source decoded engine snapshot');
              const context = requireRecord(altered.context, 'Initial Source engine snapshot context');
              const input = requireRecord(context.input, 'Initial Source engine snapshot input');
              input.config_digest = '0'.repeat(64);
              const alteredJson = JSON.stringify(altered);

              if (!isStringValue(alteredJson))
                throw new Error('Initial Source altered engine snapshot is not serializable');
              snapshotMayBeChanged = true;
              engineDb
                .query('UPDATE mastra_workflow_snapshot SET snapshot=jsonb(?) WHERE run_id=?')
                .run(alteredJson, workRunId(beforeHost.work));

              return expectNoChange(f, request);
            },
            async () => {
              const cleanupErrors: unknown[] = [];

              if (snapshotMayBeChanged && snapshotBytes) {
                try {
                  engineDb
                    .query('UPDATE mastra_workflow_snapshot SET snapshot=? WHERE run_id=?')
                    .run(snapshotBytes, workRunId(beforeHost.work));
                } catch (error) {
                  cleanupErrors.push(error);
                }
              }

              try {
                engineDb.close();
              } catch (error) {
                cleanupErrors.push(error);
              }

              if (cleanupErrors.length === 1) throw cleanupErrors[0];

              if (cleanupErrors.length > 1) throw new AggregateError(cleanupErrors, 'Engine snapshot cleanup failed');
            },
            'Initial Source engine beforeimage assertion',
          );
        } else {
          hostDatabase(f).exec(
            'CREATE TRIGGER fail_initial_source_journal BEFORE UPDATE ON agent_host_mastra_session_ledger ' +
              "WHEN NEW.work_id='" +
              f.identity.work_id +
              "' BEGIN SELECT RAISE(ABORT, 'fixture journal CAS failure'); END",
          );
          await withCleanup(
            () => {
              expect(() =>
                withExpiredOwner(f, () =>
                  hostStore(f).continueInitialSource(request, (state) => currentProof(f, state)),
                ),
              ).toThrow();
              expect(completeHostState(hostStore(f).readHostStateSnapshot(f.identity))).toEqual(beforeHost);
              expect(currentJournal(f)).toEqual(beforeJournal);
              expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toBeNull();
            },
            () => {
              hostDatabase(f).exec('DROP TRIGGER fail_initial_source_journal');
            },
            'Initial Source journal rollback assertion',
          );
        }
      });
  },
);

registerFixtureTest(
  'initial-source producer reuses one validated Host snapshot in begin and settle transactions',
  async () => {
    await withInitialWork(async (f) => {
      await prepareInitialSourceWaveOne(f, false);
      const before = continuationState(f);
      const initialReceipt = hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1);

      if (!initialReceipt) throw new Error('Initial Source producer fixture receipt is missing');
      expect(initialReceipt.status).toBe('initial_request_ready');
      expect(initialReceipt.rights_granted).toBe(false);
      expect(initialReceipt.accepted_result).toBe(false);
      expect(initialReceipt.runtime_acceptance).toBe(false);

      const input = {
        repositoryRoot: f.root,
        config: f.config,
        selection: admittedInput(f).selection,
        context: {
          ...admittedInput(f).context,
          scope_digest: initialReceipt.request.currentSourceScope.digest,
        },
        workflowId: 'task_execution',
        runId: workRunId(before.work),
        projectIds: f.identity.project_ids,
        phase: 'initialize' as const,
        expectedWork: before.workVersion,
        expectedLedger: before.ledgerVersion,
        expectedJournal: before.journalVersion,
        maintenanceGeneration: before.maintenanceGeneration,
      };

      const binding = hostLedger(f).sessionProducerBinding();
      const database = binding.database;
      const actualQuery: typeof database.query = database.query.bind(database);
      let hostRowQueryCalls = 0;

      const observedQuery: typeof database.query = <Result, Bindings extends SQLQueryBindings | SQLQueryBindings[]>(
        sql: string,
      ): ReturnType<typeof actualQuery<Result, Bindings>> => {
        if (
          database.inTransaction &&
          sql.startsWith('SELECT workspace_id,kind,id,revision,digest,') &&
          sql.includes(' FROM agent_host_state WHERE workspace_id=? AND kind=? AND id=?')
        ) {
          hostRowQueryCalls += 1;
        }

        return actualQuery<Result, Bindings>(sql);
      };

      const querySpy = spyOn(database, 'query').mockImplementation(observedQuery);

      try {
        // Use the actual Host entry point. The ledger adapter's separate
        // readHostStateSnapshot preflight is intentionally outside this count.
        const producer = hostStore(f).beginSessionProducer(hostLedger(f), input);
        const beginQueryCalls = hostRowQueryCalls;
        hostRowQueryCalls = 0;

        hostStore(f).settleSessionProducer(producer, before.journalVersion);
        // Receipt validators keep their live reads. Reuse the validated identity
        // and receipt snapshots to remove the caller's repeated Host reads.
        expect([beginQueryCalls, hostRowQueryCalls]).toEqual([4, 4]);
      } finally {
        querySpy.mockRestore();
      }

      expect(continuationState(f)).toEqual(before);
      expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toEqual(initialReceipt);
      let changedConfig = false;
      const configPath = path.join(f.root, 'agent-runtime.config.v1.yaml');
      const configBefore = readFileSync(configPath);

      const configDriftBytes = configBefore
        .toString('utf8')
        .replace(/(\n  repository_id: ')[^'\r\n]+(')/, '$1' + f.config.repository.repository_id + '-drift$2');

      const producerFenceState = () => ({
        reservations: database
          .query(
            'SELECT store_id,kind,record_key,revision,payload,digest FROM agent_host_governance ' +
              'WHERE workspace_id=? AND store_id=? ORDER BY kind,record_key',
          )
          .all(binding.workspaceId, 'vida-session-producers'),
        generation: database
          .query('SELECT generation,digest FROM agent_host_governance_stores WHERE workspace_id=? AND store_id=?')
          .all(binding.workspaceId, 'vida-session-producers'),
      });

      if (Buffer.from(configDriftBytes).equals(configBefore))
        throw new Error('Initial Source config drift fixture did not change the repository identifier');
      const beforeProducerFence = producerFenceState();
      // KEEP unbound reference: captured before the spy below replaces resume; the spy delegates via
      // actualResume.apply(this, args) with the live receiver.
      const actualResume = MastraSessionLedger.prototype.resume;

      const driftResumeSpy = spyOn(MastraSessionLedger.prototype, 'resume').mockImplementation(function (
        this: MastraSessionLedgerType,
        ...args: Parameters<MastraSessionLedgerType['resume']>
      ) {
        const result = actualResume.apply(this, args);
        // Journal resume has its own current-config guard. Change bytes after
        // that real read so this witness reaches the later project reload.

        if (!changedConfig && this === hostLedger(f) && database.inTransaction) {
          writeFileSync(configPath, configDriftBytes);
          const changed = loadRuntimeConfig(f.root);

          if (
            changed.repository.repository_id !== f.config.repository.repository_id + '-drift' ||
            runtimeConfigDigest(changed) === runtimeConfigDigest(f.config)
          )
            throw new Error('Initial Source config drift fixture did not parse as a changed configuration');
          changedConfig = true;
        }

        return result;
      });

      let producer: ReturnType<HostStateStore['beginSessionProducer']> | null = null;
      await withCleanup(
        () => {
          expect(() => {
            producer = hostStore(f).beginSessionProducer(hostLedger(f), input);
          }).toThrow(/runtime config snapshot is stale or forged/);
          expect(changedConfig).toBe(true);
          expect(producer).toBeNull();
          writeFileSync(configPath, configBefore);
          expect(continuationState(f)).toEqual(before);
          expect(hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toEqual(initialReceipt);
          expect(producerFenceState()).toEqual(beforeProducerFence);
        },
        () => {
          const errors: unknown[] = [];

          try {
            driftResumeSpy.mockRestore();
          } catch (error) {
            errors.push(error);
          }

          try {
            writeFileSync(configPath, configBefore);
          } catch (error) {
            errors.push(error);
          }

          if (errors.length === 1) throw errors[0];

          if (errors.length > 1) throw new AggregateError(errors, 'Initial Source config drift cleanup failed');
        },
        'Initial Source config drift assertion',
      );
    });
  },
);
