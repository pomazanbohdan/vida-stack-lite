import type { FailedFinalCorrectionFixture } from './failed-final-correction-fixture.ts';
import { expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { canonicalJson } from '../../src/contracts/public-ingress.ts';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { sha256Hex } from '../../src/contracts/check-primitives.ts';
import { installLedgerRolloverSchemaOnCopy } from '../../src/config/host-ledger-rollover-schema.ts';
import type { WorkIdentity } from '../../src/host-state.ts';
import { rolloverStore, acquireRolloverFence } from './ledger-rollover-fixture.ts';

const filename = 'completed-owner-release.json';

export function completedOwnerArgs(
  root: string,
  mode: 'inspect' | 'apply',
  owner = 'fixture-thread',
  requestFile = filename,
) {
  return [
    '--release-terminal-owner',
    'true',
    '--mode',
    mode,
    '--project-root',
    root,
    '--native-session-handle',
    owner,
    '--baseline-config',
    'baseline.yaml',
    '--request',
    requestFile,
  ];
}

export async function archiveTerminalOwner(root: string, identity: WorkIdentity, requestFile = filename) {
  const bytes = readFileSync(path.join(root, requestFile));
  const db = new Database(path.join(root, '.agent/work/session-handoff.v1.sqlite'), { strict: true });

  try {
    installLedgerRolloverSchemaOnCopy(db, sha256Hex(db.serialize()));
    const store = rolloverStore(db, identity.project_ids);
    const { host, journal } = store.readWorkSessionSnapshot(identity, 1);
    const head = host.ledgerVersion!;
    const altered = Buffer.concat([bytes, Buffer.from(' ')]);

    const acquire = (requests: Uint8Array[]) =>
      acquireRolloverFence(store, 'terminal-owner', identity.project_ids, requests);

    const unheld = db.serialize();
    expect(() => acquire([])).toThrow();
    expect(() => acquire([altered])).toThrow(/terminal owner release proof differs/);
    expect(() => acquire([bytes, bytes])).toThrow(/duplicate terminal release proof/);
    expect(db.serialize()).toEqual(unheld);

    const fence = acquire([bytes]);
    const before = db.serialize();

    expect(() => store.commitLedgerRollover(fence, head, [altered])).toThrow(/terminal owner release proof differs/);
    expect(() => store.commitLedgerRollover(fence, head, [bytes, bytes])).toThrow(/duplicate terminal release proof/);
    expect(db.serialize()).toEqual(before);
    const receipt = store.commitLedgerRollover(fence, head, [bytes]);
    expect(store.commitLedgerRollover(fence, head)).toEqual(receipt);
    await store.releaseMaintenanceFence(fence);

    const point = {
      identity: { ...identity, project_ids: [...identity.project_ids] },
      attempt: 1,
      run_id: host.work!.execution.run_id!,
      work_version: host.workVersion!,
      journal_version: journal!.version,
    };

    expect(() => store.readPausedReleaseArchive(point)).toThrow(/terminal release cannot resume/);
    expect(store.readHostStateSnapshot(identity).ledger?.tickets).toEqual([]);
    const original = store.readTerminalReleaseArchive(point)!.locator;
    const next = { ...fence.fence.binding, operation_id: 'terminal-retained' };
    const digest = store.preflightLedgerRolloverFence(next, fence);
    const second = store.acquireLedgerRolloverFence(next, crypto.randomUUID(), digest, fence);

    const current = db
      .query<{ revision: number; digest: string }, []>(
        "SELECT revision,digest FROM agent_host_state WHERE kind='ledger'",
      )
      .get()!;

    const update = db.query('UPDATE agent_host_ledger_archive_locator SET payload=?,digest=?');
    const changed = canonicalJson({ ...original, terminal: { ...original.terminal, requestDigest: '0'.repeat(64) } });
    update.run(changed, sha256Hex(changed));
    expect(() => store.commitLedgerRollover(second, current)).toThrow(/terminal owner release proof differs/);
    const restored = canonicalJson(original);
    update.run(restored, sha256Hex(restored));
    store.commitLedgerRollover(second, current);
    await store.releaseMaintenanceFence(second);
    expect(store.readTerminalReleaseArchive(point)?.locator).toEqual(original);
  } finally {
    db.close();
  }
}

export function failedTesterOwner(f: Pick<FailedFinalCorrectionFixture, 'store' | 'identity' | 'journal'>) {
  const initial = f.store.readWorkSessionSnapshot(f.identity, 1);
  const { work, ledger } = initial.host;
  const journal = initial.journal;

  if (!work?.lease || !ledger || !journal) throw Error('Fixture owner missing');
  expect(f.journal.resume_status).toBe('blocked');
  expect(journal.state.corrective_execution ?? null).toBeNull();
  expect(work.lifecycle.assurance.correction_count).toBe(0);
  expect(work.execution.assignment_attempts).toHaveLength(1);
  expect(work.execution.assignment_attempts[0]?.status).toBe('completed');
  expect(journal.state.items).toHaveLength(1);
  expect(journal.state.items[0]?.request.stage_id).toBe('test_task');
  expect(journal.state.items[0]?.observation?.status).toBe('reported_failed');
  const tickets = ledger.tickets.filter((entry) => entry.work_id === f.identity.work_id && entry.status === 'active');
  const claims = ledger.claims.filter((entry) => entry.work_id === f.identity.work_id && entry.status === 'active');
  expect(tickets).toHaveLength(1);
  expect(claims).toHaveLength(1);

  const ticket = tickets[0]!,
    claim = claims[0]!;

  expect(ticket.ticket_id).toBe(work.lease.ticket_id);
  expect(ticket.exclusive_resources).toEqual([`execution:${f.identity.work_id}`]);
  expect(claim.ticket_id).toBe(ticket.ticket_id);
  expect(ticket.claim_ids).toEqual([claim.claim_id]);

  if (!ticket.expires_at) throw Error('Fixture ticket expiry missing');
  expect(claim.lease_expires_at).toBe(ticket.expires_at);
  const expiredAt = Date.parse(ticket.expires_at) + 1;
  expect(expiredAt).toBeGreaterThan(Date.now());

  return { ticket, claim, expiredAt, journal };
}
