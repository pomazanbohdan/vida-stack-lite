import { expect, spyOn, type Mock } from 'bun:test';
import { Database } from 'bun:sqlite';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalJson, canonicalJsonDigest } from '../../src/contracts/public-ingress.ts';
import * as runtimeConfig from '../../src/config/runtime-config.js';
import { runConsumerMigrationState, inspectHostWorkspaceDatabase } from '../../src/host-state.ts';
import { deriveWorkspaceId } from '../../src/workspace-identity.ts';
import type { SessionBridgeObservation } from '../../src/orchestration/mastra-session-bridge-contract.ts';
import { type MastraSessionLedgerState } from '../../src/orchestration/persistent-session-handoff.ts';
import { isPlainRecord } from '../../src/contracts/public-ingress.ts';
import type { ObservedResearchRecordPlan } from '../../src/research-decision.ts';
import {
  parseMastraSessionLedgerJson,
  requireWorkLease,
  requireWorkRunId,
  requireRequestTransition,
  requireWorkspaceRows,
  fixture,
  admitLocalSessionWork,
  member,
} from './automatic-work-absorption-support.ts';

export async function consumerWrapperRecoversFencedOperation() {
  const f = fixture(false, true);
  let completed = false;
  let runtimePackageAccessSpy: Mock<typeof runtimeConfig.runtimePackageAccess> | undefined;
  let databaseCloseSpy: Mock<typeof Database.prototype.close> | undefined;

  try {
    const workflowPath = path.join(f.root, f.config.control.work_root, 'mastra-workflows.v1.sqlite');
    mkdirSync(path.dirname(workflowPath), { recursive: true });
    const workflow = new Database(workflowPath, { create: true, strict: true });
    workflow.exec('CREATE TABLE mastra_workflow_snapshot(snapshot TEXT)');
    workflow.query('INSERT INTO mastra_workflow_snapshot VALUES(?)').run(JSON.stringify({ status: 'running' }));
    workflow.close();

    const input: Parameters<typeof runConsumerMigrationState>[0] = {
      repositoryRoot: f.root,
      operationId: 'public-consumer-fixture',
      actor: 'fixture:consumer',
      mode: 'baseline',
    };

    const failedCaptureInput = { ...input, operationId: 'public-consumer-capture-failure' };
    const originalRuntimePackageAccess = runtimeConfig.runtimePackageAccess;
    const failedNativeAccesses: object[] = [];
    let selectedVerifiedFailures = 0;
    let failureRawReads = 0;
    const selectedVerifiedLabels: string[] = [];
    const canonicalDatabasePath = path.join(f.root, f.config.control.work_root, 'session-handoff.v1.sqlite');
    const gateDatabasePath = path.join(f.root, '.vida/storage-admission.v1.sqlite');
    const closeEvents: string[] = [];
    const originalDatabaseClose = member(Database.prototype, 'close');

    databaseCloseSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
      this: Database,
      force?: boolean,
    ) {
      const filename = path.resolve(this.filename);
      const result = originalDatabaseClose.call(this, force);

      if (filename === canonicalDatabasePath || filename === gateDatabasePath) closeEvents.push(filename);

      return result;
    });
    const captureSentinel = new Error('selected runtime package capture sentinel');
    runtimePackageAccessSpy = spyOn(runtimeConfig, 'runtimePackageAccess').mockImplementation(() => {
      const nativeAccess = originalRuntimePackageAccess();
      failedNativeAccesses.push(nativeAccess);
      const originalVerifiedRead = nativeAccess.readVerifiedCaptureBytes;

      if (!originalVerifiedRead) throw new Error('Consumer migration requires the verified package-byte reader');

      return {
        ...nativeAccess,
        readBytes(target: string, label: string): Buffer {
          if (target === 'src/host-state.ts') failureRawReads += 1;

          return nativeAccess.readBytes.call(nativeAccess, target, label);
        },
        readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
          if (target === 'src/host-state.ts') {
            closeEvents.length = 0;
            selectedVerifiedFailures += 1;
            selectedVerifiedLabels.push(label);
            throw captureSentinel;
          }

          return originalVerifiedRead.call(nativeAccess, target, label, maxBytes);
        },
      };
    });
    let failedCaptureCallback = false;

    try {
      await Promise.resolve(
        expect(
          runConsumerMigrationState(failedCaptureInput, () => {
            failedCaptureCallback = true;
          }),
        ).rejects.toBe(captureSentinel),
      );
    } finally {
      runtimePackageAccessSpy.mockRestore();
      runtimePackageAccessSpy = undefined;
    }

    expect(failedNativeAccesses).toHaveLength(1);
    expect(new Set(failedNativeAccesses).size).toBe(failedNativeAccesses.length);
    expect(selectedVerifiedFailures).toBe(1);
    expect(selectedVerifiedLabels).toEqual(['scoped source stable read']);
    expect(failureRawReads).toBe(0);
    expect(failedCaptureCallback).toBe(false);
    expect(closeEvents).toContain(canonicalDatabasePath);
    expect(closeEvents).toContain(gateDatabasePath);
    expect(closeEvents.indexOf(canonicalDatabasePath)).toBeLessThan(closeEvents.indexOf(gateDatabasePath));
    databaseCloseSpy.mockRestore();
    databaseCloseSpy = undefined;
    const failedCaptureDatabase = new Database(canonicalDatabasePath, { create: false, strict: true });

    try {
      const hasMigrationTable = failedCaptureDatabase
        .query("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_host_consumer_migration'")
        .get();

      expect(
        hasMigrationTable
          ? failedCaptureDatabase
              .query('SELECT operation_id FROM agent_host_consumer_migration WHERE operation_id=?')
              .all(failedCaptureInput.operationId)
          : [],
      ).toEqual([]);
      expect(
        failedCaptureDatabase
          .query('SELECT payload FROM agent_host_maintenance WHERE workspace_id=?')
          .all(deriveWorkspaceId(f.config.repository.repository_id, f.root)),
      ).toEqual([]);
    } finally {
      failedCaptureDatabase.close();
    }

    const closeSentinel = new Error('canonical database close sentinel');
    let closeFaultArmed = false;
    const failedCloseHandles: Database[] = [];
    let dualFailureCallback = false;
    let dualFailureRawReads = 0;
    const originalRuntimePackageAccessForCloseFailure = runtimeConfig.runtimePackageAccess;
    databaseCloseSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
      this: Database,
      force?: boolean,
    ) {
      const filename = path.resolve(this.filename);

      if (filename === canonicalDatabasePath && closeFaultArmed) {
        closeFaultArmed = false;
        failedCloseHandles.push(this);
        throw closeSentinel;
      }

      const result = originalDatabaseClose.call(this, force);

      if (filename === canonicalDatabasePath || filename === gateDatabasePath) closeEvents.push(filename);

      return result;
    });
    runtimePackageAccessSpy = spyOn(runtimeConfig, 'runtimePackageAccess').mockImplementation(() => {
      const nativeAccess = originalRuntimePackageAccessForCloseFailure();
      const originalVerifiedRead = nativeAccess.readVerifiedCaptureBytes;

      if (!originalVerifiedRead) throw new Error('Consumer migration requires the verified package-byte reader');

      return {
        ...nativeAccess,
        readBytes(target: string, label: string): Buffer {
          if (target === 'src/host-state.ts') dualFailureRawReads += 1;

          return nativeAccess.readBytes.call(nativeAccess, target, label);
        },
        readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
          if (target === 'src/host-state.ts') {
            closeEvents.length = 0;
            closeFaultArmed = true;
            throw captureSentinel;
          }

          return originalVerifiedRead.call(nativeAccess, target, label, maxBytes);
        },
      };
    });
    let dualFailureError: unknown;

    try {
      await runConsumerMigrationState(failedCaptureInput, () => {
        dualFailureCallback = true;
      });
    } catch (error) {
      dualFailureError = error;
    } finally {
      runtimePackageAccessSpy.mockRestore();
      runtimePackageAccessSpy = undefined;
      databaseCloseSpy.mockRestore();
      databaseCloseSpy = undefined;
    }

    expect(dualFailureCallback).toBe(false);
    expect(dualFailureRawReads).toBe(0);
    expect(dualFailureError).toBeInstanceOf(AggregateError);

    if (!(dualFailureError instanceof AggregateError)) throw new Error('capture and close errors were not combined');
    expect(dualFailureError.errors[0]).toBe(captureSentinel);
    const closeErrors: unknown[] = [];

    const collectErrors = (error: unknown): void => {
      if (error instanceof AggregateError) {
        for (const nested of error.errors) collectErrors(nested);
      } else closeErrors.push(error);
    };

    if (dualFailureError.errors[1] !== undefined) collectErrors(dualFailureError.errors[1]);
    expect(closeErrors).toContain(closeSentinel);
    expect(failedCloseHandles).toHaveLength(1);

    const retriedCloseEvents: string[] = [];
    const retriedSourceHandles: Database[] = [];
    databaseCloseSpy = spyOn(Database.prototype, 'close').mockImplementation(function (
      this: Database,
      force?: boolean,
    ) {
      const filename = path.resolve(this.filename);
      const result = originalDatabaseClose.call(this, force);

      if (filename === canonicalDatabasePath) retriedSourceHandles.push(this);

      if (filename === canonicalDatabasePath || filename === gateDatabasePath) retriedCloseEvents.push(filename);

      return result;
    });
    let called = false;

    try {
      await Promise.resolve(
        expect(
          runConsumerMigrationState(input, () => {
            called = true;
          }),
        ).rejects.toThrow(/unknown or inflight/),
      );
    } finally {
      databaseCloseSpy.mockRestore();
      databaseCloseSpy = undefined;
    }

    expect(retriedSourceHandles[0]).toBe(failedCloseHandles[0]);
    expect(retriedCloseEvents.indexOf(canonicalDatabasePath)).toBeGreaterThanOrEqual(0);
    expect(retriedCloseEvents.indexOf(gateDatabasePath)).toBeGreaterThanOrEqual(0);
    expect(retriedCloseEvents.indexOf(canonicalDatabasePath)).toBeLessThan(
      retriedCloseEvents.indexOf(gateDatabasePath),
    );
    expect(called).toBe(false);
    const settled = new Database(workflowPath, { create: true, strict: true });
    settled.query('UPDATE mastra_workflow_snapshot SET snapshot=?').run(JSON.stringify({ status: 'suspended' }));
    settled.close();

    type ConsumerBindings = Parameters<Parameters<typeof runConsumerMigrationState>[1]>[0];

    let databasePath: string | undefined, backup: ConsumerBindings['backup'] | undefined;

    const capturedSnapshots: {
      access: object;
      entries: { path: string; exists: true; bytes: number; sha256: string }[];
      labels: string[];
    }[] = [];

    let successfulRawReads = 0;
    const originalPackageAccess = runtimeConfig.runtimePackageAccess;
    runtimePackageAccessSpy = spyOn(runtimeConfig, 'runtimePackageAccess').mockImplementation(() => {
      const nativeAccess = originalPackageAccess();
      const entries: { path: string; exists: true; bytes: number; sha256: string }[] = [];
      const labels: string[] = [];
      capturedSnapshots.push({ access: nativeAccess, entries, labels });
      const originalVerifiedRead = nativeAccess.readVerifiedCaptureBytes;

      if (!originalVerifiedRead) throw new Error('Consumer migration requires the verified package-byte reader');

      return {
        ...nativeAccess,
        readBytes(target: string, label: string): Buffer {
          if (['src/host-state.ts', 'src/orchestration/local-work-admission.ts', 'bin/run.ts'].includes(target))
            successfulRawReads += 1;

          return nativeAccess.readBytes.call(nativeAccess, target, label);
        },
        readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
          const bytes = originalVerifiedRead.call(nativeAccess, target, label, maxBytes);

          if (['src/host-state.ts', 'src/orchestration/local-work-admission.ts', 'bin/run.ts'].includes(target)) {
            labels.push(label);
            entries.push({
              path: f.config.runtime.bundle + '/' + target,
              exists: true,
              bytes: bytes.length,
              sha256: createHash('sha256').update(bytes).digest('hex'),
            });
          }

          return bytes;
        },
      };
    });
    let result: Awaited<ReturnType<typeof runConsumerMigrationState<string>>>;

    try {
      result = await runConsumerMigrationState(input, (bindings) => {
        databasePath = bindings.database_path;
        backup = bindings.backup;
        expect(bindings.workflow_database_path).toBe(workflowPath);

        return 'baseline-files';
      });
      await runConsumerMigrationState(input, (bindings) => {
        expect(bindings.backup).toBeNull();

        return 'retry-files';
      });
    } finally {
      runtimePackageAccessSpy.mockRestore();
      runtimePackageAccessSpy = undefined;
    }

    expect(capturedSnapshots).toHaveLength(2);
    expect(new Set(capturedSnapshots.map((snapshot) => snapshot.access)).size).toBe(capturedSnapshots.length);
    expect(successfulRawReads).toBe(0);

    const expectedPaths = ['bin/run.ts', 'src/host-state.ts', 'src/orchestration/local-work-admission.ts'].map(
      (target) => f.config.runtime.bundle + '/' + target,
    );

    const snapshotDigests = capturedSnapshots.map(({ entries, labels }) => {
      entries.sort((left, right) => left.path.localeCompare(right.path));
      expect(entries.map((entry) => entry.path)).toEqual(expectedPaths);
      expect(labels).toEqual(['scoped source stable read', 'scoped source stable read', 'scoped source stable read']);

      return canonicalJsonDigest({ schema: 'ScopedSourceSnapshot/v1', entries });
    });

    expect(snapshotDigests[1]).toBe(snapshotDigests[0]);
    const expectedBundleDigest = snapshotDigests[0];

    if (!expectedBundleDigest) throw new Error('Consumer migration did not capture a package snapshot');
    expect(result.status).toBe('baseline');

    if (!databasePath || backup === undefined || backup === null)
      throw new Error('baseline consumer migration did not expose its SQLite backup');
    const persistedDatabasePath = databasePath;
    const persistedBaseline = new Database(persistedDatabasePath, { create: false, strict: true });

    try {
      const row = persistedBaseline
        .query<{ payload: string }, [string]>('SELECT payload FROM agent_host_consumer_migration WHERE operation_id=?')
        .get(input.operationId);

      expect(row).not.toBeNull();

      if (!row) throw new Error('consumer migration baseline row was not persisted');
      const persistedMigration: unknown = JSON.parse(row.payload);

      if (!isPlainRecord(persistedMigration) || !isPlainRecord(persistedMigration.binding))
        throw new Error('consumer migration baseline row has an invalid binding');
      expect(persistedMigration.binding.bundle_digest).toBe(expectedBundleDigest);
    } finally {
      persistedBaseline.close();
    }

    expect(Buffer.from(backup).subarray(0, 16).toString()).toBe('SQLite format 3\u0000');
    expect(persistedDatabasePath).toBe(path.join(f.root, f.config.control.work_root, 'session-handoff.v1.sqlite'));
    const consumerFile = path.join(f.root, 'consumer-init-output.txt');
    writeFileSync(consumerFile, 'known init failure');
    await Promise.resolve(
      expect(
        runConsumerMigrationState({ ...input, mode: 'restore' }, () => {
          writeFileSync(consumerFile, 'original consumer bytes');
          throw Error('fixture interruption after file restore');
        }),
      ).rejects.toThrow(/fixture interruption/),
    );

    const restored = await runConsumerMigrationState({ ...input, mode: 'restore' }, () => {
      expect(readFileSync(consumerFile, 'utf8')).toBe('original consumer bytes');

      return 'recovered-files';
    });

    expect(restored.status).toBe('restored');
    const corrupt = new Database(persistedDatabasePath, { create: false, strict: true });
    corrupt.exec('DROP TABLE agent_host_admission_attempt');
    const schemaBefore = corrupt.query('SELECT name,sql FROM sqlite_master ORDER BY name').all();
    corrupt.close();
    const bytesBefore = readFileSync(persistedDatabasePath);
    let unexpectedCallback = false;
    await Promise.resolve(
      expect(
        runConsumerMigrationState({ ...input, mode: 'restore' }, () => {
          unexpectedCallback = true;
        }),
      ).rejects.toThrow(/admission metadata missing/),
    );
    expect(unexpectedCallback).toBe(false);
    expect(() =>
      inspectHostWorkspaceDatabase(
        f.root,
        path.relative(f.root, persistedDatabasePath).replaceAll('\\', '/'),
        deriveWorkspaceId(f.config.repository.repository_id, f.root),
      ),
    ).toThrow(/admission metadata missing/);
    expect(readFileSync(persistedDatabasePath)).toEqual(bytesBefore);
    const unchanged = new Database(persistedDatabasePath, { create: false, strict: true });

    try {
      expect(unchanged.query('SELECT name,sql FROM sqlite_master ORDER BY name').all()).toEqual(schemaBefore);
    } finally {
      unchanged.close();
    }

    completed = true;
  } finally {
    runtimePackageAccessSpy?.mockRestore();
    databaseCloseSpy?.mockRestore();
    f.close({ retainRoot: !completed });
  }
}

