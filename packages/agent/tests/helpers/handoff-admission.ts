import { expect, spyOn } from 'bun:test';
import { writeFileSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { stringify as stringifyYaml } from 'yaml';
import path from 'node:path';
import { canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { loadRuntimeConfig } from '../../src/config/runtime-config.ts';
import { type WorkIdentity } from '../../src/host-state.ts';
import { expectAsyncReturned, rejectionReason } from './expect-rejection.ts';
import {
  prepareInitialSourceFrontier,
  issueInitialSourceFixtureWriter,
  withInitialSourceCleanup,
  hostStore as initialSourceHostStore,
  hostLedger as initialSourceHostLedger,
  hostDatabase as initialSourceHostDatabase,
  type InitialWorkFixture,
  admittedInput as initialSourceAdmissionInput,
  currentJournal as initialSourceJournal,
} from './initial-source-work-fixture.ts';
import { requireHostState } from './task-source-host-fixture.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import { completeOwnedCleanup } from '../../tooling/owned-cleanup-completion.ts';
import { runSynthesisFixtureInProcess } from './public-prewriter-fixture.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import { admitLocalSessionWork } from '../../src/orchestration/local-work-admission.ts';
import { bindControlledRuntimeInitialization } from './controlled-runtime-initialization-fixture.ts';
import * as admittedSessionExecution from '../../src/orchestration/admitted-session-execution.ts';
import { isCurrentLocalSourceAuthorizationReference } from '../../src/orchestration/local-source-authorization-reference.ts';
import {
  type PreflightOwner,
  restorePreflightSpy,
  expectApprovalDenial,
  preflightOwner,
  expectWriterReservation,
} from './handoff-preflight.ts';
import { withAdmittedHandoffFixture } from './handoff-fixture.ts';

async function probePeerAdmissions({ fixture, host, ledger, database, nativeRows, claim }: PreflightOwner) {
  const readHost = host.readHostStateSnapshot.bind(host);
  const readLineage = host.readInitialSourceContinuationLineageView.bind(host);
  const lookup = ledger.currentSnapshot.bind(ledger);

  for (const phase of ['snapshot', 'policy'] as const) {
    const peerPath = 'docs/PEER-' + phase + '.md',
      peerId = 'session-' + phase + '-peer';

    await writeFile(path.join(fixture.root, peerPath), 'Disjoint native policy peer\n');
    const peerInput = fixture.preparePeerAdmission(peerId, [peerPath]);
    let peerAdmission: ReturnType<typeof admitLocalSessionWork> | undefined;
    let postAdmission: ReturnType<typeof nativeRows> | undefined;
    let beforeAdmission: ReturnType<typeof readHost> | undefined;
    let afterAdmission: ReturnType<typeof readHost> | undefined;

    let journalReads = 0,
      lineageReads = 0,
      armed = false,
      rereadLineageCompleted = false;

    const boundary = spyOn(host, 'claimWorkflowAssignmentWithApproval').mockImplementationOnce(async (...args) => {
      beforeAdmission = readHost(fixture.identity);

      const lineageBoundary = spyOn(host, 'readInitialSourceContinuationLineageView').mockImplementation((...input) => {
        const actual = readLineage(...input);
        lineageReads++;

        if (phase === 'snapshot' && lineageReads === 1) armed = true;

        if (journalReads >= 2) rereadLineageCompleted = true;

        return actual;
      });

      const journalBoundary = spyOn(ledger, 'currentSnapshot').mockImplementation((...input) => {
        const actual = lookup(...input);
        journalReads++;

        if (phase === 'policy' && journalReads === 1) armed = true;

        return actual;
      });

      const hostBoundary = spyOn(host, 'readHostStateSnapshot').mockImplementation((identity) => {
        if (armed) {
          armed = false;
          peerAdmission = admitLocalSessionWork(peerInput);
          postAdmission = nativeRows();
          afterAdmission = readHost(fixture.identity);
        }

        return readHost(identity);
      });

      return withInitialSourceCleanup(
        () => claim(...args),
        () =>
          completeOwnedCleanup([
            restorePreflightSpy(hostBoundary),
            restorePreflightSpy(lineageBoundary),
            restorePreflightSpy(journalBoundary),
          ]),
        'Native peer-admission policy observer restoration',
      );
    });

    await withInitialSourceCleanup(
      async () => {
        const denial = await rejectionReason(issueInitialSourceFixtureWriter(fixture));
        expectApprovalDenial(denial);
        expect(boundary).toHaveBeenCalledTimes(1);
        expect(journalReads).toBe(phase === 'policy' ? 2 : 1);
        expect(rereadLineageCompleted).toBe(phase === 'policy');
        expect(peerAdmission?.host.work?.binding.lifecycle_work_id).toBe(peerId);

        if (!beforeAdmission || !afterAdmission || !postAdmission)
          throw new Error('Native peer admission and Host reread did not complete');
        expect(beforeAdmission.work?.binding.lifecycle_work_id).toBe(fixture.identity.work_id);
        expect(afterAdmission.work).toEqual(beforeAdmission.work);
        expect(afterAdmission.ledgerVersion).not.toEqual(beforeAdmission.ledgerVersion);
        expect(nativeRows()).toEqual(postAdmission);
        expect(database.inTransaction).toBe(false);
      },
      () => boundary.mockRestore(),
      'Native peer-admission configured writer claim observer restoration',
    );
  }
}

const checkPeerAdmission = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      await prepareInitialSourceFrontier(fixture, 'writer');

      await probePeerAdmissions(preflightOwner(fixture));

      const issued = await expectAsyncReturned(() => issueInitialSourceFixtureWriter(fixture));
      expectWriterReservation(issued);
    },
    { holdExpiredOwnerClock: true },
    30_000,
  );
};

