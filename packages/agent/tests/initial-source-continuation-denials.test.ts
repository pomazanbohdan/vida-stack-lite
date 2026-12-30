import * as frontier from './helpers/initial-source-frontier-cli.ts';
import { qualifiedRuntimeCodeEndpointFixture } from './helpers/qualified-runtime-code-fixture.ts';
import * as fixture from './helpers/initial-source-work-fixture.ts';
import {
  expectNoChange,
  firstValue,
  fixtureChild,
  isUnknownCallable,
  prepareInitialSourceWaveOne,
  ownedFixture,
  fixtureTimeout,
  withInitialWork,
  withoutFrontierCodeBinding,
} from './helpers/initial-source-continuation-shared.ts';
import { test, expect } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import { runtimePackageCodePaths } from '../src/config/runtime-config.ts';
import {
  type InitialSourceFrontierCodeRebindReceipt as Receipt,
  validateInitialSourceFrontierCodeRebindReceipt as validateReceipt,
} from '../src/orchestration/initial-source-frontier-code-rebind.ts';
import {
  validateQualifiedRuntimeCodeContinuationRequest,
  validateQualifiedRuntimeCodePreparedPlanRefresh,
} from '../src/orchestration/qualified-runtime-code-continuation.ts';
import { readInitialSourceContinuationSessionEngineSnapshot as readSnapshot } from '../src/orchestration/session-engine-snapshot.ts';
import {
  validateInitialSourceContinuationRequest,
  type InitialSourceContinuationState as State,
} from '../src/orchestration/initial-source-continuation.ts';
import type { CoordinationLedger } from '../src/contracts/envelopes.ts';

type Fixture = fixture.InitialWorkFixture;

/** Pure request fixtures establish no Host authority or native qualification. */
if (!fixtureChild) {
  test('frontier copy avoids CAS reads and rejects same-size drift', frontier.verifyPackageCopy);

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
      oldRuntimeCodePaths: ['bin/run.mjs'],
      oldManifestRef: '.tmp/parent/manifest.json',
      oldManifestDigest: '2'.repeat(64),
      oldInstallRef: '.tmp/parent/install.json',
      ...frontier.nativeTarget('current', ['bin/run.mjs']),
    });

    const target = { ...prior, ...frontier.nativeTarget('next', ['bin/run.mjs', 'src/host-state.ts']) };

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

async function prepareFrontier(f: Fixture) {
  await prepareInitialSourceWaveOne(f);
  const request = fixture.frontierCodeRequest(f);
  const proof = fixture.fixtureFrontierProof(request);
  const before = fixture.continuationState(f);

  const commit = (candidate = request, endpoint = proof) =>
    fixture.hostStore(f).commitReadOnlyFrontierRuntimeCode(candidate, fixture.trustedHostFixtureVerifier(f, endpoint));

  const authorization = before.work.lifecycle.references.find(
    (ref) => ref.artifact_schema === 'LocalSourceWriteAuthorization/v1',
  );

  if (!authorization) throw new Error('Initial Source permission fixture is unavailable');

  return { request, proof, before, commit, authorization };
}

function checkSession(f: Fixture, after: State, receipt: Receipt, scopeDigest: string) {
  const initialReceipt = fixture.hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1);

  if (!initialReceipt) throw new Error('Initial Source lineage fixture receipt is unavailable');

  const binding = {
    repositoryRoot: f.root,
    config: f.config,
    selection: fixture.admittedInput(f).selection,
    context: { ...fixture.admittedInput(f).context, scope_digest: scopeDigest },
    workflowId: 'task_execution',
    runId: fixture.workRunId(after.work),
  };

  expect(after.journal.source_scope?.digest).toBe(initialReceipt.request.currentSourceScope.digest);
  frontier.expectFrontierBindingDenials(after, initialReceipt, receipt);
  const engineJournal = fixture.currentJournal(f);
  const engineHost = fixture.hostStore(f).readHostStateSnapshot(f.identity);

  const resume = (proof?: typeof receipt) => readSnapshot(binding, initialReceipt, engineJournal, engineHost, proof);
  expect(() => resume()).toThrow();
  expect(resume(receipt).run_id).toBe(binding.runId);
  expect(() => resume({ ...receipt, current_runtime_code_digest: canonicalJsonDigest('changed-code') })).toThrow();

  const producer = fixture.hostLedger(f).beginSessionProducer({
    ...binding,
    projectIds: f.identity.project_ids,
    phase: 'initialize',
  });

  fixture.hostStore(f).assertSessionProducerCurrent(producer);
  fixture.hostStore(f).settleSessionProducer(producer, after.journalVersion);
  expect(fixture.continuationState(f)).toEqual(after);
}

