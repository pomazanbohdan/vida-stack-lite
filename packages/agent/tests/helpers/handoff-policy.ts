import { expect, spyOn } from 'bun:test';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJsonDigest, isPlainRecord } from '../../src/contracts/public-ingress.ts';
import { runtimeConfigDigest } from '../../src/config/runtime-config.ts';
import { loadProjectContext } from '../../src/config/project-context.ts';
import { expectAsyncReturned, expectReturned, rejectionReason } from './expect-rejection.ts';
import {
  prepareInitialSourceFrontier,
  issueInitialSourceFixtureWriter,
  hostStore as initialSourceHostStore,
  hostLedger as initialSourceHostLedger,
  hostDatabase as initialSourceHostDatabase,
} from './initial-source-work-fixture.ts';
import { requireHostState } from './task-source-host-fixture.ts';
import type { TaskSourceBindingRequest } from '../../src/orchestration/task-source-binding.ts';
import { nativeDatabaseSnapshotReader } from './native-database-snapshot.ts';
import { prepareQueuedInitialSourceTaskSource } from './queued-initial-source-tasksource-fixture.ts';
import { withAdmittedHandoffFixture, requiredMastraSnapshot } from './handoff-fixture.ts';

const checkPolicyProposal = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      await prepareInitialSourceFrontier(fixture, 'writer');

      const host = initialSourceHostStore(fixture),
        ledger = initialSourceHostLedger(fixture);

      const before = host.readHostStateSnapshot(fixture.identity);
      requireHostState(before);
      expect(
        before.work.lifecycle.references
          .filter(
            (reference) =>
              reference.artifact_schema === 'LifecyclePreparationObservation/v1' && reference.disposition === 'current',
          )
          .map((reference) => reference.kind)
          .sort(),
      ).toEqual(['source_plan']);
      const journal = requiredMastraSnapshot(ledger.resume(fixture.identity.work_id, 1));

      if (!before.work.lease) throw new Error('Configured TaskSource fixture has no lease');
      const project = loadProjectContext(fixture.root, fixture.config, fixture.identity.repository_id, 'sample');

      const request: TaskSourceBindingRequest = {
        schema: 'TaskSourceBindingRequest/v1',
        operation: 'propose-create',
        operation_id: 'fixture-configured-policy',
        request_id: 'fixture-configured-policy-request',
        branch_ref: 'refs/heads/codex/fixture-configured-policy',
        expected_host: {
          work: before.workVersion,
          ledger: before.ledgerVersion,
          journal: { attempt: 1, version: journal.version },
          maintenance_generation: before.maintenanceGeneration,
        },
        work_id: fixture.identity.work_id,
        attempt: 1,
        thread_id: before.work.lease.thread_id,
        repository_id: fixture.identity.repository_id,
        project_ids: fixture.identity.project_ids,
        canonical_host_root: fixture.root,
        source_root: path.join(fixture.root, '.tmp', 'task-source-policy'),
        config_digest: runtimeConfigDigest(fixture.config),
        project_context_digest: project.project_context_digest,
      };

      const authorizationSha = createHash('sha256')
        .update(await readFile(path.join(fixture.root, fixture.sourceAuthorizationPath)))
        .digest('hex');

      const prepared = expectReturned(() =>
        host.prepareTaskSourceBindingOperation({
          request,
          identity: fixture.identity,
          verifyCurrent: ({ journal: current }) => {
            if (!current.source_scope) throw new Error('Configured TaskSource journal has no Source scope');

            return { source_authorization_sha256: authorizationSha, source_scope_digest: current.source_scope.digest };
          },
        }),
      );

      expect(prepared.status).toBe('prepared');

      const policy = await import('../../src/orchestration/source-preflight-operations.ts');
      const evaluate = policy.evaluateTaskSourceMutationPolicy;
      const readRows = nativeDatabaseSnapshotReader(initialSourceHostDatabase(fixture));
      const beforeDrift = readRows();

      const boundary = spyOn(policy, 'evaluateTaskSourceMutationPolicy').mockImplementationOnce(async (input) => {
        const bytes = input.context.preparations[0]?.bytes;

        if (!bytes?.length) throw new Error('Missing TaskSource preparation bytes');
        const check = input.context.assertCurrent;

        const assertCurrent = async () => {
          bytes[0] = bytes[0]! ^ 1;
          await check();
        };

        return evaluate({ ...input, context: { ...input.context, assertCurrent } });
      });

      try {
        await expect(host.issueTaskSourceBindingOperation({ request, identity: fixture.identity })).rejects.toThrow(
          'task-source policy inputs changed during asynchronous evaluation',
        );
        expect(boundary).toHaveBeenCalledTimes(1);
        expect(readRows()).toEqual(beforeDrift);
      } finally {
        boundary.mockRestore();
      }

      const issued = await expectAsyncReturned(() =>
        host.issueTaskSourceBindingOperation({ request, identity: fixture.identity }),
      );

      expect(issued.status).toBe('issued');

      if (!isPlainRecord(issued.action)) throw new Error('Configured TaskSource issued action is missing');
      expect(issued.action).toMatchObject({
        status: 'issued',
        operation_id: request.operation_id,
        request_id: request.request_id,
      });
      expect(issued.action.command_argv).toEqual([
        ['-C', fixture.root, 'worktree', 'add', '-b', 'codex/fixture-configured-policy', request.source_root],
      ]);
      expect(ledger.resume(fixture.identity.work_id, 1)).toEqual(journal);

      const pendingTaskSource = initialSourceHostDatabase(fixture).query(
        'SELECT * FROM agent_host_task_source_binding_action WHERE workspace_id=? AND operation_id=?',
      );

      const originalAction = pendingTaskSource.get(host.workspaceId, request.operation_id);

      if (!originalAction) throw new Error('Issued TaskSource proposal action is missing');
      const transitioned = host.readHostStateSnapshot(fixture.identity);
      requireHostState(transitioned);
      const lineage = host.readInitialSourceContinuationLineageView(fixture.identity, 1);

      if (!lineage?.bindingCheckpoint) throw new Error('Issued TaskSource proposal has no native binding checkpoint');
      expect(lineage.bindingCheckpoint).toEqual({
        schema: 'InitialSourceBindingCheckpoint/v1',
        continuation_id: lineage.receipt.continuation_id,
        request_digest: lineage.receipt.request_digest,
        work_version: transitioned.workVersion,
        boundary_binding_digest: canonicalJsonDigest(lineage.receipt.successor_work.binding),
      });
      const nativeRows = nativeDatabaseSnapshotReader(initialSourceHostDatabase(fixture));
      const beforeWriter = nativeRows();
      const refusal = await rejectionReason(issueInitialSourceFixtureWriter(fixture));
      expect(() => {
        throw refusal;
      }).toThrow('task source action outcome remains unknown; Source root resolution is blocked');
      expect(nativeRows()).toEqual(beforeWriter);
      expect(pendingTaskSource.get(host.workspaceId, request.operation_id)).toEqual(originalAction);
    },
    { holdExpiredOwnerClock: true },
    20_000,
  );
};