const checkLocalReference = () => {
  type Facts = Parameters<typeof isCurrentLocalSourceAuthorizationReference>[0];

  const reference: Facts = {
    kind: 'execution_approval',
    disposition: 'current',
    decision: 'approved',
    artifact_schema: 'LocalSourceWriteAuthorization/v1',
  };

  expect(isCurrentLocalSourceAuthorizationReference(reference)).toBe(true);

  const rejected: readonly Facts[] = [
    { ...reference, kind: 'implementation_scope' },
    { ...reference, disposition: 'retired' },
    { ...reference, disposition: 'consumed' },
    { ...reference, decision: 'rejected' },
    { ...reference, artifact_schema: 'WorkflowAttemptRecoveryDecision/v1' },
  ];

  for (const facts of rejected) expect(isCurrentLocalSourceAuthorizationReference(facts)).toBe(false);
  const historicalScope = { ...reference, source_revision: 'historical-scope' };
  expect(isCurrentLocalSourceAuthorizationReference(historicalScope)).toBe(true);
};

async function prepareIdentityTransfer(fixture: InitialWorkFixture) {
  const preparationOwner = initialSourceHostStore(fixture).readHostStateSnapshot(fixture.identity);
  requireHostState(preparationOwner);

  if (!fixture.bridge) throw new Error('Identity transfer fixture has no native bridge');
  await bindControlledRuntimeInitialization(fixture.root, fixture.config, initialSourceHostStore(fixture));
  await runSynthesisFixtureInProcess(
    {
      args: [],
      publicRun: () => {
        throw new Error('Identity transfer fixture must use its native preparation owner');
      },
      sync: () => initialSourceJournal(fixture),
      repositoryRoot: fixture.root,
      workId: fixture.identity.work_id,
      attempt: 1,
      work: preparationOwner.work,
    },
    { ledger: initialSourceHostLedger(fixture), bridge: fixture.bridge, source: fixture.originalSource },
  );
}