// Endpoint fixtures exercise the reader join without granting native qualification.
function continueCode(f: Fixture, after: State, request: ReturnType<typeof fixture.frontierCodeRequest>) {
  const codeRequest = validateQualifiedRuntimeCodeContinuationRequest({
    schema: 'QualifiedRuntimeCodeContinuationRequest/v1',
    identity: f.identity,
    attempt: 1,
    nativeSessionHandle: fixture.workLease(after.work).thread_id,
    leaseGeneration: fixture.workLease(after.work).generation,
    expectedWork: after.workVersion,
    expectedLedger: after.ledgerVersion,
    expectedJournal: after.journalVersion,
    expectedMaintenanceGeneration: after.maintenanceGeneration,
    originalSourceScopeDigest: after.work.binding.work_source_revision,
    journalSourceScopeDigest: request.sourceScopeDigest,
    oldRuntimeCodeDigest: request.newRuntimeCodeDigest,
    oldRuntimeCodePaths: request.runtimeCodePaths,
    oldManifestRef: request.successorManifestRef,
    oldManifestDigest: request.successorManifestDigest,
    oldInstallRef: request.systemUpdateRef,
    ...frontier.nativeTarget('later-code', request.runtimeCodePaths),
  });

  fixture.hostStore(f).commitQualifiedRuntimeCodeContinuation(codeRequest, qualifiedRuntimeCodeEndpointFixture);
  const later = fixture.continuationState(f);
  expect(later.journal).toEqual(after.journal);
  expect(later.ledger).toEqual(after.ledger);
  expect(later.work.lease).toEqual(after.work.lease);
}

test(
  'rebinds code at the real unissued readonly frontier without changing source authority',
  ownedFixture(import.meta.path, () =>
    withInitialWork(async (f) => {
      const { request, proof, before, commit, authorization } = await prepareFrontier(f);
      const store = fixture.hostStore(f);
      const initial = () => store.readInitialSourceContinuationReceipt(f.identity, 1);
      const initialReceiptBefore = initial();

      const { scopePath, acceptancePath, sourceAuthorizationPath, intakePath, rawIntakePath, documents } = f;
      const paths = [scopePath, acceptancePath, sourceAuthorizationPath, intakePath, rawIntakePath, ...documents];
      const read = (relative: string) => readFileSync(path.join(f.root, relative));
      const retained = paths.map((relative) => ({ relative, bytes: read(relative) }));

      const receipt = validateReceipt(commit());
      expect(receipt.status).toBe('rebound');
      expect(receipt.rights_granted).toBe(false);
      expect(receipt.accepted_result).toBe(false);
      expect(receipt.runtime_acceptance).toBe(false);
      const expectedPaths = runtimePackageCodePaths(f.config.runtime.bundle);
      expect(receipt.record.request.runtimeCodePaths).toEqual([...expectedPaths].sort());
      expect(receipt.record.endpoint_proof).toEqual(proof);
      expect(receipt.record.prior_ledger).toEqual(before.ledger);
      expect(receipt.record.prior_journal).toEqual(before.journal);

      const endpointProof = { ...receipt.record.endpoint_proof, systemUpdateOperationId: 'foreign-system-update' };
      expect(() => validateReceipt(frontier.resealFrontier(receipt, { endpoint_proof: endpointProof }))).toThrow(
        /endpoint proof differs from request/u,
      );

      for (const change of frontier.changedFrontierOwners(receipt))
        expect(() => validateReceipt(frontier.resealFrontier(receipt, change))).toThrow(/record binding differs/);
      const workVersion = { ...receipt.record.work_version, extra: true };
      expect(() => validateReceipt({ ...receipt, record: { ...receipt.record, work_version: workVersion } })).toThrow();
      const after = fixture.continuationState(f);
      expect(after.work).toEqual(receipt.record.successor_work);
      expect(withoutFrontierCodeBinding(after.work)).toEqual(withoutFrontierCodeBinding(before.work));
      expect(after.work.revision).toBe(before.work.revision + 1);
      expect(after.work.lifecycle.revision).toBe(before.work.lifecycle.revision + 1);
      expect(after.work.binding.runtime_code_digest).toBe(request.newRuntimeCodeDigest);
      expect(after.ledger).toEqual(before.ledger);
      expect(after.journal).toEqual(before.journal);

      expect(initial()).toEqual(initialReceiptBefore);
      expect(authorization).toBeDefined();

      for (const { relative, bytes } of retained) expect(read(relative)).toEqual(bytes);
      const stored = () => store.readInitialSourceFrontierCodeRebindReceipt(f.identity, 1, receipt.original_receipt_id);
      expect(stored()).toEqual(receipt);
      expect(commit()).toEqual(receipt);
      expect(fixture.continuationState(f)).toEqual(after);
      checkSession(f, after, receipt, request.sourceScopeDigest);
      continueCode(f, after, request);
      expect(stored()).toEqual(receipt);
    }),
  ),
  fixtureTimeout,
);

