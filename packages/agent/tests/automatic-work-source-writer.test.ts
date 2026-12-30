import { test, expect } from 'bun:test';
import {
  requireHostWork,
  requireWorkLease,
  requireTicketExpiry,
  fixture,
  assertCompleteHostSnapshot,
  acquireLocalSourceWriterLease,
} from './helpers/automatic-work-absorption-support.ts';
import {
  successiveWritersReleaseRights,
  failedSourceReportStaysFenced,
} from './helpers/automatic-work-source-writer-cases.ts';

test('source writer promotion rejects predecessor expiry at the Host CAS boundary without changes', () => {
  const f = fixture(true);
  const originalCas = f.store.compareAndSwapHostState.bind(f.store);
  const originalNow = Date.now;

  try {
    const initial = f.admit(f.prepare('expiring-writer', 'user:expiring-writer'));
    const work = requireHostWork(initial.host);

    const identity = {
      repository_id: work.binding.repository_id,
      project_ids: work.binding.project_ids,
      integrations_digest: work.binding.integrations_digest,
      work_id: 'expiring-writer',
    };

    const lease = requireWorkLease(work),
      ticketExpiry = requireTicketExpiry(initial.host.ledger, lease.ticket_id);

    const before = f.store.readHostStateSnapshot(identity);
    assertCompleteHostSnapshot(before);
    f.store.compareAndSwapHostState = (input) => {
      Date.now = () => Date.parse(ticketExpiry) + 1;

      try {
        return originalCas(input);
      } finally {
        Date.now = originalNow;
      }
    };

    expect(() =>
      acquireLocalSourceWriterLease({
        repositoryRoot: f.root,
        config: f.config,
        store: f.store,
        identity,
        nativeSessionHandle: 'session',
        expectedWork: initial.host.workVersion,
        expectedLedger: initial.host.ledgerVersion,
        stageId: 'develop_change',
        assignmentIndex: 0,
      }),
    ).toThrow(/live predecessor ticket and claim/);
    expect(f.store.readHostStateSnapshot(identity)).toEqual(before);
  } finally {
    Date.now = originalNow;
    f.store.compareAndSwapHostState = originalCas;
    f.close();
  }
});

test('source writer queues once for a case-folded file conflict and replays without writes', () => {
  const f = fixture(true);

  try {
    const writer = (id: string, file: string) => {
      const { host } = f.admit(f.prepare(id, 'user:' + id, id, [file]));
      const { repository_id, project_ids, integrations_digest } = host.work.binding;
      const identity = { repository_id, project_ids, integrations_digest, work_id: id };
      const read = () => f.store.readHostStateSnapshot(identity);

      const acquire = () => {
        const current = read();
        assertCompleteHostSnapshot(current);

        return acquireLocalSourceWriterLease({
          repositoryRoot: f.root,
          config: f.config,
          store: f.store,
          identity,
          nativeSessionHandle: id,
          expectedWork: current.workVersion,
          expectedLedger: current.ledgerVersion,
          stageId: 'develop_change',
          assignmentIndex: 0,
        });
      };

      return { read, acquire };
    };

    const owner = writer('owner', 'AGENT.sidecar.md');
    const acquired = owner.acquire();
    expect(owner.acquire()).toEqual(acquired);
    expect(owner.read()).toEqual(acquired);
    const contender = writer('contender', 'agent.sidecar.md');
    const denial = 'source writer ownership is queued behind an earlier exclusive resource';
    expect(contender.acquire).toThrow(denial);
    const queued = contender.read();
    assertCompleteHostSnapshot(queued);
    expect(
      queued.ledger.tickets.filter((ticket) => ticket.work_id === 'contender' && ticket.status === 'queued'),
    ).toHaveLength(1);
    expect(contender.acquire).toThrow(denial);
    expect(contender.read()).toEqual(queued);
    const next = writer('next', 'AGENT.sidecar.md');
    expect(next.acquire).toThrow(denial);
    const waiting = next.read();
    assertCompleteHostSnapshot(waiting);
    const positions = waiting.ledger.tickets.filter((ticket) => ticket.status === 'queued');
    expect(positions.map((ticket) => ticket.work_id)).toEqual(['contender', 'next']);
    expect(positions[1]!.sequence).toBeGreaterThan(positions[0]!.sequence);
    expect(contender.acquire).toThrow(denial);
    expect(next.read()).toEqual(waiting);
  } finally {
    f.close();
  }
});

test(
  'ten successive source writers release file rights while their work and Runtime acceptance remain incomplete',
  () => successiveWritersReleaseRights(),
  20000,
);

test('known failed source report persists while its host effect remains uncertain and fenced', () =>
  failedSourceReportStaysFenced());