function transferAdmission(
  fixture: InitialWorkFixture,
  host: PreflightOwner['host'],
  actual: ReturnType<PreflightOwner['host']['readHostStateSnapshot']>,
  admission: ReturnType<typeof initialSourceAdmissionInput>,
) {
  if (!actual.work || !actual.workVersion || !actual.ledgerVersion)
    throw new Error('Resolver did not capture native active Work A before the transition');
  const journal = initialSourceJournal(fixture);
  suspendLocalWork({
    store: host,
    identity: fixture.identity,
    journal,
    expectedWork: actual.workVersion,
    expectedLedger: actual.ledgerVersion,
    expectedMaintenanceGeneration: actual.maintenanceGeneration,
    nativeSessionHandle: admission.nativeSessionHandle,
    userRequestPointer: 'user:initial-source-regression',
    requestIntent: 'linked_correction',
    config: fixture.config,
    documentationContext: {
      repository_root: fixture.root,
      repository_id: fixture.identity.repository_id,
      project_id: 'sample',
      work_id: fixture.identity.work_id,
    },
  });

  const configPath = path.join(fixture.root, 'agent-runtime.config.v1.yaml');
  writeFileSync(
    configPath,
    stringifyYaml({
      ...fixture.config,
      integrations: {
        ...fixture.config.integrations,
        providers: fixture.config.integrations.providers.map((provider) => ({
          ...provider,
          namespace: provider.namespace + '-identity-b',
        })),
      },
    }),
  );
  const changedConfig = loadRuntimeConfig(fixture.root);
  const freshAdmission = { ...admission, config: changedConfig };
  delete freshAdmission.sourceAuthorizationPath;

  return freshAdmission;
}