test(
  'keeps an expired exact owner claim expired during code-only recovery control',
  ownedFixture(import.meta.path, () =>
    withInitialWork(async (f) => {
      const { before, commit } = await prepareFrontier(f);
      const receipt = fixture.withExpiredOwner(f, () => commit());
      const after = fixture.continuationState(f);
      expect(receipt.status).toBe('rebound');
      expect(after.work.lease).toEqual(before.work.lease);
      expect(after.ledger).toEqual(before.ledger);
      expect(after.journal).toEqual(before.journal);
      expect(receipt.rights_granted).toBe(false);
    }),
  ),
  fixtureTimeout,
);

test(
  'denies changed or stale frontier proof and an issued current wave without writes',
  ownedFixture(import.meta.path, () =>
    withInitialWork(async (f) => {
      const { request: base, commit, before, authorization } = await prepareFrontier(f);
      const reject = (request: typeof base) => expect(() => commit(request)).toThrow();
      reject({ ...base, nativeSessionHandle: 'foreign-thread' });
      reject({ ...base, expectedWork: { ...base.expectedWork, digest: canonicalJsonDigest('stale') } });
      reject({ ...base, expectedJournal: { ...base.expectedJournal, digest: canonicalJsonDigest('stale-journal') } });
      reject({ ...base, initialContinuationId: 'wrong-history' });
      reject({ ...base, initialContinuationRequestDigest: canonicalJsonDigest('changed-permission-history') });
      reject({ ...base, configDigest: canonicalJsonDigest('changed-config') });
      reject({ ...base, sourceScopeDigest: canonicalJsonDigest('changed-source-scope') });
      reject({ ...base, parentManifestDigest: canonicalJsonDigest('wrong-parent') });
      reject({ ...base, runtimeCodePaths: base.runtimeCodePaths.slice(1) });

      function rejectDrift(relative: string, change: (text: string) => string) {
        const file = path.join(f.root, relative);
        const original = readFileSync(file);
        const changed = change(original.toString('utf8'));
        expect(changed).not.toBe(original.toString('utf8'));

        try {
          writeFileSync(file, changed);
          reject(base);
        } finally {
          writeFileSync(file, original);
        }
      }

      rejectDrift('agent-runtime.config.v1.yaml', (text) =>
        text.replace('initial-source-repository', 'changed-source-repository'),
      );
      rejectDrift(f.documents[0], (text) => text + 'out-of-band source change\n');
      rejectDrift(authorization.path, (text) => text + '\n');
      expect(fixture.continuationState(f)).toEqual(before);

      const issued = fixture.hostLedger(f).issueWave(f.identity.work_id, 1, before.journalVersion);
      const issuedState = fixture.continuationState(f);
      const issuedRequest = fixture.frontierCodeRequest(f);
      expect(issued.state.items.every((item) => item.issue_id !== null)).toBe(true);
      expect(() => commit(issuedRequest, fixture.fixtureFrontierProof(issuedRequest))).toThrow();
      expect(fixture.continuationState(f)).toEqual(issuedState);
    }),
  ),
  fixtureTimeout,
);