export function readonlyResearchSurvivesAbsorption() {
  const f = fixture();

  try {
    const old = f.prepare('old', 'user:old'),
      admitted = f.admit(old),
      work = admitted.host.work,
      lease = requireWorkLease(work);

    const workflow = f.config.workflows[work.binding.workflow_id];

    if (!workflow) throw new Error('fixture workflow is absent from runtime config');
    const stage = workflow.stages.find((stage) => stage.kind === 'research');

    if (!stage) throw new Error('fixture workflow has no research stage');
    const firstResearchAssignment = stage.assignments[0];

    if (!firstResearchAssignment) throw new Error('fixture research stage has no assignment');

    const timestamp = new Date().toISOString(),
      question = 'What evidence remains unfinished?';

    const body = {
      schema: 'ResearchResult/v1',
      result_id: 'old-research',
      work_item_id: 'old',
      source_revision: work.binding.work_source_revision,
      scope_id: work.binding.scope_id,
      contour: work.binding.scope_id,
      topic: 'Fixture provenance',
      objective: 'Preserve source evidence',
      question,
      source_refs: [
        {
          source_id: 'source',
          source_kind: 'internal',
          locator: 'AGENT.sidecar.md',
          title: 'Fixture source',
          version_or_date: '2026-10-01',
          claim: 'AC-SHARED SR-SHARED evidence',
          retrieved_at: timestamp,
          independence_group: 'fixture-source',
          digest: 'd'.repeat(64),
        },
      ],
      findings: [
        {
          finding_id: 'finding',
          statement: 'Unfinished fixture evidence',
          source_ids: ['source'],
          evidence_class: 'Static',
          status: 'confirmed',
        },
      ],
      uncertainties: [],
      conflicts: [],
      evidence_classes: ['Static'],
      br_ids: ['BR-SHARED'],
      sr_ids: ['SR-SHARED'],
      ac_ids: ['AC-SHARED'],
      gap_ids: [],
      options: [
        {
          option_id: 'continue',
          label: 'Continue',
          description: 'Carry unfinished evidence',
          evidence_refs: ['source'],
        },
      ],
      recommendation: { option_id: 'continue', rationale: 'Current evidence', evidence_refs: ['source'] },
      completeness: {
        status: 'pass',
        required_questions: [question],
        answered_questions: [question],
        missing_questions: [],
        material_gaps: [],
        external_validation: {
          required: false,
          source_count: 0,
          minimum_sources: 0,
          status: 'not_required',
          live_check: null,
        },
      },
      readiness: 'ready',
      instruction_activation: {
        use_id: 'use-fixture',
        risk: 'medium',
        phase: 'trace',
        lane: 'researcher',
        trigger: 'research_intent',
        required_instruction_ids: [],
        instruction_ids: ['research-protocol'],
        registry_digest: 'b'.repeat(64),
        source_digests: [{ instruction_id: 'research-protocol', source_sha256: 'c'.repeat(64) }],
      },
      actor: 'fixture-setup',
      pointer: 'TEST-SETUP',
      created_at: timestamp,
      updated_at: timestamp,
    };

    const result = { ...body, digest: canonicalJsonDigest(body) },
      bytes = Buffer.from(JSON.stringify(result));

    const recordPath = '.agent/work/old/old-research.research.json';
    writeFileSync(path.join(f.root, recordPath), bytes);

    const actionId = '7'.repeat(64),
      issueId = randomUUID();

    const observation: SessionBridgeObservation = {
      schema: 'VidaSessionObservation/v1',
      action_id: actionId,
      issue_id: issueId,
      agent_id: 'fixture',
      tool_call_ref: 'fixture-readonly',
      status: 'reported_complete',
      summary: 'Completed fixture research',
      output_digest: canonicalJsonDigest('Completed fixture research'),
      evidence_refs: ['fixture:source'],
    };

    const binding = {
      work_id: 'old',
      attempt: 1,
      run_id: requireWorkRunId(work),
      action_id: actionId,
      issue_id: issueId,
      scope_id: work.binding.scope_id,
      scope_digest: work.binding.work_source_revision,
      source_revision: work.binding.work_source_revision,
      source_scope_digest: work.binding.work_source_revision,
      config_digest: work.binding.config_digest,
      maintenance_generation: admitted.host.maintenanceGeneration,
      lease_ticket_id: lease.ticket_id,
      lease_thread_id: lease.thread_id,
      lease_generation: lease.generation,
    };

    const planBody: Omit<ObservedResearchRecordPlan, 'digest'> = {
      schema: 'ObservedResearchRecordPlan/v1',
      binding,
      observation_digest: canonicalJsonDigest(observation),
      result_digest: result.digest,
      record_path: recordPath,
      record_pre_sha256: null,
      record_sha256: createHash('sha256').update(bytes).digest('hex'),
      changelog_path: '.agent/work/old/research.changelog.jsonl',
      changelog_pre_sha256: null,
      changelog_sha256: 'a'.repeat(64),
      before_digest: null,
    };

    const plan: ObservedResearchRecordPlan = { ...planBody, digest: canonicalJsonDigest(planBody) };

    const nextWork = {
      ...work,
      revision: work.revision + 1,
      lifecycle: { ...work.lifecycle, revision: work.lifecycle.revision + 1 },
      artifacts: [
        ...work.artifacts,
        {
          artifact_id: 'fixture-research',
          schema: 'ResearchResult/v1',
          path: recordPath,
          sha256: plan.record_sha256,
          stage_id: stage.id,
          source_revision: work.binding.work_source_revision,
          scope_id: work.binding.scope_id,
          ac_ids: work.binding.ac_ids,
        },
      ],
    };

    f.store.compareAndSwapHostState({
      expectedWork: admitted.host.workVersion,
      expectedLedger: admitted.host.ledgerVersion,
      nextWork,
      nextLedger: { ...admitted.host.ledger, revision: admitted.host.ledger.revision + 1 },
    });

    const journal: MastraSessionLedgerState = {
      schema: 'MastraSessionLedger/v1',
      workspace_id: f.store.workspaceId,
      work_id: 'old',
      attempt: 1,
      run_id: requireWorkRunId(work),
      step_id: 'unissued-next-wave',
      items: [],
      completed: [
        {
          step_id: 'observed-research',
          items: [
            {
              request: {
                schema: 'VidaSessionRequest/v1',
                run_id: requireWorkRunId(work),
                workflow_id: work.binding.workflow_id,
                wave_index: 0,
                action_id: actionId,
                stage_id: stage.id,
                assignment_index: 0,
                role: firstResearchAssignment.role,
                config_digest: work.binding.config_digest,
                scope_digest: work.binding.work_source_revision,
                bindings_manifest_ref: '3'.repeat(64),
              },
              issue_id: issueId,
              observation,
              research_normalization: plan,
            },
          ],
        },
      ],
    };

    f.database
      .query('UPDATE agent_host_mastra_session_ledger SET payload=?,digest=? WHERE work_id=?')
      .run(canonicalJson(journal), canonicalJsonDigest(journal), 'old');
    const beforeRows = requireWorkspaceRows(f.store.readWorkspaceSnapshot());
    const before = beforeRows[0]?.work;

    if (!before) throw new Error('predecessor Work is missing');
    const successor = admitLocalSessionWork(f.prepare('next', 'user:next'));
    expect(requireRequestTransition(successor.host.work).predecessor_work_ids).toEqual(['old']);

    const prior = requireWorkspaceRows(f.store.readWorkspaceSnapshot()).find(
      (entry) => entry.work.binding.lifecycle_work_id === 'old',
    )?.work;

    if (!prior) throw new Error('predecessor Work is missing after admission');
    expect(prior.artifacts).toEqual(before.artifacts);
    expect(prior.lifecycle.assurance).toEqual(before.lifecycle.assurance);
    expect(readFileSync(path.join(f.root, recordPath))).toEqual(bytes);
    expect(
      parseMastraSessionLedgerJson(
        f.database
          .query<{ payload: string }, [string]>('SELECT payload FROM agent_host_mastra_session_ledger WHERE work_id=?')
          .get('old')?.payload ?? '',
      ),
    ).toEqual(journal);
  } finally {
    f.close();
  }
}