async function verifyIdentityTransfer(fixture: InitialWorkFixture) {
  const host = initialSourceHostStore(fixture),
    database = initialSourceHostDatabase(fixture),
    nativeRows = nativeDatabaseSnapshotReader(database),
    admission = initialSourceAdmissionInput(fixture),
    readHost = host.readHostStateSnapshot.bind(host),
    readLineage = host.readInitialSourceContinuationLineageView.bind(host),
    claim = host.claimWorkflowAssignmentWithApproval.bind(host);

  const originalAuthorizationBytes = await readFile(path.join(fixture.root, fixture.sourceAuthorizationPath));
  const originalRawIntakeBytes = await readFile(path.join(fixture.root, fixture.rawIntakePath));

  const canonicalIntakePath = path.join(
    fixture.root,
    '.agent/work/' + fixture.identity.work_id + '/local-session-intake.v1.json',
  );

  const originalCanonicalIntakeBytes = await readFile(canonicalIntakePath);
  const originalJournal = initialSourceJournal(fixture);
  const originalJournalRows = nativeRows().tables.agent_host_mastra_session_ledger;

  const originalLineage = host.readInitialSourceContinuationLineageView(
    fixture.identity,
    originalJournal.state.attempt,
  );

  let resolverAState: ReturnType<typeof readHost> | undefined;
  let admittedBState: ReturnType<typeof readHost> | undefined;
  let admittedBIdentity: WorkIdentity | undefined;
  let bAdmission: ReturnType<typeof admitLocalSessionWork> | undefined;
  let postAdmissionRows: ReturnType<typeof nativeRows> | undefined;
  let lineageReads = 0;
  let armed = false;
  let transitionCompleted = false;
  let transitionFailure: { readonly error: unknown } | undefined;
  let returnedAdmittedIdentity: WorkIdentity | undefined;
  const readAdmitted = admittedSessionExecution.readAdmittedSessionExecutionContext;

  const boundary = spyOn(host, 'claimWorkflowAssignmentWithApproval').mockImplementationOnce(async (...args) => {
    const admittedBoundary = spyOn(admittedSessionExecution, 'readAdmittedSessionExecutionContext').mockImplementation(
      (...input) => {
        const actual = readAdmitted(...input);

        if (transitionCompleted) returnedAdmittedIdentity = actual.identity;

        return actual;
      },
    );

    const lineageBoundary = spyOn(host, 'readInitialSourceContinuationLineageView').mockImplementation((...input) => {
      const actual = readLineage(...input);
      lineageReads++;

      if (lineageReads === 1) armed = true;

      return actual;
    });

    const hostBoundary = spyOn(host, 'readHostStateSnapshot').mockImplementation((identity) => {
      const actual = readHost(identity);

      if (armed && canonicalJsonDigest(identity) === canonicalJsonDigest(fixture.identity)) {
        armed = false;
        resolverAState = actual;

        try {
          const freshAdmission = transferAdmission(fixture, host, actual, admission);
          bAdmission = admitLocalSessionWork(freshAdmission);
          const workB = bAdmission.host.work;

          if (!workB) throw new Error('Native admission did not create active Work B');
          admittedBIdentity = {
            repository_id: workB.binding.repository_id,
            project_ids: workB.binding.project_ids,
            integrations_digest: workB.binding.integrations_digest,
            work_id: fixture.identity.work_id,
          };
          postAdmissionRows = nativeRows();
          transitionCompleted = true;
        } catch (error) {
          transitionFailure = { error };
          throw error;
        }
      } else if (admittedBIdentity && canonicalJsonDigest(identity) === canonicalJsonDigest(admittedBIdentity)) {
        admittedBState = actual;
      }

      return actual;
    });

    return withInitialSourceCleanup(
      () => claim(...args),
      () =>
        completeOwnedCleanup([
          restorePreflightSpy(admittedBoundary),
          restorePreflightSpy(hostBoundary),
          restorePreflightSpy(lineageBoundary),
        ]),
      'Native serialized identity transfer observer restoration',
    );
  });

  await withInitialSourceCleanup(
    async () => {
      const denial = await rejectionReason(issueInitialSourceFixtureWriter(fixture));

      if (transitionFailure) throw transitionFailure.error;
      expectApprovalDenial(denial);
      expect(boundary).toHaveBeenCalledTimes(1);
      expect(lineageReads).toBeGreaterThan(0);
      expect(transitionCompleted).toBe(true);
      expect(resolverAState?.work?.binding.lifecycle_work_id).toBe(fixture.identity.work_id);
      expect(resolverAState?.work?.execution.status).toBe('active');
      expect(bAdmission?.host.work?.binding.lifecycle_work_id).toBe(fixture.identity.work_id);
      expect(admittedBIdentity?.integrations_digest).not.toBe(fixture.identity.integrations_digest);
      expect(admittedBIdentity?.repository_id).toBe(fixture.identity.repository_id);
      expect(admittedBIdentity?.project_ids).toEqual(fixture.identity.project_ids);
      expect(admittedBIdentity?.work_id).toBe(fixture.identity.work_id);
      expect(returnedAdmittedIdentity).toEqual(admittedBIdentity);
      expect(admittedBState?.work?.binding.integrations_digest).toBe(admittedBIdentity?.integrations_digest);
      expect(admittedBState?.work?.execution.status).toBe('active');
      expect(admittedBState?.work?.lease).toBeDefined();

      if (!postAdmissionRows) throw new Error('Native post-admission database snapshot was not captured');
      expect(nativeRows()).toEqual(postAdmissionRows);
      expect(
        host
          .readHostStateSnapshot(fixture.identity)
          .work?.lifecycle.references.filter((reference) => reference.kind === 'execution_approval'),
      ).toEqual(
        resolverAState?.work?.lifecycle.references.filter((reference) => reference.kind === 'execution_approval'),
      );
      expect(nativeRows().tables.agent_host_mastra_session_ledger).toEqual(originalJournalRows);
      expect(() => initialSourceJournal(fixture)).toThrow('root configuration changed during attempt');
      expect(host.readInitialSourceContinuationLineageView(fixture.identity, originalJournal.state.attempt)).toEqual(
        originalLineage,
      );
      expect(await readFile(path.join(fixture.root, fixture.sourceAuthorizationPath))).toEqual(
        originalAuthorizationBytes,
      );
      expect(await readFile(path.join(fixture.root, fixture.rawIntakePath))).toEqual(originalRawIntakeBytes);
      expect(await readFile(canonicalIntakePath)).toEqual(originalCanonicalIntakeBytes);
      expect(database.inTransaction).toBe(false);
    },
    () => boundary.mockRestore(),
    'Native serialized identity transfer claim observer restoration',
  );
}

const checkIdentitySnapshot = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      await prepareIdentityTransfer(fixture);
      await verifyIdentityTransfer(fixture);
    },
    { legacyTaskFrontier: true },
    20_000,
  );
};

export { checkPeerAdmission, checkLocalReference, checkIdentitySnapshot };
