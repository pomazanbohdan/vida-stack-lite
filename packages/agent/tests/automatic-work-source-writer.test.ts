import { test, expect, afterEach } from 'bun:test';
import { retainPendingAutomaticWorkAdmissionCase } from './helpers/automatic-work-admission-fixture.js';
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

afterEach(retainPendingAutomaticWorkAdmissionCase);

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

test(
  'ten successive source writers release file rights while their work and Runtime acceptance remain incomplete',
  () => successiveWritersReleaseRights(),
  20000,
);

test('known failed source report persists while its host effect remains uncertain and fenced', () =>
  failedSourceReportStaysFenced());
