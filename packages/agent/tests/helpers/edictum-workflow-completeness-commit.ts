import { expect } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  createConfiguredEdictumWorkflow,
  createTestFileWorkflowHostCapability,
  type WorkflowApprovalBinding,
} from '../../src/governance/edictum-boundary.js';
import {
  structuredJsonValue,
  type CanonicalJsonObject,
  type CanonicalJsonValue,
} from '../../src/contracts/canonical-json-core.js';
import { isRecord } from '../../src/contracts/forward-controller-values.ts';
import {
  operationFor,
  receipt,
  sessionSequence,
  nextSession,
  storePath,
  emittedWorkflowMarker,
  createInitializedFixture,
  observedFailure,
} from './edictum-workflow-completeness-fixture.ts';

async function retained(label: string, check: (root: string) => Promise<void>) {
  let fixtureRoot: string | undefined;

  try {
    fixtureRoot = await createInitializedFixture((created) => {
      fixtureRoot = created;
    });
    await check(fixtureRoot);
  } finally {
    if (fixtureRoot !== undefined)
      process.stderr.write('Retained ' + label + ' workflow fixture root: ' + fixtureRoot + '\n');
  }
}

export function malformed() {
  return retained('malformed-marker', async (fixtureRoot) => {
    const storeId = 'malformed-marker-' + randomUUID();
    const storeRoot = storePath(fixtureRoot, storeId);
    const host = await createTestFileWorkflowHostCapability(fixtureRoot, 'human:workflow-reviewer', storeId);

    const binding: WorkflowApprovalBinding = {
      stage_id: 'governed-write-approval',
      approval_id: 'malformed-marker-' + randomUUID(),
      ...operationFor(fixtureRoot),
    };

    let callbackCalls = 0;
    await host.consumeApproval(binding, async () => {
      callbackCalls += 1;
    });
    expect(callbackCalls).toBe(1);
    const emitted = emittedWorkflowMarker(storeRoot, binding);
    const malformedBytes = '{"schema":"EdictumWorkflowApprovalConsumption/v1",';
    writeFileSync(emitted.path, malformedBytes, 'utf8');
    await Promise.resolve(
      expect(
        host.consumeApproval(binding, async () => {
          callbackCalls += 1;
        }),
      ).rejects.toThrow(/JSON|parse|Unexpected end/i),
    );
    expect(callbackCalls).toBe(1);
    expect(readFileSync(emitted.path, 'utf8')).toBe(malformedBytes);
  });
}

const recorded =
  'Edictum workflow approval commit state is unknown; recovery marker recorded; recovery is required before replay';

const unavailable =
  'Edictum workflow approval commit state is unknown; durable recovery marker unavailable; recovery is required before replay';

const code = 'GAP-RTNEW-EDICTUM-COMMIT-UNKNOWN-001';

