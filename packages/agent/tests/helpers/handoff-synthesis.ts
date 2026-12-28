import { expect } from 'bun:test';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import { expectReturned } from './expect-rejection.ts';
import {
  withInitialSourceCleanup,
  hostStore as initialSourceHostStore,
  hostLedger as initialSourceHostLedger,
  hostDatabase as initialSourceHostDatabase,
  admittedInput as initialSourceAdmissionInput,
} from './initial-source-work-fixture.ts';
import { requireHostState } from './task-source-host-fixture.ts';
import { suspendLocalWork } from '../../src/orchestration/suspend-local-work.ts';
import type { SynthesisObservationCorrectionPlan } from '../../src/orchestration/persistent-session-handoff.ts';
import { prepareNativeUnnormalizedSynthesis } from './native-synthesis-correction-fixture.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import { withAdmittedHandoffFixture } from './handoff-fixture.ts';

const checkSynthesisRetry = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      const prepared = await prepareNativeUnnormalizedSynthesis(fixture);

      const host = initialSourceHostStore(fixture),
        ledger = initialSourceHostLedger(fixture),
        db = initialSourceHostDatabase(fixture);

      const before = host.readHostStateSnapshot(fixture.identity);
      requireHostState(before);
      const admitted = initialSourceAdmissionInput(fixture);
      const correctionPointer = 'fixture:correct-selected-synthesis';
      suspendLocalWork({
        store: host,
        identity: fixture.identity,
        journal: prepared.journal,
        expectedWork: before.workVersion,
        expectedLedger: before.ledgerVersion,
        expectedMaintenanceGeneration: before.maintenanceGeneration,
        nativeSessionHandle: admitted.nativeSessionHandle,
        userRequestPointer: correctionPointer,
        requestIntent: 'linked_correction',
        config: fixture.config,
        documentationContext: {
          repository_root: fixture.root,
          repository_id: fixture.identity.repository_id,
          project_id: 'sample',
          work_id: fixture.identity.work_id,
        },
      });
      const paused = host.readHostStateSnapshot(fixture.identity);
      requireHostState(paused);
      const priorIssue = prepared.originalItem.issue_id;

      if (!priorIssue) throw new Error('Observed synthesis issue is missing');

      const body: Omit<SynthesisObservationCorrectionPlan, 'digest'> = {
        schema: 'VidaSynthesisObservationCorrectionPlan/v1',
        correction_id: 'fixture-selected-synthesis',
        actor: admitted.nativeSessionHandle,
        timestamp: new Date().toISOString(),
        workspace_id: host.workspaceId,
        repository_id: fixture.identity.repository_id,
        project_ids: fixture.identity.project_ids,
        integrations_digest: fixture.identity.integrations_digest,
        work_id: fixture.identity.work_id,
        attempt: 1,
        action_id: prepared.originalItem.request.action_id,
        prior_issue_id: priorIssue,
        native_session_handle: admitted.nativeSessionHandle,
        owner_correction_pointer: correctionPointer,
        config_digest: paused.work.binding.config_digest,
        source_digest: paused.work.binding.work_source_revision,
        predecessor_refs: prepared.catalog.result_refs,
        catalog_digest: canonicalJsonDigest(prepared.catalog),
        expected_work: paused.workVersion,
        expected_ledger: paused.ledgerVersion,
        expected_journal: prepared.journal.version,
        original_item: prepared.originalItem,
      };

      const correction = { ...body, digest: canonicalJsonDigest(body) };
      const rows = nativeDatabaseSnapshotReader(db);
      const preimage = rows();

      for (const changed of [
        { ...body, workspace_id: '0'.repeat(64) },
        { ...body, config_digest: '0'.repeat(64) },
        { ...body, predecessor_refs: [] },
        { ...body, catalog_digest: 'invalid' },
        { ...body, owner_correction_pointer: '' },
      ]) {
        expect(() => ledger.correctObservedSynthesis({ ...changed, digest: canonicalJsonDigest(changed) })).toThrow(
          'synthesis correction plan is invalid',
        );
        expect(rows()).toEqual(preimage);
      }

      for (const [changed, message] of [
        [
          { ...body, expected_journal: { ...body.expected_journal, revision: body.expected_journal.revision + 1 } },
          'synthesis correction journal CAS or source changed',
        ],
        [{ ...body, source_digest: '0'.repeat(64) }, 'synthesis correction journal CAS or source changed'],
        [
          { ...body, action_id: '0'.repeat(64) },
          'synthesis correction is not the exact observed unnormalized native item',
        ],
        [
          { ...body, prior_issue_id: '11111111-1111-4111-8111-111111111111' },
          'synthesis correction is not the exact observed unnormalized native item',
        ],
        [
          { ...body, expected_work: { ...body.expected_work, revision: body.expected_work.revision + 1 } },
          'synthesis correction owner, artifacts or coordination CAS changed',
        ],
        [
          { ...body, expected_ledger: { ...body.expected_ledger, digest: '0'.repeat(64) } },
          'synthesis correction owner, artifacts or coordination CAS changed',
        ],
      ] satisfies readonly (readonly [Omit<SynthesisObservationCorrectionPlan, 'digest'>, string])[]) {
        expect(() => ledger.correctObservedSynthesis({ ...changed, digest: canonicalJsonDigest(changed) })).toThrow(
          message,
        );
        expect(rows()).toEqual(preimage);
      }

      const ownerRow = db
        .query<{ id: string; revision: number; payload: string; digest: string }, [string, string]>(
          "SELECT id,revision,payload,digest FROM agent_host_state WHERE workspace_id=? AND kind='work' AND json_extract(payload,'$.binding.lifecycle_work_id')=?",
        )
        .get(host.workspaceId, fixture.identity.work_id);

      if (!ownerRow) throw new Error('Native synthesis correction owner row is missing');
      await withInitialSourceCleanup(
        () => {
          expect(
            db
              .query("DELETE FROM agent_host_state WHERE workspace_id=? AND kind='work' AND id=?")
              .run(host.workspaceId, ownerRow.id).changes,
          ).toBe(1);
          const missingOwner = rows();
          expect(() => ledger.correctObservedSynthesis(correction)).toThrow(
            'synthesis correction owner, artifacts or coordination CAS changed',
          );
          expect(rows()).toEqual(missingOwner);
          expect(db.inTransaction).toBe(false);
        },
        () => {
          expect(
            db
              .query(
                "INSERT INTO agent_host_state (workspace_id,kind,id,revision,payload,digest) VALUES (?,'work',?,?,?,?)",
              )
              .run(host.workspaceId, ownerRow.id, ownerRow.revision, ownerRow.payload, ownerRow.digest).changes,
          ).toBe(1);
        },
        'Missing native synthesis owner refusal and exact restoration',
      );
      expect(rows()).toEqual(preimage);
      const originalArtifact = paused.work.artifacts.find((artifact) => artifact.schema === 'ResearchResult/v1');

      if (!originalArtifact) throw new Error('Native synthesis correction has no real research artifact');

      const corruptedOwner = canonicalJson({
        ...paused.work,
        artifacts: paused.work.artifacts.map((artifact) =>
          artifact === originalArtifact
            ? { ...artifact, schema: 'ResearchSynthesis/v1', stage_id: prepared.originalItem.request.stage_id }
            : artifact,
        ),
      });

      const replaceOwnerPayload = (next: string, expected: string) =>
        db
          .query(
            "UPDATE agent_host_state SET payload=? WHERE workspace_id=? AND kind='work' AND id=? AND revision=? AND digest=? AND payload=?",
          )
          .run(next, host.workspaceId, ownerRow.id, ownerRow.revision, ownerRow.digest, expected).changes;

      await withInitialSourceCleanup(
        () => {
          expect(replaceOwnerPayload(corruptedOwner, ownerRow.payload)).toBe(1);
          const corrupted = rows();
          expect(() => ledger.correctObservedSynthesis(correction)).toThrow(
            'synthesis correction owner, artifacts or coordination CAS changed',
          );
          expect(rows()).toEqual(corrupted);
          expect(db.inTransaction).toBe(false);
        },
        () => {
          expect(replaceOwnerPayload(ownerRow.payload, corruptedOwner)).toBe(1);
        },
        'Corrupted native artifact schema/stage refusal and exact payload restoration',
      );
      expect(rows()).toEqual(preimage);
      db.exec(
        'CREATE TEMP TRIGGER skip_correction BEFORE UPDATE ON agent_host_mastra_session_ledger BEGIN SELECT RAISE(IGNORE); END',
      );

      try {
        expect(() => ledger.correctObservedSynthesis(correction)).toThrow('synthesis correction journal CAS lost');
        expect(db.inTransaction).toBe(false);
        expect(rows()).toEqual(preimage);
      } finally {
        db.exec('DROP TRIGGER temp.skip_correction');
      }

      const corrected = expectReturned(() => ledger.correctObservedSynthesis(correction));
      expect(corrected.state.items).toEqual([
        { request: prepared.originalItem.request, issue_id: null, observation: null },
      ]);
      expect(corrected.state.completed).toEqual(prepared.journal.state.completed);
      expect(ledger.synthesisCorrection(fixture.identity.work_id, 1, body.action_id)).toEqual(correction);
      expect(ledger.synthesisCorrection(fixture.identity.work_id, 1, '0'.repeat(64))).toBeNull();
      expect(expectReturned(() => ledger.correctObservedSynthesis(correction))).toEqual(corrected);

      const receiptRow = () =>
        db
          .query<{ payload: string; digest: string }, [string, string, number, string]>(
            'SELECT payload,digest FROM agent_host_synthesis_observation_correction WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
          )
          .get(host.workspaceId, fixture.identity.work_id, 1, body.action_id);

      const originalReceipt = receiptRow();

      if (!originalReceipt) throw new Error('Native synthesis correction receipt is missing');

      for (const invalid of [
        { ...correction, schema: 'foreign' },
        { ...correction, workspace_id: '0'.repeat(64) },
        { ...correction, work_id: 'foreign' },
        { ...correction, attempt: 2 },
        { ...correction, action_id: '0'.repeat(64) },
        { ...correction, digest: '0'.repeat(64) },
        { ...correction, actor: 'changed receipt actor' },
      ]) {
        await withInitialSourceCleanup(
          () => {
            expect(
              db
                .query(
                  'UPDATE agent_host_synthesis_observation_correction SET payload=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
                )
                .run(canonicalJson(invalid), host.workspaceId, fixture.identity.work_id, 1, body.action_id).changes,
            ).toBe(1);
            const corrupted = receiptRow();
            expect(() => ledger.synthesisCorrection(fixture.identity.work_id, 1, body.action_id)).toThrow(
              'synthesis correction receipt is invalid',
            );
            expect(receiptRow()).toEqual(corrupted);
            expect(db.inTransaction).toBe(false);
          },
          () => {
            expect(
              db
                .query(
                  'UPDATE agent_host_synthesis_observation_correction SET payload=?,digest=? WHERE workspace_id=? AND work_id=? AND attempt=? AND action_id=?',
                )
                .run(
                  originalReceipt.payload,
                  originalReceipt.digest,
                  host.workspaceId,
                  fixture.identity.work_id,
                  1,
                  body.action_id,
                ).changes,
            ).toBe(1);
          },
          'Synthesis receipt refusal and exact row restoration',
        );
        expect(receiptRow()).toEqual(originalReceipt);
      }

      const changed = { ...body, owner_correction_pointer: 'fixture:conflicting-correction' };
      expect(() => ledger.correctObservedSynthesis({ ...changed, digest: canonicalJsonDigest(changed) })).toThrow(
        'synthesis correction receipt conflicts',
      );
      expect(ledger.resume(fixture.identity.work_id, 1)).toEqual(corrected);
      expect(host.readHostStateSnapshot(fixture.identity)).toEqual(paused);
    },
    { cooperativeSynthesis: true, researchSynthesis: true },
    20_000,
  );
};

export { checkSynthesisRetry };
