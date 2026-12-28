import { expect, test } from 'bun:test';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { readPausedLocator } from '../src/config/host-ledger-archive.ts';
import { parseRunJsonUnknown } from '../src/config/run-boundary.ts';
import { canonicalJson, canonicalJsonDigest } from '../src/contracts/public-ingress.ts';
import type { HostStateSnapshot, WorkIdentity } from '../src/host-state.ts';
import { parseScopedSourceSnapshot } from '../src/orchestration/scoped-source-snapshot.ts';
import { rolloverReleaseSelector } from '../src/orchestration/resume-paused-local-work.ts';
import {
  completedSourceJournalObservationMatches,
  expiredLeaseCompletedReportReason,
  writerPostimageEvidence,
} from '../src/orchestration/completed-source-journal.ts';
import { sha256Hex } from '../src/contracts/check-primitives.ts';
import { installLedgerRolloverSchemaOnCopy } from '../src/config/host-ledger-rollover-schema.ts';
import { suspendLocalWork } from '../src/orchestration/suspend-local-work.ts';
import { createFailedFinalCorrectionFixture } from './helpers/failed-final-correction-fixture.ts';
import { acquireRolloverFence, rolloverStore } from './helpers/ledger-rollover-fixture.ts';

function verifyReplayRefusals(input: Parameters<typeof suspendLocalWork>[0], before: HostStateSnapshot) {
  const { journal } = input;
  const stale = { ...journal, version: { ...journal.version, revision: journal.version.revision + 1 } };
  expect(() => suspendLocalWork({ ...input, journal: stale })).toThrow(/writer suspension journal changed/);
  expect(() => suspendLocalWork({ ...input, requestIntent: 'linked_correction' })).toThrow(/same attributed request/);
  expect(() => suspendLocalWork({ ...input, userRequestPointer: 'fixture:foreign' })).toThrow(
    /same attributed request/,
  );
  expect(() => suspendLocalWork({ ...input, expectedMaintenanceGeneration: before.maintenanceGeneration })).toThrow(
    /maintenance generation/,
  );
}