export function fallback(blockSidecar: boolean) {
  const prefix = blockSidecar ? 'commit-unknown-unrecorded-' : 'commit-unknown-fallback-';
  const storeId = prefix + randomUUID();
  let beforeCommitCalls = 0;
  let applicationCalls = 0;
  let reservationPath: string | undefined;
  let alteredReservationBytes: string | undefined;
  let sidecarPath: string | undefined;

  return retained(blockSidecar ? 'unrecorded commit-unknown' : 'commit-unknown fallback', async (fixtureRoot) => {
    const storeRoot = storePath(fixtureRoot, storeId);
    const operationBinding = operationFor(fixtureRoot);
    nextSession();

    const approvalId = (blockSidecar ? 'unrecorded-' : 'fallback-replay-') + sessionSequence;

    const binding: WorkflowApprovalBinding = {
      stage_id: 'governed-write-approval',
      approval_id: approvalId,
      ...operationBinding,
    };

    const host = await createTestFileWorkflowHostCapability(fixtureRoot, 'human:workflow-reviewer', storeId, () => {
      beforeCommitCalls += 1;
      const emitted = emittedWorkflowMarker(storeRoot, binding);
      reservationPath = emitted.path;
      alteredReservationBytes = readFileSync(emitted.path, 'utf8') + '\n';
      writeFileSync(emitted.path, alteredReservationBytes, 'utf8');

      if (blockSidecar) {
        sidecarPath = emitted.path + '.commit-unknown';
        mkdirSync(sidecarPath);
      }
    });

    const candidate = createConfiguredEdictumWorkflow(fixtureRoot, prefix + sessionSequence, host);

    if (blockSidecar) {
      const originalRecordApproval = candidate.runtime.recordApproval.bind(candidate.runtime);
      candidate.runtime.recordApproval = async (...args) => {
        applicationCalls += 1;

        return originalRecordApproval(...args);
      };
    }

    const approval = receipt('governed-write-approval', { approval_id: approvalId }, fixtureRoot);
    expect((await candidate.evaluate('runtime.write', operationBinding)).action).toBe('pending_approval');

    const { error: failure } = await observedFailure(candidate.approve(approval));
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({ code });

    if (!(failure instanceof Error)) throw new Error('commit-unknown did not return an Error');
    expect(failure.message).toBe(blockSidecar ? unavailable : recorded);
    expect(beforeCommitCalls).toBe(1);

    if (blockSidecar) expect(applicationCalls).toBe(1);
    expect(reservationPath).toBeDefined();

    if (reservationPath === undefined || alteredReservationBytes === undefined)
      throw new Error('commit-unknown fallback did not retain the reserved marker');
    expect(readFileSync(reservationPath, 'utf8')).toBe(alteredReservationBytes);
    const alteredRecord: unknown = JSON.parse(alteredReservationBytes);
    expect(alteredRecord).toMatchObject({ status: 'reserved' });

    if (blockSidecar) {
      expect(sidecarPath).toBeDefined();
      expect(readdirSync(path.dirname(sidecarPath!))).toContain(path.basename(sidecarPath!));

      return;
    }

    const unknownPath = reservationPath + '.commit-unknown';
    const unknownBytes = readFileSync(unknownPath, 'utf8');
    const unknown: unknown = JSON.parse(unknownBytes);
    expect(isRecord(unknown)).toBe(true);

    if (!isRecord(unknown)) throw new Error('commit-unknown fallback sidecar is not a record');
    expect(unknown).toMatchObject({ status: 'commit_unknown', binding });
    let replayApplyCalls = 0;

    const { error: replayFailure } = await observedFailure(
      host.consumeApproval(binding, async () => {
        replayApplyCalls += 1;
      }),
    );

    expect(replayFailure).toMatchObject({ code });
    expect(replayApplyCalls).toBe(0);
    expect(readFileSync(unknownPath, 'utf8')).toBe(unknownBytes);
  });
}

export function durable() {
  const storeId = 'commit-unknown-' + randomUUID();
  let beforeCommitCalls = 0;

  return retained('UNKNOWN', async (fixtureRoot) => {
    const storeRoot = storePath(fixtureRoot, storeId);

    const host = await createTestFileWorkflowHostCapability(fixtureRoot, 'human:workflow-reviewer', storeId, () => {
      beforeCommitCalls += 1;

      if (beforeCommitCalls === 1) throw new Error('injected final commit failure');
    });

    const candidate = createConfiguredEdictumWorkflow(fixtureRoot, 'commit-unknown-' + sessionSequence, host);
    nextSession();

    const approval = receipt(
      'governed-write-approval',
      { approval_id: 'commit-unknown-' + sessionSequence },
      fixtureRoot,
    );

    expect((await candidate.evaluate('runtime.write', operationFor(fixtureRoot))).action).toBe('pending_approval');
    await Promise.resolve(
      expect(candidate.approve(approval)).rejects.toMatchObject({
        code: 'GAP-RTNEW-EDICTUM-COMMIT-UNKNOWN-001',
      }),
    );
    expect(beforeCommitCalls).toBe(1);

    const markerRecords = readdirSync(storeRoot)
      .filter((name) => name.endsWith('.json') || name.endsWith('.commit-unknown'))
      .map((name): CanonicalJsonValue => {
        const parsed: unknown = JSON.parse(readFileSync(path.join(storeRoot, name), 'utf8'));

        return structuredJsonValue(parsed);
      })
      .filter((record): record is CanonicalJsonObject => isRecord(record));

    expect(markerRecords.some((record) => record.status === 'commit_unknown')).toBe(true);
    let replayApplyCalls = 0;

    const binding: WorkflowApprovalBinding = {
      stage_id: approval.stage_id,
      approval_id: approval.approval_id,
      ...operationFor(fixtureRoot),
    };

    await Promise.resolve(
      expect(
        host.consumeApproval(binding, async () => {
          replayApplyCalls += 1;
        }),
      ).rejects.toMatchObject({ code, message: recorded }),
    );
    expect(replayApplyCalls).toBe(0);
    await Promise.resolve(expect(candidate.approve(approval)).rejects.toThrow(/stage is not pending/));
    expect(beforeCommitCalls).toBe(1);
  });
}
