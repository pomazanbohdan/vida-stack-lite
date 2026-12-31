import { attachIssuedPrewriter } from './binding-case-prewriter.ts';
import { writeFixtureLedger } from './ledger-rollover-fixture.ts';
import { installLedgerRolloverSchemaOnCopy, ledgerDrainActive } from '../../src/config/host-ledger-rollover-schema.ts';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { expect, spyOn } from 'bun:test';
import * as nodeFs from 'node:fs';
import {
  createFailedFinalCorrectionFixture,
  type FailedFinalCorrectionFixture,
} from './failed-final-correction-fixture.ts';
import {
  prepareFinalAssurance,
  createFinalAssuranceState,
  issueFinalAssuranceWave,
  reportFinalAssurance,
  finalAssuranceStatus,
  finalAssuranceReceiptReferences,
  type FinalAssuranceReport,
} from '../../src/orchestration/final-assurance.ts';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { mastraLedgerStatus } from '../../src/orchestration/persistent-session-handoff.ts';
import {
  next as nextHostWrite,
  nativeHostWorkflowCaseTimeoutMs,
  presentSnapshot,
  readPresentSnapshot,
  requiredValue,
  completeDeadlineFixtureClose,
} from './host-state-test-shared.ts';
import { staleHostVersion, withHostProbeCleanup } from './host-case-source.ts';

const finalAssurance = () => checkFinalAssurance('host', () => createFailedFinalCorrectionFixture('passing'));

