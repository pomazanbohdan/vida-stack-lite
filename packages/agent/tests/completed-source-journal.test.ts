import { expect, test } from 'bun:test';
import { canonicalJsonDigest } from '../src/contracts/public-ingress.js';
import { completedSourceJournalObservationMatches } from '../src/orchestration/completed-source-journal.js';

const lease = { ticket_id: 'ticket-1', generation: 1 };
const result = { status: 'reported_complete', issue_id: 'issue-1', host_attempt_id: 'attempt-1', summary: 'done' };

function fixture() {
  return structuredClone({
    work: {
      binding: { repository_id: 'repo', project_ids: ['agent'], integrations_digest: 'i', lifecycle_work_id: 'work' },
      execution: {
        assignment_attempts: [
          {
            attempt_id: 'attempt-1',
            status: 'completed',
            result,
            result_digest: canonicalJsonDigest(result),
            stage_id: 'develop',
            assignment_index: 0,
            lease,
            request_digest: 'request',
          },
        ],
      },
    },
    item: {
      issue_id: 'issue-1',
      request: { stage_id: 'develop', assignment_index: 0 },
      host_reservation: {
        receipt: {
          identity: { repository_id: 'repo', project_ids: ['agent'], integrations_digest: 'i', work_id: 'work' },
          attempt: { attempt_id: 'attempt-1', lease: { ...lease }, request_digest: 'request' },
        },
      },
      observation: { ...result },
    },
  });
}

type Fixture = ReturnType<typeof fixture>;

// SAFETY: the matcher reads only the fields the fixture supplies.
const matches = ({ work, item }: Fixture): boolean =>
  completedSourceJournalObservationMatches(work as never, item as never);

test('ordinary and expired-lease reports match the retained Host result', () => {
  const marked = fixture();
  Object.assign(marked.item.observation, { recovery_reason: 'expired_lease_completed_report' });

  const ordinary = fixture();
  expect([matches(ordinary), matches(marked)]).toEqual([true, true]);
  expect(marked.item.observation).toHaveProperty('recovery_reason', 'expired_lease_completed_report');
  marked.item.observation.summary = 'forged';
  ordinary.work.execution.assignment_attempts[0]!.result_digest = '0'.repeat(64);
  expect(matches(marked)).toBe(false);
  expect(matches(ordinary)).toBe(false);
});

test('settlement finds the reserved attempt after an earlier attempt', () => {
  const value = fixture();
  const attempts = value.work.execution.assignment_attempts;
  attempts.unshift({ ...attempts[0]!, attempt_id: 'earlier' });
  expect(matches(value)).toBe(true);
});

test.each<[string, (value: Fixture) => void]>([
  [
    'different retained bytes with unchanged digest',
    (value) => (value.work.execution.assignment_attempts[0]!.result.summary = 'other'),
  ],
  ['foreign work', (value) => (value.item.host_reservation.receipt.identity.work_id = 'other')],
  ['foreign issue', (value) => (value.item.issue_id = 'issue-2')],
  ['other attempt', (value) => (value.item.host_reservation.receipt.attempt.attempt_id = 'attempt-2')],
  ['other lease', (value) => (value.item.host_reservation.receipt.attempt.lease = { ...lease, generation: 2 })],
  ['other stage', (value) => (value.item.request.stage_id = 'review')],
  ['other request digest', (value) => (value.item.host_reservation.receipt.attempt.request_digest = 'other')],
  ['substituted result', (value) => (value.item.observation.summary = 'forged')],
])('completed Source match refuses %s', (_name, corrupt) => {
  const value = fixture();
  corrupt(value);

  expect(matches(value)).toBe(false);
});