function verifyWriterProof(
  paused: HostStateSnapshot,
  identity: WorkIdentity,
  journal: Awaited<ReturnType<typeof createFailedFinalCorrectionFixture>>['journal'],
  bytes: Buffer,
) {
  const work = paused.work!,
    ledger = paused.ledger!,
    state = journal.state;

  const before = parseScopedSourceSnapshot(parseRunJsonUnknown(bytes.toString()));
  const writer = writerPostimageEvidence(work, state, before);

  const select = (history: typeof ledger) =>
    rolloverReleaseSelector(history)(work.binding.allowed_resources, identity, before.digest, {
      journalDigest: journal.version.digest,
      writer,
      work,
    });

  const release = select(ledger);
  const ticket = release.ticket_id;
  const resources = ['file:AGENT.sidecar.md'];

  expect(() =>
    select({
      ...ledger,
      operations: ledger.operations.map((op) =>
        op.operation_id === release.release_operation_id
          ? { ...op, operation_id: release.release_operation_id.replace('session-', 'completed-readonly-') }
          : op,
      ),
    }),
  ).toThrow(/exactly one released ticket/);
  expect(() =>
    select({
      ...ledger,
      tickets: ledger.tickets.map((t) => (t.ticket_id === ticket ? { ...t, exclusive_resources: resources } : t)),
      claims: ledger.claims.map((c) => (c.ticket_id === ticket ? { ...c, resources } : c)),
      operations: ledger.operations.map((op) => (op.ticket_id === ticket ? { ...op, resources } : op)),
    }),
  ).toThrow(/writer postimage handoff/);

  const prior = writer.writer_ticket_id;
  const original = ledger.tickets.find((entry) => entry.ticket_id === prior)!;
  const widened = [...original.exclusive_resources, 'file:outside-work.ts'].sort();

  expect(() =>
    select({
      ...ledger,
      tickets: ledger.tickets.map((t) => (t.ticket_id === prior ? { ...t, exclusive_resources: widened } : t)),
      claims: ledger.claims.map((c) => (c.ticket_id === prior ? { ...c, resources: widened } : c)),
      operations: ledger.operations.map((op) => (op.ticket_id === prior ? { ...op, resources: widened } : op)),
    }),
  ).toThrow(/writer postimage handoff/);

  const attempt = work.execution.assignment_attempts[0]!;
  const foreign = { ...attempt, lease: { ...attempt.lease, ticket_id: ticket } };

  expect(() =>
    rolloverReleaseSelector(ledger)(work.binding.allowed_resources, identity, before.digest, {
      journalDigest: journal.version.digest,
      writer,
      work: { ...work, execution: { ...work.execution, assignment_attempts: [foreign] } },
    }),
  ).toThrow(/writer postimage handoff/);

  const item = [...state.completed.flatMap((w) => w.items), ...state.items].find((i) => i.host_reservation)!;
  expect(() => writerPostimageEvidence(work, { ...state, items: [...state.items, item] }, before)).toThrow(
    /one settled original writer/,
  );

  const marked = { ...item.observation!, recovery_reason: expiredLeaseCompletedReportReason };

  const retained = (result: typeof marked) => {
    const attempt = { ...work.execution.assignment_attempts[0]!, result, result_digest: canonicalJsonDigest(result) };
    const host = { ...work, execution: { ...work.execution, assignment_attempts: [attempt] } };
    const replace = (i: typeof item) => (i === item ? { ...i, observation: result } : i);

    const updated = {
      ...state,
      items: state.items.map(replace),
      completed: state.completed.map((w) => ({ ...w, items: w.items.map(replace) })),
    };

    expect(completedSourceJournalObservationMatches(host, replace(item))).toBe(false);

    return writerPostimageEvidence(host, updated, before);
  };

  expect(retained(marked)).toEqual(writer);
  expect(() => retained({ ...marked, changed_paths: [] })).toThrow(/changes differ/);

  return {
    action_id: item.request.action_id,
    source_digest: state.source_scope!.digest,
    writer_ticket_id: work.execution.assignment_attempts[0]!.lease.ticket_id,
  };
}

function suspensionInput(
  f: Pick<Awaited<ReturnType<typeof createFailedFinalCorrectionFixture>>, 'store' | 'identity' | 'journal' | 'root'>,
  before: HostStateSnapshot,
) {
  const { store, identity, journal, root } = f;
  const work = before.work!;

  return {
    store,
    identity,
    journal,
    expectedWork: before.workVersion!,
    expectedLedger: before.ledgerVersion!,
    nativeSessionHandle: work.lease!.thread_id,
    userRequestPointer: 'fixture:writer-postimage',
    requestIntent: 'next_work' as const,
    documentationContext: {
      repository_root: root,
      repository_id: identity.repository_id,
      project_id: identity.project_ids[0]!,
      work_id: identity.work_id,
    },
  };
}