test(
  'denies a changed owner, a live owner, and an overlapping queued waiter without writes',
  ownedFixture(import.meta.path, async () => {
    for (const scenario of ['foreign', 'live', 'queued'])
      await withInitialWork(async (f) => {
        fixture.changeOneAcceptedDocument(f);

        if (scenario === 'queued') {
          const before = fixture.completeHostState(fixture.hostStore(f).readHostStateSnapshot(f.identity));

          const ticketId = fixture.workLease(before.work).ticket_id;
          const owner = before.ledger.tickets.find((ticket) => ticket.ticket_id === ticketId);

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

          fixture.hostStore(f).compareAndSwapHostState({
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
        }

        const request = fixture.initialRequest(f);
        const foreign = { ...request, nativeSessionHandle: 'foreign-thread' };
        expectNoChange(f, scenario === 'foreign' ? foreign : request, scenario !== 'live');
      });
  }),
  fixtureTimeout,
);

type ForgedItem = Omit<State['journal']['items'][number], 'host_reservation'> & {
  host_reservation: { fixture: string };
};

type DeniedJournal = State['journal'] | (Omit<State['journal'], 'items'> & { items: ForgedItem[] });

function expectJournalDenial(f: Fixture, baseline: State, journal: DeniedJournal) {
  const request = fixture.initialRequest(f);
  const journalVersion = { ...baseline.journalVersion, digest: canonicalJsonDigest(journal) };
  const changed = { ...baseline, journal, journalVersion };
  fixture.withExpiredOwner(f, () => {
    const validate: unknown = validateInitialSourceContinuationRequest;

    if (!isUnknownCallable(validate)) throw new Error('Initial Source validator unavailable');
    const check = (input: typeof request, state: typeof changed) => () => validate(input, state, f.config);
    const denial = 'Work is not the expired, execution-only, unissued first readonly wave';
    const current = request.currentInitialRequest;
    const shifted = { ...current, assignment_index: current.assignment_index + 1 };
    expect(check(request, baseline)).not.toThrow();
    expect(check({ ...request, expectedJournal: journalVersion }, changed)).toThrow(denial);
    expect(check(request, { ...baseline, ledger: { ...baseline.ledger, claims: [] } })).toThrow(denial);
    expect(check({ ...request, currentInitialRequest: shifted }, baseline)).toThrow('Source bridge changed paths');
  });
  expect(fixture.continuationState(f)).toEqual(baseline);
  expect(fixture.hostStore(f).readInitialSourceContinuationReceipt(f.identity, 1)).toBeNull();
}

test(
  'denies preparation and possible exposure on an unissued initial wave',
  ownedFixture(import.meta.path, async () => {
    await withInitialWork(async (f) => {
      fixture.changeOneAcceptedDocument(f);
      const baseline = fixture.continuationState(f);

      for (const research_wave_exposure of ['preparing', 'possible'] as const)
        expectJournalDenial(f, baseline, { ...baseline.journal, research_wave_exposure });
    });
  }),
  fixtureTimeout,
);

test(
  'denies an issued unknown wave, a reserved wave, and any observed first action',
  ownedFixture(import.meta.path, async () => {
    for (const scenario of ['issued', 'reserved', 'observed'])
      await withInitialWork(async (f) => {
        fixture.changeOneAcceptedDocument(f);

        if (scenario === 'reserved') {
          const baseline = fixture.continuationState(f);
          const first = firstValue(baseline.journal.items, 'Unissued readonly action');
          expect(first.issue_id).toBeNull();
          expect(first.host_reservation).toBeUndefined();
          const ledger = fixture.hostLedger(f);
          const database = ledger.sessionProducerBinding().database;

          const row = database.query<{ revision: number; payload: string; digest: string }, [string, string, number]>(
            'SELECT revision,payload,digest FROM agent_host_mastra_session_ledger WHERE workspace_id=? AND work_id=? AND attempt=?',
          );

          const rawBefore = row.get(fixture.hostStore(f).workspaceId, f.identity.work_id, 1);
          expect(rawBefore).not.toBeNull();
          // Transactional reread must reject partial reservations without changing durable bytes or CAS.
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
          expect(row.get(fixture.hostStore(f).workspaceId, f.identity.work_id, 1)).toEqual(rawBefore);
          expect(fixture.continuationState(f)).toEqual(baseline);

          const forgedReservationJournal = {
            ...baseline.journal,
            items: [{ ...first, host_reservation: { fixture: 'forged-readonly-reservation' } }],
          };

          expectJournalDenial(f, baseline, forgedReservationJournal);

          return;
        }

        const journal = fixture.hostLedger(f).issueWave(f.identity.work_id, 1, fixture.currentJournal(f).version);

        if (scenario === 'observed') {
          const item = firstValue(journal.state.items, 'issued Initial Source Journal item');
          const issueId = item.issue_id;

          if (!issueId) throw new Error('Issued Initial Source Journal item has no issue ID');
          const summary = 'Observed the initial readonly action.';
          fixture.hostLedger(f).report(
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

        expectNoChange(f, fixture.initialRequest(f));
      });
  }),
  fixtureTimeout,
);

test(
  'frontier CLI verifies release ownership and applies a frozen plan exactly once',
  ownedFixture(import.meta.path, frontier.verifyFrontierCli),
  fixtureTimeout,
);