const checkQueuedApproval = async () => {
  await withAdmittedHandoffFixture(
    async (fixture) => {
      await prepareInitialSourceFrontier(fixture, 'writer');
      const prepared = await prepareQueuedInitialSourceTaskSource(fixture);
      const host = initialSourceHostStore(fixture);
      const before = host.readHostStateSnapshot(fixture.identity);
      requireHostState(before);
      const lineage = host.readInitialSourceContinuationLineageView(fixture.identity, 1);

      if (!lineage?.bindingCheckpoint) throw new Error('Queued TaskSource transition has no native checkpoint');
      expect(lineage.bindingCheckpoint).toEqual({
        schema: 'InitialSourceBindingCheckpoint/v1',
        continuation_id: lineage.receipt.continuation_id,
        request_digest: lineage.receipt.request_digest,
        work_version: before.workVersion,
        boundary_binding_digest: canonicalJsonDigest(lineage.receipt.successor_work.binding),
      });
      const peer = host.readHostStateSnapshot(prepared.peerIdentity);
      requireHostState(peer);

      const actions = prepared.db.query(
        'SELECT * FROM agent_host_task_source_binding_action WHERE workspace_id=? AND operation_id=?',
      );

      const peerAction = actions.get(host.workspaceId, prepared.peerIssued.request.operation_id);

      if (!peerAction) throw new Error('Native queued TaskSource peer has no original issued action');
      expect(actions.get(host.workspaceId, prepared.queued.request.operation_id)).toBeNull();
      const writer = await expectAsyncReturned(() => issueInitialSourceFixtureWriter(fixture));
      expect(writer.journal.state.items[0]?.issue_id).toBe(writer.writer.issue_id);
      expect(writer.journal.state.items[0]?.host_reservation?.receipt.attempt.attempt_id).toBe(writer.hostAttemptId);
      expect(writer.journal.state.items[0]?.observation).toBeNull();
      expect(actions.get(host.workspaceId, prepared.queued.request.operation_id)).toBeNull();
      expect(actions.get(host.workspaceId, prepared.peerIssued.request.operation_id)).toEqual(peerAction);
      const retainedPeer = host.readHostStateSnapshot(prepared.peerIdentity);
      expect(retainedPeer.work).toEqual(peer.work);
      expect(retainedPeer.workVersion).toEqual(peer.workVersion);
      const after = host.readHostStateSnapshot(fixture.identity);
      requireHostState(after);
      expect(
        host.readInitialSourceContinuationLineageView(fixture.identity, 1)?.bindingCheckpoint?.work_version,
      ).toEqual(after.workVersion);
    },
    { holdExpiredOwnerClock: true },
    20_000,
  );
};

export { checkPolicyProposal, checkQueuedApproval };