test('writer postimage rollover verifies the admitted snapshot and keeps the released owner suspended', async () => {
  const f = await createFailedFinalCorrectionFixture('failed-tester', { preparationInputs: false });
  let completed = false;

  try {
    const { store, identity, journal, database, root } = f;
    const before = store.readHostStateSnapshot(identity);
    const work = before.work!;
    const ref = work.artifacts.find((a) => a.artifact_id === 'admission-source-snapshot')!;
    const file = path.join(root, ref.path);
    const bytes = readFileSync(file);
    const tampered = Buffer.concat([bytes, Buffer.from(' ')]);

    expect(journal.state.source_scope?.digest).not.toBe(work.binding.work_source_revision);

    const input = suspensionInput(f, before);
    const paused = suspendLocalWork(input);
    expect(suspendLocalWork(input)).toEqual(paused);
    const expectedWriter = verifyWriterProof(paused, identity, journal, bytes);
    installLedgerRolloverSchemaOnCopy(database, sha256Hex(database.serialize()));
    const maintenance = rolloverStore(database, identity.project_ids, root);
    const fence = acquireRolloverFence(maintenance, 'writer-postimage', identity.project_ids);
    const head = paused.ledgerVersion!;
    const original = database.serialize();
    writeFileSync(file, tampered);
    expect(() => maintenance.commitLedgerRollover(fence, head)).toThrow(/admission source changed/);
    expect(database.serialize()).toEqual(original);
    writeFileSync(file, bytes);
    maintenance.commitLedgerRollover(fence, head);
    await maintenance.releaseMaintenanceFence(fence);

    const point = {
      identity: { ...identity, project_ids: [...identity.project_ids] },
      attempt: journal.state.attempt,
      run_id: journal.state.run_id,
      work_version: paused.workVersion!,
      journal_version: journal.version,
    };

    expect(() => store.readPausedReleaseArchive(point)).toThrow(/writer postimage/);
    const after = store.readWorkSessionSnapshot(identity, point.attempt);
    expect(suspendLocalWork(input)).toEqual(after.host);
    expect(after.host.work).toEqual(paused.work);
    expect(after.host.ledger?.tickets).toEqual([]);
    expect(after.journal?.version).toEqual(journal.version);
    const locator = readPausedLocator(database, maintenance.workspaceId, point);

    if (locator?.schema !== 'WriterPostimageArchiveLocator/v1') throw Error('missing writer locator');
    expect(locator.writer).toEqual(expectedWriter);
    const next = { ...fence.fence.binding, operation_id: 'writer-postimage-next' };
    const digest = maintenance.preflightLedgerRolloverFence(next, fence);
    const second = maintenance.acquireLedgerRolloverFence(next, crypto.randomUUID(), digest, fence);
    const current = after.host.ledgerVersion!;
    const update = database.query('UPDATE agent_host_ledger_archive_locator SET payload=?,digest=?');

    const setLocator = (payload: string) => {
      expect(update.run(payload, sha256Hex(payload)).changes).toBe(1);
    };

    const changed = canonicalJson({ ...locator, writer: { ...locator.writer, source_digest: '0'.repeat(64) } });
    setLocator(changed);
    const corrupt = database.serialize();
    expect(() => maintenance.commitLedgerRollover(second, current)).toThrow(/writer postimage locator differs/);
    expect(() => suspendLocalWork(input)).toThrow(/maintenance fence/);
    expect(database.serialize()).toEqual(corrupt);
    const restored = canonicalJson(locator);
    setLocator(restored);
    maintenance.commitLedgerRollover(second, current);
    await maintenance.releaseMaintenanceFence(second);
    expect(readPausedLocator(database, maintenance.workspaceId, point)).toEqual(locator);
    const final = store.readHostStateSnapshot(identity);
    setLocator(changed);
    const rejected = database.serialize();
    expect(() => suspendLocalWork(input)).toThrow(/writer postimage locator differs/);
    expect(database.serialize()).toEqual(rejected);

    for (const replacement of [
      { ticket_id: 'foreign-ticket' },
      { claim_id: 'foreign-claim' },
      { release_operation_id: 'session-release-' + '0'.repeat(40) },
    ]) {
      setLocator(canonicalJson({ ...locator, ...replacement }));
      const forged = database.serialize();
      expect(() => suspendLocalWork(input)).toThrow(/writer postimage release differs/);
      expect(database.serialize()).toEqual(forged);
    }

    setLocator(restored);
    const stable = database.serialize();
    expect(suspendLocalWork(input)).toEqual(final);
    verifyReplayRefusals(input, before);
    writeFileSync(file, tampered);
    expect(() => suspendLocalWork(input)).toThrow(/admission source changed/);
    writeFileSync(file, bytes);
    expect(database.serialize()).toEqual(stable);
    completed = true;
  } finally {
    f.close(completed);
  }
}, 60000);