export async function checkFinalAssurance(mode: 'host' | 'split', create: () => Promise<FailedFinalCorrectionFixture>) {
  const deadline = performance.now() + nativeHostWorkflowCaseTimeoutMs;
  const f = await create();
  let completed = false;
  let primaryFailure: { error: unknown } | undefined;

  try {
    if (performance.now() >= deadline) throw new Error('Host assurance fixture exceeded the case deadline.');
    const journal = requiredValue(f.store.readWorkSessionJournal(f.identity), 'Completed assurance Journal');
    expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();
    const unprepared = readPresentSnapshot(f.store, f.identity);
    const lease = requiredValue(unprepared.work.lease, 'Assurance lease');
    const binding = f.store.readCurrentTaskSourceBinding(f.identity, lease.thread_id, 1);

    if (mode === 'split') {
      const source = requiredValue(binding, 'Adopted TaskSource').source_root;
      const file = requiredValue(unprepared.work.lifecycle.scope.allowed_paths[0], 'Admitted Source path');
      expect(source).not.toBe(f.root);
      expect(readFileSync(path.join(source, file))).not.toEqual(readFileSync(path.join(f.root, file)));
    } else expect(binding).toBeNull();

    expect(() =>
      f.store.commitFinalAssuranceDelivery({
        identity: f.identity,
        attempt: 1,
        expected: unprepared.workVersion,
        expectedWork: unprepared.workVersion,
        expectedLedger: unprepared.ledgerVersion,
        references: [],
        documentationContext: {
          repository_root: f.root,
          repository_id: unprepared.work.binding.repository_id,
          project_id: requiredValue(unprepared.work.binding.project_ids[0], 'Unprepared assurance project'),
          work_id: f.identity.work_id,
        },
      }),
    ).toThrow('state compare-and-swap conflict');
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(unprepared);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
    expect(f.store.readFinalAssurance(f.identity, 1)).toBeNull();

    let assurance = prepareFinalAssurance({
      root: f.root,
      config: f.config,
      store: f.store,
      identity: f.identity,
      journal: { ...journal, resume_status: mastraLedgerStatus(journal.state) },
      preparationPath: f.preparationPath,
    });

    const before = readPresentSnapshot(f.store, f.identity),
      packet = assurance.state.packet,
      save = (next: typeof assurance.state, expected = assurance.version, expectedLedger = before.ledgerVersion) =>
        f.store.compareAndSwapFinalAssurance({
          identity: f.identity,
          attempt: 1,
          expected,
          expectedWork: before.workVersion,
          expectedLedger,
          next,
        });

    expect(before.work.lifecycle.phase).toBe('VERIFY');
    expect(assurance.state.actions).toHaveLength(6);
    expect(finalAssuranceStatus(assurance.state)).toBe('ready');
    expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
    expect(f.store.readFinalAssurance(f.identity, 2)).toBeNull();
    const issued = issueFinalAssuranceWave(assurance.state);
    expect(() => save(issued, staleHostVersion(assurance.version))).toThrow('state compare-and-swap conflict');
    expect(() =>
      save(
        issueFinalAssuranceWave(
          createFinalAssuranceState({
            ...packet,
            scope_id: 'fixture:foreign-assurance-scope',
          }),
        ),
      ),
    ).toThrow('final assurance has stale or foreign lifecycle binding');
    expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);

    const expectUnchangedAssurance = () => {
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
      expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
      expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
    };

    const changedBytesRefusal = <T>(relative: string, operation: () => T, message: string, root = f.root) => {
      const file = path.join(root, relative),
        bytes = readFileSync(file);

      withHostProbeCleanup(
        () => {
          writeFileSync(file, Buffer.concat([bytes, Buffer.from('\n')]));
          expect(operation).toThrow(message);
          expectUnchangedAssurance();
        },
        () => {
          writeFileSync(file, bytes);
        },
      );

      expect(readFileSync(file)).toEqual(bytes);
    };

    const refuseSourceDrift = <T>(operation: () => T) =>
      changedBytesRefusal(
        requiredValue(before.work.lifecycle.scope.allowed_paths[0], 'Admitted Source path'),
        operation,
        binding
          ? 'current task Source bytes differ from the durable Host journal scope'
          : 'source changed; normal correction and new assurance required',
        binding?.source_root,
      );

    refuseSourceDrift(() => save(issued));
    changedBytesRefusal(
      requiredValue(
        before.work.lifecycle.references.find(
          (ref) => ref.kind === 'review_packet' && ref.disposition === 'current' && ref.record_id === packet.packet_id,
        ),
        'Current packet reference',
      ).path,
      () => save(issued),
      'current review packet bytes changed',
    );
    installLedgerRolloverSchemaOnCopy(f.database, sha256Hex(f.database.serialize()));

    const stopAdmission = () =>
      f.database.query('INSERT INTO agent_host_ledger_drain VALUES (?)').run(f.store.workspaceId);

    const restoreFixture = () =>
      f.database.query('DELETE FROM agent_host_ledger_drain WHERE workspace_id=?').run(f.store.workspaceId);

    const full = writeFixtureLedger(f.database, { ...before.ledger, revision: Number.MAX_SAFE_INTEGER - 1 });
    expect(() => save(issued, assurance.version, full)).toThrow(/release revision capacity/);
    writeFixtureLedger(f.database, before.ledger);
    expect(() => save(issued)).toThrow(/admission stopped until rollover/);
    expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
    restoreFixture();

    // Every open ticket needs one release. The successor needs one rollover.
    const open = before.ledger.tickets.filter((ticket) =>
      ['active', 'queued', 'ready_for_handoff'].includes(ticket.status),
    ).length;

    const limit = Number.MAX_SAFE_INTEGER - open - 1;

    // A restored Ledger may lack the drain marker even though another owner needs four writes.
    const withPrewriter = open + 1 + 1 + 4; // sibling release, rollover, preparation
    const pending = attachIssuedPrewriter(f.database, before.ledger);

    try {
      const short = pending.stage(withPrewriter - 1);
      expect(() => save(issued, assurance.version, short)).toThrow(/release revision capacity/);
      expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
      expect(ledgerDrainActive(f.database, f.store.workspaceId)).toBe(true);
      restoreFixture();
      assurance = save(issued, assurance.version, pending.stage(withPrewriter));
    } finally {
      pending.detach();
      restoreFixture();
    }

    stopAdmission();
    expect(finalAssuranceStatus(assurance.state)).toBe('issued_outcome_uncertain');

    const checks = {
      scope_and_trace: 'pass',
      tests_security_rollback: 'pass',
      evidence_invalidation_binding: 'pass',
    } as const;

    const competeForDelivery = () => {
      const current = readPresentSnapshot(f.store, f.identity);
      expect(() => f.store.compareAndSwapHostState(nextHostWrite(current))).toThrow(/release revision capacity/);
      expect(f.store.readHostStateSnapshot(f.identity)).toEqual(current);
      expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
      expect(ledgerDrainActive(f.database, f.store.workspaceId)).toBe(true);
    };

    for (const kind of ['review', 'reverse'] as const) {
      if (kind === 'reverse') {
        const reverse = issueFinalAssuranceWave(assurance.state);
        expect(() => save(reverse)).toThrow(/admission stopped until rollover/);
        expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
        restoreFixture();
        const shortReverse = writeFixtureLedger(f.database, { ...before.ledger, revision: limit - 1 });
        expect(() => save(reverse, assurance.version, shortReverse)).toThrow(/release revision capacity/);
        expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
        expect(ledgerDrainActive(f.database, f.store.workspaceId)).toBe(true);
        restoreFixture();
        const sibling = attachIssuedPrewriter(f.database, before.ledger);

        try {
          const required = withPrewriter + 2;
          const short = sibling.stage(required - 1);
          expect(() => save(reverse, assurance.version, short)).toThrow(/release revision capacity/);
          expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
          restoreFixture();
          assurance = save(reverse, assurance.version, sibling.stage(required));
          competeForDelivery();
        } finally {
          sibling.detach();
        }
      }

      for (const action of assurance.state.actions.filter((entry) => entry.kind === kind)) {
        const review = assurance.state.actions.find(
          (entry) => entry.kind === 'review' && entry.perspective === action.perspective,
        );

        const binding = {
          work_id: packet.work_id,
          attempt: packet.attempt,
          packet_id: packet.packet_id,
          action_id: action.action_id,
          issue_id: requiredValue(action.issue_id, 'Issued assurance action'),
          generation: packet.generation,
          implementation_fingerprint: packet.implementation_fingerprint,
          scope_id: packet.scope_id,
          agent_id: `fixture:synthetic-host-reviewer-${action.perspective}`,
          history_id: `fixture:synthetic-host-review-history-${action.perspective}`,
          tool_call_ref: `fixture:synthetic-host-${kind}-${action.perspective}`,
          verdict: 'pass' as const,
          evidence_refs: [`local://fixture/synthetic-host-${kind}-${action.perspective}`],
          checks,
        };

        const report: FinalAssuranceReport =
          kind === 'review'
            ? { ...binding, schema: 'FinalAssuranceReview/v1', perspective: action.perspective, findings: [] }
            : {
                ...binding,
                schema: 'FinalAssuranceReverse/v1',
                review_action_id: requiredValue(review, 'Matching review').action_id,
                review_issue_id: requiredValue(review?.issue_id, 'Matching issued review'),
              };

        const next = reportFinalAssurance(assurance.state, report),
          priorVersion = assurance.version;

        assurance = save(next);
        expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
        expect(reportFinalAssurance(assurance.state, report)).toBe(assurance.state);
        expect(() => save(next, priorVersion)).toThrow('state compare-and-swap conflict');
        expect(f.store.readHostStateSnapshot(f.identity)).toEqual(before);
        expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
      }
    }

    expect(finalAssuranceStatus(assurance.state)).toBe('reviewed');
    restoreFixture();
    const manifestPath = `.agent/work/${f.identity.work_id}/delivery.json`;
    writeFileSync(
      path.join(f.root, manifestPath),
      JSON.stringify({
        schema: 'FinalAssuranceDelivery/v1',
        work_id: f.identity.work_id,
        implementation_fingerprint: packet.implementation_fingerprint,
        destination: 'fixture:synthetic-host-delivery-only',
        order: ['AGENT.sidecar.md'],
        post_deployment_checks: ['Fixture inspection only; no Runtime acceptance'],
      }),
    );
    const references = finalAssuranceReceiptReferences(f.root, before.work, assurance.state);
    expect(references).toHaveLength(8);

    const request = {
      identity: f.identity,
      attempt: 1,
      expected: assurance.version,
      expectedWork: before.workVersion,
      expectedLedger: before.ledgerVersion,
      references,
      documentationContext: {
        repository_root: f.root,
        repository_id: before.work.binding.repository_id,
        project_id: requiredValue(before.work.binding.project_ids[0], 'Assurance project'),
        work_id: f.identity.work_id,
      },
    };

    const denied: readonly [Partial<typeof request>, string][] = [
      [{ expectedWork: staleHostVersion(before.workVersion) }, 'state compare-and-swap conflict'],
      [{ expectedLedger: staleHostVersion(before.ledgerVersion) }, 'state compare-and-swap conflict'],
      [{ expected: staleHostVersion(assurance.version) }, 'state compare-and-swap conflict'],
      [{ references: references.slice(1) }, 'six reports, CLEAR and delivery manifest required'],
      [
        {
          references: references.map((ref, index) =>
            index === 0 ? { ...ref, principal: 'fixture:foreign-reviewer' } : ref,
          ),
        },
        'review reference differs from issued report',
      ],
      [
        { references: references.map((ref, index) => (index === 0 ? { ...ref, sha256: '0'.repeat(64) } : ref)) },
        'report bytes differ from accepted observation',
      ],
      [
        { references: references.map((ref, index) => (index === 7 ? { ...ref, sha256: '0'.repeat(64) } : ref)) },
        'assurance reference bytes changed',
      ],
    ];

    for (const [change, message] of denied) {
      expect(() => f.store.commitFinalAssuranceDelivery({ ...request, ...change })).toThrow(message);
      expectUnchangedAssurance();
    }

    refuseSourceDrift(() => f.store.commitFinalAssuranceDelivery(request));
    changedBytesRefusal(
      requiredValue(references[0], 'Bound review reference').path,
      () => f.store.commitFinalAssuranceDelivery(request),
      'report bytes differ from accepted observation',
    );
    changedBytesRefusal(
      manifestPath,
      () => f.store.commitFinalAssuranceDelivery(request),
      'assurance reference bytes changed',
    );
    const manifestFile = path.join(f.root, manifestPath);
    const original = readFileSync(manifestFile, 'utf8');
    withHostProbeCleanup(
      () => {
        const foreign = original.replace(JSON.stringify(f.identity.work_id), '"foreign-work"');
        expect(foreign).not.toBe(original);
        writeFileSync(manifestFile, foreign);
        const sha256 = createHash('sha256').update(foreign).digest('hex');
        const changed = references.map((ref) => (ref.path === manifestPath ? { ...ref, sha256 } : ref));
        expect(() => f.store.commitFinalAssuranceDelivery({ ...request, references: changed })).toThrow(
          'current explicit delivery manifest missing',
        );
        expectUnchangedAssurance();
      },
      () => {
        writeFileSync(manifestFile, original);

        return undefined;
      },
    );

    const reports = references.slice(0, 6).map((ref) => path.join(f.root, ref.path));

    const firstReport = requiredValue(reports[0], 'First review');
    const retained = readFileSync(firstReport);
    const lastReport = requiredValue(reports.at(-1), 'Last reverse');

    for (const file of reports) unlinkSync(file);

    const atRevision = (revision: number) => ({
      ...request,
      references: 'publish' as const,
      expectedLedger: writeFixtureLedger(f.database, { ...before.ledger, revision }),
    });

    const short = atRevision(limit - 1);
    expect(() => f.store.commitFinalAssuranceDelivery(short)).toThrow(/release revision capacity/);
    expect(reports.some((file) => existsSync(file))).toBe(false);
    expect(f.store.readHostStateSnapshot(f.identity).workVersion).toEqual(before.workVersion);
    expect(f.store.readHostStateSnapshot(f.identity).ledgerVersion).toEqual(short.expectedLedger);
    expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
    expect(ledgerDrainActive(f.database, f.store.workspaceId)).toBe(true);

    const exact = atRevision(limit - 2);
    competeForDelivery();
    writeFileSync(firstReport, retained, { flag: 'wx' });
    writeFileSync(lastReport, 'conflicting report', { flag: 'wx' });
    expect(() => f.store.commitFinalAssuranceDelivery(exact)).toThrow('artifact retry differs');
    expect(reports.filter((file) => existsSync(file))).toEqual([firstReport, lastReport]);
    expect(readFileSync(lastReport, 'utf8')).toBe('conflicting report');
    unlinkSync(lastReport);

    const sync = nodeFs.fsyncSync;
    let injected = false;

    const failure = spyOn(nodeFs, 'fsyncSync').mockImplementation((fd) => {
      if (!injected && existsSync(lastReport)) {
        injected = true;
        throw new Error('last report sync failed');
      }

      return sync(fd);
    });

    try {
      expect(() => f.store.commitFinalAssuranceDelivery(exact)).toThrow('last report sync failed');
    } finally {
      failure.mockRestore();
    }

    expect(reports.filter((file) => existsSync(file))).toEqual([firstReport]);
    expect(readFileSync(firstReport)).toEqual(retained);
    expect(f.store.readHostStateSnapshot(f.identity).workVersion).toEqual(before.workVersion);
    expect(f.store.readHostStateSnapshot(f.identity).ledgerVersion).toEqual(exact.expectedLedger);

    const delivered = presentSnapshot(f.store.commitFinalAssuranceDelivery(exact));
    expect(delivered.ledgerVersion.revision).toBe(limit);
    expect(ledgerDrainActive(f.database, f.store.workspaceId)).toBe(true);
    expect(delivered.work.lifecycle.phase).toBe('DELIVERY');
    expect(delivered.work.lifecycle.references.slice(-8)).toEqual(references);
    expect(delivered.work.execution).toEqual(before.work.execution);
    expect(delivered.work.lease).toEqual(before.work.lease);
    expect(delivered.workVersion).not.toEqual(before.workVersion);
    expect(f.store.readFinalAssurance(f.identity, 1)).toEqual(assurance);
    expect(f.store.readWorkSessionJournal(f.identity)).toEqual(journal);
    expect(() => f.store.commitFinalAssuranceDelivery(request)).toThrow('state compare-and-swap conflict');
    expect(() =>
      f.store.compareAndSwapFinalAssurance({
        ...request,
        expectedWork: delivered.workVersion,
        expectedLedger: delivered.ledgerVersion,
        next: assurance.state,
      }),
    ).toThrow('final assurance cannot progress after delivery');
    expect(f.store.readHostStateSnapshot(f.identity)).toEqual(delivered);

    if (performance.now() >= deadline) throw new Error('Host final assurance exceeded the case deadline.');
    completed = true;
  } catch (error) {
    primaryFailure = { error };
    throw error;
  } finally {
    completeDeadlineFixtureClose(f, completed, deadline, primaryFailure);
  }
}

export { finalAssurance };
